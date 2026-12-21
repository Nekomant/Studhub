import { atom, computed } from "nanostores";
import type { ApiClient } from "./api/client.ts";
import type { paths } from "./api/schema.ts";

export type Profile = paths["/api/v1/me"]["get"]["responses"][200]["content"]["application/json"];
export type Session = { state: "loading" | "unavailable" | "guest" } | { state: "active"; profile: Profile };

export function createSession(api: ApiClient) {
  const session = atom<Session>({ state: "loading" });
  const workspace = computed(session, (value) =>
    value.state === "active" ? (value.profile.workspaces[0] ?? null) : null,
  );
  let revision = 0;
  function clear() {
    revision++;
    session.set({ state: "guest" });
  }
  async function refresh() {
    const current = ++revision;
    session.set({ state: "loading" });
    try {
      const { data } = await api.GET("/api/v1/me");
      if (current === revision) session.set(data ? { state: "active", profile: data } : { state: "unavailable" });
    } catch {
      if (current === revision) session.set({ state: "unavailable" });
    }
  }
  api.use({
    async onResponse({ response, schemaPath }) {
      if (response.status === 401) clear();
      if (response.status === 403 && schemaPath !== "/api/v1/me") {
        const problem = await response
          .clone()
          .json()
          .catch(() => null);
        if (problem?.code === "consent_required") await refresh();
      }
    },
  });
  return { session, workspace, refresh, clear };
}
