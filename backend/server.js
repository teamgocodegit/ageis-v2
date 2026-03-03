'use strict';

require('dotenv').config();

const fastify = require('fastify')({
    logger: {
        level: process.env.NODE_ENV === 'production' ? 'info' : 'debug',
        transport: process.env.NODE_ENV !== 'production'
            ? { target: 'pino-pretty', options: { colorize: true } }
            : undefined
    }
});

const { Pool } = require('pg');
const Redis = require('ioredis');

// ── Database & Redis ──────────────────────────────────────────────────────────

const db = new Pool({ connectionString: process.env.DATABASE_URL });
const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');

redis.on('error', (err) => fastify.log.error({ err }, 'Redis connection error'));

// Attach to fastify instance so routes can access via request.server
fastify.decorate('db', db);
fastify.decorate('redis', redis);

// ── Plugins ───────────────────────────────────────────────────────────────────

fastify.register(require('@fastify/cors'), {
    origin: (process.env.ALLOWED_ORIGINS || '').split(',').filter(Boolean),
    credentials: true
});

fastify.register(require('@fastify/jwt'), {
    secret: process.env.JWT_SECRET || 'aegis_dev_secret_change_in_prod'
});

fastify.register(require('@fastify/websocket'));

// ── Routes ────────────────────────────────────────────────────────────────────

fastify.register(require('./routes/sessions'), { prefix: '/api/v1' });
fastify.register(require('./routes/events'), { prefix: '/api/v1' });
fastify.register(require('./routes/reports'), { prefix: '/api/v1' });
fastify.register(require('./routes/exams'), { prefix: '/api/v1' });
fastify.register(require('./routes/lti'), { prefix: '/lti' });
fastify.register(require('./websocket/handler'));

// ── Health ────────────────────────────────────────────────────────────────────

fastify.get('/health', async () => {
    const dbOk = await db.query('SELECT 1').then(() => true).catch(() => false);
    const redisOk = await redis.ping().then(() => true).catch(() => false);
    return { status: 'ok', db: dbOk, redis: redisOk, ts: new Date().toISOString() };
});

// ── Start ─────────────────────────────────────────────────────────────────────

const start = async () => {
    try {
        await fastify.listen({ port: parseInt(process.env.PORT || '3001'), host: '0.0.0.0' });
        fastify.log.info(`AEGIS API running on port ${process.env.PORT || 3001}`);
    } catch (err) {
        fastify.log.error(err);
        process.exit(1);
    }
};

start();

module.exports = fastify;