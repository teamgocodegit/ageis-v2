/**
 * AEGIS v2 — Escalation Engine
 *
 * Manages the violation-count-based escalation ladder:
 *   1 violation  → Soft warning banner (auto-dismiss 5s)
 *   2 violations → 3s freeze overlay
 *   3 violations → 5s freeze overlay
 *   4+ violations → Critical mode: persistent red border + locked banner
 *
 * Also manages fullscreen enforcement:
 *   - Requests fullscreen on session start
 *   - Monitors fullscreen state
 *   - Shows blocking overlay if exited, requiring re-entry
 *
 * FIXES:
 *   - Single overlay at a time (no stacking)
 *   - Countdown clears properly
 *   - Page never permanently broken
 *   - All DOM elements removed on session end
 *   - Fullscreen re-entry required, not just logged
 */

(function () {
  'use strict';

  const ESCALATION = {
    1: { type: 'warning',  duration: 0  },  // banner only
    2: { type: 'freeze',   duration: 3  },  // 3s freeze
    3: { type: 'freeze',   duration: 5  },  // 5s freeze
    4: { type: 'critical', duration: 0  }   // persistent
  };

  class EscalationEngine {
    constructor() {
      this._active = false;
      this._violationCount = 0;
      this._isFrozen = false;
      this._isCritical = false;
      this._isFullscreenBlocked = false;
      this._countdownTimer = null;
      this._bannerTimer = null;
      this._onViolationCallback = null;

      // DOM elements — created once, managed cleanly
      this._border = null;
      this._banner = null;
      this._freezeOverlay = null;
      this._fullscreenOverlay = null;

      // Fullscreen tracking
      this._wasFullscreen = false;
      this._fullscreenBound = this._onFullscreenChange.bind(this);

      this._injectCSS();
    }

    // ── Session Control ────────────────────────────────────────────────────────

    start(onViolation) {
      this._active = true;
      this._violationCount = 0;
      this._isFrozen = false;
      this._isCritical = false;
      this._isFullscreenBlocked = false;
      this._onViolationCallback = onViolation;

      this._createDOM();
      this._requestFullscreen();
      document.addEventListener('fullscreenchange', this._fullscreenBound);
      document.addEventListener('webkitfullscreenchange', this._fullscreenBound);
    }

    stop() {
      this._active = false;
      clearInterval(this._countdownTimer);
      clearTimeout(this._bannerTimer);
      document.removeEventListener('fullscreenchange', this._fullscreenBound);
      document.removeEventListener('webkitfullscreenchange', this._fullscreenBound);
      this._destroyDOM();
    }

    // ── Violation Handling ────────────────────────────────────────────────────

    /**
     * Called by the coordinator on every violation.
     * escalationLevel is the TOTAL violation count across all types.
     */
    handleViolation(escalationLevel, integrityScore, riskLevel) {
      if (!this._active || this._isFrozen || this._isFullscreenBlocked) return;

      this._violationCount = escalationLevel;
      const level = Math.min(escalationLevel, 4);
      const cfg = ESCALATION[level] || ESCALATION[4];

      if (cfg.type === 'warning') {
        this._showBanner('⚠ Integrity Warning',
          `Violation detected. Integrity: ${integrityScore}/100`, 'moderate');
      } else if (cfg.type === 'freeze') {
        this._showFreezeOverlay(integrityScore, cfg.duration, level);
      } else if (cfg.type === 'critical') {
        this._enterCriticalMode(integrityScore);
      }

      this._updateBorder(riskLevel);
    }

    // ── Fullscreen Enforcement ────────────────────────────────────────────────

    _requestFullscreen() {
      const el = document.documentElement;
      const fn = el.requestFullscreen || el.webkitRequestFullscreen || el.mozRequestFullScreen;
      if (fn) {
        fn.call(el).then(() => {
          this._wasFullscreen = true;
        }).catch(() => {
          // User denied fullscreen — log but don't crash
          this._wasFullscreen = false;
        });
      }
    }

    _onFullscreenChange() {
      if (!this._active) return;

      const isFullscreen = !!(
        document.fullscreenElement ||
        document.webkitFullscreenElement ||
        document.mozFullScreenElement
      );

      if (this._wasFullscreen && !isFullscreen) {
        // Fullscreen was exited — block the session
        this._wasFullscreen = false;
        this._blockForFullscreen();

        // Notify coordinator to record violation
        if (this._onViolationCallback) {
          this._onViolationCallback('FULLSCREEN_EXIT', {});
        }
      } else if (isFullscreen) {
        this._wasFullscreen = true;
        if (this._isFullscreenBlocked) {
          this._unblockFullscreen();
        }
      }
    }

    _blockForFullscreen() {
      if (!this._fullscreenOverlay || this._isFullscreenBlocked) return;
      this._isFullscreenBlocked = true;
      this._fullscreenOverlay.style.display = 'flex';
    }

    _unblockFullscreen() {
      if (!this._fullscreenOverlay) return;
      this._isFullscreenBlocked = false;
      this._fullscreenOverlay.style.display = 'none';
    }

    // ── Freeze Overlay ────────────────────────────────────────────────────────

    _showFreezeOverlay(score, seconds, level) {
      if (!this._freezeOverlay || this._isFrozen) return;

      // Clear any existing countdown
      clearInterval(this._countdownTimer);
      this._isFrozen = true;

      let remaining = seconds;
      this._freezeOverlay.innerHTML = this._freezeHTML(score, remaining, level);
      this._freezeOverlay.style.display = 'flex';

      this._countdownTimer = setInterval(() => {
        remaining--;
        const el = document.getElementById('aegis-countdown-num');
        if (el) el.textContent = remaining;

        if (remaining <= 0) {
          clearInterval(this._countdownTimer);
          this._isFrozen = false;
          this._freezeOverlay.style.display = 'none';
          this._showBanner('Session Resumed',
            'Your exam has resumed. Further violations will escalate.', 'high');
        }
      }, 1000);
    }

    // ── Critical Mode ─────────────────────────────────────────────────────────

    _enterCriticalMode(score) {
      if (this._isCritical) return;
      this._isCritical = true;

      // Persistent red border via CSS class
      if (this._border) this._border.className = 'aegis-border critical-persistent';

      // Persistent locked banner (replaces auto-dismiss)
      if (this._banner) {
        clearTimeout(this._bannerTimer);
        this._banner.className = 'aegis-banner critical-locked';
        this._banner.innerHTML = `
          <div class="aegis-banner-inner">
            <span class="aegis-banner-icon">🔴</span>
            <div>
              <div class="aegis-banner-title">INTEGRITY LOCKED — CRITICAL RISK</div>
              <div class="aegis-banner-msg">Score: ${score}/100 · Exam supervisor has been notified. Session continues under maximum monitoring.</div>
            </div>
          </div>`;
        this._banner.style.transform = 'translateX(-50%) translateY(0)';
      }
    }

    // ── Warning Banner ────────────────────────────────────────────────────────

    _showBanner(title, msg, level) {
      if (!this._banner) return;
      clearTimeout(this._bannerTimer);

      const colors = {
        moderate: { bg: 'rgba(100,70,0,0.94)', accent: '#FCD34D', border: 'rgba(251,191,36,0.35)' },
        high:     { bg: 'rgba(100,20,20,0.94)', accent: '#FCA5A5', border: 'rgba(239,68,68,0.35)' }
      };
      const c = colors[level] || colors.moderate;

      this._banner.className = 'aegis-banner';
      this._banner.style.background = c.bg;
      this._banner.style.borderColor = c.border;
      this._banner.innerHTML = `
        <div class="aegis-banner-inner">
          <div>
            <div class="aegis-banner-title" style="color:${c.accent}">${title}</div>
            <div class="aegis-banner-msg">${msg}</div>
          </div>
          <button class="aegis-banner-close" onclick="this.closest('.aegis-banner').style.transform='translateX(-50%) translateY(-110%)'">✕</button>
        </div>`;

      this._banner.style.transform = 'translateX(-50%) translateY(0)';

      // Auto-dismiss after 5s (unless critical)
      if (!this._isCritical) {
        this._bannerTimer = setTimeout(() => {
          if (this._banner) this._banner.style.transform = 'translateX(-50%) translateY(-110%)';
        }, 5000);
      }
    }

    // ── Border ────────────────────────────────────────────────────────────────

    _updateBorder(riskLevel) {
      if (!this._border || this._isCritical) return;
      this._border.className = `aegis-border ${riskLevel.toLowerCase()}`;
    }

    // ── DOM Management ────────────────────────────────────────────────────────

    _createDOM() {
      // If elements already exist (e.g. re-start without full teardown),
      // reassign refs rather than returning early with null refs.
      const existing = {
        border:     document.getElementById('aegis-border'),
        banner:     document.getElementById('aegis-banner'),
        freeze:     document.getElementById('aegis-freeze-overlay'),
        fullscreen: document.getElementById('aegis-fullscreen-overlay')
      };

      this._border          = existing.border     || this._el('div', 'aegis-border',            { id: 'aegis-border' });
      this._banner          = existing.banner     || this._el('div', 'aegis-banner',             { id: 'aegis-banner' });
      this._freezeOverlay   = existing.freeze     || this._el('div', 'aegis-freeze-overlay',    { id: 'aegis-freeze-overlay' });
      this._fullscreenOverlay = existing.fullscreen || this._el('div', 'aegis-fullscreen-overlay', { id: 'aegis-fullscreen-overlay' });

      // Reset visual state on (re)start
      this._border.className  = 'aegis-border';
      this._banner.style.transform = 'translateX(-50%) translateY(-110%)';
      this._freezeOverlay.style.display   = 'none';
      this._fullscreenOverlay.style.display = 'none';

      // Build fullscreen overlay content (only once)
      if (!existing.fullscreen) {
        this._fullscreenOverlay.innerHTML = this._fullscreenHTML();
        this._fullscreenOverlay.querySelector('#aegis-fs-reenter')
          ?.addEventListener('click', () => this._requestFullscreen());
      }

      const root = document.documentElement;
      if (!existing.border)     root.appendChild(this._border);
      if (!existing.banner)     root.appendChild(this._banner);
      if (!existing.freeze)     root.appendChild(this._freezeOverlay);
      if (!existing.fullscreen) root.appendChild(this._fullscreenOverlay);
    }

    _destroyDOM() {
      ['aegis-border', 'aegis-banner', 'aegis-freeze-overlay', 'aegis-fullscreen-overlay'].forEach(id => {
        document.getElementById(id)?.remove();
      });
      this._border = this._banner = this._freezeOverlay = this._fullscreenOverlay = null;
    }

    _el(tag, className, attrs = {}) {
      const el = document.createElement(tag);
      el.className = className;
      Object.assign(el, attrs);
      return el;
    }

    // ── HTML Templates ────────────────────────────────────────────────────────

    _freezeHTML(score, seconds, level) {
      return `
        <div class="aegis-modal">
          <div class="aegis-modal-icon">🔒</div>
          <div class="aegis-modal-eyebrow">Integrity Lock — Level ${level}</div>
          <div class="aegis-modal-title">Session Paused</div>
          <div class="aegis-modal-body">
            Critical integrity signals detected. Session will resume automatically.
            This pause is recorded in your integrity report.
          </div>
          <div class="aegis-countdown-label">Resuming in</div>
          <div class="aegis-countdown" id="aegis-countdown-num">${seconds}</div>
          <div class="aegis-modal-footer">Integrity Score: <strong>${score}/100</strong></div>
        </div>`;
    }

    _fullscreenHTML() {
      return `
        <div class="aegis-modal">
          <div class="aegis-modal-icon" style="background:rgba(245,158,11,0.15);border-color:rgba(245,158,11,0.4);">⛶</div>
          <div class="aegis-modal-eyebrow" style="color:#F59E0B;">Fullscreen Required</div>
          <div class="aegis-modal-title">Exam Paused</div>
          <div class="aegis-modal-body">
            You exited fullscreen mode. This violation has been logged.<br>
            You must return to fullscreen to continue your exam.
          </div>
          <button id="aegis-fs-reenter" class="aegis-fs-btn">↖ Re-enter Fullscreen</button>
          <div class="aegis-modal-footer" style="color:rgba(255,255,255,0.3);">
            Exiting fullscreen is a recorded integrity violation.
          </div>
        </div>`;
    }

    // ── CSS ───────────────────────────────────────────────────────────────────

    _injectCSS() {
      if (document.getElementById('aegis-v2-css')) return;
      const style = document.createElement('style');
      style.id = 'aegis-v2-css';
      style.textContent = `
        /* Border overlay */
        .aegis-border {
          position: fixed; inset: 0; pointer-events: none;
          z-index: 2147483640; border: 3px solid transparent;
          transition: border-color .4s, box-shadow .4s;
        }
        .aegis-border.moderate { border-color: rgba(251,191,36,.7); box-shadow: inset 0 0 40px rgba(251,191,36,.12); }
        .aegis-border.high { border-color: rgba(239,68,68,.85); box-shadow: inset 0 0 60px rgba(239,68,68,.18); animation: aegis-pulse 1.6s ease-in-out infinite; }
        .aegis-border.critical { border-color: rgba(220,38,38,1); box-shadow: inset 0 0 80px rgba(220,38,38,.25); animation: aegis-pulse .9s ease-in-out infinite; }
        .aegis-border.critical-persistent { border: 4px solid #DC2626; box-shadow: inset 0 0 100px rgba(220,38,38,.3); animation: aegis-pulse .7s ease-in-out infinite; }

        /* Warning banner */
        .aegis-banner {
          position: fixed; top: 0; left: 50%; transform: translateX(-50%) translateY(-110%);
          z-index: 2147483641; min-width: 340px; max-width: 580px;
          padding: 0; border-radius: 0 0 12px 12px; border: 1px solid transparent;
          font-family: system-ui, -apple-system, sans-serif;
          transition: transform .4s cubic-bezier(.16,1,.3,1);
          backdrop-filter: blur(16px); -webkit-backdrop-filter: blur(16px);
        }
        .aegis-banner.critical-locked {
          background: rgba(80,10,10,.97) !important;
          border-color: rgba(220,38,38,.5) !important;
          animation: aegis-pulse .9s ease-in-out infinite;
        }
        .aegis-banner-inner { display:flex; align-items:center; gap:12px; padding:12px 16px; }
        .aegis-banner-icon { font-size:18px; flex-shrink:0; }
        .aegis-banner-title { font-size:11px; font-weight:700; letter-spacing:1px; text-transform:uppercase; margin-bottom:2px; }
        .aegis-banner-msg { font-size:12px; color:rgba(255,255,255,.75); }
        .aegis-banner-close { background:none; border:none; color:rgba(255,255,255,.4); cursor:pointer; font-size:14px; margin-left:auto; padding:4px; flex-shrink:0; }

        /* Freeze / fullscreen overlays */
        .aegis-freeze-overlay, .aegis-fullscreen-overlay {
          position: fixed; inset: 0; z-index: 2147483642;
          background: rgba(6,6,10,.88); backdrop-filter: blur(10px); -webkit-backdrop-filter: blur(10px);
          display: none; align-items: center; justify-content: center;
          font-family: system-ui, -apple-system, sans-serif;
        }

        /* Modal card */
        .aegis-modal {
          text-align: center; max-width: 400px; width: 90%;
          padding: 44px 40px; border-radius: 20px;
          background: rgba(12,12,18,.95); border: 1px solid rgba(220,38,38,.25);
          box-shadow: 0 0 80px rgba(220,38,38,.12), 0 32px 64px rgba(0,0,0,.7);
          color: #fff;
        }
        .aegis-modal-icon {
          width:60px; height:60px; border-radius:50%; margin:0 auto 20px;
          background:rgba(220,38,38,.12); border:2px solid rgba(220,38,38,.4);
          display:flex; align-items:center; justify-content:center; font-size:26px;
          animation: aegis-pulse .9s ease-in-out infinite;
        }
        .aegis-modal-eyebrow { font-size:10px; font-weight:700; letter-spacing:2px; text-transform:uppercase; color:#DC2626; margin-bottom:10px; }
        .aegis-modal-title { font-size:22px; font-weight:700; margin-bottom:10px; }
        .aegis-modal-body { font-size:13px; color:rgba(255,255,255,.55); line-height:1.65; margin-bottom:28px; }
        .aegis-countdown-label { font-size:10px; text-transform:uppercase; letter-spacing:2px; color:rgba(255,255,255,.3); margin-bottom:6px; }
        .aegis-countdown { font-size:52px; font-weight:800; color:#DC2626; font-variant-numeric:tabular-nums; text-shadow:0 0 24px rgba(220,38,38,.5); line-height:1; margin-bottom:24px; }
        .aegis-modal-footer { font-size:11px; color:rgba(255,255,255,.35); margin-top:20px; }
        .aegis-modal-footer strong { color:#DC2626; }
        .aegis-fs-btn {
          display:inline-flex; align-items:center; gap:6px;
          padding:12px 24px; border-radius:8px; border:none; cursor:pointer;
          background:#F59E0B; color:#000; font-size:13px; font-weight:700;
          letter-spacing:.3px; transition:all .2s;
        }
        .aegis-fs-btn:hover { background:#FBBF24; transform:translateY(-1px); }

        /* Animations */
        @keyframes aegis-pulse {
          0%,100% { opacity:1; }
          50% { opacity:.45; }
        }
      `;
      (document.head || document.documentElement).appendChild(style);
    }
  }

  window.AegisEscalation = new EscalationEngine();
})();
