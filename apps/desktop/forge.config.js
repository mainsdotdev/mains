require('dotenv').config({ path: '.env.local' });
const { version } = require('./package.json');
const { FusesPlugin } = require('@electron-forge/plugin-fuses');
const { FuseV1Options, FuseVersion } = require('@electron/fuses');
const { AutoUnpackNativesPlugin } = require('@electron-forge/plugin-auto-unpack-natives');

// Make a standalone Icon Composer visible to actool. A fresh compiler worker
// is needed because pooled workers can retain the previous tool search path.
const iconComposerTools = '/Applications/Icon Composer.app/Contents/Executables';
if (process.platform === 'darwin' && require('fs').existsSync(`${iconComposerTools}/ictool`)) {
  process.env.IB_TOOL_SEARCH_PATHS = [process.env.IB_TOOL_SEARCH_PATHS, iconComposerTools]
    .filter(Boolean).join(':');
  process.env.IBToolNeverDeque = 'YES';
  process.env.IBCLIServerNeverDequeue = 'YES';
}

// Mach-O magic numbers: 32/64-bit thin binaries in both byte orders, plus
// universal (fat) binaries.
const MACH_O_MAGICS = new Set([0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe, 0xbebafeca]);

// True for a regular file that is not Mach-O code (.pak, .dat, .asar, .wasm…).
// Directories — the .app/.framework bundles osx-sign seals — are never data.
const isDataFile = (filePath) => {
  const fs = require('fs');
  if (!fs.statSync(filePath).isFile()) return false;
  const fd = fs.openSync(filePath, 'r');
  try {
    const magic = Buffer.alloc(4);
    return fs.readSync(fd, magic, 0, 4, 0) < 4 || !MACH_O_MAGICS.has(magic.readUInt32BE(0));
  } finally {
    fs.closeSync(fd);
  }
};

module.exports = {
  hooks: {
    packageAfterPrune: async (_forgeConfig, buildPath, electronVersion, platform, arch) => {
      if (platform === 'win32' && arch !== 'x64') throw new Error('The Windows beta supports x64 only');
      const { rebuild } = require('@electron/rebuild');
      const path = require('path');

      // `arch` must come from the hook args, not process.arch: CI cross-builds
      // x64 on arm64 runners, where process.arch would target the wrong CPU.
      await rebuild({ buildPath, electronVersion, arch, force: true });

      // Rebuild native modules inside .vite/build/node_modules
      // (Vite copies pre-built modules from project node_modules which target
      // the system Node.js, not Electron)
      const fs = require('fs');
      const viteBuildPath = path.join(buildPath, '.vite', 'build');
      const vitePkgJson = path.join(viteBuildPath, 'package.json');
      fs.writeFileSync(vitePkgJson, JSON.stringify({
        dependencies: {
          'better-sqlite3': '*',
          'node-pty': '*',
        }
      }));
      console.log('Rebuilding native modules in .vite/build/node_modules...');
      await rebuild({ buildPath: viteBuildPath, electronVersion, arch, force: true });
      fs.unlinkSync(vitePkgJson);

      console.log('Native modules rebuilt successfully');

      // Strip prebuilt binaries for other platforms to reduce bundle size
      const targetPlatform = `${platform}-${arch}`;
      console.log(`Stripping non-${targetPlatform} binaries...`);

      const viteNodeModules = path.join(buildPath, '.vite', 'build', 'node_modules');
      let totalSaved = 0;

      const stripDirs = [
        // node-pty prebuilds (~58 MB on darwin-arm64)
        path.join(viteNodeModules, 'node-pty', 'prebuilds'),
        // The SDK runtime's native library and bundled search executable.
        path.join(viteNodeModules, '@github', `copilot-sdk-${targetPlatform}`, 'prebuilds'),
        path.join(viteNodeModules, '@github', `copilot-sdk-${targetPlatform}`, 'ripgrep', 'bin'),
      ];

      const getDirSize = (dir) => {
        let size = 0;
        try {
          for (const entry of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
            if (entry.isFile()) {
              try { size += fs.statSync(path.join(entry.parentPath || entry.path, entry.name)).size; } catch {}
            }
          }
        } catch {}
        return size;
      };

      for (const parentDir of stripDirs) {
        if (!fs.existsSync(parentDir)) continue;
        for (const entry of fs.readdirSync(parentDir, { withFileTypes: true })) {
          if (entry.isDirectory() && entry.name !== targetPlatform) {
            const fullPath = path.join(parentDir, entry.name);
            const size = getDirSize(fullPath);
            fs.rmSync(fullPath, { recursive: true, force: true });
            totalSaved += size;
            console.log(`  ✓ Removed ${path.relative(viteNodeModules, fullPath)} (${(size / 1024 / 1024).toFixed(1)} MB)`);
          }
        }
      }

      // Strip stale per-arch build outputs (bin/<platform>-<arch>-<abi>) that
      // were copied from project node_modules — prior local builds for another
      // arch leave their binaries behind (e.g. bin/darwin-arm64-145 in an x64 build).
      for (const mod of ['node-pty', 'better-sqlite3']) {
        const binDir = path.join(viteNodeModules, mod, 'bin');
        if (!fs.existsSync(binDir)) continue;
        for (const entry of fs.readdirSync(binDir, { withFileTypes: true })) {
          if (entry.isDirectory() && !entry.name.startsWith(`${targetPlatform}-`)) {
            const fullPath = path.join(binDir, entry.name);
            const size = getDirSize(fullPath);
            fs.rmSync(fullPath, { recursive: true, force: true });
            totalSaved += size;
            console.log(`  ✓ Removed ${path.relative(viteNodeModules, fullPath)} (${(size / 1024 / 1024).toFixed(1)} MB)`);
          }
        }
      }

      // Keep the target SDK runtime and matching login CLI. The JS SDK and
      // CLI meta-packages must survive alongside their platform packages.
      const githubScope = path.join(viteNodeModules, '@github');
      if (fs.existsSync(githubScope)) {
        for (const entry of fs.readdirSync(githubScope, { withFileTypes: true })) {
          const isNativeBinaryPkg = /^copilot-(?:sdk-)?(darwin|linux|linuxmusl|win32)-/.test(entry.name);
          const isTarget = entry.name === `copilot-${targetPlatform}` || entry.name === `copilot-sdk-${targetPlatform}`;
          if (entry.isDirectory() && isNativeBinaryPkg && !isTarget) {
            const fullPath = path.join(githubScope, entry.name);
            const size = getDirSize(fullPath);
            fs.rmSync(fullPath, { recursive: true, force: true });
            totalSaved += size;
            console.log(`  ✓ Removed ${path.relative(viteNodeModules, fullPath)} (${(size / 1024 / 1024).toFixed(1)} MB)`);
          }
        }
      }

      // @github/copilot ships a MediaRemoteAdapter.framework (macOS "now
      // playing" integration) whose bundle seal — _CodeSignature/CodeResources
      // — does not survive npm packaging, so notarization rejects it:
      // "The signature of the binary is invalid." Re-signing the inner binary
      // cannot restore a bundle seal, and the CLI feature-detects the adapter
      // (no mediaremote-adapter.pl on disk = the integration stays off), so the
      // fix is to not ship it.
      if (fs.existsSync(githubScope)) {
        for (const entry of fs.readdirSync(githubScope, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const adapterDir = path.join(
            githubScope, entry.name, 'prebuilds', targetPlatform, 'mediaremote-adapter',
          );
          if (!fs.existsSync(adapterDir)) continue;
          const size = getDirSize(adapterDir);
          fs.rmSync(adapterDir, { recursive: true, force: true });
          totalSaved += size;
          console.log(`  ✓ Removed ${path.relative(viteNodeModules, adapterDir)} (${(size / 1024).toFixed(0)} KB)`);
        }
      }

      // Keep only the Claude Agent SDK native binary for the target arch.
      const anthropicScope = path.join(viteNodeModules, '@anthropic-ai');
      if (fs.existsSync(anthropicScope)) {
        for (const entry of fs.readdirSync(anthropicScope, { withFileTypes: true })) {
          const isNativeBinaryPkg =
            /^claude-agent-sdk-(darwin|linux|linuxmusl|win32)-/.test(entry.name);
          const targetPkg = `claude-agent-sdk-${platform}-${arch}`;
          if (entry.isDirectory() && isNativeBinaryPkg && entry.name !== targetPkg) {
            const fullPath = path.join(anthropicScope, entry.name);
            const size = getDirSize(fullPath);
            fs.rmSync(fullPath, { recursive: true, force: true });
            totalSaved += size;
            console.log(`  ✓ Removed ${path.relative(viteNodeModules, fullPath)} (${(size / 1024 / 1024).toFixed(1)} MB)`);
          }
        }
      }

      // Keep only content search's ripgrep binary for the target arch.
      // @vscode/ripgrep itself (the resolver) must survive.
      const vscodeScope = path.join(viteNodeModules, '@vscode');
      if (fs.existsSync(vscodeScope)) {
        for (const entry of fs.readdirSync(vscodeScope, { withFileTypes: true })) {
          const isNativeBinaryPkg = /^ripgrep-(darwin|linux|win32)-/.test(entry.name);
          if (entry.isDirectory() && isNativeBinaryPkg && entry.name !== `ripgrep-${targetPlatform}`) {
            const fullPath = path.join(vscodeScope, entry.name);
            const size = getDirSize(fullPath);
            fs.rmSync(fullPath, { recursive: true, force: true });
            totalSaved += size;
            console.log(`  ✓ Removed ${path.relative(viteNodeModules, fullPath)} (${(size / 1024 / 1024).toFixed(1)} MB)`);
          }
        }
      }

      // Strip node-pty source/build artifacts not needed at runtime
      const ptyExtras = ['third_party', 'deps', 'src', 'scripts', 'node-addon-api'].map(
        d => path.join(viteNodeModules, 'node-pty', d)
      );
      for (const dir of ptyExtras) {
        if (fs.existsSync(dir)) {
          const size = getDirSize(dir);
          fs.rmSync(dir, { recursive: true, force: true });
          totalSaved += size;
          console.log(`  ✓ Removed node-pty/${path.basename(dir)} (${(size / 1024 / 1024).toFixed(1)} MB)`);
        }
      }

      console.log(`Total saved: ${(totalSaved / 1024 / 1024).toFixed(1)} MB`);
    },
  },
  packagerConfig: {
    name: 'Mains',
    // No executableName override: @electron/packager uses it verbatim as
    // CFBundleDisplayName (Dock, ⌘-Tab, menu bar, TCC dialogs), so a
    // lowercase binary name leaks into every user-visible surface. Leaving
    // it unset derives both the executable and display name from `name`.
    appBundleId: 'dev.mains.app',
    // TCC: Apple Events (kTCCServiceAppleEvents), screen capture (kTCCServiceScreenCapture).
    extendInfo: {
      NSMicrophoneUsageDescription:
        'Mains uses your microphone when you start a voice conversation.',
      NSAppleEventsUsageDescription:
        'Mains needs permission to send Apple events to control other apps for desktop automation.',
      NSScreenCaptureUsageDescription:
        'Mains may capture the screen when you use features or connected tools that need a visual of your desktop.',
    },
    asar: {
      unpack: '{**/*.node,**/*.exe,**/*.dll,**/claude,**/copilot,**/copilot-runtime,**/spawn-helper,**/rg,**/*.wasm}',
      unpackDir: '.vite/build/node_modules/{node-pty,@github/copilot-sdk-{darwin-arm64,darwin-x64,win32-x64},@github/copilot-{darwin-arm64,darwin-x64,win32-x64},@anthropic-ai/claude-agent-sdk-{darwin-arm64,darwin-x64,win32-x64},@vscode/ripgrep-{darwin-arm64,darwin-x64,win32-x64}}',
    },
    // Native appearances on macOS 26+, with ICNS for older macOS and the DMG.
    icon: process.platform === 'win32' ? 'src/renderer/public/icon.ico' : [
      'src/renderer/public/icon.icns',
      'src/renderer/public/icons/mains-default.icon',
    ],
    extraResource: [
      '../../packages/backend/src/db/migrations',
      '../../packages/backend/assets/atlas-covers',
      '../../packages/backend/assets/home-card-style',
      'src/renderer/public/icon.png',
      'src/renderer/public/icons',
      // Menu-bar icon: both representations, so the packaged app resolves them
      // from `resourcesPath` instead of falling through to the renderer build.
      'src/renderer/public/menu-iconTemplate.png',
      'src/renderer/public/menu-iconTemplate@2x.png',
      'THIRD-PARTY-NOTICES.txt',
    ],
    ...((() => {
      if (process.platform !== 'darwin') return {};
      const hasSigningVars = process.env.APPLE_ID && process.env.APPLE_PASSWORD && process.env.APPLE_TEAM_ID;
      const isRelease = process.env.CI || process.env.RELEASE;

      if (isRelease && !hasSigningVars) {
        throw new Error('Release build requires APPLE_ID, APPLE_PASSWORD, and APPLE_TEAM_ID for code signing');
      }
      if (!hasSigningVars) {
        console.warn('⚠ Skipping code signing — APPLE_ID not set (local dev build)');
        return {};
      }
      return {
        osxSign: {
          // @electron/packager defaults osx-sign to `continueOnError: true`, so
          // a signing failure is downgraded to a warning and the build limps on
          // to notarization — which then dies on the unsigned app with the
          // misleading "code has no resources but signature indicates they must
          // be present". Fail at the step that actually broke instead.
          continueOnError: false,
          // osx-sign codesigns every non-text file it finds, one
          // `codesign --timestamp` call — and so one round-trip to Apple's
          // timestamp server — each. Electron 41 ships 220 locale.pak files
          // (gendered variants), so Electron alone cost ~240 round-trips, and
          // one dropped reply failed the whole build: "A timestamp was expected
          // but was not found". Data files need no signature of their own —
          // the enclosing bundle's seal (_CodeSignature/CodeResources) covers
          // them — so sign Mach-O code only.
          ignore: isDataFile,
          // Signing cert comes from the env so forks/CI aren't tied to one
          // person's certificate. When unset, osx-sign auto-discovers the
          // Developer ID identity in the keychain.
          ...(process.env.APPLE_SIGNING_IDENTITY
            ? { identity: process.env.APPLE_SIGNING_IDENTITY, identityValidation: false }
            : {}),
          optionsForFile: () => ({
            hardenedRuntime: true,
            entitlements: 'entitlements.plist',
            'entitlements-inherit': 'entitlements.plist',
          }),
        },
        osxNotarize: {
          appleId: process.env.APPLE_ID,
          appleIdPassword: process.env.APPLE_PASSWORD,
          teamId: process.env.APPLE_TEAM_ID,
        },
      };
    })()),
  },
  rebuildConfig: {
    force: true,
  },
  makers: [
    {
      name: '@electron-forge/maker-squirrel',
      platforms: ['win32'],
      config: {
        name: 'Mains',
        setupExe: `Mains-${version}-win32-x64-Setup.exe`,
        setupIcon: 'src/renderer/public/icon.ico',
        // The first Windows beta is distributed without a signing certificate.
        // Do not share Apple's signing settings with the Windows maker.
      },
    },
    {
      name: '@electron-forge/maker-zip',
      platforms: ['darwin'],
    },
    {
      name: '@electron-forge/maker-dmg',
      platforms: ['darwin'],
      config: {
        title: 'Install Mains',
        format: 'UDZO',
        background: 'src/renderer/public/dmg-background-v4.png',
        icon: 'src/renderer/public/icon.icns',
        iconSize: 112,
        contents: (opts) => [
          { x: 160, y: 200, type: 'file', path: opts.appPath },
          { x: 500, y: 200, type: 'link', path: '/Applications' },
        ],
        additionalDMGOptions: {
          'background-color': '#faf7f3',
          window: { size: { width: 660, height: 400 } },
        },
      },
    },
  ],
  publishers: [
    {
      // Release flow: tag push → CI builds + uploads assets to a DRAFT release.
      // Auto-updater (update.electronjs.org) only sees PUBLISHED, non-prerelease
      // releases, so after CI finishes you must manually click "Publish release"
      // on GitHub. Preview builds go out as prereleases, which keeps them out of
      // the auto-updater's sight — preview users install the DMG by hand.
      // Repo must be public for ElectronPublicUpdateService to read it.
      name: '@electron-forge/publisher-github',
      config: {
        repository: { owner: 'mainsdotdev', name: 'mains' },
        prerelease: version.includes('-preview.'),
        draft: true,
      },
    },
  ],
  plugins: [
    new AutoUnpackNativesPlugin({}),
    {
      name: '@electron-forge/plugin-vite',
      config: {
        // `build` can specify multiple entry builds, which can be Main process, Preload scripts, Worker process, etc.
        // If you are familiar with Vite configuration, it will look really familiar.
        build: [
          {
            // `entry` is just an alias for `build.lib.entry` in the corresponding file of `config`.
            entry: 'src/main/index.ts',
            config: 'vite.main.config.mjs',
            target: 'main',
          },
          {
            entry: 'src/preload/index.ts',
            config: 'vite.preload.config.mjs',
            target: 'preload',
          },
        ],
        renderer: [
          {
            name: 'renderer',
            config: 'vite.renderer.config.mjs',
          },
        ],
      },
    },
    // Fuses are used to enable/disable various Electron functionality
    // at package time, before code signing the application
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};
