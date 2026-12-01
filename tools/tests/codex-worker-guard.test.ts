import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const guard = resolve(import.meta.dirname, "../../scripts/hooks/codex-worker-guard.mjs");

function decision(tool_name: string, tool_input: Record<string, string>, role = "sh-worker") {
  const result = spawnSync(process.execPath, [guard], {
    input: JSON.stringify({ tool_name, tool_input }),
    encoding: "utf8",
    env: { ...process.env, STUDHUB_FACTORY_ROLE: role },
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
    for (const file of [".env.example", "infra/.env.prod.example"])
      expect(decision("Edit", { file_path: file })).toBe("allow");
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
