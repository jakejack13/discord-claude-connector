// The hosted version. Each person signs in with Discord, and sees only what they can read there themselves.
// It never logs or stores messages, names or Discord sign-in tokens. src/failures.ts has all it can log.

import {
  AuthorizationError,
  authorizationErrorRedirect,
  CimdFetchError,
  type ConsentDescription,
  type OAuthHelpers,
  OAuthProvider,
} from "@cloudflare/workers-oauth-provider";
import type { ExecutionContext, KVNamespace } from "@cloudflare/workers-types";
import { createMcpHandler } from "@modelcontextprotocol/server";
import { callDiscord, Discord, DiscordError, parseIds } from "./discord.ts";
import { logOnlyFailures, recordFailure, toolFailure } from "./failures.ts";
import { createServer } from "./server.ts";

logOnlyFailures();

interface Env {
  DISCORD_BOT_TOKEN: string;
  DISCORD_CLIENT_ID: string;
  DISCORD_SERVER_ID: string;
  DISCORD_CHANNEL_IDS: string;
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
}

const SETTINGS = ["DISCORD_BOT_TOKEN", "DISCORD_CLIENT_ID", "DISCORD_SERVER_ID", "DISCORD_CHANNEL_IDS"] as const;

/** Only Claude's own apps can connect. Each identifies itself with a document on one of these hosts. */
const CLIENT_HOSTS = ["claude.ai", "claude.com"];

const SIGNED_IN_FOR = 30 * 24 * 60 * 60;

const text = (message: string, status: number) => new Response(message, { status });

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

function consentPage(
  { clientName, clientDomain, redirectHost, redirectIsLoopback }: ConsentDescription,
  handle: string,
) {
  return `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Connect Discord to Claude</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 1rem/1.5 system-ui; max-width: 32rem; margin: 3rem auto; padding: 0 1rem; }
  button { font: inherit; padding: 0.5rem 1rem; }
</style>
<h1>Let ${escapeHtml(clientName)} read Discord?</h1>
<p>It will be able to read the channels this connector covers, but only those you can read in Discord yourself.
It can't post, edit or delete.</p>
<p>What it reads is sent to Claude. This request comes from <strong>${escapeHtml(clientDomain ?? "an unknown app")}</strong>,
and access will go to <strong>${escapeHtml(redirectHost)}</strong>.</p>
${redirectIsLoopback ? "<p><strong>That is an app on this computer.</strong> Continue only if you just started connecting from it.</p>" : ""}
<form method="post">
  <input type="hidden" name="handle" value="${escapeHtml(handle)}">
  <button name="decision" value="approve">Continue to Discord</button>
  <button name="decision" value="deny">Cancel</button>
</form>
</html>`;
}

async function sha256Base64Url(value: string) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Buffer.from(digest).toString("base64url");
}

/** Shows who is asking, then sends the person to Discord once they approve. */
async function authorize(request: Request, env: Env) {
  const oauth = env.OAUTH_PROVIDER;
  if (request.method === "GET") {
    const authRequest = await oauth.parseAuthRequest(request);
    if (!CLIENT_HOSTS.includes(new URL(authRequest.clientId).hostname)) {
      return text("Only Claude can use this connector.", 403);
    }
    const details = await oauth.describeConsent(authRequest);
    const { handle, headers } = await oauth.beginConsent(authRequest);
    headers.set("Content-Type", "text/html; charset=utf-8");
    return new Response(consentPage(details, handle), { headers });
  }
  if (request.method !== "POST") return text("Method not allowed", 405);

  const form = await request.formData();
  const handle = String(form.get("handle"));
  if (form.get("decision") !== "approve") {
    return new Response(null, { status: 302, headers: (await oauth.denyConsent(request, handle)).headers });
  }
  const approved = await oauth.approveConsent(request, handle);
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  const { state, headers } = await oauth.beginUpstream(approved.request, {
    data: { verifier },
    headers: approved.headers,
  });
  const query = new URLSearchParams({
    client_id: env.DISCORD_CLIENT_ID,
    response_type: "code",
    redirect_uri: new URL("/callback", request.url).href,
    scope: "identify",
    state,
    code_challenge: await sha256Base64Url(verifier),
    code_challenge_method: "S256",
  });
  headers.set("Location", `https://discord.com/oauth2/authorize?${query}`);
  return new Response(null, { status: 302, headers });
}

/** Returns the ID of the Discord account that signed in. The sign-in token is used once here and not kept. */
async function getDiscordUserId(code: string, verifier: string, redirectUri: string, env: Env): Promise<string> {
  const signal = AbortSignal.timeout(8_000);
  const tokenResponse = await callDiscord(fetch, "https://discord.com/api/v10/oauth2/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id: env.DISCORD_CLIENT_ID,
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      code_verifier: verifier,
    }),
    signal,
  });
  if (!tokenResponse.ok) throw new DiscordError(tokenResponse.status, "Discord refused the sign-in.");
  const { access_token } = (await tokenResponse.json()) as { access_token: string };

  const userResponse = await callDiscord(fetch, "https://discord.com/api/v10/users/@me", {
    headers: { Authorization: `Bearer ${access_token}` },
    signal,
  });
  if (!userResponse.ok) throw new DiscordError(userResponse.status, "Discord did not say who signed in.");
  const { id } = (await userResponse.json()) as { id: string };
  if (!/^\d{17,20}$/.test(id)) throw new Error("Discord returned an unexpected account ID.");
  return id;
}

/** Discord sends the person back here. */
async function finishSignIn(request: Request, env: Env) {
  const url = new URL(request.url);
  const oauth = env.OAUTH_PROVIDER;
  const { request: authRequest, data, headers } = await oauth.finishUpstream<{ verifier: string }>(request);
  const code = url.searchParams.get("code");
  if (!code) {
    headers.set("Location", authorizationErrorRedirect(authRequest, "access_denied"));
    return new Response(null, { status: 302, headers });
  }
  const userId = await getDiscordUserId(code, data.verifier, url.origin + url.pathname, env);
  const { redirectTo } = await oauth.completeAuthorization({
    request: authRequest,
    userId,
    metadata: {},
    scope: authRequest.scope,
    props: { userId },
  });
  headers.set("Location", redirectTo);
  return new Response(null, { status: 302, headers });
}

async function signIn(request: Request, env: Env): Promise<Response> {
  const { pathname } = new URL(request.url);
  try {
    if (pathname === "/authorize") return await authorize(request, env);
    if (pathname === "/callback") return await finishSignIn(request, env);
    return text("Not found", 404);
  } catch (error) {
    if (error instanceof AuthorizationError) {
      return error.redirectTo ? Response.redirect(error.redirectTo, 302) : text(error.description, 400);
    }
    if (error instanceof CimdFetchError) return text("This app could not be verified.", 400);
    recordFailure(error instanceof DiscordError && error.isTemporary ? "Discord unavailable" : "Sign-in failed");
    return text("Sign-in failed. Go back to Claude and try connecting again.", 502);
  }
}

/** Handles a request from Claude. The user ID comes from the sign-in, so Claude can't choose it. */
function handleMcp(request: Request, env: Env, userId: string) {
  const discord = new Discord({
    token: env.DISCORD_BOT_TOKEN,
    serverIds: parseIds(env.DISCORD_SERVER_ID),
    channelIds: parseIds(env.DISCORD_CHANNEL_IDS),
    viewerId: userId,
  });
  return createMcpHandler(() => createServer(discord, (error) => recordFailure(toolFailure(error)))).fetch(request);
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const missing = SETTINGS.filter((name) => !env[name]?.trim());
    if (missing.length > 0) return text(`Not set up yet. Missing: ${missing.join(", ")}`, 503);

    const { origin } = new URL(request.url);
    const provider = new OAuthProvider<Env>({
      apiRoute: "/mcp",
      apiHandler: {
        fetch: (request: Request, env: Env, ctx: ExecutionContext) =>
          handleMcp(request, env, (ctx.props as { userId: string }).userId),
      },
      defaultHandler: { fetch: signIn },
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/token",
      resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin] },
      clientIdMetadataDocumentEnabled: true,
      refreshTokenTTL: SIGNED_IN_FOR,
      refreshTokenIdleTTL: SIGNED_IN_FOR,
    });
    try {
      return await provider.fetch(request, env, ctx);
    } catch {
      // Cloudflare would log the error's own text.
      recordFailure("Unexpected error");
      return text("Something went wrong. Try again shortly.", 500);
    }
  },
};
