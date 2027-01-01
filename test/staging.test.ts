// Runs the staging tools against a local copy of the connector, with Cloudflare's API simulated.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { Response } from "miniflare";
import { build, removeBuild, startLocal } from "../live/local.ts";
import { checkRecords, openStaging, readRecords } from "../live/staging.ts";

const SERVER = "100000000000000001";
const MEMBER = "500000000000000001";
const STRANGER = "500000000000000003";

const discordApi: Record<string, unknown> = {
  "/users/@me/guilds": [{ id: SERVER, name: "Test server" }],
  [`/guilds/${SERVER}`]: { id: SERVER, owner_id: "1", roles: [{ id: SERVER, permissions: "0" }] },
  [`/guilds/${SERVER}/members/${MEMBER}`]: { roles: [] },
  [`/guilds/${SERVER}/channels`]: [],
  [`/guilds/${SERVER}/threads/active`]: { threads: [] },
};

test("staging treats each test sign-in as that person, and stores nothing that outlives an hour", async () => {
  const folder = build();
  // The connector has to know its own address before it starts, so the server in front of it starts first.
  let staging: ReturnType<typeof startLocal>;
  const calls: string[] = [];
  const web = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    const path = request.url ?? "";
    if (path === "/mcp") {
      const headers = Object.fromEntries(
        ["authorization", "content-type", "accept"].map((name) => [name, String(request.headers[name])]),
      );
      const answer = await staging.send(path, { method: "POST", headers, body });
      response.writeHead(answer.status, { "content-type": answer.headers.get("content-type") ?? "" });
      return response.end(await answer.text());
    }
    calls.push(`${request.method} ${path} ${request.headers.authorization}`);
    if (path.endsWith("/telemetry/query")) {
      const events = [{ $metadata: { message: "Sign-in failed" } }];
      return response.end(JSON.stringify({ success: true, result: { events: { events } } }));
    }
    if (request.method === "PUT") {
      const storage = await staging.storage();
      for (const { key, value, expiration } of JSON.parse(body)) await storage.put(key, value, { expiration });
    }
    const result = { bindings: [{ type: "kv_namespace", name: "OAUTH_KV", namespace_id: "staging-storage" }] };
    response.end(JSON.stringify({ success: true, result }));
  });
  await new Promise<void>((resolve) => web.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(web.address() as AddressInfo).port}`;
  staging = startLocal({
    folder,
    origin,
    bindings: {
      DISCORD_BOT_TOKEN: "bot-token",
      DISCORD_CLIENT_ID: "1",
      DISCORD_SERVER_ID: "all",
      DISCORD_CHANNEL_IDS: "all",
    },
    discord: (path) => (discordApi[path] ? Response.json(discordApi[path]) : new Response(null, { status: 404 })),
  });
  const before = { ...process.env };
  Object.assign(process.env, {
    CLOUDFLARE_API_BASE_URL: origin,
    CLOUDFLARE_ACCOUNT_ID: "staging",
    CLOUDFLARE_API_TOKEN: "cloudflare-token",
  });
  try {
    const [member, stranger] = await openStaging(origin, [MEMBER, STRANGER]);
    assert.deepEqual(await member.listServers(), [{ id: SERVER, name: "Test server" }]);
    assert.deepEqual(await member.listChannels(SERVER), []);
    assert.deepEqual(await stranger.listServers(), []);
    await assert.rejects(stranger.listChannels(SERVER), /^Error: That server does not exist, or is not available/);

    assert.deepEqual(await readRecords(0), [{ $metadata: { message: "Sign-in failed" } }]);
    assert.deepEqual(calls, [
      "GET /accounts/staging/workers/scripts/discord-claude-connector/settings Bearer cloudflare-token",
      "PUT /accounts/staging/storage/kv/namespaces/staging-storage/bulk Bearer cloudflare-token",
      "POST /accounts/staging/workers/observability/telemetry/query Bearer cloudflare-token",
    ]);
    const { keys } = await (await staging.storage()).list();
    const limit = Date.now() / 1000 + 60 * 60 + 60;
    assert.ok(keys.length === 2 && keys.every(({ expiration }) => expiration && expiration <= limit));
  } finally {
    process.env = before;
    web.close();
    await staging.stop();
    removeBuild(folder);
  }
});

test("the log check refuses other words, and anything about a request", () => {
  const record = (message: string, extra = {}) => ({ $metadata: { message }, ...extra });
  const secrets = ["192.0.2.1", MEMBER];
  checkRecords([record("Sign-in failed", { $workers: { outcome: "ok" } })], secrets);
  assert.throws(() => checkRecords([record("Sign-in failed: private words")], secrets), /fixed phrase/);
  assert.throws(() => checkRecords([record("Sign-in failed", { headers: { ip: "192.0.2.1" } })], secrets), /a person/);
  assert.throws(() => checkRecords([record("Sign-in failed", { url: `/?id=${MEMBER}` })], secrets), /a person/);
});

test("only staging keeps an error log, without request details", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
  const settings = (text: string) => JSON.parse(text.replace(/^ *\/\/.*$/gm, "")).observability;
  const live = read("../wrangler.jsonc");
  const command = read("../.github/workflows/ci.yml").match(
    /- name: Turn on the error log.*\n +run: \|\n +(.+) wrangler/,
  )![1];
  const staging = spawnSync("bash", ["-c", command.replace("sed -i", "sed")], { input: live, encoding: "utf8" }).stdout;
  const safe = { redact_query_string: true, logs: { invocation_logs: false }, traces: { enabled: false } };
  assert.deepEqual(settings(live), { enabled: false, ...safe });
  assert.deepEqual(settings(staging), { enabled: true, ...safe });
});
