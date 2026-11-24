import { gunzipSync } from "node:zlib";
import type { AppleAccount } from "../config/accounts.js";
import { redactSecrets } from "../gateway/redact.js";
import { AppleJwtProvider } from "./jwt.js";

const APPLE_API_BASE_URL = "https://api.appstoreconnect.apple.com/v1";

export type QueryParams = Record<string, string | number | boolean | undefined>;

export type AppleResource = {
  id: string;
  type: string;
  attributes?: Record<string, unknown>;
  relationships?: Record<string, unknown>;
};

export type AppleJsonApiResponse = {
  data?: AppleResource | AppleResource[];
  included?: AppleResource[];
  links?: Record<string, unknown>;
  meta?: Record<string, unknown>;
};

type AppleClientOptions = {
  account: AppleAccount;
  jwtProvider: AppleJwtProvider;
};

type RequestOptions = {
  query?: QueryParams;
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
};

type JsonRequestOptions = {
  accept?: string | null;
};

export class AppleApiClient {
  constructor(private readonly options: AppleClientOptions) {}

  get account(): AppleAccount {
    return this.options.account;
  }

  async get(path: string, query?: QueryParams, options: JsonRequestOptions = {}): Promise<AppleJsonApiResponse> {
    return this.requestJson(path, { query, accept: options.accept === null ? null : options.accept ?? "application/json" });
  }

  /** POST a JSON:API body. Never retried: a create is not idempotent. */
  async post(path: string, body: unknown): Promise<AppleJsonApiResponse> {
    return this.requestJson(path, { method: "POST", body, accept: "application/json" });
  }

  /** PATCH a JSON:API body to an instance path (/{type}/{id}). */
  async patch(path: string, body: unknown): Promise<AppleJsonApiResponse> {
    return this.requestJson(path, { method: "PATCH", body, accept: "application/json" });
  }

  /** DELETE an instance (no body) or relationship linkage (JSON:API body). 204 No Content returns {}. */
  async delete(path: string, body?: unknown): Promise<AppleJsonApiResponse> {
    return this.requestJson(path, { method: "DELETE", body, accept: "application/json" });
  }

  async download(path: string, query?: QueryParams): Promise<{ text: string; contentType: string; byteLength: number }> {
    const response = await this.fetchApple(path, {
      query,
      accept: "application/a-gzip, application/octet-stream, text/plain, application/json"
    });

    const buffer = Buffer.from(await response.arrayBuffer());
    const text = maybeGunzip(buffer).toString("utf8");
    return {
      text,
      contentType: response.headers.get("content-type") ?? "application/octet-stream",
      byteLength: buffer.byteLength
    };
  }

  private async requestJson(path: string, options: RequestOptions & { accept: string | null }): Promise<AppleJsonApiResponse> {
    const response = await this.fetchApple(path, {
      ...options
    });

    if (response.status === 204) {
      return {};
    }

    const text = await response.text();
    if (!text.trim()) {
      return {};
    }

    return JSON.parse(text) as AppleJsonApiResponse;
  }

  private async fetchApple(
    path: string,
    options: RequestOptions & { accept: string | null }
  ): Promise<Response> {
    const url = buildAppleUrl(path, options.query);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.options.jwtProvider.getToken(this.options.account)}`
    };
    if (options.accept !== null) {
      headers.Accept = options.accept;
    }
    const hasBody = options.body !== undefined;
    if (hasBody) {
      headers["Content-Type"] = "application/json";
    }

    let response: Response;
    try {
      response = await fetch(url, {
        method: options.method ?? "GET",
        headers,
        ...(hasBody ? { body: JSON.stringify(options.body) } : {})
      });
    } catch (error) {
      throw new Error(`App Store Connect request failed: ${error instanceof Error ? error.message : "network error"}`);
    }

    if (!response.ok) {
      throw await toAppleError(response);
    }

    return response;
  }
}

export class AppleClientManager {
  private readonly jwtProvider = new AppleJwtProvider();
  private readonly clients = new Map<string, AppleApiClient>();

  getClient(account: AppleAccount): AppleApiClient {
    const existing = this.clients.get(account.id);
    if (existing) {
      return existing;
    }

    const client = new AppleApiClient({
      account,
      jwtProvider: this.jwtProvider
    });
    this.clients.set(account.id, client);
    return client;
  }

  clear(): void {
    this.clients.clear();
    this.jwtProvider.clear();
  }
}

export function resourceSummary(resource: AppleResource): Record<string, unknown> {
  return {
    id: resource.id,
    type: resource.type,
    ...(resource.attributes ?? {})
  };
}

export function resourceArray(response: AppleJsonApiResponse): AppleResource[] {
  return Array.isArray(response.data) ? response.data : [];
}

export function singleResource(response: AppleJsonApiResponse): AppleResource {
  if (!response.data || Array.isArray(response.data)) {
    throw new Error("Apple API returned an unexpected response shape.");
  }
  return response.data;
}

function buildAppleUrl(path: string, query?: QueryParams): string {
  const url = new URL(path.startsWith("http") ? path : `${APPLE_API_BASE_URL}${path}`);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value !== undefined) {
      url.searchParams.set(key, String(value));
    }
  }
  return url.toString();
}

async function toAppleError(response: Response): Promise<Error> {
  const contentType = response.headers.get("content-type") ?? "";
  let details = `HTTP ${response.status}`;

  try {
    if (contentType.includes("json")) {
      const body = await response.json() as { errors?: Array<{ code?: string; title?: string; detail?: string }> };
      const errors = body.errors ?? [];
      if (errors.length > 0) {
        details = errors
          .map((error) => [error.code, error.title, error.detail].filter(Boolean).join(": "))
          .join("; ");
      }
    } else {
      const text = await response.text();
      if (text.trim()) {
        details = text.slice(0, 500);
      }
    }
  } catch {
    details = `HTTP ${response.status}`;
  }

  return new Error(`App Store Connect API error (${response.status}): ${JSON.stringify(redactSecrets(details))}`);
}

function maybeGunzip(buffer: Buffer): Buffer {
  if (buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b) {
    return gunzipSync(buffer);
  }
  return buffer;
}
