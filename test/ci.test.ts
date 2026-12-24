// Checks the final CI job, because merges and deploys rely on it alone.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const workflow = readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8");
const jobs = workflow.slice(workflow.indexOf("\njobs:"));
const ciJob = jobs.slice(jobs.indexOf("\n  ci:"));
const needed = ciJob.match(/needs: \[(.+)\]/)![1].split(", ");

test("the final CI job covers every other job except the deploy", () => {
  const names = [...jobs.matchAll(/^ {2}([\w-]+):$/gm)].map(([, name]) => name);
  assert.deepEqual(names.filter((name) => name !== "ci" && name !== "deploy").sort(), needed.sort());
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

test("the daily run covers the same jobs, and only a merge deploys", () => {
  const daily = readFileSync(new URL("../.github/workflows/daily.yml", import.meta.url), "utf8");
  assert.match(daily, /\n {4}uses: \.\/\.github\/workflows\/ci\.yml\n/);
  assert.match(workflow, /\n {2}workflow_call:\n/);
  assert.match(jobs, /\n {2}deploy:\n {4}if: github\.event_name == 'push'\n/);
});
