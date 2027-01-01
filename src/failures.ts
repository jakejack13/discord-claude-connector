// The only thing the hosted version logs: one of these phrases for each failure. Cloudflare adds the time.
// An error's own text is never logged, because it can quote a request or Discord's answer.
import { DiscordError, Refusal } from "./discord.ts";

/** Errors need the owner's attention. Warnings usually pass by themselves. */
export const FAILURES = {
  "Bot token rejected": "error",
  "Sign-in failed": "error",
  "Unexpected error": "error",
  "Discord unavailable": "warn",
} as const;

export type Failure = keyof typeof FAILURES;

const { error, warn } = console;
const write = { error, warn };

/** Silences everything else. The libraries log details of a request, such as an address that a stranger made up. */
export function logOnlyFailures() {
  for (const level of ["debug", "info", "log", "warn", "error"] as const) console[level] = () => {};
}

export function recordFailure(failure: Failure | undefined) {
  if (failure) write[FAILURES[failure]](failure);
}

/** What to record when a tool throws, or undefined if nothing is wrong. */
export function toolFailure(error: unknown): Failure | undefined {
  if (error instanceof Refusal) return undefined;
  if (!(error instanceof DiscordError)) return "Unexpected error";
  if (error.isTemporary) return "Discord unavailable";
  if (error.status === 401) return "Bot token rejected";
  // Discord can hide a channel from the bot at any moment.
  return error.status === 403 || error.status === 404 ? undefined : "Unexpected error";
}
