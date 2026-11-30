import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import YAML from "yaml";

// Тесты SH-108 AC-2: агент sh-red-tests (gpt-6.2-sol, пишет только красные тесты
// с метками [SH-NNN AC-n] для коммита фабрикой).

const repoRoot = resolve(import.meta.dirname, "../..");
const read = (path: string) => readFileSync(join(repoRoot, path), "utf8");
const AGENT = ".claude/agents/sh-red-tests.md";

function agentFile() {
  if (!existsSync(join(repoRoot, AGENT))) return null;
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(read(AGENT));
  if (!match?.[1]) throw new Error(`в ${AGENT} нет frontmatter`);
  return { meta: YAML.parse(match[1]) as Record<string, unknown>, body: match[2] ?? "" };
}

const toolList = (value: unknown) =>
  (Array.isArray(value) ? value : String(value).split(",")).map((tool) => String(tool).trim()).filter(Boolean);

describe("[SH-108 AC-2] агент sh-red-tests", () => {
  it("[SH-108 AC-2] файл .claude/agents/sh-red-tests.md существует", () => {
    expect(existsSync(join(repoRoot, AGENT))).toBe(true);
  });

  it("[SH-108 AC-2] frontmatter: name sh-red-tests, модель gpt-6.2-sol, инструменты записи", () => {
    const file = agentFile();
    expect(file).not.toBeNull();
    if (!file) return;
    expect(file.meta.name).toBe("sh-red-tests");
    expect(file.meta.model).toBe("gpt-6.2-sol");
    const tools = toolList(file.meta.tools);
    expect(tools).toContain("Edit");
    expect(tools).toContain("Write");
    expect(tools).toContain("Bash");
  });

  it("[SH-108 AC-2] тело: пишет только красные тесты с метками [SH-NNN AC-n] для коммита фабрикой", () => {
    const file = agentFile();
    expect(file).not.toBeNull();
    if (!file) return;
    expect(file.body).toMatch(/Каждый тест начинается с метки `\[SH-NNN AC-n\]`/);
    expect(file.body).toMatch(/Тест должен падать по правильной причине: нет функции, эндпоинта или поведения/);
    expect(file.body).toMatch(/коммит|commit/);
  });

  it("[SH-108 AC-2] тело: реализацию не пишет", () => {
    const file = agentFile();
    expect(file).not.toBeNull();
    if (!file) return;
    expect(file.body).toMatch(/Не пиши реализацию/);
    expect(file.body).toMatch(/только файлы тестов/);
  });
});
