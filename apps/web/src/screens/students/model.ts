import type { components } from "@studhub/client-core";
import { validZone } from "../zones.tsx";
export type Student = components["schemas"]["Student"];
export type Row = components["schemas"]["StudentRow"];
export type Update = components["schemas"]["UpdateStudent"];
export const collection = "/api/v1/workspaces/{wid}/students";
export const resource = "/api/v1/workspaces/{wid}/students/{id}";
export const action =
  "inline-flex min-h-11 items-center justify-center rounded-lg bg-plum px-4 py-2 text-on-plum hover:bg-plum-hover disabled:opacity-50";
export const limit =
  "На Free можно добавить до пяти активных учеников. Можно архивировать неактивных или перейти на Pro.";

export function minor(value: string) {
  if (!/^\d+([.,]\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(/[.,]/);
  const n = Number(whole + fraction.padEnd(2, "0"));
  return Number.isSafeInteger(n) ? n : null;
}
export function money({ amountMinor, currency }: Student["price"]) {
  const amount = BigInt(amountMinor);
  const cents = amount % 100n;
  return (amount / 100n).toLocaleString("ru-RU") + (cents ? "," + String(cents).padStart(2, "0") : "") + " " + currency;
}
export const rules = {
  lateCancelWindowHours: ["Окно поздней отмены, ч", 168],
  lateCancelChargePct: ["Поздняя отмена, %", 100],
  noShowChargePct: ["Неявка, %", 100],
} as const;
export const policyKeys = Object.keys(rules) as (keyof typeof rules)[];
const lengths: Record<string, number> = { name: 100, meetingPlace: 500, exam: 100, about: 5000 };
export function validate(key: string, value: string) {
  const goal = key.startsWith("goals.");
  const max = goal ? 5000 : lengths[key];
  const text = goal || key === "name" ? value.trim() : value;
  if ((goal || key === "name") && !text) return "Заполните поле";
  if (max && Array.from(text).length > max) return "Максимум " + max + " символов";
  if (key === "timezone" && !validZone(value)) return "Укажите часовой пояс IANA";
  if (key === "price.amountMinor" && minor(value) === null)
    return "Введите от 0 до 90 071 992 547 409,91 с точностью до сотых";
  if (key === "telegramUsername" && value && !/^@?[A-Za-z0-9_]{5,32}$/.test(value))
    return "От 5 до 32 латинских букв, цифр или знаков _";
  if ((key === "phone" || key === "whatsappPhone") && value && !/^\+\d(?: *\d){9,14}$/.test(value))
    return "Введите + и от 10 до 15 цифр";
  if (key === "examDeadline" && value) {
    const date = new Date(value + "T00:00:00Z");
    if (
      !/^\d{4}-\d\d-\d\d$/.test(value) ||
      value.startsWith("0000") ||
      Number.isNaN(date.valueOf()) ||
      !date.toISOString().startsWith(value)
    )
      return "Введите дату в формате ГГГГ-ММ-ДД";
  }
  for (const part of policyKeys) {
    const cap = rules[part][1];
    if (key === "cancellationPolicy." + part && (!/^\d+$/.test(value) || Number(value) > cap))
      return "Введите целое число от 0 до " + cap;
  }
  return "";
}
export const optional = [
  "telegramUsername",
  "phone",
  "whatsappPhone",
  "meetingPlace",
  "exam",
  "examDeadline",
  "about",
] as const;
export function profile(fields: Record<string, string>, custom: boolean, student: Student | undefined) {
  const value: Update = {
    name: fields.name?.trim() ?? "",
    timezone: fields.timezone ?? "",
    level: (fields.level || null) as Student["level"],
    cancellationPolicy: custom
      ? {
          lateCancelWindowHours: Number(fields["cancellationPolicy.lateCancelWindowHours"]),
          lateCancelChargePct: Number(fields["cancellationPolicy.lateCancelChargePct"]),
          noShowChargePct: Number(fields["cancellationPolicy.noShowChargePct"]),
        }
      : null,
  };
  for (const key of optional) value[key] = fields[key] || null;
  if (student) {
    for (const key of Object.keys(value) as (keyof Update)[]) {
      if (key === "cancellationPolicy" && value[key] && student[key]) {
        if (policyKeys.every((k) => value.cancellationPolicy?.[k] === student.cancellationPolicy?.[k]))
          delete value[key];
      } else if (value[key] === student[key]) delete value[key];
    }
  }
  return value;
}
