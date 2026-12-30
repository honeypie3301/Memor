#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod bridge;
mod browsers;
mod db;
mod models;

use bridge::BridgeState;
use browsers::{detect_windows_browsers, launch_browser_extensions_page, stage_extension_files};
use db::{import_archive_zip_file, Database};
use directories::ProjectDirs;
use models::{
    ActivityEvent, ActivityFilter, ActivityPage, ActivityStats, BridgeConfig, BridgeConfigPatch,
    BrowserInfo, DatabaseInfo, ExtensionDiagnostics, ImportRun, SelectorDiagnostic,
};
use serde::Serialize;
use std::fs;
use std::path::PathBuf;
use std::sync::{atomic::Ordering, Arc};
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, State, WindowEvent};

struct AppState {
    db: Arc<Database>,
    bridge: Arc<BridgeState>,
    extension_dir: PathBuf,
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
fn delete_activities(state: State<'_, AppState>, ids: Vec<String>) -> Result<usize, String> {
    state.db.delete_activities(&ids)
}

#[tauri::command]
fn pick_and_import_archive(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<ImportRun>, String> {
    let picked = rfd::FileDialog::new()
        .add_filter("X Archive ZIP", &["zip"])
        .pick_file();
    let Some(path) = picked else {
        return Ok(None);
    };
    let run = import_archive_zip_file(&state.db, &path, &app)?;
    trim_windows_working_set();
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
    trim_windows_working_set();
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
    trim_windows_working_set();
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

    trim_windows_working_set();
    Ok(Some(RestoreResult {
        restored,
        duplicates,
    }))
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
    stage_extension_files(&state.extension_dir)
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
            signal: "Follow / Unfollow (state flip observer)".to_string(),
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
fn trim_memory() {
    trim_windows_working_set();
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

fn trim_windows_working_set() {
    #[cfg(windows)]
    unsafe {
        use windows_sys::Win32::System::Memory::{GetProcessHeap, HeapCompact};
        use windows_sys::Win32::System::Threading::{
            GetCurrentProcess, SetProcessWorkingSetSize,
        };
        let heap = GetProcessHeap();
        if !heap.is_null() {
            HeapCompact(heap, 0);
        }
        let proc = GetCurrentProcess();
        SetProcessWorkingSetSize(proc, usize::MAX, usize::MAX);
    }
}

fn main() {
    let proj_dirs = ProjectDirs::from("com", "memor", "Memor")
        .expect("Failed to resolve local application directory");
    let data_dir = proj_dirs.data_local_dir().to_path_buf();
    let extension_dir = data_dir.join("extension");

    let db = Arc::new(Database::open(&data_dir).expect("Failed to open SQLite database"));
    let bridge = Arc::new(
        BridgeState::load_or_create(&data_dir, extension_dir.clone())
            .expect("Failed to initialize bridge config"),
    );
    let _ = stage_extension_files(&extension_dir);

    let db_for_bridge = Arc::clone(&db);
    let bridge_for_server = Arc::clone(&bridge);

    tauri::Builder::default()
        .manage(AppState {
            db,
            bridge,
            extension_dir,
        })
        .setup(move |app| {
            if let Some(window) = app.get_webview_window("main") {
                fit_window_to_work_area(&window);
            }
            let _ = bridge_for_server.start_listener_if_enabled(db_for_bridge, app.handle().clone());
            Ok(())
        })
        .on_window_event(|_window, event| {
            if let WindowEvent::Focused(false) = event {
                trim_windows_working_set();
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_stats,
            query_activities,
            delete_activities,
            pick_and_import_archive,
            get_import_runs,
            export_activities,
            backup_database,
            restore_database,
            get_database_info,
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
        ])
        .run(tauri::generate_context!())
        .expect("Error while running Memor");
}
