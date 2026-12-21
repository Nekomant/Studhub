import { randomUUID } from "node:crypto";
import { expect, it, onTestFinished } from "vitest";
import { queryDatabase } from "./support/postgres.ts";
import { startTestApp, type TestApp } from "./support/test-app.ts";

const now = new Date("2031-02-03T04:05:06Z");
const timezone = "Asia/Irkutsk";
const agent = "Studhub API test";
const pd = { kind: "pd_processing", version: "1" } as const;
const terms = { kind: "terms", version: "1" } as const;
type Consent = { kind: "pd_processing" | "terms"; version: string };

async function session(app: TestApp) {
  const response = await app.request("/__test/sessions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ kind: "bearer" }),
  });
  expect(response.ok).toBe(true);
  const { token, userId } = (await response.json()) as { token: string; userId: string };
  return { headers: { authorization: `Bearer ${token}`, "user-agent": agent }, userId };
}

type SessionHeaders = Awaited<ReturnType<typeof session>>["headers"];

async function fixture() {
  const app = await startTestApp();
  onTestFinished(() => app.stop());
  expect((await app.setClock(now)).ok).toBe(true);
  const query = (sql: string) => queryDatabase(app.databaseUrl, sql);
  async function expectEmpty() {
    for (const table of ["consent", "workspace", "workspace_member"]) {
      expect(await query(`SELECT 1 FROM ${table}`), table).toEqual([]);
    }
  }
  return { app, query, expectEmpty, ...(await session(app)) };
}

async function required(app: TestApp, headers: SessionHeaders) {
  const { data, response } = await app.client.GET("/api/v1/me", { headers });
  expect(response.status).toBe(200);
  return data?.consentsRequired;
}

function submit(app: TestApp, headers: SessionHeaders, consents: Consent[] = [pd, terms]) {
  return app.client.POST("/api/v1/me/consents", { headers, body: { consents, timezone } });
}

async function accept(app: TestApp, headers: SessionHeaders, consents?: Consent[]) {
  const { data, response } = await submit(app, headers, consents);
  expect(response.status).toBe(200);
  if (!data?.workspaceId) throw new Error("Нет workspaceId");
  return data.workspaceId;
}

function resource(app: TestApp, headers: SessionHeaders, id: string) {
  return app.request(`/__test/workspaces/${id}`, { headers });
}

async function expectBlocked(response: Response) {
  expect(response.status).toBe(403);
  expect(response.headers.get("content-type")).toMatch(/^application\/problem\+json/);
  expect(await response.json()).toMatchObject({ code: "consent_required" });
}

it("[SH-019 AC-1] без согласий нужны оба документа, после принятия доступен только свой кабинет", async () => {
  const { app, headers } = await fixture();
  const documents = await required(app, headers);
  expect(documents).toHaveLength(2);
  const url = expect.stringMatching(/^(https:\/\/|\/)\S+/);
  expect(documents).toEqual(
    expect.arrayContaining([
      { ...pd, url },
      { ...terms, url },
    ]),
  );
  await expectBlocked(await resource(app, headers, randomUUID()));
  const id = await accept(app, headers);
  expect(await required(app, headers)).toEqual([]);
  expect((await resource(app, headers, id)).status).toBe(200);
  const other = await session(app);
  await accept(app, other.headers);
  expect((await resource(app, other.headers, id)).status).toBe(404);
});

it("[SH-019 AC-2] неполный и устаревший наборы отклоняются без записи, полный сохраняется с реквизитами", async () => {
  const { app, headers, query, userId, expectEmpty } = await fixture();
  for (const [input, code] of [
    [[pd], "consent_incomplete"],
    [[terms], "consent_incomplete"],
    [[pd, { ...terms, version: "0" }], "consent_version_outdated"],
  ] as const) {
    const { response, error } = await submit(app, headers, [...input]);
    expect(response.status).toBe(422);
    expect(response.headers.get("content-type")).toMatch(/^application\/problem\+json/);
    expect(error).toMatchObject({ code });
    await expectEmpty();
  }
  await accept(app, headers);
  expect(
    await query(
      "SELECT user_id, kind, document_version, accepted_at, host(ip) AS ip, user_agent FROM consent ORDER BY kind",
    ),
  ).toEqual(
    [pd, terms].map(({ kind, version }) => ({
      user_id: userId,
      kind,
      document_version: version,
      accepted_at: now,
      ip: expect.stringMatching(/^(::ffff:)?127\.0\.0\.1$/),
      user_agent: agent,
    })),
  );
});

it("[SH-019 AC-3] параллельное и повторное принятие создают один кабинет с владельцем и начальной политикой", async () => {
  const { app, headers, query, userId } = await fixture();
  const [id, second] = await Promise.all([accept(app, headers), accept(app, headers)]);
  expect(second).toBe(id);
  expect(await accept(app, headers)).toBe(id);
  expect(
    await query(`SELECT id, plan, default_currency, default_timezone, late_cancel_window_hours,
    late_cancel_charge_pct, no_show_charge_pct FROM workspace`),
  ).toEqual([
    {
      id,
      plan: "beta",
      default_currency: "RUB",
      default_timezone: timezone,
      late_cancel_window_hours: 24,
      late_cancel_charge_pct: 100,
      no_show_charge_pct: 100,
    },
  ]);
  expect(await query("SELECT workspace_id, user_id, role, ical_anonymized FROM workspace_member")).toEqual([
    { workspace_id: id, user_id: userId, role: "owner", ical_anonymized: true },
  ]);
});

it("[SH-019 AC-4] смена версии требует только обновлённый документ и сохраняет кабинет и историю", async () => {
  const { app, headers, query } = await fixture();
  const id = await accept(app, headers);
  const updated = { ...terms, version: "2" };
  const url = "https://example.org/terms/v2";
  const next = await startTestApp({ databaseUrl: app.databaseUrl, terms: { version: updated.version, url } });
  try {
    expect((await next.setClock(now)).ok).toBe(true);
    expect(await required(next, headers)).toEqual([{ ...updated, url }]);
    await expectBlocked(await resource(next, headers, id));
    expect(await accept(next, headers, [updated])).toBe(id);
    expect(await required(next, headers)).toEqual([]);
    expect((await resource(next, headers, id)).status).toBe(200);
    expect(await query("SELECT id FROM workspace")).toEqual([{ id }]);
    expect(
      await query("SELECT kind, document_version AS version FROM consent ORDER BY kind, document_version"),
    ).toEqual([pd, terms, updated]);
  } finally {
    await next.stop();
  }
});

it("[SH-019 AC-5] ошибка записи членства откатывает кабинет и согласия, повтор проходит", async () => {
  const { app, headers, query, expectEmpty } = await fixture();
  await query(`CREATE FUNCTION fail_member() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'test member failure'; END; $$`);
  await query(
    "CREATE TRIGGER fail_member BEFORE INSERT ON workspace_member FOR EACH ROW EXECUTE FUNCTION fail_member()",
  );
  expect((await submit(app, headers)).response.status).toBe(500);
  await expectEmpty();
  await query("DROP TRIGGER fail_member ON workspace_member");
  await accept(app, headers);
  expect(await required(app, headers)).toEqual([]);
});
