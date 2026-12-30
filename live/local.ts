// Runs the built connector in Cloudflare's local runtime, with Discord's sign-in and Claude's client document simulated.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { convertV4MiniflareOptions, Miniflare, Response } from "miniflare";

const CLIENT = "https://claude.ai/oauth/test-client";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";

const sha256 = (value: string) => createHash("sha256").update(value).digest("base64url");
const verifier = "v".repeat(64);

export const form = (values: Record<string, string>) => ({
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: String(new URLSearchParams(values)),
});

const cookies = (response: { headers: { getSetCookie(): string[] } }) =>
  response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(";")[0])
    .join("; ");

/** Builds the connector as a deploy would, and returns the folder it is in. */
export function build(): string {
  const folder = mkdtempSync(join(tmpdir(), "worker-"));
  const { WRANGLER_OUTPUT_FILE_PATH: _, ...env } = process.env;
  execFileSync("pnpm", ["exec", "wrangler", "deploy", "--dry-run", "--outdir", folder], {
    env: { ...env, WRANGLER_SEND_METRICS: "false" },
    stdio: "pipe",
  });
  return folder;
}

interface Options {
  /** From build(). */
  folder: string;
  origin: string;
  bindings: Record<string, string>;
  /** Answers the bot's requests to Discord. The path has no version in it. */
  discord?: (path: string, request: Request) => Response;
}

export function startLocal({ folder, origin, bindings, discord }: Options) {
  // Set when the browser is sent to Discord, and checked when the connector exchanges the code.
  let discordChallenge = "";
  const logs: string[] = [];

  /** Every request the connector makes. The sign-in code is simply the user's ID, and the token contains it. */
  async function outbound(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.hostname !== "discord.com") {
      return Response.json({
        client_id: url.href,
        client_name: "Claude <test>",
        redirect_uris: [REDIRECT],
        token_endpoint_auth_method: "none",
      });
    }
    const path = url.pathname.replace("/api/v10", "");
    if (path === "/oauth2/token") {
      const form = new URLSearchParams(await request.text());
      if (sha256(form.get("code_verifier") ?? "") !== discordChallenge) return new Response(null, { status: 400 });
      return Response.json({ access_token: `discord-token-${form.get("code")}` });
    }
    if (path === "/users/@me") {
      return Response.json({ id: request.headers.get("authorization")?.replace("Bearer discord-token-", "") });
    }
    return discord?.(path, request) ?? new Response(null, { status: 404 });
  }

  const worker = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      modulesRoot: folder,
      scriptPath: join(folder, "worker.js"),
      compatibilityDate: "2026-12-01",
      compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
      kvNamespaces: ["OAUTH_KV"],
      bindings,
      outboundService: outbound as never,
      handleStructuredLogs: ({ message }) => logs.push(message),
    }),
  );

  const send = (path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
    worker.dispatchFetch(origin + path, { redirect: "manual", ...init });

  const authorizePath = (clientId = CLIENT) =>
    `/authorize?${new URLSearchParams({
      client_id: clientId,
      redirect_uri: REDIRECT,
      response_type: "code",
      state: "s",
      resource: `${origin}/mcp`,
      code_challenge: sha256(verifier),
      code_challenge_method: "S256",
    })}`;

  /** Opens the consent page and approves it. Returns where Discord would send the person back to, and their cookies. */
  async function approve() {
    const page = await send(authorizePath());
    const html = await page.text();
    assert.equal(page.status, 200, "The consent page did not open.");
    const handle = html.match(/name="handle" value="([^"]+)"/)?.[1] ?? "";
    const post = form({ handle, decision: "approve" });
    const redirect = await send("/authorize", { ...post, headers: { ...post.headers, cookie: cookies(page) } });
    const discordUrl = new URL(redirect.headers.get("location") ?? "");
    discordChallenge = discordUrl.searchParams.get("code_challenge") ?? "";
    return { html, discordUrl, state: discordUrl.searchParams.get("state") ?? "", cookie: cookies(redirect) };
  }

  async function signIn(userId: string) {
    const { state, cookie } = await approve();
    const back = await send(`/callback?${new URLSearchParams({ code: userId, state })}`, { headers: { cookie } });
    const location = new URL(back.headers.get("location") ?? "");
    assert.equal(location.origin + location.pathname, REDIRECT);
    const token = await send(
      "/token",
      form({
        grant_type: "authorization_code",
        code: location.searchParams.get("code") ?? "",
        redirect_uri: REDIRECT,
        client_id: CLIENT,
        code_verifier: verifier,
      }),
    );
    return (await token.json()) as { access_token: string; refresh_token: string };
  }

  return {
    CLIENT,
    worker,
    logs,
    send,
    authorizePath,
    approve,
    signIn,
    storage: () => worker.getKVNamespace("OAUTH_KV"),
    stop: () => worker.dispose(),
  };
}

export const removeBuild = (folder: string) => rmSync(folder, { recursive: true });
