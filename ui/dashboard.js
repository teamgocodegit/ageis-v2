/**
 * AEGIS v2.1 — Dashboard Controller
 *
 * BUGS FIXED:
 *   [1]  severity/description missing from timeline dots → now uses violation.severity directly
 *   [2]  Violation Log tab never auto-refreshes → poll() checks currentView and refreshes
 *   [3]  currentView never tracked → _currentView variable tracks active tab
 *   [4]  renderViolationsView() silent when sessionId null → shows loading/empty state
 *   [5]  countViolationType uses stale state._events → reads from DB violations
 *   [6]  Timeline frozen during live session → refreshed from DB on every poll
 *   [7]  v.penalty.toFixed crash on undefined → null-guarded throughout
 *   [8]  duration timer leaks → cleared on session end, restarted cleanly
 *   [9]  metadata schema mismatch → reads session.metadata?.url || session.url
 *   [10] renderReport called without await → wrapped in promise chain
 */

// ── State ──────────────────────────────────────────────────────────────────

const state = {
  examTabId:       null,
  sessionId:       null,
  active:          false,
  startTime:       null,
  integrityScore:  100,
  riskLevel:       'Low',
  violationCount:  0,
  escalationLevel: 0,
  scores:          { digital: 100, environmental: 100, behavioral: 100 },
  url:             ''
};

let _currentView   = 'live'; // tracks which nav tab is active
let _durationTimer = null;
let _pollTimer     = null;
let _radarBuilt    = false;
let _lastViolCount = -1;     // avoid redundant violation table re-renders

// ── Boot ───────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', async () => {
  buildRadarGrid();
  bindNav();
  bindButtons();
  await detectActiveSession();
  startPolling();
});

// ── Session Detection ──────────────────────────────────────────────────────

async function detectActiveSession() {
  return new Promise(resolve => {
    chrome.runtime.sendMessage({ type: 'GET_ALL_SESSIONS' }, async (response) => {
      if (chrome.runtime.lastError || !response?.sessions) { resolve(); return; }

      const active = response.sessions.find(s => s.active);
      if (active) {
        state.examTabId = active.examTabId;
        applySession(active);
      }

      // Load history from DB regardless
      await loadHistory().catch(() => {});
      resolve();
    });
  });
}

// ── Polling ────────────────────────────────────────────────────────────────

function startPolling() {
  _pollTimer = setInterval(poll, 2500);
}

async function poll() {
  if (!state.examTabId) {
    // Retry: look for active session
    chrome.runtime.sendMessage({ type: 'GET_ALL_SESSIONS' }, (r) => {
      if (chrome.runtime.lastError || !r?.sessions) return;
      const active = r.sessions.find(s => s.active);
      if (active) { state.examTabId = active.examTabId; applySession(active); }
    });
    return;
  }

  // Primary: content script live snapshot (freshest data)
  chrome.tabs.sendMessage(state.examTabId, { type: 'GET_LIVE_SNAPSHOT' }, async (response) => {
    if (chrome.runtime.lastError || !response?.snapshot) {
      pollBackground(); // fallback
      return;
    }

    const snap = response.snapshot;
    const changed = snap.integrityScore !== state.integrityScore ||
                    snap.riskLevel      !== state.riskLevel;

    state.sessionId       = snap.sessionId;
    state.integrityScore  = snap.integrityScore;
    state.riskLevel       = snap.riskLevel;
    state.violationCount  = snap.violationCount;
    state.escalationLevel = response.escalationLevel ?? 0;
    state.scores          = snap.scores;
    state.active          = true;
    if (response.sessionStartTime) state.startTime = response.sessionStartTime;

    if (changed) renderAll();
    else updateViolationMeta(); // always refresh counters

    // Refresh DB-driven views if they are currently visible
    if (state.sessionId) {
      if (_currentView === 'violations' &&
          state.violationCount !== _lastViolCount) {
        _lastViolCount = state.violationCount;
        await refreshViolationTable();
      }
      if (_currentView === 'live') {
        await refreshTimeline();
      }
    }
  });
}

function pollBackground() {
  if (!state.examTabId) return;
  chrome.runtime.sendMessage({ type: 'GET_SESSION', examTabId: state.examTabId }, (r) => {
    if (chrome.runtime.lastError || !r?.session) return;
    applySession(r.session);
  });
}

// ── Apply Session (from background) ───────────────────────────────────────

function applySession(session) {
  if (!session) return;
  state.sessionId       = session.sessionId;
  state.examTabId       = session.examTabId ?? state.examTabId;
  state.active          = session.active;
  state.startTime       = session.startTime;
  state.integrityScore  = session.integrityScore  ?? 100;
  state.riskLevel       = session.riskLevel       ?? 'Low';
  state.violationCount  = session.violationCount  ?? 0;
  state.escalationLevel = session.escalationLevel ?? 0;
  state.scores          = session.scores          ?? state.scores;
  // FIX: read from both possible schema locations
  state.url = session.metadata?.url || session.url || '';

  renderAll();
  startDurationTimer();
}

// ── Duration Timer ─────────────────────────────────────────────────────────

function startDurationTimer() {
  if (_durationTimer) { clearInterval(_durationTimer); _durationTimer = null; }
  if (!state.startTime || !state.active) return;

  _durationTimer = setInterval(() => {
    const el = document.getElementById('db-duration');
    if (el && state.startTime) el.textContent = formatDuration(Date.now() - state.startTime);
  }, 1000);
}

// ── Render All ─────────────────────────────────────────────────────────────

function renderAll() {
  updateTopbar();
  updateRing(state.integrityScore, state.riskLevel);
  updateBars(state.scores);
  updateRadar(state.scores);
  updateSessionInfo();
  updateViolationMeta();
  startDurationTimer();
}

// ── Topbar ─────────────────────────────────────────────────────────────────

function updateTopbar() {
  const dot = document.getElementById('dot-status');
  const txt = document.getElementById('session-status-text');
  if (!dot) return;
  if (!state.active) {
    dot.className = 'dot';
    if (txt) txt.textContent = 'No Active Session';
    return;
  }
  const cls = state.riskLevel.toLowerCase();
  dot.className = `dot ${cls === 'low' ? 'active' : cls}`;
  if (txt) txt.textContent = `Active — ${state.riskLevel} Risk`;
}

// ── Integrity Ring ─────────────────────────────────────────────────────────

function updateRing(score, risk) {
  const ring  = document.getElementById('db-ring-fill');
  const num   = document.getElementById('db-ring-score');
  const badge = document.getElementById('db-risk-badge');
  if (!ring || !num) return;

  const circ = 2 * Math.PI * 60;
  ring.style.strokeDashoffset = circ * (1 - score / 100);
  ring.style.stroke = riskColor(risk);
  num.textContent   = score;
  num.style.color   = riskColor(risk);

  if (badge) { badge.className = `risk-badge ${risk}`; badge.textContent = risk; }
}

// ── Dimension Bars ─────────────────────────────────────────────────────────

function updateBars(scores) {
  setBar('d', scores.digital       ?? 100);
  setBar('e', scores.environmental ?? 100);
  setBar('b', scores.behavioral    ?? 100);
  setText('r-score-d', Math.round(scores.digital       ?? 100));
  setText('r-score-e', Math.round(scores.environmental ?? 100));
  setText('r-score-b', Math.round(scores.behavioral    ?? 100));
}

function setBar(suffix, value) {
  const bar = document.getElementById(`db-bar-${suffix}`);
  const val = document.getElementById(`db-score-${suffix}`);
  if (bar) bar.style.width    = `${Math.max(0, Math.min(100, value))}%`;
  if (val) val.textContent    = Math.round(value);
}

// ── Radar ──────────────────────────────────────────────────────────────────

function buildRadarGrid() {
  if (_radarBuilt) return;
  _radarBuilt = true;
  const grid = document.getElementById('radar-grid-lines');
  if (!grid) return;

  const R = 72, LEVELS = 4;
  const AXES = [270, 30, 150]; // top, bottom-right, bottom-left

  for (let i = 1; i <= LEVELS; i++) {
    const r = (i / LEVELS) * R;
    const pts = AXES.map(a => {
      const rad = (a * Math.PI) / 180;
      return `${(r * Math.cos(rad)).toFixed(2)},${(r * Math.sin(rad)).toFixed(2)}`;
    }).join(' ');
    const poly = svgEl('polygon');
    poly.setAttribute('points', pts);
    poly.style.cssText = 'fill:none;stroke:rgba(255,255,255,0.05);stroke-width:0.5;';
    grid.appendChild(poly);
  }

  AXES.forEach(a => {
    const rad = (a * Math.PI) / 180;
    const line = svgEl('line');
    line.setAttribute('x1', 0); line.setAttribute('y1', 0);
    line.setAttribute('x2', (R * Math.cos(rad)).toFixed(2));
    line.setAttribute('y2', (R * Math.sin(rad)).toFixed(2));
    line.style.cssText = 'stroke:rgba(255,255,255,0.06);stroke-width:0.5;';
    grid.appendChild(line);
  });
}

function updateRadar(scores) {
  const poly = document.getElementById('radar-poly');
  if (!poly) return;
  const R = 72, AXES = [270, 30, 150];
  const vals = [scores.digital ?? 100, scores.environmental ?? 100, scores.behavioral ?? 100];
  const pts = AXES.map((angle, i) => {
    const r   = (vals[i] / 100) * R;
    const rad = (angle * Math.PI) / 180;
    return `${(r * Math.cos(rad)).toFixed(2)},${(r * Math.sin(rad)).toFixed(2)}`;
  }).join(' ');
  poly.setAttribute('points', pts);
}

function svgEl(tag) {
  return document.createElementNS('http://www.w3.org/2000/svg', tag);
}

// ── Session Info ───────────────────────────────────────────────────────────

function updateSessionInfo() {
  setText('db-session-id',     state.sessionId || '—');
  setText('db-exam-url',       state.url       || '—');
  setText('db-session-active', state.active ? '🟢 Active' : '⚫ Ended');
}

function updateViolationMeta() {
  setText('db-violations', state.violationCount);
  setText('db-escalation', `Level ${state.escalationLevel}`);
}

// ── Timeline — refreshed from DB every poll when live view is active ────────

async function refreshTimeline() {
  if (!state.sessionId) return;
  const violations = await dbGetViolations(state.sessionId).catch(() => []);
  renderTimeline(violations);
}

function renderTimeline(violations) {
  const container = document.getElementById('event-timeline');
  const countEl   = document.getElementById('timeline-count');
  if (!container) return;

  if (countEl) countEl.textContent = `${violations.length} event${violations.length !== 1 ? 's' : ''}`;

  // Update quick stats from real DB data
  updateStatsFromViolations(violations);

  if (!violations.length) {
    container.innerHTML = `
      <div class="empty">
        <div class="empty-icon">⚡</div>
        <div class="empty-text">No violations detected. Session integrity is stable.</div>
      </div>`;
    return;
  }

  const sorted = [...violations].sort((a, b) => b.timestamp - a.timestamp).slice(0, 60);
  container.innerHTML = sorted.map(v => `
    <div class="tl-item animate-in">
      <div class="tl-time">${fmtTime(v.timestamp)}</div>
      <div class="tl-dot ${v.severity || severityFromPenalty(v.penalty)}"></div>
      <div class="tl-content">
        <div class="tl-type">${fmtType(v.type)}</div>
        <div class="tl-desc">${v.description || fmtMeta(v.meta) || '—'}</div>
      </div>
    </div>`).join('');
}

function updateStatsFromViolations(violations) {
  setText('stat-tab',     violations.filter(v => ['TAB_SWITCH','WINDOW_BLUR','RAPID_SWITCHING','FOCUS_OSCILLATION'].includes(v.type)).length);
  setText('stat-devtools',violations.filter(v => ['DEVTOOLS_OPEN','DEVTOOLS_SHORTCUT'].includes(v.type)).length);
  setText('stat-full',    violations.filter(v => v.type === 'FULLSCREEN_EXIT').length);
  setText('stat-nav',     violations.filter(v => ['NAVIGATION_ATTEMPT','REFRESH_ATTEMPT','COPY_ATTEMPT'].includes(v.type)).length);
}

// ── Violation Table ────────────────────────────────────────────────────────

async function refreshViolationTable() {
  if (!state.sessionId) {
    renderViolationTable([]);
    return;
  }
  const violations = await dbGetViolations(state.sessionId).catch(() => []);
  renderViolationTable(violations);
}

function renderViolationTable(violations) {
  const tbody = document.getElementById('violation-table-body');
  if (!tbody) return;

  if (!violations.length) {
    tbody.innerHTML = `
      <tr><td colspan="6" style="padding:32px;text-align:center;color:var(--text-4);">
        No violations logged yet. Start a session and trigger some events.
      </td></tr>`;
    return;
  }

  tbody.innerHTML = [...violations]
    .sort((a, b) => b.timestamp - a.timestamp)
    .map(v => {
      // FIX: null-guard penalty before calling toFixed
      const pen = typeof v.penalty === 'number' ? v.penalty.toFixed(1) : '?';
      const sev = v.severity || severityFromPenalty(v.penalty);
      return `
        <tr>
          <td style="color:var(--text-3);font-family:var(--mono);">${fmtTime(v.timestamp)}</td>
          <td style="font-weight:600;color:var(--text);">${fmtType(v.type)}</td>
          <td style="color:var(--text-2);">${v.dimension || '—'}</td>
          <td style="font-family:var(--mono);">-${pen}</td>
          <td style="font-family:var(--mono);">×${v.count ?? 1}</td>
          <td><span class="sev-badge ${sev}">${sev}</span></td>
        </tr>`;
    }).join('');
}

// ── Violations View (nav tab click) ───────────────────────────────────────

async function renderViolationsView() {
  const tbody = document.getElementById('violation-table-body');
  if (!tbody) return;

  // Show loading state immediately (fixes silent no-op bug)
  tbody.innerHTML = `
    <tr><td colspan="6" style="padding:32px;text-align:center;color:var(--text-4);">
      Loading violations…
    </td></tr>`;

  if (!state.sessionId) {
    // Try one more time to find session before giving up
    await detectActiveSession().catch(() => {});
  }

  await refreshViolationTable();
}

// ── History ────────────────────────────────────────────────────────────────

async function loadHistory() {
  const sessions = await dbGetAllSessions().catch(() => []);
  renderHistoryTable(sessions);
}

function renderHistoryTable(sessions) {
  const tbody = document.getElementById('history-table-body');
  if (!tbody) return;

  if (!sessions.length) {
    tbody.innerHTML = `
      <tr><td colspan="6" style="padding:32px;text-align:center;color:var(--text-4);">
        No sessions recorded yet.
      </td></tr>`;
    return;
  }

  tbody.innerHTML = sessions.map(s => {
    const url = s.metadata?.url || s.url || '—';
    return `
      <tr onclick="viewHistorySession('${s.sessionId}')">
        <td style="font-family:var(--mono);font-size:9px;color:var(--text-3);">${(s.sessionId||'—').slice(0,22)}…</td>
        <td style="color:var(--text-2);">${fmtDateTime(s.startTime)}</td>
        <td style="font-family:var(--mono);font-weight:600;">${s.integrityScore ?? '—'}</td>
        <td><span class="risk-badge ${s.riskLevel||'Low'}" style="font-size:9px;">${s.riskLevel||'Low'}</span></td>
        <td style="font-family:var(--mono);">${s.violationCount ?? 0}</td>
        <td style="font-size:10px;">${s.active ? '🟢 Active' : '⚫ Ended'}</td>
      </tr>`;
  }).join('');
}

async function viewHistorySession(sessionId) {
  const [session, violations] = await Promise.all([
    dbGetSession(sessionId).catch(() => null),
    dbGetViolations(sessionId).catch(() => [])
  ]);
  if (!session) return;

  applySession(session);
  renderTimeline(violations);
  renderViolationTable(violations);
  updateStatsFromViolations(violations);

  activateView('live');
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  document.querySelector('[data-view="live"]')?.classList.add('active');
  _currentView = 'live';
}

// ── Report ─────────────────────────────────────────────────────────────────

async function renderReport() {
  const container = document.getElementById('report-container');
  if (!container) return;

  container.innerHTML = `<div class="empty"><div class="empty-icon" style="animation:none;">⏳</div><div class="empty-text">Generating report…</div></div>`;

  const violations = await dbGetViolations(state.sessionId || '').catch(() => []);
  const findings   = buildFindings(violations);
  const rc = riskColor(state.riskLevel);
  const dur = state.startTime ? formatDuration(Date.now() - state.startTime) : '—';

  container.innerHTML = `
    <div class="card" style="border-color:${rc}22;margin-bottom:16px;">
      <div class="card-body" style="display:flex;gap:24px;align-items:center;">
        <div style="text-align:center;min-width:100px;">
          <div style="font-family:var(--display);font-size:52px;font-weight:800;color:${rc};line-height:1;letter-spacing:-2px;">${state.integrityScore}</div>
          <div style="font-size:9px;color:var(--text-3);text-transform:uppercase;letter-spacing:2px;margin-top:4px;">Integrity Score</div>
        </div>
        <div style="flex:1;">
          <span class="risk-badge ${state.riskLevel}" style="margin-bottom:10px;">${state.riskLevel} Risk</span>
          <div style="font-size:12px;color:var(--text-2);line-height:1.65;margin-top:8px;">${findings.summary}</div>
        </div>
      </div>
    </div>

    <div class="report-scores">
      <div class="report-score-card">
        <div class="rsc-val" style="color:var(--indigo);">${Math.round(state.scores.digital)}</div>
        <div class="rsc-label">Digital</div>
      </div>
      <div class="report-score-card">
        <div class="rsc-val" style="color:var(--cyan);">${Math.round(state.scores.environmental)}</div>
        <div class="rsc-label">Environmental</div>
      </div>
      <div class="report-score-card">
        <div class="rsc-val" style="color:var(--violet);">${Math.round(state.scores.behavioral)}</div>
        <div class="rsc-label">Behavioral</div>
      </div>
    </div>

    <div class="card" style="margin-bottom:16px;">
      <div class="card-body" style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:12px;">
        ${[
          ['Total Violations',  state.violationCount],
          ['Escalation Level',  `Level ${state.escalationLevel}`],
          ['Session Duration',  dur]
        ].map(([label, val]) => `
          <div style="text-align:center;">
            <div style="font-family:var(--mono);font-size:22px;font-weight:600;color:var(--text);margin-bottom:4px;">${val}</div>
            <div style="font-size:9px;font-weight:600;letter-spacing:1px;text-transform:uppercase;color:var(--text-3);">${label}</div>
          </div>`).join('')}
      </div>
    </div>

    <div class="card" style="margin-bottom:16px;">
      <div class="card-header"><span class="card-title">Behavioral Analysis</span></div>
      <div class="card-body">
        ${findings.items.map(f => `
          <div class="finding">
            <div class="finding-icon">${f.icon}</div>
            <div>
              <div class="finding-title">${f.title}</div>
              <div class="finding-detail">${f.detail}</div>
            </div>
          </div>`).join('')}
      </div>
    </div>

    <div class="card">
      <div class="card-header"><span class="card-title">Violations (${violations.length})</span></div>
      <table class="v-table">
        <thead><tr><th>Time</th><th>Type</th><th>Dimension</th><th>Penalty</th><th>Repeat</th><th>Severity</th></tr></thead>
        <tbody>
          ${violations.length
            ? violations.map(v => {
                const pen = typeof v.penalty === 'number' ? v.penalty.toFixed(1) : '?';
                const sev = v.severity || severityFromPenalty(v.penalty);
                return `
                  <tr>
                    <td style="color:var(--text-3);font-family:var(--mono);">${fmtTime(v.timestamp)}</td>
                    <td style="font-weight:600;">${fmtType(v.type)}</td>
                    <td>${v.dimension || '—'}</td>
                    <td style="font-family:var(--mono);">-${pen}</td>
                    <td style="font-family:var(--mono);">×${v.count ?? 1}</td>
                    <td><span class="sev-badge ${sev}">${sev}</span></td>
                  </tr>`;
              }).join('')
            : `<tr><td colspan="6" style="padding:20px;text-align:center;color:var(--text-4);">No violations recorded.</td></tr>`}
        </tbody>
      </table>
    </div>`;
}

function buildFindings(violations) {
  const summaries = {
    Low:      'The candidate maintained strong integrity throughout. No significant anomalies detected.',
    Moderate: 'Minor integrity signals observed. Some boundary events detected but overall stability maintained.',
    High:     'Multiple integrity violations recorded. Session shows elevated risk across digital and behavioral dimensions.',
    Critical: 'Critical integrity failure. Severe anomalies across multiple dimensions indicate compromised session integrity.'
  };

  const tabs = violations.filter(v => ['TAB_SWITCH','WINDOW_BLUR','RAPID_SWITCHING','FOCUS_OSCILLATION'].includes(v.type));
  const dev  = violations.filter(v => ['DEVTOOLS_OPEN','DEVTOOLS_SHORTCUT'].includes(v.type));
  const fs   = violations.filter(v => v.type === 'FULLSCREEN_EXIT');
  const nav  = violations.filter(v => ['NAVIGATION_ATTEMPT','REFRESH_ATTEMPT','COPY_ATTEMPT'].includes(v.type));

  const items = [];
  if (tabs.length) items.push({ icon: '🔄', title: `${tabs.length} Focus Interruption${tabs.length > 1 ? 's' : ''}`,   detail: `Candidate left the exam window ${tabs.length} time${tabs.length > 1 ? 's' : ''}.` });
  if (dev.length)  items.push({ icon: '🔧', title: `DevTools Activity (${dev.length}×)`,                               detail: 'Developer tools were detected. Possible attempt to inspect or alter exam content.' });
  if (fs.length)   items.push({ icon: '⛶',  title: `Fullscreen Violations (${fs.length}×)`,                            detail: `Exited required fullscreen ${fs.length} time${fs.length > 1 ? 's' : ''}. Each exit blocked and logged.` });
  if (nav.length)  items.push({ icon: '🔀', title: `Navigation/Copy Attempts (${nav.length}×)`,                        detail: `${nav.length} navigation, refresh, or copy attempt${nav.length > 1 ? 's' : ''} detected.` });
  if (!items.length) items.push({ icon: '✅', title: 'No Significant Violations', detail: 'Consistent, focused behavior throughout the exam session.' });

  return { summary: summaries[state.riskLevel] || summaries.Low, items };
}

// ── Export ─────────────────────────────────────────────────────────────────

async function exportJSON() {
  const violations = await dbGetViolations(state.sessionId || '').catch(() => []);
  const data = {
    aegisVersion: '2.1.0',
    exportedAt:   new Date().toISOString(),
    session: {
      sessionId: state.sessionId,
      startTime: state.startTime ? new Date(state.startTime).toISOString() : null,
      active:    state.active,
      url:       state.url
    },
    integrity: {
      score:           state.integrityScore,
      riskLevel:       state.riskLevel,
      violationCount:  state.violationCount,
      escalationLevel: state.escalationLevel,
      dimensions:      state.scores
    },
    violations: violations.map(v => ({
      ...v,
      timestamp: v.timestamp ? new Date(v.timestamp).toISOString() : null
    })),
    analysis: buildFindings(violations)
  };

  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url  = URL.createObjectURL(blob);
  const a    = Object.assign(document.createElement('a'), { href: url, download: `aegis-report-${Date.now()}.json` });
  a.click();
  URL.revokeObjectURL(url);
}

// ── Navigation ─────────────────────────────────────────────────────────────

function bindNav() {
  document.querySelectorAll('.nav-item[data-view]').forEach(item => {
    item.addEventListener('click', async () => {
      document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
      item.classList.add('active');
      _currentView = item.dataset.view;
      activateView(_currentView);

      if (_currentView === 'violations') await renderViolationsView();
      if (_currentView === 'report')     await renderReport();
      if (_currentView === 'history')    await loadHistory();
    });
  });
}

function activateView(name) {
  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  document.getElementById(`view-${name}`)?.classList.add('active');
}

function bindButtons() {
  document.getElementById('btn-export')?.addEventListener('click', exportJSON);
  document.getElementById('btn-export-report')?.addEventListener('click', exportJSON);
  document.getElementById('btn-print')?.addEventListener('click', () => window.print());
  document.getElementById('btn-print-report')?.addEventListener('click', () => window.print());
  document.getElementById('btn-clear')?.addEventListener('click', async () => {
    if (!confirm('Clear all session data from IndexedDB? This cannot be undone.')) return;
    await dbClearAll().catch(() => {});
    location.reload();
  });
}

// ── IndexedDB ──────────────────────────────────────────────────────────────

const DB_NAME    = 'AegisIntegrityDB';
const DB_VERSION = 2;
let _db = null;

async function getDB() {
  if (_db) return _db;
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onsuccess = () => { _db = req.result; resolve(_db); };
    req.onerror   = () => reject(req.error);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains('sessions')) {
        db.createObjectStore('sessions', { keyPath: 'sessionId' });
      }
      if (!db.objectStoreNames.contains('violations')) {
        const vs = db.createObjectStore('violations', { keyPath: 'id', autoIncrement: true });
        vs.createIndex('sessionId', 'sessionId');
      }
      if (!db.objectStoreNames.contains('score_log')) {
        const sl = db.createObjectStore('score_log', { keyPath: 'id', autoIncrement: true });
        sl.createIndex('sessionId', 'sessionId');
      }
    };
  });
}

async function dbGetAllSessions() {
  const db = await getDB();
  return new Promise((res, rej) => {
    const req = db.transaction('sessions', 'readonly').objectStore('sessions').getAll();
    req.onsuccess = () => res((req.result || []).sort((a, b) => (b.startTime || 0) - (a.startTime || 0)));
    req.onerror   = () => rej(req.error);
  });
}

async function dbGetSession(sessionId) {
  const db = await getDB();
  return new Promise((res, rej) => {
    const req = db.transaction('sessions', 'readonly').objectStore('sessions').get(sessionId);
    req.onsuccess = () => res(req.result);
    req.onerror   = () => rej(req.error);
  });
}

async function dbGetViolations(sessionId) {
  if (!sessionId) return [];
  const db = await getDB();
  return new Promise((res, rej) => {
    const tx  = db.transaction('violations', 'readonly');
    const req = tx.objectStore('violations').index('sessionId').getAll(sessionId);
    req.onsuccess = () => res(req.result || []);
    req.onerror   = () => rej(req.error);
  });
}

async function dbClearAll() {
  const db     = await getDB();
  const stores = ['sessions', 'violations', 'score_log'];
  return new Promise((res, rej) => {
    const tx = db.transaction(stores, 'readwrite');
    stores.forEach(s => tx.objectStore(s).clear());
    tx.oncomplete = res;
    tx.onerror    = () => rej(tx.error);
  });
}

// ── Helpers ────────────────────────────────────────────────────────────────

const pad = n => String(n).padStart(2, '0');

function fmtTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function fmtDateTime(ts) {
  if (!ts) return '—';
  return `${new Date(ts).toLocaleDateString()} ${fmtTime(ts)}`;
}

function formatDuration(ms) {
  if (!ms || ms < 0) return '—';
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  const h = Math.floor(m / 60);
  return h > 0 ? `${h}:${pad(m % 60)}:${pad(s % 60)}` : `${pad(m)}:${pad(s % 60)}`;
}

function riskColor(risk) {
  return { Low: '#10B981', Moderate: '#F59E0B', High: '#EF4444', Critical: '#DC2626' }[risk] || '#6366F1';
}

function severityFromPenalty(penalty) {
  if (!penalty) return 'low';
  if (penalty >= 15) return 'critical';
  if (penalty >= 10) return 'high';
  if (penalty >= 6)  return 'medium';
  return 'low';
}

function setText(id, val) {
  const el = document.getElementById(id);
  if (el && el.textContent !== String(val)) el.textContent = val;
}

function fmtType(type) {
  const map = {
    TAB_SWITCH:         'Tab Switch',
    WINDOW_BLUR:        'Window Blur',
    FULLSCREEN_EXIT:    'Fullscreen Exit',
    DEVTOOLS_OPEN:      'DevTools Opened',
    DEVTOOLS_SHORTCUT:  'DevTools Shortcut',
    REFRESH_ATTEMPT:    'Refresh Attempt',
    NAVIGATION_ATTEMPT: 'Navigation Attempt',
    RAPID_SWITCHING:    'Rapid Switching',
    FOCUS_OSCILLATION:  'Focus Oscillation',
    COPY_ATTEMPT:       'Copy Attempt',
    CAMERA_ABSENT:      'Camera Absent',
    FACE_NOT_DETECTED:  'Face Not Detected',
    FACE_OCCLUDED:      'Face Occluded',
    LIGHTING_CHANGE:    'Lighting Change',
    MOTION_SPIKE:       'Motion Spike',
    OBJECT_INTRUSION:   'Object Intrusion',
    IDLE_BURST:         'Idle-Answer Burst',
    SUSPICION_SPIKE:    'Suspicion Spike',
    TIMING_ANOMALY:     'Timing Anomaly'
  };
  return map[type] || type;
}

function fmtMeta(meta) {
  if (!meta || typeof meta !== 'object') return '';
  const parts = [];
  if (meta.key)     parts.push(`Key: ${meta.key}`);
  if (meta.method)  parts.push(`Method: ${meta.method}`);
  if (meta.count)   parts.push(`Count: ${meta.count}`);
  if (meta.changes) parts.push(`Changes: ${meta.changes}`);
  if (meta.window)  parts.push(`Window: ${meta.window}`);
  return parts.join(' · ');
}
