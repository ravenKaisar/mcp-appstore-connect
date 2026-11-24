#!/usr/bin/env node
// Generates the committed read tables (list_* / get_*) from Apple's App Store Connect OpenAPI spec.
//
// Usage: node scripts/generate-read-tables.mjs <openapi.json> <modules.json>
//
// - <openapi.json>: Apple's App Store Connect OpenAPI spec (pinned version, see SPEC_VERSION).
// - <modules.json>: { "<module-id>": ["resourceType", ...] } parsed from docs/PRD.md appendices.
//
// Outputs (committed, see PRD AD3/AD5):
// - src/apple/spec/openapi-4.6.1-paths.json   trimmed GET path extract
// - src/apple/tools/resources/tables/<module>.ts   per-module read tables
// - src/apple/tools/resources/tables/index.ts      aggregated table list
//
// Uses Node built-ins only (PRD AD6).

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SPEC_VERSION = "4.6.1";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [specPath, modulesPath] = process.argv.slice(2);
if (!specPath || !modulesPath) {
  console.error("Usage: node scripts/generate-read-tables.mjs <openapi.json> <modules.json>");
  process.exit(1);
}

const spec = JSON.parse(readFileSync(specPath, "utf8"));
const rawModules = JSON.parse(readFileSync(modulesPath, "utf8"));
const schemas = spec.components.schemas;

// Appendix B subsections ("?:### ...") are all the read-only module.
const moduleOf = new Map();
for (const [key, types] of Object.entries(rawModules)) {
  const moduleId = key.startsWith("?:") ? "read-only" : key;
  for (const type of types) {
    if (!moduleOf.has(type)) moduleOf.set(type, moduleId);
  }
}

const refName = (ref) => ref?.split("/").pop();

function responseInfo(get) {
  const schema = get.responses?.["200"]?.content?.["application/json"]?.schema;
  const name = refName(schema?.$ref);
  const data = name ? schemas[name]?.properties?.data : undefined;
  if (!data) return undefined;
  const itemRef = data.type === "array" ? data.items?.$ref : data.$ref;
  const itemName = refName(itemRef);
  const typeEnum = itemName ? schemas[itemName]?.properties?.type?.enum : undefined;
  if (!typeEnum?.[0]) return undefined;
  return { kind: data.type === "array" ? "list" : "single", type: typeEnum[0], schemaName: itemName };
}

function resolveParam(param) {
  return param.$ref ? spec.components.parameters?.[refName(param.$ref)] : param;
}

function queryInfo(get) {
  const info = { filters: [], sort: [], include: [], fields: [] };
  for (const raw of get.parameters ?? []) {
    const param = resolveParam(raw);
    if (!param || param.in !== "query") continue;
    const name = param.name;
    const enumValues = param.schema?.items?.enum ?? param.schema?.enum ?? [];
    let match;
    if ((match = /^filter\[(.+)\]$/.exec(name))) info.filters.push(match[1]);
    else if (name === "sort") info.sort.push(...enumValues);
    else if (name === "include") info.include.push(...enumValues);
    else if ((match = /^fields\[(.+)\]$/.exec(name))) info.fields.push(match[1]);
  }
  return info;
}

const getPaths = {};
const byType = new Map();
const entry = (type) => {
  if (!byType.has(type)) byType.set(type, { type, schema: undefined, relatedSchemaName: undefined, get: undefined, list: undefined, parents: [] });
  return byType.get(type);
};

for (const path of Object.keys(spec.paths).sort()) {
  const get = spec.paths[path].get;
  if (!get) continue;
  const segments = path.split("/").filter(Boolean); // [v1, type, {id}, rel]
  const info = responseInfo(get);
  const isLinkage = path.includes("/relationships/");
  getPaths[path] = info && !isLinkage ? { type: info.type, kind: info.kind } : { kind: "other" };
  if (!info || isLinkage) continue;

  const [version, first, second, third] = segments;
  // Prefer non-deprecated operations, then the newest API version (v2 over v1).
  const rank = (get.deprecated ? 0 : 100) + Number(version.slice(1));
  const better = (current) => !current || rank > current.rank;
  if (segments.length === 2 && info.kind === "list" && first === info.type) {
    const e = entry(info.type);
    if (better(e.list)) e.list = { rank, path, ...queryInfo(get) };
    if (better(e.schema)) e.schema = { rank, name: info.schemaName };
  } else if (segments.length === 3 && second === "{id}" && info.kind === "single" && first === info.type) {
    const e = entry(info.type);
    if (better(e.get)) e.get = { rank, path, include: queryInfo(get).include };
    if (better(e.schema)) e.schema = { rank, name: info.schemaName };
  } else if (segments.length === 4 && second === "{id}" && info.kind === "list") {
    const e = entry(info.type);
    e.relatedSchemaName ??= info.schemaName;
    const existing = e.parents.find((parent) => parent.parentType === first && parent.relationship === third);
    const parent = { rank, parentType: first, relationship: third, path, ...queryInfo(get) };
    if (!existing) e.parents.push(parent);
    else if (better(existing)) e.parents[e.parents.indexOf(existing)] = parent;
  }
}

const toSnake = (value) => value
  .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
  .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
  .toLowerCase();

function singularName(e) {
  // Schema names are the singular resource name (AppStoreVersionLocalization, InAppPurchaseV2).
  const base = (e.schema?.name ?? e.relatedSchemaName ?? e.type.replace(/s$/, "")).replace(/V[0-9]+$/, "");
  return toSnake(base.charAt(0).toLowerCase() + base.slice(1));
}

const tables = new Map();
for (const e of [...byType.values()].sort((a, b) => a.type.localeCompare(b.type))) {
  if (!e.get && !e.list && e.parents.length === 0) continue;
  // Drop deprecated parent collections when a supported one exists.
  if (e.parents.some((parent) => parent.rank >= 100)) e.parents = e.parents.filter((parent) => parent.rank >= 100);
  const strip = ({ rank: _rank, ...rest }) => rest;
  const parentKeyCounts = new Map();
  for (const parent of e.parents) parentKeyCounts.set(parent.parentType, (parentKeyCounts.get(parent.parentType) ?? 0) + 1);
  const parents = e.parents.map((parent) => ({
    key: parentKeyCounts.get(parent.parentType) > 1 ? `${parent.parentType}.${parent.relationship}` : parent.parentType,
    path: parent.path,
    filters: parent.filters,
    sort: parent.sort,
    include: parent.include
  }));
  const moduleId = moduleOf.get(e.type) ?? "other";
  const row = {
    resource: e.type,
    module: moduleId,
    listName: `list_${toSnake(e.type)}`,
    getName: `get_${singularName(e)}`,
    ...(e.get ? { get: strip(e.get) } : {}),
    ...(e.list ? { list: strip(e.list) } : {}),
    ...(parents.length ? { parents } : {})
  };
  if (!tables.has(moduleId)) tables.set(moduleId, []);
  tables.get(moduleId).push(row);
}

// --- write outputs -------------------------------------------------------
const specDir = join(root, "src/apple/spec");
const tablesDir = join(root, "src/apple/tools/resources/tables");
mkdirSync(specDir, { recursive: true });
rmSync(tablesDir, { recursive: true, force: true });
mkdirSync(tablesDir, { recursive: true });

writeFileSync(
  join(specDir, `openapi-${SPEC_VERSION}-paths.json`),
  `${JSON.stringify({ specVersion: spec.info?.version ?? SPEC_VERSION, get: getPaths }, null, 1)}\n`
);

const header = `// GENERATED by scripts/generate-read-tables.mjs from App Store Connect OpenAPI ${SPEC_VERSION}. Do not edit by hand.\n`;

// Runtime copy of the pinned GET path list for the apple_api_request fallback (PRD T8).
writeFileSync(
  join(root, "src/apple/tools/resources/getPaths.ts"),
  `${header}export const SPEC_VERSION = ${JSON.stringify(SPEC_VERSION)};\n\nexport const APPLE_GET_PATHS: readonly string[] = ${JSON.stringify(Object.keys(getPaths), null, 2)};\n`
);
const camel = (moduleId) => moduleId.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
const moduleIds = [...tables.keys()].sort();
for (const moduleId of moduleIds) {
  writeFileSync(
    join(tablesDir, `${moduleId}.ts`),
    `${header}import type { ReadResourceTable } from "../factory.js";\n\nexport const ${camel(moduleId)}ReadTables: ReadResourceTable[] = ${JSON.stringify(tables.get(moduleId), null, 2)};\n`
  );
}
writeFileSync(
  join(tablesDir, "index.ts"),
  `${header}import type { ReadResourceTable } from "../factory.js";\n${moduleIds
    .map((id) => `import { ${camel(id)}ReadTables } from "./${id}.js";`)
    .join("\n")}\n\nexport const READ_RESOURCE_TABLES: ReadResourceTable[] = [\n${moduleIds
    .map((id) => `  ...${camel(id)}ReadTables`)
    .join(",\n")}\n];\n`
);

const counts = moduleIds.map((id) => `${id}=${tables.get(id).length}`).join(" ");
const total = moduleIds.reduce((sum, id) => sum + tables.get(id).length, 0);
console.log(`resources=${total} getPaths=${Object.keys(getPaths).length}\n${counts}`);
