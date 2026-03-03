'use strict';

const { v4: uuidv4 } = require('uuid');

module.exports = async function eventsRoutes(fastify) {

    // POST /api/v1/sessions/:id/events — Batch event ingest from extension
    fastify.post('/sessions/:id/events', {
        schema: {
            body: {
                type: 'object',
                required: ['events'],
                properties: {
                    events: {
                        type: 'array',
                        items: {
                            type: 'object',
                            required: ['event_type', 'absolute_timestamp'],
                            properties: {
                                event_type: { type: 'string' },
                                severity: { type: 'string' },
                                relative_ms: { type: 'number' },
                                absolute_timestamp: { type: 'number' },
                                metadata: { type: 'object' },
                                penalty_score: { type: 'number' },
                                dimension: { type: 'string' },
                                multiplier: { type: 'number' },
                                repeat_count: { type: 'number' }
                            }
                        }
                    }
                }
            }
        }
    }, async (request, reply) => {
        const { id: session_id } = request.params;
        const { events } = request.body;

        if (!events.length) return reply.code(202).send({ batch_id: uuidv4(), processed: 0 });

        // Validate session exists
        const sessionCheck = await request.server.db.query(
            'SELECT session_id, active FROM sessions WHERE session_id = $1', [session_id]
        );
        if (!sessionCheck.rows.length) {
            return reply.code(404).send({ error: 'Session not found' });
        }

        const batch_id = uuidv4();

        // Bulk insert events
        const values = events.map((ev, i) => {
            const base = i * 8;
            return `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8})`;
        }).join(',');

        const params = events.flatMap(ev => [
            session_id,
            ev.event_type,
            ev.severity || 'medium',
            ev.relative_ms || 0,
            new Date(ev.absolute_timestamp),
            JSON.stringify(ev.metadata || {}),
            ev.penalty_score || 0,
            ev.dimension || 'digital'
        ]);

        await request.server.db.query(
            `INSERT INTO session_events
         (session_id, event_type, severity, relative_ms, absolute_timestamp, metadata, penalty_score, dimension)
       VALUES ${values}`,
            params
        );

        // Push to Redis queue for async worker processing
        await request.server.redis.lpush(
            'aegis:events:queue',
            JSON.stringify({ batch_id, session_id, events, queued_at: Date.now() })
        );

        return reply.code(202).send({ batch_id, processed: events.length });
    });

    // GET /api/v1/sessions/:id/events — Get all events for session
    fastify.get('/sessions/:id/events', async (request, reply) => {
        const { id } = request.params;
        const { limit = 200, offset = 0 } = request.query;

        const { rows } = await request.server.db.query(
            `SELECT * FROM session_events
       WHERE session_id = $1
       ORDER BY absolute_timestamp ASC
       LIMIT $2 OFFSET $3`,
            [id, limit, offset]
        );

        const { rows: countRows } = await request.server.db.query(
            'SELECT COUNT(*) FROM session_events WHERE session_id = $1', [id]
        );

        return { events: rows, total: parseInt(countRows[0].count), limit, offset };
    });
};