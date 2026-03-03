/**
 * AEGIS v3 — Digital Integrity Monitor
 * Expanded with: search engine detection, resize anomalies,
 * split-screen detection, and window move detection.
 */

(function () {
    'use strict';

    class DigitalMonitor {
        constructor() {
            this._active = false;
            this._report = null;

            this._switchBuffer = [];
            this._focusHistory = [];
            this._blurHistory = [];
            this._inVisibilityHide = false;

            this._devToolsOpen = false;
            this._devInterval = null;

            this._resizeBuffer = [];
            this._initialScreenX = null;
            this._lastScreenX = null;
            this._idleTimer = null;
            this._lastInputTime = Date.now();
            this._idleThreshold = 45000; // 45 seconds
            this._extendedIdle = 120000; // 120 seconds
            this._idleFired = false;
            this._extendedIdleFired = false;

            this._handlers = {
                visibility: this._onVisibility.bind(this),
                blur: this._onBlur.bind(this),
                focus: this._onFocus.bind(this),
                keydown: this._onKeydown.bind(this),
                beforeunload: this._onBeforeUnload.bind(this),
                copy: this._onCopy.bind(this),
                contextmenu: this._onContextMenu.bind(this),
                resize: this._onResize.bind(this),
                mousemove: this._onInput.bind(this),
                input: this._onInput.bind(this)
            };

            this._blurDebounce = null;
        }

        start(reportFn) {
            if (this._active) return;
            this._active = true;
            this._report = reportFn;
            this._switchBuffer = [];
            this._focusHistory = [];
            this._blurHistory = [];
            this._devToolsOpen = false;
            this._initialScreenX = window.screenX;
            this._lastScreenX = window.screenX;

            document.addEventListener('visibilitychange', this._handlers.visibility, false);
            window.addEventListener('blur', this._handlers.blur, false);
            window.addEventListener('focus', this._handlers.focus, false);
            window.addEventListener('beforeunload', this._handlers.beforeunload, false);
            window.addEventListener('resize', this._handlers.resize, { passive: true });
            document.addEventListener('keydown', this._handlers.keydown, true);
            document.addEventListener('copy', this._handlers.copy, false);
            document.addEventListener('contextmenu', this._handlers.contextmenu, false);
            document.addEventListener('mousemove', this._handlers.mousemove, { passive: true });
            document.addEventListener('input', this._handlers.input, { passive: true });

            this._startDevToolsDetection();
            this._startIdleDetection();
            this._startWindowPositionCheck();
        }

        stop() {
            this._active = false;
            clearInterval(this._devInterval);
            clearInterval(this._idleTimer);
            clearInterval(this._screenXInterval);

            document.removeEventListener('visibilitychange', this._handlers.visibility, false);
            window.removeEventListener('blur', this._handlers.blur, false);
            window.removeEventListener('focus', this._handlers.focus, false);
            window.removeEventListener('beforeunload', this._handlers.beforeunload, false);
            window.removeEventListener('resize', this._handlers.resize, false);
            document.removeEventListener('keydown', this._handlers.keydown, true);
            document.removeEventListener('copy', this._handlers.copy, false);
            document.removeEventListener('contextmenu', this._handlers.contextmenu, false);
            document.removeEventListener('mousemove', this._handlers.mousemove, false);
            document.removeEventListener('input', this._handlers.input, false);
        }

        _onVisibility() {
            if (!this._active) return;
            if (document.hidden) {
                this._inVisibilityHide = true;
                this._recordSwitch();
                this._fire('TAB_SWITCH', { method: 'visibilitychange' });
                setTimeout(() => { this._inVisibilityHide = false; }, 200);
            } else if (window.AegisClipboard) {
                window.AegisClipboard.notifyFocus();
            }
        }

        _onBlur() {
            if (!this._active) return;
            if (this._inVisibilityHide) return;

            this._blurHistory.push(Date.now());
            this._recordSwitch();

            clearTimeout(this._blurDebounce);
            this._blurDebounce = setTimeout(() => {
                if (this._active && !document.hidden) {
                    this._fire('WINDOW_BLUR', { method: 'blur' });
                }
            }, 150);

            // Check split-screen: if window is narrower than half the available screen
            if (window.outerWidth < window.screen.availWidth * 0.6) {
                this._fire('SPLIT_SCREEN', {
                    outer_width: window.outerWidth,
                    avail_width: window.screen.availWidth
                });
            }
        }

        _onFocus() {
            if (!this._active) return;
            this._focusHistory.push(Date.now());
            this._checkFocusOscillation();
        }

        _onKeydown(e) {
            if (!this._active) return;
            this._onInput();

            if (e.key === 'F12') { this._fire('DEVTOOLS_SHORTCUT', { key: 'F12' }); return; }
            if (e.ctrlKey && e.shiftKey) {
                if (['i', 'j', 'c', 'k'].includes(e.key.toLowerCase())) {
                    this._fire('DEVTOOLS_SHORTCUT', { key: `Ctrl+Shift+${e.key}` });
                    return;
                }
            }
            if ((e.ctrlKey && e.key.toLowerCase() === 'r') || e.key === 'F5') {
                this._fire('REFRESH_ATTEMPT', { key: e.key }); return;
            }
            if ((e.altKey && e.key === 'F4') || (e.ctrlKey && e.key.toLowerCase() === 'w')) {
                this._fire('NAVIGATION_ATTEMPT', { key: e.key }); return;
            }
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

        _onResize() {
            if (!this._active) return;
            const now = Date.now();
            this._resizeBuffer.push(now);
            this._resizeBuffer = this._resizeBuffer.filter(t => t > now - 60000);
            if (this._resizeBuffer.length >= 3) {
                this._fire('RESIZE_ANOMALY', {
                    count: this._resizeBuffer.length,
                    width: window.outerWidth,
                    height: window.outerHeight
                });
                this._resizeBuffer = [];
            }
        }

        _onInput() {
            this._lastInputTime = Date.now();
            this._idleFired = false;
            this._extendedIdleFired = false;
        }

        _startDevToolsDetection() {
            this._devInterval = setInterval(() => {
                if (!this._active) return;
                const wDelta = window.outerWidth - window.innerWidth;
                const hDelta = window.outerHeight - window.innerHeight;
                const isOpen = wDelta > 200 || hDelta > 200;
                if (isOpen && !this._devToolsOpen) {
                    this._devToolsOpen = true;
                    this._fire('DEVTOOLS_OPEN', { widthDelta: wDelta, heightDelta: hDelta });
                    chrome.runtime.sendMessage({ type: 'FLAG_UPDATE', flags: { devToolsDetected: true } }).catch(() => { });
                } else if (!isOpen && this._devToolsOpen) {
                    this._devToolsOpen = false;
                }
            }, 2000);
        }

        _startIdleDetection() {
            this._idleTimer = setInterval(() => {
                if (!this._active) return;
                const idle = Date.now() - this._lastInputTime;
                if (!this._extendedIdleFired && idle >= this._extendedIdle) {
                    this._extendedIdleFired = true;
                    this._fire('EXTENDED_IDLE', { idle_ms: idle });
                } else if (!this._idleFired && idle >= this._idleThreshold) {
                    this._idleFired = true;
                }
            }, 5000);
        }

        _startWindowPositionCheck() {
            this._screenXInterval = setInterval(() => {
                if (!this._active) return;
                const currentX = window.screenX;
                if (this._lastScreenX !== null && Math.abs(currentX - this._lastScreenX) > 100) {
                    if (currentX > 1920) {
                        this._fire('RESIZE_ANOMALY', {
                            type: 'window_moved_to_secondary',
                            screenX: currentX,
                            prevScreenX: this._lastScreenX
                        });
                    }
                }
                this._lastScreenX = currentX;
            }, 5000);
        }

        _recordSwitch() {
            const now = Date.now();
            this._switchBuffer.push(now);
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
            const recent =
                this._focusHistory.filter(t => t > cutoff).length +
                this._blurHistory.filter(t => t > cutoff).length;
            if (recent >= 6) {
                this._fire('FOCUS_OSCILLATION', { changes: recent, window: '30s' });
                this._focusHistory = [];
                this._blurHistory = [];
            }
        }

        _fire(type, meta) {
            if (this._report) this._report(type, meta);
        }
    }

    window.AegisDigital = new DigitalMonitor();
})();