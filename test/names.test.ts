import { describe, expect, it, vi } from "vitest";
import { main } from "../src/cli/main.js";
import { defaultCacheDir } from "../src/core/catalogs/store.js";
import { validateContract } from "../src/core/contracts/validate.js";
import { memoryIO } from "./helpers/io.js";

// Other placeholder names than the real ones: whatever still shows the real ones does not take
// its names from src/names.ts.
vi.mock("../src/names.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/names.js")>()),
  TOOL_NAME: "acme",
  CATALOG_API_VERSION: "acme.test/v9",
  CONFIG_FILE: ".acme.yaml",
}));

describe("placeholder names come from src/names.ts", () => {
  it("the catalog contract's apiVersion", () => {
    const errors = (apiVersion: string) =>
      validateContract("catalog", { apiVersion }).filter((e) => e.startsWith("/apiVersion"));
    expect(errors("acme.test/v9")).toEqual([]);
    expect(errors("specbound.example/v1alpha2")).not.toEqual([]);
  });

  it("the catalog cache directory", () => {
    expect(defaultCacheDir({}, "linux", "/h")).toBe("/h/.cache/acme");
    expect(defaultCacheDir({}, "darwin", "/h")).toBe("/h/Library/Caches/acme");
    expect(defaultCacheDir({ LOCALAPPDATA: "C:\\L" }, "win32", "C:\\h")).toBe("C:\\L\\acme\\Cache");
  });

  it("the configuration file in the help", async () => {
    const io = memoryIO();
    await main(["--help"], io);
    expect(io.out()).toContain("(default: <repo>/.acme.yaml)");
    expect(io.out()).not.toContain("specbound");
  });
});
