import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { readConfig } from "../../../src/core/config/config.js";
import { snap } from "../../helpers/snapshot.js";

const sha = "c".repeat(40);
const head = `version: 1\nprofile:\n  - catalog: github:acme/catalog@${sha}\n`;

describe("readConfig", () => {
  it("reads a minimal configuration with defaults", async () => {
    const cfg = await readConfig(snap({ ".specbound.yaml": head }), ".specbound.yaml");
    expect(cfg).toMatchObject({
      path: ".specbound.yaml",
      specs: null,
      undetermined: "warn",
      comment: true,
    });
    expect(cfg?.profile[0]).toMatchObject({ kind: "git", ref: sha });
  });

  it("reads explicit options", async () => {
    const text = `${head}specs: [api/a.yaml]\nundetermined: fail\ncomment: false\n`;
    const cfg = await readConfig(snap({ ".specbound.yaml": text }), ".specbound.yaml");
    expect(cfg).toMatchObject({ specs: ["api/a.yaml"], undetermined: "fail", comment: false });
  });

  it("records the sha256 of the configuration bytes", async () => {
    const cfg = await readConfig(snap({ ".specbound.yaml": head }), ".specbound.yaml");
    expect(cfg?.sha256).toBe(createHash("sha256").update(head, "utf8").digest("hex"));
    expect(cfg?.sha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it("returns null when the file is absent", async () => {
    expect(await readConfig(snap({}), ".specbound.yaml")).toBeNull();
  });

  it("path sources are allowed", async () => {
    const text = "version: 1\nprofile:\n  - catalog: path:./catalogs/local\n";
    const cfg = await readConfig(snap({ ".specbound.yaml": text }), ".specbound.yaml");
    expect(cfg?.profile[0]).toMatchObject({ kind: "path", path: "catalogs/local" });
  });

  it("works with a nested repository-relative path", async () => {
    const cfg = await readConfig(snap({ "sub/.specbound.yaml": head }), "sub/.specbound.yaml");
    expect(cfg?.path).toBe("sub/.specbound.yaml");
  });

  it.each([
    [
      "tag instead of sha",
      "version: 1\nprofile:\n  - catalog: github:acme/catalog@v1.0.0\n",
      "pinned to a full commit SHA",
    ],
    ["unknown key", `${head}typo: 1\n`, "invalid .specbound.yaml"],
    ["wrong version", head.replace("version: 1", "version: 2"), "invalid .specbound.yaml"],
    ["empty profile", "version: 1\nprofile: []\n", "invalid .specbound.yaml"],
    ["unsafe spec path", `${head}specs: [../x.yaml]\n`, "invalid .specbound.yaml"],
    [
      "bad catalog source",
      "version: 1\nprofile:\n  - catalog: nonsense\n",
      "invalid .specbound.yaml",
    ],
    ["unparsable yaml", "version: [1\n", "invalid .specbound.yaml"],
    ["anchors", `version: 1\nprofile: &p\n  - catalog: path:a\n`, "invalid .specbound.yaml"],
  ])("rejects %s", async (_n, text, message) => {
    await expect(readConfig(snap({ ".specbound.yaml": text }), ".specbound.yaml")).rejects.toThrow(
      message,
    );
    await expect(readConfig(snap({ "other.yaml": text }), "other.yaml")).rejects.toThrow(
      message.replace(".specbound.yaml", "other.yaml"),
    );
  });
});
