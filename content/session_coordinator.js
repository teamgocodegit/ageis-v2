/**
 * AEGIS v2.1 — Session Coordinator
 *
 * FIXES:
 *   - Track _sessionStartTime explicitly (never derived from snap.sessionDuration)
 *   - startSession() saves full initial score fields so DB records are never empty
 *   - stopSession() writes correct metadata: { url, title } schema
 *   - _durationTimer cleared on session end (no leak)
 *   - Escalation level resets cleanly
 */

(function () {
  'use strict';

  let _sessionId        = null;
  let _active           = false;
  let _syncInterval     = null;
  let _escalationLevel  = 0;
  let _sessionStartTime = null; // explicit wall-clock — never derived from snap

  // ── Violation Pipeline ────────────────────────────────────────────────────

  function onViolation(type, meta = {}) {
    if (!_active) return;

    const violation = window.AegisEngine?.recordViolation(type, meta);
    if (!violation) return;

    _escalationLevel++;

    const snap = window.AegisEngine.snapshot();
    window.AegisEscalation?.handleViolation(_escalationLevel, snap.integrityScore, snap.riskLevel);
    window.AegisEngine?.logViolationToBackground(violation, _escalationLevel);
    syncScoreToBackground();
  }

  // ── Sync ──────────────────────────────────────────────────────────────────

  function syncScoreToBackground() {
    if (!_active || !window.AegisEngine) return;
    window.AegisEngine.syncToBackground(_escalationLevel);
  }

  // ── Session Start ─────────────────────────────────────────────────────────

  async function startSession(sessionId) {
    if (_active) await stopSession();

    _sessionId        = sessionId;
    _active           = true;
    _escalationLevel  = 0;
    _sessionStartTime = Date.now();

    window.AegisEngine?.startSession(sessionId);

    // Save complete initial record — history shows data even if session is interrupted
    if (window.AegisDB) {
      await window.AegisDB.saveSession({
        sessionId,
        startTime:       _sessionStartTime,
        endTime:         null,
        active:          true,
        metadata:        { url: location.href, title: document.title },
        integrityScore:  100,
        riskLevel:       'Low',
        violationCount:  0,
        escalationLevel: 0,
        scores:          { digital: 100, environmental: 100, behavioral: 100 }
      }).catch(() => {});
    }

    window.AegisDigital?.start(onViolation);
    window.AegisEscalation?.start(onViolation);

    _syncInterval = setInterval(syncScoreToBackground, 3000);
    syncScoreToBackground();
  }

  // ── Session End ───────────────────────────────────────────────────────────

  async function stopSession() {
    if (!_active) return;
    _active = false;

    clearInterval(_syncInterval);
    _syncInterval = null;

    window.AegisDigital?.stop();
    window.AegisEscalation?.stop();
    window.AegisEngine?.endSession();

    if (window.AegisDB && _sessionId) {
      const snap = window.AegisEngine?.snapshot() || {};
      await window.AegisDB.saveSession({
        sessionId:       _sessionId,
        startTime:       _sessionStartTime,          // always accurate
        endTime:         Date.now(),
        active:          false,
        metadata:        { url: location.href, title: document.title },
        integrityScore:  snap.integrityScore  ?? 100,
        riskLevel:       snap.riskLevel       ?? 'Low',
        violationCount:  snap.violationCount  ?? 0,
        escalationLevel: _escalationLevel,
        scores:          snap.scores ?? { digital: 100, environmental: 100, behavioral: 100 }
      }).catch(() => {});
    }

    _sessionId        = null;
    _sessionStartTime = null;
  }

  // ── Message Listener ─────────────────────────────────────────────────────

  chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
    if (msg.type === 'SESSION_STARTED') {
      startSession(msg.sessionId)
        .then(() => respond({ ok: true }))
        .catch(() => respond({ ok: false }));
      return true;
    }

    if (msg.type === 'SESSION_ENDED') {
      stopSession()
        .then(() => respond({ ok: true }))
        .catch(() => respond({ ok: false }));
      return true;
    }

    if (msg.type === 'GET_LIVE_SNAPSHOT') {
      const snap = (_active && window.AegisEngine)
        ? window.AegisEngine.snapshot()
        : null;
      respond({
        snapshot:         snap,
        escalationLevel:  _escalationLevel,
        sessionStartTime: _sessionStartTime
      });
      return true;
    }

    return false;
  });

})();
