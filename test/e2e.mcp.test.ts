// AC-17 + identity/permission checks through the real MCP stdio protocol.
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connectAs, type Session } from "../scripts/mcp-client.js";
import { freshDb } from "./helpers.js";

let file: string;
const open: Session[] = [];
const as = async (id: string | undefined) => {
  const s = await connectAs(id, file);
  open.push(s);
  return s;
};

beforeAll(() => {
  const fresh = freshDb();
  fresh.db.close();
  file = fresh.file;
});
afterAll(async () => {
  await Promise.all(open.map((s) => s.close()));
});

describe("MCP end-to-end over stdio", () => {
  it("discovers tools with input and output schemas", async () => {
    const s = await as("stf_cb_casey");
    const { tools } = await s.client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "approve_request",
      "create_assistance_request",
      "get_funding_summary",
      "get_request",
      "list_funds",
      "list_participants",
      "list_requests",
      "record_payment",
      "reject_request",
      "whoami",
    ]);
    for (const t of tools) {
      expect(t.inputSchema.type).toBe("object");
      expect(t.outputSchema?.type).toBe("object");
    }
    const create = tools.find((t) => t.name === "create_assistance_request")!;
    // NFR-7: identity/role/nonprofit are never tool arguments.
    expect(Object.keys(create.inputSchema.properties ?? {})).not.toContain("staffId");
    expect(Object.keys(create.inputSchema.properties ?? {})).not.toContain("nonprofitId");
  });

  it("submit -> approve -> pay -> summary with three identities (AC-17)", async () => {
    const casey = await as("stf_cb_casey");
    const created = await casey.call("create_assistance_request", {
      participantId: "par_cb_002",
      fundId: "fund_cb_utility",
      category: "UTILITIES",
      purpose: "Past-due electricity bill",
      amount: "125.40",
      idempotencyKey: randomUUID(),
    });
    expect(created.isError).toBe(false);
    const id = created.data.request.id as string;

    const priya = await as("stf_cb_priya");
    const approved = await priya.call("approve_request", { requestId: id });
    expect(approved.data.request.status).toBe("APPROVED");
    expect(approved.data.fund.available.display).toBe("$2,374.60");

    const frank = await as("stf_cb_frank");
    const paid = await frank.call("record_payment", { requestId: id });
    expect(paid.data.request.status).toBe("PAID");
    const again = await frank.call("record_payment", { requestId: id });
    expect(again.data.alreadyApplied).toBe(true);

    const summary = await frank.call("get_funding_summary", { fundId: "fund_cb_utility" });
    expect(summary.data.funds[0]).toMatchObject({
      committed: { cents: 0 },
      paid: { cents: 12_540 },
      available: { cents: 237_460 },
    });
  });

  it("wrong role gets FORBIDDEN", async () => {
    const frank = await as("stf_cb_frank");
    const res = await frank.call("create_assistance_request", {
      participantId: "par_cb_001",
      fundId: "fund_cb_rent",
      category: "RENT",
      purpose: "Rent",
      amount: "10.00",
      idempotencyKey: randomUUID(),
    });
    expect(res.isError).toBe(true);
    expect(res.data.error.code).toBe("FORBIDDEN");
  });

  it("other nonprofit gets NOT_FOUND for Community Bridge records", async () => {
    const marco = await as("stf_hl_marco");
    const res = await marco.call("get_funding_summary", { fundId: "fund_cb_rent" });
    expect(res.data.error.code).toBe("NOT_FOUND");
  });

  it.each([undefined, "stf_nobody", "stf_cb_former"])(
    "identity %s is UNAUTHENTICATED but tools stay discoverable",
    async (id) => {
      const s = await as(id);
      expect((await s.client.listTools()).tools.length).toBe(10);
      const res = await s.call("whoami");
      expect(res.isError).toBe(true);
      expect(res.data.error.code).toBe("UNAUTHENTICATED");
    },
  );

  it("value errors return the VALIDATION_ERROR envelope (spec R3)", async () => {
    const casey = await as("stf_cb_casey");
    const base = { participantId: "par_cb_001", fundId: "fund_cb_rent", category: "RENT", purpose: "Rent help" };
    for (const args of [
      { ...base, amount: "1.234", idempotencyKey: randomUUID() },
      { ...base, amount: "0.00", idempotencyKey: randomUUID() },
      { ...base, amount: "10.00", idempotencyKey: "short" },
      { ...base, purpose: "ab", amount: "10.00", idempotencyKey: randomUUID() },
    ]) {
      const res = await casey.call("create_assistance_request", args);
      expect(res.isError).toBe(true);
      expect(res.data.error.code).toBe("VALIDATION_ERROR");
    }
  });

  it("schema-invalid arguments are rejected before the handler", async () => {
    const casey = await as("stf_cb_casey");
    const res = await casey.client.callTool({
      name: "create_assistance_request",
      arguments: { participantId: "par_cb_001", fundId: "fund_cb_rent", category: "RENT", purpose: "Rent", amount: 300, idempotencyKey: "short" },
    });
    expect(res.isError).toBe(true);
    expect(JSON.stringify(res.content)).toMatch(/Input validation error/);
    const list = await casey.call("list_requests", { participantId: "par_cb_001" });
    expect(list.data.requests).toHaveLength(0);
  });
});
