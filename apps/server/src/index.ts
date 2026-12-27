import dotenv from "dotenv";
import fs from "node:fs";
import path from "node:path";
for (const envCandidate of [
  path.resolve(process.cwd(), ".env"),
  path.resolve(process.cwd(), "../../.env"),
]) {
  if (fs.existsSync(envCandidate)) {
    dotenv.config({ path: envCandidate });
    break;
  }
}

import http from "node:http";
import { openDatabase } from "./db.js";
import { createApp } from "./app.js";

const PORT = Number(process.env.PORT || 4000);
const db = openDatabase();

let activePort = PORT;
const app = createApp(db, {
  getBaseUrl: () => `http://127.0.0.1:${activePort}`,
});

const server = http.createServer(app);
server.listen(PORT, () => {
  const addr = server.address();
  if (addr && typeof addr === "object") {
    activePort = addr.port;
  }
  console.log(`Twiggy Genie API + MCP server listening on http://localhost:${activePort}`);
  console.log(`MCP endpoint: http://localhost:${activePort}/mcp`);
  console.log(`Eval token endpoint: http://localhost:${activePort}/api/eval/token`);
});
