export function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(redactSecrets);
  }

  if (!value || typeof value !== "object") {
    return value;
  }

  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, item]) => [
      key,
      /privateKey|token|authorization|secret|keyId|issuerId/i.test(key)
        ? "[REDACTED]"
        : redactSecrets(item)
    ])
  );
}
