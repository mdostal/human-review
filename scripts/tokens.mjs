// Writes docs/tokens.css from .pHive/brand/tokens.json. With --check it changes nothing, and fails when the two
// differ, when a colour elsewhere was not updated, or when a pair of colours is hard to read.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const at = (path) => new URL(`../${path}`, import.meta.url);
const read = (path) => readFileSync(at(path), "utf8");

const LATIN = "U+20-7E,U+A0-FF,U+131,U+152-153,U+2C6,U+2DA,U+2DC,U+2009,U+2013-2014,U+2018-201A,U+201C-201E,U+2022,U+2026,U+2039-203A,U+20AC,U+2122,U+2212";
const LATIN_EXT = "U+100-107,U+10A-113,U+116-11B,U+11E-123,U+126-127,U+12A-130,U+132-133,U+136-137,U+139-13E,U+141-148,U+150-151,U+154-155,U+158-15B,U+15E-165,U+16A-16B,U+16E-17E,U+192,U+218-21B,U+1E80-1E85,U+1E9E,U+1EF2-1EF3,U+20B9";

const face = (name, range, letters) => `@font-face {
  font-family: "Atkinson Hyperlegible ${name}";
  font-weight: 200 800;
  font-display: optional;
  src: url("fonts/atkinson-hyperlegible-${name.toLowerCase()}-${range}-wght-normal.woff2") format("woff2");
  unicode-range: ${letters};
}`;

function cssValue({ $type, $value }) {
  if ($type === "fontFamily") return $value.map((name) => (name.includes(" ") ? `"${name}"` : name)).join(", ");
  if ($type === "cubicBezier") return `cubic-bezier(${$value.join(", ")})`;
  return $value;
}
const lines = (prefix, group) => Object.entries(group).map(([name, token]) => `--hr-${prefix}${name}: ${cssValue(token)};`);
const block = (rules) => rules.map((rule) => `  ${rule}\n`).join("");

export function css({ color, font, spacing, radius, motion }) {
  const light = lines("", color.light);
  const dark = ["color-scheme: dark;", ...lines("", color.dark)];
  const rest = [
    ...lines("font-", font.family), ...lines("weight-", font.weight), ...lines("text-", font.size), ...lines("leading-", font["line-height"]),
    ...lines("space-", spacing), ...lines("radius-", radius), ...lines("dur-", motion.duration), ...lines("ease-", motion.easing),
  ];
  return `/* Made by \`node scripts/tokens.mjs\` from .pHive/brand/tokens.json. Change that file, not this one. */
${["Next", "Mono"].flatMap((name) => [face(name, "latin", LATIN), face(name, "latin-ext", LATIN_EXT)]).join("\n")}
:root {
${block(["color-scheme: light;", ...light, ...rest])}}
@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
${block(dark).replace(/^/gm, "  ").trimEnd()}
  }
}
:root[data-theme="dark"] {
${block(dark)}}
`;
}

function brightness(hex) {
  const [r, g, b] = hex.match(/[\da-f]{2}/gi).map((part) => {
    const value = Number.parseInt(part, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
export function contrast(one, other) {
  const [low, high] = [brightness(one), brightness(other)].sort((a, b) => a - b);
  return (high + 0.05) / (low + 0.05);
}

/** Every pair of the rules in tokens.json that is too close, in either theme. */
export function hardToRead(tokens) {
  return Object.entries(tokens.color).flatMap(([theme, colors]) =>
    tokens.$extensions["com.mdostal.human-review"].contrast.flatMap(({ text, on, min }) => on.flatMap((ground) => {
      const ratio = contrast(colors[text].$value, colors[ground].$value);
      return ratio >= min ? [] : [`${theme}: ${text} on ${ground} has ${ratio.toFixed(2)}, and needs ${min}`];
    })));
}

/** Files that can't use a CSS variable and repeat a colour. */
function repeated({ light, dark }) {
  const problems = [];
  for (const file of ["web/index.html", "docs/index.html"]) {
    for (const [theme, colors] of Object.entries({ light, dark })) {
      if (!read(file).includes(`content="${colors.canvas.$value}" media="(prefers-color-scheme: ${theme})"`)) problems.push(`${file}: the ${theme} theme-color is not ${colors.canvas.$value}`);
    }
  }
  const manifest = JSON.parse(read("web/manifest.webmanifest"));
  for (const key of ["background_color", "theme_color"]) {
    if (manifest[key] !== light.canvas.$value) problems.push(`web/manifest.webmanifest: ${key} is not ${light.canvas.$value}`);
  }
  return problems;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const tokens = JSON.parse(read(".pHive/brand/tokens.json"));
  if (!process.argv.includes("--check")) writeFileSync(at("docs/tokens.css"), css(tokens));
  const problems = [...hardToRead(tokens), ...repeated(tokens.color)];
  if (read("docs/tokens.css") !== css(tokens)) problems.push("docs/tokens.css differs from .pHive/brand/tokens.json: run node scripts/tokens.mjs");
  for (const problem of problems) console.error(problem);
  process.exit(problems.length ? 1 : 0);
}
