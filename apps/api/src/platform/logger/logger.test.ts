import { Writable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLogger } from "./index.ts";

function captureLogger() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(chunk.toString());
      callback();
    },
  });
  const logger = createLogger({ level: "info", destination: stream });
  const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
  return { logger, lines, flush };
}

const secrets = {
  name: "Анна Петрова",
  phone: "+79161234567",
  email: "anna@example.com",
  telegram: "@anna_petrova",
  noteText: "мама просила не давать задания на выходных",
  accessToken: "tok_live_secret_123",
  cookie: "sh_session=abc123secret",
  authorization: "Bearer xyz789secret",
};

describe("логгер pino", () => {
  it("[SH-004 AC-4] пишет каждую запись одной строкой JSON", async () => {
    const { logger, lines, flush } = captureLogger();
    logger.info({ status: 200, path: "/healthz" }, "запрос");
    await flush();
    expect(lines).toHaveLength(1);
    const record = JSON.parse(lines[0] ?? "");
    expect(record.msg).toBe("запрос");
    expect(record.status).toBe(200);
    expect(record.path).toBe("/healthz");
  });

  it("[SH-004 AC-4] поля с ПДн и секреты маскируются, в том числе вложенные", async () => {
    const { logger, lines, flush } = captureLogger();
    logger.info(
      {
        ...secrets,
        student: { name: secrets.name, phone: secrets.phone },
        headers: { authorization: secrets.authorization, cookie: secrets.cookie },
      },
      "событие",
    );
    await flush();
    const text = lines.join("");
    for (const value of Object.values(secrets)) {
      expect(text).not.toContain(value);
    }
    const record = JSON.parse(lines[0] ?? "");
    expect(record.name).toBe("[Redacted]");
    expect(record.student.phone).toBe("[Redacted]");
    expect(record.headers.authorization).toBe("[Redacted]");
  });

  it("[SH-004 AC-4] поля без ПДн остаются в записи", async () => {
    const { logger, lines, flush } = captureLogger();
    logger.info({ requestId: "req-1", durationMs: 12 }, "ok");
    await flush();
    const record = JSON.parse(lines[0] ?? "");
    expect(record.requestId).toBe("req-1");
    expect(record.durationMs).toBe(12);
  });
});

describe("защита записей в production", () => {
  beforeEach(() => {
    vi.stubEnv("NODE_ENV", "production");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each(["напрямую", "в err", "во вложенном объекте"])(
    "[SH-074 AC-1] Error %s сохраняет тип и безопасный код",
    async (mode) => {
      const { logger, lines, flush } = captureLogger();
      const error = Object.assign(new TypeError("private-detail anna@example.com +79161234567"), {
        code: "ECONNRESET",
      });
      error.stack = "private-stack at /srv/api.ts:10";
      if (mode === "напрямую") logger.error(error);
      else if (mode === "в err") logger.error({ err: error });
      else logger.error({ context: { failure: error } });
      await flush();
      expect(lines).toHaveLength(1);
      const line = lines[0] ?? "";
      expect(line).not.toMatch(/private-detail|private-stack|anna@example\.com|79161234567/);
      const record = JSON.parse(line);
      expect(record.context?.failure ?? record.err).toMatchObject({ type: "TypeError", code: "ECONNRESET" });
    },
  );

  it("[SH-074 AC-1] исключает сообщение без контактов и код с контактами", async () => {
    const { logger, lines, flush } = captureLogger();
    logger.error(Object.assign(new RangeError("private-detail"), { code: "anna@example.com" }));
    await flush();
    expect(lines.join("")).toContain("RangeError");
    expect(lines.join("")).not.toMatch(/private-detail|anna@example\.com|"stack"/);
  });

  it("[SH-074 AC-1] child скрывает вложенные ошибки до вызова toJSON", async () => {
    const { logger, lines, flush } = captureLogger();
    const failure = Object.assign(new TypeError(), { message: "private-detail", code: "ECONNRESET" });
    const custom = Object.assign(new RangeError(), {
      toJSON: () => ({ message: "private-message", stack: "private-stack" }),
    });
    logger.child({ context: { failure, custom } }).info("ok");
    await flush();
    const line = lines[0] ?? "";
    expect(line).not.toContain("private-");
    expect(JSON.parse(line).context).toEqual({
      failure: { type: "TypeError", code: "ECONNRESET" },
      custom: { type: "RangeError" },
    });
  });

  const id = "550e8400-e29b-41d4-a716-446655440000";
  it.each([
    ["связь anna@example.com +79161234567 сейчас", "связь [Redacted] [Redacted] сейчас"],
    ["+7 999 -123-45-67|a@b.ru", "[Redacted]|[Redacted]"],
    ["8 999 123-45-67 8 912 456-78-90 8 999 123-45-67", "[Redacted] [Redacted] [Redacted]"],
    ["8 999 123-45-67 8 912 456-78-90", "[Redacted] [Redacted]"],
    ["14:30:00,89991234567", "14:30:00,[Redacted]"],
    ["14:30:00,8 999 123-45-67", "14:30:00,[Redacted]"],
    ["14:30:00,999 123-45-67", "14:30:00,[Redacted]"],
    ["14:30:00.89991234567", "14:30:00.[Redacted]"],
    ["14:30:00,123 8 999 123-45-67", "14:30:00,123 [Redacted]"],
    ["14:30:00.123,89991234567", "14:30:00.123,[Redacted]"],
    ["2026-12-15 14:30:00.123 8 999 123-45-67", "2026-12-15 14:30:00.123 [Redacted]"],
    ["2026-12-15 8 999 123-45-67", "2026-12-15 [Redacted]"],
    ["14:30:00 8 999 123-45-67 15:45", "14:30:00 [Redacted] 15:45"],
    [`id=${id}|a@b.ru`, `id=${id}|[Redacted]`],
    [`${id}@example.com`, "[Redacted]"],
  ])("[SH-074 AC-2] маскирует контакты в msg и строковых полях для %s", async (input, expected) => {
    const { logger, lines, flush } = captureLogger();
    logger.info({ detail: input, context: { values: [input] } }, input);
    await flush();
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? "")).toMatchObject({
      msg: expected,
      detail: expected,
      context: { values: [expected] },
    });
  });

  it("[SH-074 AC-2] скрывает контакты, собранные из подстановок", async () => {
    const { logger, lines, flush } = captureLogger();
    logger.info("связь %s@%s и +7 %s %s", "anna", "example.com", "999", "123-45-67");
    await flush();
    expect(JSON.parse(lines[0] ?? "").msg).toBe("связь [Redacted] и [Redacted]");
    expect(lines.join("")).not.toMatch(/anna|example\.com|123-45-67/);
  });

  it.each(["основной", "дочерний"])("[SH-074 AC-4] %s логгер скрывает чувствительные поля в массивах", async (mode) => {
    const { logger, lines, flush } = captureLogger();
    const users = [{ name: secrets.name, headers: { authorization: secrets.authorization }, status: 200 }];
    const child = mode === "дочерний";
    const target = child ? logger.child({ team: { users } }) : logger;
    target.info({ context: { users } }, "запрос");
    await flush();
    const line = lines[0] ?? "";
    expect(line).not.toContain(secrets.name);
    expect(line).not.toContain(secrets.authorization);
    const record = JSON.parse(line);
    const masked = { users: [{ name: "[Redacted]", headers: { authorization: "[Redacted]" }, status: 200 }] };
    expect(record.context).toEqual(masked);
    if (child) expect(record.team).toEqual(masked);
  });
});
