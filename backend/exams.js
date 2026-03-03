
'use strict';

const { v4: uuidv4 } = require('uuid');

module.exports = async function examsRoutes(fastify) {

    // POST /api/v1/exams — Create exam
    fastify.post('/exams', {
        schema: {
            body: {
                type: 'object',
                required: ['institution_id', 'name'],
                properties: {
                    institution_id: { type: 'string' },
                    name: { type: 'string' },
                    description: { type: 'string' },
                    duration_min: { type: 'number' },
                    risk_profile: { type: 'object' }
                }
            }
        }
    }, async (request, reply) => {
        const { institution_id, name, description = '', duration_min = 120, risk_profile = {} } = request.body;
        const exam_id = uuidv4();

        const defaultProfile = {
            digital: 0.45,
            environmental: 0.30,
            behavioral: 0.25,
            violation_threshold: 5,
            allow_camera: false
        };

        const { rows } = await request.server.db.query(
            `INSERT INTO exams (exam_id, institution_id, name, description, duration_min, risk_profile)
       VALUES ($1,$2,$3,$4,$5,$6)
       RETURNING *`,
            [exam_id, institution_id, name, description, duration_min, JSON.stringify({ ...defaultProfile, ...risk_profile })]
        );

        return reply.code(201).send({ exam: rows[0] });
    });

    // GET /api/v1/exams — List exams for institution
    fastify.get('/exams', async (request, reply) => {
        const { institution_id } = request.query;
        let query = 'SELECT * FROM exams';
        const params = [];
        if (institution_id) {
            query += ' WHERE institution_id = $1';
            params.push(institution_id);
        }
        query += ' ORDER BY created_at DESC';
        const { rows } = await request.server.db.query(query, params);
        return { exams: rows };
    });

    // GET /api/v1/exams/:id — Get exam
    fastify.get('/exams/:id', async (request, reply) => {
        const { id } = request.params;
        const { rows } = await request.server.db.query('SELECT * FROM exams WHERE exam_id = $1', [id]);
        if (!rows.length) return reply.code(404).send({ error: 'Exam not found' });
        return { exam: rows[0] };
    });

    // POST /api/v1/exams/:id/launch — Generate LTI launch token
    fastify.post('/exams/:id/launch', async (request, reply) => {
        const { id } = request.params;
        const { student_token } = request.body || {};

        const { rows } = await request.server.db.query('SELECT * FROM exams WHERE exam_id = $1', [id]);
        if (!rows.length) return reply.code(404).send({ error: 'Exam not found' });

        const exam = rows[0];
        const session_id = uuidv4();
        const now = new Date();

        // Pre-create session record
        await request.server.db.query(
            `INSERT INTO sessions
         (session_id, exam_id, student_token, start_time, active, integrity_score, risk_level, violation_count)
       VALUES ($1,$2,$3,$4,true,100,'Low',0)`,
            [session_id, id, student_token || `anon_${Date.now()}`, now]
        );

        // JWT token for the extension to auto-start
        const token = fastify.jwt.sign(
            { session_id, exam_id: id, risk_profile: exam.risk_profile },
            { expiresIn: '4h' }
        );

        return {
            session_id,
            aegis_token: token,
            exam: { name: exam.name, duration_min: exam.duration_min }
        };
    });
};