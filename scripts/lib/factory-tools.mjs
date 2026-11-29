// Права воркера, который фабрика запускает через `claude -p` (docs/process.md §7.1, ADR 0010).
// Правило записано в формате Claude Code: имя инструмента (`Grep`), правило пути (`Edit(//abs/**)`)
// или `Bash(<префикс команды>:*)`. Фабрика передаёт списки аргументами --allowedTools и --disallowedTools;
// режим dontAsk отказывает во всём, чего нет в разрешённых правилах. Запрет сильнее разрешения.

import { existsSync, realpathSync } from "node:fs";
import { resolve } from "node:path";

// Подкоманды git, которые советует .claude/agents/sh-worker.md. Push намеренно не входит: пушит сессия задачи.
// `mv`, `rm` и `restore` нужны, чтобы переименовать или удалить файл и откатить свою правку: инструменты Edit и Write этого не умеют.
// `rm` и `mv` работают только с файлами под git, `restore` не выходит за worktree.
const GIT = [
  "add",
  "commit",
  "status",
  "log",
  "diff",
  "show",
  "switch",
  "branch",
  "rev-parse",
  "fetch",
  "merge-base",
  "mv",
  "rm",
  "restore",
];

// Скрипты pnpm из package.json, которые нужны воркеру. `pnpm exec` и `pnpm dlx` общим правилом не разрешены:
// через них запускается любая программа, в том числе git push и curl.
const PNPM = [
  "verify",
  "check",
  "test",
  "test:api",
  "test:e2e",
  "format",
  "ac:check",
  "db:up",
  "db:check",
  "db:reset-test",
  "gen:openapi",
  "gen:client",
  "gen:client:check",
  "install --frozen-lockfile",
  "exec vitest",
  "exec biome",
  "exec tsc",
  // Через `--filter` разрешены только перечисленные скрипты: общее правило `pnpm --filter` пропустило бы `exec`.
  "--filter @studhub/api db:generate",
  "--filter @studhub/api db:migrate",
  "--filter @studhub/web build",
  "--filter @studhub/admin build",
];

// Подкоманды docker для задач про образ и деплой: собрать образ, запустить контейнер, проверить его, убрать за собой.
// Опасные флаги запрещены ниже (DOCKER_DENIED): через них контейнер видит файлы хозяина или читает `.env`.
const DOCKER = ["compose", "build", "run", "exec", "logs", "ps", "inspect", "stop", "rm"];

// Префиксы команд Bash: скрипты проекта, чтение файлов и каталогов, Backlog.md, docker, git.
// `cat` не входит: файлы читает инструмент Read, а он ограничен worktree и не читает `.env`.
// Проверено живыми пробами (claude 2.1.325): `dontAsk` отклоняет составную команду, если любая часть не подходит под правила,
// а также формы `$'…'` и `$?`; многострочный текст в кавычках, `2>&1` и конвейер в `tail` проходят.
// `head` и `tail` нужны после `|` (например, `pnpm verify | tail -n 40`). Поиск делает инструмент Grep: `grep -r` обходит
// каталог и читает `.env` мимо запретов Read, а запретить его по шаблону нельзя (флаги стоят где угодно).
const BASH = [
  ...PNPM.map((script) => `pnpm ${script}`),
  "node scripts/task.mjs",
  "node scripts/doc.mjs",
  "node scripts/check-ac-coverage.mjs",
  "node scripts/verify.mjs",
  "backlog task",
  "ls",
  "head",
  "tail",
  "wc",
  "mkdir",
  ...DOCKER.map((sub) => `docker ${sub}`),
  ...GIT.map((sub) => `git ${sub}`),
];

// Правила команд Bash. Правила файловых инструментов зависят от worktree: см. workerAllowed.
export const WORKER_ALLOWED = [...BASH.map((prefix) => `Bash(${prefix}:*)`)];

// Файлы окружения и секретов: воркер их не читает и не пишет (CLAUDE.md: `.env` агент не читает).
// `.env.example` не входит: в нём нет секретов, воркер может его читать и править.
const SECRET_PATHS = [
  "**/.env",
  "**/.env.local",
  "**/.env.*.local",
  "**/.env.production",
  "**/.env.development",
  "**/.env.test",
  "**/*.pem",
  "**/id_rsa*",
];

// Флаги docker, которые открывают контейнеру файлы хозяина, повышают его права или передают ему `.env` мимо запретов Read.
// Шаблон `Bash(docker * -v*)` ловит и `-v /host:/c`, и `-v/host:/c`; `--volume*` ловит и `--volumes-from`.
// `--pid` сужен до форм `--pid=…` и `--pid …`, чтобы не запрещать безобидный `--pids-limit`.
const DOCKER_DENIED = [
  "-v*",
  "--volume*",
  "--mount*",
  "--privileged*",
  "--env-file*",
  "--pid=*",
  "--pid *",
  "--cap-add*",
  "--device*",
].map((flag) => `Bash(docker * ${flag})`);

// Запрещено всегда: публикация, сеть, чужие программы через pnpm, секреты. Запрет сильнее разрешения.
// Правила `Bash(* .env*)` ловят `tail .env`, `grep x .env.local`, `head -n 5 ./.env`: у них шаблон со звёздочкой.
export const WORKER_DISALLOWED = [
  ...[
    "git push",
    "gh",
    "curl",
    "rm -rf",
    "pnpm dlx",
    "pnpm exec git",
    "pnpm exec gh",
    "pnpm exec curl",
    "grep",
    "egrep",
    "fgrep",
    "rg",
  ].map((prefix) => `Bash(${prefix}:*)`),
  "Bash(* .env*)",
  "Bash(* */.env*)",
  ...DOCKER_DENIED,
  ...SECRET_PATHS.flatMap((path) => [`Read(${path})`, `Edit(${path})`]),
];

// Лимит стоимости одного запуска воркера, USD (--max-budget-usd). Значение предварительное: у него нет данных
// о стоимости реальных задач; поправить после AC-17. Переопределяет переменная окружения FACTORY_WORKER_BUDGET_USD.
export const WORKER_BUDGET_USD = 10;

// Лимит времени одного запуска воркера, минуты. Значение предварительное. Переопределяет FACTORY_WORKER_TIMEOUT_MIN.
export const WORKER_TIMEOUT_MIN = 180;

function positiveNumber(env, name, fallback) {
  const raw = env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0)
    throw new Error(`${name}: ожидается положительное число, получено «${raw}»`);
  return value;
}

export const workerBudgetUsd = (env = process.env) =>
  positiveNumber(env, "FACTORY_WORKER_BUDGET_USD", WORKER_BUDGET_USD);

export const workerTimeoutMs = (env = process.env) =>
  Math.round(positiveNumber(env, "FACTORY_WORKER_TIMEOUT_MIN", WORKER_TIMEOUT_MIN) * 60_000);

// Шаблон пути для правил Read и Edit: `//` и абсолютный путь worktree. Запятая в пути сломала бы список через запятую.
export function worktreeGlob(worktree) {
  const absolute = resolve(existsSync(worktree) ? realpathSync(worktree) : worktree);
  if (absolute.includes(",")) throw new Error(`в пути worktree запятая, правила воркера не построить: ${absolute}`);
  return `/${absolute}/**`;
}

// Разрешённые правила воркера для worktree: чтение, поиск и запись файлов только внутри него.
// Проверено живым запуском claude 2.1.325: `Read`, `Edit`, `Write`, `Grep` и `Glob` с таким шаблоном пускают
// внутрь worktree и отказывают снаружи. Без шаблона `Grep` и `Glob` ищут по любому пути.
export function workerAllowed(worktree) {
  const glob = worktreeGlob(worktree);
  return ["Read", "Edit", "Write", "Grep", "Glob"].map((tool) => `${tool}(${glob})`).concat(WORKER_ALLOWED);
}

// SH-107: известные значения поля «Права» и их раскрытие в правила разрешений поверх базового набора.
// «docker» повторяет подкоманды из WORKER_ALLOWED отдельной группой: так карточка явно запрашивает право,
// которое штаб и фабрика могут сверить с правилами.
export const RIGHTS = {
  docker: DOCKER.map((sub) => `Bash(docker ${sub}:*)`),
};
export const KNOWN_RIGHTS = Object.keys(RIGHTS);

// Правила разрешений, которые даёт список «Права» задачи.
export function rightsAllowed(rights = []) {
  return rights.flatMap((right) => RIGHTS[right] ?? []);
}

// SH-107: роли фабрики и их модели/уровни/режим прав (docs/process.md §7.1, ADR 0011).
// sh-worker берёт модель и уровень из полей задачи «Модель» (pro → deepseek-v4-pro + high, flash → deepseek-flash):
// вызов агента передаёт их явно через opts.
const ROLE_CONFIG = {
  "sh-reviewer": { model: "deepseek-v4-pro", effort: "max", readOnly: true },
  "sh-verifier": { model: "deepseek-flash", readOnly: true },
  "sh-retro": { model: "deepseek-flash", readOnly: true },
  // SH-108: красные тесты пишет sh-red-tests на flash; ему нужна запись (workspace-write).
  "sh-red-tests": { model: "deepseek-flash", readOnly: false },
  "sh-worker": { readOnly: false },
};

// Логическая спецификация запуска агента через `dsh headless`. Модель и уровень кладутся в args как
// логические `--model <model>` и `--effort <effort>`: их разбирают тесты и функция запуска, которая
// материализует их в `--patch`-файл. prompt по умолчанию — имя роли.
export function agentInvocation(role, opts = {}) {
  const config = ROLE_CONFIG[role];
  if (!config) throw new Error(`неизвестная роль: ${role}`);
  const model = opts.model ?? config.model;
  const effort = opts.effort ?? config.effort;
  const args = [
    "headless",
    "--json",
    "--session-id",
    opts.sessionId ?? "",
    "--permission-mode",
    config.readOnly ? "read-only" : "workspace-write",
  ];
  if (model) args.push("--model", model);
  if (effort) args.push("--effort", effort);
  return { command: "dsh", args, prompt: opts.prompt ?? role };
}

// SH-107: цены моделей в юанях за 1 млн токенов (вход и выход). Значения предварительные.
export const MODEL_PRICE_CNY_PER_MTOK = {
  "deepseek-v4-pro": { input: 4, output: 16 },
  "deepseek-flash": { input: 0.5, output: 2 },
};

// Правило-имя инструмента (`Grep`) подходит, если `command` равна имени. Правило `Bash(<префикс>:*)` подходит,
// если команда начинается с префикса, а дальше идёт конец строки или пробел: `Bash(ls:*)` — к `ls -la`, не к `lsof`.
// Правило `Bash(<шаблон>)` со звёздочкой подходит, если вся команда подходит к шаблону (`*` — любая строка).
export function matchesRule(rule, command) {
  const prefixRule = /^Bash\((.*):\*\)$/.exec(rule);
  if (prefixRule) return command === prefixRule[1] || command.startsWith(`${prefixRule[1]} `);
  const wildcard = /^Bash\((.*\*.*)\)$/.exec(rule);
  if (!wildcard) return rule === command;
  const source = wildcard[1].split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(`^${source.join(".*")}$`).test(command);
}
