export const DISCORD_PACING_OPTIONS = [
  { value: '500', label: '0.5 seconds' },
  { value: '1500', label: '1.5 seconds' },
  { value: '3500', label: '3.5 seconds' },
  { value: '8000', label: '8 seconds' },
];

const key = 'memor_discord_management_delay';

export function readDiscordDelay(): string {
  try {
    const saved = localStorage.getItem(key);
    if (saved && DISCORD_PACING_OPTIONS.some((option) => option.value === saved)) return saved;
  } catch {
    // Use the default when storage is unavailable.
  }
  return DISCORD_PACING_OPTIONS[0].value;
}

export function saveDiscordDelay(delay: string): boolean {
  try {
    localStorage.setItem(key, delay);
    return true;
  } catch {
    return false;
  }
}
