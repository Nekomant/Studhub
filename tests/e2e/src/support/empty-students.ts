import type { Page } from "@playwright/test";

const workspaceId = "9bcf58df-3182-44d4-9235-6e3b95cec64a";

// Без OAuth сервер ответил бы 401 на загрузку списка при переходе в раздел.
export async function emptyStudents(page: Page, wid = workspaceId) {
  await page.route(`**/api/v1/workspaces/${wid}/students?status=active`, (route) =>
    route.request().method() === "GET" ? route.fulfill({ json: { items: [] } }) : route.fallback(),
  );
}
