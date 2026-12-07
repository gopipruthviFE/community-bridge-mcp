# Requirement → implementation → test

Test files are in `test/`. Each test name contains the AC ID where one applies.

| Req | Implementation | Tests |
|---|---|---|
| FR-1 Identity | `src/identity.ts` `resolveCaller` (called per tool call in `src/tools.ts` `handle`); `src/server.ts` reads `CB_STAFF_ID` | `service.test.ts` › identity (AC-12); `e2e.mcp.test.ts` › "identity … is UNAUTHENTICATED" |
| FR-2 Tenant isolation | `nonprofit_id` bound in every query in `src/service.ts` (`loadRequest`, `loadFund`, `assertParticipant`, list queries); composite FKs in `src/db.ts` | `service.test.ts` › cross-nonprofit isolation (AC-11); `db-constraints.test.ts` › composite FK; `e2e` › NOT_FOUND |
| FR-3 Roles | `src/permissions.ts` `PERMISSIONS`, `authorize` (first line of each service function) | `service.test.ts` › role restrictions (AC-10); `e2e` › FORBIDDEN |
| FR-4 Lookup | `listParticipants`, `getFundingSummary`; tools `list_participants`, `list_funds` | `service.test.ts` › "all roles can read" |
| FR-5 Submit | `createRequest` | AC-1 in `service.test.ts`; `e2e` › AC-17 |
| FR-6 Approve | `approveRequest` (guarded `UPDATE funds … >= ?`) | AC-2, AC-4, AC-5, "paid money is not available again" |
| FR-7 Reject | `rejectRequest` | AC-9, "rejecting twice" |
| FR-8 Pay | `recordPayment` | AC-3, AC-7; `concurrency.test.ts` › "10 processes paying the same request pay it once" |
| FR-9 Retries | `alreadyApplied` branches and the idempotency lookup in `createRequest` | AC-6, AC-7, AC-8, AC-14; concurrency "same request reserve it once" |
| FR-10 Retrieve | `getRequest`, `listRequests` | used throughout (AC-4, AC-14, e2e) |
| FR-11 Summary | `getFundingSummary` | AC-1…AC-3 totals; `e2e` › AC-17 |
| FR-12 Immutability | no edit tool; trigger `requests_immutable_fields` in `src/db.ts` | `db-constraints.test.ts` › "blocks editing" |
| NFR-1 Money | `src/money.ts`; `INTEGER` cents in `src/db.ts` | `money.test.ts` (AC-13, AC-16); `service.test.ts` › input validation |
| NFR-2 Atomicity | `tx.immediate()` + guarded updates in `src/service.ts`; `CHECK` on `funds`; status trigger | `concurrency.test.ts` (AC-15, approval and payment races); `db-constraints.test.ts` |
| NFR-3 No partial effects | transactions roll back on throw; validation before writes | the `snapshot(db)` before/after assertions in `service.test.ts` |
| NFR-4 Persistence/reset | `scripts/reset-db.ts`, `src/seed.ts`; `server.ts` refuses to start without a schema and never seeds | `setup.test.ts` (reset twice → identical state; server exits without a schema and writes nothing to stdout) |
| NFR-5 stdio/logs | `src/server.ts` (stdio); `src/logger.ts` writes to stderr only | `e2e.mcp.test.ts` (any stdout logging would corrupt the protocol) |
| NFR-6 Structured I/O | zod input/output schemas in `src/tools.ts`; `ok`/`fail` helpers; value rules in `service.ts` (R3) | `tools.test.ts` (every tool's output validated; INTERNAL mapping); `e2e` › schemas, VALIDATION_ERROR envelope, schema-invalid arguments |
| NFR-7 No privilege from data | no identity arguments on any tool; identity from env only | `e2e` › discovery test checks there are no `staffId`/`nonprofitId` arguments; `service.test.ts` › "stored text is treated as data" |

In addition, `scripts/requirements-demo.ts` (`npm run demo:requirements`) re-checks FR-1 to FR-12, NFR-1, NFR-6 and NFR-7 end to end over MCP with PASS/FAIL output; CI runs it on every push.
