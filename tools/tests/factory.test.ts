import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

// Тесты SH-093 и SH-098: скрипт `scripts/factory.mjs` (`pnpm factory run`), модули `scripts/lib/factory-state.mjs`,
// `scripts/lib/factory-tools.mjs` и `scripts/lib/local-env.mjs`.
// Каждый тест собирает во временной папке свой «GitHub» (bare-репозиторий), основную папку и задачи в backlog/tasks.
// `pnpm`, `claude` и `gh` подменяются скриптами в PATH. `pnpm` и `gh` пишут вызов в журнал и ничего не делают.
// `claude` пишет аргументы, `cwd` и окружение в `<журнал>.claude` и печатает заготовленный JSON.
// Настоящая модель и настоящий `pnpm install` не запускаются. ID задач в фикстурах из диапазона SH-9xx.
// SH-093: AC-15 проверяется в ревью, AC-14 лежит в tools/tests/docs-dedup.test.ts.
// SH-098: AC-17, AC-18 и AC-19 ручные, AC-22 проверяется в ревью.
// SH-094: `osascript` подменяется скриптом в PATH (журнал `<FAKE_LOG>.osa`), AC-12 ручной, AC-14 проверяется в ревью.

const repoRoot = resolve(import.meta.dirname, "../..");
const script = join(repoRoot, "scripts/factory.mjs");
const stateUrl = pathToFileURL(join(repoRoot, "scripts/lib/factory-state.mjs")).href;
const factoryUrl = pathToFileURL(script).href;
const workDir = realpathSync(mkdtempSync(join(tmpdir(), "factory-")));
afterAll(() => rmSync(workDir, { recursive: true, force: true }), 30_000);

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
    cwd,
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
  return result.stdout.trim();
}

// Подставной pnpm: пишет `pnpm <аргументы> cwd=<папка>` в журнал FAKE_LOG.
// С FAKE_PNPM_FAIL (любая команда) или FAKE_PNPM_FAIL_MATCH (команда с подстрокой) печатает
// FAKE_PNPM_FAIL_OUTPUT (по умолчанию 25 строк «install-line …») и завершается с кодом 1.
const fakeBin = join(workDir, "bin");
mkdirSync(fakeBin, { recursive: true });
writeFileSync(
  join(fakeBin, "pnpm"),
  `#!/bin/sh
echo "pnpm $* cwd=$PWD" >> "$FAKE_LOG"
fail=0
if [ -n "$FAKE_PNPM_FAIL" ]; then fail=1; fi
if [ -n "$FAKE_PNPM_FAIL_MATCH" ] && echo " $* " | grep -q "$FAKE_PNPM_FAIL_MATCH"; then fail=1; fi
if [ "$fail" = "1" ]; then
  if [ -n "$FAKE_PNPM_FAIL_OUTPUT" ]; then
    printf '%s\n' "$FAKE_PNPM_FAIL_OUTPUT"
  else
    i=1
    while [ $i -le 25 ]; do echo "install-line $i"; i=$((i + 1)); done
  fi
  exit 1
fi
echo '{}'
`,
);
chmodSync(join(fakeBin, "pnpm"), 0o755);

// Подставной gh: пишет `gh <аргументы> cwd=<папка>` в журнал FAKE_LOG.
// `pr create` печатает FAKE_GH_PR_URL, `pr checks`/`pr view` — FAKE_GH_CHECKS (по умолчанию SUCCESS),
// `pr merge` имитирует squash-слияние: переводит origin/main на пушнутую ветку задачи.
writeFileSync(
  join(fakeBin, "gh"),
  `#!/usr/bin/env node
const fs = require("node:fs");
const cp = require("node:child_process");
const a = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_LOG, "gh " + a.join(" ") + " cwd=" + process.cwd() + "\\n");
const pair = (a[0] ?? "") + " " + (a[1] ?? "");
const exit = Number(process.env.FAKE_GH_EXIT ?? 0);
if (pair === "pr create") {
  process.stdout.write(process.env.FAKE_GH_PR_URL ?? "https://github.com/x/y/pull/1");
  process.exitCode = exit;
} else if (pair === "run list") {
  process.stdout.write("42");
} else if (pair === "run watch") {
  process.exitCode = Number(process.env.FAKE_WATCH_EXIT ?? 0);
} else if (pair === "pr view") {
  process.stdout.write(a.includes("headRefOid")
    ? (process.env.FAKE_PR_HEAD ?? cp.execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim())
    : (process.env.FAKE_PR_STATE ?? "MERGED"));
} else if (pair === "pr checks") {
  process.stdout.write(process.env.FAKE_GH_CHECKS ?? '{"state":"SUCCESS"}');
  process.exitCode = exit;
} else if (pair === "pr merge") {
  cp.execFileSync("git", ["push", "origin", "HEAD:refs/heads/main"], { stdio: "ignore" });
  process.exitCode = exit;
} else {
  process.stdout.write("{}");
}
`,
);
chmodSync(join(fakeBin, "gh"), 0o755);

// Подставной claude: строка JSON `{ args, cwd, env }` в `<FAKE_LOG>.claude`, затем ответ.
// Ответ по умолчанию: «СТОП <ID из промпта>: заглушка», другой session_id, стоимость 0, отказов нет.
// Настройка: FAKE_CLAUDE_RESULT (текст result), FAKE_CLAUDE_SESSION=same (session_id из --session-id),
// FAKE_CLAUDE_COST, FAKE_CLAUDE_SLEEP (мс до ответа), FAKE_CLAUDE_RAW (stdout как есть), FAKE_CLAUDE_EXIT (код).
writeFileSync(
  join(fakeBin, "claude"),
  `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const env = process.env;
fs.appendFileSync(env.FAKE_LOG + ".claude", JSON.stringify({ args, cwd: process.cwd(), env }) + "\\n");
const after = (flag) => args[args.indexOf(flag) + 1] ?? "";
if (env.FAKE_CLAUDE_SLEEP) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(env.FAKE_CLAUDE_SLEEP));
const id = /SH-\\d+/.exec(after("-p"))?.[0] ?? "SH-0";
const reply = {
  type: "result",
  subtype: "success",
  is_error: false,
  result: env.FAKE_CLAUDE_RESULT ?? "СТОП " + id + ": заглушка",
  session_id: env.FAKE_CLAUDE_SESSION === "same" ? after("--session-id") || after("--resume") : "other-session",
  total_cost_usd: Number(env.FAKE_CLAUDE_COST ?? 0),
  permission_denials: [],
};
process.stdout.write(env.FAKE_CLAUDE_RAW ?? JSON.stringify(reply));
process.exitCode = Number(env.FAKE_CLAUDE_EXIT ?? 0);
`,
);
chmodSync(join(fakeBin, "claude"), 0o755);

// Подставной osascript (SH-094): строка JSON со списком аргументов в `<FAKE_LOG>.osa`.
// С FAKE_OSASCRIPT_FAIL завершается с кодом 1.
writeFileSync(
  join(fakeBin, "osascript"),
  `#!/usr/bin/env node
require("node:fs").appendFileSync(process.env.FAKE_LOG + ".osa", JSON.stringify(process.argv.slice(2)) + "\\n");
process.exitCode = process.env.FAKE_OSASCRIPT_FAIL ? 1 : 0;
`,
);
chmodSync(join(fakeBin, "osascript"), 0o755);

// Подставной Codex выдаёт поток JSONL и оставляет файлы для коммита фабрикой.
writeFileSync(
  join(fakeBin, "codex"),
  `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const env = process.env;
const hooks = args.filter(a => a.startsWith("hooks.")).map(a=>({
  eventName: a.slice(6,a.indexOf("=")), matcher: JSON.parse(a.slice(a.indexOf("matcher=")+8,a.indexOf(",hooks="))),
  command: JSON.parse(a.slice(a.indexOf("command=")+8,-4)), source:"sessionFlags",enabled:true,
  trustStatus:env.FAKE_UNTRUSTED_HOOK ? "untrusted":"trusted",
}));
if (args.includes("app-server")) {
  const lines = require("node:readline").createInterface({input:process.stdin});
  lines.on("line", line => {
    const req=JSON.parse(line);
    const data=[{hooks:hooks.map(h=>({...h,eventName:h.eventName[0].toLowerCase()+h.eventName.slice(1)}))}];
    process.stdout.write(JSON.stringify({id:req.id,result:req.method==="hooks/list"?{data}:{}})+"\\n");
  });
  return;
}
function patch(file,content) {
  function event(name) {
    const handler = hooks.find(h=>h.eventName===name);
    if (!handler) throw Error("не настроен хук " + name);
    const result = require("node:child_process").execSync(handler.command,{encoding:"utf8",input:JSON.stringify({
      hook_event_name:name,tool_name:"apply_patch",cwd:process.cwd(),tool_input:{input:"*** Update File: "+file},
    })});
    if (result && JSON.parse(result).hookSpecificOutput?.permissionDecision === "deny") throw Error(result);
  }
  event("PreToolUse"); fs.writeFileSync(file,content);
}
const prompt = args.at(-1);
const role = /Роль: (sh-[a-z-]+)\\./.exec(prompt)?.[1];
const red = role === "sh-red-tests";
if (red && env.FAKE_CODEX_RED_GATE) {
  fs.writeFileSync(env.FAKE_CODEX_RED_GATE + ".started", "");
  const deadline = Date.now() + 10000;
  while (!fs.existsSync(env.FAKE_CODEX_RED_GATE) && Date.now() < deadline)
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
}
const childProcess = require("node:child_process");
const headAtLaunch = role === "sh-worker" ? childProcess.execFileSync("git", ["log", "-1", "--format=%s"], { encoding: "utf8" }).trim() : "";
const branchAtLaunch = red ? childProcess.execFileSync("git", ["branch", "--show-current"], { encoding: "utf8" }).trim() : "";
const testsAtLaunch = role === "sh-worker" ? childProcess.spawnSync("git", ["show", "HEAD:tools/tests/generated.test.ts"], { encoding: "utf8" }).stdout : "";
fs.appendFileSync(env.FAKE_LOG + ".codex", JSON.stringify({ args, cwd: process.cwd(), env, role, headAtLaunch, branchAtLaunch, testsAtLaunch }) + "\\n");
if (!red && env.FAKE_CODEX_SLEEP) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(env.FAKE_CODEX_SLEEP));
const id = /SH-\\d+/.exec(prompt.split("\\n").at(-1))?.[0] ?? /SH-\\d+/.exec(prompt)?.[0] ?? "SH-0";
if (red && !env.FAKE_CODEX_SKIP_RED_COMMIT) {
  fs.mkdirSync("tools/tests", { recursive: true });
  const tests = [...prompt.matchAll(/^- AC-(\\d+) /gm)].map(([, number]) =>
    "it(" + JSON.stringify("[" + id + " AC-" + number + "] red test") + ", () => { throw new Error('red'); });"
  );
  const file = env.FAKE_RED_HALF === "second" ? "tools/tests/extra.test.ts" : "tools/tests/generated.test.ts";
  const selected = env.FAKE_RED_HALF === "first" ? tests.slice(0,1) : env.FAKE_RED_HALF === "second" ? tests.slice(1) : tests;
  patch(file, env.FAKE_CODEX_COMMENT_ONLY
    ? "// [" + id + " AC-1] [" + id + " AC-2]"
    : "import { it } from 'vitest';" + selected.join("\\n"));
}
if (role === "sh-worker" && env.FAKE_CODEX_WRITE_IMPLEMENTATION) {
  patch("implementation.ts", env.FAKE_FORMAT_AND_GEN ? "export const ready=true" : "export const ready = true;");
  if (env.FAKE_FORMAT_AND_GEN) {
    childProcess.execFileSync(env.FAKE_BIOME, ["format", "--write", "implementation.ts"]);
    if (env.FAKE_OPENAPI_SCRIPT) {
      childProcess.execFileSync(process.execPath, [env.FAKE_OPENAPI_SCRIPT]);
    }
    childProcess.execFileSync(process.execPath, [
      env.FAKE_CLIENT_GENERATOR, "--spec", "apps/api/openapi.json", "--out", "packages/client-core/src/api/schema.ts",
    ]);
    if (env.FAKE_CORRUPT_GENERATED) fs.appendFileSync("packages/client-core/src/api/schema.ts", "// не из генератора");
  }
  if (env.FAKE_REWRITE_DRAFT) {
    childProcess.execFileSync(env.FAKE_BIOME, ["format", "--write", env.FAKE_REWRITE_DRAFT]);
  }
  if (env.FAKE_OWNER_FILE) fs.writeFileSync(env.FAKE_OWNER_FILE,"черновик владельца");
}
if (role === "sh-reviewer" && env.FAKE_ADVANCE_DURING_REVIEW) {
  childProcess.execFileSync("git", ["commit", "--allow-empty", "-qm", "правка владельца"]);
}
const text = red ? "готово" : (env.FAKE_CODEX_RESULT ?? (role === "sh-worker" ? "СТОП " + id + ": заглушка" : role === "sh-retro" ? "## " + id + " ретро\\nИтог: кругов 1" : "чисто"));
const sessionId = args.includes("resume") ? args.at(-2) : require("node:crypto").randomUUID();
const events = [
  {type: "thread.started", thread_id: sessionId},
  ...((red && !env.FAKE_CODEX_SKIP_RED_COMMIT) || (role === "sh-worker" && env.FAKE_CODEX_WRITE_IMPLEMENTATION)
    ? [{type: "item.completed", item: {type: "file_change", status: "completed", changes: [{path: red ? "tools/tests/generated.test.ts" : "implementation.ts", kind: "add"}]}}]
    : []),
  {type: "item.completed", item: {type: "agent_message", text}},
  {type: "turn.completed", usage: {
    input_tokens: Number(env.FAKE_CODEX_INPUT ?? 0),
    output_tokens: Number(env.FAKE_CODEX_OUTPUT ?? 0),
    reasoning_output_tokens: Number(env.FAKE_CODEX_REASONING ?? 0),
  }},
];
process.stdout.write((red ? undefined : env.FAKE_CODEX_RAW) ?? events.map(event => JSON.stringify(event)).join("\\n"));
process.exitCode = red ? 0 : Number(env.FAKE_CODEX_EXIT ?? 0);
`,
);
chmodSync(join(fakeBin, "codex"), 0o755);

type FixtureTask = {
  id: string;
  title?: string;
  status?: string;
  deps?: string[];
  priority?: string;
  criteria?: number;
  testLevel?: string;
  // Спецификация без раздела «Зачем»: check-spec.mjs отвечает ошибкой.
  broken?: boolean;
  // SH-107: поля «Права» (известные значения, например docker), «Затрагивает» (файлы/документы) и «Модель» (pro/flash).
  rights?: string[];
  affects?: string[];
  model?: string;
};

function taskFile(task: FixtureTask): string {
  const criteria = Array.from({ length: task.criteria ?? 2 }, (_, i) => `критерий ${i + 1}`);
  const sections: Record<string, string> = {
    "Что нужно сделать": "1. Написать код.",
    Зачем: "Нужно для дела.",
    Контекст: "- Правила: ТД §4.2",
    "Не входит": "Остальное.",
    Контракт: "Нет API и БД.",
    "План тестов": [
      "| AC | Уровень | Тест |",
      "|---|---|---|",
      ...criteria.map((_, i) => `| ${i + 1} | ${task.testLevel ?? "Юнит"} | тест |`),
    ].join("\n"),
  };
  if (task.broken) delete sections.Зачем;
  const description = Object.entries(sections)
    .map(([name, body]) => `## ${name}\n${body}\n`)
    .join("\n");
  const deps = task.deps?.length ? `\n${task.deps.map((d) => `  - ${d}`).join("\n")}` : " []";
  const rights = task.rights?.length ? `\nrights:\n${task.rights.map((r) => `  - ${r}`).join("\n")}` : "";
  const affects = task.affects?.length ? `\naffects:\n${task.affects.map((a) => `  - ${a}`).join("\n")}` : "";
  const model = task.model ? `\nmodel: ${task.model}` : "";
  return `---
id: ${task.id}
title: ${JSON.stringify(task.title ?? `Задача ${task.id.slice(3)}`)}
status: ${task.status ?? "Ready"}
assignee: []
labels: []
dependencies:${deps}
priority: ${task.priority ?? "medium"}${rights}${affects}${model}
---

## Description

<!-- SECTION:DESCRIPTION:BEGIN -->
${description}<!-- SECTION:DESCRIPTION:END -->

## Acceptance Criteria
<!-- AC:BEGIN -->
${criteria.map((text, i) => `- [ ] #${i + 1} ${text}`).join("\n")}
<!-- AC:END -->
`;
}

const taskPath = (id: string) => `backlog/tasks/${id.toLowerCase()} - задача.md`;

type Scenario = { base: string; origin: string; work: string; seed: string; log: string; stateDir: string };

type RepoOptions = {
  // Задачи только в рабочей папке основной папки, без коммита.
  workOnly?: FixtureTask[];
  // Задачи в backlog/archive/tasks и backlog/completed в origin/main.
  archived?: FixtureTask[];
  completed?: FixtureTask[];
  localBranches?: string[];
  originBranches?: string[];
  // Ветки, открытые в worktree вне .claude/worktrees.
  worktreeBranches?: string[];
};

let counter = 0;

// origin/main опережает локальный main основной папки на один коммит: так видно, что ветка берётся от origin/main.
function makeRepo(tasks: FixtureTask[], options: RepoOptions = {}): Scenario {
  counter += 1;
  const base = join(workDir, `case-${counter}`);
  const origin = join(base, "origin.git");
  const seed = join(base, "seed");
  const work = join(base, "work");
  mkdirSync(base, { recursive: true });
  git(base, "init", "--bare", "-b", "main", origin);
  git(base, "clone", "-q", origin, seed);
  git(seed, "checkout", "-q", "-b", "main");
  mkdirSync(join(seed, "backlog/tasks"), { recursive: true });
  mkdirSync(join(seed, ".claude/agents"), { recursive: true });
  for (const role of ["sh-worker", "sh-red-tests", "sh-reviewer", "sh-verifier", "sh-retro"]) {
    writeFileSync(join(seed, ".claude/agents", `${role}.md`), `Роль ${role}.`);
  }
  writeFileSync(
    join(seed, "vitest.config.mjs"),
    `export default { test: { include: ["tools/tests/**/*.test.ts", "packages/ui-tokens/tests/**/*.test.ts"] } };`,
  );
  writeFileSync(join(seed, "README.md"), "readme\n");
  writeFileSync(join(seed, ".gitignore"), ".env\n.claude/worktrees/\n.claude/settings.local.json\n");
  for (const task of tasks) writeFileSync(join(seed, taskPath(task.id)), taskFile(task));
  for (const [dir, list] of [
    ["backlog/archive/tasks", options.archived],
    ["backlog/completed", options.completed],
  ] as const) {
    if (!list) continue;
    mkdirSync(join(seed, dir), { recursive: true });
    for (const task of list) writeFileSync(join(seed, dir, `${task.id.toLowerCase()} - задача.md`), taskFile(task));
  }
  git(seed, "add", ".");
  git(seed, "commit", "-q", "-m", "init");
  git(seed, "push", "-q", "origin", "main");
  git(base, "clone", "-q", origin, work);
  // Фабрика коммитит сама (appendRetroEntry, commitMergedStatus) через git без -c: в CI глобальной
  // идентичности нет, поэтому задаём её в конфиге клона, который наследуют worktree.
  git(work, "config", "user.name", "t");
  git(work, "config", "user.email", "t@example.com");

  writeFileSync(join(seed, "advance.txt"), "дальше\n");
  git(seed, "add", ".");
  git(seed, "commit", "-q", "-m", "advance");
  git(seed, "push", "-q", "origin", "main");

  for (const branch of options.localBranches ?? []) git(work, "branch", branch, "origin/main");
  for (const branch of options.originBranches ?? []) git(seed, "push", "-q", "origin", `HEAD:refs/heads/${branch}`);
  for (const branch of options.worktreeBranches ?? [])
    git(work, "worktree", "add", "-q", "-b", branch, join(base, `wt-${branch}`), "origin/main");
  for (const task of options.workOnly ?? []) writeFileSync(join(work, taskPath(task.id)), taskFile(task));
  return { base, origin, work, seed, log: join(base, "fake.log"), stateDir: join(work, ".git/factory") };
}

type RunOptions = { input?: string; env?: Record<string, string>; timeout?: number; settle?: boolean };

const sleepMs = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const stateFileOf = (scenario: Scenario) => join(scenario.stateDir, "state.json");

// Записи, у которых есть pid: фоновый процесс фабрики ещё работает или не успел очистить запись.
function pidRecords(scenario: Scenario): string[] {
  if (!existsSync(stateFileOf(scenario))) return [];
  const tasks = JSON.parse(readFileSync(stateFileOf(scenario), "utf8")).tasks as Record<string, { pid: number | null }>;
  return Object.entries(tasks)
    .filter(([, task]) => task.pid)
    .map(([id]) => id);
}

// Ждёт, пока условие станет истинным; возвращает false по таймауту.
function waitUntil(condition: () => boolean, seconds = 15): boolean {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    if (condition()) return true;
    sleepMs(50);
  }
  return condition();
}

// Ждёт, пока все фоновые процессы фабрики очистят pid: тест не оставляет процессов, пишущих в удалённую папку.
const settle = (scenario: Scenario) => waitUntil(() => pidRecords(scenario).length === 0);

function runFactory(
  scenario: Scenario,
  cwd: string,
  args: string[],
  { input = "", env = {}, timeout, settle: wait = true }: RunOptions = {},
) {
  writeFileSync(scenario.log, "");
  writeFileSync(`${scenario.log}.claude`, "");
  writeFileSync(`${scenario.log}.osa`, "");
  writeFileSync(`${scenario.log}.codex`, "");
  const started = Date.now();
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: "utf8",
    input,
    timeout,
    env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, FAKE_LOG: scenario.log, ...env },
  });
  const out = `${result.stdout}${result.stderr}`;
  const seconds = (Date.now() - started) / 1000;
  if (wait) settle(scenario);
  return { code: result.status, out, seconds, calls: readFileSync(scenario.log, "utf8") };
}

type ClaudeCall = { args: string[]; cwd: string; env: Record<string, string> };

// Вызовы заглушки claude с начала последнего runFactory.
const claudeCalls = (scenario: Scenario): ClaudeCall[] =>
  readFileSync(`${scenario.log}.claude`, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

type CodexCall = {
  args: string[];
  cwd: string;
  env: Record<string, string>;
  headAtLaunch?: string;
  branchAtLaunch?: string;
  testsAtLaunch?: string;
  role?: string;
};

// Вызовы заглушки codex с начала последнего runFactory (SH-107).
const codexCalls = (scenario: Scenario): CodexCall[] =>
  readFileSync(`${scenario.log}.codex`, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

// Значение флага в аргументах codex.
const codexFlag = (call: CodexCall, flag: string) => call.args[call.args.indexOf(flag) + 1];

// check-spec.mjs (SH-107 AC-11): проверка полей «Права»/«Затрагивает»/«Модель» на фикстуре через --root.
const checkSpecScript = join(repoRoot, "scripts/check-spec.mjs");
function runCheckSpec(root: string, ...args: string[]) {
  const result = spawnSync(process.execPath, [checkSpecScript, ...args, "--root", root], { encoding: "utf8" });
  return { code: result.status, out: `${result.stdout}${result.stderr}` };
}

// Выполняет код ES-модуля в папке cwd. Модуль состояния подключён как `m`.
function nodeEval(cwd: string, code: string, env: Record<string, string> = {}) {
  const result = spawnSync(
    process.execPath,
    ["--input-type=module", "-e", `import * as m from ${JSON.stringify(stateUrl)};\n${code}`],
    { cwd, encoding: "utf8", env: { ...process.env, ...env } },
  );
  return { code: result.status, out: result.stdout, err: result.stderr };
}

// Запись задачи на нужном этапе, созданная через модуль состояния.
function seedRecord(scenario: Scenario, id: string, stage = "подготовлена") {
  const result = nodeEval(
    scenario.work,
    `m.createTask(${JSON.stringify(id)}, { title: "Запись", branch: "sh-x", worktree: "/x" });
     ${stage === "подготовлена" ? "" : `m.setStage(${JSON.stringify(id)}, ${JSON.stringify(stage)}, "тест");`}`,
  );
  if (result.code !== 0) throw new Error(result.err);
}

const readTasks = (scenario: Scenario) =>
  JSON.parse(readFileSync(join(scenario.stateDir, "state.json"), "utf8")).tasks as Record<
    string,
    Record<string, unknown>
  >;
const branchesOf = (cwd: string) => git(cwd, "for-each-ref", "--format=%(refname:short)", "refs/heads").split("\n");
const worktreesOf = (cwd: string) =>
  git(cwd, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((line) => line.startsWith("worktree "));

// Состояние репозитория: по нему видно, что команда ничего не создала.
const snapshot = (scenario: Scenario) => ({
  branches: branchesOf(scenario.work),
  worktrees: worktreesOf(scenario.work),
  state: existsSync(join(scenario.stateDir, "state.json"))
    ? readFileSync(join(scenario.stateDir, "state.json"), "utf8")
    : null,
});

const TITLE_FABRIKA = "Фабрика: запуск задачи командой pnpm factory run";
const BRANCH_901 = "sh-901-fabrika-zapusk-zadachi";
const happy = () => makeRepo([{ id: "SH-901", title: TITLE_FABRIKA }]);

describe("factory: выбор кандидатов", () => {
  const picker = () => {
    const s = makeRepo(
      [
        { id: "SH-901", title: "Первая", priority: "high", criteria: 3 },
        { id: "SH-902", title: "Вторая", deps: ["SH-910"] },
        { id: "SH-903", title: "Ждущая", deps: ["SH-911"] },
        { id: "SH-904", title: "С локальной веткой" },
        { id: "SH-905", title: "С веткой на origin" },
        { id: "SH-906", title: "С записью" },
        { id: "SH-907", title: "С worktree" },
        { id: "SH-909", title: "В работе", status: "In Progress" },
        { id: "SH-910", title: "Готовая", status: "Done" },
        { id: "SH-911", title: "Идущая", status: "In Progress" },
      ],
      {
        localBranches: ["sh-904-lokalnaya"],
        originBranches: ["sh-905-na-origin"],
        worktreeBranches: ["sh-907-worktree"],
        workOnly: [{ id: "SH-908", title: "Только в папке" }],
      },
    );
    // Этап не «в работе»: у такой записи без живого процесса SH-094 AC-11 меняет этап на «ошибка».
    seedRecord(s, "SH-906", "стоп");
    return s;
  };

  it("[SH-093 AC-1] номер получают только задачи Ready с зависимостями в Done без ветки, worktree и записи", () => {
    const s = picker();

    const { code, out } = runFactory(s, s.work, ["run"], { input: "\n" });

    expect(code).toBe(0);
    expect(out).toMatch(/^1\. SH-901 .*Первая.*high.*критериев: 3/m);
    expect(out).toMatch(/^2\. SH-902 .*Вторая/m);
    expect(out).not.toMatch(/^3\./m);
    for (const id of ["SH-904", "SH-905", "SH-906", "SH-907", "SH-909", "SH-910"]) expect(out).not.toContain(id);
  });

  it("[SH-093 AC-1] задача с зависимостью не в Done стоит в блоке «Ждут зависимость» без номера", () => {
    const s = picker();

    const { out } = runFactory(s, s.work, ["run"], { input: "\n" });

    const block = out.slice(out.indexOf("Ждут зависимость"));
    expect(out).toContain("Ждут зависимость");
    expect(block).toContain("SH-903");
    expect(out).not.toMatch(/^\d+\. .*SH-903/m);
  });

  it("[SH-093 AC-1] задача, которая есть только в рабочей папке, не выводится", () => {
    const s = picker();

    const { out } = runFactory(s, s.work, ["run"], { input: "\n" });

    expect(out).toContain("SH-901");
    expect(out).not.toContain("SH-908");
    expect(out).not.toContain("Только в папке");
  });

  it("[SH-093 AC-2] несколько кандидатов: номер запускает выбранную задачу", () => {
    const s = makeRepo([
      { id: "SH-901", title: "Первая", priority: "high" },
      { id: "SH-902", title: "Вторая", testLevel: "Ручная" },
    ]);

    const { code, out } = runFactory(s, s.work, ["run", "--foreground"], { input: "2\n" });

    expect(code).toBe(0);
    expect(branchesOf(s.work).filter((name) => name.startsWith("sh-902-"))).toHaveLength(1);
    expect(branchesOf(s.work).filter((name) => name.startsWith("sh-901-"))).toHaveLength(0);
    expect(out).toContain("SH-902");
  });

  it("[SH-093 AC-2] один кандидат: y запускает задачу", () => {
    const s = happy();

    const { code } = runFactory(s, s.work, ["run"], { input: "y\n" });

    expect(code).toBe(0);
    expect(branchesOf(s.work)).toContain(BRANCH_901);
  });

  it.each(["", "n", "abc", "0", "3", "1.5", "-1"])(
    "[SH-093 AC-2] несколько кандидатов, ввод %j: «Ничего не запущено», код 0, ничего не создано",
    (input) => {
      const s = picker();
      const before = snapshot(s);

      const { code, out } = runFactory(s, s.work, ["run"], { input: input === "" ? "" : `${input}\n` });

      expect(code).toBe(0);
      expect(out).toContain("Ничего не запущено");
      expect(snapshot(s)).toEqual(before);
    },
  );

  it.each(["", "\n", "n\n", "abc\n"])(
    "[SH-093 AC-2] один кандидат, ввод %j: «Ничего не запущено», код 0, ничего не создано",
    (input) => {
      const s = happy();
      const before = snapshot(s);

      const { code, out } = runFactory(s, s.work, ["run"], { input });

      expect(code).toBe(0);
      expect(out).toContain("Ничего не запущено");
      expect(snapshot(s)).toEqual(before);
    },
  );

  it("[SH-093 AC-2] кандидатов нет: «Задач в Ready нет», код 0", () => {
    const s = makeRepo([{ id: "SH-909", status: "In Progress" }]);

    const { code, out } = runFactory(s, s.work, ["run"]);

    expect(code).toBe(0);
    expect(out).toContain("Задач в Ready нет");
  });
});

describe("factory: зависимости в архиве", () => {
  it("[SH-093 AC-1] зависимость в backlog/archive/tasks со статусом Done не блокирует кандидата", () => {
    const s = makeRepo([{ id: "SH-921", title: "Зависит от архивной", deps: ["SH-920"] }], {
      archived: [{ id: "SH-920", title: "Архивная", status: "Done" }],
    });

    const { code, out } = runFactory(s, s.work, ["run"], { input: "\n" });

    expect(code).toBe(0);
    expect(out).toMatch(/1\.\s+SH-921/);
    expect(out).not.toContain("Ждут зависимость");
  });

  it("[SH-093 AC-1] зависимость в backlog/completed со статусом Done не блокирует кандидата", () => {
    const s = makeRepo([{ id: "SH-921", title: "Зависит от завершённой", deps: ["SH-920"] }], {
      completed: [{ id: "SH-920", title: "Завершённая", status: "Done" }],
    });

    const { code, out } = runFactory(s, s.work, ["run"], { input: "\n" });

    expect(code).toBe(0);
    expect(out).toMatch(/1\.\s+SH-921/);
    expect(out).not.toContain("Ждут зависимость");
  });

  it("[SH-093 AC-1] архивная зависимость не в Done остаётся блокирующей", () => {
    const s = makeRepo([{ id: "SH-921", title: "Ждёт архивную", deps: ["SH-920"] }], {
      archived: [{ id: "SH-920", title: "Архивная", status: "In Progress" }],
    });

    const { code, out } = runFactory(s, s.work, ["run"], { input: "\n" });

    expect(code).toBe(0);
    expect(out).toContain("Ждут зависимость");
    expect(out).toMatch(/SH-921/);
    expect(out).toContain("Задач в Ready нет");
  });

  it("[SH-093 AC-1] архивная задача в Ready не кандидат, а запуск по ID отвечает «нет в origin/main»", () => {
    const s = makeRepo([{ id: "SH-921" }], { archived: [{ id: "SH-922", status: "Ready" }] });

    const listed = runFactory(s, s.work, ["run"], { input: "\n" });
    const wanted = runFactory(s, s.work, ["run", "SH-922"]);

    expect(listed.out).not.toContain("SH-922");
    expect(wanted.code).toBe(1);
    expect(wanted.out).toMatch(/нет в origin\/main/);
  });
});

describe("factory: run SH-NNN", () => {
  it("[SH-093 AC-3] кандидат запускается без вопроса", () => {
    const s = happy();

    const { code, out } = runFactory(s, s.work, ["run", "SH-901"]);

    expect(code).toBe(0);
    expect(out).not.toMatch(/\[y\/n\]|Номер/);
    expect(branchesOf(s.work)).toContain(BRANCH_901);
  });

  const refusals: { name: string; id: string; reason: RegExp; setup?: (s: Scenario) => void }[] = [
    { name: "нет в origin/main", id: "SH-999", reason: /нет в origin\/main/ },
    { name: "не Ready", id: "SH-909", reason: /статус In Progress/ },
    { name: "зависимость не в Done", id: "SH-903", reason: /зависимость SH-911/ },
    { name: "есть локальная ветка", id: "SH-904", reason: /ветк.*sh-904-lokalnaya/ },
    { name: "есть ветка на origin", id: "SH-905", reason: /ветк.*origin\/sh-905-na-origin/ },
    {
      name: "есть запись на другом этапе",
      id: "SH-906",
      reason: /этапе «стоп»/,
      setup: (s) => seedRecord(s, "SH-906", "стоп"),
    },
  ];

  it.each(refusals)("[SH-093 AC-3] $name: причина, код 1, ничего не создано", ({ id, reason, setup }) => {
    const s = makeRepo(
      [
        { id: "SH-903", deps: ["SH-911"] },
        { id: "SH-904" },
        { id: "SH-905" },
        { id: "SH-906" },
        { id: "SH-909", status: "In Progress" },
        { id: "SH-911", status: "In Progress" },
      ],
      { localBranches: ["sh-904-lokalnaya"], originBranches: ["sh-905-na-origin"] },
    );
    setup?.(s);
    const before = snapshot(s);

    const { code, out, calls } = runFactory(s, s.work, ["run", id]);

    expect(code).toBe(1);
    expect(out).toMatch(reason);
    expect(snapshot(s)).toEqual(before);
    expect(calls).not.toContain("pnpm");
  });

  it("[SH-093 AC-3] задача только в рабочей папке: нет в origin/main, код 1", () => {
    const s = makeRepo([{ id: "SH-901" }], { workOnly: [{ id: "SH-908" }] });

    const { code, out } = runFactory(s, s.work, ["run", "SH-908"]);

    expect(code).toBe(1);
    expect(out).toMatch(/нет в origin\/main/);
  });
});

describe("factory: ветка и worktree", () => {
  it("[SH-093 AC-4] ветка sh-NNN-slug и worktree в .claude/worktrees создаются от origin/main", () => {
    const s = happy();

    const { code } = runFactory(s, s.work, ["run", "SH-901"]);

    const worktree = join(s.work, ".claude/worktrees", BRANCH_901);
    expect(code).toBe(0);
    expect(existsSync(join(worktree, "backlog/tasks"))).toBe(true);
    expect(worktreesOf(s.work)).toContain(`worktree ${worktree}`);
    expect(git(worktree, "branch", "--show-current")).toBe(BRANCH_901);
    // Первый коммит красных тестов должен опираться на origin/main.
    expect(git(s.work, "rev-parse", `${BRANCH_901}^`)).toBe(git(s.seed, "rev-parse", "main"));
    expect(existsSync(join(worktree, "advance.txt"))).toBe(true);
  });

  const slugOf = (titles: string[]): string[] => {
    const result = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { slugify } from ${JSON.stringify(factoryUrl)};
         console.log(JSON.stringify(${JSON.stringify(titles)}.map(slugify)));`,
      ],
      { encoding: "utf8" },
    );
    if (result.status !== 0) throw new Error(result.stderr);
    return JSON.parse(result.stdout);
  };

  const slugs: [string, string][] = [
    [TITLE_FABRIKA, "fabrika-zapusk-zadachi"],
    ["Объём подъёма", "obem-podema"],
    ["Подъезд, мальчик", "podezd-malchik"],
    ["Жёлтый хутор цапля щука", "zheltyy-khutor-tsaplya"],
    ["Щука юла яма", "shchuka-yula-yama"],
    ["Hello, world: Foo bar", "hello-world-foo"],
    ["SH 12 API", "sh-12-api"],
    ["Добавить 2FA", "dobavit-2fa"],
    ["A/B_test, v2.0!", "a-b-test"],
    ["ВЕРХНИЙ Регистр", "verkhniy-registr"],
    ["!!! ??? ...", "task"],
    ["", "task"],
    ["Подтверждение регистрации преподавателя", "podtverzhdenie-registratsii"],
    ["Интернационализация конфигурации сервера", "internatsionalizatsiya"],
    [`${"a".repeat(15)} ${"b".repeat(14)}`, `${"a".repeat(15)}-${"b".repeat(14)}`],
    [`${"a".repeat(15)} ${"b".repeat(15)}`, "a".repeat(15)],
    ["x".repeat(40), "x".repeat(30)],
    [`${"x".repeat(40)} мир`, "x".repeat(30)],
  ];

  it("[SH-093 AC-5] slug строится по таблице транслитерации, по трём словам и с обрезкой до 30", () => {
    expect(slugOf(slugs.map(([title]) => title))).toEqual(slugs.map(([, slug]) => slug));
  });
});

describe("factory: ошибки подготовки", () => {
  it("[SH-093 AC-6] check-spec с ошибкой: печатает его вывод, убирает worktree и ветку, записи нет", () => {
    const s = makeRepo([{ id: "SH-901", title: TITLE_FABRIKA, broken: true }]);
    const before = snapshot(s);

    const { code, out, calls } = runFactory(s, s.work, ["run", "SH-901"]);

    expect(code).toBe(1);
    expect(out).toContain("ОШИБКА: нет раздела «Зачем»");
    expect(snapshot(s)).toEqual(before);
    expect(existsSync(join(s.work, ".claude/worktrees", BRANCH_901))).toBe(false);
    expect(calls).not.toContain("pnpm install");
  });

  it("[SH-093 AC-6] падающий pnpm install: последние 20 строк вывода, worktree и ветки нет, записи нет", () => {
    const s = happy();
    const before = snapshot(s);

    const { code, out, calls } = runFactory(s, s.work, ["run", "SH-901"], { env: { FAKE_PNPM_FAIL: "1" } });

    expect(code).toBe(1);
    expect(out).toMatch(/^install-line 25$/m);
    expect(out).toMatch(/^install-line 6$/m);
    expect(out).not.toMatch(/^install-line 5$/m);
    expect(calls).toContain("pnpm install --frozen-lockfile");
    expect(calls).toContain(`cwd=${join(s.work, ".claude/worktrees", BRANCH_901)}`);
    expect(snapshot(s)).toEqual(before);
    expect(existsSync(join(s.work, ".claude/worktrees", BRANCH_901))).toBe(false);
  });
});

describe("factory: состояние", () => {
  it("[SH-093 AC-7] журнал получает строку «этап: — → подготовлена», вывод называет ID и ветку", () => {
    const s = happy();

    const { code, out, calls } = runFactory(s, s.work, ["run", "SH-901"]);

    expect(code).toBe(0);
    expect(out).toContain("SH-901");
    expect(out).toContain(BRANCH_901);
    const log = readFileSync(join(s.stateDir, "SH-901/log.txt"), "utf8");
    expect(log).toMatch(/^\S+ этап: — → подготовлена; /m);
    expect(log).toMatch(/git worktree add/);
    expect(calls).toContain("pnpm install --frozen-lockfile");
    expect(calls).not.toMatch(/^gh /m);
  });

  // После SH-098 команда запускает воркер: этап, session_id и reason уже ответ заглушки, а не начальные значения.
  it("[SH-093 AC-7] запись задачи получает начальные значения полей", () => {
    const s = happy();

    runFactory(s, s.work, ["run", "SH-901"]);

    const task = readTasks(s)["SH-901"];
    expect(task).toMatchObject({
      id: "SH-901",
      title: TITLE_FABRIKA,
      branch: BRANCH_901,
      worktree: join(s.work, ".claude/worktrees", BRANCH_901),
      session_ready: true,
      cost_usd: 0,
      rounds: 0,
      rounds_total: 0,
      denials: [],
      pr_url: "",
    });
    expect(Object.keys(task ?? {})).toEqual(
      expect.arrayContaining([
        "stage_changed_at",
        "reason",
        "pid",
        "pid_started_at",
        "verify_summary",
        "review_count",
        "updated_at",
      ]),
    );
  });

  it("[SH-093 AC-8] state.json и log.txt лежат в <git common dir>/factory/, рабочие деревья чисты", () => {
    const s = happy();

    runFactory(s, s.work, ["run", "SH-901"]);

    const worktree = join(s.work, ".claude/worktrees", BRANCH_901);
    expect(git(s.work, "rev-parse", "--path-format=absolute", "--git-common-dir")).toBe(join(s.work, ".git"));
    expect(existsSync(join(s.stateDir, "state.json"))).toBe(true);
    expect(existsSync(join(s.stateDir, "SH-901/log.txt"))).toBe(true);
    expect(git(s.work, "status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(git(worktree, "status", "--porcelain", "--untracked-files=all")).toBe("");
  });

  it("[SH-093 AC-9] запуск из worktree другой ветки использует ту же основную папку и тот же state.json", () => {
    const s = happy();
    const other = join(s.base, "other-wt");
    git(s.work, "worktree", "add", "-q", "-b", "other-branch", other, "origin/main");

    const { code } = runFactory(s, other, ["run", "SH-901"]);

    expect(code).toBe(0);
    expect(worktreesOf(s.work)).toContain(`worktree ${join(s.work, ".claude/worktrees", BRANCH_901)}`);
    expect(existsSync(join(s.work, ".claude/worktrees", BRANCH_901))).toBe(true);
    expect(readTasks(s)["SH-901"]).toBeDefined();
    expect(existsSync(join(s.work, ".git/worktrees/other-wt/factory"))).toBe(false);
    expect(existsSync(join(other, ".claude/worktrees"))).toBe(false);
  });
});

describe("factory-state: модуль", () => {
  it("[SH-093 AC-10] экспортирует функции, этапы и списки этапов", () => {
    const s = happy();

    const { code, out } = nodeEval(
      s.work,
      `console.log(JSON.stringify({
        fns: ["readState", "createTask", "updateTask", "setStage"].map((name) => typeof m[name]),
        STAGES: m.STAGES,
        RUNNING: m.STAGES_RUNNING,
        WAIT: m.STAGES_WAIT_OWNER,
      }));`,
    );

    expect(code).toBe(0);
    const exported = JSON.parse(out);
    expect(exported.fns).toEqual(["function", "function", "function", "function"]);
    expect(exported.STAGES).toEqual([
      "подготовлена",
      "в работе",
      "готово",
      "стоп",
      "ошибка",
      "проверки",
      "нужен владелец",
      "нужен штаб",
      "ошибка проверок",
      "готово к PR",
      "ошибка PR",
      "PR",
      "Done, ждёт слияния",
      "проверки DoD",
      "красный коммит",
      "ревью",
      "готов к ревью",
      "CI",
      "Merged",
    ]);
    expect(exported.RUNNING).toEqual(["в работе", "проверки"]);
    expect([...exported.WAIT].sort()).toEqual(
      [
        "готово",
        "стоп",
        "ошибка",
        "нужен владелец",
        "нужен штаб",
        "ошибка проверок",
        "готово к PR",
        "ошибка PR",
        "PR",
        "Done, ждёт слияния",
      ].sort(),
    );
    expect(exported.RUNNING).not.toContain("подготовлена");
    expect(exported.WAIT).not.toContain("подготовлена");
  });

  it("[SH-093 AC-10] readState без файла пуст; createTask, updateTask и setStage меняют запись и ловят ошибки", () => {
    const s = happy();

    const { code, out, err } = nodeEval(
      s.work,
      `const result = {};
       result.empty = m.readState();
       m.createTask("SH-950", { title: "Т", branch: "sh-950-t", worktree: "/w" });
       m.updateTask("SH-950", { cost_usd: 1.5, pid: 7 });
       m.updateTask("SH-950", (task) => ({ rounds: task.rounds + 2 }));
       m.setStage("SH-950", "в работе", "старт");
       result.task = m.readState().tasks["SH-950"];
       for (const [name, call] of Object.entries({
         unknownId: () => m.updateTask("SH-951", { rounds: 1 }),
         unknownStage: () => m.setStage("SH-950", "летит", "x"),
       })) {
         try { call(); result[name] = "нет ошибки"; } catch (error) { result[name] = "ошибка"; }
       }
       console.log(JSON.stringify(result));`,
    );

    expect(err).toBe("");
    expect(code).toBe(0);
    const result = JSON.parse(out);
    expect(result.empty.tasks).toEqual({});
    expect(result.task).toMatchObject({
      id: "SH-950",
      stage: "в работе",
      reason: "старт",
      cost_usd: 1.5,
      pid: 7,
      rounds: 2,
      rounds_total: 0,
    });
    expect(result.unknownId).toBe("ошибка");
    expect(result.unknownStage).toBe("ошибка");
    const log = readFileSync(join(s.stateDir, "SH-950/log.txt"), "utf8");
    expect(log).toMatch(/этап: — → подготовлена/);
    expect(log).toMatch(/этап: подготовлена → в работе; старт/);
  });

  it("[SH-093 AC-11] два процесса по 50 раз увеличивают rounds и rounds_total, ни одно изменение не теряется", async () => {
    const s = happy();
    seedRecord(s, "SH-950");
    const worker = (field: string) =>
      new Promise<number | null>((done) => {
        const child = spawn(
          process.execPath,
          [
            "--input-type=module",
            "-e",
            `import * as m from ${JSON.stringify(stateUrl)};
             for (let i = 0; i < 50; i += 1) m.updateTask("SH-950", (task) => ({ ${field}: task.${field} + 1 }));`,
          ],
          { cwd: s.work, stdio: "ignore" },
        );
        child.on("close", done);
      });

    const codes = await Promise.all([worker("rounds"), worker("rounds_total")]);

    expect(codes).toEqual([0, 0]);
    expect(readTasks(s)["SH-950"]).toMatchObject({ rounds: 50, rounds_total: 50 });
  }, 60_000);

  it("[SH-093 AC-12] блокировка state.lock старше 30 секунд снимается, запись проходит", () => {
    const s = happy();
    seedRecord(s, "SH-950");
    const lock = join(s.stateDir, "state.lock");
    mkdirSync(lock);
    const old = new Date(Date.now() - 31_000);
    utimesSync(lock, old, old);

    const { code, err } = nodeEval(s.work, `m.updateTask("SH-950", { rounds: 5 });`);

    expect(err).toBe("");
    expect(code).toBe(0);
    expect(readTasks(s)["SH-950"]?.rounds).toBe(5);
    expect(existsSync(lock)).toBe(false);
  });

  it("[SH-093 AC-13] свежая блокировка state.lock за 5 секунд: «Состояние занято», код 1, всё убрано", () => {
    const s = happy();
    seedRecord(s, "SH-950");
    const stateBefore = readFileSync(join(s.stateDir, "state.json"), "utf8");
    const lock = join(s.stateDir, "state.lock");
    mkdirSync(lock);
    const before = snapshot(s);

    const { code, out, seconds } = runFactory(s, s.work, ["run", "SH-901"], { timeout: 30_000 });

    expect(code).toBe(1);
    expect(out).toContain("Состояние занято");
    expect(seconds).toBeGreaterThanOrEqual(4.5);
    expect(readFileSync(join(s.stateDir, "state.json"), "utf8")).toBe(stateBefore);
    expect(snapshot(s)).toEqual(before);
    expect(existsSync(join(s.work, ".claude/worktrees", BRANCH_901))).toBe(false);
    expect(existsSync(lock)).toBe(true);
  }, 60_000);
  it("[SH-093 AC-12] процесс снимает только свою блокировку: чужая, взятая после отбора своей, остаётся", () => {
    const s = happy();
    seedRecord(s, "SH-950");
    const lock = join(s.stateDir, "state.lock");

    // Внутри записи имитируем второй процесс: он забрал «брошенную» блокировку и взял свою.
    const { code, err } = nodeEval(
      s.work,
      `import { rmSync, mkdirSync } from "node:fs";
       m.updateTask("SH-950", (task) => {
         rmSync(${JSON.stringify(lock)}, { recursive: true, force: true });
         mkdirSync(${JSON.stringify(lock)});
         return { rounds: task.rounds + 1 };
       });`,
    );

    expect(err).toBe("");
    expect(code).toBe(0);
    expect(existsSync(lock)).toBe(true);
  });

  it("[SH-093 AC-12] после обычной записи своя блокировка снята", () => {
    const s = happy();
    seedRecord(s, "SH-950");

    const { code, err } = nodeEval(s.work, `m.updateTask("SH-950", { rounds: 1 });`);

    expect(err).toBe("");
    expect(code).toBe(0);
    expect(existsSync(join(s.stateDir, "state.lock"))).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// SH-098: запуск воркера и разбор ответа.

const factoryTools = () => import("../../scripts/lib/factory-tools.mjs");
const factoryModule = () => import("../../scripts/factory.mjs");
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SLOW = { FAKE_CODEX_SLEEP: "2500" };

// Выполняет код ES-модуля в папке cwd. Модули состояния и фабрики подключены как `m` и `f`.
function nodeEvalAll(cwd: string, code: string) {
  const result = spawnSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import * as m from ${JSON.stringify(stateUrl)};\nimport * as f from ${JSON.stringify(factoryUrl)};\n${code}`,
    ],
    { cwd, encoding: "utf8" },
  );
  return { code: result.status, out: result.stdout, err: result.stderr };
}

// Задача, подготовленная командой SH-093, но без запуска воркера: ветка, worktree и запись на этапе «подготовлена».
function prepared(s: Scenario, id = "SH-901", title = TITLE_FABRIKA, branch = BRANCH_901, fields = "") {
  const worktree = join(s.work, ".claude/worktrees", branch);
  // Как `factory ready`: ветка берётся от свежего origin/main, а не от устаревшей локальной ссылки.
  git(s.work, "fetch", "-q", "origin", "main");
  git(s.work, "worktree", "add", "-q", "--no-track", "-b", branch, worktree, "origin/main");
  const result = nodeEvalAll(
    s.work,
    `m.createTask(${JSON.stringify(id)}, { title: ${JSON.stringify(title)}, branch: ${JSON.stringify(branch)}, worktree: ${JSON.stringify(worktree)}, reason: "ветка и worktree готовы", red_tests_pending: false, red_check_version: 3, red_card_base: ${JSON.stringify(git(worktree, "rev-parse", "HEAD"))}${fields} });`,
  );
  if (result.code !== 0) throw new Error(result.err);
  return { worktree, branch };
}

const logOf = (s: Scenario, id: string) => readFileSync(join(s.stateDir, id, "log.txt"), "utf8");

// Живые процессы, которые тест запускает как «фоновые процессы фабрики». Завершаются после всех тестов.
const sleepers: ReturnType<typeof spawn>[] = [];
afterAll(() => {
  for (const child of sleepers) child.kill();
});
async function liveProcess() {
  const child = spawn("sleep", ["120"], { stdio: "ignore" });
  sleepers.push(child);
  const { processStartedAt } = await factoryModule();
  expect(waitUntil(() => processStartedAt(child.pid ?? 0) !== "", 5)).toBe(true);
  return { pid: child.pid as number, startedAt: processStartedAt(child.pid as number) };
}

describe("factory: запуск воркера в фоне", () => {
  it("[SH-098 AC-1] без --foreground: этап «в работе» с pid и временем старта, код 0 до ответа codex", async () => {
    const s = happy();

    const { code } = runFactory(s, s.work, ["run", "SH-901"], { env: SLOW, settle: false });

    try {
      expect(code).toBe(0);
      const task = readTasks(s)["SH-901"];
      expect(task?.stage).toBe("в работе");
      expect(task?.pid).toEqual(expect.any(Number));
      const { isAlive, processStartedAt } = await factoryModule();
      expect(task?.pid_started_at).toBe(processStartedAt(task?.pid as number));
      expect(isAlive(task)).toBe(true);
    } finally {
      expect(settle(s)).toBe(true);
    }
    const done = readTasks(s)["SH-901"];
    expect(done?.stage).toBe("стоп");
    expect(done?.pid).toBeNull();
  }, 20_000);

  it("[SH-098 AC-2] без --foreground: session_id в записи, вывод ID, ветки и журнала, процесс — подкоманда _worker", () => {
    const s = happy();

    const { code, out } = runFactory(s, s.work, ["run", "SH-901"], { env: SLOW, settle: false });

    try {
      expect(code).toBe(0);
      expect(out).toContain("SH-901");
      expect(out).toContain(BRANCH_901);
      expect(out).toContain(join(s.work, ".git/factory/SH-901/log.txt"));
      const task = readTasks(s)["SH-901"];
      expect(task?.session_id).toMatch(UUID);
      const command = spawnSync("ps", ["-o", "command=", "-p", String(task?.pid)], { encoding: "utf8" }).stdout;
      expect(command).toContain("factory.mjs _worker SH-901");
    } finally {
      expect(settle(s)).toBe(true);
    }
    expect(codexCalls(s)[0]!.args).toContain("exec");
  }, 20_000);

  it("[SH-098 AC-3] --foreground: pid и время старта текущего процесса, команда ждёт ответа codex", async () => {
    const s = happy();
    prepared(s);
    writeFileSync(s.log, "");
    writeFileSync(`${s.log}.codex`, "");
    const child = spawn(process.execPath, [script, "run", "SH-901", "--foreground"], {
      cwd: s.work,
      stdio: "ignore",
      env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, FAKE_LOG: s.log, ...SLOW },
    });
    const exited = new Promise<number | null>((done) => child.once("exit", done));

    expect(waitUntil(() => readTasks(s)["SH-901"]?.stage === "в работе")).toBe(true);
    const task = readTasks(s)["SH-901"];
    expect(task?.pid).toBe(child.pid);
    const { processStartedAt } = await factoryModule();
    expect(task?.pid_started_at).toBe(processStartedAt(child.pid as number));
    expect(child.exitCode).toBeNull();

    expect(await exited).toBe(0);
    expect(readTasks(s)["SH-901"]?.stage).toBe("стоп");
  }, 20_000);

  it("[SH-098 AC-15] --foreground на заглушке: 001-worker.json, этап, reason, токены, строка codex в журнале, pid очищен", () => {
    const s = happy();
    prepared(s);

    const { code } = runFactory(s, s.work, ["run", "SH-901", "--foreground"], {
      env: { FAKE_CODEX_INPUT: "25", FAKE_CODEX_OUTPUT: "5" },
    });

    expect(code).toBe(0);
    const reply = JSON.parse(readFileSync(join(s.stateDir, "SH-901/001-worker.json"), "utf8"));
    expect(reply.result).toBe("СТОП SH-901: заглушка");
    const task = readTasks(s)["SH-901"];
    expect(task).toMatchObject({ stage: "стоп", reason: "СТОП SH-901: заглушка", pid: null, pid_started_at: "" });
    expect((task?.tokens as { worker?: unknown } | undefined)?.worker).toMatchObject({ input: 25, output: 5 });
    const log = logOf(s, "SH-901");
    expect(log).toMatch(/codex exec: sh-worker/);
    expect(log).toMatch(/этап: подготовлена → в работе/);
    expect(log).toMatch(/этап: в работе → стоп; СТОП SH-901: заглушка/);
  }, 20_000);

  it("[SH-098 AC-15] быстрый ответ заглушки не обгоняет запись этапа «в работе»: в журнале «в работе» раньше «готово»", () => {
    const s = happy();
    prepared(s);

    runFactory(s, s.work, ["run", "SH-901"], { env: { FAKE_CODEX_RESULT: "ГОТОВО SH-901" } });

    const log = logOf(s, "SH-901");
    expect(log.indexOf("подготовлена → в работе")).toBeGreaterThan(-1);
    expect(log.indexOf("в работе → готово")).toBeGreaterThan(log.indexOf("подготовлена → в работе"));
    expect(readTasks(s)["SH-901"]).toMatchObject({ stage: "готово", reason: "", pid: null });
  }, 20_000);
});

describe("factory: run SH-NNN после подготовки", () => {
  it("[SH-098 AC-4] запись «подготовлена»: воркер запущен, check-spec и pnpm install не вызваны", () => {
    const s = happy();
    prepared(s);

    const { code, calls } = runFactory(s, s.work, ["run", "SH-901"]);

    expect(code).toBe(0);
    expect(codexCalls(s)).toHaveLength(1);
    expect(calls).not.toContain("pnpm");
    expect(logOf(s, "SH-901")).not.toContain("check-spec");
    expect(readTasks(s)["SH-901"]?.stage).toBe("стоп");
  }, 20_000);

  // SH-094 AC-11: «в работе» без живого процесса становится «ошибка», поэтому этап «в работе» проверяется отдельно.
  it.each(["готово", "стоп", "ошибка"])(
    "[SH-098 AC-4] запись на этапе «%s»: причина, код 1, воркер не запущен",
    (stage) => {
      const s = happy();
      seedRecord(s, "SH-901", stage);
      const before = snapshot(s);

      const { code, out, calls } = runFactory(s, s.work, ["run", "SH-901"]);

      expect(code).toBe(1);
      expect(out).toContain(`этапе «${stage}»`);
      expect(codexCalls(s)).toHaveLength(0);
      expect(calls).not.toContain("pnpm");
      expect(snapshot(s)).toEqual(before);
    },
  );
});

describe("factory: run SH-NNN на этапе «в работе»", () => {
  it("[SH-098 AC-4] запись «в работе» с живым процессом: причина, код 1, воркер не запущен", async () => {
    const s = happy();
    const live = await liveProcess();
    prepared(
      s,
      "SH-901",
      TITLE_FABRIKA,
      BRANCH_901,
      `, stage: "в работе", pid: ${live.pid}, pid_started_at: ${JSON.stringify(live.startedAt)}`,
    );
    const before = snapshot(s);

    const { code, out } = runFactory(s, s.work, ["run", "SH-901"], { settle: false });

    expect(code).toBe(1);
    expect(out).toContain("этапе «в работе»");
    expect(codexCalls(s)).toHaveLength(0);
    expect(snapshot(s)).toEqual(before);
  }, 20_000);
});

describe("factory: команда codex и окружение", () => {
  it("[SH-098 AC-5] аргументы и cwd вызова codex, --session-id равен session_id записи", async () => {
    const s = happy();
    const { worktree } = prepared(s);

    runFactory(s, s.work, ["run", "SH-901"]);

    const calls = codexCalls(s);
    expect(calls).toHaveLength(1);
    const sessionId = readTasks(s)["SH-901"]?.session_id;
    expect(sessionId).toMatch(UUID);
    const args = calls[0]!.args;
    expect(args).toContain("exec");
    expect(args).toContain("--json");
    expect(calls[0]!.args).not.toContain("resume");
    expect(calls[0]!.args).toContain('sandbox_mode="workspace-write"');
    expect(codexFlag(calls[0]!, "--model")).toBe("gpt-6.2-astra");
    expect(calls[0]!.args).toContain('model_reasoning_effort="high"');
    expect(args.some((arg) => arg.includes("sh-worker"))).toBe(true);
    expect(calls[0]?.cwd).toBe(worktree);
  }, 20_000);

  it("[SH-098 AC-20] codex получает TEST_DATABASE_URL из .env основной папки, не получает переменные вне ALLOWED", () => {
    const s = happy();
    const { worktree } = prepared(s);
    writeFileSync(
      join(s.work, ".env"),
      "TEST_DATABASE_URL=postgres://main/db_test\nPOSTGRES_PORT=5434\nS3_SECRET_ACCESS_KEY=секрет-фикстуры\n",
    );
    writeFileSync(join(worktree, ".env"), "POSTGRES_PORT=5999\n");

    runFactory(s, s.work, ["run", "SH-901"], {
      env: { POSTGRES_PORT: "5111", DATABASE_URL: "postgres://process/db", S3_SECRET_ACCESS_KEY: "" },
    });

    const env = codexCalls(s)[0]?.env ?? {};
    expect(env.TEST_DATABASE_URL).toBe("postgres://main/db_test");
    expect(env.POSTGRES_PORT).toBe("5999");
    expect(env.DATABASE_URL).toBe("postgres://process/db");
    expect(env.S3_SECRET_ACCESS_KEY).not.toBe("секрет-фикстуры");
  }, 20_000);

  it("[SH-098 AC-20] без .env в worktree берётся .env основной папки, он важнее окружения процесса", () => {
    const s = happy();
    prepared(s);
    writeFileSync(join(s.work, ".env"), "POSTGRES_PORT=5434\n");

    runFactory(s, s.work, ["run", "SH-901"], { env: { POSTGRES_PORT: "5111" } });

    expect(codexCalls(s)[0]?.env.POSTGRES_PORT).toBe("5434");
  }, 20_000);
});

describe("factory-tools: правила воркера", () => {
  it("[SH-098 AC-6] Bash(ls:*) подходит к ls и ls -la, не подходит к lsof; Read подходит к инструменту Read", async () => {
    const { matchesRule } = await factoryTools();

    expect(matchesRule("Bash(ls:*)", "ls")).toBe(true);
    expect(matchesRule("Bash(ls:*)", "ls -la")).toBe(true);
    expect(matchesRule("Bash(ls:*)", "lsof")).toBe(false);
    expect(matchesRule("Bash(git commit:*)", "git commit -m x")).toBe(true);
    expect(matchesRule("Bash(git commit:*)", "git commit")).toBe(true);
    expect(matchesRule("Bash(git commit:*)", "git commit-tree")).toBe(false);
    expect(matchesRule("Read", "Read")).toBe(true);
    expect(matchesRule("Read", "Edit")).toBe(false);
    expect(matchesRule("Read", "ls")).toBe(false);
  });

  it("[SH-098 AC-7] запрещённые команды подходят к --disallowedTools и не подходят к разрешённым правилам", async () => {
    const { matchesRule, WORKER_ALLOWED, WORKER_DISALLOWED } = await factoryTools();

    for (const command of ["git push origin x", "gh pr create", "curl x", "rm -rf x"]) {
      expect(
        WORKER_DISALLOWED.some((rule) => matchesRule(rule, command)),
        `${command}: нет в запретах`,
      ).toBe(true);
      expect(
        WORKER_ALLOWED.filter((rule) => matchesRule(rule, command)),
        `${command}: подходит к разрешённому`,
      ).toEqual([]);
    }
  });

  it("[SH-098 AC-8] нужные команды воркера подходят к разрешённым правилам и не подходят к запретам", async () => {
    const { matchesRule, WORKER_ALLOWED, WORKER_DISALLOWED, workerAllowed } = await factoryTools();

    for (const command of [
      "git commit -m x",
      "pnpm verify",
      "node scripts/task.mjs SH-1",
      "backlog task edit SH-1 --check-ac 1",
      "tail -n 40",
      "git fetch origin",
      "git status --short",
      "git log --oneline origin/main..HEAD",
      "node scripts/doc.mjs td 4.1",
      "docker compose up -d",
    ]) {
      expect(
        WORKER_ALLOWED.some((rule) => matchesRule(rule, command)),
        `${command}: нет в разрешённых`,
      ).toBe(true);
      expect(WORKER_DISALLOWED.some((rule) => matchesRule(rule, command))).toBe(false);
    }
    // Файловые инструменты разрешены только внутри worktree (замечание ревью): список строится на запуск.
    const allowed = workerAllowed(workDir);
    for (const name of ["Read", "Edit", "Write", "Grep", "Glob"]) {
      expect(
        allowed.some((rule) => rule.startsWith(`${name}(//`)),
        `${name}: нет правила с путём`,
      ).toBe(true);
      expect(allowed).not.toContain(name);
    }
  });

  it("[SH-098 AC-5] лимит бюджета — положительное число, правила без запятых внутри", async () => {
    const { WORKER_BUDGET_USD, WORKER_ALLOWED, WORKER_DISALLOWED } = await factoryTools();

    expect(Number.isFinite(WORKER_BUDGET_USD)).toBe(true);
    expect(WORKER_BUDGET_USD).toBeGreaterThan(0);
    for (const rule of [...WORKER_ALLOWED, ...WORKER_DISALLOWED]) expect(rule).not.toContain(",");
  });
});

describe("factory-tools и запуск: замечания ревью SH-098", () => {
  const SECRET_READS = [
    "cat .env",
    "cat ./.env",
    "tail -n 3 .env",
    "head -n 1 ./.env",
    "grep SECRET /work/wt/.env",
    "grep SECRET .env.local",
    "grep -r SECRET .",
    "grep -rn SECRET .",
    "grep SECRET -r .",
    "grep -R SECRET .",
    "grep SECRET --recursive .",
  ];

  it("[SH-098 AC-7] pnpm exec и pnpm dlx не обходят запреты на push и curl", async () => {
    const { matchesRule, WORKER_ALLOWED, WORKER_DISALLOWED } = await factoryTools();

    for (const command of [
      "pnpm exec git push origin x",
      "pnpm exec curl x",
      "pnpm exec gh pr create",
      "pnpm dlx cowsay hi",
    ]) {
      expect(
        WORKER_DISALLOWED.some((rule) => matchesRule(rule, command)),
        `${command}: нет в запретах`,
      ).toBe(true);
      expect(WORKER_ALLOWED.filter((rule) => matchesRule(rule, command))).toEqual([]);
    }
    for (const command of [
      "pnpm exec node -e 1",
      "pnpm exec sh -c x",
      "pnpm run anything",
      "pnpm add left-pad",
      "pnpm publish",
    ]) {
      expect(
        WORKER_ALLOWED.filter((rule) => matchesRule(rule, command)),
        `${command}: подходит к разрешённому`,
      ).toEqual([]);
    }
  });

  it("[SH-098 AC-8] скрипты pnpm и инструменты проверки из sh-worker.md разрешены", async () => {
    const { matchesRule, WORKER_ALLOWED, WORKER_DISALLOWED } = await factoryTools();

    for (const command of [
      "pnpm verify",
      "pnpm check",
      "pnpm test",
      "pnpm test:api",
      "pnpm exec vitest run --reporter=minimal tools/tests/factory.test.ts",
      "pnpm install --frozen-lockfile",
    ]) {
      expect(
        WORKER_ALLOWED.some((rule) => matchesRule(rule, command)),
        `${command}: нет в разрешённых`,
      ).toBe(true);
      expect(WORKER_DISALLOWED.some((rule) => matchesRule(rule, command))).toBe(false);
    }
  });

  it("[SH-098 AC-7] чтение .env командами Bash запрещено, cat не разрешён", async () => {
    const { matchesRule, WORKER_ALLOWED, WORKER_DISALLOWED } = await factoryTools();

    for (const command of SECRET_READS) {
      expect(
        WORKER_DISALLOWED.some((rule) => matchesRule(rule, command)),
        `${command}: нет в запретах`,
      ).toBe(true);
    }
    expect(WORKER_ALLOWED.some((rule) => matchesRule(rule, "cat a.txt"))).toBe(false);
    expect(WORKER_DISALLOWED).toEqual(
      expect.arrayContaining(["Read(**/.env)", "Edit(**/.env)", "Read(**/.env.local)"]),
    );
    expect(WORKER_DISALLOWED).not.toContain("Read(**/.env.example)");
  });

  it("[SH-098 AC-8] tail, head и wc после pipe остаются разрешёнными", async () => {
    const { matchesRule, WORKER_ALLOWED, WORKER_DISALLOWED } = await factoryTools();

    for (const command of ["tail -n 40", "head -n 5", "wc -l"]) {
      expect(
        WORKER_ALLOWED.some((rule) => matchesRule(rule, command)),
        command,
      ).toBe(true);
      expect(
        WORKER_DISALLOWED.some((rule) => matchesRule(rule, command)),
        command,
      ).toBe(false);
    }
  });

  it("[SH-098 AC-5] workerAllowed(worktree): Read, Edit, Write, Grep и Glob только внутри worktree", async () => {
    const { workerAllowed, worktreeGlob } = await factoryTools();
    const worktree = join(workDir, "правила-путей");
    mkdirSync(worktree, { recursive: true });

    const allowed = workerAllowed(worktree);

    const glob = worktreeGlob(worktree);
    expect(glob).toBe(`/${worktree}/**`);
    for (const name of ["Read", "Edit", "Write", "Grep", "Glob"]) {
      expect(allowed).toContain(`${name}(${glob})`);
      expect(allowed).not.toContain(name);
    }
    expect(allowed.filter((rule) => /^(Read|Edit|Write|Grep|Glob)\(/.test(rule))).toHaveLength(5);
    expect(() => workerAllowed(join(workDir, "с,запятой"))).toThrow(/запят/);
  });

  it("[SH-098 AC-5] бюджет и таймаут: значения по умолчанию и переопределение окружением", async () => {
    const { WORKER_BUDGET_USD, WORKER_TIMEOUT_MIN, workerBudgetUsd, workerTimeoutMs } = await factoryTools();

    expect(workerBudgetUsd({})).toBe(WORKER_BUDGET_USD);
    expect(workerBudgetUsd({ FACTORY_WORKER_BUDGET_USD: "2.5" })).toBe(2.5);
    expect(workerTimeoutMs({})).toBe(WORKER_TIMEOUT_MIN * 60_000);
    expect(workerTimeoutMs({ FACTORY_WORKER_TIMEOUT_MIN: "0.5" })).toBe(30_000);
    for (const bad of ["abc", "0", "-1", "NaN"]) {
      expect(() => workerBudgetUsd({ FACTORY_WORKER_BUDGET_USD: bad }), bad).toThrow(/FACTORY_WORKER_BUDGET_USD/);
      expect(() => workerTimeoutMs({ FACTORY_WORKER_TIMEOUT_MIN: bad }), bad).toThrow(/FACTORY_WORKER_TIMEOUT_MIN/);
    }
  });

  it("[SH-098 AC-5] таймаут codex: этап «ошибка» с причиной, pid очищен", () => {
    const s = happy();
    prepared(s);

    const { code } = runFactory(s, s.work, ["run", "SH-901", "--foreground"], {
      env: { FAKE_CODEX_SLEEP: "20000", FACTORY_WORKER_TIMEOUT_MIN: "0.03" },
    });

    expect(code).toBe(0);
    const task = readTasks(s)["SH-901"];
    expect(task).toMatchObject({ stage: "ошибка", pid: null, pid_started_at: "" });
    expect(task?.reason).toMatch(/таймаут/);
  }, 30_000);

  it.each(["в работе", "готово", "стоп", "ошибка"])(
    "[SH-098 AC-4] _worker на записи с этапом «%s»: отказ, код 1, codex не вызван, запись не изменена",
    (stage) => {
      const s = happy();
      prepared(s);
      nodeEval(s.work, `m.setStage("SH-901", ${JSON.stringify(stage)}, "тест");`);
      const before = snapshot(s);

      const { code, out } = runFactory(s, s.work, ["_worker", "SH-901"]);

      expect(code).toBe(1);
      expect(out).toContain(`этап «${stage}»`);
      expect(codexCalls(s)).toHaveLength(0);
      expect(snapshot(s).state).toEqual(before.state);
    },
    20_000,
  );

  it("[SH-098 AC-4] _worker на записи «подготовлена» с живым pid: отказ, codex не вызван", async () => {
    const s = happy();
    const live = await liveProcess();
    prepared(
      s,
      "SH-901",
      TITLE_FABRIKA,
      BRANCH_901,
      `, pid: ${live.pid}, pid_started_at: ${JSON.stringify(live.startedAt)}`,
    );

    const { code, out } = runFactory(s, s.work, ["_worker", "SH-901"], { settle: false });

    expect(code).toBe(1);
    expect(out).toContain("живой процесс");
    expect(codexCalls(s)).toHaveLength(0);
    expect(readTasks(s)["SH-901"]?.stage).toBe("подготовлена");
  }, 20_000);

  it("[SH-098 AC-16] _worker при двух чужих живых процессах: отказ, код 1, codex не вызван", async () => {
    const s = happy();
    prepared(s);
    const a = await liveProcess();
    const b = await liveProcess();
    const live = (id: string, p: { pid: number; startedAt: string }) =>
      `m.createTask(${JSON.stringify(id)}, { title: "Живая", branch: "sh-x", worktree: "/x", stage: "в работе", pid: ${p.pid}, pid_started_at: ${JSON.stringify(p.startedAt)} });`;
    expect(nodeEval(s.work, `${live("SH-902", a)}${live("SH-903", b)}`).code).toBe(0);

    const { code, out } = runFactory(s, s.work, ["_worker", "SH-901"], { settle: false });

    expect(code).toBe(1);
    expect(out).toContain("SH-902");
    expect(out).toContain("SH-903");
    expect(codexCalls(s)).toHaveLength(0);
    expect(readTasks(s)["SH-901"]?.stage).toBe("подготовлена");
  }, 20_000);

  it("[SH-098 AC-16] два _worker одновременно при одном чужом живом процессе: codex запускает один", async () => {
    const s = makeRepo([
      { id: "SH-901", title: TITLE_FABRIKA },
      { id: "SH-902", title: TITLE_FABRIKA },
    ]);
    prepared(s);
    prepared(s, "SH-902", TITLE_FABRIKA, "sh-902-second");
    const other = await liveProcess();
    expect(
      nodeEval(
        s.work,
        `m.createTask("SH-903", { title: "Живая", branch: "sh-x", worktree: "/x", stage: "в работе", pid: ${other.pid}, pid_started_at: ${JSON.stringify(other.startedAt)} });`,
      ).code,
    ).toBe(0);
    writeFileSync(s.log, "");
    writeFileSync(`${s.log}.codex`, "");
    const start = (id: string) =>
      new Promise<number | null>((done) => {
        const child = spawn(process.execPath, [script, "_worker", id], {
          cwd: s.work,
          stdio: "ignore",
          env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, FAKE_LOG: s.log, ...SLOW },
        });
        child.once("exit", done);
      });

    const codes = await Promise.all([start("SH-901"), start("SH-902")]);

    expect([...codes].sort()).toEqual([0, 1]);
    expect(codexCalls(s)).toHaveLength(1);
    expect(waitUntil(() => pidRecords(s).join() === "SH-903")).toBe(true);
  }, 30_000);
});

// ---------------------------------------------------------------------------------------------------------------
// SH-105: права воркера на docker, git mv/rm/restore и скрипты миграций.

describe("factory-tools: SH-105 docker, git mv/rm/restore и миграции", () => {
  it("[SH-105 AC-1] подкоманды docker build, run, exec, logs, ps, inspect, stop, rm и compose разрешены", async () => {
    const { matchesRule, WORKER_ALLOWED, WORKER_DISALLOWED } = await factoryTools();

    for (const command of [
      "docker build -t x .",
      "docker run --rm x true",
      "docker exec x id -u",
      "docker logs x",
      "docker ps -a",
      "docker inspect x",
      "docker stop x",
      "docker rm x",
      "docker compose up -d",
    ]) {
      expect(
        WORKER_ALLOWED.some((rule) => matchesRule(rule, command)),
        `${command}: нет в разрешённых`,
      ).toBe(true);
      expect(
        WORKER_DISALLOWED.some((rule) => matchesRule(rule, command)),
        `${command}: подходит к запрету`,
      ).toBe(false);
    }
  });

  it("[SH-105 AC-2] флаги docker с доступом к файлам хозяина и .env подходят к запретам", async () => {
    const { matchesRule, WORKER_DISALLOWED } = await factoryTools();

    for (const command of [
      "docker run -v /tmp:/t x",
      "docker run -v/tmp:/t x",
      "docker run --volume /tmp:/t x",
      "docker run --volumes-from other x",
      "docker run --mount type=bind,src=/,dst=/h x",
      "docker run --privileged x",
      "docker run --env-file=.env x",
      "docker run --env-file .env x",
      "docker run --pid=host x",
      "docker run --pid host x",
      "docker run --cap-add=ALL x",
      "docker run --device /dev/sda x",
    ]) {
      expect(
        WORKER_DISALLOWED.some((rule) => matchesRule(rule, command)),
        `${command}: нет в запретах`,
      ).toBe(true);
    }
    for (const command of ["docker -v", "docker run --pids-limit 100"]) {
      expect(
        WORKER_DISALLOWED.some((rule) => matchesRule(rule, command)),
        `${command}: ошибочно в запретах`,
      ).toBe(false);
    }
  });

  it("[SH-105 AC-3] подкоманды docker cp, save, login, push и system не подходят к разрешённым", async () => {
    const { matchesRule, WORKER_ALLOWED } = await factoryTools();

    for (const command of [
      "docker cp x:/etc/passwd .",
      "docker save x",
      "docker login",
      "docker push x",
      "docker system prune -af",
    ]) {
      expect(
        WORKER_ALLOWED.filter((rule) => matchesRule(rule, command)),
        `${command}: подходит к разрешённому`,
      ).toEqual([]);
    }
  });

  it("[SH-105 AC-4] git mv, git rm и git restore разрешены; git reset, clean и stash не разрешены", async () => {
    const { matchesRule, WORKER_ALLOWED, WORKER_DISALLOWED } = await factoryTools();

    for (const command of ["git mv a.ts b.ts", "git rm old.ts", "git restore apps/web/src/main.tsx"]) {
      expect(
        WORKER_ALLOWED.some((rule) => matchesRule(rule, command)),
        `${command}: нет в разрешённых`,
      ).toBe(true);
      expect(
        WORKER_DISALLOWED.some((rule) => matchesRule(rule, command)),
        `${command}: подходит к запрету`,
      ).toBe(false);
    }
    for (const command of ["git reset --hard", "git clean -fd", "git stash"]) {
      expect(
        WORKER_ALLOWED.filter((rule) => matchesRule(rule, command)),
        `${command}: подходит к разрешённому`,
      ).toEqual([]);
    }
  });

  it("[SH-105 AC-5] pnpm gen:client:check и четыре формы --filter разрешены; --filter с exec и start нет", async () => {
    const { matchesRule, WORKER_ALLOWED, WORKER_DISALLOWED } = await factoryTools();

    for (const command of [
      "pnpm gen:client:check",
      "pnpm --filter @studhub/api db:generate",
      "pnpm --filter @studhub/api db:migrate",
      "pnpm --filter @studhub/web build",
      "pnpm --filter @studhub/admin build",
    ]) {
      expect(
        WORKER_ALLOWED.some((rule) => matchesRule(rule, command)),
        `${command}: нет в разрешённых`,
      ).toBe(true);
      expect(
        WORKER_DISALLOWED.some((rule) => matchesRule(rule, command)),
        `${command}: подходит к запрету`,
      ).toBe(false);
    }
    for (const command of ["pnpm --filter @studhub/api exec git push", "pnpm --filter @studhub/api start"]) {
      expect(
        WORKER_ALLOWED.filter((rule) => matchesRule(rule, command)),
        `${command}: подходит к разрешённому`,
      ).toEqual([]);
    }
  });

  it("[SH-105 AC-7] ни одно правило из WORKER_ALLOWED и WORKER_DISALLOWED не содержит запятой", async () => {
    const { WORKER_ALLOWED, WORKER_DISALLOWED } = await factoryTools();

    for (const rule of [...WORKER_ALLOWED, ...WORKER_DISALLOWED]) {
      expect(rule, `${rule}: содержит запятую`).not.toContain(",");
    }
  });
});

describe("factory: parseWorkerReply", () => {
  const ID = "SH-098";
  const SESSION = "11111111-1111-4111-8111-111111111111";
  const body = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "ГОТОВО SH-098",
      session_id: SESSION,
      usage: { input_tokens: 3, output_tokens: 2, reasoning_tokens: 1 },
      ...over,
    });

  type Row = { name: string; input: Record<string, unknown>; stage: string; reason: string };
  const rows: Row[] = [
    { name: "ГОТОВО SH-NNN", input: { stdout: body() }, stage: "готово", reason: "" },
    {
      name: "первая непустая строка после обрезки пробелов",
      input: { stdout: body({ result: "\n  ГОТОВО SH-098  \nдальше текст" }) },
      stage: "готово",
      reason: "",
    },
    {
      name: "СТОП SH-NNN: x",
      input: { stdout: body({ result: "СТОП SH-098: x\nВопрос владельцу: y" }) },
      stage: "стоп",
      reason: "СТОП SH-098: x",
    },
    { name: "ГОТОВО и код 1", input: { stdout: body(), code: 1 }, stage: "ошибка", reason: "код 1" },
    { name: "ГОТОВО и is_error", input: { stdout: body({ is_error: true }) }, stage: "ошибка", reason: "is_error" },
    {
      name: "is_error раньше кода",
      input: { stdout: body({ is_error: true }), code: 1 },
      stage: "ошибка",
      reason: "is_error",
    },
    {
      name: "subtype ошибки раньше is_error",
      input: { stdout: body({ subtype: "error_during_execution", is_error: true }), code: 1 },
      stage: "ошибка",
      reason: "ошибка Codex: error_during_execution",
    },
    {
      name: "чужой ID у ГОТОВО",
      input: { stdout: body({ result: "ГОТОВО SH-0980" }) },
      stage: "ошибка",
      reason: "чужой ID",
    },
    {
      name: "чужой ID у СТОП",
      input: { stdout: body({ result: "СТОП SH-097: x" }) },
      stage: "ошибка",
      reason: "чужой ID",
    },
    {
      name: "СТОП без двоеточия",
      input: { stdout: body({ result: "СТОП SH-098" }) },
      stage: "ошибка",
      reason: "неизвестный ответ",
    },
    {
      name: "ГОТОВО с хвостом",
      input: { stdout: body({ result: "ГОТОВО SH-098 всё" }) },
      stage: "ошибка",
      reason: "неизвестный ответ",
    },
    {
      name: "другой текст",
      input: { stdout: body({ result: "Сделал всё, что мог." }) },
      stage: "ошибка",
      reason: "неизвестный ответ",
    },
    { name: "пустой result", input: { stdout: body({ result: "" }) }, stage: "ошибка", reason: "неизвестный ответ" },
    { name: "невалидный JSON", input: { stdout: "это не json" }, stage: "ошибка", reason: "невалидный JSON" },
    { name: "пустой stdout", input: { stdout: "" }, stage: "ошибка", reason: "невалидный JSON" },
    {
      name: "невалидный JSON и код 1",
      input: { stdout: "oops", code: 1 },
      stage: "ошибка",
      reason: "невалидный JSON",
    },
    { name: "нет result", input: { stdout: body({ result: undefined }) }, stage: "ошибка", reason: "нет result" },
    {
      name: "ошибка запуска",
      input: { stdout: "", error: "spawn codex ENOENT" },
      stage: "ошибка",
      reason: "Codex не запустился: spawn codex ENOENT",
    },
    {
      name: "ошибка запуска как Error",
      input: { stdout: "", error: new Error("spawn codex ENOENT") },
      stage: "ошибка",
      reason: "Codex не запустился: spawn codex ENOENT",
    },
    {
      name: "ЗАМЕЧАНИЯ SH-NNN",
      input: { stdout: body({ result: "ЗАМЕЧАНИЯ SH-098\n1. что-то" }) },
      stage: "стоп",
      reason: "ЗАМЕЧАНИЯ SH-098",
    },
    {
      name: "ЗАМЕЧАНИЯ с чужим ID",
      input: { stdout: body({ result: "ЗАМЕЧАНИЯ SH-0980" }) },
      stage: "ошибка",
      reason: "чужой ID",
    },
  ];

  it.each(rows)("[SH-098 AC-9] $name → $stage", async ({ input, stage, reason }) => {
    const { parseWorkerReply } = await factoryModule();

    const reply = parseWorkerReply({ taskId: ID, sessionId: SESSION, ...input } as never);

    expect(reply.stage).toBe(stage);
    expect(reply.reason).toBe(reason);
  });

  it("[SH-098 AC-21] ЗАМЕЧАНИЯ SH-NNN → стоп с этой строкой в reason; ЗАМЕЧАНИЯ SH-0980 → чужой ID", async () => {
    const { parseWorkerReply } = await factoryModule();

    expect(
      parseWorkerReply({ stdout: body({ result: "ЗАМЕЧАНИЯ SH-098" }), code: 0, taskId: ID, sessionId: SESSION }),
    ).toMatchObject({
      stage: "стоп",
      reason: "ЗАМЕЧАНИЯ SH-098",
    });
    expect(
      parseWorkerReply({ stdout: body({ result: "ЗАМЕЧАНИЯ SH-0980" }), code: 0, taskId: ID, sessionId: SESSION }),
    ).toMatchObject({
      stage: "ошибка",
      reason: "чужой ID",
    });
  });

  it("[SH-098 AC-9] без валидного JSON: токены 0, sessionReady false", async () => {
    const { parseWorkerReply } = await factoryModule();

    for (const input of [
      { stdout: "не json", code: 0 },
      { stdout: "", error: "spawn codex ENOENT" },
    ]) {
      expect(parseWorkerReply({ taskId: ID, sessionId: SESSION, ...input })).toMatchObject({
        tokens: { input: 0, output: 0, reasoning: 0 },
        sessionReady: false,
      });
    }
  });

  it("[SH-098 AC-9] токены берутся из валидного JSON при любой причине ошибки", async () => {
    const { parseWorkerReply } = await factoryModule();

    const reply = parseWorkerReply({
      stdout: body({ is_error: true, usage: { input_tokens: 7, output_tokens: 2, reasoning_tokens: 1 } }),
      code: 1,
      taskId: ID,
      sessionId: SESSION,
    });

    expect(reply).toMatchObject({ stage: "ошибка", reason: "is_error", tokens: { input: 7, output: 2, reasoning: 1 } });
  });

  it("[SH-098 AC-10] превышение бюджета: «ошибка Codex: error_max_budget_usd» и токены из ответа", async () => {
    const { parseWorkerReply } = await factoryModule();
    const stdout = JSON.stringify({
      type: "result",
      subtype: "error_max_budget_usd",
      duration_ms: 91234,
      is_error: true,
      num_turns: 14,
      session_id: SESSION,
      usage: { input_tokens: 10, output_tokens: 2, reasoning_tokens: 0 },
      errors: ["Reached maximum budget ($5)"],
    });

    const reply = parseWorkerReply({ stdout, code: 1, taskId: ID, sessionId: SESSION });

    expect(reply).toMatchObject({
      stage: "ошибка",
      reason: "ошибка Codex: error_max_budget_usd",
      tokens: { input: 10, output: 2, reasoning: 0 },
    });
  });

  it("[SH-098 AC-13] sessionReady true при совпадении session_id с sessionId, false при другом", async () => {
    const { parseWorkerReply } = await factoryModule();

    expect(parseWorkerReply({ stdout: body(), code: 0, taskId: ID, sessionId: SESSION }).sessionReady).toBe(true);
    expect(parseWorkerReply({ stdout: body(), code: 0, taskId: ID, sessionId: "другой" }).sessionReady).toBe(false);
    expect(
      parseWorkerReply({ stdout: body({ session_id: undefined }), code: 0, taskId: ID, sessionId: SESSION })
        .sessionReady,
    ).toBe(false);
  });
});

describe("factory: applyWorkerReply и saveReply", () => {
  const seed = (extra = "") =>
    `m.createTask("SH-950", { title: "Т", branch: "sh-950-t", worktree: "/w", stage: "в работе", pid: 4242, pid_started_at: "2026-01-01T00:00:00.000Z"${extra} });`;

  it("[SH-098 AC-11, AC-12] applyWorkerReply: токены воркера накапливаются, этап и reason из ответа, pid не тронут, в том числе при is_error", () => {
    const s = happy();

    const { code, out, err } = nodeEvalAll(
      s.work,
      `${seed()}
       f.applyWorkerReply("SH-950", { stage: "ошибка", reason: "is_error", tokens: { input: 4, output: 2, reasoning: 1 }, sessionReady: false });
       console.log(JSON.stringify(m.readState().tasks["SH-950"]));`,
    );

    expect(code, err).toBe(0);
    const task = JSON.parse(out);
    expect(task.tokens.worker).toMatchObject({ input: 4, output: 2, reasoning: 1 });
    expect(task).toMatchObject({
      stage: "ошибка",
      reason: "is_error",
      pid: 4242,
      pid_started_at: "2026-01-01T00:00:00.000Z",
    });
    expect(readFileSync(join(s.stateDir, "SH-950/log.txt"), "utf8")).toMatch(/этап: в работе → ошибка; is_error/);
  });

  it("[SH-098 AC-13] sessionReady true ставит session_ready, false не сбрасывает true", () => {
    const s = happy();

    const { code, out, err } = nodeEvalAll(
      s.work,
      `${seed()}
       const reply = { stage: "готово", reason: "", tokens: { input: 0, output: 0, reasoning: 0 } };
       const seen = [m.readState().tasks["SH-950"].session_ready];
       f.applyWorkerReply("SH-950", { ...reply, sessionReady: false });
       seen.push(m.readState().tasks["SH-950"].session_ready);
       f.applyWorkerReply("SH-950", { ...reply, sessionReady: true });
       seen.push(m.readState().tasks["SH-950"].session_ready);
       f.applyWorkerReply("SH-950", { ...reply, sessionReady: false });
       seen.push(m.readState().tasks["SH-950"].session_ready);
       console.log(JSON.stringify(seen));`,
    );

    expect(code, err).toBe(0);
    expect(JSON.parse(out)).toEqual([false, false, true, true]);
  });

  it("[SH-098 AC-14] saveReply: 001-worker.json, 002-worker.json, 003-worker.json, невалидный stdout как есть", () => {
    const s = happy();

    const { code, err } = nodeEvalAll(
      s.work,
      `f.saveReply("SH-950", "worker", '{"result":"один"}');
       f.saveReply("SH-950", "worker", "это не json {");
       f.saveReply("SH-950", "worker", "");`,
    );

    expect(code, err).toBe(0);
    const dir = join(s.stateDir, "SH-950");
    expect(readFileSync(join(dir, "001-worker.json"), "utf8")).toBe('{"result":"один"}');
    expect(readFileSync(join(dir, "002-worker.json"), "utf8")).toBe("это не json {");
    expect(readFileSync(join(dir, "003-worker.json"), "utf8")).toBe("");
    expect(existsSync(join(dir, "004-worker.json"))).toBe(false);
  });

  it("[SH-098 AC-14] при файлах 001-… и 003-… следующий — 004-worker.json, роль verifier даёт свой суффикс", () => {
    const s = happy();
    mkdirSync(join(s.stateDir, "SH-950"), { recursive: true });
    writeFileSync(join(s.stateDir, "SH-950/001-worker.json"), "{}");
    writeFileSync(join(s.stateDir, "SH-950/003-verifier.json"), "{}");

    const { code, err } = nodeEvalAll(
      s.work,
      `f.saveReply("SH-950", "worker", "новый");
       f.saveReply("SH-950", "verifier", "ещё");`,
    );

    expect(code, err).toBe(0);
    expect(readFileSync(join(s.stateDir, "SH-950/004-worker.json"), "utf8")).toBe("новый");
    expect(readFileSync(join(s.stateDir, "SH-950/005-verifier.json"), "utf8")).toBe("ещё");
  });
});

describe("factory: не больше двух живых фоновых процессов", () => {
  const withPids = (id: string, pid: number, startedAt: string) =>
    `m.createTask(${JSON.stringify(id)}, { title: "Живая", branch: "sh-x", worktree: "/x", stage: "в работе", pid: ${pid}, pid_started_at: ${JSON.stringify(startedAt)} });`;

  it("[SH-098 AC-16] isAlive: живой pid с совпадающим временем старта — да; чужое время, мёртвый pid и пустой pid — нет", async () => {
    const { isAlive } = await factoryModule();
    const live = await liveProcess();

    expect(isAlive({ pid: live.pid, pid_started_at: live.startedAt })).toBe(true);
    expect(isAlive({ pid: live.pid, pid_started_at: "2001-01-01T00:00:00.000Z" })).toBe(false);
    expect(isAlive({ pid: 4_000_000, pid_started_at: live.startedAt })).toBe(false);
    expect(isAlive({ pid: null, pid_started_at: "" })).toBe(false);
    expect(isAlive({ pid: live.pid, pid_started_at: "" })).toBe(false);
  });

  it("[SH-098 AC-16] две задачи с живым pid: отказ, код 1, их ID, ничего не создано", async () => {
    const s = happy();
    const a = await liveProcess();
    const b = await liveProcess();
    const seeded = nodeEvalAll(
      s.work,
      `${withPids("SH-902", a.pid, a.startedAt)}${withPids("SH-903", b.pid, b.startedAt)}`,
    );
    expect(seeded.code, seeded.err).toBe(0);
    const before = snapshot(s);

    for (const args of [["run", "SH-901"], ["run"]]) {
      const { code, out } = runFactory(s, s.work, args, { settle: false });

      expect(code).toBe(1);
      expect(out).toContain("SH-902");
      expect(out).toContain("SH-903");
      expect(snapshot(s)).toEqual(before);
      expect(codexCalls(s)).toHaveLength(0);
    }
  });

  it("[SH-098 AC-16] живой, мёртвый pid и pid с другим временем старта: живой один, запуск проходит", async () => {
    const s = happy();
    const a = await liveProcess();
    const b = await liveProcess();
    const seeded = nodeEvalAll(
      s.work,
      `${withPids("SH-902", a.pid, a.startedAt)}${withPids("SH-903", 4000000, a.startedAt)}${withPids("SH-904", b.pid, "2001-01-01T00:00:00.000Z")}`,
    );
    expect(seeded.code, seeded.err).toBe(0);

    const { code } = runFactory(s, s.work, ["run", "SH-901"], { settle: false });

    expect(code).toBe(0);
    expect(waitUntil(() => readTasks(s)["SH-901"]?.pid === null && readTasks(s)["SH-901"]?.stage === "стоп")).toBe(
      true,
    );
    expect(branchesOf(s.work)).toContain(BRANCH_901);
  }, 20_000);
});

describe("local-env: общий список переменных", () => {
  it("[SH-098 AC-20] local-env.mjs экспортирует ALLOWED и readLocalEnv; читает только переменные из списка", async () => {
    const { ALLOWED, readLocalEnv } = await import("../../scripts/lib/local-env.mjs");
    const dir = join(workDir, "local-env-case");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, ".env"),
      '# локально\nPOSTGRES_PORT="5434" # порт\nexport DATABASE_URL=postgres://u:p@h:5434/db # dev\nTEST_DATABASE_URL=postgres://u:p@h:5434/db_test\nNODE_ENV=development\nS3_SECRET_ACCESS_KEY=секрет\n',
    );

    expect(ALLOWED).toEqual(["POSTGRES_PORT", "DATABASE_URL", "TEST_DATABASE_URL"]);
    expect(readLocalEnv(dir)).toEqual({
      POSTGRES_PORT: "5434",
      DATABASE_URL: "postgres://u:p@h:5434/db",
      TEST_DATABASE_URL: "postgres://u:p@h:5434/db_test",
    });
    expect(readLocalEnv(join(workDir, "нет-такой-папки"))).toEqual({});
  });

  it("[SH-098 AC-20] хук session-env.mjs импортирует local-env.mjs внутри try и не объявляет свой список", () => {
    const hook = readFileSync(join(repoRoot, "scripts/hooks/session-env.mjs"), "utf8");

    expect(hook).toContain("lib/local-env.mjs");
    expect(hook).not.toMatch(/\bALLOWED\s*=/);
    expect(hook).not.toContain("POSTGRES_PORT");
    const tryIndex = hook.indexOf("try {", hook.indexOf("mainRoot"));
    expect(hook.indexOf("lib/local-env.mjs")).toBeGreaterThan(tryIndex);
  });
});

// SH-098: инструкция воркера и права фабрики не расходятся. Живые пробы claude 2.1.325 (заметки SH-098):
// `$'…'`, `$?`, `$(…)` и `grep` отклоняются, одинарные кавычки с переводом строки, `2>&1` и конвейер в `tail` проходят.
describe("factory: инструкция sh-worker.md и права воркера", () => {
  const workerDoc = readFileSync(join(repoRoot, ".claude/agents/sh-worker.md"), "utf8");

  it("[SH-098 AC-8] sh-worker.md: команды из текста подходят к разрешённым правилам и не подходят к запретам", async () => {
    const { matchesRule, WORKER_ALLOWED, WORKER_DISALLOWED } = await factoryTools();
    const spans = [...workerDoc.matchAll(/`([^`\n]+)`/g)].map((match) => match[1] ?? "");
    const commands = spans
      .filter((span) => /^(pnpm (?!factory)|node scripts\/|git (?!push)|backlog task )/.test(span))
      .map((span) => span.replace(/ [<'|].*$/, ""));
    expect(commands.length).toBeGreaterThan(8);
    for (const command of commands) {
      expect(
        WORKER_ALLOWED.some((rule) => matchesRule(rule, command)),
        `${command}: нет в разрешённых`,
      ).toBe(true);
      expect(
        WORKER_DISALLOWED.some((rule) => matchesRule(rule, command)),
        `${command}: подходит к запрету`,
      ).toBe(false);
    }
  });

  it("[SH-098 AC-8] формы с многострочным текстом из проб подходят к разрешённым правилам", async () => {
    const { matchesRule, WORKER_ALLOWED, WORKER_DISALLOWED } = await factoryTools();
    const forms = [
      "backlog task edit SH-1 --plan '1. шаг\n2. шаг'",
      "backlog task edit SH-1 --notes 'Оценка: 2 ч'",
      "backlog task edit SH-1 --append-notes 'Решение: x'",
      "backlog task edit SH-1 --check-ac 1 --check-ac 2",
      "backlog task edit SH-1 --check-dod 1",
      "backlog task edit SH-1 -s 'In Progress' -a @claude",
      "backlog task edit SH-1 --final-summary 'a\nb'",
      "git commit -m 'feat(x): SH-1 a\n\nCo-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>'",
      "git commit -m 'feat(x): SH-1 a' -m 'Co-Authored-By: Claude Sonnet 5.5 <noreply@anthropic.com>'",
    ];
    for (const form of forms) {
      expect(
        WORKER_ALLOWED.some((rule) => matchesRule(rule, form)),
        `${form}: нет в разрешённых`,
      ).toBe(true);
      expect(WORKER_DISALLOWED.some((rule) => matchesRule(rule, form))).toBe(false);
    }
  });

  it("[SH-098 AC-7] права воркера не ослаблены: grep и rg запрещены, cat не разрешён, .env закрыт", async () => {
    const { matchesRule, WORKER_ALLOWED, WORKER_DISALLOWED } = await factoryTools();
    for (const command of [
      "grep -n x f",
      "rg x",
      "egrep x f",
      "git push origin x",
      "gh pr list",
      "curl x",
      "pnpm dlx x",
    ])
      expect(
        WORKER_DISALLOWED.some((rule) => matchesRule(rule, command)),
        command,
      ).toBe(true);
    expect(WORKER_ALLOWED.some((rule) => matchesRule(rule, "cat f"))).toBe(false);
    expect(WORKER_ALLOWED.some((rule) => matchesRule(rule, "echo x"))).toBe(false);
    expect(WORKER_DISALLOWED.some((rule) => matchesRule(rule, "cat .env"))).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// SH-094: остановки, ответ владельца и сводка. AC-12 ручной, AC-14 проверяется в ревью.

const OSA_HEAD = [
  "-e",
  "on run argv",
  "-e",
  'display notification (item 1 of argv) with title "Фабрика"',
  "-e",
  "end run",
];
const DEAD_PID = 4_000_000;

// Вызовы подставного osascript с начала последнего runFactory: список аргументов каждого вызова.
const osaCalls = (s: Scenario): string[][] =>
  readFileSync(`${s.log}.osa`, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));

// Папка с подставными pnpm, gh и codex и с обычными git, ps, sh, env и node, но без osascript.
function binWithoutOsascript(): string {
  const dir = join(workDir, "bin-no-osa");
  if (existsSync(dir)) return dir;
  mkdirSync(dir);
  for (const name of ["pnpm", "gh", "codex"]) symlinkSync(join(fakeBin, name), join(dir, name));
  for (const name of ["git", "ps", "sh", "env", "sleep"]) {
    const found = spawnSync("sh", ["-c", `command -v ${name}`], { encoding: "utf8" }).stdout.trim();
    if (found) symlinkSync(found, join(dir, name));
  }
  symlinkSync(process.execPath, join(dir, "node"));
  return dir;
}

// Подготовленная задача SH-901 на нужном этапе с записанной сессией. extra — дополнительные поля записи.
function onStage(s: Scenario, stage: string, extra = "") {
  return prepared(
    s,
    "SH-901",
    TITLE_FABRIKA,
    BRANCH_901,
    `, stage: ${JSON.stringify(stage)}, session_id: "sess-1", codex_session_id: "sess-1", session_ready: true${extra}`,
  );
}

// Запись без worktree: для сводки. fields — объект полей.
function putRecord(s: Scenario, id: string, fields: Record<string, unknown>) {
  const result = nodeEval(
    s.work,
    `m.createTask(${JSON.stringify(id)}, { title: "Запись", branch: "sh-x", worktree: "/x", ...${JSON.stringify(fields)} });`,
  );
  if (result.code !== 0) throw new Error(result.err);
}

// JSON-ответ воркера в папке задачи. Номер файла — number.
function putReply(s: Scenario, id: string, number: number, result: string) {
  mkdirSync(join(s.stateDir, id), { recursive: true });
  writeFileSync(
    join(s.stateDir, id, `${String(number).padStart(3, "0")}-worker.json`),
    JSON.stringify({ type: "result", subtype: "success", is_error: false, result }),
  );
}

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const STOP_TEXT = [
  "СТОП SH-901: нужно решение",
  "Вопрос владельцу: Что выбрать и почему?",
  "- А (рекомендую): первый вариант",
  "- Б: второй вариант",
  "Сделано: ничего не менял",
  "Продолжить: вызвать sh-worker.",
].join("\n");

const REMARKS_TEXT = [
  "ЗАМЕЧАНИЯ SH-901",
  "1. Дублирование в a.ts — предлагаю: поправить здесь",
  "2. Хрупкий тест в b.ts — предлагаю: оставить",
  "Вопрос владельцу: какие поправить сейчас? Остальные пойдут в отчёт.",
].join("\n");

const lineOf = (out: string, start: string) => out.split("\n").find((line) => line.startsWith(start));

describe("factory: уведомления", () => {
  it("[SH-094 AC-1] переход на «стоп»: osascript с заголовком «Фабрика» и текстом отдельным аргументом", () => {
    const s = happy();
    prepared(s);

    const { code } = runFactory(s, s.work, ["run", "SH-901", "--foreground"]);

    expect(code).toBe(0);
    expect(osaCalls(s)).toEqual([[...OSA_HEAD, "SH-901 · стоп · СТОП SH-901: заглушка"]]);
  }, 20_000);

  it("[SH-094 AC-1] переход на «ошибка»: уведомление с причиной; переход на «в работе» уведомления не даёт", () => {
    const s = happy();
    prepared(s);

    runFactory(s, s.work, ["run", "SH-901", "--foreground"], { env: { FAKE_CODEX_RAW: "не json" } });

    const calls = osaCalls(s);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.slice(0, OSA_HEAD.length)).toEqual(OSA_HEAD);
    expect(calls[0]?.[OSA_HEAD.length]).toBe("SH-901 · ошибка · невалидный JSON");
  }, 20_000);

  it("[SH-094 AC-1] текст длиннее 100 символов отрезается до 100 без многоточия", () => {
    const s = happy();
    prepared(s);
    const result = `СТОП SH-901: ${"я".repeat(200)}`;

    runFactory(s, s.work, ["run", "SH-901", "--foreground"], { env: { FAKE_CODEX_RESULT: result } });

    const text = osaCalls(s)[0]?.[OSA_HEAD.length] ?? "";
    expect(Array.from(text)).toHaveLength(100);
    expect(text).toBe(`SH-901 · стоп · ${result}`.slice(0, 100));
    expect(text.endsWith("…")).toBe(false);
  }, 20_000);

  it("[SH-094 AC-2] кавычки, обратная косая черта и апостроф в первой строке доходят до osascript без изменений", () => {
    const s = happy();
    prepared(s);
    const first = `СТОП SH-901: он сказал "да" \\ и 'нет'`;

    const { code } = runFactory(s, s.work, ["run", "SH-901", "--foreground"], {
      env: { FAKE_CODEX_RESULT: `${first}\nвторая строка` },
    });

    expect(code).toBe(0);
    expect(osaCalls(s)).toEqual([[...OSA_HEAD, `SH-901 · стоп · ${first}`]]);
    expect(readTasks(s)["SH-901"]?.stage).toBe("стоп");
  }, 20_000);

  it.each([
    ["нет osascript в PATH", () => ({ PATH: binWithoutOsascript() })],
    ["osascript завершился с ошибкой", () => ({ FAKE_OSASCRIPT_FAIL: "1" })],
  ])(
    "[SH-094 AC-3] %s: текст в журнале задачи, этап сохранён, код 0",
    (_name, makeEnv) => {
      const s = happy();
      prepared(s);

      const { code } = runFactory(s, s.work, ["run", "SH-901", "--foreground"], { env: makeEnv() });

      expect(code).toBe(0);
      expect(readTasks(s)["SH-901"]?.stage).toBe("стоп");
      expect(logOf(s, "SH-901")).toContain("SH-901 · стоп · СТОП SH-901: заглушка");
    },
    20_000,
  );
});

describe("factory: answer", () => {
  const ANSWER = `Да, "кавычки", $HOME и $(date) и \`x\`\nвторая 'строка' \\ конец`;

  it("[SH-094 AC-4] answer на «стоп»: codex получает session_id, промпт с текстом без изменений, cwd — worktree", async () => {
    const s = happy();
    const { worktree } = onStage(s, "стоп");

    const { code } = runFactory(s, s.work, ["answer", "SH-901", ANSWER]);

    expect(code).toBe(0);
    const calls = codexCalls(s);
    expect(calls).toHaveLength(1);
    const args = calls[0]!.args;
    expect(args).toContain("exec");
    expect(calls[0]!.args.at(-2)).toBe("sess-1");
    expect(calls[0]!.args).toContain('sandbox_mode="workspace-write"');
    expect(args.some((arg) => arg.includes(`Продолжение SH-901. Ответ владельца: ${ANSWER}`))).toBe(true);
    expect(args.some((arg) => arg.includes("sh-worker"))).toBe(true);
    expect(calls[0]?.cwd).toBe(worktree);
  }, 20_000);

  it("[SH-108 AC-1] answer переносит вопрос и ответ в новую сессию Codex", () => {
    const s = happy();
    const { worktree } = prepared(
      s,
      "SH-901",
      TITLE_FABRIKA,
      BRANCH_901,
      ', stage: "стоп", session_id: "legacy", session_ready: true',
    );
    putReply(s, "SH-901", 1, "СТОП SH-901: Как считать перенос?");
    runFactory(s, s.work, ["answer", "SH-901", "По дате урока", "--foreground"]);
    const call = codexCalls(s)[0];
    expect(call?.cwd).toBe(worktree);
    expect(call?.args).not.toContain("resume");
    expect(call?.args.at(-1)).toContain("Как считать перенос?");
    expect(call?.args.at(-1)).toContain("По дате урока");
  });

  it("[SH-094 AC-5] answer без --foreground: «в работе» с новым pid и временем старта, текст ответа в журнале", async () => {
    const s = happy();
    onStage(s, "стоп");

    const { code } = runFactory(s, s.work, ["answer", "SH-901", ANSWER], { env: SLOW, settle: false });

    try {
      expect(code).toBe(0);
      const task = readTasks(s)["SH-901"];
      expect(task?.stage).toBe("в работе");
      expect(task?.pid).toEqual(expect.any(Number));
      const { processStartedAt } = await factoryModule();
      expect(task?.pid_started_at).toBe(processStartedAt(task?.pid as number));
      expect(logOf(s, "SH-901")).toContain(ANSWER);
    } finally {
      expect(settle(s)).toBe(true);
    }
    expect(readTasks(s)["SH-901"]).toMatchObject({ stage: "стоп", pid: null });
  }, 20_000);

  it("[SH-094 AC-5] answer --foreground: после ответа codex этап по SH-098, токены воркера накоплены", () => {
    const s = happy();
    onStage(s, "стоп");

    const { code } = runFactory(s, s.work, ["answer", "SH-901", "ответ", "--foreground"], {
      env: { FAKE_CODEX_INPUT: "4", FAKE_CODEX_OUTPUT: "2", FAKE_CODEX_RESULT: "ГОТОВО SH-901" },
    });

    expect(code).toBe(0);
    const task = readTasks(s)["SH-901"];
    expect(task).toMatchObject({ stage: "готово", pid: null, pid_started_at: "" });
    expect((task?.tokens as { worker?: unknown } | undefined)?.worker).toMatchObject({ input: 4, output: 2 });
  }, 20_000);

  it.each(["подготовлена", "готово", "ошибка"])(
    "[SH-094 AC-6] answer на этапе «%s»: причина, код 1, codex не вызван",
    (stage) => {
      const s = happy();
      onStage(s, stage);
      const before = snapshot(s);

      const { code, out } = runFactory(s, s.work, ["answer", "SH-901", "ответ"]);

      expect(code).toBe(1);
      expect(out).toContain(`этапе «${stage}»`);
      expect(codexCalls(s)).toHaveLength(0);
      expect(snapshot(s)).toEqual(before);
    },
  );

  it("[SH-094 AC-6] answer без записи в state.json: причина, код 1, codex не вызван", () => {
    const s = happy();

    const { code, out } = runFactory(s, s.work, ["answer", "SH-901", "ответ"]);

    expect(code).toBe(1);
    expect(out).toContain("нет записи");
    expect(codexCalls(s)).toHaveLength(0);
  });

  it("[SH-094 AC-6] answer при двух живых процессах: ID живых задач, код 1, codex не вызван, этап «стоп»", async () => {
    const s = happy();
    onStage(s, "стоп");
    const a = await liveProcess();
    const b = await liveProcess();
    putRecord(s, "SH-902", { stage: "в работе", pid: a.pid, pid_started_at: a.startedAt });
    putRecord(s, "SH-903", { stage: "в работе", pid: b.pid, pid_started_at: b.startedAt });

    const { code, out } = runFactory(s, s.work, ["answer", "SH-901", "ответ"], { settle: false });

    expect(code).toBe(1);
    expect(out).toContain("SH-902");
    expect(out).toContain("SH-903");
    expect(codexCalls(s)).toHaveLength(0);
    expect(readTasks(s)["SH-901"]?.stage).toBe("стоп");
  }, 20_000);

  it("[SH-094 AC-13] answer на «стоп» с блоком ЗАМЕЧАНИЯ передаёт ответ так же, как на СТОП", () => {
    const s = happy();
    onStage(s, "стоп", ', reason: "ЗАМЕЧАНИЯ SH-901"');
    putReply(s, "SH-901", 1, REMARKS_TEXT);

    const { code } = runFactory(s, s.work, ["answer", "SH-901", "поправь 1"]);

    expect(code).toBe(0);
    const args = codexCalls(s)[0]!.args;
    expect(args.some((arg) => arg.includes("Продолжение SH-901. Ответ владельца: поправь 1"))).toBe(true);
    expect(codexCalls(s)[0]!.args.at(-2)).toBe("sess-1");
  }, 20_000);
});

describe("factory: continue", () => {
  it("[SH-094 AC-7] continue на «ошибка» с session_ready true: session_id прежний и текст «Продолжение SH-901.»", async () => {
    const s = happy();
    const { worktree } = onStage(s, "ошибка");

    const { code } = runFactory(s, s.work, ["continue", "SH-901"]);

    expect(code).toBe(0);
    const calls = codexCalls(s);
    expect(calls).toHaveLength(1);
    const args = calls[0]!.args;
    expect(args).toContain("exec");
    expect(calls[0]!.args.at(-2)).toBe("sess-1");
    expect(args.some((arg) => arg.includes("Продолжение SH-901."))).toBe(true);
    expect(args.some((arg) => arg.includes("sh-worker"))).toBe(true);
    expect(calls[0]?.cwd).toBe(worktree);
  }, 20_000);

  it("[SH-094 AC-7] continue на «ошибка» с session_ready false: новый старт в том же worktree без check-spec", async () => {
    const s = happy();
    const { worktree } = prepared(
      s,
      "SH-901",
      TITLE_FABRIKA,
      BRANCH_901,
      ', stage: "ошибка", session_id: "old-sess", session_ready: false',
    );

    const { code, calls: shell } = runFactory(s, s.work, ["continue", "SH-901"]);

    expect(code).toBe(0);
    const calls = codexCalls(s);
    expect(calls).toHaveLength(1);
    const sessionId = readTasks(s)["SH-901"]?.session_id;
    expect(sessionId).toMatch(UUID);
    expect(sessionId).not.toBe("old-sess");
    const args = calls[0]!.args;
    expect(calls[0]!.args).not.toContain("resume");
    expect(args.some((arg) => arg.includes(`Новый старт SH-901. Ветка: ${BRANCH_901}.`))).toBe(true);
    expect(args.some((arg) => arg.includes("sh-worker"))).toBe(true);
    expect(calls[0]?.cwd).toBe(worktree);
    expect(shell).not.toContain("pnpm");
    expect(logOf(s, "SH-901")).not.toContain("check-spec");
  }, 20_000);

  it.each(["стоп", "подготовлена", "готово"])("[SH-094 AC-7] continue на этапе «%s»: причина, код 1", (stage) => {
    const s = happy();
    onStage(s, stage);
    const before = snapshot(s);

    const { code, out } = runFactory(s, s.work, ["continue", "SH-901"]);

    expect(code).toBe(1);
    expect(out).toContain(`этапе «${stage}»`);
    expect(codexCalls(s)).toHaveLength(0);
    expect(snapshot(s)).toEqual(before);
  });

  it("[SH-094 AC-7] continue на «в работе» с живым процессом: причина, код 1; без записи: код 1", async () => {
    const s = happy();
    const live = await liveProcess();
    onStage(s, "в работе", `, pid: ${live.pid}, pid_started_at: ${JSON.stringify(live.startedAt)}`);

    const running = runFactory(s, s.work, ["continue", "SH-901"], { settle: false });

    expect(running.code).toBe(1);
    expect(running.out).toContain("этапе «в работе»");
    expect(codexCalls(s)).toHaveLength(0);

    const empty = happy();
    const missing = runFactory(empty, empty.work, ["continue", "SH-901"]);
    expect(missing.code).toBe(1);
    expect(missing.out).toContain("нет записи");
    expect(codexCalls(empty)).toHaveLength(0);
  }, 20_000);

  it("[SH-094 AC-7] continue при двух живых процессах: код 1, codex не вызван", async () => {
    const s = happy();
    onStage(s, "ошибка");
    const a = await liveProcess();
    const b = await liveProcess();
    putRecord(s, "SH-902", { stage: "в работе", pid: a.pid, pid_started_at: a.startedAt });
    putRecord(s, "SH-903", { stage: "в работе", pid: b.pid, pid_started_at: b.startedAt });

    const { code, out } = runFactory(s, s.work, ["continue", "SH-901"], { settle: false });

    expect(code).toBe(1);
    expect(out).toContain("SH-902");
    expect(codexCalls(s)).toHaveLength(0);
    expect(readTasks(s)["SH-901"]?.stage).toBe("ошибка");
  }, 20_000);
});

describe("factory: drop", () => {
  const sha = (s: Scenario) => git(s.work, "rev-parse", BRANCH_901);

  it("[SH-094 AC-8] drop, ответ y: запись снята, чистый worktree и локальная ветка удалены, SHA напечатан, журнал остался", () => {
    const s = happy();
    const { worktree } = onStage(s, "ошибка");
    const head = sha(s);

    const { code, out } = runFactory(s, s.work, ["drop", "SH-901"], { input: "y\n" });

    expect(code).toBe(0);
    expect(readTasks(s)["SH-901"]).toBeUndefined();
    expect(existsSync(worktree)).toBe(false);
    expect(branchesOf(s.work)).not.toContain(BRANCH_901);
    expect(out).toContain(head);
    expect(existsSync(join(s.stateDir, "SH-901/log.txt"))).toBe(true);
  }, 20_000);

  it("[SH-094 AC-8] drop, ответ n: ничего не меняется", () => {
    const s = happy();
    onStage(s, "ошибка");
    const before = snapshot(s);

    const { code } = runFactory(s, s.work, ["drop", "SH-901"], { input: "n\n" });

    expect(code).toBe(0);
    expect(snapshot(s)).toEqual(before);
  }, 20_000);

  it("[SH-094 AC-8] drop, грязный worktree: запись снята, worktree и ветка остаются и названы", () => {
    const s = happy();
    const { worktree } = onStage(s, "ошибка");
    writeFileSync(join(worktree, "new.txt"), "не закоммичено\n");

    const { code, out } = runFactory(s, s.work, ["drop", "SH-901"], { input: "y\n" });

    expect(code).toBe(0);
    expect(readTasks(s)["SH-901"]).toBeUndefined();
    expect(existsSync(worktree)).toBe(true);
    expect(branchesOf(s.work)).toContain(BRANCH_901);
    expect(out).toContain(worktree);
    expect(out).toContain(BRANCH_901);
  }, 20_000);

  it("[SH-094 AC-8] drop, ветка есть на origin: worktree удалён, ветка остаётся и названа", () => {
    const s = happy();
    const { worktree } = onStage(s, "ошибка");
    git(s.work, "push", "-q", "origin", BRANCH_901);

    const { code, out } = runFactory(s, s.work, ["drop", "SH-901"], { input: "y\n" });

    expect(code).toBe(0);
    expect(readTasks(s)["SH-901"]).toBeUndefined();
    expect(existsSync(worktree)).toBe(false);
    expect(branchesOf(s.work)).toContain(BRANCH_901);
    expect(out).toContain(BRANCH_901);
  }, 20_000);

  it("[SH-094 AC-8] drop при живом процессе задачи: код 1 без вопроса, ничего не меняется", async () => {
    const s = happy();
    const live = await liveProcess();
    onStage(s, "в работе", `, pid: ${live.pid}, pid_started_at: ${JSON.stringify(live.startedAt)}`);
    const before = snapshot(s);

    const { code, out } = runFactory(s, s.work, ["drop", "SH-901"], { input: "y\n", settle: false });

    expect(code).toBe(1);
    expect(out).not.toContain("[y/n]");
    expect(snapshot(s)).toEqual(before);
  }, 20_000);

  it("[SH-108 AC-10] drop сохраняет задачу с живым дочерним воркером", async () => {
    const s = happy();
    const live = await liveProcess();
    const { worktree, branch } = onStage(
      s,
      "в работе",
      `, agent_process: { pid: ${live.pid}, pid_started_at: ${JSON.stringify(live.startedAt)} }`,
    );
    const result = runFactory(s, s.work, ["drop", "SH-901"], { input: "y\n", settle: false });
    expect(result.code).toBe(1);
    expect(result.out).toContain(String(live.pid));
    expect(result.out).not.toContain("[y/n]");
    expect(readTasks(s)["SH-901"]?.stage).toBe("ошибка");
    expect(existsSync(worktree)).toBe(true);
    expect(branchesOf(s.work)).toContain(branch);
  });

  it("[SH-094 AC-8] drop без записи: причина, код 1", () => {
    const s = happy();

    const { code, out } = runFactory(s, s.work, ["drop", "SH-901"], { input: "y\n" });

    expect(code).toBe(1);
    expect(out).toContain("нет записи");
  });
});

describe("factory: сводка", () => {
  const seedSummary = () => {
    const s = happy();
    putRecord(s, "SH-901", { stage: "стоп", stage_changed_at: minutesAgo(59), cost_usd: 0.4 });
    putRecord(s, "SH-902", { stage: "подготовлена", stage_changed_at: minutesAgo(200) });
    putRecord(s, "SH-903", {
      stage: "ошибка",
      reason: "таймаут 180 мин, Codex остановлен",
      stage_changed_at: minutesAgo(119),
      cost_usd: 1.5,
    });
    putRecord(s, "SH-904", { stage: "стоп", stage_changed_at: minutesAgo(130) });
    putReply(s, "SH-901", 1, "СТОП SH-901: старый\nВопрос владельцу: Старый вопрос?\n- А: старый");
    putReply(s, "SH-901", 2, STOP_TEXT);
    return s;
  };

  it("[SH-094 AC-9] строка задачи: ID, этап, время (59 мин, 1 ч при 119 мин), стоимость с двумя знаками", () => {
    const s = seedSummary();

    const { code, out } = runFactory(s, s.work, []);

    expect(code).toBe(0);
    const lines = out.split("\n");
    expect(lines).toContain("SH-901  стоп  59 мин  $0.40");
    expect(lines).toContain("SH-903  ошибка  1 ч  $1.50");
    expect(lines).toContain("SH-904  стоп  2 ч  $0.00");
    expect(lines).toContain("SH-902  подготовлена  3 ч  $0.00");
  });

  it("[SH-094 AC-9] сначала задачи, которые ждут владельца, внутри групп от старых к новым; в конце «Ждут тебя: N»", () => {
    const s = seedSummary();

    const { out } = runFactory(s, s.work, []);

    const order = ["SH-904  ", "SH-903  ", "SH-901  ", "SH-902  "].map((start) =>
      out.split("\n").findIndex((line) => line.startsWith(start)),
    );
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const lines = out.trimEnd().split("\n");
    expect(lines[lines.length - 1]).toBe("Ждут тебя: 3");
  });

  it("[SH-094 AC-9] «стоп»: вопрос и варианты из последнего по номеру ответа; для «ошибка» — reason и путь журнала", () => {
    const s = seedSummary();

    const { out } = runFactory(s, s.work, []);

    const lines = out.split("\n").map((line) => line.trim());
    expect(lines).toContain("Вопрос владельцу: Что выбрать и почему?");
    expect(lines).toContain("- А (рекомендую): первый вариант");
    expect(lines).toContain("- Б: второй вариант");
    expect(out).not.toContain("Старый вопрос");
    expect(out).not.toContain("Сделано");
    expect(out).toContain("таймаут 180 мин, Codex остановлен");
    expect(out).toContain(join(s.stateDir, "SH-903/log.txt"));
  });

  it("[SH-094 AC-9] отказы: не больше трёх, каждый до 40 символов, при большем числе « …» в конце", () => {
    const s = happy();
    const command = "curl https://example.com/очень/длинный/путь/который/не/влезает";
    putRecord(s, "SH-901", {
      stage: "ошибка",
      reason: "отказы",
      denials: [
        { tool_name: "Bash", tool_input: { command } },
        { tool_name: "Read", tool_input: { file_path: "/etc/passwd" } },
        { tool_name: "Grep", tool_input: { path: "/x/y" } },
        { tool_name: "Write", tool_input: { file_path: "/z" } },
      ],
    });

    const { out } = runFactory(s, s.work, []);

    expect(lineOf(out.replace(/^ +/gm, ""), "Отказы:")).toBe(
      `Отказы: ${command.slice(0, 40)}; Read /etc/passwd; Grep /x/y …`,
    );
  });

  it("[SH-094 AC-9] отказы: три отказа печатаются без « …»", () => {
    const s = happy();
    putRecord(s, "SH-901", {
      stage: "ошибка",
      denials: [
        { tool_name: "Bash", tool_input: { command: "curl x" } },
        { tool_name: "Read", tool_input: { file_path: "/a" } },
        { tool_name: "Write", tool_input: { file_path: "/b" } },
      ],
    });

    const { out } = runFactory(s, s.work, []);

    expect(lineOf(out.replace(/^ +/gm, ""), "Отказы:")).toBe("Отказы: curl x; Read /a; Write /b");
  });

  it("[SH-094 AC-9] другой ждущий этап: строка с reason", () => {
    const s = happy();
    putRecord(s, "SH-901", { stage: "нужен владелец", reason: "проверки не прошли дважды" });

    const { out } = runFactory(s, s.work, []);

    expect(out).toContain("проверки не прошли дважды");
    expect(out).toContain("Ждут тебя: 1");
  });

  it("[SH-094 AC-10] 12 задач на «стоп»: не больше 30 строк, задачи целиком, «…ещё K задач», N считает все", () => {
    const s = happy();
    for (let i = 1; i <= 12; i += 1) {
      const id = `SH-9${String(i).padStart(2, "0")}`;
      putRecord(s, id, { stage: "стоп", stage_changed_at: minutesAgo(200 - i) });
      putReply(s, id, 1, STOP_TEXT.replaceAll("SH-901", id));
    }

    const { out } = runFactory(s, s.work, []);

    const lines = out.trimEnd().split("\n");
    expect(lines).toHaveLength(30);
    expect(lines).toContain("…ещё 5 задач");
    expect(lines[lines.length - 1]).toBe("Ждут тебя: 12");
    for (let i = 1; i <= 7; i += 1) {
      const id = `SH-9${String(i).padStart(2, "0")}`;
      const at = lines.findIndex((line) => line.startsWith(`${id}  стоп`));
      expect(at, id).toBeGreaterThanOrEqual(0);
      expect(lines.slice(at + 1, at + 4).map((line) => line.trim())).toEqual([
        "Вопрос владельцу: Что выбрать и почему?",
        "- А (рекомендую): первый вариант",
        "- Б: второй вариант",
      ]);
    }
    expect(out).not.toContain("SH-908  ");
  });

  it("[SH-094 AC-10] пустое состояние: одна строка «Фабрика пуста»", () => {
    const s = happy();

    const { code, out } = runFactory(s, s.work, []);

    expect(code).toBe(0);
    expect(out.trimEnd().split("\n")).toEqual(["Фабрика пуста"]);
  });

  // Не по критерию: ревью SH-094. Слово «undefined» не должно считаться пустым вызовом.
  it("команда «undefined» даёт код 2 и использование, как любая неизвестная", () => {
    const s = happy();

    const { code, out } = runFactory(s, s.work, ["undefined"]);

    expect(code).toBe(2);
    expect(out).toContain("Использование:");
  });

  it("[SH-094 AC-13] «стоп» с ответом ЗАМЕЧАНИЯ: пронумерованные замечания и «Вопрос владельцу:», без вариантов", () => {
    const s = happy();
    putRecord(s, "SH-901", { stage: "стоп", reason: "ЗАМЕЧАНИЯ SH-901" });
    putReply(s, "SH-901", 1, REMARKS_TEXT);

    const { out } = runFactory(s, s.work, []);

    const lines = out.split("\n").map((line) => line.trim());
    expect(lines).toContain("1. Дублирование в a.ts — предлагаю: поправить здесь");
    expect(lines).toContain("2. Хрупкий тест в b.ts — предлагаю: оставить");
    expect(lines).toContain("Вопрос владельцу: какие поправить сейчас? Остальные пойдут в отчёт.");
  });
});

describe("factory: процесс завершился без ответа", () => {
  const DEAD_REASON = "процесс завершился без ответа";

  const seedDead = (s: Scenario, pid: number | null) =>
    onStage(s, "в работе", `, pid: ${pid}, pid_started_at: ${pid === null ? '""' : '"2001-01-01T00:00:00.000Z"'}`);

  const expectMarked = (s: Scenario) => {
    expect(logOf(s, "SH-901")).toContain(`этап: в работе → ошибка; ${DEAD_REASON}`);
    expect(osaCalls(s).map((call) => call[OSA_HEAD.length])).toContain(`SH-901 · ошибка · ${DEAD_REASON}`);
  };

  it.each([null, DEAD_PID])(
    "[SH-094 AC-11] сводка: «в работе» с pid %s не жив — «ошибка», reason, уведомление",
    (pid) => {
      const s = happy();
      seedDead(s, pid);

      const { code, out } = runFactory(s, s.work, []);

      expect(code).toBe(0);
      expect(readTasks(s)["SH-901"]).toMatchObject({ stage: "ошибка", reason: DEAD_REASON });
      expect(out).toContain("SH-901  ошибка");
      expect(out).toContain(DEAD_REASON);
      expectMarked(s);
    },
  );

  it("[SH-094 AC-11] run SH-NNN: «в работе» без живого процесса — «ошибка», уведомление, воркер не запущен", () => {
    const s = happy();
    seedDead(s, DEAD_PID);

    const { code } = runFactory(s, s.work, ["run", "SH-901"]);

    expect(code).toBe(1);
    expect(readTasks(s)["SH-901"]).toMatchObject({ stage: "ошибка", reason: DEAD_REASON });
    expect(codexCalls(s)).toHaveLength(0);
    expectMarked(s);
  });

  it("[SH-094 AC-11] answer: «в работе» без живого процесса — «ошибка», уведомление, код 1", () => {
    const s = happy();
    seedDead(s, DEAD_PID);

    const { code, out } = runFactory(s, s.work, ["answer", "SH-901", "ответ"]);

    expect(code).toBe(1);
    expect(out).toContain("этапе «ошибка»");
    expect(codexCalls(s)).toHaveLength(0);
    expectMarked(s);
  });

  it("[SH-094 AC-11] continue: «в работе» без живого процесса — «ошибка», уведомление, затем перезапуск воркера", () => {
    const s = happy();
    seedDead(s, DEAD_PID);

    const { code } = runFactory(s, s.work, ["continue", "SH-901"]);

    expect(code).toBe(0);
    expect(codexCalls(s)).toHaveLength(1);
    expectMarked(s);
  }, 20_000);
});

describe("factory: list", () => {
  const listed = (s: Scenario) => runFactory(s, s.work, ["list"]);
  const rowsOf = (out: string) => out.split("\n").filter((line) => /^SH-\d+\t/.test(line));

  it("[SH-104 AC-1] кандидат: строка SH-NNN, приоритет, название через табуляцию", () => {
    const s = makeRepo([{ id: "SH-901", title: "Первая", priority: "high" }]);

    const { code, out } = listed(s);

    expect(code).toBe(0);
    expect(out.split("\n")).toContain("SH-901\thigh\tПервая");
  });

  it("[SH-104 AC-1] без приоритета вместо него «не указан»", () => {
    const s = makeRepo([{ id: "SH-901", title: "Первая" }]);
    const file = join(s.seed, taskPath("SH-901"));
    writeFileSync(file, readFileSync(file, "utf8").replace(/^priority: .*\n/m, ""));
    git(s.seed, "add", ".");
    git(s.seed, "commit", "-q", "-m", "без приоритета");
    git(s.seed, "push", "-q", "origin", "main");

    const { out } = listed(s);

    expect(out.split("\n")).toContain("SH-901\tне указан\tПервая");
  });

  it("[SH-104 AC-2] три кандидата: строки по возрастанию номера", () => {
    const s = makeRepo([
      { id: "SH-903", title: "Третья" },
      { id: "SH-901", title: "Первая" },
      { id: "SH-902", title: "Вторая" },
    ]);

    const { out } = listed(s);

    expect(rowsOf(out).map((line) => line.split("\t")[0])).toEqual(["SH-901", "SH-902", "SH-903"]);
  });

  it("[SH-104 AC-3] задача с зависимостью не в Done стоит в блоке «Ждут зависимость:» такой же строкой", () => {
    const s = makeRepo([
      { id: "SH-901", title: "Первая" },
      { id: "SH-903", title: "Ждущая", deps: ["SH-911"], priority: "low" },
      { id: "SH-911", title: "Идущая", status: "In Progress" },
    ]);

    const { out } = listed(s);

    const lines = out.split("\n");
    const at = lines.indexOf("Ждут зависимость:");
    expect(at).toBeGreaterThan(lines.indexOf("SH-901\tmedium\tПервая"));
    expect(lines.slice(at + 1)).toContain("SH-903\tlow\tЖдущая");
    expect(lines.slice(0, at)).not.toContain("SH-903\tlow\tЖдущая");
  });

  it("[SH-104 AC-4] ничего не создано: ни ветки, ни worktree, ни записи, ни процесса; код 0", () => {
    const s = makeRepo([{ id: "SH-901", title: "Первая" }]);
    const before = snapshot(s);

    const { code } = listed(s);

    expect(code).toBe(0);
    expect(snapshot(s)).toEqual(before);
    expect(pidRecords(s)).toEqual([]);
    expect(codexCalls(s)).toHaveLength(0);
  });

  it("[SH-104 AC-9] run после выноса отбора: те же кандидаты, что у list, а run по номеру запускает воркера как раньше", () => {
    const s = makeRepo([
      { id: "SH-901", title: "Первая", priority: "high" },
      { id: "SH-902", title: "Вторая" },
      { id: "SH-903", title: "Ждущая", deps: ["SH-910"] },
    ]);

    const picked = runFactory(s, s.work, ["run"], { input: "\n" });
    const listedOut = listed(s);

    expect(picked.code).toBe(0);
    for (const id of ["SH-901", "SH-902"]) {
      expect(picked.out).toMatch(new RegExp(`^\\d+\\. ${id} `, "m"));
      expect(rowsOf(listedOut.out).some((row) => row.startsWith(`${id}\t`))).toBe(true);
    }
    expect(picked.out).not.toMatch(/^\d+\. SH-903 /m);
    expect(codexCalls(s)).toHaveLength(0);

    const started = runFactory(s, s.work, ["run", "SH-901"]);

    expect(started.code).toBe(0);
    expect(started.out).toMatch(/SH-901: (агент красных тестов запущен|воркер запущен|стоп)/);
    expect(codexCalls(s).map(({ args }) => args.at(-1)?.match(/Роль: (sh-[a-z-]+)/)?.[1])).toEqual([
      "sh-red-tests",
      "sh-worker",
    ]);
  }, 30_000);

  it("[SH-104 AC-5] кандидатов нет: первая строка «Задач в Ready нет», блок ожидающих после неё, код 0", () => {
    const s = makeRepo([
      { id: "SH-903", title: "Ждущая", deps: ["SH-911"] },
      { id: "SH-911", title: "Идущая", status: "In Progress" },
    ]);

    const { code, out } = listed(s);

    expect(code).toBe(0);
    const lines = out.split("\n").filter(Boolean);
    expect(lines[0]).toBe("Задач в Ready нет");
    expect(lines[1]).toBe("Ждут зависимость:");
    expect(lines[2]).toBe("SH-903\tmedium\tЖдущая");
  });

  it("[SH-104 AC-5] кандидатов и ожидающих нет: одна строка «Задач в Ready нет», код 0", () => {
    const s = makeRepo([{ id: "SH-909", status: "In Progress" }]);

    const { code, out } = listed(s);

    expect(code).toBe(0);
    expect(out.trim()).toBe("Задач в Ready нет");
  });

  it("[SH-104 AC-6] задача, добавленная в origin/main после клонирования, видна", () => {
    const s = makeRepo([{ id: "SH-901", title: "Первая" }]);
    writeFileSync(join(s.seed, taskPath("SH-902")), taskFile({ id: "SH-902", title: "Новая" }));
    git(s.seed, "add", ".");
    git(s.seed, "commit", "-q", "-m", "новая задача");
    git(s.seed, "push", "-q", "origin", "main");

    const { out } = listed(s);

    expect(out.split("\n")).toContain("SH-902\tmedium\tНовая");
  });

  it("[SH-104 AC-7] сбой git fetch origin: тот же вывод и код, что у run", () => {
    const s = makeRepo([{ id: "SH-901", title: "Первая" }]);
    git(s.work, "remote", "set-url", "origin", join(s.base, "нет-такого.git"));

    const run = runFactory(s, s.work, ["run"]);
    const list = listed(s);

    expect(run.code).toBe(1);
    expect(list.code).toBe(run.code);
    expect(list.out).toContain("git fetch origin не удался");
    expect(list.out).toBe(run.out);
  });

  it.each([["x"], ["--foreground"], ["SH-901"]])("[SH-104 AC-8] list %s: в stderr использование, код 2", (arg) => {
    const s = makeRepo([{ id: "SH-901", title: "Первая" }]);

    const result = spawnSync(process.execPath, [script, "list", arg], {
      cwd: s.work,
      encoding: "utf8",
      env: { ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, FAKE_LOG: s.log },
    });

    expect(result.status).toBe(2);
    expect(result.stderr).toContain("pnpm factory run [SH-NNN] [--foreground] | list");
    expect(result.stdout).toBe("");
  });
});

// ---------------------------------------------------------------------------------------------------------------
// SH-107: фабрика-оркестратор — команды ready/next/merge/status, запуск модели через `codex exec`,
// поля задачи «Права»/«Затрагивает»/«Модель» и новые поля состояния.

const argAfter = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

// Коммитит файлы в worktree задачи одной командой git.
function commitFiles(worktree: string, files: Record<string, string>, message: string) {
  for (const [path, content] of Object.entries(files)) {
    const full = join(worktree, path);
    mkdirSync(join(full, ".."), { recursive: true });
    writeFileSync(full, content);
  }
  git(worktree, "add", ".");
  git(worktree, "commit", "-q", "-m", message);
}

// Красный коммит (только тесты) и коммит реализации (только код): правильный порядок TDD.
const RED_TEST =
  'import { describe, expect, it } from "vitest";\nimport { add } from "../src/add";\n' +
  'describe("add", () => { it("[SH-901 AC-1] складывает", () => { expect(add(1, 2)).toBe(3); }); });\n';
const IMPL = "export const add = (a: number, b: number): number => a + b;\n";

function commitRedGreen(worktree: string) {
  commitFiles(worktree, { "tests/add.test.ts": RED_TEST }, "красный: тесты");
  commitFiles(worktree, { "src/add.ts": IMPL }, "реализация");
}

// Задача в работе: ветка, worktree, запись с worker_signal «закончил», коммиты TDD и пуш ветки.
function taskInWork(s: Scenario, opts: { round?: number; remarks?: number; prUrl?: string; push?: boolean } = {}) {
  const { worktree, branch } = prepared(
    s,
    "SH-901",
    TITLE_FABRIKA,
    BRANCH_901,
    `, worker_signal: "закончил", round: ${opts.round ?? 1}, remarks_count: ${opts.remarks ?? 0}, worker_session_id: "sess-1"${
      opts.prUrl ? `, pr_url: ${JSON.stringify(opts.prUrl)}` : ""
    }`,
  );
  commitRedGreen(worktree);
  const state = JSON.parse(readFileSync(stateFileOf(s), "utf8"));
  state.tasks["SH-901"].approved_head = git(worktree, "rev-parse", "HEAD");
  writeFileSync(stateFileOf(s), JSON.stringify(state));
  if (opts.push !== false) git(worktree, "push", "-q", "origin", branch);
  return { worktree, branch };
}

// Репозиторий для AC-10: задача с «Затрагивает» docs/foo.md, который меняется после перехода задачи в Ready.
function affectedRepo(): Scenario {
  counter += 1;
  const base = join(workDir, `case-${counter}`);
  const origin = join(base, "origin.git");
  const seed = join(base, "seed");
  const work = join(base, "work");
  mkdirSync(base, { recursive: true });
  git(base, "init", "--bare", "-b", "main", origin);
  git(base, "clone", "-q", origin, seed);
  git(seed, "checkout", "-q", "-b", "main");
  mkdirSync(join(seed, "backlog/tasks"), { recursive: true });
  mkdirSync(join(seed, ".claude/agents"), { recursive: true });
  for (const role of ["sh-worker", "sh-red-tests", "sh-reviewer", "sh-verifier", "sh-retro"]) {
    writeFileSync(join(seed, ".claude/agents", `${role}.md`), `Роль ${role}.`);
  }
  mkdirSync(join(seed, "docs"), { recursive: true });
  writeFileSync(join(seed, "README.md"), "readme\n");
  writeFileSync(join(seed, ".gitignore"), ".claude/worktrees/\n.claude/settings.local.json\n");
  writeFileSync(join(seed, "docs/foo.md"), "v1\n");
  writeFileSync(
    join(seed, taskPath("SH-901")),
    taskFile({ id: "SH-901", title: TITLE_FABRIKA, affects: ["docs/foo.md"] }),
  );
  git(seed, "add", ".");
  git(seed, "commit", "-q", "-m", "ready");
  git(seed, "push", "-q", "origin", "main");
  writeFileSync(join(seed, "docs/foo.md"), "v2\n");
  git(seed, "add", ".");
  git(seed, "commit", "-q", "-m", "изменили docs/foo.md");
  git(seed, "push", "-q", "origin", "main");
  git(base, "clone", "-q", origin, work);
  return { base, origin, work, seed, log: join(base, "fake.log"), stateDir: join(work, ".git/factory") };
}

const reviewerCall = (s: Scenario) =>
  codexCalls(s).find(
    (c) =>
      c.args.includes("gpt-6.2-astra") &&
      c.args.includes('model_reasoning_effort="medium"') &&
      c.role === "sh-reviewer",
  );

const settingsOf = (s: Scenario, branch: string) => {
  const path = join(s.work, ".claude/worktrees", branch, ".claude/settings.local.json");
  return existsSync(path) ? readFileSync(path, "utf8") : "";
};

describe("factory-tools: agentInvocation (SH-107)", () => {
  it("[SH-107 AC-17] возвращает codex, exec, --json, --session-id и права по readOnly", async () => {
    const { agentInvocation } = await factoryTools();
    const inv = agentInvocation("sh-reviewer", { sessionId: "sess-1", worktree: "/w" });
    expect(inv.command).toBe("codex");
    expect(inv.args).toContain("exec");
    expect(inv.args).toContain("--json");
    expect(inv.args).toContain("--session-id");
    expect(argAfter(inv.args, "--session-id")).toBe("sess-1");
    expect(inv.args).toContain("--permission-mode");
    expect(argAfter(inv.args, "--permission-mode")).toBe("read-only");
    expect(inv.prompt).toContain("sh-reviewer");
  });

  it("[SH-107 AC-17] sh-reviewer: gpt-6.2-astra, medium, read-only", async () => {
    const { agentInvocation } = await factoryTools();
    const inv = agentInvocation("sh-reviewer", {});
    expect(inv.args).toContain("gpt-6.2-astra");
    expect(inv.args).toContain("medium");
    expect(argAfter(inv.args, "--permission-mode")).toBe("read-only");
    expect(inv.prompt).toContain("sh-reviewer");
  });

  it("[SH-107 AC-11] worker по полю Модель: pro → gpt-6.2-astra + high, flash → gpt-6.2-sol; readOnly=false → workspace-write", async () => {
    const { agentInvocation } = await factoryTools();
    const pro = agentInvocation("sh-worker", { model: "gpt-6.2-astra", effort: "high" });
    expect(pro.args).toContain("gpt-6.2-astra");
    expect(pro.args).toContain("high");
    expect(argAfter(pro.args, "--permission-mode")).toBe("workspace-write");
    const flash = agentInvocation("sh-worker", { model: "gpt-6.2-sol" });
    expect(flash.args).toContain("gpt-6.2-sol");
    expect(flash.args).not.toContain("high");
    expect(flash.args).not.toContain("max");
  });

  it("[SH-107 AC-39] sh-retro: gpt-6.2-sol и read-only; sh-verifier: gpt-6.2-sol", async () => {
    const { agentInvocation } = await factoryTools();
    const retro = agentInvocation("sh-retro", {});
    expect(retro.args).toContain("gpt-6.2-sol");
    expect(argAfter(retro.args, "--permission-mode")).toBe("read-only");
    expect(retro.prompt).toContain("sh-retro");
    const verifier = agentInvocation("sh-verifier", {});
    expect(verifier.args).toContain("gpt-6.2-sol");
  });
});

describe("factory-tools: agentInvocation sh-red-tests (SH-108)", () => {
  it("[SH-108 AC-1] sh-red-tests: gpt-6.2-sol и workspace-write (readOnly=false)", async () => {
    const { agentInvocation } = await factoryTools();
    const inv = agentInvocation("sh-red-tests", {});
    expect(inv.args).toContain("gpt-6.2-sol");
    expect(inv.args).not.toContain("high");
    expect(inv.args).not.toContain("max");
    expect(argAfter(inv.args, "--permission-mode")).toBe("workspace-write");
    expect(inv.prompt).toContain("sh-red-tests");
  });
});

describe.each(["pro", "flash"])("factory: приём результата (%s)", (model) => {
  const resultEnv = { FAKE_CODEX_RESULT: "ГОТОВО SH-901", FAKE_CODEX_WRITE_IMPLEMENTATION: "1" };
  const makeTask = () => makeRepo([{ id: "SH-901", title: TITLE_FABRIKA, model }]);

  it("[SH-108 AC-1] пропускает красный этап, если критерии проверяются вручную", () => {
    const s = makeRepo([{ id: "SH-901", title: TITLE_FABRIKA, model, testLevel: "Ручная" }]);
    const result = runFactory(s, s.work, ["ready", "SH-901", "--foreground"], { env: resultEnv });
    const record = readTasks(s)["SH-901"];
    const worktree = record?.worktree as string;
    expect(record?.stage, result.out).toBe("готово");
    expect(codexCalls(s).map((call) => call.role)).toEqual(["sh-worker"]);
    expect(git(worktree, "log", "--format=%s", "origin/main..HEAD")).toBe("feat(task): SH-901 реализация");
    expect(git(worktree, "show", "HEAD:implementation.ts")).toBe("export const ready = true;");
  });

  it("[SH-108 AC-1] коммитит форматирование и генерацию, оставляет посторонние файлы", () => {
    const s = makeTask();
    const { worktree } = prepared(s);
    const schema = "packages/client-core/src/api/schema.ts";
    const generator = "packages/client-core/scripts";
    const spec = JSON.stringify({ openapi: "3.1.0", info: { title: "Test", version: "1" }, paths: {} });
    commitFiles(worktree, { [schema]: "", "apps/api/openapi.json": spec }, "исходная схема");
    symlinkSync(join(repoRoot, generator), join(worktree, generator));
    git(worktree, "add", "--", generator);
    git(worktree, "commit", "-qm", "подключить генератор к фикстуре");
    const draft = "backlog/tasks/sh-902 - черновик.md";
    const report = "docs/review-SH-901.md";
    mkdirSync(join(worktree, "docs"));
    writeFileSync(join(worktree, draft), "черновик владельца");
    writeFileSync(join(worktree, report), "локальный отчёт");

    const result = runFactory(s, s.work, ["run", "SH-901", "--foreground"], {
      env: {
        ...resultEnv,
        FAKE_FORMAT_AND_GEN: "1",
        FAKE_BIOME: join(repoRoot, "node_modules/.bin/biome"),
        FAKE_CLIENT_GENERATOR: join(repoRoot, generator, "gen-client.mjs"),
      },
    });
    expect(result.code, result.out).toBe(0);
    expect(readTasks(s)["SH-901"]?.stage, result.out).toBe("готово");
    expect(git(worktree, "show", "HEAD:implementation.ts")).toBe("export const ready = true;");
    expect(git(worktree, "show", "HEAD:" + schema)).toContain("pnpm gen:client");
    expect(git(worktree, "diff-tree", "--no-commit-id", "--name-only", "-r", "HEAD").split("\n")).toEqual([
      "implementation.ts",
      schema,
    ]);
    expect(readFileSync(join(worktree, draft), "utf8")).toBe("черновик владельца");
    expect(readFileSync(join(worktree, report), "utf8")).toBe("локальный отчёт");
    expect(git(worktree, "diff", "--cached", "--name-only")).toBe("");
  }, 30_000);

  it("[SH-108 AC-10] передаёт сохранённый ответ после сбоя запуска Codex", () => {
    const s = makeTask();
    const { worktree } = prepared(s);
    const draft = "backlog/tasks/sh-902 - черновик.md";
    writeFileSync(join(worktree, draft), "черновик владельца");
    runFactory(s, s.work, ["run", "SH-901", "--foreground"], {
      env: { ...resultEnv, FAKE_CODEX_RESULT: STOP_TEXT },
    });
    expect(readTasks(s)["SH-901"]?.stage).toBe("стоп");
    expect(git(worktree, "ls-tree", "HEAD", "--", "implementation.ts")).toBe("");
    runFactory(s, s.work, ["answer", "SH-901", "первый вариант", "--foreground"], {
      env: { FAKE_UNTRUSTED_HOOK: "1" },
    });
    expect(readTasks(s)["SH-901"]?.reason).toContain("Codex не подтвердил");
    runFactory(s, s.work, ["continue", "SH-901", "--foreground"], {
      env: { FAKE_CODEX_RESULT: resultEnv.FAKE_CODEX_RESULT },
    });
    expect(codexCalls(s).at(-1)?.args.at(-1)).toContain("Ответ владельца: первый вариант");
    expect(readTasks(s)["SH-901"]?.stage).toBe("готово");
    expect(git(worktree, "show", "HEAD:implementation.ts")).toBe("export const ready = true;");
    expect(readFileSync(join(worktree, draft), "utf8")).toBe("черновик владельца");
  });

  it("[SH-108 AC-10] ждёт старый Codex после остановки фабрики на красном этапе", async () => {
    const s = makeTask();
    const gate = join(s.base, "red-gate");
    const ready = spawn(process.execPath, [script, "ready", "SH-901", "--foreground"], {
      cwd: s.work,
      stdio: "ignore",
      env: {
        ...process.env,
        ...resultEnv,
        PATH: `${fakeBin}:${process.env.PATH}`,
        FAKE_LOG: s.log,
        FAKE_CODEX_RED_GATE: gate,
      },
    });
    const exited = new Promise((resolve) => ready.once("exit", resolve));
    try {
      expect(waitUntil(() => existsSync(gate + ".started"))).toBe(true);
      const record = readTasks(s)["SH-901"];
      const worktree = record?.worktree as string;
      const agent = record?.agent_process as { pid: number; pid_started_at: string };
      expect(agent.pid_started_at).toBeTruthy();
      expect(ready.kill("SIGKILL")).toBe(true);
      await exited;

      const refusal = runFactory(s, s.work, ["continue", "SH-901", "--foreground"], { settle: false });
      expect(refusal.code, refusal.out).toBe(1);
      expect(refusal.out).toContain("Codex ещё выполняется");
      expect(refusal.out).toContain("Уточни у владельца, как поступить");
      expect(codexCalls(s)).toHaveLength(0);
      expect(git(worktree, "rev-list", "--count", "origin/main..HEAD")).toBe("0");

      writeFileSync(gate, "");
      const { isAlive } = await factoryModule();
      expect(waitUntil(() => !isAlive(agent))).toBe(true);
      const retry = runFactory(s, s.work, ["continue", "SH-901", "--foreground"], { env: resultEnv });
      expect(readTasks(s)["SH-901"]?.stage, retry.out).toBe("готово");
      expect(codexCalls(s).map((call) => call.role)).toEqual(["sh-red-tests", "sh-worker"]);
      expect(git(worktree, "show", "HEAD^:tools/tests/generated.test.ts")).toContain("[SH-901 AC-2]");
      expect(git(worktree, "show", "HEAD:implementation.ts")).toBe("export const ready = true;");
    } finally {
      writeFileSync(gate, "");
      if (ready.exitCode === null && ready.signalCode === null) ready.kill();
      await exited;
    }
  }, 30_000);

  it.each([
    { hook: "pre-commit", phase: "красные тесты" },
    { hook: "post-commit", phase: "красные тесты" },
    { hook: "pre-commit", phase: "реализация" },
    { hook: "post-commit", phase: "реализация" },
  ])(
    "[SH-108 AC-10] continue восстанавливает $phase после остановки на $hook",
    ({ hook, phase }) => {
      const s = makeTask();
      const hooks = join(s.base, "hooks");
      mkdirSync(hooks);
      git(s.work, "config", "core.hooksPath", hooks);
      const red = phase === "красные тесты";
      const before = hook === "pre-commit";
      const file = red ? "tools/tests/generated.test.ts" : "implementation.ts";
      const marker = red ? "test(tools): SH-901 тесты по критериям приёмки" : "feat(task): SH-901 реализация";
      const condition = before
        ? `git diff --cached --name-only -- '${file}' | grep -q .`
        : `test "$(git log -1 --format=%s)" = '${marker}'`;
      const hookFile = join(hooks, hook);
      writeFileSync(
        hookFile,
        `#!/bin/sh
if ${condition}; then
  node -e 'const task = require(process.env.FAKE_FACTORY_STATE).tasks["SH-901"]; process.kill(task.pid, "SIGKILL")'
  exit 1
fi
`,
        { mode: 0o755 },
      );
      const run = runFactory(s, s.work, ["ready", "SH-901", "--foreground"], {
        env: { ...resultEnv, FAKE_FACTORY_STATE: stateFileOf(s) },
        settle: false,
      });
      expect(run.code, run.out).toBeNull();
      const record = readTasks(s)["SH-901"];
      const worktree = record?.worktree as string;
      const commits = () =>
        git(worktree, "log", "--reverse", "--format=%s", "origin/main..HEAD").split("\n").filter(Boolean);
      expect(commits()).toHaveLength((red ? 0 : 1) + (before ? 0 : 1));
      expect(existsSync(join(worktree, file))).toBe(true);
      const committedHead = git(worktree, "rev-parse", "HEAD");
      expect(codexCalls(s).map((call) => call.role)).toEqual(red ? ["sh-red-tests"] : ["sh-red-tests", "sh-worker"]);

      rmSync(hookFile);
      const retry = runFactory(s, s.work, ["continue", "SH-901", "--foreground"], {
        env: { ...resultEnv, FAKE_CODEX_SKIP_RED_COMMIT: "1" },
      });
      expect(retry.code, retry.out).toBe(0);
      expect(readTasks(s)["SH-901"]?.stage, retry.out).toBe("готово");
      expect(codexCalls(s).map((call) => call.role)).toEqual(red ? ["sh-worker"] : []);
      expect(commits()).toEqual(["test(tools): SH-901 тесты по критериям приёмки", "feat(task): SH-901 реализация"]);
      expect(git(worktree, "show", "HEAD^:tools/tests/generated.test.ts")).toContain("[SH-901 AC-2]");
      expect(git(worktree, "show", "HEAD:implementation.ts")).toBe("export const ready = true;");
      expect(git(worktree, "status", "--short")).toBe("");
      if (!before) expect(git(worktree, "rev-parse", red ? "HEAD^" : "HEAD")).toBe(committedHead);
    },
    20_000,
  );
});

describe("factory: ready запускает sh-red-tests (SH-108)", () => {
  it("[SH-108 AC-1] после подготовки ветки запускает sh-red-tests один раз, flash, с кластером критериев", () => {
    const s = makeRepo([{ id: "SH-901", title: TITLE_FABRIKA, model: "flash" }]);
    const { code } = runFactory(s, s.work, ["ready", "SH-901"]);
    expect(code).toBe(0);
    const worker = codexCalls(s).find(({ args }) => args.at(-1)?.includes("Роль: sh-worker"));
    expect(worker?.args).toContain("exec");
    expect(worker?.args).toContain("gpt-6.2-sol");
    expect(worker?.args).toContain('service_tier="priority"');
    expect(worker?.headAtLaunch).toBe("test(tools): SH-901 тесты по критериям приёмки");
    expect(worker?.testsAtLaunch).toContain("[SH-901 AC-1] red test");
    expect(worker?.testsAtLaunch).toContain("[SH-901 AC-2] red test");
    const red = codexCalls(s).filter((c) => c.role === "sh-red-tests");
    expect(red).toHaveLength(1);
    const args = red[0]!.args;
    expect(args).toContain("gpt-6.2-sol");
    expect(args).toContain('service_tier="priority"');
    expect(red[0]?.branchAtLaunch).toBe(BRANCH_901);
    expect(args).toContain('sandbox_mode="workspace-write"');
    const prompt = args[args.length - 1];
    expect(prompt).toContain("SH-901");
    expect(prompt).toMatch(/критери/i);
    expect(codexCalls(s).map(({ args }) => args.at(-1)?.match(/Роль: (sh-[a-z-]+)/)?.[1])).toEqual([
      "sh-red-tests",
      "sh-worker",
    ]);
  });

  it("[SH-108 AC-1] pro выбирает Astra для воркера", () => {
    const s = makeRepo([{ id: "SH-901", title: TITLE_FABRIKA, model: "pro" }]);
    const { code } = runFactory(s, s.work, ["ready", "SH-901", "--foreground"]);
    expect(code).toBe(0);
    const worker = codexCalls(s).find((call) => call.role === "sh-worker");
    expect(worker?.args).toContain("gpt-6.2-astra");
  });

  it("[SH-108 AC-1] фабрика коммитит результат обеих ролей без доступа агентов к Git", () => {
    const s = makeRepo([{ id: "SH-901", title: TITLE_FABRIKA }]);
    const result = runFactory(s, s.work, ["ready", "SH-901", "--foreground"], {
      env: { FAKE_CODEX_RESULT: "ГОТОВО SH-901", FAKE_CODEX_WRITE_IMPLEMENTATION: "1" },
    });
    expect(result.code).toBe(0);
    const worktree = readTasks(s)["SH-901"]?.worktree as string;
    expect(git(worktree, "log", "-2", "--format=%s").split("\n")).toEqual([
      "feat(task): SH-901 реализация",
      "test(tools): SH-901 тесты по критериям приёмки",
    ]);
    for (const call of codexCalls(s)) {
      expect(call.args).toContain("sandbox_workspace_write.writable_roots=[]");
      expect(call.args.join(" ")).not.toContain("refs/heads");
    }
  });

  it("[SH-108 AC-1] run не запускает второго агента, пока ready готовит красные тесты", async () => {
    const s = makeRepo([{ id: "SH-901", title: TITLE_FABRIKA }]);
    const gate = join(s.base, "release-red-tests");
    const env = { ...process.env, PATH: `${fakeBin}:${process.env.PATH}`, FAKE_LOG: s.log };
    const ready = spawn(process.execPath, [script, "ready", "SH-901", "--foreground"], {
      cwd: s.work,
      stdio: "ignore",
      env: { ...env, FAKE_CODEX_RED_GATE: gate },
    });
    const exited = new Promise<number | null>((done) => ready.once("exit", done));
    try {
      expect(waitUntil(() => existsSync(`${gate}.started`))).toBe(true);
      expect(readTasks(s)["SH-901"]).toMatchObject({ stage: "в работе", pid: ready.pid });
      const run = spawnSync(process.execPath, [script, "run", "SH-901", "--foreground"], {
        cwd: s.work,
        env,
        encoding: "utf8",
      });
      expect(run.status).toBe(1);
      expect(run.stdout).toContain("в работе");
    } finally {
      writeFileSync(gate, "");
      await exited;
    }
    expect(ready.exitCode).toBe(0);
    expect(codexCalls(s).map(({ args }) => args.at(-1)?.match(/Роль: (sh-[a-z-]+)/)?.[1])).toEqual([
      "sh-red-tests",
      "sh-worker",
    ]);
  }, 20_000);

  it("[SH-108 AC-10] принимает результаты обоих генераторов через factory continue", () => {
    const s = happy();
    const { worktree } = prepared(s);
    const schema = "packages/client-core/src/api/schema.ts";
    const spec = "apps/api/openapi.json";
    const scripts = "packages/client-core/scripts";
    const source = "apps/api/src";
    const original = JSON.stringify({ openapi: "3.1.0", info: { title: "Test", version: "1" }, paths: {} });
    commitFiles(worktree, { [schema]: "", [spec]: original }, "исходная схема");
    const openapiScript = join(source, "gen-openapi.ts");
    mkdirSync(join(worktree, source));
    writeFileSync(join(worktree, openapiScript), readFileSync(join(repoRoot, openapiScript)));
    symlinkSync(join(repoRoot, source, "openapi.ts"), join(worktree, source, "openapi.ts"));
    symlinkSync(join(repoRoot, scripts), join(worktree, scripts));
    git(worktree, "add", "--", scripts, source);
    git(worktree, "commit", "-qm", "подключить генераторы к фикстуре");

    const head = git(worktree, "rev-parse", "HEAD");
    const env = {
      FAKE_CODEX_WRITE_IMPLEMENTATION: "1",
      FAKE_CODEX_RESULT: "ГОТОВО SH-901",
      FAKE_FORMAT_AND_GEN: "1",
      FAKE_BIOME: join(repoRoot, "node_modules/.bin/biome"),
      FAKE_CLIENT_GENERATOR: join(repoRoot, scripts, "gen-client.mjs"),
      FAKE_OPENAPI_SCRIPT: openapiScript,
    };
    runFactory(s, s.work, ["run", "SH-901", "--foreground"], { env: { ...env, FAKE_CORRUPT_GENERATED: "1" } });
    expect(readTasks(s)["SH-901"]?.reason).toContain(`файл ${schema} отличается от результата генератора`);
    expect(readFileSync(join(worktree, schema), "utf8")).toContain("// не из генератора");
    expect(git(worktree, "rev-parse", "HEAD")).toBe(head);
    expect(git(worktree, "diff", "--cached", "--name-only")).toBe("");

    const result = runFactory(s, s.work, ["continue", "SH-901", "--foreground"], { env });
    expect(readTasks(s)["SH-901"]?.stage, result.out).toBe("готово");
    expect(git(worktree, "diff", "--name-only", head, "HEAD").split("\n")).toEqual([spec, "implementation.ts", schema]);
    expect(git(worktree, "show", "HEAD:" + spec)).toBe(readFileSync(join(repoRoot, spec), "utf8").trim());
    expect(git(worktree, "show", "HEAD:" + schema)).toContain("pnpm gen:client");
    expect(git(worktree, "show", "HEAD:" + schema)).not.toContain("// не из генератора");
  }, 30_000);

  it("[SH-108 AC-10] сохраняет исходную версию черновика, если его задел форматтер", () => {
    const s = happy();
    const { worktree } = prepared(s);
    const file = "draft.ts";
    const original = "export const draft=true";
    writeFileSync(join(worktree, file), original);
    const head = git(worktree, "rev-parse", "HEAD");
    const version = git(worktree, "hash-object", "--no-filters", file);
    runFactory(s, s.work, ["run", "SH-901", "--foreground"], {
      env: {
        FAKE_CODEX_WRITE_IMPLEMENTATION: "1",
        FAKE_CODEX_RESULT: "ГОТОВО SH-901",
        FAKE_REWRITE_DRAFT: file,
        FAKE_BIOME: join(repoRoot, "node_modules/.bin/biome"),
      },
    });
    expect(readTasks(s)["SH-901"]?.reason).toContain(`изменился исходный черновик ${file}`);
    expect(git(worktree, "rev-parse", "HEAD")).toBe(head);
    expect(git(worktree, "cat-file", "blob", version)).toBe(original);
    expect(readFileSync(join(worktree, "implementation.ts"), "utf8")).toBe("export const ready = true;");
    writeFileSync(join(worktree, file), original);

    runFactory(s, s.work, ["continue", "SH-901", "--foreground"], { env: { FAKE_CODEX_RESULT: "ГОТОВО SH-901" } });
    expect(readTasks(s)["SH-901"]?.stage).toBe("готово");
    expect(git(worktree, "diff", "--name-only", head, "HEAD")).toBe("implementation.ts");
    expect(readFileSync(join(worktree, file), "utf8")).toBe(original);
  });

  it("[SH-108 AC-10] останавливается при новой правке backlog/ и продолжает после её устранения", () => {
    const s = happy();
    const { worktree } = prepared(s);
    const file = "backlog/owner.md";
    runFactory(s, s.work, ["run", "SH-901", "--foreground"], {
      env: { FAKE_CODEX_WRITE_IMPLEMENTATION: "1", FAKE_OWNER_FILE: file, FAKE_CODEX_RESULT: "ГОТОВО SH-901" },
    });
    expect(readTasks(s)["SH-901"]?.reason).toContain("агент изменил backlog/");
    expect(readFileSync(join(worktree, file), "utf8")).toBe("черновик владельца");
    rmSync(join(worktree, file));
    runFactory(s, s.work, ["continue", "SH-901", "--foreground"], { env: { FAKE_CODEX_RESULT: "ГОТОВО SH-901" } });
    expect(readTasks(s)["SH-901"]?.stage).toBe("готово");
    expect(git(worktree, "show", "HEAD:implementation.ts")).toContain("export const ready");
  });

  it("[SH-108 AC-10] принимает подтверждённый старый черновик без worker_files", async () => {
    const { createHash } = await import("node:crypto");
    const { statSync } = await import("node:fs");
    const s = happy();
    const { worktree } = prepared(s);
    const file = "implementation.ts";
    const path = join(worktree, file);
    writeFileSync(path, "export const saved = true;");
    const hash = createHash("sha256")
      .update(git(worktree, "rev-parse", "HEAD"))
      .update(JSON.stringify([`?? ${file}`, statSync(path).mode]))
      .update(createHash("sha256").update(readFileSync(path)).digest())
      .digest("hex");
    expect(nodeEval(s.work, `m.updateTask("SH-901",{stage:"стоп",worker_draft:"${hash}"})`).code).toBe(0);
    runFactory(s, s.work, ["answer", "SH-901", "принято", "--foreground"], {
      env: { FAKE_CODEX_RESULT: "ГОТОВО SH-901" },
    });
    expect(readTasks(s)["SH-901"]?.stage).toBe("готово");
    expect(git(worktree, "show", "HEAD:" + file)).toContain("saved");
  });

  it("[SH-108 AC-10] повтор красного этапа сохраняет первый файл после прерывания на git add", () => {
    const s = happy();
    const first = runFactory(s, s.work, ["ready", "SH-901", "--foreground"], { env: { FAKE_RED_HALF: "first" } });
    expect(first.code).toBe(1);
    const worktree = readTasks(s)["SH-901"]?.worktree as string;
    const file = "tools/tests/generated.test.ts";
    const head = git(worktree, "rev-parse", "HEAD");
    const version = "100644 " + git(worktree, "hash-object", file);
    const pending = { head, versions: [[file, version]] };
    expect(nodeEval(s.work, `m.updateTask("SH-901",{agent_stage:${JSON.stringify(pending)}})`).code).toBe(0);
    git(worktree, "add", "--", file);
    const retry = runFactory(s, s.work, ["continue", "SH-901", "--foreground"], { env: { FAKE_RED_HALF: "second" } });
    expect(retry.code, retry.out).toBe(0);
    expect(git(worktree, "show", "HEAD:" + file)).toContain("AC-1");
    expect(git(worktree, "show", "HEAD:tools/tests/extra.test.ts")).toContain("AC-2");
    expect(git(worktree, "diff", "--cached", "--name-only")).toBe("");
  }, 20_000);

  it.each([true, false])(
    "[SH-108 AC-10] в старой ветке требует активные хуки до запуска воркера, foreground=%s",
    (foreground) => {
      const s = happy();
      const { worktree } = prepared(s);
      expect(existsSync(join(worktree, "scripts/hooks/codex-worker-guard.mjs"))).toBe(false);
      const refused = runFactory(s, s.work, ["run", "SH-901", ...(foreground ? ["--foreground"] : [])], {
        env: { FAKE_UNTRUSTED_HOOK: "1" },
      });
      expect(refused.code, refused.out).toBe(1);
      expect(refused.out).not.toContain("воркер запущен");
      expect(refused.out).toContain("Codex не подтвердил хуки");
      expect(readTasks(s)["SH-901"]?.reason).toContain("Codex не подтвердил хуки");
      expect(codexCalls(s)).toHaveLength(0);
      runFactory(s, s.work, ["continue", "SH-901", "--foreground"], {
        env: { FAKE_CODEX_WRITE_IMPLEMENTATION: "1", FAKE_CODEX_RESULT: "ГОТОВО SH-901" },
      });
      expect(readTasks(s)["SH-901"]?.stage).toBe("готово");
      expect(codexCalls(s)[0]?.args.some((a) => a.includes(repoRoot + "/scripts/hooks/codex-worker-guard.mjs"))).toBe(
        true,
      );
    },
  );

  it("[SH-108 AC-10] после записи СТОП продолжение ждёт ответа владельца", () => {
    const s = happy();
    prepared(s);
    const stopAfterReply = join(s.base, "stop-after-reply.cjs");
    writeFileSync(
      stopAfterReply,
      `
const fs = require("node:fs");
const write = fs.writeFileSync;
fs.writeFileSync = function (file, ...args) {
  const result = write.call(this, file, ...args);
  if (String(file).endsWith("-worker.json")) process.exit(91);
  return result;
};
require("node:module").syncBuiltinESMExports();
`,
    );
    const first = runFactory(s, s.work, ["run", "SH-901", "--foreground"], {
      env: { NODE_OPTIONS: "--require " + stopAfterReply, FAKE_CODEX_RESULT: STOP_TEXT },
      settle: false,
    });
    expect(first.code, first.out).toBe(91);
    const retry = runFactory(s, s.work, ["continue", "SH-901", "--foreground"], {
      env: { FAKE_CODEX_RESULT: "ГОТОВО SH-901" },
    });
    expect(codexCalls(s)).toHaveLength(0);
    expect(readTasks(s)["SH-901"]?.stage, retry.out).toBe("стоп");
    expect(runFactory(s, s.work, []).out).toContain("Вопрос владельцу:");
    expect(readdirSync(join(s.stateDir, "SH-901")).filter((f) => f.endsWith("-worker.json"))).toHaveLength(1);
    const answer = runFactory(s, s.work, ["answer", "SH-901", "первый вариант", "--foreground"], {
      env: { FAKE_CODEX_RESULT: "ГОТОВО SH-901" },
    });
    expect(answer.code, answer.out).toBe(0);
    const calls = codexCalls(s);
    expect(calls.map((call) => call.role)).toEqual(["sh-worker"]);
    expect(calls[0]?.args.at(-1)).toContain("первый вариант");
    expect(readdirSync(join(s.stateDir, "SH-901")).filter((f) => f.endsWith("-worker.json"))).toHaveLength(2);
  });

  it("[SH-108 AC-10] answer продолжает сохранённый черновик воркера после СТОП", () => {
    const s = happy();
    const { worktree } = prepared(s);
    runFactory(s, s.work, ["run", "SH-901", "--foreground"], {
      env: { FAKE_CODEX_WRITE_IMPLEMENTATION: "1", FAKE_CODEX_RESULT: STOP_TEXT },
    });
    const answer = runFactory(s, s.work, ["answer", "SH-901", "первый вариант", "--foreground"], {
      env: { FAKE_CODEX_RESULT: "ГОТОВО SH-901" },
    });
    expect(answer.code, answer.out).toBe(0);
    expect(git(worktree, "show", "HEAD:implementation.ts")).toContain("export const ready");
    expect(codexCalls(s).at(-1)?.args.at(-1)).toContain("первый вариант");
  });

  it.each(["исчезнувший коммит", "несобираемый тест ui-tokens", "отметка прежней фабрики"])(
    "[SH-108 AC-10] заново проверяет красный этап: %s",
    (reason) => {
      const s = happy();
      const { worktree } = prepared(s);
      const base = git(worktree, "rev-parse", "HEAD");
      const path = reason === "исчезнувший коммит" ? "tools/tests/old.test.ts" : "packages/ui-tokens/src/old.test.ts";
      commitFiles(
        worktree,
        { [path]: "import { it } from 'vitest'; it('[SH-901 AC-1, AC-2] old', () => { expect(actual).toBe(1) });" },
        "старый красный коммит",
      );
      const saved = git(worktree, "rev-parse", "HEAD");
      if (reason === "исчезнувший коммит") git(worktree, "reset", "--keep", base);
      const fields = {
        stage: "ошибка",
        red_card_base: reason === "несобираемый тест ui-tokens" ? null : saved,
        ...(reason === "отметка прежней фабрики" ? { red_check_version: null } : {}),
        red_tests_pending: false,
      };
      expect(nodeEval(s.work, `m.updateTask("SH-901", ${JSON.stringify(fields)})`).code).toBe(0);
      const result = runFactory(s, s.work, ["continue", "SH-901", "--foreground"]);
      expect(result.code, result.out).toBe(0);
      expect(codexCalls(s).map((call) => call.role)).toEqual(["sh-red-tests", "sh-worker"]);
    },
  );

  it("[SH-108 AC-10] принимает корректный красный коммит прежней фабрики без повторного запуска агента", () => {
    const s = happy();
    const { worktree } = prepared(s);
    commitFiles(
      worktree,
      {
        "tools/tests/old.test.ts":
          "import { it } from 'vitest'; it('[SH-901 AC-1, AC-2] old', () => { expect(actual).toBe(1) });",
      },
      "красные тесты",
    );
    const fields = { stage: "ошибка", red_card_base: git(worktree, "rev-parse", "HEAD"), red_check_version: null };
    expect(nodeEval(s.work, `m.updateTask("SH-901", ${JSON.stringify(fields)})`).code).toBe(0);
    const result = runFactory(s, s.work, ["continue", "SH-901", "--foreground"]);
    expect(result.code, result.out).toBe(0);
    expect(codexCalls(s).map((call) => call.role)).toEqual(["sh-worker"]);
  });

  it.each([
    { invoke: "", accepted: false },
    { invoke: "register();", accepted: true },
    { invoke: "suite('nested', () => register());", accepted: true },
    { invoke: "if (false) register();", accepted: false },
    {
      invoke: "const importedName = '[SH-901 AC-1] outside'; it(importedName, () => { throw Error() });",
      accepted: false,
    },
    { invoke: "const empty = () => {}; it('[SH-901 AC-1] empty', empty);", accepted: false },
    { invoke: "it.skip('[SH-901 AC-1] skipped', () => { throw Error() });", accepted: false },
    { invoke: "[1, 2].forEach(register);", accepted: true },
    { invoke: "test.describe(() => { register(); });", accepted: true, playwright: true },
    { invoke: "it('[SH-901 AC-1] empty', () => {});", accepted: false },
  ])(
    "[SH-108 AC-1] учитывает метку при регистрации тестов: $invoke ($accepted)",
    ({ invoke, accepted, playwright }) => {
      const s = happy();
      const { worktree } = prepared(s, "SH-901", TITLE_FABRIKA, BRANCH_901, ", red_tests_pending: true");
      const test = playwright ? "test" : "it";
      const source = [
        playwright
          ? "import { test, expect } from '@playwright/test';"
          : "import { describe, suite, it, expect } from 'vitest';",
        `function register() { ${test}('[SH-901 AC-1] hidden', () => { expect(0).toBe(1) }); }`,
        playwright
          ? "test('[SH-901 AC-2] works', () => { expect(0).toBe(2) });"
          : "describe('suite', () => { it('[SH-901 AC-2] works', () => { expect(0).toBe(2) }); }, 10000);",
        invoke,
      ].join("\n");
      const file = playwright ? "tests/e2e/src/registration.spec.ts" : "tools/tests/registration.test.ts";
      commitFiles(worktree, { [file]: source }, "test: проверка регистрации");
      const result = runFactory(s, s.work, ["run", "SH-901", "--foreground"], {
        env: { FAKE_CODEX_SKIP_RED_COMMIT: "1" },
      });
      expect(result.code, result.out).toBe(accepted ? 0 : 1);
      expect(codexCalls(s).map((call) => call.role)).toEqual([accepted ? "sh-worker" : "sh-red-tests"]);
    },
  );

  it("[SH-108 AC-1] собирает указанный тест из снимка Git вместе с его workspace-зависимостью", () => {
    const s = happy();
    commitFiles(
      s.seed,
      {
        "vitest.config.mjs":
          "export default { test: { include: ['apps/web/**/*.test.ts'], globalSetup: ['./setup.mjs'] } };",
        "setup.mjs": "throw new Error('Запущена подготовка БД');",
        "apps/web/other.test.ts": "throw new Error('Собран посторонний файл');",
        "packages/example/package.json": JSON.stringify({
          name: "@studhub/example",
          type: "module",
          exports: "./name.mjs",
        }),
        "packages/example/name.mjs": "export const title = 'works';",
      },
      "окружение сбора",
    );
    git(s.seed, "push", "-q", "origin", "HEAD:main");
    const { worktree } = prepared(s, "SH-901", TITLE_FABRIKA, BRANCH_901, ", red_tests_pending: true");
    const file = "apps/web/changed.test.ts";
    commitFiles(
      worktree,
      {
        [file]:
          "import {it} from 'vitest'; import {title} from '@studhub/example'; if (title === 'works') it('[SH-901 AC-1, AC-2] works', () => { throw new Error('Запущено тело теста'); });",
      },
      "красный коммит",
    );
    const scope = join(worktree, "apps/web/node_modules/@studhub");
    mkdirSync(scope, { recursive: true });
    symlinkSync(join(worktree, "packages/example"), join(scope, "example"), "dir");
    writeFileSync(join(worktree, "packages/example/name.mjs"), "throw new Error('Прочитан черновик зависимости');");
    writeFileSync(join(worktree, file), "throw new Error('Прочитан черновик теста');");
    const result = runFactory(s, s.work, ["run", "SH-901", "--foreground"], {
      env: { FAKE_CODEX_SKIP_RED_COMMIT: "1" },
    });
    expect(result.code, result.out).toBe(0);
    expect(codexCalls(s).map((call) => call.role)).toEqual(["sh-worker"]);
  });

  it("[SH-108 AC-1] сбор Vitest читает снимок и пишет только во временную папку", () => {
    const s = happy();
    const { worktree } = prepared(s, "SH-901", TITLE_FABRIKA, BRANCH_901, ", red_tests_pending: true");
    const privateFile = join(s.base, "private-marker");
    const gitMarker = join(s.work, ".git", "collection-marker");
    writeFileSync(privateFile, "control");
    writeFileSync(gitMarker, "control");
    const source = [
      "import {it} from 'vitest'; import assert from 'node:assert/strict';",
      "import {readFileSync,writeFileSync} from 'node:fs'; import {join} from 'node:path'; import {tmpdir} from 'node:os';",
      `for (const path of ${JSON.stringify([privateFile, gitMarker, join(worktree, "README.md")])}) {
        assert.throws(() => readFileSync(path));
        assert.throws(() => writeFileSync(path,'unexpected'));
      }`,
      "const scratch = join(tmpdir(),'scratch'); writeFileSync(scratch,'ok'); assert.equal(readFileSync(scratch,'utf8'),'ok');",
      "it('[SH-901 AC-1, AC-2] collected', () => { throw Error('red'); });",
    ].join("\n");
    commitFiles(worktree, { "tools/tests/isolation.test.ts": source }, "красный коммит");
    const result = runFactory(s, s.work, ["run", "SH-901", "--foreground"], {
      env: { FAKE_CODEX_SKIP_RED_COMMIT: "1" },
    });
    expect(result.code, result.out).toBe(0);
    expect(codexCalls(s).map((call) => call.role)).toEqual(["sh-worker"]);
    expect(readFileSync(privateFile, "utf8")).toBe("control");
    expect(readFileSync(gitMarker, "utf8")).toBe("control");
  });

  it("[SH-108 AC-1] метки в комментарии не заменяют тесты", () => {
    const s = makeRepo([{ id: "SH-901", title: TITLE_FABRIKA }]);
    const failed = runFactory(s, s.work, ["ready", "SH-901", "--foreground"], {
      env: { FAKE_CODEX_COMMENT_ONLY: "1" },
    });
    expect(failed.code).toBe(1);
    expect(failed.out).toContain("[SH-901 AC-1], [SH-901 AC-2]");
    expect(codexCalls(s)).toHaveLength(1);
    const worktree = readTasks(s)["SH-901"]?.worktree as string;
    expect(git(worktree, "rev-parse", "HEAD")).toBe(git(worktree, "rev-parse", "origin/main"));
  });

  it("[SH-108 AC-1] неполный красный коммит дополняется до запуска воркера", () => {
    const s = makeRepo([{ id: "SH-901", title: TITLE_FABRIKA }]);
    const { worktree } = prepared(s, "SH-901", TITLE_FABRIKA, BRANCH_901, ", red_tests_pending: true");
    commitFiles(
      worktree,
      {
        "tools/tests/generated.test.ts":
          "import { it } from 'vitest'; it('[SH-901 AC-1] red', () => { throw new Error('red') });",
      },
      "test: неполный красный коммит",
    );
    const { code, out } = runFactory(s, s.work, ["run", "SH-901", "--foreground"]);
    expect(code, out).toBe(0);
    expect(codexCalls(s).map((call) => call.role)).toEqual(["sh-red-tests", "sh-worker"]);
  });

  it("[SH-108 AC-1] ready останавливается без красного коммита, continue повторяет этап", () => {
    const s = makeRepo([{ id: "SH-901", title: TITLE_FABRIKA }]);
    const failed = runFactory(s, s.work, ["ready", "SH-901", "--foreground"], {
      env: { FAKE_CODEX_SKIP_RED_COMMIT: "1" },
    });
    expect(failed.code).toBe(1);
    expect(failed.out).toContain("агент не оставил файлов тестов");
    expect(readFileSync(s.log + ".osa", "utf8")).toContain("factory continue SH-901");
    expect(codexCalls(s)).toHaveLength(1);
    const retry = runFactory(s, s.work, ["continue", "SH-901", "--foreground"]);
    expect(retry.code).toBe(0);
    expect(codexCalls(s).map(({ args }) => args.at(-1)?.match(/Роль: (sh-[a-z-]+)/)?.[1])).toEqual([
      "sh-red-tests",
      "sh-worker",
    ]);
  });
});

describe("factory-state: поля SH-107", () => {
  it("[SH-107 AC-40] newTask включает worker_session_id, round, remarks_count, worker_signal и tokens по агентам", () => {
    const s = happy();
    const { code, out, err } = nodeEval(s.work, `console.log(JSON.stringify(m.newTask("SH-901")));`);
    expect(err).toBe("");
    expect(code).toBe(0);
    const task = JSON.parse(out);
    expect(task).toMatchObject({
      worker_session_id: "",
      round: 0,
      remarks_count: 0,
      worker_signal: "",
    });
    expect(task.tokens).toEqual({
      worker: { input: 0, output: 0, reasoning: 0 },
      verifier: { input: 0, output: 0, reasoning: 0 },
      reviewer: { input: 0, output: 0, reasoning: 0 },
      retro: { input: 0, output: 0, reasoning: 0 },
    });
  });
});

describe("check-spec: поля Права и Модель (SH-107)", () => {
  it("[SH-107 AC-11] известное значение Права (docker) и Модель pro: OK", () => {
    const s = makeRepo([{ id: "SH-901", title: "Задача", rights: ["docker"], model: "pro" }]);
    const { code, out } = runCheckSpec(s.work, "SH-901");
    expect(code).toBe(0);
    expect(out).toContain("SH-901: OK");
  });

  it("[SH-107 AC-11] неизвестное значение Права отклоняется", () => {
    const s = makeRepo([{ id: "SH-901", title: "Задача", rights: ["sudo"] }]);
    const { code, out } = runCheckSpec(s.work, "SH-901");
    expect(code).toBe(1);
    expect(out).toContain("ОШИБКА");
    expect(out).toMatch(/права/i);
  });

  it("[SH-107 AC-11] неизвестное значение Модель отклоняется", () => {
    const s = makeRepo([{ id: "SH-901", title: "Задача", model: "ultra" }]);
    const { code, out } = runCheckSpec(s.work, "SH-901");
    expect(code).toBe(1);
    expect(out).toContain("ОШИБКА");
    expect(out).toMatch(/модел/i);
  });

  it("[SH-107 AC-11] Модель по умолчанию pro: без поля ошибки нет", () => {
    const s = makeRepo([{ id: "SH-901", title: "Задача" }]);
    const { code, out } = runCheckSpec(s.work, "SH-901");
    expect(code).toBe(0);
    expect(out).toContain("SH-901: OK");
  });
});

describe("factory: ready (SH-107)", () => {
  it("[SH-107 AC-9] создаёт ветку, worktree, запись состояния, права и модель в настройках worktree и бриф", () => {
    const s = makeRepo([{ id: "SH-901", title: TITLE_FABRIKA, rights: ["docker"], model: "pro" }]);
    const { code, out } = runFactory(s, s.work, ["ready", "SH-901"]);
    expect(code).toBe(0);
    expect(branchesOf(s.work)).toContain(BRANCH_901);
    const worktree = join(s.work, ".claude/worktrees", BRANCH_901);
    expect(existsSync(join(worktree, "backlog/tasks"))).toBe(true);
    const task = readTasks(s)["SH-901"];
    expect(task).toMatchObject({ branch: BRANCH_901, worktree });
    for (const field of ["worker_session_id", "round", "remarks_count", "worker_signal", "tokens"]) {
      expect(task).toHaveProperty(field);
    }
    const settings = settingsOf(s, BRANCH_901);
    expect(settings).toContain("docker");
    expect(settings).toContain("git push");
    expect(settings).toContain("gpt-6.2-astra");
    expect(out).toContain("SH-901");
    expect(out).toContain(BRANCH_901);
  });

  it.each([
    { model: "pro", expected: "gpt-6.2-astra", other: "gpt-6.2-sol" },
    { model: "flash", expected: "gpt-6.2-sol", other: "gpt-6.2-astra" },
  ])("[SH-107 AC-11] Модель $model → $expected в настройках worktree", ({ model, expected, other }) => {
    const s = makeRepo([{ id: "SH-901", title: TITLE_FABRIKA, model, testLevel: "Ручная" }]);
    runFactory(s, s.work, ["ready", "SH-901", "--foreground"]);
    const settings = settingsOf(s, BRANCH_901);
    expect(settings).toContain(expected);
    expect(settings).not.toContain(other);
  });
});

describe("factory: ready и актуальность по Затрагивает (SH-107)", () => {
  it("[SH-107 AC-10] изменённый файл из «Затрагивает» печатается, задача не готовится без подтверждения", () => {
    const s = affectedRepo();
    const { out } = runFactory(s, s.work, ["ready", "SH-901"]);
    expect(out).toContain("docs/foo.md");
    expect(branchesOf(s.work).filter((name) => name.startsWith("sh-901-"))).toHaveLength(0);
    expect(existsSync(join(s.work, ".claude/worktrees", BRANCH_901))).toBe(false);
  });

  it("[SH-107 AC-10] подтверждение владельца готовит задачу, несмотря на изменения", () => {
    const s = affectedRepo();
    const { code, out } = runFactory(s, s.work, ["ready", "SH-901"], { input: "y\n" });
    expect(code).toBe(0);
    expect(branchesOf(s.work)).toContain(BRANCH_901);
    expect(out).toContain("docs/foo.md");
  });
});

describe("factory: next — проверки DoD (SH-107)", () => {
  it("[SH-107 AC-13] красные проверки DoD: «доработать» со списком ошибок, ревьюер не запущен", () => {
    const s = happy();
    prepared(s);
    commitRedGreen(join(s.work, ".claude/worktrees", BRANCH_901));
    const { out } = runFactory(s, s.work, ["next", "SH-901"], { env: { FAKE_PNPM_FAIL: "1" } });
    const lines = out.trim().split("\n");
    expect(lines[0]).toBe("доработать");
    expect(lines.length).toBeGreaterThan(2);
    expect(reviewerCall(s)).toBeUndefined();
  });

  it("[SH-107 AC-14] нет теста с меткой [SH-NNN AC-n] → «доработать»", () => {
    const s = happy();
    prepared(s);
    commitRedGreen(join(s.work, ".claude/worktrees", BRANCH_901));
    const { out } = runFactory(s, s.work, ["next", "SH-901"], {
      env: { FAKE_PNPM_FAIL_MATCH: "ac:check", FAKE_PNPM_FAIL_OUTPUT: "нет теста с меткой [SH-901 AC-2]" },
    });
    expect(out.trim().split("\n")[0]).toBe("доработать");
    expect(out).toContain("[SH-901 AC-2]");
    expect(reviewerCall(s)).toBeUndefined();
  });

  it.each(["Ручная", "Ревью", "Скрипт"])(
    "[SH-108 AC-10] next передаёт ревьюеру задачу без красного коммита с уровнем «%s»",
    (testLevel) => {
      const s = makeRepo([{ id: "SH-901", title: TITLE_FABRIKA, criteria: 1, testLevel }]);
      const started = runFactory(s, s.work, ["ready", "SH-901", "--foreground"]);
      expect(started.code).toBe(0);
      expect(codexCalls(s).map(({ args }) => args.at(-1)?.match(/Роль: (sh-[a-z-]+)/)?.[1])).toEqual(["sh-worker"]);

      const worktree = readTasks(s)["SH-901"]?.worktree as string;
      commitFiles(worktree, { "docs/example.md": "Ручная проверка\n" }, "docs: описание проверки");

      const { out } = runFactory(s, s.work, ["next", "SH-901"]);
      expect(out).not.toContain("в красном коммите");
      expect(reviewerCall(s)).toBeDefined();
    },
  );

  it("[SH-107 AC-15] next требует красный коммит при автоматическом критерии", () => {
    const s = happy();
    prepared(s);

    const { out } = runFactory(s, s.work, ["next", "SH-901"]);

    expect(out).toContain("нет красного коммита");
    expect(reviewerCall(s)).toBeUndefined();
  });

  it("[SH-107 AC-15] в красном коммите есть не-тестовые файлы → «доработать»", () => {
    const s = happy();
    const { worktree } = prepared(s);
    commitFiles(worktree, { "src/index.ts": "x", "tests/a.test.ts": "y" }, "красный");
    const { out } = runFactory(s, s.work, ["next", "SH-901"]);
    expect(out.trim().split("\n")[0]).toBe("доработать");
    expect(reviewerCall(s)).toBeUndefined();
  });

  it("[SH-107 AC-16] изменены проверки тестов после красного коммита → «доработать» и запуск sh-verifier", () => {
    const s = happy();
    const { worktree } = prepared(s);
    commitFiles(worktree, { "tests/a.test.ts": "it('x', () => {})" }, "красный");
    commitFiles(worktree, { "tests/a.test.ts": "it('x', () => { expect(1).toBe(1) })" }, "правка теста");
    const { out } = runFactory(s, s.work, ["next", "SH-901"]);
    expect(out.trim().split("\n")[0]).toBe("доработать");
    const verifier = codexCalls(s).find((c) => c.role === "sh-verifier");
    expect(verifier).toBeDefined();
    expect(reviewerCall(s)).toBeUndefined();
    runFactory(s, s.work, ["next", "SH-901"], { env: { FAKE_CODEX_RESULT: "ПРАВКИ ТЕСТОВ ПОДТВЕРЖДЕНЫ" } });
    expect(reviewerCall(s)).toBeDefined();
  });
});

describe("factory: next — ревьюер (SH-107)", () => {
  it("[SH-107 AC-17] ревьюер запускается фабрикой как codex exec с моделью, уровнем и правами", () => {
    const s = happy();
    const { worktree } = taskInWork(s);
    runFactory(s, s.work, ["next", "SH-901"], { env: { FAKE_CODEX_RESULT: "чисто" } });
    const reviewer = reviewerCall(s);
    expect(reviewer).toBeDefined();
    expect(reviewer!.args).toContain("exec");
    expect(reviewer!.args).toContain("--json");
    expect(reviewer!.args).toContain('sandbox_mode="read-only"');
    expect(reviewer!.args.some((a) => a.includes("sh-reviewer"))).toBe(true);
    expect(reviewer!.cwd).toBe(worktree);
  });

  it("[SH-107 AC-18] вердикт «блокирует» на 1-м круге: «доработать, замечания в файле X» и переход на 2-й круг", () => {
    const s = happy();
    const { worktree } = taskInWork(s, { round: 1 });
    const verdict = "блокирует: 2\n- блокирует: нарушено правило ТД §1\n- замечание: имя переменной";
    const { out } = runFactory(s, s.work, ["next", "SH-901"], { env: { FAKE_CODEX_RESULT: verdict } });
    expect(out.trim().split("\n")[0]).toContain("доработать");
    expect(out).toMatch(/замечания в файле/);
    expect(readTasks(s)["SH-901"]?.round).toBe(2);
    expect(readTasks(s)["SH-901"]?.remarks_count).toBe(2);
    expect(existsSync(join(worktree, "docs", "review-SH-901.md"))).toBe(true);
    runFactory(s, s.work, ["continue", "SH-901", "--foreground"]);
    expect(codexCalls(s).at(-1)?.args.at(-1)).toContain("docs/review-SH-901.md");
  });

  it("[SH-107 AC-19] вердикт «чисто»: создаётся PR", () => {
    const s = happy();
    taskInWork(s);
    const { out, calls } = runFactory(s, s.work, ["next", "SH-901"], { env: { FAKE_CODEX_RESULT: "чисто" } });
    expect(calls).toContain("gh pr create");
    expect(calls).toContain("--title SH-901: ");
    expect(readTasks(s)["SH-901"]?.pr_url).toBeTruthy();
    expect(out).toContain("PR");
  });

  it.each([
    ["невалидный формат ответа", { FAKE_CODEX_RAW: "not-json" }],
    ["ненулевой код процесса", { FAKE_CODEX_EXIT: "3" }],
    [
      "исчерпанный бюджет",
      {
        FAKE_CODEX_RAW: JSON.stringify({ type: "result", subtype: "error_max_budget_usd", is_error: true, result: "" }),
      },
    ],
  ])("[SH-107 AC-20] %s → «ошибка», а не «чисто»", (_name, env) => {
    const s = happy();
    taskInWork(s);
    const { out, calls } = runFactory(s, s.work, ["next", "SH-901"], { env });
    expect(out.trim().split("\n")[0]).toBe("ошибка");
    expect(out).not.toContain("чисто");
    expect(calls).not.toContain("gh pr create");
  });
});

describe("factory: next — CI и этапы (SH-107)", () => {
  it("[SH-107 AC-21] красный CI: «доработать» с логом ошибок", () => {
    const s = happy();
    const { worktree } = taskInWork(s);
    const reviewed = git(worktree, "rev-parse", "HEAD");
    const { out } = runFactory(s, s.work, ["next", "SH-901"], {
      env: { FAKE_CODEX_RESULT: "чисто", FAKE_GH_CHECKS: '{"state":"FAILURE","log":"сбой сборки"}' },
    });
    expect(out.trim().split("\n")[0]).toBe("доработать");
    expect(out).toMatch(/сбой сборки|FAILURE|ошиб/);
    commitFiles(worktree, { "src/fix.ts": "export const fix = true;" }, "исправление CI");
    const retry = runFactory(s, s.work, ["next", "SH-901"]);
    expect(retry.out).toContain("PR готов");
    const prompt = codexCalls(s)
      .find((call) => call.role === "sh-reviewer")
      ?.args.at(-1);
    expect(prompt).toContain(reviewed);
    expect(prompt).toMatch(/Последний отчёт: .*\d+-reviewer\.json/);
  });

  it("[SH-107 AC-22] зелёный CI: состояние «готов к ревью» и «PR готов, замечаний: N»", () => {
    const s = happy();
    taskInWork(s);
    const { out } = runFactory(s, s.work, ["next", "SH-901"], { env: { FAKE_CODEX_RESULT: "чисто" } });
    expect(out).toContain("PR готов");
    expect(out).toMatch(/замечаний:\s*\d+/);
    expect(readTasks(s)["SH-901"]?.stage).toContain("готов к ревью");
  });

  it("[SH-107 AC-23] первая строка — действие, вторая — фраза этапа; этап в state.json и показывается status", () => {
    const s = happy();
    prepared(s);
    commitRedGreen(join(s.work, ".claude/worktrees", BRANCH_901));
    const { out } = runFactory(s, s.work, ["next", "SH-901"], { env: { FAKE_PNPM_FAIL: "1" } });
    const lines = out.trim().split("\n");
    expect(lines[0]).toBe("доработать");
    expect(lines[1]).toBeTruthy();
    expect(lines[1]).not.toBe(lines[0]);
    expect(readTasks(s)["SH-901"]?.stage).toBe(lines[1]);
    const status = runFactory(s, s.work, ["status"]);
    expect(status.out).toContain(lines[1]);
  });

  it("[SH-107 AC-24] после правок владельца next проходит полный круг: DoD, ревьюер, обновление PR и новый CI", () => {
    const s = happy();
    const { worktree } = taskInWork(s, { prUrl: "https://github.com/x/y/pull/1" });
    commitFiles(
      worktree,
      { "src/add.ts": "export const add = (a: number, b: number): number => a + b + 1;\n" },
      "правки владельца",
    );
    const { out, calls } = runFactory(s, s.work, ["next", "SH-901"], { env: { FAKE_CODEX_RESULT: "чисто" } });
    expect(reviewerCall(s)).toBeDefined();
    expect(calls).toMatch(/gh pr (create|view|checks|merge)/);
    expect(out).toContain("PR готов");
  });
});

describe("factory: merge (SH-107)", () => {
  it("[SH-108 AC-6] не сливает коммит после одобренной вершины PR", () => {
    const s = happy();
    const { worktree } = taskInWork(s, { prUrl: "https://github.com/x/y/pull/1" });
    commitFiles(worktree, { "src/unreviewed.ts": "export const value = 1;\n" }, "непроверенная правка");
    const { code, out, calls } = runFactory(s, s.work, ["merge", "SH-901"]);
    expect(code).toBe(1);
    expect(out).toContain("вершина PR изменилась");
    expect(calls).not.toContain("gh pr merge");
  });

  it("[SH-108 AC-6] сохраняет игнорируемые локальные настройки после слияния", () => {
    const s = happy();
    const { worktree } = taskInWork(s, { prUrl: "https://github.com/x/y/pull/1" });
    const settings = join(worktree, ".env.local");
    const exclude = git(worktree, "rev-parse", "--path-format=absolute", "--git-path", "info/exclude");
    writeFileSync(exclude, "\n.env.local\n", { flag: "a" });
    writeFileSync(settings, "TEST_SETTING=fixture");
    const result = runFactory(s, s.work, ["merge", "SH-901"]);
    expect(result.code, result.out).toBe(0);
    expect(readFileSync(settings, "utf8")).toBe("TEST_SETTING=fixture");
    expect(branchesOf(s.work)).toContain(BRANCH_901);
  });

  it("[SH-108 AC-6] сохраняет задачу при drop во время работы next", async () => {
    const s = happy();
    const { worktree } = prepared(s);
    const dir = join(s.stateDir, "SH-901");
    mkdirSync(dir, { recursive: true });
    const { processStartedAt } = await factoryModule();
    writeFileSync(
      join(dir, "review-process.json"),
      JSON.stringify({ pid: process.pid, pid_started_at: processStartedAt(process.pid) }),
    );
    const result = runFactory(s, s.work, ["drop", "SH-901"], { input: "y\n" });
    expect(result.code).toBe(1);
    expect(result.out).toContain("уже выполняются");
    expect(readTasks(s)["SH-901"]).toBeDefined();
    expect(existsSync(worktree)).toBe(true);
  });

  it("[SH-108 AC-6] отклоняет вердикт после смены HEAD", () => {
    const s = happy();
    const { worktree } = taskInWork(s);
    const result = runFactory(s, s.work, ["next", "SH-901"], {
      env: { FAKE_ADVANCE_DURING_REVIEW: "1", FAKE_CODEX_RESULT: "блокирует: 1\nблокирует: к предыдущей версии" },
    });
    expect(result.code).toBe(1);
    expect(readTasks(s)["SH-901"]?.reason).not.toBe("блокирует");
    expect(existsSync(join(worktree, "docs/review-SH-901.md"))).toBe(false);
  });

  it("[SH-108 AC-6] отказывается отправлять посторонний коммит, появившийся при фиксации ретро", () => {
    const s = happy();
    const { worktree } = taskInWork(s, { prUrl: "https://github.com/x/y/pull/1" });
    const hooks = join(s.base, "hooks");
    mkdirSync(hooks);
    git(worktree, "config", "core.hooksPath", hooks);
    writeFileSync(
      join(hooks, "post-commit"),
      '#!/bin/sh\nnew=$(git commit-tree "HEAD^{tree}" -p HEAD -m "работа владельца") && git update-ref HEAD "$new"\n',
      { mode: 0o755 },
    );
    const result = runFactory(s, s.work, ["merge", "SH-901"]);
    expect(result.code).toBe(1);
    expect(result.calls).not.toContain("gh pr merge");
    expect(git(worktree, "log", "-1", "--format=%s")).toBe("работа владельца");
  });

  it.each(["add", "commit"])("[SH-108 AC-6] повтор слияния после остановки на git %s", (step) => {
    const s = happy();
    const { worktree } = taskInWork(s, { prUrl: "https://github.com/x/y/pull/1" });
    const approved = git(worktree, "rev-parse", "HEAD");
    const preload = join(s.base, "stop-merge.cjs");
    writeFileSync(
      preload,
      `const cp=require("node:child_process"); const run=cp.spawnSync;
cp.spawnSync=function(command,args,...rest) {
  const result=run.call(this,command,args,...rest);
  if(command==="git" && args.includes(${JSON.stringify(step)}) && !rest[0]?.env?.GIT_INDEX_FILE && args.includes("docs/process-retro.md") && result.status===0) process.exit(91);
  return result;
};require("node:module").syncBuiltinESMExports();`,
    );
    const first = runFactory(s, s.work, ["merge", "SH-901"], { env: { NODE_OPTIONS: "--require " + preload } });
    expect(first.code, first.out).toBe(91);
    const local = git(worktree, "rev-parse", "HEAD");
    if (step === "add") {
      expect(local).toBe(approved);
      const paused = runFactory(s, s.work, ["merge", "SH-901"], { input: "n\n", env: { FAKE_PR_HEAD: approved } });
      expect(paused.out).toContain("Карточка и ретро подготовлены");
      expect(paused.calls).not.toContain("gh pr merge");
      expect(codexCalls(s)).toHaveLength(0);
      expect(git(worktree, "rev-parse", "HEAD")).toBe(approved);
    } else expect(local).not.toBe(approved);
    const retry = runFactory(s, s.work, ["merge", "SH-901"], { input: "y\n", env: { FAKE_PR_HEAD: approved } });
    expect(retry.code, retry.out).toBe(0);
    expect(codexCalls(s).some((call) => call.role === "sh-retro")).toBe(false);
    expect(git(s.work, "rev-parse", "origin/main^")).toBe(approved);
    if (step === "commit") expect(git(s.work, "rev-parse", "origin/main")).toBe(local);
  });

  it("[SH-108 AC-6] сохраняет черновики владельца и включает в ретро предыдущие круги", () => {
    const s = happy();
    const { worktree } = taskInWork(s, { prUrl: "https://github.com/x/y/pull/1" });
    writeFileSync(join(worktree, "draft.md"), "черновик");
    git(worktree, "add", "draft.md");
    const dir = join(s.stateDir, "SH-901");
    mkdirSync(dir, { recursive: true });
    for (const [index, reason] of ["первое замечание", "второе замечание"].entries()) {
      writeFileSync(join(dir, `00${index + 1}-reviewer.json`), JSON.stringify({ result: `блокирует: 1\n${reason}` }));
    }
    const merged = runFactory(s, s.work, ["merge", "SH-901"]);
    expect(merged.code, merged.out).toBe(0);
    expect(
      codexCalls(s)
        .find((call) => call.role === "sh-retro")
        ?.args.at(-1),
    ).toMatch(/первое замечание[\s\S]*второе замечание/);
    expect(git(s.work, "ls-tree", "--name-only", "origin/main", "draft.md")).toBe("");
    expect(git(worktree, "diff", "--cached", "--name-only")).toBe("draft.md");
  });

  it("[SH-107 AC-25] зелёный CI: коммитит статус Merged и сливает PR squash", () => {
    const s = happy();
    taskInWork(s, { prUrl: "https://github.com/x/y/pull/1" });
    const { code, calls } = runFactory(s, s.work, ["merge", "SH-901"]);
    expect(code).toBe(0);
    expect(calls).toMatch(/gh pr merge/);
    expect(calls).toContain("--squash");
    expect(calls).toContain("--subject SH-901: ");
  });

  it("[SH-107 AC-26] после слияния удаляет ветку и worktree и подтягивает main в основной папке", () => {
    const s = happy();
    const { worktree } = taskInWork(s, { prUrl: "https://github.com/x/y/pull/1" });
    const { code } = runFactory(s, s.work, ["merge", "SH-901"]);
    expect(code).toBe(0);
    expect(branchesOf(s.work)).not.toContain(BRANCH_901);
    expect(existsSync(worktree)).toBe(false);
    expect(git(s.work, "rev-parse", "main")).toBe(git(s.work, "rev-parse", "origin/main"));
  });

  it.each([{ FAKE_WATCH_EXIT: "1" }, { FAKE_PR_STATE: "OPEN" }])(
    "[SH-108 AC-6] сохраняет worktree и ветку при остановке слияния %j",
    (env) => {
      const s = happy();
      const { worktree } = taskInWork(s, { prUrl: "https://github.com/x/y/pull/1" });
      const { code, calls } = runFactory(s, s.work, ["merge", "SH-901"], { env });
      expect(code).toBe(1);
      expect(calls).toContain(`--commit ${git(worktree, "rev-parse", "HEAD")}`);
      if (env.FAKE_WATCH_EXIT) expect(calls).not.toContain("gh pr merge");
      expect(branchesOf(s.work)).toContain(BRANCH_901);
    },
  );

  it("[SH-107 AC-27] красный или незавершённый CI: отказ без изменений", () => {
    const s = happy();
    taskInWork(s, { prUrl: "https://github.com/x/y/pull/1" });
    const before = snapshot(s);
    const { code, calls } = runFactory(s, s.work, ["merge", "SH-901"], {
      env: { FAKE_GH_CHECKS: '{"state":"FAILURE"}' },
    });
    expect(code).toBe(1);
    expect(calls).not.toContain("gh pr merge");
    expect(snapshot(s)).toEqual(before);
  });

  it("[SH-107 AC-39] запускает sh-retro на gpt-6.2-sol и коммитит запись в docs/process-retro.md", () => {
    const s = happy();
    taskInWork(s, { prUrl: "https://github.com/x/y/pull/1" });
    const entry = "## SH-901\n- Причина: неоднозначный критерий\n- Предложение: уточнить критерий";
    const { out } = runFactory(s, s.work, ["merge", "SH-901"], { env: { FAKE_CODEX_RESULT: entry } });
    const retro = codexCalls(s).find((c) => c.args.includes("gpt-6.2-sol") && c.role === "sh-retro");
    expect(retro).toBeDefined();
    expect(retro!.args).toContain("exec");
    expect(retro!.args).toContain('sandbox_mode="read-only"');
    expect(git(s.work, "show", "origin/main:docs/process-retro.md")).toContain("неоднозначный критерий");
    expect(out).toMatch(/gh pr merge/);
  });

  it("[SH-107 AC-40] печатает строку с токенами; state имеет разбивку по агентам", () => {
    const s = happy();
    taskInWork(s, { prUrl: "https://github.com/x/y/pull/1" });
    const { out } = runFactory(s, s.work, ["merge", "SH-901"], {
      env: {
        FAKE_CODEX_RESULT: "## SH-901\n- Причина: x",
        FAKE_CODEX_INPUT: "1000",
        FAKE_CODEX_OUTPUT: "200",
        FAKE_CODEX_REASONING: "300",
      },
    });
    expect(out).toMatch(/токен/i);
    expect(out).toContain("input 1000");
    const stateText = readFileSync(stateFileOf(s), "utf8");
    for (const agent of ["worker", "verifier", "reviewer", "retro"]) expect(stateText).toContain(agent);
  });
});

describe("factory: запасной вариант и удаление close-task (SH-107)", () => {
  it("[SH-107 AC-34] package.json не имеет close-task, scripts/close-task.mjs не существует", () => {
    const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
    expect(pkg.scripts?.["close-task"]).toBeUndefined();
    expect(existsSync(join(repoRoot, "scripts/close-task.mjs"))).toBe(false);
  });

  it("[SH-107 AC-35] запасной run запускает воркера через codex exec, а не claude", () => {
    const s = happy();
    const { code } = runFactory(s, s.work, ["run", "SH-901"]);
    expect(code).toBe(0);
    expect(codexCalls(s).length).toBeGreaterThan(0);
    expect(codexCalls(s)[0]?.args).toContain("exec");
    expect(claudeCalls(s)).toHaveLength(0);
  });
});
