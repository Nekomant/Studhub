#!/usr/bin/env node
// Ограничение для воркера фабрики. Дополнительная проверка диффа остаётся в factory.mjs:
// хуки Codex не являются полной границей безопасности для каждого инструмента.
import { readFileSync } from "node:fs";
import { matchesRule, WORKER_ALLOWED, WORKER_DISALLOWED } from "../lib/factory-tools.mjs";

if (process.env.STUDHUB_FACTORY_ROLE !== "sh-worker") process.exit(0);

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
if (tool === "Bash") {
  const command = arg.command;
  if (typeof command !== "string" || /[\n;|`]|&&|\|\||\$\(/.test(command)) deny("Составные команды воркеру запрещены");
  const allowed = WORKER_ALLOWED.filter(
    (rule) => !/^Bash\((?:backlog|git (?:add|commit|push|switch|branch|fetch|mv|rm|restore))/.test(rule),
  );
  if (
    !allowed.some((rule) => matchesRule(rule, command)) ||
    WORKER_DISALLOWED.some((rule) => matchesRule(rule, command))
  )
    deny("Команда не входит в права воркера фабрики");
} else if (["apply_patch", "Edit", "Write"].includes(tool)) {
  const payload = JSON.stringify(arg);
  if (/(?:^|[\/\s"'])backlog\/|\.codex\/hooks\.json|codex-worker-guard\.mjs/.test(payload))
    deny("Воркер не меняет backlog и правила своих прав");
}
