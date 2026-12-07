// Child process for the concurrency tests: its own SQLite connection, so
// competing approvals/payments really race across OS processes (AC-15).
// Usage: race-worker.mjs <dbFile> <requestId> <approve|pay>
import { openDb } from "../../dist/src/db.js";
import { resolveCaller } from "../../dist/src/identity.js";
import { approveRequest, recordPayment } from "../../dist/src/service.js";

const [file, requestId, action = "approve"] = process.argv.slice(2);
const db = openDb(file);
const caller = resolveCaller(db, action === "pay" ? "stf_cb_frank" : "stf_cb_priya");
const run = action === "pay" ? recordPayment : approveRequest;

process.on("message", (msg) => {
  if (msg !== "go") return;
  let result;
  try {
    const out = run(db, caller, { requestId });
    result = { ok: true, alreadyApplied: out.alreadyApplied, paymentId: out.request.paymentId };
  } catch (e) {
    result = { ok: false, code: e.code ?? String(e) };
  }
  db.close();
  process.send(result, () => process.exit(0));
});
process.send("ready");
