import { describe, expect, it } from "vitest";
import {
  KNOWN_SUBJECT_KINDS,
  matchApplicability,
} from "../../../src/core/assessment/applicability.js";

describe("applicability", () => {
  it("an operation matches, a schema or document does not, and an unclassified kind is undetermined", () => {
    const appliesTo = { kind: "api.operation" };
    for (const [kind, expected] of [
      ["api.operation", "applicable"],
      ["api.schema", "not-applicable"],
      ["api.document", "not-applicable"],
      ["unknown", "undetermined"],
      ["unregistered.class", "undetermined"],
    ] as const) {
      const result = matchApplicability(appliesTo, { kind });
      expect(result.applicability, kind).toBe(expected);
      expect(result.explanation).not.toBe("");
    }
  });

  it("labels need confirmed values but a known mismatch is decisive", () => {
    const appliesTo = { kind: "api.operation", labels: { method: "get", path: "/users" } };
    const kind = "api.operation";
    expect(
      matchApplicability(appliesTo, {
        kind,
        labels: { method: "get", path: "/users", name: "list" },
      }).applicability,
    ).toBe("applicable");
    expect(matchApplicability(appliesTo, { kind, labels: { method: "get" } }).applicability).toBe(
      "undetermined",
    );
    expect(matchApplicability(appliesTo, { kind, labels: { method: "post" } }).applicability).toBe(
      "not-applicable",
    );
    expect(matchApplicability(appliesTo, { kind }).applicability).toBe("undetermined");
  });

  it("an undetermined applicability stays undetermined for an unclassified subject", () => {
    const result = matchApplicability({ kind: "api.operation" }, { kind: "unknown" });
    expect(result.applicability).toBe("undetermined");
  });

  it("an unregistered control kind and a malformed subject are undetermined", () => {
    const appliesTo = { kind: "api.operation", labels: { method: "get" } };
    for (const subject of [{}, { kind: null }, { kind: "api.operation", labels: null }]) {
      expect(matchApplicability(appliesTo, subject).applicability).toBe("undetermined");
    }
    expect(matchApplicability({ kind: "unregistered" }, { kind: "api.schema" }).applicability).toBe(
      "undetermined",
    );
    expect(matchApplicability(null, { kind: "api.schema" }).applicability).toBe("undetermined");
  });

  it("invalid control labels are undetermined", () => {
    const result = matchApplicability(
      { kind: "api.operation", labels: { method: 1 } },
      { kind: "api.operation", labels: {} },
    );
    expect(result.applicability).toBe("undetermined");
  });

  it("an explicitly registered kind can be matched", () => {
    expect(KNOWN_SUBJECT_KINDS).toEqual(new Set(["api.document", "api.operation", "api.schema"]));
    expect(matchApplicability({ kind: "queue" }, { kind: "queue" }).applicability).toBe(
      "undetermined",
    );
    expect(
      matchApplicability({ kind: "queue" }, { kind: "queue" }, new Set(["queue"])).applicability,
    ).toBe("applicable");
  });
});
