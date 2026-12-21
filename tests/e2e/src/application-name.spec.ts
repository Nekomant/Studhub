import { expect, test } from "@playwright/test";

test("В документе есть одно имя приложения", async ({ page }) => {
  await page.goto("/login");
  const names = await page
    .locator('meta[name="application-name"]')
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("content")));
  expect(names).toEqual(["Studhub"]);
});
