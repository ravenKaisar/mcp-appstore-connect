import { z } from "zod";
import { APPLE_API_ORIGIN, UPDATE_ANNOTATIONS, toClientPath } from "../types.js";
import { fillId, toItem } from "./factory.js";
import type { WriteToolDefinition } from "./writeFactory.js";

/**
 * Action-style write tools that are not a plain create/update (PRD R2.6).
 * release_app_store_version, start_ci_build_run and ping_webhook come from the generated
 * table (they are POST creates); submit is a PATCH of reviewSubmissions.submitted, so it lives here.
 */

const submitSchema = z.object({
  id: z.string().trim().min(1),
  dryRun: z.boolean().optional()
}).strict();

const SUBMIT_PATH = "/v1/reviewSubmissions/{id}";

export const submitReviewSubmissionTool: WriteToolDefinition = {
  name: "submit_review_submission",
  kind: "write",
  resource: "reviewSubmissions",
  module: "review-submissions",
  operation: "update",
  description:
    "Action: submit a review submission to App Review. Sends PATCH /v1/reviewSubmissions/{id} with submitted: true. " +
    "Add items to the submission first (create_review_submission_item). Set dryRun: true to preview without sending.",
  annotations: { title: "Submit review submission", ...UPDATE_ANNOTATIONS },
  inputSchema: {
    type: "object",
    properties: {
      id: { type: "string", description: "Id of the reviewSubmissions resource to submit." },
      dryRun: { type: "boolean", description: "If true, return the request that would be sent, without sending it." }
    },
    required: ["id"],
    additionalProperties: false
  },
  execute: async (client, args) => {
    const input = submitSchema.parse(args ?? {});
    const path = fillId(SUBMIT_PATH, input.id);
    const body = { data: { type: "reviewSubmissions", id: input.id, attributes: { submitted: true } } };
    if (input.dryRun === true) {
      return { dryRun: true, method: "PATCH", url: `${APPLE_API_ORIGIN}${path}`, body };
    }
    const response = await client.patch(toClientPath(path), body);
    return response?.data && !Array.isArray(response.data) ? { item: toItem(response.data) } : { ok: true };
  }
};

export const WRITE_VERB_TOOLS: WriteToolDefinition[] = [submitReviewSubmissionTool];
