// Requirements walkthrough over real MCP stdio (no LLM).
// Each step names the requirement / acceptance criterion, makes the real tool
// call as the relevant fixture identity, prints what came back, and asserts
// the outcome the spec requires. Any mismatch prints FAIL and exits non-zero.
//
// Uses its own temporary database, so it never touches data/community-bridge.db.
// Run: npm run build && npm run demo:requirements
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { openDb } from "../src/db.js";
import { resetAndSeed } from "../src/seed.js";
import { connectAs, type Session } from "./mcp-client.js";

const color = process.stdout.isTTY || process.env.FORCE_COLOR;
const c = (code: string) => (s: string) => (color ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = c("1"), green = c("1;32"), red = c("1;31"), cyan = c("1;36"), dim = c("2");

let passed = 0;
const failures: string[] = [];

/** observe/pass are thunks so an unexpected response is reported as FAIL instead of crashing. */
function check(id: string, title: string, call: string, observe: () => string, pass: () => boolean) {
  let observed: string, ok: boolean;
  try {
    observed = observe();
    ok = pass();
  } catch (e) {
    observed = `unexpected response (${e instanceof Error ? e.message : String(e)})`;
    ok = false;
  }
  console.log(`\n${cyan("▶ " + id)}  ${bold(title)}`);
  console.log(`  ${dim("call")}    ${call}`);
  console.log(`  ${dim("result")}  ${observed}`);
  if (ok) {
    passed++;
    console.log(`  ${green("✔ PASS")}`);
  } else {
    failures.push(id);
    console.log(`  ${red("✘ FAIL")}`);
  }
}

const avail = (r: any) => r.data.fund.available.display as string;
const code = (r: any) => (r.isError ? (r.data?.error?.code ?? "SCHEMA_ERROR") : "none");

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cb-walkthrough-"));
  const dbFile = path.join(dir, "walkthrough.db");
  const db = openDb(dbFile);
  resetAndSeed(db);
  db.close();

  const s: Record<string, Session> = {};
  for (const id of ["stf_cb_casey", "stf_cb_priya", "stf_cb_frank", "stf_hl_hana", "stf_hl_marco"]) {
    s[id] = await connectAs(id, dbFile);
  }
  const casey = s.stf_cb_casey!, priya = s.stf_cb_priya!, frank = s.stf_cb_frank!;
  const hana = s.stf_hl_hana!, marco = s.stf_hl_marco!;

  console.log(bold("Community Bridge MCP: requirements walkthrough (spec: docs/SPEC.md)"));
  console.log(dim("Fixture: Emergency Rent Fund (fund_cb_rent) = $10,000.00"));

  // ---- Discovery and interface ----
  const { tools } = await casey.client.listTools();
  const names = tools.map((t) => t.name);
  const allSchemas = tools.every((t) => t.inputSchema?.type === "object" && t.outputSchema?.type === "object");
  check("NFR-6", "Tools are discoverable with input and output schemas", "tools/list",
    () => `${tools.length} tools, all with input+output schema: ${allSchemas}`, () => tools.length === 10 && allSchemas);

  const argNames = tools.flatMap((t) => Object.keys(t.inputSchema.properties ?? {}));
  const leak = argNames.filter((a) => /staff|role|nonprofit/i.test(a));
  check("NFR-7", "No tool argument can set identity, role or nonprofit", "inspect every tool's input schema",
    () => `identity-like arguments found: ${leak.length ? leak.join(", ") : "none"}`, () => leak.length === 0);

  const editTools = names.filter((n) => /edit|update|delete/i.test(n));
  check("FR-12", "Requests cannot be edited after submission (no edit tool)", "inspect tool names",
    () => `edit/update/delete tools: ${editTools.length ? editTools.join(", ") : "none"}`, () => editTools.length === 0);

  // ---- Identity ----
  for (const [label, id] of [["missing", undefined], ["unknown", "stf_nobody"], ["inactive", "stf_cb_former"]] as const) {
    const anon = await connectAs(id, dbFile);
    const r = await anon.call("whoami");
    check("FR-1", `Reject ${label} identity`, `whoami with CB_STAFF_ID=${id ?? "(unset)"}`,
      () => `error ${code(r)}`, () => code(r) === "UNAUTHENTICATED");
    await anon.close();
  }
  const me = await priya.call("whoami");
  check("FR-1", "Identity is resolved on the server to role + nonprofit", "whoami as stf_cb_priya",
    () => `${me.data.name}, ${me.data.role}, ${me.data.nonprofit.name}`,
    () => me.data.role === "PROGRAM_MANAGER" && me.data.nonprofit.id === "np_community_bridge");

  // ---- Lookup ----
  const parts = await casey.call("list_participants");
  const funds = await casey.call("list_funds");
  check("FR-4", "Participant and fund lookup (own nonprofit only)", "list_participants, list_funds as Casey",
    () => `${parts.data.participants.length} participants, funds: ${funds.data.funds.map((f: any) => f.name).join(", ")}`,
    () => parts.data.participants.length === 3 && funds.data.funds.length === 2);

  // ---- Submit ----
  const key = randomUUID();
  const req = {
    participantId: "par_cb_001", fundId: "fund_cb_rent", category: "RENT",
    purpose: "December rent shortfall", amount: "300.00", idempotencyKey: key,
  };
  const created = await casey.call("create_assistance_request", req);
  const id = created.data.request.id as string;
  check("FR-5 / AC-1", "Case worker submits $300; request is PENDING and no money is reserved",
    "create_assistance_request as Casey (CASE_WORKER)",
    () => `status ${created.data.request.status}, available ${avail(created)}`,
    () => created.data.request.status === "PENDING" && avail(created) === "$10,000.00");

  const replay = await casey.call("create_assistance_request", req);
  check("FR-9 / AC-14", "Retried submission (same idempotencyKey) does not create a duplicate",
    "create_assistance_request again with the same key",
    () => `same id: ${replay.data.request.id === id}, alreadyApplied ${replay.data.alreadyApplied}`,
    () => replay.data.request.id === id && replay.data.alreadyApplied === true);

  // ---- Roles and tenancy ----
  const cwApprove = await casey.call("approve_request", { requestId: id });
  const finCreate = await frank.call("create_assistance_request", { ...req, idempotencyKey: randomUUID() });
  check("FR-3 / AC-10", "Wrong roles are refused", "approve as Casey (CASE_WORKER); create as Frank (FINANCE)",
    () => `${code(cwApprove)}, ${code(finCreate)}`, () => code(cwApprove) === "FORBIDDEN" && code(finCreate) === "FORBIDDEN");

  const hlApprove = await marco.call("approve_request", { requestId: id });
  const hlFund = await hana.call("create_assistance_request", {
    ...req, participantId: "par_hl_001", idempotencyKey: randomUUID(),
  });
  check("FR-2 / AC-11", "Other nonprofit cannot see or use Community Bridge records",
    "Harbor Lights manager approves CB request; HL case worker uses CB fund",
    () => `${code(hlApprove)}, ${code(hlFund)}`, () => code(hlApprove) === "NOT_FOUND" && code(hlFund) === "NOT_FOUND");

  const payPending = await frank.call("record_payment", { requestId: id });
  check("AC-8", "Cannot pay a request that is not approved", "record_payment on PENDING as Frank (FINANCE)",
    () => `${code(payPending)} (current ${payPending.data?.error?.details?.currentStatus})`,
    () => code(payPending) === "INVALID_TRANSITION");

  // ---- Approve and pay ----
  const approved = await priya.call("approve_request", { requestId: id, note: "Lease verified" });
  check("FR-6 / AC-2", "Approval reserves the full amount", "approve_request as Priya (PROGRAM_MANAGER)",
    () => `status ${approved.data.request.status}, committed ${approved.data.fund.committed.display}, available ${avail(approved)}`,
    () => approved.data.request.status === "APPROVED" && avail(approved) === "$9,700.00");

  const approvedAgain = await priya.call("approve_request", { requestId: id });
  check("FR-9 / AC-6", "Repeated approval does not reserve twice", "approve_request again",
    () => `alreadyApplied ${approvedAgain.data.alreadyApplied}, committed ${approvedAgain.data.fund.committed.display}`,
    () => approvedAgain.data.alreadyApplied === true && approvedAgain.data.fund.committed.cents === 30_000);

  const paid = await frank.call("record_payment", { requestId: id, paymentReference: "CHK-1001" });
  check("FR-8 / AC-3", "Payment moves committed to paid; available unchanged", "record_payment as Frank (FINANCE)",
    () => `status ${paid.data.request.status}, paid ${paid.data.fund.paid.display}, committed ${paid.data.fund.committed.display}, available ${avail(paid)}`,
    () => paid.data.request.status === "PAID" && paid.data.fund.committed.cents === 0 && avail(paid) === "$9,700.00");

  const paidAgain = await frank.call("record_payment", { requestId: id });
  check("FR-9 / AC-7", "Payment retry succeeds once only", "record_payment again",
    () => `alreadyApplied ${paidAgain.data.alreadyApplied}, same paymentId ${paidAgain.data.request.paymentId === paid.data.request.paymentId}, paid ${paidAgain.data.fund.paid.display}`,
    () => paidAgain.data.alreadyApplied === true && paidAgain.data.fund.paid.cents === 30_000);

  // ---- Insufficient funds, reject, terminal states ----
  const big = await casey.call("create_assistance_request", {
    ...req, amount: "9700.01", purpose: "Full-year arrears", idempotencyKey: randomUUID(),
  });
  const bigId = big.data.request.id as string;
  const tooMuch = await priya.call("approve_request", { requestId: bigId });
  const stillPending = await priya.call("get_request", { requestId: bigId });
  check("FR-6 / AC-4", "Approval that would overspend is refused and changes nothing",
    "approve $9,700.01 when $9,700.00 is available",
    () => `${code(tooMuch)}; request still ${stillPending.data.request.status}`,
    () => code(tooMuch) === "INSUFFICIENT_FUNDS" && stillPending.data.request.status === "PENDING");

  const rejected = await priya.call("reject_request", { requestId: bigId, reason: "Exceeds remaining fund" });
  check("FR-7 / AC-9", "Rejecting a pending request leaves funding unchanged", "reject_request as Priya",
    () => `status ${rejected.data.request.status}, available ${avail(rejected)}`,
    () => rejected.data.request.status === "REJECTED" && avail(rejected) === "$9,700.00");

  const approveRejected = await priya.call("approve_request", { requestId: bigId });
  check("AC-8", "Rejected requests cannot be approved", "approve_request on REJECTED",
    () => code(approveRejected), () => code(approveRejected) === "INVALID_TRANSITION");

  // ---- Money validation ----
  const badPrecision = await casey.call("create_assistance_request", { ...req, amount: "1.234", idempotencyKey: randomUUID() });
  const zero = await casey.call("create_assistance_request", { ...req, amount: "0.00", idempotencyKey: randomUUID() });
  check("NFR-1 / AC-13", "Amounts must be positive with at most 2 decimals (exact cents)",
    'create with amount "1.234" and "0.00"', () => `${code(badPrecision)}, ${code(zero)}`,
    () => code(badPrecision) === "VALIDATION_ERROR" && code(zero) === "VALIDATION_ERROR");

  // ---- Retrieval and summary ----
  const list = await frank.call("list_requests", {});
  const statuses = list.data.requests.map((r: any) => r.status).sort().join(", ");
  check("FR-10", "Retrieve requests with current statuses", "list_requests as Frank",
    () => `${list.data.requests.length} requests: ${statuses}`, () => statuses === "PAID, REJECTED");

  const sum = await frank.call("get_funding_summary");
  const t = sum.data.totals;
  check("FR-11", "Funding summary per fund and totals", "get_funding_summary as Frank",
    () => `allocation ${t.allocation.display}, committed ${t.committed.display}, paid ${t.paid.display}, available ${t.available.display}`,
    () => t.paid.cents === 30_000 && t.committed.cents === 0 && t.available.cents === 1_220_000);

  for (const x of Object.values(s)) await x.close();

  console.log(`\n${bold("Result:")} ${passed} checks passed, ${failures.length} failed`);
  console.log(dim("NFR-2 (competing approvals) is proven by the multi-process test: npx vitest run test/concurrency.test.ts"));
  if (failures.length) {
    console.log(red(`Failed: ${failures.join(", ")}`));
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
