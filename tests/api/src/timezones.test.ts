import { expect, it, onTestFinished } from "vitest";
import { queryDatabase } from "./support/postgres.ts";
import { startTestApp } from "./support/test-app.ts";

const path = "/api/v1/workspaces/{wid}";

async function fixture() {
  const app = await startTestApp();
  onTestFinished(() => app.stop());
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
      timezone: "UTC",
      consents: [
        { kind: "pd_processing", version: "1" },
        { kind: "terms", version: "1" },
      ],
    },
  });
  if (!data) throw new Error("Не удалось создать кабинет");
  const params = { path: { wid: data.workspaceId } };
  return { app, headers, params };
}

it("[SH-020 AC-5] профиль принимает ссылку IANA US/Eastern и отклоняет ACT", async () => {
  const { app, headers } = await fixture();
  const me = "/api/v1/me";
  expect((await app.client.PATCH(me, { headers, body: { timezone: "US/Eastern" } })).response.status).toBe(204);
  const { response, error } = await app.client.PATCH(me, { headers, body: { timezone: "ACT" } });
  expect(response.status).toBe(422);
  expect(error).toMatchObject({ details: [{ path: "timezone" }] });
  expect((await app.client.GET(me, { headers })).data?.timezone).toBe("US/Eastern");
});

async function legacyWorkspace() {
  const fixtureData = await fixture();
  const { app, params } = fixtureData;
  // До SH-020 согласия позволяли сохранить смещение вместо идентификатора IANA.
  await queryDatabase(app.databaseUrl, "UPDATE workspace SET default_timezone = $1 WHERE id = $2", [
    "+03:00",
    params.path.wid,
  ]);
  return fixtureData;
}

it("[SH-020 AC-3] GET возвращает ранее сохранённое смещение", async () => {
  const { app, headers, params } = await legacyWorkspace();
  const { response, data } = await app.client.GET(path, { headers, params });
  expect(response.status).toBe(200);
  expect(data?.defaultTimezone).toBe("+03:00");
});

it("[SH-020 AC-4] частичный PATCH сохраняет старое смещение и проверяет только новую зону", async () => {
  const { app, headers, params } = await legacyWorkspace();
  const { response, data } = await app.client.PATCH(path, { headers, params, body: { name: "Новое имя" } });
  expect(response.status).toBe(200);
  const expected = { name: "Новое имя", defaultTimezone: "+03:00" };
  expect(data).toMatchObject(expected);
  for (const defaultTimezone of ["ACT", "+03:00"]) {
    const result = await app.client.PATCH(path, { headers, params, body: { defaultTimezone } });
    expect(result.response.status).toBe(422);
    expect(result.error).toMatchObject({ details: [{ path: "defaultTimezone" }] });
  }
  expect((await app.client.GET(path, { headers, params })).data).toMatchObject(expected);
});
