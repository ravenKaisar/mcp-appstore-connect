import { createPrivateKey, sign } from "node:crypto";
import type { AppleAccount } from "../config/accounts.js";
import { normalizePrivateKey, validateApplePrivateKey } from "../config/accounts.js";

const APPLE_AUDIENCE = "appstoreconnect-v1";
const JWT_TTL_SECONDS = 19 * 60;
const JWT_REFRESH_SKEW_MS = 60_000;

type CachedJwt = {
  token: string;
  expiresAtMs: number;
};

export class AppleJwtProvider {
  private readonly cache = new Map<string, CachedJwt>();

  getToken(account: AppleAccount): string {
    const cached = this.cache.get(account.id);
    if (cached && cached.expiresAtMs - JWT_REFRESH_SKEW_MS > Date.now()) {
      return cached.token;
    }

    const token = generateAppleJwt(account);
    const payload = decodeJwtPayload(token);
    this.cache.set(account.id, {
      token,
      expiresAtMs: payload.exp * 1000
    });
    return token;
  }

  clear(): void {
    this.cache.clear();
  }
}

export function generateAppleJwt(account: AppleAccount, nowSeconds = Math.floor(Date.now() / 1000)): string {
  const validation = validateApplePrivateKey(account);
  if (!validation.valid) {
    throw new Error(
      `Invalid Apple private key for account "${account.id}". Re-copy the full App Store Connect .p8 key into apple_accounts.json.`
    );
  }

  const header = {
    alg: "ES256",
    kid: account.keyId,
    typ: "JWT"
  };
  const payload = {
    iss: account.issuerId,
    iat: nowSeconds,
    exp: nowSeconds + JWT_TTL_SECONDS,
    aud: APPLE_AUDIENCE
  };
  const signingInput = `${base64UrlJson(header)}.${base64UrlJson(payload)}`;
  const privateKey = createPrivateKey(normalizePrivateKey(account.privateKey));
  const signature = sign("sha256", Buffer.from(signingInput), {
    key: privateKey,
    dsaEncoding: "ieee-p1363"
  });

  return `${signingInput}.${base64Url(signature)}`;
}

function decodeJwtPayload(token: string): { exp: number } {
  const [, encodedPayload] = token.split(".");
  if (!encodedPayload) {
    throw new Error("Failed to create Apple JWT");
  }
  return JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8")) as { exp: number };
}

function base64UrlJson(value: unknown): string {
  return base64Url(Buffer.from(JSON.stringify(value)));
}

function base64Url(value: Buffer): string {
  return value.toString("base64url");
}
