#!/usr/bin/env node
/**
 * Generates THIRD-PARTY-NOTICES.txt from the production dependency tree.
 *
 * Enumerates every package that ships inside the packaged app (npm ls
 * --omit=dev --all), and concatenates each package's license text. Packages
 * whose install dir has no license file fall back to their declared SPDX id
 * and repository URL.
 *
 * Vendored assets — things that ship in the app but were never installed by
 * npm, so `npm ls` cannot see them — are declared in VENDORED below.
 *
 * Run after dependency changes: npm run licenses:generate
 * Pass `--output <path>` to generate a package-specific copy without touching
 * the checked-in desktop notice. `--project-root` and `--vendored-dir` let the
 * standalone server reuse the generator against its own dependency tree.
 */
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

function readArgument(name) {
  const index = process.argv.indexOf(name);
  if (index < 0) return undefined;
  if (!process.argv[index + 1]) throw new Error(`${name} requires a value`);
  return process.argv[index + 1];
}

const desktopRoot = path.resolve(import.meta.dirname, "..");
const root = path.resolve(readArgument("--project-root") ?? desktopRoot);
const outputIndex = process.argv.indexOf("--output");
if (outputIndex >= 0 && !process.argv[outputIndex + 1]) {
  throw new Error("--output requires a path");
}
const OUT = outputIndex >= 0
  ? path.resolve(process.argv[outputIndex + 1])
  : path.join(root, "THIRD-PARTY-NOTICES.txt");
const vendoredFontsDir = path.resolve(
  readArgument("--vendored-dir") ??
    path.join(root, "src", "renderer", "public", "fonts"),
);

const LICENSE_FILES = /^(licen[sc]e|copying|notice)(\.(md|txt|markdown))?$/i;

/**
 * Files that ship inside the app without ever passing through npm, so the
 * dependency walk below cannot find them. Each entry points at the directory
 * holding the asset; the license text is read from that same directory by
 * `findLicenseText`, which keeps the licence beside the thing it covers (the
 * OFL requires the two travel together) instead of pasting it into this file.
 */
const VENDORED = [
  {
    key: "Inter@4.001",
    license: "OFL-1.1",
    repository: "https://github.com/rsms/inter",
    dir: vendoredFontsDir,
  },
];

function findLicenseText(dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return null;
  }
  const match = entries.find((f) => LICENSE_FILES.test(f));
  if (!match) return null;
  // The Anthropic SDK ships Apache-2.0 in LICENSE and keeps a separate
  // MIT notice for contributions made before the v1 license change.
  const files = [match];
  if (entries.includes("LICENSE-MIT")) files.push("LICENSE-MIT");
  try {
    return files.map((file) =>
      fs.readFileSync(path.join(dir, file), "utf8").replace(/\r\n/g, "\n").replace(/[ \t]+$/gm, "").trim()
    ).join("\n\n");
  } catch {
    return null;
  }
}

function productionDirs(cwd) {
  const raw = execSync("npm ls --omit=dev --all --parseable", {
    cwd,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return raw.split("\n").filter((dir) => dir && dir !== cwd);
}

// Vite bundles code from the linked backend, which is a devDependency in
// Desktop. The standalone server declares its runtime packages directly.
const dirs = productionDirs(root);
if (root === desktopRoot) {
  dirs.push(...productionDirs(path.resolve(root, "../../packages/backend")));
}
dirs.sort();

const packages = [];
const seen = new Set();
for (const dir of dirs) {
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8"));
  } catch {
    continue;
  }
  const key = `${pkg.name}@${pkg.version}`;
  if (seen.has(key)) continue;
  seen.add(key);

  const license =
    typeof pkg.license === "string" ? pkg.license : pkg.license?.type ?? "Unknown";
  const repository =
    typeof pkg.repository === "string" ? pkg.repository : pkg.repository?.url ?? "";
  packages.push({ key, license, repository, text: findLicenseText(dir) });
}

const npmCount = packages.length;

// A vendored asset with no license text is a compliance hole, not a formatting
// problem, so it fails the build instead of falling through to the "see the
// repository" placeholder the npm branch uses.
for (const asset of VENDORED) {
  const text = findLicenseText(asset.dir);
  if (!text) {
    throw new Error(
      `No license file in ${path.relative(root, asset.dir)} for vendored asset ` +
        `${asset.key}. Restore it rather than shipping the asset unattributed.`,
    );
  }
  packages.push({ ...asset, text });
}

packages.sort((a, b) => a.key.localeCompare(b.key));

//const missing = packages.filter((p) => !p.text);
const divider = "=".repeat(72);

const header = `THIRD-PARTY SOFTWARE NOTICES AND INFORMATION

Mains bundles the third-party packages and assets listed below. Each is the
property of its respective authors and is licensed under its own terms,
reproduced here. This file is generated by scripts/generate-third-party-notices.mjs;
do not edit by hand.

The bundled Anthropic Claude Agent SDK (@anthropic-ai/claude-agent-sdk,
including its vendor directory) is proprietary software. It is redistributed
unmodified under the terms of its license, reproduced in its section below.

Packages: ${npmCount}
Bundled assets: ${VENDORED.length} (${VENDORED.map((v) => v.key).join(", ")})
`;

const body = packages
  .map((p) => {
    const lines = [divider, p.key, `License: ${p.license}`];
    if (p.repository) lines.push(`Repository: ${p.repository}`);
    lines.push(divider, "");
    lines.push(
      p.text ??
        `(No license file shipped in the package; see the repository above for the full ${p.license} text.)`,
    );
    return lines.join("\n");
  })
  .join("\n\n");

fs.writeFileSync(OUT, `${header}\n${body}\n`);

// console.log(`Wrote ${OUT}`);
// console.log(`  ${packages.length} packages, ${missing.length} without a bundled license file`);
// if (missing.length) {
//   for (const p of missing) console.log(`    - ${p.key} (${p.license})`);
// }
