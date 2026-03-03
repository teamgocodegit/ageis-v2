'use strict';

const { v4: uuidv4 } = require('uuid');

/**
 * LTI 1.3 Integration
 * Handles OIDC login initiation and launch token validation.
 * Full LTI 1.3 requires JWKS key verification from the LMS.
 */
module.exports = async function ltiRoutes(fastify) {

    // POST /lti/launch — Primary LTI 1.3 launch endpoint
    // The LMS POSTs a signed id_token JWT here after OIDC login
    fastify.post('/launch', async (request, reply) => {
        const { id_token, state } = request.body || {};

        if (!id_token) {
            return reply.code(400).send({ error: 'Missing id_token' });
        }

        let claims;
        try {
            // In production: verify signature against LMS JWKS endpoint
            // For local dev: decode without verification
            const [, payloadB64] = id_token.split('.');
            claims = JSON.parse(Buffer.from(payloadB64, 'base64url').toString());
        } catch (err) {
            return reply.code(400).send({ error: 'Invalid id_token format' });
        }

        // Extract LTI claims
        const sub = claims.sub;                           // student pseudonymous ID
        const context_id = claims['https://purl.imsglobal.org/spec/lti/claim/context']?.id;
        const resource_id = claims['https://purl.imsglobal.org/spec/lti/claim/resource_link']?.id;
        const deployment_id = claims['https://purl.imsglobal.org/spec/lti/claim/deployment_id'];
        const iss = claims.iss;

        if (!sub || !resource_id) {
            return reply.code(400).send({ error: 'Missing required LTI claims' });
        }

        // Look up exam by resource_link_id
        const { rows: examRows } = await request.server.db.query(
            `SELECT * FROM exams
       WHERE metadata->>'lti_resource_link_id' = $1
       LIMIT 1`,
            [resource_id]
        );

        if (!examRows.length) {
            // No exam configured for this resource — return configuration instructions
            return reply.code(404).send({
                error: 'No AEGIS exam configured for this LMS resource link',
                resource_link_id: resource_id,
                hint: 'Configure this exam in the AEGIS instructor dashboard first.'
            });
        }

        const exam = examRows[0];
        const session_id = uuidv4();

        // Create session
        await request.server.db.query(
            `INSERT INTO sessions
         (session_id, exam_id, student_token, start_time, active,
          integrity_score, risk_level, violation_count, metadata)
       VALUES ($1,$2,$3,NOW(),true,100,'Low',0,$4)`,
            [
                session_id,
                exam.exam_id,
                sub,
                JSON.stringify({ lti_sub: sub, context_id, deployment_id, iss })
            ]
        );

        // Issue short-lived session JWT for extension
        const aegis_token = fastify.jwt.sign(
            { session_id, exam_id: exam.exam_id, risk_profile: exam.risk_profile },
            { expiresIn: '4h' }
        );

        // Redirect to exam URL with token in query param
        const examUrl = exam.metadata?.exam_url;
        if (examUrl) {
            return reply.redirect(302, `${examUrl}?aegis_token=${aegis_token}&session_id=${session_id}`);
        }

        return { session_id, aegis_token, exam: { name: exam.name } };
    });

    // GET /lti/oidc/login — OIDC login initiation (step 1 of LTI 1.3 launch)
    fastify.get('/oidc/login', async (request, reply) => {
        const { iss, login_hint, target_link_uri, lti_message_hint } = request.query;

        const state = uuidv4();
        const nonce = uuidv4();

        // Store state in Redis for validation
        await request.server.redis.setex(`lti:state:${state}`, 300, JSON.stringify({ iss, nonce, login_hint }));

        const lmsAuthUrl = process.env.LTI_AUTH_URL;
        const params = new URLSearchParams({
            scope: 'openid',
            response_type: 'id_token',
            client_id: process.env.LTI_CLIENT_ID,
            redirect_uri: `${process.env.API_BASE_URL || 'http://localhost:3001'}/lti/launch`,
            login_hint,
            state,
            nonce,
            response_mode: 'form_post',
            prompt: 'none',
            lti_message_hint: lti_message_hint || ''
        });

        return reply.redirect(302, `${lmsAuthUrl}?${params}`);
    });

    // GET /.well-known/jwks.json — Public JWKS for LMS to verify our tokens
    fastify.get('/.well-known/jwks.json', async () => {
        // In production: serve actual public JWK
        return {
            keys: [
                {
                    kty: 'oct',
                    use: 'sig',
                    alg: 'HS256',
                    kid: 'aegis-v3-key-1',
                    note: 'Replace with actual RSA public key in production'
                }
            ]
        };
    });
};