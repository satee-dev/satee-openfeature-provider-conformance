import assert from "node:assert/strict";
import { test } from "node:test";
import { evaluateRules, isValidTargeting, parseRules } from "./targeting.mjs";

const isOneOf = (attribute, ...values) => ({ in: [{ var: attribute }, values] });
const equals = (value) => ({ "===": [{ var: "" }, value] });
const contains = (attribute, ...values) => ({
  some: [{ merge: [{ var: attribute }] }, { or: values.map(equals) }],
});
const rollout = (on, off = 100 - on) => ({ fractional: [["on", on], ["off", off]] });
const rule = (condition) => ({ if: [condition, "on", null] });
const pro = isOneOf("plan", "pro");

const accepted = {
  "a rollout": rollout(10),
  "is one of, one value": rule(pro),
  "is one of, several values": rule(isOneOf("plan", "pro", "team")),
  "contains, one value": rule(contains("groups", "beta")),
  "contains, several values": rule(contains("groups", "beta", "staff")),
  "both kinds before a rollout": { if: [pro, "on", contains("groups", "beta"), "on", rollout(10)] },
  "a rollout at 0 last": { if: [pro, "on", rollout(0)] },
  "a rollout at 100 last": { if: [pro, "on", rollout(100)] },
  "a repeated value": rule(isOneOf("plan", "pro", "pro")),
  "a value of one space": rule(isOneOf("plan", " ")),
  "a rule on the targeting key": rule(isOneOf("targetingKey", "user-1")),
  "a 64-character name": rule(isOneOf("a".repeat(64), "pro")),
  "a name with every kind of character": rule(isOneOf("_My-attribute_2", "pro")),
};

const rejected = {
  "an empty object": {},
  "null": null,
  "if that is an object": { if: { 0: pro } },
  "an empty if": { if: [] },
  "no rule": { if: [null] },
  "no last element": { if: [pro, "on"] },
  "no last element after two rules": { if: [pro, "on", pro, "on"] },
  "a missing on": { if: [pro, pro, "on", null] },
  "a rule that gives off": { if: [pro, "off", null] },
  "a rule that gives true": { if: [pro, true, null] },
  "on last": { if: [pro, "on", "on"] },
  "off last": { if: [pro, "on", "off"] },
  "false last": { if: [pro, "on", false] },
  "an if last": { if: [pro, "on", rule(pro)] },
  "a rollout that does not sum to 100 last": { if: [pro, "on", rollout(10, 80)] },
  "an extra key next to if": { ...rule(pro), fractional: rollout(10).fractional },
  "a condition that is true": rule(true),
  "a condition that is null": rule(null),
  "another operator": rule({ starts_with: [{ var: "plan" }, "pro"] }),
  "==": rule({ "==": [{ var: "plan" }, "pro"] }),
  "and": rule({ and: [pro] }),
  "or": rule({ or: [pro] }),
  "!": rule({ "!": [pro] }),
  "an extra key next to in": rule({ ...pro, some: [] }),
  "a third element in in": rule({ in: [{ var: "plan" }, ["pro"], "pro"] }),
  "in with a string": rule({ in: [{ var: "plan" }, "pro"] }),
  "in the other way round": rule({ in: ["beta", { var: "groups" }] }),
  "an attribute that is a string, not a var": rule({ in: ["plan", ["pro"]] }),
  "a var with a default": rule({ in: [{ var: ["plan", "pro"] }, ["pro"]] }),
  "a var with an extra key": rule({ in: [{ var: "plan", merge: [] }, ["pro"]] }),
  "an empty name": rule(isOneOf("", "pro")),
  "a dotted name": rule(isOneOf("user.plan", "pro")),
  "a 65-character name": rule(isOneOf("a".repeat(65), "pro")),
  "a name that starts with a digit": rule(isOneOf("2plan", "pro")),
  "a name that starts with -": rule(isOneOf("-plan", "pro")),
  "a name with a line break": rule(isOneOf("plan\n", "pro")),
  "a name that is not ASCII": rule(isOneOf("plán", "pro")),
  "a name that is a number": rule(isOneOf(1, "pro")),
  "is one of without values": rule(isOneOf("plan")),
  "is one of an empty value": rule(isOneOf("plan", "pro", "")),
  "is one of a number": rule(isOneOf("plan", "pro", 1)),
  "is one of null": rule(isOneOf("plan", null)),
  "is one of a boolean": rule(isOneOf("plan", true)),
  "is one of a list": rule(isOneOf("plan", ["pro"])),
  "contains without values": rule(contains("groups")),
  "contains an empty value": rule(contains("groups", "")),
  "contains a number": rule(contains("groups", "beta", 1)),
  "contains with a dotted name": rule(contains("user.groups", "beta")),
  "contains without merge": rule({ some: [{ var: "groups" }, { or: [equals("beta")] }] }),
  "contains with two attributes": rule({ some: [{ merge: [{ var: "a" }, { var: "b" }] }, { or: [equals("beta")] }] }),
  "contains without or": rule({ some: [{ merge: [{ var: "groups" }] }, equals("beta")] }),
  "contains with ==": rule({ some: [{ merge: [{ var: "groups" }] }, { or: [{ "==": [{ var: "" }, "beta"] }] }] }),
  "contains with in": rule({ some: [{ merge: [{ var: "groups" }] }, { in: [{ var: "" }, ["beta"]] }] }),
  "contains that compares a named var": rule({
    some: [{ merge: [{ var: "groups" }] }, { or: [{ "===": [{ var: "name" }, "beta"] }] }],
  }),
  "contains with the value first": rule({
    some: [{ merge: [{ var: "groups" }] }, { or: [{ "===": ["beta", { var: "" }] }] }],
  }),
};

for (const [name, targeting] of Object.entries(accepted)) {
  test(`accepts ${name}`, () => assert.equal(isValidTargeting(targeting), true));
}
for (const [name, targeting] of Object.entries(rejected)) {
  test(`rejects ${name}`, () => assert.equal(isValidTargeting(targeting), false));
}

const on = { value: true, variant: "on", reason: "TARGETING_MATCH" };
const off = { value: false, variant: "off", reason: "DEFAULT" };
const outsideRollout = { value: false, variant: "off", reason: "TARGETING_MATCH" };
const evaluate = (targeting, context) => evaluateRules("rollout-4", parseRules(targeting), context);

const answers = {
  "is one of": {
    targeting: rule(isOneOf("plan", "pro", "007", "é")),
    on: ["pro", "007", "é"],
    off: ["Pro", "pro ", "propane", "7", "e\u0301", "", ["pro"], 0, 7, true, null, { pro: "pro" }, undefined],
  },
  contains: {
    targeting: rule(contains("plan", "beta", "staff")),
    on: ["beta", ["beta"], ["ops", "staff"], [1, null, "beta"]],
    off: ["beta-testers", "", [], ["Beta"], ["betamax"], [["beta"]], [1], 0, true, null, { beta: "beta" }, undefined],
  },
};

for (const [kind, { targeting, ...expected }] of Object.entries(answers)) {
  for (const plan of expected.on) {
    test(`${kind} matches ${JSON.stringify(plan)}`, () => assert.deepEqual(evaluate(targeting, { plan }), on));
  }
  for (const plan of expected.off) {
    test(`${kind} does not match ${JSON.stringify(plan)}`, () => assert.deepEqual(evaluate(targeting, { plan }), off));
  }
}

test("an attribute the context only inherits is missing", () => {
  assert.deepEqual(evaluate(rule(isOneOf("plan", "pro")), Object.create({ plan: "pro" })), off);
});

test("a rollout at 0 or 100 after the rules still needs a targeting key", () => {
  const key = { targetingKey: "user-00000" };
  assert.deepEqual(evaluate({ if: [pro, "on", rollout(0)] }, key), outsideRollout);
  assert.deepEqual(evaluate({ if: [pro, "on", rollout(100)] }, key), on);
  assert.deepEqual(evaluate({ if: [pro, "on", rollout(0)] }, {}), off);
  assert.deepEqual(evaluate({ if: [pro, "on", rollout(100)] }, {}), off);
});

test("a rollout after the rules buckets by the flag's own key", () => {
  const rules = parseRules({ if: [pro, "on", rollout(10)] });
  const context = { targetingKey: "user-00040" };
  assert.deepEqual(evaluateRules("rollout-4", rules, context), on);
  assert.deepEqual(evaluateRules("new-checkout", rules, context), outsideRollout);
});

test("a rollout after the rules buckets callers no rule matches, and only those with a targeting key", () => {
  const targeting = { if: [pro, "on", rollout(10)] };
  assert.deepEqual(evaluate(targeting, { targetingKey: "user-00000", plan: "pro" }), on);
  assert.deepEqual(evaluate(targeting, { targetingKey: "user-00040" }), on);
  assert.deepEqual(evaluate(targeting, { targetingKey: "user-00000" }), outsideRollout);
  assert.deepEqual(evaluate(targeting, { plan: "pro" }), on);
  for (const context of [{}, { targetingKey: "" }, { targetingKey: 5 }]) assert.deepEqual(evaluate(targeting, context), off);
});
