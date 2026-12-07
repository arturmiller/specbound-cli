import { describe, expect, it } from "vitest";
import {
  matchSubjects,
  pointerSelector,
  type SubjectAddress,
} from "../../../src/core/specs/selector.js";

const subjects: SubjectAddress[] = [
  { kind: "api.document", spec: "a.yaml", pointer: "", selector: "doc:a.yaml" },
  { kind: "api.operation", spec: "a.yaml", pointer: "/paths/~1users/get", selector: "GET /users" },
  {
    kind: "api.schema",
    spec: "a.yaml",
    pointer: "/components/schemas/User",
    selector: "schema:User",
  },
  { kind: "api.document", spec: "b.yaml", pointer: "", selector: "doc:b.yaml" },
  { kind: "api.operation", spec: "b.yaml", pointer: "/paths/~1users/get", selector: "GET /users" },
];

describe("matchSubjects", () => {
  it("matches an operation case-insensitively by method", () => {
    expect(matchSubjects(subjects, "get /users", { spec: "a.yaml" }).map((s) => s.spec)).toEqual([
      "a.yaml",
    ]);
  });
  it("returns every match across specs", () => {
    expect(matchSubjects(subjects, "GET /users")).toHaveLength(2);
  });
  it("matches schema and document selectors", () => {
    expect(matchSubjects(subjects, "schema:User")).toHaveLength(1);
    expect(matchSubjects(subjects, "doc:b.yaml")).toHaveLength(1);
  });
  it("matches the pointer form", () => {
    expect(matchSubjects(subjects, "b.yaml#/paths/~1users/get")[0]?.spec).toBe("b.yaml");
    expect(matchSubjects(subjects, "a.yaml#")[0]?.kind).toBe("api.document");
  });
  it("rejects a pointer that does not start with a slash", () => {
    expect(matchSubjects(subjects, "a.yaml#paths")).toEqual([]);
  });
  it("matches nothing for other text", () => {
    expect(matchSubjects(subjects, "users")).toEqual([]);
  });
});

describe("pointerSelector", () => {
  it("builds the pointer form", () => {
    expect(pointerSelector({ spec: "a.yaml", pointer: "/paths/~1users/get" })).toBe(
      "a.yaml#/paths/~1users/get",
    );
  });
});
