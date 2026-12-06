import { describe, expect, it } from "vitest";
import { DocumentError, loadDocument, MAX_FILE_BYTES } from "../../../src/core/documents/load.js";

const enc = (s: string) => new TextEncoder().encode(s);

describe("loadDocument", () => {
  it("yaml gives values and 1-based lines", () => {
    const doc = loadDocument("a.yaml", enc("openapi: 3.1.0\npaths:\n  /users:\n    get: {}\n"));
    expect(doc.value).toEqual({ openapi: "3.1.0", paths: { "/users": { get: {} } } });
    expect(doc.lineOf("/paths/~1users/get")).toBe(4);
    expect(doc.lineOf("/paths/~1users")).toBe(3);
    expect(doc.lineOf("")).toBe(1);
    expect(doc.lineOf("/nope")).toBe(1);
  });
  it("json gives values and lines", () => {
    const doc = loadDocument("a.json", enc('{\n  "openapi": "3.0.3",\n  "paths": {}\n}'));
    expect(doc.lineOf("/paths")).toBe(3);
  });
  it("sequence items have lines", () => {
    const doc = loadDocument("a.yaml", enc("a:\n  - x\n  - y\n"));
    expect(doc.lineOf("/a/1")).toBe(3);
  });
  it("crlf and bom give the same value and lines", () => {
    const doc = loadDocument("a.yaml", enc("\uFEFFa: 1\r\nb:\r\n  c: 2\r\n"));
    expect(doc.value).toEqual({ a: 1, b: { c: 2 } });
    expect(doc.lineOf("/b/c")).toBe(3);
  });
  it.each([
    ["anchor", "a: &x 1\nb: 2\n"],
    ["alias", "a: &x 1\nb: *x\n"],
    ["duplicate key", "a: 1\na: 2\n"],
    ["custom tag", "a: !foo 1\n"],
    ["two documents", "a: 1\n---\nb: 2\n"],
    ["syntax error", "a: [1,\n"],
    ["non-string key", "1: a\n"],
    ["complex key", "? [a]\n: b\n"],
    ["infinity", "a: .inf\n"],
  ])("rejects %s", (_name, text) => {
    expect(() => loadDocument("a.yaml", enc(text))).toThrow(DocumentError);
  });
  it("rejects duplicate keys in json", () => {
    expect(() => loadDocument("a.json", enc('{"a":1,"a":2}'))).toThrow(DocumentError);
  });
  it("keeps the path out of the message", () => {
    const error = (() => {
      try {
        loadDocument("api/x.yaml", enc("a: [\n"));
      } catch (e) {
        return e;
      }
    })();
    expect(error).toMatchObject({ path: "api/x.yaml" });
    expect((error as Error).message).not.toContain("api/x.yaml");
    expect((error as Error).message).toMatch(/ at line \d+, column \d+$/);
  });
  it("rejects files over the size limit and invalid utf-8", () => {
    expect(() => loadDocument("a.yaml", new Uint8Array(MAX_FILE_BYTES + 1))).toThrow(DocumentError);
    expect(() => loadDocument("a.yaml", new Uint8Array([0xff, 0xfe, 0x00]))).toThrow(DocumentError);
  });
});
