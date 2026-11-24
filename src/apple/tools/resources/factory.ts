import { z } from "zod";
import type { AppleJsonApiResponse, AppleResource, QueryParams } from "../../client.js";
import { APPLE_API_ORIGIN, READ_ONLY_ANNOTATIONS, toClientPath, type AppleToolDefinition } from "../types.js";

export type ReadQueryMeta = {
  filters: string[];
  sort: string[];
  include: string[];
  fields?: string[];
};

export type ReadResourceTable = {
  /** Apple JSON:API resource type, e.g. "appStoreVersionLocalizations". */
  resource: string;
  /** PRD module id, e.g. "app-metadata". */
  module: string;
  listName: string;
  getName: string;
  /** Instance GET path, e.g. "/v1/appStoreVersionLocalizations/{id}". */
  get?: { path: string; include: string[] };
  /** Top-level collection GET path, e.g. "/v1/apps". */
  list?: { path: string } & ReadQueryMeta;
  /** Parent-scoped collection paths, e.g. "/v1/appStoreVersions/{id}/appStoreVersionLocalizations". */
  parents?: Array<{ key: string; path: string } & ReadQueryMeta>;
};

export type ResourceToolDefinition = AppleToolDefinition & {
  resource: string;
  module: string;
  operation: "list" | "get";
};

const resourceIdSchema = z.string().trim().min(1);
const stringListSchema = z.union([
  z.string().trim().min(1),
  z.array(z.string().trim().min(1)).min(1)
]);
const queryValueSchema = z.union([
  z.string().trim().min(1),
  z.number(),
  z.boolean(),
  z.array(z.string().trim().min(1)).min(1)
]);

const listInputSchema = z.object({
  parentId: resourceIdSchema.optional(),
  parent: z.string().trim().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  filter: z.record(queryValueSchema).optional(),
  sort: stringListSchema.optional(),
  fields: z.record(stringListSchema).optional(),
  include: stringListSchema.optional(),
  cursor: z.string().trim().min(1).optional(),
  query: z.record(queryValueSchema).optional()
}).strict();

const getInputSchema = z.object({
  id: resourceIdSchema,
  include: stringListSchema.optional(),
  fields: z.record(stringListSchema).optional(),
  query: z.record(queryValueSchema).optional()
}).strict();

/** Builds the read tools (list_* and get_*) for one resource table row. */
export function createResourceTools(table: ReadResourceTable): ResourceToolDefinition[] {
  const tools: ResourceToolDefinition[] = [];
  if (table.list || table.parents?.length) {
    tools.push(createListTool(table));
  }
  if (table.get) {
    tools.push(createGetTool(table, table.get));
  }
  return tools;
}

function createListTool(table: ReadResourceTable): ResourceToolDefinition {
  const parents = table.parents ?? [];
  const parentKeys = parents.map((parent) => parent.key);
  const parentRequired = !table.list;
  const meta = mergeMeta([...(table.list ? [table.list] : []), ...parents]);

  const scope = [
    table.list ? `top-level ${table.list.path}` : undefined,
    parents.length
      ? `${parentRequired ? "requires" : "or scoped by"} parentId of ${parentKeys.join(" | ")}`
      : undefined
  ].filter(Boolean).join("; ");

  return {
    name: table.listName,
    resource: table.resource,
    module: table.module,
    operation: "list",
    description: `List App Store Connect ${table.resource} (read-only; ${scope}). Returns items and nextCursor; pass nextCursor back as cursor for the next page.`,
    annotations: { title: `List ${table.resource}`, ...READ_ONLY_ANNOTATIONS },
    inputSchema: {
      type: "object",
      properties: {
        ...(parents.length
          ? {
              parentId: {
                type: "string",
                description: `Id of the parent resource (${parentKeys.join(" | ")}).${parentRequired ? " Required." : " Optional; omit to list the top-level collection."}`
              },
              parent: {
                type: "string",
                enum: parentKeys,
                description: `Which parent collection to list from. Defaults to ${parentKeys[0]}.`
              }
            }
          : {}),
        limit: { type: "number", minimum: 1, maximum: 200, description: "Page size (Apple default when omitted)." },
        filter: {
          type: "object",
          description: `Converted to filter[name]=value.${meta.filters.length ? ` Supported: ${meta.filters.join(", ")}.` : ""}`
        },
        sort: {
          type: "string",
          description: `Comma-separated sort expressions.${meta.sort.length ? ` Supported: ${meta.sort.join(", ")}.` : ""}`
        },
        fields: { type: "object", description: "Converted to fields[resourceType]=value (sparse fieldsets)." },
        include: {
          type: "string",
          description: `Comma-separated related resources to include.${meta.include.length ? ` Supported: ${meta.include.join(", ")}.` : ""}`
        },
        cursor: { type: "string", description: "nextCursor value from a previous page." },
        query: { type: "object", description: "Additional raw Apple query parameters." }
      },
      ...(parentRequired ? { required: ["parentId"] } : {})
    },
    execute: async (client, args) => {
      const input = listInputSchema.parse(args ?? {});
      const nextPageUrl = input.cursor ? cursorUrl(input.cursor) : undefined;
      if (nextPageUrl) {
        return toListResult(await client.get(nextPageUrl));
      }

      const path = resolveListPath(table, input.parentId, input.parent);
      const query = buildQuery(input);
      if (input.cursor) {
        query.cursor = input.cursor;
      }
      return toListResult(await client.get(path, query));
    }
  };
}

function createGetTool(table: ReadResourceTable, get: NonNullable<ReadResourceTable["get"]>): ResourceToolDefinition {
  return {
    name: table.getName,
    resource: table.resource,
    module: table.module,
    operation: "get",
    description: `Get one App Store Connect ${table.resource} resource by id (read-only; ${get.path}).`,
    annotations: { title: `Get ${table.resource}`, ...READ_ONLY_ANNOTATIONS },
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: `Apple ${table.resource} resource id.` },
        include: {
          type: "string",
          description: `Comma-separated related resources to include.${get.include.length ? ` Supported: ${get.include.join(", ")}.` : ""}`
        },
        fields: { type: "object", description: "Converted to fields[resourceType]=value (sparse fieldsets)." },
        query: { type: "object", description: "Additional raw Apple query parameters." }
      },
      required: ["id"]
    },
    execute: async (client, args) => {
      const input = getInputSchema.parse(args ?? {});
      const path = toClientPath(fillId(get.path, input.id));
      let response: AppleJsonApiResponse;
      try {
        response = await client.get(path, buildQuery(input));
      } catch (error) {
        if (error instanceof Error && error.message.includes("App Store Connect API error (404)")) {
          throw new Error(`${table.resource} '${input.id}' was not found (404). Check the id with ${table.listName}. ${error.message}`);
        }
        throw error;
      }
      if (!response.data || Array.isArray(response.data)) {
        throw new Error("Apple API returned an unexpected response shape.");
      }
      return {
        item: toItem(response.data),
        ...(response.included?.length ? { included: response.included.map(toItem) } : {})
      };
    }
  };
}

function resolveListPath(table: ReadResourceTable, parentId: string | undefined, parentKey: string | undefined): string {
  const parents = table.parents ?? [];
  if (parentKey && !parentId) {
    throw new Error(`parentId is required when parent is set for ${table.listName}.`);
  }
  if (!parentId) {
    if (!table.list) {
      throw new Error(`parentId is required for ${table.listName} (id of ${parents.map((parent) => parent.key).join(" | ")}).`);
    }
    return toClientPath(table.list.path);
  }
  if (parents.length === 0) {
    throw new Error(`${table.listName} does not support parentId.`);
  }
  const parent = parentKey ? parents.find((candidate) => candidate.key === parentKey) : parents[0];
  if (!parent) {
    throw new Error(`Unknown parent '${parentKey}' for ${table.listName}. Use one of: ${parents.map((candidate) => candidate.key).join(", ")}.`);
  }
  return toClientPath(fillId(parent.path, parentId));
}

/** A cursor is either Apple's links.next URL (fetched as-is) or a raw cursor token. */
function cursorUrl(cursor: string): string | undefined {
  if (!/^https?:\/\//i.test(cursor)) {
    return undefined;
  }
  if (!cursor.startsWith(`${APPLE_API_ORIGIN}/`)) {
    throw new Error(`cursor must be a nextCursor returned by this server (${APPLE_API_ORIGIN}).`);
  }
  return cursor;
}

function buildQuery(input: {
  limit?: number;
  filter?: Record<string, z.infer<typeof queryValueSchema>>;
  sort?: z.infer<typeof stringListSchema>;
  fields?: Record<string, z.infer<typeof stringListSchema>>;
  include?: z.infer<typeof stringListSchema>;
  query?: Record<string, z.infer<typeof queryValueSchema>>;
}): QueryParams {
  const query: QueryParams = {};
  for (const [key, value] of Object.entries(input.query ?? {})) {
    query[key] = queryValue(value);
  }
  if (input.limit !== undefined) query.limit = input.limit;
  if (input.sort !== undefined) query.sort = queryValue(input.sort);
  if (input.include !== undefined) query.include = queryValue(input.include);
  for (const [key, value] of Object.entries(input.fields ?? {})) {
    query[`fields[${key}]`] = queryValue(value);
  }
  for (const [key, value] of Object.entries(input.filter ?? {})) {
    query[`filter[${key}]`] = queryValue(value);
  }
  return query;
}

function queryValue(value: z.infer<typeof queryValueSchema>): string | number | boolean {
  return Array.isArray(value) ? value.join(",") : value;
}

export function fillId(pathTemplate: string, id: string): string {
  return pathTemplate.replace("{id}", encodeURIComponent(id));
}

function toListResult(response: AppleJsonApiResponse) {
  const data = Array.isArray(response.data) ? response.data : [];
  const next = response.links?.next;
  return {
    items: data.map(toItem),
    nextCursor: typeof next === "string" && next ? next : null,
    ...(response.included?.length ? { included: response.included.map(toItem) } : {}),
    ...(response.meta ? { meta: response.meta } : {})
  };
}

/** Keeps id/type/attributes and only relationships that carry data (i.e. were included). */
export function toItem(resource: AppleResource): Record<string, unknown> {
  const relationships = Object.fromEntries(
    Object.entries(resource.relationships ?? {}).filter(([, value]) =>
      typeof value === "object" && value !== null && ("data" in value || "meta" in value)
    )
  );
  return {
    id: resource.id,
    type: resource.type,
    ...(resource.attributes ? { attributes: resource.attributes } : {}),
    ...(Object.keys(relationships).length ? { relationships } : {})
  };
}

function mergeMeta(metas: ReadQueryMeta[]): ReadQueryMeta {
  const unique = (values: string[]) => [...new Set(values)];
  return {
    filters: unique(metas.flatMap((meta) => meta.filters)),
    sort: unique(metas.flatMap((meta) => meta.sort)),
    include: unique(metas.flatMap((meta) => meta.include))
  };
}

