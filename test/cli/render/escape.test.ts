import { describe, expect, it } from "vitest";
import { escapeControl } from "../../../src/cli/render/escape.js";

describe("escapeControl", () => {
  it("escapes C0, DEL and C1 control characters and keeps everything else", () => {
    expect(escapeControl("a\r\n\t\u001b[2J\u007f\u0085\u009b|ä › ✗  ")).toBe(
      "a\\u000d\\u000a\\u0009\\u001b[2J\\u007f\\u0085\\u009b|ä › ✗  ",
    );
  });
});
