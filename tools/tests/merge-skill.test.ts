import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Тесты SH-108 AC-6: скилл /merge мапит команду владельца «слить/влить» на factory merge
// по детерминированному чек-листу: проверить CI → слияние → ответ одной строкой.

const repoRoot = resolve(import.meta.dirname, "../..");
const read = (path: string) => readFileSync(join(repoRoot, path), "utf8");
const SKILL = ".agents/skills/merge/SKILL.md";

function skillText() {
  expect(existsSync(join(repoRoot, SKILL)), ".claude/skills/merge/SKILL.md не существует").toBe(true);
  return read(SKILL);
}

function frontmatter(text: string): Record<string, string> {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!match?.[1]) throw new Error("нет frontmatter");
  return Object.fromEntries(
    match[1].split("\n").map((line) => {
      const at = line.indexOf(":");
      return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
    }),
  );
}

describe("[SH-108 AC-6] скилл /merge", () => {
  it("[SH-108 AC-6] frontmatter: name merge, разрешён вызов по команде владельца, нет model", () => {
    const fields = frontmatter(skillText());
    expect(fields.name).toBe("merge");
    expect(fields["disable-model-invocation"]).not.toBe("true");
    expect(fields).not.toHaveProperty("model");
  });

  it.each(["слить SH-NNN", "влить SH-NNN"])("[SH-108 AC-6] Codex видит команду «%s» вне /ready", (phrase) => {
    const { description } = frontmatter(skillText());
    expect(description).toContain(phrase);
    expect(description).toContain("factory merge");
  });

  it("[SH-108 AC-6] мапит «слить»/«влить» на factory merge", () => {
    const text = skillText();
    expect(text).toMatch(/слить/);
    expect(text).toMatch(/влить/);
    expect(text).toContain("factory merge");
  });

  it("[SH-108 AC-6] чек-лист: проверить CI → слияние → ответ одной строкой", () => {
    const text = skillText();
    const steps = text.slice(text.indexOf("## Порядок"), text.indexOf("## Запреты"));
    expect(steps.indexOf("gh pr checks")).toBeGreaterThanOrEqual(0);
    const approvalStep = steps.slice(steps.indexOf("1. "), steps.indexOf("2. "));
    expect(approvalStep).toMatch(/Прими только прямое добро владельца/);
    expect(approvalStep).toMatch(/«слить»/);
    expect(approvalStep).toMatch(/«влить»/);
    const ciStep = steps.slice(steps.indexOf("2. "), steps.indexOf("3. "));
    expect(ciStep).toMatch(/только после успешных проверок/);
    expect(ciStep).toMatch(/проверки упали, сообщи причину/);
    expect(steps.indexOf("pnpm factory merge")).toBeGreaterThan(steps.indexOf("gh pr checks"));
    expect(steps.indexOf("gh pr view")).toBeGreaterThan(steps.indexOf("pnpm factory merge"));
    expect(steps.indexOf("Ответь одной строкой")).toBeGreaterThan(steps.indexOf("gh pr view"));
    expect(text).toContain("factory merge");
  });
});
