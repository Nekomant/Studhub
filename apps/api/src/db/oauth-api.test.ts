import { createHash, randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../app.ts";
import { createAccountsRepository } from "../modules/accounts/index.ts";
import { createControllableClock } from "../platform/clock/index.ts";
import { createLogger } from "../platform/logger/index.ts";
import { runMigrations } from "./migrate.ts";

const url = new URL(process.env.TEST_DATABASE_URL ?? "postgres://studhub:change-me-local@localhost:5432/studhub_test");
if (!url.pathname.endsWith("_test")) throw Error("Нужна тестовая БД");
const name = `oauth_api_${randomBytes(8).toString("hex")}_test`;
url.pathname = "/postgres";
const admin = new pg.Client({ connectionString: url.href });
url.pathname = `/${name}`;
const db = new pg.Client({ connectionString: url.href });
const logs: string[] = [];
const logger = createLogger({ level: "info", destination: { write: (line) => logs.push(line) } });
const accounts = createAccountsRepository(url.href, logger);
beforeAll(async () => {
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await runMigrations(url.href);
  await db.connect();
});
afterAll(async () => {
  await accounts.close();
  await db.end();
  await admin.query(`DROP DATABASE IF EXISTS ${name}`);
  await admin.end();
});

const origin = "https://app.example.org";
const location = (r: Response) => r.headers.get("location") ?? "";
const cookies = (r: Response) =>
  r.headers
    .getSetCookie()
    .map((x) => x.split(";")[0])
    .join("; ");
type Provider = "yandex" | "vk";
function expectCleared(response: Response, provider: Provider) {
  const cleared = response.headers.getSetCookie().filter((cookie) => cookie.startsWith(`sh_oauth_${provider}=`));
  expect(cleared).toHaveLength(1);
  expect(cleared[0]?.split("; ")).toEqual(
    expect.arrayContaining([`sh_oauth_${provider}=`, "Max-Age=0", `Path=/api/v1/auth/${provider}/callback`]),
  );
}
function fixture(provider: Provider, mode = "ok", test = false) {
  const path = `/api/v1/auth/${provider}/`;
  let expectedState = "";
  const clock = createControllableClock(new Date("2026-03-01T00:00:00Z"));
  let challenge = "";
  const id = (1 + randomBytes(6).readUIntBE(0, 6)).toString();
  const email = `${id}@example.org`;
  let requests = 0;
  const request: typeof fetch = async (input, init) => {
    requests++;
    if (mode === "timeout") throw new DOMException("timeout", "TimeoutError");
    if (mode === "down") return new Response(null, { status: 503 });
    if (provider === "vk") {
      const url = new URL(String(input));
      const params = url.searchParams;
      const body = new URLSearchParams(String(init?.body));
      if (url.origin !== "https://id.vk.ru" || init?.method !== "POST" || params.get("client_id") !== "vk-client")
        return new Response(null, { status: 400 });
      if (url.pathname === "/oauth2/auth") {
        const hashed = createHash("sha256")
          .update(params.get("code_verifier") ?? "")
          .digest("base64url");
        if (
          !challenge ||
          hashed !== challenge ||
          body.get("code") !== "private-code" ||
          params.get("grant_type") !== "authorization_code" ||
          params.get("device_id") !== "private-device" ||
          params.get("state") !== expectedState ||
          params.get("redirect_uri") !== `${origin + path}callback` ||
          mode === "exchange"
        )
          return new Response(null, { status: 400 });
        return Response.json({
          access_token: "private-token",
          user_id: Number(id),
          state: mode === "wrongState" ? "other" : expectedState,
        });
      }
      if (url.pathname !== "/oauth2/user_info" || body.get("access_token") !== "private-token")
        return new Response(null, { status: 401 });
      return Response.json({
        user: {
          user_id: mode === "wrongUser" ? String(Number(id) + 1) : id,
          first_name: "Имя",
          avatar: mode === "avatar" ? "https://sun9-10.userapi.com/test.jpg" : undefined,
          last_name: "Фамилия",
          email: mode === "noEmail" ? undefined : email,
          email_verified: mode === "verified" || mode === "noEmail" ? true : mode === "unverified" ? false : undefined,
        },
      });
    }
    if (String(input) === "https://oauth.yandex.ru/token") {
      const form = new URLSearchParams(String(init?.body));
      const hashed = createHash("sha256")
        .update(form.get("code_verifier") ?? "")
        .digest("base64url");
      if (
        !challenge ||
        challenge !== hashed ||
        form.get("code") !== "private-code" ||
        form.get("client_secret") !== "private-secret" ||
        mode === "exchange"
      )
        return new Response(null, { status: 400 });
      return Response.json({ access_token: "private-token" });
    }
    if (
      String(input) !== "https://login.yandex.ru/info?format=json" ||
      new Headers(init?.headers).get("authorization") !== "OAuth private-token"
    )
      return new Response(null, { status: 401 });
    return Response.json({
      id,
      client_id: "client",
      display_name: "Имя",
      default_avatar_id: mode === "avatar" ? "123/demo" : undefined,
      default_email: email,
      email_verified: mode === "verified",
    });
  };
  const server = (cookieSecret = "private-vk-cookie-secret-for-test-only") =>
    createApp({
      logger,
      avatarRequest: async (url) => {
        const expected =
          provider === "vk"
            ? "https://sun9-10.userapi.com/test.jpg"
            : "https://avatars.yandex.net/get-yapic/123/demo/islands-200";
        if (String(url) !== expected) throw Error();
        return new Response(
          Buffer.from(
            "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
            "base64",
          ),
          { headers: { "content-type": "image/png" } },
        );
      },
      accounts,
      clock,
      testClock: test ? clock : undefined,
      checkDb: async () => {},
      vk: { clientId: "vk-client", origin, request, cookieSecret },
      oauth: mode === "vkOnly" ? undefined : { clientId: "client", clientSecret: "private-secret", origin, request },
    });
  const app = server();
  async function start(next = "/today") {
    const r = await app.request(`${path}start?returnTo=${encodeURIComponent(next)}`, {
      headers: { host: "evil.example" },
    });
    expect(r.status).toBe(302);
    const target = new URL(location(r));
    challenge = target.searchParams.get("code_challenge") ?? "";
    const state = target.searchParams.get("state") ?? "";
    expectedState = state;
    if (mode === "pkce") challenge = randomBytes(32).toString("base64url");
    const cookie = cookies(r);
    return { r, target, state, cookie, challenge };
  }
  async function callback(
    flow: { state: string; cookie: string },
    query = provider === "vk" ? "code=private-code&device_id=private-device" : "code=private-code",
    instance = app,
  ) {
    return instance.request(`${path}callback?state=${encodeURIComponent(flow.state)}&${query}`, {
      headers: { cookie: flow.cookie },
    });
  }
  return { app, server, start, callback, id, email, clock, requestCount: () => requests };
}
describe.each(["yandex", "vk"] as const)("%s", (provider) => {
  const path = `/api/v1/auth/${provider}/`;
  const setup = (mode?: string, test?: boolean) => fixture(provider, mode, test);
  it("[SH-022 AC-2] OAuth передаёт аватар только владельцу через локальный маршрут", async () => {
    const f = setup("avatar");
    const headers = { cookie: cookies(await f.callback(await f.start())) };
    const endpoint = "/api/v1/me/avatar";
    const me = await f.app.request("/api/v1/me", { headers });
    expect(await me.json()).toMatchObject({ avatarUrl: endpoint });
    const image = await f.app.request(endpoint, { headers });
    expect(image.status).toBe(200);
    expect(image.headers.get("cache-control")).toContain("no-store");
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(image.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect((await f.app.request(endpoint)).status).toBe(401);
    const other = setup();
    const cookie = cookies(await other.callback(await other.start()));
    expect((await f.app.request(endpoint, { headers: { cookie } })).status).toBe(404);
  });
  const title = (label: string, description: string) => `${provider === "vk" ? "[SH-018 AC-1]" : label} ${description}`;
  it(
    title("[SH-017 AC-1]", "S256, случайный state, подписанная временная cookie и адрес из конфигурации"),
    async () => {
      const f = setup();
      const a = await f.start();
      const b = await f.start();
      expect(a.target.origin + a.target.pathname).toBe(
        provider === "vk" ? "https://id.vk.ru/authorize" : "https://oauth.yandex.ru/authorize",
      );
      expect(a.target.searchParams.get("redirect_uri")).toBe(`${origin + path}callback`);
      expect(a.target.searchParams.get("code_challenge_method")).toBe(provider === "vk" ? "s256" : "S256");
      expect(a.challenge).toMatch(/^[\w-]{43}$/);
      expect(a.state.length).toBeGreaterThan(20);
      expect(a.state).not.toBe(b.state);
      expect(a.r.headers.get("set-cookie")).toMatch(/HttpOnly/i);
      expect(a.r.headers.get("set-cookie")).toMatch(/Secure/i);
      expect((await f.app.request("/api/v1/auth/test/start")).status).toBe(404);
    },
  );
  it(title("[SH-017 AC-2]", "новый пользователь получает сессию и переходит к согласиям"), async () => {
    const f = setup();
    const r = await f.callback(await f.start());
    expect(r.status).toBe(302);
    expect(location(r)).toBe("/consent");
    expect(cookies(r)).toContain("sh_session=");
    const me = await f.app.request("/api/v1/me", { headers: { cookie: cookies(r) } });
    expect(me.status).toBe(200);
    expect(
      (await db.query("SELECT user_id FROM auth_identity WHERE provider_user_id=$1 AND provider=$2", [f.id, provider]))
        .rows,
    ).toEqual([{ user_id: ((await me.json()) as { id: string }).id }]);
  });
  it(
    title("[SH-017 AC-3]", "повторный вход учитывает согласия, создаёт новую сессию и не перенаправляет наружу"),
    async () => {
      const f = setup();
      const first = await f.callback(await f.start());
      const { rows } = await db.query("SELECT user_id FROM auth_identity WHERE provider_user_id=$1 AND provider=$2", [
        f.id,
        provider,
      ]);
      expect(rows).toHaveLength(1);
      const userIds = async () => (await db.query('SELECT id FROM "user" ORDER BY id')).rows;
      const afterRegistration = await userIds();
      const sessionForUser = async (response: Response) => {
        const session = cookies(response)
          .split("; ")
          .filter((cookie) => cookie.startsWith("sh_session="));
        expect(session).toHaveLength(1);
        const cookie = session[0] ?? "";
        expect(cookie).toMatch(/^sh_session=.+$/);
        const me = await f.app.request("/api/v1/me", { headers: { cookie } });
        expect(me.status).toBe(200);
        expect(await me.json()).toMatchObject({ id: rows[0].user_id });
        return cookie;
      };
      const firstSession = await sessionForUser(first);
      const beforeConsent = await f.callback(await f.start());
      expect(location(beforeConsent)).toBe("/consent");
      const secondSession = await sessionForUser(beforeConsent);
      expect(secondSession).not.toBe(firstSession);
      expect(await userIds()).toEqual(afterRegistration);
      for (const kind of ["terms", "pd_processing"])
        await db.query("INSERT INTO consent(user_id,kind,document_version,accepted_at) VALUES ($1,$2,'1',now())", [
          rows[0].user_id,
          kind,
        ]);
      const next = await f.callback(await f.start());
      expect(location(next)).toBe("/today");
      expect(cookies(next)).not.toBe(cookies(first));
      const nextSession = await sessionForUser(next);
      expect(nextSession).not.toBe(firstSession);
      expect(nextSession).not.toBe(secondSession);
      expect(await userIds()).toEqual(afterRegistration);
      for (const bad of ["//evil.org", "/\\evil.org", "https://evil.org"])
        expect(location(await f.callback(await f.start(bad)))).toBe("/");
    },
  );
  it.each(["verified", "unverified"])(
    title("[SH-017 AC-4]", "автосвязка только с подтверждённым email (%s)"),
    async (mode) => {
      const f = setup(mode);
      const { rows } = await db.query(
        'INSERT INTO "user"(display_name,email,timezone) VALUES ($1,$2,$3) RETURNING id',
        ["Другой", f.email, "UTC"],
      );
      await db.query(
        "INSERT INTO auth_identity(user_id,provider,provider_user_id,email,email_verified) VALUES ($1,$4,$2,$3,true)",
        [rows[0].id, f.id, f.email, provider === "vk" ? "yandex" : "vk"],
      );
      await f.callback(await f.start());
      const linked = await db.query("SELECT user_id FROM auth_identity WHERE provider=$2 AND provider_user_id=$1", [
        f.id,
        provider,
      ]);
      expect(linked.rowCount).toBe(1);
      expect(linked.rows[0].user_id === rows[0].id).toBe(mode === "verified");
    },
  );
  it.each(["state", "expired", "cookie", "pkce", "exchange"])(
    title("[SH-017 AC-5]", "отклоняет %s без сессии"),
    async (mode) => {
      const f = setup(mode);
      const flow = await f.start();
      if (mode === "state") flow.state += "x";
      if (mode === "expired") f.clock.set(new Date("2026-03-01T01:00:00Z"));
      if (mode === "cookie") flow.cookie += "x";
      const r = await f.callback(flow);
      if (mode === "pkce") expect(f.requestCount()).toBe(1);
      expect(location(r)).toBe("/login?error=failed");
      expect(cookies(r)).not.toContain("sh_session=");
      expect((await db.query("SELECT 1 FROM auth_identity WHERE provider_user_id=$1", [f.id])).rowCount).toBe(0);
    },
  );
  it.each(["state=extra", "code=private-code&code=extra", "error=access_denied&error=extra"])(
    title("[SH-017 AC-5]", "повторный параметр callback %s очищает временную cookie"),
    async (query) => {
      const f = setup();
      const r = await f.callback(await f.start(), query);
      expect(location(r)).toBe("/login?error=failed");
      expect(cookies(r)).not.toContain("sh_session=");
      expect(f.requestCount()).toBe(0);
      expectCleared(r, provider);
    },
  );
  it.each(["cancel", "timeout", "down"])(title("[SH-017 AC-6]", "ошибка провайдера %s"), async (mode) => {
    const f = setup(mode);
    const r = await f.callback(await f.start(), mode === "cancel" ? "error=access_denied" : undefined);
    expect(location(r)).toBe(`/login?error=${mode === "cancel" ? "cancelled" : "provider_unavailable"}`);
    expect(cookies(r)).not.toContain("sh_session=");
  });
  it(title("[SH-017 AC-7]", "событие до создания кабинета, без секретов и ПДн"), async () => {
    const f = setup();
    await f.callback(await f.start());
    const failed = setup("exchange");
    await failed.callback(await failed.start());
    const events = await db.query(
      "SELECT e.workspace_id,e.props FROM product_event e JOIN auth_identity i ON e.user_id=i.user_id WHERE i.provider_user_id=$1 AND e.name='login'",
      [f.id],
    );
    expect(events.rows).toEqual([{ workspace_id: null, props: {} }]);
    expect(logs.join("")).not.toMatch(/private-|@example.org|Имя/);
  });
  it.each(["start", "callback"])(
    title("[SH-017 AC-8]", "ограничивает %s и снимает ограничение после окна"),
    async (action) => {
      const f = setup();
      let r = new Response();
      for (let i = 0; i < 21; i++) r = await f.app.request(path + action);
      expect(r.status).toBe(429);
      expect(((await r.json()) as { code: string }).code).toBe("rate_limited");
      f.clock.set(new Date("2026-03-01T00:02:00Z"));
      expect((await f.app.request(path + action)).status).toBe(302);
    },
  );
  it.each(["start?returnTo=a&returnTo=b", "callback?state=a&state=b"])(
    title("[SH-017 AC-8]", "повторные параметры учитываются до валидации %s"),
    async (route) => {
      const { app } = setup();
      for (let i = 0; i < 20; i++) await app.request(path + route);
      const response = await app.request(path + route);
      expect(response.status).toBe(429);
      expect(response.headers.get("content-type")).toContain("application/problem+json");
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    },
  );
});
it("[SH-017 AC-2] провайдер test доступен только в тестовом режиме", async () => {
  const f = fixture("yandex", "ok", true);
  const r = await f.app.request("/api/v1/auth/test/start");
  expect(r.status).toBe(302);
  const result = await f.app.request(new URL(location(r), origin).pathname + new URL(location(r), origin).search, {
    headers: { cookie: cookies(r) },
  });
  expect(location(result)).toBe("/consent");
  expect(cookies(result)).toContain("sh_session=");
});

it("[SH-018 AC-1] VK ID запрашивает почту и сохраняет имя без автоматического подтверждения адреса", async () => {
  const f = fixture("vk");
  const flow = await f.start();
  expect(flow.target.searchParams.get("scope")?.split(" ")).toContain("email");
  expect(flow.target.searchParams.get("client_id")).toBe("vk-client");
  expect(location(await f.callback(flow))).toBe("/consent");
  const result = await db.query(
    `SELECT u.display_name,u.email,i.email AS identity_email,i.email_verified FROM auth_identity i JOIN "user" u ON u.id=i.user_id WHERE i.provider='vk' AND i.provider_user_id=$1`,
    [f.id],
  );
  expect(result.rows).toEqual([
    { display_name: "Имя Фамилия", email: null, identity_email: f.email, email_verified: false },
  ]);
});
it.each(["wrongState", "wrongUser", "missingDevice", "duplicateDevice"])(
  "[SH-018 AC-1] VK ID отклоняет %s без сессии",
  async (mode) => {
    const f = fixture("vk", mode);
    const query =
      mode === "missingDevice"
        ? "code=private-code"
        : mode === "duplicateDevice"
          ? "code=private-code&device_id=private-device&device_id=other"
          : undefined;
    const r = await f.callback(await f.start(), query);
    if (mode === "duplicateDevice") expect(f.requestCount()).toBe(0);
    expectCleared(r, "vk");
    expect(location(r)).toBe("/login?error=failed");
    expect(cookies(r)).not.toContain("sh_session=");
  },
);
it("[SH-018 AC-2] VK ID без email создаёт отдельного пользователя даже при совпадении id с Яндексом", async () => {
  const f = fixture("vk", "noEmail");
  const other = await db.query(`INSERT INTO "user"(display_name,timezone) VALUES ('Другой','UTC') RETURNING id`);
  await db.query(
    "INSERT INTO auth_identity(user_id,provider,provider_user_id,email_verified) VALUES ($1,'yandex',$2,false)",
    [other.rows[0].id, f.id],
  );
  const r = await f.callback(await f.start());
  expect(location(r)).toBe("/consent");
  expect(cookies(r)).toContain("sh_session=");
  const result = await db.query(
    `SELECT u.id,u.email,i.email AS identity_email,i.email_verified FROM auth_identity i JOIN "user" u ON u.id=i.user_id WHERE i.provider='vk' AND i.provider_user_id=$1`,
    [f.id],
  );
  expect(result.rows).toEqual([{ id: expect.any(String), email: null, identity_email: null, email_verified: false }]);
  expect(result.rows[0].id).not.toBe(other.rows[0].id);
});
it("[SH-018 AC-1] нельзя использовать подписанную cookie Яндекса для входа в VK ID", async () => {
  const f = fixture("yandex");
  const flow = await f.start();
  const r = await f.app.request(
    `/api/v1/auth/vk/callback?state=${flow.state}&code=private-code&device_id=private-device`,
    {
      headers: { cookie: flow.cookie.replace("sh_oauth_yandex=", "sh_oauth_vk=") },
    },
  );
  expect(location(r)).toBe("/login?error=failed");
  expect(cookies(r)).not.toContain("sh_session=");
  expect(f.requestCount()).toBe(0);
});

it("[SH-018 AC-1] без Яндекса второй экземпляр API принимает cookie VK ID только с тем же ключом", async () => {
  const f = fixture("vk", "vkOnly");
  const invalid = await f.callback(await f.start(), undefined, f.server("another-private-cookie-secret-for-test"));
  expect(location(invalid)).toBe("/login?error=failed");
  expect(cookies(invalid)).not.toContain("sh_session=");
  expect(f.requestCount()).toBe(0);
  const r = await f.callback(await f.start(), undefined, f.server());
  expect(location(r)).toBe("/consent");
  expect(cookies(r)).toContain("sh_session=");
});
