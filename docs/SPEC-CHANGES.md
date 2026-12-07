# Specification changes after v1.0

v1.0 (commit `3aa2584`) was written and committed before implementation. These are the significant changes made since then and why.

## R1: Error results carry no `structuredContent`

- **v1.0:** errors returned `isError: true` **and** `structuredContent = { error: … }`.
- **Problem found:** the MCP E2E test failed with `MCP error -32602: Structured content does not match the tool's output schema`. The SDK client (`@modelcontextprotocol/sdk` 1.32.2, `Client.callTool`) validates any `structuredContent` against the tool's success `outputSchema`, **even when `isError` is true**. It only does this after `tools/list` has been called, which is why the first FORBIDDEN test (no `listTools` beforehand) passed and hid the problem.
- **Change:** the error envelope is now only the JSON text in `content[0].text`. Success results still always have schema-valid `structuredContent`.
- **Evidence:** `test/e2e.mcp.test.ts`, "identity … is UNAUTHENTICATED but tools stay discoverable" (lists tools first, then expects a parseable `UNAUTHENTICATED` error).

## R2: A cross-nonprofit participant or fund on create returns `NOT_FOUND`

- **v1.0** contradicted itself: §5.3 said `VALIDATION_ERROR` for "participant/fund not in nonprofit", while AC-11 said `NOT_FOUND`.
- **Change:** `NOT_FOUND`, consistent with FR-2 (never reveal that another nonprofit's ID exists).
- **Evidence:** `test/service.test.ts`, "cannot create a request with another nonprofit's participant or fund".

## R3: Value validation moved from the tool schemas to the service

- **v1.0** put the amount regex, the `idempotencyKey` regex and minimum lengths in the zod tool schemas. The SDK rejects schema failures before the handler runs, so `"1.234"` returned a plain-text "Input validation error" while `"0.00"` returned the structured `VALIDATION_ERROR` envelope. One rule, two error shapes.
- **Found by:** a review of the submission against the brief's "structured results" requirement.
- **Change:** tool schemas now check only shape (types, required fields, enums, maximum lengths). All value rules live in `service.ts` and return `VALIDATION_ERROR`. The schema descriptions still state the formats, so clients and LLMs can see them.
- **Evidence:** `test/e2e.mcp.test.ts`, "value errors return the VALIDATION_ERROR envelope (spec R3)"; `test/service.test.ts`, idempotencyKey format cases; walkthrough check NFR-1 / AC-13.

