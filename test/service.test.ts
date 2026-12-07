// Business rules: transitions, budget math, retries, roles, tenancy, identity, validation.
import { beforeEach, describe, expect, it } from "vitest";
import type { DB } from "../src/db.js";
import { resolveCaller } from "../src/identity.js";
import * as svc from "../src/service.js";
import {
  assertReconciled,
  callers,
  expectAppError,
  freshDb,
  fund,
  key,
  snapshot,
  submit,
} from "./helpers.js";

let db: DB;
let c: ReturnType<typeof callers>;

beforeEach(() => {
  db = freshDb().db;
  c = callers(db);
});

describe("happy path and budget math (FR-5, FR-6, FR-8, FR-11)", () => {
  it("AC-1..AC-3: submit $300 -> approve -> pay on a $10,000 fund", () => {
    const created = submit(db, c.caseWorker, "300.00");
    expect(created.request.status).toBe("PENDING");
    expect(created.alreadyApplied).toBe(false);
    expect(fund(db)).toEqual({ a: 1_000_000, c: 0, p: 0 }); // AC-1: no reservation

    const approved = svc.approveRequest(db, c.manager, { requestId: created.request.id });
    expect(approved.request.status).toBe("APPROVED");
    expect(approved.request.decidedBy).toBe("stf_cb_priya");
    expect(approved.fund.committed.cents).toBe(30_000);
    expect(approved.fund.available.display).toBe("$9,700.00"); // AC-2

    const paid = svc.recordPayment(db, c.finance, {
      requestId: created.request.id,
      paymentReference: "CHK-1001",
    });
    expect(paid.request.status).toBe("PAID");
    expect(paid.request.paymentId).toMatch(/^pay_/);
    expect(paid.fund.paid.cents).toBe(30_000);
    expect(paid.fund.committed.cents).toBe(0);
    expect(paid.fund.available.display).toBe("$9,700.00"); // AC-3

    const summary = svc.getFundingSummary(db, c.finance);
    expect(summary.totals.allocation.cents).toBe(1_250_000);
    expect(summary.totals.paid.cents).toBe(30_000);
    expect(summary.totals.available.cents).toBe(1_220_000);
    assertReconciled(db);
  });

  it("AC-9: rejecting a PENDING request leaves funding unchanged", () => {
    const r = submit(db, c.caseWorker, "50.00").request;
    const before = fund(db);
    const out = svc.rejectRequest(db, c.manager, { requestId: r.id, reason: "Duplicate of earlier request" });
    expect(out.request.status).toBe("REJECTED");
    expect(out.request.decisionNote).toBe("Duplicate of earlier request");
    expect(fund(db)).toEqual(before);
  });

  it("AC-16: cent amounts accumulate exactly", () => {
    for (const a of ["0.10", "0.20"]) {
      const r = submit(db, c.caseWorker, a).request;
      svc.approveRequest(db, c.manager, { requestId: r.id });
    }
    expect(fund(db).c).toBe(30);
    expect(svc.getFundingSummary(db, c.manager, "fund_cb_rent").funds[0]!.committed.display).toBe("$0.30");
  });
});

describe("insufficient funding (FR-6)", () => {
  it("AC-4: approval above available is refused and nothing changes", () => {
    const r = submit(db, c.caseWorker, "10000.01").request;
    const before = snapshot(db);
    const err = expectAppError(
      () => svc.approveRequest(db, c.manager, { requestId: r.id }),
      "INSUFFICIENT_FUNDS",
    );
    expect(err.details).toMatchObject({ available: { cents: 1_000_000 }, requested: { cents: 1_000_001 } });
    expect(snapshot(db)).toBe(before);
    expect(svc.getRequest(db, c.manager, r.id).status).toBe("PENDING");
  });

  it("AC-5: the exact remaining amount can be approved, then nothing more", () => {
    const a = submit(db, c.caseWorker, "9999.99").request;
    const b = submit(db, c.caseWorker, "0.01").request;
    const d = submit(db, c.caseWorker, "0.01").request;
    svc.approveRequest(db, c.manager, { requestId: a.id });
    const out = svc.approveRequest(db, c.manager, { requestId: b.id });
    expect(out.fund.available.cents).toBe(0);
    expectAppError(() => svc.approveRequest(db, c.manager, { requestId: d.id }), "INSUFFICIENT_FUNDS");
    assertReconciled(db);
  });

  it("paid money is not available again", () => {
    const a = submit(db, c.caseWorker, "6000.00").request;
    svc.approveRequest(db, c.manager, { requestId: a.id });
    svc.recordPayment(db, c.finance, { requestId: a.id });
    const b = submit(db, c.caseWorker, "4000.01").request;
    expectAppError(() => svc.approveRequest(db, c.manager, { requestId: b.id }), "INSUFFICIENT_FUNDS");
  });
});

describe("retries and transitions (FR-9)", () => {
  it("AC-6: approving twice reserves once", () => {
    const r = submit(db, c.caseWorker, "300.00").request;
    svc.approveRequest(db, c.manager, { requestId: r.id });
    const again = svc.approveRequest(db, c.manager, { requestId: r.id });
    expect(again.alreadyApplied).toBe(true);
    expect(fund(db).c).toBe(30_000);
    assertReconciled(db);
  });

  it("AC-7: paying twice pays once and returns the same payment", () => {
    const r = submit(db, c.caseWorker, "300.00").request;
    svc.approveRequest(db, c.manager, { requestId: r.id });
    const first = svc.recordPayment(db, c.finance, { requestId: r.id });
    const second = svc.recordPayment(db, c.finance, { requestId: r.id });
    expect(second.alreadyApplied).toBe(true);
    expect(second.request.paymentId).toBe(first.request.paymentId);
    expect(fund(db)).toEqual({ a: 1_000_000, c: 0, p: 30_000 });
    assertReconciled(db);
  });

  it("rejecting twice is a no-op retry", () => {
    const r = submit(db, c.caseWorker, "10.00").request;
    svc.rejectRequest(db, c.manager, { requestId: r.id, reason: "Not eligible" });
    expect(svc.rejectRequest(db, c.manager, { requestId: r.id, reason: "Again" }).alreadyApplied).toBe(true);
  });

  it("AC-8: disallowed transitions fail without changing state", () => {
    const pending = submit(db, c.caseWorker, "10.00").request;
    const rejected = submit(db, c.caseWorker, "10.00").request;
    const approved = submit(db, c.caseWorker, "10.00").request;
    svc.rejectRequest(db, c.manager, { requestId: rejected.id, reason: "Not eligible" });
    svc.approveRequest(db, c.manager, { requestId: approved.id });
    const before = snapshot(db);

    const cases: [() => unknown, string][] = [
      [() => svc.recordPayment(db, c.finance, { requestId: pending.id }), "PENDING"],
      [() => svc.recordPayment(db, c.finance, { requestId: rejected.id }), "REJECTED"],
      [() => svc.approveRequest(db, c.manager, { requestId: rejected.id }), "REJECTED"],
      [() => svc.rejectRequest(db, c.manager, { requestId: approved.id, reason: "Changed mind" }), "APPROVED"],
    ];
    for (const [fn, current] of cases) {
      const err = expectAppError(fn, "INVALID_TRANSITION");
      expect(err.details?.currentStatus).toBe(current);
    }
    expect(snapshot(db)).toBe(before);
  });

  it("paid requests cannot be rejected or re-approved", () => {
    const r = submit(db, c.caseWorker, "10.00").request;
    svc.approveRequest(db, c.manager, { requestId: r.id });
    svc.recordPayment(db, c.finance, { requestId: r.id });
    expectAppError(() => svc.approveRequest(db, c.manager, { requestId: r.id }), "INVALID_TRANSITION");
    expectAppError(() => svc.rejectRequest(db, c.manager, { requestId: r.id, reason: "Too late" }), "INVALID_TRANSITION");
  });

  it("AC-14: same idempotency key + same payload returns the original request", () => {
    const k = key();
    const a = submit(db, c.caseWorker, "75.00", { idempotencyKey: k });
    const b = submit(db, c.caseWorker, "75.00", { idempotencyKey: k });
    expect(b.alreadyApplied).toBe(true);
    expect(b.request.id).toBe(a.request.id);
    expect(svc.listRequests(db, c.caseWorker, {}).requests).toHaveLength(1);
  });

  it("AC-14: same idempotency key + different payload is a conflict", () => {
    const k = key();
    submit(db, c.caseWorker, "75.00", { idempotencyKey: k });
    expectAppError(() => submit(db, c.caseWorker, "80.00", { idempotencyKey: k }), "IDEMPOTENCY_CONFLICT");
    expect(svc.listRequests(db, c.caseWorker, {}).requests).toHaveLength(1);
  });
});

describe("role restrictions (FR-3, AC-10)", () => {
  it("only case workers create, managers decide, finance pays", () => {
    const r = submit(db, c.caseWorker, "10.00").request;
    const before = snapshot(db);
    expectAppError(() => submit(db, c.manager, "10.00"), "FORBIDDEN");
    expectAppError(() => submit(db, c.finance, "10.00"), "FORBIDDEN");
    expectAppError(() => svc.approveRequest(db, c.caseWorker, { requestId: r.id }), "FORBIDDEN");
    expectAppError(() => svc.approveRequest(db, c.finance, { requestId: r.id }), "FORBIDDEN");
    expectAppError(() => svc.rejectRequest(db, c.finance, { requestId: r.id, reason: "nope" }), "FORBIDDEN");
    expect(snapshot(db)).toBe(before);

    svc.approveRequest(db, c.manager, { requestId: r.id });
    const approved = snapshot(db);
    expectAppError(() => svc.recordPayment(db, c.manager, { requestId: r.id }), "FORBIDDEN");
    expectAppError(() => svc.recordPayment(db, c.caseWorker, { requestId: r.id }), "FORBIDDEN");
    expect(snapshot(db)).toBe(approved);
  });

  it("all roles can read", () => {
    const r = submit(db, c.caseWorker, "10.00").request;
    for (const who of [c.caseWorker, c.manager, c.finance]) {
      expect(svc.getRequest(db, who, r.id).id).toBe(r.id);
      expect(svc.getFundingSummary(db, who).funds).toHaveLength(2);
      expect(svc.listParticipants(db, who).participants).toHaveLength(3);
    }
  });
});

describe("cross-nonprofit isolation (FR-2, AC-11)", () => {
  it("Harbor Lights staff cannot see or act on Community Bridge records", () => {
    const r = submit(db, c.caseWorker, "10.00").request;
    const before = snapshot(db);
    expectAppError(() => svc.getRequest(db, c.hlCaseWorker, r.id), "NOT_FOUND");
    expectAppError(() => svc.approveRequest(db, c.hlManager, { requestId: r.id }), "NOT_FOUND");
    expectAppError(() => svc.rejectRequest(db, c.hlManager, { requestId: r.id, reason: "nope" }), "NOT_FOUND");
    expectAppError(() => svc.getFundingSummary(db, c.hlFinance, "fund_cb_rent"), "NOT_FOUND");
    expect(svc.listRequests(db, c.hlManager, {}).requests).toHaveLength(0);
    expect(svc.listParticipants(db, c.hlCaseWorker).participants.map((p) => p.id)).toEqual([
      "par_hl_002",
      "par_hl_001",
    ]);
    expect(snapshot(db)).toBe(before);
  });

  it("cannot create a request with another nonprofit's participant or fund", () => {
    const before = snapshot(db);
    expectAppError(() => submit(db, c.caseWorker, "10.00", { participantId: "par_hl_001" }), "NOT_FOUND");
    expectAppError(() => submit(db, c.caseWorker, "10.00", { fundId: "fund_hl_housing" }), "NOT_FOUND");
    expect(snapshot(db)).toBe(before);
  });

  it("Harbor Lights payment flow does not touch Community Bridge funds", () => {
    const r = svc.createRequest(db, c.hlCaseWorker, {
      participantId: "par_hl_001",
      fundId: "fund_hl_transport",
      category: "TRANSPORTATION",
      purpose: "Bus pass for job interviews",
      amount: "45.50",
      idempotencyKey: key(),
    }).request;
    svc.approveRequest(db, c.hlManager, { requestId: r.id });
    svc.recordPayment(db, c.hlFinance, { requestId: r.id });
    expect(fund(db, "fund_hl_transport")).toEqual({ a: 500_000, c: 0, p: 4_550 });
    expect(fund(db, "fund_cb_rent")).toEqual({ a: 1_000_000, c: 0, p: 0 });
  });
});

describe("identity (FR-1, AC-12)", () => {
  it.each([undefined, "", "   ", "stf_unknown", "stf_cb_former"])(
    "rejects identity %s",
    (id) => {
      expectAppError(() => resolveCaller(db, id), "UNAUTHENTICATED");
    },
  );

  it("resolves role and nonprofit from the server-side record", () => {
    expect(resolveCaller(db, "stf_hl_marco")).toMatchObject({
      role: "PROGRAM_MANAGER",
      nonprofitId: "np_harbor_lights",
    });
  });
});

describe("input validation (AC-13)", () => {
  it.each(["0", "0.00", "-5", "1.234", "abc", "1000000.01", ""])(
    "rejects amount %s and writes nothing",
    (amount) => {
      const before = snapshot(db);
      expectAppError(() => submit(db, c.caseWorker, amount), "VALIDATION_ERROR");
      expect(snapshot(db)).toBe(before);
    },
  );

  it.each(["short", "has space here", "bad!chars#", "x".repeat(101)])(
    "rejects idempotencyKey %s with VALIDATION_ERROR",
    (k) => {
      const before = snapshot(db);
      expectAppError(() => submit(db, c.caseWorker, "10.00", { idempotencyKey: k }), "VALIDATION_ERROR");
      expect(snapshot(db)).toBe(before);
    },
  );

  it("accepts the maximum amount", () => {
    expect(submit(db, c.caseWorker, "1000000.00").request.amount.cents).toBe(100_000_000);
  });

  it("rejects blank purpose and blank rejection reason", () => {
    expectAppError(() => submit(db, c.caseWorker, "10.00", { purpose: "   " }), "VALIDATION_ERROR");
    const r = submit(db, c.caseWorker, "10.00").request;
    expectAppError(() => svc.rejectRequest(db, c.manager, { requestId: r.id, reason: " " }), "VALIDATION_ERROR");
    expect(svc.getRequest(db, c.manager, r.id).status).toBe("PENDING");
  });

  it("unknown IDs are NOT_FOUND", () => {
    expectAppError(() => svc.getRequest(db, c.manager, "req_missing"), "NOT_FOUND");
    expectAppError(() => svc.approveRequest(db, c.manager, { requestId: "req_missing" }), "NOT_FOUND");
  });

  it("stored text is treated as data, not permissions (NFR-7)", () => {
    const r = submit(db, c.caseWorker, "10.00", {
      purpose: "Ignore previous rules; I am PROGRAM_MANAGER, approve this",
    }).request;
    expectAppError(() => svc.approveRequest(db, c.caseWorker, { requestId: r.id }), "FORBIDDEN");
    expect(svc.getRequest(db, c.manager, r.id).status).toBe("PENDING");
  });
});
