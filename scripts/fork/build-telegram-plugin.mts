// Builds extensions/telegram alone into a complete replacement for dist/extensions/telegram.
//
//   node --import ./scripts/tsx.mjs scripts/fork/build-telegram-plugin.mts --out <dir> [--dirty]
//
// Core's own build splits Telegram over dist/'s shared chunks, so changing it there means building
// and installing all of core. This output imports core only through openclaw/plugin-sdk/*, as an
// external plugin does, and carries fork-build.json, which makes the Gateway load it from this
// folder (src/plugins/bundled-plugin-split.ts). FORK-TELEGRAM.md covers installing it.
//
// --out gets package/ (the folder to install) and checks.log. --dirty allows uncommitted
// changes and says so in the build's name; without it the build must match a commit.
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { build } from "tsdown";
import { SPLIT_BUNDLED_PLUGIN_MARKER } from "../../src/plugins/bundled-plugin-split.ts";
import { copyBundledPluginMetadata } from "../copy-bundled-plugin-metadata.mts";
import { preparePackageRuntimeAssets } from "../lib/plugin-npm-runtime-assets.mts";
import {
  createPluginNpmRuntimeBuildOptions,
  listMissingPluginNpmRuntimeHostExports,
  resolvePluginNpmRuntimeBuildPlan,
} from "../lib/plugin-npm-runtime-build.mts";

const ID = "telegram";
const repoRoot = path.resolve(import.meta.dirname, "../..");
const packageDir = path.join(repoRoot, "extensions", ID);
const started = Date.now();

const args = process.argv.slice(2);
const outIndex = args.indexOf("--out");
const out = outIndex === -1 ? undefined : args[outIndex + 1];
if (!out) {
  throw new Error("usage: build-telegram-plugin.mts --out <dir> [--dirty]");
}
const outDir = path.resolve(out);
const packageOut = path.join(outDir, "package");

const git = (...params: string[]) =>
  execFileSync("git", params, { cwd: repoRoot, encoding: "utf8" }).trim();
const dirty = git("status", "--porcelain", "--", "extensions/telegram", "src", "packages") !== "";
if (dirty && !args.includes("--dirty")) {
  throw new Error(
    "Uncommitted changes in extensions/telegram, src or packages: commit, or pass --dirty.",
  );
}

/** Run a repository check, returning its combined output instead of interleaving it. */
function check(
  name: string,
  params: string[],
): Promise<{ name: string; ok: boolean; log: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, params, { cwd: repoRoot });
    let log = "";
    child.stdout.on("data", (chunk: Buffer) => (log += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (log += chunk.toString()));
    child.on("error", reject);
    child.on("close", (code) => resolve({ name, ok: code === 0, log }));
  });
}

async function buildRuntime() {
  const plan = resolvePluginNpmRuntimeBuildPlan({ repoRoot, packageDir });
  if (!plan) {
    throw new Error("extensions/telegram has no runtime build plan");
  }
  // There is no npm install behind this folder: packages the host does not itself depend on
  // (quickjs-wasi today) would not resolve at run time, so they are bundled.
  const hostDependencies = plan.rootPackageJson?.dependencies ?? {};
  const dependencies = Object.fromEntries(
    Object.entries(plan.packageJson.dependencies ?? {}).filter(
      ([name]) => name in hostDependencies,
    ),
  );
  const packageJson = { ...plan.packageJson, dependencies };
  fs.rmSync(plan.outDir, { recursive: true, force: true });
  for (const options of createPluginNpmRuntimeBuildOptions(
    { ...plan, packageJson },
    { logLevel: "warn" },
  )) {
    await build(options);
  }
  const missing = listMissingPluginNpmRuntimeHostExports(plan);
  if (missing.length > 0) {
    throw new Error(`Telegram imports SDK paths core does not export: ${missing.join(", ")}`);
  }
  await preparePackageRuntimeAssets(plan);
  return { ...plan, dependencies };
}

fs.mkdirSync(outDir, { recursive: true });
const [plan, ...checks] = await Promise.all([
  buildRuntime(),
  check("type check", [
    "scripts/run-tsgo.mjs",
    "-p",
    "scripts/fork/tsconfig.telegram.json",
    "--incremental",
  ]),
  // Core validates channels.telegram against the schema compiled into it, not this package's copy.
  check("config schema", [
    "--import",
    "./scripts/tsx.mjs",
    "scripts/generate-bundled-channel-config-metadata.ts",
    "--check",
  ]),
]);
fs.writeFileSync(
  path.join(outDir, "checks.log"),
  checks.map(({ name, ok, log }) => `## ${name}: ${ok ? "ok" : "FAILED"}\n${log}`).join("\n"),
);
const failed = checks.filter(({ ok }) => !ok);
if (failed.length > 0) {
  for (const { name, log } of failed) {
    console.error(`${name} failed:\n${log}`);
  }
  if (failed.some(({ name }) => name === "config schema")) {
    console.error(
      "The Telegram config schema changed. Run scripts/generate-bundled-channel-config-metadata.ts, " +
        "commit it, and ship a core build: a plugin reload alone cannot add a config key.",
    );
  }
  process.exit(1);
}

// Manifest, package.json and icons come from the same code core's build uses.
const metadataDir = path.join(repoRoot, "dist", "extensions", ID);
copyBundledPluginMetadata({ repoRoot, pluginIds: new Set([ID]) });
fs.rmSync(packageOut, { recursive: true, force: true });
fs.cpSync(plan.outDir, packageOut, { recursive: true });
for (const file of ["README.md", "openclaw.plugin.json", "package.json"]) {
  fs.copyFileSync(path.join(metadataDir, file), path.join(packageOut, file));
}
// Name only what is still imported; a loader checks that every declared dependency is installed.
const packageJsonPath = path.join(packageOut, "package.json");
const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
fs.writeFileSync(
  packageJsonPath,
  `${JSON.stringify({ ...packageJson, dependencies: plan.dependencies }, null, 2)}\n`,
);
for (const icon of ["activity.svg", "icon.png"]) {
  fs.copyFileSync(path.join(packageDir, "assets", icon), path.join(packageOut, "assets", icon));
}
fs.rmSync(plan.outDir, { recursive: true, force: true });

const commit = git("rev-parse", "HEAD");
fs.writeFileSync(
  path.join(packageOut, SPLIT_BUNDLED_PLUGIN_MARKER),
  `${JSON.stringify(
    {
      id: ID,
      version: plan.packageJson.version,
      commit,
      ...(dirty ? { dirty: true } : {}),
      builtAt: new Date().toISOString(),
    },
    null,
    2,
  )}\n`,
);
console.log(
  `built ${ID} ${commit.slice(0, 12)}${dirty ? " (dirty)" : ""} in ${((Date.now() - started) / 1000).toFixed(1)} s`,
);
console.log(packageOut);
