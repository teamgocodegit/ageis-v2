'use strict';

require('dotenv').config({ path: '../backend/.env' });

const pino = require('pino');
const log = pino({ transport: { target: 'pino-pretty', options: { colorize: true } } });

const Redis = require('ioredis');
const { Pool } = require('pg');

const redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
const publisher = new Redis(process.env.REDIS_URL || 'redis://localhost:6379');
const db = new Pool({ connectionString: process.env.DATABASE_URL });

const { processEventBatch } = require('./processor');

const QUEUE_KEY = 'aegis:events:queue';
const POLL_INTERVAL = 500; // ms
let running = true;

async function loop() {
    log.info('AEGIS Worker started — listening on queue');

    while (running) {
        try {
            // BRPOP blocks for up to 1s then returns null
            const item = await redis.brpop(QUEUE_KEY, 1);
            if (!item) continue;

            const [, raw] = item;
            const batch = JSON.parse(raw);

            log.debug({ session_id: batch.session_id, count: batch.events.length }, 'Processing batch');

            const result = await processEventBatch(db, redis, publisher, batch);

            log.info({
                session_id: batch.session_id,
                score: result.score,
                risk: result.risk,
                violations: result.processed
            }, 'Batch processed');

        } catch (err) {
            if (err.message && err.message.includes('Connection is closed')) {
                log.warn('Redis disconnected — retrying');
                await sleep(2000);
            } else {
                log.error({ err }, 'Worker error');
                await sleep(POLL_INTERVAL);
            }
        }
    }
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

process.on('SIGTERM', () => { running = false; log.info('Worker shutting down'); });
process.on('SIGINT', () => { running = false; log.info('Worker shutting down'); });

loop().catch(err => { log.error({ err }, 'Fatal worker error'); process.exit(1); });