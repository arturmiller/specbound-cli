import { DocumentError, type LoadedDocument, loadDocument } from "../documents/load.js";
import { type JsonValue, parsePointer } from "../json.js";
import { isSafeRepoPath, type RevisionSnapshot } from "../revision/snapshot.js";

export type UnresolvedCause = "remote" | "missing" | "recursive" | "invalid" | "limit";

export interface UnresolvedMarker {
  $unresolved: string;
  cause: UnresolvedCause;
}

export interface SchemaRef {
  schemaRef: string;
  name: string;
}

const MAX_NODES = 50_000;
const MAX_SCHEMA_DEPTH = 8;

interface Walk {
  nodes: number;
  stack: string[];
}

type Target = { ok: true; path: string; pointer: string } | { ok: false; cause: UnresolvedCause };

function marker(ref: string, cause: UnresolvedCause): JsonValue {
  const result: UnresolvedMarker = { $unresolved: ref, cause };
  return { ...result };
}

function isPlainObject(value: JsonValue): value is { [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMarker(value: JsonValue): boolean {
  return isPlainObject(value) && typeof value.$unresolved === "string";
}

function dirname(path: string): string {
  const index = path.lastIndexOf("/");
  return index < 0 ? "" : path.slice(0, index);
}

/** Joins a relative reference onto a directory; undefined when it leaves the repository. */
function joinRepoPath(dir: string, relative: string): string | undefined {
  const parts = dir === "" ? [] : dir.split("/");
  for (const segment of relative.split("/")) {
    if (segment === "" || segment === ".") {
      continue;
    }
    if (segment === "..") {
      if (parts.length === 0) {
        return undefined;
      }
      parts.pop();
    } else {
      parts.push(segment);
    }
  }
  const joined = parts.join("/");
  return isSafeRepoPath(joined) ? joined : undefined;
}

function locateTarget(ref: string, from: string): Target {
  if (/^https?:\/\//i.test(ref)) {
    return { ok: false, cause: "remote" };
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(ref)) {
    return { ok: false, cause: "invalid" };
  }
  const hash = ref.indexOf("#");
  let file = hash < 0 ? ref : ref.slice(0, hash);
  let pointer = hash < 0 ? "" : ref.slice(hash + 1);
  try {
    file = decodeURIComponent(file);
    pointer = decodeURIComponent(pointer);
  } catch {
    return { ok: false, cause: "invalid" };
  }
  if (pointer !== "" && !pointer.startsWith("/")) {
    return { ok: false, cause: "invalid" };
  }
  if (file.startsWith("/") || file.includes("\\") || file.includes("\0")) {
    return { ok: false, cause: "invalid" };
  }
  if (file === "") {
    return { ok: true, path: from, pointer };
  }
  const path = joinRepoPath(dirname(from), file);
  return path === undefined ? { ok: false, cause: "invalid" } : { ok: true, path, pointer };
}

function lookup(value: JsonValue, pointer: string): JsonValue | undefined {
  let current: JsonValue = value;
  for (const segment of parsePointer(pointer)) {
    if (Array.isArray(current)) {
      if (!/^(0|[1-9]\d*)$/.test(segment) || Number(segment) >= current.length) {
        return undefined;
      }
      current = current[Number(segment)] as JsonValue;
    } else if (isPlainObject(current) && Object.hasOwn(current, segment)) {
      current = current[segment] as JsonValue;
    } else {
      return undefined;
    }
  }
  return current;
}

function namedSchema(pointer: string): string | undefined {
  const segments = parsePointer(pointer);
  if (segments.length === 3 && segments[0] === "components" && segments[1] === "schemas") {
    return segments[2];
  }
  if (segments.length === 2 && segments[0] === "$defs") {
    return segments[1];
  }
  return undefined;
}

export class RefResolver {
  readonly #snapshot: RevisionSnapshot;
  readonly #documents = new Map<string, Promise<LoadedDocument | DocumentError | null>>();

  constructor(snapshot: RevisionSnapshot) {
    this.#snapshot = snapshot;
  }

  async document(path: string): Promise<LoadedDocument | null> {
    const loaded = await this.#load(path);
    return loaded instanceof DocumentError ? null : loaded;
  }

  #load(path: string): Promise<LoadedDocument | DocumentError | null> {
    let entry = this.#documents.get(path);
    if (entry === undefined) {
      entry = this.#snapshot.read(path).then((bytes) => {
        if (bytes === undefined) {
          return null;
        }
        try {
          return loadDocument(path, bytes);
        } catch (error) {
          if (error instanceof DocumentError) {
            return error;
          }
          throw error;
        }
      });
      this.#documents.set(path, entry);
    }
    return entry;
  }

  async resolveDeep(value: JsonValue, at: { path: string; pointer: string }): Promise<JsonValue> {
    return this.#walk(value, at.path, { nodes: 0, stack: [] }, 0, `${at.path}#${at.pointer}`);
  }

  async #walk(
    value: JsonValue,
    path: string,
    walk: Walk,
    depth: number,
    origin: string,
  ): Promise<JsonValue> {
    if (typeof value !== "object" || value === null) {
      return value;
    }
    walk.nodes += 1;
    if (walk.nodes > MAX_NODES) {
      return marker(
        typeof (value as { $ref?: JsonValue }).$ref === "string"
          ? String((value as { $ref: string }).$ref)
          : origin,
        "limit",
      );
    }
    if (depth > MAX_SCHEMA_DEPTH) {
      return value;
    }
    if (Array.isArray(value)) {
      const items: JsonValue[] = [];
      for (const item of value) {
        items.push(await this.#walk(item, path, walk, depth + 1, origin));
      }
      return items;
    }
    const result: { [key: string]: JsonValue } = {};
    for (const [key, child] of Object.entries(value)) {
      if (key !== "$ref") {
        result[key] = await this.#walk(child, path, walk, depth + 1, origin);
      }
    }
    if (!Object.hasOwn(value, "$ref")) {
      return result;
    }
    const resolved = await this.#resolveRef(value.$ref as JsonValue, path, walk, depth);
    if (isMarker(resolved) || !isPlainObject(resolved)) {
      return resolved;
    }
    return { ...resolved, ...result };
  }

  async #resolveRef(ref: JsonValue, from: string, walk: Walk, depth: number): Promise<JsonValue> {
    if (typeof ref !== "string") {
      return marker(JSON.stringify(ref) ?? String(ref), "invalid");
    }
    const target = locateTarget(ref, from);
    if (!target.ok) {
      return marker(ref, target.cause);
    }
    const doc = await this.#load(target.path);
    if (doc === null) {
      return marker(ref, "missing");
    }
    if (doc instanceof DocumentError) {
      return marker(ref, "invalid");
    }
    const found = lookup(doc.value, target.pointer);
    if (found === undefined) {
      return marker(ref, "missing");
    }
    const name = namedSchema(target.pointer);
    if (name !== undefined) {
      return { schemaRef: `${target.path}#${target.pointer}`, name };
    }
    const key = `${target.path}#${target.pointer}`;
    if (walk.stack.includes(key)) {
      return marker(ref, "recursive");
    }
    walk.stack.push(key);
    try {
      return await this.#walk(found, target.path, walk, depth + 1, key);
    } finally {
      walk.stack.pop();
    }
  }
}
