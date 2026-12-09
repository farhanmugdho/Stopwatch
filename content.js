// ChronoTab content script - floating stopwatch + expandable panel
(() => {
  if (window.__chronotabInjected) return;
  window.__chronotabInjected = true;

  // Don't inject on some frames if not top? We'll allow all frames? Better only top frame to avoid duplicates.
  if (window.top !== window.self) return;

  const HOST_ID = 'chronotab-root-host';
  if (document.getElementById(HOST_ID)) return;

  const host = document.createElement('div');
  host.id = HOST_ID;
  host.style.all = 'initial';
  host.style.position = 'fixed';
  host.style.zIndex = '2147483647';
  host.style.right = '16px';
  host.style.bottom = '16px';
  host.style.fontFamily = 'ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif';
  host.style.colorScheme = 'dark';
  document.documentElement.appendChild(host);

  const shadow = host.attachShadow({ mode: 'open' });

  const style = document.createElement('style');
  style.textContent = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      background: rgba(20, 20, 24, 0.92);
      color: #f3f4f6;
      border: 1px solid rgba(255,255,255,0.12);
      border-radius: 999px;
      padding: 8px 12px;
      font-size: 13px;
      line-height: 1;
      box-shadow: 0 6px 20px rgba(0,0,0,0.35);
      cursor: pointer;
      user-select: none;
      backdrop-filter: blur(6px);
      -webkit-backdrop-filter: blur(6px);
      font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif;
    }
    .pill:hover { background: rgba(32,32,38,0.95); }
    .dot {
      width: 8px; height: 8px; border-radius: 50%;
      background: #4ade80;
      box-shadow: 0 0 0 2px rgba(74,222,128,0.15);
      flex: 0 0 auto;
    }
    .dot.inactive { background: #fbbf24; box-shadow: 0 0 0 2px rgba(251,191,36,0.15); }
    .label { color: #9ca3af; font-size: 11px; letter-spacing: 0.2px; }
    .time { font-variant-numeric: tabular-nums; font-weight: 700; font-size: 14px; letter-spacing: 0.5px; min-width: 64px; text-align: right; }
    .brand { font-weight: 600; color: #d1d5db; font-size: 11px; }
    .panel {
      position: absolute;
      right: 0;
      bottom: 52px;
      width: min(420px, calc(100vw - 32px));
      max-height: min(70vh, 640px);
      overflow: hidden;
      background: rgba(17, 18, 22, 0.96);
      color: #e5e7eb;
      border: 1px solid rgba(255,255,255,0.1);
      border-radius: 14px;
      box-shadow: 0 16px 50px rgba(0,0,0,0.45);
      backdrop-filter: blur(8px);
      -webkit-backdrop-filter: blur(8px);
      display: none;
      flex-direction: column;
      font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, Helvetica, Arial, sans-serif;
    }
    .panel.open { display: flex; }
    .panel-header {
      padding: 14px 14px 10px 14px;
      border-bottom: 1px solid rgba(255,255,255,0.08);
      background: linear-gradient(180deg, rgba(255,255,255,0.03), transparent);
    }
    .panel-title { font-size: 14px; font-weight: 700; color: #f9fafb; margin: 0; }
    .panel-sub { font-size: 11px; color: #9ca3af; margin-top: 4px; }
    .summary {
      display: grid;
      grid-template-columns: repeat(3, 1fr);
      gap: 8px;
      padding: 12px 14px;
      border-bottom: 1px solid rgba(255,255,255,0.08);
    }
    .stat { background: rgba(255,255,255,0.04); border-radius: 10px; padding: 10px; min-width: 0; }
    .stat-label { font-size: 10px; color: #9ca3af; text-transform: uppercase; letter-spacing: 0.4px; }
    .stat-value { margin-top: 4px; font-size: 15px; font-weight: 700; font-variant-numeric: tabular-nums; color: #f3f4f6; }
    .stat-value.green { color: #86efac; }
    .stat-value.amber { color: #fcd34d; }
    .tabs {
      display: flex;
      gap: 6px;
      padding: 10px 14px 0 14px;
    }
    .tab-btn {
      background: transparent;
      color: #9ca3af;
      border: none;
      padding: 8px 10px;
      font-size: 12px;
      border-radius: 8px;
      cursor: pointer;
      font-weight: 600;
    }
    .tab-btn.active { background: rgba(255,255,255,0.08); color: #f3f4f6; }
    .content { padding: 10px 14px 14px 14px; overflow: auto; max-height: calc(min(70vh, 640px) - 190px); }
    .section-title { font-size: 11px; color: #9ca3af; margin: 10px 0 8px; text-transform: uppercase; letter-spacing: 0.4px; }
    .item {
      padding: 10px;
      border: 1px solid rgba(255,255,255,0.06);
      background: rgba(255,255,255,0.03);
      border-radius: 10px;
      margin-bottom: 8px;
    }
    .item.current { border-color: rgba(74,222,128,0.35); background: rgba(74,222,128,0.06); }
    .item-top { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
    .item-domain { font-size: 12px; font-weight: 700; color: #f3f4f6; word-break: break-word; }
    .item-title { font-size: 11px; color: #9ca3af; margin-top: 3px; word-break: break-word; line-height: 1.35; }
    .item-url { font-size: 10px; color: #6b7280; margin-top: 3px; word-break: break-all; line-height: 1.35; }
    .item-metrics { display: flex; gap: 10px; margin-top: 8px; flex-wrap: wrap; }
    .metric { font-size: 10px; color: #9ca3af; }
    .metric b { color: #e5e7eb; font-variant-numeric: tabular-nums; }
    .metric b.green { color: #86efac; }
    .metric b.amber { color: #fcd34d; }
    .item-times { margin-top: 6px; font-size: 10px; color: #6b7280; line-height: 1.5; }
    .badge { font-size: 9px; padding: 3px 6px; border-radius: 999px; background: rgba(255,255,255,0.08); color: #d1d5db; white-space: nowrap; }
    .badge.green { background: rgba(74,222,128,0.15); color: #86efac; }
    .empty { color: #9ca3af; font-size: 12px; padding: 18px 6px; text-align: center; }
    .footer {
      padding: 10px 14px;
      border-top: 1px solid rgba(255,255,255,0.08);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
    }
    .btn {
      background: rgba(255,255,255,0.06);
      color: #e5e7eb;
      border: 1px solid rgba(255,255,255,0.08);
      padding: 6px 10px;
      border-radius: 8px;
      font-size: 11px;
      cursor: pointer;
    }
    .btn:hover { background: rgba(255,255,255,0.1); }
    .btn.danger { color: #fca5a5; border-color: rgba(252,165,165,0.2); }
    .hint { font-size: 10px; color: #6b7280; }
    .intervals { margin-top: 8px; border-top: 1px dashed rgba(255,255,255,0.08); padding-top: 8px; }
    .interval { font-size: 10px; color: #9ca3af; padding: 2px 0; display:flex; gap:8px; }
    .interval .istate { width: 52px; flex: 0 0 auto; text-transform: capitalize; }
    .interval .istate.active { color: #86efac; }
    .interval .istate.inactive { color: #fcd34d; }
    .interval .irange { color: #9ca3af; word-break: break-word; }
    .mono { font-variant-numeric: tabular-nums; }
  `;

  const wrapper = document.createElement('div');
  wrapper.innerHTML = `
    <div class="panel" id="panel" aria-hidden="true">
      <div class="panel-header">
        <div class="panel-title">ChronoTab</div>
        <div class="panel-sub" id="panel-sub">Tracking this tab's lifetime and activity.</div>
        <div class="panel-sub" id="panel-domain-time" style="margin-top:6px;color:#cbd5e1;"></div>
      </div>
      <div class="summary">
        <div class="stat"><div class="stat-label">Tab age</div><div class="stat-value" id="stat-open">--:--:--</div></div>
        <div class="stat"><div class="stat-label">Active</div><div class="stat-value green" id="stat-active">--:--:--</div></div>
        <div class="stat"><div class="stat-label">Unused</div><div class="stat-value amber" id="stat-inactive">--:--:--</div></div>
      </div>
      <div class="tabs">
        <button class="tab-btn active" data-tab="open">Open tabs</button>
        <button class="tab-btn" data-tab="history">History</button>
        <button class="tab-btn" data-tab="domains">Domains</button>
      </div>
      <div class="content" id="content"></div>
      <div class="footer">
        <span class="hint" id="hint">Click the timer to collapse</span>
        <div style="display:flex; gap:6px;">
          <button class="btn" id="refresh-btn" title="Refresh">Refresh</button>
          <button class="btn danger" id="clear-history-btn" title="Clear closed-session history">Clear history</button>
          <button class="btn danger" id="reset-btn" title="Reset all tracking data">Reset</button>
        </div>
      </div>
    </div>
    <div class="pill" id="pill" title="ChronoTab: click for details">
      <span class="dot" id="dot"></span>
      <span class="brand">Tab age</span>
      <span class="time" id="time">00:00:00</span>
    </div>
  `;

  shadow.appendChild(style);
  shadow.appendChild(wrapper);

  const pill = shadow.getElementById('pill');
  const panel = shadow.getElementById('panel');
  const timeEl = shadow.getElementById('time');
  const dotEl = shadow.getElementById('dot');
  const contentEl = shadow.getElementById('content');
  const statOpen = shadow.getElementById('stat-open');
  const statActive = shadow.getElementById('stat-active');
  const statInactive = shadow.getElementById('stat-inactive');
  const hintEl = shadow.getElementById('hint');
  const panelSub = shadow.getElementById('panel-sub');
  const panelDomainTime = shadow.getElementById('panel-domain-time');
  const refreshBtn = shadow.getElementById('refresh-btn');
  const clearHistoryBtn = shadow.getElementById('clear-history-btn');
  const resetBtn = shadow.getElementById('reset-btn');

  let snapshot = null;
  let selectedView = 'open';
  let panelOpen = false;
  let tickTimer = null;
  let refreshTimer = null;

  function pad(n) { return String(Math.max(0, Math.floor(n))).padStart(2, '0'); }
  function fmtDuration(ms) {
    ms = Math.max(0, Math.floor(ms || 0));
    const totalSec = Math.floor(ms / 1000);
    const h = Math.floor(totalSec / 3600);
    const m = Math.floor((totalSec % 3600) / 60);
    const s = totalSec % 60;
    return `${pad(h)}:${pad(m)}:${pad(s)}`;
  }
  function fmtLocal(iso) {
    if (!iso) return '—';
    try {
      const d = new Date(iso);
      return d.toLocaleString([], { year: 'numeric', month: 'short', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch { return iso; }
  }
  function fmtLocalTime(iso) {
    if (!iso) return '—';
    try {
      const d = new Date(iso);
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch { return iso; }
  }
  function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }
  function shortUrl(url) {
    if (!url) return '';
    try {
      const u = new URL(url);
      const p = u.pathname && u.pathname !== '/' ? u.pathname : '';
      return (u.hostname + p).slice(0, 80);
    } catch { return String(url).slice(0, 80); }
  }

  function computeLive(session) {
    if (!session) return { openMs: 0, activeMs: 0, inactiveMs: 0 };
    const now = Date.now();
    let activeMs = 0, inactiveMs = 0;
    const intervals = Array.isArray(session.intervals) ? session.intervals : [];
    for (const itv of intervals) {
      const start = new Date(itv.startAt).getTime();
      const end = new Date(itv.endAt || now).getTime();
      if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
      const ms = Math.max(0, end - start);
      if (itv.state === 'active') activeMs += ms; else inactiveMs += ms;
    }
    if (intervals.length === 0) {
      activeMs = session.activeMs || 0;
      inactiveMs = session.inactiveMs || 0;
    }
    const openedAt = new Date(session.openedAt).getTime();
    const openMs = Math.max(0, (Number.isFinite(openedAt) ? now - openedAt : 0));
    if (activeMs > openMs) activeMs = openMs;
    inactiveMs = Math.max(0, openMs - activeMs);
    return { openMs, activeMs, inactiveMs };
  }

  function getCurrentSession() {
    if (!snapshot) return null;
    return snapshot.current || null;
  }

  function renderPill() {
    const cur = getCurrentSession();
    if (!cur) {
      timeEl.textContent = '00:00:00';
      dotEl.classList.add('inactive');
      return;
    }
    const { openMs } = computeLive(cur);
    timeEl.textContent = fmtDuration(openMs);
    // Determine if currently active based on last interval
    const last = (cur.intervals || [])[cur.intervals.length - 1];
    const isActive = last && !last.endAt && last.state === 'active';
    dotEl.classList.toggle('inactive', !isActive);
  }

  function renderSummary() {
    const cur = getCurrentSession();
    if (!cur) {
      statOpen.textContent = '--:--:--';
      statActive.textContent = '--:--:--';
      statInactive.textContent = '--:--:--';
      panelSub.textContent = 'No tracking data for this tab yet.';
      panelDomainTime.textContent = '';
      return;
    }
    const { openMs, activeMs, inactiveMs } = computeLive(cur);
    statOpen.textContent = fmtDuration(openMs);
    statActive.textContent = fmtDuration(activeMs);
    statInactive.textContent = fmtDuration(inactiveMs);
    const domain = cur.domain || 'this tab';
    panelSub.textContent = `${domain} • opened ${fmtLocal(cur.openedAt)}`;

    // Show total time for this domain (all sessions for same domain: open + history)
    const all = [...(snapshot?.sessions || []), ...(snapshot?.history || [])].filter(s => (s.domain || 'unknown') === domain);
    let domOpen = 0, domActive = 0, domInactive = 0;
    for (const s of all) {
      const live = (s.closedAt ? { openMs: s.openMs, activeMs: s.activeMs, inactiveMs: s.inactiveMs } : computeLive(s));
      domOpen += live.openMs || 0;
      domActive += live.activeMs || 0;
      domInactive += live.inactiveMs || 0;
    }
    panelDomainTime.textContent = all.length ? `This site total: ${fmtDuration(domOpen)} (active ${fmtDuration(domActive)} • unused ${fmtDuration(domInactive)})` : '';
  }

  function renderOpenTabs() {
    const sessions = (snapshot && snapshot.sessions) || [];
    if (sessions.length === 0) {
      contentEl.innerHTML = `<div class="empty">No open tabs tracked yet.</div>`;
      return;
    }
    const currentId = snapshot.current ? snapshot.current.sessionId : null;
    contentEl.innerHTML = `
      <div class="section-title">Currently open tabs (${sessions.length})</div>
      ${sessions.map(s => renderSessionItem(s, s.sessionId === currentId, false)).join('')}
    `;
  }

  function renderHistory() {
    const history = (snapshot && snapshot.history) || [];
    if (history.length === 0) {
      contentEl.innerHTML = `<div class="empty">No closed-tab history yet.</div>`;
      return;
    }
    contentEl.innerHTML = `
      <div class="section-title">Closed tab history (${history.length})</div>
      ${history.slice(0, 50).map(s => renderSessionItem(s, false, true)).join('')}
    `;
  }

  function renderDomains() {
    const aggs = (snapshot && snapshot.aggregates) || [];
    if (aggs.length === 0) {
      contentEl.innerHTML = `<div class="empty">No domain data yet.</div>`;
      return;
    }
    contentEl.innerHTML = `
      <div class="section-title">Time by domain (open + closed)</div>
      ${aggs.map(a => `
        <div class="item">
          <div class="item-top">
            <div>
              <div class="item-domain">${escapeHtml(a.domain)}</div>
              <div class="item-title">${a.sessions} session${a.sessions === 1 ? '' : 's'}</div>
            </div>
            <span class="badge">${escapeHtml(fmtDuration(a.openMs))} total</span>
          </div>
          <div class="item-metrics">
            <span class="metric">Active: <b class="green">${escapeHtml(fmtDuration(a.activeMs))}</b></span>
            <span class="metric">Unused: <b class="amber">${escapeHtml(fmtDuration(a.inactiveMs))}</b></span>
          </div>
        </div>
      `).join('')}
    `;
  }

  function renderIntervals(session) {
    const intervals = (session.intervals || []).slice(-8).reverse();
    if (intervals.length === 0) return '';
    return `
      <div class="intervals">
        ${intervals.map(it => `
          <div class="interval">
            <span class="istate ${it.state}">${escapeHtml(it.state)}</span>
            <span class="irange mono">${escapeHtml(fmtLocalTime(it.startAt))} → ${it.endAt ? escapeHtml(fmtLocalTime(it.endAt)) : '<span style="color:#86efac">now</span>'}</span>
          </div>
        `).join('')}
      </div>
    `;
  }

  function renderSessionItem(s, isCurrent, isHistory) {
    const live = isHistory ? { openMs: s.openMs, activeMs: s.activeMs, inactiveMs: s.inactiveMs } : computeLive(s);
    const title = s.title || '(no title)';
    const url = s.url || '';
    const statusBadge = isCurrent
      ? '<span class="badge green">This tab</span>'
      : (isHistory ? `<span class="badge">${s.closedEstimated ? 'closed (est.)' : 'closed'}</span>` : '<span class="badge">open</span>');
    const closedLine = s.closedAt ? `<div>Closed: ${escapeHtml(fmtLocal(s.closedAt))}${s.closedEstimated ? ' <span style="color:#fbbf24">(estimated)</span>' : ''}</div>` : '';
    return `
      <div class="item ${isCurrent ? 'current' : ''}">
        <div class="item-top">
          <div style="min-width:0;">
            <div class="item-domain">${escapeHtml(s.domain || 'unknown')}</div>
            <div class="item-title">${escapeHtml(title)}</div>
            <div class="item-url">${escapeHtml(shortUrl(url))}</div>
          </div>
          ${statusBadge}
        </div>
        <div class="item-metrics">
          <span class="metric">Open: <b>${escapeHtml(fmtDuration(live.openMs))}</b></span>
          <span class="metric">Active: <b class="green">${escapeHtml(fmtDuration(live.activeMs))}</b></span>
          <span class="metric">Unused: <b class="amber">${escapeHtml(fmtDuration(live.inactiveMs))}</b></span>
        </div>
        <div class="item-times">
          <div>Opened: ${escapeHtml(fmtLocal(s.openedAt))}</div>
          ${closedLine}
        </div>
        ${isCurrent ? renderIntervals(s) : ''}
      </div>
    `;
  }

  function renderPanel() {
    renderSummary();
    if (selectedView === 'open') renderOpenTabs();
    else if (selectedView === 'history') renderHistory();
    else renderDomains();
  }

  async function fetchSnapshot() {
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'chronotab:getSnapshot',
        client: { visible: document.visibilityState === 'visible', hasFocus: document.hasFocus() }
      });
      if (res && res.ok) {
        snapshot = res.snapshot;
        renderPill();
        if (panelOpen) renderPanel();
      }
    } catch (e) {
      // Extension context may be invalidated on reload; ignore quietly
    }
  }

  function reportVisibility() {
    try {
      chrome.runtime.sendMessage({
        type: 'chronotab:visibility',
        visible: document.visibilityState === 'visible',
        hasFocus: document.hasFocus()
      }, () => {});
    } catch (_) {}
  }

  let lastActivityPing = 0;
  function reportActivity(force = false) {
    const now = Date.now();
    if (!force && now - lastActivityPing < 15000) return;
    if (document.visibilityState !== 'visible') return;
    lastActivityPing = now;
    try {
      chrome.runtime.sendMessage({
        type: 'chronotab:activity',
        visible: true,
        hasFocus: document.hasFocus()
      }, () => {});
    } catch (_) {}
  }

  function setView(view) {
    selectedView = view;
    shadow.querySelectorAll('.tab-btn').forEach(btn => {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === view);
    });
    renderPanel();
  }

  function togglePanel() {
    panelOpen = !panelOpen;
    panel.classList.toggle('open', panelOpen);
    panel.setAttribute('aria-hidden', panelOpen ? 'false' : 'true');
    if (panelOpen) {
      renderPanel();
      fetchSnapshot();
    }
  }

  pill.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    togglePanel();
  });

  shadow.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      setView(btn.getAttribute('data-tab'));
    });
  });

  refreshBtn.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
    fetchSnapshot();
  });

  clearHistoryBtn.addEventListener('click', async (e) => {
    e.preventDefault(); e.stopPropagation();
    try {
      await chrome.runtime.sendMessage({ type: 'chronotab:deleteHistory' });
      await fetchSnapshot();
    } catch (_) {}
  });

  resetBtn.addEventListener('click', async (e) => {
    e.preventDefault(); e.stopPropagation();
    if (!confirm('Reset all ChronoTab tracking data?')) return;
    try {
      await chrome.runtime.sendMessage({ type: 'chronotab:deleteAll' });
      await fetchSnapshot();
    } catch (_) {}
  });

  // Close panel when clicking outside the host
  document.addEventListener('click', (e) => {
    if (!panelOpen) return;
    const path = e.composedPath ? e.composedPath() : [];
    if (path.includes(host)) return;
    panelOpen = false;
    panel.classList.remove('open');
    panel.setAttribute('aria-hidden', 'true');
  }, true);

  // Tick every second for the visible timer; refresh data periodically
  tickTimer = setInterval(() => {
    renderPill();
    if (panelOpen && selectedView !== 'history') {
      // Keep summary live; avoid re-rendering whole list every second (too jumpy)
      renderSummary();
      // Update the open-time numbers in place lightly by re-rendering open tab view every 5s via refresh
    }
  }, 1000);

  refreshTimer = setInterval(fetchSnapshot, 5000);

  // Report visibility/focus so background can mark active/unused accurately (Gmail etc.)
  document.addEventListener('visibilitychange', () => { reportVisibility(); if (document.visibilityState === 'visible') reportActivity(true); }, true);
  window.addEventListener('focus', () => { reportVisibility(); reportActivity(true); }, true);
  window.addEventListener('blur', reportVisibility, true);
  // User activity is a strong signal this tab is actually being used (helps when focus signals are flaky).
  ['pointerdown','keydown','scroll','touchstart'].forEach(evt => {
    document.addEventListener(evt, () => reportActivity(false), { capture: true, passive: true });
  });

  // Periodic visible ping keeps background state accurate when focus events are missed.
  setInterval(() => {
    if (document.visibilityState === 'visible') {
      reportVisibility();
      // Light activity ping only when tab is visible; counts as active presence.
      reportActivity(false);
    }
  }, 15000);

  // Initial fetch
  reportVisibility();
  reportActivity(true);
  fetchSnapshot();
})();


