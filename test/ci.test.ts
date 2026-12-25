// Checks the final CI job, because merges and deploys rely on it alone.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
const jobs = workflow.slice(workflow.indexOf("\njobs:"));
const ciJob = jobs.slice(jobs.indexOf("\n  ci:"));
const needed = ciJob.match(/needs: \[(.+)\]/)![1].split(", ");

test("the final CI job covers every job that runs before a merge", () => {
  const names = [...jobs.matchAll(/^ {2}([\w-]+):$/gm)].map(([, name]) => name);
  assert.deepEqual(
    names.filter((name) => !["ci", "staging", "deploy", "release"].includes(name)).sort(),
    needed.sort(),
  );
  assert.match(jobs, /\n {2}deploy:\n(?: {4}.*\n)*? {4}needs: ci\n/);
});

test("the final CI job passes only if every job passed, or Dependabot skipped the Discord test", () => {
  const command = ciJob.match(/- run: (jq .+)/)![1];
  const passes = (changed: Record<string, string> = {}, maySkipDiscord = false) => {
    const results = Object.fromEntries(
      needed.map((name) => [name, { result: changed[name] ?? "success", outputs: {} }]),
    );
    const env = { ...process.env, RESULTS: JSON.stringify(results), MAY_SKIP_DISCORD: String(maySkipDiscord) };
    return spawnSync("bash", ["-c", command], { env }).status === 0;
  };
  assert.equal(passes(), true);
  for (const maySkip of [false, true]) {
    for (const name of needed) {
      for (const result of ["failure", "cancelled", "skipped"]) {
        const allowed = maySkip && name === "discord" && result === "skipped";
        assert.equal(passes({ [name]: result }, maySkip), allowed, `${name} ${result}`);
      }
    }
  }
  assert.equal(passes({ discord: "skipped", test: "failure" }, true), false);
});

test("each deploy that passes gets the next release number, once", () => {
  const job = jobs.slice(jobs.indexOf("\n  release:"));
  assert.match(job, /^ {4}needs: deploy$/m);
  const script = job.match(/- run: \|\n((?: {10}.*\n)+)/)![1];
  const folder = mkdtempSync(join(tmpdir(), "release-"));
  // Stands in for GitHub's command: lists the tags below, and prints any release it is asked to create.
  const gh = `#!/bin/bash
if [ "$1" = api ]; then jq -r "\${@: -1}" <<< "$TAGS"; else echo "$@"; fi`;
  writeFileSync(join(folder, "gh"), gh, { mode: 0o755 });
  const release = (tags: Record<string, string>) => {
    const refs = Object.entries(tags).map(([tag, sha]) => ({ ref: `refs/tags/${tag}`, object: { sha } }));
    const env = { PATH: `${folder}:${process.env.PATH}`, GITHUB_SHA: "new", TAGS: JSON.stringify(refs) };
    const { status, stdout, stderr } = spawnSync("bash", ["-e", "-c", script], { env, encoding: "utf8" });
    assert.equal(status, 0, stderr);
    return stdout.trim();
  };
  try {
    const create = (tag: string) => `release create ${tag} --target new --title ${tag} --generate-notes --latest`;
    assert.equal(release({}), create("v1"));
    assert.equal(release({ v1: "a" }), `${create("v2")} --notes-start-tag v1`);
    assert.equal(release({ v1: "a", v10: "b", v9: "c", "v11-old": "d" }), `${create("v11")} --notes-start-tag v10`);
    assert.equal(release({ v1: "a", v2: "new" }), "new 2", "a second run must not release again");
  } finally {
    rmSync(folder, { recursive: true });
  }
});

test("the daily run tests the real Discord in the same way as a pull request", () => {
  const daily = readFileSync(new URL("../.github/workflows/daily.yml", import.meta.url), "utf8");
  const parts = (text: string) => {
    const job = text.slice(text.indexOf("\n  discord:")).split(/\n\n|\n {2}#/)[0];
    return {
      queue: job.match(/ {4}concurrency:\n(?: {6}.*\n)+/)![0],
      steps: job.slice(job.indexOf("    steps:")).trimEnd(),
    };
  };
  assert.match(parts(daily).steps, /node --test live\/privacy\.ts/);
  assert.deepEqual(parts(daily), parts(workflow));
});
