/*
 * Ad-hoc sign the packaged app.
 *
 * electron-builder skips signing when there is no Developer ID certificate,
 * and the linker signature Electron ships no longer matches the bundle once it
 * has been repacked ("code has no resources but signature indicates they must
 * be present"). Signing the whole bundle ad-hoc gives it a signature that
 * matches its contents, so it verifies and launches on any Mac once Gatekeeper
 * quarantine is removed.
 *
 * With a real certificate configured (CSC_LINK or CSC_NAME), electron-builder
 * signs after this hook and replaces the ad-hoc signature.
 */
const { execFileSync } = require("node:child_process");
const path = require("node:path");

exports.default = async function adhocSign(context) {
  if (context.electronPlatformName !== "darwin") return;
  if (process.env.CSC_LINK || process.env.CSC_NAME) return;
  const app = path.join(
    context.appOutDir,
    `${context.packager.appInfo.productFilename}.app`,
  );
  execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], {
    stdio: "inherit",
  });
};
