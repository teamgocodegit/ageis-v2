'use strict';

const { buildReport } = require('../scoring/engine');

module.exports = async function reportsRoutes(fastify) {

    // GET /api/v1/reports/:sessionId — Full integrity report
    fastify.get('/reports/:sessionId', async (request, reply) => {
        const { sessionId } = request.params;

        const sessionResult = await request.server.db.query(
            'SELECT * FROM sessions WHERE session_id = $1', [sessionId]
        );
        if (!sessionResult.rows.length) {
            return reply.code(404).send({ error: 'Session not found' });
        }
        const session = sessionResult.rows[0];

        const eventsResult = await request.server.db.query(
            `SELECT * FROM session_events
       WHERE session_id = $1
       ORDER BY absolute_timestamp ASC`,
            [sessionId]
        );

        const scoreLogResult = await request.server.db.query(
            `SELECT integrity_score, risk_level, recorded_at
       FROM score_log
       WHERE session_id = $1
       ORDER BY recorded_at ASC`,
            [sessionId]
        );

        const report = buildReport(session, eventsResult.rows, scoreLogResult.rows);

        return { report };
    });

    // GET /api/v1/reports/:sessionId/score-chart — Score over time data
    fastify.get('/reports/:sessionId/score-chart', async (request, reply) => {
        const { sessionId } = request.params;

        const { rows } = await request.server.db.query(
            `SELECT integrity_score, risk_level, recorded_at
       FROM score_log
       WHERE session_id = $1
       ORDER BY recorded_at ASC`,
            [sessionId]
        );

        const session = await request.server.db.query(
            'SELECT start_time FROM sessions WHERE session_id = $1', [sessionId]
        );

        if (!session.rows.length) return reply.code(404).send({ error: 'Session not found' });

        const startTime = new Date(session.rows[0].start_time).getTime();
        const points = rows.map(r => ({
            offset_ms: new Date(r.recorded_at).getTime() - startTime,
            score: r.integrity_score,
            risk_level: r.risk_level
        }));

        return { session_id: sessionId, start_time: session.rows[0].start_time, points };
    });

    // DELETE /api/v1/sessions/:id — GDPR deletion
    fastify.delete('/sessions/:id', async (request, reply) => {
        const { id } = request.params;

        await request.server.db.query('DELETE FROM session_events WHERE session_id = $1', [id]);
        await request.server.db.query('DELETE FROM score_log WHERE session_id = $1', [id]);
        await request.server.db.query('DELETE FROM sessions WHERE session_id = $1', [id]);
        await request.server.redis.del(`session:${id}:state`);

        return reply.code(204).send();
    });
};