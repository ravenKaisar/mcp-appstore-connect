# PRD + Implementation Plan: Read, Create, Edit & Delete for App Store Connect MCP Server — V1

Status: **draft — spec + plan awaiting review**
Date: 2026-11-24
Source of truth for API surface: Apple App Store Connect OpenAPI spec **v4.6.1**

---

## 1. Objective

Today the MCP server exposes **158 read-only tools** (87 `list_*`, 69 `get_*`, 2 `download_*`). `AppleApiClient` only issues `GET`. An AI agent can *inspect* an App Store Connect account but cannot *change* anything.

**Goal:** every App Store Connect service supported by Apple's API gets full read, create, edit and delete through this MCP server, delivered in four steps:

| Step | Operation | HTTP | Tool prefix |
|---|---|---|---|
| **1** | **Read** — list collections + get a single object | `GET /v{n}/{type}` and `GET /v{n}/{type}/{id}` | `list_*`, `get_*` |
| **2** | **Create** | `POST /v{n}/{type}` | `create_*` |
| **3** | **Edit** | `PATCH /v{n}/{type}/{id}` | `update_*` |
| **4** | **Delete** | `DELETE /v{n}/{type}/{id}` | `delete_*` |

**Users:** developers and release managers driving App Store Connect through an AI agent (Claude Code, Claude Desktop, remote HTTP gateway clients).

**Example user stories**
- "Update the `What's New` text for version 2.4 in en-US and de-DE." → Step 3
- "Create a TestFlight group *QA-External* and add these 5 testers." → Steps 2 + 3
- "Reply to the latest 1-star review." → Step 2
- "Register this device UDID and regenerate the dev profile." → Steps 2 + 4
- "Delete the expired offer code." → Step 4

**Success:** for every resource in the Appendix, each operation Apple supports is reachable through an MCP tool, validated by schema, gated by write-permission, and covered by a test.

---

## 2. Scope — services and operation counts

Counts come from the Apple OpenAPI spec (resource endpoints only, relationship endpoints excluded). A "✓" in the Appendix means Apple supports the operation; this PRD commits to implementing every ✓.

| # | Module id | Service | Resources | Create | Edit | Delete |
|---|---|---|---|---|---|---|
| 1 | `app-metadata` | App metadata (apps, app info, versions, localizations, age rating, phased release, review details, encryption, EULA) | 13 | 10 | 11 | 7 |
| 2 | `media-assets` | Screenshots & previews | 4 | 4 | 2 | 4 |
| 3 | `review-submissions` | Review submissions | 2 | 2 | 2 | 1 |
| 4 | `pricing-availability` | Pricing & availability | 3 | 2 | 1 | 0 |
| 5 | `in-app-purchases` | In-app purchases | 8 | 7 | 4 | 4 |
| 6 | `subscriptions` | Subscriptions, offers, offer codes, win-back, promoted purchases | 18 | 17 | 14 | 11 |
| 7 | `testflight` | TestFlight (groups, testers, beta localizations, beta review) | 15 | 9 | 10 | 9 |
| 8 | `custom-product-pages` | Custom product pages | 3 | 3 | 3 | 2 |
| 9 | `experiments` | Product page experiments | 3 | 3 | 2 | 3 |
| 10 | `app-events` | In-app events | 4 | 4 | 4 | 4 |
| 11 | `app-clips` | App Clips | 6 | 5 | 5 | 3 |
| 12 | `customer-reviews` | Customer reviews & responses | 2 | 1 | 0 | 1 |
| 13 | `users-access` | Users, invitations, sandbox testers | 4 | 2 | 2 | 2 |
| 14 | `provisioning` | Bundle IDs, capabilities, certificates, devices, profiles, merchant IDs, pass type IDs | 7 | 7 | 6 | 6 |
| 15 | `xcode-cloud` | Xcode Cloud workflows & build runs | 3 | 2 | 1 | 2 |
| 16 | `analytics-reports` | Analytics report requests | 1 | 1 | 0 | 1 |
| 17 | `webhooks` | Webhooks & pings | 2 | 2 | 1 | 1 |
| 18 | `nominations` | Featuring nominations | 1 | 1 | 1 | 1 |
| 19 | `alt-distribution` | Alternative distribution (EU) | 4 | 3 | 0 | 2 |
| 20 | `game-center` | Game Center (achievements, leaderboards, sets, groups, …) | 39 | 36 | 26 | 26 |
| 21 | `other` | Marketplace, accessibility declarations, background assets, etc. | 34 | 32 | 18 | 12 |
| | | **Total** | **176** | **153** | **113** | **102** |
| 22 | `read-only` | Reference data, reports, diagnostics, Xcode Cloud/SCM read-outs (Appendix B) | 34 | — | — | — |
| | | **Grand total (all of Apple's App Store Connect API)** | **210** | **153** | **113** | **102** |

Full Apple coverage check (spec v4.6.1, 1,032 paths, 1,342 operations): see **Appendix C**. Every write endpoint in Apple's spec maps to a row in Appendix A.

> Note: Some resources are **create-only by design** (e.g. `appStoreVersionReleaseRequests`, `betaAppReviewSubmissions`, `ciBuildRuns`, `webhookPings`, `customerReviewResponses`): the "action" is a POST. Some have **no delete** at Apple (e.g. app price schedules). We follow Apple — we don't invent operations.

---

## 3. The four steps

### Step 1 — Read (list + object)

**Current state:** 158 tools exist, but coverage is uneven: many resources have a `list_*` but no `get_*` by id, or vice versa, and some services have no read at all (Game Center, merchant IDs, pass type IDs, accessibility declarations…).

**Requirements**
- R1.1 Every resource in the Appendix with Apple GET support has **both**:
  - `list_<resources>` — collection (top-level or parent-scoped), supports `limit`, `filter[...]`, `sort`, `fields[...]`, `include`, pagination cursor.
  - `get_<resource>` — single object by `id`, supports `include` / `fields[...]`.
- R1.2 All existing 158 tool names keep working (no renames, no breaking schema changes). Duplicates/aliases are kept.
- R1.3 Read tools are annotated `readOnlyHint: true`.
- R1.4 Paginated lists expose `nextCursor` (from `links.next`) so agents can fetch further pages.
- R1.5 The 325 related-resource reads (`GET /{type}/{id}/{related}`, e.g. `/apps/{id}/builds`) are reachable either as dedicated `list_*` tools or through the generic `apple_api_request` fallback (X8).
- R1.6 The 34 read-only resource types in **Appendix B** (territories, categories, price points, sales/finance reports, Xcode Cloud artifacts, etc.) get list/get tools too.

**Acceptance:** an automated coverage test asserts that every GET resource in the Appendix maps to ≥1 list and ≥1 get tool.

### Step 2 — Create

**Requirements**
- R2.1 `AppleApiClient.post(path, body)` sends a JSON:API body:
  ```json
  { "data": { "type": "<resourceType>", "attributes": { ... }, "relationships": { "<rel>": { "data": { "type": "...", "id": "..." } } } } }
  ```
- R2.2 One `create_<resource>` tool per ✓ in the Create column. Input schema exposes **flat, typed** attributes and relationship ids (e.g. `appStoreVersionId`, `locale`, `description`) — the tool builds the JSON:API envelope, the agent never writes it by hand.
- R2.3 Required attributes/relationships come from the OpenAPI `*CreateRequest` schema; enums are enforced by zod.
- R2.4 Returns the created object (`id`, `type`, `attributes`).
- R2.5 **Uploads** (screenshots, previews, IAP/subscription images, event screenshots/videos, review attachments) use Apple's 3-phase asset flow: create reservation → `PUT` to each `uploadOperations` URL → `PATCH` with `uploaded: true` + checksum. Exposed as one `upload_<asset>` tool accepting a local file path or base64.
- R2.6 Action-style creates (submit for review, release version, start Xcode Cloud build, ping webhook) are named as verbs: `submit_review_submission`, `release_app_store_version`, `start_ci_build_run`, `ping_webhook`.

### Step 3 — Edit

**Requirements**
- R3.1 `AppleApiClient.patch(path, body)`; body includes `data.id` and `data.type` as Apple requires. PATCH always targets `/{type}/{id}` (collection PATCH returns 405).
- R3.2 One `update_<resource>` tool per ✓ in the Edit column; all attributes optional; **only fields provided are sent** (partial update).
- R3.3 Relationship replacement (e.g. set primary category, add/remove beta testers to a group, set visible apps for a user) uses `/relationships/...` endpoints and is exposed as `add_*`, `remove_*`, `set_*` tools.
- R3.4 Optional `dryRun: true` returns the exact request (method, URL, body) without sending it.

### Step 4 — Delete

**Requirements**
- R4.1 `AppleApiClient.delete(path, body?)` — handles `204 No Content`.
- R4.2 One `delete_<resource>` tool per ✓ in the Delete column.
- R4.3 Every delete requires `confirm: true` in input; otherwise returns an error explaining what would be deleted.
- R4.4 Annotated `destructiveHint: true`, `idempotentHint: true`.
- R4.5 Irreversible-impact deletes (certificates, profiles, users, bundle IDs, apps' versions) are listed in the tool description with a warning.

---

## 4. Cross-cutting requirements

| ID | Requirement |
|---|---|
| X1 | **Write gating.** New per-account config `allowWrites` (default `false`) in `src/config/accounts.ts`. When false, create/edit/delete tools are **not registered** for that account (or return a clear error). Global env override `APPSTORE_MCP_READ_ONLY=true` forces read-only. |
| X2 | **MCP annotations** on every tool: `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint: true`. |
| X3 | **Errors:** Apple 409 (duplicate / state conflict), 422, 403 (role lacks permission), 405 are mapped to hints in `src/gateway/errorHints.ts` (e.g. "localization already exists — use update_* instead"). |
| X4 | **Redaction:** request bodies pass through `redact.ts` before logging; no secrets/private keys in output. |
| X5 | **Tool naming** stays consistent with `src/gateway/toolNames.ts` (account prefixing in gateway mode). Names ≤ 64 chars. |
| X6 | **Generation over hand-writing.** Tool definitions for read/write tools are produced from a declarative table (resource → path, version, attributes, relationships) like the existing `createAppRouteTools`. A script reads the OpenAPI spec and emits/validates the table so coverage cannot drift. |
| X7 | **Tool-count control.** ~600+ tools is too many for an agent context. Support `APPSTORE_MCP_MODULES=app-metadata,testflight,...` to register only selected modules; default = all read + modules listed in config. |
| X8 | **Generic fallback:** `apple_api_request` (method, path, body) validated against the OpenAPI path list, write-gated like everything else — covers anything not yet hand-tuned. |
| X9 | **Rate limits:** respect Apple's `X-Rate-Limit` header; back off on 429. |

---

## 5. Tech stack, commands, structure

- TypeScript (ESM), Node ≥ 20, `@modelcontextprotocol/sdk` ^1.17, `zod`, `vitest`, pnpm.

```
Build:      pnpm run build
Test:       pnpm test
Dev (HTTP): pnpm run dev
Dev (stdio):pnpm run dev:stdio
Validate:   pnpm run validate:config
```

```
src/apple/client.ts              → add post / patch / delete / uploadAsset
src/apple/tools/index.ts         → existing read tools (unchanged), aggregator
src/apple/tools/resources/<module>.ts → one file per module id (Section 2)
src/apple/tools/resources/factory.ts  → createResourceTools(table) generator
src/apple/spec/                  → pinned OpenAPI spec + coverage script
src/config/accounts.ts           → allowWrites, modules
src/gateway/errorHints.ts        → write-error hints
tests/resources/<module>.test.ts      → per-module tests
docs/PRD.md                 → this document
```

**Code style (target shape of a generated tool):**

```ts
// src/apple/tools/resources/app-metadata.ts
export const appMetadataTools = createResourceTools({
  resource: "appStoreVersionLocalizations",
  path: "/appStoreVersionLocalizations",
  ops: ["list", "get", "create", "update", "delete"],
  parent: { list: "/appStoreVersions/{id}/appStoreVersionLocalizations", idParam: "appStoreVersionId" },
  attributes: {
    locale:          { schema: z.string(), create: "required", update: "readonly" },
    description:     { schema: z.string().max(4000) },
    keywords:        { schema: z.string().max(100) },
    whatsNew:        { schema: z.string().max(4000) },
    promotionalText: { schema: z.string().max(170) },
    marketingUrl:    { schema: z.string().url() },
    supportUrl:      { schema: z.string().url() }
  },
  relationships: { appStoreVersion: { type: "appStoreVersions", create: "required" } }
});
// → list_app_store_version_localizations, get_app_store_version_localization,
//   create_app_store_version_localization, update_app_store_version_localization,
//   delete_app_store_version_localization
```

---

## 6. Testing strategy

- **Unit (vitest, mocked `fetch`)** per module: for each tool assert method, URL, JSON:API body, and zod rejection of bad input.
- **Coverage test:** compares the tool table to the pinned OpenAPI spec; fails if any ✓ in the Appendix has no tool.
- **Gating tests:** `allowWrites=false` → no write tools registered / writes rejected; delete without `confirm` rejected; `dryRun` sends nothing.
- **Error mapping tests:** 403/404/405/409/422/429 → correct hints.
- **Manual sandbox smoke test** (optional, per release): against a test app — create/edit/delete a localization, a beta group, an offer code.
- Existing `tests/apple.test.ts` must stay green.

### 6.1 Rule: code and tests ship together

**Every task that adds or changes code also adds or updates its test cases in the same change.** A task is not done — and its checkbox is not ticked — until its tests exist and pass. Code without tests is not merged.

- Write the test first (red), then the code (green), then refactor.
- Tests live next to their module: `tests/resources/<module>.test.ts` (new tools), or the existing test file for changed code (`tests/apple.test.ts`, `tests/accounts.test.ts`, `tests/gateway.test.ts`, `tests/auth.test.ts`).
- No test ever calls the real Apple API: `fetch` is mocked with `vi.stubGlobal("fetch", …)` and the JWT with `vi.spyOn(jwtProvider, "getToken")`, as `tests/apple.test.ts` already does.
- Bug fixes start with a failing test that reproduces the bug.

### 6.2 Required test cases per tool type

| Tool type | Required test cases |
|---|---|
| **Read** `list_*` | right `GET` URL; `limit`/`filter`/`include`/`fields` go into the query string; `nextCursor` comes from `links.next`; empty list returns `[]` |
| **Read** `get_*` | right `GET /{type}/{id}` URL; missing/invalid `id` rejected by zod; 404 returns a clear error |
| **Create** `create_*` | `POST` to the collection; JSON:API body (`type`, `attributes`, `relationships`) is exact; required field missing → zod error and **no fetch**; bad enum rejected; `dryRun` returns the request and sends nothing; 409 → "already exists, use `update_*`" hint |
| **Edit** `update_*` | `PATCH /{type}/{id}`; body has `data.id` + `data.type`; **only fields provided are sent**; empty update rejected; `dryRun` sends nothing; 422 → hint |
| **Delete** `delete_*` | `DELETE /{type}/{id}`; without `confirm: true` → error and **no fetch**; 204 handled as success; annotation `destructiveHint: true` |
| **Upload** `upload_*` | reserve → each `PUT` chunk with right byte range and headers → commit `PATCH` with `uploaded: true` + checksum; failed `PUT` reports the reservation id |
| **Verb** (`submit_*`, `release_*`, `start_*`, `ping_*`) | right `POST` + body; result returned |
| **Any write tool** | hidden from `ListTools` and rejected on call when `allowWrites=false` or `APPSTORE_MCP_READ_ONLY=true`; gateway name prefixed correctly |

### 6.3 Example test shape

```ts
// tests/resources/app-metadata.test.ts
it("update_app_store_version_localization sends only the provided fields", async () => {
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ data: { id: "loc-1", type: "appStoreVersionLocalizations" } }), { status: 200 })
  );
  vi.stubGlobal("fetch", fetchMock);

  await callAppleTool("update_app_store_version_localization", client, {
    id: "loc-1",
    whatsNew: "Bug fixes"
  });

  const [url, init] = fetchMock.mock.calls[0];
  expect(String(url)).toBe("https://api.appstoreconnect.apple.com/v1/appStoreVersionLocalizations/loc-1");
  expect(init.method).toBe("PATCH");
  expect(JSON.parse(init.body)).toEqual({
    data: { type: "appStoreVersionLocalizations", id: "loc-1", attributes: { whatsNew: "Bug fixes" } }
  });
});

it("delete_app_store_version_localization refuses without confirm", async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);

  const result = await callAppleTool("delete_app_store_version_localization", client, { id: "loc-1" });

  expect(result.isError).toBe(true);
  expect(fetchMock).not.toHaveBeenCalled();
});
```

### 6.4 Definition of done (every task)

- [ ] New/changed code has tests covering every row of §6.2 that applies
- [ ] `pnpm test` passes (all tests, not just the new file)
- [ ] `pnpm run build` passes
- [ ] Coverage test (T6) passes for the module
- [ ] Existing tests unchanged, unless the task says why they change

---

## 7. Implementation plan & task breakdown

> This section is the merged **plan (Plan A: PRD/spec) + Plan B: implementation tasks**. §1–§6 define *what*; this section defines *how and in what order*. Tasks are recorded here (single document) instead of `tasks/plan.md` / `tasks/todo.md`.

### 7.1 Build order (phases)

| Phase | Content | Modules |
|---|---|---|
| **P0 — Foundation** | client `post/patch/delete`, write gating, annotations, tool factory, error hints, coverage script, module filter, generic fallback, uploads | — |
| **P1 — Release workflow** | Steps 1–4 for the most-used services | `app-metadata`, `media-assets`, `review-submissions`, `testflight`, `customer-reviews` |
| **P2 — Monetization** | | `in-app-purchases`, `subscriptions`, `pricing-availability` |
| **P3 — Marketing** | | `custom-product-pages`, `experiments`, `app-events`, `app-clips`, `nominations` |
| **P4 — Account & dev infra** | | `users-access`, `provisioning`, `xcode-cloud`, `webhooks`, `analytics-reports`, `alt-distribution` |
| **P5 — Long tail** | | `game-center`, `other`, `read-only` (Appendix B) |

Within each module the order is always **Step 1 Read → Step 2 Create → Step 3 Edit → Step 4 Delete**.

### 7.2 Dependency graph

```
T1 client post/patch/delete ──┬──► T4 tool factory ──┬──► T6 coverage script ──► every module task
                              │                       ├──► T9 upload helper ──► media-assets, IAP/sub images, app-events media
T2 write gating ──────────────┤                       └──► T7 module filter
T3 annotations (existing 158)─┘
T5 error hints ─────────────────────────────────────────► (independent, any time in P0)
T8 apple_api_request ◄── T1 + T2 (+ T6 path list for validation)
```

Build bottom-up: nothing in P1–P5 starts until the **P0 checkpoint** passes.

### 7.3 Architecture decisions

| # | Decision | Rationale |
|---|---|---|
| AD1 | Extend `AppleApiClient` with `post/patch/delete` that share the existing `requestJson`/`fetchApple` path (method + body params) | One place for JWT, redaction, error mapping, gunzip; no second HTTP stack |
| AD2 | New tools live in `src/apple/tools/resources/<module>.ts`, aggregated into `APPLE_TOOL_DEFINITIONS` | Keeps the 1,263-line `index.ts` from growing; existing read tools untouched (R1.2) |
| AD3 | Declarative `createResourceTools(table)` factory, table **generated once from the spec and committed** | Reviewable diffs, no runtime codegen dependency (§10 defers runtime generation) |
| AD4 | Write gating applied at **registration time** (tools hidden) *and* at **call time** (rejected) | Hidden = smaller agent context; rejected = defense if a client calls a stale name |
| AD5 | Pinned spec at `src/apple/spec/openapi-4.6.1.json`; coverage test reads it | Coverage can't drift silently; upgrading spec = one file + re-run |
| AD6 | No new runtime dependencies in V1 (zod + sdk only) | §8 "ask first" on deps |

### 7.4 Task template

Every task below has: **Acceptance**, **Verify**, **Depends**, **Files**, **Size** (XS 1 file · S 1–2 · M 3–5). **Every task writes its test cases together with the code (§6.1) — tests are part of the task, not a follow-up.** A task is done only when it meets the Definition of done (§6.4): the §6.2 test cases for its tool types are written, `pnpm test` and `pnpm run build` are green, and existing `tests/apple.test.ts` is unchanged and passing.

---

### Phase P0 — Foundation

#### T1 — Client write methods (`post`, `patch`, `delete`)
- **Description:** Add `post(path, body)`, `patch(path, body)`, `delete(path, body?)` to `AppleApiClient`. Generalize `fetchApple` to take `method` + JSON body (`Content-Type: application/json`). Handle `201` and `204` (empty body → `{ ok: true }`).
- **Acceptance:**
  - [ ] POST/PATCH send JSON:API body; DELETE works with and without body
  - [ ] 204 returns a non-throwing result; 4xx goes through `toAppleError` with redaction
  - [ ] Existing `get`/`download` behavior unchanged
- **Verify:** new tests in `tests/client-write.test.ts` (mocked `fetch`: method, URL, headers, body)
- **Depends:** none · **Files:** `src/apple/client.ts`, `tests/client-write.test.ts` · **Size:** S

#### T2 — Write gating (`allowWrites`, `APPSTORE_MCP_READ_ONLY`)
- **Description:** Add `allowWrites: z.boolean().default(false)` to `appleAccountSchema`. Env `APPSTORE_MCP_READ_ONLY=true` overrides all accounts. Add a `kind: "read" | "write"` marker on tool definitions; `server.ts` filters write tools out of `ListTools` per account and rejects them in `CallTool`.
- **Acceptance:**
  - [ ] Default config → zero write tools listed (stdio and gateway)
  - [ ] Calling a write tool on a read-only account returns a clear error, no HTTP call made
  - [ ] `validate:config` accepts old configs unchanged
- **Verify:** `tests/accounts.test.ts`, `tests/gateway.test.ts` additions
- **Depends:** none · **Files:** `src/config/accounts.ts`, `src/mcp/server.ts`, `src/apple/tools/index.ts` (type only), 2 test files · **Size:** M

#### T3 — MCP annotations on existing 158 tools
- **Description:** Add `annotations: { readOnlyHint: true, openWorldHint: true }` in the existing generators (`createAppRouteTools`, `createResourceRouteTools`, `createCollectionRouteTool`, `createReportRouteTool`).
- **Acceptance:** [ ] every tool in `APPLE_TOOL_DEFINITIONS` has annotations · [ ] gateway mode passes them through
- **Verify:** test iterating all definitions
- **Depends:** none · **Files:** `src/apple/tools/index.ts`, `src/mcp/server.ts`, `tests/apple.test.ts` · **Size:** S

#### T4 — Tool factory (`createResourceTools`)
- **Description:** Implement the factory shown in §5. From one table entry produce up to five tools (list/get/create/update/delete) with: flat zod input → JSON:API envelope; partial PATCH (only provided fields); `dryRun` on create/update/delete (R3.4); `confirm: true` required on delete (R4.3); annotations per op (R4.4); snake_case naming ≤ 64 chars (X5); `kind` marker for T2.
- **Acceptance:**
  - [ ] Pilot table entry `appStoreVersionLocalizations` generates 5 tools with correct names
  - [ ] create/update bodies match Apple's `*CreateRequest` / `*UpdateRequest` shape
  - [ ] delete without `confirm` → error, no fetch; `dryRun` → returns `{method,url,body}`, no fetch
- **Verify:** `tests/resources/factory.test.ts`
- **Depends:** T1, T2 · **Files:** `src/apple/tools/resources/factory.ts`, `src/apple/tools/resources/index.ts`, `src/apple/tools/index.ts` (aggregate), `tests/resources/factory.test.ts` · **Size:** M

#### T5 — Write error hints
- **Description:** Map Apple 403 (role), 405 (wrong method/path), 409 (`ENTITY_ERROR.ATTRIBUTE.INVALID`, duplicate, state conflict), 422, 429 to actionable hints in `errorHints.ts` (e.g. "localization already exists — use `update_*`").
- **Acceptance:** [ ] each status → specific hint · [ ] request bodies in errors pass through `redact.ts` (X4)
- **Verify:** `tests/errorHints.test.ts`
- **Depends:** none · **Files:** `src/gateway/errorHints.ts`, `src/gateway/redact.ts`, test · **Size:** S

#### T6 — Pinned spec + coverage script/test
- **Description:** Commit the spec (`src/apple/spec/openapi-4.6.1.json`, or a trimmed extract of paths+methods+request schemas). `scripts/spec-coverage.ts` lists every resource-level POST/PATCH/DELETE/GET and diffs against registered tools. Vitest wrapper reports missing ops **per module**; modules not yet built are on an allow-list that shrinks phase by phase.
- **Acceptance:**
  - [ ] Script prints counts matching §2 (153/113/102, 210 resources)
  - [ ] Test fails when a ✓ for a "done" module has no tool
- **Verify:** `pnpm test tests/resources/coverage.test.ts`; `pnpm tsx scripts/spec-coverage.ts`
- **Depends:** T4 · **Files:** `src/apple/spec/*`, `scripts/spec-coverage.ts`, `tests/resources/coverage.test.ts`, `package.json` (script) · **Size:** M

#### T7 — Module filter (`APPSTORE_MCP_MODULES`)
- **Description:** Each generated tool carries its module id. Env/config `modules` restricts which modules register **write** tools (reads always on, per Open Question 1 recommendation).
- **Acceptance:** [ ] `APPSTORE_MCP_MODULES=testflight` → only testflight writes listed · [ ] unknown module id → startup validation error
- **Verify:** `tests/gateway.test.ts` additions
- **Depends:** T2, T4 · **Files:** `src/config/accounts.ts`, `src/mcp/server.ts`, `src/apple/tools/resources/index.ts`, test · **Size:** S

#### T8 — Generic fallback `apple_api_request`
- **Description:** Tool with `{ method, path, query?, body?, confirm? }`. Path+method validated against the pinned spec path list (T6). Non-GET is a write tool (gated by T2); DELETE requires `confirm`.
- **Acceptance:** [ ] unknown path → rejected · [ ] write methods hidden on read-only accounts · [ ] GET works on any of the 325 related-resource paths (R1.5)
- **Verify:** `tests/resources/fallback.test.ts`
- **Depends:** T1, T2, T6 · **Files:** `src/apple/tools/resources/fallback.ts`, `src/apple/tools/resources/index.ts`, test · **Size:** S

#### T9 — Asset upload helper (3-phase)
- **Description:** `uploadAsset({ reserve, file, commit })` in `client.ts` or `resources/upload.ts`: POST reservation → PUT each `uploadOperations` chunk (no auth header, Apple-provided headers) → PATCH `uploaded: true` + MD5 `sourceFileChecksum`. Input: base64 (works for HTTP mode) and local path (stdio mode only) — final choice per Open Question 5.
- **Acceptance:** [ ] multi-chunk upload sends correct byte ranges · [ ] checksum committed · [ ] failure in PUT leaves a clear error with reservation id
- **Verify:** `tests/resources/upload.test.ts` with mocked fetch
- **Depends:** T1, T4 · **Files:** `src/apple/tools/resources/upload.ts`, `src/apple/client.ts`, test · **Size:** S

#### ✅ Checkpoint P0
- [ ] `pnpm test` + `pnpm run build` green; all 158 existing tools unchanged
- [ ] Default config exposes **zero** write tools (Success criterion 3)
- [ ] Pilot `appStoreVersionLocalizations` read/create/edit/delete works end-to-end in `dryRun`
- [ ] **Human review** of factory API and gating before building modules

---

### Module task pattern (P1–P5)

Each module is delivered as **four vertical tasks**, one per step. Each task = table entries in `src/apple/tools/resources/<module>.ts` + tests in `tests/resources/<module>.test.ts` + removing the module/step from the coverage allow-list (T6).

| Task | Acceptance (per module) |
|---|---|
| `<module>.1` **Read** | every GET resource in the module has `list_*` + `get_*` (reuse existing names, add missing ones); `nextCursor` exposed (R1.4) |
| `<module>.2` **Create** | one `create_*` / verb tool per Create ✓; required fields enforced; upload resources use T9 |
| `<module>.3` **Edit** | one `update_*` per Edit ✓; partial update; `dryRun` tested; common `add_/remove_/set_` relationship tools (R3.3) |
| `<module>.4` **Delete** | one `delete_*` per Delete ✓; `confirm` enforced; irreversible deletes carry a warning (R4.5) |

**Verify (all):** `pnpm test tests/resources/<module>.test.ts`, coverage test passes for that module, `pnpm run build`. **Size:** S–M (2–3 files). Modules with > 12 resources are split into batches (noted below) so no task exceeds ~5 files / one session.

---

### Phase P1 — Release workflow

| Task | Module | Scope (resources / C / E / D) | Depends | Notes |
|---|---|---|---|---|
| P1-1 … P1-4 | `app-metadata` | 13 / 10 / 11 / 7 | P0 | Pilot module; version localizations first. Split Create/Edit into 2 batches: (a) versions + localizations + app info, (b) age rating, phased release, review details, encryption, EULA |
| P1-5 … P1-8 | `media-assets` | 4 / 4 / 2 / 4 | P0, T9 | Screenshot sets/screenshots, preview sets/previews via `upload_*` |
| P1-9 … P1-12 | `review-submissions` | 2 / 2 / 2 / 1 | P1-1…4 | `submit_review_submission` verb (R2.6); needs a version to exist |
| P1-13 … P1-16 | `testflight` | 15 / 9 / 10 / 9 | P0 | Batch (a) groups + testers + add/remove relationships, (b) beta localizations, beta review details/submissions, build beta details |
| P1-17 … P1-18 | `customer-reviews` | 2 / 1 / 0 / 1 | P0 | Read + create response + delete response only (no Edit at Apple) |

#### ✅ Checkpoint P1
- [ ] All §1 user stories pass end-to-end with mocked Apple (and optional sandbox smoke test, §6)
- [ ] Coverage test green for 5 modules
- [ ] **Human review** — resolve Open Questions 1, 3, 5 before P2

### Phase P2 — Monetization

| Task | Module | Scope | Depends | Notes |
|---|---|---|---|---|
| P2-1 … P2-4 | `pricing-availability` | 3 / 2 / 1 / 0 | Checkpoint P1 | Price schedules use v3 price points; no delete at Apple |
| P2-5 … P2-8 | `in-app-purchases` | 8 / 7 / 4 / 4 | P2-1…4 | v2 paths; IAP images via `upload_*` |
| P2-9 … P2-12 | `subscriptions` | 18 / 17 / 14 / 11 | P2-5…8 | Batch (a) groups + subscriptions + localizations, (b) intro/promo offers + offer codes, (c) win-back + promoted purchases |

#### ✅ Checkpoint P2 — coverage green for 8 modules; human review.

### Phase P3 — Marketing (modules independent → parallelizable)

| Task | Module | Scope | Notes |
|---|---|---|---|
| P3-1 … P3-4 | `custom-product-pages` | 3 / 3 / 3 / 2 | |
| P3-5 … P3-8 | `experiments` | 3 / 3 / 2 / 3 | Uses v2 experiment paths |
| P3-9 … P3-12 | `app-events` | 4 / 4 / 4 / 4 | Event screenshots/videos via `upload_*` |
| P3-13 … P3-16 | `app-clips` | 6 / 5 / 5 / 3 | Header image upload |
| P3-17 … P3-20 | `nominations` | 1 / 1 / 1 / 1 | |

#### ✅ Checkpoint P3 — coverage green for 13 modules; human review.

### Phase P4 — Account & developer infrastructure (parallelizable)

| Task | Module | Scope | Notes |
|---|---|---|---|
| P4-1 … P4-4 | `users-access` | 4 / 2 / 2 / 2 | Delete user = irreversible warning |
| P4-5 … P4-8 | `provisioning` | 7 / 7 / 6 / 6 | Certificates/profiles/bundle IDs = irreversible warnings; CSR input for certificates |
| P4-9 … P4-12 | `xcode-cloud` | 3 / 2 / 1 / 2 | `start_ci_build_run` verb |
| P4-13 … P4-16 | `webhooks` | 2 / 2 / 1 / 1 | `ping_webhook` verb |
| P4-17 … P4-18 | `analytics-reports` | 1 / 1 / 0 / 1 | |
| P4-19 … P4-21 | `alt-distribution` | 4 / 3 / 0 / 2 | EU only; no Edit at Apple |

#### ✅ Checkpoint P4 — coverage green for 19 modules; human review. Decide Open Question 4 (Game Center / other in V1?).

### Phase P5 — Long tail

| Task | Module | Scope | Notes |
|---|---|---|---|
| P5-1 … P5-4 ×4 batches | `game-center` | 39 / 36 / 26 / 26 | Batches: (a) details/groups, (b) achievements + localizations/images, (c) leaderboards + sets + localizations/images, (d) activities/challenges/matchmaking |
| P5-5 … P5-8 ×3 batches | `other` | 34 / 32 / 18 / 12 | Batches by Appendix A sub-group (marketplace, accessibility declarations, background assets, remainder) |
| P5-9 | `read-only` | 34 / — / — / — | Step 1 only (Appendix B): list/get for reference data, reports, diagnostics |

#### ✅ Checkpoint V1 complete
- [ ] Coverage test: **zero allow-listed modules** → 210 resources, 153 / 113 / 102 (§9.1)
- [ ] All §9 success criteria met
- [ ] Docs: README tool tables + config docs for `allowWrites` / `APPSTORE_MCP_MODULES`

### 7.5 Parallelization

- **Sequential:** T1 → T4 → T6 (shared contract). T2 before any write tool ships.
- **Parallel in P0:** T3, T5 alongside T1; T7/T8/T9 after T4/T6.
- **Parallel by module:** once Checkpoint P0 passes, modules only touch their own `resources/<module>.ts` + test file → safe for separate agents/branches. Only `resources/index.ts` (one import line) and the coverage allow-list are shared — merge conflicts are trivial.
- **Must stay sequential inside a module:** Read → Create → Edit → Delete (tests for Edit/Delete reuse fixtures from Create).

### 7.6 Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| Tool explosion (~600+ tools) floods agent context | High | T7 module filter; writes hidden by default (T2); Open Question 1 |
| Accidental destructive write on a production account | High | `allowWrites=false` default, `confirm` on delete, `dryRun`, destructive annotations, irreversible warnings |
| Spec schema ≠ real Apple behavior (required fields, enums) | Med | Generated table is reviewed per module; optional sandbox smoke test per phase; error hints (T5) |
| Spec lags Apple docs / new spec version | Med | Pinned spec + coverage script re-run on upgrade (T6) |
| Uploads in remote HTTP mode can't read local files | Med | base64 input path; local paths only in stdio (Open Question 5) |
| Non-idempotent POST retried on network error → duplicates | Med | Never auto-retry POST (§8); 429 backoff only for GET/PATCH/DELETE |
| `index.ts` / server changes break existing 158 tools | Med | AD2 separate `resources/` folder; existing tests must stay green at every checkpoint |
| Role permissions (403) vary per API key | Low | T5 hint names the required role |

### 7.7 Task count summary

| Phase | Tasks | Checkpoint |
|---|---|---|
| P0 | 9 (T1–T9) | P0 |
| P1 | ~22 (5 modules, 2 split into batches) | P1 |
| P2 | ~16 (3 modules, subscriptions in 3 batches) | P2 |
| P3 | 20 | P3 |
| P4 | 21 | P4 |
| P5 | ~29 (game-center 4 batches, other 3 batches, read-only) | V1 |
| **Total** | **~117 tasks, 6 checkpoints** | |

---

## 8. Boundaries

- **Always:** write test cases in the same change as the code (§6.1); validate input with zod; default to read-only; require `confirm` on delete; keep existing tool names/schemas stable; run `pnpm test` before commit; follow the Apple spec, never invent endpoints.
- **Ask first:** adding new dependencies (e.g. an OpenAPI codegen library); changing auth/JWT handling; changing gateway tool-name prefixing; enabling writes by default.
- **Never:** merge code without tests; log or return private keys/JWTs; perform writes in tests against real accounts; auto-retry non-idempotent POSTs; delete without explicit `confirm`.

---

## 9. Success criteria

1. Coverage test passes: **210 resources** (176 writable + 34 read-only), every Apple-supported op implemented → **153 create, 113 edit, 102 delete** tools (+ list/get read tools for every readable resource).
2. All 158 existing tools still pass their tests unchanged.
3. With default config, **zero** write calls are possible.
4. Each P1 user story in §1 can be completed end-to-end by an agent using only MCP tools.
5. `pnpm run build` and `pnpm test` pass; no secrets in logs (redaction test).

---

## 10. Out of scope (deferred)

- Relationship-only write endpoints beyond the common add/remove/set cases (78 total: 19 POST, 37 PATCH, 22 DELETE) — V2. Still reachable through `apple_api_request`.
- Sales/finance report *writes* (Apple has none).
- **Other Apple APIs** — not part of the App Store Connect API, so they use different hosts and auth: App Store Server API (transactions, refunds, consumption), App Store Server Notifications, Retention Messaging API, Advanced Commerce API, Apple Ads Campaign Management API. Candidates for a separate PRD.
- Endpoints Apple documents on the website but leaves out of the OpenAPI file (the spec can lag the docs). The coverage script is re-run against each new spec version.
- Bulk/batch orchestration tools (e.g. "copy all localizations from v2.3 to v2.4") — V2 helper tools.
- Auto-generated tools from spec at runtime — V2; V1 uses a generated-then-committed table.

---

## 11. Open questions

1. **Tool count:** register all ~600 tools by default, or require `APPSTORE_MCP_MODULES` selection? (Recommendation: read for all, writes only for enabled modules.)
2. **Write gating granularity:** per account only, or per account × per module?
3. **Deletes:** is `confirm: true` sufficient, or also require MCP elicitation (user prompt) where the client supports it?
4. **Game Center & "other" (73 resources):** in V1 or deferred to V2?
5. **Uploads:** accept local file paths (stdio mode only) or base64 / URL (works for remote HTTP mode)?

---

## Appendix A — Resource-level operations matrix (from Apple OpenAPI v4.6.1)

"Read in MCP today" = resource path already referenced by an existing tool (heuristic).

### App metadata (`app-metadata`)

| Resource | API ver | Read in Apple | Read in MCP today | Create | Edit | Delete |
|---|---|---|---|---|---|---|
| `apps` | v1 | ✓ | yes | — | ✓ | — |
| `appInfos` | v1 | ✓ | yes | — | ✓ | — |
| `appInfoLocalizations` | v1 | ✓ | yes | ✓ | ✓ | ✓ |
| `appStoreVersions` | v1 | ✓ | yes | ✓ | ✓ | ✓ |
| `appStoreVersionLocalizations` | v1 | ✓ | yes | ✓ | ✓ | ✓ |
| `ageRatingDeclarations` | v1 | — | no | — | ✓ | — |
| `appStoreVersionPhasedReleases` | v1 | — | no | ✓ | ✓ | ✓ |
| `appStoreReviewDetails` | v1 | ✓ | no | ✓ | ✓ | — |
| `appStoreReviewAttachments` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `appStoreVersionReleaseRequests` | v1 | — | no | ✓ | — | — |
| `routingAppCoverages` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `appEncryptionDeclarations` | v1 | ✓ | yes | ✓ | — | — |
| `endUserLicenseAgreements` | v1 | ✓ | no | ✓ | ✓ | ✓ |

### Screenshots & previews (`media-assets`)

| Resource | API ver | Read in Apple | Read in MCP today | Create | Edit | Delete |
|---|---|---|---|---|---|---|
| `appScreenshotSets` | v1 | ✓ | yes | ✓ | — | ✓ |
| `appScreenshots` | v1 | ✓ | yes | ✓ | ✓ | ✓ |
| `appPreviewSets` | v1 | ✓ | yes | ✓ | — | ✓ |
| `appPreviews` | v1 | ✓ | no | ✓ | ✓ | ✓ |

### Review submissions (`review-submissions`)

| Resource | API ver | Read in Apple | Read in MCP today | Create | Edit | Delete |
|---|---|---|---|---|---|---|
| `reviewSubmissions` | v1 | ✓ | yes | ✓ | ✓ | — |
| `reviewSubmissionItems` | v1 | — | no | ✓ | ✓ | ✓ |

### Pricing & availability (`pricing-availability`)

| Resource | API ver | Read in Apple | Read in MCP today | Create | Edit | Delete |
|---|---|---|---|---|---|---|
| `appPriceSchedules` | v1 | ✓ | yes | ✓ | — | — |
| `appAvailabilities` | v2 | ✓ | no | ✓ | — | — |
| `territoryAvailabilities` | v1 | — | yes | — | ✓ | — |

### In-app purchases (`in-app-purchases`)

| Resource | API ver | Read in Apple | Read in MCP today | Create | Edit | Delete |
|---|---|---|---|---|---|---|
| `inAppPurchases` | v1/v2 | ✓ | yes | ✓ | ✓ | ✓ |
| `inAppPurchaseLocalizations` | v1/v2 | ✓ | no | ✓ | ✓ | ✓ |
| `inAppPurchasePriceSchedules` | v1 | ✓ | no | ✓ | — | — |
| `inAppPurchaseAppStoreReviewScreenshots` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `inAppPurchaseImages` | v1/v2 | ✓ | no | ✓ | ✓ | ✓ |
| `inAppPurchaseAvailabilities` | v1 | ✓ | yes | ✓ | — | — |
| `inAppPurchaseSubmissions` | v1 | — | no | ✓ | — | — |
| `inAppPurchaseContents` | v1 | ✓ | yes | — | — | — |

### Subscriptions & offers (`subscriptions`)

| Resource | API ver | Read in Apple | Read in MCP today | Create | Edit | Delete |
|---|---|---|---|---|---|---|
| `subscriptionGroups` | v1 | ✓ | yes | ✓ | ✓ | ✓ |
| `subscriptionGroupLocalizations` | v1/v2 | ✓ | yes | ✓ | ✓ | ✓ |
| `subscriptions` | v1 | ✓ | yes | ✓ | ✓ | ✓ |
| `subscriptionLocalizations` | v1/v2 | ✓ | yes | ✓ | ✓ | ✓ |
| `subscriptionPrices` | v1 | ✓ | no | ✓ | — | ✓ |
| `subscriptionIntroductoryOffers` | v1 | — | no | ✓ | ✓ | ✓ |
| `subscriptionPromotionalOffers` | v1 | ✓ | yes | ✓ | ✓ | ✓ |
| `subscriptionOfferCodes` | v1 | ✓ | yes | ✓ | ✓ | — |
| `subscriptionOfferCodeCustomCodes` | v1 | ✓ | no | ✓ | ✓ | — |
| `subscriptionOfferCodeOneTimeUseCodes` | v1 | ✓ | no | ✓ | ✓ | — |
| `subscriptionAvailabilities` | v1 | ✓ | no | ✓ | — | — |
| `subscriptionGracePeriods` | v1 | ✓ | yes | — | ✓ | — |
| `subscriptionAppStoreReviewScreenshots` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `subscriptionImages` | v1/v2 | ✓ | no | ✓ | ✓ | ✓ |
| `subscriptionSubmissions` | v1 | — | no | ✓ | — | — |
| `subscriptionGroupSubmissions` | v1 | — | no | ✓ | — | — |
| `winBackOffers` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `promotedPurchases` | v1 | ✓ | yes | ✓ | ✓ | ✓ |

### TestFlight (`testflight`)

| Resource | API ver | Read in Apple | Read in MCP today | Create | Edit | Delete |
|---|---|---|---|---|---|---|
| `betaGroups` | v1 | ✓ | yes | ✓ | ✓ | ✓ |
| `betaTesters` | v1 | ✓ | yes | ✓ | — | ✓ |
| `betaTesterInvitations` | v1 | — | no | ✓ | — | — |
| `betaAppLocalizations` | v1 | ✓ | yes | ✓ | ✓ | ✓ |
| `betaBuildLocalizations` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `betaAppReviewDetails` | v1 | ✓ | no | — | ✓ | — |
| `betaAppReviewSubmissions` | v1 | ✓ | no | ✓ | — | — |
| `buildBetaDetails` | v1 | ✓ | no | — | ✓ | — |
| `betaLicenseAgreements` | v1 | ✓ | no | — | ✓ | — |
| `builds` | v1 | ✓ | yes | — | ✓ | — |
| `betaRecruitmentCriteria` | v1 | — | no | ✓ | ✓ | ✓ |
| `betaFeedbackCrashSubmissions` | v1 | ✓ | yes | — | — | ✓ |
| `betaFeedbackScreenshotSubmissions` | v1 | ✓ | no | — | — | ✓ |
| `betaAppClipInvocations` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `betaAppClipInvocationLocalizations` | v1 | — | no | ✓ | ✓ | ✓ |

### Custom product pages (`custom-product-pages`)

| Resource | API ver | Read in Apple | Read in MCP today | Create | Edit | Delete |
|---|---|---|---|---|---|---|
| `appCustomProductPages` | v1 | ✓ | yes | ✓ | ✓ | ✓ |
| `appCustomProductPageVersions` | v1 | ✓ | yes | ✓ | ✓ | — |
| `appCustomProductPageLocalizations` | v1 | ✓ | yes | ✓ | ✓ | ✓ |

### Product page experiments (`experiments`)

| Resource | API ver | Read in Apple | Read in MCP today | Create | Edit | Delete |
|---|---|---|---|---|---|---|
| `appStoreVersionExperiments` | v1/v2 | ✓ | yes | ✓ | ✓ | ✓ |
| `appStoreVersionExperimentTreatments` | v1 | ✓ | yes | ✓ | ✓ | ✓ |
| `appStoreVersionExperimentTreatmentLocalizations` | v1 | ✓ | yes | ✓ | — | ✓ |

### In-app events (`app-events`)

| Resource | API ver | Read in Apple | Read in MCP today | Create | Edit | Delete |
|---|---|---|---|---|---|---|
| `appEvents` | v1 | ✓ | yes | ✓ | ✓ | ✓ |
| `appEventLocalizations` | v1 | ✓ | yes | ✓ | ✓ | ✓ |
| `appEventScreenshots` | v1 | ✓ | yes | ✓ | ✓ | ✓ |
| `appEventVideoClips` | v1 | ✓ | yes | ✓ | ✓ | ✓ |

### App Clips (`app-clips`)

| Resource | API ver | Read in Apple | Read in MCP today | Create | Edit | Delete |
|---|---|---|---|---|---|---|
| `appClips` | v1 | ✓ | yes | — | — | — |
| `appClipDefaultExperiences` | v1 | ✓ | yes | ✓ | ✓ | ✓ |
| `appClipDefaultExperienceLocalizations` | v1 | ✓ | yes | ✓ | ✓ | ✓ |
| `appClipAdvancedExperiences` | v1 | ✓ | yes | ✓ | ✓ | — |
| `appClipHeaderImages` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `appClipAppStoreReviewDetails` | v1 | ✓ | no | ✓ | ✓ | — |

### Customer reviews (`customer-reviews`)

| Resource | API ver | Read in Apple | Read in MCP today | Create | Edit | Delete |
|---|---|---|---|---|---|---|
| `customerReviews` | v1 | ✓ | no | — | — | — |
| `customerReviewResponses` | v1 | ✓ | no | ✓ | — | ✓ |

### Users & access (`users-access`)

| Resource | API ver | Read in Apple | Read in MCP today | Create | Edit | Delete |
|---|---|---|---|---|---|---|
| `users` | v1 | ✓ | yes | — | ✓ | ✓ |
| `userInvitations` | v1 | ✓ | yes | ✓ | — | ✓ |
| `sandboxTesters` | v2 | ✓ | yes | — | ✓ | — |
| `sandboxTestersClearPurchaseHistoryRequest` | v2 | — | no | ✓ | — | — |

### Provisioning (`provisioning`)

| Resource | API ver | Read in Apple | Read in MCP today | Create | Edit | Delete |
|---|---|---|---|---|---|---|
| `bundleIds` | v1 | ✓ | yes | ✓ | ✓ | ✓ |
| `bundleIdCapabilities` | v1 | — | yes | ✓ | ✓ | ✓ |
| `certificates` | v1 | ✓ | yes | ✓ | ✓ | ✓ |
| `devices` | v1 | ✓ | yes | ✓ | ✓ | — |
| `profiles` | v1 | ✓ | yes | ✓ | — | ✓ |
| `merchantIds` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `passTypeIds` | v1 | ✓ | no | ✓ | ✓ | ✓ |

### Xcode Cloud (`xcode-cloud`)

| Resource | API ver | Read in Apple | Read in MCP today | Create | Edit | Delete |
|---|---|---|---|---|---|---|
| `ciWorkflows` | v1 | ✓ | yes | ✓ | ✓ | ✓ |
| `ciProducts` | v1 | ✓ | yes | — | — | ✓ |
| `ciBuildRuns` | v1 | ✓ | yes | ✓ | — | — |

### Analytics & reports (`analytics-reports`)

| Resource | API ver | Read in Apple | Read in MCP today | Create | Edit | Delete |
|---|---|---|---|---|---|---|
| `analyticsReportRequests` | v1 | ✓ | yes | ✓ | — | ✓ |

### Webhooks (`webhooks`)

| Resource | API ver | Read in Apple | Read in MCP today | Create | Edit | Delete |
|---|---|---|---|---|---|---|
| `webhooks` | v1 | ✓ | yes | ✓ | ✓ | ✓ |
| `webhookPings` | v1 | — | no | ✓ | — | — |

### Featuring nominations (`nominations`)

| Resource | API ver | Read in Apple | Read in MCP today | Create | Edit | Delete |
|---|---|---|---|---|---|---|
| `nominations` | v1 | ✓ | yes | ✓ | ✓ | ✓ |

### Alternative distribution (`alt-distribution`)

| Resource | API ver | Read in Apple | Read in MCP today | Create | Edit | Delete |
|---|---|---|---|---|---|---|
| `alternativeDistributionDomains` | v1 | ✓ | yes | ✓ | — | ✓ |
| `alternativeDistributionKeys` | v1 | ✓ | no | ✓ | — | ✓ |
| `alternativeDistributionPackages` | v1 | ✓ | no | ✓ | — | — |
| `alternativeDistributionPackageVersions` | v1 | ✓ | no | — | — | — |

### Game Center (`game-center`)

| Resource | API ver | Read in Apple | Read in MCP today | Create | Edit | Delete |
|---|---|---|---|---|---|---|
| `gameCenterAchievementImages` | v1/v2 | ✓ | no | ✓ | ✓ | ✓ |
| `gameCenterAchievementLocalizations` | v1/v2 | ✓ | no | ✓ | ✓ | ✓ |
| `gameCenterAchievementReleases` | v1 | ✓ | no | ✓ | — | ✓ |
| `gameCenterAchievementVersions` | v2 | ✓ | no | ✓ | — | — |
| `gameCenterAchievements` | v1/v2 | ✓ | no | ✓ | ✓ | ✓ |
| `gameCenterActivities` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `gameCenterActivityImages` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `gameCenterActivityLocalizations` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `gameCenterActivityVersionReleases` | v1 | ✓ | no | ✓ | — | ✓ |
| `gameCenterActivityVersions` | v1 | ✓ | no | ✓ | ✓ | — |
| `gameCenterAppVersions` | v1 | ✓ | no | ✓ | ✓ | — |
| `gameCenterChallengeImages` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `gameCenterChallengeLocalizations` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `gameCenterChallengeVersionReleases` | v1 | ✓ | no | ✓ | — | ✓ |
| `gameCenterChallengeVersions` | v1 | ✓ | no | ✓ | — | — |
| `gameCenterChallenges` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `gameCenterDetailPlayers` | v1 | — | no | — | ✓ | — |
| `gameCenterDetails` | v1 | ✓ | no | ✓ | ✓ | — |
| `gameCenterEnabledVersions` | v1 | ✓ | no | — | — | — |
| `gameCenterGroups` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `gameCenterLeaderboardEntrySubmissions` | v1 | — | no | ✓ | — | — |
| `gameCenterLeaderboardImages` | v1/v2 | ✓ | no | ✓ | ✓ | ✓ |
| `gameCenterLeaderboardLocalizations` | v1/v2 | ✓ | no | ✓ | ✓ | ✓ |
| `gameCenterLeaderboardReleases` | v1 | ✓ | no | ✓ | — | ✓ |
| `gameCenterLeaderboardSetImages` | v1/v2 | ✓ | no | ✓ | ✓ | ✓ |
| `gameCenterLeaderboardSetLocalizations` | v1/v2 | ✓ | no | ✓ | ✓ | ✓ |
| `gameCenterLeaderboardSetMemberLocalizations` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `gameCenterLeaderboardSetReleases` | v1 | ✓ | no | ✓ | — | ✓ |
| `gameCenterLeaderboardSetVersions` | v2 | ✓ | no | ✓ | — | — |
| `gameCenterLeaderboardSets` | v1/v2 | ✓ | no | ✓ | ✓ | ✓ |
| `gameCenterLeaderboardVersions` | v2 | ✓ | no | ✓ | — | — |
| `gameCenterLeaderboards` | v1/v2 | ✓ | no | ✓ | ✓ | ✓ |
| `gameCenterMatchmakingQueues` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `gameCenterMatchmakingRuleSetTests` | v1 | — | no | ✓ | — | — |
| `gameCenterMatchmakingRuleSets` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `gameCenterMatchmakingRules` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `gameCenterMatchmakingTeams` | v1 | — | no | ✓ | ✓ | ✓ |
| `gameCenterPlayerAchievementSubmissions` | v1 | — | no | ✓ | — | — |
| `gameCenterScoreModerations` | v1 | — | no | — | ✓ | — |

### Other (marketplace, accessibility, background assets, etc.) (`other`)

| Resource | API ver | Read in Apple | Read in MCP today | Create | Edit | Delete |
|---|---|---|---|---|---|---|
| `accessibilityDeclarations` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `androidToIosAppMappingDetails` | v1 | ✓ | yes | ✓ | ✓ | ✓ |
| `appAssetLibraryImages` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `appAssetLibraryPlacementOrderingRequests` | v1 | — | no | ✓ | — | — |
| `appAssetLibraryPlacements` | v1 | ✓ | no | ✓ | — | ✓ |
| `appAssetLibraryVideos` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `appClipAdvancedExperienceImages` | v1 | ✓ | no | ✓ | ✓ | — |
| `appEncryptionDeclarationDocuments` | v1 | ✓ | no | ✓ | ✓ | — |
| `appStoreVersionPromotions` | v1 | — | no | ✓ | — | — |
| `appStoreVersionSubmissions` | v1 | — | no | — | — | ✓ |
| `appTags` | v1 | ✓ | no | — | ✓ | — |
| `backgroundAssetUploadFiles` | v1 | ✓ | no | ✓ | ✓ | — |
| `backgroundAssetVersions` | v1 | ✓ | no | ✓ | — | — |
| `backgroundAssets` | v1 | ✓ | yes | ✓ | ✓ | — |
| `buildBetaNotifications` | v1 | — | no | ✓ | — | — |
| `buildUploadFiles` | v1 | ✓ | no | ✓ | ✓ | — |
| `buildUploads` | v1 | ✓ | no | ✓ | — | ✓ |
| `endAppAvailabilityPreOrders` | v1 | — | no | ✓ | — | — |
| `inAppPurchaseOfferCodeCustomCodes` | v1 | ✓ | no | ✓ | ✓ | — |
| `inAppPurchaseOfferCodeOneTimeUseCodes` | v1 | ✓ | no | ✓ | ✓ | — |
| `inAppPurchaseOfferCodes` | v1 | ✓ | no | ✓ | ✓ | — |
| `inAppPurchaseVersions` | v1 | ✓ | yes | ✓ | — | — |
| `marketplaceSearchDetails` | v1 | — | no | ✓ | ✓ | ✓ |
| `marketplaceWebhooks` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `retentionMessageLocalizations` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `retentionMessageVersions` | v1 | ✓ | no | ✓ | — | — |
| `retentionMessages` | v1 | ✓ | no | ✓ | — | ✓ |
| `retentionOffers` | v1 | ✓ | no | ✓ | ✓ | ✓ |
| `subscriptionGroupVersions` | v1 | ✓ | yes | ✓ | — | — |
| `subscriptionPlanAvailabilities` | v1 | ✓ | yes | ✓ | ✓ | — |
| `subscriptionPriceChangePreviews` | v1 | — | no | ✓ | — | — |
| `subscriptionPriceTierEqualizations` | v1 | — | no | ✓ | — | — |
| `subscriptionVersions` | v1 | ✓ | yes | ✓ | — | — |
| `webhookDeliveries` | v1 | — | no | ✓ | — | — |


## Appendix B — Read-only resources (Step 1 only; Apple has no create/edit/delete)

These 34 resource types support only `GET` at Apple. They are in scope for **Step 1** (list + get). The rest of this PRD does not apply to them.


### Reference data

| Resource | API ver | Read in MCP today |
|---|---|---|
| `territories` | v1 | no |
| `appCategories` | v1 | no |
| `actors` | v1 | no |
| `appPricePoints` | v3 | yes |
| `inAppPurchasePricePoints` | v1 | yes |
| `subscriptionPricePoints` | v1 | no |
| `subscriptionPriceTiers` | v1 | no |
| `betaRecruitmentCriterionOptions` | v1 | no |

### Reports & analytics

| Resource | API ver | Read in MCP today |
|---|---|---|
| `salesReports` | v1 | yes |
| `financeReports` | v1 | yes |
| `analyticsReports` | v1 | yes |
| `analyticsReportInstances` | v1 | no |
| `analyticsReportSegments` | v1 | no |

### Builds & diagnostics

| Resource | API ver | Read in MCP today |
|---|---|---|
| `preReleaseVersions` | v1 | no |
| `buildBundles` | v1 | no |
| `betaCrashLogs` | v1 | no |
| `diagnosticSignatures` | v1 | yes |

### Xcode Cloud & SCM

| Resource | API ver | Read in MCP today |
|---|---|---|
| `ciArtifacts` | v1 | yes |
| `ciBuildActions` | v1 | yes |
| `ciIssues` | v1 | no |
| `ciTestResults` | v1 | no |
| `ciMacOsVersions` | v1 | yes |
| `ciXcodeVersions` | v1 | yes |
| `scmProviders` | v1 | yes |
| `scmRepositories` | v1 | yes |
| `scmGitReferences` | v1 | yes |
| `scmPullRequests` | v1 | yes |

### Alt distribution, background assets, asset library

| Resource | API ver | Read in MCP today |
|---|---|---|
| `alternativeDistributionPackageDeltas` | v1 | no |
| `alternativeDistributionPackageVariants` | v1 | no |
| `backgroundAssetVersionAppStoreReleases` | v1 | no |
| `backgroundAssetVersionExternalBetaReleases` | v1 | no |
| `backgroundAssetVersionInternalBetaReleases` | v1 | no |
| `appAssetLibraries` | v1 | no |
| `appAssetLibraryRefData` | v1 | no |


## Appendix C — Endpoint-level coverage (Apple OpenAPI v4.6.1)

| Endpoint kind | GET | POST | PATCH | DELETE | Where in PRD |
|---|---|---|---|---|---|
| Resource endpoints (`/{type}`, `/{type}/{id}`) | 224 | 168 | 128 | 117 | Steps 1–4, Appendix A + B |
| Related-resource reads (`/{type}/{id}/{related}`) | 325 | — | — | — | Step 1 (R1.5) |
| Relationship links (`/{type}/{id}/relationships/{rel}`) | 302 | 19 | 37 | 22 | R3.3 (common cases in V1), rest deferred to V2 |
| **Total** | **851** | **187** | **165** | **139** | **1,342 operations, 1,032 paths, 210 resource types** |

Verification: a script cross-checked every `POST`/`PATCH`/`DELETE` path in the spec against Appendix A. **Zero write endpoints are missing.**
