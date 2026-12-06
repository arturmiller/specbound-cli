import type { JsonValue } from "../../json.js";
import {
  asObject,
  element,
  extensionsOf,
  type JsonObject,
  Location,
  listFromArray,
  listFromMap,
  mapField,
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
    observation.info = mapField(root.info as JsonValue, location.child("info"), (info) =>
      pick(info, INFO_FIELDS),
    );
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
        (value) => pick(value, ["url", "description"]),
      );
    },
  );
  observation.tags = listFromArray(root.tags, location.child("tags"), (item, at, index) => {
    const name = asObject(item).name;
    return element(typeof name === "string" ? `tag:${name}` : `tag:#${index}`, at, item, (value) =>
      pick(value, ["name", "description"]),
    );
  });
  observation.securitySchemes = listFromMap(
    securitySchemes,
    location.child("components").child("securitySchemes"),
    (name, item, at) =>
      element(`scheme:${name}`, at, item, (value) => ({
        name,
        ...pick(value, ["type", "scheme", "bearerFormat", "in"]),
      })),
  );
  observation.extensions = extensionsOf(root);
  return observation;
}
