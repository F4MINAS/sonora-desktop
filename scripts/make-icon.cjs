/*
 * Turns build/icon.svg into the 1024 px build/icon.png that electron-builder
 * packages as .icns (macOS), .ico (Windows) and the Linux icon sizes.
 *
 * Sharp renders the SVG itself and ships prebuilt for every runner, so the
 * same command works on this Mac and on each CI machine.
 */
const { readFile, writeFile, stat } = require("node:fs/promises");
const path = require("node:path");
const sharp = require("sharp");

async function main() {
  const build = path.join(__dirname, "..", "build");
  const svg = await readFile(path.join(build, "icon.svg"));
  const png = await sharp(svg).resize(1024, 1024).png().toBuffer();
  const out = path.join(build, "icon.png");
  await writeFile(out, png);
  const { size } = await stat(out);
  console.log(`icon.png ${size} bytes`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
