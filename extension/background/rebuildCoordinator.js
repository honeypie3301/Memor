/**
 * Account Rebuild coordinator for Memor Sight MV3 background worker.
 * Dependency-injected so unit tests can simulate crashes, restarts, account changes,
 * rate-limit banners, mid-run guardrail toggles, and idempotent read-first resumes.
 */

import {
  computeBudgetUnlockAtMs,
  computePostActionDelayMs,
  formatSafetyPauseLabel,
  getMaxAttempts,
  getRetryBackoffMs,
  normalizeHandle,
} from '../content/rebuildLogic.js';

export const REBUILD_HOME_URL = 'https://x.com/home';
const COOLDOWN_POLL_STEP_MS = 2000;

export function createRebuildCoordinator({
  getStorage,
  setStorage,
  fetchNext,
  postCheckpoint,
  postAccount,
  tabsApi,
  waitFn = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  nowFn = () => Date.now(),
  rng = Math.random,
  getExtensionVersion = () => '1.0.7',
  waitForTabComplete,
  sendTabMessage,
  ensureObserverInjected = async () => {},
}) {
  let inFlight = false;

  async function loadCheckpoint() {
    const data = await getStorage({ rebuildCheckpoint: null }).catch(() => ({ rebuildCheckpoint: null }));
    return data?.rebuildCheckpoint || null;
  }

  async function saveCheckpoint(cp) {
    await setStorage({ rebuildCheckpoint: cp }).catch(() => {});
  }

  async function pauseWithReason(runId, reason, detail, itemId = null, itemStatus = null) {
    const label = formatSafetyPauseLabel(reason);
    const fullDetail = detail ? `${label}: ${detail}` : label;
    const cp = await loadCheckpoint();
    if (cp && cp.runId === runId) {
      await saveCheckpoint({ ...cp, activePhase: 'idle', nextAllowedAt: null });
    }
    await postCheckpoint({
      runId,
      itemId: itemId || undefined,
      itemStatus: itemStatus || undefined,
      runStatus: 'paused',
      pauseReason: reason,
      pauseDetail: fullDetail,
      nextAllowedAt: null,
      extensionVersion: getExtensionVersion(),
    }).catch(() => {});
    return { paused: true, reason, detail: fullDetail };
  }

  async function ensureDedicatedTab(existingTabId, initialUrl = REBUILD_HOME_URL) {
    if (typeof existingTabId === 'number') {
      try {
        const existing = await tabsApi.get(existingTabId);
        if (existing && typeof existing.id === 'number') {
          return { tabId: existing.id, created: false };
        }
      } catch {
        // Tab no longer exists
      }
    }
    const created = await tabsApi.create({ url: initialUrl, active: false });
    if (typeof created?.id !== 'number') {
      throw new Error('Could not create dedicated background X tab.');
    }
    await waitForTabComplete(created.id, 12_000);
    await waitFn(700);
    await ensureObserverInjected(created.id);
    return { tabId: created.id, created: true };
  }

  async function navigateTab(tabId, url) {
    await tabsApi.update(tabId, { url });
    await waitForTabComplete(tabId, 12_000);
    await waitFn(750);
    await ensureObserverInjected(tabId);
  }

  async function handleDedicatedTabRemoved(closedTabId) {
    const cp = await loadCheckpoint();
    if (!cp || !cp.runId || cp.dedicatedTabId !== closedTabId) {
      return { handled: false };
    }
    if (cp.activePhase === 'idle') {
      await saveCheckpoint({ ...cp, dedicatedTabId: null });
      return { handled: false };
    }
    await saveCheckpoint({ ...cp, dedicatedTabId: null, activePhase: 'idle', nextAllowedAt: null });
    await pauseWithReason(cp.runId, 'tab_closed', 'Reopen via Resume to continue safely.');
    return { handled: true };
  }

  async function readSignedInAccountFromTab(tabId) {
    await ensureObserverInjected(tabId);
    const resp = await sendTabMessage(tabId, { type: 'XAL_REBUILD_READ_ACCOUNT' });
    return resp || { handle: null, safetyIssue: null };
  }

  async function checkAccountAndReport() {
    let tabId = null;
    try {
      const cp = await loadCheckpoint();
      if (typeof cp?.dedicatedTabId === 'number') {
        try {
          const existing = await tabsApi.get(cp.dedicatedTabId);
          if (typeof existing?.id === 'number') tabId = existing.id;
        } catch {
          tabId = null;
        }
      }
      if (tabId === null && tabsApi.query) {
        const openTabs = await tabsApi.query({ url: ['https://x.com/*', 'https://twitter.com/*'] }).catch(() => []);
        if (openTabs?.[0]?.id !== undefined) {
          tabId = openTabs[0].id;
        }
      }
      if (tabId === null) {
        const created = await ensureDedicatedTab(null, REBUILD_HOME_URL);
        tabId = created.tabId;
        await saveCheckpoint({
          ...(cp || {}),
          dedicatedTabId: tabId,
          activePhase: cp?.activePhase || 'idle',
        });
      }
      const res = await readSignedInAccountFromTab(tabId);
      if (res?.safetyIssue) {
        await postAccount({
          handle: res.handle || null,
          error: formatSafetyPauseLabel(res.safetyIssue),
          extensionVersion: getExtensionVersion(),
        });
        return { ok: false, error: res.safetyIssue };
      }
      await postAccount({
        handle: res?.handle || null,
        error: res?.handle ? null : 'No signed-in X account detected. Sign in to X in this browser and check again.',
        extensionVersion: getExtensionVersion(),
      });
      return { ok: Boolean(res?.handle), handle: res?.handle || null };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to detect signed-in X account.';
      await postAccount({
        handle: null,
        error: msg,
        extensionVersion: getExtensionVersion(),
      }).catch(() => {});
      return { ok: false, error: msg };
    }
  }

  async function sleepInterruptible(runId, targetMs, initialIgnore) {
    let remaining = targetMs - nowFn();
    while (remaining > 0) {
      const step = Math.min(remaining, COOLDOWN_POLL_STEP_MS);
      await waitFn(step);
      const latest = await fetchNext().catch(() => null);
      if (!latest?.run || latest.run.id !== runId) {
        return { cancelled: true };
      }
      if (latest.run.status === 'paused' || latest.run.status === 'cancelled' || latest.run.status === 'completed') {
        return { cancelled: true, run: latest.run };
      }
      if (!initialIgnore && latest.run.ignoreRateLimitGuardrails) {
        // User turned ignore-guardrails ON mid-cooldown -> wake immediately!
        return { wokeEarly: true, run: latest.run };
      }
      remaining = targetMs - nowFn();
    }
    return { finished: true };
  }

  async function runRebuildCycle() {
    if (inFlight) {
      return { ok: false, reason: 'in_flight' };
    }
    inFlight = true;
    try {
      let cp = await loadCheckpoint();
      let actionsSinceBreak = Number(cp?.actionsSinceBreak || 0);
      let verifiedAccountThisCycle = false;

      while (true) {
        const nextResp = await fetchNext();
        if (nextResp?.accountCheckRequested) {
          await checkAccountAndReport();
        }
        const run = nextResp?.run;
        const item = nextResp?.item;
        if (!run || (run.status !== 'running' && run.status !== 'cooling_down')) {
          if (cp && cp.activePhase !== 'idle') {
            await saveCheckpoint({ ...cp, activePhase: 'idle', nextAllowedAt: null });
          }
          return { ok: true, status: run?.status || 'idle' };
        }
        if (!item) {
          await postCheckpoint({
            runId: run.id,
            runStatus: 'completed',
            nextAllowedAt: null,
            extensionVersion: getExtensionVersion(),
          }).catch(() => {});
          await saveCheckpoint({ ...(cp || {}), runId: run.id, activePhase: 'idle', nextAllowedAt: null });
          return { ok: true, status: 'completed' };
        }

        const destHandle = normalizeHandle(run.destinationHandle);
        const ignoreGuardrails = Boolean(run.ignoreRateLimitGuardrails);
        const preset = run.pacingPreset || 'standard';

        // If the dedicated tab was closed while we were in an active phase, pause instead of reopening blindly.
        let tabId = null;
        if (typeof cp?.dedicatedTabId === 'number' && cp.runId === run.id && cp.activePhase !== 'idle') {
          try {
            const existing = await tabsApi.get(cp.dedicatedTabId);
            if (typeof existing?.id === 'number') {
              tabId = existing.id;
            }
          } catch {
            return await pauseWithReason(run.id, 'tab_closed', 'Click Resume to reopen the tab and verify the interrupted item.');
          }
        }

        if (tabId === null) {
          const ensured = await ensureDedicatedTab(cp?.dedicatedTabId, item.targetUrl);
          tabId = ensured.tabId;
          cp = {
            runId: run.id,
            destinationHandle: destHandle,
            dedicatedTabId: tabId,
            activeItemId: item.id,
            activePhase: 'verifying_account',
            ignoreRateLimitGuardrails: ignoreGuardrails,
            nextAllowedAt: null,
            actionsSinceBreak,
          };
          await saveCheckpoint(cp);
        }

        // Enforce rolling 15m / 1h / 24h budget caps unless ignoreRateLimitGuardrails is ON
        if (!ignoreGuardrails) {
          const timestamps = nextResp?.verifiedTimestamps?.[item.actionType] || [];
          const block = computeBudgetUnlockAtMs(item.actionType, timestamps, preset, nowFn());
          if (block) {
            const nextIso = new Date(block.unlockAtMs).toISOString();
            await postCheckpoint({
              runId: run.id,
              runStatus: 'cooling_down',
              pauseReason: null,
              pauseDetail: `Waiting for rolling ${block.window} ${item.actionType} cap to reset.`,
              nextAllowedAt: nextIso,
              extensionVersion: getExtensionVersion(),
            });
            cp = { ...cp, activePhase: 'cooling_down', nextAllowedAt: nextIso, ignoreRateLimitGuardrails: false };
            await saveCheckpoint(cp);
            const waitRes = await sleepInterruptible(run.id, block.unlockAtMs, false);
            if (waitRes.cancelled) {
              return { ok: true, status: waitRes.run?.status || 'paused' };
            }
            continue;
          }
        }

        // Navigate dedicated background tab to target URL
        const itemStartedAt = nowFn();
        cp = {
          runId: run.id,
          destinationHandle: destHandle,
          dedicatedTabId: tabId,
          activeItemId: item.id,
          activePhase: 'navigating',
          ignoreRateLimitGuardrails: ignoreGuardrails,
          nextAllowedAt: null,
          actionsSinceBreak,
        };
        await saveCheckpoint(cp);

        try {
          await navigateTab(tabId, item.targetUrl);
        } catch (navErr) {
          // If the tab vanished during navigation, pause safely
          try {
            await tabsApi.get(tabId);
          } catch {
            return await pauseWithReason(run.id, 'tab_closed', 'Tab closed during navigation.');
          }
          const nextAttempt = Number(item.attemptCount || 0) + 1;
          if (nextAttempt >= getMaxAttempts(preset)) {
            return await pauseWithReason(
              run.id,
              'max_retries',
              navErr instanceof Error ? navErr.message : 'Navigation failed repeatedly.',
              item.id,
              'failed'
            );
          }
          const backoffMs = getRetryBackoffMs(nextAttempt, preset);
          await postCheckpoint({
            runId: run.id,
            itemId: item.id,
            itemStatus: 'pending',
            attemptIncrement: 1,
            lastError: navErr instanceof Error ? navErr.message : 'Navigation error',
            runStatus: 'cooling_down',
            pauseDetail: `Retrying after transient load failure (${Math.round(backoffMs / 1000)}s backoff).`,
            nextAllowedAt: new Date(nowFn() + backoffMs).toISOString(),
            extensionVersion: getExtensionVersion(),
          });
          await sleepInterruptible(run.id, nowFn() + backoffMs, false);
          continue;
        }

        // Read-first verification when resuming an interrupted 'attempting' item (never blindly double-click!)
        const isInterruptedRecovery = item.status === 'attempting';
        const readResp = await sendTabMessage(tabId, {
          type: 'XAL_REBUILD_INSPECT_AND_APPLY',
          actionType: item.actionType,
          postId: item.postId || null,
          targetHandle: item.targetHandle || null,
          expectedAccount: destHandle,
          verifyOnly: true,
        });

        if (!readResp) {
          const nextAttempt = Number(item.attemptCount || 0) + 1;
          if (nextAttempt >= getMaxAttempts(preset)) {
            return await pauseWithReason(
              run.id,
              'max_retries',
              'Content script did not respond on dedicated X tab.',
              item.id,
              'failed'
            );
          }
          const backoffMs = getRetryBackoffMs(nextAttempt, preset);
          await postCheckpoint({
            runId: run.id,
            itemId: item.id,
            itemStatus: isInterruptedRecovery ? 'attempting' : 'pending',
            attemptIncrement: 1,
            lastError: 'Content script unresponsive',
            runStatus: 'cooling_down',
            nextAllowedAt: new Date(nowFn() + backoffMs).toISOString(),
            extensionVersion: getExtensionVersion(),
          });
          await sleepInterruptible(run.id, nowFn() + backoffMs, false);
          continue;
        }

        // Hard safety checks (ALWAYS enforced even when ignoreRateLimitGuardrails is ON)
        if (readResp.safetyIssue) {
          return await pauseWithReason(
            run.id,
            readResp.safetyIssue,
            readResp.detail || '',
            item.id,
            isInterruptedRecovery ? 'attempting' : 'pending'
          );
        }

        const detectedHandle = normalizeHandle(readResp.accountHandle);
        if (!detectedHandle) {
          return await pauseWithReason(
            run.id,
            'logged_out',
            'Please sign in to X before resuming.',
            item.id,
            isInterruptedRecovery ? 'attempting' : 'pending'
          );
        }
        if (detectedHandle !== destHandle) {
          return await pauseWithReason(
            run.id,
            'account_mismatch',
            `Expected @${destHandle}, found @${detectedHandle}.`,
            item.id,
            isInterruptedRecovery ? 'attempting' : 'pending'
          );
        }
        verifiedAccountThisCycle = true;

        if (readResp.outcome === 'unavailable') {
          await postCheckpoint({
            runId: run.id,
            itemId: item.id,
            itemStatus: 'unavailable',
            attemptIncrement: 1,
            durationMs: nowFn() - itemStartedAt,
            lastError: readResp.detail || 'Profile or post unavailable.',
            runStatus: 'running',
            nextAllowedAt: null,
            extensionVersion: getExtensionVersion(),
          });
          continue;
        }

        if (readResp.outcome === 'already_applied') {
          await postCheckpoint({
            runId: run.id,
            itemId: item.id,
            itemStatus: 'already_applied',
            durationMs: nowFn() - itemStartedAt,
            lastError: null,
            verifiedAt: new Date(nowFn()).toISOString(),
            runStatus: 'running',
            nextAllowedAt: null,
            extensionVersion: getExtensionVersion(),
          });
          continue;
        }

        // Re-check latest run control state right before clicking in case user paused/cancelled during page load
        const preClickCheck = await fetchNext().catch(() => null);
        if (
          !preClickCheck?.run ||
          preClickCheck.run.id !== run.id ||
          (preClickCheck.run.status !== 'running' && preClickCheck.run.status !== 'cooling_down')
        ) {
          await saveCheckpoint({ ...cp, activePhase: 'idle', nextAllowedAt: null });
          return { ok: true, status: preClickCheck?.run?.status || 'paused' };
        }

        // Persist 'attempting' BEFORE clicking so a crash/restart forces read-first recovery
        cp = { ...cp, activePhase: 'clicking' };
        await saveCheckpoint(cp);
        await postCheckpoint({
          runId: run.id,
          itemId: item.id,
          itemStatus: 'attempting',
          attemptIncrement: 1,
          runStatus: 'running',
          nextAllowedAt: null,
          extensionVersion: getExtensionVersion(),
        });

        const applyResp = await sendTabMessage(tabId, {
          type: 'XAL_REBUILD_INSPECT_AND_APPLY',
          actionType: item.actionType,
          postId: item.postId || null,
          targetHandle: item.targetHandle || null,
          expectedAccount: destHandle,
          verifyOnly: false,
        });

        if (!applyResp) {
          return await pauseWithReason(
            run.id,
            'max_retries',
            'Lost connection to X tab after clicking — resume will inspect live state before retrying.',
            item.id,
            'attempting'
          );
        }

        if (applyResp.safetyIssue) {
          return await pauseWithReason(
            run.id,
            applyResp.safetyIssue,
            applyResp.detail || '',
            item.id,
            'attempting'
          );
        }

        if (applyResp.outcome === 'completed' || applyResp.outcome === 'already_applied') {
          actionsSinceBreak += 1;
          const elapsedMs = nowFn() - itemStartedAt;
          const latestIgnore = Boolean(preClickCheck.run.ignoreRateLimitGuardrails);
          const { delayMs, tookBreak } = computePostActionDelayMs({
            actionType: item.actionType,
            preset: preClickCheck.run.pacingPreset || preset,
            ignoreRateLimitGuardrails: latestIgnore,
            actionsSinceBreak,
            rng,
          });
          if (tookBreak) actionsSinceBreak = 0;

          const nextIso = new Date(nowFn() + delayMs).toISOString();
          await postCheckpoint({
            runId: run.id,
            itemId: item.id,
            itemStatus: applyResp.outcome,
            durationMs: elapsedMs,
            lastError: null,
            verifiedAt: new Date(nowFn()).toISOString(),
            runStatus: latestIgnore ? 'running' : 'cooling_down',
            pauseDetail: tookBreak ? 'Periodic pacing rest break.' : null,
            nextAllowedAt: latestIgnore ? null : nextIso,
            extensionVersion: getExtensionVersion(),
          });

          cp = {
            ...cp,
            activePhase: 'cooling_down',
            nextAllowedAt: latestIgnore ? null : nextIso,
            actionsSinceBreak,
            ignoreRateLimitGuardrails: latestIgnore,
          };
          await saveCheckpoint(cp);

          const waitRes = await sleepInterruptible(run.id, nowFn() + delayMs, latestIgnore);
          if (waitRes.cancelled) {
            return { ok: true, status: waitRes.run?.status || 'paused' };
          }
          continue;
        }

        if (applyResp.outcome === 'unavailable') {
          await postCheckpoint({
            runId: run.id,
            itemId: item.id,
            itemStatus: 'unavailable',
            durationMs: nowFn() - itemStartedAt,
            lastError: applyResp.detail || 'Target unavailable.',
            runStatus: 'running',
            nextAllowedAt: null,
            extensionVersion: getExtensionVersion(),
          });
          continue;
        }

        // Unverified flip or transient error -> exponential backoff, then pause
        const totalAttempts = Number(item.attemptCount || 0) + 1;
        if (totalAttempts >= getMaxAttempts(preset)) {
          return await pauseWithReason(
            run.id,
            'max_retries',
            applyResp.detail || 'Action could not be verified after clicking.',
            item.id,
            'attempting'
          );
        }
        const backoffMs = getRetryBackoffMs(totalAttempts, preset);
        const backoffIso = new Date(nowFn() + backoffMs).toISOString();
        await postCheckpoint({
          runId: run.id,
          itemId: item.id,
          itemStatus: 'attempting',
          lastError: applyResp.detail || 'Action state flip could not be verified.',
          runStatus: 'cooling_down',
          pauseDetail: `Backing off ${Math.round(backoffMs / 1000)}s after unverified click.`,
          nextAllowedAt: backoffIso,
          extensionVersion: getExtensionVersion(),
        });
        await sleepInterruptible(run.id, nowFn() + backoffMs, false);
      }
    } finally {
      inFlight = false;
    }
  }

  return {
    runRebuildCycle,
    checkAccountAndReport,
    handleDedicatedTabRemoved,
    isRunning: () => inFlight,
  };
}
