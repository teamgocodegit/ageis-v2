-- AEGIS v3 — PostgreSQL Schema
-- Run: psql -U aegis -d aegis_db -f schema.sql

-- ── Extensions ────────────────────────────────────────────────────────────────
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";

-- ── Institutions ──────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS institutions (
  institution_id   UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name             TEXT NOT NULL,
  plan             TEXT NOT NULL DEFAULT 'starter' CHECK (plan IN ('starter','growth','enterprise')),
  settings         JSONB NOT NULL DEFAULT '{}',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_institutions_name ON institutions(name);

-- ── Users (instructors) ───────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS users (
  user_id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  institution_id   UUID NOT NULL REFERENCES institutions(institution_id) ON DELETE CASCADE,
  email            TEXT NOT NULL UNIQUE,
  name             TEXT NOT NULL,
  role             TEXT NOT NULL DEFAULT 'instructor' CHECK (role IN ('admin','instructor','viewer')),
  password_hash    TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_users_institution ON users(institution_id);
CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);

-- ── Exams ─────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS exams (
  exam_id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  institution_id   UUID REFERENCES institutions(institution_id) ON DELETE SET NULL,
  created_by       UUID REFERENCES users(user_id) ON DELETE SET NULL,
  name             TEXT NOT NULL,
  description      TEXT,
  duration_min     INTEGER NOT NULL DEFAULT 120,
  risk_profile     JSONB NOT NULL DEFAULT '{
    "digital": 0.45,
    "environmental": 0.30,
    "behavioral": 0.25,
    "violation_threshold": 5,
    "allow_camera": false
  }',
  metadata         JSONB NOT NULL DEFAULT '{}',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_exams_institution ON exams(institution_id);
CREATE INDEX IF NOT EXISTS idx_exams_created_at  ON exams(created_at DESC);

-- ── Sessions ──────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS sessions (
  session_id       UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  exam_id          UUID REFERENCES exams(exam_id) ON DELETE SET NULL,
  student_token    TEXT NOT NULL,           -- pseudonymous (LTI sub or UUID)
  start_time       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  end_time         TIMESTAMPTZ,
  active           BOOLEAN NOT NULL DEFAULT true,
  integrity_score  INTEGER NOT NULL DEFAULT 100 CHECK (integrity_score BETWEEN 0 AND 100),
  risk_level       TEXT NOT NULL DEFAULT 'Low' CHECK (risk_level IN ('Low','Moderate','High','Critical')),
  violation_count  INTEGER NOT NULL DEFAULT 0,
  escalation_level INTEGER NOT NULL DEFAULT 0,
  scores           JSONB NOT NULL DEFAULT '{"digital":100,"environmental":100,"behavioral":100}',
  flags            JSONB NOT NULL DEFAULT '{"devToolsDetected":false,"monitoringGap":false}',
  metadata         JSONB NOT NULL DEFAULT '{}',
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sessions_exam_id      ON sessions(exam_id);
CREATE INDEX IF NOT EXISTS idx_sessions_active        ON sessions(active) WHERE active = true;
CREATE INDEX IF NOT EXISTS idx_sessions_student       ON sessions(student_token);
CREATE INDEX IF NOT EXISTS idx_sessions_start_time    ON sessions(start_time DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_risk          ON sessions(risk_level);

-- ── Session Events ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS session_events (
  event_id         BIGSERIAL PRIMARY KEY,
  session_id       UUID NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  event_type       TEXT NOT NULL,
  severity         TEXT NOT NULL DEFAULT 'medium' CHECK (severity IN ('info','low','medium','high','critical')),
  dimension        TEXT NOT NULL DEFAULT 'digital' CHECK (dimension IN ('digital','environmental','behavioral')),
  relative_ms      BIGINT NOT NULL DEFAULT 0,  -- milliseconds from session start
  absolute_timestamp TIMESTAMPTZ NOT NULL,
  metadata         JSONB NOT NULL DEFAULT '{}',
  penalty_score    NUMERIC(6,2) NOT NULL DEFAULT 0,
  multiplier       NUMERIC(4,2) NOT NULL DEFAULT 1.0,
  repeat_count     INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_events_session_id  ON session_events(session_id);
CREATE INDEX IF NOT EXISTS idx_events_timestamp   ON session_events(absolute_timestamp);
CREATE INDEX IF NOT EXISTS idx_events_type        ON session_events(event_type);
CREATE INDEX IF NOT EXISTS idx_events_severity    ON session_events(severity);

-- ── Score Log ─────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS score_log (
  log_id           BIGSERIAL PRIMARY KEY,
  session_id       UUID NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
  integrity_score  INTEGER NOT NULL CHECK (integrity_score BETWEEN 0 AND 100),
  risk_level       TEXT NOT NULL,
  dim_scores       JSONB NOT NULL DEFAULT '{"digital":100,"environmental":100,"behavioral":100}',
  recorded_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_score_log_session   ON score_log(session_id);
CREATE INDEX IF NOT EXISTS idx_score_log_recorded  ON score_log(recorded_at);

-- ── Update triggers ───────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS institutions_updated_at ON institutions;
CREATE TRIGGER institutions_updated_at
  BEFORE UPDATE ON institutions
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

DROP TRIGGER IF EXISTS exams_updated_at ON exams;
CREATE TRIGGER exams_updated_at
  BEFORE UPDATE ON exams
  FOR EACH ROW EXECUTE FUNCTION update_updated_at();

-- ── Seed: default institution for local dev ───────────────────────────────────
INSERT INTO institutions (institution_id, name, plan)
VALUES ('00000000-0000-0000-0000-000000000001', 'Local Dev Institution', 'enterprise')
ON CONFLICT (institution_id) DO NOTHING;