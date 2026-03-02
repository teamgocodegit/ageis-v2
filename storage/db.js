/**
 * AEGIS v2 — IndexedDB Storage Layer
 * Centralized wrapper. All DB interaction goes through window.AegisDB.
 * No scattered inline DB calls anywhere in the codebase.
 */

(function () {
  'use strict';

  const DB_NAME = 'AegisIntegrityDB';
  const DB_VERSION = 2;

  const STORES = {
    SESSIONS: 'sessions',       // session metadata + final scores
    VIOLATIONS: 'violations',   // individual violation events
    SCORE_LOG: 'score_log'      // score progression over time
  };

  class AegisDB {
    constructor() {
      this._db = null;
      this._ready = this._open();
    }

    // ── Open / Schema ──────────────────────────────────────────────────────────

    _open() {
      return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, DB_VERSION);

        req.onupgradeneeded = (e) => {
          const db = e.target.result;

          if (!db.objectStoreNames.contains(STORES.SESSIONS)) {
            const s = db.createObjectStore(STORES.SESSIONS, { keyPath: 'sessionId' });
            s.createIndex('startTime', 'startTime');
            s.createIndex('active', 'active');
          }

          if (!db.objectStoreNames.contains(STORES.VIOLATIONS)) {
            const v = db.createObjectStore(STORES.VIOLATIONS, { keyPath: 'id', autoIncrement: true });
            v.createIndex('sessionId', 'sessionId');
            v.createIndex('timestamp', 'timestamp');
            v.createIndex('type', 'type');
          }

          if (!db.objectStoreNames.contains(STORES.SCORE_LOG)) {
            const sc = db.createObjectStore(STORES.SCORE_LOG, { keyPath: 'id', autoIncrement: true });
            sc.createIndex('sessionId', 'sessionId');
            sc.createIndex('timestamp', 'timestamp');
          }
        };

        req.onsuccess = (e) => { this._db = e.target.result; resolve(); };
        req.onerror = () => reject(req.error);
      });
    }

    async _tx(store, mode, fn) {
      await this._ready;
      return new Promise((resolve, reject) => {
        const tx = this._db.transaction(store, mode);
        const req = fn(tx.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }

    async _txAll(store, mode, fn) {
      await this._ready;
      return new Promise((resolve, reject) => {
        const tx = this._db.transaction(store, mode);
        const req = fn(tx.objectStore(store));
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }

    // ── Sessions ──────────────────────────────────────────────────────────────

    async saveSession(session) {
      return this._tx(STORES.SESSIONS, 'readwrite', s => s.put(session));
    }

    async getSession(sessionId) {
      return this._tx(STORES.SESSIONS, 'readonly', s => s.get(sessionId));
    }

    async getAllSessions() {
      await this._ready;
      return new Promise((resolve, reject) => {
        const tx = this._db.transaction(STORES.SESSIONS, 'readonly');
        const req = tx.objectStore(STORES.SESSIONS).getAll();
        req.onsuccess = () => resolve(req.result.sort((a, b) => b.startTime - a.startTime));
        req.onerror = () => reject(req.error);
      });
    }

    // ── Violations ────────────────────────────────────────────────────────────

    async logViolation(violation) {
      return this._tx(STORES.VIOLATIONS, 'readwrite', s => s.add(violation));
    }

    async getViolations(sessionId) {
      await this._ready;
      return new Promise((resolve, reject) => {
        const tx = this._db.transaction(STORES.VIOLATIONS, 'readonly');
        const idx = tx.objectStore(STORES.VIOLATIONS).index('sessionId');
        const req = idx.getAll(sessionId);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }

    // ── Score Log ─────────────────────────────────────────────────────────────

    async logScore(entry) {
      return this._tx(STORES.SCORE_LOG, 'readwrite', s => s.add(entry));
    }

    async getScoreLog(sessionId) {
      await this._ready;
      return new Promise((resolve, reject) => {
        const tx = this._db.transaction(STORES.SCORE_LOG, 'readonly');
        const idx = tx.objectStore(STORES.SCORE_LOG).index('sessionId');
        const req = idx.getAll(sessionId);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }

    // ── Utilities ─────────────────────────────────────────────────────────────

    async exportSession(sessionId) {
      const [session, violations, scores] = await Promise.all([
        this.getSession(sessionId),
        this.getViolations(sessionId),
        this.getScoreLog(sessionId)
      ]);
      return { session, violations, scores, exportedAt: new Date().toISOString() };
    }

    async clearAll() {
      await this._ready;
      return new Promise((resolve, reject) => {
        const stores = Object.values(STORES);
        const tx = this._db.transaction(stores, 'readwrite');
        stores.forEach(name => tx.objectStore(name).clear());
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    }
  }

  window.AegisDB = new AegisDB();
})();
