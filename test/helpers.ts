import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect } from "vitest";
import { openDb, type DB } from "../src/db.js";
import { AppError, type ErrorCode } from "../src/errors.js";
import { resolveCaller, type Caller } from "../src/identity.js";
import { resetAndSeed } from "../src/seed.js";
import * as svc from "../src/service.js";

export function tempDbPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-mcp-"));
  return path.join(dir, "test.db");
}

export function freshDb(): { db: DB; file: string } {
  const file = tempDbPath();
  const db = openDb(file);
  resetAndSeed(db);
  return { db, file };
}

export function callers(db: DB) {
  const c = (id: string): Caller => resolveCaller(db, id);
  return {
    caseWorker: c("stf_cb_casey"),
    manager: c("stf_cb_priya"),
    finance: c("stf_cb_frank"),
    hlCaseWorker: c("stf_hl_hana"),
    hlManager: c("stf_hl_marco"),
    hlFinance: c("stf_hl_fatima"),
  };
}

let seq = 0;
export function key(): string {
  seq += 1;
  return `test-key-${process.pid}-${seq}`;
}

export function submit(
  db: DB,
  caller: Caller,
  amount: string,
  over: Partial<svc.CreateInput> = {},
) {
  return svc.createRequest(db, caller, {
    participantId: "par_cb_001",
    fundId: "fund_cb_rent",
    category: "RENT",
    purpose: "December rent shortfall",
    amount,
    idempotencyKey: key(),
    ...over,
  });
}

export function fund(db: DB, id = "fund_cb_rent") {
  return db
    .prepare("SELECT allocation_cents a, committed_cents c, paid_cents p FROM funds WHERE id = ?")
    .get(id) as { a: number; c: number; p: number };
}

/** Snapshot of all business tables, used to prove "no state change". */
export function snapshot(db: DB): string {
  const funds = db.prepare("SELECT * FROM funds ORDER BY id").all();
  const reqs = db.prepare("SELECT * FROM requests ORDER BY id").all();
  return JSON.stringify({ funds, reqs });
}

/** Stored counters must equal the sums derived from request rows. */
export function assertReconciled(db: DB): void {
  const rows = db
    .prepare(
      `SELECT f.id, f.allocation_cents a, f.committed_cents c, f.paid_cents p,
        COALESCE((SELECT SUM(amount_cents) FROM requests r WHERE r.fund_id=f.id AND r.status='APPROVED'),0) dc,
        COALESCE((SELECT SUM(amount_cents) FROM requests r WHERE r.fund_id=f.id AND r.status='PAID'),0) dp
       FROM funds f`,
    )
    .all() as { id: string; a: number; c: number; p: number; dc: number; dp: number }[];
  for (const r of rows) {
    expect(r.c, `${r.id} committed`).toBe(r.dc);
    expect(r.p, `${r.id} paid`).toBe(r.dp);
    expect(r.c + r.p, `${r.id} within allocation`).toBeLessThanOrEqual(r.a);
  }
}

export function expectAppError(fn: () => unknown, code: ErrorCode): AppError {
  try {
    fn();
  } catch (e) {
    expect(e).toBeInstanceOf(AppError);
    expect((e as AppError).code).toBe(code);
    return e as AppError;
  }
  throw new Error(`expected AppError ${code}, but call succeeded`);
}
