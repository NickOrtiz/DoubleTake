import { execFileSync } from "node:child_process";
import type { Code } from "../core/schema.ts";
import { InputError } from "../core/targets.ts";

/** Reads the commit of a folder. It only runs read-only Git commands. */
export function readCode(folder: string): Code {
  const git = (...args: string[]) => execFileSync("git", ["--no-optional-locks", "-C", folder, ...args], { encoding: "utf8", maxBuffer: 2 ** 28, stdio: ["ignore", "pipe", "pipe"] }).trim();
  try {
    return { commit: git("rev-parse", "--verify", "HEAD"), uncommitted: git("status", "--porcelain") !== "" };
  } catch {
    throw new InputError(`Git found no commit in ${folder}`);
  }
}
