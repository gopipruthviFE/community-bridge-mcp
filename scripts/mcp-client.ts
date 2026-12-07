// Small helper shared by the demo and the E2E test: start the server over stdio
// as a given fixture identity and call tools.
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Works from dist/scripts (compiled demo) and from scripts/ (tests run the TS source).
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.basename(path.dirname(here)) === "dist" ? path.resolve(here, "../..") : path.resolve(here, "..");
export const SERVER_ENTRY = path.join(root, "dist", "src", "server.js");

export interface Session {
  client: Client;
  call: (name: string, args?: Record<string, unknown>) => Promise<ToolOutcome>;
  close: () => Promise<void>;
}

export interface ToolOutcome {
  isError: boolean;
  data: any; // structuredContent, or the parsed error envelope when isError
}

export async function connectAs(staffId: string | undefined, dbPath: string): Promise<Session> {
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "",
    CB_DB_PATH: dbPath,
    LOG_LEVEL: process.env.LOG_LEVEL ?? "warn",
  };
  if (staffId !== undefined) env.CB_STAFF_ID = staffId;
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [SERVER_ENTRY],
    env,
    stderr: "pipe", // server logs stay off the protocol channel
  });
  const client = new Client({ name: "community-bridge-demo", version: "1.0.0" });
  await client.connect(transport);
  return {
    client,
    async call(name, args = {}) {
      const res = await client.callTool({ name, arguments: args });
      if (res.isError) {
        // Business errors carry a JSON envelope in the first text block.
        const first = (res.content as { type: string; text?: string }[])[0];
        let data: unknown = res.content;
        try {
          data = JSON.parse(first?.text ?? "");
        } catch {
          /* schema-level errors are plain text */
        }
        return { isError: true, data };
      }
      return { isError: false, data: res.structuredContent };
    },
    close: () => client.close(),
  };
}
