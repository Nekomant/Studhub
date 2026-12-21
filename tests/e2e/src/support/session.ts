import type { Page } from "@playwright/test";

// Тесты оболочки работают с готовым профилем, без общего аккаунта OAuth.
export async function signedIn(page: Page) {
  await page.route("**/api/v1/me", (route) =>
    route.fulfill({
      json: {
        id: "af10f46c-653a-48d3-b1da-3f86a840e0fa",
        displayName: "Анна",
        avatarUrl: null,
        timezone: "UTC",
        consentsRequired: [],
        workspaces: [{ id: "9bcf58df-3182-44d4-9235-6e3b95cec64a", name: "Мой кабинет", role: "owner" }],
      },
    }),
  );
}
