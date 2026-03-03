'use strict';

// ── Violation Weights ─────────────────────────────────────────────────────────

const WEIGHTS = {
    TAB_SWITCH: { dim: 'digital', base: 8, severity: 'high', description: 'Tab switched to another application' },
    WINDOW_BLUR: { dim: 'digital', base: 5, severity: 'medium', description: 'Browser window lost focus' },
    FULLSCREEN_EXIT: { dim: 'digital', base: 12, severity: 'high', description: 'Exited required fullscreen mode' },
    DEVTOOLS_OPEN: { dim: 'digital', base: 20, severity: 'critical', description: 'Developer tools detected open' },
    DEVTOOLS_SHORTCUT: { dim: 'digital', base: 15, severity: 'critical', description: 'Developer tools shortcut pressed' },
    REFRESH_ATTEMPT: { dim: 'digital', base: 10, severity: 'high', description: 'Page refresh attempted' },
    NAVIGATION_ATTEMPT: { dim: 'digital', base: 15, severity: 'high', description: 'Navigation attempt detected' },
    RAPID_SWITCHING: { dim: 'digital', base: 18, severity: 'critical', description: 'Rapid repeated tab switching' },
    FOCUS_OSCILLATION: { dim: 'digital', base: 7, severity: 'medium', description: 'Excessive focus oscillation' },
    COPY_ATTEMPT: { dim: 'digital', base: 6, severity: 'medium', description: 'Copy/paste action during exam' },
    SEARCH_ENGINE_VISIT: { dim: 'digital', base: 20, severity: 'critical', description: 'Visited search engine or AI tool' },
    MULTI_WINDOW: { dim: 'digital', base: 14, severity: 'high', description: 'Multiple exam windows detected' },
    SPLIT_SCREEN: { dim: 'digital', base: 8, severity: 'medium', description: 'Split-screen layout detected' },
    RESIZE_ANOMALY: { dim: 'digital', base: 5, severity: 'medium', description: 'Window resize anomaly detected' },
    OVERLAY_TAMPER: { dim: 'digital', base: 25, severity: 'critical', description: 'AEGIS overlay removal attempted' },
    NATIVE_API_TAMPER: { dim: 'digital', base: 25, severity: 'critical', description: 'Native API override detected' },
    CLIPBOARD_EXFIL: { dim: 'digital', base: 14, severity: 'high', description: 'Clipboard exfiltration pattern detected' },
    MONITORING_GAP: { dim: 'digital', base: 15, severity: 'high', description: 'Monitoring gap — extension may have been disabled' },

    IDLE_BURST: { dim: 'behavioral', base: 10, severity: 'high', description: 'Idle-to-answer burst detected' },
    SUSPICION_SPIKE: { dim: 'behavioral', base: 12, severity: 'high', description: 'High-density suspicion cluster' },
    TIMING_ANOMALY: { dim: 'behavioral', base: 6, severity: 'medium', description: 'Response timing anomaly' },
    EXTENDED_IDLE: { dim: 'behavioral', base: 6, severity: 'medium', description: 'Extended inactivity during exam' },

    CAMERA_ABSENT: { dim: 'environmental', base: 15, severity: 'critical', description: 'Camera not detected' },
    FACE_NOT_DETECTED: { dim: 'environmental', base: 10, severity: 'high', description: 'Face not visible in camera' },
    LIGHTING_CHANGE: { dim: 'environmental', base: 6, severity: 'medium', description: 'Significant lighting change' }
};

const DIM_WEIGHTS = { digital: 0.45, environmental: 0.30, behavioral: 0.25 };
const REPEAT_MULT = { 1: 1.0, 2: 1.3, 3: 1.6, 4: 2.0, 5: 2.5 };
const RISK_THRESHOLDS = [
    { min: 80, level: 'Low' },
    { min: 60, level: 'Moderate' },
    { min: 40, level: 'High' },
    { min: 0, level: 'Critical' }
];

// ── Compound Pattern Rules ────────────────────────────────────────────────────

const COMPOUND_PATTERNS = [
    {
        id: 'REFERENCE_CYCLING',
        description: 'Repeated tab switches suggesting reference consultation',
        check: (events) => {
            const switches = events.filter(e => e.event_type === 'TAB_SWITCH');
            if (switches.length < 3) return false;
            // 3+ switches with 8-25s gaps = reference cycling
            let cycleCount = 0;
            for (let i = 1; i < switches.length; i++) {
                const gap = new Date(switches[i].absolute_timestamp) - new Date(switches[i - 1].absolute_timestamp);
                if (gap >= 8000 && gap <= 25000) cycleCount++;
            }
            return cycleCount >= 2;
        },
        penalty: 12,
        dim: 'behavioral'
    },
    {
        id: 'DEVTOOLS_INTENTIONAL',
        description: 'Intentional developer tools access',
        check: (events) => {
            const hasShortcut = events.some(e => e.event_type === 'DEVTOOLS_SHORTCUT');
            const hasOpen = events.some(e => e.event_type === 'DEVTOOLS_OPEN');
            return hasShortcut && hasOpen;
        },
        penalty: 10,
        dim: 'digital'
    },
    {
        id: 'ACTIVE_CHEATING_PATTERN',
        description: 'Clipboard exfiltration with rapid tab switching',
        check: (events) => {
            const hasClipboard = events.some(e => e.event_type === 'CLIPBOARD_EXFIL');
            const hasRapid = events.some(e => e.event_type === 'RAPID_SWITCHING');
            return hasClipboard && hasRapid;
        },
        penalty: 25,
        dim: 'digital'
    },
    {
        id: 'VIOLATION_BURST',
        description: 'Three or more violations within 60 seconds',
        check: (events) => {
            if (events.length < 3) return false;
            const sorted = [...events].sort((a, b) =>
                new Date(a.absolute_timestamp) - new Date(b.absolute_timestamp)
            );
            for (let i = 0; i < sorted.length - 2; i++) {
                const window = new Date(sorted[i + 2].absolute_timestamp) - new Date(sorted[i].absolute_timestamp);
                if (window <= 60000) return true;
            }
            return false;
        },
        penalty: 20,
        dim: 'behavioral'
    }
];

// ── Score Computation ─────────────────────────────────────────────────────────

function computeScore(events, riskProfile = {}) {
    const weights = {
        digital: riskProfile.digital ?? DIM_WEIGHTS.digital,
        environmental: riskProfile.environmental ?? DIM_WEIGHTS.environmental,
        behavioral: riskProfile.behavioral ?? DIM_WEIGHTS.behavioral
    };

    const dimScores = { digital: 100, environmental: 100, behavioral: 100 };
    const typeCounts = {};

    for (const event of events) {
        const def = WEIGHTS[event.event_type];
        if (!def) continue;

        typeCounts[event.event_type] = (typeCounts[event.event_type] || 0) + 1;
        const count = typeCounts[event.event_type];
        const mult = REPEAT_MULT[Math.min(count, 5)] || 2.5;
        const penalty = Math.min(def.base * mult, 30);

        dimScores[def.dim] = Math.max(0, dimScores[def.dim] - penalty);
    }

    // Apply compound pattern penalties
    const triggeredPatterns = [];
    for (const pattern of COMPOUND_PATTERNS) {
        if (pattern.check(events)) {
            dimScores[pattern.dim] = Math.max(0, dimScores[pattern.dim] - pattern.penalty);
            triggeredPatterns.push({ id: pattern.id, description: pattern.description, penalty: pattern.penalty });
        }
    }

    const raw =
        dimScores.digital * weights.digital +
        dimScores.environmental * weights.environmental +
        dimScores.behavioral * weights.behavioral;

    const score = Math.round(Math.max(0, Math.min(100, raw)));
    const risk = scoreToRisk(score);

    return { score, risk, dimScores, triggeredPatterns, typeCounts };
}

function scoreToRisk(score) {
    for (const { min, level } of RISK_THRESHOLDS) {
        if (score >= min) return level;
    }
    return 'Critical';
}

// ── Report Builder ────────────────────────────────────────────────────────────

function buildReport(session, events, scoreLog) {
    const { score, risk, dimScores, triggeredPatterns } = computeScore(events);

    const duration = session.end_time
        ? new Date(session.end_time) - new Date(session.start_time)
        : Date.now() - new Date(session.start_time);

    const durationStr = formatDuration(duration);

    const byType = {};
    for (const ev of events) {
        byType[ev.event_type] = (byType[ev.event_type] || 0) + 1;
    }

    const findings = buildFindings(events, risk);

    return {
        aegis_version: '3.0.0',
        generated_at: new Date().toISOString(),
        session: {
            session_id: session.session_id,
            exam_id: session.exam_id,
            student_token: session.student_token,
            start_time: session.start_time,
            end_time: session.end_time,
            duration: durationStr,
            active: session.active
        },
        integrity: {
            score,
            risk_level: risk,
            violation_count: events.length,
            dimension_scores: dimScores,
            triggered_patterns: triggeredPatterns,
            event_breakdown: byType
        },
        score_chart: scoreLog.map(r => ({
            score: r.integrity_score,
            risk_level: r.risk_level,
            recorded_at: r.recorded_at
        })),
        findings,
        events: events.map(ev => ({
            event_type: ev.event_type,
            severity: ev.severity,
            relative_ms: ev.relative_ms,
            absolute_timestamp: ev.absolute_timestamp,
            penalty_score: ev.penalty_score,
            dimension: ev.dimension,
            metadata: ev.metadata
        }))
    };
}

function buildFindings(events, risk) {
    const narratives = {
        Low: 'The candidate maintained strong behavioral integrity throughout the session.',
        Moderate: 'Minor integrity signals observed. Some boundary events detected but overall stability maintained.',
        High: 'Multiple integrity violations recorded. Session shows elevated risk across digital and behavioral dimensions.',
        Critical: 'Critical integrity failure. Severe anomalies across multiple dimensions indicate a compromised session.'
    };

    const items = [];

    const tabEvents = events.filter(e => ['TAB_SWITCH', 'WINDOW_BLUR', 'RAPID_SWITCHING', 'FOCUS_OSCILLATION'].includes(e.event_type));
    const devTools = events.filter(e => ['DEVTOOLS_OPEN', 'DEVTOOLS_SHORTCUT'].includes(e.event_type));
    const fsEvents = events.filter(e => e.event_type === 'FULLSCREEN_EXIT');
    const clipEvents = events.filter(e => ['CLIPBOARD_EXFIL', 'COPY_ATTEMPT'].includes(e.event_type));
    const searchEv = events.filter(e => e.event_type === 'SEARCH_ENGINE_VISIT');

    if (tabEvents.length) items.push({ icon: '🔄', title: `${tabEvents.length} Focus Interruption${tabEvents.length > 1 ? 's' : ''}`, detail: `Candidate left the exam window ${tabEvents.length} time(s).` });
    if (devTools.length) items.push({ icon: '🔧', title: `DevTools Activity (${devTools.length}×)`, detail: 'Developer tools were detected. Possible attempt to inspect exam content.' });
    if (fsEvents.length) items.push({ icon: '⛶', title: `Fullscreen Violations (${fsEvents.length}×)`, detail: `Exited required fullscreen ${fsEvents.length} time(s). Each exit was blocked.` });
    if (clipEvents.length) items.push({ icon: '📋', title: `Clipboard Activity (${clipEvents.length}×)`, detail: 'Clipboard copy or paste events detected during exam.' });
    if (searchEv.length) items.push({ icon: '🔍', title: `Search Engine Visits (${searchEv.length}×)`, detail: `Candidate visited a search engine or AI tool ${searchEv.length} time(s).` });
    if (!items.length) items.push({ icon: '✅', title: 'No Significant Violations', detail: 'Consistent, focused behavior throughout the exam session.' });

    return { summary: narratives[risk] || narratives.Low, items };
}

function formatDuration(ms) {
    if (!ms || ms < 0) return '—';
    const s = Math.floor(ms / 1000);
    const m = Math.floor(s / 60);
    const h = Math.floor(m / 60);
    return `${String(h).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

module.exports = { computeScore, buildReport, scoreToRisk, WEIGHTS };