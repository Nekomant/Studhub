import { z } from "@hono/zod-openapi";
import { ProblemError } from "../../platform/errors/problem.ts";
import { timezone } from "../../platform/validation/settings.ts";
import { type Currency, currencyDigits } from "../workspaces/index.ts";

export const status = z.enum(["active", "archived"]);
export const currency = z.enum(Object.keys(currencyDigits) as Currency[]);
const amountMinor = z.int().min(0).max(Number.MAX_SAFE_INTEGER);
const percent = z.int().min(0).max(100);
const policy = z.strictObject({
  lateCancelWindowHours: z.int().min(0).max(168),
  lateCancelChargePct: percent,
  noShowChargePct: percent,
});
const text = (limit: number, trim = false) =>
  (trim ? z.string().trim().min(1) : z.string())
    .refine((s) => !s.includes("\0") && s.isWellFormed() && Array.from(s).length <= limit)
    .openapi({ maxLength: limit });
const phone = z
  .string()
  .regex(/^\+\d(?: *\d){9,14}$/)
  .overwrite((s) => s.replaceAll(" ", ""))
  .nullable();
const goalText = text(5000, true);
const fields = z.strictObject({
  name: text(100, true),
  timezone,
  telegramUsername: z
    .string()
    .regex(/^@?[A-Za-z0-9_]{5,32}$/)
    .overwrite((s) => (s.startsWith("@") ? s : `@${s}`))
    .nullable(),
  phone,
  whatsappPhone: phone,
  meetingPlace: text(500).nullable(),
  exam: text(100).nullable(),
  about: text(5000).nullable(),
  level: z.enum(["A1", "A2", "B1", "B2", "C1", "C2"]).nullable(),
  examDeadline: z.iso
    .date()
    .refine((d) => !d.startsWith("0000"))
    .nullable(),
  cancellationPolicy: policy.nullable(),
});
export const createStudent = fields
  .partial()
  .extend({
    name: fields.shape.name,
    price: z.strictObject({ amountMinor, currency: currency.optional() }),
    goals: z.array(goalText).optional(),
  })
  .openapi("CreateStudent");
const nonempty = (v: object) => Object.keys(v).length > 0;
export const updateStudent = fields.partial().refine(nonempty).openapi("UpdateStudent", { minProperties: 1 });
export const createGoal = z.strictObject({ text: goalText });
export const updateGoal = z
  .strictObject({ text: goalText, done: z.boolean(), position: z.int().nonnegative() })
  .partial()
  .refine(nonempty)
  .openapi({ minProperties: 1 });
export const goal = z
  .strictObject({ id: z.uuid(), text: goalText, position: z.int().nonnegative(), doneAt: z.iso.datetime().nullable() })
  .openapi("Goal");
export const studentRow = z
  .strictObject({ id: z.uuid(), name: fields.shape.name, status, level: fields.shape.level })
  .openapi("StudentRow");
export const student = fields
  .extend({
    ...studentRow.shape,
    timezone: z.string(),
    archivedAt: z.iso.datetime().nullable(),
    price: z.strictObject({ amountMinor, currency, validFrom: z.iso.date() }),
    effectiveCancellationPolicy: policy,
    goals: z.array(goal),
  })
  .openapi("Student");
export type CreateStudent = z.infer<typeof createStudent>;
export type UpdateStudent = z.infer<typeof updateStudent>;
export type UpdateGoal = z.infer<typeof updateGoal>;

export function missing(): never {
  throw new ProblemError({ status: 404, code: "not_found", title: "Запись не найдена" });
}
export function invalid(paths: string[]): never {
  throw new ProblemError({
    status: 422,
    code: "validation_failed",
    title: "Проверьте поля",
    details: paths.map((path) => ({ path, message: "Недопустимое значение поля" })),
  });
}
