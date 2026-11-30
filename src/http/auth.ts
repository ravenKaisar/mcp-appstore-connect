import type { NextFunction, Request, Response } from "express";
import { resolveUser, type AccessPolicy, type AccessUser } from "../config/accessPolicy.js";

/**
 * Bearer token check for /mcp.
 * - string: the single shared MCP_SERVER_TOKEN (no policy, unchanged behavior).
 * - AccessPolicy: the token must match a user's tokenSha256 (PRD P6); the user lands on res.locals.accessUser.
 * Never logs the token or its hash.
 */
export function requireBearerToken(auth: string | AccessPolicy) {
  return (req: Request, res: Response, next: NextFunction) => {
    const authorization = req.header("authorization") ?? "";
    const token = authorization.startsWith("Bearer ")
      ? authorization.slice("Bearer ".length)
      : "";

    if (typeof auth === "string") {
      if (!token || token !== auth) {
        console.warn(JSON.stringify({
          event: "mcp_auth_failed",
          reason: token ? "token_mismatch" : "missing_bearer_token",
          path: req.path,
          providedTokenLength: token.length,
          expectedTokenLength: auth.length
        }));
        res.status(401).json({ error: "Unauthorized" });
        return;
      }
      next();
      return;
    }

    const user = resolveUser(auth, token);
    if (!user) {
      console.warn(JSON.stringify({
        event: "mcp_auth_failed",
        reason: token ? "unknown_user_token" : "missing_bearer_token",
        path: req.path,
        providedTokenLength: token.length
      }));
      res.status(401).json({ error: "Unauthorized" });
      return;
    }

    res.locals ??= {} as Response["locals"];
    res.locals.accessUser = user;
    next();
  };
}

export function accessUserOf(res: Response): AccessUser | undefined {
  return res.locals?.accessUser as AccessUser | undefined;
}
