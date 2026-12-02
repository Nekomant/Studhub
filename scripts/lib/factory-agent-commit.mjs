import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

function gitIn(worktree, env = process.env) {
  return (...args) => {
    const result = spawnSync("git", ["-C", worktree, "--literal-pathspecs", ...args], { encoding: "utf8", env });
    if (result.status !== 0)
      throw new Error(
        result.stderr?.trim() || result.error?.message || `git ${args[0]}: ${result.signal ?? result.status}`,
      );
    return result.stdout.trim();
  };
}

export function prepareAgentTree(worktree, head, files) {
  const dir = mkdtempSync(join(tmpdir(), "studhub-agent-index-"));
  try {
    const git = gitIn(worktree, { ...process.env, GIT_INDEX_FILE: join(dir, "index") });
    git("read-tree", head);
    if (files.length) git("add", "-A", "--", ...files);
    return git("write-tree");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export class AgentCommitRejected extends Error {}

export function finishAgentCommit(worktree, { head, tree, message, amend, phase }, currentHead) {
  const git = gitIn(worktree);
  const baseTree = git("rev-parse", `${head}^{tree}`);
  const subject = amend ? git("show", "-s", "--format=%s", head) : message;
  const parents = amend ? git("show", "-s", "--format=%P", head) : head;
  const expected = `${tree}\n${parents}\n${subject}`;
  if (currentHead === head) {
    const index = git("write-tree");
    if (index !== baseTree && index !== tree) throw new Error("в индексе есть посторонние изменения");
    if (tree === baseTree) {
      if (phase === "red") throw new AgentCommitRejected("агент не оставил изменений для красного коммита");
      return head;
    }
    if (index !== tree) git("read-tree", tree);
    try {
      git("commit", ...(amend ? ["--amend", "--no-edit"] : ["-m", message]));
    } catch (error) {
      // При отказе Git верни индекс к базе. Черновик в worktree нужен для исправления причины.
      if (git("rev-parse", "HEAD") !== head || git("write-tree") !== tree) throw error;
      git("read-tree", baseTree);
      throw new AgentCommitRejected(error.message);
    }
  }
  const committed = git("rev-parse", "HEAD");
  if (git("show", "-s", "--format=%T%n%P%n%s", committed) !== expected)
    throw new Error("HEAD отличается от ожидаемого коммита агента");
  if (git("write-tree") !== tree) throw new Error("индекс Git отличается от коммита агента");
  return committed;
}
