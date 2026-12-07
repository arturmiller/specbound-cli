import { describe, expect, it } from "vitest";
import {
  type CatalogSource,
  isFullSha,
  parseCatalogSource,
  pinnedSource,
} from "../../../src/core/catalogs/source.js";
import { SpecboundError } from "../../../src/core/errors.js";

describe("parseCatalogSource", () => {
  it.each([
    [`github:acme/catalog@${"a".repeat(40)}`, "https://github.com/acme/catalog.git"],
    ["git+https://git.example.org/team/catalog@v1.2.0", "https://git.example.org/team/catalog"],
  ])("parses %s", (text, url) =>
    expect(parseCatalogSource(text)).toMatchObject({ kind: "git", url, display: text }),
  );

  it.each([
    "github:acme/catalog",
    "http://x/y@abc",
    "ftp:x@y",
    "path:../outside",
    "github:a b/c@x",
    "github:acme/catalog@--upload-pack=evil",
    "git+https://host/repo@",
    "git+file:///tmp/repo@main",
  ])("rejects %s", (text) => expect(() => parseCatalogSource(text)).toThrow(SpecboundError));

  it("accepts file URLs only when allowed", () => {
    expect(parseCatalogSource("git+file:///tmp/repo@main", { allowFileUrls: true })).toMatchObject({
      kind: "git",
      url: "file:///tmp/repo",
      ref: "main",
    });
  });

  it("uses the text after the last @ as the ref", () => {
    expect(parseCatalogSource("git+https://h/a@b@v1")).toMatchObject({
      url: "https://h/a@b",
      ref: "v1",
    });
  });

  it.each([
    [
      "git+https://x-access-token:TOKEN@git.example.org/org/cat.git@v1",
      "https://x-access-token:TOKEN@git.example.org/org/cat.git",
      "git+https://git.example.org/org/cat.git@v1",
    ],
    [
      "git+https://TOKEN@git.example.org/org/cat.git@v1",
      "https://TOKEN@git.example.org/org/cat.git",
      "git+https://git.example.org/org/cat.git@v1",
    ],
    [
      "git+https://user:p@ss@git.example.org/org/cat@a@v1",
      "https://user:p@ss@git.example.org/org/cat@a",
      "git+https://git.example.org/org/cat@a@v1",
    ],
  ])("keeps the credentials of %s out of its display", (text, url, display) => {
    const source = parseCatalogSource(text);
    expect(source).toMatchObject({ kind: "git", url, ref: "v1", display });
    expect(source.display).not.toContain("TOKEN");
  });

  it("keeps credentials out of the error about an invalid source", () => {
    expect(() => parseCatalogSource("git+https://user:TOKEN@host/repo@")).toThrow(
      "invalid catalog source: git+https://host/repo@",
    );
  });

  it("parses path sources and strips ./", () => {
    expect(parseCatalogSource("path:./catalogs/main")).toEqual({
      kind: "path",
      path: "catalogs/main",
      display: "path:./catalogs/main",
    });
  });
});

describe("isFullSha", () => {
  it("accepts 40 and 64 lowercase hex only", () => {
    expect(isFullSha("a".repeat(40))).toBe(true);
    expect(isFullSha("a".repeat(64))).toBe(true);
    expect(isFullSha("A".repeat(40))).toBe(false);
    expect(isFullSha("a".repeat(41))).toBe(false);
    expect(isFullSha("v1.2.0")).toBe(false);
  });
});

function git(text: string): CatalogSource & { kind: "git" } {
  const source = parseCatalogSource(text);
  if (source.kind !== "git") throw new Error(`not a git source: ${text}`);
  return source;
}

describe("pinnedSource", () => {
  const sha = "a".repeat(40);

  it("pinnedSource drops credentials", () => {
    expect(pinnedSource(git("git+https://u:t@host/o/r.git@v1"), sha)).toBe(
      `git+https://host/o/r.git@${sha}`,
    );
  });

  it("replaces only the text after the last @", () => {
    expect(pinnedSource(git("github:acme/catalog@main"), sha)).toBe(`github:acme/catalog@${sha}`);
    expect(pinnedSource(git("git+https://h/a@b@v1"), sha)).toBe(`git+https://h/a@b@${sha}`);
  });
});
