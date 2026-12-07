// AC-15 / NFR-2: competing approvals and payments from separate processes
// cannot overspend or apply a financial effect twice.
import { fork } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import * as svc from "../src/service.js";
import { assertReconciled, callers, freshDb, fund, submit } from "./helpers.js";

const WORKER = path.resolve("test/fixtures/race-worker.mjs");

type Outcome = { ok: boolean; alreadyApplied?: boolean; paymentId?: string; code?: string };

/** One process per request ID; wait until all are ready, then release them together. */
async function race(file: string, requestIds: string[], action: "approve" | "pay"): Promise<Outcome[]> {
  const kids = requestIds.map((id) => fork(WORKER, [file, id, action], { stdio: "inherit" }));
  await Promise.all(kids.map((k) => new Promise<void>((res) => k.once("message", () => res()))));
  const results = kids.map((k) => new Promise<Outcome>((res) => k.once("message", (m) => res(m as Outcome))));
  for (const k of kids) k.send("go");
  return Promise.all(results);
}

describe("concurrent approvals (NFR-2)", () => {
  it.each([1, 2, 3])("10 x 3000.00 against a 10000.00 fund: exactly 3 approved (run %i)", async () => {
    const { db, file } = freshDb();
    const cw = callers(db).caseWorker;
    const ids = Array.from({ length: 10 }, () => submit(db, cw, "3000.00").request.id);

    const out = await race(file, ids, "approve");

    expect(out.filter((o) => o.ok)).toHaveLength(3);
    expect(out.filter((o) => o.code === "INSUFFICIENT_FUNDS")).toHaveLength(7);
    expect(fund(db)).toEqual({ a: 1_000_000, c: 900_000, p: 0 });
    assertReconciled(db);
  }, 30_000);

  it("10 processes approving the same request reserve it once", async () => {
    const { db, file } = freshDb();
    const id = submit(db, callers(db).caseWorker, "300.00").request.id;

    const out = await race(file, Array(10).fill(id), "approve");

    expect(out.every((o) => o.ok)).toBe(true);
    expect(out.filter((o) => !o.alreadyApplied)).toHaveLength(1);
    expect(fund(db).c).toBe(30_000);
    assertReconciled(db);
  }, 30_000);
});

describe("concurrent payments (FR-8, FR-9)", () => {
  it("10 processes paying the same request pay it once", async () => {
    const { db, file } = freshDb();
    const c = callers(db);
    const id = submit(db, c.caseWorker, "300.00").request.id;
    svc.approveRequest(db, c.manager, { requestId: id });

    const out = await race(file, Array(10).fill(id), "pay");

    expect(out.every((o) => o.ok)).toBe(true);
    expect(out.filter((o) => !o.alreadyApplied)).toHaveLength(1);
    expect(new Set(out.map((o) => o.paymentId)).size).toBe(1); // every caller sees the same payment
    expect(fund(db)).toEqual({ a: 1_000_000, c: 0, p: 30_000 });
    assertReconciled(db);
  }, 30_000);
});
