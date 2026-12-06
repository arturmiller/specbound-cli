import {
  type Document,
  isAlias,
  isMap,
  isScalar,
  isSeq,
  LineCounter,
  type Node,
  parseAllDocuments,
} from "yaml";
import { MAX_FILE_BYTES } from "../../names.js";
import { type JsonValue, parsePointer } from "../json.js";

export { MAX_FILE_BYTES };

/** A file that cannot be read as a document. The message does not repeat the path. */
export class DocumentError extends Error {
  readonly path: string;

  constructor(path: string, message: string) {
    super(message);
    this.name = "DocumentError";
    this.path = path;
  }
}

export interface LoadedDocument {
  path: string;
  value: JsonValue;
  lineOf(pointer: string): number;
}

const CORE_TAGS = new Set(
  ["map", "seq", "str", "int", "float", "bool", "null"].map((t) => `tag:yaml.org,2002:${t}`),
);

function checkNode(path: string, node: unknown): void {
  if (isAlias(node)) {
    throw new DocumentError(path, "YAML aliases are not allowed");
  }
  if (!(isScalar(node) || isMap(node) || isSeq(node))) {
    return;
  }
  if (node.anchor) {
    throw new DocumentError(path, "YAML anchors are not allowed");
  }
  if (node.tag && !CORE_TAGS.has(node.tag)) {
    throw new DocumentError(path, `YAML tag ${node.tag} is not allowed`);
  }
  if (isScalar(node)) {
    if (typeof node.value === "number" && !Number.isFinite(node.value)) {
      throw new DocumentError(path, "Non-finite numbers are not allowed");
    }
    return;
  }
  if (isMap(node)) {
    for (const pair of node.items) {
      if (!(isScalar(pair.key) && typeof pair.key.value === "string")) {
        throw new DocumentError(path, "Mapping keys must be strings");
      }
      checkNode(path, pair.key);
      checkNode(path, pair.value);
    }
    return;
  }
  for (const item of node.items) {
    checkNode(path, item);
  }
}

function locate(root: Node | null, segments: string[]): Node | undefined {
  let node: unknown = root;
  let target: unknown = root;
  for (const segment of segments) {
    if (isMap(node)) {
      const pair = node.items.find((p) => isScalar(p.key) && p.key.value === segment);
      if (!pair) {
        return undefined;
      }
      target = pair.key;
      node = pair.value;
    } else if (isSeq(node) && /^(0|[1-9]\d*)$/.test(segment)) {
      const item = node.items[Number(segment)];
      if (item === undefined) {
        return undefined;
      }
      target = item;
      node = item;
    } else {
      return undefined;
    }
  }
  return (target as Node | null) ?? undefined;
}

export function loadDocument(path: string, bytes: Uint8Array): LoadedDocument {
  if (bytes.byteLength > MAX_FILE_BYTES) {
    throw new DocumentError(path, `File is larger than ${MAX_FILE_BYTES} bytes`);
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    throw new DocumentError(path, "File is not valid UTF-8");
  }
  const lineCounter = new LineCounter();
  const docs: Document.Parsed[] = parseAllDocuments(text, {
    lineCounter,
    uniqueKeys: true,
    version: "1.2",
    schema: "core",
  });
  if (docs.length !== 1) {
    throw new DocumentError(path, "File must contain exactly one document");
  }
  const doc = docs[0] as Document.Parsed;
  const problem = doc.errors[0] ?? doc.warnings[0];
  if (problem) {
    // The message ends with a code frame of the spec's text after `at line L, column C:`; the
    // line and column are enough, and spec text is kept out of the message.
    throw new DocumentError(path, (problem.message.split("\n")[0] ?? "").replace(/:$/, ""));
  }
  checkNode(path, doc.contents);
  const value = doc.toJS({ maxAliasCount: 0 }) as JsonValue;
  return {
    path,
    value,
    lineOf(pointer: string): number {
      const node = locate(doc.contents, parsePointer(pointer));
      const offset = node?.range?.[0];
      return offset === undefined ? 1 : lineCounter.linePos(offset).line;
    },
  };
}
