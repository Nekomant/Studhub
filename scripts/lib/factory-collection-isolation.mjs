import { existsSync, realpathSync } from "node:fs";

// Ограничения наследуются дочерними процессами Vitest. При отсутствии изоляции сбор не запускается.
export function isolatedNode(temp, readDirs, root, args) {
  const node = realpathSync(process.execPath);
  const writable = realpathSync(temp);
  const libs = [...new Set(readDirs.flatMap((path) => [path, realpathSync(path)]))];
  if (process.platform === "darwin") {
    const subtree = (path) => "(subpath " + JSON.stringify(path) + ")";
    const profile = [
      '(version 1)(deny default)(import "system.sb")(deny file-write*)(allow process-fork process-exec)(allow signal (target self))',
      "(allow process-info* sysctl-read file-read-metadata)",
      "(allow file-read* file-map-executable " +
        ["/System", "/usr/lib", "/usr/share", "/Library/Apple", "/dev", ...libs, writable].map(subtree).join(" ") +
        " (literal " +
        JSON.stringify(node) +
        ') (literal "/private/etc/localtime"))',
      "(allow file-write* " + subtree(writable) + ' (literal "/dev/null"))',
      "(allow system-socket (socket-domain AF_UNIX))",
    ].join("\n");
    return ["/usr/bin/sandbox-exec", ["-p", profile, node, ...args]];
  }
  if (process.platform === "linux") {
    const flags = ["--die-with-parent", "--unshare-all", "--new-session", "--proc", "/proc", "--dev", "/dev"];
    for (const path of ["/usr", "/lib", "/lib64", "/bin", "/etc/ld.so.cache", node, ...libs]) {
      if (existsSync(path)) flags.push("--ro-bind", path, path);
    }
    return [
      "/usr/bin/bwrap",
      [...flags, "--bind", writable, writable, "--remount-ro", "/", "--chdir", root, node, ...args],
    ];
  }
  throw new Error("На этой платформе изоляция сбора Vitest не настроена");
}
