import { describe, expect, it } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import { main, toExitCode } from "../../src/cli/main.js";
import { SpecboundError } from "../../src/core/errors.js";
import { memoryIO } from "../helpers/io.js";

describe("cli shell", () => {
  it("--version prints the tool name and package version", async () => {
    const io = memoryIO();
    expect(await main(["--version"], io)).toBe(0);
    expect(io.out()).toBe(`specbound ${pkg.version}\n`);
  });
  it("unknown command is a usage error", async () => {
    expect(await main(["frobnicate"], memoryIO())).toBe(2);
  });
  it("SpecboundError becomes exit 2 with message and hint", async () => {
    const io = memoryIO();
    const code = await toExitCode(async () => {
      throw new SpecboundError("config", "bad pin", "use a SHA");
    }, io);
    expect(code).toBe(2);
    expect(io.err()).toContain("error: bad pin");
    expect(io.err()).toContain("hint: use a SHA");
  });
  it("unexpected errors become exit 3 with a report link", async () => {
    const io = memoryIO();
    expect(
      await toExitCode(async () => {
        throw new Error("boom");
      }, io),
    ).toBe(3);
    expect(io.err()).toContain("internal error: boom");
    expect(io.err()).toContain("github.com/arturmiller/specbound-cli/issues");
  });
});
