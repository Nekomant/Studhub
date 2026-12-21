import { createCipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { createAdminClient } from "@studhub/client-core";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { queryDatabase } from "./support/postgres.ts";
import { startTestApp, type TestApp } from "./support/test-app.ts";

const origin = "https://admin.studshub.ru";
const me = "/api/admin/v1/me";
const command = "/__test/admin-command";
// Первые два ненулевых счётчика RFC 4226, шаг TOTP 30 секунд.
const secret = "12345678901234567890";
const code = "287082";
const key = randomBytes(32);
let app: TestApp;
let client: ReturnType<typeof createAdminClient>;
let userId: string;
const sql = (text: string, ...args: unknown[]) => queryDatabase(app.databaseUrl, text, args);
beforeAll(async () => {
  app = await startTestApp({ adminOAuthKey: key.toString("hex") });
  client = createAdminClient(app.baseUrl);
});
afterAll(async () => {
  await app?.stop();
});
beforeEach(async () => {
  await app.setClock(new Date(59000));
  userId = randomUUID();
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(userId));
  const encrypted = Buffer.concat([nonce, cipher.update(secret), cipher.final(), cipher.getAuthTag()]).toString(
    "base64",
  );
  await sql("INSERT INTO \"user\"(id,display_name,timezone) VALUES ($1,'staff','UTC')", userId);
  await sql(
    "INSERT INTO platform_staff(user_id,role,totp_secret_encrypted) VALUES ($1,'support',$2)",
    userId,
    encrypted,
  );
  await sql(
    "INSERT INTO auth_identity(user_id,provider,provider_user_id) VALUES ($1,'vk','123'),($1,'yandex','123') ON CONFLICT(provider,provider_user_id) DO UPDATE SET user_id=excluded.user_id",
    userId,
  );
});

function cookie(r: Response, name: string) {
  const pair = r.headers
    .getSetCookie()
    .find((value) => value.startsWith(`${name}=`))
    ?.split(";")[0];
  if (!pair) throw Error(`Сервер не установил ${name}`);
  return pair;
}
async function oauth(provider: "yandex" | "vk" = "yandex") {
  const path = `/api/admin/v1/auth/${provider}` as const;
  const start = await client.GET(`${path}/start`, { redirect: "manual" });
  expect(start.response.status).toBe(302);
  const params = new URL(start.response.headers.get("location") ?? "").searchParams;
  expect(params.get("redirect_uri")).toBe(`${origin + path}/callback`);
  const result = await client.GET(`${path}/callback`, {
    redirect: "manual",
    headers: { cookie: cookie(start.response, `sh_admin_oauth_${provider}`) },
    params: { query: { state: params.get("state") ?? "", code: "fixture", device_id: "test" } },
  });
  if (result.response.status === 401) expect(result.error).toMatchObject({ code: "totp_required" });
  return result.response;
}
const verify = (pending: string, value = code) =>
  client.POST("/api/admin/v1/auth/totp", { headers: { cookie: pending, origin }, body: { code: value } });
async function pending() {
  const response = await oauth();
  expect(response.status).toBe(401);
  return cookie(response, "sh_admin_pending");
}
async function login() {
  const { response } = await verify(await pending());
  expect(response.status).toBe(204);
  return { cookie: cookie(response, "sh_admin_session"), origin };
}

it("[SH-085 AC-1] оба провайдера требуют TOTP до выдачи cookie", async () => {
  for (const provider of ["vk", "yandex"] as const) {
    const r = await oauth(provider);
    expect(r.status).toBe(401);
    expect(r.headers.getSetCookie().some((value) => value.startsWith("sh_admin_session="))).toBe(false);
    const challenge = cookie(r, "sh_admin_pending");
    const bad = await verify(challenge, "000000");
    expect(bad.response.status).toBe(401);
    expect(bad.error).toMatchObject({ code: "invalid_code" });
    expect(bad.response.headers.getSetCookie().some((value) => value.startsWith("sh_admin_session="))).toBe(false);
    expect(await sql("SELECT 1 FROM admin_session WHERE user_id=$1", userId)).toHaveLength(provider === "vk" ? 0 : 1);
    const { response } = await verify(challenge, provider === "vk" ? code : "359152");
    expect(response.status).toBe(204);
    const attrs = response.headers
      .getSetCookie()
      .find((x) => x.startsWith("sh_admin_session="))
      ?.split("; ")
      .slice(1);
    expect(attrs).toEqual(expect.arrayContaining(["Max-Age=28800", "Secure", "HttpOnly", "SameSite=Strict", "Path=/"]));
    expect(attrs?.some((a) => a.startsWith("Domain="))).toBe(false);
    await app.setClock(new Date(89000));
    expect((await verify(challenge, "359152")).response.status).toBe(401);
  }
});
it("[SH-085 AC-2] отключённый и удалённый сотрудник получают 404", async () => {
  const challenge = await pending();
  await sql("UPDATE platform_staff SET disabled_at=now() WHERE user_id=$1", userId);
  expect((await verify(challenge)).response.status).toBe(404);
  expect((await oauth()).status).toBe(404);
  await sql("DELETE FROM platform_staff WHERE user_id=$1", userId);
  expect((await oauth()).status).toBe(404);
});
it("[SH-085 AC-3] чтение на 7:59 не продлевает сессию до 8:01", async () => {
  const headers = await login();
  await app.setClock(new Date(59000 + 479 * 60000));
  const read = await client.GET(me, { headers });
  expect(read.response.status).toBe(200);
  expect(read.response.headers.has("set-cookie")).toBe(false);
  await app.setClock(new Date(59000 + 481 * 60000));
  expect((await client.GET(me, { headers })).response.status).toBe(401);
});
it("[SH-085 AC-4] две действующие cookie сотрудника открывают только свой профиль", async () => {
  const r = await app.request("/__test/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "cookie", userId }),
  });
  const teacher = { cookie: `sh_session=${((await r.json()) as { token: string }).token}` };
  expect((await app.client.GET("/api/v1/me", { headers: teacher })).response.status).toBe(200);
  expect((await client.GET(me, { headers: teacher })).response.status).toBe(404);
  const headers = await login();
  expect((await client.GET(me, { headers })).data).toEqual({ userId, role: "support" });
  expect((await app.client.GET("/api/v1/me", { headers })).response.status).toBe(401);
});
it("[SH-085 AC-5] команда требует новый код и доступна только в тестовом режиме", async () => {
  const headers = await login();
  const run = (value?: string) =>
    app.request(command, { method: "POST", headers: { ...headers, ...(value ? { "x-totp-code": value } : {}) } });
  const missing = await run();
  expect(missing.status).toBe(401);
  expect(await missing.json()).toMatchObject({ code: "totp_required" });
  expect((await run(code)).status).toBe(401);
  await app.setClock(new Date(89000));
  expect((await run("359152")).status).toBe(204);
  expect((await run("359152")).status).toBe(401);
  const normal = await startTestApp({ testMode: false });
  try {
    expect((await normal.request(command, { method: "POST" })).status).toBe(404);
  } finally {
    await normal.stop();
  }
});
it("[SH-085 AC-6] новый вход через OAuth не позволяет повторно использовать код в том же интервале", async () => {
  await login();
  const challenge = await pending();
  const replay = await verify(challenge);
  expect(replay.response.status).toBe(401);
  expect(replay.error).toMatchObject({ code: "invalid_code" });
  expect(await sql("SELECT 1 FROM admin_session WHERE user_id=$1", userId)).toHaveLength(1);
  await app.setClock(new Date(89000));
  expect((await verify(challenge, "359152")).response.status).toBe(204);
  expect(await sql("SELECT 1 FROM admin_session WHERE user_id=$1", userId)).toHaveLength(2);
});
it("[SH-085 AC-6] при двух одновременных входах код принимается один раз", async () => {
  const challenge = await pending();
  const results = await Promise.all([verify(challenge), verify(challenge)]);
  expect(results.map((x) => x.response.status).sort()).toEqual([204, 401]);
  expect(results.find((x) => x.response.status === 401)?.error).toMatchObject({ code: "invalid_code" });
});
it("[SH-085 AC-7] сервер читает зашифрованный секрет и хранит SHA-256 токена", async () => {
  const headers = await login();
  const digest = createHash("sha256").update(headers.cookie.slice("sh_admin_session=".length)).digest("hex");
  const rows = await sql(
    "SELECT s.*,p.totp_secret_encrypted FROM admin_session s JOIN platform_staff p USING(user_id) WHERE user_id=$1",
    userId,
  );
  expect(rows[0]?.id === digest).toBe(true);
  expect(JSON.stringify(rows).includes(secret)).toBe(false);
  expect(JSON.stringify(rows).includes(headers.cookie.split("=")[1] ?? "")).toBe(false);
});
it("[SH-085 AC-8] выход отзывает токен на сервере", async () => {
  const headers = await login();
  const { response } = await client.POST("/api/admin/v1/auth/logout", { headers });
  expect(response.status).toBe(204);
  expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
  expect((await client.GET(me, { headers })).response.status).toBe(401);
});
