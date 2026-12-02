// Файлы worktree и совместимость со снимками черновиков старой фабрики.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { isAbsolute, join } from "node:path";

function git(worktree, args, input) {
  const result = spawnSync("git", ["-C", worktree, "--literal-pathspecs", ...args], { input, encoding: "utf8" });
  if (result.status !== 0)
    throw new Error(result.stderr || result.error?.message || "не удалось прочитать состояние Git");
  return result.stdout;
}

export function changedPaths(worktree) {
  const paths =
    git(worktree, ["diff", "HEAD", "--name-only", "--no-renames", "-z"]) +
    git(worktree, ["ls-files", "--others", "--exclude-standard", "-z"]);
  return [...new Set(paths.split("\0").filter(Boolean))];
}

export function fileVersion(worktree, file, { raw = false, store = false } = {}) {
  const path = join(worktree, file);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  const args = store ? ["hash-object", "-w"] : ["hash-object"];
  if (stat.isSymbolicLink())
    return "120000 " + git(worktree, [...args, "--stdin"], readlinkSync(path, { encoding: "buffer" })).trim();
  if (!stat.isFile()) throw new Error(`ожидался файл: ${file}`);
  const hash = git(worktree, [...args, ...(raw ? ["--no-filters"] : []), "--", file]).trim();
  return `${stat.mode & 0o111 ? "100755" : "100644"} ${hash}`;
}

function versionPath(dir, file) {
  if (!file || isAbsolute(file) || file.split("/").some((part) => !part || part === "." || part === ".."))
    throw new Error("неверный путь черновика");
  return join(dir, createHash("sha256").update(file).digest("hex") + ".json");
}

export function savedVersions(dir) {
  const versions = new Map();
  if (existsSync(dir))
    for (const name of readdirSync(dir).filter((name) => name.endsWith(".json"))) {
      const { file, version } = JSON.parse(readFileSync(join(dir, name), "utf8"));
      if (versionPath(dir, file) !== join(dir, name)) throw new Error("неверная запись черновика");
      versions.set(file, version);
    }
  return versions;
}
