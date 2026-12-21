import { z } from "@hono/zod-openapi";
import { ProblemError } from "../errors/problem.ts";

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
    if (/^[+-]/.test(value)) return false;
    try {
      new Intl.DateTimeFormat("en", { timeZone: value });
      return true;
    } catch {
      return false;
    }
  }, "Неизвестный часовой пояс");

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
