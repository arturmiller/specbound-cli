import Ajv2020 from "ajv/dist/2020.js";
import type { AnySchema, RegExpEngine } from "ajv/dist/types/index.js";
import { RE2JS } from "re2js";

/** Built-in capabilities are produced by the core itself and cannot be imported. */
export function isBuiltinCapability(id: string): boolean {
  return id.startsWith("openapi.");
}

export type Origin =
  | { kind: "built-in" }
  | { kind: "import"; name: string; version: string | null };

/** Error messages (`<instancePath> <message>`) for a value; an empty list means valid. */
export type CapabilityValidator = (value: unknown) => string[];

/**
 * `pattern` and `patternProperties` run on RE2 (linear time), never on ECMAScript `RegExp`. Ajv
 * caches each compiled expression under its `toString()`, so that names the pattern: the default
 * `[object Object]` would make every pattern of an instance, the meta-schema's included, share the
 * first one compiled.
 */
const re2: RegExpEngine = Object.assign(
  (pattern: string, flags: string) => {
    const compiled = RE2JS.compile(pattern);
    return {
      test: (s: string) => compiled.matcher(s).find(),
      toString: () => `re2js/${flags}:${pattern}`,
    };
  },
  { code: "re2js" },
);

/**
 * Compile a catalog-supplied capability schema. Each schema gets its own `Ajv2020` instance, so
 * schemas of different catalogs (or of the same catalog loaded twice) never collide on `$id`.
 * There is no `loadSchema`: a `$ref` to anything outside the schema does not compile.
 * Throws an `Error` with the reason when the schema does not compile.
 */
export function compileCapabilitySchema(schema: unknown): CapabilityValidator {
  const ajv = new Ajv2020.default({
    allErrors: true,
    strict: false,
    logger: false,
    code: { regExp: re2 },
  });
  let validate: ReturnType<typeof ajv.compile>;
  try {
    validate = ajv.compile(schema as AnySchema);
  } catch (error) {
    throw new Error(error instanceof Error ? error.message : String(error));
  }
  return (value) => {
    if (validate(value)) {
      return [];
    }
    return (validate.errors ?? []).map(
      (e) => `${e.instancePath || "/"} ${e.message ?? "is invalid"}`,
    );
  };
}
