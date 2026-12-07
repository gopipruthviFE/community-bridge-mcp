#!/usr/bin/env node
// stdio entry point (NFR-5). Never seeds or wipes data (NFR-4).
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { openDb, resolveDbPath, schemaExists } from "./db.js";
import { log } from "./logger.js";
import { createMcpServer } from "./tools.js";

async function main() {
  const file = resolveDbPath();
  const db = openDb(file);
  if (!schemaExists(db)) {
    log.error("database not initialised; run `npm run db:reset` first", { db: file });
    process.exit(1);
  }
  if (!process.env.CB_STAFF_ID) {
    // Keep running so clients can discover tools; every call returns UNAUTHENTICATED.
    log.warn("CB_STAFF_ID is not set; all tool calls will be rejected");
  }
  const server = createMcpServer({ db, staffId: () => process.env.CB_STAFF_ID });
  await server.connect(new StdioServerTransport());
  log.info("server started", { db: file, staffId: process.env.CB_STAFF_ID ?? null });

  const shutdown = async () => {
    await server.close();
    db.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((e) => {
  log.error("fatal", { err: e instanceof Error ? e.stack : String(e) });
  process.exit(1);
});
