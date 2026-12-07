import { describe, expect, it } from "vitest";
import { remoteUrl } from "../../../src/core/revision/git.js";
import { normalizeRemoteUrl } from "../../../src/core/revision/remote.js";
import { createRepo } from "../../helpers/git-repo.js";

describe("normalizeRemoteUrl", () => {
  it.each([
    ["https://github.com/Org/Repo.git", "https://github.com/Org/Repo"],
    ["git@github.com:Org/Repo.git", "https://github.com/Org/Repo"],
    ["ssh://git@GitHub.com:22/Org/Repo.git/", "https://github.com/Org/Repo"],
    ["https://x-access-token:ghs_secret@github.com/o/r.git", "https://github.com/o/r"],
    ["https://user@host.example/a/b?x=1#y", "https://host.example/a/b"],
  ])("normalizeRemoteUrl %s", (input, expected) => {
    expect(normalizeRemoteUrl(input)).toBe(expected);
  });

  it("strips credentials", () => {
    expect(normalizeRemoteUrl("https://u:p@h.example/r")).not.toContain("p@");
    expect(normalizeRemoteUrl("https://u:p@h.example/r")).toBe("https://h.example/r");
  });

  it.each(["user:pass@host.example:o/r.git", "u:p@host.example:o/r.git"])(
    "scp-like credentials %s never survive",
    (url) => {
      const out = normalizeRemoteUrl(url);
      if (out !== null) expect(out).not.toMatch(/pass|user|u:p|@/);
    },
  );

  it.each(["user:pa/ss@host.example:o/r", "user:p@ss@host.example:o/r", "host.example:a@bb:c"])(
    "ambiguous scp-like %s leaks nothing",
    (url) => {
      const out = normalizeRemoteUrl(url);
      if (out !== null) expect(out).not.toMatch(/pa\/ss|p@ss|user|@/);
    },
  );

  it.each(["/home/me/repo", "C:\\repo", "C:/repo", "file:///tmp/repo", "../other"])(
    "local remote %s gives null",
    (url) => {
      expect(normalizeRemoteUrl(url)).toBeNull();
    },
  );
});

describe("remoteUrl", () => {
  it("is null without origin", async () => {
    const repo = await createRepo({ "a.txt": "a" });
    expect(await remoteUrl(repo.dir)).toBeNull();
  });
});
