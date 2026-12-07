/** Built-in capabilities are produced by the core itself and cannot be imported. */
export function isBuiltinCapability(id: string): boolean {
  return id.startsWith("openapi.");
}

export type Origin =
  | { kind: "built-in" }
  | { kind: "import"; name: string; version: string | null };
