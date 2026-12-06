import type { RevisionSnapshot } from "../../src/core/revision/snapshot.js";

export function snap(files: Record<string, string>, id = "0".repeat(40)): RevisionSnapshot {
  const encoder = new TextEncoder();
  return {
    id,
    paths: () => Object.keys(files),
    read: async (path) => {
      const content = files[path];
      return content === undefined ? undefined : encoder.encode(content);
    },
  };
}
