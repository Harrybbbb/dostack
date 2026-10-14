// Draws DoStack's Mac icons from the logo (apps/web components/layout/ProductMark.tsx): the app icon
// (build/icon.icns), the menu bar template icon (static/trayTemplate*.png) and the .dmg window background
// (build/dmg-background.tiff). Monochrome like the logo: a white mark on a near-black tile, no color.
// Run `pnpm --filter @agentos/desktop icons` after changing the mark; the outputs are committed.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const work = mkdtempSync(join(tmpdir(), "dostack-icons-"));

// The mark's strokes, on its 24×24 grid.
const MARK = `
  <path d="M4.5 7 7.6 10 13.8 3.8"/>
  <path d="M4.5 14.6h15"/>
  <path d="M4.5 20h9"/>`;

function mark(color, size, x, y) {
  const scale = size / 24;
  return `<g transform="translate(${x} ${y}) scale(${scale})" fill="none" stroke="${color}" stroke-width="2.6"
    stroke-linecap="round" stroke-linejoin="round">${MARK}</g>`;
}

// Apple's icon grid: an 824×824 rounded square inside the 1024 canvas, with a soft shadow.
const appIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">
  <defs>
    <filter id="shadow" x="-10%" y="-10%" width="120%" height="125%">
      <feDropShadow dx="0" dy="12" stdDeviation="14" flood-color="#000" flood-opacity="0.28"/>
    </filter>
  </defs>
  <rect x="100" y="100" width="824" height="824" rx="186" fill="#141416" filter="url(#shadow)"/>
  <rect x="100.75" y="100.75" width="822.5" height="822.5" rx="185.25" fill="none" stroke="#ffffff" stroke-opacity="0.09" stroke-width="1.5"/>
  ${mark("#F5F5F7", 456, 284, 290)}
</svg>`;

async function png(svg, size, file) {
  await sharp(Buffer.from(svg), { density: 72 * (size / 1024) * 4 })
    .resize(size, size)
    .png()
    .toFile(file);
}

// App icon → .iconset → .icns
const iconset = join(work, "icon.iconset");
mkdirSync(iconset);
for (const base of [16, 32, 128, 256, 512]) {
  await png(appIcon, base, join(iconset, `icon_${base}x${base}.png`));
  await png(appIcon, base * 2, join(iconset, `icon_${base}x${base}@2x.png`));
}
execFileSync("iconutil", ["-c", "icns", iconset, "-o", join(root, "build/icon.icns")]);
await png(appIcon, 1024, join(root, "build/icon.png"));

// Menu bar: a template image (black + alpha; macOS tints it), 18pt with a little air around the mark.
const tray = (
  size,
) => `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  ${mark("#000", size * 0.86, size * 0.07, size * 0.07)}
</svg>`;
for (const [scale, suffix] of [
  [1, ""],
  [2, "@2x"],
]) {
  await sharp(Buffer.from(tray(18 * scale)))
    .png()
    .toFile(join(root, `static/trayTemplate${suffix}.png`));
}

// The .dmg window: the canvas color, and an arrow from the app to Applications.
const background = (
  scale,
) => `<svg xmlns="http://www.w3.org/2000/svg" width="${560 * scale}" height="${380 * scale}" viewBox="0 0 560 380">
  <rect width="560" height="380" fill="#F5F5F7"/>
  <g fill="none" stroke="#111113" stroke-opacity="0.32" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
    <path d="M238 190h82"/>
    <path d="M308 178l12 12-12 12"/>
  </g>
  <text x="280" y="318" text-anchor="middle" font-family="-apple-system, Helvetica Neue, sans-serif" font-size="13"
    fill="#111113" fill-opacity="0.55">Drag DoStack to Applications</text>
</svg>`;
const backgrounds = [];
for (const scale of [1, 2]) {
  const file = join(work, `background${scale === 2 ? "@2x" : ""}.png`);
  await sharp(Buffer.from(background(scale)))
    .png()
    .toFile(file);
  backgrounds.push(file);
}
execFileSync("tiffutil", ["-cathidpicheck", ...backgrounds, "-out", join(root, "build/dmg-background.tiff")]);

rmSync(work, { recursive: true, force: true });
console.log("Icons written: build/icon.icns, build/icon.png, static/trayTemplate*.png, build/dmg-background.tiff");
