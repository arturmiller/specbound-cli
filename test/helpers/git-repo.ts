import { execFile } from "node:child_process";
import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterAll, afterEach } from "vitest";

const run = promisify(execFile);
const created: string[] = [];
const shared: string[] = [];

afterEach(async () => {
  for (const dir of created.splice(0)) await rm(dir, { recursive: true, force: true });
});

afterAll(async () => {
  for (const dir of shared.splice(0)) await rm(dir, { recursive: true, force: true });
});

export interface TestRepo {
  dir: string;
  commit(files: Record<string, string | null>, message?: string): Promise<string>;
}

async function git(dir: string, args: string[]): Promise<string> {
  const { stdout } = await run("git", args, {
    cwd: dir,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
  });
  return stdout.trim();
}

/** The repository settings of every test repository, written without running git. */
const CONFIG = [
  "[user]",
  "  name = Test",
  "  email = test@example.com",
  "[commit]",
  "  gpgsign = false",
  "[tag]",
  "  gpgSign = false",
  "[core]",
  "  autocrlf = false",
  "",
].join("\n");

/**
 * A new repository on branch `main` with `files` in its working tree. It is removed after the
 * test, or with `lifetime: "file"` after the test file, so a `beforeAll` can share it.
 */
export async function createRepo(
  files: Record<string, string>,
  options: { lifetime?: "test" | "file" } = {},
): Promise<TestRepo> {
  const dir = await mkdtemp(join(tmpdir(), "specbound-repo-"));
  (options.lifetime === "file" ? shared : created).push(dir);
  await git(dir, ["-c", "init.defaultBranch=main", "init", "-q"]);
  await appendFile(join(dir, ".git", "config"), CONFIG);

  async function apply(changes: Record<string, string | null>): Promise<void> {
    for (const [path, content] of Object.entries(changes)) {
      const full = join(dir, path);
      if (content === null) {
        await rm(full, { force: true });
      } else {
        await mkdir(dirname(full), { recursive: true });
        await writeFile(full, content);
      }
    }
  }

  const repo: TestRepo = {
    dir,
    async commit(changes, message = "commit") {
      await apply(changes);
      await git(dir, ["add", "-A"]);
      await git(dir, ["commit", "-q", "--allow-empty", "-m", message]);
      return git(dir, ["rev-parse", "HEAD"]);
    },
  };
  await apply(files);
  return repo;
}
