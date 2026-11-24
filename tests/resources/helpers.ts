import { generateKeyPairSync } from "node:crypto";
import { vi } from "vitest";
import { AppleJwtProvider } from "../../src/apple/jwt.js";
import { AppleApiClient } from "../../src/apple/client.js";
import type { AppleAccount } from "../../src/config/accounts.js";

export function testAccount(): AppleAccount {
  const { privateKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" }
  });
  return { id: "production", keyId: "ABC123DEFG", issuerId: "issuer-id", privateKey } as AppleAccount;
}

/** Real AppleApiClient with a stubbed JWT; pair with mockFetch() so no request leaves the process. */
export function realClient(): AppleApiClient {
  const jwtProvider = new AppleJwtProvider();
  vi.spyOn(jwtProvider, "getToken").mockReturnValue("jwt-token");
  return new AppleApiClient({ account: testAccount(), jwtProvider });
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

/** Stubs global fetch with the given responses (last one repeats) and returns the mock. */
export function mockFetch(...responses: Array<() => Response>) {
  const fetchMock = vi.fn();
  responses.forEach((make, index) => {
    if (index === responses.length - 1) fetchMock.mockImplementation(async () => make());
    else fetchMock.mockImplementationOnce(async () => make());
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

export function requestedUrl(fetchMock: ReturnType<typeof vi.fn>, call = 0): URL {
  const input = fetchMock.mock.calls[call]?.[0];
  return new URL(input instanceof Request ? input.url : String(input));
}
