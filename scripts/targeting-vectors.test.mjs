import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { evaluateRollout, parseRules } from "./targeting.mjs";

const root = join(import.meta.dirname, "..");
const readJson = (path) => JSON.parse(readFileSync(join(root, path), "utf8"));

const cases = readJson("vectors/targeting.json").flags.flatMap(({ fixture, flag, vectors }) => {
  const targeting = parseRules(readJson(`fixtures/flag-files/${fixture}`).flags[flag].targeting);
  return vectors.map((vector) => ({ name: `${fixture} ${flag} ${vector.id}`, flag, targeting, ...vector }));
});

const on = { value: true, variant: "on", reason: "TARGETING_MATCH" };
const off = { value: false, variant: "off", reason: "DEFAULT" };
const isUsableKey = (key) => typeof key === "string" && key !== "";

const correct = {
  read: (context, attribute) => (Object.hasOwn(context, attribute) ? context[attribute] : undefined),
  entries: (kind, actual) => (kind === "contains" && Array.isArray(actual) ? actual : [actual]),
  values: (values) => values,
  equal: (entry, value) => entry === value,
  answer(flag, { rules, share }, context) {
    const matched = rules.some(({ kind, attribute, values }) =>
      this.entries(kind, this.read(context, attribute)).some((entry) =>
        this.values(values).some((value) => this.equal(entry, value)),
      ),
    );
    if (matched) return on;
    return share === undefined ? off : evaluateRollout(flag, share, context.targetingKey);
  },
};

const onStrings = (equal) => ({ equal: (entry, value) => typeof entry === "string" && equal(entry, value) });
const normalized = (form) => onStrings((entry, value) => entry.normalize(form) === value.normalize(form));

const matchingMistakes = {
  "finds a value inside the attribute": onStrings((entry, value) => entry.includes(value)),
  "finds the attribute inside a value": onStrings((entry, value) => value.includes(entry)),
  "compares starts": onStrings((entry, value) => entry.startsWith(value)),
  "compares ends": onStrings((entry, value) => entry.endsWith(value)),
  "ignores case": onStrings((entry, value) => entry.toLowerCase() === value.toLowerCase()),
  "ignores case of ASCII letters only": onStrings(
    (entry, value) => entry.replace(/[A-Z]/g, (c) => c.toLowerCase()) === value.replace(/[A-Z]/g, (c) => c.toLowerCase()),
  ),
  "trims the attribute": onStrings((entry, value) => entry.trim() === value),
  "trims the values": onStrings((entry, value) => entry === value.trim()),
  "normalizes to NFC": normalized("NFC"),
  "normalizes to NFKC": normalized("NFKC"),
  "compares strings of digits as numbers": onStrings(
    (entry, value) => entry === value || (/^\d+$/.test(entry) && Number(entry) === Number(value)),
  ),
  "converts numbers to strings": { equal: (entry, value) => (typeof entry === "number" ? String(entry) : entry) === value },
  "converts values to numbers": {
    equal: (entry, value) => entry === value || (typeof entry === "number" && entry === Number(value)),
  },
  "reads a value that is not a number as 0": {
    equal: (entry, value) => entry === value || (typeof entry === "number" && entry === (Number(value) || 0)),
  },
  "converts booleans to strings": { equal: (entry, value) => (typeof entry === "boolean" ? String(entry) : entry) === value },
  "converts null to a string": { equal: (entry, value) => (entry === null ? "null" : entry) === value },
  "reads true as any value": { equal: (entry, value) => entry === true || entry === value },
  "compares with ==": { equal: (entry, value) => entry == value },
  "converts everything to a string": { equal: (entry, value) => String(entry) === value },
  "looks into nested lists": {
    entries: (kind, actual) => {
      if (!Array.isArray(actual)) return [actual];
      return kind === "contains" ? actual.flat(Infinity) : actual.filter(Array.isArray).flat(Infinity);
    },
  },
  "compares only the first value": { values: (values) => values.slice(0, 1) },
  "compares only the last value": { values: (values) => values.slice(-1) },
  "compares only the first 999 values": { values: (values) => values.slice(0, 999) },
  "compares only the first 127 characters": onStrings((entry, value) => entry.slice(0, 127) === value.slice(0, 127)),
  "looks for keys of an object": {
    entries: (kind, actual) =>
      typeof actual === "object" && actual !== null && !Array.isArray(actual) ? Object.keys(actual) : correct.entries(kind, actual),
  },
};

const otherMistakes = {
  "matches a list under is one of": { entries: (_, actual) => (Array.isArray(actual) ? actual : [actual]) },
  "reads only the first entry of a list": {
    entries: (kind, actual) => correct.entries(kind, actual).slice(0, 1),
  },
  "reads only the last entry of a list": {
    entries: (kind, actual) => correct.entries(kind, actual).slice(-1),
  },
  "does not read one string as a list": {
    entries: (kind, actual) => (kind === "contains" && !Array.isArray(actual) ? [] : correct.entries(kind, actual)),
  },
  "matches an inherited attribute": {
    read: (context, attribute) => (typeof context[attribute] === "function" ? String(context[attribute]) : context[attribute]),
  },
  "never reads an attribute with an inherited name": {
    read: (context, attribute) => (attribute in Object.prototype ? undefined : correct.read(context, attribute)),
  },
  "ignores the case of attribute names": {
    read: (context, attribute) =>
      Object.entries(context).find(([name]) => name.toLowerCase() === attribute.toLowerCase())?.[1],
  },
  "does not read targetingKey as an attribute": {
    read: (context, attribute) => (attribute === "targetingKey" ? undefined : correct.read(context, attribute)),
  },
  "needs a targeting key for a rule": {
    answer: (flag, targeting, context) => (isUsableKey(context.targetingKey) ? correct.answer(flag, targeting, context) : off),
  },
  "reads only the first rule": {
    answer: (flag, { rules, share }, context) => correct.answer(flag, { rules: rules.slice(0, 1), share }, context),
  },
  "does not apply the rollout after no rule matched": {
    answer: (flag, { rules }, context) => correct.answer(flag, { rules }, context),
  },
  "buckets before the rules": {
    answer: (flag, targeting, context) =>
      targeting.share !== undefined && isUsableKey(context.targetingKey)
        ? evaluateRollout(flag, targeting.share, context.targetingKey)
        : correct.answer(flag, targeting, context),
  },
  "leaves the flag's key out of the bucketing": {
    answer: (_, targeting, context) => correct.answer("rollout-4", targeting, context),
  },
  "converts the targeting key to a string": {
    answer: (flag, targeting, context) =>
      correct.answer(flag, targeting, "targetingKey" in context ? { ...context, targetingKey: String(context.targetingKey) } : context),
  },
  "gives TARGETING_MATCH when no rule matches": {
    answer: (...args) => ({ ...correct.answer(...args), reason: "TARGETING_MATCH" }),
  },
  "gives DEFAULT outside the rollout": {
    answer: (...args) => {
      const answer = correct.answer(...args);
      return answer.value ? answer : off;
    },
  },
  "gives an error for an attribute that is neither a string nor a list": {
    answer: (flag, targeting, context) =>
      targeting.rules.some(({ attribute }) => !["string", "undefined"].includes(typeof context[attribute]) && !Array.isArray(context[attribute]))
        ? { reason: "ERROR" }
        : correct.answer(flag, targeting, context),
  },
};

const failures = (mistake, among = cases) => {
  const provider = { ...correct, ...mistake };
  return among.filter(({ flag, targeting, context, expect }) => {
    const { value, variant, reason } = provider.answer(flag, targeting, context);
    return value !== expect.value || variant !== expect.variant || reason !== expect.reason;
  });
};

test("a correct provider passes every vector", () => {
  assert.deepEqual(failures({}).map(({ name }) => name), []);
});

for (const kind of ["is one of", "contains"]) {
  const ofKind = cases.filter(({ targeting }) => targeting.rules.every((rule) => rule.kind === kind));
  for (const [name, mistake] of Object.entries(matchingMistakes)) {
    test(`a provider that ${name} under "${kind}" fails a vector`, () => assert.notEqual(failures(mistake, ofKind).length, 0));
  }
}

for (const [name, mistake] of Object.entries(otherMistakes)) {
  test(`a provider that ${name} fails a vector`, () => assert.notEqual(failures(mistake).length, 0));
}
