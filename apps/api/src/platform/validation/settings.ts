import { z } from "@hono/zod-openapi";
import { ProblemError } from "../errors/problem.ts";
import { ianaTimezones } from "./iana.ts";

export const settingsName = z
  .string()
  .trim()
  .min(1)
  .max(100)
  .refine((value) => !value.includes("\0"), "Недопустимый символ");
export const timezone = z
  .string()
  .min(1)
  .refine((value) => {
    if (!ianaTimezones.has(value)) return false;
    // В tzdata есть служебные записи (Factory), которые не поддерживает Intl.
    try {
      new Intl.DateTimeFormat("en", { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, "Неизвестный часовой пояс")
  .describe("Идентификатор зоны или ссылка IANA");

export function validateSettings(result: { success: true } | { success: false; error: z.ZodError }) {
  if (result.success) return undefined;
  throw new ProblemError({
    status: 422,
    code: "validation_failed",
    title: "Проверьте настройки",
    details: result.error.issues.flatMap((issue) => {
      const paths = issue.code === "unrecognized_keys" ? issue.keys : [issue.path.join(".") || "(корень)"];
      return paths.map((path) => ({ path, message: "Недопустимое значение поля" }));
    }),
  });
}
