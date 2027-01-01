#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bridge;
mod browsers;
mod db;
mod discord;
mod models;

use bridge::BridgeState;
use browsers::{detect_windows_browsers, launch_browser_extensions_page, stage_extension_files};
use db::{import_archive_zip_file, Database};
use directories::ProjectDirs;
use models::{
    ActivityEvent, ActivityFilter, ActivityPage, ActivityStats, BridgeConfig, BridgeConfigPatch,
    BrowserInfo, CaptionBackfillResult, DatabaseInfo, DeduplicateResult, DesktopPrefs,
    DesktopPrefsPatch, ExtensionDiagnostics, ImportRun, MissingXCaptionSummary,
    RebuildOptionsPatch, RebuildPreview, RebuildScope, RebuildState, SelectorDiagnostic,
    XCaptionUpdate,
};
use serde::Serialize;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{
    image::Image,
    menu::{Menu, MenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    App, AppHandle, Manager, PhysicalPosition, PhysicalSize, State, WindowEvent,
};

static IS_WINDOW_FOCUSED: AtomicBool = AtomicBool::new(true);
static IS_QUITTING: AtomicBool = AtomicBool::new(false);

struct AppState {
    db: Arc<Database>,
    bridge: Arc<BridgeState>,
    extension_dir: PathBuf,
    prefs_path: PathBuf,
    prefs: Arc<Mutex<DesktopPrefs>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct OpenExtResult {
    opened: bool,
    url: String,
    note: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RestoreResult {
    restored: usize,
    duplicates: usize,
}

#[tauri::command]
fn get_stats(state: State<'_, AppState>) -> Result<ActivityStats, String> {
    state.db.get_stats()
}

#[tauri::command]
fn query_activities(
    state: State<'_, AppState>,
    filter: ActivityFilter,
) -> Result<ActivityPage, String> {
    state.db.query_activities(&filter)
}

#[tauri::command]
fn delete_activities(state: State<'_, AppState>, ids: Vec<String>) -> Result<Vec<ActivityEvent>, String> {
    state.db.delete_activities(&ids)
}

#[tauri::command]
fn undo_activity_deletion(state: State<'_, AppState>, events: Vec<ActivityEvent>) -> Result<usize, String> {
    state.db.undo_activity_deletion(&events)
}


#[tauri::command]
fn deduplicate_activities(state: State<'_, AppState>) -> Result<DeduplicateResult, String> {
    state.db.deduplicate_all_activities()
}

#[tauri::command]
fn get_missing_x_caption_summary(
    state: State<'_, AppState>,
) -> Result<MissingXCaptionSummary, String> {
    let requested = state.bridge.backfill_requested.load(Ordering::SeqCst);
    let mut summary = state.db.list_missing_x_caption_targets(50, requested)?;
    summary.backfill_status = state.bridge.get_backfill_status();
    Ok(summary)
}

#[tauri::command]
fn request_x_caption_backfill(
    state: State<'_, AppState>,
) -> Result<MissingXCaptionSummary, String> {
    let mut summary = state.db.list_missing_x_caption_targets(50, false)?;
    if summary.unique_posts_count > 0 {
        state
            .bridge
            .set_backfill_queued(summary.unique_posts_count, summary.missing_rows);
        summary.backfill_requested = true;
    } else {
        state.bridge.clear_backfill_request();
        summary.backfill_requested = false;
    }
    summary.backfill_status = state.bridge.get_backfill_status();
    Ok(summary)
}

#[tauri::command]
fn clear_x_caption_backfill_request(state: State<'_, AppState>) {
    state.bridge.clear_backfill_request();
}

#[tauri::command]
fn apply_x_caption_updates(
    app: AppHandle,
    state: State<'_, AppState>,
    updates: Vec<XCaptionUpdate>,
) -> Result<CaptionBackfillResult, String> {
    use tauri::Emitter;
    let requested = state.bridge.backfill_requested.load(Ordering::SeqCst);
    let result = state.db.apply_x_caption_updates(&updates, requested)?;
    if result.unique_posts_count == 0 {
        state.bridge.backfill_requested.store(false, Ordering::SeqCst);
    }
    if result.updated_rows > 0 || result.unique_posts_count == 0 {
        let _ = app.emit("activities_updated", true);
    }
    Ok(result)
}

fn hydrate_rebuild_state(state: &AppState, mut st: RebuildState) -> RebuildState {
    let still_active = st
        .run
        .as_ref()
        .is_some_and(|r| r.status == "running" || r.status == "cooling_down");
    state
        .bridge
        .rebuild_requested
        .store(still_active, Ordering::SeqCst);
    st.rebuild_requested = still_active;
    st.account = state.bridge.get_detected_account();
    st.account_check_requested = state
        .bridge
        .account_check_requested
        .load(Ordering::SeqCst);
    st
}

#[tauri::command]
fn start_discord_management(state: State<'_, AppState>, request: discord::ManageRequest) -> Result<discord::ManageJob, String> {
    let mut slot = state.bridge.discord_management.lock().map_err(|_| "Discord management lock poisoned.")?;
    if slot.as_ref().is_some_and(|job| matches!(job.state.as_str(), "queued" | "running")) {
        return Err("A Discord management job is already in progress.".into());
    }
    let job = discord::start_management(&state.db, request)?;
    *slot = Some(job.clone());
    Ok(job)
}

#[tauri::command]
fn get_discord_management(state: State<'_, AppState>) -> Result<Option<discord::ManageJob>, String> {
    state.bridge.discord_management.lock().map(|slot| slot.clone()).map_err(|_| "Discord management lock poisoned.".into())
}

#[tauri::command]
fn retry_failed_discord_edits(state: State<'_, AppState>, job_id: String) -> Result<discord::ManageJob, String> {
    let mut slot = state.bridge.discord_management.lock().map_err(|_| "Discord management lock poisoned.")?;
    let current = slot.as_ref().filter(|job| job.id == job_id).ok_or("The Discord batch changed.")?;
    let retry = current.retry_failed()?;
    *slot = Some(retry.clone());
    Ok(retry)
}

#[tauri::command]
fn stop_discord_management(state: State<'_, AppState>) -> Result<(), String> {
    let mut slot = state.bridge.discord_management.lock().map_err(|_| "Discord management lock poisoned.")?;
    if let Some(job) = slot.as_mut().filter(|job| matches!(job.state.as_str(), "queued" | "running")) {
        job.pause_interrupted("Stopped by you. Any already confirmed changes are kept.");
    }
    Ok(())
}

#[tauri::command]
fn build_rebuild_preview(
    state: State<'_, AppState>,
    scope: RebuildScope,
    pacing_preset: String,
    ignore_rate_limit_guardrails: bool,
) -> Result<RebuildPreview, String> {
    state
        .db
        .build_rebuild_preview(&scope, &pacing_preset, ignore_rate_limit_guardrails)
}

#[tauri::command]
fn start_rebuild(
    state: State<'_, AppState>,
    scope: RebuildScope,
    destination_handle: String,
    pacing_preset: String,
    ignore_rate_limit_guardrails: bool,
) -> Result<RebuildState, String> {
    let st = state.db.create_rebuild_run(
        &scope,
        &destination_handle,
        &pacing_preset,
        ignore_rate_limit_guardrails,
    )?;
    Ok(hydrate_rebuild_state(&state, st))
}

#[tauri::command]
fn get_rebuild_state(
    state: State<'_, AppState>,
    run_id: Option<String>,
) -> Result<RebuildState, String> {
    let st = state.db.get_rebuild_state(run_id.as_deref())?;
    Ok(hydrate_rebuild_state(&state, st))
}

#[tauri::command]
fn pause_rebuild(state: State<'_, AppState>, run_id: String) -> Result<RebuildState, String> {
    let st = state
        .db
        .set_rebuild_run_status(&run_id, "paused", Some("user_paused"), Some("Paused by user."), None)?;
    Ok(hydrate_rebuild_state(&state, st))
}

#[tauri::command]
fn resume_rebuild(state: State<'_, AppState>, run_id: String) -> Result<RebuildState, String> {
    let st = state
        .db
        .set_rebuild_run_status(&run_id, "running", None, None, None)?;
    Ok(hydrate_rebuild_state(&state, st))
}

#[tauri::command]
fn cancel_rebuild(state: State<'_, AppState>, run_id: String) -> Result<RebuildState, String> {
    let st = state
        .db
        .set_rebuild_run_status(&run_id, "cancelled", Some("user_cancelled"), Some("Cancelled by user."), None)?;
    Ok(hydrate_rebuild_state(&state, st))
}

#[tauri::command]
fn update_rebuild_options(
    state: State<'_, AppState>,
    run_id: String,
    patch: RebuildOptionsPatch,
) -> Result<RebuildState, String> {
    let st = state.db.update_rebuild_run_options(&run_id, &patch)?;
    Ok(hydrate_rebuild_state(&state, st))
}

#[tauri::command]
fn retry_rebuild_item(
    state: State<'_, AppState>,
    run_id: String,
    item_id: String,
) -> Result<RebuildState, String> {
    let st = state.db.retry_rebuild_item(&run_id, &item_id)?;
    Ok(hydrate_rebuild_state(&state, st))
}

#[tauri::command]
fn skip_rebuild_item(
    state: State<'_, AppState>,
    run_id: String,
    item_id: String,
) -> Result<RebuildState, String> {
    let st = state.db.skip_rebuild_item(&run_id, &item_id)?;
    Ok(hydrate_rebuild_state(&state, st))
}

#[tauri::command]
fn retry_failed_rebuild_items(
    state: State<'_, AppState>,
    run_id: String,
) -> Result<RebuildState, String> {
    let st = state.db.retry_failed_rebuild_items(&run_id)?;
    Ok(hydrate_rebuild_state(&state, st))
}

#[tauri::command]
fn request_x_account_check(state: State<'_, AppState>, platform: Option<String>) -> Result<RebuildState, String> {
    let platform = platform.unwrap_or_else(|| "x".into());
    if !matches!(platform.as_str(), "x" | "bsky" | "youtube" | "facebook" | "discord" | "instagram") {
        return Err("Unsupported Restoration platform.".into());
    }
    *state.bridge.account_check_platform.lock().map_err(|_| "Account check lock poisoned.")? = platform;
    state
        .bridge
        .account_check_requested
        .store(true, Ordering::SeqCst);
    let st = state.db.get_rebuild_state(None)?;
    Ok(hydrate_rebuild_state(&state, st))
}

#[tauri::command]
fn pick_and_import_archive(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<ImportRun>, String> {
    let picked = rfd::FileDialog::new()
        .add_filter("Activity Archive ZIP", &["zip"])
        .pick_file();
    let Some(path) = picked else {
        return Ok(None);
    };
    let run = import_archive_zip_file(&state.db, &path, &app)?;
    trim_windows_working_set(!IS_WINDOW_FOCUSED.load(Ordering::SeqCst));
    Ok(Some(run))
}

#[tauri::command]
fn get_import_runs(state: State<'_, AppState>) -> Result<Vec<ImportRun>, String> {
    state.db.get_import_runs()
}

#[tauri::command]
fn export_activities(
    state: State<'_, AppState>,
    format: String,
    filter: Option<ActivityFilter>,
) -> Result<String, String> {
    let events = state.db.export_all_matching(filter.as_ref())?;
    let default_name = format!(
        "memor-export-{}.{}",
        chrono::Utc::now().format("%Y-%m-%d"),
        if format == "csv" { "csv" } else { "json" }
    );
    let dest = rfd::FileDialog::new()
        .set_file_name(&default_name)
        .add_filter(
            if format == "csv" { "CSV File" } else { "JSON File" },
            &[if format == "csv" { "csv" } else { "json" }],
        )
        .save_file()
        .ok_or_else(|| "Export cancelled".to_string())?;

    let content = if format == "csv" {
        serialize_csv(&events)
    } else {
        serde_json::to_string_pretty(&serde_json::json!({
            "schemaVersion": 1,
            "exportedAt": chrono::Utc::now().to_rfc3339(),
            "recordCount": events.len(),
            "activities": events
        }))
        .map_err(|e| format!("JSON serialize failed: {e}"))?
    };

    fs::write(&dest, content).map_err(|e| format!("Failed writing export: {e}"))?;
    trim_windows_working_set(!IS_WINDOW_FOCUSED.load(Ordering::SeqCst));
    Ok(dest.to_string_lossy().to_string())
}

#[tauri::command]
fn backup_database(state: State<'_, AppState>) -> Result<String, String> {
    let default_name = format!(
        "memor-backup-{}.db",
        chrono::Utc::now().format("%Y-%m-%d")
    );
    let dest = rfd::FileDialog::new()
        .set_file_name(&default_name)
        .add_filter("SQLite Database", &["db", "sqlite"])
        .save_file()
        .ok_or_else(|| "Backup cancelled".to_string())?;

    state.db.backup_to_path(&dest)?;
    trim_windows_working_set(!IS_WINDOW_FOCUSED.load(Ordering::SeqCst));
    Ok(dest.to_string_lossy().to_string())
}

#[tauri::command]
fn restore_database(state: State<'_, AppState>) -> Result<Option<RestoreResult>, String> {
    let picked = rfd::FileDialog::new()
        .add_filter("Backup File (.db or .json)", &["db", "sqlite", "json"])
        .pick_file();
    let Some(src) = picked else {
        return Ok(None);
    };

    let ext = src
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    let (restored, duplicates) = if ext == "json" {
        let raw = fs::read_to_string(&src).map_err(|e| format!("Read failed: {e}"))?;
        let val: serde_json::Value =
            serde_json::from_str(&raw).map_err(|e| format!("Invalid JSON backup: {e}"))?;
        let arr = if let Some(a) = val.as_array() {
            a.clone()
        } else if let Some(a) = val.get("activities").and_then(|v| v.as_array()) {
            a.clone()
        } else {
            return Err("Backup JSON does not contain an activities array".to_string());
        };
        let events: Vec<ActivityEvent> = arr
            .into_iter()
            .filter_map(|item| serde_json::from_value(item).ok())
            .collect();
        let (ack, dups) = state.db.insert_events_tx(&events)?;
        (ack.len(), dups.len())
    } else {
        state.db.restore_from_sqlite_path(&src)?
    };

    trim_windows_working_set(!IS_WINDOW_FOCUSED.load(Ordering::SeqCst));
    Ok(Some(RestoreResult {
        restored,
        duplicates,
    }))
}

#[tauri::command]
fn reveal_database_file(state: State<'_, AppState>) -> Result<(), String> {
    let path = &state.db.path;
    if !path.is_file() {
        return Err("The database file could not be found.".into());
    }

    #[cfg(windows)]
    {
        std::process::Command::new("explorer.exe")
            .arg("/select,")
            .arg(path)
            .spawn()
            .map_err(|err| format!("Could not open File Explorer: {err}"))?;
        Ok(())
    }

    #[cfg(not(windows))]
    {
        let folder = path.parent().ok_or("The database folder could not be found.")?;
        open::that(folder).map_err(|err| format!("Could not open the database folder: {err}"))
    }
}

#[tauri::command]
fn get_database_info(state: State<'_, AppState>) -> Result<DatabaseInfo, String> {
    state.db.get_database_info(false)
}

#[tauri::command]
fn check_db_integrity(state: State<'_, AppState>) -> Result<DatabaseInfo, String> {
    state.db.get_database_info(true)
}

#[tauri::command]
fn detect_browsers() -> Vec<BrowserInfo> {
    detect_windows_browsers()
}

#[tauri::command]
fn stage_extension(state: State<'_, AppState>) -> Result<String, String> {
    let dir = stage_extension_files(&state.extension_dir)?;
    state.bridge.sync_staged_extension_defaults();
    Ok(dir)
}

#[tauri::command]
fn open_browser_extensions(browser_id: String) -> OpenExtResult {
    let (opened, url, note) = launch_browser_extensions_page(&browser_id);
    OpenExtResult { opened, url, note }
}

#[tauri::command]
fn get_bridge_config(state: State<'_, AppState>) -> BridgeConfig {
    state.bridge.get_config()
}

#[tauri::command]
fn rotate_bridge_secret(state: State<'_, AppState>) -> Result<BridgeConfig, String> {
    state.bridge.rotate_secret()
}

#[tauri::command]
fn update_bridge_config(
    app: AppHandle,
    state: State<'_, AppState>,
    config: BridgeConfigPatch,
) -> Result<BridgeConfig, String> {
    state
        .bridge
        .apply_config_and_rebind(config, Arc::clone(&state.db), app)
}

#[tauri::command]
fn get_extension_diagnostics(state: State<'_, AppState>) -> Result<ExtensionDiagnostics, String> {
    let cfg = state.bridge.get_config();
    let (last_sync_at, last_browser, last_extension_id, pending_count, diag_json, _) =
        state.db.read_sync_state()?;

    let mut signals = vec![
        SelectorDiagnostic {
            signal: "Like / Unlike (data-testid & aria-label)".to_string(),
            matched_count: 0,
            last_seen_at: None,
            healthy: true,
        },
        SelectorDiagnostic {
            signal: "Bookmark / Remove (data-testid & aria-label)".to_string(),
            matched_count: 0,
            last_seen_at: None,
            healthy: true,
        },
        SelectorDiagnostic {
            signal: "Follow / Subscribe (state flip observer)".to_string(),
            matched_count: 0,
            last_seen_at: None,
            healthy: true,
        },
        SelectorDiagnostic {
            signal: "YouTube Dislikes & Comments (video/comment observer)".to_string(),
            matched_count: 0,
            last_seen_at: None,
            healthy: true,
        },
        SelectorDiagnostic {
            signal: "Facebook Reactions, Saved, Follows & Comments".to_string(),
            matched_count: 0,
            last_seen_at: None,
            healthy: true,
        },
    ];
    let mut warnings = Vec::new();
    let mut selector_health = "unknown".to_string();

    if let Some(raw) = diag_json {
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(&raw) {
            let confirmed = val.get("confirmedTransitions").and_then(|v| v.as_i64()).unwrap_or(0);
            let unclassified = val.get("unclassifiedButtonClicks").and_then(|v| v.as_i64()).unwrap_or(0);
            let last_seen = val.get("lastSignalAt").and_then(|v| v.as_str()).map(str::to_string);
            for s in &mut signals {
                s.matched_count = confirmed;
                s.last_seen_at = last_seen.clone();
            }
            if unclassified > 25 && confirmed == 0 {
                selector_health = "degraded".to_string();
                warnings.push("Extension detected tweet clicks without recognized state transitions; X DOM selectors may need review.".to_string());
            } else if confirmed > 0 {
                selector_health = "healthy".to_string();
            }
        }
    }

    if let Some(bind_err) = state.bridge.get_last_bind_error() {
        warnings.push(bind_err);
    }

    Ok(ExtensionDiagnostics {
        bridge_port: cfg.port,
        bridge_listening: state.bridge.listening.load(Ordering::SeqCst),
        last_sync_at,
        last_browser,
        last_extension_id,
        pending_queue_count: pending_count,
        extension_dir_path: cfg.extension_dir_path,
        selector_health,
        signals,
        warnings,
    })
}

#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err("Only http:// and https:// URLs are permitted".to_string());
    }
    open::that(&url).map_err(|e| format!("Failed opening external URL: {e}"))
}

#[tauri::command]
fn trim_memory(state: State<'_, AppState>) {
    state.db.shrink_memory();
    trim_windows_working_set(true);
}

#[tauri::command]
fn get_desktop_prefs(state: State<'_, AppState>) -> DesktopPrefs {
    state.prefs.lock().map(|p| p.clone()).unwrap_or_default()
}

#[tauri::command]
fn update_desktop_prefs(
    state: State<'_, AppState>,
    patch: DesktopPrefsPatch,
) -> Result<DesktopPrefs, String> {
    let mut guard = state.prefs.lock().map_err(|_| "Prefs lock poisoned".to_string())?;
    if let Some(minimize) = patch.minimize_to_tray {
        guard.minimize_to_tray = minimize;
    }
    if let Some(startup) = patch.launch_on_startup {
        sync_windows_startup_registry(startup)?;
        guard.launch_on_startup = startup;
    }
    save_desktop_prefs(&state.prefs_path, &guard)?;
    Ok(guard.clone())
}

fn serialize_csv(events: &[ActivityEvent]) -> String {
    let mut out = String::from(
        "id,event_type,source_origin,platform,account_username,post_id,post_url,post_author_handle,post_text,target_username,target_url,activity_at,captured_at,source_browser,dedupe_key\n",
    );
    for ev in events {
        let fields = [
            Some(ev.id.as_str()),
            Some(ev.event_type.as_str()),
            Some(ev.source_origin.as_str()),
            Some(ev.platform.as_str()),
            ev.account_username.as_deref(),
            ev.post_id.as_deref(),
            ev.post_url.as_deref(),
            ev.post_author_handle.as_deref(),
            ev.post_text.as_deref(),
            ev.target_username.as_deref(),
            ev.target_url.as_deref(),
            ev.activity_at.as_deref(),
            Some(ev.captured_at.as_str()),
            ev.source_browser.as_deref(),
            Some(ev.dedupe_key.as_str()),
        ];
        let row: Vec<String> = fields
            .iter()
            .map(|f| {
                let s = f.unwrap_or("");
                if s.contains([',', '"', '\n', '\r']) {
                    format!("\"{}\"", s.replace('"', "\"\""))
                } else {
                    s.to_string()
                }
            })
            .collect();
        out.push_str(&row.join(","));
        out.push('\n');
    }
    out
}

fn fit_window_to_work_area(window: &tauri::WebviewWindow) {
    #[cfg(windows)]
    {
        use windows_sys::Win32::Foundation::RECT;
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            SystemParametersInfoW, SPI_GETWORKAREA,
        };
        let mut rect = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        let ok = unsafe {
            SystemParametersInfoW(SPI_GETWORKAREA, 0, &mut rect as *mut _ as *mut _, 0)
        };
        if ok != 0 {
            let scale = window.scale_factor().unwrap_or(1.0);
            let margin = (16.0 * scale).round() as i32;
            let work_w = (rect.right - rect.left - margin * 2).max(800);
            let work_h = (rect.bottom - rect.top - margin * 2).max(560);
            let cur_size = window
                .outer_size()
                .unwrap_or(PhysicalSize::new(1280, 820));
            let target_w = (cur_size.width as i32).min(work_w) as u32;
            let target_h = (cur_size.height as i32).min(work_h) as u32;
            let _ = window.set_size(PhysicalSize::new(target_w, target_h));
            let pos_x = rect.left + ((rect.right - rect.left - target_w as i32) / 2);
            let pos_y = rect.top + ((rect.bottom - rect.top - target_h as i32) / 2);
            let _ = window.set_position(PhysicalPosition::new(pos_x, pos_y));
        }
    }
    #[cfg(not(windows))]
    let _ = window;
}

#[cfg(windows)]
fn collect_descendant_pids(root_pid: u32) -> Vec<u32> {
    use std::collections::{HashMap, VecDeque};
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };

    let mut children: HashMap<u32, Vec<u32>> = HashMap::new();
    unsafe {
        let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
        if snapshot == INVALID_HANDLE_VALUE || snapshot.is_null() {
            return Vec::new();
        }
        let mut entry: PROCESSENTRY32W = std::mem::zeroed();
        entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
        if Process32FirstW(snapshot, &mut entry) != 0 {
            loop {
                children
                    .entry(entry.th32ParentProcessID)
                    .or_default()
                    .push(entry.th32ProcessID);
                if Process32NextW(snapshot, &mut entry) == 0 {
                    break;
                }
            }
        }
        CloseHandle(snapshot);
    }

    let mut out = Vec::new();
    let mut queue = VecDeque::new();
    queue.push_back(root_pid);
    while let Some(pid) = queue.pop_front() {
        if let Some(kids) = children.get(&pid) {
            for &kid in kids {
                if kid != root_pid && !out.contains(&kid) {
                    out.push(kid);
                    queue.push_back(kid);
                }
            }
        }
    }
    out
}

#[cfg(windows)]
unsafe fn set_eco_qos(proc_handle: windows_sys::Win32::Foundation::HANDLE, enable: bool) {
    use windows_sys::Win32::System::Threading::{
        ProcessPowerThrottling, SetProcessInformation, PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        PROCESS_POWER_THROTTLING_EXECUTION_SPEED, PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION,
        PROCESS_POWER_THROTTLING_STATE,
    };
    let mask =
        PROCESS_POWER_THROTTLING_EXECUTION_SPEED | PROCESS_POWER_THROTTLING_IGNORE_TIMER_RESOLUTION;
    let state = PROCESS_POWER_THROTTLING_STATE {
        Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        ControlMask: mask,
        StateMask: if enable { mask } else { 0 },
    };
    let _ = SetProcessInformation(
        proc_handle,
        ProcessPowerThrottling,
        &state as *const _ as *const _,
        std::mem::size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32,
    );
}

fn trim_windows_working_set(throttle_idle: bool) {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Memory::{GetProcessHeap, HeapCompact};
        use windows_sys::Win32::System::Threading::{
            GetCurrentProcess, GetCurrentProcessId, OpenProcess, SetProcessWorkingSetSize,
            PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_SET_INFORMATION, PROCESS_SET_QUOTA,
        };

        let heap = GetProcessHeap();
        if !heap.is_null() {
            HeapCompact(heap, 0);
        }
        let self_proc = GetCurrentProcess();
        set_eco_qos(self_proc, throttle_idle);
        SetProcessWorkingSetSize(self_proc, usize::MAX, usize::MAX);

        let access =
            PROCESS_SET_QUOTA | PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION;
        for child_pid in collect_descendant_pids(GetCurrentProcessId()) {
            let child_handle = OpenProcess(access, 0, child_pid);
            if !child_handle.is_null() {
                set_eco_qos(child_handle, throttle_idle);
                SetProcessWorkingSetSize(child_handle, usize::MAX, usize::MAX);
                CloseHandle(child_handle);
            }
        }
    }
    #[cfg(not(windows))]
    let _ = throttle_idle;
}

fn set_windows_active_performance() {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::Foundation::CloseHandle;
        use windows_sys::Win32::System::Threading::{
            GetCurrentProcess, GetCurrentProcessId, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
            PROCESS_SET_INFORMATION,
        };
        set_eco_qos(GetCurrentProcess(), false);
        let access = PROCESS_SET_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION;
        for child_pid in collect_descendant_pids(GetCurrentProcessId()) {
            let child_handle = OpenProcess(access, 0, child_pid);
            if !child_handle.is_null() {
                set_eco_qos(child_handle, false);
                CloseHandle(child_handle);
            }
        }
    }
}

fn load_desktop_prefs(path: &Path) -> DesktopPrefs {
    if let Ok(raw) = fs::read_to_string(path) {
        if let Ok(parsed) = serde_json::from_str::<DesktopPrefs>(&raw) {
            return parsed;
        }
    }
    DesktopPrefs::default()
}

fn save_desktop_prefs(path: &Path, prefs: &DesktopPrefs) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed creating prefs dir: {e}"))?;
    }
    let body = serde_json::to_string_pretty(prefs).map_err(|e| format!("Serialize prefs failed: {e}"))?;
    fs::write(path, body).map_err(|e| format!("Failed writing desktop_prefs.json: {e}"))
}

fn sync_windows_startup_registry(enable: bool) -> Result<(), String> {
    #[cfg(windows)]
    {
        use std::ptr;
        use windows_sys::Win32::Foundation::ERROR_SUCCESS;
        use windows_sys::Win32::System::Registry::{
            RegCloseKey, RegDeleteValueW, RegOpenKeyExW, RegSetValueExW, HKEY, HKEY_CURRENT_USER,
            KEY_SET_VALUE, REG_SZ,
        };

        let subkey: Vec<u16> = "Software\\Microsoft\\Windows\\CurrentVersion\\Run\0"
            .encode_utf16()
            .collect();
        let value_name: Vec<u16> = "Memor\0".encode_utf16().collect();
        let mut h_key: HKEY = ptr::null_mut();

        unsafe {
            let open_status = RegOpenKeyExW(
                HKEY_CURRENT_USER,
                subkey.as_ptr(),
                0,
                KEY_SET_VALUE,
                &mut h_key,
            );
            if open_status != ERROR_SUCCESS {
                return Err(format!("Registry open failed (code {open_status})"));
            }

            let res = if enable {
                let exe = std::env::current_exe().map_err(|e| {
                    RegCloseKey(h_key);
                    format!("Failed resolving Memor.exe path: {e}")
                })?;
                let cmd = format!("\"{}\" --minimized\0", exe.to_string_lossy());
                let wide: Vec<u16> = cmd.encode_utf16().collect();
                let bytes = std::slice::from_raw_parts(
                    wide.as_ptr() as *const u8,
                    wide.len() * std::mem::size_of::<u16>(),
                );
                let status = RegSetValueExW(
                    h_key,
                    value_name.as_ptr(),
                    0,
                    REG_SZ,
                    bytes.as_ptr(),
                    bytes.len() as u32,
                );
                if status == ERROR_SUCCESS {
                    Ok(())
                } else {
                    Err(format!("Failed writing Windows startup entry (code {status})"))
                }
            } else {
                let status = RegDeleteValueW(h_key, value_name.as_ptr());
                // ERROR_FILE_NOT_FOUND = 2 (already removed)
                if status == ERROR_SUCCESS || status == 2 {
                    Ok(())
                } else {
                    Err(format!("Failed removing Windows startup entry (code {status})"))
                }
            };

            RegCloseKey(h_key);
            return res;
        }
    }
    #[cfg(not(windows))]
    {
        let _ = enable;
        Ok(())
    }
}

fn resolve_data_dir() -> PathBuf {
    if let Some(proj_dirs) = ProjectDirs::from("com", "memor", "Memor") {
        return proj_dirs.data_local_dir().to_path_buf();
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        if !local.trim().is_empty() {
            return PathBuf::from(local).join("Memor");
        }
    }
    std::env::temp_dir().join("Memor")
}

fn append_startup_log(log_dir: &Path, line: &str) {
    let _ = fs::create_dir_all(log_dir);
    let log_path = log_dir.join("memor.log");
    if let Ok(meta) = fs::metadata(&log_path) {
        if meta.len() > 128 * 1024 {
            let _ = fs::write(&log_path, "");
        }
    }
    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&log_path) {
        let ts = chrono::Utc::now().to_rfc3339();
        let _ = writeln!(file, "[{ts}] {line}");
    }
}

fn show_native_error_box(title: &str, message: &str) {
    #[cfg(windows)]
    {
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            MessageBoxW, MB_ICONERROR, MB_OK,
        };
        let wide_msg: Vec<u16> = message.encode_utf16().chain(std::iter::once(0)).collect();
        let wide_title: Vec<u16> = title.encode_utf16().chain(std::iter::once(0)).collect();
        unsafe {
            MessageBoxW(
                std::ptr::null_mut(),
                wide_msg.as_ptr(),
                wide_title.as_ptr(),
                MB_OK | MB_ICONERROR,
            );
        }
    }
    #[cfg(not(windows))]
    {
        eprintln!("{title}: {message}");
    }
}

fn report_fatal_error(log_dir: &Path, title: &str, detail: &str) -> ! {
    append_startup_log(log_dir, &format!("FATAL: {detail}"));
    let log_path = log_dir.join("memor.log");
    let full = format!("{detail}\n\nLog file:\n{}", log_path.display());
    show_native_error_box(title, &full);
    std::process::exit(1);
}

fn install_panic_hook(log_dir: PathBuf) {
    std::panic::set_hook(Box::new(move |info| {
        let msg = format!("Memor crashed unexpectedly:\n{info}");
        append_startup_log(&log_dir, &format!("PANIC: {info}"));
        let log_path = log_dir.join("memor.log");
        let full = format!("{msg}\n\nLog file:\n{}", log_path.display());
        show_native_error_box("Memor Startup Error", &full);
    }));
}

fn load_tray_icon(app: &App) -> Option<Image<'_>> {
    if let Some(icon) = app.default_window_icon() {
        return Some(icon.clone());
    }
    if let Ok(img) = Image::from_bytes(include_bytes!("../icons/32x32.png")) {
        return Some(img);
    }
    if let Ok(img) = Image::from_bytes(include_bytes!("../icons/icon.ico")) {
        return Some(img);
    }
    None
}

fn init_system_tray(app: &App) -> Result<(), String> {
    let icon = load_tray_icon(app).ok_or_else(|| "No valid tray icon found".to_string())?;
    let open_item = MenuItem::with_id(app, "open", "Open Memor", true, None::<&str>)
        .map_err(|e| format!("MenuItem(open) failed: {e}"))?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)
        .map_err(|e| format!("MenuItem(quit) failed: {e}"))?;
    let tray_menu = Menu::with_items(app, &[&open_item, &quit_item])
        .map_err(|e| format!("Tray menu build failed: {e}"))?;

    let tray = TrayIconBuilder::with_id("memor-tray")
        .icon(icon)
        .menu(&tray_menu)
        .tooltip("Memor")
        .show_menu_on_left_click(false)
        .on_menu_event(|app_handle, event| match event.id.as_ref() {
            "open" => show_and_focus_main_window(app_handle),
            "quit" => {
                IS_QUITTING.store(true, Ordering::SeqCst);
                app_handle.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_and_focus_main_window(tray.app_handle());
            }
        })
        .build(app)
        .map_err(|e| format!("TrayIconBuilder failed: {e}"))?;

    app.manage(tray);
    Ok(())
}

fn show_and_focus_main_window(app: &AppHandle) {
    IS_WINDOW_FOCUSED.store(true, Ordering::SeqCst);
    set_windows_active_performance();
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        let _ = window.unminimize();
        let _ = window.set_focus();
    }
}

fn main() {
    let data_dir = resolve_data_dir();
    install_panic_hook(data_dir.clone());
    append_startup_log(&data_dir, "Startup 1/6: resolving directories");

    let extension_dir = data_dir.join("extension");
    let prefs_path = data_dir.join("desktop_prefs.json");
    let initial_prefs = load_desktop_prefs(&prefs_path);
    if initial_prefs.launch_on_startup {
        let _ = sync_windows_startup_registry(true);
    }

    append_startup_log(&data_dir, "Startup 2/6: opening SQLite database");
    let db = match Database::open(&data_dir) {
        Ok(db) => Arc::new(db),
        Err(err) => report_fatal_error(&data_dir, "Memor Database Error", &err),
    };

    append_startup_log(&data_dir, "Startup 3/6: initializing bridge config");
    let bridge = match BridgeState::load_or_create(&data_dir, extension_dir.clone()) {
        Ok(b) => Arc::new(b),
        Err(err) => report_fatal_error(&data_dir, "Memor Bridge Error", &err),
    };
    let _ = stage_extension_files(&extension_dir);
    bridge.sync_staged_extension_defaults();

    let prefs = Arc::new(Mutex::new(initial_prefs));
    let launch_minimized = std::env::args().any(|arg| arg == "--minimized");

    let db_for_bridge = Arc::clone(&db);
    let bridge_for_server = Arc::clone(&bridge);
    let db_for_events = Arc::clone(&db);
    let prefs_for_events = Arc::clone(&prefs);
    let db_for_setup = Arc::clone(&db);
    let log_dir_for_setup = data_dir.clone();
    let log_dir_for_run = data_dir.clone();

    append_startup_log(&data_dir, "Startup 4/6: building Tauri runtime");
    let run_result = tauri::Builder::default()
        .manage(AppState {
            db,
            bridge,
            extension_dir,
            prefs_path,
            prefs,
        })
        .setup(move |app| {
            append_startup_log(&log_dir_for_setup, "Startup 5/6: initializing tray and main window");
            if let Err(err) = init_system_tray(app) {
                append_startup_log(&log_dir_for_setup, &format!("WARN: Tray init skipped: {err}"));
            }

            if let Some(window) = app.get_webview_window("main") {
                fit_window_to_work_area(&window);
                if launch_minimized {
                    IS_WINDOW_FOCUSED.store(false, Ordering::SeqCst);
                    let _ = window.hide();
                    db_for_setup.shrink_memory();
                    trim_windows_working_set(true);
                } else {
                    IS_WINDOW_FOCUSED.store(true, Ordering::SeqCst);
                    let _ = window.show();
                    let _ = window.set_focus();
                }
            } else {
                append_startup_log(&log_dir_for_setup, "WARN: main webview window missing during setup");
            }
            if let Err(err) =
                bridge_for_server.start_listener_if_enabled(db_for_bridge, app.handle().clone())
            {
                append_startup_log(&log_dir_for_setup, &format!("WARN: Bridge listener: {err}"));
            }
            append_startup_log(&log_dir_for_setup, "Startup 6/6: setup complete");
            Ok(())
        })
        .on_window_event(move |window, event| match event {
            WindowEvent::CloseRequested { api, .. } => {
                let keep_in_tray = !IS_QUITTING.load(Ordering::SeqCst)
                    && prefs_for_events
                        .lock()
                        .map(|p| p.minimize_to_tray)
                        .unwrap_or(true);
                if keep_in_tray {
                    api.prevent_close();
                    IS_WINDOW_FOCUSED.store(false, Ordering::SeqCst);
                    let _ = window.hide();
                    db_for_events.shrink_memory();
                    trim_windows_working_set(true);
                }
            }
            WindowEvent::Focused(false) => {
                IS_WINDOW_FOCUSED.store(false, Ordering::SeqCst);
                db_for_events.shrink_memory();
                trim_windows_working_set(true);
                let db_delayed = Arc::clone(&db_for_events);
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_millis(1200));
                    if !IS_WINDOW_FOCUSED.load(Ordering::SeqCst) {
                        db_delayed.shrink_memory();
                        trim_windows_working_set(true);
                    }
                });
            }
            WindowEvent::Focused(true) => {
                IS_WINDOW_FOCUSED.store(true, Ordering::SeqCst);
                set_windows_active_performance();
            }
            WindowEvent::Resized(_) => {
                if window.is_minimized().unwrap_or(false) {
                    IS_WINDOW_FOCUSED.store(false, Ordering::SeqCst);
                    db_for_events.shrink_memory();
                    trim_windows_working_set(true);
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            get_stats,
            query_activities,
            delete_activities,
            undo_activity_deletion,
            deduplicate_activities,
            pick_and_import_archive,
            get_import_runs,
            export_activities,
            backup_database,
            restore_database,
            get_database_info,
            reveal_database_file,
            check_db_integrity,
            detect_browsers,
            stage_extension,
            open_browser_extensions,
            get_bridge_config,
            rotate_bridge_secret,
            update_bridge_config,
            get_extension_diagnostics,
            open_external_url,
            trim_memory,
            get_desktop_prefs,
            update_desktop_prefs,
            get_missing_x_caption_summary,
            request_x_caption_backfill,
            clear_x_caption_backfill_request,
            apply_x_caption_updates,
            start_discord_management,
            get_discord_management,
            stop_discord_management,
            retry_failed_discord_edits,
            build_rebuild_preview,
            start_rebuild,
            get_rebuild_state,
            pause_rebuild,
            resume_rebuild,
            cancel_rebuild,
            update_rebuild_options,
            retry_rebuild_item,
            skip_rebuild_item,
            retry_failed_rebuild_items,
            request_x_account_check,
        ])
        .run(tauri::generate_context!());

    if let Err(err) = run_result {
        report_fatal_error(
            &log_dir_for_run,
            "Memor Runtime Error",
            &format!("Error while running Memor: {err}"),
        );
    }
}
