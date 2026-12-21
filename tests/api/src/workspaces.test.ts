import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { type ApiClient, createApiClient } from "@studhub/client-core";
import { beforeAll, expect, it } from "vitest";
import { startTestApp, type TestApp } from "./support/test-app.ts";

const root = "/api/v1/workspaces/{wid}";
const me = "/api/v1/me";
const timezone = "Asia/Irkutsk";
let app: TestApp;
beforeAll(async () => {
  app = await startTestApp();
  return () => app.stop();
});

async function owner() {
  const session = await app.request("/__test/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "bearer" }),
  });
  expect(session.ok).toBe(true);
  const { token } = (await session.json()) as { token: string };
  const headers = { authorization: `Bearer ${token}` };
  const { data } = await app.client.POST("/api/v1/me/consents", {
    headers,
    body: {
      timezone,
      consents: [
        { kind: "pd_processing", version: "1" },
        { kind: "terms", version: "1" },
      ],
    },
  });
  if (!data?.workspaceId) throw new Error("Не удалось создать кабинет");
  return { headers, wid: data.workspaceId };
}

type Account = Awaited<ReturnType<typeof owner>>;
type Result = { response: Response; data?: unknown; error?: unknown };

// Маршруты берём из JSON во время обхода, а не из статических типов клиента.
function send(account: Account, method: string, path: string, body?: unknown, client = app.client) {
  const request = client.request as unknown as (method: string, path: string, init: object) => Promise<Result>;
  const params = Object.fromEntries(
    Array.from(path.matchAll(/\{(\w+)\}/g), ([, key]) => [key, key === "wid" ? account.wid : randomUUID()]),
  );
  return request(method, path, { headers: account.headers, params: { path: params }, body });
}

it("[SH-020 AC-1] чужой и отсутствующий кабинеты дают одинаковый ответ 404", async () => {
  const user = await owner();
  const other = await owner();
  for (const method of ["get", "patch"]) {
    const body = method === "patch" ? { name: "Изменение" } : undefined;
    expect((await send(user, method, root, body)).response.ok).toBe(true);
    const foreign = await send({ ...user, wid: other.wid }, method, root, body);
    const missing = await send({ ...user, wid: randomUUID() }, method, root, body);
    for (const { response, error } of [foreign, missing]) {
      expect(response.status).toBe(404);
      expect(response.headers.get("content-type")).toMatch(/^application\/problem\+json/);
      expect(error).toMatchObject({ code: expect.any(String) });
    }
    expect(foreign.error).toEqual(missing.error);
  }
  expect((await send(other, "get", root)).data).toMatchObject({ name: "Мой кабинет" });
});

type Paths = Record<string, Record<string, unknown>>;
async function checkIsolation(client: ApiClient, paths: Paths, foreign: Account) {
  const checked: string[] = [];
  for (const [path, item] of Object.entries(paths)) {
    if (path !== root && !path.startsWith(`${root}/`)) continue;
    for (const method of Object.keys(item)) {
      if (!["get", "put", "post", "delete", "options", "head", "patch", "trace"].includes(method)) continue;
      const label = `${method} ${path}`;
      const body =
        path === root && method === "patch"
          ? { name: "Чужой" }
          : ["post", "patch", "put"].includes(method)
            ? {}
            : undefined;
      const { response } = await send(foreign, method, path, body, client);
      expect(response.status, label).toBe(404);
      checked.push(label);
    }
  }
  return checked;
}

it("[SH-020 AC-2] все операции кабинета в OpenAPI скрыты от другого владельца", async () => {
  const { paths } = JSON.parse(readFileSync(new URL("../../../apps/api/openapi.json", import.meta.url), "utf8")) as {
    paths: Paths;
  };
  const user = await owner();
  const foreign = { ...user, wid: (await owner()).wid };
  expect(await checkIsolation(app.client, paths, foreign)).toEqual(
    expect.arrayContaining([`get ${root}`, `patch ${root}`]),
  );
});

it("[SH-020 AC-2] обход обнаруживает вложенный маршрут без проверки членства", async () => {
  const path = `${root}/unprotected`;
  const fixture = createApiClient("http://localhost", { fetch: async () => Response.json({ name: "Чужой кабинет" }) });
  const foreign = { ...(await owner()), wid: (await owner()).wid };
  await expect(checkIsolation(fixture, { [path]: { get: {} } }, foreign)).rejects.toThrow(`get ${path}`);
});

it("[SH-020 AC-3] владелец видит настройки и пустое хранилище beta", async () => {
  const user = await owner();
  const { response, data } = await send(user, "get", root);
  expect(response.status).toBe(200);
  expect(data).toEqual({
    id: user.wid,
    name: "Мой кабинет",
    plan: "beta",
    defaultCurrency: "RUB",
    defaultTimezone: timezone,
    lateCancelWindowHours: 24,
    lateCancelChargePct: 100,
    noShowChargePct: 100,
    storage: { usedBytes: 0, limitBytes: 20 * 1024 ** 3 },
  });
});

async function invalid(user: Account, path: string, body: Record<string, unknown>) {
  const { response, error } = await send(user, "patch", path, body);
  expect(response.status).toBe(422);
  expect(response.headers.get("content-type")).toMatch(/^application\/problem\+json/);
  expect(error).toMatchObject({
    code: expect.any(String),
    details: expect.arrayContaining(
      Object.keys(body).map((field) => expect.objectContaining({ path: field, message: expect.stringMatching(/\S/) })),
    ),
  });
}

it("[SH-020 AC-4] кабинет сохраняет обе границы и частичные изменения", async () => {
  const user = await owner();
  let expected = {};
  for (const body of [
    {
      name: "Я",
      defaultCurrency: "KZT",
      defaultTimezone: "Europe/Samara",
      lateCancelWindowHours: 0,
      lateCancelChargePct: 0,
      noShowChargePct: 0,
    },
    {
      name: "Я".repeat(100),
      defaultCurrency: "USD",
      lateCancelWindowHours: 168,
      lateCancelChargePct: 100,
      noShowChargePct: 100,
    },
    { lateCancelChargePct: 35 },
  ]) {
    expect((await send(user, "patch", root, body)).response.ok).toBe(true);
    expected = { ...expected, ...body };
    expect((await send(user, "get", root)).data).toMatchObject(expected);
  }
});

it("[SH-020 AC-4] ошибки настроек перечислены по полям, кабинет не меняется", async () => {
  const user = await owner();
  const before = await send(user, "get", root);
  for (const [field, values] of Object.entries({
    name: ["", "Я".repeat(101)],
    defaultCurrency: ["ZZZ"],
    defaultTimezone: ["Asia/Unknown"],
    lateCancelWindowHours: [-1, 169],
    lateCancelChargePct: [-1, 101],
    noShowChargePct: [-1, 101],
  })) {
    for (const value of values) await invalid(user, root, { [field]: value });
  }
  await invalid(user, root, { name: "", lateCancelWindowHours: 169, defaultCurrency: "ZZZ" });
  expect((await send(user, "get", root)).data).toEqual(before.data);
});

it("[SH-020 AC-5] профиль сохраняет имя длиной 1 и 100 и зону IANA, отклоняет 0, 101 и неизвестную зону", async () => {
  const user = await owner();
  const zone = "Asia/Tokyo";
  for (const displayName of ["Я", "Я".repeat(100)]) {
    const body = displayName.length === 1 ? { displayName, timezone: zone } : { displayName };
    expect((await send(user, "patch", me, body)).response.ok).toBe(true);
    expect((await app.client.GET(me, { headers: user.headers })).data).toMatchObject({ displayName, timezone: zone });
  }
  for (const body of [{ displayName: "" }, { displayName: "Я".repeat(101) }, { timezone: "Asia/Unknown" }])
    await invalid(user, me, body);
  expect((await app.client.GET(me, { headers: user.headers })).data).toMatchObject({
    displayName: "Я".repeat(100),
    timezone: zone,
  });
});
