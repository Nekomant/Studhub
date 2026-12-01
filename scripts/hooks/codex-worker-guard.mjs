#!/usr/bin/env node
// Ограничение для воркера фабрики. Дополнительная проверка диффа остаётся в factory.mjs:
// хуки Codex не являются полной границей безопасности для каждого инструмента.
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileVersion, headVersion, savedVersions, saveVersion } from "../lib/factory-drafts.mjs";
import { matchesRule, WORKER_ALLOWED, WORKER_DISALLOWED } from "../lib/factory-tools.mjs";
import { checkCommand, tokenize } from "./verifier-bash-guard.mjs";

const role = process.env.STUDHUB_FACTORY_ROLE;
if (!["sh-worker", "sh-verifier", "sh-red-tests"].includes(role)) process.exit(0);

const deny = (reason) => {
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: reason,
      },
    }),
  );
  process.exit(0);
};

let input;
try {
  input = JSON.parse(readFileSync(0, "utf8"));
} catch {
  deny("Не удалось прочитать вызов инструмента воркера");
}

const tool = input.tool_name;
const arg = input.tool_input ?? {};
const shell = tool === "Bash" || tool === "exec_command";
if (role === "sh-verifier") {
  if (!shell) deny("Верификатор работает только на чтение");
  const reason = checkCommand(arg.command ?? arg.cmd);
  if (reason) deny(reason);
  process.exit(0);
}
const cwd = input.cwd ?? process.cwd();
const publicEnv = new Set([".env.example", ".env.prod.example", ".env.telegram.example", ".env.backup.example"]);
function protectedFile(path) {
  const name = basename(path).toLowerCase();
  return (
    name.endsWith(".pem") ||
    name.startsWith("id_rsa") ||
    ((name === ".env" || name.startsWith(".env.")) && !publicEnv.has(name))
  );
}

if (shell) {
  const command = arg.command ?? arg.cmd;
  if (typeof command !== "string" || /[\r\n;&|<>`$()]/.test(command)) deny("Составные команды воркеру запрещены");
  const parsed = tokenize(command);
  if (parsed.reason || parsed.segments?.length !== 1) deny("Не удалось проверить команду воркера");
  const [name, ...words] = parsed.segments[0];
  const readsFile = ["head", "tail", "wc"].includes(name);
  for (const word of words) {
    if (protectedFile(word) || (readsFile && /[*?[~{}]/.test(word))) deny("Чтение закрытых файлов запрещено");
    if (readsFile && !word.startsWith("-")) {
      const file = resolve(cwd, word);
      if (lstatSync(file, { throwIfNoEntry: false }) && protectedFile(realpathSync(file)))
        deny("Чтение закрытых файлов запрещено");
    }
  }
  const allowed = WORKER_ALLOWED.filter(
    (rule) => !/^Bash\((?:backlog|git (?:add|commit|push|switch|branch|fetch|mv|rm|restore))/.test(rule),
  );
  if (
    !allowed.some((rule) => matchesRule(rule, command)) ||
    WORKER_DISALLOWED.some((rule) => matchesRule(rule, command))
  )
    deny("Команда не входит в права воркера фабрики");
} else if (["apply_patch", "Edit", "Write"].includes(tool)) {
  const root = realpathSync(process.env.STUDHUB_FACTORY_WORKTREE ?? process.cwd());
  function canonical(path) {
    if (lstatSync(path, { throwIfNoEntry: false })) return realpathSync(path);
    return join(canonical(dirname(path)), basename(path));
  }
  const patch = typeof arg === "string" ? arg : (arg.patch ?? arg.input ?? arg.command);
  const files =
    tool === "apply_patch"
      ? [...String(patch ?? "").matchAll(/^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/gm)].map(
          (match) => match[1],
        )
      : [arg.file_path ?? arg.path];
  if (!files.length) deny("Не удалось определить пути правки");
  const dir = process.env.STUDHUB_FACTORY_DRAFT_DIR;
  const versions = dir ? savedVersions(dir) : new Map();
  for (const file of files) {
    if (typeof file !== "string" || !file.trim()) deny("Не указан путь файла");
    try {
      const absolute = resolve(cwd, file);
      for (const path of [absolute, canonical(absolute)]) {
        const name = relative(root, path);
        if (
          !name ||
          name === ".." ||
          name.startsWith("../") ||
          isAbsolute(name) ||
          /^(?:backlog|\.git|\.codex|scripts\/hooks)(?:\/|$)/i.test(name) ||
          protectedFile(name) ||
          name === "scripts/lib/factory-tools.mjs"
        )
          deny("Путь находится вне разрешённой области задачи");
      }
      if (dir) {
        const name = relative(root, absolute);
        const actual = fileVersion(root, name);
        if (input.hook_event_name === "PostToolUse") saveVersion(dir, name, actual);
        else if (actual !== (versions.has(name) ? versions.get(name) : headVersion(root, name)))
          deny("После предыдущей правки файл изменился вне воркера");
      }
    } catch {
      deny("Не удалось проверить путь файла");
    }
  }
}
