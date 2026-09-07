import type { Tool } from "@modelcontextprotocol/sdk/types.js";

export function addGatewayErrorHint(error: unknown, toolName?: string): string {
  const message = error instanceof Error ? error.message : "Tool call failed.";
  const normalized = message.toLowerCase();
  const hints: string[] = [];

  if (
    normalized.includes("secretorprivatekey") ||
    normalized.includes("asymmetric key") ||
    normalized.includes("jwt generation failed")
  ) {
    hints.push(
      "Gateway hint: this account privateKey is not a valid App Store Connect .p8 EC private key. Re-copy the full .p8 file into /run/secrets/apple_accounts.json, either with escaped newlines or as base64 of the full file."
    );
  }

  if (
    normalized.includes("reportsubtype") ||
    (toolName === "get_sales_data" && normalized.includes("required"))
  ) {
    hints.push(
      "Gateway hint: Apple sales reports require reportSubType and the numeric Vendor Number. Provide vendorNumber in the get_sales_data request or configure vendorNumber for this account in apple_accounts.json."
    );
  }

  if (normalized.includes("get_collection") && normalized.includes("appstoreversions")) {
    hints.push(
      "Gateway hint: list App Store versions through /apps/{appId}/appStoreVersions or /apps/{appId}/relationships/appStoreVersions, not the top-level appStoreVersions collection."
    );
  }

  if (
    normalized.includes("resource not found") ||
    normalized.includes("not found") ||
    normalized.includes("404")
  ) {
    hints.push(
      "Gateway hint: App Store Connect app endpoints expect the numeric App Store Connect app resource id returned by list_apps, not the bundle ID such as com.example.app."
    );
  }

  return [message, ...hints].join("\n\n");
}

export function addGatewayToolDescriptionHint(toolName: string, description: string): string {
  const hints: string[] = [];

  if (toolName === "get_sales_data" || toolName.toLowerCase().includes("sales")) {
    hints.push(
      "Note: Apple sales reports require reportSubType and the numeric Vendor Number. vendorNumber may be passed per request or configured per account."
    );
  }

  return [description, ...hints].join(" ");
}

export function addGatewayInputSchemaHints(inputSchema: ToolInputSchema): ToolInputSchema {
  const cloned = structuredCloneCompatible(inputSchema);
  const properties = cloned.properties;
  if (!properties || typeof properties !== "object") {
    return cloned;
  }

  const appIdProperty = (properties as Record<string, unknown>).appId;
  if (appIdProperty && typeof appIdProperty === "object") {
    const property = appIdProperty as { description?: unknown };
    const existing = typeof property.description === "string" ? property.description : "";
    property.description = appendSentence(
      existing,
      "Use the numeric App Store Connect app resource id returned by list_apps, not the bundle ID."
    );
  }

  return cloned;
}

type ToolInputSchema = Tool["inputSchema"];

function appendSentence(existing: string, sentence: string): string {
  return existing ? `${existing} ${sentence}` : sentence;
}

function structuredCloneCompatible<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
