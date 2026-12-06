import { RE2JS } from "re2js";
import { type JsonValue, sameJson } from "../json.js";
import { findMarker, isMarker, markerExplanation } from "../markers.js";

export type Reason = "pass" | "fail" | "undetermined";

export interface Failure {
  elementKey: string | null;
  elementPointer: string | null;
  explanation: string;
}

export interface AssertionOutcome {
  reason: Reason;
  explanation: string;
  failures: Failure[];
}

const PATH = /^[A-Za-z_][A-Za-z0-9_-]*(\.[A-Za-z_][A-Za-z0-9_-]*)*$/;
const MAX_PATH_LENGTH = 500;
const MAX_DEPTH = 16;
const MAX_GROUP_SIZE = 32;
const MAX_STEPS = 100_000;
const MAX_LIST_ELEMENTS = 10_000;
const MAX_PATTERN_LENGTH = 1000;
const MAX_MATCHED_STRING = 100_000;
const MAX_IN_VALUES = 256;

type Assertion = Record<string, unknown>;

interface Context {
  value: JsonValue;
  budget: { steps: number };
}

class BudgetExceeded extends Error {}

function step(ctx: Context): void {
  ctx.budget.steps += 1;
  if (ctx.budget.steps > MAX_STEPS) {
    throw new BudgetExceeded();
  }
}

/** An unresolved reference or a wrongly shaped spec field: the assertion is undetermined. */
function unreadable(marker: JsonValue): AssertionOutcome {
  return undetermined(markerExplanation(marker));
}

type Evaluator = (assertion: Assertion, ctx: Context, depth: number) => AssertionOutcome;

const pass = (explanation: string): AssertionOutcome => ({
  reason: "pass",
  explanation,
  failures: [],
});
const undetermined = (explanation: string): AssertionOutcome => ({
  reason: "undetermined",
  explanation,
  failures: [],
});
const fail = (explanation: string): AssertionOutcome => ({
  reason: "fail",
  explanation,
  failures: [{ elementKey: null, elementPointer: null, explanation }],
});

function isRecord(x: unknown): x is Assertion {
  return typeof x === "object" && x !== null && !Array.isArray(x);
}

function validGroup(children: unknown): children is unknown[] {
  return Array.isArray(children) && children.length > 0 && children.length <= MAX_GROUP_SIZE;
}

function combineAll(outcomes: AssertionOutcome[]): AssertionOutcome {
  const failing = outcomes.filter((o) => o.reason === "fail");
  if (failing.length > 0) {
    return {
      reason: "fail",
      explanation: `at least one assertion is not satisfied: ${failing[0]?.explanation ?? ""}`,
      failures: failing.flatMap((o) => o.failures),
    };
  }
  if (outcomes.every((o) => o.reason === "pass")) {
    return pass("all assertions are satisfied");
  }
  return incomplete(outcomes);
}

function combineAny(outcomes: AssertionOutcome[]): AssertionOutcome {
  if (outcomes.some((o) => o.reason === "pass")) {
    return pass("at least one assertion is satisfied");
  }
  if (outcomes.every((o) => o.reason === "fail")) {
    return fail("no assertion is satisfied");
  }
  return incomplete(outcomes);
}

const INCOMPLETE = "assertion result is incomplete";

/** Undetermined because of the first undetermined outcome; nested groups say so only once. */
function incomplete(outcomes: AssertionOutcome[]): AssertionOutcome {
  const first = outcomes.find((o) => o.reason === "undetermined");
  if (first === undefined) {
    return undetermined(INCOMPLETE);
  }
  return undetermined(
    first.explanation.startsWith(INCOMPLETE)
      ? first.explanation
      : `${INCOMPLETE}: ${first.explanation}`,
  );
}

function group(combine: (outcomes: AssertionOutcome[]) => AssertionOutcome): Evaluator {
  return (assertion, ctx, depth) => {
    const children = assertion.assertions;
    if (!validGroup(children)) {
      return undetermined("assertion group is invalid");
    }
    return combine(children.map((child) => evaluate(child, ctx, depth + 1)));
  };
}

type Lookup = { found: true; value: JsonValue } | { found: false; outcome: AssertionOutcome };

const label = (assertion: Assertion): string =>
  typeof assertion.path === "string" ? assertion.path : "value";

function lookup(
  assertion: Assertion,
  ctx: Context,
  missing: (path: string) => AssertionOutcome,
): Lookup {
  const path = assertion.path;
  if (
    path !== undefined &&
    (typeof path !== "string" || path.length > MAX_PATH_LENGTH || !PATH.test(path))
  ) {
    return { found: false, outcome: undetermined("assertion path is invalid") };
  }
  let current: JsonValue = ctx.value;
  for (const segment of path === undefined ? [] : path.split(".")) {
    if (isMarker(current)) {
      return { found: false, outcome: unreadable(current) };
    }
    if (typeof current !== "object" || current === null || Array.isArray(current)) {
      return {
        found: false,
        outcome: undetermined("observed structure is incomplete"),
      };
    }
    if (!Object.hasOwn(current, segment)) {
      return { found: false, outcome: missing(path as string) };
    }
    current = current[segment] as JsonValue;
  }
  if (isMarker(current)) {
    return { found: false, outcome: unreadable(current) };
  }
  return { found: true, value: current };
}

const exists: Evaluator = (assertion, ctx) => {
  const found = lookup(assertion, ctx, (path) => fail(`required field ${path} is missing`));
  return found.found ? pass(`required field ${label(assertion)} is present`) : found.outcome;
};

const equals: Evaluator = (assertion, ctx) => {
  if (!Object.hasOwn(assertion, "expected")) {
    return undetermined("expected value is missing");
  }
  const found = lookup(assertion, ctx, (path) => undetermined(`compared field ${path} is missing`));
  if (!found.found) {
    return found.outcome;
  }
  const marker = findMarker(found.value);
  if (marker !== undefined) {
    return unreadable(marker);
  }
  const path = label(assertion);
  try {
    return sameJson(found.value, assertion.expected as JsonValue)
      ? pass(`comparison for ${path} matches`)
      : fail(`comparison for ${path} does not match`);
  } catch {
    return undetermined("comparison is too complex");
  }
};

const missingList = (path: string) => undetermined(`list ${path} is missing`);

/** Evaluates every child assertion against one list element; all must hold. */
function evaluateElement(children: unknown[], element: JsonValue, ctx: Context, depth: number) {
  step(ctx);
  if (isMarker(element)) {
    return unreadable(element);
  }
  const elementCtx: Context = { value: element, budget: ctx.budget };
  return combineAll(children.map((child) => evaluate(child, elementCtx, depth + 1)));
}

function listOf(assertion: Assertion, ctx: Context): { list: JsonValue[] } | AssertionOutcome {
  const children = assertion.assertions;
  if (!validGroup(children)) {
    return undetermined("assertion group is invalid");
  }
  const found = lookup(assertion, ctx, (path) => missingList(path));
  if (!found.found) {
    return found.outcome;
  }
  if (!Array.isArray(found.value)) {
    return undetermined(`field ${label(assertion)} is not a list`);
  }
  if (found.value.length > MAX_LIST_ELEMENTS) {
    return undetermined(`list ${label(assertion)} has too many elements`);
  }
  return { list: found.value };
}

/** An element's identity: its `$key`, or the value of a string element. */
function identityOf(element: JsonValue): string | undefined {
  if (typeof element === "string") {
    return element;
  }
  if (typeof element === "object" && element !== null && !Array.isArray(element)) {
    const key = element.$key;
    if (typeof key === "string") {
      return key;
    }
  }
  return undefined;
}

/**
 * The key of each element: its identity, else `#<index>`. A repeated identity keeps the first;
 * later ones get `#<index>` appended, as in the observations.
 */
function elementKeys(list: JsonValue[]): string[] {
  const seen = new Set<string>();
  return list.map((element, index) => {
    let key = identityOf(element) ?? `#${index}`;
    if (seen.has(key)) {
      key = `${key}#${index}`;
    }
    seen.add(key);
    return key;
  });
}

function elementPointerOf(element: JsonValue): string | null {
  if (typeof element === "object" && element !== null && !Array.isArray(element)) {
    const pointer = element.$pointer;
    if (typeof pointer === "string") {
      return pointer;
    }
  }
  return null;
}

function elementFailures(key: string, element: JsonValue, outcome: AssertionOutcome): Failure[] {
  const pointer = elementPointerOf(element);
  const own = outcome.failures.filter((failure) => failure.elementKey === null);
  const merged: Failure[] =
    own.length === 0
      ? []
      : [
          {
            elementKey: key,
            elementPointer: pointer,
            explanation: `${key}: ${own.map((failure) => failure.explanation).join("; ")}`,
          },
        ];
  const nested = outcome.failures.flatMap((failure): Failure[] => {
    if (failure.elementKey === null) {
      return [];
    }
    const prefix = `${failure.elementKey}: `;
    const rest = failure.explanation.startsWith(prefix)
      ? failure.explanation.slice(prefix.length)
      : failure.explanation;
    const joined = `${key}/${failure.elementKey}`;
    return [
      {
        elementKey: joined,
        elementPointer: failure.elementPointer ?? pointer,
        explanation: `${joined}: ${rest}`,
      },
    ];
  });
  return [...merged, ...nested];
}

const every: Evaluator = (assertion, ctx, depth) => {
  const subject = listOf(assertion, ctx);
  if (!("list" in subject)) {
    return subject;
  }
  const children = assertion.assertions as unknown[];
  const outcomes = subject.list.map((element) => evaluateElement(children, element, ctx, depth));
  const keys = elementKeys(subject.list);
  const failures = outcomes.flatMap((outcome, i) =>
    outcome.reason === "fail"
      ? elementFailures(keys[i] as string, subject.list[i] as JsonValue, outcome)
      : [],
  );
  if (failures.length > 0) {
    return {
      reason: "fail",
      explanation: `at least one element is not satisfied: ${failures[0]?.explanation ?? ""}`,
      failures,
    };
  }
  if (outcomes.every((o) => o.reason === "pass")) {
    return pass("all elements are satisfied");
  }
  return incomplete(outcomes);
};

const some: Evaluator = (assertion, ctx, depth) => {
  const subject = listOf(assertion, ctx);
  if (!("list" in subject)) {
    return subject;
  }
  const children = assertion.assertions as unknown[];
  const outcomes = subject.list.map((element) => evaluateElement(children, element, ctx, depth));
  if (outcomes.some((o) => o.reason === "pass")) {
    return pass("at least one element is satisfied");
  }
  if (outcomes.every((o) => o.reason === "fail")) {
    return fail(`no element of ${label(assertion)} is satisfied`);
  }
  return incomplete(outcomes);
};

const matches: Evaluator = (assertion, ctx) => {
  const pattern = assertion.pattern;
  if (typeof pattern !== "string" || pattern.length === 0 || pattern.length > MAX_PATTERN_LENGTH) {
    return undetermined("pattern is missing or too long");
  }
  let compiled: RE2JS;
  try {
    compiled = RE2JS.compile(pattern);
  } catch {
    return undetermined("pattern is not valid RE2 syntax");
  }
  const found = lookup(assertion, ctx, (path) => undetermined(`matched field ${path} is missing`));
  if (!found.found) {
    return found.outcome;
  }
  const path = label(assertion);
  if (typeof found.value !== "string") {
    return fail(`field ${path} is not a string`);
  }
  if (found.value.length > MAX_MATCHED_STRING) {
    return undetermined(`field ${path} is too long to match`);
  }
  return compiled.matches(found.value)
    ? pass(`field ${path} matches the pattern`)
    : fail(`field ${path} does not match the pattern`);
};

const isIn: Evaluator = (assertion, ctx) => {
  const values = assertion.values;
  if (!Array.isArray(values) || values.length === 0 || values.length > MAX_IN_VALUES) {
    return undetermined("allowed values are missing or invalid");
  }
  const found = lookup(assertion, ctx, (path) => undetermined(`compared field ${path} is missing`));
  if (!found.found) {
    return found.outcome;
  }
  const marker = findMarker(found.value);
  if (marker !== undefined) {
    return unreadable(marker);
  }
  const path = label(assertion);
  const current = found.value;
  try {
    return values.some((v) => sameJson(current, v as JsonValue))
      ? pass(`field ${path} is an allowed value`)
      : fail(`field ${path} is not an allowed value`);
  } catch {
    return undetermined("comparison is too complex");
  }
};

const notEmpty: Evaluator = (assertion, ctx) => {
  const found = lookup(assertion, ctx, (path) => fail(`required field ${path} is missing`));
  if (!found.found) {
    return found.outcome;
  }
  const path = label(assertion);
  const v = found.value;
  const size =
    typeof v === "string" || Array.isArray(v)
      ? v.length
      : typeof v === "object" && v !== null
        ? Object.keys(v).filter((k) => !k.startsWith("$")).length
        : -1;
  if (size < 0) {
    const kind = v === null ? "null" : `a ${typeof v}`;
    return fail(`field ${path} is ${kind}, not a string, list or map`);
  }
  return size > 0 ? pass(`field ${path} is not empty`) : fail(`field ${path} is empty`);
};

const OPERATORS: Record<string, Evaluator> = {
  all: group(combineAll),
  any: group(combineAny),
  equals,
  every,
  exists,
  in: isIn,
  matches,
  notEmpty,
  some,
};

function evaluate(assertion: unknown, ctx: Context, depth: number): AssertionOutcome {
  step(ctx);
  if (depth > MAX_DEPTH || !isRecord(assertion)) {
    return undetermined("assertion is invalid or too complex");
  }
  const operator = assertion.operator;
  if (typeof operator !== "string" || !Object.hasOwn(OPERATORS, operator)) {
    return undetermined("operator is not supported");
  }
  return (OPERATORS[operator] as Evaluator)(assertion, ctx, depth);
}

/** Root assertions are combined with `all`; anything unrecognised is undetermined, never a pass. */
export function evaluateAssertions(assertions: unknown, value: JsonValue): AssertionOutcome {
  if (!validGroup(assertions)) {
    return undetermined("assertions are missing or invalid");
  }
  const ctx: Context = { value, budget: { steps: 0 } };
  try {
    return combineAll(assertions.map((assertion) => evaluate(assertion, ctx, 0)));
  } catch (error) {
    if (error instanceof BudgetExceeded) {
      return undetermined("assertion is too complex");
    }
    throw error;
  }
}
