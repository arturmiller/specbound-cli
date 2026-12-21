import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import { fixtureFiles } from "./fixtures.js";
import { createRepo, type TestRepo } from "./git-repo.js";

const temps: string[] = [];

afterEach(async () => {
  for (const dir of temps.splice(0)) await rm(dir, { recursive: true, force: true });
});

/** A new temporary directory, removed after the test. */
export async function tempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

/** Environment for a run: no colors, and a temporary catalog cache instead of the user's. */
export async function testEnv(extra: Record<string, string> = {}): Promise<Record<string, string>> {
  return { NO_COLOR: "1", SPECBOUND_CACHE_DIR: await tempDir("specbound-cache-"), ...extra };
}

/** The files of a fixture catalog, at `catalogs/<name>/`. */
export function catalogFiles(name = "basic"): Record<string, string> {
  const files: Record<string, string> = {};
  for (const [path, text] of Object.entries(fixtureFiles(`catalogs/${name}`))) {
    files[`catalogs/${name}/${path}`] = text;
  }
  return files;
}

/** test/fixtures/repos/basic at the root and the basic catalog at catalogs/basic, committed. */
export async function basicRepo(lifetime: "test" | "file" = "test"): Promise<TestRepo> {
  const repo = await createRepo(
    { ...fixtureFiles("repos/basic"), ...catalogFiles() },
    { lifetime },
  );
  await repo.commit({}, "initial");
  return repo;
}
