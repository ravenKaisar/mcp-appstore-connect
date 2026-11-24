import { z, type ZodTypeAny } from "zod";
import type { AppleJsonApiResponse } from "../../client.js";
import {
  APPLE_API_ORIGIN,
  CREATE_ANNOTATIONS,
  DELETE_ANNOTATIONS,
  UPDATE_ANNOTATIONS,
  toClientPath,
  type AppleToolDefinition
} from "../types.js";
import { fillId, toItem } from "./factory.js";

/** One attribute of a *CreateRequest / *UpdateRequest, as extracted from the OpenAPI spec. */
export type WriteValueDescriptor = {
  type: "string" | "integer" | "number" | "boolean" | "object" | "array";
  enum?: string[];
  format?: string;
  items?: WriteValueDescriptor;
  nullable?: boolean;
};

export type WriteRelationshipDescriptor = {
  /** JSON:API type of the related resource, e.g. "appStoreVersions". */
  type: string;
  /** true = to-many (array of linkages), false = to-one. */
  many: boolean;
  required: boolean;
};

export type WriteOperationTable = {
  /** Versioned spec path, e.g. "/v1/appStoreVersionLocalizations" or ".../{id}". */
  path: string;
  attributes: Record<string, WriteValueDescriptor>;
  requiredAttributes?: string[];
  relationships?: Record<string, WriteRelationshipDescriptor>;
};

export type WriteResourceTable = {
  /** JSON:API resource type, e.g. "appStoreVersionLocalizations". */
  resource: string;
  /** PRD module id, e.g. "app-metadata". */
  module: string;
  createName?: string;
  create?: WriteOperationTable;
  updateName?: string;
  update?: WriteOperationTable;
  deleteName?: string;
  /** DELETE /{type}/{id}; Apple's instance deletes take no request body. */
  delete?: WriteDeleteTable;
};

export type WriteDeleteTable = {
  /** Versioned spec path, e.g. "/v1/appStoreVersionLocalizations/{id}". */
  path: string;
};

export type WriteToolDefinition = AppleToolDefinition & {
  kind: "write";
  resource: string;
  module: string;
  operation: "create" | "update" | "delete";
};

type JsonSchemaProperty = Record<string, unknown>;

type FieldPlan = {
  /** Flat input key the agent passes, e.g. "locale" or "appStoreVersionId". */
  key: string;
  source: "attribute" | "relationship";
  /** Attribute or relationship name in the JSON:API body. */
  name: string;
  relationship?: WriteRelationshipDescriptor;
  required: boolean;
  zod: ZodTypeAny;
  json: JsonSchemaProperty;
};

const RESERVED_KEYS = new Set(["id", "dryRun"]);

export function createWriteTools(table: WriteResourceTable): WriteToolDefinition[] {
  const tools: WriteToolDefinition[] = [];
  if (table.create && table.createName) {
    tools.push(createCreateTool(table, table.createName, table.create));
  }
  if (table.update && table.updateName) {
    tools.push(createUpdateTool(table, table.updateName, table.update));
  }
  if (table.delete && table.deleteName) {
    tools.push(createDeleteTool(table, table.deleteName, table.delete));
  }
  return tools;
}

/**
 * Resource types whose deletion cannot be undone in practice and breaks things that depend on them
 * (signing, team access, released versions). Their delete tools carry a warning (PRD R4.5).
 */
const IRREVERSIBLE_DELETE_WARNINGS: Record<string, string> = {
  certificates:
    "WARNING: irreversible. Revoking a certificate invalidates every provisioning profile and signed build that uses it.",
  profiles: "WARNING: irreversible. Apps signed with this provisioning profile can no longer be installed or updated with it.",
  users: "WARNING: irreversible. The user immediately loses all access to this App Store Connect team.",
  bundleIds:
    "WARNING: irreversible. Removing a bundle ID also invalidates its capabilities and the provisioning profiles that use it.",
  appStoreVersions: "WARNING: irreversible. The App Store version and its metadata are removed."
};

const deleteInputSchema = z
  .object({
    id: z.string().trim().min(1),
    confirm: z.boolean().optional(),
    dryRun: z.boolean().optional()
  })
  .strict();

/** DELETE /{type}/{id}: refuses unless confirm: true, so nothing is deleted by accident (PRD R4.1–R4.5). */
export function createDeleteTool(
  table: WriteResourceTable,
  name: string,
  op: WriteDeleteTable
): WriteToolDefinition {
  const warning = IRREVERSIBLE_DELETE_WARNINGS[table.resource];
  return {
    name,
    kind: "write",
    resource: table.resource,
    module: table.module,
    operation: "delete",
    description:
      `Delete: DELETE ${op.path} permanently removes an App Store Connect ${table.resource} resource. ` +
      (warning ? `${warning} ` : "") +
      "Requires confirm: true; without it nothing is sent. Set dryRun: true to preview the request.",
    annotations: { title: `Delete ${table.resource}`, ...DELETE_ANNOTATIONS },
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: `Id of the ${table.resource} resource to delete.` },
        confirm: {
          type: "boolean",
          description: "Must be true to actually delete. Omit or false to only get an explanation."
        },
        dryRun: { type: "boolean", description: "Return the request that would be sent without sending it." }
      },
      required: ["id"],
      additionalProperties: false
    },
    execute: async (client, args) => {
      const input = deleteInputSchema.parse(args ?? {});
      const path = fillId(op.path, input.id);
      if (input.dryRun === true) {
        return dryRunResult("DELETE", path);
      }
      if (input.confirm !== true) {
        throw new Error(
          `${name} would permanently delete ${table.resource} "${input.id}" (DELETE ${path}). ` +
            (warning ? `${warning} ` : "") +
            "Nothing was sent. Call again with confirm: true to delete it."
        );
      }
      await client.delete(toClientPath(path));
      return { ok: true, deleted: { type: table.resource, id: input.id } };
    }
  };
}

/** POST /{type}: builds {data:{type, attributes, relationships}} from flat, typed input (PRD R2.2, R2.3). */
export function createCreateTool(
  table: WriteResourceTable,
  name: string,
  op: WriteOperationTable
): WriteToolDefinition {
  const fields = planFields(table, name, op, "create");
  const schema = buildZodSchema(fields, false);
  const isAction = !name.startsWith("create_");
  return {
    name,
    kind: "write",
    resource: table.resource,
    module: table.module,
    operation: "create",
    description:
      `${isAction ? "Action" : "Create"}: POST ${op.path} creates a new App Store Connect ${table.resource} resource. ` +
      "Pass attributes and relationship ids as flat fields; the JSON:API body is built for you. " +
      "Set dryRun: true to preview the exact request without sending it.",
    annotations: { title: `${isAction ? toTitle(name) : `Create ${table.resource}`}`, ...CREATE_ANNOTATIONS },
    inputSchema: buildJsonSchema(fields, false),
    execute: async (client, args) => {
      const input = schema.parse(args ?? {}) as Record<string, unknown>;
      const body = buildBody(table.resource, fields, input);
      const path = op.path;
      if (input.dryRun === true) {
        return dryRunResult("POST", path, body);
      }
      return toWriteResult(await client.post(toClientPath(path), body));
    }
  };
}

/** PATCH /{type}/{id}: partial update, only the fields provided are sent (PRD R3.1, R3.2). */
export function createUpdateTool(
  table: WriteResourceTable,
  name: string,
  op: WriteOperationTable
): WriteToolDefinition {
  const fields = planFields(table, name, op, "update");
  const schema = buildZodSchema(fields, true);
  return {
    name,
    kind: "write",
    resource: table.resource,
    module: table.module,
    operation: "update",
    description:
      `Update: PATCH ${op.path} changes an existing App Store Connect ${table.resource} resource. ` +
      "Only the fields you pass are sent (partial update); omitted fields keep their current value. " +
      "Set dryRun: true to preview the exact request without sending it.",
    annotations: { title: `Update ${table.resource}`, ...UPDATE_ANNOTATIONS },
    inputSchema: buildJsonSchema(fields, true, table.resource),
    execute: async (client, args) => {
      const input = schema.parse(args ?? {}) as Record<string, unknown>;
      const id = input.id as string;
      const body = buildBody(table.resource, fields, input, id);
      const data = body.data as Record<string, unknown>;
      if (!data.attributes && !data.relationships) {
        const allowed = fields.map((field) => field.key).join(", ");
        throw new Error(`${name} needs at least one field to change besides id. Allowed fields: ${allowed}.`);
      }
      const path = fillId(op.path, id);
      if (input.dryRun === true) {
        return dryRunResult("PATCH", path, body);
      }
      return toWriteResult(await client.patch(toClientPath(path), body));
    }
  };
}

function planFields(
  table: WriteResourceTable,
  toolName: string,
  op: WriteOperationTable,
  mode: "create" | "update"
): FieldPlan[] {
  const required = new Set(mode === "create" ? op.requiredAttributes ?? [] : []);
  const fields: FieldPlan[] = [];
  for (const [attr, descriptor] of Object.entries(op.attributes)) {
    fields.push({
      key: attr,
      source: "attribute",
      name: attr,
      required: required.has(attr),
      zod: toZod(descriptor),
      json: toJsonSchema(descriptor)
    });
  }
  for (const [rel, descriptor] of Object.entries(op.relationships ?? {})) {
    const isRequired = mode === "create" && descriptor.required;
    const idSchema = z.string().trim().min(1);
    fields.push({
      key: descriptor.many ? `${rel}Ids` : `${rel}Id`,
      source: "relationship",
      name: rel,
      relationship: descriptor,
      required: isRequired,
      zod: descriptor.many ? z.array(idSchema) : idSchema,
      json: descriptor.many
        ? { type: "array", items: { type: "string" }, description: `Ids of related ${descriptor.type} (relationship ${rel}).` }
        : { type: "string", description: `Id of the related ${descriptor.type} (relationship ${rel}).` }
    });
  }
  const seen = new Set<string>();
  for (const field of fields) {
    if (RESERVED_KEYS.has(field.key) || seen.has(field.key)) {
      throw new Error(`Write tool ${toolName} (${table.resource}) has a conflicting input field: ${field.key}`);
    }
    seen.add(field.key);
  }
  return fields;
}

function buildZodSchema(fields: FieldPlan[], isUpdate: boolean) {
  const shape: Record<string, ZodTypeAny> = {
    dryRun: z.boolean().optional()
  };
  if (isUpdate) {
    shape.id = z.string().trim().min(1);
  }
  for (const field of fields) {
    shape[field.key] = field.required ? field.zod : field.zod.optional();
  }
  return z.object(shape).strict();
}

function buildJsonSchema(fields: FieldPlan[], isUpdate: boolean, resource?: string) {
  const properties: Record<string, JsonSchemaProperty> = {};
  const required: string[] = [];
  if (isUpdate) {
    properties.id = { type: "string", description: `Id of the ${resource} resource to update.` };
    required.push("id");
  }
  for (const field of fields) {
    properties[field.key] = field.json;
    if (field.required) required.push(field.key);
  }
  properties.dryRun = {
    type: "boolean",
    description: "If true, return the request (method, url, body) that would be sent, without sending it."
  };
  return { type: "object" as const, properties, ...(required.length ? { required } : {}), additionalProperties: false };
}

function buildBody(
  resource: string,
  fields: FieldPlan[],
  input: Record<string, unknown>,
  id?: string
): Record<string, unknown> {
  const attributes: Record<string, unknown> = {};
  const relationships: Record<string, unknown> = {};
  for (const field of fields) {
    const value = input[field.key];
    if (value === undefined) continue;
    if (field.source === "attribute") {
      attributes[field.name] = value;
    } else {
      const type = field.relationship!.type;
      relationships[field.name] = {
        data: Array.isArray(value) ? value.map((relId) => ({ type, id: relId })) : { type, id: value }
      };
    }
  }
  return {
    data: {
      type: resource,
      ...(id !== undefined ? { id } : {}),
      ...(Object.keys(attributes).length ? { attributes } : {}),
      ...(Object.keys(relationships).length ? { relationships } : {})
    }
  };
}

function dryRunResult(method: "POST" | "PATCH" | "DELETE", versionedPath: string, body?: unknown) {
  return {
    dryRun: true,
    method,
    url: `${APPLE_API_ORIGIN}${versionedPath}`,
    ...(body !== undefined ? { body } : {})
  };
}

function toWriteResult(response: AppleJsonApiResponse) {
  if (response?.data && !Array.isArray(response.data)) {
    return { item: toItem(response.data) };
  }
  return { ok: true };
}

function toZod(descriptor: WriteValueDescriptor): ZodTypeAny {
  let schema: ZodTypeAny;
  switch (descriptor.type) {
    case "string":
      schema = descriptor.enum?.length
        ? z.enum(descriptor.enum as [string, ...string[]])
        : z.string();
      break;
    case "integer":
      schema = z.number().int();
      break;
    case "number":
      schema = z.number();
      break;
    case "boolean":
      schema = z.boolean();
      break;
    case "array":
      schema = z.array(toZod(descriptor.items ?? { type: "object" }));
      break;
    default:
      schema = z.record(z.unknown());
  }
  return descriptor.nullable ? schema.nullable() : schema;
}

function toJsonSchema(descriptor: WriteValueDescriptor): JsonSchemaProperty {
  const out: JsonSchemaProperty = { type: descriptor.type };
  if (descriptor.enum?.length) out.enum = descriptor.enum;
  if (descriptor.format) out.format = descriptor.format;
  if (descriptor.type === "array") out.items = toJsonSchema(descriptor.items ?? { type: "object" });
  if (descriptor.nullable) out.type = [descriptor.type, "null"];
  return out;
}

function toTitle(name: string): string {
  return name.split("_").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
}
