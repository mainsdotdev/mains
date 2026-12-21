// Run from apps/desktop with node scripts/generate-mate-thumbnails.cjs.
// Both clients use these same WebPs. Render from the current generated bundle.
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { readFileSync, writeFileSync, mkdtempSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");

if (!process.versions.electron) {
  execFileSync(process.execPath, [path.join(__dirname, "export-ios-mate-avatars.mjs"), "--generating-thumbnails"], { stdio: "inherit" });
  const profile = mkdtempSync(path.join(tmpdir(), "mains-robot-render-"));
  try {
    execFileSync(require("electron"), [`--user-data-dir=${profile}`, "--headless", __filename], { stdio: "inherit" });
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
} else {
  const { app, WebContentsView } = require("electron");
  app.whenReady().then(async () => {
    app.dock?.hide();
    const { webContents } = new WebContentsView({ webPreferences: { sandbox: true } });
    webContents.on("console-message", ({ level, message }) => { if (level === "error") console.error(message); });
    const html = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'">`;
    await webContents.loadURL("data:text/html," + encodeURIComponent(html));
    const source = readFileSync(path.resolve(__dirname, "../../ios/Resources/RobotAvatars/renderer.js"), "utf8");
    const results = await webContents.executeJavaScript(`${source}
      (() => { try {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 160;
        return MainsRobot.catalogue.styles.flatMap(style => style.presets.map(({ id }) => {
          const scene = MainsRobot.createRobotRenderer(canvas, id);
          if (!scene) throw new Error("WebGL is required for robot thumbnails");
          scene.draw({ yaw: .12, pitch: .09, mini: true });
          const data = canvas.toDataURL("image/webp", .91);
          scene.dispose();
          if (!data.startsWith("data:image/webp;base64,") || data.length < 1024) throw new Error("Empty render for " + id);
          return [id, data.split(",")[1]];
        }));
      } catch (e) { console.error(e.message); throw e; } })()
    `);
    const destination = path.resolve(__dirname, "../src/renderer/features/assistants/assets/robots");
    for (const [id, data] of results) writeFileSync(path.join(destination, `${id}.webp`), Buffer.from(data, "base64"));
    console.log(`Rendered ${results.length} Mate thumbnails`);
    app.quit();
  }).catch(error => { console.error(error); app.exit(1); });
}
