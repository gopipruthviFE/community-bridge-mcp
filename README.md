# Community Bridge – Emergency Assistance MCP Server

A headless [MCP](https://modelcontextprotocol.io) server for submitting, approving, rejecting and paying emergency-assistance requests against fixed grant funds. Built in TypeScript with the official MCP SDK and SQLite.

## Demo

### Requirements walkthrough: proof for each requirement

![Requirements walkthrough: each requirement checked over MCP with PASS/FAIL](docs/demo/requirements.gif)

`npm run demo:requirements` drives the real MCP server over stdio, as the relevant fixture identity for each step. For every requirement or acceptance criterion it prints the tool call, the observed result and **PASS/FAIL**. The checks are real assertions, and the run exits non-zero if any requirement isn't met. To confirm this, I temporarily let case workers approve requests: 4 checks failed and the run exited with code 1. The video ends with the multi-process concurrency test for NFR-2. Also available as an [MP4](docs/demo/requirements.mp4) and an [asciinema cast](docs/demo/requirements.cast).

### Setup, tests and MCP client demo

![Terminal recording: setup, 71 tests passing, MCP client demo](docs/demo/demo.gif)

A real terminal recording (about 50 s) on a fresh clone. It runs `npm ci` → `db:reset` → all 71 tests → the MCP client demo, which discovers the tools, has the case worker submit $300, the manager approve it and finance pay it, then shows the funding summary with $9,700.00 available. Also available as an [MP4](docs/demo/demo.mp4) and an [asciinema cast](docs/demo/demo.cast).

Both videos were recorded with the scripts in [docs/demo/](docs/demo/). The only addition is a short pause between steps so they can be read.

| Document | Contents |
|---|---|
| [docs/SPEC.md](docs/SPEC.md) | Specification: requirements, states, money, data model, tools, permissions, acceptance criteria, plan, production security, open questions |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Diagrams: high-level design, request lifecycle, approval sequence with concurrency control, data model, module design, production target |
| [docs/SPEC-CHANGES.md](docs/SPEC-CHANGES.md) | Changes after the initial spec and why |
| [docs/TRACEABILITY.md](docs/TRACEABILITY.md) | Requirement → code → test mapping |
| [docs/AI-USAGE.md](docs/AI-USAGE.md) | Three examples of AI-assisted work with evidence |
| [docs/test-results.txt](docs/test-results.txt) | Actual output of the last full test run |

## Setup, run, test

Requires **Node.js 22+** (see `.nvmrc`). Dependencies are pinned to exact versions in `package.json` and `package-lock.json`.

```bash
npm ci                     # install pinned dependencies
npm run build              # compile TypeScript to dist/
npm run db:reset           # create schema + seed data (data/community-bridge.db)
npm test                   # build + all tests (unit, DB guards, concurrency, MCP E2E)
npm run demo               # MCP client demo over stdio (no LLM)
npm run demo:requirements  # requirement-by-requirement checks over MCP (PASS/FAIL; uses its own temp DB)
```

- `npm run db:reset` is the only command that creates or wipes data. Run it again at any time to return to the seed state.
- `npm start` (or `node dist/src/server.js`) only serves the protocol. It exits with an error if the database hasn't been initialised.
- **Environment:**
  - `CB_STAFF_ID` (required): the fixture identity.
  - `CB_DB_PATH`: optional; default `data/community-bridge.db`.
  - `LOG_LEVEL`: `debug`/`info`/`warn`/`error`.
- **Logs** are JSON lines on **stderr**. stdout carries only MCP messages.

### Fixture identities

| `CB_STAFF_ID` | Role | Nonprofit |
|---|---|---|
| `stf_cb_casey` | CASE_WORKER | Community Bridge |
| `stf_cb_priya` | PROGRAM_MANAGER | Community Bridge |
| `stf_cb_frank` | FINANCE | Community Bridge |
| `stf_cb_former` | CASE_WORKER (inactive, always rejected) | Community Bridge |
| `stf_hl_hana` / `stf_hl_marco` / `stf_hl_fatima` | CASE_WORKER / PROGRAM_MANAGER / FINANCE | Harbor Lights Outreach |

Seeded funds:
- **Community Bridge:** Emergency Rent Fund $10,000.00 (`fund_cb_rent`), Utility Relief Fund $2,500.00 (`fund_cb_utility`).
- **Harbor Lights:** Transportation Assistance Fund $5,000.00, Housing Stability Fund $8,000.00.

Participants: `par_cb_001`–`003` and `par_hl_001`–`002`.

### MCP client configuration (for example, Claude Desktop)

Use one server entry per identity. The identity is fixed by the launcher, not by the conversation.

```json
{
  "mcpServers": {
    "community-bridge-casey": {
      "command": "node",
      "args": ["/absolute/path/to/repo/dist/src/server.js"],
      "env": { "CB_STAFF_ID": "stf_cb_casey", "CB_DB_PATH": "/absolute/path/to/repo/data/community-bridge.db" }
    }
  }
}
```

## Tools

`whoami`, `list_participants`, `list_funds`, `create_assistance_request`, `approve_request`, `reject_request`, `record_payment`, `get_request`, `list_requests`, `get_funding_summary`.

- Every tool has zod input and output schemas, which the SDK publishes as JSON Schema.
- Success returns `structuredContent`.
- Business errors return `isError: true` with text `{"error":{"code","message","details"}}`. The codes are `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `VALIDATION_ERROR`, `INVALID_TRANSITION`, `INSUFFICIENT_FUNDS`, `IDEMPOTENCY_CONFLICT` and `INTERNAL`.

## Key design decisions

Diagrams for everything below are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

- **Layers:** `tools.ts` (MCP schemas and error mapping) → `service.ts` (business rules) → SQLite. Identity (`identity.ts`) and permissions (`permissions.ts`) are separate modules, called first on every tool call. The service is transport-agnostic, so an HTTP transport would only change how the `Caller` is produced (spec §9).
- **Money:** integer cents end to end. Amounts are input as decimal strings (`"300.00"`) and parsed without floats. Outputs carry `{cents, display}`.
- **Budget:** `available = allocation − committed − paid`.
  - Approval: `committed += amount`.
  - Payment: `committed → paid`, so available doesn't change.
  - The counters are stored so a DB `CHECK` can enforce `committed + paid ≤ allocation`. Tests reconcile them against request sums after every scenario.
- **Retries:** repeating an action that already happened (approve, reject, pay, or the same `idempotencyKey` with the same payload) returns the current record with `alreadyApplied: true` and has no new effect. A different payload under the same key returns `IDEMPOTENCY_CONFLICT`.
- **Tenancy:** every query binds the caller's `nonprofit_id`, and composite foreign keys stop a request from mixing nonprofits. Another nonprofit's IDs return `NOT_FOUND`, so existence isn't disclosed.
- **Immutability:** there is no edit tool, and a DB trigger rejects changes to request core fields and any status change outside `PENDING→APPROVED|REJECTED` and `APPROVED→PAID`.

### Competing approvals: how they're handled and how it was verified

Each approval runs in a `BEGIN IMMEDIATE` transaction. SQLite grants a single write lock, across processes, and other writers wait up to 5 s (`busy_timeout`). Inside that transaction, the reservation is a guarded `UPDATE … WHERE allocation − committed − paid >= amount`. If no row changes, the transaction rolls back with `INSUFFICIENT_FUNDS`. The `CHECK` constraint is a final safety net.

`test/concurrency.test.ts` forks **10 separate processes**, each with its own DB connection. It waits until all are ready and releases them together, and runs the scenario 3 times:
- 10 × $3,000 against $10,000: exactly 3 succeed and 7 get `INSUFFICIENT_FUNDS`; committed is $9,000.
- 10 approvals of the same request: one reservation, nine `alreadyApplied`.

To prove the test can catch a regression, I temporarily switched to a deferred transaction with an unguarded update. All 4 concurrency tests failed, with 9 of 10 approvals ending in `SQLITE_BUSY` (details in docs/AI-USAGE.md §2).

## Test results (actual)

**71 passed, 0 failed, 0 skipped**, across 6 files, in about 6 s. The full suite was also repeated 3 times with no flakes. Full output is in [docs/test-results.txt](docs/test-results.txt). The requirements walkthrough (`npm run demo:requirements`) adds 23 end-to-end checks over MCP, all passing.

| File | Covers |
|---|---|
| `money.test.ts` | exact parsing and formatting, malformed amounts |
| `service.test.ts` | transitions, budget math, insufficient funds, retries, idempotency, roles, cross-nonprofit access, identity, validation |
| `db-constraints.test.ts` | CHECK, immutability trigger, transition trigger, composite FK |
| `concurrency.test.ts` | multi-process competing approvals |
| `e2e.mcp.test.ts` | real stdio server: discovery and schemas, full flow with 3 identities, FORBIDDEN, NOT_FOUND, UNAUTHENTICATED, schema-invalid input |
| `setup.test.ts` | repeatable reset; startup never seeds |

**Not run:** no test against a real LLM-driven client such as Claude Desktop (out of scope). No load or performance testing.

## Time, limitations, next steps

**Actual time spent:** 1 hour

**Known limitations**
- SQLite with one database file. Correct across processes on one machine, but not designed for multi-host deployment.
- Identity is a trusted fixture chosen by the launcher. There is no authentication (production plan in spec §9).
- No audit log table. Who and when are stored on the request only.
- Pagination is `limit` only (max 100, newest first), with no cursor.
- Retry replays ignore fields that don't affect the outcome (for example, a different `paymentReference` on a payment retry).

**Next priorities**
1. Append-only audit events for every mutation.
2. Streamable HTTP transport with OAuth token validation and membership mapping (spec §9).
3. Postgres with row locks (`SELECT … FOR UPDATE`) and migrations.
4. Cursor pagination and date filters on `list_requests`.
5. Answers to the open questions in spec §10 (caps, fund/category restrictions, caseload visibility).
