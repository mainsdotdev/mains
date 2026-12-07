// Squirrel has a short deadline for its installer events. Its handler quits
// Electron after Update.exe finishes creating or removing the shortcuts.
const handledInstallerEvent = process.platform === 'win32' && require('electron-squirrel-startup');

if (!handledInstallerEvent) {
  require('./main.cjs');
}
