import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { APPLE_TOOL_DEFINITIONS, MANUAL_TOOL_NAMES } from "../../src/apple/tools/index.js";
import { MODULE_IDS, TOOL_ACTIONS } from "../../src/config/modules.js";
import { READ_RESOURCE_TABLES } from "../../src/apple/tools/resources/index.js";
import { APPLE_GET_PATHS } from "../../src/apple/tools/resources/getPaths.js";
import { WRITE_RESOURCE_TABLES } from "../../src/apple/tools/resources/writeTables.js";
import { APPLE_DELETE_PATHS } from "../../src/apple/tools/resources/writePaths.js";

type PathExtract = { specVersion: string; get: Record<string, { type?: string; kind: "list" | "single" | "other" }> };

const extract = JSON.parse(
  readFileSync(new URL("../../src/apple/spec/openapi-4.6.1-paths.json", import.meta.url), "utf8")
) as PathExtract;
const existingNames = JSON.parse(
  readFileSync(new URL("./existing-tool-names.json", import.meta.url), "utf8")
) as string[];
const toolNames = new Set(APPLE_TOOL_DEFINITIONS.map((tool) => tool.name));

describe("read coverage (PRD T6)", () => {
  it("has a get_* tool for every resource type with an instance GET path", () => {
    const missing: string[] = [];
    for (const [path, info] of Object.entries(extract.get)) {
      if (info.kind !== "single" || !/^\/v\d+\/[^/]+\/\{id\}$/.test(path)) continue;
      const table = READ_RESOURCE_TABLES.find((row) => row.resource === info.type);
      if (!table || !toolNames.has(table.getName)) missing.push(`${info.type} (${path})`);
    }
    expect(missing).toEqual([]);
  });

  it("has a list_* tool for every resource type with a collection or related collection GET path", () => {
    const missing: string[] = [];
    for (const [path, info] of Object.entries(extract.get)) {
      if (info.kind !== "list") continue;
      const table = READ_RESOURCE_TABLES.find((row) => row.resource === info.type);
      if (!table || !toolNames.has(table.listName)) missing.push(`${info.type} (${path})`);
    }
    expect([...new Set(missing)]).toEqual([]);
  });

  it("keeps the runtime GET path list in sync with the spec extract", () => {
    expect([...APPLE_GET_PATHS].sort()).toEqual(Object.keys(extract.get).sort());
  });
});

describe("tool catalog invariants", () => {
  it("keeps every pre-existing tool name (PRD R1.2)", () => {
    expect(existingNames).toHaveLength(158);
    expect(MANUAL_TOOL_NAMES).toEqual(existingNames);
    for (const name of existingNames) expect(toolNames.has(name)).toBe(true);
  });

  it("has unique tool names that fit MCP limits", () => {
    const names = APPLE_TOOL_DEFINITIONS.map((tool) => tool.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^[a-z0-9_]{1,64}$/);
  });

  it("annotates read tools read-only and write tools not read-only (PRD R1.3 / X2)", () => {
    for (const tool of APPLE_TOOL_DEFINITIONS) {
      const expected = tool.kind === "write" ? { readOnlyHint: false } : { readOnlyHint: true };
      expect(tool.annotations, tool.name).toMatchObject({ ...expected, openWorldHint: true });
    }
  });

  it("exposes nextCursor on every generated list tool's description (PRD R1.4)", () => {
    const generated = APPLE_TOOL_DEFINITIONS.filter(
      (tool) => tool.name.startsWith("list_") && !existingNames.includes(tool.name)
    );
    expect(generated.length).toBeGreaterThan(0);
    for (const tool of generated) {
      expect(tool.inputSchema.properties).toHaveProperty("cursor");
      expect(tool.description).toContain("nextCursor");
    }
  });
});

describe("write coverage (PRD Steps 2-4, T6)", () => {
  it("every write table row produces its create/update/delete tool", () => {
    const missing: string[] = [];
    for (const row of WRITE_RESOURCE_TABLES) {
      for (const name of [row.createName, row.updateName, row.deleteName]) {
        if (name && !toolNames.has(name)) missing.push(`${row.resource}: ${name}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("generates 153 create, 113 update and 102 delete tools", () => {
    const writes = APPLE_TOOL_DEFINITIONS.filter((tool) => tool.kind === "write");
    const count = (prefix: string) =>
      writes.filter((tool) => tool.name.startsWith(prefix)).length;
    expect({
      create: WRITE_RESOURCE_TABLES.filter((row) => row.createName).length,
      update: WRITE_RESOURCE_TABLES.filter((row) => row.updateName).length,
      delete: WRITE_RESOURCE_TABLES.filter((row) => row.deleteName).length
    }).toEqual({ create: 153, update: 113, delete: 102 });
    expect(count("delete_")).toBe(102);
  });

  it("covers every DELETE path in the pinned spec", () => {
    expect(APPLE_DELETE_PATHS).toHaveLength(139);
    expect(new Set(APPLE_DELETE_PATHS).size).toBe(APPLE_DELETE_PATHS.length);
  });

  it("write tool names never collide with read tool names", () => {
    expect(toolNames.size).toBe(APPLE_TOOL_DEFINITIONS.length);
  });
});

describe("access metadata (PRD P6)", () => {
  it("every tool has a known module", () => {
    const bad = APPLE_TOOL_DEFINITIONS.filter(
      (tool) => !(MODULE_IDS as readonly string[]).includes(tool.module ?? "")
    ).map((tool) => `${tool.name}: ${tool.module}`);
    expect(bad).toEqual([]);
  });

  it("every tool except apple_api_write_request has an action matching its kind", () => {
    const bad: string[] = [];
    for (const tool of APPLE_TOOL_DEFINITIONS) {
      if (tool.name === "apple_api_write_request") {
        if (tool.action !== undefined) bad.push(`${tool.name}: ${tool.action}`);
        continue;
      }
      const ok =
        tool.action !== undefined &&
        (TOOL_ACTIONS as readonly string[]).includes(tool.action) &&
        (tool.kind === "write") === (tool.action !== "read");
      if (!ok) bad.push(`${tool.name}: ${tool.kind}/${tool.action}`);
    }
    expect(bad).toEqual([]);
  });
});

