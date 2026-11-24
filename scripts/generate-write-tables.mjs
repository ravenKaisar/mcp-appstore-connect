#!/usr/bin/env node
// Generates the committed write tables (create_* / update_* / delete_*) from Apple's App Store Connect OpenAPI spec.
//
// Usage: node scripts/generate-write-tables.mjs <openapi.json> <modules.json>
//
// - <openapi.json>: Apple's App Store Connect OpenAPI spec (pinned version, see SPEC_VERSION).
// - <modules.json>: { "<module-id>": ["resourceType", ...] } parsed from docs/PRD.md appendices.
//
// Outputs (committed):
// - src/apple/tools/resources/writeTables.ts   create/update/delete table per resource type
// - src/apple/tools/resources/writePaths.ts    POST/PATCH/DELETE path lists for the write fallback
//
// Only `*CreateRequest` POSTs and `*UpdateRequest` PATCHes and DELETEs on `/{type}/{id}` are covered.
// Relationship linkage endpoints (`/relationships/...`) are out of scope here (PRD R3.3).
// Uses Node built-ins only (PRD AD6).

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const SPEC_VERSION = "4.6.1";
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const [specPath, modulesPath] = process.argv.slice(2);
if (!specPath || !modulesPath) {
  console.error("Usage: node scripts/generate-write-tables.mjs <openapi.json> <modules.json>");
  process.exit(1);
}

const spec = JSON.parse(readFileSync(specPath, "utf8"));
const rawModules = JSON.parse(readFileSync(modulesPath, "utf8"));
const schemas = spec.components.schemas;

const moduleOf = new Map();
for (const [key, types] of Object.entries(rawModules)) {
  const moduleId = key.startsWith("?:") ? "read-only" : key;
  for (const type of types) {
    if (!moduleOf.has(type)) moduleOf.set(type, moduleId);
  }
}

const refName = (ref) => ref?.split("/").pop();
const toSnake = (value) => value
  .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
  .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
  .toLowerCase();

// Action-style creates are named as verbs (PRD R2.6).
const VERB_NAMES = {
  appStoreVersionReleaseRequests: "release_app_store_version",
  ciBuildRuns: "start_ci_build_run",
  webhookPings: "ping_webhook"
};

function describeValue(value) {
  if (value.$ref) {
    const target = schemas[refName(value.$ref)] ?? {};
    if (target.enum) return { type: "string", enum: target.enum };
    if (target.type === "array") return { type: "array", items: describeValue(target.items ?? {}) };
    return { type: target.type === "string" ? "string" : "object" };
  }
  const type = ["string", "integer", "number", "boolean", "array"].includes(value.type) ? value.type : "object";
  const out = { type };
  if (value.enum) out.enum = value.enum;
  if (value.format) out.format = value.format;
  if (type === "array") out.items = describeValue(value.items ?? {});
  return out;
}

function requestInfo(op) {
  const name = refName(op.requestBody?.content?.["application/json"]?.schema?.$ref);
  const data = name ? schemas[name]?.properties?.data : undefined;
  const type = data?.properties?.type?.enum?.[0];
  if (!type) return undefined;
  const attributesSchema = data.properties.attributes ?? {};
  const attributes = {};
  for (const [attr, value] of Object.entries(attributesSchema.properties ?? {})) {
    attributes[attr] = { ...describeValue(value), ...(value.nullable ? { nullable: true } : {}) };
  }
  const relationshipsSchema = data.properties.relationships ?? {};
  const requiredRels = new Set(relationshipsSchema.required ?? []);
  const relationships = {};
  for (const [rel, value] of Object.entries(relationshipsSchema.properties ?? {})) {
    const linkage = value.properties?.data;
    const many = linkage?.type === "array";
    const relType = (many ? linkage.items : linkage)?.properties?.type?.enum?.[0];
    if (!relType) continue;
    relationships[rel] = { type: relType, many, required: requiredRels.has(rel) };
  }
  return {
    schemaName: name,
    type,
    attributes,
    requiredAttributes: attributesSchema.required ?? [],
    relationships
  };
}

const byType = new Map();
const entry = (type) => {
  if (!byType.has(type)) byType.set(type, { resource: type });
  return byType.get(type);
};
const postPaths = [];
const patchPaths = [];
const deletePaths = [];

for (const path of Object.keys(spec.paths).sort()) {
  const ops = spec.paths[path];
  if (ops.post) postPaths.push(path);
  if (ops.patch) patchPaths.push(path);
  if (ops.delete) deletePaths.push(path);
  if (path.includes("/relationships/")) continue;
  const segments = path.split("/").filter(Boolean);
  const version = segments[0];
  if (ops.delete && segments.length === 3 && segments[2] === "{id}") {
    // Instance DELETE: the path segment is the JSON:API type. Prefer non-deprecated, then the newest version.
    const rank = (ops.delete.deprecated ? 0 : 100) + Number(version.slice(1));
    const e = entry(segments[1]);
    if (!e.delete || e.delete.rank < rank) e.delete = { rank, path };
  }
  for (const [method, op] of [["post", ops.post], ["patch", ops.patch]]) {
    if (!op) continue;
    const info = requestInfo(op);
    if (!info) continue;
    const isCreate = method === "post" && info.schemaName.endsWith("CreateRequest") && segments.length === 2;
    const isUpdate = method === "patch" && info.schemaName.endsWith("UpdateRequest") && segments.length === 3 && segments[2] === "{id}";
    if (!isCreate && !isUpdate) continue;
    const rank = (op.deprecated ? 0 : 100) + Number(version.slice(1));
    const e = entry(info.type);
    const key = isCreate ? "create" : "update";
    if (e[key] && e[key].rank >= rank) continue;
    e[key] = { rank, path, ...info };
  }
}

function singularName(schemaName) {
  const base = schemaName.replace(/(Create|Update)Request$/, "").replace(/V[0-9]+$/, "");
  return toSnake(base.charAt(0).toLowerCase() + base.slice(1));
}

const rows = [];
const names = new Map();
const claim = (name, owner) => {
  if (name.length > 64) throw new Error(`Tool name too long: ${name}`);
  if (names.has(name)) throw new Error(`Duplicate tool name ${name} (${names.get(name)} vs ${owner})`);
  names.set(name, owner);
};
for (const e of [...byType.values()].sort((a, b) => a.resource.localeCompare(b.resource))) {
  const strip = (op) => {
    if (!op) return undefined;
    const { rank: _rank, schemaName: _schemaName, type: _type, ...rest } = op;
    if (!rest.requiredAttributes.length) delete rest.requiredAttributes;
    if (!Object.keys(rest.relationships).length) delete rest.relationships;
    return rest;
  };
  const row = { resource: e.resource, module: moduleOf.get(e.resource) ?? "other" };
  if (e.create) {
    row.createName = VERB_NAMES[e.resource] ?? `create_${singularName(e.create.schemaName)}`;
    claim(row.createName, e.resource);
    row.create = strip(e.create);
  }
  if (e.update) {
    row.updateName = `update_${singularName(e.update.schemaName)}`;
    claim(row.updateName, e.resource);
    const update = strip(e.update);
    delete update.requiredAttributes; // partial update: every attribute is optional (PRD R3.2)
    row.update = update;
  }
  if (e.delete) {
    const base = row.updateName?.replace(/^update_/, "")
      ?? (row.createName?.startsWith("create_") ? row.createName.replace(/^create_/, "") : undefined)
      ?? toSnake(singularize(e.resource));
    row.deleteName = `delete_${base}`;
    claim(row.deleteName, e.resource);
    row.delete = { path: e.delete.path };
  }
  rows.push(row);
}

function singularize(word) {
  if (/ies$/.test(word)) return word.replace(/ies$/, "y");
  if (/(ss|x|ch|sh)es$/.test(word)) return word.replace(/es$/, "");
  return word.replace(/s$/, "");
}

const header = `// GENERATED by scripts/generate-write-tables.mjs from App Store Connect OpenAPI ${SPEC_VERSION}. Do not edit by hand.\n`;
writeFileSync(
  join(root, "src/apple/tools/resources/writeTables.ts"),
  `${header}import type { WriteResourceTable } from "./writeFactory.js";\n\nexport const WRITE_RESOURCE_TABLES: WriteResourceTable[] = ${JSON.stringify(rows, null, 2)};\n`
);
writeFileSync(
  join(root, "src/apple/tools/resources/writePaths.ts"),
  `${header}export const APPLE_POST_PATHS: readonly string[] = ${JSON.stringify(postPaths, null, 2)};\n\nexport const APPLE_PATCH_PATHS: readonly string[] = ${JSON.stringify(patchPaths, null, 2)};\n\nexport const APPLE_DELETE_PATHS: readonly string[] = ${JSON.stringify(deletePaths, null, 2)};\n`
);

const creates = rows.filter((row) => row.create).length;
const updates = rows.filter((row) => row.update).length;
const deletes = rows.filter((row) => row.delete).length;
console.log(`resources=${rows.length} create=${creates} update=${updates} delete=${deletes} postPaths=${postPaths.length} patchPaths=${patchPaths.length} deletePaths=${deletePaths.length}`);
