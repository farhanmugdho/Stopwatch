(() => {
  const openVal = document.getElementById('open-val');
  const activeVal = document.getElementById('active-val');
  const inactiveVal = document.getElementById('inactive-val');
  const metaDomain = document.getElementById('meta-domain');
  const metaOpened = document.getElementById('meta-opened');
  const metaDomainTotal = document.getElementById('meta-domain-total');
  const listEl = document.getElementById('list');
  const refreshBtn = document.getElementById('refresh');
  const statusPill = document.getElementById('status-pill');

  let snapshot = null;
  let view = 'open';
  let timer = null;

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
    try { return new Date(iso).toLocaleString([], { year:'numeric', month:'short', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit' }); }
    catch { return iso; }
  }
  function escapeHtml(str) {
    return String(str ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  }
  function shortUrl(url) {
    if (!url) return '';
    try { const u = new URL(url); const p = u.pathname && u.pathname !== '/' ? u.pathname : ''; return (u.hostname + p).slice(0, 70); }
    catch { return String(url).slice(0, 70); }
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
    const sum = activeMs + inactiveMs;
    if (sum > openMs && sum > 0) {
      const scale = openMs / sum;
      activeMs = Math.floor(activeMs * scale);
      inactiveMs = Math.max(0, openMs - activeMs);
    }
    return { openMs, activeMs, inactiveMs };
  }

  async function getActiveTabId() {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    return tabs[0] ? tabs[0].id : null;
  }

  async function fetchSnapshot() {
    try {
      const tabId = await getActiveTabId();
      if (tabId == null) return;
      const res = await chrome.runtime.sendMessage({ type: 'chronotab:getSnapshot', tabId });
      if (res && res.ok) {
        snapshot = res.snapshot;
        render();
      }
    } catch (e) {
      listEl.innerHTML = `<div class="empty">Could not load data. Try reloading the extension.</div>`;
    }
  }

  function renderMeta() {
    const cur = snapshot && snapshot.current;
    if (!cur) {
      openVal.textContent = '--:--:--';
      activeVal.textContent = '--:--:--';
      inactiveVal.textContent = '--:--:--';
      metaDomain.textContent = 'No data for this tab';
      metaOpened.textContent = 'Opened: —';
      metaDomainTotal.textContent = 'This site total: —';
      statusPill.textContent = 'No data';
      statusPill.style.color = '#fca5a5';
      statusPill.style.background = 'rgba(252,165,165,0.1)';
      statusPill.style.borderColor = 'rgba(252,165,165,0.2)';
      return;
    }
    const { openMs, activeMs, inactiveMs } = computeLive(cur);
    openVal.textContent = fmtDuration(openMs);
    activeVal.textContent = fmtDuration(activeMs);
    inactiveVal.textContent = fmtDuration(inactiveMs);
    metaDomain.textContent = cur.domain || 'unknown';
    metaOpened.textContent = `Opened: ${fmtLocal(cur.openedAt)}`;

    const domain = cur.domain || 'unknown';
    const all = [...(snapshot.sessions || []), ...(snapshot.history || [])].filter(s => (s.domain || 'unknown') === domain);
    let domOpen = 0, domActive = 0, domInactive = 0;
    for (const s of all) {
      const live = (s.closedAt ? { openMs: s.openMs, activeMs: s.activeMs, inactiveMs: s.inactiveMs } : computeLive(s));
      domOpen += live.openMs || 0; domActive += live.activeMs || 0; domInactive += live.inactiveMs || 0;
    }
    metaDomainTotal.textContent = `This site total: ${fmtDuration(domOpen)} (active ${fmtDuration(domActive)} • unused ${fmtDuration(domInactive)})`;

    const last = (cur.intervals || [])[cur.intervals.length - 1];
    const isActive = last && !last.endAt && last.state === 'active' && snapshot.meta && snapshot.meta.focused && snapshot.meta.idleState !== 'locked';
    statusPill.textContent = isActive ? 'Active now' : 'Unused now';
    statusPill.style.color = isActive ? '#86efac' : '#fcd34d';
    statusPill.style.background = isActive ? 'rgba(134,239,172,0.12)' : 'rgba(252,211,77,0.12)';
    statusPill.style.borderColor = isActive ? 'rgba(134,239,172,0.2)' : 'rgba(252,211,77,0.2)';
  }

  function renderItem(s, isCurrent, isHistory) {
    const live = isHistory ? { openMs: s.openMs, activeMs: s.activeMs, inactiveMs: s.inactiveMs } : computeLive(s);
    const badge = isCurrent ? '<span class="badge green">This tab</span>' : (isHistory ? `<span class="badge">${s.closedEstimated ? 'closed (est.)' : 'closed'}</span>` : '<span class="badge">open</span>');
    const closedLine = s.closedAt ? `<div>Closed: ${escapeHtml(fmtLocal(s.closedAt))}${s.closedEstimated ? ' <span style="color:#fbbf24">(estimated)</span>' : ''}</div>` : '';
    return `
      <div class="item ${isCurrent ? 'current' : ''}">
        <div class="item-top">
          <div style="min-width:0;">
            <div class="domain">${escapeHtml(s.domain || 'unknown')}</div>
            <div class="title">${escapeHtml(s.title || '(no title)')}</div>
            <div class="url">${escapeHtml(shortUrl(s.url || ''))}</div>
          </div>
          ${badge}
        </div>
        <div class="metrics">
          <span class="metric">Open: <b>${escapeHtml(fmtDuration(live.openMs))}</b></span>
          <span class="metric">Active: <b class="green">${escapeHtml(fmtDuration(live.activeMs))}</b></span>
          <span class="metric">Unused: <b class="amber">${escapeHtml(fmtDuration(live.inactiveMs))}</b></span>
        </div>
        <div class="times">
          <div>Opened: ${escapeHtml(fmtLocal(s.openedAt))}</div>
          ${closedLine}
        </div>
      </div>
    `;
  }

  function renderList() {
    if (!snapshot) {
      listEl.innerHTML = `<div class="empty">Loading...</div>`;
      return;
    }
    if (view === 'open') {
      const sessions = snapshot.sessions || [];
      if (sessions.length === 0) { listEl.innerHTML = `<div class="empty">No open tabs tracked.</div>`; return; }
      const currentId = snapshot.current ? snapshot.current.sessionId : null;
      listEl.innerHTML = `<div class="section-title">Open tabs (${sessions.length})</div>` +
        sessions.map(s => renderItem(s, s.sessionId === currentId, false)).join('');
      return;
    }
    if (view === 'history') {
      const history = snapshot.history || [];
      if (history.length === 0) { listEl.innerHTML = `<div class="empty">No closed-tab history yet.</div>`; return; }
      listEl.innerHTML = `<div class="section-title">Closed history (${history.length})</div>` +
        history.slice(0, 60).map(s => renderItem(s, false, true)).join('');
      return;
    }
    if (view === 'domains') {
      const aggs = snapshot.aggregates || [];
      if (aggs.length === 0) { listEl.innerHTML = `<div class="empty">No domain data yet.</div>`; return; }
      listEl.innerHTML = `<div class="section-title">Domains (open + closed)</div>` + aggs.map(a => `
        <div class="item">
          <div class="item-top">
            <div>
              <div class="domain">${escapeHtml(a.domain)}</div>
              <div class="title">${a.sessions} session${a.sessions === 1 ? '' : 's'}</div>
            </div>
            <span class="badge">${escapeHtml(fmtDuration(a.openMs))}</span>
          </div>
          <div class="metrics">
            <span class="metric">Active: <b class="green">${escapeHtml(fmtDuration(a.activeMs))}</b></span>
            <span class="metric">Unused: <b class="amber">${escapeHtml(fmtDuration(a.inactiveMs))}</b></span>
          </div>
        </div>
      `).join('');
    }
  }

  function render() {
    renderMeta();
    renderList();
  }

  document.querySelectorAll('.tab').forEach(btn => {
    btn.addEventListener('click', () => {
      view = btn.getAttribute('data-view');
      document.querySelectorAll('.tab').forEach(b => b.classList.toggle('active', b === btn));
      renderList();
    });
  });

  refreshBtn.addEventListener('click', fetchSnapshot);

  fetchSnapshot();
  timer = setInterval(() => {
    // live tick the top counters without refetching
    renderMeta();
    // refresh full list occasionally to keep open durations moving
    if (view === 'open') renderList();
  }, 1000);
  setInterval(fetchSnapshot, 5000);

  window.addEventListener('unload', () => { if (timer) clearInterval(timer); });
})();

