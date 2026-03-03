'use strict';

const WEIGHTS = require('./weights');
const REPEAT_MULT = { 1: 1.0, 2: 1.3, 3: 1.6, 4: 2.0, 5: 2.5 };
const RISK_THRESHOLDS = [
    { min: 80, level: 'Low' },
    { min: 60, level: 'Moderate' },
    { min: 40, level: 'High' },
    { min: 0, level: 'Critical' }
];

/**
 * Process a batch of events for a session.
 * - Retrieves current session state from Redis
 * - Applies penalties from new events
 * - Updates Redis state
 * - Writes score log to PostgreSQL
 * - Publishes WebSocket update
 */
async function processEventBatch(db, redis, publisher, batch) {
    const { session_id, events } = batch;

    // Load current session state from Redis
    const stateKey = `session:${session_id}:state`;
    const cachedRaw = await redis.get(stateKey);
    let state = cachedRaw
        ? JSON.parse(cachedRaw)
        : {
            session_id,
            integrity_score: 100,
            risk_level: 'Low',
            violation_count: 0,
            escalation_level: 0,
            scores: { digital: 100, environmental: 100, behavioral: 100 },
            type_counts: {},
            active: true
        };

    const typeCounts = state.type_counts || {};
    const dimScores = { ...state.scores };

    let processed = 0;

    for (const ev of events) {
        const def = WEIGHTS[ev.event_type];
        if (!def) continue;

        typeCounts[ev.event_type] = (typeCounts[ev.event_type] || 0) + 1;
        const count = typeCounts[ev.event_type];
        const mult = REPEAT_MULT[Math.min(count, 5)] || 2.5;
        const penalty = Math.min(def.base * mult, 30);

        dimScores[def.dim] = Math.max(0, dimScores[def.dim] - penalty);
        state.violation_count++;
        state.escalation_level++;
        processed++;
    }

    // Recompute composite score
    const raw =
        dimScores.digital * 0.45 +
        dimScores.environmental * 0.30 +
        dimScores.behavioral * 0.25;

    const score = Math.round(Math.max(0, Math.min(100, raw)));
    const risk = scoreToRisk(score);

    state.integrity_score = score;
    state.risk_level = risk;
    state.scores = dimScores;
    state.type_counts = typeCounts;

    // Persist updated state to Redis (TTL 2h)
    await redis.setex(stateKey, 7200, JSON.stringify(state));

    // Write score log entry to PostgreSQL
    await db.query(
        `INSERT INTO score_log (session_id, integrity_score, risk_level, dim_scores)
     VALUES ($1,$2,$3,$4)`,
        [session_id, score, risk, JSON.stringify(dimScores)]
    );

    // Update session record in PostgreSQL
    await db.query(
        `UPDATE sessions SET
       integrity_score = $1,
       risk_level = $2,
       violation_count = $3,
       escalation_level = $4,
       scores = $5
     WHERE session_id = $6`,
        [score, risk, state.violation_count, state.escalation_level, JSON.stringify(dimScores), session_id]
    );

    // Publish WebSocket update via Redis pub/sub
    await publisher.publish('aegis:score:updates', JSON.stringify({
        type: 'SCORE_UPDATE',
        session_id,
        integrity_score: score,
        risk_level: risk,
        violation_count: state.violation_count,
        escalation_level: state.escalation_level,
        scores: dimScores,
        updated_at: new Date().toISOString()
    }));

    return { score, risk, processed };
}

function scoreToRisk(score) {
    for (const { min, level } of RISK_THRESHOLDS) {
        if (score >= min) return level;
    }
    return 'Critical';
}

module.exports = { processEventBatch };