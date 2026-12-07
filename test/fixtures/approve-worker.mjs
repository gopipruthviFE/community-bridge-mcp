// Child process for the concurrency test: its own SQLite connection, so
// competing approvals really race across OS processes (AC-15).
import { openDb } from "../../dist/src/db.js";
import { resolveCaller } from "../../dist/src/identity.js";
import { approveRequest } from "../../dist/src/service.js";

const [file, requestId] = process.argv.slice(2);
const db = openDb(file);
const caller = resolveCaller(db, "stf_cb_priya");

process.on("message", (msg) => {
  if (msg !== "go") return;
  let result;
  try {
    const out = approveRequest(db, caller, { requestId });
    result = { ok: true, alreadyApplied: out.alreadyApplied };
  } catch (e) {
    result = { ok: false, code: e.code ?? String(e) };
  }
  db.close();
  process.send(result, () => process.exit(0));
});
process.send("ready");
