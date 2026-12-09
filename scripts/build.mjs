import { join } from "node:path";
import { root, run, environment, exe } from "./local.mjs";
if (process.argv.includes("--help")) {
  console.log(
    "Builds Rust WASM and companion (debug), generated TypeScript bindings, and production UI. Requires local Rust/Spacetime tools and npm ci.",
  );
} else {
  const cargo = environment().CARGO_HOME
    ? join(environment().CARGO_HOME, "bin", `cargo${exe}`)
    : "cargo";
  await run(cargo, [
    "build",
    "--locked",
    "--manifest-path",
    "spacetimedb/Cargo.toml",
    "--target",
    "wasm32-unknown-unknown",
  ]);
  await run(cargo, [
    "build",
    "--locked",
    "--manifest-path",
    "companion/Cargo.toml",
  ]);
  await run(process.execPath, ["scripts/spacetime.mjs", "generate"]);
  await run(process.execPath, ["scripts/prepare-assets.mjs"]);
  await run(process.execPath, [
    join(root, "node_modules", "typescript", "bin", "tsc"),
    "-b",
  ]);
  await run(process.execPath, [
    join(root, "node_modules", "vite", "bin", "vite.js"),
    "build",
  ]);
}
