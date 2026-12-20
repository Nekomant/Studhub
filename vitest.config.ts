import { defineConfig } from "vitest/config";

// Проверки прежнего процесса остаются доступны локально до завершения перехода.
const legacy = [
  "check-ac-coverage",
  "check-spec",
  "codex-worker-guard",
  "docs-dedup",
  "factory",
  "legacy-process",
  "mark-done",
  "merge-skill",
  "ready-skill",
  "sh-red-tests",
  "sh-retro",
  "sh-reviewer",
  "sh-spec-critic",
  "sh-verifier",
  "sh-worker",
  "trim-skills",
].map((name) => `tools/tests/${name}.test.ts`);

// Один запуск `pnpm test` проходит по всем проектам. Пакет без своего
// vitest.config.ts берёт настройки по умолчанию. tests/e2e запускает Playwright,
// поэтому его здесь нет.
export default defineConfig({
  test: {
    passWithNoTests: true,
    projects: [
      "apps/api",
      "apps/web",
      "packages/client-core",
      "packages/ui-tokens",
      "tests/api",
      // tools запускает настоящий git и скрипты проекта: под нагрузкой не укладывается в 5 секунд по умолчанию.
      { test: { name: "tools", include: ["tools/tests/**/*.test.ts"], exclude: legacy, testTimeout: 10_000 } },
      { test: { name: "legacy-process", include: legacy, testTimeout: 10_000 } },
    ],
  },
});
