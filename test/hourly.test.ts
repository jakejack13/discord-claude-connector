// Runs the hourly check against stand-ins for the live connector, because its failure is the outage alert.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

const workflow = readFileSync(new URL("../.github/workflows/hourly.yml", import.meta.url), "utf8");

/** Runs the workflow's own command. Returns whether it passed. */
async function check(LIVE_ADDRESS: string) {
  const command = workflow.match(/- run: (node .+)/)![1];
  const env = { PATH: process.env.PATH, LIVE_ADDRESS };
  const run = spawn("bash", ["-c", command], { cwd: new URL("..", import.meta.url), env, stdio: "ignore" });
  const [status] = await once(run, "exit");
  return status === 0;
}

/** A connector that answers a stranger's tool call with this status. */
async function checkConnector(status: number) {
  const connector = createServer((request, response) => {
    const signInPage = `http://${request.headers.host}/authorize`;
    response.statusCode = request.url === "/mcp" ? status : 200;
    response.end(JSON.stringify({ authorization_endpoint: signInPage }));
  });
  await new Promise<void>((resolve) => connector.listen(0, "127.0.0.1", resolve));
  try {
    return await check(`http://127.0.0.1:${(connector.address() as AddressInfo).port}`);
  } finally {
    connector.close();
  }
}

test("the hourly check passes only if the connector answers and refuses strangers", async () => {
  assert.equal(await checkConnector(401), true);
  assert.equal(await checkConnector(200), false);
});

test("the hourly check fails if it isn't told where the connector is", async () => {
  assert.match(workflow, /LIVE_ADDRESS: \$\{\{ vars\.LIVE_ADDRESS \}\}/);
  assert.equal(await check(""), false);
});
