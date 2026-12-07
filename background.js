// ChronoTab background service worker (MV3)
// Tracks tab lifecycle and activity intervals, persists to chrome.storage.local.

const STORAGE_KEY = 'chronotab_state';
const MAX_HISTORY = 500; // cap history to avoid unbounded growth

function nowISO() {
  return new Date().toISOString();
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
    idleState: 'active' // 'active' | 'idle' | 'locked'
  };
}

let state = defaultState();
let saveTimer = null;
let saving = false;
let pendingSave = false;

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
  await chrome.storage.local.set({ [STORAGE_KEY]: state });
}

function getSessionByTabId(tabId) {
  const sid = state.tabToSession[String(tabId)];
  if (!sid) return null;
  return state.sessions[sid] || null;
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
  return state.focused && state.idleState === 'active' && state.activeTabId === tabId;
}

function syncSessionActivity(session, tabId, at) {
  if (!session) return;
  const shouldBeActive = isTabActiveNow(tabId);
  startInterval(session, shouldBeActive ? 'active' : 'inactive', at);
  session.lastSeenAt = at;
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

function closeSessionForTabId(tabId, at, reason) {
  const session = getSessionByTabId(tabId);
  if (!session) return;
  closeOpenInterval(session, at);
  session.closedAt = at;
  session.closeReason = reason || 'closed';
  session.lastSeenAt = at;
  // Move to history
  state.history.unshift({ ...session });
  if (state.history.length > MAX_HISTORY) state.history.length = MAX_HISTORY;
  delete state.tabToSession[String(tabId)];
  delete state.sessions[session.sessionId];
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

async function reconcile() {
  const at = nowISO();
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({});
  } catch (e) {
    tabs = [];
  }
  const seenTabIds = new Set();

  // Determine focused active tab
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (activeTab) {
      state.activeTabId = activeTab.id;
      state.activeWindowId = activeTab.windowId;
    }
  } catch (_) {}

  for (const tab of tabs) {
    if (tab.id == null) continue;
    seenTabIds.add(String(tab.id));
    const existing = getSessionByTabId(tab.id);
    if (!existing) {
      createSessionForTab(tab, at);
    } else {
      // Update metadata and make sure interval is not dangling in a bad way
      existing.url = tab.url || existing.url;
      existing.domain = domainFromUrl(existing.url);
      existing.title = tab.title || existing.title;
      existing.windowId = tab.windowId;
      existing.lastSeenAt = at;
      // If there is no open interval (e.g. after restart), start one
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
        // We don't know exact close time; mark as estimated at reconciliation
        closeOpenInterval(session, at);
        session.closedAt = at;
        session.closeReason = 'unknown (browser closed/restart)';
        session.closedEstimated = true;
        session.lastSeenAt = at;
        state.history.unshift({ ...session });
        delete state.sessions[session.sessionId];
      }
      delete state.tabToSession[tabIdStr];
    }
  }

  // Normalize activity states
  markAllInactiveExcept(state.activeTabId, at);
  await saveNow();
}

async function handleTabCreated(tab) {
  const at = nowISO();
  ensureSessionForTab(tab, at);
  scheduleSave();
}

async function handleTabActivated(activeInfo) {
  const at = nowISO();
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
  if (changeInfo.status || changed) {
    session.lastSeenAt = at;
    scheduleSave();
  }
}

async function handleTabRemoved(tabId) {
  const at = nowISO();
  closeSessionForTabId(tabId, at, 'closed');
  if (state.activeTabId === tabId) state.activeTabId = null;
  scheduleSave();
}

async function handleWindowFocusChanged(windowId) {
  const at = nowISO();
  if (windowId === chrome.windows.WINDOW_ID_NONE) {
    state.focused = false;
    markAllInactiveExcept(null, at);
    scheduleSave();
    return;
  }
  state.focused = true;
  state.activeWindowId = windowId;
  try {
    const [activeTab] = await chrome.tabs.query({ active: true, windowId });
    if (activeTab) {
      state.activeTabId = activeTab.id;
      ensureSessionForTab(activeTab, at);
    }
  } catch (_) {}
  markAllInactiveExcept(state.activeTabId, at);
  scheduleSave();
}

async function handleIdleStateChanged(newState) {
  const at = nowISO();
  state.idleState = newState; // 'active' | 'idle' | 'locked'
  markAllInactiveExcept(state.activeTabId, at);
  scheduleSave();
}

function computeDurations(session, at = nowISO()) {
  let activeMs = 0;
  let inactiveMs = 0;
  for (const itv of (session.intervals || [])) {
    const start = new Date(itv.startAt).getTime();
    const end = new Date(itv.endAt || at).getTime();
    const ms = Math.max(0, end - start);
    if (itv.state === 'active') activeMs += ms;
    else inactiveMs += ms;
  }
  // Fallback to accumulated if intervals missing
  if (!session.intervals || session.intervals.length === 0) {
    activeMs = session.activeMs || 0;
    inactiveMs = session.inactiveMs || 0;
  }
  const openedAt = new Date(session.openedAt).getTime();
  const endAt = new Date(session.closedAt || at).getTime();
  const openMs = Math.max(0, endAt - openedAt);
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

  const current = getSessionByTabId(tabId);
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

chrome.runtime.onInstalled.addListener(() => {
  loadState().then(reconcile).catch(console.error);
  chrome.alarms.create('chronotab-heartbeat', { periodInMinutes: 0.5 });
});

chrome.runtime.onStartup.addListener(() => {
  loadState().then(reconcile).catch(console.error);
  chrome.alarms.create('chronotab-heartbeat', { periodInMinutes: 0.5 });
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'chronotab-heartbeat') {
    // Periodic reconcile/save to limit loss on abrupt shutdown
    (async () => {
      await loadStateIfNeeded();
      const at = nowISO();
      // Touch lastSeenAt for open sessions
      for (const s of Object.values(state.sessions)) s.lastSeenAt = at;
      await saveNow();
    })().catch(console.error);
  }
});

let initialized = false;
async function loadStateIfNeeded() {
  if (!initialized) {
    await loadState();
    initialized = true;
  }
}

async function ensureInit() {
  await loadStateIfNeeded();
}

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
chrome.idle.setDetectionInterval(60);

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
      const snapshot = await getSnapshotForTab(tabId);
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
      const at = nowISO();
      // close current sessions into history? No, "delete" means remove records.
      state.history = [];
      // Reset sessions but keep current tabs tracked fresh
      state.sessions = {};
      state.tabToSession = {};
      await saveNow();
      await reconcile();
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === 'chronotab:ping') {
      sendResponse({ ok: true, now: nowISO() });
      return;
    }
  })().catch((e) => {
    console.error('ChronoTab message error', e);
    try { sendResponse({ ok: false, error: String(e && e.message || e) }); } catch (_) {}
  });
  return true; // async
});

// Initial load when service worker starts
ensureInit().then(() => {
  // Only reconcile if we have never reconciled or have no sessions mapped
  reconcile().catch(console.error);
}).catch(console.error);
