import { createHmac, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { Context, MiddlewareHandler } from "hono";
import type { Clock } from "../../../platform/clock/index.ts";
import { problemResponse, problemSchema } from "../../../platform/errors/problem.ts";
import { challengeFor, createFlow, type Provider, ProviderUnavailable } from "../../../platform/oauth/index.ts";
import { type VkConfig, vk } from "../../../platform/oauth/vk.ts";
import { type YandexConfig, yandex } from "../../../platform/oauth/yandex.ts";
import { newSession, writeSessionCookie } from "../../../platform/sessions/index.ts";
import type { AccountsRepository } from "../db/repository.ts";

type Options = {
  accounts?: AccountsRepository | undefined;
  clock: Clock;
  publicHttps?: boolean | undefined;
  oauth?: YandexConfig | undefined;
  vk?: VkConfig | undefined;
  test: boolean;
};
// Начальные версии документов. SH-019 использует те же значения при записи согласий.
const versions = { pd_processing: "1", terms: "1" };

function limiter() {
  const counts = new Map<string, number>();
  let window = -1;
  return (c: Context, now: number, proxy: boolean) => {
    const current = Math.floor(now / 60000);
    if (current !== window) {
      counts.clear();
      window = current;
    }
    // В production единственный вход в API идёт через Caddy.
    const forwarded = proxy ? c.req.header("X-Forwarded-For")?.split(",").at(-1)?.trim() : undefined;
    const address = forwarded && isIP(forwarded) ? forwarded : (c.env?.incoming?.socket?.remoteAddress ?? "local");
    const count = counts.get(address) ?? 0;
    if (count >= 20 || (!count && counts.size >= 50000)) return false;
    counts.set(address, count + 1);
    return true;
  };
}

const testProvider: Provider = {
  name: "test",
  authorize(state, challenge) {
    return `/api/v1/auth/test/callback?${new URLSearchParams({ state, code: challenge })}`;
  },
  async exchange(code, verifier) {
    if (code !== challengeFor(verifier)) throw Error("Неверный код");
    return {
      provider: "test",
      providerUserId: "e2e",
      email: null,
      emailVerified: false,
      displayName: "Тестовый преподаватель",
    };
  },
};

export function oauthRoutes(options: Options) {
  const app = new OpenAPIHono({
    defaultHook: (result, c) => {
      if (!result.success) return c.redirect("/login?error=failed", 302);
    },
  });
  const config = options.oauth;
  const secret = config
    ? createHmac("sha256", config.clientSecret).update("studhub/oauth/v1").digest("hex")
    : randomBytes(32).toString("hex");
  const providers = [
    { name: "yandex", id: "Yandex", title: "Яндекс ID", flow: config ? createFlow(yandex(config), secret) : undefined },
    {
      name: "vk",
      id: "Vk",
      title: "VK ID",
      flow: options.vk
        ? createFlow(
            vk(options.vk),
            createHmac("sha256", options.vk.cookieSecret).update("studhub/oauth/vk/v1").digest("hex"),
          )
        : undefined,
    },
  ] as const;
  const test = options.test ? createFlow(testProvider, secret) : undefined;
  for (const action of ["start", "callback"] as const) {
    const allow = limiter();
    const guard =
      (current: ReturnType<typeof createFlow> | undefined): MiddlewareHandler =>
      async (c, next) => {
        // Валидация query может завершить callback до вызова обработчика.
        if (action === "callback") current?.clearCookie(c);
        c.header("Cache-Control", "no-store");
        c.header("Referrer-Policy", "no-referrer");
        if (!allow(c, options.clock.now().getTime(), !!options.publicHttps)) {
          return problemResponse(c, { status: 429, code: "rate_limited", title: "Слишком много запросов" });
        }
        await next();
      };
    function handler(current: ReturnType<typeof createFlow> | undefined) {
      return async (c: Context) => {
        const now = options.clock.now().getTime();
        if (!current || !options.accounts) return c.redirect("/login?error=provider_unavailable", 302);
        try {
          if (action === "start") return c.redirect(await current.start(c, now), 302);
          const result = await current.callback(c, now);
          if (!result) return c.redirect("/login?error=cancelled", 302);
          const { token, session } = newSession(options.clock, "cookie");
          const login = await options.accounts.login(result.profile, session, versions);
          writeSessionCookie(c, token);
          return c.redirect(login.needsConsent ? "/consent" : result.returnTo, 302);
        } catch (error) {
          // Ошибка может содержать URL с кодом, ответ провайдера или параметры SQL.
          return c.redirect(
            error instanceof ProviderUnavailable ? "/login?error=provider_unavailable" : "/login?error=failed",
            302,
          );
        }
      };
    }
    for (const { name, id, title, flow } of providers) {
      const path = `/auth/${name}/${action}` as const;
      // Hono проверяет query после middleware. Неверные запросы тоже расходуют лимит.
      app.use(path, guard(flow));
      const route = createRoute({
        method: "get",
        path,
        operationId: `${action === "start" ? "start" : "finish"}${id}Login`,
        request: {
          query:
            action === "start"
              ? z.object({ returnTo: z.string().optional() })
              : z.object({
                  state: z.string().optional(),
                  code: z.string().optional(),
                  error: z.string().optional(),
                  ...(name === "vk" ? { device_id: z.string().optional() } : {}),
                }),
        },
        responses: {
          302: { description: `Переход к ${title} или обратно в приложение` },
          429: {
            description: "Слишком много запросов",
            content: { "application/problem+json": { schema: problemSchema } },
          },
        },
      });
      app.openapi(route, handler(flow));
    }
    if (test) app.get(`/auth/test/${action}`, guard(test), handler(test));
  }
  return app;
}
