import { generateKeyPairSync } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppleJwtProvider, generateAppleJwt } from "../src/apple/jwt.js";
import { APPLE_TOOL_DEFINITIONS, callAppleTool } from "../src/apple/tools/index.js";
import type { AppleApiClient } from "../src/apple/client.js";
import { AppleApiClient as RealAppleApiClient } from "../src/apple/client.js";
import type { AppleAccount } from "../src/config/accounts.js";

const { privateKey } = generateKeyPairSync("ec", {
  namedCurve: "prime256v1",
  privateKeyEncoding: {
    type: "pkcs8",
    format: "pem"
  },
  publicKeyEncoding: {
    type: "spki",
    format: "pem"
  }
});

const account = {
  id: "production",
  keyId: "ABC123DEFG",
  issuerId: "issuer-id",
  privateKey
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("Apple JWT", () => {
  it("generates an ES256 App Store Connect token without exposing the private key", () => {
    const token = generateAppleJwt(account, 1_700_000_000);
    const [header, payload, signature] = token.split(".");

    expect(JSON.parse(Buffer.from(header, "base64url").toString("utf8"))).toEqual({
      alg: "ES256",
      kid: "ABC123DEFG",
      typ: "JWT"
    });
    expect(JSON.parse(Buffer.from(payload, "base64url").toString("utf8"))).toEqual({
      iss: "issuer-id",
      iat: 1_700_000_000,
      exp: 1_700_001_140,
      aud: "appstoreconnect-v1"
    });
    expect(Buffer.from(signature, "base64url")).toHaveLength(64);
    expect(token).not.toContain("PRIVATE KEY");
  });
});

describe("Apple API client", () => {
  it("omits the Accept header when a tool opts out", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ data: [] }), {
      status: 200,
      headers: {
        "content-type": "application/json"
      }
    }));
    vi.stubGlobal("fetch", fetchMock);
    const jwtProvider = new AppleJwtProvider();
    vi.spyOn(jwtProvider, "getToken").mockReturnValue("jwt-token");
    const client = new RealAppleApiClient({ account, jwtProvider });

    await client.get("/apps/1637906029/perfPowerMetrics", {
      "filter[platform]": "IOS"
    }, { accept: null });

    const request = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
    expect(request?.headers).toEqual({
      Authorization: "Bearer jwt-token"
    });
  });
});

describe("manual Apple tools", () => {
  it("does not expose write tools", () => {
    const names = APPLE_TOOL_DEFINITIONS.map((tool) => tool.name);

    expect(names).not.toContain("create_app_store_version");
    expect(names).not.toContain("update_app_store_version_localization");
    expect(names).not.toContain("add_tester_to_beta_group");
  });

  it("rejects bundle IDs where app resource IDs are required", async () => {
    await expect(callAppleTool("get_app_info", fakeClient(), {
      appId: "com.aminapps.LPN023-AISpeakLocal"
    })).rejects.toThrow("not a bundle ID");
  });

  it("requires reportSubType for sales reports before calling Apple", async () => {
    const client = fakeClient();

    await expect(callAppleTool("get_sales_data", client, {
      vendorNumber: "12345678",
      reportType: "SALES",
      frequency: "DAILY",
      reportDate: "2026-09-04"
    })).rejects.toThrow("reportSubType");
    expect(client.download).not.toHaveBeenCalled();
  });

  it("uses the account vendorNumber for sales reports when the request omits it", async () => {
    const client = fakeClient({ vendorNumber: "87654321" });
    vi.mocked(client.download).mockResolvedValueOnce({
      text: "Provider\tUnits\nExample\t3\n",
      contentType: "text/plain",
      byteLength: 25
    });

    await callAppleTool("get_sales_data", client, {
      reportType: "SALES",
      reportSubType: "SUMMARY",
      frequency: "DAILY",
      reportDate: "2026-09-04"
    });

    expect(client.download).toHaveBeenCalledWith("/salesReports", {
      "filter[vendorNumber]": "87654321",
      "filter[reportType]": "SALES",
      "filter[reportSubType]": "SUMMARY",
      "filter[frequency]": "DAILY",
      "filter[reportDate]": "2026-09-04",
      "filter[version]": "1_0"
    });
  });

  it("requires vendorNumber for sales reports when neither request nor account provides one", async () => {
    const client = fakeClient();

    await expect(callAppleTool("get_sales_data", client, {
      reportType: "SALES",
      reportSubType: "SUMMARY",
      frequency: "DAILY",
      reportDate: "2026-09-04"
    })).rejects.toThrow("vendorNumber is required");
    expect(client.download).not.toHaveBeenCalled();
  });

  it("uses the AppAvailabilityV2 territoryAvailabilities relationship", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: { id: "availability-id", type: "appAvailabilities" } });

    await callAppleTool("get_app_availability", client, {
      appId: "1637906029"
    });

    expect(client.get).toHaveBeenCalledWith("/apps/1637906029/appAvailabilityV2", {
      include: "territoryAvailabilities",
      "fields[appAvailabilities]": "availableInNewTerritories,territoryAvailabilities",
      "fields[territoryAvailabilities]": "available,releaseDate,preOrderEnabled,preOrderPublishDate,contentStatuses,territory",
      "limit[territoryAvailabilities]": 50
    });
  });

  it("lists analytics report request IDs through the app relationship endpoint", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool("get_analytics", client, {
      action: "list_report_requests",
      appId: "1637906029",
      limit: 25
    });

    expect(client.get).toHaveBeenCalledWith("/apps/1637906029/analyticsReportRequests", {
      limit: 25
    });
  });

  it("reads analytics report request details by id", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: { id: "request-id", type: "analyticsReportRequests" } });

    await callAppleTool("get_analytics", client, {
      action: "read_report_request",
      reportRequestId: "request-id"
    });

    expect(client.get).toHaveBeenCalledWith("/analyticsReportRequests/request-id", {
      include: "reports",
      "limit[reports]": 50
    });
  });

  it("rejects the removed analytics create action", async () => {
    const client = fakeClient();

    await expect(callAppleTool("get_analytics", client, {
      action: "create_report_request",
      appId: "1637906029"
    })).rejects.toThrow();
    expect(client.get).not.toHaveBeenCalled();
    expect(client.download).not.toHaveBeenCalled();
  });

  it("lists app store versions through the app-scoped endpoint", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool("list_app_store_versions", client, {
      appId: "1637906029",
      platform: "IOS",
      limit: 25
    });

    expect(client.get).toHaveBeenCalledWith("/apps/1637906029/appStoreVersions", {
      limit: 25,
      include: "build,appStoreVersionLocalizations",
      "filter[platform]": "IOS"
    });
  });

  it("lists app-scoped builds without unsupported sort/include parameters", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool("get_builds", client, {
      appId: "1637906029",
      limit: 25
    });

    expect(client.get).toHaveBeenCalledWith("/apps/1637906029/builds", {
      limit: 25
    });
  });

  it("lists beta groups without unsupported include parameters", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool("list_beta_groups", client, {
      appId: "1637906029",
      limit: 25
    });

    expect(client.get).toHaveBeenCalledWith("/apps/1637906029/betaGroups", {
      limit: 25
    });
  });

  it("reads performance metrics without an Accept header and with Apple metric filters", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool("get_perf_power_metrics", client, {
      appId: "1637906029"
    });

    expect(client.get).toHaveBeenCalledWith("/apps/1637906029/perfPowerMetrics", {
      "filter[platform]": "IOS",
      "filter[metricType]": "LAUNCH",
      "filter[deviceType]": "all_iphones"
    }, { accept: null });
  });

  it("requires platform for customer review summarizations", async () => {
    const client = fakeClient();

    await expect(callAppleTool("get_customer_review_summarizations", client, {
      appId: "1637906029"
    })).rejects.toThrow("platform");
    expect(client.get).not.toHaveBeenCalled();
  });

  it("reads customer review summarizations with Apple's required platform filter", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool("get_customer_review_summarizations", client, {
      appId: "1637906029",
      platform: "IOS",
      territory: "USA",
      limit: 25,
      includeTerritory: true
    });

    expect(client.get).toHaveBeenCalledWith("/apps/1637906029/customerReviewSummarizations", {
      limit: 25,
      include: "territory",
      "filter[platform]": "IOS",
      "filter[territory]": "USA"
    });
  });

  it("requires locale and platform for app search keywords", async () => {
    const client = fakeClient();

    await expect(callAppleTool("list_search_keyword_relationships", client, {
      appId: "1637906029"
    })).rejects.toThrow();
    expect(client.get).not.toHaveBeenCalled();
  });

  it("lists app search keywords through the filter-required endpoint", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool("list_search_keyword_relationships", client, {
      appId: "1637906029",
      locale: "en-US",
      platform: "IOS"
    });

    expect(client.get).toHaveBeenCalledWith("/apps/1637906029/searchKeywords", {
      limit: 100,
      "filter[locale]": "en-US",
      "filter[platform]": "IOS"
    });
  });

  it("returns a safe unavailable response when app encryption declarations are not exposed", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockRejectedValueOnce(
      new Error("App Store Connect API error (404): \"relationship 'appEncryptionDeclarations' does not exist\"")
    );

    const result = await callAppleTool("list_app_encryption_declarations", client, {
      appId: "1637906029"
    });

    expect(parseToolJson(result)).toMatchObject({
      available: false,
      retryable: false,
      appId: "1637906029",
      relationship: "appEncryptionDeclarations"
    });
  });

  it("returns a safe unavailable response when no CI product is available", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockRejectedValueOnce(
      new Error("App Store Connect API error (404): \"no resource of type 'apps' with id '1637906029'\"")
    );

    const result = await callAppleTool("get_ci_product", client, {
      appId: "1637906029"
    });

    expect(parseToolJson(result)).toMatchObject({
      available: false,
      retryable: false,
      appId: "1637906029",
      relationship: "ciProduct"
    });
  });

  it("returns a retryable unavailable response for Apple marketplace server errors", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockRejectedValueOnce(
      new Error("App Store Connect API error (500): \"An unexpected error occurred\"")
    );

    const result = await callAppleTool("get_marketplace_search_detail", client, {
      appId: "1637906029"
    });

    expect(parseToolJson(result)).toMatchObject({
      available: false,
      retryable: true,
      appId: "1637906029",
      relationship: "marketplaceSearchDetail"
    });
  });

  it.each([
    ["list_app_in_app_purchases_v2", "/apps/1637906029/inAppPurchasesV2", { limit: 100 }],
    ["list_app_subscription_groups", "/apps/1637906029/subscriptionGroups", { limit: 100 }],
    ["list_pre_release_versions", "/apps/1637906029/preReleaseVersions", { limit: 100 }],
    ["list_app_clips", "/apps/1637906029/appClips", { limit: 100 }],
    ["get_beta_app_review_detail", "/apps/1637906029/betaAppReviewDetail", {}],
    ["list_beta_app_localizations", "/apps/1637906029/betaAppLocalizations", { limit: 100 }],
    ["list_app_custom_product_pages", "/apps/1637906029/appCustomProductPages", { limit: 100 }],
    ["list_app_store_version_experiments", "/apps/1637906029/appStoreVersionExperimentsV2", { limit: 100 }],
    ["list_promoted_purchases", "/apps/1637906029/promotedPurchases", { limit: 100 }],
    ["list_review_submissions", "/apps/1637906029/reviewSubmissions", { limit: 100 }],
    ["list_app_events", "/apps/1637906029/appEvents", { limit: 100 }],
    ["get_subscription_grace_period", "/apps/1637906029/subscriptionGracePeriod", {}],
    ["list_subscription_groups", "/apps/1637906029/subscriptionGroups", { limit: 100 }],
    ["list_beta_feedback_crash_submissions", "/apps/1637906029/betaFeedbackCrashSubmissions", { limit: 100 }],
    ["list_background_assets", "/apps/1637906029/backgroundAssets", { limit: 100 }],
    ["get_alternative_distribution_key", "/apps/1637906029/alternativeDistributionKey", {}],
    ["list_analytics_report_requests", "/apps/1637906029/analyticsReportRequests", { limit: 100 }],
    ["list_webhooks", "/apps/1637906029/webhooks", { limit: 100 }],
    ["get_android_to_ios_app_mapping_details", "/apps/1637906029/androidToIosAppMappingDetails", {}]
  ])("calls %s with the expected app-scoped route", async (toolName, expectedPath, expectedQuery) => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool(toolName, client, {
      appId: "1637906029"
    });

    expect(client.get).toHaveBeenCalledWith(expectedPath, expectedQuery);
  });

  it.each([
    ["list_build_icons", "build-id", "/builds/build-id/icons", { limit: 100 }],
    ["list_in_app_purchase_versions", "iap-id", "https://api.appstoreconnect.apple.com/v2/inAppPurchases/iap-id/versions", { limit: 100 }],
    ["get_in_app_purchase_version", "iap-version-id", "/inAppPurchaseVersions/iap-version-id", {}],
    ["list_in_app_purchase_version_localizations", "iap-version-id", "/inAppPurchaseVersions/iap-version-id/localizations", { limit: 100 }],
    ["get_in_app_purchase", "iap-id", "https://api.appstoreconnect.apple.com/v2/inAppPurchases/iap-id", {}],
    ["list_in_app_purchase_price_points", "iap-id", "https://api.appstoreconnect.apple.com/v2/inAppPurchases/iap-id/pricePoints", { limit: 100 }],
    ["list_in_app_purchase_price_point_equalizations", "price-point-id", "/inAppPurchasePricePoints/price-point-id/equalizations", { limit: 100 }],
    ["get_in_app_purchase_review_screenshot", "iap-id", "https://api.appstoreconnect.apple.com/v2/inAppPurchases/iap-id/appStoreReviewScreenshot", {}],
    ["get_in_app_purchase_content", "iap-id", "https://api.appstoreconnect.apple.com/v2/inAppPurchases/iap-id/content", {}],
    ["get_in_app_purchase_content_detail", "content-id", "/inAppPurchaseContents/content-id", {}],
    ["list_in_app_purchase_available_territories", "availability-id", "/inAppPurchaseAvailabilities/availability-id/availableTerritories", { limit: 100 }],
    ["get_subscription_group", "group-id", "/subscriptionGroups/group-id", {}],
    ["list_subscription_group_subscriptions", "group-id", "/subscriptionGroups/group-id/subscriptions", { limit: 100 }],
    ["list_subscription_group_versions", "group-id", "/subscriptionGroups/group-id/versions", { limit: 100 }],
    ["list_subscription_group_version_localizations", "group-version-id", "/subscriptionGroupVersions/group-version-id/localizations", { limit: 100 }],
    ["get_subscription_group_localization", "localization-id", "https://api.appstoreconnect.apple.com/v2/subscriptionGroupLocalizations/localization-id", {}],
    ["list_subscription_version_localizations", "subscription-version-id", "/subscriptionVersions/subscription-version-id/localizations", { limit: 100 }],
    ["list_subscription_versions", "subscription-id", "/subscriptions/subscription-id/versions", { limit: 100 }],
    ["get_subscription", "subscription-id", "/subscriptions/subscription-id", {}],
    ["get_subscription_localization", "localization-id", "https://api.appstoreconnect.apple.com/v2/subscriptionLocalizations/localization-id", {}],
    ["get_subscription_plan_availability", "availability-id", "/subscriptionPlanAvailabilities/availability-id", {}],
    ["get_subscription_grace_period_by_id", "grace-period-id", "/subscriptionGracePeriods/grace-period-id", {}],
    ["list_subscription_offer_code_prices", "offer-code-id", "/subscriptionOfferCodes/offer-code-id/prices", { limit: 100 }],
    ["get_subscription_offer_code", "offer-code-id", "/subscriptionOfferCodes/offer-code-id", {}],
    ["list_subscription_promotional_offer_prices", "offer-id", "/subscriptionPromotionalOffers/offer-id/prices", { limit: 100 }],
    ["get_subscription_promotional_offer", "offer-id", "/subscriptionPromotionalOffers/offer-id", {}],
    ["get_promoted_purchase", "promoted-purchase-id", "/promotedPurchases/promoted-purchase-id", {}],
    ["get_build_perf_power_metrics", "build-id", "/builds/build-id/perfPowerMetrics", {}],
    ["list_build_diagnostic_signatures", "build-id", "/builds/build-id/diagnosticSignatures", { limit: 100 }],
    ["get_diagnostic_signature_logs", "signature-id", "/diagnosticSignatures/signature-id/logs", { limit: 100 }],
    ["get_app_price_point", "price-point-id", "https://api.appstoreconnect.apple.com/v3/appPricePoints/price-point-id", {}],
    ["list_app_price_point_equalizations", "price-point-id", "https://api.appstoreconnect.apple.com/v3/appPricePoints/price-point-id/equalizations", { limit: 100 }],
    ["get_app_price_schedule", "schedule-id", "/appPriceSchedules/schedule-id", {}],
    ["list_app_price_schedule_automatic_prices", "schedule-id", "/appPriceSchedules/schedule-id/automaticPrices", { limit: 100 }],
    ["get_app_price_schedule_base_territory", "schedule-id", "/appPriceSchedules/schedule-id/baseTerritory", {}],
    ["list_app_price_schedule_manual_prices", "schedule-id", "/appPriceSchedules/schedule-id/manualPrices", { limit: 100 }],
    ["get_app_info_resource", "app-info-id", "/appInfos/app-info-id", {}],
    ["list_app_info_localizations", "app-info-id", "/appInfos/app-info-id/appInfoLocalizations", { limit: 100 }],
    ["get_app_info_primary_category", "app-info-id", "/appInfos/app-info-id/primaryCategory", {}],
    ["get_app_info_secondary_category", "app-info-id", "/appInfos/app-info-id/secondaryCategory", {}],
    ["get_app_info_localization", "localization-id", "/appInfoLocalizations/localization-id", {}],
    ["get_age_rating_declaration", "app-info-id", "/appInfos/app-info-id/ageRatingDeclaration", {}],
    ["get_app_store_version", "version-id", "/appStoreVersions/version-id", {}],
    ["list_app_store_version_localizations", "version-id", "/appStoreVersions/version-id/appStoreVersionLocalizations", { limit: 100 }],
    ["list_app_preview_sets", "localization-id", "/appStoreVersionLocalizations/localization-id/appPreviewSets", { limit: 100 }],
    ["list_app_screenshot_sets", "localization-id", "/appStoreVersionLocalizations/localization-id/appScreenshotSets", { limit: 100 }],
    ["list_localization_search_keywords", "localization-id", "/appStoreVersionLocalizations/localization-id/searchKeywords", { limit: 100 }],
    ["list_app_screenshots", "screenshot-set-id", "/appScreenshotSets/screenshot-set-id/appScreenshots", { limit: 100 }],
    // A/B experiment treatments
    ["list_app_store_version_experiment_treatments", "experiment-id", "https://api.appstoreconnect.apple.com/v2/appStoreVersionExperiments/experiment-id/appStoreVersionExperimentTreatments", { limit: 100 }],
    ["list_experiment_treatment_localizations", "treatment-id", "/appStoreVersionExperimentTreatments/treatment-id/appStoreVersionExperimentTreatmentLocalizations", { limit: 100 }],
    // App Clips
    ["list_app_clip_default_experiences", "clip-id", "/appClips/clip-id/appClipDefaultExperiences", { limit: 100 }],
    ["list_app_clip_advanced_experiences", "clip-id", "/appClips/clip-id/appClipAdvancedExperiences", { limit: 100 }],
    ["get_app_clip_default_experience", "experience-id", "/appClipDefaultExperiences/experience-id", {}],
    ["list_app_clip_default_experience_localizations", "experience-id", "/appClipDefaultExperiences/experience-id/appClipDefaultExperienceLocalizations", { limit: 100 }],
    // Review submission items
    ["list_review_submission_items", "submission-id", "/reviewSubmissions/submission-id/items", { limit: 100 }],
    // App events detail
    ["get_app_event", "event-id", "/appEvents/event-id", {}],
    ["list_app_event_localizations", "event-id", "/appEvents/event-id/localizations", { limit: 100 }],
    // Custom product page versions
    ["list_custom_product_page_versions", "cpp-id", "/appCustomProductPages/cpp-id/appCustomProductPageVersions", { limit: 100 }],
    ["get_custom_product_page_version", "cpp-version-id", "/appCustomProductPageVersions/cpp-version-id", {}],
    ["list_custom_product_page_localizations", "cpp-version-id", "/appCustomProductPageVersions/cpp-version-id/appCustomProductPageLocalizations", { limit: 100 }]
  ])("calls %s with the expected resource route", async (toolName, id, expectedPath, expectedQuery) => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool(toolName, client, { id });

    if (toolName === "get_build_perf_power_metrics") {
      expect(client.get).toHaveBeenCalledWith(expectedPath, expectedQuery, { accept: null });
    } else {
      expect(client.get).toHaveBeenCalledWith(expectedPath, expectedQuery);
    }
  });

  it("passes supported generic query parameters to route tools", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool("list_app_price_points", client, {
      appId: "1637906029",
      limit: 5,
      include: ["territory"],
      filter: {
        territory: ["USA", "CAN"]
      },
      fields: {
        appPricePoints: ["customerPrice", "proceeds", "territory"]
      }
    });

    expect(client.get).toHaveBeenCalledWith("/apps/1637906029/appPricePoints", {
      limit: 5,
      include: "territory",
      "fields[appPricePoints]": "customerPrice,proceeds,territory",
      "filter[territory]": "USA,CAN"
    });
  });

  it("calls collection route tools with optional query parameters", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool("list_users", client, {
      limit: 25,
      fields: {
        users: ["username", "firstName", "lastName"]
      }
    });

    expect(client.get).toHaveBeenCalledWith("/users", {
      limit: 25,
      "fields[users]": "username,firstName,lastName"
    });
  });

  it.each([
    ["list_certificates", "/certificates", { filter: { certificateType: "IOS_DISTRIBUTION" } }, { limit: 100, "filter[certificateType]": "IOS_DISTRIBUTION" }],
    ["list_devices", "/devices", { filter: { platform: "IOS", status: "ENABLED" } }, { limit: 100, "filter[platform]": "IOS", "filter[status]": "ENABLED" }],
    ["list_profiles", "/profiles", { filter: { profileState: "ACTIVE", profileType: "IOS_APP_STORE" } }, { limit: 100, "filter[profileState]": "ACTIVE", "filter[profileType]": "IOS_APP_STORE" }]
  ])("calls %s with filters forwarded to the Apple collection endpoint", async (toolName, expectedPath, args, expectedQuery) => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool(toolName, client, args);

    expect(client.get).toHaveBeenCalledWith(expectedPath, expectedQuery);
  });

  it("lists certificates with default limit when no args are provided", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool("list_certificates", client, {});

    expect(client.get).toHaveBeenCalledWith("/certificates", { limit: 100 });
  });

  it("lists devices with default limit when no args are provided", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool("list_devices", client, {});

    expect(client.get).toHaveBeenCalledWith("/devices", { limit: 100 });
  });

  it("lists profiles with default limit when no args are provided", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool("list_profiles", client, {});

    expect(client.get).toHaveBeenCalledWith("/profiles", { limit: 100 });
  });

  it("downloads raw report route tools with query filters", async () => {
    const client = fakeClient();
    vi.mocked(client.download).mockResolvedValueOnce({
      text: "Provider\tUnits\nExample\t2\n",
      contentType: "text/plain",
      byteLength: 25
    });

    await callAppleTool("download_finance_report", client, {
      filter: {
        vendorNumber: "12345678",
        regionCode: "ZZ",
        reportDate: "2026-09"
      },
      previewRows: 1
    });

    expect(client.download).toHaveBeenCalledWith("/financeReports", {
      "filter[vendorNumber]": "12345678",
      "filter[regionCode]": "ZZ",
      "filter[reportDate]": "2026-09"
    });
  });

  it("reads beta tester usage metrics with Apple's required groupBy default", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool("get_beta_tester_usages", client, {
      appId: "1637906029",
      period: "P30D"
    });

    expect(client.get).toHaveBeenCalledWith("/apps/1637906029/metrics/betaTesterUsages", {
      limit: 100,
      period: "P30D",
      groupBy: "betaTesters"
    });
  });

  it("exposes get_app_crashes in the tool list", () => {
    const names = APPLE_TOOL_DEFINITIONS.map((tool) => tool.name);
    expect(names).toContain("get_app_crashes");
  });

  it("fetches crash diagnostic signatures using an explicit buildId", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({
      data: [
        { id: "sig-1", type: "diagnosticSignatures", attributes: { signature: "EXC_BAD_ACCESS", weight: 42 } }
      ]
    });

    const result = await callAppleTool("get_app_crashes", client, {
      appId: "1637906029",
      buildId: "build-abc",
      diagnosticType: "CRASH",
      limit: 25
    });

    expect(client.get).toHaveBeenCalledTimes(1);
    expect(client.get).toHaveBeenCalledWith("/builds/build-abc/diagnosticSignatures", {
      limit: 25,
      "filter[diagnosticType]": "CRASH"
    });

    const json = parseToolJson(result) as { buildId: string; diagnosticType: string; signatures: unknown[] };
    expect(json.buildId).toBe("build-abc");
    expect(json.diagnosticType).toBe("CRASH");
    expect(json.signatures).toHaveLength(1);
    expect(json.signatures[0]).toMatchObject({ id: "sig-1", signature: "EXC_BAD_ACCESS", weight: 42 });
  });

  it("fetches the latest build automatically when buildId is omitted", async () => {
    const client = fakeClient();
    vi.mocked(client.get)
      .mockResolvedValueOnce({ data: [{ id: "build-latest", type: "builds", attributes: {} }] })
      .mockResolvedValueOnce({ data: [] });

    await callAppleTool("get_app_crashes", client, {
      appId: "1637906029"
    });

    expect(client.get).toHaveBeenNthCalledWith(1, "/apps/1637906029/builds", { limit: 1 });
    expect(client.get).toHaveBeenNthCalledWith(2, "/builds/build-latest/diagnosticSignatures", {
      limit: 100,
      "filter[diagnosticType]": "CRASH"
    });
  });

  it("applies the platform filter when fetching the latest build", async () => {
    const client = fakeClient();
    vi.mocked(client.get)
      .mockResolvedValueOnce({ data: [{ id: "build-ios", type: "builds", attributes: {} }] })
      .mockResolvedValueOnce({ data: [] });

    await callAppleTool("get_app_crashes", client, {
      appId: "1637906029",
      platform: "IOS"
    });

    expect(client.get).toHaveBeenNthCalledWith(1, "/apps/1637906029/builds", {
      limit: 1,
      "filter[platform]": "IOS"
    });
  });

  it("returns unavailable when no builds exist for the app", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    const result = await callAppleTool("get_app_crashes", client, {
      appId: "1637906029"
    });

    expect(client.get).toHaveBeenCalledTimes(1);
    const json = parseToolJson(result) as { available: boolean; relationship: string };
    expect(json.available).toBe(false);
    expect(json.relationship).toBe("diagnosticSignatures");
  });

  it("returns a safe unavailable response when Apple returns 404 for diagnosticSignatures", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockRejectedValueOnce(
      new Error("App Store Connect API error (404): \"no diagnostic data available\"")
    );

    const result = await callAppleTool("get_app_crashes", client, {
      appId: "1637906029",
      buildId: "build-abc"
    });

    const json = parseToolJson(result) as { available: boolean; retryable: boolean; relationship: string };
    expect(json.available).toBe(false);
    expect(json.retryable).toBe(false);
    expect(json.relationship).toBe("diagnosticSignatures");
  });

  it("returns a safe unavailable response when Apple returns 403 for diagnosticSignatures", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockRejectedValueOnce(
      new Error("App Store Connect API error (403): \"Forbidden\"")
    );

    const result = await callAppleTool("get_app_crashes", client, {
      appId: "1637906029",
      buildId: "build-abc"
    });

    const json = parseToolJson(result) as { available: boolean; retryable: boolean };
    expect(json.available).toBe(false);
    expect(json.retryable).toBe(false);
  });

  it("defaults diagnosticType to CRASH when not specified", async () => {
    const client = fakeClient();
    vi.mocked(client.get)
      .mockResolvedValueOnce({ data: [{ id: "build-xyz", type: "builds", attributes: {} }] })
      .mockResolvedValueOnce({ data: [] });

    const result = await callAppleTool("get_app_crashes", client, {
      appId: "1637906029"
    });

    const json = parseToolJson(result) as { diagnosticType: string };
    expect(json.diagnosticType).toBe("CRASH");
  });

  it("rejects bundle IDs for get_app_crashes", async () => {
    await expect(callAppleTool("get_app_crashes", fakeClient(), {
      appId: "com.example.myapp"
    })).rejects.toThrow("not a bundle ID");
  });

  it("supports HANG and DISK_WRITES diagnostic types", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool("get_app_crashes", client, {
      appId: "1637906029",
      buildId: "build-abc",
      diagnosticType: "HANG"
    });

    expect(client.get).toHaveBeenCalledWith("/builds/build-abc/diagnosticSignatures", {
      limit: 100,
      "filter[diagnosticType]": "HANG"
    });
  });
});

function fakeClient(accountOverrides: Partial<AppleAccount> = {}): AppleApiClient {
  return {
    get: vi.fn(),
    download: vi.fn(),
    account: {
      ...account,
      ...accountOverrides
    }
  } as unknown as AppleApiClient;
}

function parseToolJson(result: Awaited<ReturnType<typeof callAppleTool>>): unknown {
  const firstContent = result.content[0];
  if (firstContent.type !== "text") {
    throw new Error(`Expected text content, received ${firstContent.type}.`);
  }
  return JSON.parse(firstContent.text);
}
