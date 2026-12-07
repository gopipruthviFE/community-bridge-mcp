// Business logic (spec §3). Transport-agnostic: the MCP layer and the tests
// both call these functions with a resolved Caller.
//
// Every mutation runs in a BEGIN IMMEDIATE transaction (NFR-2): SQLite grants
// one write lock at a time, across threads and processes, so the
// read-check-write sequence below cannot interleave with a competing writer.
// Any thrown error rolls the whole transaction back (NFR-3).
import { randomUUID } from "node:crypto";
import type { DB } from "./db.js";
import { AppError } from "./errors.js";
import type { Caller } from "./identity.js";
import { authorize } from "./permissions.js";
import { MAX_REQUEST_CENTS, money, parseAmountToCents, type Money } from "./money.js";

export const CATEGORIES = ["RENT", "UTILITIES", "TRANSPORTATION", "OTHER"] as const;
export type Category = (typeof CATEGORIES)[number];
export const STATUSES = ["PENDING", "APPROVED", "REJECTED", "PAID"] as const;
export type Status = (typeof STATUSES)[number];

export interface RequestView {
  id: string;
  status: Status;
  participant: { id: string; name: string };
  fund: { id: string; name: string };
  category: Category;
  purpose: string;
  amount: Money;
  createdBy: string;
  createdAt: string;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  paidBy: string | null;
  paidAt: string | null;
  paymentId: string | null;
  paymentReference: string | null;
}

export interface FundSummary {
  fundId: string;
  name: string;
  allocation: Money;
  committed: Money;
  paid: Money;
  available: Money;
}

export interface MutationResult {
  request: RequestView;
  fund: FundSummary;
  alreadyApplied: boolean;
}

// ---------- row mapping ----------

interface RequestRow {
  id: string;
  status: Status;
  participant_id: string;
  participant_name: string;
  fund_id: string;
  fund_name: string;
  category: Category;
  purpose: string;
  amount_cents: number;
  created_by: string;
  created_at: string;
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  paid_by: string | null;
  paid_at: string | null;
  payment_id: string | null;
  payment_reference: string | null;
}

interface FundRow {
  id: string;
  name: string;
  allocation_cents: number;
  committed_cents: number;
  paid_cents: number;
}

const REQUEST_SELECT = `
  SELECT r.*, p.name AS participant_name, f.name AS fund_name
    FROM requests r
    JOIN participants p ON p.id = r.participant_id
    JOIN funds f        ON f.id = r.fund_id`;

function toRequestView(r: RequestRow): RequestView {
  return {
    id: r.id,
    status: r.status,
    participant: { id: r.participant_id, name: r.participant_name },
    fund: { id: r.fund_id, name: r.fund_name },
    category: r.category,
    purpose: r.purpose,
    amount: money(r.amount_cents),
    createdBy: r.created_by,
    createdAt: r.created_at,
    decidedBy: r.decided_by,
    decidedAt: r.decided_at,
    decisionNote: r.decision_note,
    paidBy: r.paid_by,
    paidAt: r.paid_at,
    paymentId: r.payment_id,
    paymentReference: r.payment_reference,
  };
}

function toFundSummary(f: FundRow): FundSummary {
  return {
    fundId: f.id,
    name: f.name,
    allocation: money(f.allocation_cents),
    committed: money(f.committed_cents),
    paid: money(f.paid_cents),
    available: money(f.allocation_cents - f.committed_cents - f.paid_cents),
  };
}

// ---------- scoped loaders (FR-2: always filter by the caller's nonprofit) ----------

function loadRequest(db: DB, caller: Caller, requestId: string): RequestRow {
  const row = db
    .prepare(`${REQUEST_SELECT} WHERE r.id = ? AND r.nonprofit_id = ?`)
    .get(requestId, caller.nonprofitId) as RequestRow | undefined;
  if (!row) throw new AppError("NOT_FOUND", `Request ${requestId} not found.`);
  return row;
}

function loadFund(db: DB, caller: Caller, fundId: string): FundRow {
  const row = db
    .prepare("SELECT * FROM funds WHERE id = ? AND nonprofit_id = ?")
    .get(fundId, caller.nonprofitId) as FundRow | undefined;
  if (!row) throw new AppError("NOT_FOUND", `Fund ${fundId} not found.`);
  return row;
}

function assertParticipant(db: DB, caller: Caller, participantId: string): void {
  const row = db
    .prepare("SELECT 1 FROM participants WHERE id = ? AND nonprofit_id = ?")
    .get(participantId, caller.nonprofitId);
  if (!row) throw new AppError("NOT_FOUND", `Participant ${participantId} not found.`);
}

function text(
  value: string | undefined,
  field: string,
  opts: { min: number; max: number; required: boolean },
): string | null {
  const v = value?.trim() ?? "";
  if (!v) {
    if (opts.required) throw new AppError("VALIDATION_ERROR", `${field} is required.`);
    return null;
  }
  if (v.length < opts.min || v.length > opts.max) {
    throw new AppError(
      "VALIDATION_ERROR",
      `${field} must be ${opts.min}-${opts.max} characters.`,
    );
  }
  return v;
}

const now = () => new Date().toISOString();

// ---------- reads (FR-4, FR-10, FR-11) ----------

export function whoami(caller: Caller) {
  authorize(caller, "read");
  return {
    staffId: caller.staffId,
    name: caller.name,
    role: caller.role,
    nonprofit: { id: caller.nonprofitId, name: caller.nonprofitName },
  };
}

export function listParticipants(db: DB, caller: Caller, search?: string) {
  authorize(caller, "read");
  const term = search?.trim();
  const rows = db
    .prepare(
      `SELECT id, name, city FROM participants
        WHERE nonprofit_id = ? AND (? IS NULL OR name LIKE '%' || ? || '%')
        ORDER BY name`,
    )
    .all(caller.nonprofitId, term || null, term || null) as {
    id: string;
    name: string;
    city: string;
  }[];
  return { participants: rows };
}

export function getRequest(db: DB, caller: Caller, requestId: string): RequestView {
  authorize(caller, "read");
  return toRequestView(loadRequest(db, caller, requestId));
}

export function listRequests(
  db: DB,
  caller: Caller,
  f: { status?: Status; fundId?: string; participantId?: string; limit?: number },
): { requests: RequestView[] } {
  authorize(caller, "read");
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 100);
  const rows = db
    .prepare(
      `${REQUEST_SELECT}
        WHERE r.nonprofit_id = ?
          AND (? IS NULL OR r.status = ?)
          AND (? IS NULL OR r.fund_id = ?)
          AND (? IS NULL OR r.participant_id = ?)
        ORDER BY r.created_at DESC, r.rowid DESC
        LIMIT ?`,
    )
    .all(
      caller.nonprofitId,
      f.status ?? null,
      f.status ?? null,
      f.fundId ?? null,
      f.fundId ?? null,
      f.participantId ?? null,
      f.participantId ?? null,
      limit,
    ) as RequestRow[];
  return { requests: rows.map(toRequestView) };
}

export function getFundingSummary(db: DB, caller: Caller, fundId?: string) {
  authorize(caller, "read");
  const rows = fundId
    ? [loadFund(db, caller, fundId)]
    : (db
        .prepare("SELECT * FROM funds WHERE nonprofit_id = ? ORDER BY name")
        .all(caller.nonprofitId) as FundRow[]);
  const sum = (k: keyof FundRow) => rows.reduce((s, r) => s + (r[k] as number), 0);
  const allocation = sum("allocation_cents");
  const committed = sum("committed_cents");
  const paid = sum("paid_cents");
  return {
    nonprofit: { id: caller.nonprofitId, name: caller.nonprofitName },
    funds: rows.map(toFundSummary),
    totals: {
      allocation: money(allocation),
      committed: money(committed),
      paid: money(paid),
      available: money(allocation - committed - paid),
    },
  };
}

// ---------- mutations ----------

export interface CreateInput {
  participantId: string;
  fundId: string;
  category: Category;
  purpose: string;
  amount: string;
  idempotencyKey: string;
}

/** FR-5: submit a request. Status PENDING, no money reserved. */
export function createRequest(db: DB, caller: Caller, input: CreateInput): MutationResult {
  authorize(caller, "create_request");

  const cents = parseAmountToCents(input.amount);
  if (cents === null || cents <= 0 || cents > MAX_REQUEST_CENTS) {
    throw new AppError(
      "VALIDATION_ERROR",
      "amount must be a positive USD amount with at most 2 decimals, up to 1000000.00.",
      { amount: input.amount },
    );
  }
  const purpose = text(input.purpose, "purpose", { min: 3, max: 500, required: true })!;
  if (!/^[A-Za-z0-9_-]{8,100}$/.test(input.idempotencyKey ?? "")) {
    throw new AppError(
      "VALIDATION_ERROR",
      "idempotencyKey must be 8-100 characters of letters, digits, '_' or '-'.",
    );
  }

  const tx = db.transaction((): MutationResult => {
    // FR-9: a retried submission with the same key returns the original.
    const existing = db
      .prepare(
        "SELECT id FROM requests WHERE nonprofit_id = ? AND created_by = ? AND idempotency_key = ?",
      )
      .get(caller.nonprofitId, caller.staffId, input.idempotencyKey) as
      | { id: string }
      | undefined;
    if (existing) {
      const r = loadRequest(db, caller, existing.id);
      const same =
        r.participant_id === input.participantId &&
        r.fund_id === input.fundId &&
        r.category === input.category &&
        r.purpose === purpose &&
        r.amount_cents === cents;
      if (!same) {
        throw new AppError(
          "IDEMPOTENCY_CONFLICT",
          "idempotencyKey was already used for a different request.",
          { existingRequestId: r.id },
        );
      }
      return {
        request: toRequestView(r),
        fund: toFundSummary(loadFund(db, caller, r.fund_id)),
        alreadyApplied: true,
      };
    }

    assertParticipant(db, caller, input.participantId);
    const fund = loadFund(db, caller, input.fundId);

    const id = `req_${randomUUID()}`;
    db.prepare(
      `INSERT INTO requests (id, nonprofit_id, participant_id, fund_id, category, purpose,
         amount_cents, status, idempotency_key, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?)`,
    ).run(
      id,
      caller.nonprofitId,
      input.participantId,
      input.fundId,
      input.category,
      purpose,
      cents,
      input.idempotencyKey,
      caller.staffId,
      now(),
    );
    return {
      request: toRequestView(loadRequest(db, caller, id)),
      fund: toFundSummary(fund),
      alreadyApplied: false,
    };
  });
  return tx.immediate();
}

/** FR-6: PENDING -> APPROVED, reserving the full amount atomically. */
export function approveRequest(
  db: DB,
  caller: Caller,
  input: { requestId: string; note?: string },
): MutationResult {
  authorize(caller, "decide_request");
  const note = text(input.note, "note", { min: 1, max: 500, required: false });

  const tx = db.transaction((): MutationResult => {
    const r = loadRequest(db, caller, input.requestId);
    if (r.status === "APPROVED") {
      return result(db, caller, r.id, true);
    }
    if (r.status !== "PENDING") {
      throw invalidTransition(r, "APPROVED");
    }
    // Guarded reservation: only succeeds if the amount still fits.
    const reserved = db
      .prepare(
        `UPDATE funds SET committed_cents = committed_cents + ?
          WHERE id = ? AND nonprofit_id = ?
            AND allocation_cents - committed_cents - paid_cents >= ?`,
      )
      .run(r.amount_cents, r.fund_id, caller.nonprofitId, r.amount_cents);
    if (reserved.changes !== 1) {
      const f = loadFund(db, caller, r.fund_id);
      throw new AppError("INSUFFICIENT_FUNDS", "Fund does not have enough available money.", {
        requested: money(r.amount_cents),
        available: money(f.allocation_cents - f.committed_cents - f.paid_cents),
      });
    }
    const updated = db
      .prepare(
        `UPDATE requests SET status = 'APPROVED', decided_by = ?, decided_at = ?, decision_note = ?
          WHERE id = ? AND nonprofit_id = ? AND status = 'PENDING'`,
      )
      .run(caller.staffId, now(), note, r.id, caller.nonprofitId);
    if (updated.changes !== 1) {
      throw new AppError("INTERNAL", "Request changed during approval.");
    }
    return result(db, caller, r.id, false);
  });
  return tx.immediate();
}

/** FR-7: PENDING -> REJECTED. Funding is untouched. */
export function rejectRequest(
  db: DB,
  caller: Caller,
  input: { requestId: string; reason: string },
): MutationResult {
  authorize(caller, "decide_request");
  const reason = text(input.reason, "reason", { min: 3, max: 500, required: true });

  const tx = db.transaction((): MutationResult => {
    const r = loadRequest(db, caller, input.requestId);
    if (r.status === "REJECTED") return result(db, caller, r.id, true);
    if (r.status !== "PENDING") throw invalidTransition(r, "REJECTED");
    db.prepare(
      `UPDATE requests SET status = 'REJECTED', decided_by = ?, decided_at = ?, decision_note = ?
        WHERE id = ? AND nonprofit_id = ? AND status = 'PENDING'`,
    ).run(caller.staffId, now(), reason, r.id, caller.nonprofitId);
    return result(db, caller, r.id, false);
  });
  return tx.immediate();
}

/** FR-8: APPROVED -> PAID. Moves committed to paid; available is unchanged. */
export function recordPayment(
  db: DB,
  caller: Caller,
  input: { requestId: string; paymentReference?: string },
): MutationResult {
  authorize(caller, "record_payment");
  const ref = text(input.paymentReference, "paymentReference", {
    min: 1,
    max: 100,
    required: false,
  });

  const tx = db.transaction((): MutationResult => {
    const r = loadRequest(db, caller, input.requestId);
    if (r.status === "PAID") return result(db, caller, r.id, true); // payment retry
    if (r.status !== "APPROVED") throw invalidTransition(r, "PAID");
    const moved = db
      .prepare(
        `UPDATE funds SET committed_cents = committed_cents - ?, paid_cents = paid_cents + ?
          WHERE id = ? AND nonprofit_id = ? AND committed_cents >= ?`,
      )
      .run(r.amount_cents, r.amount_cents, r.fund_id, caller.nonprofitId, r.amount_cents);
    if (moved.changes !== 1) {
      throw new AppError("INTERNAL", "Fund commitment is inconsistent with the request.");
    }
    db.prepare(
      `UPDATE requests SET status = 'PAID', paid_by = ?, paid_at = ?, payment_id = ?,
              payment_reference = ?
        WHERE id = ? AND nonprofit_id = ? AND status = 'APPROVED'`,
    ).run(caller.staffId, now(), `pay_${randomUUID()}`, ref, r.id, caller.nonprofitId);
    return result(db, caller, r.id, false);
  });
  return tx.immediate();
}

function result(db: DB, caller: Caller, requestId: string, alreadyApplied: boolean) {
  const r = loadRequest(db, caller, requestId);
  return {
    request: toRequestView(r),
    fund: toFundSummary(loadFund(db, caller, r.fund_id)),
    alreadyApplied,
  };
}

function invalidTransition(r: RequestRow, target: Status): AppError {
  return new AppError(
    "INVALID_TRANSITION",
    `Cannot move request from ${r.status} to ${target}.`,
    { currentStatus: r.status, requestedStatus: target },
  );
}
