import { sql } from "drizzle-orm";
import {
  bigint,
  char,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core";
import { workspaces } from "../../accounts/index.ts";
import type { Currency } from "../../workspaces/index.ts";

const instant = (name: string) => timestamp(name, { withTimezone: true });
const shared = () => ({
  id: uuid("id").default(sql`uuidv7()`).primaryKey(),
  workspaceId: uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id),
  createdAt: instant("created_at").defaultNow().notNull(),
  updatedAt: instant("updated_at").defaultNow().notNull(),
});

export const students = pgTable(
  "student",
  {
    ...shared(),
    name: text("name").notNull(),
    status: text("status", { enum: ["active", "archived"] })
      .default("active")
      .notNull(),
    timezone: text("timezone").notNull(),
    currency: char("currency", { length: 3 }).$type<Currency>().notNull(),
    telegramUsername: text("telegram_username"),
    phone: text("phone"),
    whatsappPhone: text("whatsapp_phone"),
    meetingPlace: text("meeting_place"),
    level: text("level", { enum: ["A1", "A2", "B1", "B2", "C1", "C2"] }),
    exam: text("exam"),
    examDeadline: date("exam_deadline"),
    about: text("about"),
    lateCancelWindowHours: integer("late_cancel_window_hours"),
    lateCancelChargePct: integer("late_cancel_charge_pct"),
    noShowChargePct: integer("no_show_charge_pct"),
    consentReceivedOn: date("consent_received_on"),
    archivedAt: instant("archived_at"),
  },
  (t) => [
    unique().on(t.workspaceId, t.id),
    check("student_status", sql`${t.status} in ('active','archived')`),
    check("student_currency", sql`${t.currency} in ('RUB','KZT','USD')`),
    check("student_level", sql`${t.level} in ('A1','A2','B1','B2','C1','C2')`),
    check(
      "student_policy",
      sql`num_nonnulls(${t.lateCancelWindowHours},${t.lateCancelChargePct},${t.noShowChargePct}) in (0,3) and ${t.lateCancelWindowHours} between 0 and 168 and ${t.lateCancelChargePct} between 0 and 100 and ${t.noShowChargePct} between 0 and 100`,
    ),
  ],
);

export const prices = pgTable(
  "student_price",
  {
    ...shared(),
    studentId: uuid("student_id").notNull(),
    priceMinor: bigint("price_minor", { mode: "number" }).notNull(),
    validFrom: date("valid_from").notNull(),
  },
  (t) => [
    foreignKey({ columns: [t.workspaceId, t.studentId], foreignColumns: [students.workspaceId, students.id] }),
    unique().on(t.studentId, t.validFrom),
    check("student_price_range", sql`${t.priceMinor} between 0 and 9007199254740991`),
  ],
);
export const goals = pgTable(
  "goal",
  {
    ...shared(),
    studentId: uuid("student_id").notNull(),
    text: text("text").notNull(),
    doneAt: instant("done_at"),
    position: integer("position").notNull(),
  },
  (t) => [
    foreignKey({ columns: [t.workspaceId, t.studentId], foreignColumns: [students.workspaceId, students.id] }),
    index("goal_order").on(t.studentId, t.position),
    check("goal_position", sql`${t.position} >= 0`),
  ],
);
