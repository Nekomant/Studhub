import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import YAML from "yaml";

const repoRoot = resolve(import.meta.dirname, "../..");

type Step = { name?: string; run?: string; if?: string; uses?: string; id?: string; with?: Record<string, string> };
type Job = { name?: string; if?: string; needs?: string[]; steps?: Step[] };
type Workflow = { jobs: Record<string, Job> };

describe("Продуктовый CI", () => {
  const workflowText = () => readFileSync(join(repoRoot, ".github/workflows/ci.yml"), "utf8");
  const workflow = () => YAML.parse(workflowText()) as Workflow;

  it("проверяет продукт независимо от трекера", () => {
    expect(Object.keys(workflow().jobs).sort()).toEqual(["checks", "deploy", "image"]);
    expect(workflowText()).not.toMatch(
      /backlog|docs\/|mark-done|spec:check|ac:check|check-spec|ci-mode|factory|doc\.mjs/,
    );
    expect(workflowText()).not.toMatch(/(?:actions|pull-requests|contents): write/);
    expect(workflow().jobs.checks?.if).toBeUndefined();
    const steps = workflow().jobs.checks?.steps ?? [];
    for (const command of [
      "pnpm check",
      "pnpm db:check",
      "pnpm --filter @studhub/admin build",
      "pnpm test --project '!@studhub/tests-api' --project '!legacy-process'",
    ]) {
      expect(
        steps.some((step) => step.run === command),
        command,
      ).toBe(true);
    }
  });

  it("[SH-006 AC-6] в CI есть шаги проверки актуальности клиента OpenAPI и pnpm test:api", () => {
    const steps = workflow().jobs.checks?.steps ?? [];
    for (const command of ["pnpm gen:client:check", "pnpm test:api"]) {
      expect(
        steps.find((candidate) => candidate.run?.trim() === command),
        `нет шага ${command}`,
      ).toBeDefined();
    }
  });

  it("[SH-008 AC-6] в CI есть шаг Playwright E2E с кэшем браузеров", () => {
    const steps = workflow().jobs.checks?.steps ?? [];
    expect(
      steps.find((candidate) => candidate.run?.trim() === "pnpm test:e2e"),
      "нет шага test:e2e",
    ).toBeDefined();
    expect(workflowText()).toMatch(/actions\/cache@/);
    expect(workflowText()).toMatch(/ms-playwright/);
  });
});
