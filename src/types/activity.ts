export type PlatformId = 'x' | 'bsky' | 'youtube' | (string & {});

export type ActivityEventType =
  | 'like'
  | 'unlike'
  | 'dislike'
  | 'undislike'
  | 'bookmark'
  | 'unbookmark'
  | 'follow'
  | 'unfollow'
  | 'comment';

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

