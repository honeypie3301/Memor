use crate::db::Database;
use crate::models::{
    ActivityEvent, BridgeConfig, BridgeConfigPatch, CaptionBackfillStatus, RebuildAccountState,
    RebuildCheckpointPayload, XCaptionUpdate,
};
use rand::RngCore;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::thread::JoinHandle;
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tiny_http::{Header, Method, Response, Server, StatusCode};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BatchSyncPayload {
    browser: Option<String>,
    extension_id: Option<String>,
    extension_version: Option<String>,
    pending_total_before_batch: Option<i64>,
    events: Vec<ActivityEvent>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct QueueStatusPayload {
    browser: Option<String>,
    extension_id: Option<String>,
    pending_count: i64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CaptionUpdatePayload {
    #[serde(default)]
    updates: Vec<XCaptionUpdate>,
    #[serde(default)]
    clear_request: bool,
    extension_version: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CaptionStatusPayload {
    state: Option<String>,
    message: Option<String>,
    checked_posts: Option<i64>,
    total_posts: Option<i64>,
    resolved_posts: Option<i64>,
    updated_rows: Option<i64>,
    skipped_posts: Option<i64>,
    extension_version: Option<String>,
    error: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RebuildAccountPayload {
    platform: Option<String>,
    handle: Option<String>,
    extension_version: Option<String>,
    error: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct BatchSyncResponse {
    ack_ids: Vec<String>,
    duplicate_ids: Vec<String>,
    rejected: usize,
    server_time: String,
    backfill_requested: bool,
    rebuild_requested: bool,
    account_check_requested: bool,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PersistedBridgeFile {
    port: u16,
    secret: String,
    allowed_extension_ids: Vec<String>,
    auto_start_bridge: bool,
}

struct ListenerHandle {
    stop: Arc<AtomicBool>,
    server: Arc<Server>,
    join: Option<JoinHandle<()>>,
}

pub struct BridgeState {
    config_path: PathBuf,
    extension_dir: PathBuf,
    pub config: Mutex<BridgeConfig>,
    pub discord_management: Mutex<Option<crate::discord::ManageJob>>,
    pub listening: Arc<AtomicBool>,
    pub backfill_requested: Arc<AtomicBool>,
    pub backfill_status: Mutex<CaptionBackfillStatus>,
    pub rebuild_requested: Arc<AtomicBool>,
    pub account_check_platform: Mutex<String>,
    pub account_check_requested: Arc<AtomicBool>,
    pub detected_account: Mutex<RebuildAccountState>,
    pub last_bind_error: Mutex<Option<String>>,
    runtime: Mutex<Option<ListenerHandle>>,
}

impl BridgeState {
    pub fn load_or_create(app_dir: &Path, extension_dir: PathBuf) -> Result<Self, String> {
        let config_path = app_dir.join("bridge.json");
        let persisted: PersistedBridgeFile = if config_path.exists() {
            let raw = fs::read_to_string(&config_path)
                .map_err(|e| format!("Failed reading bridge.json: {e}"))?;
            serde_json::from_str(&raw).unwrap_or_else(|_| PersistedBridgeFile {
                port: 47832,
                secret: generate_secret_hex(),
                allowed_extension_ids: Vec::new(),
                auto_start_bridge: true,
            })
        } else {
            let fresh = PersistedBridgeFile {
                port: 47832,
                secret: generate_secret_hex(),
                allowed_extension_ids: Vec::new(),
                auto_start_bridge: true,
            };
            save_bridge_file(&config_path, &fresh)?;
            fresh
        };

        let cfg = BridgeConfig {
            port: persisted.port,
            secret: persisted.secret,
            allowed_extension_ids: persisted.allowed_extension_ids,
            auto_start_bridge: persisted.auto_start_bridge,
            extension_dir_path: extension_dir.to_string_lossy().to_string(),
        };

        Ok(Self {
            config_path,
            extension_dir,
            config: Mutex::new(cfg),
            discord_management: Mutex::new(None),
            listening: Arc::new(AtomicBool::new(false)),
            backfill_requested: Arc::new(AtomicBool::new(false)),
            backfill_status: Mutex::new(CaptionBackfillStatus::default()),
            rebuild_requested: Arc::new(AtomicBool::new(false)),
            account_check_requested: Arc::new(AtomicBool::new(false)),
            account_check_platform: Mutex::new("x".into()),
            detected_account: Mutex::new(RebuildAccountState::default()),
            last_bind_error: Mutex::new(None),
            runtime: Mutex::new(None),
        })
    }

    pub fn get_detected_account(&self) -> RebuildAccountState {
        self.detected_account
            .lock()
            .map(|a| a.clone())
            .unwrap_or_default()
    }

    pub fn set_detected_account(&self, platform: Option<String>, handle: Option<String>, version: Option<String>, error: Option<String>) {
        let now = chrono::Utc::now().to_rfc3339();
        if let Ok(mut acc) = self.detected_account.lock() {
            acc.platform = platform.unwrap_or_else(|| "x".into());
            acc.handle = handle
                .map(|h| h.trim().trim_start_matches('@').to_ascii_lowercase())
                .filter(|s| !s.is_empty());
            acc.checked_at = Some(now);
            if let Some(v) = version.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()) {
                acc.extension_version = Some(v.chars().take(32).collect());
            }
            acc.error = error;
        }
        self.account_check_requested.store(false, Ordering::SeqCst);
    }

    pub fn get_backfill_status(&self) -> CaptionBackfillStatus {
        self.backfill_status
            .lock()
            .map(|s| s.clone())
            .unwrap_or_default()
    }

    pub fn record_extension_heartbeat(&self, version: Option<&str>) {
        let now = chrono::Utc::now().to_rfc3339();
        if let Ok(mut st) = self.backfill_status.lock() {
            st.last_extension_poll_at = Some(now);
            if let Some(v) = version.map(str::trim).filter(|s| !s.is_empty()) {
                st.extension_version = Some(v.chars().take(32).collect());
            }
        }
    }

    pub fn set_backfill_queued(&self, total_posts: i64, missing_rows: i64) {
        self.backfill_requested.store(true, Ordering::SeqCst);
        let now = chrono::Utc::now().to_rfc3339();
        if let Ok(mut st) = self.backfill_status.lock() {
            st.state = "queued".to_string();
            st.message = format!(
                "Waiting for Memor Sight to process {total_posts} unique post(s) ({missing_rows} row(s))..."
            );
            st.checked_posts = 0;
            st.total_posts = total_posts;
            st.resolved_posts = 0;
            st.updated_rows = 0;
            st.skipped_posts = 0;
            st.error = None;
            st.updated_at = Some(now);
        }
    }

    pub fn clear_backfill_request(&self) {
        self.backfill_requested.store(false, Ordering::SeqCst);
        let now = chrono::Utc::now().to_rfc3339();
        if let Ok(mut st) = self.backfill_status.lock() {
            if st.state == "queued" {
                st.state = "idle".to_string();
                st.message = String::new();
                st.error = None;
                st.updated_at = Some(now);
            }
        }
    }

    pub fn get_config(&self) -> BridgeConfig {
        self.config.lock().map(|c| c.clone()).unwrap_or(BridgeConfig {
            port: 47832,
            secret: String::new(),
            allowed_extension_ids: Vec::new(),
            auto_start_bridge: true,
            extension_dir_path: self.extension_dir.to_string_lossy().to_string(),
        })
    }

    pub fn get_last_bind_error(&self) -> Option<String> {
        self.last_bind_error.lock().ok().and_then(|e| e.clone())
    }

    pub fn sync_staged_extension_defaults(&self) {
        let cfg = self.get_config();
        let path = self.extension_dir.join("bridge-defaults.json");
        if let Some(parent) = path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let body = serde_json::json!({
            "bridgePort": cfg.port,
            "bridgeSecret": cfg.secret,
        })
        .to_string();
        let _ = fs::write(path, body);
    }

    pub fn rotate_secret(&self) -> Result<BridgeConfig, String> {
        let updated = {
            let mut cfg = self.config.lock().map_err(|_| "Lock poisoned".to_string())?;
            cfg.secret = generate_secret_hex();
            save_bridge_file(
                &self.config_path,
                &PersistedBridgeFile {
                    port: cfg.port,
                    secret: cfg.secret.clone(),
                    allowed_extension_ids: cfg.allowed_extension_ids.clone(),
                    auto_start_bridge: cfg.auto_start_bridge,
                },
            )?;
            cfg.clone()
        };
        self.sync_staged_extension_defaults();
        Ok(updated)
    }

    pub fn start_listener_if_enabled(
        self: &Arc<Self>,
        db: Arc<Database>,
        app: AppHandle,
    ) -> Result<(), String> {
        let cfg = self.get_config();
        if !cfg.auto_start_bridge {
            self.stop_listener();
            return Ok(());
        }
        self.restart_listener_on_port(cfg.port, db, app)
    }

    pub fn stop_listener(&self) {
        if let Ok(mut guard) = self.runtime.lock() {
            if let Some(mut handle) = guard.take() {
                handle.stop.store(true, Ordering::SeqCst);
                handle.server.unblock();
                if let Some(join) = handle.join.take() {
                    let _ = join.join();
                }
            }
        }
        self.listening.store(false, Ordering::SeqCst);
    }

    fn restart_listener_on_port(
        self: &Arc<Self>,
        port: u16,
        db: Arc<Database>,
        app: AppHandle,
    ) -> Result<(), String> {
        self.stop_listener();

        let addr = format!("127.0.0.1:{port}");
        let server = match Server::http(&addr) {
            Ok(s) => Arc::new(s),
            Err(err) => {
                let msg = format!("Could not bind localhost bridge on {addr}: {err}");
                self.listening.store(false, Ordering::SeqCst);
                if let Ok(mut e) = self.last_bind_error.lock() {
                    *e = Some(msg.clone());
                }
                return Err(msg);
            }
        };

        let stop = Arc::new(AtomicBool::new(false));
        let stop_thread = Arc::clone(&stop);
        let server_thread = Arc::clone(&server);
        let bridge_ref = Arc::clone(self);

        if let Ok(mut e) = self.last_bind_error.lock() {
            *e = None;
        }
        self.listening.store(true, Ordering::SeqCst);

        let join = std::thread::spawn(move || {
            run_bridge_loop(server_thread, stop_thread, db, bridge_ref, app);
        });

        if let Ok(mut guard) = self.runtime.lock() {
            *guard = Some(ListenerHandle {
                stop,
                server,
                join: Some(join),
            });
        }
        Ok(())
    }

    pub fn apply_config_and_rebind(
        self: &Arc<Self>,
        patch: BridgeConfigPatch,
        db: Arc<Database>,
        app: AppHandle,
    ) -> Result<BridgeConfig, String> {
        if let Some(p) = patch.port {
            if p < 1024 {
                return Err("Bridge port must be between 1024 and 65535.".to_string());
            }
        }

        let prev_cfg = self.get_config();
        let next_port = patch.port.unwrap_or(prev_cfg.port);
        let next_auto = patch.auto_start_bridge.unwrap_or(prev_cfg.auto_start_bridge);
        let next_ids = patch
            .allowed_extension_ids
            .unwrap_or_else(|| prev_cfg.allowed_extension_ids.clone());

        let needs_rebind = !next_auto
            || next_port != prev_cfg.port
            || (next_auto && !self.listening.load(Ordering::SeqCst));

        if !next_auto {
            self.stop_listener();
            if let Ok(mut e) = self.last_bind_error.lock() {
                *e = None;
            }
        } else if needs_rebind {
            if let Err(bind_err) =
                self.restart_listener_on_port(next_port, Arc::clone(&db), app.clone())
            {
                if prev_cfg.auto_start_bridge && prev_cfg.port != next_port {
                    let _ = self.restart_listener_on_port(prev_cfg.port, db, app.clone());
                }
                return Err(bind_err);
            }
        }

        let updated = {
            let mut cfg = self.config.lock().map_err(|_| "Lock poisoned".to_string())?;
            cfg.port = next_port;
            cfg.auto_start_bridge = next_auto;
            cfg.allowed_extension_ids = next_ids;
            save_bridge_file(
                &self.config_path,
                &PersistedBridgeFile {
                    port: cfg.port,
                    secret: cfg.secret.clone(),
                    allowed_extension_ids: cfg.allowed_extension_ids.clone(),
                    auto_start_bridge: cfg.auto_start_bridge,
                },
            )?;
            cfg.clone()
        };

        self.sync_staged_extension_defaults();
        let _ = app.emit("activities_updated", true);
        Ok(updated)
    }
}

fn run_bridge_loop(
    server: Arc<Server>,
    stop: Arc<AtomicBool>,
    db: Arc<Database>,
    bridge: Arc<BridgeState>,
    app: AppHandle,
) {
    while !stop.load(Ordering::SeqCst) {
        let mut request = match server.recv_timeout(Duration::from_millis(250)) {
            Ok(Some(req)) => req,
            Ok(None) => continue,
            Err(_) => break,
        };

        let current_cfg = bridge.get_config();
        let origin = header_value(&request, "Origin");

        if request.method() == &Method::Options {
            let mut resp = Response::empty(StatusCode(204));
            attach_cors(&mut resp, origin.as_deref());
            let _ = request.respond(resp);
            continue;
        }

        if let Some(ref orig) = origin {
            if !is_allowed_origin(orig, &current_cfg.allowed_extension_ids) {
                let mut resp = json_response(403, "{\"error\":\"Origin rejected\"}");
                attach_cors(&mut resp, None);
                let _ = request.respond(resp);
                continue;
            }
        }

        let provided_secret = header_value(&request, "X-XAL-Secret").unwrap_or_default();
        if !constant_time_eq(&provided_secret, &current_cfg.secret) {
            let mut resp = json_response(401, "{\"error\":\"Invalid X-XAL-Secret\"}");
            attach_cors(&mut resp, origin.as_deref());
            let _ = request.respond(resp);
            continue;
        }

        let full_url = request.url().to_string();
        let (path, query) = match full_url.split_once('?') {
            Some((p, q)) => (p, q),
            None => (full_url.as_str(), ""),
        };
        let method = request.method().clone();

        let mut resp = match (method, path) {
            (Method::Get, "/api/v1/health") => {
                let ext_ver = parse_query_string(query, "v");
                bridge.record_extension_heartbeat(ext_ver.as_deref());
                if let Some(reported_pending) = parse_query_i64(query, "pendingCount") {
                    if db.update_pending_count_checked(reported_pending, None, None).unwrap_or(false) {
                        let _ = app.emit("activities_updated", true);
                    }
                }
                let (last_sync, _, _, pending, _, _) = db
                    .read_sync_state()
                    .unwrap_or((None, None, None, 0, None, None));
                let body = serde_json::json!({
                    "ok": true,
                    "schemaVersion": 1,
                    "lastSyncAt": last_sync,
                    "pendingCount": pending,
                    "backfillRequested": bridge.backfill_requested.load(Ordering::SeqCst),
                    "rebuildRequested": bridge.rebuild_requested.load(Ordering::SeqCst),
                    "accountCheckRequested": bridge.account_check_requested.load(Ordering::SeqCst)
                })
                .to_string();
                json_response(200, &body)
            }
            (Method::Get, "/api/v1/captions/platform") => {
                let platform = parse_query_string(query, "platform").unwrap_or_default();
                let after = tauri::Url::parse(&format!("http://localhost/?{query}")).ok()
                    .and_then(|url| url.query_pairs().find(|(key, _)| key == "after").map(|(_, value)| value.into_owned()))
                    .unwrap_or_default();
                if !matches!(platform.as_str(), "instagram" | "facebook" | "bsky" | "youtube" | "reddit" | "pinterest") {
                    json_response(400, "{\"error\":\"Unsupported caption platform\"}")
                } else {
                    match db.platform_caption_targets(&platform, &after) {
                        Ok(targets) => json_response(200, &serde_json::json!({ "targets": targets }).to_string()),
                        Err(err) => json_response(500, &serde_json::json!({ "error": err }).to_string()),
                    }
                }
            }
            (Method::Post, "/api/v1/captions/platform") => {
                let platform = parse_query_string(query, "platform").unwrap_or_default();
                let mut body = String::new();
                let _ = request.as_reader().take(512 * 1024).read_to_string(&mut body);
                match serde_json::from_str::<Vec<(String, String)>>(&body) {
                    Ok(updates) if updates.len() <= 200 &&
                        matches!(platform.as_str(), "instagram" | "facebook" | "bsky" | "youtube" | "reddit" | "pinterest") =>
                    {
                        match db.update_platform_captions(&platform, &updates) {
                            Ok(count) => {
                                if count > 0 { let _ = app.emit("activities_updated", true); }
                                json_response(200, &serde_json::json!({ "updatedRows": count }).to_string())
                            }
                            Err(err) => json_response(500, &serde_json::json!({ "error": err }).to_string()),
                        }
                    }
                    _ => json_response(400, "{\"error\":\"Invalid platform caption update\"}"),
                }
            }
            (Method::Get, "/api/v1/captions/missing") => {
                let ext_ver = parse_query_string(query, "v");
                bridge.record_extension_heartbeat(ext_ver.as_deref());
                let limit = parse_query_i64(query, "limit").unwrap_or(50).clamp(1, 200) as usize;
                let requested = bridge.backfill_requested.load(Ordering::SeqCst);
                match db.list_missing_x_caption_targets(limit, requested) {
                    Ok(mut summary) => {
                        summary.backfill_status = bridge.get_backfill_status();
                        json_response(
                            200,
                            &serde_json::to_string(&summary).unwrap_or_default(),
                        )
                    }
                    Err(e) => json_response(
                        500,
                        &serde_json::json!({ "error": e }).to_string(),
                    ),
                }
            }
            (Method::Post, "/api/v1/captions/status") => {
                let mut body = String::new();
                let _ = request
                    .as_reader()
                    .take(32 * 1024)
                    .read_to_string(&mut body);
                match serde_json::from_str::<CaptionStatusPayload>(&body) {
                    Ok(payload) => {
                        bridge.record_extension_heartbeat(payload.extension_version.as_deref());
                        let now = chrono::Utc::now().to_rfc3339();
                        if let Ok(mut st) = bridge.backfill_status.lock() {
                            if let Some(state_str) = payload.state {
                                st.state = state_str;
                            }
                            if let Some(msg) = payload.message {
                                st.message = msg;
                            }
                            if let Some(v) = payload.checked_posts {
                                st.checked_posts = v;
                            }
                            if let Some(v) = payload.total_posts {
                                st.total_posts = v;
                            }
                            if let Some(v) = payload.resolved_posts {
                                st.resolved_posts = v;
                            }
                            if let Some(v) = payload.updated_rows {
                                st.updated_rows = v;
                            }
                            if let Some(v) = payload.skipped_posts {
                                st.skipped_posts = v;
                            }
                            st.error = payload.error;
                            st.updated_at = Some(now);
                        }
                        let _ = app.emit("activities_updated", true);
                        json_response(200, "{\"ok\":true}")
                    }
                    Err(e) => json_response(
                        400,
                        &serde_json::json!({ "error": format!("Invalid caption status payload: {e}") })
                            .to_string(),
                    ),
                }
            }
            (Method::Post, "/api/v1/captions/update") => {
                let mut body = String::new();
                let _ = request
                    .as_reader()
                    .take(1024 * 1024)
                    .read_to_string(&mut body);
                match serde_json::from_str::<CaptionUpdatePayload>(&body) {
                    Ok(payload) => {
                        bridge.record_extension_heartbeat(payload.extension_version.as_deref());
                        if payload.updates.len() > 200 {
                            json_response(400, "{\"error\":\"Caption update limit exceeded (max 200)\"}")
                        } else {
                            if payload.clear_request {
                                bridge.backfill_requested.store(false, Ordering::SeqCst);
                            }
                            let requested = bridge.backfill_requested.load(Ordering::SeqCst);
                            match db.apply_x_caption_updates(&payload.updates, requested) {
                                Ok(result) => {
                                    if result.unique_posts_count == 0 {
                                        bridge.backfill_requested.store(false, Ordering::SeqCst);
                                    }
                                    if result.updated_rows > 0 || payload.clear_request || result.unique_posts_count == 0 {
                                        let _ = app.emit("activities_updated", true);
                                    }
                                    json_response(
                                        200,
                                        &serde_json::to_string(&result).unwrap_or_default(),
                                    )
                                }
                                Err(e) => json_response(
                                    500,
                                    &serde_json::json!({ "error": e }).to_string(),
                                ),
                            }
                        }
                    }
                    Err(e) => json_response(
                        400,
                        &serde_json::json!({ "error": format!("Invalid caption update payload: {e}") })
                            .to_string(),
                    ),
                }
            }
            (Method::Post, "/api/v1/events/batch") => {
                let mut body = String::new();
                let _ = request
                    .as_reader()
                    .take(2 * 1024 * 1024)
                    .read_to_string(&mut body);
                match serde_json::from_str::<BatchSyncPayload>(&body) {
                    Ok(payload) => {
                        bridge.record_extension_heartbeat(payload.extension_version.as_deref());
                        if payload.events.len() > 250 {
                            json_response(400, "{\"error\":\"Batch limit exceeded (max 250)\"}")
                        } else {
                            let submitted = payload.events.len();
                            let valid_events: Vec<ActivityEvent> = payload
                                .events
                                .into_iter()
                                .filter(|e| !e.id.is_empty() && !e.dedupe_key.is_empty())
                                .collect();
                            match db.insert_events_tx(&valid_events) {
                                Ok((ack_ids, duplicate_ids)) => {
                                    let confirmed = (ack_ids.len() + duplicate_ids.len()) as i64;
                                    let existing_pending = db
                                        .read_sync_state()
                                        .map(|s| s.3)
                                        .unwrap_or(0);
                                    let remaining = match payload.pending_total_before_batch {
                                        Some(total) => (total - confirmed).max(0),
                                        None => (existing_pending - confirmed).max(0),
                                    };
                                    let _ = db.update_sync_meta(
                                        payload.browser.as_deref(),
                                        payload.extension_id.as_deref(),
                                        remaining,
                                    );
                                    let _ = app.emit("activities_updated", true);
                                    let out = BatchSyncResponse {
                                        ack_ids,
                                        duplicate_ids,
                                        rejected: submitted.saturating_sub(confirmed as usize),
                                        server_time: chrono::Utc::now().to_rfc3339(),
                                        backfill_requested: bridge
                                            .backfill_requested
                                            .load(Ordering::SeqCst),
                                        rebuild_requested: bridge
                                            .rebuild_requested
                                            .load(Ordering::SeqCst),
                                        account_check_requested: bridge
                                            .account_check_requested
                                            .load(Ordering::SeqCst),
                                    };
                                    json_response(
                                        200,
                                        &serde_json::to_string(&out).unwrap_or_default(),
                                    )
                                }
                                Err(e) => json_response(
                                    500,
                                    &serde_json::json!({ "error": e }).to_string(),
                                ),
                            }
                        }
                    }
                    Err(e) => json_response(
                        400,
                        &serde_json::json!({ "error": format!("Invalid payload: {e}") })
                            .to_string(),
                    ),
                }
            }
            (Method::Post, "/api/v1/queue-status") => {
                let mut body = String::new();
                let _ = request.as_reader().take(16 * 1024).read_to_string(&mut body);
                match serde_json::from_str::<QueueStatusPayload>(&body) {
                    Ok(payload) => {
                        let count = payload.pending_count.max(0);
                        if db
                            .update_pending_count_checked(
                                count,
                                payload.browser.as_deref(),
                                payload.extension_id.as_deref(),
                            )
                            .unwrap_or(false)
                        {
                            let _ = app.emit("activities_updated", true);
                        }
                        json_response(
                            200,
                            &serde_json::json!({ "ok": true, "pendingCount": count }).to_string(),
                        )
                    }
                    Err(e) => json_response(
                        400,
                        &serde_json::json!({ "error": format!("Invalid queue status: {e}") })
                            .to_string(),
                    ),
                }
            }
            (Method::Post, "/api/v1/diagnostics") => {
                let mut body = String::new();
                let _ = request.as_reader().take(64 * 1024).read_to_string(&mut body);
                let mut ext_ver: Option<String> = None;
                if let Ok(val) = serde_json::from_str::<serde_json::Value>(&body) {
                    ext_ver = val
                        .get("extensionVersion")
                        .and_then(|v| v.as_str())
                        .map(str::to_string);
                    if let Some(pending) = val.get("pendingCount").and_then(|v| v.as_i64()) {
                        let browser = val.get("browser").and_then(|v| v.as_str());
                        let ext_id = val.get("extensionId").and_then(|v| v.as_str());
                        let _ = db.update_pending_count(pending.max(0), browser, ext_id);
                    }
                }
                bridge.record_extension_heartbeat(ext_ver.as_deref());
                let _ = db.update_diagnostics(&body);
                let _ = app.emit("activities_updated", true);
                let out = serde_json::json!({
                    "ok": true,
                    "backfillRequested": bridge.backfill_requested.load(Ordering::SeqCst),
                    "rebuildRequested": bridge.rebuild_requested.load(Ordering::SeqCst),
                    "accountCheckRequested": bridge.account_check_requested.load(Ordering::SeqCst)
                })
                .to_string();
                json_response(200, &out)
            }
            (Method::Get, "/api/v1/discord/manage") => {
                let mut job = bridge.discord_management.lock().unwrap_or_else(|err| err.into_inner());
                let worker = parse_query_string(query, "worker").unwrap_or_default();
                let claimed = if worker.len() == 36 && worker.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
                    job.as_mut().and_then(|job| job.claim(&worker))
                } else {
                    None
                };
                json_response(200, &serde_json::to_string(&claimed).unwrap_or_else(|_| "null".into()))
            }
            (Method::Post, "/api/v1/discord/manage") => {
                let mut body = String::new();
                let _ = request.as_reader().take(16 * 1024).read_to_string(&mut body);
                let mut job = bridge.discord_management.lock().unwrap_or_else(|err| err.into_inner());
                let updated = serde_json::from_str::<crate::discord::ManageProgress>(&body).ok()
                    .is_some_and(|progress| job.as_mut().is_some_and(|job| job.update(progress)));
                if updated { json_response(200, "{}") } else { json_response(409, "{}") }
            }
            (Method::Get, "/api/v1/rebuild/next") => {
                let ext_ver = parse_query_string(query, "v");
                bridge.record_extension_heartbeat(ext_ver.as_deref());
                let acct_check = bridge.account_check_requested.load(Ordering::SeqCst);
                match db.get_next_rebuild_item(acct_check) {
                    Ok(resp_body) => {
                        let still_active = resp_body
                            .run
                            .as_ref()
                            .is_some_and(|r| r.status == "running" || r.status == "cooling_down");
                        bridge.rebuild_requested.store(still_active, Ordering::SeqCst);
                        let mut response = serde_json::to_value(&resp_body).unwrap_or_default();
                        if let Ok(platform) = bridge.account_check_platform.lock() {
                            response["accountCheckPlatform"] = serde_json::json!(*platform);
                        }
                        json_response(200, &response.to_string())
                    }
                    Err(e) => json_response(500, &serde_json::json!({ "error": e }).to_string()),
                }
            }
            (Method::Post, "/api/v1/rebuild/account") => {
                let mut body = String::new();
                let _ = request.as_reader().take(16 * 1024).read_to_string(&mut body);
                match serde_json::from_str::<RebuildAccountPayload>(&body) {
                    Ok(payload) => {
                        bridge.record_extension_heartbeat(payload.extension_version.as_deref());
                        bridge.set_detected_account(
                            payload.platform,
                            payload.handle,
                            payload.extension_version,
                            payload.error,
                        );
                        let _ = app.emit("activities_updated", true);
                        json_response(200, "{\"ok\":true}")
                    }
                    Err(e) => json_response(
                        400,
                        &serde_json::json!({ "error": format!("Invalid account payload: {e}") })
                            .to_string(),
                    ),
                }
            }
            (Method::Post, "/api/v1/rebuild/checkpoint") => {
                let mut body = String::new();
                let _ = request.as_reader().take(64 * 1024).read_to_string(&mut body);
                match serde_json::from_str::<RebuildCheckpointPayload>(&body) {
                    Ok(payload) => {
                        bridge.record_extension_heartbeat(payload.extension_version.as_deref());
                        match db.apply_rebuild_checkpoint(&payload) {
                            Ok(mut st) => {
                                let still_active = st
                                    .run
                                    .as_ref()
                                    .is_some_and(|r| r.status == "running" || r.status == "cooling_down");
                                bridge.rebuild_requested.store(still_active, Ordering::SeqCst);
                                st.rebuild_requested = still_active;
                                st.account = bridge.get_detected_account();
                                st.account_check_requested =
                                    bridge.account_check_requested.load(Ordering::SeqCst);
                                let _ = app.emit("activities_updated", true);
                                json_response(
                                    200,
                                    &serde_json::to_string(&st).unwrap_or_default(),
                                )
                            }
                            Err(e) => {
                                json_response(500, &serde_json::json!({ "error": e }).to_string())
                            }
                        }
                    }
                    Err(e) => json_response(
                        400,
                        &serde_json::json!({ "error": format!("Invalid checkpoint payload: {e}") })
                            .to_string(),
                    ),
                }
            }
            _ => json_response(404, "{\"error\":\"Not found\"}"),
        };

        attach_cors(&mut resp, origin.as_deref());
        let _ = request.respond(resp);
    }
    bridge.listening.store(false, Ordering::SeqCst);
}

fn parse_query_string(query: &str, key: &str) -> Option<String> {
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == key && !v.is_empty() {
                return Some(v.to_string());
            }
        }
    }
    None
}

fn parse_query_i64(query: &str, key: &str) -> Option<i64> {
    parse_query_string(query, key).and_then(|v| v.parse::<i64>().ok())
}

fn generate_secret_hex() -> String {
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn save_bridge_file(path: &Path, data: &PersistedBridgeFile) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed creating config dir: {e}"))?;
    }
    let json = serde_json::to_string_pretty(data).map_err(|e| format!("Serialize failed: {e}"))?;
    fs::write(path, json).map_err(|e| format!("Failed writing bridge.json: {e}"))
}

fn header_value(req: &tiny_http::Request, name: &str) -> Option<String> {
    req.headers()
        .iter()
        .find(|h| h.field.as_str().as_str().eq_ignore_ascii_case(name))
        .map(|h| h.value.as_str().to_string())
}

fn is_allowed_origin(origin: &str, allowed_ids: &[String]) -> bool {
    let is_ext_scheme = origin.starts_with("chrome-extension://")
        || origin.starts_with("extension://")
        || origin.starts_with("moz-extension://");
    if !is_ext_scheme {
        return false;
    }
    if allowed_ids.is_empty() {
        return true;
    }
    let ext_id = origin.split("://").nth(1).unwrap_or("").trim_end_matches('/');
    allowed_ids.iter().any(|allowed| allowed == ext_id)
}

fn constant_time_eq(a: &str, b: &str) -> bool {
    if a.is_empty() || a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.bytes().zip(b.bytes()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn json_response(status: u16, body: &str) -> Response<std::io::Cursor<Vec<u8>>> {
    let mut resp = Response::from_string(body).with_status_code(StatusCode(status));
    if let Ok(h) = Header::from_bytes("Content-Type", "application/json") {
        resp.add_header(h);
    }
    resp
}

fn attach_cors<R: std::io::Read>(resp: &mut Response<R>, origin: Option<&str>) {
    if let Some(orig) = origin {
        if let Ok(h) = Header::from_bytes("Access-Control-Allow-Origin", orig) {
            resp.add_header(h);
        }
    }
    if let Ok(h) = Header::from_bytes("Access-Control-Allow-Headers", "Content-Type, X-XAL-Secret") {
        resp.add_header(h);
    }
    if let Ok(h) = Header::from_bytes("Access-Control-Allow-Methods", "GET, POST, OPTIONS") {
        resp.add_header(h);
    }
    if let Ok(h) = Header::from_bytes("Connection", "close") {
        resp.add_header(h);
    }
}
