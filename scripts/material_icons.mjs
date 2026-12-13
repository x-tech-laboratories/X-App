// Writes src/web/react/material_paths.ts: the path of each Material Symbols Rounded icon X-App names, filled where the
// set has a filled form, from @material-symbols/svg-400 (Apache-2.0). Run `node scripts/material_icons.mjs` after
// adding a name to src/web/react/icons.tsx.

import { existsSync, readFileSync, writeFileSync } from "node:fs";

const source = "node_modules/@material-symbols/svg-400/rounded";
const icons = readFileSync("src/web/react/icons.tsx", "utf8");
const names = [...new Set([...icons.matchAll(/material\("([a-z0-9_]+)"\)/g)].map((match) => match[1]))].sort();

const lines = names.map((name) => {
  const filled = `${source}/${name}-fill.svg`;
  const file = existsSync(filled) ? filled : `${source}/${name}.svg`;
  if (!existsSync(file)) throw new Error(`Material Symbols has no icon named ${name}`);
  const paths = [...readFileSync(file, "utf8").matchAll(/<path d="([^"]+)"/g)].map((match) => match[1]);
  return `  ${name}: ${JSON.stringify(paths.join(" "))},`;
});

writeFileSync(
  "src/web/react/material_paths.ts",
  `// Written by scripts/material_icons.mjs from @material-symbols/svg-400 (Apache-2.0); do not edit by hand.\n// Each path is drawn on Material's 960-unit artboard, viewBox "0 -960 960 960".\n\nexport const material_paths: Record<string, string> = {\n${lines.join("\n")}\n};\n`,
);
console.log(`wrote ${names.length} icons`);
