// Defence in depth: the database itself refuses overspending, edits and bad transitions,
// even if application code were wrong (NFR-2, FR-12, spec §3.1).
import { beforeEach, describe, expect, it } from "vitest";
import type { DB } from "../src/db.js";
import { callers, freshDb, submit } from "./helpers.js";

let db: DB;
beforeEach(() => {
  db = freshDb().db;
});

describe("database guards", () => {
  it("CHECK constraint blocks committed + paid > allocation", () => {
    expect(() =>
      db.prepare("UPDATE funds SET committed_cents = allocation_cents + 1 WHERE id = 'fund_cb_rent'").run(),
    ).toThrow(/CHECK constraint failed/);
  });

  it("trigger blocks editing a submitted request (FR-12)", () => {
    const r = submit(db, callers(db).caseWorker, "10.00").request;
    expect(() => db.prepare("UPDATE requests SET amount_cents = 999 WHERE id = ?").run(r.id)).toThrow(
      /immutable/,
    );
    expect(() => db.prepare("UPDATE requests SET fund_id = 'fund_cb_utility' WHERE id = ?").run(r.id)).toThrow(
      /immutable/,
    );
  });

  it("trigger blocks transitions outside the state machine", () => {
    const r = submit(db, callers(db).caseWorker, "10.00").request;
    expect(() => db.prepare("UPDATE requests SET status = 'PAID' WHERE id = ?").run(r.id)).toThrow(
      /invalid request status transition/,
    );
  });

  it("composite FK blocks a request mixing nonprofits", () => {
    expect(() =>
      db
        .prepare(
          `INSERT INTO requests (id, nonprofit_id, participant_id, fund_id, category, purpose,
             amount_cents, status, idempotency_key, created_by, created_at)
           VALUES ('req_x','np_community_bridge','par_cb_001','fund_hl_housing','RENT','x',
             100,'PENDING','k-12345678','stf_cb_casey','2026-01-01')`,
        )
        .run(),
    ).toThrow(/FOREIGN KEY/);
  });
});
