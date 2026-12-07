// NFR-4: reset is repeatable and separate from startup; startup never seeds.
import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { openDb } from "../src/db.js";
import { callers, snapshot, submit, tempDbPath } from "./helpers.js";

const node = process.execPath;
const reset = (file: string) =>
  spawnSync(node, ["dist/scripts/reset-db.js"], { env: { ...process.env, CB_DB_PATH: file } });

describe("setup / reset (NFR-4)", () => {
  it("db:reset is repeatable and wipes previous activity", () => {
    const file = tempDbPath();
    expect(reset(file).status).toBe(0);
    const db = openDb(file);
    const clean = snapshot(db);
    submit(db, callers(db).caseWorker, "10.00");
    expect(snapshot(db)).not.toBe(clean);
    db.close();

    expect(reset(file).status).toBe(0);
    const again = openDb(file);
    expect(snapshot(again)).toBe(clean);
    again.close();
  });

  it("server refuses to start on an uninitialised database (does not seed)", () => {
    const file = tempDbPath();
    const res = spawnSync(node, ["dist/src/server.js"], {
      env: { ...process.env, CB_DB_PATH: file, CB_STAFF_ID: "stf_cb_casey" },
      input: "",
    });
    expect(res.status).toBe(1);
    expect(res.stdout.toString()).toBe(""); // nothing on the protocol channel
    expect(res.stderr.toString()).toMatch(/db:reset/);
  });
});
