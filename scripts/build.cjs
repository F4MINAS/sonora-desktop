/*
 * Build Sonora outside /Applications.
 *
 * This checkout lives under /Applications. electron-builder's default out/
 * therefore puts .app bundles where macOS looks for installed applications,
 * and the dual-arch mac build produced two Sonora.app copies for LaunchServices
 * to list. This wrapper sends every local npm build to
 * ~/Library/Developer/sonora-builds on macOS (or SONORA_BUILD_DIR), a folder
 * outside Spotlight's index. Other platforms build into ~/sonora-builds. CI
 * is unaffected because the workflow calls electron-builder directly and
 * still uses out/. The guard is what keeps /Applications clear; a build
 * bundle elsewhere can still be registered by macOS if it is opened.
 *
 * scripts/guard-output.cjs enforces the same rule inside electron-builder, so
 * a direct `electron-builder --config.directories.output=/Applications/...`
 * fails too.
 */
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { insideApplications } = require("./guard-output.cjs");

const projectDir = path.resolve(__dirname, "..");
const defaultOutput =
  process.platform === "darwin"
    ? path.join(os.homedir(), "Library", "Developer", "sonora-builds")
    : path.join(os.homedir(), "sonora-builds");
const outputDir = path.resolve(process.env.SONORA_BUILD_DIR || defaultOutput);

if (process.platform === "darwin" && insideApplications(outputDir)) {
  console.error(
    `Refusing to build into ${outputDir}: builds must stay outside ` +
      "/Applications so the unpacked bundles are not listed as installed " +
      "apps. Choose another SONORA_BUILD_DIR.",
  );
  process.exit(1);
}

fs.mkdirSync(outputDir, { recursive: true });

const cli = path.join(projectDir, "node_modules", "electron-builder", "cli.js");
const args = process.argv.slice(2);

console.log(`Sonora build output: ${outputDir}`);

const result = spawnSync(
  process.execPath,
  [cli, ...args, `--config.directories.output=${outputDir}`],
  { cwd: projectDir, stdio: "inherit", env: process.env },
);

if (result.error) {
  console.error(result.error);
  process.exit(1);
}
process.exit(result.status ?? 1);
