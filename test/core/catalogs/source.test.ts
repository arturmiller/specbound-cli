import { describe, expect, it } from "vitest";
import { isFullSha, parseCatalogSource } from "../../../src/core/catalogs/source.js";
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
