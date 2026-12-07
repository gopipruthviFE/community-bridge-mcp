// MCP tool layer (spec §5). Thin: validate input shape, resolve the caller,
// call the service, return structured output or the error envelope.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { DB } from "./db.js";
import { AppError } from "./errors.js";
import { resolveCaller, type Caller } from "./identity.js";
import { log } from "./logger.js";
import { ROLES } from "./permissions.js";
import * as svc from "./service.js";

// ---------- shared schemas ----------

const Money = z.object({
  cents: z.number().int().describe("Exact amount in US cents"),
  display: z.string().describe('Formatted amount, e.g. "$300.00"'),
});

const FundSummary = z.object({
  fundId: z.string(),
  name: z.string(),
  allocation: Money,
  committed: Money.describe("Reserved by approved, unpaid requests"),
  paid: Money,
  available: Money.describe("allocation - committed - paid"),
});

const Request = z.object({
  id: z.string(),
  status: z.enum(svc.STATUSES),
  participant: z.object({ id: z.string(), name: z.string() }),
  fund: z.object({ id: z.string(), name: z.string() }),
  category: z.enum(svc.CATEGORIES),
  purpose: z.string(),
  amount: Money,
  createdBy: z.string(),
  createdAt: z.string(),
  decidedBy: z.string().nullable(),
  decidedAt: z.string().nullable(),
  decisionNote: z.string().nullable(),
  paidBy: z.string().nullable(),
  paidAt: z.string().nullable(),
  paymentId: z.string().nullable(),
  paymentReference: z.string().nullable(),
});

const Mutation = {
  request: Request,
  fund: FundSummary,
  alreadyApplied: z
    .boolean()
    .describe("true if this call was a retry of an action already applied; no new effect"),
};

const Id = (what: string) => z.string().min(1).max(100).describe(`${what} ID`);

const READ = { readOnlyHint: true, openWorldHint: false } as const;
const WRITE = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

// ---------- result helpers ----------

type ToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

function ok(data: object): ToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    structuredContent: data as Record<string, unknown>,
  };
}

// Errors are returned as isError results whose text content is the JSON envelope.
// No structuredContent here: MCP clients validate structuredContent against the
// tool's (success) outputSchema even on errors (see docs/SPEC-CHANGES.md, R1).
function fail(err: AppError): ToolResult {
  const body = {
    error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) },
  };
  return { content: [{ type: "text", text: JSON.stringify(body) }], isError: true };
}

export interface ServerOptions {
  db: DB;
  /** Returns the trusted fixture identity (from the launch environment). */
  staffId: () => string | undefined;
}

export function createMcpServer({ db, staffId }: ServerOptions): McpServer {
  const server = new McpServer(
    { name: "community-bridge-assistance", version: "1.0.0" },
    {
      instructions:
        "Emergency assistance funding for one nonprofit. The caller's identity, role and " +
        "nonprofit are fixed by the server configuration; tool arguments cannot change them. " +
        "Amounts are USD decimal strings like \"300.00\".",
    },
  );

  /** Resolve identity per call, run the action, map errors (FR-1, NFR-6). */
  const handle =
    <A>(tool: string, fn: (caller: Caller, args: A) => object) =>
    async (args: A): Promise<ToolResult> => {
      try {
        const caller = resolveCaller(db, staffId());
        const out = fn(caller, args);
        log.info("tool ok", { tool, staffId: caller.staffId });
        return ok(out);
      } catch (e) {
        if (e instanceof AppError) {
          log.warn("tool rejected", { tool, code: e.code, msg: e.message });
          return fail(e);
        }
        log.error("tool failed", { tool, err: e instanceof Error ? e.stack : String(e) });
        return fail(new AppError("INTERNAL", "Unexpected server error."));
      }
    };

  server.registerTool(
    "whoami",
    {
      title: "Who am I",
      description: "Return the configured staff identity, role and nonprofit.",
      inputSchema: {},
      outputSchema: {
        staffId: z.string(),
        name: z.string(),
        role: z.enum(ROLES),
        nonprofit: z.object({ id: z.string(), name: z.string() }),
      },
      annotations: READ,
    },
    handle("whoami", (c) => svc.whoami(c)),
  );

  server.registerTool(
    "list_participants",
    {
      title: "List participants",
      description: "List participants of your nonprofit, optionally filtered by name.",
      inputSchema: { search: z.string().max(100).optional().describe("Part of a name") },
      outputSchema: {
        participants: z.array(z.object({ id: z.string(), name: z.string(), city: z.string() })),
      },
      annotations: READ,
    },
    handle("list_participants", (c, a: { search?: string }) =>
      svc.listParticipants(db, c, a.search),
    ),
  );

  server.registerTool(
    "list_funds",
    {
      title: "List funds",
      description: "List your nonprofit's funds with allocation, committed, paid and available.",
      inputSchema: {},
      outputSchema: { funds: z.array(FundSummary) },
      annotations: READ,
    },
    handle("list_funds", (c) => ({ funds: svc.getFundingSummary(db, c).funds })),
  );

  server.registerTool(
    "create_assistance_request",
    {
      title: "Submit assistance request",
      description:
        "Case workers only. Submit a request for an existing participant against a fund. " +
        "Created as PENDING; no money is reserved until approval. Reusing the same " +
        "idempotencyKey with the same details returns the original request (safe retry).",
      inputSchema: {
        participantId: Id("Participant"),
        fundId: Id("Fund"),
        category: z.enum(svc.CATEGORIES),
        // Schemas check shape (types, required, enums, max length). Value rules
        // (amount format/range, minimum lengths, key format) are business
        // validation in service.ts, so they all return VALIDATION_ERROR (spec R3).
        purpose: z.string().max(500).describe("What the money is for (3-500 characters)"),
        amount: z
          .string()
          .max(20)
          .describe('USD amount as a decimal string with at most 2 decimals, e.g. "300.00"; max "1000000.00"'),
        idempotencyKey: z
          .string()
          .max(100)
          .describe("Client-generated unique key, 8-100 chars of A-Z a-z 0-9 _ - (e.g. a UUID), for safe retries"),
      },
      outputSchema: Mutation,
      annotations: WRITE,
    },
    handle("create_assistance_request", (c, a: svc.CreateInput) => svc.createRequest(db, c, a)),
  );

  server.registerTool(
    "approve_request",
    {
      title: "Approve request",
      description:
        "Program managers only. Approve a PENDING request and reserve its full amount " +
        "from the fund. Fails with INSUFFICIENT_FUNDS if it does not fit.",
      inputSchema: { requestId: Id("Request"), note: z.string().max(500).optional() },
      outputSchema: Mutation,
      annotations: WRITE,
    },
    handle("approve_request", (c, a: { requestId: string; note?: string }) =>
      svc.approveRequest(db, c, a),
    ),
  );

  server.registerTool(
    "reject_request",
    {
      title: "Reject request",
      description: "Program managers only. Reject a PENDING request. Funding is unchanged.",
      inputSchema: { requestId: Id("Request"), reason: z.string().max(500).describe("3-500 characters") },
      outputSchema: Mutation,
      annotations: WRITE,
    },
    handle("reject_request", (c, a: { requestId: string; reason: string }) =>
      svc.rejectRequest(db, c, a),
    ),
  );

  server.registerTool(
    "record_payment",
    {
      title: "Record simulated payment",
      description:
        "Finance staff only. Record the (simulated) payment of the full amount of an " +
        "APPROVED request. Moves the amount from committed to paid. Can succeed once; " +
        "a retry returns the original payment with alreadyApplied=true.",
      inputSchema: {
        requestId: Id("Request"),
        paymentReference: z.string().max(100).optional().describe("e.g. check number"),
      },
      outputSchema: Mutation,
      annotations: WRITE,
    },
    handle("record_payment", (c, a: { requestId: string; paymentReference?: string }) =>
      svc.recordPayment(db, c, a),
    ),
  );

  server.registerTool(
    "get_request",
    {
      title: "Get request",
      description: "Get one assistance request with its current status.",
      inputSchema: { requestId: Id("Request") },
      outputSchema: { request: Request },
      annotations: READ,
    },
    handle("get_request", (c, a: { requestId: string }) => ({
      request: svc.getRequest(db, c, a.requestId),
    })),
  );

  server.registerTool(
    "list_requests",
    {
      title: "List requests",
      description: "List requests of your nonprofit, newest first, with optional filters.",
      inputSchema: {
        status: z.enum(svc.STATUSES).optional(),
        fundId: Id("Fund").optional(),
        participantId: Id("Participant").optional(),
        limit: z.number().int().min(1).max(100).optional().describe("Default 50"),
      },
      outputSchema: { requests: z.array(Request) },
      annotations: READ,
    },
    handle(
      "list_requests",
      (
        c,
        a: { status?: svc.Status; fundId?: string; participantId?: string; limit?: number },
      ) => svc.listRequests(db, c, a),
    ),
  );

  server.registerTool(
    "get_funding_summary",
    {
      title: "Funding summary",
      description:
        "Allocation, committed, paid and available per fund, plus nonprofit totals. " +
        "Pass fundId for a single fund.",
      inputSchema: { fundId: Id("Fund").optional() },
      outputSchema: {
        nonprofit: z.object({ id: z.string(), name: z.string() }),
        funds: z.array(FundSummary),
        totals: z.object({ allocation: Money, committed: Money, paid: Money, available: Money }),
      },
      annotations: READ,
    },
    handle("get_funding_summary", (c, a: { fundId?: string }) =>
      svc.getFundingSummary(db, c, a.fundId),
    ),
  );

  return server;
}
