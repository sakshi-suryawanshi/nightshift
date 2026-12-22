import assert from "node:assert/strict";
import { test } from "node:test";
import { scrub } from "../src/watcher/scrub.js";

// Fake secrets are assembled at run time so this file never contains a real-looking token.
const FAKE = {
  anthropic: `${"sk-ant"}-${"a1B2c3D4".repeat(4)}`,
  github: `${"ghp"}_${"A".repeat(36)}`,
  aws: `${"AKIA"}${"B".repeat(16)}`,
  jwt: ["eyJ" + "h".repeat(12), "p".repeat(12), "s".repeat(12)].join("."),
  bearer: "z".repeat(24),
  password: "hunter2-not-real"
};

test("removes every seeded fake secret", () => {
  const line = [
    `key ${FAKE.anthropic}`,
    `gh ${FAKE.github}`,
    `aws ${FAKE.aws}`,
    `jwt ${FAKE.jwt}`,
    `Authorization: Bearer ${FAKE.bearer}`,
    `password=${FAKE.password}`,
    `{"api_key":"${FAKE.password}"}`
  ].join(" | ");
  const out = scrub(line);
  for (const secret of [FAKE.anthropic, FAKE.github, FAKE.aws, FAKE.jwt, FAKE.bearer, FAKE.password]) {
    assert.ok(!out.includes(secret), `leaked ${secret.slice(0, 8)}`);
  }
  assert.match(out, /\[REDACTED\]/);
});

test("removes private key blocks, even an unterminated one", () => {
  const body = "M".repeat(40);
  assert.ok(!scrub(`-----BEGIN RSA PRIVATE KEY-----\n${body}\n-----END RSA PRIVATE KEY-----`).includes(body));
  assert.ok(!scrub(`-----BEGIN PRIVATE KEY-----\n${body}`).includes(body));
});

test("replaces home directories on macOS, Linux and Windows", () => {
  const out = scrub("at f (/Users/alice/project/a.ts:1:2) /home/bob/x C:\\Users\\carol\\y");
  assert.ok(!/alice|bob|carol/.test(out));
  assert.match(out, /~\/project\/a\.ts/);
});

test("replaces the repository root before the home directory", () => {
  const out = scrub("at f (/Users/alice/work/nightshift/demo-app/src/x.ts:1:2)", { repoRoot: "/Users/alice/work/nightshift" });
  assert.equal(out, "at f (<repo>/demo-app/src/x.ts:1:2)");
});

test("leaves ordinary text alone", () => {
  const text = "TypeError: Cannot read properties of undefined (reading 'trim') at applyCoupon";
  assert.equal(scrub(text), text);
});
