import type { SubjectKind } from "./subjects.js";

/** `GET /users`: the method in upper case, then the path as written. */
export function operationSelector(method: string, path: string): string {
  return `${method.toUpperCase()} ${path}`;
}

/** `schema:User`. */
export function schemaSelector(name: string): string {
  return `schema:${name}`;
}

/** `doc:api/openapi.yaml`. */
export function documentSelector(path: string): string {
  return `doc:${path}`;
}

/** Anything that can be addressed by a selector: a `Subject` or a `SubjectRef`. */
export interface SubjectAddress {
  kind: SubjectKind;
  spec: string;
  pointer: string;
  selector: string;
}

/** `api/openapi.yaml#/paths/~1users/get`. */
export function pointerSelector(subject: { spec: string; pointer: string }): string {
  return `${subject.spec}#${subject.pointer}`;
}

const OPERATION_TEXT = /^([A-Za-z]+) (\/.*)$/;

/** Subjects addressed by `selector`, in subject order. Other text matches nothing. */
export function matchSubjects<T extends SubjectAddress>(
  subjects: readonly T[],
  selector: string,
  options: { spec?: string } = {},
): T[] {
  const scoped =
    options.spec === undefined ? subjects : subjects.filter((s) => s.spec === options.spec);
  const operation = OPERATION_TEXT.exec(selector);
  if (operation) {
    const wanted = operationSelector(operation[1] as string, operation[2] as string);
    return scoped.filter((s) => s.kind === "api.operation" && s.selector === wanted);
  }
  if (selector.startsWith("doc:")) {
    return scoped.filter((s) => s.kind === "api.document" && s.selector === selector);
  }
  if (selector.startsWith("schema:")) {
    return scoped.filter((s) => s.kind === "api.schema" && s.selector === selector);
  }
  const hash = selector.indexOf("#");
  if (hash < 0) return [];
  const spec = selector.slice(0, hash);
  const pointer = selector.slice(hash + 1);
  if (pointer !== "" && !pointer.startsWith("/")) return [];
  return scoped.filter((s) => s.spec === spec && s.pointer === pointer);
}
