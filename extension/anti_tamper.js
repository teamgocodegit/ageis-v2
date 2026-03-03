/**
 * AEGIS v3 — Anti-Tamper Module
 * Monitors for DOM manipulation and native API overrides.
 */

(function () {
    'use strict';

    class AntiTamper {
        constructor() {
            this._active = false;
            this._report = null;
            this._observer = null;
            this._apiCheckInterval = null;
            this._AEGIS_IDS = ['aegis-border', 'aegis-banner', 'aegis-freeze-overlay', 'aegis-fullscreen-overlay', 'aegis-v2-css'];
            this._injecting = false; // prevent recursive injection triggers
        }

        start(reportFn) {
            if (this._active) return;
            this._active = true;
            this._report = reportFn;

            this._startMutationObserver();
            this._startApiIntegrityCheck();
            this._startMultiMonitorDetection();
        }

        stop() {
            this._active = false;
            if (this._observer) {
                this._observer.disconnect();
                this._observer = null;
            }
            clearInterval(this._apiCheckInterval);
        }

        // ── DOM Mutation Observer ─────────────────────────────────────────────────

        _startMutationObserver() {
            this._observer = new MutationObserver((mutations) => {
                if (this._injecting) return;

                for (const mutation of mutations) {
                    for (const node of mutation.removedNodes) {
                        if (node.nodeType !== 1) continue;
                        const id = node.id || '';
                        if (this._AEGIS_IDS.includes(id)) {
                            this._report('OVERLAY_TAMPER', { removed_id: id });
                            // Re-inject — trigger escalation engine to recreate DOM
                            setTimeout(() => {
                                if (window.AegisEscalation && window.AegisEscalation._active) {
                                    this._injecting = true;
                                    window.AegisEscalation._createDOM();
                                    this._injecting = false;
                                }
                            }, 50);
                        }
                    }
                }
            });

            this._observer.observe(document.documentElement, {
                childList: true,
                subtree: true
            });
        }

        // ── Native API Integrity ──────────────────────────────────────────────────

        _startApiIntegrityCheck() {
            this._apiCheckInterval = setInterval(() => {
                if (!this._active) return;

                const checks = [
                    ['removeEventListener', document.removeEventListener],
                    ['addEventListener', document.addEventListener],
                    ['removeEventListener', window.removeEventListener]
                ];

                for (const [name, fn] of checks) {
                    if (typeof fn !== 'function') continue;
                    const str = Function.prototype.toString.call(fn);
                    if (!str.includes('[native code]')) {
                        this._report('NATIVE_API_TAMPER', { api: name });
                        break;
                    }
                }
            }, 30000);
        }

        // ── Multi-Monitor Heuristics ──────────────────────────────────────────────

        _startMultiMonitorDetection() {
            const checkMonitors = () => {
                if (!this._active) return;

                const availW = window.screen.availWidth;
                const availH = window.screen.availHeight;
                const aspect = availW / availH;

                // Ultra-wide or multi-monitor setup
                if (availW > 3000 || aspect > 2.5) {
                    this._report('MULTI_MONITOR_DETECTED', {
                        avail_width: availW,
                        avail_height: availH,
                        aspect: aspect.toFixed(2),
                        informational: true
                    });
                }
            };

            // Check once on start, then on resize
            setTimeout(checkMonitors, 2000);
            window.addEventListener('resize', () => {
                if (this._active) checkMonitors();
            }, { passive: true });
        }

        // ── Multi-Window Detection ────────────────────────────────────────────────

        startMultiWindowCheck(sessionId) {
            const channel = new BroadcastChannel('aegis-v3-session');

            // Announce our presence
            channel.postMessage({ type: 'SESSION_CLAIM', sessionId });

            channel.addEventListener('message', (e) => {
                if (!this._active) return;
                if (e.data.type === 'SESSION_CLAIM' && e.data.sessionId !== sessionId) {
                    this._report('MULTI_WINDOW', { other_session: e.data.sessionId });
                }
            });

            return () => channel.close();
        }

        // ── VM Detection (Heuristic, Informational) ───────────────────────────────

        detectVM() {
            const signals = [];

            if (navigator.hardwareConcurrency <= 2) {
                signals.push({ signal: 'low_cpu_cores', value: navigator.hardwareConcurrency });
            }

            const deviceMem = navigator.deviceMemory;
            if (deviceMem && deviceMem <= 0.5) {
                signals.push({ signal: 'low_memory', value: deviceMem });
            }

            try {
                const canvas = document.createElement('canvas');
                const gl = canvas.getContext('webgl') || canvas.getContext('experimental-webgl');
                if (gl) {
                    const dbgInfo = gl.getExtension('WEBGL_debug_renderer_info');
                    if (dbgInfo) {
                        const renderer = gl.getParameter(dbgInfo.UNMASKED_RENDERER_WEBGL) || '';
                        if (/(vmware|virtualbox|virtual machine|llvmpipe|mesa offscreen)/i.test(renderer)) {
                            signals.push({ signal: 'vm_renderer', value: renderer });
                        }
                    }
                }
            } catch { }

            if (signals.length >= 2) {
                this._report && this._report('MONITORING_GAP', {
                    subtype: 'VM_SUSPECTED',
                    signals,
                    informational: true
                });
            }

            return signals;
        }
    }

    window.AegisAntiTamper = new AntiTamper();
})();