import type { NextFunction, Request, Response } from "express";

export function requireBearerToken(expectedToken: string) {
  return (req: Request, res: Response, next: NextFunction) => {
    const authorization = req.header("authorization") ?? "";
    const token = authorization.startsWith("Bearer ")
      ? authorization.slice("Bearer ".length)
      : "";

    if (!token || token !== expectedToken) {
      console.warn(JSON.stringify({
        event: "mcp_auth_failed",
        reason: token ? "token_mismatch" : "missing_bearer_token",
        path: req.path,
        providedTokenLength: token.length,
        expectedTokenLength: expectedToken.length
      }));
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    next();
  };
}
