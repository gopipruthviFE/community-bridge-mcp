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
