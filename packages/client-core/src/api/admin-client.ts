import createClient from "openapi-fetch";
import type { paths } from "./admin-schema.ts";

export function createAdminClient(baseUrl: string, options: { fetch?: typeof fetch } = {}) {
  return createClient<paths>({ baseUrl, ...options });
}

export type AdminClient = ReturnType<typeof createAdminClient>;
