import { createHash, randomBytes } from "node:crypto";
import { Hono } from "hono";
import { deleteCookie, getSignedCookie, setSignedCookie } from "hono/cookie";
import { html } from "hono/html";
import type { Clock } from "../../platform/clock/index.ts";
import { problemResponse } from "../../platform/errors/problem.ts";
import { authorizationUrl, fetchProfileName, type OAuthPrototypeCredentials, type OAuthProvider } from "./providers.ts";

export type OAuthPrototype = OAuthPrototypeCredentials & { request?: typeof fetch };

const productionOrigin = "https://app.studshub.ru";
const attemptTtl = 10 * 60;
const sessionTtl = 30 * 60;
const sessionCookie = "__Secure-oauth-prototype-session";
const cookieOptions = { httpOnly: true, secure: true, sameSite: "Lax" } as const;

const results = {
  cancelled: "Вход отменён.",
  missing_cookie: "Браузер вернулся без cookie, с которой начался вход.",
  invalid_state: "Не удалось связать возврат с попыткой входа.",
  expired_attempt: "Время на вход истекло.",
  provider_failed: "Провайдер не подтвердил вход.",
} as const;

export function oauthPrototypeRoutes(config: OAuthPrototype, clock: Clock, authPath: string) {
  const routes = new Hono();
  const secret = randomBytes(32).toString("base64url");
  const page = `${authPath}/prototype`;
  const manifest = `${page}/manifest.webmanifest`;
  const sessionOptions = { ...cookieOptions, path: page };

  routes.use("*", async (c, next) => {
    await next();
    c.header("Cache-Control", "no-store");
    c.header("Referrer-Policy", "no-referrer");
    c.header("X-Robots-Tag", "noindex, nofollow");
  });

  routes.get("/prototype", async (c) => {
    const session = await getSignedCookie(c, secret, sessionCookie);
    const [expiresAt, ...displayName] = typeof session === "string" ? session.split(":") : [];
    const name = Number(expiresAt) > clock.now().getTime() ? displayName.join(":") : "";
    const result = c.req.query("result");
    const error = Object.entries(results).find(([key]) => key === result)?.[1];
    return c.html(html`<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <link rel="manifest" href="${manifest}">
  <link rel="icon" href="/icon.svg">
  <title>Проверка входа Studhub</title>
  <script defer src="${page}/register-sw.js"></script>
</head>
<body>
  <main>
    <h1>Проверка входа Studhub</h1>
    ${error ? html`<p role="status">${error}</p>` : ""}
    ${name ? html`<p>Вы вошли как ${name}</p><p><a href="${page}">Проверить сессию</a></p>` : ""}
    <p><a href="${authPath}/yandex/start">Войти через Яндекс ID</a></p>
    <p><a href="${authPath}/vk/start">Войти через VK ID</a></p>
  </main>
</body>
</html>`);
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

  // Используем тот же service worker и scope, что основное приложение. /api/ исключён из его навигационного кэша.
  routes.get("/prototype/register-sw.js", (c) =>
    c.body('if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});', 200, {
      "Content-Type": "text/javascript; charset=utf-8",
    }),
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
      const fail = (result: keyof typeof results) => {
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
