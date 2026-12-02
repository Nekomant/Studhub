import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const guard = resolve(import.meta.dirname, "../../scripts/hooks/codex-worker-guard.mjs");

const stateModule = new URL("../../scripts/lib/factory-state.mjs", import.meta.url).href;
const taskId = "SH-901";
let worktree: string;

beforeAll(() => {
  worktree = realpathSync(mkdtempSync(resolve(tmpdir(), "studhub-worker-guard-")));
  execFileSync("git", ["init", "-q"], { cwd: worktree });
  execFileSync(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { createTask } from ${JSON.stringify(stateModule)}; createTask(process.argv[1], { agent_baseline: { excluded: [] } });`,
      taskId,
    ],
    { cwd: worktree },
  );
});

afterAll(() => {
  if (worktree) rmSync(worktree, { recursive: true, force: true });
});

function decision(tool_name: string, tool_input: Record<string, string>, role = "sh-worker") {
  const result = spawnSync(process.execPath, [guard], {
    input: JSON.stringify({ tool_name, tool_input }),
    encoding: "utf8",
    cwd: worktree,
    env: {
      ...process.env,
      STUDHUB_FACTORY_ROLE: role,
      STUDHUB_FACTORY_WORKTREE: worktree,
      STUDHUB_FACTORY_TASK_ID: taskId,
    },
  });
  expect(result.status).toBe(0);
  return result.stdout ? JSON.parse(result.stdout).hookSpecificOutput?.permissionDecision : "allow";
}

describe("Codex: права воркера фабрики", () => {
  it("[SH-108 AC-1] воркер не меняет статус задачи через backlog CLI", () => {
    expect(decision("Bash", { command: "backlog task edit SH-108 -s Done" })).toBe("deny");
  });

  it("[SH-108 AC-1] воркер не пишет в backlog через apply_patch", () => {
    expect(decision("apply_patch", { command: "*** Update File: backlog/tasks/sh-108.md" })).toBe("deny");
  });

  it("[SH-108 AC-1] проверяет пути патча, включая назначение переноса", () => {
    expect(decision("Write", { file_path: ".env" })).toBe("deny");
    expect(decision("Edit", { file_path: "cert.pem" })).toBe("deny");
    for (const file of [".env", "infra/.env.prod", ".env.staging"]) {
      expect(decision("Bash", { command: `head ${file}` })).toBe("deny");
      expect(decision("Read", { file_path: file })).toBe("deny");
      expect(decision("Edit", { file_path: file })).toBe("deny");
    }
    for (const file of [".env.example", "infra/.env.prod.example"]) {
      expect(decision("Bash", { command: `head -n 5 ${file}` })).toBe("allow");
      expect(decision("Read", { file_path: file })).toBe("allow");
      expect(decision("Edit", { file_path: file })).toBe("allow");
    }
    for (const file of ["cert.pem", "id_rsa_test"]) expect(decision("Bash", { command: `head ${file}` })).toBe("deny");
    const patch = "*** Begin Patch\n*** Update File: README.md\n+См. backlog/tasks/\n*** End Patch";
    expect(decision("apply_patch", { input: patch })).toBe("allow");
    expect(decision("apply_patch", { input: "*** Update File: README.md\n*** Move to: backlog/other.md" })).toBe(
      "deny",
    );
  });

  it("[SH-108 AC-1] запрещает запись через перенаправление и применяет правила верификатора", () => {
    expect(decision("Bash", { command: "git status > report.txt" })).toBe("deny");
    expect(decision("Bash", { command: "git status" }, "sh-verifier")).toBe("allow");
    expect(decision("Bash", { command: "git add README.md" }, "sh-verifier")).toBe("deny");
  });

  it("[SH-108 AC-1] воркер может запускать проверку тестов", () => {
    expect(decision("Bash", { command: "pnpm test" })).toBe("allow");
  });
});
