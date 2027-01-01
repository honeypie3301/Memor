export type PlatformId = 'x' | 'bsky' | 'youtube' | 'facebook' | 'discord' | 'github' | 'reddit' | (string & {});

export type ActivityEventType =
  | 'like'
  | 'unlike'
  | 'dislike'
  | 'undislike'
  | 'bookmark'
  | 'unbookmark'
  | 'follow'
  | 'unfollow'
  | 'comment'
  | 'rating'
  | 'review'
  | 'interest'
  | 'collection'
  | 'share'
  | 'repost'
  | 'unrepost'
  | 'track';

export type SourceOrigin = 'live_extension' | 'archive_import';

export type ActivityLayoutMode = 'list' | 'table' | 'cards';
export type ActivityDensity = 'ultra' | 'compact' | 'standard';

export interface ActivityViewOptions {
  layoutMode: ActivityLayoutMode;
  density: ActivityDensity;
  showMeta: boolean;
  truncateText: boolean;
}

export interface DesktopPrefs {
  minimizeToTray: boolean;
  launchOnStartup: boolean;
}

export interface SocialPlatformDescriptor {
  id: PlatformId;
  label: string;
  hostPatterns: string[];
  archiveSupport: boolean;
  liveExtensionSupport: boolean;
  supportedEvents: ActivityEventType[];
}

export interface ActivityEvent {
  id: string;
  platform?: PlatformId;
  eventType: ActivityEventType;
  sourceOrigin: SourceOrigin;
  accountUsername: string | null;
  accountDisplayName: string | null;
  postId: string | null;
  postUrl: string | null;
  postText: string | null;
  postAuthorHandle: string | null;
  postAuthorName: string | null;
  targetUsername: string | null;
  targetDisplayName: string | null;
  targetUrl: string | null;
  activityAt: string | null;
  capturedAt: string;
  sourceBrowser: string | null;
  dedupeKey: string;
  rawMeta?: string | null;
}

export interface ActivityFilter {
  search: string;
  platform?: 'all' | PlatformId;
  eventType: 'all' | ActivityEventType;
  sourceOrigin: 'all' | SourceOrigin;
  username: string;
  dateFrom: string;
  dateTo: string;
  sortOrder: 'newest' | 'oldest';
  page: number;
  pageSize: number;
}

export interface ActivityPage {
  items: ActivityEvent[];
  totalCount: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface ActivityStats {
  totalLikes: number;
  totalUnlikes: number;
  totalDislikes: number;
  totalUndislikes: number;
  totalBookmarks: number;
  totalUnbookmarks: number;
  totalFollows: number;
  totalUnfollows: number;
  totalComments: number;
  totalRecords: number;
  archiveRecords: number;
  liveRecords: number;
  pendingSyncCount: number;
  lastSyncAt: string | null;
  lastBrowser: string | null;
}

export interface ImportRun {
  id: string;
  archiveName: string;
  startedAt: string;
  finishedAt: string | null;
  importedCount: number;
  skippedCount: number;
  duplicateCount: number;
  errorCount: number;
  status: 'running' | 'completed' | 'failed';
  notes: string | null;
}

export interface ImportProgress {
  runId: string;
  stage: string;
  processedFiles: number;
  totalFiles: number;
  importedCount: number;
  skippedCount: number;
  duplicateCount: number;
}

export interface BrowserInfo {
  id: 'opera_gx' | 'opera' | 'chrome' | 'edge' | 'firefox';
  name: string;
  priority: number;
  supportTier: 'primary' | 'supported' | 'experimental';
  installed: boolean;
  running: boolean;
  extensionInstalled: boolean;
  executablePath: string | null;
  extensionsUrl: string;
  notes: string;
}

export interface SelectorDiagnostic {
  signal: string;
  matchedCount: number;
  lastSeenAt: string | null;
  healthy: boolean;
}

export interface ExtensionDiagnostics {
  bridgePort: number;
  bridgeListening: boolean;
  lastSyncAt: string | null;
  lastBrowser: string | null;
  lastExtensionId: string | null;
  pendingQueueCount: number;
  extensionDirPath: string;
  selectorHealth: 'healthy' | 'degraded' | 'unknown';
  signals: SelectorDiagnostic[];
  warnings: string[];
}

export interface BridgeConfig {
  port: number;
  secret: string;
  allowedExtensionIds: string[];
  autoStartBridge: boolean;
  extensionDirPath: string;
}

export interface DatabaseInfo {
  dbPath: string;
  sizeBytes: number;
  totalRows: number;
  integrityOk: boolean;
  integrityMessage: string;
  journalMode: string;
  lastBackupAt: string | null;
}

export interface MissingXPostTarget {
  postId: string | null;
  postUrl: string;
  rowCount: number;
}

export interface CaptionBackfillStatus {
  state: 'idle' | 'queued' | 'running' | 'completed' | 'error';
  message: string;
  checkedPosts: number;
  totalPosts: number;
  resolvedPosts: number;
  updatedRows: number;
  skippedPosts: number;
  extensionVersion: string | null;
  lastExtensionPollAt: string | null;
  updatedAt: string | null;
  error: string | null;
}

export interface MissingXCaptionSummary {
  missingRows: number;
  uniquePostsCount: number;
  uniquePosts: MissingXPostTarget[];
  backfillRequested: boolean;
  backfillStatus?: CaptionBackfillStatus;
}

export interface XCaptionUpdate {
  postId: string | null;
  postUrl: string | null;
  postText: string;
}

export interface CaptionBackfillResult {
  updatedRows: number;
  matchedPosts: number;
  skippedPosts: number;
  missingRows: number;
  uniquePostsCount: number;
}

export interface DeduplicateResult {
  scannedRows: number;
  duplicateGroups: number;
  deletedCount: number;
  enrichedCount: number;
  remainingRows: number;
  elapsedMs: number;
}

export type RebuildActionType = 'follow' | 'bookmark' | 'like';
export type RebuildPacingPreset = 'standard' | 'new_account';
export type RebuildRunStatus =
  | 'draft'
  | 'running'
  | 'cooling_down'
  | 'paused'
  | 'completed'
  | 'cancelled';
export type RebuildItemStatus =
  | 'pending'
  | 'attempting'
  | 'completed'
  | 'already_applied'
  | 'unavailable'
  | 'failed'
  | 'skipped';

export interface RebuildScope {
  platform?: PlatformId;
  foreground?: boolean;
  includeFollows: boolean;
  includeBookmarks: boolean;
  includeLikes: boolean;
  includeLiveExtension: boolean;
  includeArchiveImport: boolean;
  sourceAccount: string;
}

export interface RebuildItem {
  id: string;
  runId: string;
  seqOrder: number;
  actionType: RebuildActionType;
  targetKey: string;
  targetHandle: string | null;
  postId: string | null;
  targetUrl: string;
  sourceOrigin: SourceOrigin;
  sourceEventAt: string | null;
  status: RebuildItemStatus;
  attemptCount: number;
  durationMs: number | null;
  lastError: string | null;
  verifiedAt: string | null;
  updatedAt: string;
}

export interface RebuildCounts {
  totalCount: number;
  pendingCount: number;
  attemptingCount: number;
  completedCount: number;
  alreadyAppliedCount: number;
  unavailableCount: number;
  failedCount: number;
  skippedCount: number;
  followCount: number;
  bookmarkCount: number;
  likeCount: number;
}

export interface RebuildRun {
  id: string;
  status: RebuildRunStatus;
  destinationHandle: string;
  pacingPreset: RebuildPacingPreset;
  ignoreRateLimitGuardrails: boolean;
  scope: RebuildScope;
  pauseReason: string | null;
  pauseDetail: string | null;
  nextAllowedAt: string | null;
  avgFollowMs: number;
  avgPostMs: number;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface RebuildEta {
  totalMs: number;
  activeMs: number;
  cooldownMs: number;
  finishAtIso: string | null;
  avgFollowMs: number;
  avgPostMs: number;
  remainingItems: number;
}

export interface RebuildBudgetWindow {
  used: number;
  cap: number;
}

export interface RebuildBudgetUsage {
  follow: { m15: RebuildBudgetWindow; h1: RebuildBudgetWindow; h24: RebuildBudgetWindow };
  bookmark: { m15: RebuildBudgetWindow; h1: RebuildBudgetWindow; h24: RebuildBudgetWindow };
  like: { m15: RebuildBudgetWindow; h1: RebuildBudgetWindow; h24: RebuildBudgetWindow };
}

export interface RebuildPreview {
  items: RebuildItem[];
  counts: RebuildCounts;
  cancelledByUndoCount: number;
  deduplicatedCount: number;
  availableSourceAccounts: string[];
  eta: RebuildEta;
}

export interface RebuildAccountState {
  platform?: PlatformId;
  handle: string | null;
  checkedAt: string | null;
  extensionVersion: string | null;
  error: string | null;
}

export interface RebuildState {
  run: RebuildRun | null;
  counts: RebuildCounts;
  items: RebuildItem[];
  eta: RebuildEta;
  budget: RebuildBudgetUsage;
  account: RebuildAccountState;
  rebuildRequested: boolean;
  accountCheckRequested: boolean;
}

export interface DiscordManageJob {
  action: 'edit' | 'delete';
  results: Array<{
    messageId: string;
    jumpUrl: string;
    status: 'pending' | 'confirmed' | 'unchanged' | 'failed' | 'processed';
    reason: string;
  }>;
  id: string;
  state: 'queued' | 'running' | 'paused' | 'completed';
  detail: string;
  nextIndex: number;
}
