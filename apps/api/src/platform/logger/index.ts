import pino, { type Bindings, type ChildLoggerOptions, type DestinationStream, type Logger } from "pino";

export type { Logger };

// Поля, в которых могут быть ПДн или секреты (ТД §9). Совпадение по имени поля без учёта регистра.
// Значения в логах не пишем, даже частично.
const SENSITIVE_KEY = /name|phone|email|telegram|token|secret|password|cookie|authorization|note|^summary$|^plan$/i;
const MASK = "[Redacted]";

const EMAIL = /(?<![\p{L}\d_+.'%-])[\p{L}\d_+.'%-]+@[\p{L}\d-]+(?:\.[\p{L}\d-]+)+/gu;
const UUID = /\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/i;
const DATE_OR_TIME = /\b(?:\d{4}-\d{2}-\d{2}|\d{2}\.\d{2}\.\d{4}|\d{1,2}:\d{2}(?::\d{2})?)\b/;
const PRESERVED = new RegExp(`(${UUID.source}|${DATE_OR_TIME.source})`, "gi");
const PHONE_DIGITS = /(?<!\d)(?:\+|\()?\d(?:[\s().-]*\d){9,14}/;
const PHONE = new RegExp(`${PHONE_DIGITS.source}(?!\\d)`, "g");
// В списке номеров останавливаемся на первом пробеле, после которого есть ещё один телефон.
const BEFORE_PHONE = new RegExp(`${PHONE_DIGITS.source}?(?=\\s+${PHONE.source})`, "g");

const MILLIS_BEFORE_PHONE = new RegExp(`^[.,]\\d{3}(?=\\s+${PHONE.source})`);

function maskPhones(part: string, previous?: string): string {
  // После времени запятая может отделять сам телефон. Сохраняем миллисекунды,
  // только если за ними начинается самостоятельный номер.
  const millis = previous?.includes(":") ? (part.match(MILLIS_BEFORE_PHONE)?.[0] ?? "") : "";
  return millis + part.slice(millis.length).replace(BEFORE_PHONE, MASK).replace(PHONE, MASK);
}

function maskContacts(text: string): string {
  // Сначала адрес целиком: его локальная часть может быть UUID.
  const masked = text.includes("@") ? text.replace(EMAIL, MASK) : text;
  if (!/\d/.test(masked)) return masked;
  // Не даём шаблону телефона захватить цифры соседней даты, времени или UUID.
  return masked
    .split(PRESERVED)
    .map((part, index, parts) => (index % 2 ? part : maskPhones(part, parts[index - 1])))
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
  const logger = pino(
    {
      level: options.level,
      hooks: {
        logMethod(args, method) {
          // Pino сам копирует Error.message в msg. Убираем исключения до подстановок.
          const safe = args.map((arg) => (typeof arg === "object" ? maskSensitive(arg) : arg));
          if (args[0] instanceof Error) safe[0] = { err: safe[0] };
          method.apply(this, safe as typeof args);
        },
        streamWrite(line) {
          // Маскируем контакты, собранные из нескольких подстановок в msg.
          return `${JSON.stringify(maskSensitive(JSON.parse(line)))}\n`;
        },
      },
    },
    options.destination,
  );

  // Pino сериализует поля child сразу, до вызова logMethod. Дочерние логгеры наследуют эти методы.
  const { child, setBindings } = logger;
  logger.child = function <Levels extends string = never>(
    this: Logger,
    bindings: Bindings,
    options?: ChildLoggerOptions<Levels>,
  ) {
    return (child<Levels>).call(this, maskSensitive(bindings) as Bindings, options);
  };
  logger.setBindings = function (bindings) {
    setBindings.call(this, maskSensitive(bindings) as Bindings);
  };
  return logger;
}
