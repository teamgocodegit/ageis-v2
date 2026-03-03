/**
 * AEGIS v3 — Background Service Worker
 * Handles session registry, message routing, cloud sync, and tab monitoring.
 */

import { BackendClient } from '../api/backend_client.js';

const sessions = new Map();
const HEARTBEAT_ALARM = 'aegis_heartbeat';
const SYNC_ALARM = 'aegis_sync';
const HEARTBEAT_INTERVAL = 0.5; // minutes

// ── Alarm Setup ───────────────────────────────────────────────────────────────

chrome.runtime.onInstalled.addListener(() => {
    chrome.alarms.create(HEARTBEAT_ALARM, { periodInMinutes: HEARTBEAT_INTERVAL });
    chrome.alarms.create(SYNC_ALARM, { periodInMinutes: 1 });
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
    if (alarm.name === HEARTBEAT_ALARM) await checkHeartbeats();
    if (alarm.name === SYNC_ALARM) await syncPendingEvents();
});

// ── Heartbeat Check ───────────────────────────────────────────────────────────

async function checkHeartbeats() {
    for (const [tabId, session] of sessions) {
        if (!session.active) continue;
        try {
            const response = await chrome.tabs.sendMessage(tabId, { type: 'HEARTBEAT_PING' });
            if (response?.alive) {
                session.lastHeartbeat = Date.now();
            } else {
                handleHeartbeatMiss(tabId, session);
            }
        } catch {
            handleHeartbeatMiss(tabId, session);
        }
    }
}

function handleHeartbeatMiss(tabId, session) {
    session.missedHeartbeats = (session.missedHeartbeats || 0) + 1;
    if (session.missedHeartbeats >= 2) {
        session.flags.monitoringGap = true;
        session.events.push({
            type: 'MONITORING_GAP',
            severity: 'high',
            timestamp: Date.now(),
            meta: { missed: session.missedHeartbeats }
        });
    }
}

// ── Cloud Sync ────────────────────────────────────────────────────────────────

async function syncPendingEvents() {
    for (const [tabId, session] of sessions) {
        if (!session.pendingSync || session.pendingSync.length === 0) continue;
        if (!session.sessionId) continue;

        const batch = [...session.pendingSync];
        session.pendingSync = [];

        try {
            await BackendClient.postEvents(session.sessionId, batch);
        } catch {
            // Re-queue on failure
            session.pendingSync.unshift(...batch);
        }
    }
}

// ── Session Factory ───────────────────────────────────────────────────────────

function makeSession(examTabId, sessionId, tab, riskProfile = {}) {
    return {
        sessionId,
        examTabId,
        active: true,
        startTime: Date.now(),
        endTime: null,
        integrityScore: 100,
        riskLevel: 'Low',
        violationCount: 0,
        escalationLevel: 0,
        scores: { digital: 100, environmental: 100, behavioral: 100 },
        events: [],
        pendingSync: [],
        flags: { devToolsDetected: false, monitoringGap: false },
        missedHeartbeats: 0,
        lastHeartbeat: Date.now(),
        riskProfile,
        metadata: { url: tab?.url || '', title: tab?.title || '' }
    };
}

// ── Message Router ────────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    const contentTabId = sender.tab?.id;

    switch (msg.type) {

        case 'SESSION_START': {
            const { examTabId, examTab, riskProfile } = msg;
            if (!examTabId) { respond({ error: 'no_exam_tab_id' }); return true; }

            const sessionId = generateId();
            const session = makeSession(examTabId, sessionId, examTab, riskProfile);
            sessions.set(examTabId, session);

            chrome.tabs.sendMessage(examTabId, { type: 'SESSION_STARTED', sessionId, riskProfile })
                .catch(() => { });

            respond({ success: true, sessionId });
            return true;
        }

        case 'SESSION_END': {
            const { examTabId } = msg;
            const session = sessions.get(examTabId);
            if (session) {
                session.active = false;
                session.endTime = Date.now();
                chrome.tabs.sendMessage(examTabId, { type: 'SESSION_ENDED' }).catch(() => { });
                // Final sync
                syncPendingEvents();
            }
            respond({ success: true });
            return true;
        }

        case 'SESSION_START_FROM_LTI': {
            // Auto-start triggered by session_validator detecting aegis_token in URL
            const { examTabId, sessionId, riskProfile } = msg;
            const tab = { url: msg.url || '', title: '' };
            const session = makeSession(examTabId, sessionId, tab, riskProfile);
            sessions.set(examTabId, session);
            respond({ success: true, sessionId });
            return true;
        }

        case 'SCORE_UPDATE': {
            const session = sessions.get(contentTabId);
            if (session) {
                session.integrityScore = msg.integrityScore;
                session.riskLevel = msg.riskLevel;
                session.violationCount = msg.violationCount;
                session.escalationLevel = msg.escalationLevel;
                session.scores = { ...session.scores, ...msg.scores };
            }
            respond({ success: true });
            return true;
        }

        case 'LOG_VIOLATION': {
            const session = sessions.get(contentTabId);
            if (session) {
                const event = {
                    ...msg.event,
                    sessionId: session.sessionId,
                    timestamp: msg.event.timestamp || Date.now()
                };
                session.events.push(event);
                session.pendingSync.push({
                    event_type: event.type,
                    severity: event.severity || 'medium',
                    relative_ms: event.timestamp - session.startTime,
                    absolute_timestamp: event.timestamp,
                    metadata: event.meta || {},
                    penalty_score: event.penalty || 0,
                    dimension: event.dimension || 'digital'
                });
                session.violationCount = msg.violationCount ?? session.violationCount;
            }
            respond({ success: true });
            return true;
        }

        case 'FLAG_UPDATE': {
            const session = sessions.get(contentTabId);
            if (session) session.flags = { ...session.flags, ...msg.flags };
            respond({ success: true });
            return true;
        }

        case 'GET_SESSION': {
            respond({ session: sessions.get(msg.examTabId) || null });
            return true;
        }

        case 'GET_ALL_SESSIONS': {
            respond({ sessions: Array.from(sessions.values()) });
            return true;
        }

        case 'OPEN_DASHBOARD': {
            chrome.tabs.create({ url: chrome.runtime.getURL('ui/dashboard.html') });
            respond({ success: true });
            return true;
        }

        case 'SEARCH_ENGINE_DETECTED': {
            // Service worker received search engine URL from tab query
            const session = sessions.get(msg.examTabId);
            if (session) {
                session.events.push({
                    type: 'SEARCH_ENGINE_VISIT',
                    severity: 'critical',
                    timestamp: Date.now(),
                    meta: { domain: msg.domain }
                });
            }
            respond({ success: true });
            return true;
        }

        default:
            respond({ error: 'unknown_type' });
            return true;
    }
});

// ── Tab Activation — Search Engine Detection ──────────────────────────────────

const SEARCH_DOMAINS = [
    'google.com', 'bing.com', 'duckduckgo.com', 'yahoo.com',
    'chatgpt.com', 'claude.ai', 'perplexity.ai', 'gemini.google.com',
    'wolframalpha.com', 'chegg.com', 'coursehero.com', 'quizlet.com'
];

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
    // Check if any exam session tab just lost focus
    for (const [examTabId, session] of sessions) {
        if (!session.active || examTabId === tabId) continue;

        // The exam tab is no longer active — check what the new active tab is
        setTimeout(async () => {
            try {
                const tab = await chrome.tabs.get(tabId);
                if (!tab.url) return;
                const url = new URL(tab.url);
                const domain = url.hostname.replace(/^www\./, '');
                if (SEARCH_DOMAINS.some(d => domain === d || domain.endsWith('.' + d))) {
                    // Signal content script on exam tab
                    chrome.tabs.sendMessage(examTabId, {
                        type: 'SEARCH_ENGINE_DETECTED',
                        domain
                    }).catch(() => { });
                }
            } catch { }
        }, 500);
    }
});

// ── Tab Closed ────────────────────────────────────────────────────────────────

chrome.tabs.onRemoved.addListener((tabId) => {
    const session = sessions.get(tabId);
    if (session) {
        session.active = false;
        session.endTime = Date.now();
    }
});

// ── Helpers ───────────────────────────────────────────────────────────────────

function generateId() {
    return 'aegis_' + Date.now() + '_' + Math.random().toString(36).slice(2, 9);
}