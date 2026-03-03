/**
 * AEGIS v3 — Session Validator
 * Detects aegis_token in URL on page load and auto-starts monitoring.
 * Used for LMS/LTI launch flows where the student doesn't use the popup.
 */

(function () {
    'use strict';

    const SESSION_VALIDATOR_KEY = 'aegis_validated_session';

    async function detectAndValidate() {
        const params = new URLSearchParams(window.location.search);
        const token = params.get('aegis_token');
        const sessionId = params.get('session_id');

        if (!token || !sessionId) return;

        // Avoid re-validating the same session on navigation within same page
        const stored = sessionStorage.getItem(SESSION_VALIDATOR_KEY);
        if (stored === sessionId) return;

        try {
            // Decode JWT payload (without verification — extension can't verify RS256)
            const [, payloadB64] = token.split('.');
            const claims = JSON.parse(atob(payloadB64.replace(/-/g, '+').replace(/_/g, '/')));

            if (claims.session_id !== sessionId) {
                console.warn('[Aegis] Token session_id mismatch');
                return;
            }

            // Check token not expired
            if (claims.exp && claims.exp * 1000 < Date.now()) {
                console.warn('[Aegis] Aegis token expired');
                return;
            }

            sessionStorage.setItem(SESSION_VALIDATOR_KEY, sessionId);

            // Inform service worker of LTI-initiated session
            chrome.runtime.sendMessage({
                type: 'SESSION_START_FROM_LTI',
                examTabId: null, // will be filled by SW from sender.tab.id
                sessionId,
                riskProfile: claims.risk_profile || {},
                url: window.location.href
            });

            // Wait a moment for service worker to register, then start session
            setTimeout(() => {
                if (window.AegisCoordinator) {
                    window.AegisCoordinator.startFromLti(sessionId, claims.risk_profile || {});
                }
            }, 300);

        } catch (err) {
            console.warn('[Aegis] Session validation error:', err.message);
        }
    }

    // Run on page load
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', detectAndValidate);
    } else {
        detectAndValidate();
    }

})();