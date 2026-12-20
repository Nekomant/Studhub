import pino, { type DestinationStream, type Logger } from "pino";

export type { Logger };

// Поля, в которых могут быть ПДн или секреты (ТД §9). Совпадение по имени поля без учёта регистра.
// Значения в логах не пишем, даже частично.
const SENSITIVE_KEY = /name|phone|email|telegram|token|secret|password|cookie|authorization|note|^summary$|^plan$/i;
const MASK = "[Redacted]";

const EMAIL = /(?<![\p{L}\d_+.'%-])[\p{L}\d_+.'%-]+@[\p{L}\d-]+(?:\.[\p{L}\d-]+)+/gu;
const UUID = /\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/i;
const DATE_OR_TIME = /\b(?:\d{4}-\d{2}-\d{2}|\d{2}\.\d{2}\.\d{4}|\d{1,2}:\d{2}(?::\d{2})?)\b/;
const PRESERVED = new RegExp(`(${UUID.source}|${DATE_OR_TIME.source})`, "gi");
const PHONE = /(?<!\d)(?:\+|\()?\d(?:[\s().-]*\d){9,14}(?!\d)/g;

function maskContacts(text: string): string {
  // Сначала адрес целиком: его локальная часть может быть UUID.
  const masked = text.includes("@") ? text.replace(EMAIL, MASK) : text;
  if (!/\d/.test(masked)) return masked;
  // Не даём шаблону телефона захватить цифры соседней даты, времени или UUID.
  return masked
    .split(PRESERVED)
    .map((part, index) => (index % 2 ? part : part.replace(PHONE, MASK)))
    .join("");
}

function describeError(error: Error) {
  const type = /^[A-Za-z][\w.]{0,63}$/.test(error.name) ? error.name : "Error";
  const code = "code" in error ? error.code : undefined;
  return typeof code === "string" && /^[a-zA-Z][\w.-]{0,63}$/.test(code) ? { type, code } : { type };
}

export function maskSensitive(value: unknown): unknown {
  if (typeof value === "string") return maskContacts(value);
  if (value instanceof Error) return describeError(value);
  if (Array.isArray(value)) return value.map(maskSensitive);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, inner]) => [key, SENSITIVE_KEY.test(key) ? MASK : maskSensitive(inner)]),
  );
}

export function createLogger(options: { level: string; destination?: DestinationStream }): Logger {
  return pino(
    {
      level: options.level,
      // Pino применяет сериализатор err и к полям при создании child().
      serializers: { err: maskSensitive },
      hooks: {
        logMethod(args, method) {
          // Pino сам копирует Error.message в msg. Убираем исключения до подстановок.
          const safe = args.map((arg) => (typeof arg === "object" ? maskSensitive(arg) : arg));
          if (args[0] instanceof Error) safe[0] = { err: safe[0] };
          method.apply(this, safe as typeof args);
        },
        streamWrite(line) {
          // Только здесь доступны и готовое msg, и поля, заданные при создании child().
          return `${JSON.stringify(maskSensitive(JSON.parse(line)))}\n`;
        },
      },
    },
    options.destination,
  );
}
