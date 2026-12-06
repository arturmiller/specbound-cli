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
