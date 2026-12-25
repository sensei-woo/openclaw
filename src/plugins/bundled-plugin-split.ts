import fs from "node:fs";
import path from "node:path";

/** Written by scripts/fork/build-telegram-plugin.mts into the package it produces. */
export const SPLIT_BUNDLED_PLUGIN_MARKER = "fork-build.json";

/** Bundled plugins this fork may ship as a separately built package. */
const SPLIT_BUNDLED_PLUGIN_IDS: ReadonlySet<string> = new Set(["telegram"]);

/**
 * True when a bundled plugin's directory holds its own complete build rather than entries into
 * core's shared chunks. Such code is always captured from disk, as an external plugin's is, so
 * `plugins reload` can replace it and a later config reload keeps the replacement.
 *
 * This selects how code is loaded and grants no trust: callers have already established
 * `origin: "bundled"`, which discovery gives only to directories inside the host package.
 * Reads the disk, not the plugin cache: the first swap happens under a cache without the marker.
 */
export function isSplitBundledPlugin(id: string, rootDir: string): boolean {
  return (
    SPLIT_BUNDLED_PLUGIN_IDS.has(id) &&
    path.basename(rootDir) === id &&
    fs.existsSync(path.join(rootDir, SPLIT_BUNDLED_PLUGIN_MARKER))
  );
}

/**
 * Package root of the split plugin that owns a module, for its package-local worker files. Works
 * from the captured copy too, where neither core's dist/ nor its package.json is above the module.
 */
export function findSplitBundledPluginRoot(
  modulePath: string,
  packageName: string,
): string | undefined {
  const id = packageName.replace(/^@openclaw\//u, "");
  if (!SPLIT_BUNDLED_PLUGIN_IDS.has(id)) {
    return undefined;
  }
  // Built modules sit in the package root, .setup/ or src/<dir>/.
  let dir = path.dirname(modulePath);
  for (let depth = 0; depth < 3; depth += 1) {
    if (isSplitBundledPlugin(id, dir)) {
      return dir;
    }
    dir = path.dirname(dir);
  }
  return undefined;
}
