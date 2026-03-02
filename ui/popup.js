/**
 * AEGIS v2 — Popup Controller
 *
 * CRITICAL FIX: SESSION_START now includes examTabId so background can
 * store session under the correct key. This fixes the undefined-key bug.
 *
 * Live data flows:
 *   Popup → [asks background for session] → renders
 *   Or: Popup → [asks content script for snapshot directly] → renders
 */

let _examTabId = null;
let _active = false;
let _pollTimer = null;

// ── Init ──────────────────────────────────────────────────────────────────────

document.addEventListener('DOMContentLoaded', async () => {
  bindButtons();
  await detectCurrentTab();
  await checkExistingSession();
  startPolling();
});

// ── Tab Detection ─────────────────────────────────────────────────────────────

async function detectCurrentTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab) _examTabId = tab.id;
}

// ── Session Control ───────────────────────────────────────────────────────────

async function startSession() {
  if (!_examTabId) return;

  // Get full tab info to send to background
  const tab = await chrome.tabs.get(_examTabId);

  chrome.runtime.sendMessage({
    type: 'SESSION_START',
    examTabId: _examTabId,       // ← THE FIX: explicitly pass the exam tab ID
    examTab: { url: tab.url, title: tab.title }
  }, (response) => {
    if (chrome.runtime.lastError || !response?.success) return;
    _active = true;
    setUI(true);
    updateRing(100, 'Low');
  });
}

async function stopSession() {
  if (!_examTabId) return;

  chrome.runtime.sendMessage({
    type: 'SESSION_END',
    examTabId: _examTabId
  }, (response) => {
    if (chrome.runtime.lastError) return;
    _active = false;
    setUI(false);
    resetDisplay();
  });
}

// ── Check Existing Session ────────────────────────────────────────────────────

async function checkExistingSession() {
  if (!_examTabId) return;

  chrome.runtime.sendMessage({ type: 'GET_SESSION', examTabId: _examTabId }, (response) => {
    if (chrome.runtime.lastError || !response?.session) return;
    const s = response.session;
    if (s?.active) {
      _active = true;
      setUI(true);
      renderSession(s);
    }
  });
}

// ── Polling ───────────────────────────────────────────────────────────────────

function startPolling() {
  _pollTimer = setInterval(() => {
    if (!_examTabId) return;

    // Primary: ask content script for live snapshot (most up-to-date)
    chrome.tabs.sendMessage(_examTabId, { type: 'GET_LIVE_SNAPSHOT' }, (response) => {
      if (chrome.runtime.lastError || !response?.snapshot) {
        // Fallback: ask background
        pollBackground();
        return;
      }
      const snap = response.snapshot;
      renderSnapshot(snap, response.escalationLevel || 0);
    });
  }, 2000);
}

function pollBackground() {
  chrome.runtime.sendMessage({ type: 'GET_SESSION', examTabId: _examTabId }, (response) => {
    if (chrome.runtime.lastError || !response?.session) return;
    renderSession(response.session);
  });
}

// ── Render ────────────────────────────────────────────────────────────────────

function renderSnapshot(snap, escalationLevel) {
  if (!snap || !_active) return;
  updateRing(snap.integrityScore, snap.riskLevel);
  updateRiskBadge(snap.riskLevel);
  updateBars(snap.scores);
  set('violation-count', snap.violationCount);
  set('escalation-level', `L${escalationLevel}`);
  set('stat-violations', snap.violationCount);
  set('stat-escalation', `L${escalationLevel}`);
}

function renderSession(session) {
  if (!session) return;
  updateRing(session.integrityScore ?? 100, session.riskLevel ?? 'Low');
  updateRiskBadge(session.riskLevel ?? 'Low');
  updateBars(session.scores ?? { digital: 100, environmental: 100, behavioral: 100 });
  set('violation-count', session.violationCount ?? 0);
  set('escalation-level', `L${session.escalationLevel ?? 0}`);
  set('stat-violations', session.violationCount ?? 0);
  set('stat-escalation', `L${session.escalationLevel ?? 0}`);
}

function updateRing(score, risk) {
  const ring = document.getElementById('ring-fill');
  const num = document.getElementById('ring-score');
  if (!ring || !num) return;

  const circ = 2 * Math.PI * 28;
  ring.style.strokeDashoffset = circ * (1 - score / 100);
  ring.style.stroke = riskColor(risk);
  num.textContent = score;
  num.style.color = riskColor(risk);
}

function updateRiskBadge(risk) {
  const badge = document.getElementById('risk-badge');
  if (!badge) return;
  badge.className = `risk-badge ${risk}`;
  badge.textContent = `${risk} Risk`;
}

function updateBars(scores) {
  setBar('digital', scores.digital ?? 100);
  setBar('env', scores.environmental ?? 100);
  setBar('beh', scores.behavioral ?? 100);
}

function setBar(id, val) {
  const el = document.getElementById(`bar-${id}`);
  const vEl = document.getElementById(`bar-${id}-val`);
  if (el) el.style.width = `${Math.max(0, Math.min(100, val))}%`;
  if (vEl) vEl.textContent = Math.round(val);
}

function set(id, val) {
  const el = document.getElementById(id);
  if (el) el.textContent = val;
}

function riskColor(risk) {
  return { Low: '#10B981', Moderate: '#F59E0B', High: '#EF4444', Critical: '#DC2626' }[risk] || '#6366F1';
}

function resetDisplay() {
  updateRing(100, 'Low');
  updateRiskBadge('Low');
  updateBars({ digital: 100, environmental: 100, behavioral: 100 });
  set('violation-count', 0);
  set('escalation-level', 'L0');
  set('stat-violations', 0);
  set('stat-escalation', 'L0');
  set('ring-score', '—');
}

// ── UI State ──────────────────────────────────────────────────────────────────

function setUI(active) {
  document.getElementById('btn-start').style.display = active ? 'none' : 'flex';
  document.getElementById('btn-stop').style.display = active ? 'flex' : 'none';
  document.getElementById('idle-msg').style.display = active ? 'none' : 'block';
  document.getElementById('bars-section').style.display = active ? 'flex' : 'none';
  document.getElementById('stats-section').style.display = active ? 'grid' : 'none';

  const dot = document.getElementById('status-dot');
  const label = document.getElementById('status-text');
  if (dot) dot.className = `status-dot ${active ? 'active' : ''}`;
  if (label) label.textContent = active ? 'Active' : 'Inactive';
}

// ── Button Bindings ───────────────────────────────────────────────────────────

function bindButtons() {
  document.getElementById('btn-start')?.addEventListener('click', startSession);
  document.getElementById('btn-stop')?.addEventListener('click', stopSession);
  document.getElementById('btn-dashboard')?.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'OPEN_DASHBOARD' });
    window.close();
  });
}
