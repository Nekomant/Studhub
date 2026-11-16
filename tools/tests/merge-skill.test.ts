import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Тесты SH-108 AC-6: скилл /merge мапит команду владельца «слить/влить» на factory merge
// по детерминированному чек-листу: проверить CI → слияние → ответ одной строкой.

const repoRoot = resolve(import.meta.dirname, "../..");
const read = (path: string) => readFileSync(join(repoRoot, path), "utf8");
const SKILL = ".claude/skills/merge/SKILL.md";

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
  it("[SH-108 AC-6] frontmatter: name merge, disable-model-invocation: true, нет model", () => {
    const fields = frontmatter(skillText());
    expect(fields.name).toBe("merge");
    expect(fields["disable-model-invocation"]).toBe("true");
    expect(fields).not.toHaveProperty("model");
  });

  it("[SH-108 AC-6] мапит «слить»/«влить» на factory merge", () => {
    const text = skillText();
    expect(text).toMatch(/слить|влить/);
    expect(text).toContain("factory merge");
  });

  it("[SH-108 AC-6] чек-лист: проверить CI → слияние → ответ одной строкой", () => {
    const text = skillText();
    expect(text).toMatch(/\bCI\b/);
    expect(text).toMatch(/одной строкой|одна строка/);
    expect(text).toContain("factory merge");
  });
});
