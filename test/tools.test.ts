// Error mapping in the MCP layer (NFR-6): unexpected failures become a generic
// INTERNAL error with no internals leaked; uses the SDK's in-memory transport.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { describe, expect, it } from "vitest";
import { createMcpServer } from "../src/tools.js";
import { freshDb } from "./helpers.js";

async function connect(staffId: string) {
  const { db } = freshDb();
  const server = createMcpServer({ db, staffId: () => staffId });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  const client = new Client({ name: "unit", version: "1.0.0" });
  await client.connect(b);
  return { db, client };
}

const text = (r: any) => (r.content as { text: string }[])[0]!.text;

/** Several in-process clients sharing one database, one per fixture identity. */
async function team() {
  const { db } = freshDb();
  const make = async (staffId: string) => {
    const server = createMcpServer({ db, staffId: () => staffId });
    const [a, b] = InMemoryTransport.createLinkedPair();
    await server.connect(a);
    const client = new Client({ name: "unit", version: "1.0.0" });
    await client.connect(b);
    await client.listTools(); // enables client-side output-schema validation
    return (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
  };
  return {
    casey: await make("stf_cb_casey"),
    priya: await make("stf_cb_priya"),
    frank: await make("stf_cb_frank"),
  };
}

describe("MCP tool layer", () => {
  it("returns structuredContent on success", async () => {
    const { client } = await connect("stf_cb_frank");
    const r = await client.callTool({ name: "whoami", arguments: {} });
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent).toMatchObject({ role: "FINANCE" });
  });

  it("maps unexpected failures to INTERNAL without leaking details", async () => {
    const { db, client } = await connect("stf_cb_frank");
    db.close(); // force a driver error inside the handler
    const r = await client.callTool({ name: "get_funding_summary", arguments: {} });
    expect(r.isError).toBe(true);
    expect(r.structuredContent).toBeUndefined();
    const body = JSON.parse(text(r));
    expect(body).toEqual({ error: { code: "INTERNAL", message: "Unexpected server error." } });
    expect(text(r)).not.toMatch(/sqlite|database|stack/i);
  });

  it("every tool returns schema-valid structuredContent in a full workflow", async () => {
    const { casey, priya, frank } = await team();
    const parts: any = await casey("list_participants", { search: "Alex" });
    expect(parts.structuredContent.participants).toEqual([
      { id: "par_cb_001", name: "Alex Rivera", city: "Springfield" },
    ]);
    const funds: any = await casey("list_funds");
    expect(funds.structuredContent.funds).toHaveLength(2);

    const base = { participantId: "par_cb_001", fundId: "fund_cb_rent", category: "RENT", purpose: "Rent help" };
    const a: any = await casey("create_assistance_request", { ...base, amount: "100.00", idempotencyKey: "unit-key-0001" });
    const b: any = await casey("create_assistance_request", { ...base, amount: "50.00", idempotencyKey: "unit-key-0002" });
    const idA = a.structuredContent.request.id;
    const idB = b.structuredContent.request.id;

    expect(((await priya("approve_request", { requestId: idA, note: "ok" })) as any).structuredContent.request.status).toBe("APPROVED");
    expect(((await priya("reject_request", { requestId: idB, reason: "Not eligible" })) as any).structuredContent.request.status).toBe("REJECTED");
    expect(((await frank("record_payment", { requestId: idA, paymentReference: "CHK-1" })) as any).structuredContent.request.status).toBe("PAID");

    const got: any = await frank("get_request", { requestId: idA });
    expect(got.structuredContent.request.paymentReference).toBe("CHK-1");
    const list: any = await frank("list_requests", { status: "REJECTED", fundId: "fund_cb_rent", limit: 5 });
    expect(list.structuredContent.requests.map((r: any) => r.id)).toEqual([idB]);
    const sum: any = await frank("get_funding_summary", { fundId: "fund_cb_rent" });
    expect(sum.structuredContent.totals.paid.display).toBe("$100.00");
  });
});
