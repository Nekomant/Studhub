import { isIP } from "node:net";
import type { Context } from "hono";

export function clientAddress(c: Context, proxy: boolean): string | null {
  // В production единственный вход в API идёт через Caddy.
  const forwarded = proxy ? c.req.header("X-Forwarded-For")?.split(",").at(-1)?.trim() : undefined;
  if (forwarded && isIP(forwarded)) return forwarded;
  return c.env?.incoming?.socket?.remoteAddress ?? null;
}
