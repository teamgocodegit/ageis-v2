'use strict';

/**
 * WebSocket handler — real-time session score streaming to instructor dashboard.
 * Uses Redis pub/sub to fan-out updates across API instances.
 */
module.exports = async function wsHandler(fastify) {
    const Redis = require('ioredis');

    // Separate Redis subscriber (ioredis can't subscribe AND do regular commands)
    const subscriber = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');

    // Track active WS connections: sessionId → Set<socket>
    const connections = new Map();

    // Subscribe to AEGIS score update channel
    subscriber.subscribe('aegis:score:updates', (err) => {
        if (err) fastify.log.error({ err }, 'WebSocket subscriber error');
    });

    subscriber.on('message', (channel, message) => {
        if (channel !== 'aegis:score:updates') return;
        try {
            const update = JSON.parse(message);
            const { session_id } = update;
            const sockets = connections.get(session_id);
            if (!sockets) return;
            const payload = JSON.stringify(update);
            for (const socket of sockets) {
                if (socket.readyState === 1) { // OPEN
                    socket.send(payload);
                }
            }
        } catch (err) {
            fastify.log.warn({ err }, 'WS message dispatch error');
        }
    });

    // Exam-level WebSocket: instructor monitors all sessions in exam
    fastify.get('/ws/exams/:examId', { websocket: true }, async (socket, request) => {
        const { examId } = request.params;

        // Subscribe to all sessions in this exam
        const examKey = `exam:${examId}`;
        if (!connections.has(examKey)) connections.set(examKey, new Set());
        connections.get(examKey).add(socket);

        // Send current state of all active sessions
        try {
            const { rows } = await fastify.db.query(
                'SELECT session_id FROM sessions WHERE exam_id = $1 AND active = true',
                [examId]
            );
            const states = await Promise.all(
                rows.map(async r => {
                    const cached = await fastify.redis.get(`session:${r.session_id}:state`);
                    return cached ? JSON.parse(cached) : null;
                })
            );
            socket.send(JSON.stringify({
                type: 'INITIAL_STATE',
                exam_id: examId,
                sessions: states.filter(Boolean)
            }));
        } catch (err) {
            fastify.log.error({ err }, 'WS initial state error');
        }

        socket.on('close', () => {
            const sockets = connections.get(examKey);
            if (sockets) sockets.delete(socket);
        });
    });

    // Session-level WebSocket: live score for one student
    fastify.get('/ws/sessions/:sessionId', { websocket: true }, async (socket, request) => {
        const { sessionId } = request.params;

        if (!connections.has(sessionId)) connections.set(sessionId, new Set());
        connections.get(sessionId).add(socket);

        // Send current state immediately
        try {
            const cached = await fastify.redis.get(`session:${sessionId}:state`);
            if (cached) {
                socket.send(JSON.stringify({ type: 'CURRENT_STATE', ...JSON.parse(cached) }));
            }
        } catch (err) {
            fastify.log.error({ err }, 'WS session state error');
        }

        socket.on('close', () => {
            const sockets = connections.get(sessionId);
            if (sockets) sockets.delete(socket);
        });
    });

    // Helper used by worker to publish updates
    fastify.decorate('publishScoreUpdate', async (sessionId, update) => {
        const payload = JSON.stringify({ session_id: sessionId, ...update, type: 'SCORE_UPDATE' });
        await fastify.redis.publish('aegis:score:updates', payload);

        // Also publish to exam-level subscribers
        const session = await fastify.db.query('SELECT exam_id FROM sessions WHERE session_id = $1', [sessionId]);
        if (session.rows.length) {
            const examKey = `exam:${session.rows[0].exam_id}`;
            const examSockets = connections.get(examKey);
            if (examSockets) {
                for (const socket of examSockets) {
                    if (socket.readyState === 1) socket.send(payload);
                }
            }
        }
    });
};