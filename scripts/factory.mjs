#!/usr/bin/env node
// Фабрика-оркестратор (ADR 0011, docs/process.md §7.1). Скрипт без модели: правила выполняет код.
// Запускается из любой папки клона; основная папка берётся из первой записи `git worktree list --porcelain`.
// Команды:
//   ready SH-NNN    выбор и проверка задачи, ветка, worktree, права и модель воркера, бриф подсессии
//   next SH-NNN     проверки DoD, ревьюер, push, PR, ожидание CI
//   merge SH-NNN    после добра владельца: ретро, статус Merged, squash-слияние, уборка
//   status          текущий этап каждой задачи
// Запасной вариант (ADR 0010): run/answer/continue/drop/list и сводка без аргументов. Запуск агентов — `codex exec`.
// Состояние: scripts/lib/factory-state.mjs. Права и роли: scripts/lib/factory-tools.mjs. Окружение: scripts/lib/local-env.mjs.
// Коды выхода: 0 — команда выполнена; 1 — задача не запущена/не слита; 2 — неверный вызов.
import { execFile, spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { levelNeedsLabel, parseTask, readTasks } from "./lib/backlog-task.mjs";
import { AgentCommitRejected, finishAgentCommit, prepareAgentTree } from "./lib/factory-agent-commit.mjs";
import { assertFactoryHooks, factoryHookArgs } from "./lib/factory-codex-hooks.mjs";
import { changedPaths, fileVersion, savedVersions } from "./lib/factory-drafts.mjs";
import {
  createTask,
  logLine,
  readState,
  removeTask,
  STAGES_RUNNING,
  STAGES_WAIT_OWNER,
  StateBusyError,
  setStage,
  stateDir,
  updateTask,
  withTaskRunLock,
} from "./lib/factory-state.mjs";
import {
  agentInvocation,
  rightsAllowed,
  WORKER_DISALLOWED,
  workerAllowed,
  workerTimeoutMs,
} from "./lib/factory-tools.mjs";
import { listWorktrees, tryGit } from "./lib/git.mjs";
import { readLocalEnv } from "./lib/local-env.mjs";

const TARGET = "origin/main";
const CHECK_SPEC = fileURLToPath(new URL("./check-spec.mjs", import.meta.url));
const SLUG_MAX = 30;
const SLUG_WORDS = 3;
const INSTALL_TAIL = 20;
const FACTORY = fileURLToPath(import.meta.url);
const MAX_LIVE = 2;
const START_WAIT_SECONDS = 15;
const REPLY_MAX_BUFFER = 256 * 1024 * 1024;

const TRANSLIT = {
  а: "a",
  б: "b",
  в: "v",
  г: "g",
  д: "d",
  е: "e",
  ё: "e",
  ж: "zh",
  з: "z",
  и: "i",
  й: "y",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "kh",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "shch",
  ы: "y",
  э: "e",
  ю: "yu",
  я: "ya",
  ъ: "",
  ь: "",
};

// Slug ветки из названия задачи: транслитерация, первые три слова, длина не больше 30.
export function slugify(title) {
  const words = [];
  let word = "";
  for (const char of String(title).toLowerCase()) {
    if (Object.hasOwn(TRANSLIT, char)) word += TRANSLIT[char];
    else if (/[a-z0-9]/.test(char)) word += char;
    else {
      if (word) words.push(word);
      word = "";
    }
  }
  if (word) words.push(word);
  const picked = words.slice(0, SLUG_WORDS);
  while (picked.length > 1 && picked.join("-").length > SLUG_MAX) picked.pop();
  const slug = picked.join("-").slice(0, SLUG_MAX).replace(/-+$/, "");
  return slug === "" ? "task" : slug;
}

const oneLine = (text) =>
  String(text ?? "")
    .trim()
    .split("\n")[0]
    .trim();

// Каталоги задач в origin/main. Кандидаты берутся только из первого; остальные нужны, чтобы определить статус зависимости.
const TASK_DIR = "backlog/tasks/";
const ARCHIVE_DIRS = ["backlog/archive/tasks/", "backlog/completed/"];

// Задачи из каталога dir в origin/main: файлы читаются через git, рабочая папка не участвует.
// Каталога нет в origin/main: это не ошибка, список пуст.
function readOriginTasks(dir) {
  const listed = tryGit(["ls-tree", "-z", "--name-only", TARGET, dir]);
  if (!listed.ok) return [];
  return listed.stdout
    .split("\0")
    .filter((path) => path.endsWith(".md"))
    .map((path) => {
      const shown = tryGit(["show", `${TARGET}:${path}`]);
      return shown.ok ? { ...parseTask(shown.stdout), file: path } : null;
    })
    .filter((task) => task?.id);
}

// Ветки, worktree и записи фабрики, по которым видно, что задачу уже начали.
function readContext() {
  const refs = tryGit(["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes/origin"]);
  const local = [];
  const origin = [];
  for (const ref of refs.stdout.split("\n")) {
    if (ref.startsWith("refs/heads/")) local.push(ref.slice("refs/heads/".length));
    else if (ref.startsWith("refs/remotes/origin/")) origin.push(ref.slice("refs/remotes/".length));
  }
  const worktrees = listWorktrees().filter((tree) => tree.branch);
  return { local, origin, worktrees, records: readState().tasks };
}

const taskBranches = (names, id) =>
  names.filter((name) => name.replace(/^origin\//, "").startsWith(`${id.toLowerCase()}-`));

// Причины, по которым задачу нельзя запустить. Пустой список — кандидат. waiting: Ready, но ждёт зависимость.
function blockers(task, statuses, context) {
  if (task.status !== "Ready")
    return { reasons: [`статус ${task.status || "не указан"}, нужен Ready`], waiting: false };
  const reasons = [];
  const pending = task.dependencies.filter((id) => statuses.get(id) !== "Done");
  const started = [];
  for (const name of taskBranches(context.local, task.id)) started.push(`есть ветка ${name}`);
  for (const name of taskBranches(context.origin, task.id)) started.push(`есть ветка ${name}`);
  for (const tree of context.worktrees)
    if (taskBranches([tree.branch], task.id).length > 0) started.push(`есть worktree ${tree.path}`);
  const record = context.records[task.id];
  if (record && record.stage !== "подготовлена") started.push(`есть запись фабрики на этапе «${record.stage}»`);
  if (pending.length > 0) reasons.push(`зависимость ${pending.join(", ")} не в Done`);
  reasons.push(...started);
  const alreadyStarted = started.length > 0 || Boolean(record);
  return { reasons, waiting: pending.length > 0 && !alreadyStarted };
}

// Время старта процесса в ISO (точность до секунды), по `ps -o lstart=`. Нет процесса или нет ps — пустая строка.
export function processStartedAt(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return "";
  const result = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], {
    encoding: "utf8",
    env: { ...process.env, LC_ALL: "C" },
  });
  if (result.error || result.status !== 0) return "";
  const time = new Date(result.stdout.trim());
  return Number.isNaN(time.getTime()) ? "" : time.toISOString();
}

// Процесс записи жив: pid есть, время старта записано и совпадает с временем старта процесса с этим pid.
// Совпадение отсекает чужой процесс, который получил тот же pid после перезапуска системы.
export function isAlive(record) {
  const pid = record?.pid;
  if (!Number.isInteger(pid) || pid <= 0 || !record.pid_started_at) return false;
  return processStartedAt(pid) === record.pid_started_at;
}

const reasonOf = (error) => (error instanceof Error ? error.message : String(error));

// Первая непустая строка текста после обрезки пробелов.
const firstLine = (text) =>
  String(text)
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "") ?? "";

const TAGGED = /^(ГОТОВО|СТОП|ЗАМЕЧАНИЯ) (SH-\d+)/;

// Этап и причина по тексту `result`: первая непустая строка сверяется с ID задачи.
function classifyResult(result, taskId) {
  const line = firstLine(result);
  if (line === `ГОТОВО ${taskId}`) return { stage: "готово", reason: "" };
  if (line.startsWith(`СТОП ${taskId}:`)) return { stage: "стоп", reason: line };
  // `ЗАМЕЧАНИЯ SH-NNN` — вопрос владельцу о попутных замечаниях, владелец отвечает на него как на `СТОП`.
  if (line === `ЗАМЕЧАНИЯ ${taskId}`) return { stage: "стоп", reason: line };
  const tagged = TAGGED.exec(line);
  if (tagged && tagged[2] !== taskId) return { stage: "ошибка", reason: "чужой ID" };
  return { stage: "ошибка", reason: "неизвестный ответ" };
}

// Разбор ответа агента без модели. error — ошибка запуска процесса (нет Codex в PATH и т. п.).
// Сначала проверяются причины ошибки по порядку, `result` разбирается, только если ни одна не сработала.
// Токены и session_id берутся из валидного JSON при любой причине.
export function parseWorkerReply({ stdout, code = 0, error, taskId, sessionId }) {
  let json = null;
  try {
    const parsed = JSON.parse(String(stdout ?? ""));
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) json = parsed;
  } catch {
    // Невалидный JSON: json остаётся null.
  }
  const tokens = {
    input: Number(json?.usage?.input_tokens ?? 0),
    output: Number(json?.usage?.output_tokens ?? 0),
    reasoning: Number(json?.usage?.reasoning_tokens ?? 0),
  };
  const base = {
    tokens,
    sessionReady: json !== null && json.session_id === sessionId,
  };
  const failed = (reason) => ({ stage: "ошибка", reason, ...base });

  if (error) return failed(`Codex не запустился: ${reasonOf(error)}`);
  if (json === null) return failed("невалидный JSON");
  if (typeof json.subtype === "string" && json.subtype.startsWith("error"))
    return failed(`ошибка Codex: ${json.subtype}`);
  if (json.is_error === true) return failed("is_error");
  if (code !== 0) return failed(`код ${code}`);
  if (typeof json.result !== "string") return failed("нет result");
  return { ...classifyResult(json.result, taskId), ...base };
}

// Пишет результат разбора в запись: этап и reason, токены воркера прибавляются,
// session_ready только поднимается. pid и pid_started_at не трогает.
export function applyWorkerReply(id, reply, fields = {}) {
  return setStage(id, reply.stage, reply.reason, (task) => ({
    ...fields,
    tokens: {
      ...task.tokens,
      worker: {
        input: (task.tokens?.worker?.input ?? 0) + (Number(reply.tokens?.input) || 0),
        output: (task.tokens?.worker?.output ?? 0) + (Number(reply.tokens?.output) || 0),
        reasoning: (task.tokens?.worker?.reasoning ?? 0) + (Number(reply.tokens?.reasoning) || 0),
      },
    },
    session_ready: task.session_ready || reply.sessionReady === true,
  }));
}

function nextReplyName(dir, role) {
  const numbers = readdirSync(dir)
    .map((name) => /^(\d+)-.+\.json$/.exec(name))
    .filter(Boolean)
    .map((match) => Number(match[1]));
  return `${String(Math.max(0, ...numbers) + 1).padStart(3, "0")}-${role}.json`;
}

// Невалидный stdout сохраняется как есть. Возвращает путь файла.
export function saveReply(id, role, stdout) {
  const dir = join(stateDir(), id);
  mkdirSync(dir, { recursive: true });
  for (;;) {
    const file = join(dir, nextReplyName(dir, role));
    try {
      writeFileSync(file, stdout ?? "", { flag: "wx" });
      return file;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Запуск агентов через `codex exec`.

const valueAfter = (args, flag) => {
  const index = args.indexOf(flag);
  return index === -1 ? undefined : args[index + 1];
};

function runAgent(id, invocation, { worktree, primaryFolder, role, resumeSession }) {
  const writes = role === "sh-worker" || role === "sh-red-tests";
  const env = {
    ...process.env,
    ...readLocalEnv(primaryFolder),
    ...readLocalEnv(worktree),
    STUDHUB_FACTORY_ROLE: role,
    ...(writes ? { STUDHUB_FACTORY_TASK_ID: id } : {}),
    STUDHUB_FACTORY_WORKTREE: worktree,
  };
  const fast = valueAfter(invocation.args, "--model") === "gpt-6.2-sol";
  const model = valueAfter(invocation.args, "--model");
  const effort = valueAfter(invocation.args, "--effort") ?? (role === "sh-red-tests" ? "medium" : "low");
  const sandbox = valueAfter(invocation.args, "--permission-mode");
  const args = ["-a", "never"];
  if (writes || role === "sh-verifier") {
    assertFactoryHooks(invocation.command, worktree);
    args.push(...factoryHookArgs());
  }
  args.push("exec");
  if (resumeSession) args.push("resume");
  args.push("--json", "--model", model, "-c", `model_reasoning_effort="${effort}"`);
  if (fast) args.push("-c", 'service_tier="priority"');
  args.push("-c", `sandbox_mode="${sandbox}"`);
  if (sandbox === "workspace-write") args.push("-c", "sandbox_workspace_write.writable_roots=[]");
  if (role !== "sh-worker") args.push("--ephemeral");
  if (resumeSession) args.push(resumeSession);
  const instructions = readFileSync(new URL(`../.claude/agents/${role}.md`, import.meta.url), "utf8").replace(
    /^---\r?\n[\s\S]*?\r?\n---\r?\n/,
    "",
  );
  args.push(
    `Следуй инструкциям роли ниже. Тебя запустила фабрика через Codex. Роль: ${role}.\n\n${instructions}\n\n${invocation.prompt}`,
  );
  logLine(id, `codex exec: ${role}, ${model}, ${effort}`);
  const options = {
    cwd: worktree,
    env,
    encoding: "utf8",
    maxBuffer: REPLY_MAX_BUFFER,
    timeout: workerTimeoutMs(),
  };
  if (!writes) {
    const result = spawnSync(invocation.command, args, { ...options, stdio: ["ignore", "pipe", "pipe"] });
    return codexResult(result, resumeSession);
  }

  return new Promise((resolve, reject) => {
    const child = execFile(invocation.command, args, options, (error, stdout, stderr) => {
      if (error && !child.pid) return reject(error);
      const status = error ? (typeof error.code === "number" ? error.code : null) : 0;
      const failure =
        error?.killed && !error.code ? Object.assign(new Error("таймаут Codex"), { code: "ETIMEDOUT" }) : error;
      resolve(codexResult({ stdout, stderr, status, error: status === null ? failure : undefined }, resumeSession));
    });
    child.stdin.end();
    try {
      if (child.pid)
        updateTask(id, {
          agent_process: { pid: child.pid, pid_started_at: processStartedAt(child.pid), role },
          reason: role === "sh-red-tests" ? "запущен агент красных тестов" : "воркер запущен",
        });
    } catch (error) {
      child.kill();
      reject(error);
    }
  });
}

function codexResult(result, resumeSession) {
  let message;
  let usage;
  let sessionId = resumeSession;
  let failure;
  for (const line of (result.stdout ?? "").split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      const event = JSON.parse(line);
      if (event.type === "thread.started") sessionId = event.thread_id;
      if (event.type === "item.completed" && event.item?.type === "agent_message") message = event.item.text;
      if (event.type === "turn.completed" && event.usage) {
        usage = { ...event.usage, reasoning_tokens: event.usage.reasoning_output_tokens ?? 0 };
      }
      if (event.type === "turn.failed") failure = event.error?.message;
    } catch {
      // Пропускаем диагностические строки вне протокола событий Codex.
    }
  }
  const error =
    result.error ??
    (result.status !== 0
      ? new Error(failure || firstLine(result.stderr) || `codex exec: код ${result.status}`)
      : undefined);
  const reply =
    usage && typeof message === "string" ? JSON.stringify({ result: message, usage, session_id: sessionId }) : "";
  return {
    stdout: error ? (result.stdout ?? "") : reply,
    stderr: result.stderr ?? "",
    code: result.status,
    error,
    sessionId,
  };
}

// Приводит ответ процесса к результату этапа и статистике.
function parseAgentReply({ stdout, code = 0, error }) {
  let json = null;
  try {
    const parsed = JSON.parse(String(stdout ?? ""));
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) json = parsed;
  } catch {
    // Невалидный JSON.
  }
  const usage = {
    input: Number(json?.usage?.input_tokens ?? 0),
    output: Number(json?.usage?.output_tokens ?? 0),
    reasoning: Number(json?.usage?.reasoning_tokens ?? 0),
  };
  if (error)
    return {
      ok: false,
      reason: reasonOf(error),
      usage,
    };
  if (json === null) return { ok: false, reason: "невалидный JSON", usage };
  if (typeof json.subtype === "string" && json.subtype.startsWith("error"))
    return { ok: false, reason: `ошибка Codex: ${json.subtype}`, usage };
  if (json.is_error === true) return { ok: false, reason: "is_error", usage };
  if (code !== 0) return { ok: false, reason: `код ${code}`, usage };
  if (typeof json.result !== "string") return { ok: false, reason: "нет result", usage };
  return { ok: true, result: json.result, usage };
}

// Прибавляет токены агента к разбивке записи.
function addTokens(id, agent, usage) {
  updateTask(id, (task) => ({
    tokens: {
      ...task.tokens,
      [agent]: {
        input: (task.tokens?.[agent]?.input ?? 0) + (Number(usage.input) || 0),
        output: (task.tokens?.[agent]?.output ?? 0) + (Number(usage.output) || 0),
        reasoning: (task.tokens?.[agent]?.reasoning ?? 0) + (Number(usage.reasoning) || 0),
      },
    },
  }));
}

// Модель и уровень воркера из поля «Модель» задачи: pro → gpt-6.2-astra + high, flash → gpt-6.2-sol.
const workerModel = (model) => (model === "flash" ? "gpt-6.2-sol" : "gpt-6.2-astra");
const workerEffortFor = (model) => (model === "flash" ? undefined : "high");

const modelName = (model) => workerModel(model);

// ---------------------------------------------------------------------------------------------------------------
// Уведомления macOS и живучесть фоновых процессов.

const DEAD_REASON = "процесс завершился без ответа";
const NOTIFY_MAX = 100;
const NOTIFY_SCRIPT = [
  "-e",
  "on run argv",
  "-e",
  'display notification (item 1 of argv) with title "Фабрика"',
  "-e",
  "end run",
];

// Уведомление macOS, когда задача перешла на этап, который ждёт владельца. Текст идёт отдельным аргументом osascript.
function notify(id, stage, reason) {
  if (!STAGES_WAIT_OWNER.includes(stage)) return;
  const detail = stage === "стоп" ? firstLine(reason) : String(reason ?? "").trim();
  const text = Array.from([`${id} · ${stage}`, detail].filter(Boolean).join(" · "))
    .slice(0, NOTIFY_MAX)
    .join("");
  const result = spawnSync("osascript", [...NOTIFY_SCRIPT, text], { stdio: "ignore", timeout: 10_000 });
  if (!result.error && result.status === 0) return;
  try {
    logLine(id, `уведомление: ${text}`);
  } catch {
    // Журнал недоступен.
  }
}

// Ставит этап и шлёт уведомление, если этап ждёт владельца.
function moveStage(id, stage, reason, extra) {
  const task = setStage(id, stage, reason, extra);
  notify(id, stage, reason);
  return task;
}

class Skip extends Error {}

// Задача на этапе, где работает процесс, а процесс не жив: этап «ошибка» с причиной и уведомление.
function markDeadWorkers() {
  for (const record of Object.values(readState().tasks)) {
    if (!STAGES_RUNNING.includes(record.stage) || isAlive(record)) continue;
    try {
      const reason = record.agent_result
        ? `процесс остановился при приёме результата этапа «${record.agent_result.phase === "red" ? "красные тесты" : "реализация"}». Ответ и правки сохранены`
        : DEAD_REASON;
      moveStage(record.id, "ошибка", reason, (current) => {
        if (!STAGES_RUNNING.includes(current.stage) || isAlive(current)) throw new Skip();
        return { pid: null, pid_started_at: "" };
      });
    } catch (error) {
      if (!(error instanceof Skip)) throw error;
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Запасной вариант: run/answer/continue — воркер в фоне через codex exec.

const MODES = {
  start: { from: "подготовлена", command: "_worker" },
  answer: { from: "стоп", command: "_answer" },
  continue: { from: "ошибка", command: "_continue" },
};

// Логическая спецификация вызова воркера. resume — продолжение сессии записи (--session-id уже задан).
function workerInvocation(record, mode, resume) {
  let prompt = resume ? `Продолжение ${record.id}.` : `Новый старт ${record.id}. Ветка: ${record.branch}.`;
  if (record.owner_answer) {
    if (!resume)
      prompt += ` Прочитай карточку ${record.id} и продолжи с текущих файлов. Вопрос: ${record.owner_answer.question}`;
    prompt += ` Ответ владельца: ${record.owner_answer.text}`;
  }
  if (mode.review) prompt += ` Исправь замечания из docs/review-${record.id}.md.`;
  if (["проверки DoD", "красный коммит", "CI"].includes(mode.stage ?? ""))
    prompt += ` Исправь причину остановки на этапе ${mode.stage}: ${mode.reason}.`;
  else if (mode.kind === "continue" && mode.reason) prompt += ` Предыдущая остановка фабрики: ${mode.reason}.`;
  return agentInvocation("sh-worker", {
    sessionId: record.session_id,
    model: workerModel(record.model),
    effort: workerEffortFor(record.model),
    prompt: `${prompt} (sh-worker)`,
  });
}

// Отказ занять задачу: этап не «подготовлена», живой pid или лимит живых процессов.
class ClaimError extends Error {}

// Переводит запись в «в работе» с pid и временем старта этого процесса. Новый session_id получают новый старт
// и повтор без готовой сессии; продолжение оставляет session_id записи.
function canResumeReview(record, kind) {
  return (
    kind === "continue" &&
    ((record.stage === "ревью" && record.reason === "блокирует") ||
      ["проверки DoD", "красный коммит", "CI"].includes(record.stage))
  );
}

// Отметки старых правил обнаружения тестов требуют повторной сверки первого коммита.
const RED_CHECK_VERSION = 2;

function redCheckIsCurrent(record) {
  if (
    record.red_check_version !== RED_CHECK_VERSION ||
    !record.red_card_base ||
    !tryGit(["-C", record.worktree, "merge-base", "--is-ancestor", record.red_card_base, "HEAD"]).ok
  )
    return false;
  const task = readTasks(record.worktree).find(({ id }) => id === record.id);
  return Boolean(
    task && tryGit(["-C", record.worktree, "diff", "--quiet", record.red_card_base, "HEAD", "--", task.file]).ok,
  );
}

function claimWorker(id, mode) {
  const startedAt = processStartedAt(process.pid);
  const from = MODES[mode.kind].from;
  return setStage(id, "в работе", "подготовка запуска", (current) => {
    if (current.stage !== from && !canResumeReview(current, mode.kind))
      throw new ClaimError(`${id} не запущена: этап «${current.stage}», нужен «${from}»`);
    if (isAlive(current)) throw new ClaimError(`${id} не запущена: у записи живой процесс ${current.pid}`);
    if (isAlive(current.agent_process))
      throw new ClaimError(
        `${id}: Codex ещё выполняется после остановки фабрики. Этап «${current.stage}». Уточни у владельца, как поступить.`,
      );
    const live = Object.values(readState().tasks)
      .filter((record) => record.id !== id && isAlive(record))
      .map((record) => record.id);
    if (live.length >= MAX_LIVE)
      throw new ClaimError(
        `${id} не запущена: живой фоновый процесс у ${live.length} задач (${live.join(", ")}), максимум ${MAX_LIVE}`,
      );
    const fresh = mode.kind === "start" || (mode.kind === "continue" && !current.session_ready);
    return {
      red_tests_pending:
        current.red_tests_pending === true || (!redCheckIsCurrent(current) && !hasValidRedCommit(current)),
      ...(mode.kind === "answer"
        ? { owner_answer: { text: mode.text, question: lastWorkerResult(id) || current.reason } }
        : {}),
      pid: process.pid,
      worker_launch_pid: process.pid,
      agent_process: null,
      pid_started_at: startedAt,
      session_id: fresh ? randomUUID() : current.session_id,
    };
  });
}

function taskHead(record) {
  const args = ["-C", record.worktree];
  const branch = tryGit([...args, "symbolic-ref", "--short", "HEAD"]);
  if (!branch.ok || oneLine(branch.stdout) !== record.branch) throw new Error("worktree открыт на другой ветке");
  const head = tryGit([...args, "rev-parse", "--verify", "HEAD"]);
  if (!head.ok) throw new Error("не удалось прочитать HEAD задачи");
  return oneLine(head.stdout);
}

function requiredTestCriteria(task) {
  return task.criteria
    .filter(({ index }) => (task.plan?.get(index) ?? ["Юнит"]).some(levelNeedsLabel))
    .map(({ index }) => index);
}

function hasValidRedCommit(record) {
  const task = readTasks(record.worktree).find(({ id }) => id === record.id);
  if (!task || requiredTestCriteria(task).length === 0) return true;
  const base = tryGit(["-C", record.worktree, "merge-base", TARGET, "HEAD"]);
  if (!base.ok) return false;
  const commits = tryGit(["-C", record.worktree, "rev-list", "--reverse", `${oneLine(base.stdout)}..HEAD`]);
  const first = oneLine(commits.stdout);
  if (!commits.ok || !first) return false;
  const files = tryGit(["-C", record.worktree, "diff-tree", "--no-commit-id", "--name-only", "-r", first]);
  const paths = files.stdout.trim().split("\n").filter(Boolean);
  if (!files.ok || !paths.length || !paths.every(isTestFile)) return false;
  try {
    assertRedTestCoverage(task, paths, (file) => tryGit(["-C", record.worktree, "show", `${first}:${file}`]).stdout);
    return true;
  } catch {
    return false;
  }
}

function redTestLabels(file, text, id, labels) {
  if (!/\.(test|spec)\.[cm]?[jt]sx?$/i.test(file)) return;
  if (file.startsWith("packages/ui-tokens/") && !/^packages\/ui-tokens\/tests\/.+\.test\.ts$/.test(file)) return;
  if (file.startsWith("tests/e2e/") && !/^tests\/e2e\/src\/.+\.spec\.ts$/.test(file)) return;
  if (file.startsWith("tools/") && !/^tools\/tests\/.+\.test\.ts$/.test(file)) return;
  if (file.startsWith("tests/api/") && !/^tests\/api\/src\/.+\.test\.ts$/.test(file)) return;
  if (!/^(?:apps\/(?:api|web)|packages\/(?:client-core|ui-tokens)|tools|tests\/(?:api|e2e))\//.test(file)) return;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  // При сборе тестов выполняются модуль, вызванные им помощники и функции describe.
  // Тела самих тестов, хуков и объявленных про запас функций к регистрации не относятся.
  const visited = new Set();
  let checker;
  function localFunction(expr) {
    if (!expr) return;
    if (ts.isParenthesizedExpression(expr)) return localFunction(expr.expression);
    if (ts.isArrowFunction(expr) || ts.isFunctionExpression(expr)) return expr;
    if (!ts.isIdentifier(expr)) return;
    if (!checker) {
      const options = { noResolve: true, noLib: true };
      const host = ts.createCompilerHost(options);
      host.getSourceFile = (name) => (name === file ? source : undefined);
      checker = ts.createProgram([file], options, host).getTypeChecker();
    }
    const decl = checker.getSymbolAtLocation(expr)?.valueDeclaration;
    if (decl && ts.isFunctionDeclaration(decl)) return decl;
    if (decl && ts.isVariableDeclaration(decl)) {
      const init = decl.initializer;
      if (init && (ts.isArrowFunction(init) || ts.isFunctionExpression(init))) return init;
    }
  }
  function visitCallback(fn) {
    if (!fn?.body || visited.has(fn)) return;
    visited.add(fn);
    visit(fn.body);
  }
  function visit(node) {
    if (ts.isFunctionLike(node)) return;
    if (ts.isCallExpression(node)) {
      let callee = node.expression;
      if (ts.isCallExpression(callee)) callee = callee.expression;
      let enabled = true;
      let suite = false;
      while (ts.isPropertyAccessExpression(callee)) {
        if (callee.name.text === "describe") suite = true;
        if (["skip", "fixme", "todo", "skipIf", "runIf"].includes(callee.name.text)) enabled = false;
        callee = callee.expression;
      }
      if (ts.isIdentifier(callee)) {
        if (callee.text === "describe" || (suite && callee.text === "test")) {
          if (enabled) visitCallback(node.arguments.map(localFunction).find(Boolean));
          return;
        }
        if (["it", "test"].includes(callee.text) && !suite) {
          const [name, body] = node.arguments;
          if (!enabled || !name || !ts.isStringLiteralLike(name) || !body) return;
          const fn = localFunction(body) ?? localFunction(node.arguments[2]);
          if (fn?.body && ts.isBlock(fn.body) && fn.body.statements.length === 0) return;
          const match = /^\[(SH-\d+)\s+(AC-\d+(?:\s*,\s*AC-\d+)*)\]/i.exec(name.text);
          if (match?.[1].toUpperCase() === id) {
            for (const criterion of match[2].matchAll(/AC-(\d+)/gi)) labels.add(Number(criterion[1]));
          }
          return;
        }
      }
      // forEach вызывает переданную функцию при регистрации набора тестов.
      if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "forEach") {
        const receiver = node.expression.expression;
        if (!ts.isArrayLiteralExpression(receiver) || receiver.elements.length > 0) {
          visitCallback(localFunction(node.arguments[0]));
        }
      }
      visitCallback(localFunction(node.expression));
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

function assertRedTestCoverage(task, files, contents) {
  const labels = new Set();
  for (const file of files) redTestLabels(file, contents(file), task.id, labels);
  const missing = requiredTestCriteria(task).filter((index) => !labels.has(index));
  if (missing.length)
    throw new Error(`нет тестов с метками ${missing.map((index) => `[${task.id} AC-${index}]`).join(", ")}`);
}

// Для файлов, записанных командой генерации, Codex не выдаёт событие file_change.
// Сравниваем содержимое с результатом генератора этой ветки, не записывая его в worktree.
const generatedOutputs = new Map([
  [
    "apps/api/openapi.json",
    'import { buildOpenApiDocument } from "./apps/api/src/openapi.ts"; process.stdout.write(JSON.stringify(buildOpenApiDocument(), null, 2) + "\\n");',
  ],
  [
    "packages/client-core/src/api/schema.ts",
    'import { generateSchema } from "./packages/client-core/scripts/gen-client.mjs"; process.stdout.write(await generateSchema("apps/api/openapi.json"));',
  ],
]);

function matchesGeneratedOutput(worktree, file, expression) {
  const path = join(worktree, file);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile() || (stat.mode & 0o111) !== 0) return false;
  const result = spawnSync(
    process.execPath,
    [
      "--permission",
      `--allow-fs-read=${worktree}`,
      `--allow-fs-read=${fileURLToPath(new URL("../", import.meta.url))}`,
      "--input-type=module",
      "-e",
      expression,
    ],
    {
      cwd: worktree,
      timeout: 60_000,
      maxBuffer: REPLY_MAX_BUFFER,
    },
  );
  if (result.status !== 0)
    throw new Error(
      `не удалось проверить генерацию ${file}: ${firstLine(String(result.stderr || result.error || result.signal))}`,
    );
  return result.stdout.equals(readFileSync(path));
}

function indexEntries(worktree, paths) {
  const result = spawnSync(
    "git",
    ["-C", worktree, "--literal-pathspecs", "ls-files", "--stage", "-z", "--", ...paths],
    { encoding: "utf8" },
  );
  if (result.status !== 0) throw new Error(result.stderr || "не удалось прочитать индекс Git");
  const entries = new Map();
  for (const entry of result.stdout.split("\0").filter(Boolean)) {
    const sep = entry.indexOf("\t");
    const [mode, oid, stage] = entry.slice(0, sep).split(" ");
    if (stage !== "0") throw new Error("в индексе остался конфликт");
    entries.set(entry.slice(sep + 1), `${mode} ${oid}`);
  }
  return entries;
}

// Старый формат отмечал добавленные фабрикой файлы вместо ожидаемого дерева Git.
function recoverAgentIndex(record) {
  const pending = readState().tasks[record.id]?.agent_stage;
  if (!pending) return;
  const cwd = ["-C", record.worktree, "--literal-pathspecs"];
  const staged = tryGit([...cwd, "diff", "--cached", "--name-only", "--no-renames", "-z"]);
  if (!staged.ok) throw new Error(staged.stderr);
  const files = staged.stdout.split("\0").filter(Boolean);
  if (files.length) {
    if (pending.head !== taskHead(record)) throw new Error("в индексе уже есть изменения");
    const entries = indexEntries(record.worktree, files);
    const expected = new Map(pending.versions);
    if (!files.every((file) => expected.has(file) && (entries.get(file) ?? null) === expected.get(file)))
      throw new Error("в индексе есть посторонние изменения. Черновики сохранены.");
    const restored = tryGit([...cwd, "restore", "--staged", "--", ...files]);
    if (!restored.ok) throw new Error(restored.stderr);
  }
  updateTask(record.id, { agent_stage: null });
}

// Для переноса старого черновика проверяем контрольную сумму всего черновика.
function workerDraft(record, testsOnly = false) {
  const git = (...args) => {
    const result = tryGit(["-C", record.worktree, ...args]);
    if (!result.ok) throw new Error(result.stderr || "не удалось прочитать изменения worktree");
    return result.stdout;
  };
  const entries = git("status", "--porcelain=v1", "--no-renames", "-z", "--untracked-files=all")
    .split("\0")
    .filter((entry) => entry && entry.slice(3) !== `docs/review-${record.id}.md`);
  if (!entries.length) return null;
  const hash = createHash("sha256").update(taskHead(record));
  for (const entry of entries) {
    const file = entry.slice(3);
    if (file.startsWith("backlog/") || ![" ", "?"].includes(entry[0]))
      throw new Error(`обнаружены изменения в backlog/ или индексе: ${file}`);
    if (testsOnly && !isTestFile(file)) throw new Error(`посторонний файл во время подготовки тестов: ${file}`);
    const path = join(record.worktree, file);
    const stat = lstatSync(path, { throwIfNoEntry: false });
    hash.update(JSON.stringify([entry, stat?.mode]));
    if (stat?.isSymbolicLink()) hash.update(readlinkSync(path));
    else if (stat?.isFile()) hash.update(createHash("sha256").update(readFileSync(path)).digest());
    else if (stat) throw new Error(`не удалось проверить черновик: ${file}`);
  }
  return hash.digest("hex");
}

function agentBaseline(record, phase) {
  const head = taskHead(record);
  const baseline = readState().tasks[record.id].agent_baseline;
  if (baseline) {
    if (baseline.head !== head || baseline.phase !== phase)
      throw new Error("ветка или этап отличаются от сохранённой рабочей копии");
    assertProtectedDrafts(record, baseline);
    return baseline;
  }

  const staged = tryGit(["-C", record.worktree, "diff", "--cached", "--quiet"]);
  if (!staged.ok) throw new Error(staged.stderr || "в индексе уже есть изменения");
  const files = changedPaths(record.worktree);
  // Сохранённые черновики фабрики прежних версий остаются частью задачи.
  const legacy = savedVersions(join(stateDir(), record.id, "drafts", head, phase));
  const legacyHash = record.worker_draft && !legacy.size && workerDraft(record, phase === "red");
  const excluded = [];
  for (const file of files) {
    if (!file.startsWith("backlog/")) {
      if (legacy.has(file) && legacy.get(file) === fileVersion(record.worktree, file)) continue;
      if (
        legacyHash &&
        legacyHash === record.worker_draft &&
        (!record.worker_files || record.worker_files.includes(file))
      )
        continue;
      const generator = phase === "worker" && (legacy.size || legacyHash) && generatedOutputs.get(file);
      if (generator && matchesGeneratedOutput(record.worktree, file, generator)) continue;
    }
    excluded.push([file, fileVersion(record.worktree, file, { raw: true, store: true })]);
  }
  const initial = { head, phase, excluded };
  updateTask(record.id, { agent_baseline: initial });
  return initial;
}

function assertProtectedDrafts(record, baseline) {
  for (const [file, version] of baseline.excluded) {
    if (fileVersion(record.worktree, file, { raw: true }) !== version)
      throw new Error(`изменился исходный черновик ${file}. Исходная версия: ${version ?? "файл отсутствовал"}`);
  }
}

function prepareAgentResult(record, result) {
  if (result.head !== taskHead(record)) throw new Error("HEAD изменился во время работы агента");
  const baseline = readState().tasks[record.id].agent_baseline;
  if (!baseline || baseline.head !== result.head || baseline.phase !== result.phase)
    throw new Error("нет исходной записи для результата агента");
  assertProtectedDrafts(record, baseline);
  const excluded = new Set(baseline.excluded.map(([file]) => file));
  const files = changedPaths(record.worktree).filter(
    (file) => !excluded.has(file) && file !== `docs/review-${record.id}.md`,
  );
  if (files.some((file) => file.startsWith("backlog/")))
    throw new Error("агент изменил backlog/. Черновики сохранены.");
  const staged = tryGit(["-C", record.worktree, "diff", "--cached", "--quiet"]);
  if (!staged.ok) throw new Error(staged.stderr || "в индексе уже есть изменения");
  const tree = prepareAgentTree(record.worktree, result.head, files);
  if (result.phase === "red") {
    const task = readTasks(record.worktree).find(({ id }) => id === record.id);
    if (!task) throw new Error(`нет карточки ${record.id} в worktree`);
    if (!files.length) throw new Error("агент не оставил файлов тестов");
    if (files.some((file) => !isTestFile(file))) throw new Error("агент изменил файлы вне тестов");
    const coverageFiles = new Set(files);
    if (result.amend) {
      const previous = tryGit([
        "-C",
        record.worktree,
        "diff-tree",
        "--no-commit-id",
        "--name-only",
        "-r",
        "-z",
        result.head,
      ]);
      if (!previous.ok) throw new Error(previous.stderr);
      for (const file of previous.stdout.split("\0").filter(Boolean)) coverageFiles.add(file);
    }
    assertRedTestCoverage(
      task,
      coverageFiles,
      (file) => tryGit(["-C", record.worktree, "show", `${tree}:${file}`]).stdout,
    );
  } else {
    for (const file of files) {
      const expression = generatedOutputs.get(file);
      if (expression && !matchesGeneratedOutput(record.worktree, file, expression))
        throw new Error(`файл ${file} отличается от результата генератора. Черновики сохранены.`);
    }
  }
  return tree;
}

function finishAgentResult(record) {
  const { id } = record;
  let result = readState().tasks[id].agent_result;
  if (!result) return null;
  // Имя и содержимое уже сохранены с результатом. Повтор после сбоя восстанавливает тот же файл ответа.
  if (result.archive) writeFileSync(join(stateDir(), id, result.archive.name), result.archive.stdout);
  let head = taskHead(record);
  if (result.phase === "red" || result.reply.stage === "готово") {
    try {
      if (!result.tree) {
        result = { ...result, tree: prepareAgentResult(record, result) };
        updateTask(id, { agent_result: result });
      }
      head = finishAgentCommit(record.worktree, result, taskHead(record));
    } catch (error) {
      if (!result.tree || error instanceof AgentCommitRejected) updateTask(id, { agent_result: null });
      throw error;
    }
  }
  if (result.phase === "red") {
    updateTask(id, {
      red_tests_pending: false,
      red_in_progress: null,
      red_card_base: head,
      red_check_version: RED_CHECK_VERSION,
      agent_result: null,
      agent_baseline: null,
    });
  } else {
    const { reply } = result;
    applyWorkerReply(id, reply, {
      agent_result: null,
      ...(reply.stage === "готово" ? { agent_baseline: null, worker_draft: null, worker_files: null } : {}),
      ...(reply.stage !== "ошибка" ? { owner_answer: null } : {}),
    });
    notify(id, reply.stage, reply.reason);
  }
  return result.phase;
}

// Выполняет воркера в текущем процессе: этап «в работе» с pid, запуск codex exec, разбор и запись ответа.
async function runWorker(id, primaryFolder, mode = { kind: "start" }) {
  if (!readState().tasks[id]) throw new Error(`нет записи фабрики для ${id}`);
  let record;
  try {
    const previous = readState().tasks[id];
    mode = {
      ...mode,
      reason: previous.reason,
      stage: previous.stage,
      review: previous.stage === "ревью" && canResumeReview(previous, mode.kind),
    };
    record = claimWorker(id, mode);
  } catch (error) {
    if (!(error instanceof ClaimError)) throw error;
    logLine(id, error.message);
    process.stdout.write(`${error.message}\n`);
    process.exitCode = 1;
    return false;
  }
  try {
    recoverAgentIndex(record);
    if (finishAgentResult(record) === "worker") return true;
    record = readState().tasks[id];
    const redTestsPending = record.red_tests_pending === true;
    const previousError = mode.kind === "continue" ? mode.reason : "";
    if (redTestsPending && !(await prepareBackgroundRedTests(record, primaryFolder, previousError))) return false;
    const { head } = agentBaseline(record, "worker");
    const resume =
      record.codex_session_id &&
      !redTestsPending &&
      (mode.kind === "answer" || (mode.kind === "continue" && record.session_ready));
    const invocation = workerInvocation(record, mode, resume);
    const result = await runAgent(id, invocation, {
      worktree: record.worktree,
      primaryFolder,
      role: "sh-worker",
      resumeSession: resume ? record.codex_session_id : undefined,
    });
    const stdout = result.stdout;
    const stderr = firstLine(result.stderr);
    if (stderr) logLine(id, `Codex stderr: ${stderr.slice(0, 200)}`);
    const reply = parseWorkerReply({
      stdout,
      code: result.code,
      error: result.error,
      taskId: id,
      sessionId: result.sessionId ?? record.session_id,
    });
    const timedOut = result.error?.code === "ETIMEDOUT";
    const final = timedOut
      ? { ...reply, stage: "ошибка", reason: `таймаут ${workerTimeoutMs() / 60_000} мин, Codex остановлен` }
      : reply;
    updateTask(id, {
      ...(result.sessionId ? { codex_session_id: result.sessionId, session_id: result.sessionId } : {}),
      agent_result: {
        phase: "worker",
        head,
        message: `feat(task): ${id} реализация`,
        reply: final,
        archive: { name: nextReplyName(join(stateDir(), id), "worker"), stdout },
      },
    });
    finishAgentResult(record);
  } catch (error) {
    try {
      moveStage(id, "ошибка", `фабрика: ${reasonOf(error)}`);
    } catch {
      // Состояние недоступно: остаётся этап «в работе» и мёртвый pid.
    }
    process.stderr.write(`${id}: ошибка фабрики: ${reasonOf(error)}\n`);
    process.exitCode = 1;
    return false;
  } finally {
    try {
      updateTask(id, { pid: null, pid_started_at: "", agent_process: null });
    } catch {
      // Запись не обновить: мёртвый pid не считается живым (isAlive сверяет время старта).
    }
  }
  return true;
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

// Запускает воркера для записи на этапе mode.from. Без foreground — фоновый процесс и сразу выход.
async function launchWorker(record, primaryFolder, foreground, mode = { kind: "start" }) {
  const { id } = record;
  if (!existsSync(record.worktree)) {
    process.stdout.write(`${id} не запущена: нет worktree ${record.worktree}\n`);
    process.exitCode = 1;
    return;
  }
  const logPath = join(stateDir(), id, "log.txt");
  process.stdout.write(`Ветка: ${record.branch}\nЖурнал: ${logPath}\n`);

  if (foreground) {
    if (!(await runWorker(id, primaryFolder, mode))) return;
    const done = readState().tasks[id];
    process.stdout.write(`${id}: ${done.stage}${done.reason ? `; ${done.reason}` : ""}\n`);
    return;
  }

  const childArgs = [MODES[mode.kind].command, id, ...(mode.kind === "answer" ? [mode.text] : [])];
  logLine(id, `фоновый процесс: node scripts/factory.mjs ${MODES[mode.kind].command} ${id}`);
  const fd = openSync(logPath, "a");
  const child = spawn(process.execPath, [FACTORY, ...childArgs], {
    cwd: primaryFolder,
    detached: true,
    stdio: ["ignore", fd, fd],
  });
  closeSync(fd);
  let failure = "";
  child.once("error", (error) => {
    failure = reasonOf(error);
  });
  child.once("exit", (code) => {
    failure ||= `процесс вышел с кодом ${code}`;
  });
  child.unref();
  const reportStart = () => {
    const current = readState().tasks[id];
    if (!child.pid || current?.worker_launch_pid !== child.pid) return false;
    if (current.stage === "в работе") {
      if (!current.agent_process?.pid) return false;
      const agent = current.agent_process.role === "sh-red-tests" ? "агент красных тестов" : "воркер";
      process.stdout.write(`${id}: ${agent} запущен\n`);
    } else {
      process.stdout.write(`${id}: ${current.stage}${current.reason ? `; ${current.reason}` : ""}\n`);
      if (current.stage === "ошибка") process.exitCode = 1;
    }
    return true;
  };
  const deadline = Date.now() + START_WAIT_SECONDS * 1000;
  while (Date.now() < deadline) {
    if (reportStart()) return;
    if (failure) break;
    await sleep(50);
  }
  if (reportStart()) return;
  process.stdout.write(
    `${id}: запуск фонового процесса не подтверждён${failure ? ` (${failure})` : ""}. Журнал: ${logPath}\n`,
  );
  process.exitCode = 1;
}

// Не больше MAX_LIVE задач с живым фоновым процессом.
function checkLimit() {
  const live = Object.values(readState().tasks)
    .filter((record) => isAlive(record))
    .map((record) => record.id);
  if (live.length < MAX_LIVE) return true;
  process.stdout.write(
    `Не запущено: живой фоновый процесс у ${live.length} задач (${live.join(", ")}), максимум ${MAX_LIVE}\n`,
  );
  process.exitCode = 1;
  return false;
}

// ---------------------------------------------------------------------------------------------------------------
// Подготовка задачи (общая для ready и запасного run).

// Запуск команды с записью в журнал задачи.
function runLogged(id, command, args, options = {}) {
  logLine(id, `${command} ${args.join(" ")}${options.cwd ? ` (cwd ${options.cwd})` : ""}`);
  return spawnSync(command, args, { encoding: "utf8", ...options });
}

// `pnpm install --frozen-lockfile` с выводом stdout и stderr в один файл: порядок строк сохраняется.
function installDependencies(id, worktree) {
  const dir = mkdtempSync(join(tmpdir(), "factory-install-"));
  const file = join(dir, "output.txt");
  const fd = openSync(file, "w");
  logLine(id, `pnpm install --frozen-lockfile (cwd ${worktree})`);
  const result = spawnSync("pnpm", ["install", "--frozen-lockfile"], { cwd: worktree, stdio: ["ignore", fd, fd] });
  closeSync(fd);
  const output = readFileSync(file, "utf8");
  rmSync(dir, { recursive: true, force: true });
  if (result.error) return { ok: false, tail: `pnpm не запускается: ${result.error.code ?? result.error.message}` };
  if (result.status === 0) return { ok: true };
  const lines = output.trimEnd().split("\n");
  return { ok: false, tail: lines.slice(-INSTALL_TAIL).join("\n") };
}

function removeCreated(id, branch, worktree, created) {
  if (created.worktree) {
    logLine(id, `git worktree remove --force ${worktree}`);
    tryGit(["worktree", "remove", "--force", worktree]);
  }
  if (created.branch) {
    logLine(id, `git branch -D ${branch}`);
    tryGit(["branch", "-D", "--quiet", branch]);
  }
  tryGit(["worktree", "prune"]);
}

// Права и модель воркера в настройках worktree (.claude/settings.local.json).
function writeWorktreeSettings(worktree, task) {
  const settings = {
    permissions: {
      allow: [...workerAllowed(worktree), ...rightsAllowed(task.rights)],
      deny: WORKER_DISALLOWED,
    },
    model: modelName(task.model),
  };
  const dir = join(worktree, ".claude");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "settings.local.json"), `${JSON.stringify(settings, null, 2)}\n`);
}

// Готовит ветку, worktree, права, модель и запись. Возвращает запись на этапе «подготовлена» или ничего при ошибке.
function prepare(task, primaryFolder) {
  const { id, title } = task;
  const branch = `${id.toLowerCase()}-${slugify(title)}`;
  const worktree = join(primaryFolder, ".claude/worktrees", branch);
  const created = { branch: false, worktree: false };
  const fail = (message) => {
    process.stdout.write(`${message}\n`);
    removeCreated(id, branch, worktree, created);
    process.exitCode = 1;
  };

  const added = runLogged(id, "git", ["worktree", "add", "--no-track", "-b", branch, worktree, TARGET]);
  if (added.status !== 0) return fail(`${id}: git worktree add не удался: ${oneLine(added.stderr)}`);
  created.branch = true;
  created.worktree = true;

  const checked = runLogged(id, process.execPath, [CHECK_SPEC, id, "--root", worktree], { cwd: primaryFolder });
  if (checked.status !== 0)
    return fail(`${checked.stdout}${checked.stderr}`.trimEnd() || `${id}: check-spec.mjs завершился с ошибкой`);

  const installed = installDependencies(id, worktree);
  if (!installed.ok)
    return fail(`${id}: pnpm install --frozen-lockfile не удался. Последние ${INSTALL_TAIL} строк:\n${installed.tail}`);

  try {
    createTask(id, {
      title,
      branch,
      worktree,
      model: task.model,
      rights: task.rights,
      mechanism: task.mechanism,
      red_tests_pending: true,
      reason: "ветка и worktree готовы",
    });
  } catch (error) {
    return fail(
      error instanceof StateBusyError ? "Состояние занято" : `${id}: запись состояния не удалась: ${error.message}`,
    );
  }
  process.stdout.write(`${id}: подготовлена\nВетка: ${branch}\nWorktree: ${worktree}\n`);
  return readState().tasks[id];
}

// Бриф подсессии: ID, ветка, worktree, модель и права (docs/process.md §7.1).
function printBrief(task, record) {
  process.stdout.write(
    [
      `${task.id}: бриф`,
      `Ветка: ${record.branch}`,
      `Worktree: ${record.worktree}`,
      `Модель: ${modelName(task.model)}`,
      `Права: ${task.rights.length > 0 ? task.rights.join(", ") : "базовые"}`,
    ].join("\n") + "\n",
  );
}

// Имена файлов тестов из колонки «Тест» таблицы «План тестов» описания задачи (SH-108 AC-9).
// Файлы берутся по обратным кавычкам, например `tools/tests/factory.test.ts`.
function planTestFiles(description) {
  const files = new Set(
    [...description.matchAll(/`([^`]+\.(?:test|spec)\.[cm]?[jt]sx?)`/g)].map((match) => match[1].trim()),
  );
  const lines = description.split("\n");
  const heading = lines.findIndex((line) => /^#+\s*План тестов\s*$/.test(line.trim()));
  if (heading === -1) return [...files];
  let i = heading + 1;
  while (i < lines.length && lines[i].trim() === "") i += 1;
  const rows = [];
  while (i < lines.length && lines[i].trim().startsWith("|")) {
    rows.push(
      lines[i]
        .trim()
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((cell) => cell.trim()),
    );
    i += 1;
  }
  if (rows.length < 2) return [...files];
  const testColumn = rows[0].map((cell) => cell.toLowerCase()).indexOf("тест");
  if (testColumn === -1) return [...files];
  for (const row of rows.slice(1)) {
    if (row.every((cell) => /^:?-+:?$/.test(cell))) continue;
    for (const match of (row[testColumn] ?? "").matchAll(/`([^`]+)`/g)) {
      const file = match[1].trim();
      if (/(\.(test|spec)\.[cm]?[jt]sx?|\.mjs)$/.test(file)) files.add(file);
    }
  }
  return [...files];
}

// Готовый кластер для sh-red-tests: критерии с уровнями и файлы тестов (docs/process.md §7.1).
function redTestsPrompt(task) {
  const criteria = task.criteria
    .map((criterion) => {
      const levels = (task.plan?.get(criterion.index) ?? []).join(", ") || "—";
      return `- AC-${criterion.index} (${levels}): ${criterion.text}`;
    })
    .join("\n");
  const files = planTestFiles(task.description);
  const filesLine = files.length > 0 ? `\nФайлы тестов: ${files.join(", ")}` : "";
  return (
    `sh-red-tests ${task.id}. Напиши красные тесты. Коммит сделает фабрика.\n\nКритерии:\n${criteria}${filesLine}\n\n` +
    `Читай задачу: node scripts/task.mjs ${task.id}.`
  );
}

// Запуск sh-red-tests после подготовки ветки: один субагент на flash пишет красные тесты.
async function runRedTests(record, task, primaryFolder, previousError) {
  const invocation = agentInvocation("sh-red-tests", {
    sessionId: randomUUID(),
    prompt: redTestsPrompt(task) + (previousError ? `\nПредыдущая остановка фабрики: ${previousError}.` : ""),
  });
  const result = await runAgent(task.id, invocation, {
    worktree: record.worktree,
    primaryFolder,
    role: "sh-red-tests",
  });
  saveReply(task.id, "red-tests", result.stdout);
  const stderr = firstLine(result.stderr);
  if (stderr) logLine(task.id, `Codex stderr: ${stderr.slice(0, 200)}`);
  const reply = parseAgentReply(result);
  addTokens(task.id, "red-tests", reply.usage);
  return reply;
}

async function prepareBackgroundRedTests(record, primaryFolder, previousError) {
  const { id } = record;
  const task = readTasks(record.worktree).find((task) => task.id === id);
  const fail = (reason) => {
    const message = `sh-red-tests: ${reason}`;
    logLine(id, message);
    setStage(id, "ошибка", message);
    notify(id, "ошибка", `factory continue ${id} · ${message}`);
    process.stderr.write(`${message}\n`);
    process.exitCode = 1;
    return false;
  };
  if (!task) return fail(`нет карточки ${id} в worktree`);
  if (requiredTestCriteria(task).length > 0) {
    let amend = false;
    const redCommit = () => {
      const base = tryGit(["-C", record.worktree, "merge-base", TARGET, "HEAD"]);
      if (!base.ok) return false;
      const first = tryGit(["-C", record.worktree, "rev-list", "--reverse", `${oneLine(base.stdout)}..HEAD`]);
      const hash = oneLine(first.stdout);
      if (!first.ok || !hash) return false;
      const files = tryGit(["-C", record.worktree, "diff-tree", "--no-commit-id", "--name-only", "-r", hash]);
      const paths = files.stdout.trim().split("\n").filter(Boolean);
      if (!files.ok || !paths.length || !paths.every(isTestFile))
        throw new Error("первый коммит содержит реализацию; исправь историю ветки до продолжения");
      amend = true;
      if (first.stdout.trim().split("\n").length > 1) amend = false;
      assertRedTestCoverage(task, paths, (file) => tryGit(["-C", record.worktree, "show", `${hash}:${file}`]).stdout);
      return true;
    };
    try {
      let valid = false;
      try {
        valid = redCommit();
      } catch (error) {
        if (!amend) throw error;
      }
      if (!valid) {
        if (amend && tryGit(["-C", record.worktree, "rev-list", "--count", `${TARGET}..HEAD`]).stdout.trim() !== "1")
          throw new Error("после неполного красного коммита уже есть реализация; исправь историю ветки");
        const { head } = agentBaseline(record, "red");
        const reply = await runRedTests(record, task, primaryFolder, previousError);
        if (!reply.ok) return fail(reply.reason);
        updateTask(id, {
          agent_result: { phase: "red", head, message: `test(tools): ${id} тесты по критериям приёмки`, amend },
        });
        finishAgentResult(record);
        return true;
      }
    } catch (error) {
      return fail(reasonOf(error));
    }
  }
  updateTask(id, {
    red_tests_pending: false,
    red_in_progress: null,
    red_card_base: taskHead(record),
    red_check_version: RED_CHECK_VERSION,
  });
  return true;
}

// ---------------------------------------------------------------------------------------------------------------
// factory ready: выбор и проверка задачи, актуальность по «Затрагивает», подготовка и бриф.

// Файлы из поля «Затрагивает», которые изменились после коммита, где задача перешла в Ready.
function changedSinceReady(task) {
  const changed = [];
  if (!task.affects?.length) return changed;
  const commit = tryGit(["log", "-1", "--format=%H", TARGET, "--", task.file]);
  if (!commit.ok) return changed;
  const base = commit.stdout.trim();
  for (const file of task.affects) {
    const atBase = tryGit(["rev-parse", `${base}:${file}`]);
    const atHead = tryGit(["rev-parse", `${TARGET}:${file}`]);
    if (atBase.ok !== atHead.ok || atBase.stdout !== atHead.stdout) changed.push(file);
  }
  return changed;
}

async function readyCommand(task, primaryFolder, foreground) {
  const changed = changedSinceReady(task);
  if (changed.length > 0) {
    for (const file of changed) process.stdout.write(`${file}\n`);
    const answer = await ask("Подготовить задачу, несмотря на изменения? [y/n] ");
    if (!/^(y|yes)$/i.test(answer)) {
      process.stdout.write("Задача не подготовлена\n");
      return;
    }
  }
  const record = prepare(task, primaryFolder);
  if (record) {
    writeWorktreeSettings(record.worktree, task);
    printBrief(task, record);
    return launchWorker(record, primaryFolder, foreground);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// factory next: проверки DoD, красный коммит, ревьюер, PR и CI.

const DOD_CHECKS = [
  { name: "тесты", args: ["test"] },
  { name: "линт", args: ["exec", "biome", "ci", "."] },
  { name: "типы", args: ["exec", "tsc", "-b"] },
  { name: "критерии", args: ["ac:check"] },
];

function runDoDChecks(record, primaryFolder) {
  const env = { ...process.env, ...readLocalEnv(primaryFolder), ...readLocalEnv(record.worktree) };
  const errors = [];
  let ok = true;
  const base = tryGit(["-C", record.worktree, "merge-base", TARGET, "HEAD"]);
  const changed = base.ok
    ? tryGit(["-C", record.worktree, "diff", "--name-only", `${oneLine(base.stdout)}..HEAD`]).stdout
    : "";
  const e2eChanged = changed
    .split("\n")
    .some((file) => file.startsWith("tests/e2e/") && /\.(test|spec)\.[jt]sx?$/.test(file));
  const checks = e2eChanged ? [...DOD_CHECKS, { name: "E2E", args: ["test:e2e"] }] : DOD_CHECKS;
  for (const check of checks) {
    logLine(record.id, `pnpm ${check.args.join(" ")} (cwd ${record.worktree})`);
    const result = spawnSync("pnpm", check.args, {
      env,
      cwd: record.worktree,
      encoding: "utf8",
      maxBuffer: REPLY_MAX_BUFFER,
    });
    if (result.status === 0) continue;
    ok = false;
    errors.push(`проверка ${check.name} не прошла:`);
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.trim();
    if (output) for (const line of output.split("\n")) errors.push(line);
  }
  return { ok, errors, e2eChanged };
}

const isTestFile = (path) =>
  /(^|\/)(tests?|__tests__|tools\/tests)\//.test(path) || /\.(test|spec)\.[jt]sx?$/.test(path);

// Проверка красного коммита: первый коммит ветки после origin/main должен содержать только тестовые файлы,
// и после него нельзя менять проверки в тестах (тогда нужен sh-verifier).
function checkRedCommit(record) {
  const wt = record.worktree;
  const task = readTasks(wt).find(({ id }) => id === record.id);
  if (task && requiredTestCriteria(task).length === 0) return { ok: true, verifier: false, errors: [] };
  const base = oneLine(tryGit(["-C", wt, "merge-base", TARGET, "HEAD"]).stdout);
  const commits = tryGit(["-C", wt, "log", "--format=%H", "--reverse", `${base}..HEAD`])
    .stdout.split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const errors = [];
  let verifier = false;
  if (commits.length === 0) return { ok: false, verifier, errors: ["нет красного коммита"] };
  const filesOf = (commit) =>
    tryGit(["-C", wt, "show", "--name-only", "--format=", commit])
      .stdout.split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  const nonTest = filesOf(commits[0]).filter((file) => !isTestFile(file));
  if (nonTest.length > 0) errors.push(`в красном коммите есть не-тестовые файлы: ${nonTest.join(", ")}`);
  for (const commit of commits.slice(1)) {
    if (filesOf(commit).some(isTestFile)) {
      verifier = true;
      errors.push("после красного коммита изменены проверки в тестах");
      break;
    }
  }
  return { ok: errors.length === 0, verifier, errors };
}

// Вердикт ревьюера: первая строка «чисто» или «блокирует: N».
function parseReviewerVerdict(result) {
  const line = firstLine(result);
  if (line === "чисто") return { verdict: "clean" };
  const blocked = /^блокирует:\s*(\d+)/.exec(line);
  if (blocked) return { verdict: "blocked", count: Number(blocked[1]) };
  return { verdict: "unknown" };
}

function writeReviewFile(record, result) {
  const dir = join(record.worktree, "docs");
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `review-${record.id}.md`);
  writeFileSync(file, `${result}\n`);
  return file;
}

function pushBranch(record, head) {
  const pushed = tryGit(["-C", record.worktree, "push", "-q", "origin", `${head}:refs/heads/${record.branch}`]);
  if (!pushed.ok) logLine(record.id, `git push origin ${record.branch}: ${pushed.stderr}`);
  return pushed.ok;
}

function createPr(record) {
  const result = runLogged(
    record.id,
    "gh",
    ["pr", "create", "--head", record.branch, "--base", "main", "--fill", "--title", `${record.id}: ${record.title}`],
    {
      cwd: record.worktree,
    },
  );
  if (result.status !== 0 || !result.stdout?.trim())
    throw new Error(firstLine(result.stderr) || "не удалось открыть PR");
  return oneLine(result.stdout);
}

async function checkCi(record, prUrl) {
  const deadline = Date.now() + 120_000;
  let result;
  do {
    result = runLogged(record.id, "gh", ["pr", "checks", prUrl, "--watch"], { cwd: record.worktree });
    if (result.status === 0 || !/no checks reported/i.test(result.stderr + result.stdout)) break;
    await sleep(3000);
  } while (Date.now() < deadline);
  if (result.status !== 0)
    return { ok: false, log: firstLine(result.stderr || result.stdout || result.error?.message) };
  let state = "SUCCESS";
  let log = "";
  try {
    const parsed = JSON.parse(result.stdout);
    state = String(parsed.state ?? "SUCCESS");
    log = String(parsed.log ?? "");
  } catch {
    // Не JSON — считаем зелёным, если процесс завершился успешно.
  }
  return { ok: state === "SUCCESS", log };
}

// Печать результата: первая строка — действие для воркера, вторая — фраза этапа, дальше — доп. строки.
function emitResult(action, stage, extraLines = []) {
  process.stdout.write(`${action}\n${stage}\n`);
  for (const line of extraLines) process.stdout.write(`${line}\n`);
}

async function withReviewLock(id, primaryFolder, run) {
  if (!readState().tasks[id]) return run(id, primaryFolder);
  const started = processStartedAt(process.pid);
  if (!started) throw new Error("не удалось определить время запуска фабрики");
  const owner = { pid: process.pid, pid_started_at: started };
  return withTaskRunLock(id, owner, isAlive, () => run(id, primaryFolder));
}

async function nextCommand(id, primaryFolder) {
  const record = readState().tasks[id];
  if (!record) {
    process.stdout.write(`${id}: нет записи фабрики\n`);
    process.exitCode = 1;
    return;
  }
  const worktree = record.worktree;
  if (!existsSync(worktree)) {
    process.stdout.write(`${id}: нет worktree ${worktree}\n`);
    process.exitCode = 1;
    return;
  }

  const attempt = randomUUID();
  updateTask(id, { approved_head: null, merge_head: null, next_attempt: attempt });
  const head = taskHead(record);
  const assertCurrent = () => {
    const status = tryGit(["-C", worktree, "status", "--porcelain=v1", "--no-renames", "-z", "--untracked-files=all"]);
    const changed = status.stdout
      .split("\0")
      .filter(Boolean)
      .filter((entry) => {
        if (entry === `?? docs/review-${id}.md`) return false;
        const card = /^\?\? backlog\/tasks\/(sh-\d+) - [^/]+\.md$/i.exec(entry);
        return !card || card[1].toUpperCase() === id;
      });
    if (!status.ok || changed.length)
      throw new Error("в worktree есть изменения вне проверяемого коммита: " + changed.join(", "));
    if (taskHead(record) !== head || readState().tasks[id]?.next_attempt !== attempt)
      throw new Error("ветка или запуск проверки изменились после начала factory next");
  };
  assertCurrent();
  const dod = runDoDChecks(record, primaryFolder);
  if (!dod.ok) {
    emitResult("доработать", "проверки DoD", dod.errors);
    setStage(
      id,
      "проверки DoD",
      dod.errors.filter((line) => line.startsWith("проверка ")).join(" ") +
        "\n" +
        dod.errors.slice(-12).join("\n").slice(-1800),
    );
    return;
  }

  const red = checkRedCommit(record);
  if (red.verifier && red.errors.length === 1) {
    const verifier = agentInvocation("sh-verifier", {
      sessionId: randomUUID(),
      prompt: `sh-verifier Проверь ${id}. Фабрика выполнила pnpm test, Biome, tsc и ac:check${dod.e2eChanged ? ", а также pnpm test:e2e для изменённых браузерных тестов" : ""}. Все перечисленные команды завершились с кодом 0 на коммите ${head}. Используй этот результат проверки. Если все автоматические критерии подтверждены и изменения тестов согласованы, заверши отчёт отдельной строкой «ПРАВКИ ТЕСТОВ ПОДТВЕРЖДЕНЫ».`,
    });
    const result = runAgent(id, verifier, {
      worktree,
      primaryFolder,
      role: "sh-verifier",
    });
    const reply = parseAgentReply(result);
    addTokens(id, "verifier", reply.usage);
    saveReply(id, "verifier", result.stdout);
    red.ok = reply.ok && reply.result.trimEnd().split("\n").at(-1) === "ПРАВКИ ТЕСТОВ ПОДТВЕРЖДЕНЫ";
    if (!red.ok) red.errors.push(reply.reason || reply.result);
  }
  if (!red.ok) {
    emitResult("доработать", "красный коммит", red.errors);
    setStage(id, "красный коммит", red.errors.join("; "));
    return;
  }

  const reviewer = agentInvocation("sh-reviewer", {
    sessionId: randomUUID(),
    prompt: `sh-reviewer Проверь ${id}` + (record.round ? repeatReviewContext(record) : ""),
  });
  const reviewResult = runAgent(id, reviewer, {
    worktree,
    primaryFolder,
    role: "sh-reviewer",
  });
  assertCurrent();
  saveReply(id, "reviewer", reviewResult.stdout);
  const reply = parseAgentReply(reviewResult);
  addTokens(id, "reviewer", reply.usage);
  if (!reply.ok) {
    emitResult("ошибка", "ревью", [reply.reason]);
    setStage(id, "ревью", reply.reason);
    return;
  }

  const verdict = parseReviewerVerdict(reply.result);
  if (verdict.verdict === "blocked") {
    const file = writeReviewFile(record, reply.result);
    updateTask(id, (task) => ({
      reviewed_head: head,
      round: (task.round ?? 0) + 1,
      remarks_count: (task.remarks_count ?? 0) + verdict.count,
    }));
    emitResult(`доработать, замечания в файле ${file}`, "ревью");
    setStage(id, "ревью", "блокирует");
    return;
  }
  if (verdict.verdict !== "clean") {
    emitResult("ошибка", "ревью", ["неверный формат ответа ревьюера"]);
    setStage(id, "ревью", "неверный формат ответа ревьюера");
    return;
  }

  assertCurrent();
  if (!pushBranch(record, head)) throw new Error("не удалось отправить ветку задачи");
  const prUrl = record.pr_url || createPr(record);
  updateTask(id, { pr_url: prUrl });
  const ci = await checkCi(record, prUrl);
  if (!ci.ok) {
    emitResult("доработать", "CI", [ci.log || "красный CI"]);
    setStage(id, "CI", ci.log || "красный CI");
    return;
  }

  assertCurrent();
  if (prHead(record, prUrl) !== head) throw new Error("вершина PR изменилась во время CI");
  updateTask(id, (task) => {
    if (task.next_attempt !== attempt) throw new Error("запущена новая проверка");
    return { approved_head: head };
  });
  emitResult(`PR готов, замечаний: ${record.remarks_count ?? 0}`, "готов к ревью");
  setStage(id, "готов к ревью", "");
}

// ---------------------------------------------------------------------------------------------------------------
// factory merge: ретро, статус Merged, squash-слияние, уборка и статистика токенов.

function repeatReviewContext(record) {
  const index = `docs/reviews/${record.id}.md`;
  const dir = join(stateDir(), record.id);
  const archives = existsSync(dir)
    ? readdirSync(dir)
        .filter((name) => /^\d+-reviewer\.json$/.test(name))
        .sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10))
    : [];
  return [
    ` Это повторное ревью${record.reviewed_head ? ` после ${record.reviewed_head}` : ""}.`,
    `Последний отчёт: docs/review-${record.id}.md. Ответы всех кругов в ${dir}: ${archives.join(", ")}.`,
    existsSync(join(record.worktree, index)) ? `Указатель, включая отдельные ревью: ${index}.` : "",
    "Сопоставь исходные пункты с текущими изменениями по правилам повторного ревью.",
  ]
    .filter(Boolean)
    .join("\n");
}

function reviewHistory(record) {
  const dir = join(stateDir(), record.id);
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /^\d+-reviewer\.json$/.test(name))
    .sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10))
    .map((name) => parseAgentReply({ stdout: readFileSync(join(dir, name), "utf8") }))
    .filter((reply) => reply.ok && parseReviewerVerdict(reply.result).verdict === "blocked")
    .map((reply) => reply.result);
}

// Статус и ретро входят в один коммит. Чужие файлы в индексе в него не попадут.
function commitMergeFiles(record, entry) {
  const tasks = join(record.worktree, "backlog", "tasks");
  const card = readdirSync(tasks).find((name) => name.toLowerCase().startsWith(`${record.id.toLowerCase()} - `));
  if (!card) throw new Error(`нет карточки ${record.id}`);
  const paths = [`backlog/tasks/${card}`, "docs/process-retro.md"];
  const git = (...args) => {
    const result = tryGit(["-C", record.worktree, "--literal-pathspecs", ...args]);
    if (!result.ok) throw new Error(result.stderr || `ошибка git ${args[0]}`);
    return result.stdout;
  };
  if (git("status", "--porcelain", "--untracked-files=all", "--", ...paths))
    throw new Error("карточка задачи или файл ретро содержит чужие правки");
  const [taskPath, retroPath] = paths.map((path) => join(record.worktree, path));
  const cardText = readFileSync(taskPath, "utf8");
  if (!/^status:/m.test(cardText)) throw new Error(`нет статуса в карточке ${record.id}`);
  const hadRetro = existsSync(retroPath);
  const retroText = hadRetro ? readFileSync(retroPath, "utf8") : "";
  const nextCard = cardText.replace(/^status:[^\n]*/m, "status: Merged");
  const nextRetro = `${retroText}${retroText && !retroText.endsWith("\n") ? "\n" : ""}${entry.trim()}\n`;
  mkdirSync(join(record.worktree, "docs"), { recursive: true });
  try {
    writeFileSync(taskPath, nextCard);
    writeFileSync(retroPath, nextRetro);
    git("add", "--", ...paths);
    git("commit", "--only", "-m", `chore(backlog): ${record.id} Merged и ретро`, "--", ...paths);
  } catch (error) {
    git("restore", "--staged", "--", ...paths);
    writeFileSync(taskPath, cardText);
    if (hadRetro) writeFileSync(retroPath, retroText);
    else rmSync(retroPath, { force: true });
    throw error;
  }
  const head = taskHead(record);
  const changed = git("diff", "--name-only", "-z", record.approved_head, head).split("\0").filter(Boolean);
  if (
    git("rev-parse", `${head}^`).trim() !== record.approved_head ||
    git("show", `${head}:${paths[0]}`) !== nextCard ||
    git("show", `${head}:${paths[1]}`) !== nextRetro ||
    changed.some((path) => !paths.includes(path))
  ) {
    throw new Error("коммит статуса и ретро отличается от ожидаемого; отправка отменена");
  }
  return head;
}

function prHead(record, url) {
  const result = runLogged(record.id, "gh", ["pr", "view", url, "--json", "headRefOid", "--jq", ".headRefOid"], {
    cwd: record.worktree,
  });
  if (result.status !== 0) throw new Error(firstLine(result.stderr) || "не удалось прочитать вершину PR");
  return result.stdout.trim();
}

// Отдельный коммит карточки фабрикой, вне коммита реализации воркера.
export function commitTaskCard(record, tracked, message) {
  taskHead(record);
  if (!tracked.startsWith(`backlog/tasks/${record.id.toLowerCase()} - `) || tracked.slice(14).includes("/"))
    throw new Error("ожидалась карточка текущей задачи");
  const commit = tryGit(["-C", record.worktree, "commit", "--only", "-m", message, "--", tracked]);
  if (!commit.ok) throw new Error(firstLine(commit.stderr) || "не удалось зафиксировать статус Merged");
}

function tokenTotals(tokens) {
  const usage = { input: 0, output: 0, reasoning: 0 };
  for (const agent of ["red-tests", "worker", "verifier", "reviewer", "retro"]) {
    const part = tokens?.[agent] ?? {};
    usage.input += Number(part.input) || 0;
    usage.output += Number(part.output) || 0;
    usage.reasoning += Number(part.reasoning) || 0;
  }
  return { ...usage, total: usage.input + usage.output };
}

function hasLocalSettings(worktree) {
  const ignored = tryGit([
    "-C",
    worktree,
    "ls-files",
    "--others",
    "--ignored",
    "--exclude-standard",
    "-z",
    "--",
    ":(glob)**/.env",
    ":(glob)**/.env.*",
  ]);
  return !ignored.ok || Boolean(ignored.stdout);
}

async function mergeCommand(id, primaryFolder) {
  const record = readState().tasks[id];
  if (!record) {
    process.stdout.write(`${id}: нет записи фабрики\n`);
    process.exitCode = 1;
    return;
  }
  const worktree = record.worktree;
  if (!record.pr_url || !record.approved_head) throw new Error("нет одобренной вершины PR: повтори factory next");
  const remoteHead = prHead(record, record.pr_url);
  const factoryHead = record.merge_head && record.merge_head === taskHead(record);
  const expectedRemote = factoryHead ? [record.approved_head, record.merge_head] : [record.approved_head];
  if (!remoteHead || !expectedRemote.includes(remoteHead) || (!factoryHead && taskHead(record) !== remoteHead))
    throw new Error("вершина PR изменилась после ревью: нужно повторить factory next и согласование владельца");
  const ci = await checkCi(record, record.pr_url);
  if (!ci.ok) {
    process.stdout.write(`Слияние не выполнено: CI не зелёный${ci.log ? ` — ${ci.log}` : ""}\n`);
    process.exitCode = 1;
    return;
  }

  if (!record.merge_head || record.merge_head !== taskHead(record)) {
    const task = readTasks(worktree).find((candidate) => candidate.id === id);
    const reviewPath = join(worktree, "docs", `review-${id}.md`);
    const history = reviewHistory(record);
    const logPath = join(stateDir(), id, "log.txt");
    const retroInput = [
      `Задача ${id}:\n${task?.description ?? ""}`,
      `Критерии:\n${task?.criteria.map((criterion) => `AC-${criterion.index}: ${criterion.text}`).join("\n") ?? ""}`,
      `Замечания ревьюера:\n${history.join("\n\n") || (existsSync(reviewPath) ? readFileSync(reviewPath, "utf8") : "нет")}`,
      `Кругов ревью: ${record.round ?? 0}`,
      `Журнал остановок и вопросов:\n${existsSync(logPath) ? readFileSync(logPath, "utf8") : "нет"}`,
    ].join("\n\n");
    const retro = agentInvocation("sh-retro", { sessionId: randomUUID(), prompt: `sh-retro ${id}\n\n${retroInput}` });
    const retroResult = runAgent(id, retro, {
      worktree,
      primaryFolder,
      role: "sh-retro",
    });
    saveReply(id, "retro", retroResult.stdout);
    const retroReply = parseAgentReply(retroResult);
    addTokens(id, "retro", retroReply.usage);
    if (!retroReply.ok || !retroReply.result.trim() || retroReply.result.trim() === "чисто")
      throw new Error("ретро не завершилось успешно; повтори factory merge");
    if (taskHead(record) !== record.approved_head || readState().tasks[id]?.approved_head !== record.approved_head)
      throw new Error("одобренная вершина изменилась во время ретро");
    const merged = commitMergeFiles(record, retroReply.result);
    updateTask(id, { merge_head: merged });
  }
  const head = readState().tasks[id]?.merge_head;
  if (!head || head !== taskHead(record)) throw new Error("вершина изменилась после коммита фабрики");
  if (!pushBranch(record, head)) throw new Error("не удалось отправить ветку задачи");
  const gh = (...args) => {
    const result = runLogged(id, "gh", args, { cwd: worktree });
    if (result.status !== 0)
      throw new Error(firstLine(result.stderr || result.stdout || result.error?.message) || "сбой gh");
    return result.stdout.trim();
  };
  const deadline = Date.now() + 120_000;
  let runId;
  do {
    runId = gh(
      "run",
      "list",
      "--workflow",
      "ci.yml",
      "--event",
      "pull_request",
      "--branch",
      record.branch,
      "--commit",
      head,
      "--limit",
      "1",
      "--json",
      "databaseId",
      "--jq",
      ".[0].databaseId // empty",
    );
    if (runId) break;
    await sleep(3000);
  } while (Date.now() < deadline);
  if (!/^\d+$/.test(runId)) throw new Error(`нет запуска CI для ${head}`);
  gh("run", "watch", runId, "--exit-status");
  if (readState().tasks[id]?.merge_head !== head) throw new Error("началась новая проверка задачи");
  process.stdout.write(`gh pr merge ${record.pr_url} --squash --match-head-commit ${head}\n`);
  gh("pr", "merge", record.pr_url, "--squash", "--match-head-commit", head, "--subject", `${id}: ${record.title}`);
  if (gh("pr", "view", record.pr_url, "--json", "state", "--jq", ".state") !== "MERGED")
    throw new Error("GitHub ещё не подтвердил слияние PR");

  // Уборка: worktree, ветка, основная папка на origin/main.
  if (hasLocalSettings(worktree)) {
    process.stdout.write("PR слит. Ветка и worktree сохранены вместе с локальными настройками.\n");
  } else if (taskHead(record) === head) {
    const review = join(worktree, "docs", `review-${id}.md`);
    const last = reviewHistory(record).at(-1);
    if (last && existsSync(review) && readFileSync(review, "utf8") === `${last}\n`) rmSync(review);
    const removed = tryGit(["-C", primaryFolder, "worktree", "remove", worktree]);
    if (removed.ok) {
      const deleted = tryGit(["-C", primaryFolder, "update-ref", "-d", `refs/heads/${record.branch}`, head]);
      if (!deleted.ok) process.stdout.write("Локальная ветка изменилась и сохранена.\n");
    } else process.stdout.write(`PR слит. Сохранены ветка и worktree: ${removed.stderr}\n`);
  } else process.stdout.write("PR слит. В рабочей ветке появился другой коммит, ветка и worktree сохранены.\n");
  tryGit(["-C", primaryFolder, "fetch", "origin", "--quiet"]);
  tryGit(["-C", primaryFolder, "merge", "--ff-only", "origin/main"]);
  if (record.codex_session_id) {
    const archived = runLogged(id, "codex", ["archive", record.codex_session_id], { cwd: primaryFolder });
    if (archived.status !== 0)
      process.stdout.write(
        `PR слит, но подсессия ${record.codex_session_id} не архивирована: ${firstLine(archived.stderr)}\n`,
      );
  }

  const totals = tokenTotals(readState().tasks[id]?.tokens);
  process.stdout.write(
    `Токены: ${totals.total} (input ${totals.input}, output ${totals.output}, reasoning ${totals.reasoning}). Стоимость подписочного запуска Codex недоступна.\n`,
  );
}

// ---------------------------------------------------------------------------------------------------------------
// factory status, сводка, list, answer, continue, drop.

function statusCommand() {
  const records = Object.values(readState().tasks);
  if (records.length === 0) {
    process.stdout.write("Фабрика пуста\n");
    return;
  }
  const byAge = (a, b) => Date.parse(a.stage_changed_at) - Date.parse(b.stage_changed_at);
  for (const record of records.sort(byAge)) {
    process.stdout.write(`${record.id}  ${record.stage}${record.reason ? `  ${firstLine(record.reason)}` : ""}\n`);
  }
}

const naming = (task) => `${task.id} ${task.title}`;

function printList(candidates, waiting, statuses) {
  if (candidates.length > 0) {
    process.stdout.write("Готовы к запуску:\n");
    candidates.forEach((task, i) => {
      process.stdout.write(
        `${i + 1}. ${naming(task)} (приоритет: ${task.priority || "не указан"}, критериев: ${task.criteria.length})\n`,
      );
    });
  }
  if (waiting.length > 0) {
    process.stdout.write("Ждут зависимость:\n");
    for (const task of waiting) {
      const pending = task.dependencies.filter((id) => statuses.get(id) !== "Done");
      process.stdout.write(`  ${naming(task)} (ждёт ${pending.join(", ")})\n`);
    }
  }
}

// git fetch origin и чтение задач из TARGET. null — сбой, причина напечатана, код 1.
function loadOriginTasks() {
  const fetched = tryGit(["fetch", "origin", "--quiet"]);
  if (!fetched.ok) {
    process.stdout.write(`git fetch origin не удался: ${oneLine(fetched.stderr)}\n`);
    process.exitCode = 1;
    return null;
  }
  if (!tryGit(["rev-parse", "--verify", "--quiet", TARGET]).ok) {
    process.stdout.write(`Нет ссылки ${TARGET}\n`);
    process.exitCode = 1;
    return null;
  }

  const tasks = readOriginTasks(TASK_DIR);
  const statuses = new Map([...ARCHIVE_DIRS.flatMap(readOriginTasks), ...tasks].map((task) => [task.id, task.status]));
  return { tasks, statuses, context: readContext() };
}

// Кандидаты (Ready без причин отказа) и ждущие зависимость, по возрастанию номера.
function pickCandidates({ tasks, statuses, context }) {
  const candidates = [];
  const waiting = [];
  for (const task of tasks.filter((item) => item.status === "Ready")) {
    const { reasons, waiting: waits } = blockers(task, statuses, context);
    if (reasons.length === 0) candidates.push(task);
    else if (waits) waiting.push(task);
  }
  const byNumber = (a, b) => Number(a.id.slice(3)) - Number(b.id.slice(3));
  candidates.sort(byNumber);
  waiting.sort(byNumber);
  return { candidates, waiting };
}

// pnpm factory list: строки SH-NNN<TAB>приоритет<TAB>название, без вопросов и побочных действий.
function printCandidateRows() {
  const loaded = loadOriginTasks();
  if (!loaded) return;
  const found = pickCandidates(loaded);
  const row = (task) => `${task.id}\t${task.priority || "не указан"}\t${task.title}\n`;
  if (found.candidates.length === 0) process.stdout.write("Задач в Ready нет\n");
  for (const task of found.candidates) process.stdout.write(row(task));
  if (found.waiting.length > 0) {
    process.stdout.write("Ждут зависимость:\n");
    for (const task of found.waiting) process.stdout.write(row(task));
  }
}

// Читает одну строку со стандартного ввода. Закрытый ввод даёт пустую строку.
function ask(question) {
  return new Promise((done) => {
    process.stdout.write(question);
    const rl = createInterface({ input: process.stdin });
    let answered = false;
    rl.once("line", (line) => {
      answered = true;
      rl.close();
      done(line.trim());
    });
    rl.once("close", () => {
      if (!answered) done("");
    });
  });
}

// Выбранная задача или null. Любой ответ, кроме номера из списка (или y для одного кандидата), отменяет запуск.
async function choose(candidates) {
  if (candidates.length === 1) {
    const answer = await ask(`Запустить ${candidates[0].id}? [y/n] `);
    return /^(y|yes)$/i.test(answer) ? candidates[0] : null;
  }
  const answer = await ask("Номер задачи (пустой ввод — отмена): ");
  if (!/^\d+$/.test(answer)) return null;
  return candidates[Number(answer) - 1] ?? null;
}

async function chooseReadyTask() {
  const loaded = loadOriginTasks();
  if (!loaded) return null;
  const { candidates, waiting } = pickCandidates(loaded);
  printList(candidates, waiting, loaded.statuses);
  if (candidates.length === 0) {
    process.stdout.write("Задач в Ready нет\n");
    return null;
  }
  return choose(candidates);
}

// `answer` и `continue`: возобновляют воркера задачи.
async function resumeCommand(kind, id, text, primaryFolder, foreground) {
  const record = readState().tasks[id];
  if (!record) {
    process.stdout.write(`${id}: нет записи фабрики\n`);
    process.exitCode = 1;
    return;
  }
  const { from } = MODES[kind];
  if (record.stage !== from && !canResumeReview(record, kind)) {
    process.stdout.write(`${id}: ${kind} не выполнена, задача на этапе «${record.stage}», нужен «${from}»\n`);
    process.exitCode = 1;
    return;
  }
  if (!checkLimit()) return;
  if (kind === "answer") logLine(id, `ответ владельца: ${text}`);
  return launchWorker(record, primaryFolder, foreground, kind === "answer" ? { kind, text } : { kind });
}

// `drop`: снимает задачу с фабрики.
async function dropCommand(id) {
  const record = readState().tasks[id];
  if (!record) {
    process.stdout.write(`${id}: нет записи фабрики\n`);
    process.exitCode = 1;
    return;
  }
  if (isAlive(record)) {
    process.stdout.write(`${id}: не снята, у записи живой процесс ${record.pid}\n`);
    process.exitCode = 1;
    return;
  }
  const answer = await ask(
    `Снять ${id} с фабрики? Запись удалится. Чистый worktree и ветка без копии на origin тоже. [y/n] `,
  );
  if (!/^(y|yes)$/i.test(answer)) {
    process.stdout.write("Ничего не изменено\n");
    return;
  }
  removeTask(id);
  logLine(id, "снята с фабрики командой drop");
  process.stdout.write(`${id}: запись снята\n`);

  const { worktree, branch } = record;
  if (worktree && existsSync(worktree)) {
    const status = tryGit(["-C", worktree, "status", "--porcelain"]);
    if (!status.ok || String(status.stdout).trim() !== "" || hasLocalSettings(worktree)) {
      process.stdout.write(`Worktree ${worktree} не тронут: есть незакоммиченные изменения\n`);
    } else {
      const removed = tryGit(["worktree", "remove", worktree]);
      if (removed.ok) logLine(id, `git worktree remove ${worktree}`);
      else process.stdout.write(`Worktree ${worktree} не удалён: ${oneLine(removed.stderr)}\n`);
    }
  }
  const worktreeGone = !worktree || !existsSync(worktree);

  if (!branch || !tryGit(["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`]).ok) return;
  const fetched = tryGit(["fetch", "origin", "--quiet"]);
  if (!fetched.ok) {
    process.stdout.write(`Ветка ${branch} не тронута: git fetch origin не удался: ${oneLine(fetched.stderr)}\n`);
    return;
  }
  if (tryGit(["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${branch}`]).ok) {
    process.stdout.write(`Ветка ${branch} не тронута: она есть на origin\n`);
    return;
  }
  if (!worktreeGone) {
    process.stdout.write(`Ветка ${branch} не тронута: worktree ${worktree} остался\n`);
    return;
  }
  const sha = String(tryGit(["rev-parse", `refs/heads/${branch}`]).stdout).trim();
  const deleted = tryGit(["branch", "-D", "--quiet", branch]);
  if (!deleted.ok) {
    process.stdout.write(`Ветка ${branch} не удалена: ${oneLine(deleted.stderr)}\n`);
    return;
  }
  logLine(id, `git branch -D ${branch} (SHA ${sha})`);
  process.stdout.write(`Ветка ${branch} удалена, SHA ${sha}\n`);
}

const SUMMARY_MAX_LINES = 30;
const DENIAL_MAX = 40;
const DENIALS_SHOWN = 3;

// Текст последнего по номеру ответа воркера в папке задачи (`NNN-worker.json`, поле result) или пустая строка.
function lastWorkerResult(id) {
  const dir = join(stateDir(), id);
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return "";
  }
  const numbered = names
    .map((name) => /^(\d+)-worker\.json$/.exec(name))
    .filter(Boolean)
    .sort((a, b) => Number(b[1]) - Number(a[1]));
  if (numbered.length === 0) return "";
  try {
    const result = JSON.parse(readFileSync(join(dir, numbered[0][0]), "utf8")).result;
    return typeof result === "string" ? result : "";
  } catch {
    return "";
  }
}

const QUESTION = "Вопрос владельцу:";

// Строки вопроса из ответа воркера.
function questionLines(result) {
  const lines = result.split("\n").map((line) => line.trim());
  const remarks = firstLine(result).startsWith("ЗАМЕЧАНИЯ");
  const variant = remarks ? /^\d+\. / : /^- [А-ЯЁA-Z](?!\p{L})/u;
  return lines.filter((line) => line.startsWith(QUESTION) || variant.test(line));
}

const clip = (text) => Array.from(text).slice(0, DENIAL_MAX).join("");

// Отказ прав воркера одной строкой.
function denialText(denial) {
  const tool = String(denial?.tool_name ?? denial?.tool ?? "");
  const input = denial?.tool_input ?? {};
  const text = tool === "Bash" ? String(input.command ?? "") : `${tool} ${input.file_path ?? input.path ?? ""}`.trim();
  return clip(text.replace(/\s*\n\s*/g, " "));
}

function ageText(record) {
  const since = Date.parse(record.stage_changed_at);
  if (Number.isNaN(since)) return "—";
  const minutes = Math.max(0, Math.floor((Date.now() - since) / 60_000));
  return minutes < 60 ? `${minutes} мин` : `${Math.floor(minutes / 60)} ч`;
}

// Строки одной задачи в сводке.
function summaryBlock(record) {
  const lines = [`${record.id}  ${record.stage}  ${ageText(record)}  $${Number(record.cost_usd || 0).toFixed(2)}`];
  if (record.stage === "стоп") {
    for (const line of questionLines(lastWorkerResult(record.id))) lines.push(`  ${line}`);
  } else if (STAGES_WAIT_OWNER.includes(record.stage)) {
    if (record.reason) lines.push(`  ${String(record.reason).replace(/\s*\n\s*/g, " ")}`);
    if (record.stage === "ошибка") lines.push(`  Журнал: ${join(stateDir(), record.id, "log.txt")}`);
  }
  const denials = Array.isArray(record.denials) ? record.denials : [];
  if (denials.length > 0) {
    const shown = denials.slice(0, DENIALS_SHOWN).map(denialText).join("; ");
    lines.push(`  Отказы: ${shown}${denials.length > DENIALS_SHOWN ? " …" : ""}`);
  }
  return lines;
}

// Сводка: сначала задачи, которые ждут владельца, затем остальные.
function printSummary() {
  const records = Object.values(readState().tasks);
  if (records.length === 0) {
    process.stdout.write("Фабрика пуста\n");
    return;
  }
  const byAge = (a, b) => Date.parse(a.stage_changed_at) - Date.parse(b.stage_changed_at);
  const waiting = records.filter((record) => STAGES_WAIT_OWNER.includes(record.stage)).sort(byAge);
  const others = records.filter((record) => !STAGES_WAIT_OWNER.includes(record.stage)).sort(byAge);
  const blocks = [...waiting, ...others].map(summaryBlock);
  const total = blocks.reduce((sum, block) => sum + block.length, 0);
  const out = [];
  if (total + 1 <= SUMMARY_MAX_LINES) {
    for (const block of blocks) out.push(...block);
  } else {
    const budget = SUMMARY_MAX_LINES - 2;
    let shown = 0;
    for (const block of blocks) {
      if (out.length + block.length > budget) break;
      out.push(...block);
      shown += 1;
    }
    out.push(`…ещё ${blocks.length - shown} задач`);
  }
  out.push(`Ждут тебя: ${waiting.length}`);
  process.stdout.write(`${out.join("\n")}\n`);
}

const USAGE =
  'Использование: pnpm factory run [SH-NNN] [--foreground] | list | answer SH-NNN "текст" | continue SH-NNN | drop SH-NNN | ready SH-NNN | next SH-NNN | merge SH-NNN | status; без аргументов: сводка\n';

async function main() {
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  const foreground = args.includes("--foreground");
  const [command, ...rest] = args.filter((arg) => arg !== "--foreground");
  const idMatch = rest.length > 0 ? /^SH-(\d+)$/i.exec(rest[0]) : null;
  const target = idMatch ? `SH-${idMatch[1]}` : "";
  const valid = {
    undefined: rest.length === 0,
    run: rest.length === 0 || (rest.length === 1 && Boolean(idMatch)),
    answer: rest.length === 2 && Boolean(idMatch) && rest[1].trim() !== "",
    list: rest.length === 0 && !foreground,
    continue: rest.length === 1 && Boolean(idMatch),
    drop: rest.length === 1 && Boolean(idMatch),
    ready: rest.length === 0 || (rest.length === 1 && Boolean(idMatch)),
    next: rest.length === 1 && Boolean(idMatch),
    merge: rest.length === 1 && Boolean(idMatch),
    status: rest.length === 0,
    _worker: rest.length === 1 && Boolean(idMatch),
    _answer: rest.length === 2 && Boolean(idMatch),
    _continue: rest.length === 1 && Boolean(idMatch),
  };
  const known =
    command === undefined
      ? valid.undefined
      : typeof command === "string" && command !== "undefined" && Object.hasOwn(valid, command) && valid[command];
  if (!known) {
    process.stderr.write(USAGE);
    process.exitCode = 2;
    return;
  }

  if (!tryGit(["rev-parse", "--show-toplevel"]).ok) {
    process.stderr.write("Это не git-репозиторий\n");
    process.exitCode = 2;
    return;
  }
  // Основная папка: первая запись списка worktree.
  const primaryFolder = listWorktrees()[0].path;
  process.chdir(primaryFolder);

  if (command === "_worker") return runWorker(target, primaryFolder, { kind: "start" });
  if (command === "_answer") return runWorker(target, primaryFolder, { kind: "answer", text: rest[1] });
  if (command === "_continue") return runWorker(target, primaryFolder, { kind: "continue" });

  if (command === "list") return printCandidateRows();

  markDeadWorkers();
  if (command === undefined) return printSummary();
  if (command === "status") return statusCommand();
  if (command === "drop") return withReviewLock(target, primaryFolder, dropCommand);
  if (command === "answer") return resumeCommand("answer", target, rest[1], primaryFolder, foreground);
  if (command === "continue") return resumeCommand("continue", target, "", primaryFolder, foreground);

  const findTask = () => {
    const loaded = loadOriginTasks();
    if (!loaded) return undefined;
    const task = loaded.tasks.find((item) => item.id === target);
    if (!task) {
      process.stdout.write(`${target} не найдена: нет в ${TARGET}\n`);
      process.exitCode = 1;
      return undefined;
    }
    const { reasons } = blockers(task, loaded.statuses, loaded.context);
    if (reasons.length > 0) {
      process.stdout.write(`${target} не подготовлена: ${reasons.join("; ")}\n`);
      process.exitCode = 1;
      return undefined;
    }
    return task;
  };

  if (command === "ready") {
    if (!checkLimit()) return;
    const task = target ? findTask() : await chooseReadyTask();
    if (task) return readyCommand(task, primaryFolder, foreground);
    return;
  }
  if (command === "next") return withReviewLock(target, primaryFolder, nextCommand);
  if (command === "merge") return withReviewLock(target, primaryFolder, mergeCommand);

  // Запасной run.
  if (!checkLimit()) return;
  const prepared = idMatch ? readState().tasks[`SH-${idMatch[1]}`] : undefined;
  if (prepared?.stage === "подготовлена") return launchWorker(prepared, primaryFolder, foreground);

  const loaded = loadOriginTasks();
  if (!loaded) return;
  const { tasks, statuses, context } = loaded;

  if (idMatch) {
    const task = tasks.find((item) => item.id === target);
    if (!task) {
      process.stdout.write(`${target} не запущена: нет в ${TARGET}\n`);
      process.exitCode = 1;
      return;
    }
    const { reasons } = blockers(task, statuses, context);
    if (reasons.length > 0) {
      process.stdout.write(`${target} не запущена: ${reasons.join("; ")}\n`);
      process.exitCode = 1;
      return;
    }
    return launch(prepare(task, primaryFolder), primaryFolder, foreground);
  }

  const { candidates, waiting } = pickCandidates({ tasks, statuses, context });
  printList(candidates, waiting, statuses);
  if (candidates.length === 0) {
    process.stdout.write("Задач в Ready нет\n");
    return;
  }
  const chosen = await choose(candidates);
  if (!chosen) {
    process.stdout.write("Ничего не запущено\n");
    return;
  }
  return launch(prepare(chosen, primaryFolder), primaryFolder, foreground);
}

const launch = (record, primaryFolder, foreground) =>
  record ? launchWorker(record, primaryFolder, foreground) : undefined;

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
