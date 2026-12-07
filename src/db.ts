// SQLite storage: connection settings, schema and invariants (spec §4, NFR-2, NFR-4).
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

export type DB = Database.Database;

export const DEFAULT_DB_PATH = path.resolve("data", "community-bridge.db");

export function resolveDbPath(): string {
  return process.env.CB_DB_PATH ? path.resolve(process.env.CB_DB_PATH) : DEFAULT_DB_PATH;
}

export function openDb(file: string): DB {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL"); // readers don't block the single writer
  db.pragma("busy_timeout = 5000"); // wait for the write lock instead of failing
  db.pragma("foreign_keys = ON");
  return db;
}

export function schemaExists(db: DB): boolean {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='requests'")
    .get();
  return row !== undefined;
}

export const SCHEMA_SQL = `
CREATE TABLE nonprofits (
  id   TEXT PRIMARY KEY,
  name TEXT NOT NULL
);

CREATE TABLE staff (
  id           TEXT PRIMARY KEY,
  nonprofit_id TEXT NOT NULL REFERENCES nonprofits(id),
  name         TEXT NOT NULL,
  role         TEXT NOT NULL CHECK (role IN ('CASE_WORKER','PROGRAM_MANAGER','FINANCE')),
  active       INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
  UNIQUE (id, nonprofit_id)
);

CREATE TABLE participants (
  id           TEXT PRIMARY KEY,
  nonprofit_id TEXT NOT NULL REFERENCES nonprofits(id),
  name         TEXT NOT NULL,
  city         TEXT NOT NULL,
  UNIQUE (id, nonprofit_id)
);

CREATE TABLE funds (
  id               TEXT PRIMARY KEY,
  nonprofit_id     TEXT NOT NULL REFERENCES nonprofits(id),
  name             TEXT NOT NULL,
  allocation_cents INTEGER NOT NULL CHECK (allocation_cents >= 0),
  committed_cents  INTEGER NOT NULL DEFAULT 0,
  paid_cents       INTEGER NOT NULL DEFAULT 0,
  UNIQUE (id, nonprofit_id),
  -- Last line of defence against overspending (spec §3.2 invariant).
  CHECK (committed_cents >= 0 AND paid_cents >= 0
         AND committed_cents + paid_cents <= allocation_cents)
);

CREATE TABLE requests (
  id                TEXT PRIMARY KEY,
  nonprofit_id      TEXT NOT NULL,
  participant_id    TEXT NOT NULL,
  fund_id           TEXT NOT NULL,
  category          TEXT NOT NULL CHECK (category IN ('RENT','UTILITIES','TRANSPORTATION','OTHER')),
  purpose           TEXT NOT NULL,
  amount_cents      INTEGER NOT NULL CHECK (amount_cents > 0),
  status            TEXT NOT NULL CHECK (status IN ('PENDING','APPROVED','REJECTED','PAID')),
  idempotency_key   TEXT NOT NULL,
  created_by        TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  decided_by        TEXT,
  decided_at        TEXT,
  decision_note     TEXT,
  paid_by           TEXT,
  paid_at           TEXT,
  payment_id        TEXT UNIQUE,
  payment_reference TEXT,
  -- Composite FKs: participant, fund and creator must belong to the same nonprofit.
  FOREIGN KEY (participant_id, nonprofit_id) REFERENCES participants(id, nonprofit_id),
  FOREIGN KEY (fund_id, nonprofit_id)        REFERENCES funds(id, nonprofit_id),
  FOREIGN KEY (created_by, nonprofit_id)     REFERENCES staff(id, nonprofit_id),
  UNIQUE (nonprofit_id, created_by, idempotency_key)
);

CREATE INDEX idx_requests_np_status ON requests(nonprofit_id, status);
CREATE INDEX idx_requests_np_fund   ON requests(nonprofit_id, fund_id);

-- FR-12: core request fields can never change after submission.
CREATE TRIGGER requests_immutable_fields
BEFORE UPDATE ON requests
WHEN OLD.nonprofit_id IS NOT NEW.nonprofit_id
  OR OLD.participant_id IS NOT NEW.participant_id
  OR OLD.fund_id IS NOT NEW.fund_id
  OR OLD.category IS NOT NEW.category
  OR OLD.purpose IS NOT NEW.purpose
  OR OLD.amount_cents IS NOT NEW.amount_cents
  OR OLD.idempotency_key IS NOT NEW.idempotency_key
  OR OLD.created_by IS NOT NEW.created_by
  OR OLD.created_at IS NOT NEW.created_at
BEGIN
  SELECT RAISE(ABORT, 'request fields are immutable after submission');
END;

-- Spec §3.1: only the drawn transitions are storable.
CREATE TRIGGER requests_valid_transition
BEFORE UPDATE OF status ON requests
WHEN NOT (
     OLD.status = NEW.status
  OR (OLD.status = 'PENDING'  AND NEW.status IN ('APPROVED','REJECTED'))
  OR (OLD.status = 'APPROVED' AND NEW.status = 'PAID')
)
BEGIN
  SELECT RAISE(ABORT, 'invalid request status transition');
END;
`;

export const DROP_SQL = `
DROP TABLE IF EXISTS requests;
DROP TABLE IF EXISTS funds;
DROP TABLE IF EXISTS participants;
DROP TABLE IF EXISTS staff;
DROP TABLE IF EXISTS nonprofits;
`;
