import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../../app.ts";
import { createControllableClock } from "../../platform/clock/index.ts";
import { createLogger } from "../../platform/logger/index.ts";

const base = "/api/v1/auth";
const page = `${base}/prototype`;
const origin = "https://app.studshub.ru";
const builtPage = "<!doctype html><title>Экран сборки web</title>";
let webRoot: string;

beforeAll(() => {
  webRoot = mkdtempSync(join(tmpdir(), "oauth-prototype-"));
  const directory = join(webRoot, page);
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "index.html"), builtPage);
});
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));
const yandex = { clientId: "yandex-app", clientSecret: "yandex-secret" };
const vk = { clientId: "12345" };

function setup(enabled = true) {
  const request = vi.fn<typeof fetch>();
  const clock = createControllableClock();
  clock.set(new Date("2026-12-02T00:00:00Z"));
  const app = createApp({
    logger: createLogger({ level: "silent" }),
    checkDb: async () => {},
    clock,
    webRoot,
    oauthPrototype: enabled ? { yandex, vk, request } : undefined,
  });
  return { app, request, clock };
}

function item(headers: Headers, name: string) {
  const header = headers.get(name);
  if (!header) throw new Error(`Нет заголовка ${name}`);
  return header;
}

function cookie(response: Response) {
  return item(response.headers, "set-cookie").split(";")[0] ?? "";
}

async function start(app: ReturnType<typeof createApp>, provider: "yandex" | "vk") {
  const response = await app.request(`${base}/${provider}/start`);
  expect(response.status).toBe(302);
  expect(item(response.headers, "set-cookie")).toMatch(/; Secure;.*HttpOnly|; HttpOnly;.*Secure/);
  expect(item(response.headers, "set-cookie")).toContain("SameSite=Lax");
  expect(response.headers.get("cache-control")).toBe("no-store");
  const url = new URL(item(response.headers, "location"));
  expect(url.searchParams.get("redirect_uri")).toBe(`${origin}${base}/${provider}/callback`);
  const state = url.searchParams.get("state");
  if (!state) throw new Error("Провайдеру не передан state");
  return { url, state, cookie: cookie(response) };
}

describe("SH-013: прототип OAuth для проверки сессии", () => {
  it("выключает страницу, manifest и маршруты провайдеров при выключенном флаге", async () => {
    const { app } = setup(false);
    for (const path of [
      page,
      `${page}/index.html`,
      `${page}/session`,
      `${page}/manifest.webmanifest`,
      `${base}/yandex/start`,
      `${base}/vk/callback`,
    ]) {
      expect((await app.request(path)).status).toBe(404);
    }
  });

  it("открывает тестовую страницу по стартовому адресу установленной PWA", async () => {
    const { app } = setup();
    const response = await app.request(page);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.text()).toBe(builtPage);
    expect((await app.request(`${page}/index.html`)).status).toBe(404);

    const session = await app.request(`${page}/session`);
    expect(session.status).toBe(200);
    expect(session.headers.get("cache-control")).toBe("no-store");
    expect(await session.json()).toEqual({ name: null });

    const manifest = await app.request(`${page}/manifest.webmanifest`);
    expect(await manifest.json()).toMatchObject({ start_url: page, scope: "/", display: "standalone" });
  });

  it("обменивает код Яндекс ID с PKCE и восстанавливает сессию после обновления", async () => {
    const { app, request } = setup();
    const attempt = await start(app, "yandex");
    expect(attempt.url.origin).toBe("https://oauth.yandex.ru");
    expect(attempt.url.searchParams.get("code_challenge_method")).toBe("S256");
    request
      .mockResolvedValueOnce(Response.json({ access_token: "yandex-access-token" }))
      .mockResolvedValueOnce(Response.json({ real_name: "<Анна>" }));
    const response = await app.request(`${base}/yandex/callback?code=yandex-code&state=${attempt.state}`, {
      headers: { cookie: attempt.cookie },
    });

    expect(response.headers.get("location")).toBe(page);
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    const exchange = request.mock.calls[0];
    const form = exchange?.[1]?.body;
    if (!(form instanceof URLSearchParams)) throw new Error("В запросе токена нет формы");
    expect(form.get("client_secret")).toBe(yandex.clientSecret);
    expect(form.get("code")).toBe("yandex-code");
    expect(
      createHash("sha256")
        .update(form.get("code_verifier") ?? "")
        .digest("base64url"),
    ).toBe(attempt.url.searchParams.get("code_challenge"));
    expect(request.mock.calls[1]?.[1]?.headers).toMatchObject({ Authorization: "OAuth yandex-access-token" });
    const session = response.headers.getSetCookie().find((header) => header.includes("oauth-prototype-session="));
    if (!session) throw new Error("Прототип не создал сессию");
    for (const suffix of ["", "?result=success"]) {
      const current = await app.request(`${page}/session${suffix}`, {
        headers: { cookie: session.split(";")[0] ?? "" },
      });
      expect(current.status).toBe(200);
      expect(current.headers.get("content-type")).toContain("application/json");
      expect(await current.json()).toEqual({ name: "<Анна>" });
    }
  });

  it("передаёт VK ID device_id и подтверждает возврат с тем же state", async () => {
    const { app, request } = setup();
    const attempt = await start(app, "vk");
    expect(attempt.url.origin).toBe("https://id.vk.ru");
    request
      .mockResolvedValueOnce(Response.json({ state: attempt.state, access_token: "vk-access-token" }))
      .mockResolvedValueOnce(Response.json({ user: { first_name: "Анна", last_name: "Петрова" } }));
    const response = await app.request(`${base}/vk/callback?code=vk-code&device_id=vk-device&state=${attempt.state}`, {
      headers: { cookie: attempt.cookie },
    });

    expect(response.headers.get("location")).toBe(page);
    const tokenRequest = new URL(String(request.mock.calls[0]?.[0]));
    expect(tokenRequest.pathname).toBe("/oauth2/auth");
    expect(tokenRequest.searchParams.get("device_id")).toBe("vk-device");
    expect(tokenRequest.searchParams.get("state")).toBe(attempt.state);
    expect(tokenRequest.searchParams.get("code")).toBeNull();
    expect(String(request.mock.calls[1]?.[1]?.body)).toBe("access_token=vk-access-token");
  });

  it("различает потерю cookie, неверный state и истёкшую попытку без обмена кода", async () => {
    const { app, request, clock } = setup();
    const attempt = await start(app, "yandex");
    const callback = `${base}/yandex/callback?code=yandex-code`;
    const missingCookie = await app.request(`${callback}&state=${attempt.state}`);
    expect(missingCookie.headers.get("location")).toBe(`${page}?result=missing_cookie`);

    const options = { headers: { cookie: attempt.cookie } };
    const wrongState = await app.request(`${callback}&state=wrong`, options);
    expect(wrongState.headers.get("location")).toBe(`${page}?result=invalid_state`);

    clock.set(new Date("2026-12-02T00:11:00Z"));
    const expired = await app.request(`${callback}&state=${attempt.state}`, options);
    expect(expired.headers.get("location")).toBe(`${page}?result=expired_attempt`);
    expect(request).not.toHaveBeenCalled();
  });

  it("удаляет старую тестовую сессию в браузере, куда вернулась попытка без cookie", async () => {
    const { app, request } = setup();
    const browserAttempt = await start(app, "yandex");
    request
      .mockResolvedValueOnce(Response.json({ access_token: "yandex-access-token" }))
      .mockResolvedValueOnce(Response.json({ real_name: "Анна" }));
    const authenticated = await app.request(`${base}/yandex/callback?code=browser-code&state=${browserAttempt.state}`, {
      headers: { cookie: browserAttempt.cookie },
    });
    const oldSession = authenticated.headers
      .getSetCookie()
      .find((header) => header.includes("oauth-prototype-session="));
    if (!oldSession) throw new Error("Прототип не создал сессию в браузере");
    const session = await app.request(`${page}/session`, { headers: { cookie: oldSession.split(";")[0] ?? "" } });
    expect(await session.json()).toEqual({ name: "Анна" });

    const installedAttempt = await start(app, "yandex");
    const returnedToBrowser = await app.request(
      `${base}/yandex/callback?code=installed-code&state=${installedAttempt.state}`,
    );
    expect(returnedToBrowser.headers.get("location")).toBe(`${page}?result=missing_cookie`);
    expect(returnedToBrowser.headers.getSetCookie()).toContainEqual(
      expect.stringMatching(new RegExp(`^__Secure-oauth-prototype-session=; Max-Age=0; Path=${page};`)),
    );
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("обрабатывает отказ и ошибку провайдера без сессии и подробностей ответа", async () => {
    const { app, request } = setup();
    const attempt = await start(app, "yandex");
    const options = { headers: { cookie: attempt.cookie } };
    const denied = await app.request(`${base}/yandex/callback?error=access_denied&state=${attempt.state}`, options);
    expect(denied.headers.get("location")).toBe(`${page}?result=cancelled`);
    expect(request).not.toHaveBeenCalled();

    request.mockRejectedValueOnce(new Error("provider returned a private detail"));
    const failed = await app.request(`${base}/yandex/callback?code=fail&state=${attempt.state}`, options);
    expect(failed.headers.get("location")).toBe(`${page}?result=provider_failed`);
    expect(failed.headers.getSetCookie()).not.toContainEqual(
      expect.stringMatching(/^__Secure-oauth-prototype-session=[^;]/),
    );
    expect(await failed.text()).not.toContain("private detail");
  });
});
