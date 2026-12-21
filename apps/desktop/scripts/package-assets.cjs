const fs = require('node:fs');
const path = require('node:path');

// Only walk Forge's staged runtime dependencies. Leave the original Vite
// build (including its maps) intact for debugging.
function stripDependencyArtifacts(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'coverage' && path.basename(directory) === 'lib0') {
        fs.rmSync(file, { recursive: true });
      } else {
        stripDependencyArtifacts(file);
      }
    } else if (entry.isFile() && /\.(?:[cm]?[jt]s|css)\.map$/i.test(entry.name)) {
      fs.unlinkSync(file);
    }
  }
}

function stripSqliteInputs(directory, platform, arch) {
  // better-sqlite3 loads a compiled binding first, then a flat prebuild.
  // Limit pruning to known release targets. Other systems can have multiple
  // variants for one architecture (e.g. glibc and musl).
  if (!['darwin', 'win32'].includes(platform) || !['arm64', 'x64'].includes(arch)) return;
  const prebuilds = path.join(directory, 'prebuilds');
  const target = `${platform}-${arch}.node`;
  const compiled = ['Release', 'Debug'].some(mode =>
    fs.existsSync(path.join(directory, 'build', mode, 'better_sqlite3.node')));
  if (!compiled && !fs.existsSync(path.join(prebuilds, target))) {
    throw new Error(`Missing better-sqlite3 binding for ${platform}-${arch}`);
  }
  if (fs.existsSync(prebuilds)) {
    for (const file of fs.readdirSync(prebuilds)) {
      if (file !== target && /^(?:darwin|win32|linux|linuxmusl)-(?:arm64|x64)\.node$/.test(file)) {
        fs.unlinkSync(path.join(prebuilds, file));
      }
    }
  }
  for (const input of ['deps', 'src', 'binding.gyp']) {
    fs.rmSync(path.join(directory, input), { recursive: true, force: true });
  }
}

function prunePackageAssets(buildPath, platform, arch) {
  const build = path.join(buildPath, '.vite', 'build');
  const modules = path.join(build, 'node_modules');
  stripSqliteInputs(path.join(modules, 'better-sqlite3'), platform, arch);
  stripDependencyArtifacts(modules);

  // Drizzle needs the journal and every SQL file it references at runtime.
  const migrations = path.join(build, 'db', 'migrations');
  const meta = path.join(migrations, 'meta');
  const journal = JSON.parse(fs.readFileSync(path.join(meta, '_journal.json'), 'utf8'));
  for (const { tag } of journal.entries) {
    fs.accessSync(path.join(migrations, `${tag}.sql`));
  }
  for (const file of fs.readdirSync(meta)) {
    if (/^\d+_snapshot\.json$/.test(file)) fs.unlinkSync(path.join(meta, file));
  }

  // Forge's icon and DMG makers read their inputs from src/renderer/public.
  const renderer = path.join(buildPath, '.vite', 'renderer');
  for (const file of fs.readdirSync(renderer)) {
    if (['icon.icns', 'icon.ico', 'icon.iconset'].includes(file) || /^dmg-background-v\d+(?:@2x)?\.png$/.test(file)) {
      fs.rmSync(path.join(renderer, file), { recursive: true });
    }
  }
  const icons = path.join(renderer, 'icons');
  if (platform !== 'darwin') {
    fs.rmSync(icons, { recursive: true, force: true });
  } else {
    for (const file of fs.readdirSync(icons)) {
      if (file.endsWith('.icon') || /^mains-staging(?:-dark)?\.png$/.test(file)) {
        fs.rmSync(path.join(icons, file), { recursive: true });
      }
    }
  }
}

module.exports = { prunePackageAssets };
