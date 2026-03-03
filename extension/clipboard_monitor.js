/**
 * AEGIS v3 — Clipboard Monitor
 * Detects clipboard exfiltration patterns.
 * Tracks copy outside → paste inside patterns within 60s window.
 */

(function () {
    'use strict';

    class ClipboardMonitor {
        constructor() {
            this._active = false;
            this._report = null;
            this._lastExternalCopy = null;  // timestamp of last copy event when window was not focused
            this._EXFIL_WINDOW = 60000;     // 60 seconds

            this._handlers = {
                paste: this._onPaste.bind(this),
                copy: this._onCopy.bind(this)
            };
        }

        start(reportFn) {
            if (this._active) return;
            this._active = true;
            this._report = reportFn;

            document.addEventListener('paste', this._handlers.paste, true);
            document.addEventListener('copy', this._handlers.copy, false);
        }

        stop() {
            this._active = false;
            document.removeEventListener('paste', this._handlers.paste, true);
            document.removeEventListener('copy', this._handlers.copy, false);
        }

        // Called by session coordinator when window blur is detected
        notifyBlur() {
            this._lastExternalCopy = null;
        }

        // Called when focus returns — check if something was copied while away
        async notifyFocus() {
            if (!this._active) return;
            try {
                const text = await navigator.clipboard.readText();
                if (text && text.length > 80) {
                    // Content was in clipboard when student returned — flag it
                    this._report('CLIPBOARD_EXFIL', {
                        length: text.length,
                        method: 'focus_return_clipboard_read',
                        preview: text.slice(0, 40) + '...'
                    });
                }
            } catch {
                // Permission denied or not available — silently skip
            }
        }

        _onPaste(e) {
            if (!this._active) return;

            // If we have a recent external copy, this is exfiltration
            if (this._lastExternalCopy) {
                const gap = Date.now() - this._lastExternalCopy;
                if (gap <= this._EXFIL_WINDOW) {
                    this._report('CLIPBOARD_EXFIL', {
                        gap_ms: gap,
                        method: 'copy_then_paste'
                    });
                    this._lastExternalCopy = null;
                    return;
                }
            }

            const text = e.clipboardData?.getData('text') || '';
            if (text.length > 200) {
                this._report('CLIPBOARD_EXFIL', {
                    length: text.length,
                    method: 'large_paste'
                });
            }
        }

        _onCopy() {
            if (!this._active) return;
            // Track that a copy happened; if window was not focused at this time,
            // it happened in another tab — store timestamp
            if (document.hidden) {
                this._lastExternalCopy = Date.now();
            }
        }
    }

    window.AegisClipboard = new ClipboardMonitor();
})();