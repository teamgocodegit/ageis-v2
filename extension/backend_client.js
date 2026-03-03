/**
 * AEGIS v3 — Backend API Client
 * Handles all communication between the extension and the cloud API.
 */

const API_BASE = 'http://localhost:3001/api/v1';

export const BackendClient = {

    async postEvents(sessionId, events) {
        const resp = await fetch(`${API_BASE}/sessions/${sessionId}/events`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ events })
        });
        if (!resp.ok) throw new Error(`Events POST failed: ${resp.status}`);
        return resp.json();
    },

    async getSession(sessionId) {
        const resp = await fetch(`${API_BASE}/sessions/${sessionId}`);
        if (!resp.ok) throw new Error(`Session GET failed: ${resp.status}`);
        return resp.json();
    },

    async endSession(sessionId) {
        const resp = await fetch(`${API_BASE}/sessions/${sessionId}/end`, {
            method: 'PATCH'
        });
        if (!resp.ok) throw new Error(`Session end failed: ${resp.status}`);
        return resp.json();
    },

    async validateToken(token) {
        const resp = await fetch(`${API_BASE.replace('/api/v1', '')}/lti/validate`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token })
        });
        if (!resp.ok) throw new Error(`Token validation failed: ${resp.status}`);
        return resp.json();
    }
};