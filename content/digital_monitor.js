/**
 * AEGIS v2 — Digital Integrity Monitor
 *
 * FIXES:
 *   - NO listeners bound in constructor (all in start())
 *   - Named handler functions stored on instance → proper removeEventListener
 *   - NO history.pushState patching (permanent mutation removed)
 *   - Only ONE visibilitychange check per event (no dual-counting with blur)
 *   - DevTools: single interval stored on this._devInterval (cleaned up)
 *   - No calls to AegisRisk/AegisModel (they don't exist in v2)
 *   - Violations reported via single callback: this._report(type, meta)
 */

(function () {
  'use strict';

  class DigitalMonitor {
    constructor() {
      this._active = false;
      this._report = null; // callback (type, meta) → set by coordinator

      // Focus / switch tracking
      this._switchBuffer = [];   // timestamps of tab/window switches
      this._focusHistory = [];
      this._blurHistory = [];
      this._lastBlurTime = null;
      this._inVisibilityHide = false; // prevent double-count with blur

      // DevTools
      this._devToolsOpen = false;
      this._devInterval = null;

      // Named listeners — stored so we can removeEventListener cleanly
      this._handlers = {
        visibility: this._onVisibility.bind(this),
        blur:       this._onBlur.bind(this),
        focus:      this._onFocus.bind(this),
        keydown:    this._onKeydown.bind(this),
        beforeunload: this._onBeforeUnload.bind(this),
        copy:       this._onCopy.bind(this),
        contextmenu: this._onContextMenu.bind(this),
        fullscreen: null // fullscreen handled by EscalationEngine
      };

      // Timers
      this._blurDebounce = null;
    }

    // ── Lifecycle ─────────────────────────────────────────────────────────────

    start(reportFn) {
      if (this._active) return; // Guard against double-start
      this._active = true;
      this._report = reportFn;
      this._switchBuffer = [];
      this._focusHistory = [];
      this._blurHistory = [];
      this._devToolsOpen = false;

      // Attach all listeners
      document.addEventListener('visibilitychange', this._handlers.visibility, false);
      window.addEventListener('blur',       this._handlers.blur,       false);
      window.addEventListener('focus',      this._handlers.focus,      false);
      window.addEventListener('beforeunload', this._handlers.beforeunload, false);
      document.addEventListener('keydown',  this._handlers.keydown,   true);  // capture
      document.addEventListener('copy',     this._handlers.copy,       false);
      document.addEventListener('contextmenu', this._handlers.contextmenu, false);

      this._startDevToolsDetection();
    }

    stop() {
      this._active = false;
      clearInterval(this._devInterval);

      document.removeEventListener('visibilitychange', this._handlers.visibility, false);
      window.removeEventListener('blur',       this._handlers.blur,       false);
      window.removeEventListener('focus',      this._handlers.focus,      false);
      window.removeEventListener('beforeunload', this._handlers.beforeunload, false);
      document.removeEventListener('keydown',  this._handlers.keydown,   true);
      document.removeEventListener('copy',     this._handlers.copy,       false);
      document.removeEventListener('contextmenu', this._handlers.contextmenu, false);
    }

    // ── Event Handlers ────────────────────────────────────────────────────────

    _onVisibility() {
      if (!this._active) return;
      if (document.hidden) {
        this._inVisibilityHide = true;
        this._lastBlurTime = Date.now();
        this._recordSwitch();
        this._fire('TAB_SWITCH', { method: 'visibilitychange' });
        // Reset flag after blur event window
        setTimeout(() => { this._inVisibilityHide = false; }, 200);
      }
    }

    _onBlur() {
      if (!this._active) return;
      // Skip if visibilitychange already handled this (tab switch)
      if (this._inVisibilityHide) return;

      this._blurHistory.push(Date.now());
      this._lastBlurTime = Date.now();
      this._recordSwitch();

      // Small debounce to avoid spurious blurs during fullscreen transitions
      clearTimeout(this._blurDebounce);
      this._blurDebounce = setTimeout(() => {
        if (this._active && !document.hidden) {
          this._fire('WINDOW_BLUR', { method: 'blur' });
        }
      }, 150);
    }

    _onFocus() {
      if (!this._active) return;
      this._focusHistory.push(Date.now());
      this._checkFocusOscillation();
    }

    _onKeydown(e) {
      if (!this._active) return;

      // F12
      if (e.key === 'F12') {
        this._fire('DEVTOOLS_SHORTCUT', { key: 'F12' });
        return;
      }
      // Ctrl+Shift+I/J/C/K
      if (e.ctrlKey && e.shiftKey) {
        const key = e.key.toLowerCase();
        if (['i','j','c','k'].includes(key)) {
          this._fire('DEVTOOLS_SHORTCUT', { key: `Ctrl+Shift+${e.key}` });
          return;
        }
      }
      // Ctrl+R, F5
      if ((e.ctrlKey && e.key.toLowerCase() === 'r') || e.key === 'F5') {
        this._fire('REFRESH_ATTEMPT', { key: e.key });
        return;
      }
      // Alt+F4, Ctrl+W
      if ((e.altKey && e.key === 'F4') || (e.ctrlKey && e.key.toLowerCase() === 'w')) {
        this._fire('NAVIGATION_ATTEMPT', { key: e.key });
        return;
      }
      // Ctrl+Tab (tab switching)
      if (e.ctrlKey && e.key === 'Tab') {
        this._fire('TAB_SWITCH', { method: 'keyboard', key: 'Ctrl+Tab' });
      }
    }

    _onBeforeUnload() {
      if (!this._active) return;
      this._fire('NAVIGATION_ATTEMPT', { method: 'beforeunload' });
    }

    _onCopy() {
      if (!this._active) return;
      this._fire('COPY_ATTEMPT', {});
    }

    _onContextMenu() {
      if (!this._active) return;
      this._fire('COPY_ATTEMPT', { method: 'contextmenu' });
    }

    // ── DevTools Detection ────────────────────────────────────────────────────

    _startDevToolsDetection() {
      // Outer/inner window size delta heuristic.
      // 200px threshold avoids false-positives on high-DPI / 125% scaled Windows displays.
      // A genuine DevTools panel adds 250-400px to outer dimensions.
      this._devInterval = setInterval(() => {
        if (!this._active) return;

        const wDelta = window.outerWidth - window.innerWidth;
        const hDelta = window.outerHeight - window.innerHeight;
        const isOpen = wDelta > 200 || hDelta > 200;

        if (isOpen && !this._devToolsOpen) {
          this._devToolsOpen = true;
          this._fire('DEVTOOLS_OPEN', { widthDelta: wDelta, heightDelta: hDelta });
          chrome.runtime.sendMessage({ type: 'FLAG_UPDATE', flags: { devToolsDetected: true } }).catch(() => {});
        } else if (!isOpen && this._devToolsOpen) {
          this._devToolsOpen = false;
        }
      }, 2000);
    }

    // ── Pattern Analysis ──────────────────────────────────────────────────────

    _recordSwitch() {
      const now = Date.now();
      this._switchBuffer.push(now);

      // Trim to 10s window
      const cutoff = now - 10000;
      this._switchBuffer = this._switchBuffer.filter(t => t > cutoff);

      if (this._switchBuffer.length >= 4) {
        this._fire('RAPID_SWITCHING', { count: this._switchBuffer.length, window: '10s' });
        this._switchBuffer = [];
      }
    }

    _checkFocusOscillation() {
      const now = Date.now();
      const cutoff = now - 30000;
      const recentChanges =
        this._focusHistory.filter(t => t > cutoff).length +
        this._blurHistory.filter(t => t > cutoff).length;

      if (recentChanges >= 6) {
        this._fire('FOCUS_OSCILLATION', { changes: recentChanges, window: '30s' });
        this._focusHistory = [];
        this._blurHistory = [];
      }
    }

    // ── Internal Fire ─────────────────────────────────────────────────────────

    _fire(type, meta) {
      if (this._report) this._report(type, meta);
    }
  }

  window.AegisDigital = new DigitalMonitor();
})();
