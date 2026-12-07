# How AI was used

**Tool:** Claude (Anthropic) as an agentic coding assistant with a shell. I gave it the assignment document, chose the stack (TypeScript, the official MCP SDK, SQLite) and the workflow (spec committed first, one task at a time, tests as the definition of done). Claude drafted the spec, code and tests. I reviewed each step against the spec and accepted nothing without a test or a command result as evidence. The git history shows the order: spec → implementation → tests → docs.

## 1. Requirements analysis and specification

- **Context / prompt:** the full assignment text, plus: *"Write an implementation-ready spec first: requirement IDs, state machine, budget math, data model, MCP tool contracts, permissions, acceptance criteria with failure cases, an ordered plan, production OAuth notes, and open questions with the assumptions used."*
- **Result:** `docs/SPEC.md` v1.0, committed before any code (`3aa2584`). It turned the business example ($300 against $10,000) into AC-1…AC-3, added same-state retries returning `alreadyApplied` (FR-9) and an idempotency key for submissions, and listed 8 open questions with assumptions (for example, an approval that doesn't fit stays Pending).
- **How it was checked:** every AC maps to an automated test (`docs/TRACEABILITY.md`), and the business example is asserted exactly (`$9,700.00` available after both approval and payment).
- **Correction:** during implementation we found that v1.0 contradicted itself: §5.3 said `VALIDATION_ERROR` for another nonprofit's participant or fund, while AC-11 said `NOT_FOUND`. We resolved it to `NOT_FOUND` so existence isn't disclosed (SPEC-CHANGES R2).

## 2. Implementation planning and coding: overspend protection

- **Prompt excerpt:** *"Approval and reservation must be atomic so competing approvals cannot overspend. Protect it at more than one layer and prove it with a test that uses separate OS processes, not just one process."*
- **Result:** a `BEGIN IMMEDIATE` transaction (`tx.immediate()`) with `busy_timeout`, a guarded `UPDATE funds … WHERE allocation − committed − paid >= amount`, a `CHECK` constraint on `funds`, and a status-transition trigger. `test/concurrency.test.ts` forks 10 processes, releases them together, and asserts exactly 3 of 10 $3,000 approvals succeed against $10,000.
- **Independent evidence:** to make sure the test can actually fail, I temporarily broke the code: check funds in JavaScript, unguarded `UPDATE`, and `tx.deferred()` instead of `immediate()`. All 4 concurrency tests then failed. In a direct run, 9 of 10 approvals crashed with `SQLITE_BUSY` (a read→write lock upgrade that `busy_timeout` cannot wait out) instead of returning a clean `INSUFFICIENT_FUNDS`. The CHECK constraint still prevented actual overspending. Restoring `immediate()` made all tests pass again. This is why the transaction mode matters for correct outcomes, not only for safety.

## 3. Debugging and verification: MCP error results

- **Symptom:** after adding the E2E suite, 3 tests failed with `MCP error -32602: Structured content does not match the tool's output schema` on `UNAUTHENTICATED` calls. Before that, the first run failed with `Connection closed` for every test.
- **AI suggestion and fixes:**
  1. *Connection closed:* the test imported the client helper from TS source, so the server path resolved to `src/server.js`, which doesn't exist. Fixed by resolving `dist/src/server.js` from the project root.
  2. *Schema mismatch:* Claude read the SDK's `Client.callTool` and found it validates `structuredContent` against the success `outputSchema` even when `isError` is true. It only does this after `tools/list`, which explains why the FORBIDDEN test (no `listTools` first) passed. The fix: errors carry the envelope in text content only (SPEC-CHANGES R1).
- **Evidence:** the SDK source (`dist/esm/client/index.js`, `callTool`) and the full suite going from 66/69 to 69/69, then 71/71 after adding the setup tests. The suite was repeated 3 times with no flakes.
- **Later review:** asked to review the finished submission critically, Claude pointed out that the same kind of input error came back in two shapes (schema text vs `VALIDATION_ERROR`), that only approvals had a multi-process race test, and that there was no lint or CI. The fixes are in SPEC-CHANGES R3, a payment race test (verified the same way: switching payments to a deferred transaction made it fail), ESLint with 0 findings, coverage thresholds and a GitHub Actions workflow.

