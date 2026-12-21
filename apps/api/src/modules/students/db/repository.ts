import { and, asc, count, eq, gt, gte, lt, lte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { ProblemError } from "../../../platform/errors/problem.ts";
import type { Logger } from "../../../platform/logger/index.ts";
import type { WorkspaceContext } from "../../../platform/sessions/index.ts";
import { users, workspaces } from "../../accounts/index.ts";
import { type CreateStudent, currency, invalid, missing, type UpdateGoal, type UpdateStudent } from "../contract.ts";
import { goals, prices, students } from "./schema.ts";

function profile({ cancellationPolicy, ...fields }: UpdateStudent) {
  if (cancellationPolicy === null)
    return { ...fields, lateCancelWindowHours: null, noShowChargePct: null, lateCancelChargePct: null };
  return { ...fields, ...cancellationPolicy };
}

function presentGoal({ id, text, position, doneAt }: typeof goals.$inferSelect) {
  return { id, text, position, doneAt: doneAt?.toISOString() ?? null };
}

export function createStudentsRepository(databaseUrl: string, logger: Logger) {
  const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 2000 });
  pool.on("error", () => logger.warn("Ошибка соединения с БД учеников"));
  const db = drizzle(pool);
  type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

  const byId = (ctx: WorkspaceContext, id: string) =>
    and(eq(students.workspaceId, ctx.workspaceId), eq(students.id, id));
  const ownedGoals = (ctx: WorkspaceContext, id: string) =>
    and(eq(goals.workspaceId, ctx.workspaceId), eq(goals.studentId, id));

  async function settings(tx: Tx, ctx: WorkspaceContext, now: Date) {
    const [row] = await tx
      .select({
        zone: users.timezone,
        defaultCurrency: workspaces.defaultCurrency,
        policy: {
          lateCancelWindowHours: workspaces.lateCancelWindowHours,
          noShowChargePct: workspaces.noShowChargePct,
          lateCancelChargePct: workspaces.lateCancelChargePct,
        },
      })
      .from(workspaces)
      .innerJoin(users, eq(users.id, ctx.userId))
      .where(eq(workspaces.id, ctx.workspaceId));
    if (!row) return missing();
    const today = new Intl.DateTimeFormat("sv-SE", {
      timeZone: row.zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
    return { ...row, today };
  }

  async function priceOn(tx: Tx | typeof db, ctx: WorkspaceContext, id: string, date: string) {
    const [price] = await tx
      .select({ currency: students.currency, amountMinor: prices.priceMinor, validFrom: prices.validFrom })
      .from(prices)
      .innerJoin(students, and(eq(students.id, prices.studentId), eq(students.workspaceId, prices.workspaceId)))
      .where(and(eq(prices.workspaceId, ctx.workspaceId), eq(prices.studentId, id)))
      // Сначала последняя цена до даты включительно. Если таких нет, берём первую будущую.
      .orderBy(
        sql`case when ${prices.validFrom} <= ${date} then ${prices.validFrom} end desc nulls last`,
        asc(prices.validFrom),
      )
      .limit(1);
    return price ?? missing();
  }

  async function readGoals(tx: Tx, ctx: WorkspaceContext, id: string) {
    return (await tx.select().from(goals).where(ownedGoals(ctx, id)).orderBy(goals.position)).map(presentGoal);
  }

  async function card(tx: Tx, ctx: WorkspaceContext, id: string, config: Awaited<ReturnType<typeof settings>>) {
    const [row] = await tx.select().from(students).where(byId(ctx, id));
    if (!row) return missing();
    const {
      lateCancelWindowHours,
      lateCancelChargePct,
      noShowChargePct,
      archivedAt,
      createdAt,
      updatedAt,
      consentReceivedOn,
      workspaceId,
      currency,
      ...fields
    } = row;
    const cancellationPolicy =
      lateCancelWindowHours !== null && lateCancelChargePct !== null && noShowChargePct !== null
        ? { lateCancelWindowHours, lateCancelChargePct, noShowChargePct }
        : null;
    return {
      ...fields,
      archivedAt: archivedAt?.toISOString() ?? null,
      cancellationPolicy,
      effectiveCancellationPolicy: cancellationPolicy ?? config.policy,
      price: await priceOn(tx, ctx, id, config.today),
      goals: await readGoals(tx, ctx, id),
    };
  }

  // Блокируем родителя до чтения позиций. Все изменения одного списка идут последовательно.
  async function lockStudent(tx: Tx, ctx: WorkspaceContext, id: string) {
    const [s] = await tx.select({ id: students.id }).from(students).where(byId(ctx, id)).for("update");
    if (!s) missing();
  }
  async function goalCount(tx: Tx, ctx: WorkspaceContext, id: string) {
    const [row] = await tx.select({ n: count() }).from(goals).where(ownedGoals(ctx, id));
    return row?.n ?? 0;
  }
  async function changeGoal(ctx: WorkspaceContext, id: string, goalId: string, now: Date, changes: UpdateGoal | null) {
    return db.transaction(async (tx) => {
      await lockStudent(tx, ctx, id);
      const owned = ownedGoals(ctx, id);
      const target = and(owned, eq(goals.id, goalId));
      const [old] = await tx.select().from(goals).where(target);
      if (!old) return missing();
      if (!changes) {
        await tx.delete(goals).where(target);
        await tx
          .update(goals)
          .set({ position: sql`${goals.position}-1`, updatedAt: now })
          .where(and(owned, gt(goals.position, old.position)));
        return null;
      }
      const position = changes.position ?? old.position;
      if (position !== old.position) {
        if (position >= (await goalCount(tx, ctx, id))) invalid(["position"]);
        const earlier = position < old.position;
        const range = earlier
          ? and(gte(goals.position, position), lt(goals.position, old.position))
          : and(gt(goals.position, old.position), lte(goals.position, position));
        await tx
          .update(goals)
          .set({ position: sql`${goals.position} + ${earlier ? 1 : -1}`, updatedAt: now })
          .where(and(owned, range));
      }
      const doneAt = changes.done === undefined ? old.doneAt : changes.done ? (old.doneAt ?? now) : null;
      const [row] = await tx
        .update(goals)
        .set({ position, text: changes.text, doneAt, updatedAt: now })
        .where(target)
        .returning();
      return row ? presentGoal(row) : missing();
    });
  }
  return {
    close: () => pool.end(),
    priceOn: (ctx: WorkspaceContext, id: string, date: string) => priceOn(db, ctx, id, date),
    async list(ctx: WorkspaceContext, status?: "active" | "archived") {
      return db
        .select({ id: students.id, name: students.name, status: students.status, level: students.level })
        .from(students)
        .where(and(eq(students.workspaceId, ctx.workspaceId), status ? eq(students.status, status) : undefined))
        .orderBy(students.name, students.id);
    },
    get: (ctx: WorkspaceContext, id: string, now: Date) =>
      db.transaction(async (tx) => card(tx, ctx, id, await settings(tx, ctx, now)), {
        isolationLevel: "repeatable read",
        accessMode: "read only",
      }),
    create: (ctx: WorkspaceContext, input: CreateStudent, now: Date) =>
      db.transaction(async (tx) => {
        const { workspaceId } = ctx;
        const [workspace] = await tx
          .select({ plan: workspaces.plan })
          .from(workspaces)
          .where(eq(workspaces.id, workspaceId))
          .for("update");
        if (!workspace) return missing();
        if (workspace.plan === "free") {
          const [active] = await tx
            .select({ n: count() })
            .from(students)
            .where(and(eq(students.workspaceId, workspaceId), eq(students.status, "active")));
          if (active && active.n >= 5)
            throw new ProblemError({ status: 409, code: "student_limit_reached", title: "Достигнут лимит учеников" });
        }
        const config = await settings(tx, ctx, now);
        const { price, goals: texts = [], ...fields } = input;
        const shared = { workspaceId, createdAt: now, updatedAt: now };
        const [row] = await tx
          .insert(students)
          .values({
            ...profile(fields),
            ...shared,
            name: fields.name,
            timezone: fields.timezone ?? config.zone,
            currency: price.currency ?? currency.parse(config.defaultCurrency),
          })
          .returning({ id: students.id });
        if (!row) throw Error("Ученик не создан");
        const studentId = row.id;
        await tx
          .insert(prices)
          .values({ ...shared, studentId, priceMinor: price.amountMinor, validFrom: config.today });
        for (let i = 0; i < texts.length; i += 1000) {
          await tx
            .insert(goals)
            .values(texts.slice(i, i + 1000).map((text, j) => ({ ...shared, studentId, text, position: i + j })));
        }
        return card(tx, ctx, studentId, config);
      }),
    update: (ctx: WorkspaceContext, id: string, changes: UpdateStudent, now: Date) =>
      db.transaction(async (tx) => {
        await tx
          .update(students)
          .set({ ...profile(changes), updatedAt: now })
          .where(byId(ctx, id));
        return card(tx, ctx, id, await settings(tx, ctx, now));
      }),
    listGoals: (ctx: WorkspaceContext, id: string) =>
      db.transaction(
        async (tx) => {
          const [s] = await tx.select({ id: students.id }).from(students).where(byId(ctx, id));
          if (!s) return missing();
          return readGoals(tx, ctx, id);
        },
        { isolationLevel: "repeatable read", accessMode: "read only" },
      ),
    addGoal: (ctx: WorkspaceContext, studentId: string, text: string, now: Date) =>
      db.transaction(async (tx) => {
        await lockStudent(tx, ctx, studentId);
        const position = await goalCount(tx, ctx, studentId);
        const [row] = await tx
          .insert(goals)
          .values({ workspaceId: ctx.workspaceId, studentId, position, text, createdAt: now, updatedAt: now })
          .returning();
        return row ? presentGoal(row) : missing();
      }),
    updateGoal: async (ctx: WorkspaceContext, id: string, goalId: string, changes: UpdateGoal, now: Date) =>
      (await changeGoal(ctx, id, goalId, now, changes)) ?? missing(),
    deleteGoal: (ctx: WorkspaceContext, id: string, goalId: string, now: Date) =>
      changeGoal(ctx, id, goalId, now, null),
  };
}
export type StudentsRepository = ReturnType<typeof createStudentsRepository>;
