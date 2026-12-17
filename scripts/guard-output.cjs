/*
 * Refuse to pack a macOS app inside /Applications.
 *
 * macOS treats every .app bundle under /Applications as an installed
 * application. The desktop build used to write both the arm64 and the x64
 * bundle into desktop/out, which is under /Applications on the development
 * Mac, so LaunchServices listed two Sonoras in the Open dialog.
 *
 * Local npm scripts build into ~/Library/Developer/sonora-builds instead (see
 * scripts/build.cjs). CI checks the project out somewhere else, so its out/
 * build passes this check. Running electron-builder directly against
 * /Applications now fails before anything is staged.
 */
const fs = require("node:fs");
const path = require("node:path");

/**
 * True when target is /Applications or a path inside it.
 *
 * Comparing inodes rather than strings makes `/applications` count on the
 * case-insensitive volumes macOS uses, follows symlinks to the folder, and
 * handles an output directory that does not exist yet by walking its parents.
 */
function statOrNull(target) {
  try {
    return fs.statSync(target);
  } catch {
    return null;
  }
}

/**
 * Follow symlinks, including dangling ones, without requiring the whole path
 * to exist: electron-builder may create the missing tail, so a link into
 * /Applications must count even before its target exists.
 */
function resolveSymlinks(target) {
  let resolved = path.resolve(target);
  for (let depth = 0; depth < 40; depth++) {
    const root = path.parse(resolved).root;
    const parts = resolved.slice(root.length).split(path.sep).filter(Boolean);
    let current = root;
    let linkAt = -1;

    for (let i = 0; i < parts.length; i++) {
      current = path.join(current, parts[i]);
      let stat;
      try {
        stat = fs.lstatSync(current);
      } catch {
        break;
      }
      if (stat.isSymbolicLink()) {
        linkAt = i;
        break;
      }
    }

    if (linkAt === -1) return resolved;
    const link = fs.readlinkSync(current);
    resolved = path.resolve(
      path.dirname(current),
      link,
      ...parts.slice(linkAt + 1),
    );
  }
  return resolved;
}

function insideApplications(target) {
  const apps = statOrNull("/Applications");
  if (!apps) return false;

  let current = resolveSymlinks(target);
  while (true) {
    const stat = statOrNull(current);
    if (stat && stat.dev === apps.dev && stat.ino === apps.ino) return true;
    const parent = path.dirname(current);
    if (parent === current) return false;
    current = parent;
  }
}

exports.insideApplications = insideApplications;

exports.default = async function guardOutput(context) {
  if (context.electronPlatformName !== "darwin") return;
  if (!insideApplications(context.outDir)) return;

  throw new Error(
    `Refusing to build Sonora into ${context.outDir}: macOS lists every .app ` +
      "under /Applications as an installed app, and a dual-arch build there " +
      "leaves two Sonoras for LaunchServices to show. Build with npm " +
      "(output goes to ~/Library/Developer/sonora-builds) or set " +
      "SONORA_BUILD_DIR to a folder outside /Applications.",
  );
};
