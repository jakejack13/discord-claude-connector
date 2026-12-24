// Runs the real deploy command against a simulated Cloudflare API.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";

const LIVE = "/workers/scripts/discord-claude-connector";
const VERSION = "00000000-0000-4000-8000-000000000000";

const answers: Record<string, unknown> = {
  "GET /workers/services/discord-claude-connector": { default_environment: { script: { tag: "live" } } },
  // What the live connector already has: sign-in storage and the Discord settings.
  [`GET ${LIVE}/settings`]: {
    bindings: [
      { type: "kv_namespace", name: "OAUTH_KV", namespace_id: "live-storage" },
      { type: "secret_text", name: "DISCORD_BOT_TOKEN" },
    ],
  },
  [`GET ${LIVE}/deployments`]: { deployments: [] },
  [`POST ${LIVE}/versions`]: { id: VERSION, resources: { script: { etag: "etag" } } },
  "GET /workers/workers/discord-claude-connector": {
    subdomain: { enabled: true, previews_enabled: false, url: "https://connector.example.workers.dev" },
  },
  [`POST ${LIVE}/subdomain`]: { enabled: true, previews_enabled: false },
};

test("a deploy keeps the live connector's sign-ins and Discord settings", async () => {
  const calls: string[] = [];
  let upload: FormData | undefined;
  const api = createServer(async (request, response) => {
    const path = new URL(request.url!, "http://localhost").pathname.replace("/accounts/test-account", "");
    const call = `${request.method} ${path}`;
    calls.push(call);
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    if (call === `POST ${LIVE}/versions`) {
      const headers = { "Content-Type": request.headers["content-type"]! };
      upload = await new Response(Buffer.concat(chunks), { headers }).formData();
    }
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ success: true, errors: [], messages: [], result: answers[call] ?? [] }));
  });
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));

  const folder = mkdtempSync(join(tmpdir(), "deploy-"));
  const WRANGLER_OUTPUT_FILE_PATH = join(folder, "deploy.ndjson");
  let output = "";
  try {
    await promisify(execFile)("pnpm", ["run", "deploy"], {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        CI: "true",
        WRANGLER_SEND_METRICS: "false",
        CLOUDFLARE_API_BASE_URL: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
        CLOUDFLARE_ACCOUNT_ID: "test-account",
        CLOUDFLARE_API_TOKEN: "test-token",
        WRANGLER_OUTPUT_FILE_PATH,
      },
    });
    output = readFileSync(WRANGLER_OUTPUT_FILE_PATH, "utf8");
  } finally {
    rmSync(folder, { recursive: true });
    api.close();
  }

  assert.ok(upload, "nothing was uploaded");
  const { bindings, keep_bindings } = JSON.parse(String(upload.get("metadata")));
  const storage = bindings.find((binding: { name: string }) => binding.name === "OAUTH_KV");
  // A local copy of wrangler.jsonc may name the storage itself, which keeps it too.
  assert.ok(storage.type === "inherit" || storage.namespace_id, "the sign-in storage would change");
  assert.ok(!calls.includes("POST /storage/kv/namespaces"), "new, empty sign-in storage would be created");
  assert.ok(keep_bindings.includes("secret_text"), "the Discord settings would be removed");
  // live/deployed.ts reads the connector's address from here.
  const deploy = output.split("\n").find((line) => line.includes('"type":"deploy"'));
  assert.deepEqual(JSON.parse(deploy ?? "{}").targets, ["https://connector.example.workers.dev"]);
});
