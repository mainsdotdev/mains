// Offline MCP peer for the Codex protocol smoke test. Both servers deliberately
// advertise the same two tools so server and connector selection are independent.
import { createInterface } from "node:readline";
import process from "node:process";

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) continue;
  let result;
  if (method === "initialize") {
    result = {
      protocolVersion: params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: "mains-scope-test", version: "1.0.0" },
    };
  } else if (method === "tools/list") {
    result = { tools: ["canvas", "calendar"].map(name => ({
      name, inputSchema: { type: "object" }, _meta: { connectorId: name },
    })) };
  } else if (method === "ping") {
    result = {};
  }
  const reply = result ? { result } : { error: { code: -32601, message: "Method not found" } };
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...reply }) + "\n");
}
