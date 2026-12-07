# Community Bridge Emergency Assistance – MCP Server Specification

Status: **v1.1**. v1.0 was committed before any code (commit `3aa2584`). Changes since then are marked **[R1]**–**[R3]** and explained in [SPEC-CHANGES.md](SPEC-CHANGES.md).

## 1. Context, users, goals

A headless MCP server that lets nonprofit staff manage emergency-assistance requests paid from grant funds, through any MCP client (AI assistant or script).

| Actor | Role code | Can do (within own nonprofit only) |
|---|---|---|
| Case worker | `CASE_WORKER` | read everything; submit requests |
| Program manager | `PROGRAM_MANAGER` | read everything; approve / reject requests |
| Finance staff | `FINANCE` | read everything; record simulated payments |

**Goals:** replace spreadsheets with a tool interface that never overspends a fund, never applies a financial effect twice, and never lets staff see or touch another nonprofit's data.

**Non-goals (out of scope):** UI; real payments; OAuth / production identity; hosting; LLM integration; MCP resources/prompts; participant intake, grant applications; partial payments, cancellations, refunds, payment failures; multi-currency; editing or deleting requests; creating funds/participants/staff through tools.

**Assumptions** (see §10 for the questions behind them)
- A1. One currency (USD). Amounts are positive, at most 2 decimals, max $1,000,000.00 per request.
- A2. Each staff member belongs to exactly one nonprofit and has exactly one role.
- A3. Fund allocations are fixed seed data; they do not change in this exercise.
- A4. A request has exactly one participant and one fund, both from the caller's nonprofit.
- A5. Approval of a request that does not fit leaves it Pending (it is not auto-rejected).
- A6. Anyone with read access may see every request in their nonprofit (no per-caseload restriction).
- A7. A reason is mandatory for rejection, optional for approval.

## 2. Requirements

| ID | Requirement |
|---|---|
| **FR-1** Identity | The caller is a trusted fixture identity selected at launch (`CB_STAFF_ID`). The server resolves it to role + nonprofit **on every tool call**. Missing/unknown/inactive → `UNAUTHENTICATED`, no state change. |
| **FR-2** Tenant isolation | Every read and write is filtered by the caller's nonprofit. A record of another nonprofit is reported as `NOT_FOUND` (existence is not disclosed). |
| **FR-3** Role permissions | Enforced per §6 matrix. Violation → `FORBIDDEN`, no state change. |
| **FR-4** Lookup | List/search participants and list funds of the caller's nonprofit. |
| **FR-5** Submit request | Case worker submits participant, fund, category, purpose, amount, `idempotencyKey`. Created as `PENDING`. **No money is reserved.** |
| **FR-6** Approve | `PENDING → APPROVED` only if fund available ≥ amount; reserves the full amount (committed += amount) atomically. Otherwise `INSUFFICIENT_FUNDS`, request stays `PENDING`. |
| **FR-7** Reject | `PENDING → REJECTED` with reason. Funding unchanged. |
| **FR-8** Pay | `APPROVED → PAID` for the full amount: committed −= amount, paid += amount; available unchanged. At most once per request. |
| **FR-9** Retries | Re-applying a transition the request already has (approve an `APPROVED`, reject a `REJECTED`, pay a `PAID`, resubmit the same `idempotencyKey` with the same payload) returns the current record with `alreadyApplied: true` and **no new effect**. Any other disallowed transition → `INVALID_TRANSITION`. |
| **FR-10** Retrieve | Get one request by ID; list requests filtered by status / fund / participant. |
| **FR-11** Funding summary | Per fund: allocation, committed, paid, available; plus nonprofit totals. |
| **FR-12** Immutability | No tool edits a request's participant, fund, amount, category or purpose; the DB rejects such updates. |
| **NFR-1** Money | Exact integer **cents** end-to-end. Inputs are decimal strings (`"300.00"`), never floats. |
| **NFR-2** Atomicity | Approval check-and-reserve and payment are single serialized DB transactions; competing approvals cannot overspend. |
| **NFR-3** No partial effects | Any error (validation, auth, business rule) leaves business state unchanged. |
| **NFR-4** Persistence & setup | SQLite file. `npm run db:reset` (create schema + seed) is separate from `npm start`, which never seeds or wipes. |
| **NFR-5** Transport & logs | stdio transport. stdout carries only MCP protocol; logs go to stderr as JSON lines. |
| **NFR-6** Structured I/O | Every tool declares input and output schemas and returns `structuredContent`. Errors use one error envelope (§5.3). |
| **NFR-7** No privilege from data | Tool arguments, prompts and stored text never affect identity or permissions (no `staffId`/`role`/`nonprofitId` arguments). |

## 3. Business behavior

### 3.1 State machine
```
            approve (funds ok)          pay
PENDING ─────────────────────▶ APPROVED ──────▶ PAID
   │
   └──── reject (reason) ────▶ REJECTED
```
`PAID` and `REJECTED` are terminal. Everything not drawn is `INVALID_TRANSITION` (except same-state retries, FR-9).

### 3.2 Budget math (all integer cents)
- `committed` = Σ amount of `APPROVED` requests on the fund
- `paid` = Σ amount of `PAID` requests on the fund
- `available = allocation − committed − paid`
- Approve(x): requires `available ≥ x`; then `committed += x` (available −= x)
- Pay(x): `committed −= x`, `paid += x` (available unchanged)
- Reject / submit: no change.
- Invariant (enforced by DB `CHECK`): `0 ≤ committed`, `0 ≤ paid`, `committed + paid ≤ allocation`.

Example: fund $10,000.00 → approve $300.00 → available $9,700.00, committed $300.00 → pay → paid $300.00, committed $0.00, available $9,700.00.

### 3.3 Validation
| Field | Rule |
|---|---|
| `amount` | string matching `^\d{1,7}(\.\d{1,2})?$`, > 0, ≤ 1,000,000.00 |
| `category` | `RENT` \| `UTILITIES` \| `TRANSPORTATION` \| `OTHER` |
| `purpose` | trimmed, 3–500 chars |
| `reason` (reject) | trimmed, 3–500 chars; `note` (approve) optional ≤ 500 |
| `idempotencyKey` | 8–100 chars `[A-Za-z0-9_-]`, unique per (nonprofit, creator) |
| IDs | prefixed strings (`req_…`, `fund_…`, `par_…`) |

Stored text is data only; it is never interpreted as instructions or permissions (NFR-7).

### 3.4 Retry / concurrency behavior
- Approve and pay run in `BEGIN IMMEDIATE` transactions (one writer at a time across processes, `busy_timeout` 5 s) and use guarded updates (`… WHERE status = 'PENDING'`, `… WHERE allocation − committed − paid ≥ amount`). If the guard matches 0 rows, the transaction rolls back and the current state is re-read to produce `alreadyApplied` / `INVALID_TRANSITION` / `INSUFFICIENT_FUNDS`.
- Two managers approving the same request: one succeeds, the other gets `alreadyApplied: true` (no second reservation).
- N approvals competing for one fund: approvals are serialized; those that no longer fit get `INSUFFICIENT_FUNDS`.

## 4. Data model (SQLite)

```
nonprofits(id PK, name)
staff(id PK, nonprofit_id FK, name, role CHECK IN roles, active)
participants(id PK, nonprofit_id FK, name, city)
funds(id PK, nonprofit_id FK, name, allocation_cents, committed_cents, paid_cents,
      CHECK committed>=0 AND paid>=0 AND committed+paid<=allocation)
requests(id PK, nonprofit_id FK, participant_id FK, fund_id FK, category, purpose,
         amount_cents CHECK >0, status CHECK IN states,
         idempotency_key, created_by FK staff, created_at,
         decided_by, decided_at, decision_note,
         paid_by, paid_at, payment_id UNIQUE, payment_reference,
         UNIQUE(nonprofit_id, created_by, idempotency_key))
```
- **Ownership:** every business row carries `nonprofit_id`; participant, fund and request must share it (checked in the service; composite FKs `(id, nonprofit_id)` enforce it in the DB).
- **Money:** `INTEGER` cents. Parsing is string → cents without floats; formatting is cents → `"$1,234.56"`.
- `committed_cents` / `paid_cents` are stored counters (so the `CHECK` constraint guards the invariant) and are reconciled against request sums in tests.
- An `UPDATE` trigger rejects changes to immutable request columns (FR-12).

## 5. MCP interface

### 5.1 Tools
| Tool | Roles | Input | Side effects |
|---|---|---|---|
| `whoami` | all | – | none |
| `list_participants` | all | `search?` | none |
| `list_funds` | all | – | none |
| `create_assistance_request` | CASE_WORKER | `participantId, fundId, category, purpose, amount, idempotencyKey` | inserts PENDING request |
| `approve_request` | PROGRAM_MANAGER | `requestId, note?` | status→APPROVED, committed += amount |
| `reject_request` | PROGRAM_MANAGER | `requestId, reason` | status→REJECTED |
| `record_payment` | FINANCE | `requestId, paymentReference?` | status→PAID, committed→paid, new `paymentId` |
| `get_request` | all | `requestId` | none |
| `list_requests` | all | `status?, fundId?, participantId?, limit≤100` | none |
| `get_funding_summary` | all | `fundId?` | none |

Mutating tools carry MCP annotations (`readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`); read tools `readOnlyHint: true`.

### 5.2 Output shapes (structuredContent)
- **Money** = `{ cents: integer, display: "$300.00" }`
- **Request** = `{ id, status, participant:{id,name}, fund:{id,name}, category, purpose, amount: Money, createdBy, createdAt, decidedBy?, decidedAt?, decisionNote?, paidBy?, paidAt?, paymentId?, paymentReference? }`
- **FundSummary** = `{ fundId, name, allocation, committed, paid, available }` (all Money)
- Mutations return `{ request: Request, fund: FundSummary, alreadyApplied: boolean }`.
- `get_funding_summary` returns `{ nonprofit:{id,name}, funds: FundSummary[], totals:{allocation,committed,paid,available} }`.

### 5.3 Errors
Tool results with `isError: true` whose text content is the JSON envelope `{ "error": { "code", "message", "details"? } }`. **[R1]** No `structuredContent` on errors.

| Code | When |
|---|---|
| `UNAUTHENTICATED` | identity missing/unknown/inactive |
| `FORBIDDEN` | role may not perform the action |
| `NOT_FOUND` | ID does not exist **in caller's nonprofit**, including a participant/fund referenced by a new request **[R2]** |
| `VALIDATION_ERROR` | business validation (e.g. amount 0, > cap, blank purpose/reason) |
| `INVALID_TRANSITION` | disallowed state change (`details.currentStatus`) |
| `INSUFFICIENT_FUNDS` | approval exceeds available (`details.available`, `details.requested`) |
| `IDEMPOTENCY_CONFLICT` | same `idempotencyKey`, different payload |
| `INTERNAL` | unexpected; message is generic, details only in logs |

Schema-level argument errors (wrong type, missing field, unknown enum value, over max length) are rejected by the SDK before the handler runs and also return `isError: true` ("Input validation error …"). **[R3]** Value rules (amount format and range, minimum lengths, `idempotencyKey` format) are checked in the service and always return `VALIDATION_ERROR`.

Check order (so nothing leaks): identity → role → load record scoped to nonprofit → validation → state/funds.

## 6. Permissions

| Action | CASE_WORKER | PROGRAM_MANAGER | FINANCE |
|---|---|---|---|
| read (whoami, lookups, requests, summaries) | ✅ | ✅ | ✅ |
| create_assistance_request | ✅ | ❌ | ❌ |
| approve_request / reject_request | ❌ | ✅ | ❌ |
| record_payment | ❌ | ❌ | ✅ |

- Identity comes only from the launch environment (`CB_STAFF_ID`), never from tool input. It is looked up in the `staff` table per call, so deactivation takes effect immediately.
- The matrix lives in one module (`permissions.ts`); every handler calls `authorize(caller, action)` first.
- Every query takes `caller.nonprofitId` as a bound parameter; no query reads business rows without it.

## 7. Acceptance criteria (fixtures: Community Bridge "Emergency Rent Fund" $10,000.00)

| AC | Given / When | Then | Req |
|---|---|---|---|
| AC-1 | case worker submits $300.00 rent request | `PENDING`; fund available still $10,000.00 | FR-5 |
| AC-2 | manager approves it | `APPROVED`; committed $300.00; available $9,700.00 | FR-6 |
| AC-3 | finance pays it | `PAID`; paid $300.00; committed $0.00; available $9,700.00 | FR-8 |
| AC-4 | request of $10,000.01 approved | `INSUFFICIENT_FUNDS`; stays PENDING; fund unchanged | FR-6 |
| AC-5 | exact remaining amount approved | succeeds; available $0.00 | FR-6 |
| AC-6 | approve same request twice | 2nd returns `alreadyApplied: true`; committed counted once | FR-9 |
| AC-7 | pay same request twice | 2nd returns `alreadyApplied: true`, same `paymentId`; paid counted once | FR-8/9 |
| AC-8 | pay a PENDING or REJECTED request; approve a REJECTED one; reject an APPROVED one | `INVALID_TRANSITION`; state unchanged | FR-9 |
| AC-9 | reject PENDING with reason | `REJECTED`; fund unchanged | FR-7 |
| AC-10 | case worker approves / finance creates / manager pays | `FORBIDDEN`; state unchanged | FR-3 |
| AC-11 | Community Bridge staff reads/approves a Harbor Lights request, or uses its fund/participant | `NOT_FOUND`; state unchanged | FR-2 |
| AC-12 | no `CB_STAFF_ID` / unknown ID | every tool → `UNAUTHENTICATED` | FR-1 |
| AC-13 | amount `"0"`, `"-5"`, `"1.234"`, `"abc"`, `1000000.01` | rejected; nothing written | NFR-1 |
| AC-14 | resubmit same `idempotencyKey` + payload / different payload | same request + `alreadyApplied` / `IDEMPOTENCY_CONFLICT` | FR-9 |
| AC-15 | 10 concurrent approvals of $3,000 on a $10,000 fund from separate processes | exactly 3 approved; committed $9,000; never > allocation | NFR-2 |
| AC-16 | `0.10 + 0.20` style amounts | sums exactly ($0.30) | NFR-1 |
| AC-17 | MCP client: list tools → create → approve → pay → summary | works over stdio with 3 identities | NFR-5/6 |

## 8. Implementation plan

| # | Task | Depends | Done when / gate |
|---|---|---|---|
| T1 | Project skeleton, pinned deps, tsconfig, test runner | – | `npm run build` + empty test pass |
| T2 | `money.ts` (parse/format cents) | T1 | AC-13, AC-16 unit tests green |
| T3 | Schema + seed/reset script | T1 | `npm run db:reset` idempotent; CHECK/trigger tests green |
| T4 | Identity + permissions modules | T3 | AC-10, AC-12 unit tests green |
| T5 | Service layer (create/approve/reject/pay/read/summary) | T2–T4 | AC-1…AC-11, AC-14 green; reconciliation invariant holds |
| T6 | Concurrency test with worker threads | T5 | AC-15 green over ≥3 runs |
| T7 | MCP tool layer + stdio server + stderr logging | T5 | tools discoverable; E2E test (AC-17) green |
| T8 | Demo client, README, traceability | T7 | fresh clone → setup → test → demo works |

**Review gate for every task:** typecheck clean, tests for that task's ACs written and passing, diff reviewed by me against this spec.

**Delegating to an AI coding agent:** give one task at a time with (a) the requirement/AC IDs it must satisfy, (b) the files it may touch, (c) the tests that define "done" (written or reviewed by me first for money, state and permission logic), (d) explicit "do not" rules (no floats, no identity in tool args, no stdout logging). Review = read the diff, run the tests, and check every AC ID is covered; reject changes that invent business rules not in this spec — those go to §10 first.

## 9. Production security (HTTP-hosted MCP)

- Run as an MCP **resource server** using Streamable HTTP. The existing OAuth provider (e.g. Okta/Entra/Auth0) is the authorization server; the MCP server publishes Protected Resource Metadata (RFC 9728) pointing to it, and clients use Authorization Code + PKCE.
- On each request: require `Authorization: Bearer`; validate JWT signature against the provider's JWKS (cached, key rotation), `iss`, `aud` = this server's resource URI (RFC 8707 — reject tokens minted for other APIs), `exp/nbf`, and required scopes (e.g. `assistance.read`, `assistance.write`). Opaque tokens → introspection (RFC 7662). Never pass the token through to downstream services.
- Map `sub` (or a stable employee claim) → `staff` row → nonprofit membership + role **from our database**, not from client-supplied headers. Token scopes cap what the client app may do; the role matrix decides what the person may do; both must pass. Unknown/disabled membership → 403.
- Same service layer as today: the transport only produces a `Caller`. Add TLS, rate limiting, audit log of every mutation (who/what/when), and Postgres with `SERIALIZABLE` or `SELECT … FOR UPDATE` instead of SQLite locking.

## 10. Open questions (with assumption used)

1. Is there a per-request or per-participant cap? → per-request cap $1,000,000.00 only (A1).
2. Should a request that doesn't fit be auto-rejected or wait for more funding? → stays Pending (A5).
3. Can a manager approve a request they also submitted? → not possible (roles are distinct, A2); confirm if one person can hold two roles.
4. Should case workers see only their own caseload? → no, whole nonprofit (A6).
5. Do funds have validity periods / allowed categories (e.g. utility fund only for utilities)? → no restriction.
6. Is a rejection reason required, and are approvals ever partial? → reason required; no partial approvals.
7. What payment metadata does finance need (check number, vendor)? → optional free-text `paymentReference`.
8. Retention/audit requirements for decisions and payments? → who/when stored on the request; full audit log deferred.
