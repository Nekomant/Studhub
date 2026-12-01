// Один набор хуков фабрики для всех веток, включая подготовленные до установки Codex.
import { spawn, spawnSync } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
const handler =
  quote(process.execPath) + " " + quote(fileURLToPath(new URL("../hooks/codex-worker-guard.mjs", import.meta.url)));
const matchers = {
  PreToolUse: "^(Bash|exec_command|apply_patch|Edit|Write)$",
  PostToolUse: "^(apply_patch|Edit|Write)$",
};

export function factoryHookArgs() {
  return Object.entries(matchers).flatMap(([event, matcher]) => [
    "-c",
    `hooks.${event}=[{matcher=${JSON.stringify(matcher)},hooks=[{type="command",command=${JSON.stringify(handler)}}]}]`,
  ]);
}

export function assertFactoryHooks(command, worktree) {
  const result = spawnSync(process.execPath, [fileURLToPath(import.meta.url), command], {
    cwd: worktree,
    encoding: "utf8",
    timeout: 15_000,
  });
  if (result.status !== 0)
    throw new Error(result.stderr?.trim() || result.error?.message || "не удалось проверить хуки Codex");
}

async function check(command) {
  const args = factoryHookArgs();
  const child = spawn(command, [...args, "app-server"], { stdio: ["pipe", "pipe", "ignore"], timeout: 12_000 });
  const reader = createInterface({ input: child.stdout });
  function send(id, method, params) {
    child.stdin.write(JSON.stringify({ id, method, params }) + "\n");
  }
  child.stdin.on("error", () => {});
  child.once("error", () => reader.close());
  try {
    send(1, "initialize", {
      clientInfo: { name: "studhub-factory", version: "1" },
      capabilities: { experimentalApi: true },
    });
    for await (const line of reader) {
      const reply = JSON.parse(line);
      if (reply.error) throw new Error(reply.error.message);
      if (reply.id === 1) send(2, "hooks/list", { cwds: [process.cwd()] });
      if (reply.id !== 2) continue;
      const hooks = reply.result.data.flatMap((entry) => entry.hooks);
      const ready = Object.entries(matchers).every(([event, matcher]) =>
        hooks.some(
          (hook) =>
            hook.source === "sessionFlags" &&
            hook.command === handler &&
            hook.matcher === matcher &&
            hook.eventName.toLowerCase() === event.toLowerCase() &&
            hook.enabled &&
            hook.trustStatus === "trusted",
        ),
      );
      if (!ready)
        throw new Error(
          "Codex не подтвердил хуки фабрики. Запустите node scripts/lib/factory-codex-hooks.mjs --inspect, затем введите /hooks в Codex и проверьте PreToolUse и PostToolUse.",
        );
      return;
    }
    throw new Error("Codex завершился до проверки хуков");
  } finally {
    reader.close();
    child.stdin.end();
    child.kill();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv[2] === "--inspect") {
      process.stderr.write("Когда откроется Codex, введите /hooks и нажмите Enter.\n");
      const ui = spawnSync("codex", factoryHookArgs(), { stdio: "inherit" });
      process.exitCode = ui.status ?? 1;
    } else await check(process.argv[2]);
  } catch (error) {
    process.stderr.write(error.message + "\n");
    process.exitCode = 1;
  }
}
