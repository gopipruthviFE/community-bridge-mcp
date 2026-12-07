// Synthetic seed data: two nonprofits with staff fixtures, participants and funds.
// All names are fictional.
import { DROP_SQL, SCHEMA_SQL, type DB } from "./db.js";

export const NONPROFITS = [
  { id: "np_community_bridge", name: "Community Bridge" },
  { id: "np_harbor_lights", name: "Harbor Lights Outreach" },
] as const;

// Fixture identities. Select one at launch with CB_STAFF_ID.
export const STAFF = [
  { id: "stf_cb_casey", np: "np_community_bridge", name: "Casey Morgan", role: "CASE_WORKER", active: 1 },
  { id: "stf_cb_priya", np: "np_community_bridge", name: "Priya Shah", role: "PROGRAM_MANAGER", active: 1 },
  { id: "stf_cb_frank", np: "np_community_bridge", name: "Frank Liu", role: "FINANCE", active: 1 },
  { id: "stf_cb_former", np: "np_community_bridge", name: "Robin Former", role: "CASE_WORKER", active: 0 },
  { id: "stf_hl_hana", np: "np_harbor_lights", name: "Hana Okafor", role: "CASE_WORKER", active: 1 },
  { id: "stf_hl_marco", np: "np_harbor_lights", name: "Marco Silva", role: "PROGRAM_MANAGER", active: 1 },
  { id: "stf_hl_fatima", np: "np_harbor_lights", name: "Fatima Noor", role: "FINANCE", active: 1 },
] as const;

export const PARTICIPANTS = [
  { id: "par_cb_001", np: "np_community_bridge", name: "Alex Rivera", city: "Springfield" },
  { id: "par_cb_002", np: "np_community_bridge", name: "Jordan Lee", city: "Springfield" },
  { id: "par_cb_003", np: "np_community_bridge", name: "Sam Patel", city: "Shelbyville" },
  { id: "par_hl_001", np: "np_harbor_lights", name: "Taylor Brooks", city: "Bayport" },
  { id: "par_hl_002", np: "np_harbor_lights", name: "Morgan Diaz", city: "Bayport" },
] as const;

export const FUNDS = [
  { id: "fund_cb_rent", np: "np_community_bridge", name: "Emergency Rent Fund", cents: 1_000_000 },
  { id: "fund_cb_utility", np: "np_community_bridge", name: "Utility Relief Fund", cents: 250_000 },
  { id: "fund_hl_transport", np: "np_harbor_lights", name: "Transportation Assistance Fund", cents: 500_000 },
  { id: "fund_hl_housing", np: "np_harbor_lights", name: "Housing Stability Fund", cents: 800_000 },
] as const;

/** Drop everything, recreate the schema and load seed data in one transaction. */
export function resetAndSeed(db: DB): void {
  const run = db.transaction(() => {
    db.exec(DROP_SQL);
    db.exec(SCHEMA_SQL);
    const np = db.prepare("INSERT INTO nonprofits (id, name) VALUES (?, ?)");
    for (const n of NONPROFITS) np.run(n.id, n.name);
    const st = db.prepare(
      "INSERT INTO staff (id, nonprofit_id, name, role, active) VALUES (?, ?, ?, ?, ?)",
    );
    for (const s of STAFF) st.run(s.id, s.np, s.name, s.role, s.active);
    const pa = db.prepare(
      "INSERT INTO participants (id, nonprofit_id, name, city) VALUES (?, ?, ?, ?)",
    );
    for (const p of PARTICIPANTS) pa.run(p.id, p.np, p.name, p.city);
    const fu = db.prepare(
      "INSERT INTO funds (id, nonprofit_id, name, allocation_cents) VALUES (?, ?, ?, ?)",
    );
    for (const f of FUNDS) fu.run(f.id, f.np, f.name, f.cents);
  });
  run();
}
