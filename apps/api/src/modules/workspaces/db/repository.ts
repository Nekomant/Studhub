import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import type { Logger } from "../../../platform/logger/index.ts";
import type { WorkspaceContext } from "../../../platform/sessions/index.ts";
import { workspaces } from "../../accounts/index.ts";
import type { Currency } from "../domain/currencies.ts";

type Settings = {
  name: string;
  defaultCurrency: Currency;
  defaultTimezone: string;
  lateCancelWindowHours: number;
  lateCancelChargePct: number;
  noShowChargePct: number;
};

export function createWorkspacesRepository(databaseUrl: string, logger: Logger) {
  const pool = new pg.Pool({ connectionString: databaseUrl, connectionTimeoutMillis: 2000 });
  pool.on("error", () => logger.warn("Ошибка соединения с БД кабинетов"));
  const db = drizzle(pool);
  const fields = {
    id: workspaces.id,
    name: workspaces.name,
    plan: workspaces.plan,
    defaultCurrency: workspaces.defaultCurrency,
    defaultTimezone: workspaces.defaultTimezone,
    lateCancelWindowHours: workspaces.lateCancelWindowHours,
    lateCancelChargePct: workspaces.lateCancelChargePct,
    noShowChargePct: workspaces.noShowChargePct,
  };
  return {
    close: () => pool.end(),
    async get(ctx: WorkspaceContext) {
      const [row] = await db.select(fields).from(workspaces).where(eq(workspaces.id, ctx.workspaceId));
      return row;
    },
    async update(ctx: WorkspaceContext, changes: { [K in keyof Settings]?: Settings[K] | undefined }, updatedAt: Date) {
      const [row] = await db
        .update(workspaces)
        .set({ ...changes, updatedAt })
        .where(eq(workspaces.id, ctx.workspaceId))
        .returning(fields);
      return row;
    },
  };
}
export type WorkspacesRepository = ReturnType<typeof createWorkspacesRepository>;
