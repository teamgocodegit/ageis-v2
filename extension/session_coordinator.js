/**
 * AEGIS v3 — Session Coordinator
 * Orchestrates all monitors, handles the violation pipeline,
 * and syncs state to the service worker.
 */

(function () {
    'use strict';

    let _sessionId = null;
    let _active = false;
    let _syncInterval = null;
    let _escalationLevel = 0;
    let _sessionStartTime = null;
    let _closeMultiWindowChannel = null;

    // ── Violation Pipeline ────────────────────────────────────────────────────

    function onViolation(type, meta = {}) {
        if (!_active) return;

        // Feed pattern analyzer
        if (window.AegisPatterns) {
            window.AegisPatterns.push(type);
        }

        // Feed clipboard monitor on focus/blur events
        if (type === 'WINDOW_BLUR' && window.AegisClipboard) {
            window.AegisClipboard.notifyBlur();
        }

        const violation = window.AegisEngine?.recordViolation(type, meta);
        if (!violation) return;

        _escalationLevel++;

        const snap = window.AegisEngine.snapshot();
        window.AegisEscalation?.handleViolation(_escalationLevel, snap.integrityScore, snap.riskLevel);
        window.AegisEngine?.logViolationToBackground(violation, _escalationLevel);
        syncScoreToBackground();
    }

    function syncScoreToBackground() {
        if (!_active || !window.AegisEngine) return;
        window.AegisEngine.syncToBackground(_escalationLevel);
    }

    // ── Session Start ─────────────────────────────────────────────────────────

    async function startSession(sessionId, riskProfile = {}) {
        if (_active) await stopSession();

        _sessionId = sessionId;
        _active = true;
        _escalationLevel = 0;
        _sessionStartTime = Date.now();

        // Apply risk profile to engine
        if (riskProfile && window.AegisEngine) {
            window.AegisEngine.setRiskProfile(riskProfile);
        }

        window.AegisEngine?.startSession(sessionId);

        // Save initial record locally
        if (window.AegisDB) {
            await window.AegisDB.saveSession({
                sessionId,
                startTime: _sessionStartTime,
                endTime: null,
                active: true,
                metadata: { url: location.href, title: document.title },
                integrityScore: 100,
                riskLevel: 'Low',
                violationCount: 0,
                escalationLevel: 0,
                scores: { digital: 100, environmental: 100, behavioral: 100 }
            }).catch(() => { });
        }

        // Start all monitors
        window.AegisDigital?.start(onViolation);
        window.AegisEscalation?.start(onViolation);
        window.AegisClipboard?.start(onViolation);
        window.AegisPatterns?.setReportCallback(onViolation);
        window.AegisAntiTamper?.start(onViolation);

        // Multi-window detection
        if (window.AegisAntiTamper?.startMultiWindowCheck) {
            _closeMultiWindowChannel = window.AegisAntiTamper.startMultiWindowCheck(sessionId);
        }

        // VM detection (informational, fires once)
        setTimeout(() => window.AegisAntiTamper?.detectVM(), 3000);

        _syncInterval = setInterval(syncScoreToBackground, 3000);
        syncScoreToBackground();
    }

    // ── LTI Auto-Start ─────────────────────────────────────────────────────────

    function startFromLti(sessionId, riskProfile) {
        startSession(sessionId, riskProfile);
    }

    // ── Session End ───────────────────────────────────────────────────────────

    async function stopSession() {
        if (!_active) return;
        _active = false;

        clearInterval(_syncInterval);
        _syncInterval = null;

        window.AegisDigital?.stop();
        window.AegisEscalation?.stop();
        window.AegisClipboard?.stop();
        window.AegisAntiTamper?.stop();
        window.AegisPatterns?.reset();
        if (_closeMultiWindowChannel) _closeMultiWindowChannel();

        window.AegisEngine?.endSession();

        if (window.AegisDB && _sessionId) {
            const snap = window.AegisEngine?.snapshot() || {};
            await window.AegisDB.saveSession({
                sessionId: _sessionId,
                startTime: _sessionStartTime,
                endTime: Date.now(),
                active: false,
                metadata: { url: location.href, title: document.title },
                integrityScore: snap.integrityScore ?? 100,
                riskLevel: snap.riskLevel ?? 'Low',
                violationCount: snap.violationCount ?? 0,
                escalationLevel: _escalationLevel,
                scores: snap.scores ?? { digital: 100, environmental: 100, behavioral: 100 }
            }).catch(() => { });
        }

        _sessionId = null;
        _sessionStartTime = null;
    }

    // ── Message Listener ─────────────────────────────────────────────────────

    chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
        if (msg.type === 'SESSION_STARTED') {
            startSession(msg.sessionId, msg.riskProfile || {})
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

        if (msg.type === 'SEARCH_ENGINE_DETECTED') {
            if (_active) onViolation('SEARCH_ENGINE_VISIT', { domain: msg.domain });
            respond({ ok: true });
            return true;
        }

        if (msg.type === 'HEARTBEAT_PING') {
            respond({ alive: _active, sessionId: _sessionId });
            return true;
        }

        if (msg.type === 'GET_LIVE_SNAPSHOT') {
            const snap = (_active && window.AegisEngine)
                ? window.AegisEngine.snapshot()
                : null;
            respond({
                snapshot: snap,
                escalationLevel: _escalationLevel,
                sessionStartTime: _sessionStartTime
            });
            return true;
        }

        return false;
    });

    // Expose for LTI validator
    window.AegisCoordinator = { startFromLti };

})();