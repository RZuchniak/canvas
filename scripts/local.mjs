import { spawn } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const win = process.platform === "win32";
export const exe = win ? ".exe" : "";
export const work = join(root, "work");
export function environment() {
  const tools = join(work, "tools");
  const env = { ...process.env };
  if (existsSync(join(tools, "cargo"))) {
    env.CARGO_HOME = join(tools, "cargo");
    env.RUSTUP_HOME = join(tools, "rustup");
    const toolchain = win
      ? existsSync(
          join(
            env.RUSTUP_HOME,
            "toolchains",
            "1.99.1-x86_64-pc-windows-gnullvm",
          ),
        )
        ? "1.99.1-x86_64-pc-windows-gnullvm"
        : "stable-x86_64-pc-windows-gnullvm"
      : undefined;
    if (toolchain && existsSync(join(env.RUSTUP_HOME, "toolchains", toolchain)))
      env.RUSTUP_TOOLCHAIN = toolchain;
    env.PATH = [
      join(env.CARGO_HOME, "bin"),
      win ? join(tools, "llvm-mingw-20261006-msvcrt-x86_64", "bin") : "",
      env.PATH,
    ]
      .filter(Boolean)
      .join(win ? ";" : ":");
  }
  env.CARGO_TARGET_DIR ??= join(work, "target");
  env.TEMP = env.TMP = join(work, "tmp");
  mkdirSync(env.TEMP, { recursive: true });
  if (win)
    env.CARGO_TARGET_X86_64_PC_WINDOWS_GNULLVM_LINKER =
      "x86_64-w64-mingw32-clang.exe";
  return env;
}
export const cli = existsSync(
  join(work, "tools", "spacetime", `spacetimedb-cli${exe}`),
)
  ? join(work, "tools", "spacetime", `spacetimedb-cli${exe}`)
  : `spacetime${exe}`;
export const standalone = existsSync(
  join(work, "tools", "spacetime", `spacetimedb-standalone${exe}`),
)
  ? join(work, "tools", "spacetime", `spacetimedb-standalone${exe}`)
  : `spacetimedb-standalone${exe}`;
export const wasm = join(
  environment().CARGO_TARGET_DIR,
  "wasm32-unknown-unknown",
  "debug",
  "canvas_module.wasm",
);
export function launch(command, args, options = {}) {
  return spawn(command, args, {
    cwd: root,
    env: environment(),
    stdio: "inherit",
    windowsHide: true,
    ...options,
  });
}
export async function run(command, args, options = {}) {
  await new Promise((resolve, reject) => {
    const child = launch(command, args, options);
    child.on("error", reject);
    child.on("exit", (code, signal) =>
      code === 0
        ? resolve()
        : reject(new Error(`${command} failed (${signal ?? code})`)),
    );
  });
}
export async function ready(url, child) {
  for (let i = 0; i < 120; i++) {
    if (child && child.exitCode !== null)
      throw new Error(`Service exited before readiness: ${url}`);
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(1000) })).ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}
