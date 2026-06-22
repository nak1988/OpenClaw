// Builds platform shell argv for Node-driven command execution.
import fs from "node:fs";
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";

// Node shell command construction keeps platform shell flags centralized for
// system.run and related command execution paths.
/** Build argv for running a command through the platform default shell. */
export function buildNodeShellCommand(command: string, platform?: string | null) {
  const normalized = normalizeLowercaseStringOrEmpty((platform ?? "").trim());
  if (normalized.startsWith("win")) {
    return ["cmd.exe", "/d", "/s", "/c", command];
  }
  return ["/bin/sh", "-lc", command];
}

export type NodeShellFilesystem = Pick<typeof fs, "existsSync">;

export function resolveNodeShellCommand(
  argv: string[],
  filesystem: NodeShellFilesystem = fs,
): { argv: string[]; changed: boolean } {
  if (argv[0] !== "/bin/sh") {
    return { argv, changed: false };
  }
  if (filesystem.existsSync("/bin/sh") || !filesystem.existsSync("/usr/bin/sh")) {
    return { argv, changed: false };
  }
  return {
    argv: ["/usr/bin/sh", ...argv.slice(1)],
    changed: true,
  };
}
