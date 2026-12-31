import { bucket } from "./bucket.mjs";

const ATTRIBUTE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isWeight = (value) => Number.isInteger(value) && value >= 0;
const isValue = (value) => typeof value === "string" && value !== "";

const only = (object, name) => (isObject(object) && Object.keys(object).join() === name ? object[name] : undefined);
const listOf = (value, length) => (Array.isArray(value) && value.length === length ? value : []);

export function rolloutShare(targeting) {
  const [on, off] = listOf(only(targeting, "fractional"), 2);
  const [onName, onWeight] = listOf(on, 2);
  const [offName, offWeight] = listOf(off, 2);
  if (onName !== "on" || offName !== "off" || !isWeight(onWeight) || !isWeight(offWeight)) return undefined;
  return onWeight + offWeight === 100 ? onWeight : undefined;
}

function attributeName(node) {
  const name = only(node, "var");
  return typeof name === "string" && ATTRIBUTE.test(name) ? name : undefined;
}

function entryValue(node) {
  const [entry, value] = listOf(only(node, "==="), 2);
  return only(entry, "var") === "" ? value : undefined;
}

function parsedCondition(condition) {
  if (only(condition, "in") !== undefined) {
    const [attribute, values] = listOf(condition.in, 2);
    return { kind: "is one of", attribute: attributeName(attribute), values };
  }
  const [list, predicate] = listOf(only(condition, "some"), 2);
  const [attribute] = listOf(only(list, "merge"), 1);
  const comparisons = only(predicate, "or");
  const values = Array.isArray(comparisons) ? comparisons.map(entryValue) : undefined;
  return { kind: "contains", attribute: attributeName(attribute), values };
}

const isValidCondition = ({ attribute, values }) =>
  attribute !== undefined && Array.isArray(values) && values.length > 0 && values.every(isValue);

// The rules and the share everyone else gets, undefined when that is off, or undefined for any other targeting.
export function parseRules(targeting) {
  const elements = only(targeting, "if");
  if (!Array.isArray(elements) || elements.length < 3 || elements.length % 2 === 0) return undefined;
  const last = elements.at(-1);
  const share = rolloutShare(last);
  if (last !== null && share === undefined) return undefined;
  const rules = [];
  for (let i = 0; i < elements.length - 1; i += 2) {
    const condition = parsedCondition(elements[i]);
    if (!isValidCondition(condition) || elements[i + 1] !== "on") return undefined;
    rules.push(condition);
  }
  return { rules, share };
}

export const isValidTargeting = (targeting) =>
  rolloutShare(targeting) !== undefined || parseRules(targeting) !== undefined;

function matches({ kind, attribute, values }, context) {
  const actual = Object.hasOwn(context, attribute) ? context[attribute] : undefined;
  const entries = kind === "contains" && Array.isArray(actual) ? actual : [actual];
  return entries.some((entry) => typeof entry === "string" && values.includes(entry));
}

export function evaluateRollout(flag, share, targetingKey) {
  if (typeof targetingKey !== "string" || targetingKey === "") return { value: false, variant: "off", reason: "DEFAULT" };
  const variant = bucket(flag, targetingKey) < share ? "on" : "off";
  return { value: variant === "on", variant, reason: "TARGETING_MATCH" };
}

export function evaluateRules(flag, { rules, share }, context) {
  if (rules.some((rule) => matches(rule, context))) return { value: true, variant: "on", reason: "TARGETING_MATCH" };
  if (share === undefined) return { value: false, variant: "off", reason: "DEFAULT" };
  return evaluateRollout(flag, share, context.targetingKey);
}
