/**
 * AEGIS v2 — Background Service Worker
 *
 * FIX: Session is now stored under examTabId, which the popup explicitly
 * passes with every SESSION_START message. Popup pages have no sender.tab,
 * so we never use sender.tab?.id for session keying.
 */

// ─── Session Registry ─────────────────────────────────────────────────────────

const sessions = new Map(); // examTabId (number) → sessionRecord

function makeSession(examTabId, sessionId, tab) {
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
    flags: { cameraPresent: false, devToolsDetected: false, fullscreenActive: false },
    metadata: { url: tab?.url || '', title: tab?.title || '' }
  };
}

// ─── Message Router ───────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  // Content scripts send from their tab — use sender.tab.id
  // Popup/dashboard send without a tab — use msg.examTabId
  const contentTabId = sender.tab?.id;

  switch (msg.type) {

    // ── Popup → Background: start a new session on a specific tab
    case 'SESSION_START': {
      const { examTabId, examTab } = msg;
      if (!examTabId) { respond({ error: 'no_exam_tab_id' }); return true; }

      const sessionId = generateId();
      const session = makeSession(examTabId, sessionId, examTab);
      sessions.set(examTabId, session);

      // Signal content script on exam tab to begin monitoring
      chrome.tabs.sendMessage(examTabId, { type: 'SESSION_STARTED', sessionId })
        .catch(() => { /* content script may not be ready on some pages */ });

      respond({ success: true, sessionId });
      return true;
    }

    // ── Popup → Background: end the session
    case 'SESSION_END': {
      const { examTabId } = msg;
      const session = sessions.get(examTabId);
      if (session) {
        session.active = false;
        session.endTime = Date.now();
        chrome.tabs.sendMessage(examTabId, { type: 'SESSION_ENDED' }).catch(() => {});
      }
      respond({ success: true });
      return true;
    }

    // ── Content script → Background: push live score update
    case 'SCORE_UPDATE': {
      // contentTabId is reliable here (message from content script)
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

    // ── Content script → Background: log a violation event
    case 'LOG_VIOLATION': {
      const session = sessions.get(contentTabId);
      if (session) {
        const event = {
          ...msg.event,
          sessionId: session.sessionId,
          timestamp: msg.event.timestamp || Date.now()
        };
        session.events.push(event);
        // Mirror violation count
        session.violationCount = msg.violationCount ?? session.violationCount;
      }
      respond({ success: true });
      return true;
    }

    // ── Content script → Background: flag update (camera, devtools)
    case 'FLAG_UPDATE': {
      const session = sessions.get(contentTabId);
      if (session) session.flags = { ...session.flags, ...msg.flags };
      respond({ success: true });
      return true;
    }

    // ── Popup/Dashboard → Background: get session for a specific tab
    case 'GET_SESSION': {
      const session = sessions.get(msg.examTabId) || null;
      respond({ session });
      return true;
    }

    // ── Dashboard → Background: get all sessions
    case 'GET_ALL_SESSIONS': {
      respond({ sessions: Array.from(sessions.values()) });
      return true;
    }

    // ── Popup → Background: open dashboard
    case 'OPEN_DASHBOARD': {
      chrome.tabs.create({ url: chrome.runtime.getURL('ui/dashboard.html') });
      respond({ success: true });
      return true;
    }

    default:
      respond({ error: 'unknown_type' });
      return true;
  }
});

// ─── Tab Lifecycle ────────────────────────────────────────────────────────────

chrome.tabs.onRemoved.addListener((tabId) => {
  const session = sessions.get(tabId);
  if (session) {
    session.active = false;
    session.endTime = Date.now();
    // Keep session record for report retrieval, but mark inactive
  }
});

// ─── Helpers ──────────────────────────────────────────────────────────────────

function generateId() {
  return 'aegis_' + Date.now() + '_' + Math.random().toString(36).slice(2, 9);
}
