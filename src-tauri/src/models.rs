use serde::{Deserialize, Serialize};

fn default_platform() -> String {
    "x".to_string()
}

fn default_all() -> String {
    "all".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityEvent {
    pub id: String,
    #[serde(default = "default_platform")]
    pub platform: String,
    pub event_type: String,
    pub source_origin: String,
    pub account_username: Option<String>,
    pub account_display_name: Option<String>,
    pub post_id: Option<String>,
    pub post_url: Option<String>,
    pub post_text: Option<String>,
    pub post_author_handle: Option<String>,
    pub post_author_name: Option<String>,
    pub target_username: Option<String>,
    pub target_display_name: Option<String>,
    pub target_url: Option<String>,
    pub activity_at: Option<String>,
    pub captured_at: String,
    pub source_browser: Option<String>,
    pub dedupe_key: String,
    pub raw_meta: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityFilter {
    pub search: String,
    #[serde(default = "default_all")]
    pub platform: String,
    pub event_type: String,
    pub source_origin: String,
    pub username: String,
    pub date_from: String,
    pub date_to: String,
    pub sort_order: String,
    pub page: i64,
    pub page_size: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityPage {
    pub items: Vec<ActivityEvent>,
    pub total_count: i64,
    pub page: i64,
    pub page_size: i64,
    pub total_pages: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityStats {
    pub total_likes: i64,
    pub total_unlikes: i64,
    #[serde(default)]
    pub total_dislikes: i64,
    #[serde(default)]
    pub total_undislikes: i64,
    pub total_bookmarks: i64,
    pub total_unbookmarks: i64,
    pub total_follows: i64,
    pub total_unfollows: i64,
    #[serde(default)]
    pub total_comments: i64,
    pub total_records: i64,
    pub archive_records: i64,
    pub live_records: i64,
    pub pending_sync_count: i64,
    pub last_sync_at: Option<String>,
    pub last_browser: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportRun {
    pub id: String,
    pub archive_name: String,
    pub started_at: String,
    pub finished_at: Option<String>,
    pub imported_count: i64,
    pub skipped_count: i64,
    pub duplicate_count: i64,
    pub error_count: i64,
    pub status: String,
    pub notes: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportProgress {
    pub run_id: String,
    pub stage: String,
    pub processed_files: usize,
    pub total_files: usize,
    pub imported_count: i64,
    pub skipped_count: i64,
    pub duplicate_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserInfo {
    pub id: String,
    pub name: String,
    pub priority: i32,
    pub support_tier: String,
    pub installed: bool,
    pub running: bool,
    pub extension_installed: bool,
    pub executable_path: Option<String>,
    pub extensions_url: String,
    pub notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SelectorDiagnostic {
    pub signal: String,
    pub matched_count: i64,
    pub last_seen_at: Option<String>,
    pub healthy: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExtensionDiagnostics {
    pub bridge_port: u16,
    pub bridge_listening: bool,
    pub last_sync_at: Option<String>,
    pub last_browser: Option<String>,
    pub last_extension_id: Option<String>,
    pub pending_queue_count: i64,
    pub extension_dir_path: String,
    pub selector_health: String,
    pub signals: Vec<SelectorDiagnostic>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeConfig {
    pub port: u16,
    pub secret: String,
    pub allowed_extension_ids: Vec<String>,
    pub auto_start_bridge: bool,
    pub extension_dir_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BridgeConfigPatch {
    pub port: Option<u16>,
    pub allowed_extension_ids: Option<Vec<String>>,
    pub auto_start_bridge: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseInfo {
    pub db_path: String,
    pub size_bytes: u64,
    pub total_rows: i64,
    pub integrity_ok: bool,
    pub integrity_message: String,
    pub journal_mode: String,
    pub last_backup_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPrefs {
    pub minimize_to_tray: bool,
    pub launch_on_startup: bool,
}

impl Default for DesktopPrefs {
    fn default() -> Self {
        Self {
            minimize_to_tray: true,
            launch_on_startup: false,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopPrefsPatch {
    pub minimize_to_tray: Option<bool>,
    pub launch_on_startup: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MissingXPostTarget {
    pub post_id: Option<String>,
    pub post_url: String,
    pub row_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptionBackfillStatus {
    pub state: String,
    pub message: String,
    pub checked_posts: i64,
    pub total_posts: i64,
    pub resolved_posts: i64,
    pub updated_rows: i64,
    pub skipped_posts: i64,
    pub extension_version: Option<String>,
    pub last_extension_poll_at: Option<String>,
    pub updated_at: Option<String>,
    pub error: Option<String>,
}

impl Default for CaptionBackfillStatus {
    fn default() -> Self {
        Self {
            state: "idle".to_string(),
            message: String::new(),
            checked_posts: 0,
            total_posts: 0,
            resolved_posts: 0,
            updated_rows: 0,
            skipped_posts: 0,
            extension_version: None,
            last_extension_poll_at: None,
            updated_at: None,
            error: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MissingXCaptionSummary {
    pub missing_rows: i64,
    pub unique_posts_count: i64,
    pub unique_posts: Vec<MissingXPostTarget>,
    pub backfill_requested: bool,
    pub backfill_status: CaptionBackfillStatus,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XCaptionUpdate {
    pub post_id: Option<String>,
    pub post_url: Option<String>,
    pub post_text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptionBackfillResult {
    pub updated_rows: i64,
    pub matched_posts: i64,
    pub skipped_posts: i64,
    pub missing_rows: i64,
    pub unique_posts_count: i64,
}
