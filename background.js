// ChronoTab background service worker (MV3)
// Tracks tab lifecycle and activity intervals, persists to chrome.storage.local.

const STORAGE_KEY = 'chronotab_state';
const MAX_HISTORY = 500; // cap history to avoid unbounded growth
const HEARTBEAT_ALARM = 'chronotab-heartbeat';
const SUSPEND_GAP_MS = 3 * 60 * 1000; // if no heartbeat for >3 min, don't count the gap as active/unused

function nowISO() {
  return new Date().toISOString();
}

function nowMs() {
  return Date.now();
}

function uid() {
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function domainFromUrl(url = '') {
  try {
    const u = new URL(url);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.hostname;
    return u.protocol.replace(':', '');
  } catch {
    return 'unknown';
  }
}

function defaultState() {
  return {
    sessions: {},       // sessionId -> session
    tabToSession: {},   // tabId (string) -> sessionId
    history: [],        // closed sessions
    activeTabId: null,
    activeWindowId: null,
    focused: true,
    idleState: 'active', // 'active' | 'idle' | 'locked'
    lastSeenAt: null,    // global last-seen timestamp (ISO)
    lastActiveSignalAt: null, // last time a visible active tab signaled activity
    lastActiveSignalTabId: null
  };
}

let state = defaultState();
let saveTimer = null;
let saving = false;
let pendingSave = false;
let initialized = false;
let initPromise = null;
let browserRestartDetected = false;

async function loadState() {
  const res = await chrome.storage.local.get(STORAGE_KEY);
  if (res && res[STORAGE_KEY]) {
    state = { ...defaultState(), ...res[STORAGE_KEY] };
  } else {
    state = defaultState();
  }
}

function scheduleSave() {
  if (saveTimer) return;
  saveTimer = setTimeout(async () => {
    saveTimer = null;
    if (saving) { pendingSave = true; return; }
    saving = true;
    try {
      await chrome.storage.local.set({ [STORAGE_KEY]: state });
    } finally {
      saving = false;
      if (pendingSave) { pendingSave = false; scheduleSave(); }
    }
  }, 250);
}

async function saveNow() {
  if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
  saving = true;
  try {
    await chrome.storage.local.set({ [STORAGE_KEY]: state });
  } finally {
    saving = false;
    pendingSave = false;
  }
}

function getSessionByTabId(tabId) {
  const sid = state.tabToSession[String(tabId)];
  if (!sid) return null;
  return state.sessions[sid] || null;
}

function normalizeSessionTiming(session, at) {
  if (!session) return;
  // Ensure openedAt is valid and not in the future
  const nowT = new Date(at).getTime();
  const openedT = new Date(session.openedAt).getTime();
  if (!Number.isFinite(openedT) || openedT > nowT) {
    session.openedAt = at;
  }
  // Drop broken intervals and clamp times
  const fixed = [];
  for (const itv of (session.intervals || [])) {
    if (!itv || !itv.startAt) continue;
    const s = new Date(itv.startAt).getTime();
    if (!Number.isFinite(s)) continue;
    const start = Math.max(new Date(session.openedAt).getTime(), Math.min(s, nowT));
    let end = null;
    if (itv.endAt) {
      const e = new Date(itv.endAt).getTime();
      if (Number.isFinite(e)) end = Math.max(start, Math.min(e, nowT));
    }
    // Skip zero-negative intervals that are closed
    if (end != null && end < start) continue;
    // Avoid duplicate open intervals at the end; keep last open one only
    fixed.push({ state: itv.state === 'active' ? 'active' : 'inactive', startAt: new Date(start).toISOString(), endAt: end != null ? new Date(end).toISOString() : null });
  }
  // Merge adjacent intervals of same state
  const merged = [];
  for (const itv of fixed.sort((a,b)=>new Date(a.startAt)-new Date(b.startAt))) {
    const last = merged[merged.length - 1];
    if (last && last.state === itv.state) {
      // if last is open or overlaps/touches
      const lastEnd = last.endAt ? new Date(last.endAt).getTime() : null;
      const curStart = new Date(itv.startAt).getTime();
      if (lastEnd == null) {
        // keep open
        continue;
      }
      if (curStart <= lastEnd + 1000) {
        last.endAt = itv.endAt ? (new Date(itv.endAt) > new Date(last.endAt) ? itv.endAt : last.endAt) : last.endAt;
        continue;
      }
    }
    merged.push(itv);
  }
  session.intervals = merged;
}

function closeOpenInterval(session, endAt) {
  if (!session || !session.intervals || session.intervals.length === 0) return;
  const last = session.intervals[session.intervals.length - 1];
  if (last && !last.endAt) {
    last.endAt = endAt;
    const ms = Math.max(0, new Date(endAt) - new Date(last.startAt));
    if (last.state === 'active') session.activeMs = (session.activeMs || 0) + ms;
    else session.inactiveMs = (session.inactiveMs || 0) + ms;
  }
}

function startInterval(session, kind, startAt) {
  if (!session) return;
  const last = session.intervals[session.intervals.length - 1];
  // Avoid duplicate open interval of same kind
  if (last && !last.endAt && last.state === kind) return;
  if (last && !last.endAt) closeOpenInterval(session, startAt);
  session.intervals.push({ state: kind, startAt, endAt: null });
}

function isTabActiveNow(tabId) {
  // Active = this tab is the currently used tab and the system is not locked.
  // We treat a visible/active tab as active even if OS idle timer fired (passive reading/watching).
  if (state.idleState === 'locked') return false;
  if (state.activeTabId !== tabId) return false;
  if (state.focused) return true;
  // Focus APIs can be flaky; trust a recent visibility/activity signal from the page.
  if (state.lastActiveSignalTabId === tabId && state.lastActiveSignalAt) {
    const age = Date.now() - new Date(state.lastActiveSignalAt).getTime();
    if (age >= 0 && age < 60000) return true;
  }
  return false;
}

function syncSessionActivity(session, tabId, at) {
  if (!session) return;
  const shouldBeActive = isTabActiveNow(tabId);
  startInterval(session, shouldBeActive ? 'active' : 'inactive', at);
  session.lastSeenAt = at;
}

function touchSeen(at) {
  state.lastSeenAt = at;
}

function createSessionForTab(tab, at) {
  const sessionId = uid();
  const url = tab.url || tab.pendingUrl || '';
  const session = {
    sessionId,
    tabId: tab.id,
    windowId: tab.windowId,
    url,
    domain: domainFromUrl(url),
    title: tab.title || '',
    openedAt: at,
    closedAt: null,
    lastSeenAt: at,
    activeMs: 0,
    inactiveMs: 0,
    intervals: []
  };
  state.sessions[sessionId] = session;
  state.tabToSession[String(tab.id)] = sessionId;
  syncSessionActivity(session, tab.id, at);
  return session;
}

function ensureSessionForTab(tab, at) {
  let session = getSessionByTabId(tab.id);
  if (!session) {
    session = createSessionForTab(tab, at);
  } else {
    // Update metadata
    session.windowId = tab.windowId;
    if (tab.url) { session.url = tab.url; session.domain = domainFromUrl(tab.url); }
    if (typeof tab.title === 'string') session.title = tab.title;
    session.lastSeenAt = at;
  }
  return session;
}

function finalizeClosedSession(session, at, reason, estimated) {
  closeOpenInterval(session, at);
  session.closedAt = at;
  session.closeReason = reason || 'closed';
  session.closedEstimated = !!estimated;
  session.lastSeenAt = at;
  state.history.unshift({ ...session });
  if (state.history.length > MAX_HISTORY) state.history.length = MAX_HISTORY;
  delete state.tabToSession[String(session.tabId)];
  delete state.sessions[session.sessionId];
}

function closeSessionForTabId(tabId, at, reason, estimated = false) {
  const session = getSessionByTabId(tabId);
  if (!session) return;
  finalizeClosedSession(session, at, reason, estimated);
}

function markAllInactiveExcept(activeTabId, at) {
  for (const sid of Object.keys(state.sessions)) {
    const s = state.sessions[sid];
    if (!s || s.closedAt) continue;
    if (activeTabId != null && s.tabId === activeTabId && isTabActiveNow(activeTabId)) {
      startInterval(s, 'active', at);
    } else {
      startInterval(s, 'inactive', at);
    }
    s.lastSeenAt = at;
  }
}

async function refreshFocusAndIdle() {
  // Refresh idle state from actual API (don't guess)
  try {
    const idle = await chrome.idle.queryState(60);
    if (idle) state.idleState = idle;
  } catch (_) {}

  let focusedWindowId = null;
  let focused = false;

  // Prefer getAll() because it reliably reports a focused window when one exists.
  try {
    const wins = await chrome.windows.getAll({ populate: false, windowTypes: ["normal"] });
    const focusedWin = wins.find(w => w.focused && !isIgnorableWindowId(w.id));
    if (focusedWin) {
      focused = true;
      focusedWindowId = focusedWin.id;
    }
  } catch (_) {}

  // Fallback to last focused window
  if (!focused) {
    try {
      const win = await chrome.windows.getLastFocused({ populate: false, windowTypes: ["normal"] });
      if (win && !isIgnorableWindowId(win.id) && win.focused) {
        focused = true;
        focusedWindowId = win.id;
      } else if (win && !isIgnorableWindowId(win.id) && focusedWindowId == null) {
        focusedWindowId = win.id;
      }
    } catch (_) {}
  }

  if (focused && focusedWindowId != null) {
    state.focused = true;
    state.activeWindowId = focusedWindowId;
    try {
      const [activeTab] = await chrome.tabs.query({ active: true, windowId: focusedWindowId });
      if (activeTab && activeTab.id != null) {
        state.activeTabId = activeTab.id;
      }
    } catch (_) {}
  } else {
    // Window focus can be unreliable on some platforms. Keep recent activity signal if fresh.
    const recentSignalMs = state.lastActiveSignalAt ? (Date.now() - new Date(state.lastActiveSignalAt).getTime()) : Infinity;
    const hasFreshSignal = recentSignalMs >= 0 && recentSignalMs < 45000 && state.lastActiveSignalTabId != null;
    if (hasFreshSignal) {
      try {
        const tab = await chrome.tabs.get(state.lastActiveSignalTabId);
        if (tab && tab.active && tab.id != null) {
          state.focused = true;
          state.activeWindowId = tab.windowId;
          state.activeTabId = tab.id;
          // don't override idleState here
          return;
        }
      } catch (_) {}
    }

    // No clearly focused normal window. Treat as not focused.
    state.focused = false;
    if (focusedWindowId != null) {
      state.activeWindowId = focusedWindowId;
      try {
        const [activeTab] = await chrome.tabs.query({ active: true, windowId: focusedWindowId });
        if (activeTab && activeTab.id != null) {
          state.activeTabId = activeTab.id;
        }
      } catch (_) {}
    } else {
      // keep last known activeTabId; do not clear aggressively
    }
  }

  // Final fallback: if somehow focused but activeTabId missing, use lastFocusedWindow query.
  if (state.focused && state.activeTabId == null) {
    try {
      const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
      if (activeTab && activeTab.id != null) {
        state.activeTabId = activeTab.id;
        state.activeWindowId = activeTab.windowId;
      }
    } catch (_) {}
  }
}

async function reconcile(reason = 'reconcile') {
  const at = nowISO();
  const lastSeen = state.lastSeenAt;
  const restartGap = browserRestartDetected;
  const suspendGap = !!state.suspendGapDetected;
  state.suspendGapDetected = false;

  let tabs = [];
  try {
    tabs = await chrome.tabs.query({});
  } catch (e) {
    tabs = [];
  }

  await refreshFocusAndIdle();
  const seenTabIds = new Set();

  // Detect service-worker suspension gap (missed heartbeats) on wake/reconcile.
  let gapDetected = !!suspendGap;
  if (!gapDetected && !restartGap && lastSeen) {
    const gapMs = Math.max(0, new Date(at).getTime() - new Date(lastSeen).getTime());
    if (gapMs > SUSPEND_GAP_MS) {
      gapDetected = true;
      for (const s of Object.values(state.sessions)) {
        const last = (s.intervals || [])[s.intervals.length - 1];
        if (last && !last.endAt) {
          last.endAt = lastSeen;
          const ms = Math.max(0, new Date(lastSeen) - new Date(last.startAt));
          if (last.state === 'active') s.activeMs = (s.activeMs || 0) + ms;
          else s.inactiveMs = (s.inactiveMs || 0) + ms;
        }
        s.lastSeenAt = lastSeen;
      }
    }
  }

  for (const tab of tabs) {
    if (tab.id == null) continue;
    seenTabIds.add(String(tab.id));
    const existing = getSessionByTabId(tab.id);
    if (!existing) {
      // If a long gap happened, we cannot know when this tab was opened; mark as first observed.
      const session = createSessionForTab(tab, at);
      if (gapDetected) {
        session.openObservedAt = at;
        session.openedEstimated = true;
      }
    } else {
      // Update metadata
      existing.url = tab.url || existing.url;
      existing.domain = domainFromUrl(existing.url);
      existing.title = tab.title || existing.title;
      existing.windowId = tab.windowId;
      existing.lastSeenAt = at;
      // If there is no open interval (e.g. after restart/gap), start one from now
      const last = existing.intervals[existing.intervals.length - 1];
      if (!last || last.endAt) {
        startInterval(existing, isTabActiveNow(tab.id) ? 'active' : 'inactive', at);
      }
    }
  }

  // Close sessions for tabs that no longer exist
  for (const tabIdStr of Object.keys(state.tabToSession)) {
    if (!seenTabIds.has(tabIdStr)) {
      const session = getSessionByTabId(Number(tabIdStr));
      if (session) {
        // If this is a browser restart or a long suspension gap, the tab may have closed
        // while we were not observing. Use lastSeenAt to avoid counting the gap as usage.
        let endAt = at;
        let estimated = false;
        let closeReason = 'closed';
        if (restartGap && lastSeen) {
          endAt = lastSeen;
          estimated = true;
          closeReason = 'unknown (browser closed/restart)';
        } else if (gapDetected && lastSeen) {
          endAt = lastSeen;
          estimated = true;
          closeReason = 'unknown (closed during suspension)';
        } else if (reason === 'startup' && lastSeen) {
          estimated = true;
          closeReason = 'unknown (browser closed/restart)';
          endAt = lastSeen;
        } else {
          // Normal case: tab disappeared recently (closed). Use now.
          closeReason = 'closed';
          estimated = false;
          endAt = at;
        }
        finalizeClosedSession(session, endAt, closeReason, estimated);
      } else {
        delete state.tabToSession[tabIdStr];
      }
    }
  }

  // Re-resolve focus state once more to reduce race conditions around wake/focus events.
  await refreshFocusAndIdle();
  // Normalize activity states for all current sessions (from now, not lastSeen)
  markAllInactiveExcept(state.activeTabId, at);
  touchSeen(at);
  await saveNow();
  browserRestartDetected = false; // only apply once
}

async function handleTabCreated(tab) {
  const at = nowISO();
  touchSeen(at);
  const session = ensureSessionForTab(tab, at);
  if (tab && tab.active) {
    state.activeTabId = tab.id;
    state.activeWindowId = tab.windowId;
    state.focused = true;
    if (state.idleState !== 'locked') state.idleState = 'active';
    markAllInactiveExcept(tab.id, at);
  } else {
    syncSessionActivity(session, tab.id, at);
  }
  scheduleSave();
}

async function handleTabActivated(activeInfo) {
  const at = nowISO();
  touchSeen(at);
  state.activeTabId = activeInfo.tabId;
  state.activeWindowId = activeInfo.windowId;
  // Ensure session exists
  try {
    const tab = await chrome.tabs.get(activeInfo.tabId);
    ensureSessionForTab(tab, at);
  } catch (_) {}
  markAllInactiveExcept(activeInfo.tabId, at);
  scheduleSave();
}

async function handleTabUpdated(tabId, changeInfo, tab) {
  const at = nowISO();
  touchSeen(at);
  const session = ensureSessionForTab(tab, at);
  let changed = false;
  if (changeInfo.url) {
    session.url = changeInfo.url;
    session.domain = domainFromUrl(changeInfo.url);
    changed = true;
  }
  if (typeof changeInfo.title === 'string') {
    session.title = changeInfo.title;
    changed = true;
  }
  if (tab && tab.active) {
    state.activeTabId = tab.id;
    state.activeWindowId = tab.windowId;
    state.focused = true;
    if (state.idleState !== 'locked') state.idleState = 'active';
    markAllInactiveExcept(tab.id, at);
  } else if (changeInfo.status === 'complete' || changed) {
    // Make sure activity state is correct (handles cases where events were missed)
    syncSessionActivity(session, tabId, at);
  }
  session.lastSeenAt = at;
  scheduleSave();
}

async function handleTabRemoved(tabId) {
  const at = nowISO();
  touchSeen(at);
  closeSessionForTabId(tabId, at, 'closed', false);
  if (state.activeTabId === tabId) {
    state.activeTabId = null;
    // Try to find the new active tab in the focused window
    try {
      if (state.focused && state.activeWindowId != null) {
        const [activeTab] = await chrome.tabs.query({ active: true, windowId: state.activeWindowId });
        if (activeTab && activeTab.id != null) {
          state.activeTabId = activeTab.id;
          ensureSessionForTab(activeTab, at);
        }
      }
    } catch (_) {}
    markAllInactiveExcept(state.activeTabId, at);
  }
  scheduleSave();
}

function isIgnorableWindowId(windowId) {
  return windowId == null || windowId === chrome.windows.WINDOW_ID_NONE || windowId < 0;
}

async function handleWindowFocusChanged(windowId) {
  const at = nowISO();
  touchSeen(at);
  if (isIgnorableWindowId(windowId)) {
    // Ignore transient focus loss (e.g. DevTools, task switch noise) and re-check real state.
    try {
      const win = await chrome.windows.getLastFocused({ populate: false });
      if (win && win.focused && !isIgnorableWindowId(win.id)) {
        state.focused = true;
        state.activeWindowId = win.id;
        const [activeTab] = await chrome.tabs.query({ active: true, windowId: win.id });
        if (activeTab && activeTab.id != null) {
          state.activeTabId = activeTab.id;
          ensureSessionForTab(activeTab, at);
        } else {
          // No reliable active tab; keep current activeTabId but don't force active wrongly.
        }
      } else {
        state.focused = false;
        state.activeTabId = null;
      }
    } catch (_) {
      state.focused = false;
      state.activeTabId = null;
    }
    try {
      const idle = await chrome.idle.queryState(60);
      if (idle) state.idleState = idle;
    } catch (_) {}
    markAllInactiveExcept(state.activeTabId, at);
    scheduleSave();
    return;
  }

  state.focused = true;
  state.activeWindowId = windowId;
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, windowId });
    if (activeTab && activeTab.id != null) {
      state.activeTabId = activeTab.id;
      ensureSessionForTab(activeTab, at);
    } else {
      // Don't guess; reconcile later via heartbeat/snapshot.
    }
  } catch (_) {}
  // Also refresh idle state when focus changes
  try {
    const idle = await chrome.idle.queryState(60);
    if (idle) state.idleState = idle;
  } catch (_) {}
  markAllInactiveExcept(state.activeTabId, at);
  scheduleSave();
}

async function handleIdleStateChanged(newState) {
  const at = nowISO();
  touchSeen(at);
  const prev = state.idleState;
  state.idleState = newState; // 'active' | 'idle' | 'locked'

  // When coming back from idle, re-confirm focused active tab
  if (newState === 'active') {
    try {
      const win = await chrome.windows.getLastFocused({ populate: false });
      if (win) {
        state.focused = !!win.focused;
        state.activeWindowId = win.id;
        if (win.focused) {
          const [activeTab] = await chrome.tabs.query({ active: true, windowId: win.id });
          if (activeTab && activeTab.id != null) state.activeTabId = activeTab.id;
        } else {
          state.activeTabId = null;
        }
      }
    } catch (_) {}
  } else {
    // idle/locked means no active usage
    // keep activeTabId as-is but isTabActiveNow() will return false
  }

  // If the idle API is flaky and reports active but there is no focused window,
  // force a refresh to avoid counting phantom active time.
  if (newState === 'active') {
    await refreshFocusAndIdle();
  }

  markAllInactiveExcept(state.activeTabId, at);
  scheduleSave();
}

function computeDurations(session, at = nowISO()) {
  let activeMs = 0;
  let inactiveMs = 0;
  const intervals = Array.isArray(session.intervals) ? session.intervals : [];
  for (const itv of intervals) {
    const start = new Date(itv.startAt).getTime();
    const end = new Date(itv.endAt || at).getTime();
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    const ms = Math.max(0, end - start);
    if (itv.state === 'active') activeMs += ms;
    else inactiveMs += ms;
  }
  // Fallback to accumulated if intervals missing
  if (intervals.length === 0) {
    activeMs = session.activeMs || 0;
    inactiveMs = session.inactiveMs || 0;
  }
  const openedAt = new Date(session.openedAt).getTime();
  const endAt = new Date(session.closedAt || at).getTime();
  const openMs = Math.max(0, endAt - (Number.isFinite(openedAt) ? openedAt : endAt));

  // Sanity clamps (do not derive one from the other; that hides real tracking errors).
  if (activeMs < 0) activeMs = 0;
  if (inactiveMs < 0) inactiveMs = 0;
  if (activeMs > openMs) activeMs = openMs;
  if (inactiveMs > openMs) inactiveMs = openMs;
  const sum = activeMs + inactiveMs;
  if (sum > openMs && sum > 0) {
    // Prefer preserving active, trim inactive first.
    const overflow = sum - openMs;
    const trimInactive = Math.min(inactiveMs, overflow);
    inactiveMs -= trimInactive;
    const remainingOverflow = overflow - trimInactive;
    if (remainingOverflow > 0) activeMs = Math.max(0, activeMs - remainingOverflow);
  }
  return { openMs, activeMs, inactiveMs };
}

function publicSession(session, at = nowISO()) {
  const d = computeDurations(session, at);
  return {
    sessionId: session.sessionId,
    tabId: session.tabId,
    windowId: session.windowId,
    url: session.url,
    domain: session.domain,
    title: session.title,
    openedAt: session.openedAt,
    closedAt: session.closedAt || null,
    lastSeenAt: session.lastSeenAt,
    closeReason: session.closeReason || null,
    closedEstimated: !!session.closedEstimated,
    openedEstimated: !!session.openedEstimated,
    ...d,
    intervals: (session.intervals || []).map(i => ({ state: i.state, startAt: i.startAt, endAt: i.endAt || null }))
  };
}

async function getSnapshotForTab(tabId) {
  const at = nowISO();
  // Make sure we have latest metadata for this tab
  let tab = null;
  try { tab = await chrome.tabs.get(tabId); } catch (_) {}
  if (tab) ensureSessionForTab(tab, at);

  // If this tab is the currently active tab in a focused window, trust that.
  // This fixes cases where focus events were missed or reported inconsistently.
  if (tab && tab.active && tab.windowId != null) {
    try {
      const win = await chrome.windows.get(tab.windowId);
      if (win && win.focused) {
        state.focused = true;
        state.activeWindowId = tab.windowId;
        state.activeTabId = tab.id;
      }
    } catch (_) {}
  }

  const current = getSessionByTabId(tabId);
  // Ensure current tab\'s interval reflects latest focus/idle state
  if (current && tab) {
    normalizeSessionTiming(current, at);
    syncSessionActivity(current, tab.id, at);
  } else if (current) {
    normalizeSessionTiming(current, at);
    syncSessionActivity(current, tabId, at);
  }

  const sessions = Object.values(state.sessions)
    .sort((a, b) => new Date(b.openedAt) - new Date(a.openedAt))
    .map(s => publicSession(s, at));
  const history = (state.history || []).slice(0, 100).map(s => publicSession(s, at));

  // Aggregate by domain (open + history)
  const aggMap = new Map();
  for (const s of [...sessions, ...history]) {
    const key = s.domain || 'unknown';
    const prev = aggMap.get(key) || { domain: key, openMs: 0, activeMs: 0, inactiveMs: 0, sessions: 0 };
    prev.openMs += s.openMs;
    prev.activeMs += s.activeMs;
    prev.inactiveMs += s.inactiveMs;
    prev.sessions += 1;
    aggMap.set(key, prev);
  }
  const aggregates = Array.from(aggMap.values()).sort((a, b) => b.activeMs - a.activeMs).slice(0, 20);

  return {
    now: at,
    current: current ? publicSession(current, at) : null,
    sessions,
    history,
    aggregates,
    meta: { focused: state.focused, idleState: state.idleState }
  };
}

async function markBrowserSessionAlive() {
  try {
    await chrome.storage.session.set({ chronotab_epoch: true, chronotab_startedAt: Date.now() });
  } catch (_) {
    // storage.session may not be available in some contexts; ignore
  }
}

async function detectBrowserRestart() {
  try {
    const r = await chrome.storage.session.get(['chronotab_epoch']);
    return !r || !r.chronotab_epoch;
  } catch (_) {
    return false;
  }
}

async function ensureInit() {
  if (initialized) return;
  if (initPromise) return initPromise;
  initPromise = (async () => {
    await loadState();
    browserRestartDetected = await detectBrowserRestart();
    await markBrowserSessionAlive();
    // Close dangling open intervals if the worker was suspended for a long time.
    // This prevents counting the whole suspension gap as active/unused.
    if (!browserRestartDetected && state.lastSeenAt) {
      const at = nowISO();
      const gapMs = Math.max(0, new Date(at).getTime() - new Date(state.lastSeenAt).getTime());
      if (gapMs > SUSPEND_GAP_MS) {
        for (const s of Object.values(state.sessions)) {
          const last = (s.intervals || [])[s.intervals.length - 1];
          if (last && !last.endAt) {
            last.endAt = state.lastSeenAt;
            const ms = Math.max(0, new Date(state.lastSeenAt) - new Date(last.startAt));
            if (last.state === 'active') s.activeMs = (s.activeMs || 0) + ms;
            else s.inactiveMs = (s.inactiveMs || 0) + ms;
          }
          s.lastSeenAt = state.lastSeenAt;
        }
        // leave lastSeenAt as-is; reconcile() will move it forward and start new intervals
        state.suspendGapDetected = true;
      }
    }
    initialized = true;
  })().finally(() => { initPromise = null; });
  return initPromise;
}

async function initAndReconcile(reason) {
  await ensureInit();
  await reconcile(reason);
}

chrome.runtime.onInstalled.addListener(() => {
  initAndReconcile('installed').catch(console.error);
  chrome.alarms.create(HEARTBEAT_ALARM, { periodInMinutes: 0.5 });
});

chrome.runtime.onStartup.addListener(() => {
  initAndReconcile('startup').catch(console.error);
  chrome.alarms.create(HEARTBEAT_ALARM, { periodInMinutes: 0.5 });
});

function handlePossibleSuspendGap(at) {
  const lastSeen = state.lastSeenAt;
  if (!lastSeen) return false;
  const gapMs = Math.max(0, new Date(at).getTime() - new Date(lastSeen).getTime());
  if (gapMs <= SUSPEND_GAP_MS) return false;
  // Service worker/browser was likely suspended or asleep.
  // Do not count the unobserved gap. Close open intervals at lastSeen; the gap remains unrecorded.
  for (const s of Object.values(state.sessions)) {
    const last = (s.intervals || [])[s.intervals.length - 1];
    if (last && !last.endAt) {
      last.endAt = lastSeen;
      const ms = Math.max(0, new Date(lastSeen) - new Date(last.startAt));
      if (last.state === 'active') s.activeMs = (s.activeMs || 0) + ms;
      else s.inactiveMs = (s.inactiveMs || 0) + ms;
    }
    s.lastSeenAt = lastSeen;
  }
  return true;
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === HEARTBEAT_ALARM) {
    (async () => {
      await ensureInit();
      const at = nowISO();
      const gapDetected = handlePossibleSuspendGap(at);
      touchSeen(at);
      // Refresh focus/idle occasionally to correct drift
      await refreshFocusAndIdle();

      // If we recently got real user activity from a visible tab, trust it over flaky focus APIs.
      // (Content script sends activity signals only on user interaction.)
      try {
        if (state.lastActiveSignalAt && state.lastActiveSignalTabId != null) {
          const age = Date.now() - new Date(state.lastActiveSignalAt).getTime();
          if (age >= 0 && age < 45000) {
            const tab = await chrome.tabs.get(state.lastActiveSignalTabId);
            if (tab && tab.active) {
              state.focused = true;
              state.activeWindowId = tab.windowId;
              state.activeTabId = tab.id;
              state.idleState = 'active';
            }
          }
        }
      } catch (_) {}

      // If a gap was detected, start fresh intervals from "now" (not from lastSeen)
      markAllInactiveExcept(state.activeTabId, at);
      // Also ensure sessions have an open interval (in case we closed them due to gap)
      if (gapDetected) {
        for (const sid of Object.keys(state.sessions)) {
          const s = state.sessions[sid];
          if (!s) continue;
          const last = (s.intervals || [])[s.intervals.length - 1];
          if (!last || last.endAt) {
            startInterval(s, (state.activeTabId === s.tabId && isTabActiveNow(s.tabId)) ? 'active' : 'inactive', at);
          }
        }
      }
      await saveNow();
    })().catch(console.error);
  }
});

// Wrap listeners to ensure state loaded (service worker may wake up)
function wrap(handler) {
  return (...args) => {
    (async () => {
      await ensureInit();
      await handler(...args);
    })().catch((e) => console.error('ChronoTab handler error', e));
  };
}

chrome.tabs.onCreated.addListener(wrap(handleTabCreated));
chrome.tabs.onActivated.addListener(wrap(handleTabActivated));
chrome.tabs.onUpdated.addListener(wrap(handleTabUpdated));
chrome.tabs.onRemoved.addListener(wrap(handleTabRemoved));
chrome.windows.onFocusChanged.addListener(wrap(handleWindowFocusChanged));
chrome.idle.onStateChanged.addListener(wrap(handleIdleStateChanged));
try { chrome.idle.setDetectionInterval(60); } catch (_) {}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    await ensureInit();
    if (!msg || !msg.type) return;
    if (msg.type === 'chronotab:getSnapshot') {
      const tabId = msg.tabId ?? sender?.tab?.id;
      if (tabId == null) {
        sendResponse({ ok: false, error: 'No tabId' });
        return;
      }
      const at = nowISO();
      touchSeen(at);
      // Refresh real focus/idle state before reporting to avoid stale "active"
      await refreshFocusAndIdle();

      // Strongest signal: the page itself reports it is visible and is the active tab.
      // This fixes flaky window.focused behavior (common cause of inverted active/unused).
      const pageVisible = !!(msg && msg.client && msg.client.visible);
      const senderTab = (sender && sender.tab) ? sender.tab : null;
      let resolvedTab = senderTab;
      if (!resolvedTab) {
        try { resolvedTab = await chrome.tabs.get(tabId); } catch (_) { resolvedTab = null; }
      }

      if (pageVisible && resolvedTab && resolvedTab.id === tabId && resolvedTab.active) {
        // Visible + active tab => actively being used (unless system is locked).
        state.focused = true;
        state.activeWindowId = resolvedTab.windowId;
        state.activeTabId = tabId;
        if (state.idleState !== 'locked') state.idleState = 'active';
        state.lastActiveSignalAt = at;
        state.lastActiveSignalTabId = tabId;
      } else if (pageVisible && resolvedTab && resolvedTab.id === tabId && !resolvedTab.active) {
        // Tab is visible in page terms but not active in its window (rare) -> not active.
        if (state.activeTabId === tabId) {
          // let focus resolution decide the real active tab
        }
      } else {
        // Fallback: use chrome tab/window state.
        try {
          const tab = resolvedTab || await chrome.tabs.get(tabId);
          if (tab && tab.active && tab.windowId != null && !isIgnorableWindowId(tab.windowId)) {
            let winFocused = false;
            try {
              const win = await chrome.windows.get(tab.windowId);
              winFocused = !!(win && win.focused);
            } catch (_) {}
            if (winFocused || pageVisible) {
              state.focused = true;
              state.activeWindowId = tab.windowId;
              state.activeTabId = tab.id;
              if (state.idleState !== 'locked') state.idleState = 'active';
              if (pageVisible) {
                state.lastActiveSignalAt = at;
                state.lastActiveSignalTabId = tab.id;
              }
            }
          }
        } catch (_) {}
      }

      // Extra fallback: if we still have no focused active tab, but this page says it's visible
      // and is the active tab, trust it.
      if (pageVisible && resolvedTab && resolvedTab.active && state.activeTabId !== tabId) {
        state.focused = true;
        state.activeWindowId = resolvedTab.windowId;
        state.activeTabId = tabId;
        if (state.idleState !== 'locked') state.idleState = 'active';
        state.lastActiveSignalAt = at;
        state.lastActiveSignalTabId = tabId;
      }

      markAllInactiveExcept(state.activeTabId, at);
      const snapshot = await getSnapshotForTab(tabId);
      // Save the corrected state (but don't block response too long)
      scheduleSave();
      sendResponse({ ok: true, snapshot });
      return;
    }
    if (msg.type === 'chronotab:deleteHistory') {
      state.history = [];
      await saveNow();
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === 'chronotab:deleteAll') {
      state.history = [];
      state.sessions = {};
      state.tabToSession = {};
      await saveNow();
      await reconcile('deleteAll');
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === 'chronotab:ping') {
      sendResponse({ ok: true, now: nowISO() });
      return;
    }
    if (msg.type === 'chronotab:visibility') {
      const tab = sender && sender.tab;
      if (tab && tab.id != null) {
        const at = nowISO();
        touchSeen(at);
        const visible = !!msg.visible;
        const hasFocus = !!msg.hasFocus;
        const activeInWindow = !!tab.active;
        if (visible && activeInWindow) {
          state.focused = true;
          state.activeWindowId = tab.windowId;
          state.activeTabId = tab.id;
          if (state.idleState !== 'locked') state.idleState = 'active';
          state.lastActiveSignalAt = at;
          state.lastActiveSignalTabId = tab.id;
          ensureSessionForTab(tab, at);
          markAllInactiveExcept(tab.id, at);
          scheduleSave();
          sendResponse({ ok: true, state: 'active' });
          return;
        }
        // Only mark inactive when this tab is no longer the visible active tab.
        if (!visible || (state.activeTabId === tab.id && !activeInWindow)) {
          if (state.activeTabId === tab.id) {
            const session = getSessionByTabId(tab.id);
            if (session) startInterval(session, 'inactive', at);
            // Don't guess a new active tab here; snapshot/heartbeat will reconcile.
          }
        }
        scheduleSave();
        sendResponse({ ok: true, state: 'inactive' });
        return;
      }
      sendResponse({ ok: false, error: 'No sender tab' });
      return;
    }
    if (msg.type === 'chronotab:activity') {
      const tab = sender && sender.tab;
      if (tab && tab.id != null) {
        const at = nowISO();
        touchSeen(at);
        // Activity inside a visible tab means it's actively used.
        if (msg.visible !== false) {
          state.focused = true;
          state.activeWindowId = tab.windowId;
          state.activeTabId = tab.id;
          state.idleState = 'active';
          state.lastActiveSignalAt = at;
          state.lastActiveSignalTabId = tab.id;
          ensureSessionForTab(tab, at);
          markAllInactiveExcept(tab.id, at);
          scheduleSave();
        }
        sendResponse({ ok: true });
        return;
      }
      sendResponse({ ok: false, error: 'No sender tab' });
      return;
    }
  })().catch((e) => {
    console.error('ChronoTab message error', e);
    try { sendResponse({ ok: false, error: String(e && e.message || e) }); } catch (_) {}
  });
  return true; // async
});

// Initial load when service worker starts/wakes
(async () => {
  await ensureInit();
  // On service worker wake (not browser restart), do a light reconcile to sync real state.
  // On browser restart, reconcile() will also close stale sessions using lastSeenAt.
  await reconcile(browserRestartDetected ? 'startup' : 'wakeup');
})().catch(console.error);






















