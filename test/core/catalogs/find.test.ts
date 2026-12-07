import { beforeAll, describe, expect, it } from "vitest";
import { findControl } from "../../../src/core/catalogs/find.js";
import { loadCatalog } from "../../../src/core/catalogs/load.js";
import type { CatalogRevision } from "../../../src/core/catalogs/model.js";
import { fixtureSnapshot } from "../../helpers/fixtures.js";

let basic: CatalogRevision;
let copy: CatalogRevision;

function found(matches: ReturnType<typeof findControl>): string[] {
  return matches.map((match) => `${match.catalog.id}:${match.control.id}`);
}

describe("findControl", () => {
  beforeAll(async () => {
    basic = await loadCatalog(fixtureSnapshot("catalogs/basic"), {
      source: "path:./catalogs/basic",
      commit: null,
    });
    copy = { ...basic, id: "org.example.copy" };
  });

  it("finds a control by id", () => {
    expect(found(findControl([basic], "SEC-001"))).toEqual(["org.example.rest-basics:SEC-001"]);
  });

  it("finds a control by catalog-id:ID", () => {
    expect(found(findControl([basic, copy], "org.example.copy:SEC-001"))).toEqual([
      "org.example.copy:SEC-001",
    ]);
    expect(found(findControl([basic, copy], "org.example.rest-basics:SEC-001"))).toEqual([
      "org.example.rest-basics:SEC-001",
    ]);
  });

  it("finds every match of an id adopted twice", () => {
    expect(found(findControl([basic, copy], "SEC-001"))).toEqual([
      "org.example.rest-basics:SEC-001",
      "org.example.copy:SEC-001",
    ]);
  });

  it("finds nothing for an unknown control or catalog", () => {
    expect(findControl([basic], "SEC-999")).toEqual([]);
    expect(findControl([basic], "org.example.other:SEC-001")).toEqual([]);
    expect(findControl([], "SEC-001")).toEqual([]);
  });
});
