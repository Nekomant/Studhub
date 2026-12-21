import { createHash, randomBytes } from "node:crypto";
import type { Context } from "hono";
import { getSignedCookie, setCookie, setSignedCookie } from "hono/cookie";
import { z } from "zod";

export type Profile = {
  provider: "yandex" | "test" | "vk";
  providerUserId: string;
  displayName: string;
  email: string | null;
  avatarUrl?: string | null;
  emailVerified: boolean;
};
export interface Provider {
  name: Profile["provider"];
  authorize(state: string, challenge: string): string;
  exchange(code: string, verifier: string, callback: { state: string; deviceId: string | undefined }): Promise<Profile>;
}
export class ProviderUnavailable extends Error {}
const ttl = 600;
const transaction = z.object({ state: z.string(), verifier: z.string(), until: z.number(), returnTo: z.string() });
const nonce = () => randomBytes(32).toString("base64url");
export const challengeFor = (value: string) => createHash("sha256").update(value).digest("base64url");

function localPath(path: string | undefined) {
  if (!path || path.length > 1024 || !path.startsWith("/") || /^\/[/\\]/.test(path) || /[\p{Cc}]/u.test(path))
    return "/";
  const base = "https://local.invalid";
  const url = new URL(path, base);
  if (url.origin !== base || url.pathname.startsWith("//")) return "/";
  const target = url.pathname + url.search + url.hash;
  return target.length <= 1024 ? target : "/";
}

export function createFlow(provider: Provider, secret: string, admin = false) {
  const key = admin ? `sh_admin_oauth_${provider.name}` : `sh_oauth_${provider.name}`;
  const options = {
    path: `/api/${admin ? "admin/" : ""}v1/auth/${provider.name}/callback`,
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
  } as const;
  return {
    async start(c: Context, now: number) {
      const verifier = nonce(),
        state = nonce();
      const data = { state, verifier, returnTo: localPath(c.req.query("returnTo")), until: now + ttl * 1000 };
      await setSignedCookie(c, key, Buffer.from(JSON.stringify(data)).toString("base64url"), secret, {
        ...options,
        maxAge: ttl,
      });
      return provider.authorize(state, challengeFor(verifier));
    },
    clearCookie(c: Context) {
      setCookie(c, key, "", { ...options, maxAge: 0 });
    },
    async callback(c: Context, now: number) {
      const raw = await getSignedCookie(c, secret, key);
      if (!raw) throw Error("Нет транзакции OAuth");
      const data = transaction.parse(JSON.parse(Buffer.from(raw, "base64url").toString()));
      if (data.until <= now || data.state !== c.req.query("state") || c.req.queries("state")?.length !== 1)
        throw Error("Неверный state");
      if (c.req.query("error") === "access_denied") return null;
      const code = c.req.query("code");
      if (!code || c.req.queries("code")?.length !== 1 || c.req.query("error") !== undefined)
        throw Error("Нет кода OAuth");
      return {
        profile: await provider.exchange(code, data.verifier, {
          state: data.state,
          deviceId: c.req.query("device_id"),
        }),
        returnTo: data.returnTo,
      };
    },
  };
}
