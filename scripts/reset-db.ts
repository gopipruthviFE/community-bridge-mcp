// Repeatable setup/reset (NFR-4): drops all data, recreates schema, loads seed data.
// Separate from `npm start`, which never modifies data on startup.
import { openDb, resolveDbPath } from "../src/db.js";
import { resetAndSeed, FUNDS, STAFF } from "../src/seed.js";

const file = resolveDbPath();
const db = openDb(file);
resetAndSeed(db);
db.close();

process.stderr.write(`Database reset and seeded: ${file}\n`);
process.stderr.write(`Fixture identities (set CB_STAFF_ID):\n`);
for (const s of STAFF) {
  process.stderr.write(`  ${s.id.padEnd(16)} ${s.role.padEnd(16)} ${s.np}${s.active ? "" : " (inactive)"}\n`);
}
process.stderr.write(`Funds: ${FUNDS.map((f) => f.id).join(", ")}\n`);
