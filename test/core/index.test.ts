import { describe, expect, expectTypeOf, it } from "vitest";
import {
  DocumentError,
  type Evaluation,
  type Failure,
  GitError,
  type Subject,
  WORKING_TREE,
} from "../../src/core/index.js";

describe("the core's public API", () => {
  it("exports the values the CLI and other front ends need", () => {
    expect(WORKING_TREE).toBeTypeOf("string");
    expect(new DocumentError("a.yaml", "broken")).toMatchObject({ path: "a.yaml" });
    expect(new GitError("failed")).toBeInstanceOf(Error);
  });

  it("exports the types an Evaluation refers to", () => {
    expectTypeOf<Evaluation["subject"]>().toEqualTypeOf<Subject>();
    expectTypeOf<Evaluation["failures"]>().toEqualTypeOf<Failure[]>();
  });
});
