import { createHash, randomBytes } from "node:crypto";
import type { Context } from "hono";
import { getCookie, setCookie } from "hono/cookie";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import type { AccountsRepository, SessionContext, SessionKind } from "../../modules/accounts/index.ts";
import type { Clock } from "../clock/index.ts";
import { ProblemError } from "../errors/problem.ts";

const DAY = 86_400_000;
const LIFETIME = 90 * DAY;
const COOKIE = "sh_session";
const cookieOptions = { path: "/", httpOnly: true, secure: true, sameSite: "Lax" } as const;
const digest = (token: string) => createHash("sha256").update(token).digest("hex");

export function writeSessionCookie(c: Context, token: string, remainingMs = LIFETIME) {
  setCookie(c, COOKIE, token, { ...cookieOptions, maxAge: Math.ceil(remainingMs / 1000) });
}

export function clearSessionCookie(c: Context) {
  setCookie(c, COOKIE, "", { ...cookieOptions, maxAge: 0 });
}

// Только тестовый маршрут может запросить сессию для нового тестового пользователя.
export async function createSession(
  accounts: AccountsRepository,
  clock: Clock,
  kind: SessionKind,
  owner: { userId: string } | { newTestUser: true },
) {
  const { token, session } = newSession(clock, kind);
  const userId =
    "userId" in owner
      ? await accounts.insertSession(owner.userId, session)
      : await accounts.insertTestUserWithSession(session);
  return { token, userId };
}

export function newSession(clock: Clock, kind: SessionKind) {
  const token = randomBytes(32).toString("base64url");
  const createdAt = clock.now();
  const session = { id: digest(token), kind, createdAt, expiresAt: new Date(createdAt.getTime() + LIFETIME) };
  return { token, session };
}

type SessionEnv = { Variables: { session: SessionContext; accounts: AccountsRepository } };
type AuthDeps = { accounts?: AccountsRepository | undefined; clock: Clock; publicHttps?: boolean | undefined };

export function unauthenticated() {
  return new ProblemError({ status: 401, code: "unauthenticated", title: "Требуется вход" });
}

export function requireSession(deps: AuthDeps, options: { endingSession?: boolean } = {}) {
  return createMiddleware<SessionEnv>(async (c, next) => {
    const authorization = c.req.header("Authorization");
    const kind = authorization === undefined ? "cookie" : "bearer";
    const token = authorization === undefined ? getCookie(c, COOKIE) : /^Bearer +([^\s]+)$/i.exec(authorization)?.[1];
    if (!token) throw unauthenticated();
    const accounts = deps.accounts;
    if (!accounts) throw new Error("Не задан репозиторий пользователей");
    const now = deps.clock.now();
    const id = digest(token);
    const url = new URL(c.req.url);
    // В production Caddy принимает HTTPS и передаёт запрос приложению по HTTP.
    if (deps.publicHttps) url.protocol = "https:";
    const badOrigin =
      kind === "cookie" && !["GET", "HEAD", "OPTIONS"].includes(c.req.method) && c.req.header("Origin") !== url.origin;
    if (badOrigin || options.endingSession) {
      const session = await accounts.findLiveSession(id, kind, now);
      if (!session) throw unauthenticated();
      if (badOrigin) throw new ProblemError({ status: 403, code: "origin_mismatch", title: "Недопустимый Origin" });
      c.set("session", session);
    } else {
      const session = await accounts.touchSession(
        id,
        kind,
        now,
        new Date(now.getTime() + 45 * DAY),
        new Date(now.getTime() + LIFETIME),
      );
      if (!session) throw unauthenticated();
      if (kind === "cookie" && session.expiresAt.getTime() > session.createdAt.getTime() + LIFETIME) {
        // Повторяем текущий срок, если браузер пропустил ответ, который продлил сессию.
        writeSessionCookie(c, token, session.expiresAt.getTime() - now.getTime());
      }
      c.set("session", session);
    }
    c.set("accounts", accounts);
    c.header("Cache-Control", "no-store");
    await next();
  });
}

type WorkspaceContext = Exclude<Awaited<ReturnType<AccountsRepository["workspaceAccess"]>>, string>;

// Подключается после requireSession к маршрутам с параметром workspaceId.
export const requireWorkspace = createMiddleware<{
  Variables: SessionEnv["Variables"] & { workspace: WorkspaceContext };
}>(async (c, next) => {
  const id = z.uuid().safeParse(c.req.param("workspaceId"));
  const access = id.success ? await c.var.accounts.workspaceAccess(c.var.session, id.data) : "not_found";
  if (access === "consent_required") throw new ProblemError({ status: 403, code: access, title: "Требуется согласие" });
  if (access === "not_found") throw new ProblemError({ status: 404, code: access, title: "Кабинет не найден" });
  c.set("workspace", access);
  await next();
});
