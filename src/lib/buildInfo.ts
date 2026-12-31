export const REQUIRED_EXTENSION_VERSION = '1.0.6';
export const DESKTOP_BUILD_ID = '2026-12-30-catchup-retry';
export const DESKTOP_REMINDER_STORAGE_KEY = 'memor_desktop_rebuild_ack_v1';

export function isVersionOlder(
  version: string | null | undefined,
  minVersion: string = REQUIRED_EXTENSION_VERSION
): boolean {
  if (!version) return false;
  const a = version.split('.').map((n) => Number.parseInt(n, 10) || 0);
  const b = minVersion.split('.').map((n) => Number.parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av !== bv) return av < bv;
  }
  return false;
}
