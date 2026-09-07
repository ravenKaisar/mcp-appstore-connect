const TOOL_DELIMITER = "__";

export function toGatewayToolName(accountId: string, toolName: string): string {
  return `${accountId}${TOOL_DELIMITER}${toolName}`;
}

export function parseGatewayToolName(name: string): { accountPrefix: string; toolName: string } | undefined {
  const delimiterIndex = name.indexOf(TOOL_DELIMITER);
  if (delimiterIndex <= 0) {
    return undefined;
  }

  const accountPrefix = name.slice(0, delimiterIndex);
  const toolName = name.slice(delimiterIndex + TOOL_DELIMITER.length);
  if (!accountPrefix || !toolName) {
    return undefined;
  }

  return { accountPrefix, toolName };
}
