// Reproducible MCP client demo (no LLM): discover tools, then
// case worker submits -> manager approves -> finance pays -> funding summary.
// Run: npm run db:reset && npm run demo
import { randomUUID } from "node:crypto";
import { resolveDbPath } from "../src/db.js";
import { connectAs } from "./mcp-client.js";

const db = resolveDbPath();
const show = (label: string, v: unknown) => console.log(`\n== ${label}\n${JSON.stringify(v, null, 2)}`);
// One line per fund: "Emergency Rent Fund: allocation $10,000.00 | committed ... "
const fundLine = (f: any) =>
  `${f.name}: allocation ${f.allocation.display} | committed ${f.committed.display} | ` +
  `paid ${f.paid.display} | available ${f.available.display}`;

async function main() {
  const casey = await connectAs("stf_cb_casey", db); // CASE_WORKER
  const tools = await casey.client.listTools();
  show("tools/list", tools.tools.map((t) => `${t.name}: ${t.description}`));
  show("whoami (case worker)", (await casey.call("whoami")).data);
  show("funding before", (await casey.call("get_funding_summary", { fundId: "fund_cb_rent" })).data.funds.map(fundLine));

  const created = await casey.call("create_assistance_request", {
    participantId: "par_cb_001",
    fundId: "fund_cb_rent",
    category: "RENT",
    purpose: "December rent shortfall after reduced work hours",
    amount: "300.00",
    idempotencyKey: randomUUID(),
  });
  const id = created.data.request.id;
  show("create_assistance_request (Casey, CASE_WORKER)", { id, status: created.data.request.status, fund: fundLine(created.data.fund) });
  await casey.close();

  const priya = await connectAs("stf_cb_priya", db); // PROGRAM_MANAGER
  const approved = await priya.call("approve_request", { requestId: id, note: "Verified lease and income" });
  show("approve_request (Priya, PROGRAM_MANAGER)", { status: approved.data.request.status, fund: fundLine(approved.data.fund) });
  await priya.close();

  const frank = await connectAs("stf_cb_frank", db); // FINANCE
  const paid = await frank.call("record_payment", { requestId: id, paymentReference: "CHK-1001" });
  show("record_payment (Frank, FINANCE)", { status: paid.data.request.status, paymentId: paid.data.request.paymentId, fund: fundLine(paid.data.fund) });
  const retry = await frank.call("record_payment", { requestId: id });
  show("record_payment retry", { alreadyApplied: retry.data.alreadyApplied, fund: fundLine(retry.data.fund) });
  const final = (await frank.call("get_funding_summary")).data;
  show("get_funding_summary (final)", [...final.funds.map(fundLine), fundLine({ name: "TOTAL", ...final.totals })]);
  await frank.close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
