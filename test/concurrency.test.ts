// AC-15 / NFR-2: competing approvals from separate processes cannot overspend.
import { fork } from "node:child_process";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { assertReconciled, callers, freshDb, fund, submit } from "./helpers.js";

const WORKER = path.resolve("test/fixtures/approve-worker.mjs");

type Outcome = { ok: boolean; alreadyApplied?: boolean; code?: string };

/** Start one process per request ID, wait until all are ready, then release them together. */
async function race(file: string, requestIds: string[]): Promise<Outcome[]> {
  const kids = requestIds.map((id) => fork(WORKER, [file, id], { stdio: "inherit" }));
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

    const out = await race(file, ids);

    expect(out.filter((o) => o.ok)).toHaveLength(3);
    expect(out.filter((o) => o.code === "INSUFFICIENT_FUNDS")).toHaveLength(7);
    expect(fund(db)).toEqual({ a: 1_000_000, c: 900_000, p: 0 });
    assertReconciled(db);
  }, 30_000);

  it("10 processes approving the same request reserve it once", async () => {
    const { db, file } = freshDb();
    const id = submit(db, callers(db).caseWorker, "300.00").request.id;

    const out = await race(file, Array(10).fill(id));

    expect(out.every((o) => o.ok)).toBe(true);
    expect(out.filter((o) => !o.alreadyApplied)).toHaveLength(1);
    expect(fund(db).c).toBe(30_000);
    assertReconciled(db);
  }, 30_000);
});
