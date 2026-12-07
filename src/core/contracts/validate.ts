import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import { CATALOG_API_VERSION } from "../../names.js";

/** The JSON Schemas shipped in `contracts/`, in the order `specbound schema` lists them. */
export const SCHEMA_NAMES = [
  "config",
  "catalog",
  "control",
  "report",
  "observation-import",
  "openapi.operation",
  "openapi.schema",
  "openapi.document",
] as const;

export type SchemaName = (typeof SCHEMA_NAMES)[number];

/**
 * Every shipped schema is also a contract that values can be validated against; the catalog test
 * file format is a contract that `specbound schema` does not print.
 */
export type ContractName = SchemaName | "catalog-test";

// Both src/core/contracts (tests) and dist/core/contracts (built CLI) sit three
// levels below the package root, which ships the `contracts` directory.
export const CONTRACTS_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "contracts",
);

/** The text of a shipped schema file, as `specbound schema` prints it. */
export function contractText(name: ContractName): string {
  return readFileSync(join(CONTRACTS_DIR, `${name}.schema.json`), "utf8");
}

type Validator = ReturnType<InstanceType<typeof Ajv2020.default>["compile"]>;

const validators = new Map<ContractName, Validator>();
let ajv: InstanceType<typeof Ajv2020.default> | undefined;

function validatorFor(name: ContractName): Validator {
  let validator = validators.get(name);
  if (!validator) {
    ajv ??= new Ajv2020.default({ allErrors: true, strict: true });
    const schema = JSON.parse(contractText(name));
    if (name === "catalog") {
      // The shipped schema names the same apiVersion for editors; validation takes it from names.ts.
      schema.properties.apiVersion = { const: CATALOG_API_VERSION };
    }
    validator = ajv.compile(schema);
    validators.set(name, validator);
  }
  return validator;
}

/** A place where a value breaks a contract: a JSON pointer into the value, and what is wrong. */
export interface ContractProblem {
  pointer: string;
  message: string;
}

/** Where and how `value` breaks the contract; an empty list means valid. */
export function validateContractAt(name: ContractName, value: unknown): ContractProblem[] {
  const validate = validatorFor(name);
  if (validate(value)) {
    return [];
  }
  return (validate.errors ?? []).map((e) => ({
    pointer: e.instancePath,
    message: e.message ?? "is invalid",
  }));
}

/** Error messages (`<instancePath> <message>`); an empty list means valid. */
export function validateContract(name: ContractName, value: unknown): string[] {
  return validateContractAt(name, value).map(
    (problem) => `${problem.pointer || "/"} ${problem.message}`,
  );
}
