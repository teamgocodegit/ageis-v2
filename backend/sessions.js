'use strict';

const { v4: uuidv4 } = require('uuid');
const { computeScore } = require('../scoring/engine');

module.exports = async function sessionsRoutes(fastify) {

    // POST /api/v1/sessions — Create a new exam session
    fastify.post('/sessions', {
        schema: {
            body: {
                type: 'object',
                required: ['exam_id', 'student_token'],
                properties: {
                    exam_id: { type: 'string' },
                    student_token: { type: 'string' },
                    metadata: { type: 'object' }
                }
            }
        }
    }, async (request, reply) => {
        const { exam_id, student_token, metadata = {} } = request.body;
        const session_id = uuidv4();
        const now = new Date();

        const { rows } = await request.server.db.query(
            `INSERT INTO sessions
         (session_id, exam_id, student_token, start_time, active,
          integrity_score, risk_level, violation_count, metadata)
       VALUES ($1,$2,$3,$4,true,100,'Low',0,$5)
       RETURNING *`,
            [session_id, exam_id, student_token, now, JSON.stringify(metadata)]
        );

        // Seed initial Redis state
        await request.server.redis.setex(
            `session:${session_id}:state`,
            7200,
            JSON.stringify({
                session_id,
                integrity_score: 100,
                risk_level: 'Low',
                violation_count: 0,
                escalation_level: 0,
                scores: { digital: 100, environmental: 100, behavioral: 100 },
                active: true,
                start_time: now.toISOString()
            })
        );

        return reply.code(201).send({ session_id, session: rows[0] });
    });

    // GET /api/v1/sessions/:id — Get session detail
    fastify.get('/sessions/:id', async (request, reply) => {
        const { id } = request.params;

        // Check Redis cache first for live sessions
        const cached = await request.server.redis.get(`session:${id}:state`);
        if (cached) {
            const state = JSON.parse(cached);
            const { rows } = await request.server.db.query(
                'SELECT * FROM sessions WHERE session_id = $1', [id]
            );
            if (!rows.length) return reply.code(404).send({ error: 'Session not found' });
            return { session: rows[0], live_state: state };
        }

        const { rows } = await request.server.db.query(
            'SELECT * FROM sessions WHERE session_id = $1', [id]
        );
        if (!rows.length) return reply.code(404).send({ error: 'Session not found' });
        return { session: rows[0] };
    });

    // GET /api/v1/sessions/:id/timeline — Reconstructed event timeline
    fastify.get('/sessions/:id/timeline', async (request, reply) => {
        const { id } = request.params;

        const sessionResult = await request.server.db.query(
            'SELECT * FROM sessions WHERE session_id = $1', [id]
        );
        if (!sessionResult.rows.length) {
            return reply.code(404).send({ error: 'Session not found' });
        }
        const session = sessionResult.rows[0];

        const eventsResult = await request.server.db.query(
            `SELECT * FROM session_events
       WHERE session_id = $1
       ORDER BY absolute_timestamp ASC`,
            [id]
        );

        const startTime = new Date(session.start_time).getTime();
        const timeline = eventsResult.rows.map(ev => {
            const ts = new Date(ev.absolute_timestamp).getTime();
            const offsetMs = ts - startTime;
            const totalSec = Math.floor(offsetMs / 1000);
            const h = Math.floor(totalSec / 3600);
            const m = Math.floor((totalSec % 3600) / 60);
            const s = totalSec % 60;
            const elapsed = [h, m, s].map(n => String(n).padStart(2, '0')).join(':');
            return {
                elapsed,
                offset_ms: offsetMs,
                event_type: ev.event_type,
                severity: ev.severity,
                penalty_score: ev.penalty_score,
                metadata: ev.metadata,
                absolute_timestamp: ev.absolute_timestamp
            };
        });

        // Prepend exam start
        timeline.unshift({
            elapsed: '00:00:00',
            offset_ms: 0,
            event_type: 'EXAM_STARTED',
            severity: 'info',
            penalty_score: 0,
            metadata: { url: session.metadata?.url },
            absolute_timestamp: session.start_time
        });

        if (!session.active && session.end_time) {
            const endOffsetMs = new Date(session.end_time).getTime() - startTime;
            const totalSec = Math.floor(endOffsetMs / 1000);
            const h = Math.floor(totalSec / 3600);
            const m = Math.floor((totalSec % 3600) / 60);
            const s = totalSec % 60;
            timeline.push({
                elapsed: [h, m, s].map(n => String(n).padStart(2, '0')).join(':'),
                offset_ms: endOffsetMs,
                event_type: 'EXAM_ENDED',
                severity: 'info',
                penalty_score: 0,
                metadata: { final_score: session.integrity_score, risk_level: session.risk_level },
                absolute_timestamp: session.end_time
            });
        }

        return { session_id: id, start_time: session.start_time, timeline };
    });

    // PATCH /api/v1/sessions/:id/end — End a session
    fastify.patch('/sessions/:id/end', async (request, reply) => {
        const { id } = request.params;
        const now = new Date();

        // Pull final state from Redis
        const cached = await request.server.redis.get(`session:${id}:state`);
        const state = cached ? JSON.parse(cached) : {};

        const { rows } = await request.server.db.query(
            `UPDATE sessions SET
         active = false,
         end_time = $1,
         integrity_score = $2,
         risk_level = $3,
         violation_count = $4
       WHERE session_id = $5
       RETURNING *`,
            [
                now,
                state.integrity_score ?? 100,
                state.risk_level ?? 'Low',
                state.violation_count ?? 0,
                id
            ]
        );

        if (!rows.length) return reply.code(404).send({ error: 'Session not found' });

        // Mark Redis state inactive
        if (cached) {
            const updated = { ...state, active: false, end_time: now.toISOString() };
            await request.server.redis.setex(`session:${id}:state`, 7200, JSON.stringify(updated));
        }

        return { session: rows[0] };
    });

    // GET /api/v1/exams/:examId/sessions — All sessions for an exam
    fastify.get('/exams/:examId/sessions', async (request, reply) => {
        const { examId } = request.params;
        const { rows } = await request.server.db.query(
            `SELECT s.*,
        (SELECT COUNT(*) FROM session_events WHERE session_id = s.session_id) as event_count
       FROM sessions s
       WHERE s.exam_id = $1
       ORDER BY s.start_time DESC`,
            [examId]
        );
        return { sessions: rows };
    });
};