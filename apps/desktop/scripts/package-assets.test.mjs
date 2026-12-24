import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import asar from '@electron/asar';
import { prunePackageAssets } from './package-assets.cjs';

const sqlite = 'build/node_modules/better-sqlite3';
const migrations = 'build/db/migrations';

function stage(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mains-forge-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = name => path.join(root, '.vite', name);
  const write = (name, data = 'payload') => {
    fs.mkdirSync(path.dirname(file(name)), { recursive: true });
    fs.writeFileSync(file(name), data);
  };
  write(`${migrations}/meta/_journal.json`, JSON.stringify({ entries: [{ tag: '0001_init' }] }));
  write(`${migrations}/0001_init.sql`, 'SELECT 1;');
  for (const target of ['darwin-arm64', 'darwin-x64', 'win32-x64', 'linux-x64', 'linuxmusl-arm64']) {
    write(`${sqlite}/prebuilds/${target}.node`);
  }
  write('renderer/icons/atlas.png');
  return { root, file, write };
}

test('the staged app keeps runtime assets, licenses and the requested SQLite architecture', t => {
  const { root, file, write } = stage(t);
  const removed = [
    `${sqlite}/deps/sqlite3/sqlite3.c`, `${sqlite}/src/binding.cpp`, `${sqlite}/binding.gyp`,
    'build/node_modules/pkg/index.js.map', 'build/node_modules/pkg/dist/index.mjs.map',
    'build/node_modules/pkg/node_modules/lib0/coverage/index.html',
    `${migrations}/meta/0001_snapshot.json`,
    'renderer/icon.icns', 'renderer/icon.ico', 'renderer/icon.iconset/16.png',
    'renderer/dmg-background-v4@2x.png', 'renderer/icons/atlas.icon/icon.json',
    'renderer/icons/mains-staging.png', 'renderer/icons/mains-staging-dark.png',
  ];
  const kept = [
    `${sqlite}/lib/binding.js`, `${sqlite}/LICENSE`, 'build/node_modules/pkg/LICENSE.md',
    'build/node_modules/pkg/data.map', 'build/node_modules/pkg/coverage/index.js',
    'build/atlas-covers/dawn.png', 'build/home-card-style/mains.png',
    'renderer/icons/atlas.png', 'renderer/icons/atlas-dark.png', 'renderer/icon.png',
    'renderer/icon-no-bg.png', 'renderer/menu-iconTemplate@2x.png',
  ];
  for (const name of [...removed, ...kept]) write(name);
  prunePackageAssets(root, 'darwin', 'x64');
  for (const name of removed) assert(!fs.existsSync(file(name)), name);
  for (const name of kept) assert.equal(fs.readFileSync(file(name), 'utf8'), 'payload', name);
  assert.deepEqual(fs.readdirSync(file(`${sqlite}/prebuilds`)), ['darwin-x64.node']);
  assert.deepEqual(fs.readdirSync(file(`${migrations}/meta`)), ['_journal.json']);
  assert.equal(fs.readFileSync(file(`${migrations}/0001_init.sql`), 'utf8'), 'SELECT 1;');
});

test('Windows keeps its native binding and plain icon without the macOS Dock picker', t => {
  const { root, file, write } = stage(t);
  write('renderer/icon.png');
  prunePackageAssets(root, 'win32', 'x64');
  assert.deepEqual(fs.readdirSync(file(`${sqlite}/prebuilds`)), ['win32-x64.node']);
  assert(fs.existsSync(file('renderer/icon.png')));
  assert(!fs.existsSync(file('renderer/icons')));
});

test('a compiled binding can replace a missing prebuild, a foreign binary cannot', t => {
  const { root, file, write } = stage(t);
  fs.unlinkSync(file(`${sqlite}/prebuilds/darwin-arm64.node`));
  assert.throws(() => prunePackageAssets(root, 'darwin', 'arm64'), /Missing better-sqlite3 binding/);
  write(`${sqlite}/build/Release/better_sqlite3.node`);
  prunePackageAssets(root, 'darwin', 'arm64');
  assert(fs.existsSync(file(`${sqlite}/build/Release/better_sqlite3.node`)));
});

test('the dictation helper stays outside app.asar, where macOS can run it', async t => {
  const { root, write } = stage(t);
  write('build/dictation-helper');
  write('build/main.cjs');
  // The release configuration refuses to load without signing credentials.
  delete process.env.CI;
  delete process.env.RELEASE;
  const { packagerConfig } = createRequire(import.meta.url)('../forge.config.js');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'mains-asar-'));
  t.after(() => fs.rmSync(out, { recursive: true, force: true }));
  await asar.createPackageWithOptions(root, path.join(out, 'app.asar'), packagerConfig.asar);
  assert.equal(fs.readFileSync(path.join(out, 'app.asar.unpacked/.vite/build/dictation-helper'), 'utf8'), 'payload');
  assert(!fs.existsSync(path.join(out, 'app.asar.unpacked/.vite/build/main.cjs')));
});

test('packaging fails when a journal entry has no corresponding migration', t => {
  const { root, file } = stage(t);
  fs.unlinkSync(file(`${migrations}/0001_init.sql`));
  assert.throws(() => prunePackageAssets(root, 'darwin', 'arm64'), /0001_init\.sql/);
});
