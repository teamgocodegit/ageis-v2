/**
 * AEGIS v2 — Integrity Scoring Engine
 *
 * FIXES APPLIED:
 *   - Pure event-driven: score only changes on violations
 *   - No recovery timer: score is stable between events
 *   - No double-penalty: engine is the single score authority
 *   - No conflicting dimensionScore writes
 *   - Deterministic, explainable output
 *   - Single interval cleared on session end
 */

(function () {
  'use strict';

  // ── Violation Weights ────────────────────────────────────────────────────────
  // Each entry: { dim, base, severity, description }

  const WEIGHTS = {
    // Digital dimension (45%)
    TAB_SWITCH:         { dim: 'digital',       base: 8,  severity: 'high',     description: 'Candidate switched to another tab or application' },
    WINDOW_BLUR:        { dim: 'digital',       base: 5,  severity: 'medium',   description: 'Browser window lost focus' },
    FULLSCREEN_EXIT:    { dim: 'digital',       base: 12, severity: 'high',     description: 'Exited required fullscreen mode' },
    DEVTOOLS_OPEN:      { dim: 'digital',       base: 20, severity: 'critical', description: 'Developer tools detected open (size heuristic)' },
    DEVTOOLS_SHORTCUT:  { dim: 'digital',       base: 15, severity: 'critical', description: 'Developer tools keyboard shortcut pressed' },
    REFRESH_ATTEMPT:    { dim: 'digital',       base: 10, severity: 'high',     description: 'Page refresh attempted via keyboard shortcut' },
    NAVIGATION_ATTEMPT: { dim: 'digital',       base: 15, severity: 'high',     description: 'Navigation or tab-close attempt detected' },
    RAPID_SWITCHING:    { dim: 'digital',       base: 18, severity: 'critical', description: 'Rapid repeated tab/window switching pattern' },
    FOCUS_OSCILLATION:  { dim: 'digital',       base: 7,  severity: 'medium',   description: 'Excessive focus gain/loss oscillation' },
    COPY_ATTEMPT:       { dim: 'digital',       base: 6,  severity: 'medium',   description: 'Copy or context-menu action during exam' },

    // Environmental dimension (30%)
    CAMERA_ABSENT:      { dim: 'environmental', base: 15, severity: 'critical', description: 'Camera not detected or permission denied' },
    FACE_NOT_DETECTED:  { dim: 'environmental', base: 10, severity: 'high',     description: 'Face not visible in camera frame' },
    FACE_OCCLUDED:      { dim: 'environmental', base: 8,  severity: 'high',     description: 'Face obscured or occluded' },
    LIGHTING_CHANGE:    { dim: 'environmental', base: 6,  severity: 'medium',   description: 'Significant lighting change detected' },
    MOTION_SPIKE:       { dim: 'environmental', base: 5,  severity: 'medium',   description: 'Unexpected motion spike in camera frame' },
    OBJECT_INTRUSION:   { dim: 'environmental', base: 12, severity: 'high',     description: 'Unidentified object moved into camera view' },

    // Behavioral dimension (25%)
    IDLE_BURST:         { dim: 'behavioral',    base: 10, severity: 'high',     description: 'Idle-to-answer burst — rapid input after inactivity' },
    SUSPICION_SPIKE:    { dim: 'behavioral',    base: 12, severity: 'high',     description: 'High-density suspicion event cluster' },
    TIMING_ANOMALY:     { dim: 'behavioral',    base: 6,  severity: 'medium',   description: 'Response timing statistical anomaly' }
  };

  const DIM_WEIGHTS = { digital: 0.45, environmental: 0.30, behavioral: 0.25 };

  // Repeat offense multipliers (violation N of same type)
  const REPEAT_MULT = { 1: 1.0, 2: 1.3, 3: 1.6, 4: 2.0, 5: 2.5 };

  // Risk thresholds (score → level)
  const RISK = [
    { min: 80, level: 'Low' },
    { min: 60, level: 'Moderate' },
    { min: 40, level: 'High' },
    { min:  0, level: 'Critical' }
  ];

  // ── Engine Class ─────────────────────────────────────────────────────────────

  class IntegrityEngine {
    constructor() {
      this._reset();
      this._listeners = {};
    }

    _reset() {
      this._sessionId = null;
      this._active = false;
      this._dimScores = { digital: 100, environmental: 100, behavioral: 100 };
      this._violations = [];       // full violation log
      this._typeCounts = {};       // type → count (for repeat multiplier)
      this._totalViolations = 0;
      this._score = 100;
      this._riskLevel = 'Low';
      this._startTime = null;
    }

    // ── Session Lifecycle ──────────────────────────────────────────────────────

    startSession(sessionId) {
      this._reset();
      this._sessionId = sessionId;
      this._active = true;
      this._startTime = Date.now();
      this._emit('started', this.snapshot());
    }

    endSession() {
      this._active = false;
      this._emit('ended', this.snapshot());
    }

    // ── Violation Processing ───────────────────────────────────────────────────

    /**
     * Record a violation and immediately recompute score.
     * This is the ONLY place scores change. No timers. No decay.
     *
     * @param {string} type    - Violation type key from WEIGHTS
     * @param {object} meta    - Optional metadata
     * @returns {object}       - Violation record
     */
    recordViolation(type, meta = {}) {
      if (!this._active) return null;

      const def = WEIGHTS[type];
      if (!def) {
        console.warn('[Aegis] Unknown violation type:', type);
        return null;
      }

      const count = (this._typeCounts[type] || 0) + 1;
      this._typeCounts[type] = count;

      const mult = REPEAT_MULT[Math.min(count, 5)] || 2.5;
      const penalty = Math.min(def.base * mult, 30); // hard cap per event

      const violation = {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        type,
        dimension: def.dim,
        severity:  def.severity,
        description: def.description,
        penalty,
        basePenalty: def.base,
        multiplier: mult,
        count,
        meta,
        timestamp: Date.now(),
        sessionId: this._sessionId
      };

      this._violations.push(violation);
      this._totalViolations++;

      // Apply penalty to dimension (clamp to 0)
      this._dimScores[def.dim] = Math.max(0, this._dimScores[def.dim] - penalty);

      // Recompute composite score
      this._recompute();

      // Persist
      this._persist(violation);

      // Notify listeners
      this._emit('violation', violation);
      this._emit('score_update', this.snapshot());

      return violation;
    }

    // ── Score Computation ─────────────────────────────────────────────────────

    _recompute() {
      // Weighted composite — purely from current dimension scores
      const raw =
        this._dimScores.digital       * DIM_WEIGHTS.digital +
        this._dimScores.environmental * DIM_WEIGHTS.environmental +
        this._dimScores.behavioral    * DIM_WEIGHTS.behavioral;

      this._score = Math.round(Math.max(0, Math.min(100, raw)));
      this._riskLevel = this._scoreToRisk(this._score);
    }

    _scoreToRisk(score) {
      for (const { min, level } of RISK) {
        if (score >= min) return level;
      }
      return 'Critical';
    }

    // ── Snapshot ──────────────────────────────────────────────────────────────

    snapshot() {
      return {
        sessionId: this._sessionId,
        integrityScore: this._score,
        riskLevel: this._riskLevel,
        violationCount: this._totalViolations,
        scores: { ...this._dimScores },
        scoreBreakdown: {
          digital:       { score: this._dimScores.digital,       weight: DIM_WEIGHTS.digital },
          environmental: { score: this._dimScores.environmental, weight: DIM_WEIGHTS.environmental },
          behavioral:    { score: this._dimScores.behavioral,    weight: DIM_WEIGHTS.behavioral }
        },
        sessionDuration: this._startTime ? Date.now() - this._startTime : 0,
        timestamp: Date.now()
      };
    }

    getViolations() { return [...this._violations]; }

    // ── Persistence ───────────────────────────────────────────────────────────

    _persist(violation) {
      if (window.AegisDB) {
        window.AegisDB.logViolation(violation).catch(() => {});
        window.AegisDB.logScore({
          sessionId: this._sessionId,
          score: this._score,
          riskLevel: this._riskLevel,
          timestamp: violation.timestamp
        }).catch(() => {});
      }
    }

    // ── Background Sync ───────────────────────────────────────────────────────

    syncToBackground(escalationLevel) {
      const snap = this.snapshot();
      chrome.runtime.sendMessage({
        type: 'SCORE_UPDATE',
        ...snap,
        escalationLevel
      }).catch(() => {});
    }

    logViolationToBackground(violation, violationCount) {
      chrome.runtime.sendMessage({
        type: 'LOG_VIOLATION',
        event: violation,
        violationCount
      }).catch(() => {});
    }

    // ── Event Emitter ─────────────────────────────────────────────────────────

    on(event, cb) {
      if (!this._listeners[event]) this._listeners[event] = [];
      this._listeners[event].push(cb);
    }

    off(event, cb) {
      if (!this._listeners[event]) return;
      this._listeners[event] = this._listeners[event].filter(fn => fn !== cb);
    }

    _emit(event, data) {
      (this._listeners[event] || []).forEach(cb => cb(data));
    }
  }

  window.AegisEngine = new IntegrityEngine();
})();
