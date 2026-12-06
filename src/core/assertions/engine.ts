import { type JsonValue, sameJson } from "../json.js";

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

type Assertion = Record<string, unknown>;

interface Context {
  value: JsonValue;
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

function incomplete(outcomes: AssertionOutcome[]): AssertionOutcome {
  const first = outcomes.find((o) => o.reason === "undetermined");
  return undetermined(
    first
      ? `assertion result is incomplete: ${first.explanation}`
      : "assertion result is incomplete",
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

function lookup(
  assertion: Assertion,
  ctx: Context,
  missing: (path: string) => AssertionOutcome,
): Lookup {
  const path = assertion.path;
  if (typeof path !== "string" || path.length > MAX_PATH_LENGTH || !PATH.test(path)) {
    return { found: false, outcome: undetermined("assertion path is invalid") };
  }
  let current: JsonValue = ctx.value;
  for (const segment of path.split(".")) {
    if (typeof current !== "object" || current === null || Array.isArray(current)) {
      return { found: false, outcome: undetermined("observed structure is incomplete") };
    }
    if (!Object.hasOwn(current, segment)) {
      return { found: false, outcome: missing(path) };
    }
    current = current[segment] as JsonValue;
  }
  return { found: true, value: current };
}

const exists: Evaluator = (assertion, ctx) => {
  const found = lookup(assertion, ctx, (path) => fail(`required field ${path} is missing`));
  return found.found
    ? pass(`required field ${assertion.path as string} is present`)
    : found.outcome;
};

const equals: Evaluator = (assertion, ctx) => {
  if (!Object.hasOwn(assertion, "expected")) {
    return undetermined("expected value is missing");
  }
  const found = lookup(assertion, ctx, (path) => undetermined(`compared field ${path} is missing`));
  if (!found.found) {
    return found.outcome;
  }
  const path = assertion.path as string;
  try {
    return sameJson(found.value, assertion.expected as JsonValue)
      ? pass(`comparison for ${path} matches`)
      : fail(`comparison for ${path} does not match`);
  } catch {
    return undetermined("comparison is too complex");
  }
};

const OPERATORS: Record<string, Evaluator> = {
  all: group(combineAll),
  any: group(combineAny),
  equals,
  exists,
};

function evaluate(assertion: unknown, ctx: Context, depth: number): AssertionOutcome {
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
  const ctx: Context = { value };
  return combineAll(assertions.map((assertion) => evaluate(assertion, ctx, 0)));
}
