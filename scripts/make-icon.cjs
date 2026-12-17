/*
 * Turns build/icon.svg into the 1024 px build/icon.png that electron-builder
 * packages as .icns (macOS), .ico (Windows) and the Linux icon sizes, plus the
 * tray icons the shell reads at runtime.
 *
 * Sharp renders the SVG itself and ships prebuilt for every runner, so the
 * same command works on this Mac and on each CI machine.
 */
const { mkdir, readFile, writeFile, stat } = require("node:fs/promises");
const path = require("node:path");
const sharp = require("sharp");

/* The five-bar mark, monochrome at 22 px for the macOS menu bar. Template
   images use alpha only, so the colour never matters — the system tints them. */
const TRAY_TEMPLATE = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 22 22">
  <rect x="3.2" y="8.5" width="2" height="5" fill="#000"/>
  <rect x="6.6" y="6" width="2" height="10" fill="#000"/>
  <rect x="10" y="3.5" width="2" height="15" fill="#000"/>
  <rect x="13.4" y="6" width="2" height="10" fill="#000"/>
  <rect x="16.8" y="8.5" width="2" height="5" fill="#000"/>
</svg>`;

async function main() {
  const build = path.join(__dirname, "..", "build");
  const assets = path.join(__dirname, "..", "assets");
  await mkdir(assets, { recursive: true });

  const svg = await readFile(path.join(build, "icon.svg"));
  const png = await sharp(svg).resize(1024, 1024).png().toBuffer();
  const out = path.join(build, "icon.png");
  await writeFile(out, png);

  /* Icon Composer layers are images, so the bars layer is a PNG. Render it
     from the SVG every time the icons are made, or a build would compile the
     layer from an older drawing. */
  const bars = await readFile(path.join(build, "icon.icon", "Assets", "bars.svg"));
  await sharp(bars)
    .resize(1024, 1024)
    .png()
    .toFile(path.join(build, "icon.icon", "Assets", "bars.png"));

  const template = Buffer.from(TRAY_TEMPLATE);
  await writeFile(
    path.join(assets, "trayTemplate.png"),
    await sharp(template).resize(22, 22).png().toBuffer(),
  );
  await writeFile(
    path.join(assets, "trayTemplate@2x.png"),
    await sharp(template).resize(44, 44).png().toBuffer(),
  );
  await writeFile(
    path.join(assets, "tray.png"),
    await sharp(svg).resize(32, 32).png().toBuffer(),
  );

  const { size } = await stat(out);
  console.log(`icon.png ${size} bytes · tray icons written`);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
