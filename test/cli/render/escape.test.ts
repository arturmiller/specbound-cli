import { describe, expect, it } from "vitest";
import { escapeControl, neutraliseWorkflowCommands } from "../../../src/cli/render/escape.js";

describe("escapeControl", () => {
  it("escapes C0, DEL and C1 control characters and keeps everything else", () => {
    expect(escapeControl("a\r\n\t\u001b[2J\u007f\u0085\u009b|ä › ✗  ")).toBe(
      "a\\u000d\\u000a\\u0009\\u001b[2J\\u007f\\u0085\\u009b|ä › ✗  ",
    );
  });
});

describe("neutraliseWorkflowCommands", () => {
  it("escapes the colon that starts a workflow command, after leading whitespace", () => {
    expect(
      neutraliseWorkflowCommands("::error::x\n    ::add-mask::s\n\u00a0::stop-commands::t\n"),
    ).toBe("\\u003a:error::x\n    \\u003a:add-mask::s\n\u00a0\\u003a:stop-commands::t\n");
  });
  it("escapes every legacy ##[ command marker", () => {
    expect(neutraliseWorkflowCommands("  see ##[error]x and ##[warning]y")).toBe(
      "  see \\u0023#[error]x and \\u0023#[warning]y",
    );
  });
  it("leaves other lines alone and is idempotent", () => {
    const text =
      "  OP-001  title  error\n    GET /a › tag::x  api/a.yaml:3\nblocked: 1 violation\n";
    expect(neutraliseWorkflowCommands(text)).toBe(text);
    const once = neutraliseWorkflowCommands("::error::x ##[group]\n");
    expect(neutraliseWorkflowCommands(once)).toBe(once);
  });
});
