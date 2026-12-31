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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeduplicateResult {
    pub scanned_rows: i64,
    pub duplicate_groups: i64,
    pub deleted_count: i64,
    pub enriched_count: i64,
    pub remaining_rows: i64,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildScope {
    #[serde(default = "default_platform")]
    pub platform: String,
    #[serde(default)]
    pub foreground: bool,
    pub include_follows: bool,
    pub include_bookmarks: bool,
    pub include_likes: bool,
    pub include_live_extension: bool,
    pub include_archive_import: bool,
    pub source_account: String,
}

impl Default for RebuildScope {
    fn default() -> Self {
        Self {
            platform: default_platform(),
            foreground: false,
            include_follows: true,
            include_bookmarks: true,
            include_likes: true,
            include_live_extension: true,
            include_archive_import: true,
            source_account: String::new(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildItem {
    pub id: String,
    pub run_id: String,
    pub seq_order: i64,
    pub action_type: String,
    pub target_key: String,
    pub target_handle: Option<String>,
    pub post_id: Option<String>,
    pub target_url: String,
    pub source_origin: String,
    pub source_event_at: Option<String>,
    pub status: String,
    pub attempt_count: i64,
    pub duration_ms: Option<i64>,
    pub last_error: Option<String>,
    pub verified_at: Option<String>,
    pub updated_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildCounts {
    pub total_count: i64,
    pub pending_count: i64,
    pub attempting_count: i64,
    pub completed_count: i64,
    pub already_applied_count: i64,
    pub unavailable_count: i64,
    pub failed_count: i64,
    pub skipped_count: i64,
    pub follow_count: i64,
    pub bookmark_count: i64,
    pub like_count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildRun {
    pub id: String,
    pub status: String,
    pub destination_handle: String,
    pub pacing_preset: String,
    pub ignore_rate_limit_guardrails: bool,
    pub scope: RebuildScope,
    pub pause_reason: Option<String>,
    pub pause_detail: Option<String>,
    pub next_allowed_at: Option<String>,
    pub avg_follow_ms: i64,
    pub avg_post_ms: i64,
    pub created_at: String,
    pub updated_at: String,
    pub completed_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildEta {
    pub total_ms: i64,
    pub active_ms: i64,
    pub cooldown_ms: i64,
    pub finish_at_iso: Option<String>,
    pub avg_follow_ms: i64,
    pub avg_post_ms: i64,
    pub remaining_items: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildBudgetWindow {
    pub used: i64,
    pub cap: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildActionBudgets {
    pub m15: RebuildBudgetWindow,
    pub h1: RebuildBudgetWindow,
    pub h24: RebuildBudgetWindow,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildBudgetUsage {
    pub follow: RebuildActionBudgets,
    pub bookmark: RebuildActionBudgets,
    pub like: RebuildActionBudgets,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildPreview {
    pub items: Vec<RebuildItem>,
    pub counts: RebuildCounts,
    pub cancelled_by_undo_count: i64,
    pub deduplicated_count: i64,
    pub available_source_accounts: Vec<String>,
    pub eta: RebuildEta,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildAccountState {
    #[serde(default = "default_platform")]
    pub platform: String,
    pub handle: Option<String>,
    pub checked_at: Option<String>,
    pub extension_version: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildState {
    pub run: Option<RebuildRun>,
    pub counts: RebuildCounts,
    pub items: Vec<RebuildItem>,
    pub eta: RebuildEta,
    pub budget: RebuildBudgetUsage,
    pub account: RebuildAccountState,
    pub rebuild_requested: bool,
    pub account_check_requested: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildOptionsPatch {
    pub ignore_rate_limit_guardrails: Option<bool>,
    pub pacing_preset: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildCheckpointPayload {
    pub run_id: String,
    pub item_id: Option<String>,
    pub item_status: Option<String>,
    pub attempt_increment: Option<i64>,
    pub duration_ms: Option<i64>,
    pub last_error: Option<String>,
    pub verified_at: Option<String>,
    pub run_status: Option<String>,
    pub pause_reason: Option<String>,
    pub pause_detail: Option<String>,
    pub next_allowed_at: Option<String>,
    pub extension_version: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildNextResponse {
    pub run: Option<RebuildRun>,
    pub item: Option<RebuildItem>,
    pub verified_timestamps: RebuildVerifiedTimestamps,
    pub account_check_requested: bool,
}

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RebuildVerifiedTimestamps {
    pub follow: Vec<i64>,
    pub bookmark: Vec<i64>,
    pub like: Vec<i64>,
}

