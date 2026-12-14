import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { homedir } from "node:os";

export async function findCodexExecutable(): Promise<string | undefined> {
  const root = join(
    process.env.LOCALAPPDATA || join(homedir(), "AppData", "Local"),
    "OpenAI",
    "Codex",
    "bin",
  );
  try {
    const dirs = await readdir(root, { withFileTypes: true });
    const candidates = await Promise.all(
      dirs
        .filter((d) => d.isDirectory())
        .map(async (d) => {
          const path = join(root, d.name, "codex.exe");
          try {
            return { path, time: (await stat(path)).mtimeMs };
          } catch {
            return undefined;
          }
        }),
    );
    return candidates
      .filter((v): v is { path: string; time: number } => !!v)
      .sort((a, b) => b.time - a.time)[0]?.path;
  } catch {
    return undefined;
  }
}

export function codexEnvironment(
  proxy?: string,
  source: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const allowed = [
    "PATH",
    "SystemRoot",
    "WINDIR",
    "USERPROFILE",
    "LOCALAPPDATA",
    "APPDATA",
    "TEMP",
    "TMP",
    "HOME",
    "COMSPEC",
    "PATHEXT",
    "ProgramFiles",
    "ProgramFiles(x86)",
    "SystemDrive",
  ];
  const env: NodeJS.ProcessEnv = {};
  for (const key of allowed) {
    const actual = Object.keys(source).find(
      (k) => k.toLowerCase() === key.toLowerCase(),
    );
    if (actual) env[actual] = source[actual];
  }
  env.CODEX_HOME = join(homedir(), ".codex");
  if (proxy) {
    env.HTTPS_PROXY = proxy;
    env.HTTP_PROXY = proxy;
    env.ALL_PROXY = proxy;
    env.NO_PROXY = "localhost,127.0.0.1,::1";
  }
  return env;
}
