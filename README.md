# Community Bridge – Emergency Assistance MCP Server

[![CI](https://github.com/gopipruthviFE/community-bridge-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/gopipruthviFE/community-bridge-mcp/actions/workflows/ci.yml)

A headless [MCP](https://modelcontextprotocol.io) server for submitting, approving, rejecting and paying emergency-assistance requests against fixed grant funds. TypeScript, the official MCP SDK (stdio) and SQLite.

## Demo

**Requirements walkthrough:** `npm run demo:requirements` drives the real server over MCP as the right identity for each step, and prints the requirement ID, tool call, observed result and PASS/FAIL (23 checks). It ends with the 10-process concurrency test. The checks are real assertions: breaking a rule makes it fail and exit 1.

![Requirements walkthrough](docs/demo/requirements.gif)

**Setup, tests and MCP client demo** (fresh clone → `npm ci` → `db:reset` → all tests → submit, approve, pay, summary): [GIF](docs/demo/demo.gif) · [MP4](docs/demo/demo.mp4). Both recordings are real terminal sessions made with the scripts in [docs/demo/](docs/demo/); only short pauses were added so they can be read.

| Document | Contents |
|---|---|
| [docs/SPEC.md](docs/SPEC.md) | Specification (v1.0 committed before any code): requirements, states, money, data model, tools, permissions, acceptance criteria, plan, production security, open questions |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Diagrams: high-level design, lifecycle, approval sequence with concurrency control, data model, modules, production target |
| [docs/SPEC-CHANGES.md](docs/SPEC-CHANGES.md) | Changes after v1.0 and why (R1–R3) |
| [docs/TRACEABILITY.md](docs/TRACEABILITY.md) | Requirement → code → test |
| [docs/AI-USAGE.md](docs/AI-USAGE.md) | AI-assisted work: three examples with evidence and corrections |
| [docs/test-results.txt](docs/test-results.txt) | Output of the last full test run |

## Setup, run, test

Node.js 22+ (`.nvmrc`). All dependencies are pinned exactly (`package.json` + `package-lock.json`).

```bash
npm ci                     # install pinned dependencies
npm run build              # compile to dist/
npm run db:reset           # create schema + seed data (the only command that writes/wipes data)
npm run demo               # MCP client demo over stdio (no LLM)
npm run demo:requirements  # requirement-by-requirement checks over MCP (own temp DB)
npm run verify             # lint + typecheck + tests with coverage + walkthrough (what CI runs)
```

`npm start` only serves the protocol and exits if the database isn't initialised. Environment: `CB_STAFF_ID` (fixture identity, required), `CB_DB_PATH` (default `data/community-bridge.db`), `LOG_LEVEL`. Logs are JSON lines on **stderr**; stdout carries only MCP messages.

**Fixture identities** (`CB_STAFF_ID`):
- **Community Bridge:** `stf_cb_casey` (CASE_WORKER), `stf_cb_priya` (PROGRAM_MANAGER), `stf_cb_frank` (FINANCE), and `stf_cb_former` (inactive, always rejected).
- **Harbor Lights Outreach:** `stf_hl_hana`, `stf_hl_marco`, `stf_hl_fatima` (same three roles).

Seeded funds: Emergency Rent $10,000.00 (`fund_cb_rent`) and Utility Relief $2,500.00 (`fund_cb_utility`) for Community Bridge; Transportation $5,000.00 and Housing $8,000.00 for Harbor Lights. Participants: `par_cb_001`–`003`, `par_hl_001`–`002`.

**MCP client config** (for example, Claude Desktop). Use one entry per identity; the identity is fixed by the launcher, never by the conversation:

```json
{ "mcpServers": { "community-bridge-casey": {
  "command": "node", "args": ["/abs/path/dist/src/server.js"],
  "env": { "CB_STAFF_ID": "stf_cb_casey", "CB_DB_PATH": "/abs/path/data/community-bridge.db" } } } }
```

## Tools

`whoami`, `list_participants`, `list_funds`, `create_assistance_request`, `approve_request`, `reject_request`, `record_payment`, `get_request`, `list_requests`, `get_funding_summary`.

Every tool has zod input and output schemas, and success returns `structuredContent`. Errors return `isError: true` with `{"error":{"code","message","details"}}`. The codes are `UNAUTHENTICATED`, `FORBIDDEN`, `NOT_FOUND`, `VALIDATION_ERROR`, `INVALID_TRANSITION`, `INSUFFICIENT_FUNDS`, `IDEMPOTENCY_CONFLICT` and `INTERNAL` (generic message; details go to logs only).

## Key design decisions

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for diagrams.

- **Layers:** `tools.ts` (MCP shape, error mapping) → `identity.ts` + `permissions.ts` (who, may they) → `service.ts` (business rules, transactions) → SQLite. The service doesn't know about MCP, so an HTTP/OAuth transport only changes how the `Caller` is produced (spec §9).
- **Money:** integer cents end to end. Amounts arrive as decimal strings (`"300.00"`) and are parsed without floats.
- **Budget:** `available = allocation − committed − paid`. Approval does `committed += x`. Payment does `committed −= x, paid += x`, so available is unchanged. A DB `CHECK` enforces `committed + paid ≤ allocation`, and tests reconcile the counters against request sums.
- **Concurrency:** every mutation runs in `BEGIN IMMEDIATE` (one writer across processes), the reservation is a guarded `UPDATE … WHERE available >= amount`, and the CHECK is the last line of defence.
- **Retries:** repeating an action already applied (approve, reject, pay, or the same `idempotencyKey` with the same payload) returns `alreadyApplied: true` with no new effect. The same key with a different payload returns `IDEMPOTENCY_CONFLICT`.
- **Tenancy and integrity:** every query binds the caller's `nonprofit_id`, so another nonprofit's IDs return `NOT_FOUND`. Composite FKs prevent mixed-nonprofit rows, and DB triggers block edits to submitted requests and any transition outside the state machine.
- **Validation (R3):** schemas check shape; value rules live in the service, so the same mistake always produces the same `VALIDATION_ERROR`.

## Verification (actual results)

| Check | Result |
|---|---|
| Tests (`npm test`) | **81 passed, 0 failed**, 7 files, about 7 s; repeated runs had no flakes |
| Coverage (`src/`, CI threshold 95% lines) | 96.7% lines, 96.5% functions, 89.2% branches |
| Race tests (10 OS processes) | 10 × $3,000 vs $10,000 → exactly 3 approved; same request approved or paid 10× → one effect |
| Tests can fail | switching approval or payment to a non-atomic transaction made the race tests fail; letting case workers approve made 4 walkthrough checks fail |
| Requirements walkthrough | 23/23 PASS over MCP |
| Lint / typecheck | ESLint 0 errors, 0 warnings; `tsc` strict over src, scripts and tests |

What each test file covers: `money` (exact parsing), `service` (states, budget, retries, roles, tenancy, identity, validation), `db-constraints` (CHECK, triggers, composite FKs), `concurrency` (approval and payment races), `tools` (every tool in-process, INTERNAL mapping), `e2e.mcp` (real stdio server, three identities, error envelopes), `setup` (repeatable reset; startup never seeds).

**Not run:** an LLM-driven client such as Claude Desktop (out of scope); load or performance testing.

## Time, limitations, next steps

**Actual time spent:** about 2 hours in total.
- **About 1 hour:** the core submission (spec, server, tests, docs; commits 14:30–14:49 IST).
- **About 1 hour afterwards:** review-driven improvements: demo recordings, architecture diagrams, consistent validation (R3), payment race test, lint, coverage and CI.

**Limitations:**
- Single-machine SQLite.
- Trusted fixture identity with no authentication (see spec §9).
- No audit-event table; who and when are stored on the request.
- `limit`-only pagination.
- Retry replays ignore fields that don't affect the outcome (for example, a new `paymentReference`).

**Next priorities:**
1. Append-only audit events.
2. Streamable HTTP with OAuth token validation and membership mapping (spec §9).
3. Postgres with row locks and migrations.
4. Cursor pagination.
5. Answers to the spec §10 open questions.
