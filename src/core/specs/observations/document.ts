import type { JsonValue } from "../../json.js";
import {
  asObject,
  element,
  extensionsOf,
  isObject,
  type JsonObject,
  Location,
  listFromArray,
  listFromMap,
  pick,
} from "./shared.js";

const INFO_FIELDS = ["title", "version", "description", "termsOfService", "contact", "license"];

/**
 * The `openapi.document/v1` observation of an OpenAPI file. `root` is the unresolved document;
 * `securitySchemes` is `components.securitySchemes` with its references resolved.
 */
export function buildDocumentObservation(
  root: JsonObject,
  securitySchemes: JsonValue | undefined,
): JsonObject {
  const location = Location.root(root);
  const observation: JsonObject = pick(root, ["openapi"]);
  if (Object.hasOwn(root, "info")) {
    const info = root.info as JsonValue;
    observation.info = isObject(info) ? pick(info, INFO_FIELDS) : info;
  }
  observation.servers = listFromArray(
    root.servers,
    location.child("servers"),
    (item, at, index) => {
      const url = asObject(item).url;
      return element(
        typeof url === "string" ? `server:${url}` : `server:#${index}`,
        at,
        item,
        (value) => pick(asObject(value), ["url", "description"]),
      );
    },
  );
  observation.tags = listFromArray(root.tags, location.child("tags"), (item, at, index) => {
    const name = asObject(item).name;
    return element(typeof name === "string" ? `tag:${name}` : `tag:#${index}`, at, item, (value) =>
      pick(asObject(value), ["name", "description"]),
    );
  });
  observation.securitySchemes = listFromMap(
    securitySchemes,
    location.child("components").child("securitySchemes"),
    (name, item, at) =>
      element(`scheme:${name}`, at, item, (value) => ({
        name,
        ...pick(asObject(value), ["type", "scheme", "bearerFormat", "in"]),
      })),
  );
  observation.extensions = extensionsOf(root);
  return observation;
}
