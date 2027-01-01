use crate::models::{
    ActivityEvent, ActivityFilter, ActivityPage, ActivityStats, CaptionBackfillResult,
    CaptionBackfillStatus, DatabaseInfo, DeduplicateResult, ImportProgress, ImportRun,
    MissingXCaptionSummary, MissingXPostTarget, RebuildAccountState, RebuildActionBudgets,
    RebuildBudgetUsage, RebuildBudgetWindow, RebuildCheckpointPayload, RebuildCounts, RebuildEta,
    RebuildItem, RebuildNextResponse, RebuildOptionsPatch, RebuildPreview, RebuildRun, RebuildScope,
    RebuildState, RebuildVerifiedTimestamps, XCaptionUpdate,
};
use chrono::Utc;
use rusqlite::{params, params_from_iter, types::Value, Connection};
use serde_json::Value as JsonValue;
use std::collections::{BTreeSet, HashMap};
use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex,
};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use zip::ZipArchive;

const INSERT_ACTIVITY_SQL: &str = "INSERT INTO activities (
        id, platform, event_type, source_origin, account_username, account_display_name,
        post_id, post_url, post_text, post_author_handle, post_author_name,
        target_username, target_display_name, target_url,
        activity_at, captured_at, source_browser, dedupe_key, raw_meta
    ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19)
    ON CONFLICT DO NOTHING";

fn insert_activity(stmt: &mut rusqlite::Statement<'_>, ev: &ActivityEvent, platform: &str) -> rusqlite::Result<usize> {
    stmt.execute(params![
        ev.id,
        platform,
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
}

pub struct Database {
    pub path: PathBuf,
    conn: Mutex<Connection>,
    fts_ready: AtomicBool,
}

impl Database {
    pub fn open(app_dir: &Path) -> Result<Self, String> {
        fs::create_dir_all(app_dir).map_err(|e| format!("Failed to create data dir: {e}"))?;
        let db_path = app_dir.join("activity.db");
        let mut conn = Connection::open(&db_path).map_err(|e| format!("SQLite open failed: {e}"))?;
        let _ = conn.busy_timeout(Duration::from_millis(5000));

        let _ = conn
            .pragma_update_and_check(None, "journal_mode", "WAL", |row| row.get::<_, String>(0))
            .map_err(|e| format!("Failed setting journal_mode=WAL: {e}"))?;
        conn.pragma_update(None, "synchronous", "NORMAL")
            .map_err(|e| format!("Failed setting synchronous=NORMAL: {e}"))?;
        conn.pragma_update(None, "foreign_keys", "ON")
            .map_err(|e| format!("Failed setting foreign_keys=ON: {e}"))?;
        conn.pragma_update(None, "temp_store", "MEMORY")
            .map_err(|e| format!("Failed setting temp_store=MEMORY: {e}"))?;
        conn.pragma_update(None, "cache_size", -1024i64)
            .map_err(|e| format!("Failed setting cache_size=-1024: {e}"))?;

        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS activities (
                id TEXT PRIMARY KEY,
                platform TEXT NOT NULL DEFAULT 'x',
                event_type TEXT NOT NULL CHECK(event_type IN ('like','unlike','dislike','undislike','bookmark','unbookmark','follow','unfollow','comment','rating','review','interest','collection','share','repost','unrepost','track')),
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
            INSERT OR IGNORE INTO sync_state (id, pending_count) VALUES (1, 0);

            CREATE TABLE IF NOT EXISTS rebuild_runs (
                id TEXT PRIMARY KEY,
                status TEXT NOT NULL,
                destination_handle TEXT NOT NULL,
                pacing_preset TEXT NOT NULL DEFAULT 'standard',
                ignore_rate_limit_guardrails INTEGER NOT NULL DEFAULT 0,
                scope_json TEXT NOT NULL,
                pause_reason TEXT,
                pause_detail TEXT,
                next_allowed_at TEXT,
                avg_follow_ms INTEGER NOT NULL DEFAULT 5500,
                avg_post_ms INTEGER NOT NULL DEFAULT 4500,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL,
                completed_at TEXT
            );

            CREATE TABLE IF NOT EXISTS rebuild_items (
                id TEXT PRIMARY KEY,
                run_id TEXT NOT NULL,
                seq_order INTEGER NOT NULL,
                action_type TEXT NOT NULL,
                target_key TEXT NOT NULL,
                target_handle TEXT,
                post_id TEXT,
                target_url TEXT NOT NULL,
                source_origin TEXT NOT NULL,
                source_event_at TEXT,
                status TEXT NOT NULL,
                attempt_count INTEGER NOT NULL DEFAULT 0,
                duration_ms INTEGER,
                last_error TEXT,
                verified_at TEXT,
                updated_at TEXT NOT NULL,
                UNIQUE(run_id, target_key),
                FOREIGN KEY(run_id) REFERENCES rebuild_runs(id) ON DELETE CASCADE
            );
            CREATE INDEX IF NOT EXISTS idx_rebuild_items_run_seq
                ON rebuild_items(run_id, seq_order);
            CREATE INDEX IF NOT EXISTS idx_rebuild_items_run_status
                ON rebuild_items(run_id, status);
            CREATE INDEX IF NOT EXISTS idx_rebuild_items_verified
                ON rebuild_items(action_type, verified_at);",
        )
        .map_err(|e| format!("Schema migration failed: {e}"))?;

        if !table_has_column(&conn, "activities", "platform")? {
            conn.execute(
                "ALTER TABLE activities ADD COLUMN platform TEXT NOT NULL DEFAULT 'x'",
                [],
            )
            .map_err(|e| format!("Failed migrating platform column: {e}"))?;
        }

        migrate_activities_check_constraint(&mut conn)?;

        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_activities_platform ON activities(platform)",
            [],
        )
        .map_err(|e| format!("Failed creating platform index: {e}"))?;

        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_discord_relationship_target ON activities(target_url)
             WHERE platform = 'discord' AND event_type IN ('follow', 'unfollow')",
            [],
        ).map_err(|e| format!("Failed creating Discord relationship index: {e}"))?;

        let fts_ready = init_or_repair_fts(&conn);

        Ok(Self {
            path: db_path,
            conn: Mutex::new(conn),
            fts_ready: AtomicBool::new(fts_ready),
        })
    }

    pub fn shrink_memory(&self) {
        if let Ok(conn) = self.conn.lock() {
            let _ = conn.execute_batch("PRAGMA shrink_memory;");
            let _ = conn.query_row("PRAGMA wal_checkpoint(PASSIVE)", [], |_| Ok(()));
        }
    }

    pub fn discord_management_message(&self, id: &str) -> Result<ActivityEvent, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned.".to_owned())?;
        conn.query_row(
            "SELECT id, platform, event_type, source_origin, account_username, account_display_name,
                    post_id, post_url, post_text, post_author_handle, post_author_name,
                    target_username, target_display_name, target_url, activity_at, captured_at,
                    source_browser, dedupe_key, raw_meta
             FROM activities WHERE id = ?1 AND platform = 'discord' AND event_type = 'comment'",
            [id], map_activity_row,
        ).map_err(|err| format!("Discord message lookup failed: {err}"))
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
                    INSERT_ACTIVITY_SQL,
                )
                .map_err(|e| format!("Prepare failed: {e}"))?;

            let mut enrich_stmt = tx
                .prepare_cached(
                    "UPDATE activities
                     SET post_text = COALESCE(NULLIF(post_text, ''), ?1),
                         post_author_handle = COALESCE(NULLIF(post_author_handle, ''), ?2),
                         account_username = COALESCE(NULLIF(account_username, ''), ?3),
                         raw_meta = COALESCE(raw_meta, ?4)
                     WHERE dedupe_key = ?5
                       AND (post_text IS NULL OR post_text = '' OR post_author_handle IS NULL OR post_author_handle = '' OR account_username IS NULL OR account_username = '' OR raw_meta IS NULL)",
                )
                .map_err(|e| format!("Enrich prepare failed: {e}"))?;

            let mut enrich_by_id_stmt = tx
                .prepare_cached(
                    "UPDATE activities
                     SET post_text = COALESCE(NULLIF(post_text, ''), ?1),
                         post_author_handle = COALESCE(NULLIF(post_author_handle, ''), ?2),
                         account_username = COALESCE(NULLIF(account_username, ''), ?3),
                         raw_meta = COALESCE(raw_meta, ?4)
                     WHERE id = ?5
                       AND (post_text IS NULL OR post_text = '' OR post_author_handle IS NULL OR post_author_handle = '' OR account_username IS NULL OR account_username = '' OR raw_meta IS NULL)",
                )
                .map_err(|e| format!("Enrich-by-id prepare failed: {e}"))?;

            let mut enrich_imdb_title = tx.prepare_cached(
                "UPDATE activities SET post_text = ?1 || CASE
                   WHEN substr(post_text, length(post_id) + 1, 3) = ' · '
                     THEN substr(post_text, length(post_id) + 1)
                   WHEN event_type = 'rating' AND json_valid(raw_meta)
                     AND json_type(raw_meta, '$.rating') = 'integer'
                     THEN ' · ' || json_extract(raw_meta, '$.rating') || '/10'
                   ELSE '' END
                 WHERE platform = 'imdb' AND post_id = ?2
                   AND (post_text IS NULL OR post_text = '' OR post_text = post_url OR post_text = post_id
                     OR substr(post_text, 1, length(post_id) + 3) = post_id || ' · ')",
            ).map_err(|e| format!("IMDb title repair prepare failed: {e}"))?;

            let mut community_snapshot_state = tx.prepare_cached(
                "SELECT event_type, id FROM activities
                 WHERE platform = ?1 AND LOWER(account_username) = LOWER(?2) AND post_id = ?3
                   AND event_type IN (?4, ?5)
                   AND (?1 != 'instagram' OR json_extract(CASE WHEN json_valid(raw_meta) THEN raw_meta ELSE '{}' END, '$.group') IS NULL)
                 ORDER BY captured_at DESC, rowid DESC LIMIT 1",
            ).map_err(|e| format!("Community snapshot state prepare failed: {e}"))?;

            let mut latest_post_state_stmt = tx
                .prepare_cached(
                    "SELECT id, event_type
                     FROM activities
                     WHERE LOWER(COALESCE(platform, 'x')) = ?1
                       AND post_id = ?2
                       AND event_type IN (?3, ?4)
                     ORDER BY COALESCE(activity_at, captured_at) DESC, rowid DESC
                     LIMIT 1",
                )
                .map_err(|e| format!("Latest post state prepare failed: {e}"))?;

            let mut latest_follow_state_stmt = tx
                .prepare_cached(
                    "SELECT id, event_type
                     FROM activities
                     WHERE LOWER(COALESCE(platform, 'x')) = ?1
                       AND LOWER(COALESCE(target_username, '')) = ?2
                       AND event_type IN ('follow', 'unfollow')
                     ORDER BY COALESCE(activity_at, captured_at) DESC, rowid DESC
                     LIMIT 1",
                )
                .map_err(|e| format!("Latest follow state prepare failed: {e}"))?;

            let mut discord_friend_state = tx.prepare_cached(
                "SELECT event_type FROM activities
                 WHERE platform = 'discord' AND event_type IN ('follow', 'unfollow') AND target_url = ?1
                   AND CASE WHEN json_valid(raw_meta) THEN json_extract(raw_meta, '$.accountId') END = ?2
                 ORDER BY COALESCE(activity_at, captured_at) DESC, rowid DESC LIMIT 1",
            ).map_err(|e| format!("Discord friend state prepare failed: {e}"))?;

            for ev in events {
                if !is_valid_event_type(&ev.event_type) || !is_valid_origin(&ev.source_origin) {
                    continue;
                }
                let normalized_platform = normalize_platform(&ev.platform);

                if normalized_platform == "discord" && ev.event_type == "follow" {
                    if let Some(meta) = ev.raw_meta.as_deref().and_then(|meta| serde_json::from_str::<JsonValue>(meta).ok()) {
                        if meta["snapshot"].as_bool() == Some(true) {
                            let prior = discord_friend_state.query_row(
                                params![ev.target_url, meta["accountId"].as_str()],
                                |row| row.get::<_, String>(0),
                            ).ok();
                            if prior.as_deref() == Some("follow") {
                                duplicate_ids.push(ev.id.clone());
                                continue;
                            }
                        }
                    }
                }

                let instagram_snapshot = normalized_platform == "instagram" && ev.dedupe_key.starts_with("history:") &&
                    ev.raw_meta.as_deref().and_then(|raw| serde_json::from_str::<JsonValue>(raw).ok())
                        .is_some_and(|meta| meta["group"].is_null());
                if instagram_snapshot || (ev.dedupe_key.starts_with("sync:") && matches!(normalized_platform.as_str(), "reddit" | "github")) {
                    if let (Some(account), Some(post_id)) = (ev.account_username.as_deref(), ev.post_id.as_deref()) {
                        let (first, second) = match ev.event_type.as_str() {
                            "like" => ("like", "unlike"),
                            "dislike" => ("dislike", "undislike"),
                            "bookmark" => ("bookmark", "unbookmark"),
                            "repost" => ("repost", "unrepost"),
                            "follow" => ("follow", "unfollow"),
                            _ => ("", ""),
                        };
                        if !first.is_empty() {
                            let state = community_snapshot_state.query_row(
                                params![normalized_platform, account, post_id, first, second],
                                |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)),
                            ).ok();
                            if let Some((event_type, id)) = state {
                                if event_type == ev.event_type {
                                    enrich_by_id_stmt.execute(params![ev.post_text, ev.post_author_handle,
                                        ev.account_username, ev.raw_meta, id]).map_err(|err| err.to_string())?;
                                    duplicate_ids.push(ev.id.clone());
                                    continue;
                                }
                            }
                        }
                    }
                }

                if ev.dedupe_key.starts_with("sync:") && !matches!(normalized_platform.as_str(), "reddit" | "github") {
                    let existing_match: Option<(String, String)> = match ev.event_type.as_str() {
                        "like" | "bookmark" => {
                            if let Some(pid) = ev.post_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                                let opp = if ev.event_type == "like" { "unlike" } else { "unbookmark" };
                                latest_post_state_stmt
                                    .query_row(
                                        params![normalized_platform, pid, ev.event_type, opp],
                                        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                                    )
                                    .ok()
                            } else {
                                None
                            }
                        }
                        "follow" => {
                            if let Some(uname) = ev
                                .target_username
                                .as_deref()
                                .map(|s| s.trim().trim_start_matches('@').to_ascii_lowercase())
                                .filter(|s| !s.is_empty())
                            {
                                latest_follow_state_stmt
                                    .query_row(
                                        params![normalized_platform, uname],
                                        |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)),
                                    )
                                    .ok()
                            } else {
                                None
                            }
                        }
                        _ => None,
                    };

                    if let Some((existing_id, existing_type)) = existing_match {
                        if existing_type == ev.event_type {
                            if ev.post_text.is_some()
                                || ev.post_author_handle.is_some()
                                || ev.account_username.is_some()
                                || ev.raw_meta.is_some()
                            {
                                let _ = enrich_by_id_stmt.execute(params![
                                    ev.post_text,
                                    ev.post_author_handle,
                                    ev.account_username,
                                    ev.raw_meta,
                                    existing_id,
                                ]);
                            }
                            duplicate_ids.push(ev.id.clone());
                            continue;
                        }
                    }
                }

                let changed = insert_activity(&mut stmt, ev, &normalized_platform)
                    .map_err(|e| format!("Insert failed: {e}"))?;

                if normalized_platform == "imdb" {
                    if let (Some(id), Some(meta)) = (&ev.post_id, &ev.raw_meta) {
                        if let Ok(metadata) = serde_json::from_str::<JsonValue>(meta) {
                            if let Some(title) = metadata["mediaTitle"].as_str().map(str::trim)
                                .filter(|title| !title.is_empty() && title.len() <= 1000 && *title != id && !title.starts_with("http"))
                            {
                                enrich_imdb_title.execute(params![title, id])
                                    .map_err(|e| format!("IMDb title repair failed: {e}"))?;
                            }
                        }
                    }
                }

                if changed > 0 {
                    ack_ids.push(ev.id.clone());
                } else {
                    if ev.post_text.is_some()
                        || ev.post_author_handle.is_some()
                        || ev.account_username.is_some()
                        || ev.raw_meta.is_some()
                    {
                        let _ = enrich_stmt.execute(params![
                            ev.post_text,
                            ev.post_author_handle,
                            ev.account_username,
                            ev.raw_meta,
                            ev.dedupe_key,
                        ]);
                    }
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
        let _ = self.update_pending_count_checked(pending_count, browser, extension_id)?;
        Ok(())
    }

    pub fn update_pending_count_checked(
        &self,
        pending_count: i64,
        browser: Option<&str>,
        extension_id: Option<&str>,
    ) -> Result<bool, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let next_pending = pending_count.max(0);
        let prev_pending: i64 = conn
            .query_row("SELECT pending_count FROM sync_state WHERE id = 1", [], |r| r.get(0))
            .unwrap_or(-1);
        conn.execute(
            "UPDATE sync_state
             SET pending_count = ?1,
                 last_browser = COALESCE(?2, last_browser),
                 last_extension_id = COALESCE(?3, last_extension_id)
             WHERE id = 1",
            params![next_pending, browser, extension_id],
        )
        .map_err(|e| format!("Failed updating pending_count: {e}"))?;
        Ok(prev_pending != next_pending)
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
                    COALESCE(SUM(CASE WHEN event_type = 'dislike' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN event_type = 'undislike' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN event_type = 'bookmark' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN event_type = 'unbookmark' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN event_type = 'follow' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN event_type = 'unfollow' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN event_type = 'comment' THEN 1 ELSE 0 END), 0),
                    COUNT(*),
                    COALESCE(SUM(CASE WHEN source_origin = 'archive_import' THEN 1 ELSE 0 END), 0),
                    COALESCE(SUM(CASE WHEN source_origin = 'live_extension' THEN 1 ELSE 0 END), 0)
                 FROM activities",
                [],
                |row| {
                    Ok(ActivityStats {
                        total_likes: row.get(0)?,
                        total_unlikes: row.get(1)?,
                        total_dislikes: row.get(2)?,
                        total_undislikes: row.get(3)?,
                        total_bookmarks: row.get(4)?,
                        total_unbookmarks: row.get(5)?,
                        total_follows: row.get(6)?,
                        total_unfollows: row.get(7)?,
                        total_comments: row.get(8)?,
                        total_records: row.get(9)?,
                        archive_records: row.get(10)?,
                        live_records: row.get(11)?,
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
        let use_fts = self.fts_ready.load(Ordering::Relaxed);
        let (where_sql, values) = build_filter_clause(filter, use_fts);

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
        let use_fts = self.fts_ready.load(Ordering::Relaxed);
        let (where_sql, values) = match filter {
            Some(f) => build_filter_clause(f, use_fts),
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

    pub fn delete_activities(&self, ids: &[String]) -> Result<Vec<ActivityEvent>, String> {
        let mut conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_owned())?;
        let tx = conn.transaction().map_err(|err| err.to_string())?;
        let mut removed = Vec::new();
        {
            let mut stmt = tx.prepare_cached(
                "DELETE FROM activities WHERE id = ?1
                 RETURNING id, platform, event_type, source_origin, account_username, account_display_name,
                     post_id, post_url, post_text, post_author_handle, post_author_name, target_username,
                     target_display_name, target_url, activity_at, captured_at, source_browser, dedupe_key, raw_meta",
            ).map_err(|err| err.to_string())?;
            for id in ids {
                let mut rows = stmt.query([id]).map_err(|err| err.to_string())?;
                if let Some(row) = rows.next().map_err(|err| err.to_string())? {
                    removed.push(map_activity_row(row).map_err(|err| err.to_string())?);
                    rows.next().map_err(|err| err.to_string())?;
                }
            }
        }
        tx.commit().map_err(|err| err.to_string())?;
        Ok(removed)
    }

    pub fn undo_activity_deletion(&self, events: &[ActivityEvent]) -> Result<usize, String> {
        let mut conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_owned())?;
        let tx = conn.transaction().map_err(|err| err.to_string())?;
        let mut count = 0;
        {
            let mut stmt = tx.prepare_cached(INSERT_ACTIVITY_SQL).map_err(|err| err.to_string())?;
            for event in events {
                count += insert_activity(&mut stmt, event, &event.platform).map_err(|err| err.to_string())?;
            }
        }
        tx.commit().map_err(|err| err.to_string())?;
        Ok(count)
    }

    pub fn deduplicate_all_activities(&self) -> Result<DeduplicateResult, String> {
        let started = std::time::Instant::now();
        let mut conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let tx = conn
            .transaction()
            .map_err(|e| format!("Deduplicate tx start failed: {e}"))?;

        let mut undo_max_ts: HashMap<String, i64> = HashMap::new();
        {
            let mut undo_stmt = tx
                .prepare(
                    "SELECT platform, event_type, post_id, post_url, post_author_handle,
                            target_username, target_url, COALESCE(activity_at, captured_at)
                     FROM activities
                     WHERE event_type IN ('unlike', 'unbookmark', 'unfollow', 'undislike')",
                )
                .map_err(|e| format!("Undo scan prepare failed: {e}"))?;
            let undo_rows = undo_stmt
                .query_map([], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, Option<String>>(2)?,
                        r.get::<_, Option<String>>(3)?,
                        r.get::<_, Option<String>>(4)?,
                        r.get::<_, Option<String>>(5)?,
                        r.get::<_, Option<String>>(6)?,
                        r.get::<_, String>(7)?,
                    ))
                })
                .map_err(|e| format!("Undo scan failed: {e}"))?;

            for row in undo_rows {
                let (platform, event_type, post_id, post_url, post_author_handle, target_username, target_url, ts_str) =
                    row.map_err(|e| format!("Undo row decode failed: {e}"))?;
                let pos_type = match event_type.as_str() {
                    "unlike" => "like",
                    "unbookmark" => "bookmark",
                    "unfollow" => "follow",
                    "undislike" => "dislike",
                    _ => continue,
                };
                let key = build_canonical_dedupe_key(
                    "",
                    &platform,
                    pos_type,
                    post_id.as_deref(),
                    post_url.as_deref(),
                    post_author_handle.as_deref(),
                    None,
                    target_username.as_deref(),
                    target_url.as_deref(),
                );
                if key.starts_with("id:") {
                    continue;
                }
                let ts_ms = parse_rfc3339_millis(&ts_str);
                undo_max_ts
                    .entry(key)
                    .and_modify(|prev| {
                        if ts_ms > *prev {
                            *prev = ts_ms;
                        }
                    })
                    .or_insert(ts_ms);
            }
        }

        let mut scanned_rows: i64 = 0;
        let mut survivors: HashMap<String, DedupeSurvivor> = HashMap::new();
        let mut delete_rowids: Vec<i64> = Vec::new();
        let mut duplicate_groups: i64 = 0;

        {
            let mut scan_stmt = tx
                .prepare(
                    "SELECT rowid, id, platform, event_type, source_origin,
                            account_username, account_display_name,
                            post_id, post_url, post_text, post_author_handle, post_author_name,
                            target_username, target_display_name, target_url,
                            activity_at, captured_at, source_browser, dedupe_key, raw_meta
                     FROM activities",
                )
                .map_err(|e| format!("Deduplicate scan prepare failed: {e}"))?;

            let rows = scan_stmt
                .query_map([], |r| {
                    Ok(DedupeSurvivor {
                        rowid: r.get(0)?,
                        id: r.get(1)?,
                        platform: r.get(2)?,
                        event_type: r.get(3)?,
                        source_origin: r.get(4)?,
                        account_username: r.get(5)?,
                        account_display_name: r.get(6)?,
                        post_id: r.get(7)?,
                        post_url: r.get(8)?,
                        post_text: r.get(9)?,
                        post_author_handle: r.get(10)?,
                        post_author_name: r.get(11)?,
                        target_username: r.get(12)?,
                        target_display_name: r.get(13)?,
                        target_url: r.get(14)?,
                        activity_at: r.get(15)?,
                        captured_at: r.get(16)?,
                        source_browser: r.get(17)?,
                        dedupe_key: r.get(18)?,
                        raw_meta: r.get(19)?,
                        has_activity_at: false,
                        origin_rank: 0,
                        effective_ts_ms: 0,
                        richness_score: 0,
                        dirty: false,
                        dup_count: 0,
                    })
                })
                .map_err(|e| format!("Deduplicate scan failed: {e}"))?;

            for row_res in rows {
                let mut cand = row_res.map_err(|e| format!("Deduplicate decode failed: {e}"))?;
                scanned_rows += 1;
                cand.finalize_scores();

                let key = build_canonical_dedupe_key(
                    &cand.id,
                    &cand.platform,
                    &cand.event_type,
                    cand.post_id.as_deref(),
                    cand.post_url.as_deref(),
                    cand.post_author_handle.as_deref(),
                    cand.post_text.as_deref(),
                    cand.target_username.as_deref(),
                    cand.target_url.as_deref(),
                );

                match survivors.get_mut(&key) {
                    None => {
                        survivors.insert(key, cand);
                    }
                    Some(existing) => {
                        if existing.dup_count == 0 {
                            duplicate_groups += 1;
                        }
                        let latest_undo = undo_max_ts.get(&key).copied();
                        if is_better_dedupe_survivor(&cand, existing, latest_undo) {
                            let prev_dup_count = existing.dup_count;
                            let prev_rowid = existing.rowid;
                            merge_dedupe_metadata(&mut cand, existing);
                            cand.dup_count = prev_dup_count + 1;
                            delete_rowids.push(prev_rowid);
                            *existing = cand;
                        } else {
                            merge_dedupe_metadata(existing, &cand);
                            existing.dup_count += 1;
                            delete_rowids.push(cand.rowid);
                        }
                    }
                }
            }
        }

        let mut enriched_count: i64 = 0;
        {
            let mut update_stmt = tx
                .prepare_cached(
                    "UPDATE activities
                     SET account_username = ?1,
                         account_display_name = ?2,
                         post_url = ?3,
                         post_text = ?4,
                         post_author_handle = ?5,
                         post_author_name = ?6,
                         target_username = ?7,
                         target_display_name = ?8,
                         target_url = ?9,
                         activity_at = ?10,
                         source_browser = ?11,
                         raw_meta = ?12
                     WHERE rowid = ?13",
                )
                .map_err(|e| format!("Prepare survivor enrich failed: {e}"))?;

            for surv in survivors.values() {
                if !surv.dirty {
                    continue;
                }
                update_stmt
                    .execute(params![
                        surv.account_username,
                        surv.account_display_name,
                        surv.post_url,
                        surv.post_text,
                        surv.post_author_handle,
                        surv.post_author_name,
                        surv.target_username,
                        surv.target_display_name,
                        surv.target_url,
                        surv.activity_at,
                        surv.source_browser,
                        surv.raw_meta,
                        surv.rowid,
                    ])
                    .map_err(|e| format!("Survivor enrich update failed: {e}"))?;
                enriched_count += 1;
            }
        }

        let deleted_count = delete_rowids.len() as i64;
        if !delete_rowids.is_empty() {
            if delete_rowids.len() <= 500 {
                let mut del_stmt = tx
                    .prepare_cached("DELETE FROM activities WHERE rowid = ?1")
                    .map_err(|e| format!("Prepare duplicate delete failed: {e}"))?;
                for rid in &delete_rowids {
                    del_stmt
                        .execute(params![rid])
                        .map_err(|e| format!("Duplicate delete failed: {e}"))?;
                }
            } else {
                tx.execute_batch(
                    "DROP TABLE IF EXISTS _memor_dedupe_del;
                     CREATE TEMP TABLE _memor_dedupe_del (rid INTEGER PRIMARY KEY);",
                )
                .map_err(|e| format!("Create temp dedupe table failed: {e}"))?;
                {
                    let mut ins_stmt = tx
                        .prepare_cached("INSERT OR IGNORE INTO _memor_dedupe_del (rid) VALUES (?1)")
                        .map_err(|e| format!("Prepare temp dedupe insert failed: {e}"))?;
                    for rid in &delete_rowids {
                        ins_stmt
                            .execute(params![rid])
                            .map_err(|e| format!("Temp dedupe insert failed: {e}"))?;
                    }
                }
                tx.execute_batch(
                    "DELETE FROM activities WHERE rowid IN (SELECT rid FROM _memor_dedupe_del);
                     DROP TABLE _memor_dedupe_del;",
                )
                .map_err(|e| format!("Bulk duplicate delete failed: {e}"))?;
            }
        }

        let remaining_rows: i64 = tx
            .query_row("SELECT COUNT(*) FROM activities", [], |r| r.get(0))
            .unwrap_or((scanned_rows - deleted_count).max(0));

        tx.commit()
            .map_err(|e| format!("Deduplicate commit failed: {e}"))?;

        Ok(DeduplicateResult {
            scanned_rows,
            duplicate_groups,
            deleted_count,
            enriched_count,
            remaining_rows,
            elapsed_ms: started.elapsed().as_millis() as u64,
        })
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

    pub fn platform_caption_targets(&self, platform: &str, after: &str) -> Result<Vec<(String, String)>, String> {
        let conn = self.conn.lock().map_err(|err| err.to_string())?;
        let mut stmt = conn.prepare(
            "SELECT id, post_url FROM activities WHERE platform = ?1 AND id > ?2
             AND event_type IN ('like','unlike','bookmark','unbookmark','repost','unrepost','share')
             AND post_url IS NOT NULL AND (post_text IS NULL OR trim(post_text) IN ('', post_url, 'Caption unavailable'))
             ORDER BY id LIMIT 200",
        ).map_err(|err| err.to_string())?;
        let rows = stmt.query_map(params![platform, after], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(|err| err.to_string())?;
        rows.collect::<Result<Vec<_>, _>>().map_err(|err| err.to_string())
    }

    pub fn update_platform_captions(&self, platform: &str, updates: &[(String, String)]) -> Result<usize, String> {
        let mut conn = self.conn.lock().map_err(|err| err.to_string())?;
        let tx = conn.transaction().map_err(|err| err.to_string())?;
        let mut count = 0;
        for (id, caption) in updates {
            let caption = caption.trim();
            if caption.is_empty() || caption.len() > 12_000 { continue; }
            count += tx.execute(
                "UPDATE activities SET post_text = ?1 WHERE platform = ?2 AND id = ?3
                 AND event_type IN ('like','unlike','bookmark','unbookmark','repost','unrepost','share')
                 AND ?1 != post_url AND (post_text IS NULL OR trim(post_text) IN ('', post_url, 'Caption unavailable'))",
                params![caption, platform, id],
            ).map_err(|err| err.to_string())?;
        }
        tx.commit().map_err(|err| err.to_string())?;
        Ok(count)
    }

    pub fn list_missing_x_caption_targets(
        &self,
        limit: usize,
        backfill_requested: bool,
    ) -> Result<MissingXCaptionSummary, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut stmt = conn
            .prepare(
                "SELECT post_id, post_url, post_text, post_author_handle
                 FROM activities
                 WHERE LOWER(COALESCE(platform, 'x')) = 'x'
                   AND event_type IN ('like', 'unlike', 'bookmark', 'unbookmark', 'comment')
                 ORDER BY COALESCE(activity_at, captured_at) DESC, id DESC",
            )
            .map_err(|e| format!("Failed querying X captions: {e}"))?;

        let rows = stmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, Option<String>>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, Option<String>>(3)?,
                ))
            })
            .map_err(|e| format!("Failed reading X caption rows: {e}"))?;

        let mut missing_rows = 0i64;
        let mut ordered_keys: Vec<String> = Vec::new();
        let mut groups: HashMap<String, MissingXPostTarget> = HashMap::new();

        for row in rows {
            let (post_id_raw, post_url_raw, post_text, author_handle) =
                row.map_err(|e| format!("Row decode failed: {e}"))?;
            if !is_missing_or_placeholder_x_caption(post_text.as_deref()) {
                continue;
            }
            let normalized_id = clean_numeric_post_id(post_id_raw.as_deref())
                .or_else(|| post_url_raw.as_deref().and_then(extract_post_id));
            let Some(post_url) = normalize_x_backfill_url(
                normalized_id.as_deref(),
                post_url_raw.as_deref(),
                author_handle.as_deref(),
            ) else {
                continue;
            };

            missing_rows += 1;
            let key = match &normalized_id {
                Some(id) => format!("id:{id}"),
                None => format!("url:{}", post_url.to_ascii_lowercase()),
            };
            if let Some(existing) = groups.get_mut(&key) {
                existing.row_count += 1;
                if existing.post_url.contains("/i/status/") && !post_url.contains("/i/status/") {
                    existing.post_url = post_url;
                }
            } else {
                ordered_keys.push(key.clone());
                groups.insert(
                    key,
                    MissingXPostTarget {
                        post_id: normalized_id,
                        post_url,
                        row_count: 1,
                    },
                );
            }
        }

        let unique_posts_count = ordered_keys.len() as i64;
        let unique_posts: Vec<MissingXPostTarget> = ordered_keys
            .into_iter()
            .take(limit)
            .filter_map(|k| groups.remove(&k))
            .collect();

        Ok(MissingXCaptionSummary {
            missing_rows,
            unique_posts_count,
            unique_posts,
            backfill_requested,
            backfill_status: CaptionBackfillStatus::default(),
        })
    }

    pub fn apply_x_caption_updates(
        &self,
        updates: &[XCaptionUpdate],
        backfill_requested: bool,
    ) -> Result<CaptionBackfillResult, String> {
        let mut by_id: HashMap<String, String> = HashMap::new();
        let mut by_url: HashMap<String, String> = HashMap::new();
        let mut skipped_posts = 0i64;

        for u in updates {
            let cleaned = strip_x_translation_chrome(&u.post_text);
            if is_missing_or_placeholder_x_caption(Some(&cleaned)) {
                skipped_posts += 1;
                continue;
            }
            let normalized_id = clean_numeric_post_id(u.post_id.as_deref())
                .or_else(|| u.post_url.as_deref().and_then(extract_post_id));
            let normalized_url =
                normalize_x_backfill_url(normalized_id.as_deref(), u.post_url.as_deref(), None);

            if normalized_id.is_none() && normalized_url.is_none() {
                skipped_posts += 1;
                continue;
            }
            if let Some(id) = normalized_id {
                by_id.entry(id).or_insert_with(|| cleaned.clone());
            }
            if let Some(url) = normalized_url {
                by_url
                    .entry(url.to_ascii_lowercase())
                    .or_insert_with(|| cleaned);
            }
        }

        let mut updated_rows = 0i64;
        let mut matched_keys: BTreeSet<String> = BTreeSet::new();

        if !by_id.is_empty() || !by_url.is_empty() {
            let mut conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
            let tx = conn
                .transaction()
                .map_err(|e| format!("Failed starting caption update tx: {e}"))?;

            let candidates: Vec<(String, String)> = {
                let mut select_stmt = tx
                    .prepare(
                        "SELECT id, post_id, post_url, post_text, post_author_handle
                         FROM activities
                         WHERE LOWER(COALESCE(platform, 'x')) = 'x'
                           AND event_type IN ('like', 'unlike', 'bookmark', 'unbookmark', 'comment')",
                    )
                    .map_err(|e| format!("Failed preparing X caption scan: {e}"))?;

                let rows = select_stmt
                    .query_map([], |r| {
                        Ok((
                            r.get::<_, String>(0)?,
                            r.get::<_, Option<String>>(1)?,
                            r.get::<_, Option<String>>(2)?,
                            r.get::<_, Option<String>>(3)?,
                            r.get::<_, Option<String>>(4)?,
                        ))
                    })
                    .map_err(|e| format!("Failed scanning X captions: {e}"))?;

                let mut out = Vec::new();
                for row in rows {
                    let (row_id, post_id_raw, post_url_raw, post_text, author_handle) =
                        row.map_err(|e| format!("Row decode failed: {e}"))?;
                    if !is_missing_or_placeholder_x_caption(post_text.as_deref()) {
                        continue;
                    }
                    let normalized_id = clean_numeric_post_id(post_id_raw.as_deref())
                        .or_else(|| post_url_raw.as_deref().and_then(extract_post_id));
                    let normalized_url = normalize_x_backfill_url(
                        normalized_id.as_deref(),
                        post_url_raw.as_deref(),
                        author_handle.as_deref(),
                    );

                    let replacement = normalized_id
                        .as_deref()
                        .and_then(|id| by_id.get(id))
                        .or_else(|| {
                            normalized_url
                                .as_deref()
                                .and_then(|u| by_url.get(&u.to_ascii_lowercase()))
                        });

                    if let Some(new_caption) = replacement {
                        let match_key = match (&normalized_id, &normalized_url) {
                            (Some(id), _) => format!("id:{id}"),
                            (None, Some(u)) => format!("url:{}", u.to_ascii_lowercase()),
                            (None, None) => row_id.clone(),
                        };
                        matched_keys.insert(match_key);
                        out.push((row_id, new_caption.clone()));
                    }
                }
                out
            };

            {
                let mut update_stmt = tx
                    .prepare_cached("UPDATE activities SET post_text = ?1 WHERE id = ?2")
                    .map_err(|e| format!("Failed preparing caption update: {e}"))?;
                for (row_id, new_caption) in candidates {
                    let changed = update_stmt
                        .execute(params![new_caption, row_id])
                        .map_err(|e| format!("Caption update failed: {e}"))?;
                    updated_rows += changed as i64;
                }
            }

            tx.commit()
                .map_err(|e| format!("Failed committing caption updates: {e}"))?;
        }

        let summary = self.list_missing_x_caption_targets(0, backfill_requested)?;
        Ok(CaptionBackfillResult {
            updated_rows,
            matched_posts: matched_keys.len() as i64,
            skipped_posts,
            missing_rows: summary.missing_rows,
            unique_posts_count: summary.unique_posts_count,
        })
    }

    pub fn build_rebuild_preview(
        &self,
        scope: &RebuildScope,
        pacing_preset: &str,
        ignore_rate_limit_guardrails: bool,
    ) -> Result<RebuildPreview, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let preset = normalize_pacing_preset(pacing_preset);
        let platform = scope.platform.as_str();
        if !matches!(platform, "x" | "bsky" | "youtube" | "facebook" | "discord" | "instagram") {
            return Err("Unsupported Restoration platform.".into());
        }
        let source_filter = normalize_handle_rs(&scope.source_account);

        let mut stmt = conn
            .prepare(
                "SELECT id, event_type, source_origin, account_username, post_id, post_url,
                        post_author_handle, target_username, target_url, activity_at, captured_at
                 FROM activities
                 WHERE platform = ?1",
            )
            .map_err(|e| format!("Rebuild preview query prepare failed: {e}"))?;

        struct RawRow {
            id: String,
            event_type: String,
            source_origin: String,
            account_username: Option<String>,
            post_id: Option<String>,
            post_url: Option<String>,
            post_author_handle: Option<String>,
            target_username: Option<String>,
            target_url: Option<String>,
            activity_at: Option<String>,
            captured_at: String,
        }

        struct ReducedEntry {
            action_type: String,
            positive: bool,
            target_key: String,
            target_handle: Option<String>,
            post_id: Option<String>,
            target_url: String,
            source_origin: String,
            source_event_at: Option<String>,
            latest_has_activity_at: bool,
            latest_ts: i64,
            latest_is_live: bool,
            latest_id: String,
        }

        let rows = stmt
            .query_map([platform], |row| {
                Ok(RawRow {
                    id: row.get(0)?,
                    event_type: row.get(1)?,
                    source_origin: row.get(2)?,
                    account_username: row.get(3)?,
                    post_id: row.get(4)?,
                    post_url: row.get(5)?,
                    post_author_handle: row.get(6)?,
                    target_username: row.get(7)?,
                    target_url: row.get(8)?,
                    activity_at: row.get(9)?,
                    captured_at: row.get(10)?,
                })
            })
            .map_err(|e| format!("Rebuild preview read failed: {e}"))?;

        let mut source_accounts = BTreeSet::new();
        let mut reduced: HashMap<String, ReducedEntry> = HashMap::new();
        let mut total_matched: i64 = 0;

        for row_res in rows {
            let row = row_res.map_err(|e| format!("Rebuild row decode failed: {e}"))?;
            if let Some(ref acc) = row.account_username {
                let norm = normalize_handle_rs(acc);
                if !norm.is_empty() {
                    source_accounts.insert(norm);
                }
            }
            if row.source_origin == "live_extension" && !scope.include_live_extension {
                continue;
            }
            if row.source_origin == "archive_import" && !scope.include_archive_import {
                continue;
            }
            if !source_filter.is_empty() {
                let row_acc = row
                    .account_username
                    .as_deref()
                    .map(normalize_handle_rs)
                    .unwrap_or_default();
                if row_acc != source_filter {
                    continue;
                }
            }

            let (action_type, positive, target_key, target_handle, post_id, target_url) =
                if platform != "x" {
                    let (action, positive, allowed) = match row.event_type.as_str() {
                        "follow" | "unfollow" => ("follow", row.event_type == "follow", scope.include_follows),
                        "bookmark" | "unbookmark" => ("bookmark", row.event_type == "bookmark", scope.include_bookmarks),
                        "like" | "unlike" => ("like", row.event_type == "like", scope.include_likes),
                        _ => continue,
                    };
                    if !allowed || (platform == "discord" && action != "follow") {
                        continue;
                    }
                    let handle = row.target_username.as_deref().map(normalize_handle_rs).filter(|h| !h.is_empty());
                    let raw_url = if action == "follow" { &row.target_url } else { &row.post_url };
                    let Some(url) = raw_url.as_deref().filter(|url| valid_rebuild_url(platform, action, url)) else {
                        continue;
                    };
                    let id = if platform == "discord" {
                        url.strip_prefix("https://discord.com/users/").map(str::to_owned)
                    } else if action == "follow" {
                        None
                    } else {
                        row.post_id.clone()
                    };
                    let target = id.as_deref().unwrap_or(url);
                    (action.to_owned(), positive, format!("{action}:{target}"), handle, id, url.to_owned())
                } else { match row.event_type.as_str() {
                    "follow" | "unfollow" => {
                        if !scope.include_follows {
                            continue;
                        }
                        let raw_handle = row
                            .target_username
                            .as_deref()
                            .filter(|s| !s.trim().is_empty())
                            .or_else(|| {
                                row.target_url
                                    .as_deref()
                                    .and_then(|u| u.trim_end_matches('/').rsplit('/').next())
                            });
                        let Some(h) = raw_handle.map(normalize_handle_rs).filter(|s| !s.is_empty())
                        else {
                            continue;
                        };
                        (
                            "follow".to_string(),
                            row.event_type == "follow",
                            format!("follow:{h}"),
                            Some(h.clone()),
                            None,
                            format!("https://x.com/{h}"),
                        )
                    }
                    "bookmark" | "unbookmark" | "like" | "unlike" => {
                        let is_bookmark =
                            row.event_type == "bookmark" || row.event_type == "unbookmark";
                        if is_bookmark && !scope.include_bookmarks {
                            continue;
                        }
                        if !is_bookmark && !scope.include_likes {
                            continue;
                        }
                        let Some(url) = normalize_x_backfill_url(
                            row.post_id.as_deref(),
                            row.post_url.as_deref(),
                            row.post_author_handle.as_deref(),
                        ) else {
                            continue;
                        };
                        let pid = clean_numeric_post_id(row.post_id.as_deref())
                            .or_else(|| extract_post_id(&url))
                            .or_else(|| {
                                row.post_id
                                    .as_deref()
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                    .map(str::to_string)
                            });
                        let key = if let Some(ref id_val) = pid {
                            if id_val.chars().all(|c| c.is_ascii_digit()) {
                                format!("post:{id_val}")
                            } else {
                                format!("url:{}", url.to_ascii_lowercase())
                            }
                        } else {
                            format!("url:{}", url.to_ascii_lowercase())
                        };
                        let action = if is_bookmark { "bookmark" } else { "like" };
                        let positive =
                            row.event_type == "bookmark" || row.event_type == "like";
                        let handle = row
                            .post_author_handle
                            .as_deref()
                            .map(normalize_handle_rs)
                            .filter(|s| !s.is_empty())
                            .or_else(|| {
                                extract_handle_from_url(&url).map(|s| normalize_handle_rs(&s))
                            });
                        (
                            action.to_string(),
                            positive,
                            format!("{action}:{key}"),
                            handle,
                            pid,
                            url,
                        )
                    }
                    _ => continue,
                }};

            total_matched += 1;
            let has_act = row.activity_at.as_deref().is_some_and(|s| !s.trim().is_empty());
            let ts_str = row.activity_at.as_deref().unwrap_or(&row.captured_at);
            let ts = chrono::DateTime::parse_from_rfc3339(ts_str)
                .map(|dt| dt.timestamp_millis())
                .unwrap_or(0);
            let is_live = row.source_origin == "live_extension";

            let should_replace = match reduced.get(&target_key) {
                None => true,
                Some(existing) => {
                    if has_act && !existing.latest_has_activity_at {
                        true
                    } else if !has_act && existing.latest_has_activity_at {
                        false
                    } else if ts != existing.latest_ts {
                        ts > existing.latest_ts
                    } else if is_live && !existing.latest_is_live {
                        true
                    } else if !is_live && existing.latest_is_live {
                        false
                    } else {
                        row.id > existing.latest_id
                    }
                }
            };

            if should_replace {
                let source_event_at = row.activity_at.clone().or_else(|| Some(row.captured_at.clone()));
                if let Some(existing) = reduced.get_mut(&target_key) {
                    existing.positive = positive;
                    existing.target_handle = target_handle.or_else(|| existing.target_handle.clone());
                    existing.post_id = post_id.or_else(|| existing.post_id.clone());
                    existing.target_url = target_url;
                    existing.source_origin = row.source_origin;
                    existing.source_event_at = source_event_at;
                    existing.latest_has_activity_at = has_act;
                    existing.latest_ts = ts;
                    existing.latest_is_live = is_live;
                    existing.latest_id = row.id;
                } else {
                    reduced.insert(
                        target_key.clone(),
                        ReducedEntry {
                            action_type,
                            positive,
                            target_key,
                            target_handle,
                            post_id,
                            target_url,
                            source_origin: row.source_origin,
                            source_event_at,
                            latest_has_activity_at: has_act,
                            latest_ts: ts,
                            latest_is_live: is_live,
                            latest_id: row.id,
                        },
                    );
                }
            }
        }

        let deduplicated_count = (total_matched - reduced.len() as i64).max(0);
        let mut cancelled_by_undo_count = 0i64;
        let mut survivors: Vec<ReducedEntry> = Vec::new();
        for entry in reduced.into_values() {
            if entry.positive {
                survivors.push(entry);
            } else {
                cancelled_by_undo_count += 1;
            }
        }

        survivors.sort_by(|a, b| {
            action_order_rank(&a.action_type)
                .cmp(&action_order_rank(&b.action_type))
                .then_with(|| b.latest_ts.cmp(&a.latest_ts))
                .then_with(|| a.target_key.cmp(&b.target_key))
        });

        let now_iso = Utc::now().to_rfc3339();
        let items: Vec<RebuildItem> = survivors
            .into_iter()
            .enumerate()
            .map(|(idx, e)| RebuildItem {
                id: format!("preview_{}_{}", idx + 1, e.target_key),
                run_id: "preview".to_string(),
                seq_order: (idx + 1) as i64,
                action_type: e.action_type,
                target_key: e.target_key,
                target_handle: e.target_handle,
                post_id: e.post_id,
                target_url: e.target_url,
                source_origin: e.source_origin,
                source_event_at: e.source_event_at,
                status: "pending".to_string(),
                attempt_count: 0,
                duration_ms: None,
                last_error: None,
                verified_at: None,
                updated_at: now_iso.clone(),
            })
            .collect();

        let counts = compute_rebuild_counts(&items);
        let remaining_actions: Vec<String> = items.iter().map(|i| i.action_type.clone()).collect();
        let now_ms = Utc::now().timestamp_millis();
        let eta = estimate_rebuild_eta_rs(
            &remaining_actions,
            &RebuildVerifiedTimestamps::default(),
            preset,
            ignore_rate_limit_guardrails,
            now_ms,
            5500,
            4500,
        );

        Ok(RebuildPreview {
            items,
            counts,
            cancelled_by_undo_count,
            deduplicated_count,
            available_source_accounts: source_accounts.into_iter().collect(),
            eta,
        })
    }

    pub fn create_rebuild_run(
        &self,
        scope: &RebuildScope,
        destination_handle: &str,
        pacing_preset: &str,
        ignore_rate_limit_guardrails: bool,
    ) -> Result<RebuildState, String> {
        let dest = normalize_handle_rs(destination_handle);
        if dest.is_empty() {
            return Err("Destination X account handle is required.".to_string());
        }
        let preset = normalize_pacing_preset(pacing_preset);
        let preview = self.build_rebuild_preview(scope, preset, ignore_rate_limit_guardrails)?;
        if preview.items.is_empty() {
            return Err("No actions match the current Restoration scope.".to_string());
        }

        let now = Utc::now().to_rfc3339();
        let run_id = format!("rbrun_{}", Utc::now().timestamp_millis());
        let scope_json = serde_json::to_string(scope).map_err(|e| format!("Scope serialize failed: {e}"))?;

        {
            let mut conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
            let tx = conn
                .transaction()
                .map_err(|e| format!("Rebuild start transaction failed: {e}"))?;

            // Cancel any older active run before creating the new one
            tx.execute(
                "UPDATE rebuild_runs
                 SET status = 'cancelled', pause_reason = 'superseded', updated_at = ?1
                 WHERE status IN ('running', 'cooling_down', 'paused')",
                params![&now],
            )
            .map_err(|e| format!("Failed superseding previous rebuild run: {e}"))?;

            tx.execute(
                "INSERT INTO rebuild_runs (
                    id, status, destination_handle, pacing_preset, ignore_rate_limit_guardrails,
                    scope_json, pause_reason, pause_detail, next_allowed_at,
                    avg_follow_ms, avg_post_ms, created_at, updated_at, completed_at
                ) VALUES (?1, 'running', ?2, ?3, ?4, ?5, NULL, NULL, NULL, 5500, 4500, ?6, ?6, NULL)",
                params![
                    &run_id,
                    &dest,
                    preset,
                    if ignore_rate_limit_guardrails { 1i64 } else { 0i64 },
                    &scope_json,
                    &now
                ],
            )
            .map_err(|e| format!("Failed inserting rebuild run: {e}"))?;

            {
                let mut stmt = tx
                    .prepare_cached(
                        "INSERT INTO rebuild_items (
                            id, run_id, seq_order, action_type, target_key, target_handle,
                            post_id, target_url, source_origin, source_event_at, status,
                            attempt_count, duration_ms, last_error, verified_at, updated_at
                        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, 'pending', 0, NULL, NULL, NULL, ?11)",
                    )
                    .map_err(|e| format!("Rebuild item insert prepare failed: {e}"))?;
                for item in &preview.items {
                    let item_id = format!("{run_id}_{}", item.seq_order);
                    stmt.execute(params![
                        &item_id,
                        &run_id,
                        item.seq_order,
                        &item.action_type,
                        &item.target_key,
                        &item.target_handle,
                        &item.post_id,
                        &item.target_url,
                        &item.source_origin,
                        &item.source_event_at,
                        &now
                    ])
                    .map_err(|e| format!("Rebuild item insert failed: {e}"))?;
                }
            }

            tx.commit()
                .map_err(|e| format!("Failed committing rebuild run: {e}"))?;
        }

        self.get_rebuild_state(Some(&run_id))
    }

    pub fn get_rebuild_state(&self, run_id: Option<&str>) -> Result<RebuildState, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let run = read_rebuild_run(&conn, run_id)?;
        let now_ms = Utc::now().timestamp_millis();
        let verified_ts = read_recent_verified_timestamps(&conn, now_ms)?;

        let Some(run_val) = run else {
            return Ok(RebuildState {
                run: None,
                counts: RebuildCounts::default(),
                items: Vec::new(),
                eta: estimate_rebuild_eta_rs(&[], &verified_ts, "standard", true, now_ms, 5500, 4500),
                budget: compute_budget_usage_rs(&verified_ts, now_ms, "standard"),
                account: RebuildAccountState::default(),
                rebuild_requested: false,
                account_check_requested: false,
            });
        };

        let items = read_rebuild_items(&conn, &run_val.id)?;
        let counts = compute_rebuild_counts(&items);
        let remaining_actions: Vec<String> = items
            .iter()
            .filter(|i| i.status == "pending" || i.status == "attempting")
            .map(|i| i.action_type.clone())
            .collect();
        let eta = estimate_rebuild_eta_rs(
            &remaining_actions,
            &verified_ts,
            &run_val.pacing_preset,
            run_val.ignore_rate_limit_guardrails,
            now_ms,
            run_val.avg_follow_ms,
            run_val.avg_post_ms,
        );
        let budget = compute_budget_usage_rs(&verified_ts, now_ms, &run_val.pacing_preset);
        let rebuild_requested = run_val.status == "running" || run_val.status == "cooling_down";

        Ok(RebuildState {
            run: Some(run_val),
            counts,
            items,
            eta,
            budget,
            account: RebuildAccountState::default(),
            rebuild_requested,
            account_check_requested: false,
        })
    }

    pub fn set_rebuild_run_status(
        &self,
        run_id: &str,
        status: &str,
        pause_reason: Option<&str>,
        pause_detail: Option<&str>,
        next_allowed_at: Option<&str>,
    ) -> Result<RebuildState, String> {
        let now = Utc::now().to_rfc3339();
        {
            let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
            let completed_at = if status == "completed" {
                Some(now.clone())
            } else {
                None
            };
            conn.execute(
                "UPDATE rebuild_runs
                 SET status = ?1,
                     pause_reason = ?2,
                     pause_detail = ?3,
                     next_allowed_at = ?4,
                     updated_at = ?5,
                     completed_at = COALESCE(?6, completed_at)
                 WHERE id = ?7",
                params![
                    status,
                    pause_reason,
                    pause_detail,
                    next_allowed_at,
                    &now,
                    completed_at,
                    run_id
                ],
            )
            .map_err(|e| format!("Failed updating rebuild run status: {e}"))?;
        }
        self.get_rebuild_state(Some(run_id))
    }

    pub fn update_rebuild_run_options(
        &self,
        run_id: &str,
        patch: &RebuildOptionsPatch,
    ) -> Result<RebuildState, String> {
        let now = Utc::now().to_rfc3339();
        {
            let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
            let current = read_rebuild_run(&conn, Some(run_id))?
                .ok_or_else(|| "Rebuild run not found.".to_string())?;
            let next_ignore = patch
                .ignore_rate_limit_guardrails
                .unwrap_or(current.ignore_rate_limit_guardrails);
            let next_preset = patch
                .pacing_preset
                .as_deref()
                .map(normalize_pacing_preset)
                .unwrap_or_else(|| current.pacing_preset.as_str());
            let wake_now = next_ignore && current.status == "cooling_down";
            let next_status = if wake_now {
                "running"
            } else {
                current.status.as_str()
            };
            let next_allowed: Option<String> = if wake_now {
                None
            } else {
                current.next_allowed_at.clone()
            };

            conn.execute(
                "UPDATE rebuild_runs
                 SET ignore_rate_limit_guardrails = ?1,
                     pacing_preset = ?2,
                     status = ?3,
                     next_allowed_at = ?4,
                     updated_at = ?5
                 WHERE id = ?6",
                params![
                    if next_ignore { 1i64 } else { 0i64 },
                    next_preset,
                    next_status,
                    next_allowed,
                    &now,
                    run_id
                ],
            )
            .map_err(|e| format!("Failed updating rebuild options: {e}"))?;
        }
        self.get_rebuild_state(Some(run_id))
    }

    pub fn retry_rebuild_item(&self, run_id: &str, item_id: &str) -> Result<RebuildState, String> {
        let now = Utc::now().to_rfc3339();
        {
            let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
            let changed = conn
                .execute(
                    "UPDATE rebuild_items
                     SET status = 'pending',
                         attempt_count = 0,
                         last_error = NULL,
                         verified_at = NULL,
                         updated_at = ?1
                     WHERE run_id = ?2 AND id = ?3",
                    params![&now, run_id, item_id],
                )
                .map_err(|e| format!("Failed retrying rebuild item: {e}"))?;
            if changed == 0 {
                return Err("Rebuild item not found.".to_string());
            }
            conn.execute(
                "UPDATE rebuild_runs
                 SET status = CASE WHEN status = 'completed' THEN 'paused' ELSE status END,
                     pause_reason = CASE WHEN status = 'completed' THEN 'user_paused' ELSE pause_reason END,
                     pause_detail = CASE WHEN status = 'completed' THEN 'Item queued for retry; click Resume.' ELSE pause_detail END,
                     updated_at = ?1
                 WHERE id = ?2",
                params![&now, run_id],
            )
            .map_err(|e| format!("Failed updating rebuild run for retry: {e}"))?;
        }
        self.get_rebuild_state(Some(run_id))
    }

    pub fn skip_rebuild_item(&self, run_id: &str, item_id: &str) -> Result<RebuildState, String> {
        let now = Utc::now().to_rfc3339();
        {
            let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
            let changed = conn
                .execute(
                    "UPDATE rebuild_items
                     SET status = 'skipped',
                         last_error = 'Skipped manually by user.',
                         updated_at = ?1
                     WHERE run_id = ?2 AND id = ?3",
                    params![&now, run_id, item_id],
                )
                .map_err(|e| format!("Failed skipping rebuild item: {e}"))?;
            if changed == 0 {
                return Err("Rebuild item not found.".to_string());
            }
            conn.execute(
                "UPDATE rebuild_runs SET updated_at = ?1 WHERE id = ?2",
                params![&now, run_id],
            )
            .map_err(|e| format!("Failed updating rebuild run timestamp: {e}"))?;
        }
        self.get_rebuild_state(Some(run_id))
    }

    pub fn retry_failed_rebuild_items(&self, run_id: &str) -> Result<RebuildState, String> {
        let now = Utc::now().to_rfc3339();
        {
            let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
            let changed = conn
                .execute(
                    "UPDATE rebuild_items
                     SET status = 'pending',
                         attempt_count = 0,
                         last_error = NULL,
                         verified_at = NULL,
                         updated_at = ?1
                     WHERE run_id = ?2 AND status = 'failed'",
                    params![&now, run_id],
                )
                .map_err(|e| format!("Failed retrying failed rebuild items: {e}"))?;
            if changed > 0 {
                let detail = format!("Queued {changed} failed item(s) for retry; click Resume.");
                conn.execute(
                    "UPDATE rebuild_runs
                     SET status = CASE WHEN status = 'completed' THEN 'paused' ELSE status END,
                         pause_reason = CASE WHEN status IN ('completed', 'paused') AND pause_reason = 'max_retries' THEN 'user_paused' ELSE pause_reason END,
                         pause_detail = CASE WHEN status = 'completed' OR (status = 'paused' AND pause_reason = 'max_retries') THEN ?1 ELSE pause_detail END,
                         updated_at = ?2
                     WHERE id = ?3",
                    params![&detail, &now, run_id],
                )
                .map_err(|e| format!("Failed updating rebuild run for batch retry: {e}"))?;
            }
        }
        self.get_rebuild_state(Some(run_id))
    }

    pub fn get_next_rebuild_item(
        &self,
        account_check_requested: bool,
    ) -> Result<RebuildNextResponse, String> {
        let conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
        let now_ms = Utc::now().timestamp_millis();
        let verified_timestamps = read_recent_verified_timestamps(&conn, now_ms)?;
        let Some(run) = read_rebuild_run(&conn, None)? else {
            return Ok(RebuildNextResponse {
                run: None,
                item: None,
                verified_timestamps,
                account_check_requested,
            });
        };

        let item = if run.status == "running" || run.status == "cooling_down" {
            read_next_pending_or_attempting_item(&conn, &run.id)?
        } else {
            None
        };

        Ok(RebuildNextResponse {
            run: Some(run),
            item,
            verified_timestamps,
            account_check_requested,
        })
    }

    pub fn apply_rebuild_checkpoint(
        &self,
        payload: &RebuildCheckpointPayload,
    ) -> Result<RebuildState, String> {
        let now = Utc::now().to_rfc3339();
        {
            let mut conn = self.conn.lock().map_err(|_| "DB lock poisoned".to_string())?;
            let tx = conn
                .transaction()
                .map_err(|e| format!("Rebuild checkpoint transaction failed: {e}"))?;
            let current_run = read_rebuild_run(&tx, Some(&payload.run_id))?
                .ok_or_else(|| "Rebuild run not found.".to_string())?;

            let mut next_avg_follow = current_run.avg_follow_ms;
            let mut next_avg_post = current_run.avg_post_ms;

            if let Some(ref item_id) = payload.item_id {
                let action_type: Option<String> = tx
                    .query_row(
                        "SELECT action_type FROM rebuild_items WHERE id = ?1 AND run_id = ?2",
                        params![item_id, &payload.run_id],
                        |r| r.get(0),
                    )
                    .ok();

                if let Some(ref status) = payload.item_status {
                    let inc = payload.attempt_increment.unwrap_or(0).max(0);
                    let verified = payload.verified_at.as_deref().or_else(|| {
                        if status == "completed" || status == "already_applied" {
                            Some(now.as_str())
                        } else {
                            None
                        }
                    });
                    tx.execute(
                        "UPDATE rebuild_items
                         SET status = ?1,
                             attempt_count = attempt_count + ?2,
                             duration_ms = COALESCE(?3, duration_ms),
                             last_error = ?4,
                             verified_at = COALESCE(?5, verified_at),
                             updated_at = ?6
                         WHERE id = ?7 AND run_id = ?8",
                        params![
                            status,
                            inc,
                            payload.duration_ms,
                            payload.last_error,
                            verified,
                            &now,
                            item_id,
                            &payload.run_id
                        ],
                    )
                    .map_err(|e| format!("Failed updating rebuild item: {e}"))?;
                }

                if let (Some(dur), Some(act)) = (payload.duration_ms, action_type) {
                    if dur > 500 && dur < 120_000 {
                        if act == "follow" {
                            next_avg_follow = ((dur as f64) * 0.3 + (next_avg_follow as f64) * 0.7).round() as i64;
                        } else {
                            next_avg_post = ((dur as f64) * 0.3 + (next_avg_post as f64) * 0.7).round() as i64;
                        }
                    }
                }
            }

            let remaining: i64 = tx
                .query_row(
                    "SELECT COUNT(*) FROM rebuild_items
                     WHERE run_id = ?1 AND status IN ('pending', 'attempting')",
                    params![&payload.run_id],
                    |r| r.get(0),
                )
                .unwrap_or(0);

            let user_stopped =
                current_run.status == "paused" || current_run.status == "cancelled";
            let (next_status, next_reason, next_detail, next_allowed, completed_at) =
                if remaining == 0 && current_run.status != "cancelled" {
                    (
                        "completed".to_string(),
                        None,
                        None,
                        None,
                        Some(now.clone()),
                    )
                } else if user_stopped {
                    (
                        current_run.status.clone(),
                        current_run.pause_reason.clone(),
                        current_run.pause_detail.clone(),
                        None,
                        current_run.completed_at.clone(),
                    )
                } else if let Some(ref incoming_status) = payload.run_status {
                    // Never allow an in-flight cooldown write if the user just turned ignore guardrails ON
                    if incoming_status == "cooling_down" && current_run.ignore_rate_limit_guardrails {
                        (
                            "running".to_string(),
                            None,
                            None,
                            None,
                            current_run.completed_at.clone(),
                        )
                    } else {
                        (
                            incoming_status.clone(),
                            payload.pause_reason.clone(),
                            payload.pause_detail.clone(),
                            payload.next_allowed_at.clone(),
                            if incoming_status == "completed" {
                                Some(now.clone())
                            } else {
                                current_run.completed_at.clone()
                            },
                        )
                    }
                } else {
                    (
                        current_run.status.clone(),
                        current_run.pause_reason.clone(),
                        current_run.pause_detail.clone(),
                        current_run.next_allowed_at.clone(),
                        current_run.completed_at.clone(),
                    )
                };

            tx.execute(
                "UPDATE rebuild_runs
                 SET status = ?1,
                     pause_reason = ?2,
                     pause_detail = ?3,
                     next_allowed_at = ?4,
                     avg_follow_ms = ?5,
                     avg_post_ms = ?6,
                     updated_at = ?7,
                     completed_at = ?8
                 WHERE id = ?9",
                params![
                    next_status,
                    next_reason,
                    next_detail,
                    next_allowed,
                    next_avg_follow,
                    next_avg_post,
                    &now,
                    completed_at,
                    &payload.run_id
                ],
            )
            .map_err(|e| format!("Failed updating rebuild run checkpoint: {e}"))?;

            tx.commit()
                .map_err(|e| format!("Failed committing rebuild checkpoint: {e}"))?;
        }
        self.get_rebuild_state(Some(&payload.run_id))
    }
}

fn normalize_handle_rs(raw: &str) -> String {
    raw.trim().trim_start_matches('@').to_ascii_lowercase()
}

fn normalize_pacing_preset(raw: &str) -> &'static str {
    if raw == "new_account" {
        "new_account"
    } else {
        "standard"
    }
}

fn action_order_rank(action: &str) -> i32 {
    match action {
        "follow" => 0,
        "bookmark" => 1,
        "like" => 2,
        _ => 3,
    }
}

fn valid_rebuild_url(platform: &str, action: &str, url: &str) -> bool {
    match platform {
        "instagram" => url.strip_prefix("https://www.instagram.com/").is_some_and(|path| {
            let parts: Vec<_> = path.trim_end_matches('/').split('/').collect();
            match parts.as_slice() {
                [user] if action == "follow" => !user.is_empty() &&
                    user.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'.')),
                ["p" | "reel" | "tv", id] if action == "like" => !id.is_empty() &&
                    id.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-')),
                _ => false,
            }
        }),
        "discord" => action == "follow" && url.strip_prefix("https://discord.com/users/").is_some_and(crate::discord::snowflake),
        "bsky" => url.strip_prefix("https://bsky.app/profile/").is_some_and(|path| {
            let (account, post) = path.split_once("/post/").unwrap_or((path, ""));
            !account.is_empty() && !account.contains('/') &&
                if action == "follow" { post.is_empty() } else { !post.is_empty() && !post.contains('/') }
        }),
        "youtube" => url.strip_prefix("https://www.youtube.com/").is_some_and(|path| {
            if action == "follow" {
                path.starts_with('@') || path.starts_with("channel/")
            } else {
                path.starts_with("watch?v=") || path.starts_with("shorts/")
            }
        }),
        "facebook" => ["https://www.facebook.com/", "https://web.facebook.com/", "https://facebook.com/"]
            .iter().any(|prefix| url.strip_prefix(prefix).is_some_and(|path| !path.is_empty() && !path.starts_with("l.php"))),
        _ => false,
    }
}

fn compute_rebuild_counts(items: &[RebuildItem]) -> RebuildCounts {
    let mut counts = RebuildCounts::default();
    counts.total_count = items.len() as i64;
    for item in items {
        match item.action_type.as_str() {
            "follow" => counts.follow_count += 1,
            "bookmark" => counts.bookmark_count += 1,
            "like" => counts.like_count += 1,
            _ => {}
        }
        match item.status.as_str() {
            "pending" => counts.pending_count += 1,
            "attempting" => counts.attempting_count += 1,
            "completed" => counts.completed_count += 1,
            "already_applied" => counts.already_applied_count += 1,
            "unavailable" => counts.unavailable_count += 1,
            "failed" => counts.failed_count += 1,
            "skipped" => counts.skipped_count += 1,
            _ => {}
        }
    }
    counts
}

fn read_rebuild_run(conn: &Connection, run_id: Option<&str>) -> Result<Option<RebuildRun>, String> {
    let mut parse_row = |row: &rusqlite::Row<'_>| -> rusqlite::Result<RebuildRun> {
        let scope_json: String = row.get(5)?;
        let scope: RebuildScope = serde_json::from_str(&scope_json).unwrap_or_default();
        let ignore_int: i64 = row.get(4)?;
        Ok(RebuildRun {
            id: row.get(0)?,
            status: row.get(1)?,
            destination_handle: row.get(2)?,
            pacing_preset: row.get(3)?,
            ignore_rate_limit_guardrails: ignore_int != 0,
            scope,
            pause_reason: row.get(6)?,
            pause_detail: row.get(7)?,
            next_allowed_at: row.get(8)?,
            avg_follow_ms: row.get(9)?,
            avg_post_ms: row.get(10)?,
            created_at: row.get(11)?,
            updated_at: row.get(12)?,
            completed_at: row.get(13)?,
        })
    };

    let res = if let Some(id) = run_id {
        conn.query_row(
            "SELECT id, status, destination_handle, pacing_preset, ignore_rate_limit_guardrails,
                    scope_json, pause_reason, pause_detail, next_allowed_at,
                    avg_follow_ms, avg_post_ms, created_at, updated_at, completed_at
             FROM rebuild_runs WHERE id = ?1",
            params![id],
            &mut parse_row,
        )
    } else {
        conn.query_row(
            "SELECT id, status, destination_handle, pacing_preset, ignore_rate_limit_guardrails,
                    scope_json, pause_reason, pause_detail, next_allowed_at,
                    avg_follow_ms, avg_post_ms, created_at, updated_at, completed_at
             FROM rebuild_runs ORDER BY updated_at DESC LIMIT 1",
            [],
            &mut parse_row,
        )
    };

    match res {
        Ok(r) => Ok(Some(r)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => Err(format!("Failed reading rebuild run: {e}")),
    }
}

fn read_rebuild_items(conn: &Connection, run_id: &str) -> Result<Vec<RebuildItem>, String> {
    let mut stmt = conn
        .prepare(
            "SELECT id, run_id, seq_order, action_type, target_key, target_handle,
                    post_id, target_url, source_origin, source_event_at, status,
                    attempt_count, duration_ms, last_error, verified_at, updated_at
             FROM rebuild_items
             WHERE run_id = ?1
             ORDER BY seq_order ASC",
        )
        .map_err(|e| format!("Failed preparing rebuild items query: {e}"))?;
    let rows = stmt
        .query_map(params![run_id], |row| {
            Ok(RebuildItem {
                id: row.get(0)?,
                run_id: row.get(1)?,
                seq_order: row.get(2)?,
                action_type: row.get(3)?,
                target_key: row.get(4)?,
                target_handle: row.get(5)?,
                post_id: row.get(6)?,
                target_url: row.get(7)?,
                source_origin: row.get(8)?,
                source_event_at: row.get(9)?,
                status: row.get(10)?,
                attempt_count: row.get(11)?,
                duration_ms: row.get(12)?,
                last_error: row.get(13)?,
                verified_at: row.get(14)?,
                updated_at: row.get(15)?,
            })
        })
        .map_err(|e| format!("Failed reading rebuild items: {e}"))?;
    let mut items = Vec::new();
    for r in rows {
        items.push(r.map_err(|e| format!("Rebuild item decode failed: {e}"))?);
    }
    Ok(items)
}

fn read_next_pending_or_attempting_item(
    conn: &Connection,
    run_id: &str,
) -> Result<Option<RebuildItem>, String> {
    let res = conn.query_row(
        "SELECT id, run_id, seq_order, action_type, target_key, target_handle,
                post_id, target_url, source_origin, source_event_at, status,
                attempt_count, duration_ms, last_error, verified_at, updated_at
         FROM rebuild_items
         WHERE run_id = ?1 AND status IN ('attempting', 'pending')
         ORDER BY CASE WHEN status = 'attempting' THEN 0 ELSE 1 END, seq_order ASC
         LIMIT 1",
        params![run_id],
        |row| {
            Ok(RebuildItem {
                id: row.get(0)?,
                run_id: row.get(1)?,
                seq_order: row.get(2)?,
                action_type: row.get(3)?,
                target_key: row.get(4)?,
                target_handle: row.get(5)?,
                post_id: row.get(6)?,
                target_url: row.get(7)?,
                source_origin: row.get(8)?,
                source_event_at: row.get(9)?,
                status: row.get(10)?,
                attempt_count: row.get(11)?,
                duration_ms: row.get(12)?,
                last_error: row.get(13)?,
                verified_at: row.get(14)?,
                updated_at: row.get(15)?,
            })
        },
    );
    match res {
        Ok(item) => Ok(Some(item)),
        Err(rusqlite::Error::QueryReturnedNoRows) => Ok(None),
        Err(e) => Err(format!("Failed reading next rebuild item: {e}")),
    }
}

fn read_recent_verified_timestamps(
    conn: &Connection,
    now_ms: i64,
) -> Result<RebuildVerifiedTimestamps, String> {
    let cutoff_ms = now_ms - 24 * 60 * 60 * 1000;
    let mut out = RebuildVerifiedTimestamps::default();
    let mut stmt = conn
        .prepare(
            "SELECT action_type, verified_at FROM rebuild_items
             WHERE status = 'completed' AND verified_at IS NOT NULL",
        )
        .map_err(|e| format!("Failed querying verified timestamps: {e}"))?;
    let rows = stmt
        .query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))
        .map_err(|e| format!("Failed reading verified timestamps: {e}"))?;
    for r in rows {
        let (act, ts_str) = r.map_err(|e| format!("Verified ts decode failed: {e}"))?;
        if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(&ts_str) {
            let ms = dt.timestamp_millis();
            if ms >= cutoff_ms && ms <= now_ms + 5000 {
                match act.as_str() {
                    "follow" => out.follow.push(ms),
                    "bookmark" => out.bookmark.push(ms),
                    "like" => out.like.push(ms),
                    _ => {}
                }
            }
        }
    }
    Ok(out)
}

fn caps_for_preset(preset: &str, action: &str) -> (i64, i64, i64) {
    match (preset, action) {
        ("new_account", "follow") => (5, 12, 40),
        ("new_account", "bookmark") => (12, 25, 100),
        ("new_account", _) => (10, 20, 80),
        (_, "follow") => (12, 30, 120),
        (_, "bookmark") => (25, 60, 250),
        _ => (20, 50, 200),
    }
}

fn compute_budget_usage_rs(
    ts: &RebuildVerifiedTimestamps,
    now_ms: i64,
    preset: &str,
) -> RebuildBudgetUsage {
    let make_for = |arr: &[i64], action: &str| {
        let (c15, c1h, c24) = caps_for_preset(preset, action);
        let cnt = |w: i64| arr.iter().filter(|&&t| t <= now_ms && now_ms - t < w).count() as i64;
        RebuildActionBudgets {
            m15: RebuildBudgetWindow { used: cnt(15 * 60_000), cap: c15 },
            h1: RebuildBudgetWindow { used: cnt(60 * 60_000), cap: c1h },
            h24: RebuildBudgetWindow { used: cnt(24 * 60 * 60_000), cap: c24 },
        }
    };
    RebuildBudgetUsage {
        follow: make_for(&ts.follow, "follow"),
        bookmark: make_for(&ts.bookmark, "bookmark"),
        like: make_for(&ts.like, "like"),
    }
}

fn estimate_rebuild_eta_rs(
    remaining_actions: &[String],
    ts: &RebuildVerifiedTimestamps,
    preset: &str,
    ignore_guardrails: bool,
    now_ms: i64,
    avg_follow_ms: i64,
    avg_post_ms: i64,
) -> RebuildEta {
    let follow_exec = avg_follow_ms.max(1500);
    let post_exec = avg_post_ms.max(1500);

    if remaining_actions.is_empty() {
        return RebuildEta {
            total_ms: 0,
            active_ms: 0,
            cooldown_ms: 0,
            finish_at_iso: chrono::DateTime::from_timestamp_millis(now_ms).map(|d| d.to_rfc3339()),
            avg_follow_ms: follow_exec,
            avg_post_ms: post_exec,
            remaining_items: 0,
        };
    }

    let mut active_ms = 0i64;
    let mut cooldown_ms = 0i64;

    if ignore_guardrails {
        for (i, action) in remaining_actions.iter().enumerate() {
            active_ms += if action == "follow" { follow_exec } else { post_exec };
            if i + 1 < remaining_actions.len() {
                active_ms += if action == "follow" { 2250 } else { 1500 };
            }
        }
        return RebuildEta {
            total_ms: active_ms,
            active_ms,
            cooldown_ms: 0,
            finish_at_iso: chrono::DateTime::from_timestamp_millis(now_ms + active_ms)
                .map(|d| d.to_rfc3339()),
            avg_follow_ms: follow_exec,
            avg_post_ms: post_exec,
            remaining_items: remaining_actions.len() as i64,
        };
    }

    let (break_every, break_dur) = if preset == "new_account" {
        (10i64, 360_000i64)
    } else {
        (18i64, 180_000i64)
    };
    let mut h_follow = ts.follow.clone();
    let mut h_bookmark = ts.bookmark.clone();
    let mut h_like = ts.like.clone();
    h_follow.sort_unstable();
    h_bookmark.sort_unstable();
    h_like.sort_unstable();

    let mut sim_now = now_ms;
    let mut since_break = 0i64;

    for (i, action) in remaining_actions.iter().enumerate() {
        let (c15, c1h, c24) = caps_for_preset(preset, action);
        let hist = match action.as_str() {
            "follow" => &mut h_follow,
            "bookmark" => &mut h_bookmark,
            _ => &mut h_like,
        };
        let mut wait_until = sim_now;
        for (cap, win) in [(c15, 15 * 60_000i64), (c1h, 60 * 60_000i64), (c24, 24 * 60 * 60_000i64)] {
            let active_in: Vec<i64> = hist.iter().copied().filter(|&t| sim_now - t < win).collect();
            if active_in.len() as i64 >= cap {
                let idx = active_in.len() - cap as usize;
                let unlock = active_in[idx] + win;
                if unlock > wait_until {
                    wait_until = unlock;
                }
            }
        }
        if wait_until > sim_now {
            cooldown_ms += wait_until - sim_now;
            sim_now = wait_until;
        }
        let exec = if action == "follow" { follow_exec } else { post_exec };
        active_ms += exec;
        sim_now += exec;
        hist.push(sim_now);
        since_break += 1;

        if i + 1 < remaining_actions.len() {
            let spacing = match (preset, action.as_str()) {
                ("new_account", "follow") => 67_500,
                ("new_account", "bookmark") => 30_000,
                ("new_account", _) => 37_500,
                (_, "follow") => 26_500,
                (_, "bookmark") => 12_000,
                _ => 15_000,
            };
            cooldown_ms += spacing;
            sim_now += spacing;
            if since_break >= break_every {
                cooldown_ms += break_dur;
                sim_now += break_dur;
                since_break = 0;
            }
        }
    }

    let total_ms = active_ms + cooldown_ms;
    RebuildEta {
        total_ms,
        active_ms,
        cooldown_ms,
        finish_at_iso: chrono::DateTime::from_timestamp_millis(now_ms + total_ms)
            .map(|d| d.to_rfc3339()),
        avg_follow_ms: follow_exec,
        avg_post_ms: post_exec,
        remaining_items: remaining_actions.len() as i64,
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
    let mut fb_account_username: Option<String> = None;
    let mut fb_account_display_name: Option<String> = None;
    let mut target_indices: Vec<(usize, String, &'static str, &'static str)> = Vec::new();

    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| format!("ZIP entry error: {e}"))?;
        if entry.is_dir() {
            continue;
        }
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
                target_indices.push((i, name, "x", kind));
            }
            continue;
        }

        if let Some(fb_kind) = classify_facebook_archive_entry(&name) {
            if fb_kind == "account" {
                let mut content = String::new();
                if entry.read_to_string(&mut content).is_ok() {
                    if let Ok(mut json_val) = serde_json::from_str::<JsonValue>(&content) {
                        decode_fb_json_tree(&mut json_val);
                        let (uname, dname) = extract_fb_account_info(&json_val);
                        if uname.is_some() {
                            fb_account_username = uname;
                        }
                        if dname.is_some() {
                            fb_account_display_name = dname;
                        }
                    }
                }
            } else {
                target_indices.push((i, name, "facebook", fb_kind));
            }
            continue;
        }

        if name.to_ascii_lowercase().ends_with(".json") {
            target_indices.push((i, name, "facebook_probe", "probe"));
        }
    }

    let total_files = target_indices.len();
    let mut imported_count = 0i64;
    let mut duplicate_count = 0i64;
    let mut skipped_count = 0i64;
    let mut error_count = 0i64;
    let mut notes = Vec::new();

    for (idx, (zip_idx, name, source_plat, kind)) in target_indices.iter().enumerate() {
        let mut entry = match archive.by_index(*zip_idx) {
            Ok(e) => e,
            Err(e) => {
                if *source_plat != "facebook_probe" {
                    error_count += 1;
                    notes.push(format!("{name}: {e}"));
                }
                continue;
            }
        };

        let mut content = String::new();
        if let Err(e) = entry.read_to_string(&mut content) {
            if *source_plat != "facebook_probe" {
                error_count += 1;
                notes.push(format!("{name}: {e}"));
            }
            continue;
        }

        if *source_plat == "x" {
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
            continue;
        }

        match serde_json::from_str::<JsonValue>(&content) {
            Ok(mut fb_json) => {
                decode_fb_json_tree(&mut fb_json);
                let resolved_kind = if *source_plat == "facebook" {
                    Some(*kind)
                } else {
                    detect_fb_kind_from_json(&fb_json)
                };
                let Some(fb_kind) = resolved_kind else {
                    continue;
                };
                if fb_kind == "account" {
                    let (uname, dname) = extract_fb_account_info(&fb_json);
                    if uname.is_some() {
                        fb_account_username = uname;
                    }
                    if dname.is_some() {
                        fb_account_display_name = dname;
                    }
                    continue;
                }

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

                let (batch, file_skipped) = parse_facebook_archive_json(
                    fb_kind,
                    &fb_json,
                    &started_at,
                    fb_account_username.as_deref(),
                    fb_account_display_name.as_deref(),
                );
                skipped_count += file_skipped as i64;
                for chunk in batch.chunks(1000) {
                    let (ack, dups) = db.insert_events_tx(chunk)?;
                    imported_count += ack.len() as i64;
                    duplicate_count += dups.len() as i64;
                }
                notes.push(format!("Processed {name}"));
            }
            Err(e) => {
                if *source_plat == "facebook" {
                    error_count += 1;
                    notes.push(format!("{name}: {e}"));
                }
            }
        }
    }

    let discord = crate::discord::parse_archive(&mut archive, &started_at);
    skipped_count += discord.skipped;
    error_count += discord.errors.len() as i64;
    notes.extend(discord.errors);
    if discord.files > 0 {
        notes.push(format!("Processed {} Discord message files", discord.files));
        for batch in discord.events.chunks(500) {
            let (inserted, duplicates) = db.insert_events_tx(batch)?;
            imported_count += inserted.len() as i64;
            duplicate_count += duplicates.len() as i64;
        }
    }
    let total_files = total_files + discord.files;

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
    let lower = file.to_ascii_lowercase();
    if lower.contains("your_facebook_activity/")
        || lower.contains("connections/")
        || lower.contains("followers_and_following/")
        || lower.contains("following_and_followers/")
        || lower.contains("saved_items_and_collections/")
    {
        return None;
    }
    let base = lower.split('/').last()?;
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

fn fnv1a_hash(input: &str) -> String {
    let mut h: u32 = 2166136261;
    for b in input.as_bytes() {
        h ^= *b as u32;
        h = h.wrapping_mul(16777619);
    }
    format!("{h:08x}")
}

fn decode_fb_mojibake(value: &str) -> String {
    if value.is_empty() {
        return String::new();
    }
    let mut has_high = false;
    let mut bytes = Vec::with_capacity(value.len());
    for ch in value.chars() {
        let code = ch as u32;
        if code > 0xff {
            return value.to_string();
        }
        if code >= 0x80 {
            has_high = true;
        }
        bytes.push(code as u8);
    }
    if !has_high {
        return value.to_string();
    }
    String::from_utf8(bytes).unwrap_or_else(|_| value.to_string())
}

fn decode_fb_json_tree(val: &mut JsonValue) {
    match val {
        JsonValue::String(s) => {
            *s = decode_fb_mojibake(s);
        }
        JsonValue::Array(arr) => {
            for item in arr {
                decode_fb_json_tree(item);
            }
        }
        JsonValue::Object(map) => {
            let old = std::mem::take(map);
            for (k, mut v) in old {
                decode_fb_json_tree(&mut v);
                map.insert(decode_fb_mojibake(&k), v);
            }
        }
        _ => {}
    }
}

fn normalize_fb_reaction_label(raw: &str) -> Option<&'static str> {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.is_empty() {
        return None;
    }
    for name in ["like", "love", "care", "haha", "wow", "sad", "angry"] {
        if lower == name || lower.contains(name) {
            return Some(name);
        }
    }
    None
}

fn fb_unix_to_iso(val: Option<&JsonValue>) -> Option<String> {
    let v = val?;
    if let Some(num) = v.as_i64() {
        if num > 0 {
            let ms = if num > 1_000_000_000_000 { num } else { num * 1000 };
            return chrono::DateTime::from_timestamp_millis(ms).map(|d| d.to_rfc3339());
        }
    } else if let Some(num) = v.as_f64() {
        if num.is_finite() && num > 0.0 {
            let ms = if num > 1e12 { num as i64 } else { (num * 1000.0) as i64 };
            return chrono::DateTime::from_timestamp_millis(ms).map(|d| d.to_rfc3339());
        }
    } else if let Some(s) = v.as_str() {
        let trimmed = s.trim();
        if let Ok(num) = trimmed.parse::<i64>() {
            if num > 0 {
                let ms = if num > 1_000_000_000_000 { num } else { num * 1000 };
                return chrono::DateTime::from_timestamp_millis(ms).map(|d| d.to_rfc3339());
            }
        }
        if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(trimmed) {
            return Some(dt.to_rfc3339());
        }
    }
    None
}

fn is_fb_reserved_segment(seg: &str) -> bool {
    matches!(
        seg.to_ascii_lowercase().as_str(),
        "watch"
            | "reel"
            | "reels"
            | "photo"
            | "photos"
            | "videos"
            | "permalink.php"
            | "story.php"
            | "profile.php"
            | "groups"
            | "pages"
            | "events"
            | "saved"
            | "bookmarks"
            | "friends"
            | "following"
            | "marketplace"
            | "gaming"
            | "stories"
            | "share"
            | "sharer.php"
            | "allactivity"
            | "hashtag"
            | "search"
    )
}

fn parse_facebook_url_rs(href: &str) -> (Option<String>, Option<String>, Option<String>, Option<String>) {
    let trimmed = href.trim();
    if trimmed.is_empty() {
        return (None, None, None, None);
    }

    let without_hash = trimmed.split('#').next().unwrap_or(trimmed);
    let rest = if let Some(r) = without_hash.strip_prefix("https://") {
        r
    } else if let Some(r) = without_hash.strip_prefix("http://") {
        r
    } else if without_hash.starts_with('/') {
        let clean_path = without_hash.trim_end_matches('/');
        return parse_facebook_path_query(clean_path);
    } else {
        return (None, None, None, None);
    };

    let (host, path_and_query) = match rest.find(['/', '?']) {
        Some(idx) => (&rest[..idx], &rest[idx..]),
        None => (rest, "/"),
    };
    let host_lower = host.to_ascii_lowercase();
    if host_lower == "l.facebook.com" || host_lower == "lm.facebook.com" {
        return (None, None, None, None);
    }
    if !(host_lower == "facebook.com"
        || host_lower.ends_with(".facebook.com")
        || host_lower == "fb.com"
        || host_lower == "www.fb.com")
    {
        return (None, None, None, None);
    }

    parse_facebook_path_query(path_and_query)
}

fn parse_facebook_path_query(path_and_query: &str) -> (Option<String>, Option<String>, Option<String>, Option<String>) {
    let (raw_path, raw_query) = match path_and_query.find('?') {
        Some(idx) => (&path_and_query[..idx], &path_and_query[idx + 1..]),
        None => (path_and_query, ""),
    };
    let mut pathname = raw_path.trim_end_matches('/').to_string();
    if pathname.is_empty() {
        pathname = "/".to_string();
    } else if !pathname.starts_with('/') {
        pathname.insert(0, '/');
    }

    let kept_keys = [
        "story_fbid",
        "fbid",
        "v",
        "id",
        "set",
        "comment_id",
        "reply_comment_id",
        "multi_permalinks",
    ];
    let mut query_map: HashMap<&str, String> = HashMap::new();
    let mut clean_pairs = Vec::new();
    for pair in raw_query.split('&').filter(|p| !p.is_empty()) {
        if let Some((k, v)) = pair.split_once('=') {
            if let Some(matched) = kept_keys.iter().copied().find(|allowed| *allowed == k) {
                if !v.is_empty() && !query_map.contains_key(matched) {
                    query_map.insert(matched, v.to_string());
                }
            }
        }
    }
    for k in kept_keys {
        if let Some(v) = query_map.get(k) {
            clean_pairs.push(format!("{k}={v}"));
        }
    }
    let clean_url = if clean_pairs.is_empty() {
        format!("https://www.facebook.com{pathname}")
    } else {
        format!("https://www.facebook.com{pathname}?{}", clean_pairs.join("&"))
    };

    let segments: Vec<&str> = pathname.split('/').filter(|s| !s.is_empty()).collect();
    let mut post_id: Option<String> = None;
    let mut author_handle: Option<String> = None;
    let mut target_kind: Option<String> = None;

    if let Some(sf) = query_map.get("story_fbid") {
        post_id = Some(sf.clone());
        target_kind = Some("post".to_string());
    } else if let Some(fbid) = query_map.get("fbid") {
        post_id = Some(fbid.clone());
        target_kind = Some(if pathname.contains("photo") { "photo" } else { "post" }.to_string());
    } else if let Some(v) = query_map.get("v") {
        if pathname == "/watch" || pathname == "/video.php" {
            post_id = Some(v.clone());
            target_kind = Some("video".to_string());
        }
    } else if segments.len() >= 2 && segments[0] == "reel" {
        post_id = Some(segments[1].to_string());
        target_kind = Some("reel".to_string());
    } else if segments.len() >= 4
        && segments[0] == "groups"
        && (segments[2] == "posts" || segments[2] == "permalink")
    {
        post_id = Some(segments[3].to_string());
        author_handle = Some(format!("groups/{}", segments[1]));
        target_kind = Some("group_post".to_string());
    } else if segments.len() >= 3 && (segments[1] == "posts" || segments[1] == "videos") {
        if !is_fb_reserved_segment(segments[0]) {
            author_handle = Some(segments[0].to_string());
        }
        post_id = Some(segments[2].to_string());
        target_kind = Some(if segments[1] == "videos" { "video" } else { "post" }.to_string());
    } else if segments.len() >= 3
        && segments[0] == "share"
        && matches!(segments[1], "p" | "r" | "v")
    {
        post_id = Some(segments[2].to_string());
        target_kind = Some(match segments[1] {
            "r" => "reel",
            "v" => "video",
            _ => "post",
        }.to_string());
    } else if segments.len() >= 3 && segments[1] == "photos" {
        if !is_fb_reserved_segment(segments[0]) {
            author_handle = Some(segments[0].to_string());
        }
        post_id = segments.last().map(|s| (*s).to_string());
        target_kind = Some("photo".to_string());
    } else if segments.len() == 1 && !is_fb_reserved_segment(segments[0]) {
        author_handle = Some(segments[0].to_string());
        target_kind = Some("page".to_string());
    } else if pathname == "/profile.php" {
        if let Some(pid) = query_map.get("id") {
            author_handle = Some(pid.clone());
            target_kind = Some("page".to_string());
        }
    }

    if let Some(cid) = query_map.get("reply_comment_id").or_else(|| query_map.get("comment_id")) {
        if let Some(pid) = post_id.as_mut() {
            pid.push('#');
            pid.push_str(cid);
        }
    }

    (post_id, Some(clean_url), author_handle, target_kind)
}

fn strip_fb_numeric_suffix(stem: &str) -> &str {
    if let Some((prefix, suffix)) = stem.rsplit_once('_') {
        if !suffix.is_empty() && suffix.chars().all(|c| c.is_ascii_digit()) {
            return prefix;
        }
    }
    stem
}

fn classify_facebook_archive_entry(path: &str) -> Option<&'static str> {
    let normalized = path.replace('\\', "/").to_ascii_lowercase();
    let base = normalized.split('/').last()?;
    if !base.ends_with(".json") {
        return None;
    }
    let stem = base.trim_end_matches(".json");
    let prefix = strip_fb_numeric_suffix(stem);
    let in_fb_tree = normalized.contains("your_facebook_activity/")
        || normalized.contains("connections/")
        || normalized.contains("personal_information/")
        || normalized.contains("likes_and_reactions/")
        || normalized.contains("comments_and_reactions/")
        || normalized.contains("saved_items_and_collections/")
        || normalized.contains("followers_and_following/")
        || normalized.contains("following_and_followers/");

    if matches!(prefix, "profile_information" | "personal_information") {
        return Some("account");
    }
    if matches!(
        prefix,
        "likes_and_reactions"
            | "posts_and_comments"
            | "comments_and_reactions"
            | "pages"
            | "pages_you_ve_liked"
            | "liked_pages"
            | "reactions"
    ) {
        return Some("like");
    }
    if matches!(prefix, "saved_items" | "saved_items_and_collections") {
        return Some("bookmark");
    }
    if matches!(
        prefix,
        "who_you_follow"
            | "pages_followed"
            | "pages_and_profiles_you_follow"
            | "followers_and_following"
            | "following_and_followers"
    ) || (in_fb_tree && prefix == "following")
    {
        return Some("follow");
    }
    if matches!(prefix, "post_comments" | "group_comments" | "comments") {
        return Some("comment");
    }
    if in_fb_tree {
        if stem.contains("saved") {
            return Some("bookmark");
        }
        if stem.contains("reaction") || stem.contains("like") {
            return Some("like");
        }
        if stem.contains("follow") {
            return Some("follow");
        }
        if stem.contains("comment") {
            return Some("comment");
        }
    }
    None
}

fn detect_fb_kind_from_json(val: &JsonValue) -> Option<&'static str> {
    if let Some(obj) = val.as_object() {
        if obj.contains_key("reactions_v2")
            || obj.contains_key("likes_and_reactions")
            || obj.contains_key("page_likes_v2")
            || obj.contains_key("liked_pages_v2")
            || obj.contains_key("reactions")
        {
            return Some("like");
        }
        if obj.contains_key("saves_v2")
            || obj.contains_key("saved_items_v2")
            || obj.contains_key("saved_items")
            || obj.contains_key("saved_collections")
        {
            return Some("bookmark");
        }
        if obj.contains_key("following_v2") || obj.contains_key("pages_followed_v2") {
            return Some("follow");
        }
        if let Some(arr) = obj.get("following").and_then(|v| v.as_array()) {
            let is_x = arr
                .first()
                .and_then(|v| v.as_object())
                .map(|m| m.contains_key("following") || m.contains_key("accountId"))
                .unwrap_or(false);
            if !is_x {
                return Some("follow");
            }
        }
        if obj.contains_key("comments_v2")
            || obj.contains_key("group_comments_v2")
            || obj.contains_key("comments")
        {
            return Some("comment");
        }
        if obj.contains_key("profile_v2") || obj.contains_key("profile_information_v2") {
            return Some("account");
        }
    } else if let Some(arr) = val.as_array() {
        if let Some(sample) = arr.iter().find_map(|v| v.as_object()) {
            if let Some(lv) = sample.get("label_values") {
                let s = lv.to_string().to_ascii_lowercase();
                if s.contains("reaction") || s.contains("\"liked\"") {
                    return Some("like");
                }
                if s.contains("saved") {
                    return Some("bookmark");
                }
                if s.contains("comment") {
                    return Some("comment");
                }
            }
        }
    }
    None
}

fn collect_fb_label_values(val: &JsonValue, out: &mut Vec<(String, String, Option<String>)>) {
    match val {
        JsonValue::Array(arr) => {
            for item in arr {
                collect_fb_label_values(item, out);
            }
        }
        JsonValue::Object(map) => {
            if let Some(label) = map.get("label").and_then(|v| v.as_str()) {
                let value = map
                    .get("value")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim().to_string())
                    .unwrap_or_default();
                let href = map
                    .get("href")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim().to_string())
                    .or_else(|| {
                        if value.starts_with("http://") || value.starts_with("https://") {
                            Some(value.clone())
                        } else {
                            None
                        }
                    });
                if !value.is_empty() || href.is_some() {
                    out.push((label.trim().to_ascii_lowercase(), value, href));
                }
            }
            if let Some(d) = map.get("dict") {
                collect_fb_label_values(d, out);
            }
            if let Some(v) = map.get("vec") {
                collect_fb_label_values(v, out);
            }
        }
        _ => {}
    }
}

fn extract_fb_account_info(val: &JsonValue) -> (Option<String>, Option<String>) {
    let root = if let Some(arr) = val.as_array() {
        arr.first().unwrap_or(val)
    } else {
        val
    };
    let profile = root
        .get("profile_v2")
        .or_else(|| root.get("profile_information_v2"))
        .unwrap_or(root);
    let full_name = profile
        .get("name")
        .and_then(|n| n.get("full_name"))
        .and_then(|v| v.as_str())
        .or_else(|| profile.get("full_name").and_then(|v| v.as_str()))
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let username = profile
        .get("username")
        .and_then(|v| v.as_str())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            profile
                .get("profile_uri")
                .and_then(|v| v.as_str())
                .and_then(|u| parse_facebook_url_rs(u).2)
        });
    (username, full_name)
}

fn first_fb_url_from_item(
    item: &serde_json::Map<String, JsonValue>,
    pairs: &[(String, String, Option<String>)],
) -> Option<String> {
    for k in ["uri", "url", "href", "permalink"] {
        if let Some(s) = item.get(k).and_then(|v| v.as_str()) {
            let t = s.trim();
            if t.starts_with("http://") || t.starts_with("https://") {
                return Some(t.to_string());
            }
        }
    }
    if let Some(atts) = item.get("attachments").and_then(|v| v.as_array()) {
        for att in atts {
            if let Some(data) = att.get("data").and_then(|v| v.as_array()) {
                for d in data {
                    if let Some(u) = d
                        .get("external_context")
                        .and_then(|e| e.get("url"))
                        .and_then(|v| v.as_str())
                    {
                        let t = u.trim();
                        if t.starts_with("http://") || t.starts_with("https://") {
                            return Some(t.to_string());
                        }
                    }
                    if let Some(u) = d.get("uri").and_then(|v| v.as_str()) {
                        let t = u.trim();
                        if t.starts_with("http://") || t.starts_with("https://") {
                            return Some(t.to_string());
                        }
                    }
                }
            }
        }
    }
    pairs
        .iter()
        .find_map(|(_, _, h)| h.as_ref().filter(|u| !u.contains("/l.php?")).cloned())
        .or_else(|| pairs.iter().find_map(|(_, _, h)| h.clone()))
}

fn extract_fb_target_author_from_title(title: Option<&str>) -> Option<String> {
    let t = title?;
    let lower = t.to_ascii_lowercase();
    for pat in [" by ", " from ", " to "] {
        if let Some(idx) = lower.find(pat) {
            let rest = &t[idx + pat.len()..];
            let end_idx = ["'s", "’s", ".", "\n"]
                .iter()
                .filter_map(|delim| rest.find(delim))
                .min()
                .unwrap_or(rest.len());
            let candidate = rest[..end_idx].trim();
            if !candidate.is_empty()
                && !candidate.eq_ignore_ascii_case("a")
                && !candidate.eq_ignore_ascii_case("an")
            {
                return Some(candidate.to_string());
            }
        }
    }
    None
}

fn parse_facebook_archive_json(
    kind: &str,
    val: &JsonValue,
    captured_at: &str,
    account_username: Option<&str>,
    account_display_name: Option<&str>,
) -> (Vec<ActivityEvent>, usize) {
    let empty_vec: Vec<JsonValue> = Vec::new();
    let items: &[JsonValue] = if let Some(arr) = val.as_array() {
        arr
    } else if let Some(obj) = val.as_object() {
        obj.values()
            .find_map(|v| v.as_array())
            .map(|v| v.as_slice())
            .unwrap_or(&empty_vec)
    } else {
        &empty_vec
    };

    let mut events = Vec::new();
    let mut skipped = 0usize;

    for (idx, raw_item) in items.iter().enumerate() {
        let Some(item) = raw_item.as_object() else {
            skipped += 1;
            continue;
        };
        let mut pairs = Vec::new();
        if let Some(lv) = item.get("label_values") {
            collect_fb_label_values(lv, &mut pairs);
        }

        let raw_ts = item
            .get("timestamp")
            .or_else(|| item.get("stash_time"))
            .or_else(|| {
                item.get("data")
                    .and_then(|v| v.as_array())
                    .and_then(|a| a.first())
                    .and_then(|d| d.get("comment"))
                    .and_then(|c| c.get("timestamp"))
            });
        let activity_at = fb_unix_to_iso(raw_ts);
        let raw_title = item
            .get("title")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                pairs
                    .iter()
                    .find(|(l, _, _)| l.contains("title") || l == "name")
                    .map(|(_, v, _)| v.clone())
                    .filter(|s| !s.is_empty())
            });
        let raw_url = first_fb_url_from_item(item, &pairs);
        let (post_id, clean_url, author_handle, target_kind) = raw_url
            .as_deref()
            .map(parse_facebook_url_rs)
            .unwrap_or((None, None, None, None));

        if kind == "follow" {
            let raw_name = item
                .get("name")
                .or_else(|| item.get("value"))
                .and_then(|v| v.as_str())
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    pairs
                        .iter()
                        .find(|(l, _, _)| l == "name" || l.contains("profile") || l.contains("page"))
                        .map(|(_, v, _)| v.clone())
                        .filter(|s| !s.is_empty())
                })
                .or_else(|| raw_title.clone());
            let target_username = author_handle.clone().or_else(|| {
                raw_name
                    .as_deref()
                    .map(|n| n.split_whitespace().collect::<String>())
                    .filter(|s| !s.is_empty())
            });
            let target_url = clean_url.clone().or_else(|| raw_url.clone()).or_else(|| {
                target_username.as_deref().map(|u| {
                    if u.len() >= 5 && u.chars().all(|c| c.is_ascii_digit()) {
                        format!("https://www.facebook.com/profile.php?id={u}")
                    } else {
                        format!("https://www.facebook.com/{u}")
                    }
                })
            });
            if target_username.is_none() && target_url.is_none() && raw_name.is_none() {
                skipped += 1;
                continue;
            }
            let key_seed = target_username
                .as_deref()
                .map(|u| u.to_ascii_lowercase())
                .unwrap_or_else(|| {
                    fnv1a_hash(&format!(
                        "{}:{}:{idx}",
                        raw_name.as_deref().unwrap_or(""),
                        target_url.as_deref().unwrap_or("")
                    ))
                });
            let id_hash = fnv1a_hash(&format!(
                "{key_seed}:{}",
                activity_at.as_deref().unwrap_or(&idx.to_string())
            ));
            events.push(ActivityEvent {
                id: format!("arch_fb_follow_{id_hash}"),
                platform: "facebook".to_string(),
                event_type: "follow".to_string(),
                source_origin: "archive_import".to_string(),
                account_username: account_username.map(str::to_string),
                account_display_name: account_display_name.map(str::to_string),
                post_id: None,
                post_url: None,
                post_text: None,
                post_author_handle: None,
                post_author_name: None,
                target_username: target_username.clone(),
                target_display_name: raw_name.or(target_username),
                target_url,
                activity_at,
                captured_at: captured_at.to_string(),
                source_browser: Some("facebook_archive".to_string()),
                dedupe_key: format!("archive:facebook:follow:user:{key_seed}"),
                raw_meta: Some("{\"platform\":\"facebook\",\"targetKind\":\"page\"}".to_string()),
            });
            continue;
        }

        if kind == "comment" {
            let mut comment_text: Option<String> = None;
            let mut author_name: Option<String> = None;
            if let Some(data_arr) = item.get("data").and_then(|v| v.as_array()) {
                for entry in data_arr {
                    if let Some(c) = entry.get("comment") {
                        if let Some(s) = c.as_str() {
                            if !s.trim().is_empty() {
                                comment_text = Some(s.trim().to_string());
                            }
                        } else if let Some(obj) = c.as_object() {
                            if let Some(s) = obj.get("comment").and_then(|v| v.as_str()) {
                                if !s.trim().is_empty() {
                                    comment_text = Some(s.trim().to_string());
                                }
                            }
                            if author_name.is_none() {
                                if let Some(a) = obj.get("author").and_then(|v| v.as_str()) {
                                    if !a.trim().is_empty() {
                                        author_name = Some(a.trim().to_string());
                                    }
                                }
                            }
                        }
                    }
                    if author_name.is_none() {
                        if let Some(a) = entry.get("author").and_then(|v| v.as_str()) {
                            if !a.trim().is_empty() {
                                author_name = Some(a.trim().to_string());
                            }
                        }
                    }
                }
            }
            if comment_text.is_none() {
                comment_text = pairs
                    .iter()
                    .find(|(l, v, _)| l.contains("comment") && !l.contains("url") && !v.is_empty())
                    .map(|(_, v, _)| v.clone())
                    .or_else(|| {
                        item.get("comment")
                            .and_then(|v| v.as_str())
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty())
                    })
                    .or_else(|| raw_title.clone());
            }
            let post_url = clean_url.clone().or_else(|| raw_url.clone());
            if comment_text.is_none() && post_url.is_none() {
                skipped += 1;
                continue;
            }
            let key_target = post_id
                .as_deref()
                .or(post_url.as_deref())
                .unwrap_or("post");
            let sig_hash = fnv1a_hash(&format!(
                "{key_target}:{}",
                comment_text.as_deref().unwrap_or("")
            ));
            let dedupe_key = format!("archive:facebook:comment:{key_target}:{sig_hash}");
            events.push(ActivityEvent {
                id: format!("arch_fb_comment_{sig_hash}"),
                platform: "facebook".to_string(),
                event_type: "comment".to_string(),
                source_origin: "archive_import".to_string(),
                account_username: account_username.map(str::to_string),
                account_display_name: author_name.or_else(|| account_display_name.map(str::to_string)),
                post_id,
                post_url,
                post_text: comment_text,
                post_author_handle: author_handle,
                post_author_name: extract_fb_target_author_from_title(raw_title.as_deref()),
                target_username: None,
                target_display_name: None,
                target_url: None,
                activity_at,
                captured_at: captured_at.to_string(),
                source_browser: Some("facebook_archive".to_string()),
                dedupe_key,
                raw_meta: Some("{\"platform\":\"facebook\",\"targetKind\":\"comment\"}".to_string()),
            });
            continue;
        }

        if kind == "bookmark" {
            let save_text = raw_title.clone().or_else(|| {
                pairs
                    .iter()
                    .find(|(l, v, _)| (l.contains("description") || l.contains("text")) && !v.is_empty())
                    .map(|(_, v, _)| v.clone())
            });
            let post_url = clean_url.clone().or_else(|| raw_url.clone());
            if post_id.is_none() && post_url.is_none() && save_text.is_none() {
                skipped += 1;
                continue;
            }
            let key_part = if let Some(pid) = post_id.as_deref() {
                format!("post:{pid}")
            } else if let Some(u) = post_url.as_deref() {
                format!("url:{}", u.to_ascii_lowercase())
            } else {
                format!(
                    "raw:{}",
                    fnv1a_hash(&format!(
                        "{}:{}",
                        save_text.as_deref().unwrap_or(""),
                        activity_at.as_deref().unwrap_or(&idx.to_string())
                    ))
                )
            };
            let tk = target_kind.unwrap_or_else(|| "post".to_string());
            events.push(ActivityEvent {
                id: format!("arch_fb_bm_{}", fnv1a_hash(&key_part)),
                platform: "facebook".to_string(),
                event_type: "bookmark".to_string(),
                source_origin: "archive_import".to_string(),
                account_username: account_username.map(str::to_string),
                account_display_name: account_display_name.map(str::to_string),
                post_id,
                post_url,
                post_text: save_text,
                post_author_handle: author_handle,
                post_author_name: extract_fb_target_author_from_title(raw_title.as_deref()),
                target_username: None,
                target_display_name: None,
                target_url: None,
                activity_at,
                captured_at: captured_at.to_string(),
                source_browser: Some("facebook_archive".to_string()),
                dedupe_key: format!("archive:facebook:bookmark:{key_part}"),
                raw_meta: Some(
                    serde_json::json!({
                        "platform": "facebook",
                        "targetKind": tk,
                    })
                    .to_string(),
                ),
            });
            continue;
        }

        // kind == "like"
        let mut reaction_type = "like";
        let mut actor_name: Option<String> = None;
        let mut data_title = raw_title.clone();
        if let Some(data_arr) = item.get("data").and_then(|v| v.as_array()) {
            for entry in data_arr {
                if let Some(r_node) = entry.get("reaction") {
                    if let Some(s) = r_node.as_str() {
                        if let Some(r) = normalize_fb_reaction_label(s) {
                            reaction_type = r;
                        }
                    } else if let Some(obj) = r_node.as_object() {
                        if let Some(s) = obj.get("reaction").and_then(|v| v.as_str()) {
                            if let Some(r) = normalize_fb_reaction_label(s) {
                                reaction_type = r;
                            }
                        }
                        if actor_name.is_none() {
                            if let Some(a) = obj.get("actor").and_then(|v| v.as_str()) {
                                if !a.trim().is_empty() {
                                    actor_name = Some(a.trim().to_string());
                                }
                            }
                        }
                    }
                }
                if actor_name.is_none() {
                    if let Some(a) = entry.get("actor").and_then(|v| v.as_str()) {
                        if !a.trim().is_empty() {
                            actor_name = Some(a.trim().to_string());
                        }
                    }
                }
                if data_title.is_none() {
                    if let Some(t) = entry
                        .get("title")
                        .or_else(|| entry.get("name"))
                        .and_then(|v| v.as_str())
                    {
                        if !t.trim().is_empty() {
                            data_title = Some(t.trim().to_string());
                        }
                    }
                }
            }
        }
        if let Some((_, val, _)) = pairs.iter().find(|(l, _, _)| l.contains("reaction")) {
            if let Some(r) = normalize_fb_reaction_label(val) {
                reaction_type = r;
            }
        } else if let Some(t) = data_title.as_deref() {
            let t_lower = t.to_ascii_lowercase();
            for r in ["love", "care", "haha", "wow", "sad", "angry"] {
                if t_lower.contains(&format!("reacted {r}")) {
                    reaction_type = r;
                    break;
                }
            }
        }

        let page_name = item
            .get("name")
            .and_then(|v| v.as_str())
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let post_text = data_title.clone().or_else(|| page_name.clone());
        let post_url = clean_url.or(raw_url);
        if post_id.is_none() && post_url.is_none() && post_text.is_none() {
            skipped += 1;
            continue;
        }
        let key_part = if let Some(pid) = post_id.as_deref() {
            format!("post:{pid}")
        } else if let Some(u) = post_url.as_deref() {
            format!("url:{}", u.to_ascii_lowercase())
        } else {
            format!(
                "raw:{}",
                fnv1a_hash(&format!(
                    "{}:{}",
                    post_text.as_deref().unwrap_or(""),
                    activity_at.as_deref().unwrap_or(&idx.to_string())
                ))
            )
        };
        let tk = target_kind.unwrap_or_else(|| "post".to_string());
        let post_author_name =
            extract_fb_target_author_from_title(data_title.as_deref()).or(page_name);

        events.push(ActivityEvent {
            id: format!("arch_fb_like_{}", fnv1a_hash(&key_part)),
            platform: "facebook".to_string(),
            event_type: "like".to_string(),
            source_origin: "archive_import".to_string(),
            account_username: account_username.map(str::to_string),
            account_display_name: actor_name.or_else(|| account_display_name.map(str::to_string)),
            post_id,
            post_url,
            post_text,
            post_author_handle: author_handle,
            post_author_name,
            target_username: None,
            target_display_name: None,
            target_url: None,
            activity_at,
            captured_at: captured_at.to_string(),
            source_browser: Some("facebook_archive".to_string()),
            dedupe_key: format!("archive:facebook:like:{key_part}"),
            raw_meta: Some(
                serde_json::json!({
                    "platform": "facebook",
                    "reactionType": reaction_type,
                    "targetKind": tk,
                })
                .to_string(),
            ),
        });
    }

    (events, skipped)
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
            let raw_meta = extract_archive_meta(obj, expanded_url.as_deref());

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
                raw_meta,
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
            let raw_meta = extract_archive_meta(obj, expanded_url.as_deref());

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
                raw_meta,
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

fn build_filter_clause(filter: &ActivityFilter, use_fts: bool) -> (String, Vec<Value>) {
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
        if let Some(fts_query) = use_fts.then(|| build_fts_match_query(&q)).flatten() {
            let pat = format!("%{q}%");
            clauses.push(
                "(activities.rowid IN (SELECT rowid FROM activities_fts WHERE activities_fts MATCH ?) OR LOWER(COALESCE(raw_meta,'')) LIKE ?)"
                    .to_string(),
            );
            values.push(Value::Text(fts_query));
            values.push(Value::Text(pat));
        } else {
            let pat = format!("%{q}%");
            clauses.push(
                "(LOWER(COALESCE(post_text,'')) LIKE ? OR LOWER(COALESCE(post_author_handle,'')) LIKE ? OR LOWER(COALESCE(target_username,'')) LIKE ? OR LOWER(COALESCE(post_id,'')) LIKE ? OR LOWER(event_type) LIKE ? OR LOWER(COALESCE(platform,'x')) LIKE ? OR LOWER(COALESCE(raw_meta,'')) LIKE ?)"
                    .to_string(),
            );
            for _ in 0..7 {
                values.push(Value::Text(pat.clone()));
            }
        }
    }

    if clauses.is_empty() {
        (String::new(), values)
    } else {
        (format!("WHERE {}", clauses.join(" AND ")), values)
    }
}

const FTS_SCHEMA_SQL: &str = "
    CREATE VIRTUAL TABLE IF NOT EXISTS activities_fts USING fts5(
        post_text,
        post_author_handle,
        post_author_name,
        target_username,
        target_display_name,
        account_username,
        post_id,
        platform,
        event_type,
        content='activities',
        content_rowid='rowid'
    );
    CREATE TRIGGER IF NOT EXISTS activities_ai AFTER INSERT ON activities BEGIN
        INSERT INTO activities_fts(
            rowid, post_text, post_author_handle, post_author_name,
            target_username, target_display_name, account_username,
            post_id, platform, event_type
        ) VALUES (
            new.rowid, new.post_text, new.post_author_handle, new.post_author_name,
            new.target_username, new.target_display_name, new.account_username,
            new.post_id, new.platform, new.event_type
        );
    END;
    CREATE TRIGGER IF NOT EXISTS activities_ad AFTER DELETE ON activities BEGIN
        INSERT INTO activities_fts(
            activities_fts, rowid, post_text, post_author_handle, post_author_name,
            target_username, target_display_name, account_username,
            post_id, platform, event_type
        ) VALUES (
            'delete', old.rowid, old.post_text, old.post_author_handle, old.post_author_name,
            old.target_username, old.target_display_name, old.account_username,
            old.post_id, old.platform, old.event_type
        );
    END;
    CREATE TRIGGER IF NOT EXISTS activities_au AFTER UPDATE ON activities BEGIN
        INSERT INTO activities_fts(
            activities_fts, rowid, post_text, post_author_handle, post_author_name,
            target_username, target_display_name, account_username,
            post_id, platform, event_type
        ) VALUES (
            'delete', old.rowid, old.post_text, old.post_author_handle, old.post_author_name,
            old.target_username, old.target_display_name, old.account_username,
            old.post_id, old.platform, old.event_type
        );
        INSERT INTO activities_fts(
            rowid, post_text, post_author_handle, post_author_name,
            target_username, target_display_name, account_username,
            post_id, platform, event_type
        ) VALUES (
            new.rowid, new.post_text, new.post_author_handle, new.post_author_name,
            new.target_username, new.target_display_name, new.account_username,
            new.post_id, new.platform, new.event_type
        );
    END;
";

fn init_or_repair_fts(conn: &Connection) -> bool {
    if conn.execute_batch(FTS_SCHEMA_SQL).is_ok() {
        let schema_ver: i64 = conn
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap_or(0);
        if schema_ver >= 2 {
            return true;
        }
        if conn
            .execute_batch("INSERT INTO activities_fts(activities_fts) VALUES('rebuild');")
            .is_ok()
        {
            let _ = conn.pragma_update(None, "user_version", 2i64);
            return true;
        }
    }

    let _ = conn.execute_batch(
        "DROP TRIGGER IF EXISTS activities_ai;
         DROP TRIGGER IF EXISTS activities_ad;
         DROP TRIGGER IF EXISTS activities_au;
         DROP TABLE IF EXISTS activities_fts;",
    );
    if conn.execute_batch(FTS_SCHEMA_SQL).is_err() {
        return false;
    }
    if conn
        .execute_batch("INSERT INTO activities_fts(activities_fts) VALUES('rebuild');")
        .is_ok()
    {
        let _ = conn.pragma_update(None, "user_version", 2i64);
        true
    } else {
        false
    }
}

fn build_fts_match_query(raw: &str) -> Option<String> {
    let tokens: Vec<String> = raw
        .split_whitespace()
        .filter_map(|part| {
            let cleaned: String = part
                .trim_start_matches('@')
                .chars()
                .filter(|c| c.is_alphanumeric() || *c == '_' || *c == '-')
                .collect();
            if cleaned.is_empty() {
                None
            } else {
                Some(format!("\"{cleaned}\"*"))
            }
        })
        .collect();
    if tokens.is_empty() {
        None
    } else {
        Some(tokens.join(" "))
    }
}

fn extract_archive_meta(obj: &JsonValue, expanded_url: Option<&str>) -> Option<String> {
    let mut has_media = false;
    let mut quoted_post_url: Option<String> = None;

    if let Some(u) = expanded_url {
        if u.contains("/photo/") || u.contains("/video/") {
            has_media = true;
        }
    }
    if let Some(ext) = obj.get("extendedEntities").or_else(|| obj.get("entities")) {
        if ext.get("media").and_then(|v| v.as_array()).is_some_and(|a| !a.is_empty()) {
            has_media = true;
        }
        if let Some(urls) = ext.get("urls").and_then(|v| v.as_array()) {
            for entry in urls {
                if let Some(exp) = entry.get("expanded_url").or_else(|| entry.get("expandedUrl")).and_then(|v| v.as_str()) {
                    if (exp.contains("x.com/") || exp.contains("twitter.com/")) && exp.contains("/status/") {
                        quoted_post_url = Some(exp.to_string());
                        break;
                    }
                }
            }
        }
    }

    if !has_media && quoted_post_url.is_none() {
        return None;
    }

    Some(
        serde_json::json!({
            "platform": "x",
            "hasMedia": has_media,
            "quotedPostUrl": quoted_post_url,
        })
        .to_string(),
    )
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
    if trimmed.is_empty() || trimmed == "twitter" || trimmed == "x.com" || trimmed == "twitter.com" {
        "x".to_string()
    } else if matches!(
        trimmed.as_str(),
        "fb" | "fb.com" | "www.fb.com" | "facebook.com" | "www.facebook.com" | "web.facebook.com" | "m.facebook.com" | "mbasic.facebook.com"
    ) {
        "facebook".to_string()
    } else {
        trimmed.chars().take(32).collect()
    }
}

fn migrate_activities_check_constraint(conn: &mut Connection) -> Result<(), String> {
    let table_sql: Option<String> = conn
        .query_row(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'activities'",
            [],
            |r| r.get(0),
        )
        .ok();
    let Some(sql) = table_sql else {
        return Ok(());
    };
    if sql.contains("'track'") {
        return Ok(());
    }

    let _ = conn.pragma_update(None, "foreign_keys", "OFF");
    let mig_res = (|| -> Result<(), String> {
        let tx = conn
            .transaction()
            .map_err(|e| format!("Failed starting activities migration tx: {e}"))?;
        tx.execute_batch(
            "DROP TRIGGER IF EXISTS activities_ai;
             DROP TRIGGER IF EXISTS activities_ad;
             DROP TRIGGER IF EXISTS activities_au;
             DROP TABLE IF EXISTS activities_fts;
             DROP TABLE IF EXISTS activities_migrating;
             CREATE TABLE activities_migrating (
                id TEXT PRIMARY KEY,
                platform TEXT NOT NULL DEFAULT 'x',
                event_type TEXT NOT NULL CHECK(event_type IN ('like','unlike','dislike','undislike','bookmark','unbookmark','follow','unfollow','comment','rating','review','interest','collection','share','repost','unrepost','track')),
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
            INSERT INTO activities_migrating (
                id, platform, event_type, source_origin, account_username, account_display_name,
                post_id, post_url, post_text, post_author_handle, post_author_name,
                target_username, target_display_name, target_url,
                activity_at, captured_at, source_browser, dedupe_key, raw_meta
            )
            SELECT
                id, COALESCE(platform, 'x'), event_type, source_origin, account_username, account_display_name,
                post_id, post_url, post_text, post_author_handle, post_author_name,
                target_username, target_display_name, target_url,
                activity_at, captured_at, source_browser, dedupe_key, raw_meta
            FROM activities;
            DROP TABLE activities;
            ALTER TABLE activities_migrating RENAME TO activities;
            CREATE INDEX IF NOT EXISTS idx_activities_sort_time
                ON activities(COALESCE(activity_at, captured_at) DESC, id DESC);
            CREATE INDEX IF NOT EXISTS idx_activities_type ON activities(event_type);
            CREATE INDEX IF NOT EXISTS idx_activities_origin ON activities(source_origin);
            CREATE INDEX IF NOT EXISTS idx_activities_post_id ON activities(post_id);
            CREATE INDEX IF NOT EXISTS idx_activities_author ON activities(post_author_handle);
            CREATE INDEX IF NOT EXISTS idx_activities_target ON activities(target_username);
            CREATE INDEX IF NOT EXISTS idx_activities_account ON activities(account_username);
            CREATE INDEX IF NOT EXISTS idx_activities_platform ON activities(platform);",
        )
        .map_err(|e| format!("Failed migrating activities schema: {e}"))?;
        tx.commit()
            .map_err(|e| format!("Failed committing activities migration: {e}"))?;
        Ok(())
    })();
    let _ = conn.pragma_update(None, "foreign_keys", "ON");
    mig_res?;
    let _ = conn.pragma_update(None, "user_version", 1i64);
    Ok(())
}

fn is_valid_event_type(s: &str) -> bool {
    matches!(
        s,
        "like" | "unlike" | "dislike" | "undislike" | "bookmark" | "unbookmark" | "follow" | "unfollow" | "comment"
            | "rating" | "review" | "interest" | "collection" | "share" | "repost" | "unrepost" | "track"
    )
}

fn is_valid_origin(s: &str) -> bool {
    matches!(s, "live_extension" | "archive_import")
}

fn clean_numeric_post_id(raw: Option<&str>) -> Option<String> {
    let trimmed = raw?.trim();
    if !trimmed.is_empty() && trimmed.chars().all(|c| c.is_ascii_digit()) {
        Some(trimmed.to_string())
    } else {
        None
    }
}

fn normalize_x_backfill_url(
    post_id: Option<&str>,
    post_url: Option<&str>,
    author_handle: Option<&str>,
) -> Option<String> {
    let id = clean_numeric_post_id(post_id).or_else(|| post_url.and_then(extract_post_id));
    if let Some(status_id) = id {
        let handle = post_url
            .and_then(extract_handle_from_url)
            .or_else(|| {
                author_handle
                    .map(|h| h.trim().trim_start_matches('@').to_string())
                    .filter(|h| {
                        !h.is_empty()
                            && !h.eq_ignore_ascii_case("i")
                            && !h.eq_ignore_ascii_case("intent")
                    })
            });
        return match handle {
            Some(h) => Some(format!("https://x.com/{h}/status/{status_id}")),
            None => Some(format!("https://x.com/i/status/{status_id}")),
        };
    }

    let raw = post_url?.trim();
    let rest = raw
        .strip_prefix("https://x.com/")
        .or_else(|| raw.strip_prefix("https://www.x.com/"))
        .or_else(|| raw.strip_prefix("https://twitter.com/"))
        .or_else(|| raw.strip_prefix("https://www.twitter.com/"))
        .or_else(|| raw.strip_prefix("http://x.com/"))
        .or_else(|| raw.strip_prefix("http://twitter.com/"))?;
    let without_query = rest.split(['?', '#']).next().unwrap_or(rest);
    let cleaned = without_query
        .split("/photo/")
        .next()
        .unwrap_or(without_query)
        .split("/video/")
        .next()
        .unwrap_or(without_query)
        .trim_end_matches('/');
    if cleaned.is_empty() {
        None
    } else {
        Some(format!("https://x.com/{cleaned}"))
    }
}

pub fn strip_x_translation_chrome(text: &str) -> String {
    let mut s = text.trim();
    loop {
        let trimmed = s
            .trim_start_matches(|c: char| c.is_whitespace() || matches!(c, '∅' | '⊘' | '•' | '·'));
        let lower = trimmed.to_ascii_lowercase();
        let prefix_len = if lower.starts_with("auto-translated") {
            "auto-translated".len()
        } else if lower.starts_with("auto translated") {
            "auto translated".len()
        } else if lower.starts_with("translated from ") {
            let after_from = &trimmed["translated from ".len()..];
            let markers = [
                "show original",
                "view original",
                "see original",
                "rate this translation",
                "translated by grok",
            ];
            let after_lower = after_from.to_ascii_lowercase();
            let mut found_end: Option<usize> = None;
            for marker in markers {
                if let Some(pos) = after_lower.find(marker) {
                    if pos <= 45 {
                        found_end = Some("translated from ".len() + pos + marker.len());
                        break;
                    }
                }
            }
            match found_end {
                Some(end) => end,
                None => break,
            }
        } else {
            break;
        };

        let after_prefix = &trimmed[prefix_len..];
        let after_prefix_trimmed =
            after_prefix.trim_start_matches(|c: char| c.is_whitespace() || matches!(c, '•' | '·' | '|'));
        let after_lower = after_prefix_trimmed.to_ascii_lowercase();
        let mut next = after_prefix_trimmed;
        for marker in [
            "show original",
            "view original",
            "see original",
            "rate this translation",
            "translated by grok",
        ] {
            if after_lower.starts_with(marker) {
                next = &after_prefix_trimmed[marker.len()..];
                break;
            }
        }
        let next_trimmed = next.trim();
        if next_trimmed.len() == s.len() {
            break;
        }
        s = next_trimmed;
    }
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn is_missing_or_placeholder_x_caption(text: Option<&str>) -> bool {
    let Some(raw) = text else {
        return true;
    };
    let trimmed = strip_x_translation_chrome(raw);
    if trimmed.is_empty() {
        return true;
    }
    let lower = trimmed.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "no post text captured."
            | "no post text recorded in source."
            | "show original"
            | "view original"
            | "see original"
            | "translate post"
            | "see translation"
            | "rate this translation"
            | "translated by grok"
            | "auto-translated"
            | "auto translated"
    ) {
        return true;
    }

    let stripped_chrome = trimmed
        .trim_start_matches(|c: char| c.is_whitespace() || matches!(c, '∅' | '⊘' | '•' | '·'));
    let sc_lower = stripped_chrome.to_ascii_lowercase();
    if sc_lower.starts_with("translated from ") {
        let rest = &stripped_chrome["translated from ".len()..];
        let mut rest_clean = rest.trim();
        for marker in [
            "show original",
            "view original",
            "see original",
            "rate this translation",
            "translated by grok",
        ] {
            if let Some(pos) = rest_clean.to_ascii_lowercase().rfind(marker) {
                if pos + marker.len() == rest_clean.len() {
                    rest_clean = rest_clean[..pos].trim();
                    break;
                }
            }
        }
        if !rest_clean.is_empty()
            && rest_clean.chars().count() <= 40
            && rest_clean
                .chars()
                .all(|c| c.is_alphabetic() || c.is_whitespace() || matches!(c, '(' | ')' | '/' | '-'))
        {
            return true;
        }
    }

    if lower.starts_with("[media]") {
        let rest = trimmed["[media]".len()..].trim();
        if rest.is_empty() {
            return true;
        }
        let rest_lower = rest.to_ascii_lowercase();
        if matches!(
            rest_lower.as_str(),
            "image"
                | "photo"
                | "video"
                | "gif"
                | "embedded video"
                | "avatar"
                | "profile picture"
                | "画像"
                | "写真"
                | "動画"
        ) {
            return true;
        }
        if let Some(handle) = rest.strip_prefix('@') {
            if !handle.is_empty()
                && handle.len() <= 30
                && handle.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
            {
                return true;
            }
        }
    }

    false
}

struct DedupeSurvivor {
    rowid: i64,
    id: String,
    platform: String,
    event_type: String,
    source_origin: String,
    account_username: Option<String>,
    account_display_name: Option<String>,
    post_id: Option<String>,
    post_url: Option<String>,
    post_text: Option<String>,
    post_author_handle: Option<String>,
    post_author_name: Option<String>,
    target_username: Option<String>,
    target_display_name: Option<String>,
    target_url: Option<String>,
    activity_at: Option<String>,
    captured_at: String,
    source_browser: Option<String>,
    dedupe_key: String,
    raw_meta: Option<String>,
    has_activity_at: bool,
    origin_rank: u8,
    effective_ts_ms: i64,
    richness_score: u8,
    dirty: bool,
    dup_count: i64,
}

impl DedupeSurvivor {
    fn finalize_scores(&mut self) {
        self.has_activity_at = self
            .activity_at
            .as_deref()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);

        self.origin_rank = if self.source_origin == "live_extension" {
            if self.dedupe_key.starts_with("live:") {
                3
            } else {
                2
            }
        } else {
            1
        };

        let ts_str = self
            .activity_at
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(self.captured_at.as_str());
        self.effective_ts_ms = parse_rfc3339_millis(ts_str);

        let norm_plat = normalize_platform(&self.platform);
        let mut score: u8 = 0;
        if !is_missing_caption_for_platform(&norm_plat, self.post_text.as_deref()) {
            score += 3;
        }
        if self
            .post_author_handle
            .as_deref()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false)
        {
            score += 2;
        }
        if self
            .post_url
            .as_deref()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false)
        {
            score += 1;
        }
        if self
            .account_username
            .as_deref()
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false)
        {
            score += 1;
        }
        if self.raw_meta.is_some() {
            score += 1;
        }
        self.richness_score = score;
    }
}

fn parse_rfc3339_millis(ts: &str) -> i64 {
    chrono::DateTime::parse_from_rfc3339(ts.trim())
        .map(|dt| dt.timestamp_millis())
        .unwrap_or(i64::MAX)
}

fn is_missing_caption_for_platform(platform: &str, text: Option<&str>) -> bool {
    if platform == "x" {
        is_missing_or_placeholder_x_caption(text)
    } else {
        text.map(|s| s.trim().is_empty()).unwrap_or(true)
    }
}

fn extract_target_handle_for_dedupe(
    platform: &str,
    target_username: Option<&str>,
    target_url: Option<&str>,
) -> Option<String> {
    if let Some(u) = target_username
        .map(|s| s.trim().trim_start_matches('@').to_ascii_lowercase())
        .filter(|s| !s.is_empty())
    {
        return Some(u);
    }
    let url = target_url?.trim();
    if url.is_empty() {
        return None;
    }
    if platform == "x" {
        if let Some(h) = extract_handle_from_url(url) {
            return Some(h.to_ascii_lowercase());
        }
    }
    if platform == "facebook" {
        let (_, _, handle, _) = parse_facebook_url_rs(url);
        if let Some(h) = handle {
            return Some(h.to_ascii_lowercase());
        }
    }
    let without_query = url.split(['?', '#']).next().unwrap_or(url).trim_end_matches('/');
    let seg = without_query.rsplit('/').next()?.trim().trim_start_matches('@').to_ascii_lowercase();
    if seg.is_empty() {
        None
    } else {
        Some(seg)
    }
}

fn normalize_generic_post_url(url: &str) -> Option<String> {
    let trimmed = url.trim();
    if trimmed.is_empty() {
        return None;
    }
    let without_hash = trimmed.split('#').next().unwrap_or(trimmed).trim_end_matches('/');
    if without_hash.is_empty() {
        None
    } else {
        Some(without_hash.to_ascii_lowercase())
    }
}

#[allow(clippy::too_many_arguments)]
fn build_canonical_dedupe_key(
    id: &str,
    platform: &str,
    event_type: &str,
    post_id: Option<&str>,
    post_url: Option<&str>,
    post_author_handle: Option<&str>,
    post_text: Option<&str>,
    target_username: Option<&str>,
    target_url: Option<&str>,
) -> String {
    let raw_plat = normalize_platform(platform);
    let norm_platform = if raw_plat == "twitter" {
        "x".to_string()
    } else {
        raw_plat
    };
    let norm_event = event_type.trim().to_ascii_lowercase();
    if matches!(norm_platform.as_str(), "discord" | "reddit" | "github" | "instagram" | "pinterest" | "imdb" | "spotify") {
        // Preserve separate transitions and account histories for these platforms.
        return format!("id:{id}");
    }

    if norm_event == "follow" || norm_event == "unfollow" {
        if let Some(handle) =
            extract_target_handle_for_dedupe(&norm_platform, target_username, target_url)
        {
            return format!("{norm_platform}|{norm_event}|user:{handle}");
        }
        if let Some(url) = target_url.and_then(normalize_generic_post_url) {
            return format!("{norm_platform}|{norm_event}|url:{url}");
        }
        return format!("id:{id}");
    }

    let post_key = if norm_platform == "x" {
        clean_numeric_post_id(post_id)
            .or_else(|| post_url.and_then(extract_post_id))
            .map(|pid| format!("post:{pid}"))
            .or_else(|| {
                post_id
                    .map(|s| s.trim().to_ascii_lowercase())
                    .filter(|s| !s.is_empty())
                    .map(|pid| format!("post:{pid}"))
            })
            .or_else(|| {
                normalize_x_backfill_url(None, post_url, post_author_handle)
                    .map(|u| format!("url:{}", u.to_ascii_lowercase()))
            })
    } else if norm_platform == "facebook" {
        let fb_parsed = post_url.map(parse_facebook_url_rs);
        let fb_pid = fb_parsed.as_ref().and_then(|(pid, _, _, _)| pid.clone());
        let fb_url = fb_parsed.and_then(|(_, u, _, _)| u);
        post_id
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .or_else(|| fb_pid.map(|s| s.to_ascii_lowercase()))
            .map(|pid| format!("post:{pid}"))
            .or_else(|| fb_url.map(|u| format!("url:{}", u.to_ascii_lowercase())))
            .or_else(|| post_url.and_then(normalize_generic_post_url).map(|u| format!("url:{u}")))
    } else {
        post_id
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| !s.is_empty())
            .map(|pid| format!("post:{pid}"))
            .or_else(|| post_url.and_then(normalize_generic_post_url).map(|u| format!("url:{u}")))
    };

    if norm_event == "comment" {
        let norm_text = post_text
            .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" ").to_ascii_lowercase())
            .unwrap_or_default();
        if let Some(pk) = post_key {
            if !norm_text.is_empty() && !is_missing_caption_for_platform(&norm_platform, Some(&norm_text)) {
                return format!("{norm_platform}|comment|{pk}|{norm_text}");
            }
        }
        return format!("id:{id}");
    }

    match post_key {
        Some(pk) => format!("{norm_platform}|{norm_event}|{pk}"),
        None => format!("id:{id}"),
    }
}

fn is_better_dedupe_survivor(
    cand: &DedupeSurvivor,
    existing: &DedupeSurvivor,
    latest_undo_ts: Option<i64>,
) -> bool {
    if cand.has_activity_at != existing.has_activity_at {
        return cand.has_activity_at;
    }
    if cand.origin_rank != existing.origin_rank {
        return cand.origin_rank > existing.origin_rank;
    }
    if cand.effective_ts_ms != existing.effective_ts_ms {
        let min_ts = cand.effective_ts_ms.min(existing.effective_ts_ms);
        let max_ts = cand.effective_ts_ms.max(existing.effective_ts_ms);
        let has_intervening_undo = latest_undo_ts
            .map(|u| u > min_ts && u <= max_ts)
            .unwrap_or(false);
        return if has_intervening_undo {
            cand.effective_ts_ms > existing.effective_ts_ms
        } else {
            cand.effective_ts_ms < existing.effective_ts_ms
        };
    }
    if cand.richness_score != existing.richness_score {
        return cand.richness_score > existing.richness_score;
    }
    cand.rowid < existing.rowid
}

fn coalesce_opt_str(dst: &mut Option<String>, src: Option<&String>) -> bool {
    let dst_empty = dst.as_deref().map(|s| s.trim().is_empty()).unwrap_or(true);
    if dst_empty {
        if let Some(val) = src {
            if !val.trim().is_empty() {
                *dst = Some(val.clone());
                return true;
            }
        }
    }
    false
}

fn merge_dedupe_metadata(winner: &mut DedupeSurvivor, donor: &DedupeSurvivor) {
    let norm_plat = normalize_platform(&winner.platform);
    let mut changed = false;

    if is_missing_caption_for_platform(&norm_plat, winner.post_text.as_deref())
        && !is_missing_caption_for_platform(&norm_plat, donor.post_text.as_deref())
    {
        winner.post_text = donor.post_text.clone();
        changed = true;
    }

    changed |= coalesce_opt_str(&mut winner.account_username, donor.account_username.as_ref());
    changed |= coalesce_opt_str(&mut winner.account_display_name, donor.account_display_name.as_ref());
    changed |= coalesce_opt_str(&mut winner.post_url, donor.post_url.as_ref());
    changed |= coalesce_opt_str(&mut winner.post_author_handle, donor.post_author_handle.as_ref());
    changed |= coalesce_opt_str(&mut winner.post_author_name, donor.post_author_name.as_ref());
    changed |= coalesce_opt_str(&mut winner.target_username, donor.target_username.as_ref());
    changed |= coalesce_opt_str(&mut winner.target_display_name, donor.target_display_name.as_ref());
    changed |= coalesce_opt_str(&mut winner.target_url, donor.target_url.as_ref());
    changed |= coalesce_opt_str(&mut winner.activity_at, donor.activity_at.as_ref());
    changed |= coalesce_opt_str(&mut winner.source_browser, donor.source_browser.as_ref());
    changed |= coalesce_opt_str(&mut winner.raw_meta, donor.raw_meta.as_ref());

    if changed {
        winner.dirty = true;
    }
}



#[cfg(test)]
mod activity_undo_tests {
    use super::*;

    #[test]
    fn imdb_rescan_repairs_existing_titles_and_preserves_their_distinct_ratings() {
        let dir = std::env::temp_dir().join(format!("memor-imdb-title-{:032x}", rand::random::<u128>()));
        fs::create_dir(&dir).unwrap();
        let db = Database::open(&dir).unwrap();
        let build = |id: &str, event_type: &str, post_text: Option<&str>| -> ActivityEvent {
            serde_json::from_value(serde_json::json!({
                "id": id, "dedupeKey": id, "platform": "imdb", "eventType": event_type,
                "sourceOrigin": "live_extension", "postId": "tt123", "postText": post_text,
                "postUrl": "https://www.imdb.com/title/tt123/",
                "capturedAt": "2026-12-31T01:00:00Z"
            })).unwrap()
        };
        db.insert_events_tx(&[
            build("rate8", "rating", Some("tt123 · 8/10")),
            build("rate7", "rating", Some("tt123 · 7/10")),
            build("watchlist", "bookmark", None),
        ]).unwrap();
        let mut corrected = build("rate8", "rating", Some("Real Movie · 8/10"));
        corrected.raw_meta = Some(r#"{"mediaTitle":"Real Movie","rating":8}"#.into());
        assert_eq!(db.insert_events_tx(&[corrected]).unwrap().1, vec!["rate8"]);
        let conn = db.conn.lock().unwrap();
        for (id, expected) in [("rate8", "Real Movie · 8/10"), ("rate7", "Real Movie · 7/10"), ("watchlist", "Real Movie")] {
            let actual: String = conn.query_row("SELECT post_text FROM activities WHERE id=?1", [id], |row| row.get(0)).unwrap();
            assert_eq!(actual, expected);
        }
        drop(conn);
        drop(db);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn captured_platform_events_appear_in_the_filtered_timeline() {
        let dir = std::env::temp_dir().join(format!("memor-reddit-{:032x}", rand::random::<u128>()));
        fs::create_dir(&dir).unwrap();
        let db = Database::open(&dir).unwrap();
        let events: Vec<ActivityEvent> = [
            ("reddit", "like", "t3_feed", "https://www.reddit.com/comments/feed/"),
            ("reddit", "bookmark", "t3_saved", "https://www.reddit.com/comments/saved/"),
            ("reddit", "comment", "t1_reply", "https://www.reddit.com/comments/feed/_/reply/"),
            ("instagram", "like", "photo", "https://www.instagram.com/p/photo/"),
            ("pinterest", "collection", "board", "https://www.pinterest.com/reader/board/"),
            ("pinterest", "bookmark", "123", "https://www.pinterest.com/pin/123/"),
            ("imdb", "rating", "tt123", "https://www.imdb.com/title/tt123/"),
            ("imdb", "review", "rw123", "https://www.imdb.com/review/rw123/"),
            ("imdb", "interest", "in123", "https://www.imdb.com/interest/in123/"),
        ]
        .into_iter()
        .map(|(platform, event_type, post_id, url)| serde_json::from_value(serde_json::json!({
            "id": format!("{platform}:{event_type}:{post_id}"),
            "dedupeKey": format!("{platform}:{event_type}:{post_id}"),
            "platform": platform, "eventType": event_type,
            "sourceOrigin": "live_extension", "postId": post_id, "accountUsername": "reader",
            "postUrl": url,
            "capturedAt": "2026-12-31T01:00:00Z"
        })).unwrap())
        .collect();
        assert_eq!(db.insert_events_tx(&events).unwrap().0.len(), events.len());
        assert_eq!(db.insert_events_tx(&events).unwrap().1.len(), events.len());
        for (platform, total) in [("reddit", 3), ("instagram", 1), ("pinterest", 2), ("imdb", 3)] {
            let result = db.query_activities(&ActivityFilter {
                platform: platform.into(), search: String::new(), event_type: "all".into(),
                source_origin: "all".into(), username: String::new(), date_from: String::new(),
                date_to: String::new(), sort_order: "newest".into(), page: 1, page_size: 25,
            }).unwrap();
            assert_eq!(result.total_count, total);
            assert!(result.items.iter().all(|event| event.platform == platform));
        }
        drop(db);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn catch_up_deduplicates_stars_per_account_and_accepts_a_later_restar() {
        let dir = std::env::temp_dir().join(format!("memor-stars-{:032x}", rand::random::<u128>()));
        fs::create_dir(&dir).unwrap();
        let db = Database::open(&dir).unwrap();
        let make = |id: &str, account: &str, event_type: &str, captured: &str| -> ActivityEvent {
            serde_json::from_value(serde_json::json!({
                "id": id, "platform": "github", "eventType": event_type,
                "sourceOrigin": "live_extension", "postId": "owner/repo", "accountUsername": account,
                "capturedAt": captured, "dedupeKey": id,
            })).unwrap()
        };
        let insert = |event| db.insert_events_tx(&[event]).unwrap().0.len();
        assert_eq!(insert(make("live:first-star", "one", "bookmark", "2026-12-31T01:00:00Z")), 1);
        assert_eq!(insert(make("sync:repeat", "one", "bookmark", "2026-12-31T02:00:00Z")), 0);
        assert_eq!(insert(make("sync:other-account", "two", "bookmark", "2026-12-31T02:00:00Z")), 1);
        assert_eq!(insert(make("live:unstar", "one", "unbookmark", "2026-12-31T03:00:00Z")), 1);
        assert_eq!(insert(make("sync:restar", "one", "bookmark", "2026-12-31T04:00:00Z")), 1);
        drop(db);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn local_delete_returns_only_removed_rows_and_undo_preserves_existing_records() {
        let dir = std::env::temp_dir().join(format!("memor-undo-{:032x}", rand::random::<u128>()));
        fs::create_dir(&dir).unwrap();
        let db = Database::open(&dir).unwrap();
        let record: ActivityEvent = serde_json::from_value(serde_json::json!({
            "id": "message", "platform": "discord", "eventType": "comment",
            "sourceOrigin": "live_extension", "postId": "123", "postText": "original",
            "capturedAt": "2026-12-31T00:00:00Z", "dedupeKey": "discord:message:123"
        })).unwrap();
        assert_eq!(db.insert_events_tx(std::slice::from_ref(&record)).unwrap().0.len(), 1);
        let removed = db.delete_activities(&["message".into(), "missing".into(), "message".into()]).unwrap();
        assert_eq!(removed.len(), 1);
        assert_eq!(removed[0].post_text, record.post_text);
        assert_eq!(db.undo_activity_deletion(&removed).unwrap(), 1);
        assert_eq!(db.undo_activity_deletion(&removed).unwrap(), 0);
        let deleted_again = db.delete_activities(&["message".into()]).unwrap();
        assert_eq!(deleted_again[0].captured_at, record.captured_at);
        drop(db);
        fs::remove_dir_all(dir).unwrap();
    }
}
