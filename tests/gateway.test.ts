import { describe, expect, it } from "vitest";
import { addGatewayErrorHint, addGatewayInputSchemaHints } from "../src/gateway/errorHints.js";
import { redactSecrets } from "../src/gateway/redact.js";
import { parseGatewayToolName, toGatewayToolName } from "../src/gateway/toolNames.js";

describe("gateway tool names", () => {
  it("prefixes and parses account-scoped tool names", () => {
    const name = toGatewayToolName("client_a", "list_apps");

    expect(name).toBe("client_a__list_apps");
    expect(parseGatewayToolName(name)).toEqual({
      accountPrefix: "client_a",
      toolName: "list_apps"
    });
  });
});

describe("redactSecrets", () => {
  it("redacts secret-like response fields", () => {
    const redacted = redactSecrets({
      privateKey: "do-not-leak",
      token: "do-not-leak",
      visible: "ok",
      nested: {
        issuerId: "issuer"
      }
    });

    expect(JSON.stringify(redacted)).not.toContain("do-not-leak");
    expect(redacted).toEqual({
      privateKey: "[REDACTED]",
      token: "[REDACTED]",
      visible: "ok",
      nested: {
        issuerId: "[REDACTED]"
      }
    });
  });
});

describe("gateway error hints", () => {
  it("explains invalid ES256 private key errors", () => {
    const message = addGatewayErrorHint(
      new Error("JWT generation failed: secretOrPrivateKey must be an asymmetric key when using ES256")
    );

    expect(message).toContain("not a valid App Store Connect .p8 EC private key");
    expect(message).not.toContain("BEGIN PRIVATE KEY");
  });

  it("explains missing sales report subtype errors", () => {
    const message = addGatewayErrorHint(new Error("Missing required parameter reportSubType"), "get_sales_data");

    expect(message).toContain("Apple sales reports require reportSubType");
    expect(message).toContain("Vendor Number");
  });

  it("explains app resource id lookup failures", () => {
    const message = addGatewayErrorHint(new Error("Resource not found: com.aminapps.LPN023-AISpeakLocal"));

    expect(message).toContain("numeric App Store Connect app resource id");
    expect(message).toContain("not the bundle ID");
  });

  it("explains forbidden top-level app store version collection errors", () => {
    const message = addGatewayErrorHint(
      new Error("The resource 'appStoreVersions' does not allow 'GET_COLLECTION'."),
      "list_app_store_versions"
    );

    expect(message).toContain("/apps/{appId}/appStoreVersions");
    expect(message).toContain("not the top-level appStoreVersions collection");
  });

  it("adds appId schema guidance without mutating upstream schema", () => {
    const inputSchema = {
      type: "object",
      properties: {
        appId: {
          type: "string",
          description: "App ID"
        }
      }
    } as const;

    const withHints = addGatewayInputSchemaHints(inputSchema);

    expect(withHints?.properties).toEqual({
      appId: {
        type: "string",
        description:
          "App ID Use the numeric App Store Connect app resource id returned by list_apps, not the bundle ID."
      }
    });
    expect(inputSchema.properties.appId.description).toBe("App ID");
  });
});
