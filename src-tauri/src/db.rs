use crate::models::{
    ActivityEvent, ActivityFilter, ActivityPage, ActivityStats, DatabaseInfo, ImportProgress,
    ImportRun,
};
use chrono::Utc;
use rusqlite::{params, params_from_iter, types::Value, Connection};
use serde_json::Value as JsonValue;
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter};
use zip::ZipArchive;

pub struct Database {
    pub path: PathBuf,
    conn: Mutex<Connection>,
}

impl Database {
    pub fn open(app_dir: &Path) -> Result<Self, String> {
        fs::create_dir_all(app_dir).map_err(|e| format!("Failed to create data dir: {e}"))?;
        let db_path = app_dir.join("activity.db");
        let conn = Connection::open(&db_path).map_err(|e| format!("SQLite open failed: {e}"))?;

        conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA synchronous = NORMAL;
             PRAGMA foreign_keys = ON;
             PRAGMA temp_store = MEMORY;
             PRAGMA cache_size = -1024;",
        )
        .map_err(|e| format!("Failed to configure SQLite pragmas: {e}"))?;

        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS activities (
                id TEXT PRIMARY KEY,
                platform TEXT NOT NULL DEFAULT 'x',
                event_type TEXT NOT NULL CHECK(event_type IN ('like','unlike','bookmark','unbookmark','follow','unfollow')),
                source_origin TEXT NOT NULL CHECK(source_origin IN ('live_extension','archive_import')),
                account_username TEXT,
                account_display_name TEXT,
                post_id TEXT,
                post_url TEXT,
                post_text TEXT,
                post_author_handle TEXT,
                post_author_name TEXT,
                target_username TEXT,
                target_display_name TEXT,
                target_url TEXT,
                activity_at TEXT,
                captured_at TEXT NOT NULL,
                source_browser TEXT,
                dedupe_key TEXT NOT NULL UNIQUE,
                raw_meta TEXT
            );
            CREATE INDEX IF NOT EXISTS idx_activities_sort_time
                ON activities(COALESCE(activity_at, captured_at) DESC, id DESC);
            CREATE INDEX IF NOT EXISTS idx_activities_type ON activities(event_type);
            CREATE INDEX IF NOT EXISTS idx_activities_origin ON activities(source_origin);
            CREATE INDEX IF NOT EXISTS idx_activities_post_id ON activities(post_id);
            CREATE INDEX IF NOT EXISTS idx_activities_author ON activities(post_author_handle);
            CREATE INDEX IF NOT EXISTS idx_activities_target ON activities(target_username);
            CREATE INDEX IF NOT EXISTS idx_activities_account ON activities(account_username);

            CREATE TABLE IF NOT EXISTS import_runs (
                id TEXT PRIMARY KEY,
                archive_name TEXT NOT NULL,
                started_at TEXT NOT NULL,
                finished_at TEXT,
                imported_count INTEGER NOT NULL DEFAULT 0,
                skipped_count INTEGER NOT NULL DEFAULT 0,
                duplicate_count INTEGER NOT NULL DEFAULT 0,
                error_count INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL,
                notes TEXT
            );

            CREATE TABLE IF NOT EXISTS sync_state (
                id INTEGER PRIMARY KEY CHECK(id = 1),
                last_sync_at TEXT,
                last_browser TEXT,
                last_extension_id TEXT,
                pending_count INTEGER NOT NULL DEFAULT 0,
                diagnostics_json TEXT,
                last_backup_at TEXT
            );
            INSERT OR IGNORE INTO sync_state (id, pending_count) VALUES (1, 0);",
        )
        .map_err(|e| format!("Schema migration failed: {e}"))?;

        if !table_has_column(&conn, "activities", "platform")? {
            conn.execute(
                "ALTER TABLE activities ADD COLUMN platform TEXT NOT NULL DEFAULT 'x'",
                [],
            )
            .map_err(|e| format!("Failed migrating platform column: {e}"))?;
        }
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_activities_platform ON activities(platform)",
            [],
        )
        .map_err(|e| format!("Failed creating platform index: {e}"))?;

        Ok(Self {
            path: db_path,
            conn: Mutex::new(conn),
        })
    }

    pub fn shrink_memory(&self) {
        if let Ok(conn) = self.conn.lock() {
            let _ = conn.execute_batch("PRAGMA shrink_memory; PRAGMA wal_checkpoint(PASSIVE);");
        }
    }

    pub fn insert_events_tx(
        &self,
        events: &[ActivityEvent],
    ) -> Result<(Vec<String>, Vec<String>), String> {
        let mut conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("Failed to start transaction: {e}"))?;

        let mut ack_ids = Vec::with_capacity(events.len());
        let mut duplicate_ids = Vec::new();

        {
            let mut stmt = tx
                .prepare_cached(
                    "INSERT OR IGNORE INTO activities (
                        id, platform, event_type, source_origin, account_username, account_display_name,
                        post_id, post_url, post_text, post_author_handle, post_author_name,
                        target_username, target_display_name, target_url,
                        activity_at, captured_at, source_browser, dedupe_key, raw_meta
                    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)",
                )
                .map_err(|e| format!("Prepare failed: {e}"))?;

            for ev in events {
                if !is_valid_event_type(&ev.event_type) || !is_valid_origin(&ev.source_origin) {
                    continue;
                }
                let normalized_platform = normalize_platform(&ev.platform);
                let changed = stmt
                    .execute(params![
                        ev.id,
                        normalized_platform,
                        ev.event_type,
                        ev.source_origin,
                        ev.account_username,
                        ev.account_display_name,
                        ev.post_id,
                        ev.post_url,
                        ev.post_text,
                        ev.post_author_handle,
                        ev.post_author_name,
                        ev.target_username,
                        ev.target_display_name,
                        ev.target_url,
                        ev.activity_at,
                        ev.captured_at,
                        ev.source_browser,
                        ev.dedupe_key,
                        ev.raw_meta,
                    ])
                    .map_err(|e| format!("Insert failed: {e}"))?;

                if changed > 0 {
                    ack_ids.push(ev.id.clone());
                } else {
                    duplicate_ids.push(ev.id.clone());
                }
            }
        }

        tx.commit().map_err(|e| format!("Commit failed: {e}"))?;
        Ok((ack_ids, duplicate_ids))
    }

    pub fn update_sync_meta(
        &self,
        browser: Option<&str>,
        extension_id: Option<&str>,
        pending_count: i64,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let now = Utc::now().to_rfc3339();
        conn.execute(
            "UPDATE sync_state
             SET last_sync_at = ?1,
                 last_browser = COALESCE(?2, last_browser),
                 last_extension_id = COALESCE(?3, last_extension_id),
                 pending_count = ?4
             WHERE id = 1",
            params![now, browser, extension_id, pending_count.max(0)],
        )
        .map_err(|e| format!("Failed updating sync_state: {e}"))?;
        Ok(())
    }

    pub fn update_pending_count(
        &self,
        pending_count: i64,
        browser: Option<&str>,
        extension_id: Option<&str>,
    ) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        conn.execute(
            "UPDATE sync_state
             SET pending_count = ?1,
                 last_browser = COALESCE(?2, last_browser),
                 last_extension_id = COALESCE(?3, last_extension_id)
             WHERE id = 1",
            params![pending_count.max(0), browser, extension_id],
        )
        .map_err(|e| format!("Failed updating pending_count: {e}"))?;
        Ok(())
    }

    pub fn update_diagnostics(&self, diagnostics_json: &str) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        conn.execute(
            "UPDATE sync_state SET diagnostics_json = ?1 WHERE id = 1",
            params![diagnostics_json],
        )
        .map_err(|e| format!("Failed updating diagnostics: {e}"))?;
        Ok(())
    }

    pub fn read_sync_state(
        &self,
    ) -> Result<(Option<String>, Option<String>, Option<String>, i64, Option<String>, Option<String>), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        conn.query_row(
            "SELECT last_sync_at, last_browser, last_extension_id, pending_count, diagnostics_json, last_backup_at
             FROM sync_state WHERE id = 1",
            [],
            |row| {
                Ok((
                    row.get(0)?,
                    row.get(1)?,
                    row.get(2)?,
                    row.get(3)?,
                    row.get(4)?,
                    row.get(5)?,
                ))
            },
        )
        .map_err(|e| format!("Failed reading sync_state: {e}"))
    }

    pub fn get_stats(&self) -> Result<ActivityStats, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut stats = conn
            .query_row(
                "SELECT
                    COALESCE(SUM(CASE WHEN event_type = 'like' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN event_type = 'unlike' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN event_type = 'bookmark' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN event_type = 'unbookmark' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN event_type = 'follow' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN event_type = 'unfollow' THEN 1 ELSE 0 END), 0),
                    COUNT(*),
                    COALESCE(SUM(CASE WHEN source_origin = 'archive_import' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN source_origin = 'live_extension' THEN 1 ELSE 0 END), 0)
                 FROM activities",
                [],
                |row| {
                    Ok(ActivityStats {
                        total_likes: row.get(0)?,
                        total_unlikes: row.get(1)?,
                        total_bookmarks: row.get(2)?,
                        total_unbookmarks: row.get(3)?,
                        total_follows: row.get(4)?,
                        total_unfollows: row.get(5)?,
                        total_records: row.get(6)?,
                        archive_records: row.get(7)?,
                        live_records: row.get(8)?,
                        pending_sync_count: 0,
                        last_sync_at: None,
                        last_browser: None,
                    })
                },
            )
            .map_err(|e| format!("Stats query failed: {e}"))?;

        if let Ok((last_sync_at, last_browser, _, pending_count, _, _)) = conn.query_row(
            "SELECT last_sync_at, last_browser, last_extension_id, pending_count, diagnostics_json, last_backup_at FROM sync_state WHERE id = 1",
            [],
            |r| Ok((r.get::<_, Option<String>>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, i64>(3)?, r.get::<_, Option<String>>(4)?, r.get::<_, Option<String>>(5)?)),
        ) {
            stats.pending_sync_count = pending_count;
            stats.last_sync_at = last_sync_at;
            stats.last_browser = last_browser;
        }

        Ok(stats)
    }

    pub fn query_activities(&self, filter: &ActivityFilter) -> Result<ActivityPage, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let (where_sql, values) = build_filter_clause(filter);

        let count_sql = format!("SELECT COUNT(*) FROM activities {where_sql}");
        let total_count: i64 = conn
            .query_row(&count_sql, params_from_iter(values.iter()), |r| r.get(0))
            .map_err(|e| format!("Count query failed: {e}"))?;

        let page_size = filter.page_size.clamp(1, 500);
        let total_pages = std::cmp::max(1, (total_count + page_size - 1) / page_size);
        let safe_page = filter.page.clamp(1, total_pages);
        let offset = (safe_page - 1) * page_size;
        let order_dir = if filter.sort_order == "oldest" {
            "ASC"
        } else {
            "DESC"
        };

        let query_sql = format!(
            "SELECT id, platform, event_type, source_origin, account_username, account_display_name,
                    post_id, post_url, post_text, post_author_handle, post_author_name,
                    target_username, target_display_name, target_url,
                    activity_at, captured_at, source_browser, dedupe_key, raw_meta
             FROM activities
             {where_sql}
             ORDER BY COALESCE(activity_at, captured_at) {order_dir}, id {order_dir}
             LIMIT ? OFFSET ?"
        );

        let mut query_vals = values;
        query_vals.push(Value::Integer(page_size));
        query_vals.push(Value::Integer(offset));

        let mut stmt = conn
            .prepare(&query_sql)
            .map_err(|e| format!("Query prepare failed: {e}"))?;
        let rows = stmt
            .query_map(params_from_iter(query_vals.iter()), map_activity_row)
            .map_err(|e| format!("Query map failed: {e}"))?;

        let mut items = Vec::new();
        for row in rows {
            items.push(row.map_err(|e| format!("Row decode failed: {e}"))?);
        }

        Ok(ActivityPage {
            items,
            total_count,
            page: safe_page,
            page_size,
            total_pages,
        })
    }

    pub fn export_all_matching(&self, filter: Option<&ActivityFilter>) -> Result<Vec<ActivityEvent>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let (where_sql, values) = match filter {
            Some(f) => build_filter_clause(f),
            None => (String::new(), Vec::new()),
        };
        let sql = format!(
            "SELECT id, platform, event_type, source_origin, account_username, account_display_name,
                    post_id, post_url, post_text, post_author_handle, post_author_name,
                    target_username, target_display_name, target_url,
                    activity_at, captured_at, source_browser, dedupe_key, raw_meta
             FROM activities
             {where_sql}
             ORDER BY COALESCE(activity_at, captured_at) DESC, id DESC"
        );
        let mut stmt = conn.prepare(&sql).map_err(|e| format!("Export prepare failed: {e}"))?;
        let rows = stmt
            .query_map(params_from_iter(values.iter()), map_activity_row)
            .map_err(|e| format!("Export map failed: {e}"))?;
        let mut items = Vec::new();
        for row in rows {
            items.push(row.map_err(|e| format!("Row decode failed: {e}"))?);
        }
        Ok(items)
    }

    pub fn delete_activities(&self, ids: &[String]) -> Result<usize, String> {
        if ids.is_empty() {
            return Ok(0);
        }
        let mut conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let tx = conn.transaction().map_err(|e| format!("Tx failed: {e}"))?;
        let mut deleted = 0usize;
        {
            let mut stmt = tx
                .prepare_cached("DELETE FROM activities WHERE id = ?1")
                .map_err(|e| format!("Prepare failed: {e}"))?;
            for id in ids {
                deleted += stmt.execute(params![id]).unwrap_or(0);
            }
        }
        tx.commit().map_err(|e| format!("Commit failed: {e}"))?;
        Ok(deleted)
    }

    pub fn get_import_runs(&self) -> Result<Vec<ImportRun>, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT id, archive_name, started_at, finished_at, imported_count,
                        skipped_count, duplicate_count, error_count, status, notes
                 FROM import_runs ORDER BY started_at DESC LIMIT 50",
            )
            .map_err(|e| format!("Prepare failed: {e}"))?;

        let rows = stmt
            .query_map([], |r| {
                Ok(ImportRun {
                    id: r.get(0)?,
                    archive_name: r.get(1)?,
                    started_at: r.get(2)?,
                    finished_at: r.get(3)?,
                    imported_count: r.get(4)?,
                    skipped_count: r.get(5)?,
                    duplicate_count: r.get(6)?,
                    error_count: r.get(7)?,
                    status: r.get(8)?,
                    notes: r.get(9)?,
                })
            })
            .map_err(|e| format!("Map failed: {e}"))?;

        let mut runs = Vec::new();
        for row in rows {
            runs.push(row.map_err(|e| format!("Row decode failed: {e}"))?);
        }
        Ok(runs)
    }

    pub fn record_import_run(&self, run: &ImportRun) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        conn.execute(
            "INSERT OR REPLACE INTO import_runs (
                id, archive_name, started_at, finished_at, imported_count,
                skipped_count, duplicate_count, error_count, status, notes
             ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                run.id,
                run.archive_name,
                run.started_at,
                run.finished_at,
                run.imported_count,
                run.skipped_count,
                run.duplicate_count,
                run.error_count,
                run.status,
                run.notes,
            ],
        )
        .map_err(|e| format!("Failed saving import run: {e}"))?;
        Ok(())
    }

    pub fn get_database_info(&self, run_integrity: bool) -> Result<DatabaseInfo, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let total_rows: i64 = conn
            .query_row("SELECT COUNT(*) FROM activities", [], |r| r.get(0))
            .unwrap_or(0);
        let journal_mode: String = conn
            .query_row("PRAGMA journal_mode", [], |r| r.get(0))
            .unwrap_or_else(|_| "wal".to_string());
        let last_backup_at: Option<String> = conn
            .query_row("SELECT last_backup_at FROM sync_state WHERE id = 1", [], |r| r.get(0))
            .ok()
            .flatten();

        let (integrity_ok, integrity_message) = if run_integrity {
            match conn.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0)) {
                Ok(msg) => (msg.eq_ignore_ascii_case("ok"), format!("SQLite integrity_check: {msg}")),
                Err(e) => (false, format!("Integrity check failed: {e}")),
            }
        } else {
            (true, "Ready (WAL enabled)".to_string())
        };

        let size_bytes = fs::metadata(&self.path).map(|m| m.len()).unwrap_or(0);

        Ok(DatabaseInfo {
            db_path: self.path.to_string_lossy().to_string(),
            size_bytes,
            total_rows,
            integrity_ok,
            integrity_message,
            journal_mode,
            last_backup_at,
        })
    }

    pub fn backup_to_path(&self, dest: &Path) -> Result<(), String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        if dest.exists() {
            let _ = fs::remove_file(dest);
        }
        let dest_str = dest.to_string_lossy().to_string();
        conn.execute("VACUUM INTO ?1", params![dest_str])
            .map_err(|e| format!("SQLite backup failed: {e}"))?;
        let now = Utc::now().to_rfc3339();
        let _ = conn.execute(
            "UPDATE sync_state SET last_backup_at = ?1 WHERE id = 1",
            params![now],
        );
        Ok(())
    }

    pub fn restore_from_sqlite_path(&self, src: &Path) -> Result<(usize, usize), String> {
        let src_conn =
            Connection::open(src).map_err(|e| format!("Cannot open backup SQLite file: {e}"))?;
        let platform_expr = if table_has_column(&src_conn, "activities", "platform").unwrap_or(false) {
            "COALESCE(platform, 'x')"
        } else {
            "'x'"
        };
        let sql = format!(
            "SELECT id, {platform_expr}, event_type, source_origin, account_username, account_display_name,
                    post_id, post_url, post_text, post_author_handle, post_author_name,
                    target_username, target_display_name, target_url,
                    activity_at, captured_at, source_browser, dedupe_key, raw_meta
             FROM activities"
        );
        let mut stmt = src_conn
            .prepare(&sql)
            .map_err(|e| format!("Invalid backup schema: {e}"))?;

        let rows = stmt
            .query_map([], map_activity_row)
            .map_err(|e| format!("Failed reading backup rows: {e}"))?;

        let mut events = Vec::new();
        for row in rows {
            if let Ok(ev) = row {
                events.push(ev);
            }
        }
        let (ack, dups) = self.insert_events_tx(&events)?;
        Ok((ack.len(), dups.len()))
    }
}

pub fn import_archive_zip_file(
    db: &Database,
    zip_path: &Path,
    app: &AppHandle,
) -> Result<ImportRun, String> {
    let started_at = Utc::now().to_rfc3339();
    let run_id = format!("run_{}", Utc::now().timestamp_millis());
    let archive_name = zip_path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| "archive.zip".to_string());

    let file = File::open(zip_path).map_err(|e| format!("Unable to open ZIP: {e}"))?;
    let mut archive = ZipArchive::new(file).map_err(|e| format!("Invalid ZIP archive: {e}"))?;

    let mut account_username: Option<String> = None;
    let mut account_display_name: Option<String> = None;
    let mut target_indices = Vec::new();

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| format!("ZIP entry error: {e}"))?;
        let name = entry.name().to_string();
        if let Some(kind) = classify_archive_entry(&name) {
            if kind == "account" {
                let mut content = String::new();
                if entry.read_to_string(&mut content).is_ok() {
                    if let Ok(JsonValue::Array(arr)) = unwrap_ytd_json(&content) {
                        if let Some(first) = arr.first() {
                            let acc = first.get("account").unwrap_or(first);
                            account_username = acc
                                .get("username")
                                .and_then(|v| v.as_str())
                                .map(str::to_string);
                            account_display_name = acc
                                .get("accountDisplayName")
                                .and_then(|v| v.as_str())
                                .map(str::to_string);
                        }
                    }
                }
            } else {
                target_indices.push((i, name, kind));
            }
        }
    }

    let total_files = target_indices.len();
    let mut imported_count = 0i64;
    let mut duplicate_count = 0i64;
    let mut skipped_count = 0i64;
    let mut error_count = 0i64;
    let mut notes = Vec::new();

    for (idx, (zip_idx, name, kind)) in target_indices.iter().enumerate() {
        let _ = app.emit(
            "import_progress",
            ImportProgress {
                run_id: run_id.clone(),
                stage: format!("Parsing {name}"),
                processed_files: idx,
                total_files,
                imported_count,
                skipped_count,
                duplicate_count,
            },
        );

        let mut entry = match archive.by_index(*zip_idx) {
            Ok(e) => e,
            Err(e) => {
                error_count += 1;
                notes.push(format!("{name}: {e}"));
                continue;
            }
        };

        let mut content = String::new();
        if let Err(e) = entry.read_to_string(&mut content) {
            error_count += 1;
            notes.push(format!("{name}: {e}"));
            continue;
        }

        match unwrap_ytd_json(&content) {
            Ok(JsonValue::Array(items)) => {
                let mut batch = Vec::new();
                for (item_idx, item) in items.iter().enumerate() {
                    match parse_archive_item(
                        kind,
                        item,
                        item_idx,
                        &started_at,
                        account_username.as_deref(),
                        account_display_name.as_deref(),
                    ) {
                        Some(ev) => batch.push(ev),
                        None => skipped_count += 1,
                    }
                }
                for chunk in batch.chunks(1000) {
                    let (ack, dups) = db.insert_events_tx(chunk)?;
                    imported_count += ack.len() as i64;
                    duplicate_count += dups.len() as i64;
                }
                notes.push(format!("Processed {name}"));
            }
            Ok(_) => {
                skipped_count += 1;
                notes.push(format!("{name}: Expected JSON array"));
            }
            Err(e) => {
                error_count += 1;
                notes.push(format!("{name}: {e}"));
            }
        }
    }

    let run = ImportRun {
        id: run_id.clone(),
        archive_name,
        started_at,
        finished_at: Some(Utc::now().to_rfc3339()),
        imported_count,
        skipped_count,
        duplicate_count,
        error_count,
        status: if error_count > 0 && imported_count == 0 {
            "failed".to_string()
        } else {
            "completed".to_string()
        },
        notes: if notes.is_empty() {
            Some("No supported like/following/bookmark files found in ZIP".to_string())
        } else {
            Some(notes.join(" | "))
        },
    };

    db.record_import_run(&run)?;
    let _ = app.emit(
        "import_progress",
        ImportProgress {
            run_id,
            stage: "Completed".to_string(),
            processed_files: total_files,
            total_files,
            imported_count,
            skipped_count,
            duplicate_count,
        },
    );
    let _ = app.emit("activities_updated", true);
    Ok(run)
}

fn classify_archive_entry(path: &str) -> Option<&'static str> {
    let file = path.replace('\\', "/");
    let base = file.split('/').last()?.to_ascii_lowercase();
    if !(base.ends_with(".js") || base.ends_with(".json")) {
        return None;
    }
    let stem = base.trim_end_matches(".json").trim_end_matches(".js");
    let prefix = stem.split(".part").next().unwrap_or(stem);
    match prefix {
        "like" | "likes" => Some("like"),
        "following" => Some("following"),
        "bookmark" | "bookmarks" => Some("bookmark"),
        "account" => Some("account"),
        _ => None,
    }
}

fn unwrap_ytd_json(raw: &str) -> Result<JsonValue, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Empty file".to_string());
    }
    let body = if trimmed.starts_with('[') || trimmed.starts_with('{') {
        trimmed
    } else if let Some(eq_idx) = trimmed.find('=') {
        trimmed[eq_idx + 1..].trim()
    } else {
        return Err("Unrecognized JS/JSON archive format".to_string());
    };
    let clean = body.trim_end_matches(';').trim();
    serde_json::from_str::<JsonValue>(clean).map_err(|e| format!("JSON parse error: {e}"))
}

fn parse_archive_item(
    kind: &str,
    item: &JsonValue,
    idx: usize,
    captured_at: &str,
    account_username: Option<&str>,
    account_display_name: Option<&str>,
) -> Option<ActivityEvent> {
    match kind {
        "like" => {
            let obj = item.get("like").unwrap_or(item);
            let expanded_url = obj.get("expandedUrl").and_then(|v| v.as_str()).map(str::to_string);
            let tweet_id = obj
                .get("tweetId")
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .or_else(|| expanded_url.as_deref().and_then(extract_post_id));
            if tweet_id.is_none() && expanded_url.is_none() {
                return None;
            }
            let post_url = normalize_tweet_url(tweet_id.as_deref(), expanded_url.as_deref());
            let author_handle = expanded_url.as_deref().and_then(extract_handle_from_url);
            let full_text = obj.get("fullText").and_then(|v| v.as_str()).map(str::to_string);
            let key_part = tweet_id.clone().unwrap_or_else(|| idx.to_string());

            Some(ActivityEvent {
                id: format!("arch_like_{key_part}"),
                platform: "x".to_string(),
                event_type: "like".to_string(),
                source_origin: "archive_import".to_string(),
                account_username: account_username.map(str::to_string),
                account_display_name: account_display_name.map(str::to_string),
                post_id: tweet_id,
                post_url,
                post_text: full_text,
                post_author_handle: author_handle,
                post_author_name: None,
                target_username: None,
                target_display_name: None,
                target_url: None,
                activity_at: None,
                captured_at: captured_at.to_string(),
                source_browser: Some("x_archive".to_string()),
                dedupe_key: format!("archive:like:post:{key_part}"),
                raw_meta: None,
            })
        }
        "following" => {
            let obj = item.get("following").unwrap_or(item);
            let account_id = obj.get("accountId").and_then(|v| v.as_str()).map(str::to_string);
            let user_link = obj.get("userLink").and_then(|v| v.as_str()).map(str::to_string);
            let username = obj
                .get("screenName")
                .or_else(|| obj.get("username"))
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .or_else(|| user_link.as_deref().and_then(extract_handle_from_url));
            if account_id.is_none() && username.is_none() && user_link.is_none() {
                return None;
            }
            let target_url = user_link
                .filter(|u| u.starts_with("http://") || u.starts_with("https://"))
                .or_else(|| username.as_ref().map(|u| format!("https://x.com/{u}")))
                .or_else(|| account_id.as_ref().map(|id| format!("https://x.com/i/user/{id}")));
            let key_part = username
                .as_ref()
                .map(|u| u.to_ascii_lowercase())
                .or_else(|| account_id.clone())
                .unwrap_or_else(|| idx.to_string());

            Some(ActivityEvent {
                id: format!("arch_follow_{key_part}"),
                platform: "x".to_string(),
                event_type: "follow".to_string(),
                source_origin: "archive_import".to_string(),
                account_username: account_username.map(str::to_string),
                account_display_name: account_display_name.map(str::to_string),
                post_id: None,
                post_url: None,
                post_text: None,
                post_author_handle: None,
                post_author_name: None,
                target_username: username,
                target_display_name: None,
                target_url,
                activity_at: None,
                captured_at: captured_at.to_string(),
                source_browser: Some("x_archive".to_string()),
                dedupe_key: format!("archive:follow:user:{key_part}"),
                raw_meta: account_id.map(|id| format!("{{\"accountId\":\"{id}\"}}")),
            })
        }
        "bookmark" => {
            let obj = item.get("bookmark").unwrap_or(item);
            let expanded_url = obj
                .get("expandedUrl")
                .or_else(|| obj.get("url"))
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let tweet_id = obj
                .get("tweetId")
                .or_else(|| obj.get("id_str"))
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .or_else(|| expanded_url.as_deref().and_then(extract_post_id));
            if tweet_id.is_none() && expanded_url.is_none() {
                return None;
            }
            let post_url = normalize_tweet_url(tweet_id.as_deref(), expanded_url.as_deref());
            let author_handle = obj
                .get("authorHandle")
                .and_then(|v| v.as_str())
                .map(str::to_string)
                .or_else(|| expanded_url.as_deref().and_then(extract_handle_from_url));
            let full_text = obj
                .get("fullText")
                .or_else(|| obj.get("text"))
                .and_then(|v| v.as_str())
                .map(str::to_string);
            let key_part = tweet_id.clone().unwrap_or_else(|| idx.to_string());

            Some(ActivityEvent {
                id: format!("arch_bm_{key_part}"),
                platform: "x".to_string(),
                event_type: "bookmark".to_string(),
                source_origin: "archive_import".to_string(),
                account_username: account_username.map(str::to_string),
                account_display_name: account_display_name.map(str::to_string),
                post_id: tweet_id,
                post_url,
                post_text: full_text,
                post_author_handle: author_handle,
                post_author_name: None,
                target_username: None,
                target_display_name: None,
                target_url: None,
                activity_at: None,
                captured_at: captured_at.to_string(),
                source_browser: Some("x_archive".to_string()),
                dedupe_key: format!("archive:bookmark:post:{key_part}"),
                raw_meta: None,
            })
        }
        _ => None,
    }
}

fn normalize_tweet_url(tweet_id: Option<&str>, expanded: Option<&str>) -> Option<String> {
    if let Some(u) = expanded {
        if u.starts_with("https://x.com/") || u.starts_with("https://twitter.com/") {
            return Some(u.to_string());
        }
    }
    tweet_id.map(|id| format!("https://x.com/i/web/status/{id}"))
}

fn extract_post_id(url: &str) -> Option<String> {
    let idx = url.find("/status/")?;
    let rest = &url[idx + 8..];
    let digits: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() { None } else { Some(digits) }
}

fn extract_handle_from_url(url: &str) -> Option<String> {
    let rest = url
        .strip_prefix("https://x.com/")
        .or_else(|| url.strip_prefix("https://twitter.com/"))
        .or_else(|| url.strip_prefix("http://x.com/"))
        .or_else(|| url.strip_prefix("http://twitter.com/"))?;
    let seg = rest.split(['/', '?']).next()?;
    if seg.is_empty() || seg.eq_ignore_ascii_case("i") || seg.eq_ignore_ascii_case("intent") {
        None
    } else {
        Some(seg.to_string())
    }
}

fn build_filter_clause(filter: &ActivityFilter) -> (String, Vec<Value>) {
    let mut clauses = Vec::new();
    let mut values = Vec::new();

    if filter.platform != "all" && !filter.platform.trim().is_empty() {
        clauses.push("LOWER(COALESCE(platform, 'x')) = ?".to_string());
        values.push(Value::Text(filter.platform.trim().to_ascii_lowercase()));
    }
    if filter.event_type != "all" && !filter.event_type.is_empty() {
        clauses.push("event_type = ?".to_string());
        values.push(Value::Text(filter.event_type.clone()));
    }
    if filter.source_origin != "all" && !filter.source_origin.is_empty() {
        clauses.push("source_origin = ?".to_string());
        values.push(Value::Text(filter.source_origin.clone()));
    }
    let uname = filter.username.trim().trim_start_matches('@').to_ascii_lowercase();
    if !uname.is_empty() {
        let pat = format!("%{uname}%");
        clauses.push(
            "(LOWER(COALESCE(post_author_handle,'')) LIKE ? OR LOWER(COALESCE(target_username,'')) LIKE ? OR LOWER(COALESCE(account_username,'')) LIKE ?)"
                .to_string(),
        );
        values.push(Value::Text(pat.clone()));
        values.push(Value::Text(pat.clone()));
        values.push(Value::Text(pat));
    }
    if !filter.date_from.trim().is_empty() {
        clauses.push("COALESCE(activity_at, captured_at) >= ?".to_string());
        values.push(Value::Text(format!("{}T00:00:00.000Z", filter.date_from.trim())));
    }
    if !filter.date_to.trim().is_empty() {
        clauses.push("COALESCE(activity_at, captured_at) <= ?".to_string());
        values.push(Value::Text(format!("{}T23:59:59.999Z", filter.date_to.trim())));
    }
    let q = filter.search.trim().to_ascii_lowercase();
    if !q.is_empty() {
        let pat = format!("%{q}%");
        clauses.push(
            "(LOWER(COALESCE(post_text,'')) LIKE ? OR LOWER(COALESCE(post_author_handle,'')) LIKE ? OR LOWER(COALESCE(target_username,'')) LIKE ? OR LOWER(COALESCE(post_id,'')) LIKE ? OR LOWER(event_type) LIKE ? OR LOWER(COALESCE(platform,'x')) LIKE ?)"
                .to_string(),
        );
        for _ in 0..6 {
            values.push(Value::Text(pat.clone()));
        }
    }

    if clauses.is_empty() {
        (String::new(), values)
    } else {
        (format!("WHERE {}", clauses.join(" AND ")), values)
    }
}

fn map_activity_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<ActivityEvent> {
    Ok(ActivityEvent {
        id: row.get(0)?,
        platform: row.get(1)?,
        event_type: row.get(2)?,
        source_origin: row.get(3)?,
        account_username: row.get(4)?,
        account_display_name: row.get(5)?,
        post_id: row.get(6)?,
        post_url: row.get(7)?,
        post_text: row.get(8)?,
        post_author_handle: row.get(9)?,
        post_author_name: row.get(10)?,
        target_username: row.get(11)?,
        target_display_name: row.get(12)?,
        target_url: row.get(13)?,
        activity_at: row.get(14)?,
        captured_at: row.get(15)?,
        source_browser: row.get(16)?,
        dedupe_key: row.get(17)?,
        raw_meta: row.get(18)?,
    })
}

fn table_has_column(conn: &Connection, table: &str, col_name: &str) -> Result<bool, String> {
    let pragma = format!("PRAGMA table_info({table})");
    let mut stmt = conn
        .prepare(&pragma)
        .map_err(|e| format!("Failed inspecting schema for {table}: {e}"))?;
    let rows = stmt
        .query_map([], |r| r.get::<_, String>(1))
        .map_err(|e| format!("Failed reading schema columns for {table}: {e}"))?;
    for row in rows {
        if let Ok(name) = row {
            if name.eq_ignore_ascii_case(col_name) {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

fn normalize_platform(raw: &str) -> String {
    let trimmed = raw.trim().to_ascii_lowercase();
    if trimmed.is_empty() {
        "x".to_string()
    } else {
        trimmed.chars().take(32).collect()
    }
}

fn is_valid_event_type(s: &str) -> bool {
    matches!(s, "like" | "unlike" | "bookmark" | "unbookmark" | "follow" | "unfollow")
}

fn is_valid_origin(s: &str) -> bool {
    matches!(s, "live_extension" | "archive_import")
}
