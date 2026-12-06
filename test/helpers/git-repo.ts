import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { afterEach } from "vitest";

const run = promisify(execFile);
const created: string[] = [];

afterEach(async () => {
  for (const dir of created.splice(0)) await rm(dir, { recursive: true, force: true });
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

export async function createRepo(files: Record<string, string>): Promise<TestRepo> {
  const dir = await mkdtemp(join(tmpdir(), "specbound-repo-"));
  created.push(dir);
  await git(dir, ["init", "-q"]);
  await git(dir, ["config", "user.name", "Test"]);
  await git(dir, ["config", "user.email", "test@example.com"]);
  await git(dir, ["config", "commit.gpgsign", "false"]);
  await git(dir, ["config", "tag.gpgSign", "false"]);
  await git(dir, ["config", "core.autocrlf", "false"]);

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
