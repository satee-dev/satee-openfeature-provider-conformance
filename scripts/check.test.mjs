import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const root = join(import.meta.dirname, "..");
const VECTORS = "vectors/targeting.json";
const MANIFEST = "fixtures/flag-files/manifest.json";
const VALID = "fixtures/flag-files/valid/targeting.json";
const BROKEN = "fixtures/flag-files/broken/targeting-rule-off.json";

let copy;
before(() => {
  copy = mkdtempSync(join(tmpdir(), "conformance-check-"));
  for (const dir of ["scripts", "schema", "vectors", "fixtures", "scenarios", "capabilities.json", "package.json"]) {
    cpSync(join(root, dir), join(copy, dir), { recursive: true });
  }
  symlinkSync(join(root, "node_modules"), join(copy, "node_modules"));
});
after(() => rmSync(copy, { recursive: true, force: true }));

function checkWith(path, change) {
  const original = readFileSync(join(copy, path), "utf8");
  const data = JSON.parse(original);
  change(data);
  writeFileSync(join(copy, path), JSON.stringify(data));
  try {
    const { status, stderr } = spawnSync(process.execPath, [join(copy, "scripts/check.mjs")], { encoding: "utf8" });
    return { status, stderr };
  } finally {
    writeFileSync(join(copy, path), original);
  }
}

const vectorsOf = (data, flag) => data.flags.find((entry) => entry.flag === flag).vectors;
const vectorOf = (data, flag, id) => vectorsOf(data, flag).find((vector) => vector.id === id);
const fixtureOf = (manifest, file) => manifest.fixtures.find((fixture) => fixture.file === file);

const refused = [
  {
    name: "a vector whose answer is wrong",
    path: VECTORS,
    change: (data) => (vectorOf(data, "targeted", "is-one-of").context.plan = "free"),
    says: /targeted is-one-of: expect should be .*"DEFAULT"/,
  },
  {
    name: "a vector on the wrong side of the rollout",
    path: VECTORS,
    change: (data) => (vectorOf(data, "rollout-4", "no-match-in-rollout").context.targetingKey = "user-00000"),
    says: /rollout-4 no-match-in-rollout: expect should be .*"off"/,
  },
  {
    name: "a vector whose value and variant disagree",
    path: VECTORS,
    change: (data) => (vectorOf(data, "targeted", "is-one-of").expect.value = false),
    says: /vectors\/targeting\.json: \/flags\/0\/vectors\/0\/expect/,
  },
  {
    name: "a vector with a key that is not a string and no requires",
    path: VECTORS,
    change: (data) => delete vectorOf(data, "rollout-4", "number-key-no-match").requires,
    says: /number-key-no-match: requires non-string-targeting-key exactly when/,
  },
  {
    name: "a vector whose reason alone is wrong",
    path: VECTORS,
    change: (data) => (vectorOf(data, "rollout-4", "no-match-outside-rollout").expect.reason = "DEFAULT"),
    says: /no-match-outside-rollout: expect should be .*"TARGETING_MATCH"/,
  },
  {
    name: "a vector with a string key that requires non-string-targeting-key",
    path: VECTORS,
    change: (data) => (vectorOf(data, "targeted", "is-one-of").requires = ["non-string-targeting-key"]),
    says: /targeted is-one-of: requires non-string-targeting-key exactly when/,
  },
  {
    name: "a targeted flag listed twice",
    path: VECTORS,
    change: (data) => data.flags.push(data.flags[0]),
    says: /valid\/targeting\.json targeted is listed more than once/,
  },
  {
    name: "a scenario on the wrong side of a rollout",
    path: "scenarios/rollout-evaluation.json",
    change: ({ steps }) => {
      const { expect } = steps.find((step) => step.expect?.reason === "TARGETING_MATCH");
      expect.value = !expect.value;
      expect.variant = expect.value ? "on" : "off";
    },
    says: /rollout-evaluation.*: expect should be/,
  },
  {
    name: "a scenario whose attributes match no rule but whose answer is on",
    path: "scenarios/targeting-rules-change.json",
    change: ({ steps }) => (steps.find((step) => step.attributes && step.expect.value).attributes.plan = "free"),
    says: /targeting-rules-change.*: expect should be .*"DEFAULT"/,
  },
  {
    name: "a scenario that expects TARGETING_MATCH of a plain flag",
    path: "scenarios/targeting-rules-change.json",
    change: ({ steps }) => (steps.find((step) => step.expect?.reason === "STATIC").expect.reason = "TARGETING_MATCH"),
    says: /targeting-rules-change.*: TARGETING_MATCH needs a boolean evaluation of a flag the served file rolls out or targets/,
  },
  {
    name: "a scenario that expects STATIC of a targeted flag",
    path: "scenarios/targeting-rules-change.json",
    change: ({ steps }) =>
      Object.assign(steps.find((step) => step.flag === "value-added").expect, { value: false, variant: "off", reason: "STATIC" }),
    says: /targeting-rules-change.*: STATIC needs a flag the served file neither rolls out nor targets/,
  },
  {
    name: "a scenario whose attributes hold a targeting key",
    path: "scenarios/targeting-rules-change.json",
    change: ({ steps }) => (steps.find((step) => step.attributes).attributes.targetingKey = "user-00000"),
    says: /targeting-rules-change\.json: .*targetingKey/,
  },
  {
    name: "a vector id listed twice",
    path: VECTORS,
    change: (data) => (vectorsOf(data, "targeted")[1].id = "is-one-of"),
    says: /targeted: is-one-of is listed more than once/,
  },
  {
    name: "a targeted flag without vectors",
    path: VECTORS,
    change: (data) => data.flags.splice(data.flags.findIndex((entry) => entry.flag === "rollout-4"), 1),
    says: /valid\/targeting\.json rollout-4 is targeted but has no vectors/,
  },
  {
    name: "vectors for a flag the manifest does not list as targeted",
    path: VECTORS,
    change: (data) => (data.flags[0].fixture = "valid/rollout-10.json"),
    says: /valid\/rollout-10\.json targeted: is not a targeted flag of an accepted fixture/,
  },
  {
    name: "an accepted fixture whose targeting is wrong",
    path: VALID,
    change: (file) => (file.flags.targeted.targeting.if[1] = "off"),
    says: /valid\/targeting\.json: listed as accepted but breaks targeting/,
  },
  {
    name: "an accepted fixture whose targeted flag has defaultVariant on",
    path: VALID,
    change: (file) => (file.flags.targeted.defaultVariant = "on"),
    says: /valid\/targeting\.json: listed as accepted but breaks targeting/,
  },
  {
    name: "a targeted flag the manifest lists as plain",
    path: MANIFEST,
    change: (manifest) =>
      (fixtureOf(manifest, "valid/targeting.json").flags.targeted = { value: false, variant: "off", reason: "STATIC" }),
    says: /valid\/targeting\.json: targeted should be \{"targeted":true\}/,
  },
  {
    name: "a rejected fixture whose targeting is right",
    path: BROKEN,
    change: (file) => (file.flags["beta-banner"].targeting.if[1] = "on"),
    says: /targeting-rule-off\.json: should break only targeting, the reference check finds nothing/,
  },
];

test("the data as it is passes", () => {
  assert.deepEqual(checkWith(VECTORS, () => {}), { status: 0, stderr: "" });
});

test("a DISABLED flag with wrong targeting still breaks the file", () => {
  const { status } = checkWith(BROKEN, (file) => (file.flags["beta-banner"].state = "DISABLED"));
  assert.equal(status, 0);
});

for (const { name, path, change, says } of refused) {
  test(`refuses ${name}`, () => {
    const { status, stderr } = checkWith(path, change);
    assert.equal(status, 1);
    assert.match(stderr, says);
  });
}
