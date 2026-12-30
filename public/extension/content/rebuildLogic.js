/**
 * Pure Account Rebuild pacing, budget, safety-detection, and DOM inspection helpers.
 * Used by background/rebuildCoordinator.js and unit tests.
 */

export const REBUILD_PACING_CONFIG = {
  standard: {
    spacingMs: {
      follow: [18_000, 35_000],
      bookmark: [8_000, 16_000],
      like: [10_000, 20_000],
    },
    caps: {
      follow: { m15: 12, h1: 30, h24: 120 },
      bookmark: { m15: 25, h1: 60, h24: 250 },
      like: { m15: 20, h1: 50, h24: 200 },
    },
    breakEvery: [15, 22],
    breakDurationMs: [120_000, 240_000],
    retryBackoffMs: [15_000, 45_000, 120_000],
    maxAttempts: 3,
  },
  new_account: {
    spacingMs: {
      follow: [45_000, 90_000],
      bookmark: [20_000, 40_000],
      like: [25_000, 50_000],
    },
    caps: {
      follow: { m15: 5, h1: 12, h24: 40 },
      bookmark: { m15: 12, h1: 25, h24: 100 },
      like: { m15: 10, h1: 20, h24: 80 },
    },
    breakEvery: [8, 12],
    breakDurationMs: [240_000, 480_000],
    retryBackoffMs: [30_000, 90_000, 240_000],
    maxAttempts: 2,
  },
};

export const IGNORE_GUARDRAILS_SETTLE_MS = {
  follow: [1500, 3000],
  bookmark: [1000, 2000],
  like: [1000, 2000],
};

export function randomBetween(min, max, rng = Math.random) {
  const lo = Math.min(min, max);
  const hi = Math.max(min, max);
  return Math.round(lo + (hi - lo) * rng());
}

export function normalizeHandle(raw) {
  return String(raw || '')
    .trim()
    .replace(/^@+/, '')
    .toLowerCase();
}

export function computeBudgetUnlockAtMs(actionType, timestamps = [], preset = 'standard', nowMs = Date.now()) {
  const spec = REBUILD_PACING_CONFIG[preset] || REBUILD_PACING_CONFIG.standard;
  const caps = spec.caps[actionType] || spec.caps.like;
  const sorted = [...timestamps].filter((t) => Number.isFinite(t) && t <= nowMs + 5000).sort((a, b) => a - b);

  const windows = [
    { key: 'm15', ms: 15 * 60_000 },
    { key: 'h1', ms: 60 * 60_000 },
    { key: 'h24', ms: 24 * 60 * 60_000 },
  ];

  let unlockAt = nowMs;
  let limitingWindow = null;

  for (const w of windows) {
    const active = sorted.filter((t) => nowMs - t < w.ms);
    if (active.length >= caps[w.key]) {
      const oldestBlocking = active[active.length - caps[w.key]];
      const candidate = oldestBlocking + w.ms;
      if (candidate > unlockAt) {
        unlockAt = candidate;
        limitingWindow = w.key;
      }
    }
  }

  return unlockAt > nowMs ? { unlockAtMs: unlockAt, window: limitingWindow } : null;
}

export function computePostActionDelayMs({
  actionType,
  preset = 'standard',
  ignoreRateLimitGuardrails = false,
  actionsSinceBreak = 0,
  rng = Math.random,
}) {
  if (ignoreRateLimitGuardrails) {
    const [lo, hi] = IGNORE_GUARDRAILS_SETTLE_MS[actionType] || IGNORE_GUARDRAILS_SETTLE_MS.like;
    return { delayMs: randomBetween(lo, hi, rng), tookBreak: false };
  }
  const spec = REBUILD_PACING_CONFIG[preset] || REBUILD_PACING_CONFIG.standard;
  const [lo, hi] = spec.spacingMs[actionType] || spec.spacingMs.like;
  let delayMs = randomBetween(lo, hi, rng);
  const breakThreshold = randomBetween(spec.breakEvery[0], spec.breakEvery[1], rng);
  let tookBreak = false;
  if (actionsSinceBreak >= breakThreshold) {
    delayMs += randomBetween(spec.breakDurationMs[0], spec.breakDurationMs[1], rng);
    tookBreak = true;
  }
  return { delayMs, tookBreak };
}

export function getRetryBackoffMs(attemptCount, preset = 'standard') {
  const spec = REBUILD_PACING_CONFIG[preset] || REBUILD_PACING_CONFIG.standard;
  const idx = Math.max(0, Math.min(attemptCount - 1, spec.retryBackoffMs.length - 1));
  return spec.retryBackoffMs[idx] || 15_000;
}

export function getMaxAttempts(preset = 'standard') {
  const spec = REBUILD_PACING_CONFIG[preset] || REBUILD_PACING_CONFIG.standard;
  return spec.maxAttempts;
}

export function formatSafetyPauseLabel(reason) {
  switch (reason) {
    case 'rate_limit':
      return 'X displayed a rate-limit notice';
    case 'automated_warning':
      return 'X flagged automated activity';
    case 'verification_required':
      return 'X requested verification or CAPTCHA';
    case 'account_locked':
      return 'X temporarily locked this account';
    case 'ratio_limit':
      return 'X follow ratio limit reached (5,000 rule)';
    case 'logged_out':
      return 'Signed-out X session detected';
    case 'account_mismatch':
      return 'Signed-in X account changed';
    case 'tab_closed':
      return 'Dedicated background X tab was closed';
    case 'max_retries':
      return 'Repeated transient failures on target';
    default:
      return reason || 'Paused by safety check';
  }
}
