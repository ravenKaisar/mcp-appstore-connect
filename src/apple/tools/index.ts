import { z } from "zod";
import type { CallToolResult, Tool } from "@modelcontextprotocol/sdk/types.js";
import type { AppleApiClient, QueryParams } from "../client.js";
import { resourceArray, resourceSummary, singleResource } from "../client.js";
import { READ_ONLY_ANNOTATIONS, type AppleToolDefinition } from "./types.js";
import { manualToolModule } from "./access.js";
import {
  appleApiRequestTool,
  appleApiWriteRequestTool,
  createReadResourceTools,
  createWriteResourceTools
} from "./resources/index.js";

export type { AppleToolDefinition } from "./types.js";

const limitSchema = z.coerce.number().int().min(1).max(200).default(100);
const appIdSchema = z.string().trim().min(1).refine((value) => !looksLikeBundleId(value), {
  message: "appId must be the App Store Connect app resource id returned by list_apps, not a bundle ID."
});

const optionalAppIdSchema = appIdSchema.optional();

const listAppsSchema = z.object({
  limit: limitSchema.optional(),
  bundleId: z.string().trim().min(1).optional()
}).strict();

const appIdOnlySchema = z.object({
  appId: appIdSchema
}).strict();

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
const optionalQuerySchema = z.object({
  limit: limitSchema.optional(),
  include: stringListSchema.optional(),
  fields: z.record(stringListSchema).optional(),
  filter: z.record(queryValueSchema).optional(),
  query: z.record(queryValueSchema).optional()
}).strict();

const appRouteSchema = optionalQuerySchema.extend({
  appId: appIdSchema
}).strict();

const resourceRouteSchema = optionalQuerySchema.extend({
  id: resourceIdSchema
}).strict();

const collectionRouteSchema = optionalQuerySchema;

const reportCollectionSchema = optionalQuerySchema.extend({
  includeRaw: z.boolean().default(false),
  previewRows: z.coerce.number().int().min(0).max(50).default(10)
}).strict();

const getBuildsSchema = z.object({
  appId: optionalAppIdSchema,
  limit: limitSchema.optional()
}).strict();

const listBetaGroupsSchema = z.object({
  appId: optionalAppIdSchema,
  limit: limitSchema.optional()
}).strict();

const customerReviewsSchema = z.object({
  appId: appIdSchema,
  territory: z.string().trim().length(3).optional(),
  limit: limitSchema.optional()
}).strict();

const salesDataSchema = z.object({
  vendorNumber: z.string().trim().min(1).optional(),
  reportType: z.enum([
    "SALES",
    "NEWSSTAND",
    "PRE_ORDER",
    "SUBSCRIPTION",
    "SUBSCRIPTION_EVENT",
    "SUBSCRIBER",
    "INSTALLS",
    "FIRST_ANNUAL",
    "WIN_BACK_ELIGIBILITY",
    "SUBSCRIPTION_OFFER_CODE_REDEMPTION"
  ]),
  reportSubType: z.enum([
    "SUMMARY",
    "DETAILED",
    "SUMMARY_INSTALL_TYPE",
    "SUMMARY_TERRITORY",
    "SUMMARY_CHANNEL"
  ]),
  frequency: z.enum(["DAILY", "WEEKLY", "MONTHLY", "YEARLY"]),
  reportDate: z.string().trim().min(1),
  version: z.string().trim().min(1).default("1_0"),
  includeRaw: z.boolean().default(false),
  previewRows: z.coerce.number().int().min(0).max(50).default(10)
}).strict().superRefine((value, ctx) => {
  const reportDatePatterns: Record<typeof value.frequency, { pattern: RegExp; expectedFormat: string }> = {
    DAILY: { pattern: /^\d{4}-\d{2}-\d{2}$/, expectedFormat: "YYYY-MM-DD" },
    WEEKLY: { pattern: /^\d{4}-\d{2}-\d{2}$/, expectedFormat: "YYYY-MM-DD" },
    MONTHLY: { pattern: /^\d{4}-\d{2}$/, expectedFormat: "YYYY-MM" },
    YEARLY: { pattern: /^\d{4}$/, expectedFormat: "YYYY" }
  };
  const { pattern, expectedFormat } = reportDatePatterns[value.frequency];
  if (!pattern.test(value.reportDate)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["reportDate"],
      message: `reportDate must be ${expectedFormat} for ${value.frequency} frequency reports.`
    });
  }
});

const analyticsSchema = z.object({
  action: z.enum([
    "list_report_requests",
    "read_report_request",
    "list_reports",
    "list_segments",
    "download_segment"
  ]).default("list_report_requests"),
  appId: optionalAppIdSchema,
  reportRequestId: z.string().trim().min(1).optional(),
  reportId: z.string().trim().min(1).optional(),
  segmentUrl: z.string().trim().url().optional(),
  limit: limitSchema.optional()
}).strict();

const betaTesterUsagesSchema = z.object({
  appId: appIdSchema,
  limit: limitSchema.optional(),
  period: z.enum(["P7D", "P30D", "P90D", "P365D"]).optional(),
  betaTesterId: resourceIdSchema.optional(),
  groupByBetaTesters: z.boolean().default(true)
}).strict().superRefine((value, ctx) => {
  if (!value.betaTesterId && !value.groupByBetaTesters) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "Provide betaTesterId or leave groupByBetaTesters enabled."
    });
  }
});

const appCrashesSchema = z.object({
  appId: appIdSchema,
  buildId: z.string().trim().min(1).optional(),
  diagnosticType: z.enum(["CRASH", "DISK_WRITES", "HANG"]).default("CRASH"),
  platform: z.enum(["IOS", "MAC_OS", "TV_OS", "VISION_OS"]).optional(),
  limit: limitSchema.optional()
}).strict();

const listVersionsSchema = z.object({
  appId: appIdSchema,
  limit: limitSchema.optional(),
  platform: z.enum(["IOS", "MAC_OS", "TV_OS", "VISION_OS"]).optional(),
  versionString: z.string().trim().min(1).optional(),
  appStoreState: z.string().trim().min(1).optional()
}).strict();

const platformSchema = z.enum(["IOS", "MAC_OS", "TV_OS", "VISION_OS"]);

const perfPowerMetricsSchema = z.object({
  appId: appIdSchema,
  platform: z.enum(["IOS"]).default("IOS"),
  metricType: z.enum(["DISK", "HANG", "BATTERY", "LAUNCH", "MEMORY", "ANIMATION", "TERMINATION", "STORAGE"]).default("LAUNCH"),
  deviceType: z.enum(["all_iphones", "all_ipads"]).default("all_iphones")
}).strict();

const customerReviewSummarizationsSchema = z.object({
  appId: appIdSchema,
  platform: platformSchema,
  territory: z.string().trim().length(3).optional(),
  limit: limitSchema.optional(),
  includeTerritory: z.boolean().default(false)
}).strict();

const searchKeywordsSchema = z.object({
  appId: appIdSchema,
  locale: z.string().trim().min(2),
  platform: platformSchema,
  limit: limitSchema.optional()
}).strict();

const MANUAL_TOOL_DEFINITIONS: AppleToolDefinition[] = [
  {
    name: "list_apps",
    description: "List apps in this App Store Connect account.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "number", minimum: 1, maximum: 200, description: "Maximum apps to return." },
        bundleId: { type: "string", description: "Optional bundle ID filter, for example com.example.app." }
      }
    },
    execute: async (client, args) => {
      const input = listAppsSchema.parse(args ?? {});
      const response = await client.get("/apps", compactQuery({
        limit: input.limit ?? 100,
        "filter[bundleId]": input.bundleId
      }));
      return resourceArray(response).map(formatApp);
    }
  },
  {
    name: "get_app_info",
    description: "Get app information. appId is the numeric App Store Connect app resource id returned by list_apps.",
    inputSchema: appIdInputSchema(),
    execute: async (client, args) => {
      const input = appIdOnlySchema.parse(args ?? {});
      return formatApp(singleResource(await client.get(`/apps/${encodeURIComponent(input.appId)}`)));
    }
  },
  {
    name: "get_sales_data",
    description: "Download and summarize an App Store Connect Sales and Trends report. Requires reportSubType and Vendor Number.",
    inputSchema: {
      type: "object",
      properties: {
        vendorNumber: { type: "string", description: "Apple Sales and Trends Vendor Number, not issuerId." },
        reportType: { type: "string", enum: ["SALES", "NEWSSTAND", "PRE_ORDER", "SUBSCRIPTION", "SUBSCRIPTION_EVENT", "SUBSCRIBER", "INSTALLS", "FIRST_ANNUAL", "WIN_BACK_ELIGIBILITY", "SUBSCRIPTION_OFFER_CODE_REDEMPTION"] },
        reportSubType: { type: "string", enum: ["SUMMARY", "DETAILED", "SUMMARY_INSTALL_TYPE", "SUMMARY_TERRITORY", "SUMMARY_CHANNEL"] },
        frequency: { type: "string", enum: ["DAILY", "WEEKLY", "MONTHLY", "YEARLY"] },
        reportDate: { type: "string", description: "Report date. Format depends on frequency: YYYY-MM-DD for DAILY/WEEKLY, YYYY-MM for MONTHLY, YYYY for YEARLY." },
        version: { type: "string", description: "Report version, usually 1_0. Some subscription reports use 1_3." },
        includeRaw: { type: "boolean", description: "Include raw report text as base64 in the response." },
        previewRows: { type: "number", minimum: 0, maximum: 50 }
      },
      required: ["reportType", "reportSubType", "frequency", "reportDate"]
    },
    execute: async (client, args) => {
      const input = salesDataSchema.parse(args ?? {});
      const vendorNumber = input.vendorNumber ?? client.account.vendorNumber;
      if (!vendorNumber) {
        throw new Error("vendorNumber is required for get_sales_data unless this Apple account has vendorNumber configured in apple_accounts.json.");
      }
      const download = await client.download("/salesReports", {
        "filter[vendorNumber]": vendorNumber,
        "filter[reportType]": input.reportType,
        "filter[reportSubType]": input.reportSubType,
        "filter[frequency]": input.frequency,
        "filter[reportDate]": input.reportDate,
        "filter[version]": input.version
      });
      const parsed = parseDelimitedReport(download.text, input.previewRows);
      return {
        report: {
          reportType: input.reportType,
          reportSubType: input.reportSubType,
          frequency: input.frequency,
          reportDate: input.reportDate,
          version: input.version
        },
        contentType: download.contentType,
        byteLength: download.byteLength,
        summary: parsed.summary,
        previewRows: parsed.previewRows,
        ...(input.includeRaw ? { rawBase64: Buffer.from(download.text, "utf8").toString("base64") } : {})
      };
    }
  },
  {
    name: "get_analytics",
    description: "Work with App Store Connect analytics report requests, reports, segments, and segment downloads.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list_report_requests", "read_report_request", "list_reports", "list_segments", "download_segment"] },
        appId: { type: "string", description: "Required for list_report_requests." },
        reportRequestId: { type: "string", description: "Required for read_report_request and list_reports." },
        reportId: { type: "string", description: "Required for list_segments." },
        segmentUrl: { type: "string", description: "Required for download_segment." },
        limit: { type: "number", minimum: 1, maximum: 200 }
      }
    },
    execute: async (client, args) => runAnalyticsTool(client, analyticsSchema.parse(args ?? {}))
  },
  {
    name: "get_builds",
    description: "List recent TestFlight builds. appId is optional; if present it must be the app resource id from list_apps.",
    inputSchema: {
      type: "object",
      properties: {
        appId: appIdProperty("Optional app resource id returned by list_apps."),
        limit: { type: "number", minimum: 1, maximum: 200 }
      }
    },
    execute: async (client, args) => {
      const input = getBuildsSchema.parse(args ?? {});
      const response = input.appId
        ? await client.get(`/apps/${encodeURIComponent(input.appId)}/builds`, compactQuery({
          limit: input.limit ?? 100
        }))
        : await client.get("/builds", compactQuery({
          limit: input.limit ?? 100
        }));
      return resourceArray(response).map((build) => ({
        id: build.id,
        type: build.type,
        version: build.attributes?.version,
        buildNumber: build.attributes?.buildNumber,
        uploadedDate: build.attributes?.uploadedDate,
        expirationDate: build.attributes?.expirationDate,
        expired: build.attributes?.expired,
        processingState: build.attributes?.processingState,
        usesNonExemptEncryption: build.attributes?.usesNonExemptEncryption
      }));
    }
  },
  {
    name: "list_app_store_versions",
    description: "List App Store versions for an app resource id returned by list_apps.",
    inputSchema: {
      type: "object",
      properties: {
        appId: appIdProperty(),
        limit: { type: "number", minimum: 1, maximum: 200 },
        platform: { type: "string", enum: ["IOS", "MAC_OS", "TV_OS", "VISION_OS"] },
        versionString: { type: "string" },
        appStoreState: { type: "string" }
      },
      required: ["appId"]
    },
    execute: async (client, args) => {
      const input = listVersionsSchema.parse(args ?? {});
      const response = await client.get(`/apps/${encodeURIComponent(input.appId)}/appStoreVersions`, compactQuery({
        limit: input.limit ?? 100,
        include: "build,appStoreVersionLocalizations",
        "filter[platform]": input.platform,
        "filter[versionString]": input.versionString,
        "filter[appStoreState]": input.appStoreState
      }));
      return {
        versions: resourceArray(response).map(resourceSummary),
        included: response.included?.map(resourceSummary) ?? []
      };
    }
  },
  {
    name: "list_beta_groups",
    description: "List TestFlight beta groups.",
    inputSchema: {
      type: "object",
      properties: {
        appId: appIdProperty("Optional app resource id returned by list_apps."),
        limit: { type: "number", minimum: 1, maximum: 200 }
      }
    },
    execute: async (client, args) => {
      const input = listBetaGroupsSchema.parse(args ?? {});
      const response = input.appId
        ? await client.get(`/apps/${encodeURIComponent(input.appId)}/betaGroups`, compactQuery({
          limit: input.limit ?? 100
        }))
        : await client.get("/betaGroups", compactQuery({
          limit: input.limit ?? 100
        }));
      return resourceArray(response).map(resourceSummary);
    }
  },
  {
    name: "get_customer_reviews",
    description: "List recent customer reviews for an app resource id returned by list_apps.",
    inputSchema: {
      type: "object",
      properties: {
        appId: appIdProperty(),
        territory: { type: "string", description: "Three-letter App Store territory code." },
        limit: { type: "number", minimum: 1, maximum: 200 }
      },
      required: ["appId"]
    },
    execute: async (client, args) => {
      const input = customerReviewsSchema.parse(args ?? {});
      const response = await client.get(`/apps/${encodeURIComponent(input.appId)}/customerReviews`, compactQuery({
        limit: input.limit ?? 100,
        sort: "-createdDate",
        include: "response",
        "filter[territory]": input.territory
      }));
      return {
        reviews: resourceArray(response).map(resourceSummary),
        included: response.included?.map(resourceSummary) ?? []
      };
    }
  },
  {
    name: "get_app_pricing",
    description: "Read the app price schedule for an app resource id returned by list_apps.",
    inputSchema: appIdInputSchema(),
    execute: async (client, args) => {
      const input = appIdOnlySchema.parse(args ?? {});
      return await client.get(`/apps/${encodeURIComponent(input.appId)}/appPriceSchedule`, compactQuery({
        include: "baseTerritory,manualPrices,automaticPrices"
      }));
    }
  },
  createAppRouteTool({
    name: "list_app_price_points",
    path: "appPricePoints",
    description: "List available App Store price points for an app.",
    defaultLimit: 100
  }),
  {
    name: "get_in_app_purchases",
    description: "List in-app purchases for an app resource id returned by list_apps.",
    inputSchema: {
      type: "object",
      properties: {
        appId: appIdProperty(),
        limit: { type: "number", minimum: 1, maximum: 200 }
      },
      required: ["appId"]
    },
    execute: async (client, args) => {
      const input = z.object({ appId: appIdSchema, limit: limitSchema.optional() }).strict().parse(args ?? {});
      const response = await client.get(`/apps/${encodeURIComponent(input.appId)}/inAppPurchasesV2`, {
        limit: input.limit ?? 100
      });
      return resourceArray(response).map(resourceSummary);
    }
  },
  {
    name: "get_app_availability",
    description: "Read App Store availability for an app resource id returned by list_apps.",
    inputSchema: appIdInputSchema(),
    execute: async (client, args) => {
      const input = appIdOnlySchema.parse(args ?? {});
      return await client.get(`/apps/${encodeURIComponent(input.appId)}/appAvailabilityV2`, {
        include: "territoryAvailabilities",
        "fields[appAvailabilities]": "availableInNewTerritories,territoryAvailabilities",
        "fields[territoryAvailabilities]": "available,releaseDate,preOrderEnabled,preOrderPublishDate,contentStatuses,territory",
        "limit[territoryAvailabilities]": 50
      });
    }
  },
  {
    name: "get_app_info_details",
    description: "List app info resources and related metadata for an app resource id returned by list_apps.",
    inputSchema: {
      type: "object",
      properties: {
        appId: appIdProperty(),
        limit: { type: "number", minimum: 1, maximum: 200 }
      },
      required: ["appId"]
    },
    execute: async (client, args) => {
      const input = z.object({ appId: appIdSchema, limit: limitSchema.optional() }).strict().parse(args ?? {});
      const response = await client.get(`/apps/${encodeURIComponent(input.appId)}/appInfos`, {
        limit: input.limit ?? 100,
        include: "appInfoLocalizations,ageRatingDeclaration,primaryCategory,primarySubcategoryOne,primarySubcategoryTwo"
      });
      return {
        appInfos: resourceArray(response).map(resourceSummary),
        included: response.included?.map(resourceSummary) ?? []
      };
    }
  },
  {
    name: "list_app_encryption_declarations",
    description: "List app encryption declarations for an app. Returns a safe unavailable response if Apple reports the relationship is unsupported for the app/account.",
    inputSchema: {
      type: "object",
      properties: {
        appId: appIdProperty(),
        limit: { type: "number", minimum: 1, maximum: 200 }
      },
      required: ["appId"]
    },
    execute: async (client, args) => {
      const input = z.object({ appId: appIdSchema, limit: limitSchema.optional() }).strict().parse(args ?? {});
      try {
        return await client.get(`/apps/${encodeURIComponent(input.appId)}/appEncryptionDeclarations`, {
          limit: input.limit ?? 100
        });
      } catch (error) {
        if (isAppleApiError(error, 404, "appEncryptionDeclarations") || isAppleApiError(error, 403)) {
          return unavailableAppleRelationship(
            input.appId,
            "appEncryptionDeclarations",
            "Apple reported that appEncryptionDeclarations is not available for this app/account, or this API key lacks the required permission."
          );
        }
        throw error;
      }
    }
  },
  {
    name: "get_ci_product",
    description: "Read the Xcode Cloud CI product for an app. Returns a safe unavailable response when the app has no accessible Xcode Cloud product.",
    inputSchema: appIdInputSchema(),
    execute: async (client, args) => {
      const input = appIdOnlySchema.parse(args ?? {});
      try {
        return await client.get(`/apps/${encodeURIComponent(input.appId)}/ciProduct`);
      } catch (error) {
        if (isAppleApiError(error, 404) || isAppleApiError(error, 403)) {
          return unavailableAppleRelationship(
            input.appId,
            "ciProduct",
            "No Xcode Cloud CI product is available for this app/account, or this API key lacks Xcode Cloud access."
          );
        }
        throw error;
      }
    }
  },
  {
    name: "get_perf_power_metrics",
    description: "Read power and performance metrics for an iOS app. Sends Apple's metrics filters and omits the Accept header for this endpoint.",
    inputSchema: {
      type: "object",
      properties: {
        appId: appIdProperty(),
        platform: { type: "string", enum: ["IOS"], description: "Apple currently documents IOS for this endpoint." },
        metricType: { type: "string", enum: ["DISK", "HANG", "BATTERY", "LAUNCH", "MEMORY", "ANIMATION", "TERMINATION", "STORAGE"] },
        deviceType: { type: "string", enum: ["all_iphones", "all_ipads"] }
      },
      required: ["appId"]
    },
    execute: async (client, args) => {
      const input = perfPowerMetricsSchema.parse(args ?? {});
      return await client.get(`/apps/${encodeURIComponent(input.appId)}/perfPowerMetrics`, {
        "filter[platform]": input.platform,
        "filter[metricType]": input.metricType,
        "filter[deviceType]": input.deviceType
      }, { accept: null });
    }
  },
  {
    name: "get_customer_review_summarizations",
    description: "Read customer review summarizations for an app. Apple requires filter[platform].",
    inputSchema: {
      type: "object",
      properties: {
        appId: appIdProperty(),
        platform: { type: "string", enum: ["IOS", "MAC_OS", "TV_OS", "VISION_OS"] },
        territory: { type: "string", description: "Optional three-letter App Store territory code." },
        limit: { type: "number", minimum: 1, maximum: 200 },
        includeTerritory: { type: "boolean", description: "When true, includes related territory resources." }
      },
      required: ["appId", "platform"]
    },
    execute: async (client, args) => {
      const input = customerReviewSummarizationsSchema.parse(args ?? {});
      return await client.get(`/apps/${encodeURIComponent(input.appId)}/customerReviewSummarizations`, compactQuery({
        limit: input.limit ?? 100,
        include: input.includeTerritory ? "territory" : undefined,
        "filter[platform]": input.platform,
        "filter[territory]": input.territory
      }));
    }
  },
  {
    name: "get_marketplace_search_detail",
    description: "Read marketplace search detail for an app. Returns a safe unavailable response if Apple returns its known server-side unexpected error.",
    inputSchema: appIdInputSchema(),
    execute: async (client, args) => {
      const input = appIdOnlySchema.parse(args ?? {});
      try {
        return await client.get(`/apps/${encodeURIComponent(input.appId)}/marketplaceSearchDetail`);
      } catch (error) {
        if (isAppleApiError(error, 500)) {
          return {
            available: false,
            retryable: true,
            appId: input.appId,
            relationship: "marketplaceSearchDetail",
            reason: "Apple returned an unexpected server error for marketplaceSearchDetail. Retry later or verify whether this app is eligible for alternative marketplace search detail."
          };
        }
        throw error;
      }
    }
  },
  {
    name: "list_search_keyword_relationships",
    description: "List search keywords for an app using Apple's app searchKeywords endpoint. Apple requires locale and platform filters.",
    inputSchema: {
      type: "object",
      properties: {
        appId: appIdProperty(),
        locale: { type: "string", description: "Locale filter, for example en-US." },
        platform: { type: "string", enum: ["IOS", "MAC_OS", "TV_OS", "VISION_OS"] },
        limit: { type: "number", minimum: 1, maximum: 200 }
      },
      required: ["appId", "locale", "platform"]
    },
    execute: async (client, args) => {
      const input = searchKeywordsSchema.parse(args ?? {});
      return await client.get(`/apps/${encodeURIComponent(input.appId)}/searchKeywords`, {
        limit: input.limit ?? 100,
        "filter[locale]": input.locale,
        "filter[platform]": input.platform
      });
    }
  },
  ...createAppRouteTools([
    ["list_app_in_app_purchases_v2", "inAppPurchasesV2", "List in-app purchases for an app.", true],
    ["list_app_subscription_groups", "subscriptionGroups", "List subscription groups for an app.", true],
    ["list_subscription_groups", "subscriptionGroups", "List subscription groups for an app.", true],
    ["get_app_subscription_grace_period", "subscriptionGracePeriod", "Read subscription grace period configuration for an app.", false],
    ["get_subscription_grace_period", "subscriptionGracePeriod", "Read subscription grace period configuration for an app.", false],
    ["list_app_promoted_purchases", "promotedPurchases", "List promoted purchases for an app.", true],
    ["list_promoted_purchases", "promotedPurchases", "List promoted purchases for an app.", true],
    ["get_app_perf_power_metrics_raw", "perfPowerMetrics", "Read app power and performance metrics with custom query parameters.", false, null],
    ["list_pre_release_versions", "preReleaseVersions", "List pre-release versions for an app.", true],
    ["list_app_clips", "appClips", "List App Clips for an app.", true],
    ["get_beta_app_review_detail", "betaAppReviewDetail", "Read TestFlight beta app review detail for an app.", false],
    ["list_beta_app_localizations", "betaAppLocalizations", "List beta app localizations for an app.", true],
    ["list_app_custom_product_pages", "appCustomProductPages", "List custom product pages for an app.", true],
    ["list_app_store_version_experiments", "appStoreVersionExperimentsV2", "List App Store version experiments for an app.", true],
    ["list_review_submissions", "reviewSubmissions", "List review submissions for an app.", true],
    ["list_app_events", "appEvents", "List App Store events for an app.", true],
    ["list_beta_feedback_crash_submissions", "betaFeedbackCrashSubmissions", "List TestFlight crash feedback submissions for an app.", true],
    ["list_background_assets", "backgroundAssets", "List background assets for an app.", true],
    ["get_alternative_distribution_key", "alternativeDistributionKey", "Read the alternative distribution key for an app.", false, undefined, true],
    ["list_analytics_report_requests", "analyticsReportRequests", "Read analytics report requests for an app.", true],
    ["list_webhooks", "webhooks", "List webhooks for an app.", true, undefined, true],
    ["get_android_to_ios_app_mapping_details", "androidToIosAppMappingDetails", "Read Android-to-iOS app mapping details for an app.", false, undefined, true]
  ]),
  {
    name: "get_beta_tester_usages",
    description: "Read beta tester usage metrics for an app. Apple requires either groupBy=betaTesters or filter[betaTesters].",
    inputSchema: {
      type: "object",
      properties: {
        appId: appIdProperty(),
        limit: { type: "number", minimum: 1, maximum: 200 },
        period: { type: "string", enum: ["P7D", "P30D", "P90D", "P365D"] },
        betaTesterId: { type: "string", description: "Optional beta tester resource id." },
        groupByBetaTesters: { type: "boolean", description: "When true, sends groupBy=betaTesters. Defaults to true." }
      },
      required: ["appId"]
    },
    execute: async (client, args) => {
      const input = betaTesterUsagesSchema.parse(args ?? {});
      return await client.get(`/apps/${encodeURIComponent(input.appId)}/metrics/betaTesterUsages`, compactQuery({
        limit: input.limit ?? 100,
        period: input.period,
        groupBy: input.groupByBetaTesters ? "betaTesters" : undefined,
        "filter[betaTesters]": input.betaTesterId
      }));
    }
  },
  {
    name: "get_app_crashes",
    description: "Read crash and diagnostic signatures for an app. Fetches the latest build when buildId is omitted. diagnosticType defaults to CRASH. Returns a safe unavailable response on 404 or 403.",
    inputSchema: {
      type: "object",
      properties: {
        appId: appIdProperty(),
        buildId: { type: "string", description: "Optional build resource id. When omitted, the most recent build is used." },
        diagnosticType: { type: "string", enum: ["CRASH", "DISK_WRITES", "HANG"], description: "Diagnostic type filter. Defaults to CRASH." },
        platform: { type: "string", enum: ["IOS", "MAC_OS", "TV_OS", "VISION_OS"], description: "Optional platform filter applied when fetching the latest build." },
        limit: { type: "number", minimum: 1, maximum: 200 }
      },
      required: ["appId"]
    },
    execute: async (client, args) => {
      const input = appCrashesSchema.parse(args ?? {});

      let buildId = input.buildId;
      if (!buildId) {
        const buildsResponse = await client.get(`/apps/${encodeURIComponent(input.appId)}/builds`, compactQuery({
          limit: 1,
          "filter[platform]": input.platform
        }));
        const builds = resourceArray(buildsResponse);
        if (builds.length === 0) {
          return unavailableAppleRelationship(
            input.appId,
            "diagnosticSignatures",
            "No builds found for this app. Upload a build before requesting crash diagnostics."
          );
        }
        buildId = builds[0].id;
      }

      try {
        const signaturesResponse = await client.get(`/builds/${encodeURIComponent(buildId)}/diagnosticSignatures`, compactQuery({
          limit: input.limit ?? 100,
          "filter[diagnosticType]": input.diagnosticType
        }));
        return {
          buildId,
          diagnosticType: input.diagnosticType,
          signatures: resourceArray(signaturesResponse).map(resourceSummary)
        };
      } catch (error) {
        if (isAppleApiError(error, 404) || isAppleApiError(error, 403)) {
          return unavailableAppleRelationship(
            input.appId,
            "diagnosticSignatures",
            `Apple reported that diagnosticSignatures is not available for build ${buildId}, or this API key lacks the required permission.`
          );
        }
        throw error;
      }
    }
  },
  ...createResourceRouteTools([
    ["list_build_icons", "/builds/{id}/icons", "List all icons for a build.", true],
    ["list_in_app_purchase_versions", "https://api.appstoreconnect.apple.com/v2/inAppPurchases/{id}/versions", "List versions for an in-app purchase.", true],
    ["get_in_app_purchase_version", "/inAppPurchaseVersions/{id}", "Read an in-app purchase version.", false],
    ["list_in_app_purchase_version_localizations", "/inAppPurchaseVersions/{id}/localizations", "List localizations for an in-app purchase version.", true],
    ["get_in_app_purchase", "https://api.appstoreconnect.apple.com/v2/inAppPurchases/{id}", "Read in-app purchase information.", false],
    ["list_in_app_purchase_price_points", "https://api.appstoreconnect.apple.com/v2/inAppPurchases/{id}/pricePoints", "List price points for an in-app purchase.", true],
    ["list_in_app_purchase_price_point_equalizations", "/inAppPurchasePricePoints/{id}/equalizations", "List equalizations for an in-app purchase price point.", true],
    ["get_in_app_purchase_review_screenshot", "https://api.appstoreconnect.apple.com/v2/inAppPurchases/{id}/appStoreReviewScreenshot", "Read the App Store review screenshot for an in-app purchase.", false],
    ["get_in_app_purchase_content", "https://api.appstoreconnect.apple.com/v2/inAppPurchases/{id}/content", "Read hosted content relationship for an in-app purchase.", false],
    ["get_in_app_purchase_content_detail", "/inAppPurchaseContents/{id}", "Read in-app purchase content information.", false],
    ["list_in_app_purchase_available_territories", "/inAppPurchaseAvailabilities/{id}/availableTerritories", "List available territories for an in-app purchase availability.", true],
    ["get_subscription_group", "/subscriptionGroups/{id}", "Read subscription group information.", false],
    ["list_subscription_group_subscriptions", "/subscriptionGroups/{id}/subscriptions", "List subscriptions in a subscription group.", true],
    ["list_subscription_group_versions", "/subscriptionGroups/{id}/versions", "List versions for a subscription group.", true],
    ["list_subscription_group_version_localizations", "/subscriptionGroupVersions/{id}/localizations", "List localizations for a subscription group version.", true],
    ["get_subscription_group_localization", "https://api.appstoreconnect.apple.com/v2/subscriptionGroupLocalizations/{id}", "Read subscription group localization information.", false],
    ["list_subscription_version_localizations", "/subscriptionVersions/{id}/localizations", "List localizations for a subscription version.", true],
    ["list_subscription_versions", "/subscriptions/{id}/versions", "List versions for a subscription.", true],
    ["get_subscription", "/subscriptions/{id}", "Read subscription information.", false],
    ["get_subscription_localization", "https://api.appstoreconnect.apple.com/v2/subscriptionLocalizations/{id}", "Read subscription localization information.", false],
    ["get_subscription_plan_availability", "/subscriptionPlanAvailabilities/{id}", "Read subscription plan availability.", false],
    ["get_subscription_grace_period_by_id", "/subscriptionGracePeriods/{id}", "Read subscription grace period information.", false],
    ["list_subscription_offer_code_prices", "/subscriptionOfferCodes/{id}/prices", "List prices for a subscription offer code.", true],
    ["get_subscription_offer_code", "/subscriptionOfferCodes/{id}", "Read subscription offer code information.", false],
    ["list_subscription_promotional_offer_prices", "/subscriptionPromotionalOffers/{id}/prices", "List prices for a subscription promotional offer.", true],
    ["get_subscription_promotional_offer", "/subscriptionPromotionalOffers/{id}", "Read subscription promotional offer information.", false],
    ["get_promoted_purchase", "/promotedPurchases/{id}", "Read promoted purchase information.", false],
    ["get_build_perf_power_metrics", "/builds/{id}/perfPowerMetrics", "Read power and performance metrics for a build.", false, null],
    ["list_build_diagnostic_signatures", "/builds/{id}/diagnosticSignatures", "List diagnostic signatures for a build.", true],
    ["get_diagnostic_signature_logs", "/diagnosticSignatures/{id}/logs", "Read logs for a diagnostic signature.", true],
    ["get_app_price_point", "https://api.appstoreconnect.apple.com/v3/appPricePoints/{id}", "Read an App Store price point.", false],
    ["list_app_price_point_equalizations", "https://api.appstoreconnect.apple.com/v3/appPricePoints/{id}/equalizations", "List price point equalizations.", true],
    ["get_app_price_schedule", "/appPriceSchedules/{id}", "Read an app price schedule by id.", false],
    ["list_app_price_schedule_automatic_prices", "/appPriceSchedules/{id}/automaticPrices", "List automatically generated prices for an app price schedule.", true],
    ["get_app_price_schedule_base_territory", "/appPriceSchedules/{id}/baseTerritory", "Read the base territory for an app price schedule.", false],
    ["list_app_price_schedule_manual_prices", "/appPriceSchedules/{id}/manualPrices", "List manually chosen prices for an app price schedule.", true],
    ["get_app_info_resource", "/appInfos/{id}", "Read an app info resource.", false],
    ["list_app_info_localizations", "/appInfos/{id}/appInfoLocalizations", "List app info localizations.", true],
    ["get_app_info_primary_category", "/appInfos/{id}/primaryCategory", "Read the primary category for an app info resource.", false],
    ["get_app_info_secondary_category", "/appInfos/{id}/secondaryCategory", "Read the secondary category for an app info resource.", false],
    ["get_app_info_localization", "/appInfoLocalizations/{id}", "Read an app info localization.", false],
    ["get_age_rating_declaration", "/appInfos/{id}/ageRatingDeclaration", "Read the age rating declaration for an app info resource.", false],
    ["get_app_store_version", "/appStoreVersions/{id}", "Read an App Store version.", false],
    ["list_app_store_version_localizations", "/appStoreVersions/{id}/appStoreVersionLocalizations", "List localizations for an App Store version.", true],
    ["list_app_preview_sets", "/appStoreVersionLocalizations/{id}/appPreviewSets", "List app preview sets for an App Store version localization.", true],
    ["list_app_screenshot_sets", "/appStoreVersionLocalizations/{id}/appScreenshotSets", "List app screenshot sets for an App Store version localization.", true],
    ["list_localization_search_keywords", "/appStoreVersionLocalizations/{id}/searchKeywords", "List search keywords for an App Store version localization.", true],
    ["list_app_screenshots", "/appScreenshotSets/{id}/appScreenshots", "List screenshots for an app screenshot set.", true],
    // A/B experiment treatments (use experiment id from list_app_store_version_experiments)
    ["list_app_store_version_experiment_treatments", "https://api.appstoreconnect.apple.com/v2/appStoreVersionExperiments/{id}/appStoreVersionExperimentTreatments", "List all treatment variants for an App Store version A/B experiment. Use the experiment id from list_app_store_version_experiments. Treatment attributes include name, appIcon, appIconName, and promotedDate.", true],
    ["list_experiment_treatment_localizations", "/appStoreVersionExperimentTreatments/{id}/appStoreVersionExperimentTreatmentLocalizations", "List all localizations for an App Store version experiment treatment. Use the treatment id from list_app_store_version_experiment_treatments.", true],
    // App Clips — default and advanced experiences (use appClip id from list_app_clips)
    ["list_app_clip_default_experiences", "/appClips/{id}/appClipDefaultExperiences", "List all default App Clip experiences for an App Clip. Use the appClip id from list_app_clips.", true],
    ["list_app_clip_advanced_experiences", "/appClips/{id}/appClipAdvancedExperiences", "List all advanced App Clip experiences for an App Clip. Use the appClip id from list_app_clips.", true],
    ["get_app_clip_default_experience", "/appClipDefaultExperiences/{id}", "Read a specific default App Clip experience.", false],
    ["list_app_clip_default_experience_localizations", "/appClipDefaultExperiences/{id}/appClipDefaultExperienceLocalizations", "List localizations for a default App Clip experience.", true],
    // Review submission items (use reviewSubmission id from list_review_submissions)
    ["list_review_submission_items", "/reviewSubmissions/{id}/items", "List all items in a review submission, such as app versions, custom product pages, in-app events, and experiments bundled for review. Use the reviewSubmission id from list_review_submissions.", true],
    // App events detail (use appEvent id from list_app_events)
    ["get_app_event", "/appEvents/{id}", "Read a specific in-app event including referenceName, badge, eventState, purchaseRequirement, priority, purpose, deepLink, and territorySchedules. Use the event id from list_app_events.", false],
    ["list_app_event_localizations", "/appEvents/{id}/localizations", "List all localizations for a specific in-app event, including locale, name, shortDescription, and longDescription. Use the event id from list_app_events.", true],
    // App event localization detail (use localization id from list_app_event_localizations)
    ["get_app_event_localization", "/appEventLocalizations/{id}", "Read a specific in-app event localization including locale, name, shortDescription, longDescription, and publishedDate. Use the localization id from list_app_event_localizations.", false],
    ["list_app_event_screenshots", "/appEventLocalizations/{id}/appEventScreenshots", "List screenshots for a specific in-app event localization. Use the localization id from list_app_event_localizations.", true],
    ["list_app_event_video_clips", "/appEventLocalizations/{id}/appEventVideoClips", "List video clips for a specific in-app event localization. Use the localization id from list_app_event_localizations.", true],
    // App event media (use id from list_app_event_screenshots / list_app_event_video_clips)
    ["get_app_event_screenshot", "/appEventScreenshots/{id}", "Read a specific in-app event screenshot including fileSize, fileName, sourceFileChecksum, imageAsset, and uploadOperations. Use the screenshot id from list_app_event_screenshots.", false],
    ["get_app_event_video_clip", "/appEventVideoClips/{id}", "Read a specific in-app event video clip including fileSize, fileName, previewFrameTimeCode, videoUrl, and previewImage. Use the video clip id from list_app_event_video_clips.", false],
    // Custom product page versions (use appCustomProductPage id from list_app_custom_product_pages)
    ["get_custom_product_page", "/appCustomProductPages/{id}", "Read a specific custom product page. Use the appCustomProductPage id from list_app_custom_product_pages.", false],
    ["list_custom_product_page_versions", "/appCustomProductPages/{id}/appCustomProductPageVersions", "List all versions for a custom product page. Use the appCustomProductPage id from list_app_custom_product_pages.", true],
    ["get_custom_product_page_version", "/appCustomProductPageVersions/{id}", "Read a specific custom product page version.", false],
    ["list_custom_product_page_localizations", "/appCustomProductPageVersions/{id}/appCustomProductPageLocalizations", "List all localizations for a custom product page version. Use the version id from list_custom_product_page_versions.", true],
    // Custom product page localization detail (use localization id from list_custom_product_page_localizations)
    ["get_custom_product_page_localization", "/appCustomProductPageLocalizations/{id}", "Read a specific custom product page localization including locale, promotionalText, and keywords. Use the localization id from list_custom_product_page_localizations.", false],
    ["list_cpp_localization_preview_sets", "/appCustomProductPageLocalizations/{id}/appPreviewSets", "List app preview sets for a custom product page localization. Use the localization id from list_custom_product_page_localizations.", true],
    ["list_cpp_localization_screenshot_sets", "/appCustomProductPageLocalizations/{id}/appScreenshotSets", "List app screenshot sets for a custom product page localization. Use the localization id from list_custom_product_page_localizations.", true],
    ["list_cpp_localization_search_keywords", "/appCustomProductPageLocalizations/{id}/searchKeywords", "List search keywords for a custom product page localization. Use the localization id from list_custom_product_page_localizations.", true]
  ]),
  createCollectionRouteTool({
    name: "list_users",
    path: "/users",
    description: "List App Store Connect users visible to this API key. Attributes include username, firstName, lastName, email, roles (ADMIN, FINANCE, TECHNICAL, SALES, MARKETING, DEVELOPER, ACCOUNT_HOLDER, READ_ONLY, APP_MANAGER, ACCESS_TO_REPORTS, CUSTOMER_SUPPORT), allAppsVisible, and provisioningAllowed. Supports filter[roles], filter[username], filter[visibleApps], and sort.",
    defaultLimit: 100
  }),
  ...createResourceRouteTools([
    ["get_user", "/users/{id}", "Read a single App Store Connect user by their resource id. Returns attributes including username, firstName, lastName, email, roles, allAppsVisible, and provisioningAllowed.", false],
    ["list_user_visible_apps", "/users/{id}/visibleApps", "List the apps visible to a specific App Store Connect user. Use the user resource id from list_users.", true]
  ]),
  createCollectionRouteTool({
    name: "list_user_invitations",
    path: "/userInvitations",
    description: "List pending App Store Connect user invitations. Attributes include email, firstName, lastName, roles, allAppsVisible, and provisioningAllowed. Supports filter[roles], filter[email], filter[visibleApps], and sort.",
    defaultLimit: 100
  }),
  ...createResourceRouteTools([
    ["get_user_invitation", "/userInvitations/{id}", "Read a single pending App Store Connect user invitation by its resource id. Returns attributes including email, firstName, lastName, roles, allAppsVisible, and provisioningAllowed.", false],
    ["list_user_invitation_visible_apps", "/userInvitations/{id}/visibleApps", "List the apps associated with a specific App Store Connect user invitation. Use the invitation resource id from list_user_invitations.", true]
  ]),
  createCollectionRouteTool({
    name: "list_sandbox_testers",
    path: "/sandboxTesters",
    description: "List sandbox Apple ID testers for this App Store Connect account. Attributes include firstName, lastName, and appleId. Supports filter[firstName], filter[lastName], filter[appleId], and sort.",
    defaultLimit: 100
  }),
  // Bundle IDs
  createCollectionRouteTool({
    name: "list_bundle_ids",
    path: "/bundleIds",
    description: "List bundle IDs registered to this Apple developer account. Attributes include identifier, name, platform (IOS, MAC_OS, UNIVERSAL), and seedId. Supports filter[identifier], filter[name], filter[platform], filter[seedId], and sort.",
    defaultLimit: 100
  }),
  ...createResourceRouteTools([
    ["get_bundle_id", "/bundleIds/{id}", "Read information about a specific bundle ID. Returns identifier, name, platform, and seedId.", false],
    ["get_bundle_id_app", "/bundleIds/{id}/app", "Read the app associated with a specific bundle ID. Use the bundle ID resource id from list_bundle_ids.", false],
    ["list_bundle_id_profiles", "/bundleIds/{id}/profiles", "List provisioning profiles for a specific bundle ID. Use the bundle ID resource id from list_bundle_ids.", true],
    ["list_bundle_id_capabilities", "/bundleIds/{id}/bundleIdCapabilities", "List capabilities enabled for a specific bundle ID. Returns capabilityType and settings.", true]
  ]),
  // Xcode Cloud
  createCollectionRouteTool({
    name: "list_ci_products",
    path: "/ciProducts",
    description: "List Xcode Cloud products. Attributes include name, createdDate, and productType (APP, FRAMEWORK). Supports filter[name].",
    defaultLimit: 100
  }),
  ...createResourceRouteTools([
    ["get_ci_workflow", "/ciWorkflows/{id}", "Read details for a specific Xcode Cloud workflow including actions and start conditions.", false],
    ["list_ci_product_workflows", "/ciProducts/{id}/workflows", "List all Xcode Cloud workflows for a specific product. Use the product id from list_ci_products.", true],
    ["list_ci_product_build_runs", "/ciProducts/{id}/buildRuns", "List all Xcode Cloud build runs for a specific product. Use the product id from list_ci_products.", true],
    ["get_ci_build_run", "/ciBuildRuns/{id}", "Read details for a specific Xcode Cloud build run. Attributes include executionProgress, completionStatus, startedDate, finishedDate, and number.", false],
    ["list_ci_build_run_actions", "/ciBuildRuns/{id}/actions", "List all actions performed in a specific Xcode Cloud build run.", true],
    ["get_ci_build_action", "/ciBuildActions/{id}", "Read details for a specific Xcode Cloud build action.", false],
    ["list_ci_build_action_artifacts", "/ciBuildActions/{id}/artifacts", "List artifacts produced by a specific Xcode Cloud build action.", true],
    ["list_ci_build_action_issues", "/ciBuildActions/{id}/issues", "List issues from a specific Xcode Cloud build action.", true],
    ["list_ci_build_action_test_results", "/ciBuildActions/{id}/testResults", "List test results for a specific Xcode Cloud build action.", true],
    ["get_ci_artifact", "/ciArtifacts/{id}", "Read details for a specific Xcode Cloud artifact including its download URL.", false]
  ]),
  createCollectionRouteTool({
    name: "list_ci_macos_versions",
    path: "/ciMacOsVersions",
    description: "List macOS versions available for Xcode Cloud workflow environment configuration.",
    defaultLimit: 100
  }),
  createCollectionRouteTool({
    name: "list_ci_xcode_versions",
    path: "/ciXcodeVersions",
    description: "List Xcode versions available for Xcode Cloud workflow environment configuration.",
    defaultLimit: 100
  }),
  // SCM providers and repositories (Xcode Cloud source control)
  createCollectionRouteTool({
    name: "list_scm_providers",
    path: "/scmProviders",
    description: "List SCM providers connected to Xcode Cloud such as GitHub, Bitbucket, or GitLab.",
    defaultLimit: 100
  }),
  createCollectionRouteTool({
    name: "list_scm_repositories",
    path: "/scmRepositories",
    description: "List all Git repositories that Xcode Cloud can access. Attributes include httpCloneUrl, sshCloneUrl, and ownerName.",
    defaultLimit: 100
  }),
  ...createResourceRouteTools([
    ["get_scm_provider", "/scmProviders/{id}", "Read details for a specific SCM provider connected to Xcode Cloud.", false],
    ["list_scm_provider_repositories", "/scmProviders/{id}/repositories", "List Git repositories accessible via a specific SCM provider. Use the provider id from list_scm_providers.", true],
    ["get_scm_repository", "/scmRepositories/{id}", "Read details for a specific Git repository that Xcode Cloud can access.", false],
    ["list_scm_repository_git_references", "/scmRepositories/{id}/gitReferences", "List all Git references (branches and tags) for a specific repository. Use the repository id from list_scm_repositories.", true],
    ["list_scm_repository_pull_requests", "/scmRepositories/{id}/pullRequests", "List all pull requests for a specific repository. Use the repository id from list_scm_repositories.", true],
    ["get_scm_pull_request", "/scmPullRequests/{id}", "Read details for a specific pull request including source branch, destination branch, and merge status.", false],
    ["get_scm_git_reference", "/scmGitReferences/{id}", "Read details for a specific Git reference (branch or tag).", false]
  ]),
  // Webhooks (top-level resource)
  ...createResourceRouteTools([
    ["get_webhook", "/webhooks/{id}", "Read configuration details for a specific webhook including URL, secret, and active status. Use the webhook id from list_webhooks.", false],
    ["list_webhook_deliveries", "/webhooks/{id}/deliveries", "List delivery attempts for a specific webhook. Each delivery includes event type, payload, HTTP status, and response body.", true]
  ]),
  // Featuring Nominations
  createCollectionRouteTool({
    name: "list_nominations",
    path: "/nominations",
    description: "List all app featuring nominations submitted to Apple. Attributes include appName, nominationType, requestedTerritory, releaseDate, and submittedDate.",
    defaultLimit: 100
  }),
  ...createResourceRouteTools([
    ["get_nomination", "/nominations/{id}", "Read details for a specific featuring nomination. Use the nomination id from list_nominations.", false],
    ["get_app_performance_overview", "/apps/{id}/performanceOverviews", "Read aggregated performance overview data for an app. Use the app resource id from list_apps.", false]
  ]),
  // Alternative Distribution
  createCollectionRouteTool({
    name: "list_alternative_distribution_domains",
    path: "/alternativeDistributionDomains",
    description: "List alternative distribution domains configured for this Apple developer account. Attributes include domain, referenceName, createdDate, and domainType.",
    defaultLimit: 100
  }),
  createCollectionRouteTool({
    name: "list_certificates",
    path: "/certificates",
    description: "List signing certificates registered in this Apple developer account. Attributes include displayName, name, certificateType (IOS_DISTRIBUTION, IOS_DEVELOPMENT, MAC_APP_DISTRIBUTION, DEVELOPER_ID_APPLICATION, DISTRIBUTION, etc.), expirationDate, serialNumber, and platform. Supports filter[certificateType], filter[displayName], filter[serialNumber], and sort.",
    defaultLimit: 100
  }),
  createCollectionRouteTool({
    name: "list_devices",
    path: "/devices",
    description: "List devices registered to this Apple developer account. Attributes include udid, name, platform, deviceClass (APPLE_WATCH, IPAD, IPHONE, IPOD, APPLE_TV, MAC, VISION_PRO), status (ENABLED, DISABLED), model, and addedDate. Supports filter[platform], filter[status], filter[name], filter[udid], and sort.",
    defaultLimit: 100
  }),
  createCollectionRouteTool({
    name: "list_profiles",
    path: "/profiles",
    description: "List provisioning profiles for this Apple developer account. Attributes include name, uuid, profileType (IOS_APP_DEVELOPMENT, IOS_APP_STORE, IOS_APP_ADHOC, IOS_APP_INHOUSE, MAC_APP_DEVELOPMENT, MAC_APP_STORE, MAC_APP_DIRECT, TVOS_APP_DEVELOPMENT, TVOS_APP_STORE, TVOS_APP_ADHOC, TVOS_APP_INHOUSE, DEVELOPER_ID_APPLICATION), profileState (ACTIVE, INVALID), expirationDate, and platform. Supports filter[name], filter[profileType], filter[profileState], and sort.",
    defaultLimit: 100
  }),
  createReportRouteTool({
    name: "download_finance_report",
    path: "/financeReports",
    description: "Download and summarize an App Store Connect finance report."
  }),
  createReportRouteTool({
    name: "download_sales_report_raw",
    path: "/salesReports",
    description: "Download and summarize an App Store Connect sales report using raw query parameters."
  })
];

/** Names of the hand-written tools that existed before generated read tools (PRD R1.2). */
export const MANUAL_TOOL_NAMES: readonly string[] = MANUAL_TOOL_DEFINITIONS.map((tool) => tool.name);

const READ_TOOLS: AppleToolDefinition[] = [
  ...MANUAL_TOOL_DEFINITIONS,
  ...createReadResourceTools(new Set([...MANUAL_TOOL_NAMES, appleApiRequestTool.name])),
  appleApiRequestTool
].map((tool) => ({
  ...tool,
  kind: "read" as const,
  action: "read" as const,
  module: tool.module ?? manualToolModule(tool.name),
  annotations: { ...READ_ONLY_ANNOTATIONS, ...tool.annotations }
}));

/**
 * Every tool this server exposes:
 * - read: hand-written tools, generated list_* / get_* tools, the apple_api_request GET fallback (readOnlyHint);
 * - write: generated create_* / update_* tools, action verbs, the apple_api_write_request fallback.
 * Write tools are hidden and rejected unless writes are enabled for the account (see mcp/server.ts).
 */
export const APPLE_TOOL_DEFINITIONS: AppleToolDefinition[] = [
  ...READ_TOOLS,
  ...createWriteResourceTools(new Set([...READ_TOOLS.map((tool) => tool.name), appleApiWriteRequestTool.name])).map(
    (tool) => ({ ...tool, action: tool.operation })
  ),
  // Action is resolved per call from method + path (PRD P6, see access.ts resolveWriteRequest).
  { ...appleApiWriteRequestTool, module: "other" }
];

const TOOLS_BY_NAME = new Map(APPLE_TOOL_DEFINITIONS.map((tool) => [tool.name, tool]));

export function findAppleTool(toolName: string): AppleToolDefinition | undefined {
  return TOOLS_BY_NAME.get(toolName);
}

export async function callAppleTool(
  toolName: string,
  client: AppleApiClient,
  args: unknown
): Promise<CallToolResult> {
  const tool = findAppleTool(toolName);
  if (!tool) {
    throw new Error(`Unknown Apple tool: ${toolName}`);
  }

  return {
    content: [
      {
        type: "text",
        text: JSON.stringify(await tool.execute(client, args), null, 2)
      }
    ]
  };
}

async function runAnalyticsTool(
  client: AppleApiClient,
  input: z.infer<typeof analyticsSchema>
): Promise<unknown> {
  switch (input.action) {
    case "list_report_requests": {
      if (!input.appId) {
        throw new Error("appId is required for list_report_requests.");
      }
      return await client.get(`/apps/${encodeURIComponent(input.appId)}/analyticsReportRequests`, {
        limit: input.limit ?? 100
      });
    }
    case "read_report_request": {
      if (!input.reportRequestId) {
        throw new Error("reportRequestId is required for read_report_request.");
      }
      return await client.get(`/analyticsReportRequests/${encodeURIComponent(input.reportRequestId)}`, {
        include: "reports",
        "limit[reports]": 50
      });
    }
    case "list_reports": {
      if (!input.reportRequestId) {
        throw new Error("reportRequestId is required for list_reports.");
      }
      return await client.get(`/analyticsReportRequests/${encodeURIComponent(input.reportRequestId)}/reports`, {
        limit: input.limit ?? 100
      });
    }
    case "list_segments": {
      if (!input.reportId) {
        throw new Error("reportId is required for list_segments.");
      }
      return await client.get(`/analyticsReports/${encodeURIComponent(input.reportId)}/segments`, {
        limit: input.limit ?? 100
      });
    }
    case "download_segment": {
      if (!input.segmentUrl) {
        throw new Error("segmentUrl is required for download_segment.");
      }
      const download = await client.download(input.segmentUrl);
      const parsed = parseDelimitedReport(download.text, 20);
      return {
        contentType: download.contentType,
        byteLength: download.byteLength,
        summary: parsed.summary,
        previewRows: parsed.previewRows
      };
    }
  }
}

function formatApp(resource: { id: string; type: string; attributes?: Record<string, unknown> }) {
  return {
    id: resource.id,
    name: resource.attributes?.name,
    bundleId: resource.attributes?.bundleId,
    sku: resource.attributes?.sku,
    primaryLocale: resource.attributes?.primaryLocale
  };
}

function parseDelimitedReport(text: string, previewLimit: number) {
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const delimiter = lines[0]?.includes("\t") ? "\t" : ",";
  const columns = lines[0]?.split(delimiter) ?? [];
  const rows = lines.slice(1).map((line) => Object.fromEntries(
    line.split(delimiter).map((value, index) => [columns[index] ?? `column_${index + 1}`, value])
  ));
  const numericTotals: Record<string, number> = {};

  for (const row of rows) {
    for (const [key, value] of Object.entries(row)) {
      const numberValue = Number(String(value).replace(/,/g, ""));
      if (Number.isFinite(numberValue) && String(value).trim() !== "") {
        numericTotals[key] = (numericTotals[key] ?? 0) + numberValue;
      }
    }
  }

  return {
    summary: {
      rowCount: rows.length,
      columns,
      numericTotals
    },
    previewRows: rows.slice(0, previewLimit)
  };
}

function appIdInputSchema(): Tool["inputSchema"] {
  return {
    type: "object",
    properties: {
      appId: appIdProperty()
    },
    required: ["appId"]
  };
}

function createAppRouteTools(
  definitions: Array<[name: string, path: string, description: string, hasLimit: boolean, accept?: string | null, gracefulNotAvailable?: boolean]>
): AppleToolDefinition[] {
  return definitions.map(([name, path, description, hasLimit, accept, gracefulNotAvailable]) =>
    createAppRouteTool({
      name,
      path,
      description,
      defaultLimit: hasLimit ? 100 : undefined,
      accept,
      gracefulNotAvailable
    })
  );
}

function createAppRouteTool(options: {
  name: string;
  path: string;
  description: string;
  defaultLimit?: number;
  accept?: string | null;
  gracefulNotAvailable?: boolean;
}): AppleToolDefinition {
  return {
    name: options.name,
    description: `${options.description} appId is the App Store Connect app resource id returned by list_apps.`,
    inputSchema: routeInputSchema("appId", appIdProperty(), Boolean(options.defaultLimit)),
    execute: async (client, args) => {
      const input = appRouteSchema.parse(args ?? {});
      const path = `/apps/${encodeURIComponent(input.appId)}/${options.path}`;
      const query = routeQuery(input, options.defaultLimit);
      const fetchResult = () => options.accept === undefined
        ? client.get(path, query)
        : client.get(path, query, { accept: options.accept });
      if (!options.gracefulNotAvailable) {
        return await fetchResult();
      }
      try {
        return await fetchResult();
      } catch (error) {
        if (isAppleApiError(error, 404) || isAppleApiError(error, 403)) {
          return unavailableAppleRelationship(
            input.appId,
            options.path,
            `Apple reported that ${options.path} is not available for this app/account, or this API key lacks the required permission.`
          );
        }
        throw error;
      }
    }
  };
}

function createResourceRouteTools(
  definitions: Array<[name: string, pathTemplate: string, description: string, hasLimit: boolean, accept?: string | null]>
): AppleToolDefinition[] {
  return definitions.map(([name, pathTemplate, description, hasLimit, accept]) => ({
    name,
    description,
    inputSchema: routeInputSchema("id", {
      type: "string",
      description: "Apple resource id for this endpoint."
    }, hasLimit),
    execute: async (client, args) => {
      const input = resourceRouteSchema.parse(args ?? {});
      const path = buildResourcePath(pathTemplate, input.id);
      const query = routeQuery(input, hasLimit ? 100 : undefined);
      return accept === undefined
        ? await client.get(path, query)
        : await client.get(path, query, { accept });
    }
  }));
}

function createCollectionRouteTool(options: {
  name: string;
  path: string;
  description: string;
  defaultLimit?: number;
}): AppleToolDefinition {
  return {
    name: options.name,
    description: options.description,
    inputSchema: routeInputSchema(undefined, undefined, Boolean(options.defaultLimit)),
    execute: async (client, args) => {
      const input = collectionRouteSchema.parse(args ?? {});
      return await client.get(options.path, routeQuery(input, options.defaultLimit));
    }
  };
}

function createReportRouteTool(options: {
  name: string;
  path: string;
  description: string;
}): AppleToolDefinition {
  return {
    name: options.name,
    description: `${options.description} Pass Apple filter values through filter or query.`,
    inputSchema: {
      ...routeInputSchema(undefined, undefined, false),
      properties: {
        ...routeInputSchema(undefined, undefined, false).properties,
        includeRaw: { type: "boolean", description: "Include raw report text as base64 in the response." },
        previewRows: { type: "number", minimum: 0, maximum: 50 }
      }
    },
    execute: async (client, args) => {
      const input = reportCollectionSchema.parse(args ?? {});
      const download = await client.download(options.path, routeQuery(input));
      const parsed = parseDelimitedReport(download.text, input.previewRows);
      return {
        contentType: download.contentType,
        byteLength: download.byteLength,
        summary: parsed.summary,
        previewRows: parsed.previewRows,
        ...(input.includeRaw ? { rawBase64: Buffer.from(download.text, "utf8").toString("base64") } : {})
      };
    }
  };
}

function routeInputSchema(idName: "appId" | "id" | undefined, idProperty: Record<string, unknown> | undefined, hasLimit: boolean): Tool["inputSchema"] {
  return {
    type: "object",
    properties: {
      ...(idName && idProperty ? { [idName]: idProperty } : {}),
      ...(hasLimit ? { limit: { type: "number", minimum: 1, maximum: 200 } } : {}),
      include: { type: "string", description: "Optional comma-separated include value supported by this Apple endpoint." },
      fields: {
        type: "object",
        description: "Optional object converted to fields[resourceType]=value query parameters."
      },
      filter: {
        type: "object",
        description: "Optional object converted to filter[name]=value query parameters."
      },
      query: {
        type: "object",
        description: "Optional additional Apple query parameters."
      }
    },
    ...(idName ? { required: [idName] } : {})
  };
}

function routeQuery(input: z.infer<typeof optionalQuerySchema>, defaultLimit?: number): QueryParams {
  const query: QueryParams = {
    ...(input.query ? flattenQueryValues(input.query) : {}),
    limit: input.limit ?? defaultLimit,
    include: input.include ? queryValue(input.include) : undefined
  };

  for (const [key, value] of Object.entries(input.fields ?? {})) {
    query[`fields[${key}]`] = queryValue(value);
  }

  for (const [key, value] of Object.entries(input.filter ?? {})) {
    query[`filter[${key}]`] = queryValue(value);
  }

  return compactQuery(query);
}

function flattenQueryValues(values: Record<string, z.infer<typeof queryValueSchema>>): QueryParams {
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, queryValue(value)])
  );
}

function queryValue(value: z.infer<typeof queryValueSchema>): string | number | boolean {
  return Array.isArray(value) ? value.join(",") : value;
}

function buildResourcePath(pathTemplate: string, id: string): string {
  return pathTemplate.replace("{id}", encodeURIComponent(id));
}

function appIdProperty(description = "App Store Connect app resource id returned by list_apps. This is not the bundle ID.") {
  return {
    type: "string",
    description
  };
}

function compactQuery(query: QueryParams): QueryParams {
  return Object.fromEntries(Object.entries(query).filter(([, value]) => value !== undefined));
}

function isAppleApiError(error: unknown, status: number, detailIncludes?: string): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return error.message.includes(`App Store Connect API error (${status})`)
    && (!detailIncludes || error.message.includes(detailIncludes));
}

function unavailableAppleRelationship(appId: string, relationship: string, reason: string) {
  return {
    available: false,
    retryable: false,
    appId,
    relationship,
    reason
  };
}

function looksLikeBundleId(value: string): boolean {
  return /^[A-Za-z][A-Za-z0-9-]*(\.[A-Za-z0-9-]+)+$/.test(value);
}
