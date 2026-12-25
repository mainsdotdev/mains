// Vite Main Process configuration
import { defineConfig } from 'vite';
import path from 'path';
import { copyFileSync, mkdirSync, readdirSync, existsSync, cpSync, rmSync, statSync } from 'fs';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { homedir } from 'node:os';

const bootstrapPath = fileURLToPath(new URL('./src/main/bootstrap.cjs', import.meta.url));
const menuDir = fileURLToPath(new URL('./src/main/windows/new-menu/', import.meta.url));
const menuSources = ['popover.m', 'shortcut.m', 'rail-glass.m', 'command-menu.m'].map(file => path.join(menuDir, file));

// Forge can cross-package Intel on Apple Silicon. The addon only uses stable
// Node-API, so one universal binary serves both builds and needs no npm rebuild.
function nativeNewMenu() {
  return {
    name: 'native-new-menu',
    buildStart() {
      for (const file of [...menuSources, path.join(menuDir, 'shortcut.h')]) this.addWatchFile(file);
    },
    writeBundle({ dir }) {
      if (process.platform !== 'darwin') return;
      const electronVersion = createRequire(import.meta.url)('electron/package.json').version;
      const include = [
        path.resolve(path.dirname(process.execPath), '../include/node'),
        path.join(homedir(), '.electron-gyp', electronVersion, 'include/node'),
      ].find(root => existsSync(path.join(root, 'node_api.h')));
      if (!include) throw new Error('The macOS New menu requires Node-API headers (node_api.h).');
      execFileSync('xcrun', ['clang', '-arch', 'arm64', '-arch', 'x86_64', '-fobjc-arc',
        '-mmacosx-version-min=13.0', '-bundle', '-undefined', 'dynamic_lookup', '-I', include,
        '-framework', 'AppKit', '-framework', 'QuartzCore', ...menuSources, '-o', path.join(dir, 'new-menu.node')], { stdio: 'inherit' });
    },
  };
}

const dictationSource = fileURLToPath(new URL('./src/main/modules/dictation/native/dictation-helper.swift', import.meta.url));

// Universal for the same reason as the menu addon. Swift takes seconds to
// compile, so watched rebuilds keep the binary until its source changes.
function nativeDictationHelper() {
  return {
    name: 'native-dictation-helper',
    buildStart() { this.addWatchFile(dictationSource); },
    async writeBundle({ dir }) {
      if (process.platform !== 'darwin') return;
      const output = path.join(dir, 'dictation-helper');
      if (existsSync(output) && statSync(output).mtimeMs > statSync(dictationSource).mtimeMs) return;
      const slices = await Promise.all(['arm64', 'x86_64'].map(async arch => {
        const slice = `${output}-${arch}`;
        await promisify(execFile)('xcrun', ['--sdk', 'macosx', 'swiftc', '-parse-as-library', '-O', '-swift-version', '5',
          '-target', `${arch}-apple-macos26.0`, dictationSource, '-o', slice]);
        return slice;
      }));
      execFileSync('xcrun', ['lipo', '-create', ...slices, '-output', output], { stdio: 'inherit' });
      for (const slice of slices) rmSync(slice);
    },
  };
}

// JSDOM resolves its worker file at runtime. Keep the server converter as real
// packages rather than flattening it into main.cjs, including nested versions.
// The unbundled Electron entry also resolves its Squirrel handler at runtime.
function copyRuntimePackages(destinationRoot) {
  const sourceRoot = path.resolve('node_modules');
  const visited = new Set();
  function copyPackage(name, fromFile, optional = false) {
    const require = createRequire(fromFile);
    let entry;
    try { entry = require.resolve(`${name}/package.json`); }
    catch {
      try { entry = require.resolve(name); }
      catch {
        // Packages such as @tiptap/pm export only subpaths, so neither their
        // root nor package.json is resolvable through the exports map.
        entry = (require.resolve.paths(name) ?? []).map(root => path.join(root, name, 'package.json'))
          .find(manifest => existsSync(manifest));
        if (!entry) {
          if (optional) return;
          throw new Error(`Missing runtime dependency: ${name}`);
        }
      }
    }
    let directory = path.dirname(entry);
    while (directory.startsWith(sourceRoot)) {
      const manifest = path.join(directory, 'package.json');
      if (existsSync(manifest)) {
        const pkg = JSON.parse(readFileSync(manifest, 'utf8'));
        if (pkg.name === name) {
          if (visited.has(directory)) return;
          visited.add(directory);
          const destination = path.join(destinationRoot, path.relative(sourceRoot, directory));
          mkdirSync(path.dirname(destination), { recursive: true });
          cpSync(directory, destination, { recursive: true });
          for (const dependency of Object.keys({ ...pkg.dependencies, ...pkg.peerDependencies }))
            copyPackage(dependency, manifest, !pkg.dependencies?.[dependency] && !!pkg.peerDependenciesMeta?.[dependency]?.optional);
          return;
        }
      }
      const parent = path.dirname(directory);
      if (parent === directory) return;
      directory = parent;
    }
  }
  for (const name of ['@blocknote/server-util', 'y-prosemirror', 'electron-squirrel-startup'])
    copyPackage(name, path.resolve('package.json'));
}

// https://vitejs.dev/config
export default defineConfig(({ command }) => {
  return {
  // The GitHub OAuth device-flow client id is a *public* identifier (device
  // flow has no client secret), but it has to travel with the bundle: every
  // other MAINS_* env var in the main process is read at runtime on the user's
  // machine, and a released app has no build-time environment to read from.
  // Baking it here is what turns the repo/CI secret into a working sign-in
  // button. Unset at build time it collapses to "", and the device-flow module
  // reports sign-in as unconfigured while the paste-a-token tab keeps working.
  define: {
    'process.env.MAINS_GITHUB_CLIENT_ID': JSON.stringify(
      process.env.MAINS_GITHUB_CLIENT_ID ?? '',
    ),
  },
  resolve: {
    // Some libs that can run in both Web and Node.js environments are shipped with both ESM and CJS, and make use of Node.js compatible modules.
    // In order to handle these modules, Electron needs to tell Vite to build for Node.js environments.
    // This is a workaround to avoid issues with modules that are shipped with both ESM and CJS.
    browserField: false,
    conditions: ['node'],
    mainFields: ['module', 'jsnext:main', 'jsnext'],
  },
  build: {
    // Dev-only (`npm start`), so debugger breakpoints bind to the TS sources.
    sourcemap: command === 'serve',
    lib: {
      entry: 'src/main/index.ts',
      formats: ['cjs'],
      fileName: () => 'main.cjs',
    },
    rollupOptions: {
      external: [
        'electron',
        'better-sqlite3',
        'node-pty',
        // `ws` conditionally require()s its optional native deps (bufferutil,
        // utf-8-validate). Externalize so rollup doesn't try to resolve them at
        // build time; ws falls back to pure JS when they're absent at runtime.
        'ws',
        'bufferutil',
        'utf-8-validate',
        '@anthropic-ai/claude-agent-sdk',
        '@anthropic-ai/claude-agent-sdk-darwin-arm64',
        '@anthropic-ai/claude-agent-sdk-darwin-x64',
        '@anthropic-ai/claude-agent-sdk-win32-x64',
        // Content search's ripgrep: the package resolves its per-arch binary
        // package at runtime, so neither can be inlined into main.cjs.
        '@vscode/ripgrep',
        '@vscode/ripgrep-darwin-arm64',
        '@vscode/ripgrep-darwin-x64',
        '@vscode/ripgrep-win32-x64',
        'vscode-jsonrpc',
        'zod',
        '@blocknote/server-util',
        '@blocknote/server-util/dom',
      ],
    },
  },
  // Forge resolves its initial watched build in closeBundle. Runtime files
  // must be ready in writeBundle, before that hook can launch Electron.
  plugins: [
    nativeNewMenu(),
    nativeDictationHelper(),
    {
      name: 'main-bootstrap',
      buildStart() {
        this.addWatchFile(bootstrapPath);
      },
      generateBundle() {
        this.emitFile({
          type: 'asset',
          fileName: 'bootstrap.cjs',
          source: readFileSync(bootstrapPath),
        });
      },
    },
    {
      name: 'copy-native-modules',
      writeBundle() {
        const destNodeModules = '.vite/build/node_modules';
        mkdirSync(destNodeModules, { recursive: true });
        copyRuntimePackages(destNodeModules);

        // Native modules and their dependencies that must be available at runtime
        const modulesToCopy = [
          'better-sqlite3',
          'node-addon-api',
          'node-pty',
          'vscode-jsonrpc',
          'zod',
          'ws',
        ];

        // Scoped packages need their parent @scope directory created.
        // List the macOS variants and Windows x64 runtime packages. npm only
        // installs the host variant; macOS CI also installs its cross-build target.
        // Whichever variants exist get copied; forge's packageAfterPrune hook
        // strips the non-target one from the final bundle.
        const scopedModulesToCopy = [
          '@anthropic-ai/claude-agent-sdk',
          '@anthropic-ai/claude-agent-sdk-darwin-arm64',
          '@anthropic-ai/claude-agent-sdk-darwin-x64',
          '@anthropic-ai/claude-agent-sdk-win32-x64',
          '@vscode/ripgrep',
          '@vscode/ripgrep-darwin-arm64',
          '@vscode/ripgrep-darwin-x64',
          '@vscode/ripgrep-win32-x64',
        ];

        for (const mod of modulesToCopy) {
          const src = path.join('node_modules', mod);
          const dest = path.join(destNodeModules, mod);
          if (existsSync(src)) {
            cpSync(src, dest, { recursive: true });
            console.log(`  ✓ Copied ${mod}`);
          } else {
            console.warn(`  ⚠ ${mod} not found, skipping`);
          }
        }

        for (const mod of scopedModulesToCopy) {
          const src = path.join('node_modules', mod);
          const scopeDir = path.join(destNodeModules, mod.split('/')[0]);
          const dest = path.join(destNodeModules, mod);
          if (existsSync(src)) {
            mkdirSync(scopeDir, { recursive: true });
            cpSync(src, dest, { recursive: true });
            console.log(`  ✓ Copied ${mod}`);
          } else {
            console.warn(`  ⚠ ${mod} not found, skipping`);
          }
        }
      }
    },
    {
      name: 'copy-migrations',
      writeBundle() {
        const srcDir = '../../packages/backend/src/db/migrations';
        const destDir = '.vite/build/db/migrations';

        if (existsSync(srcDir)) {
          mkdirSync(destDir, { recursive: true });
          const items = readdirSync(srcDir, { withFileTypes: true });

          items.forEach(item => {
            const srcPath = path.join(srcDir, item.name);
            const destPath = path.join(destDir, item.name);

            if (item.isDirectory()) {
              // Copy meta directory
              mkdirSync(destPath, { recursive: true });
              readdirSync(srcPath).forEach(metaFile => {
                copyFileSync(path.join(srcPath, metaFile), path.join(destPath, metaFile));
              });
            } else if (item.name.endsWith('.sql')) {
              // Copy SQL files
              copyFileSync(srcPath, destPath);
            }
          });
          console.log('✓ Migrations copied to build directory');
        }
      }
    },
    {
      // Bundled Atlas Page covers; the backend reads them from next to the bundle.
      name: 'copy-atlas-covers',
      writeBundle() {
        const srcDir = '../../packages/backend/assets/atlas-covers';
        if (!existsSync(srcDir)) throw new Error(`Atlas cover images are missing: ${srcDir}`);
        cpSync(srcDir, '.vite/build/atlas-covers', { recursive: true });
        const artDir = '../../packages/backend/assets/home-card-style';
        if (!existsSync(artDir)) throw new Error(`Home Card style references are missing: ${artDir}`);
        cpSync(artDir, '.vite/build/home-card-style', { recursive: true });
      }
    }
  ],
};
});
