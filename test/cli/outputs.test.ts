import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { writeOutputs } from "../../src/cli/outputs.js";
import type { Report } from "../../src/core/index.js";
import { memoryIO } from "../helpers/io.js";

const temps: string[] = [];

afterEach(async () => {
  for (const dir of temps.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("writeOutputs", () => {
  it("renders every output before writing any, so a rendering failure leaves no file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "specbound-out-"));
    temps.push(dir);
    // JSON renders any object; SARIF fails on a report without findings.
    const broken = { adoption: false, base: null } as unknown as Report;
    const io = memoryIO({ cwd: dir });
    await expect(
      writeOutputs(broken, { json: "out.json", sarif: "out.sarif" }, io),
    ).rejects.toThrow();
    expect(existsSync(join(dir, "out.json"))).toBe(false);
    expect(existsSync(join(dir, "out.sarif"))).toBe(false);
  });
});
