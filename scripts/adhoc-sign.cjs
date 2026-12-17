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
 * signs after this hook and replaces the ad-hoc signature. A marker file is
 * written then too: it tells the running app that macOS may replace it in
 * place, so an ad-hoc copy does not download an update it cannot install.
 *
 * This hook also gives macOS 26 the icon's three appearances. A flat .icns
 * has one picture, so the system turns it almost black under the Dark and
 * Clear styles and the bars disappear. build/icon.icon is the layered Icon
 * Composer source, and CFBundleIconName makes macOS render Dark and Clear from
 * its compiled Assets.car.
 *
 * actool ships only with Xcode 26. A machine that has it compiles the catalog
 * at build time; a machine without it packages the Assets.car committed in
 * build/ (the Icon catalog workflow compiles that file). Neither one runs on
 * an older macOS, where the flat .icns stays in use.
 */
const { execFileSync, spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

/** The actool version Xcode installs, or null when there is no actool. */
function actoolVersion() {
  const found = spawnSync("xcrun", ["--find", "actool"], { encoding: "utf8" });
  if (found.status !== 0) return null;
  const printed = spawnSync("xcrun", ["actool", "--version"], { encoding: "utf8" });
  const match = /<key>short-bundle-version<\/key>\s*<string>([^<]+)<\/string>/.exec(
    printed.stdout || "",
  );
  return match ? match[1].trim() : null;
}

/** Copy a compiled catalog into the app and point the bundle at it. */
function installCatalog(catalog, app) {
  fs.copyFileSync(catalog, path.join(app, "Contents", "Resources", "Assets.car"));

  const plist = path.join(app, "Contents", "Info.plist");
  const set = spawnSync("/usr/libexec/PlistBuddy", [
    "-c",
    "Set :CFBundleIconName Icon",
    plist,
  ]);
  if (set.status !== 0) {
    execFileSync("/usr/libexec/PlistBuddy", [
      "-c",
      "Add :CFBundleIconName string Icon",
      plist,
    ]);
  }
}

/** Compile build/icon.icon, or fall back to the committed catalog. */
function addLayeredIcon(context, app) {
  const source = path.join(context.packager.projectDir, "build", "icon.icon");
  if (!fs.existsSync(source)) return;

  const version = actoolVersion();
  if (version == null || Number.parseInt(version, 10) < 26) {
    const prebuilt = path.join(context.packager.projectDir, "build", "Assets.car");
    if (!fs.existsSync(prebuilt)) {
      console.log(
        `Sonora: actool 26 is not installed (found ${version ?? "none"}) and ` +
          "build/Assets.car is missing; packaging the flat icon only.",
      );
      return;
    }
    installCatalog(prebuilt, app);
    console.log("Sonora: layered icon packaged from build/Assets.car.");
    return;
  }

  const work = fs.mkdtempSync(path.join(os.tmpdir(), "sonora-icon-"));
  try {
    const icon = path.join(work, "Icon.icon");
    fs.cpSync(source, icon, { recursive: true });

    execFileSync(
      "xcrun",
      [
        "actool",
        icon,
        "--compile",
        work,
        "--output-format",
        "human-readable-text",
        "--notices",
        "--warnings",
        "--output-partial-info-plist",
        path.join(work, "assetcatalog_generated_info.plist"),
        "--app-icon",
        "Icon",
        "--include-all-app-icons",
        "--platform",
        "macosx",
        "--minimum-deployment-target",
        "11.0",
      ],
      { stdio: "inherit" },
    );

    const catalog = path.join(work, "Assets.car");
    if (!fs.existsSync(catalog)) {
      throw new Error("actool ran but wrote no Assets.car");
    }
    installCatalog(catalog, app);
    console.log(`Sonora: layered icon compiled with actool ${version}.`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

exports.default = async function adhocSign(context) {
  if (context.electronPlatformName !== "darwin") return;
  const app = path.join(
    context.appOutDir,
    `${context.packager.appInfo.productFilename}.app`,
  );

  addLayeredIcon(context, app);

  if (process.env.CSC_LINK || process.env.CSC_NAME) {
    fs.writeFileSync(path.join(app, "Contents", "Resources", "update-capable"), "");
    return;
  }

  execFileSync("codesign", ["--force", "--deep", "--sign", "-", app], {
    stdio: "inherit",
  });
};
