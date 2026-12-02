import { createHash, randomBytes } from "node:crypto";
import { join } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import type { Clock } from "../../platform/clock/index.ts";
import { problemResponse, problemSchema } from "../../platform/errors/problem.ts";
import { authorizationUrl, fetchProfileName, type OAuthPrototypeCredentials, type OAuthProvider } from "./providers.ts";

export type OAuthPrototype = OAuthPrototypeCredentials & { request?: typeof fetch };

const productionOrigin = "https://app.studshub.ru";
const attemptTtl = 10 * 60;
const sessionTtl = 30 * 60;
const sessionCookie = "__Secure-oauth-prototype-session";
const cookieOptions = { httpOnly: true, secure: true, sameSite: "Lax" } as const;

type CallbackFailure = "cancelled" | "missing_cookie" | "invalid_state" | "expired_attempt" | "provider_failed";

const sessionRoute = createRoute({
  method: "get",
  path: "/prototype/session",
  responses: {
    200: {
      description: "Имя в тестовой сессии OAuth",
      content: { "application/json": { schema: z.object({ name: z.string().nullable() }) } },
    },
    404: {
      description: "Прототип выключен",
      content: { "application/problem+json": { schema: problemSchema } },
    },
  },
});

export function oauthPrototypeRoutes(
  config: OAuthPrototype | undefined,
  clock: Clock,
  authPath: string,
  webRoot?: string,
) {
  const routes = new OpenAPIHono();
  if (!config) {
    // Типы клиента генерируются без серверных секретов. Сам маршрут регистрируется только с флагом.
    routes.openAPIRegistry.registerPath(sessionRoute);
    return routes;
  }

  const secret = randomBytes(32).toString("base64url");
  const page = `${authPath}/prototype`;
  const servePage = webRoot ? serveStatic({ path: join(webRoot, page, "index.html") }) : undefined;
  const sessionOptions = { ...cookieOptions, path: page };

  routes.use("*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Robots-Tag", "noindex, nofollow");
  });

  routes.get("/prototype", async (c) => (await servePage?.(c, async () => {})) ?? c.notFound());

  routes.openapi(sessionRoute, async (c) => {
    const session = await getSignedCookie(c, secret, sessionCookie);
    const [expiresAt, ...displayName] = typeof session === "string" ? session.split(":") : [];
    const name = Number(expiresAt) > clock.now().getTime() ? displayName.join(":") : null;
    return c.json({ name }, 200);
  });

  routes.get("/prototype/manifest.webmanifest", (c) =>
    c.json(
      {
        id: page,
        name: "Studhub: проверка входа",
        short_name: "Вход Studhub",
        lang: "ru",
        start_url: page,
        scope: "/",
        display: "standalone",
        background_color: "#f6f2ea",
        theme_color: "#f6f2ea",
        icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }],
      },
      200,
      { "Content-Type": "application/manifest+json" },
    ),
  );

  let minute = -1;
  const requestsByIp = new Map<string, number>();
  for (const route of ["/yandex/start", "/yandex/callback", "/vk/start", "/vk/callback"]) {
    routes.use(route, async (c, next) => {
      const currentMinute = Math.floor(clock.now().getTime() / 60_000);
      if (currentMinute !== minute) {
        requestsByIp.clear();
        minute = currentMinute;
      }
      // В prod порт приложения закрыт, X-Forwarded-For выставляет Caddy.
      const ip = c.req.header("X-Forwarded-For")?.split(",")[0]?.trim() || "local";
      const count = requestsByIp.get(ip);
      if ((count ?? 0) >= 20 || (count === undefined && requestsByIp.size >= 1024)) {
        c.header("Retry-After", "60");
        return problemResponse(c, { status: 429, code: "rate_limited", title: "Слишком много попыток входа" });
      }
      requestsByIp.set(ip, (count ?? 0) + 1);
      await next();
    });
  }

  const providers: readonly OAuthProvider[] = ["yandex", "vk"];
  for (const provider of providers) {
    const callbackPath = `${authPath}/${provider}/callback`;
    const redirectUri = `${productionOrigin}${callbackPath}`;
    const attemptCookie = `__Secure-oauth-prototype-${provider}`;
    const attemptOptions = { ...cookieOptions, path: callbackPath };

    routes.get(`/${provider}/start`, async (c) => {
      const state = randomBytes(32).toString("base64url");
      const verifier = randomBytes(32).toString("base64url");
      const expiresAt = clock.now().getTime() + attemptTtl * 1_000;
      const challenge = createHash("sha256").update(verifier).digest("base64url");
      await setSignedCookie(c, attemptCookie, `${state}.${verifier}.${expiresAt}`, secret, {
        ...attemptOptions,
        maxAge: attemptTtl,
      });
      deleteCookie(c, sessionCookie, sessionOptions);
      return c.redirect(authorizationUrl(provider, config[provider].clientId, redirectUri, state, challenge));
    });

    routes.get(`/${provider}/callback`, async (c) => {
      const fail = (result: CallbackFailure) => {
        // Возврат из PWA мог открыться в браузере, где ещё есть результат предыдущего прогона.
        deleteCookie(c, sessionCookie, sessionOptions);
        return c.redirect(`${page}?result=${result}`);
      };
      const attempt = await getSignedCookie(c, secret, attemptCookie);
      deleteCookie(c, attemptCookie, attemptOptions);
      if (attempt === undefined) return fail("missing_cookie");
      if (attempt === false) return fail("invalid_state");
      const [state, verifier, expiresAt] = attempt.split(".");
      if (!state || !verifier || state !== c.req.query("state")) return fail("invalid_state");
      if (!(Number(expiresAt) > clock.now().getTime())) return fail("expired_attempt");
      if (c.req.query("error") === "access_denied") return fail("cancelled");
      const code = c.req.query("code");
      if (!code || c.req.query("error")) return fail("provider_failed");

      let name: string;
      try {
        name = await fetchProfileName(config.request ?? fetch, config, provider, {
          code,
          redirectUri,
          state,
          verifier,
          deviceId: c.req.query("device_id"),
        });
      } catch {
        // Ответ может содержать персональные данные, токен или код входа.
        return fail("provider_failed");
      }
      const sessionExpiresAt = clock.now().getTime() + sessionTtl * 1_000;
      await setSignedCookie(c, sessionCookie, `${sessionExpiresAt}:${name}`, secret, {
        ...sessionOptions,
        maxAge: sessionTtl,
      });
      return c.redirect(page);
    });
  }

  return routes;
}
