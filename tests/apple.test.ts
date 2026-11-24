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
  it("marks every create/update tool as a write tool (gated, PRD X1)", () => {
    const byName = new Map(APPLE_TOOL_DEFINITIONS.map((tool) => [tool.name, tool]));

    expect(byName.get("create_app_store_version")?.kind).toBe("write");
    expect(byName.get("update_app_store_version_localization")?.kind).toBe("write");
    expect(byName.get("list_apps")?.kind).toBe("read");
    for (const tool of APPLE_TOOL_DEFINITIONS) {
      if (/^(create|update|delete)_/.test(tool.name)) expect(tool.kind, tool.name).toBe("write");
    }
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
    // App event localization detail
    ["get_app_event_localization", "loc-id", "/appEventLocalizations/loc-id", {}],
    ["list_app_event_screenshots", "loc-id", "/appEventLocalizations/loc-id/appEventScreenshots", { limit: 100 }],
    ["list_app_event_video_clips", "loc-id", "/appEventLocalizations/loc-id/appEventVideoClips", { limit: 100 }],
    // App event media
    ["get_app_event_screenshot", "screenshot-id", "/appEventScreenshots/screenshot-id", {}],
    ["get_app_event_video_clip", "clip-id", "/appEventVideoClips/clip-id", {}],
    // Custom product page versions
    ["get_custom_product_page", "cpp-id", "/appCustomProductPages/cpp-id", {}],
    ["list_custom_product_page_versions", "cpp-id", "/appCustomProductPages/cpp-id/appCustomProductPageVersions", { limit: 100 }],
    ["get_custom_product_page_version", "cpp-version-id", "/appCustomProductPageVersions/cpp-version-id", {}],
    ["list_custom_product_page_localizations", "cpp-version-id", "/appCustomProductPageVersions/cpp-version-id/appCustomProductPageLocalizations", { limit: 100 }],
    // Custom product page localization detail
    ["get_custom_product_page_localization", "cpp-loc-id", "/appCustomProductPageLocalizations/cpp-loc-id", {}],
    ["list_cpp_localization_preview_sets", "cpp-loc-id", "/appCustomProductPageLocalizations/cpp-loc-id/appPreviewSets", { limit: 100 }],
    ["list_cpp_localization_screenshot_sets", "cpp-loc-id", "/appCustomProductPageLocalizations/cpp-loc-id/appScreenshotSets", { limit: 100 }],
    ["list_cpp_localization_search_keywords", "cpp-loc-id", "/appCustomProductPageLocalizations/cpp-loc-id/searchKeywords", { limit: 100 }]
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

describe("Bundle ID tools", () => {
  it("lists bundle IDs via the /bundleIds collection endpoint", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool("list_bundle_ids", client, {});

    expect(client.get).toHaveBeenCalledWith("/bundleIds", { limit: 100 });
  });

  it.each([
    ["get_bundle_id", "bundle-id-1", "/bundleIds/bundle-id-1", {}],
    ["get_bundle_id_app", "bundle-id-1", "/bundleIds/bundle-id-1/app", {}],
    ["list_bundle_id_profiles", "bundle-id-1", "/bundleIds/bundle-id-1/profiles", { limit: 100 }],
    ["list_bundle_id_capabilities", "bundle-id-1", "/bundleIds/bundle-id-1/bundleIdCapabilities", { limit: 100 }]
  ])("calls %s with the expected resource route", async (toolName, id, expectedPath, expectedQuery) => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool(toolName, client, { id });

    expect(client.get).toHaveBeenCalledWith(expectedPath, expectedQuery);
  });

  it("exposes all bundle ID tools in the definition list", () => {
    const names = APPLE_TOOL_DEFINITIONS.map((t) => t.name);
    expect(names).toContain("list_bundle_ids");
    expect(names).toContain("get_bundle_id");
    expect(names).toContain("get_bundle_id_app");
    expect(names).toContain("list_bundle_id_profiles");
    expect(names).toContain("list_bundle_id_capabilities");
  });
});

describe("Xcode Cloud tools", () => {
  it("lists CI products via the /ciProducts collection endpoint", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool("list_ci_products", client, {});

    expect(client.get).toHaveBeenCalledWith("/ciProducts", { limit: 100 });
  });

  it("lists CI macOS versions via the /ciMacOsVersions collection endpoint", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool("list_ci_macos_versions", client, {});

    expect(client.get).toHaveBeenCalledWith("/ciMacOsVersions", { limit: 100 });
  });

  it("lists CI Xcode versions via the /ciXcodeVersions collection endpoint", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool("list_ci_xcode_versions", client, {});

    expect(client.get).toHaveBeenCalledWith("/ciXcodeVersions", { limit: 100 });
  });

  it.each([
    ["get_ci_workflow", "workflow-1", "/ciWorkflows/workflow-1", {}],
    ["list_ci_product_workflows", "product-1", "/ciProducts/product-1/workflows", { limit: 100 }],
    ["list_ci_product_build_runs", "product-1", "/ciProducts/product-1/buildRuns", { limit: 100 }],
    ["get_ci_build_run", "build-run-1", "/ciBuildRuns/build-run-1", {}],
    ["list_ci_build_run_actions", "build-run-1", "/ciBuildRuns/build-run-1/actions", { limit: 100 }],
    ["get_ci_build_action", "action-1", "/ciBuildActions/action-1", {}],
    ["list_ci_build_action_artifacts", "action-1", "/ciBuildActions/action-1/artifacts", { limit: 100 }],
    ["list_ci_build_action_issues", "action-1", "/ciBuildActions/action-1/issues", { limit: 100 }],
    ["list_ci_build_action_test_results", "action-1", "/ciBuildActions/action-1/testResults", { limit: 100 }],
    ["get_ci_artifact", "artifact-1", "/ciArtifacts/artifact-1", {}]
  ])("calls %s with the expected resource route", async (toolName, id, expectedPath, expectedQuery) => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool(toolName, client, { id });

    expect(client.get).toHaveBeenCalledWith(expectedPath, expectedQuery);
  });

  it("exposes all Xcode Cloud tools in the definition list", () => {
    const names = APPLE_TOOL_DEFINITIONS.map((t) => t.name);
    for (const name of [
      "list_ci_products", "get_ci_workflow", "list_ci_product_workflows",
      "list_ci_product_build_runs", "get_ci_build_run", "list_ci_build_run_actions",
      "get_ci_build_action", "list_ci_build_action_artifacts", "list_ci_build_action_issues",
      "list_ci_build_action_test_results", "get_ci_artifact",
      "list_ci_macos_versions", "list_ci_xcode_versions"
    ]) {
      expect(names).toContain(name);
    }
  });
});

describe("SCM provider and repository tools", () => {
  it("lists SCM providers via the /scmProviders collection endpoint", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool("list_scm_providers", client, {});

    expect(client.get).toHaveBeenCalledWith("/scmProviders", { limit: 100 });
  });

  it("lists SCM repositories via the /scmRepositories collection endpoint", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool("list_scm_repositories", client, {});

    expect(client.get).toHaveBeenCalledWith("/scmRepositories", { limit: 100 });
  });

  it.each([
    ["get_scm_provider", "provider-1", "/scmProviders/provider-1", {}],
    ["list_scm_provider_repositories", "provider-1", "/scmProviders/provider-1/repositories", { limit: 100 }],
    ["get_scm_repository", "repo-1", "/scmRepositories/repo-1", {}],
    ["list_scm_repository_git_references", "repo-1", "/scmRepositories/repo-1/gitReferences", { limit: 100 }],
    ["list_scm_repository_pull_requests", "repo-1", "/scmRepositories/repo-1/pullRequests", { limit: 100 }],
    ["get_scm_pull_request", "pr-1", "/scmPullRequests/pr-1", {}],
    ["get_scm_git_reference", "ref-1", "/scmGitReferences/ref-1", {}]
  ])("calls %s with the expected resource route", async (toolName, id, expectedPath, expectedQuery) => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool(toolName, client, { id });

    expect(client.get).toHaveBeenCalledWith(expectedPath, expectedQuery);
  });

  it("exposes all SCM tools in the definition list", () => {
    const names = APPLE_TOOL_DEFINITIONS.map((t) => t.name);
    for (const name of [
      "list_scm_providers", "get_scm_provider", "list_scm_provider_repositories",
      "list_scm_repositories", "get_scm_repository",
      "list_scm_repository_git_references", "list_scm_repository_pull_requests",
      "get_scm_pull_request", "get_scm_git_reference"
    ]) {
      expect(names).toContain(name);
    }
  });
});

describe("Webhook tools", () => {
  it("reads a webhook by id", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: { id: "webhook-1", type: "webhooks" } });

    await callAppleTool("get_webhook", client, { id: "webhook-1" });

    expect(client.get).toHaveBeenCalledWith("/webhooks/webhook-1", {});
  });

  it("lists webhook deliveries by webhook id", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool("list_webhook_deliveries", client, { id: "webhook-1" });

    expect(client.get).toHaveBeenCalledWith("/webhooks/webhook-1/deliveries", { limit: 100 });
  });

  it("exposes get_webhook and list_webhook_deliveries in the definition list", () => {
    const names = APPLE_TOOL_DEFINITIONS.map((t) => t.name);
    expect(names).toContain("get_webhook");
    expect(names).toContain("list_webhook_deliveries");
  });
});

describe("Featuring Nomination tools", () => {
  it("lists nominations via the /nominations collection endpoint", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool("list_nominations", client, {});

    expect(client.get).toHaveBeenCalledWith("/nominations", { limit: 100 });
  });

  it("reads a nomination by id", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: { id: "nom-1", type: "nominations" } });

    await callAppleTool("get_nomination", client, { id: "nom-1" });

    expect(client.get).toHaveBeenCalledWith("/nominations/nom-1", {});
  });

  it("exposes list_nominations and get_nomination in the definition list", () => {
    const names = APPLE_TOOL_DEFINITIONS.map((t) => t.name);
    expect(names).toContain("list_nominations");
    expect(names).toContain("get_nomination");
  });
});

describe("Performance overview and Alternative Distribution tools", () => {
  it("reads performance overview for an app by id", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: {} });

    await callAppleTool("get_app_performance_overview", client, { id: "1637906029" });

    expect(client.get).toHaveBeenCalledWith("/apps/1637906029/performanceOverviews", {});
  });

  it("exposes get_app_performance_overview in the definition list", () => {
    const names = APPLE_TOOL_DEFINITIONS.map((t) => t.name);
    expect(names).toContain("get_app_performance_overview");
  });

  it("lists alternative distribution domains via the collection endpoint", async () => {
    const client = fakeClient();
    vi.mocked(client.get).mockResolvedValueOnce({ data: [] });

    await callAppleTool("list_alternative_distribution_domains", client, {});

    expect(client.get).toHaveBeenCalledWith("/alternativeDistributionDomains", { limit: 100 });
  });

  it("exposes list_alternative_distribution_domains in the definition list", () => {
    const names = APPLE_TOOL_DEFINITIONS.map((t) => t.name);
    expect(names).toContain("list_alternative_distribution_domains");
  });
});

describe("App event tools", () => {
  it("exposes all app event tools in the definition list", () => {
    const names = APPLE_TOOL_DEFINITIONS.map((t) => t.name);
    expect(names).toContain("list_app_events");
    expect(names).toContain("get_app_event");
    expect(names).toContain("list_app_event_localizations");
    expect(names).toContain("get_app_event_localization");
    expect(names).toContain("list_app_event_screenshots");
    expect(names).toContain("list_app_event_video_clips");
    expect(names).toContain("get_app_event_screenshot");
    expect(names).toContain("get_app_event_video_clip");
  });
});

describe("Custom product page tools", () => {
  it("exposes all custom product page tools in the definition list", () => {
    const names = APPLE_TOOL_DEFINITIONS.map((t) => t.name);
    expect(names).toContain("list_app_custom_product_pages");
    expect(names).toContain("get_custom_product_page");
    expect(names).toContain("list_custom_product_page_versions");
    expect(names).toContain("get_custom_product_page_version");
    expect(names).toContain("list_custom_product_page_localizations");
    expect(names).toContain("get_custom_product_page_localization");
    expect(names).toContain("list_cpp_localization_preview_sets");
    expect(names).toContain("list_cpp_localization_screenshot_sets");
    expect(names).toContain("list_cpp_localization_search_keywords");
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
