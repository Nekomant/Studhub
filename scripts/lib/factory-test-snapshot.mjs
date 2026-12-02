import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { isolatedNode } from "./factory-collection-isolation.mjs";

const factoryRoot = fileURLToPath(new URL("../../", import.meta.url));
const collector = fileURLToPath(new URL("./factory-vitest-collection.mjs", import.meta.url));

// Для workspace-зависимостей pnpm ссылка ведёт к исходникам. В снимке она должна вести к той же версии, что и тест.
function linkDependencies(installed, destination, workspacePackages) {
  mkdirSync(destination);
  for (const entry of readdirSync(installed, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const from = join(installed, entry.name);
    const to = join(destination, entry.name);
    if (entry.name.startsWith("@")) linkDependencies(from, to, workspacePackages);
    else if (existsSync(from)) symlinkSync(workspacePackages.get(realpathSync(from)) ?? from, to);
  }
}

// Временный индекс извлекает и существующий коммит, и ещё не закоммиченное дерево.
// Ветки, рабочие файлы пользователя и основной индекс не меняются.
export function collectVitestNames(worktree, tree, files) {
  if (!files.length) return [];
  const temp = mkdtempSync(join(tmpdir(), "studhub-collection-"));
  const root = join(temp, "snapshot");
  try {
    mkdirSync(root);
    const gitOptions = { cwd: worktree, env: { ...process.env, GIT_INDEX_FILE: join(temp, "index") } };
    execFileSync("git", ["read-tree", tree], gitOptions);
    execFileSync("git", ["checkout-index", "--all", "--prefix=" + root + "/"], gitOptions);
    const packages = [""];
    for (const group of ["apps", "packages", "tests"]) {
      if (!existsSync(join(root, group))) continue;
      for (const entry of readdirSync(join(root, group), { withFileTypes: true })) {
        if (entry.isDirectory()) packages.push(join(group, entry.name));
      }
    }
    const workspacePackages = new Map(packages.map((pkg) => [join(realpathSync(worktree), pkg), join(root, pkg)]));
    const readDirs = [join(factoryRoot, "node_modules")];
    for (const pkg of packages) {
      let modules = join(worktree, pkg, "node_modules");
      if (!pkg && !existsSync(modules)) modules = join(factoryRoot, "node_modules");
      if (existsSync(modules)) {
        readDirs.push(modules);
        linkDependencies(modules, join(root, pkg, "node_modules"), workspacePackages);
      }
    }
    const output = join(temp, "tests.json");
    const script = join(temp, "collect.mjs");
    copyFileSync(collector, script);
    copyFileSync(join(factoryRoot, "scripts/lib/factory-test-source.mjs"), join(temp, "factory-test-source.mjs"));
    symlinkSync(join(factoryRoot, "node_modules"), join(temp, "node_modules"), "dir");
    const [command, args] = isolatedNode(temp, readDirs, root, [script, output, ...files]);
    execFileSync(command, args, {
      cwd: root,
      env: { PATH: process.env.PATH, HOME: temp, TMPDIR: temp, NODE_ENV: "test", VITEST: "true" },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 60_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    return JSON.parse(readFileSync(output, "utf8"));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
