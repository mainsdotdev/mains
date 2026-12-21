// Invoked by sync-icons.mjs with the desktop's pinned Electron version.
const { app, WebContentsView } = require('electron');
const { readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');

app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  app.dock?.hide();
  const directory = process.argv.at(-1);
  const svg = readFileSync(join(directory, 'antigravity.svg')).toString('base64');
  const { webContents } = new WebContentsView({ webPreferences: { sandbox: true } });
  const html = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:">`;
  await webContents.loadURL('data:text/html,' + encodeURIComponent(html));
  const images = await webContents.executeJavaScript(`(async () => {
    const image = new Image();
    image.src = 'data:image/svg+xml;base64,${svg}';
    await image.decode();
    const source = document.createElement('canvas');
    source.width = image.naturalWidth;
    source.height = image.naturalHeight;
    source.getContext('2d').drawImage(image, 0, 0);
    return [1, 2, 3].map(scale => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 32 * scale;
      const context = canvas.getContext('2d');
      context.imageSmoothingQuality = 'high';
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/png').split(',')[1];
    });
  })()`);
  images.forEach((data, index) => {
    writeFileSync(join(directory, `icon-${index + 1}x.png`), Buffer.from(data, 'base64'));
  });
  app.quit();
}).catch(error => { console.error(error); app.exit(1); });
