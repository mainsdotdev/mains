import { promises as fs } from "node:fs";
import * as path from "node:path";
import { htmlAppUpdateTarget, type HtmlAppUpdateTarget } from "@mains/contracts/html-apps";
import { managedRunDir, removeManagedRunDir } from "./run-execution";
import type { RunResponse } from "./runs.dto";

export const HTML_APP_EDIT_ENTRY = "app.html";
const EDIT_METADATA = ".html-app-edit.json";

export const HTML_APP_EDIT_INSTRUCTIONS =
  `This conversation edits an installed Mains app. Its current HTML is in ${HTML_APP_EDIT_ENTRY} in your working directory. ` +
  `Apply the user's requested changes to ${HTML_APP_EDIT_ENTRY} and keep it self-contained. Preserve existing localStorage keys and data unless the user asks to change them. ` +
  `When ready, call RegisterApp with entry ${HTML_APP_EDIT_ENTRY} so the user can preview and approve the update.`;

export async function stageHtmlAppEdit(runId: string, target: HtmlAppUpdateTarget, html: Buffer): Promise<void> {
  const cwd = managedRunDir(runId, "work");
  const runDir = path.dirname(cwd);
  await fs.mkdir(path.dirname(runDir), { recursive: true });
  await fs.mkdir(runDir, { mode: 0o700 });
  try {
    await fs.mkdir(cwd);
    await fs.writeFile(path.join(cwd, HTML_APP_EDIT_ENTRY), html, { mode: 0o600 });
    // The app association belongs to the run and sits outside its working directory.
    await fs.writeFile(path.join(runDir, EDIT_METADATA), JSON.stringify(target), { mode: 0o600 });
  } catch (error) {
    removeManagedRunDir(runId, "work");
    throw error;
  }
}

export async function readHtmlAppEdit(run: RunResponse): Promise<HtmlAppUpdateTarget | null> {
  if (run.isReplica || run.mode !== "work" || run.workspaceId || run.assistantId ||
      run.configSnapshot?.htmlAppEditRunId !== run.id) return null;
  const runDir = path.dirname(managedRunDir(run.id, "work"));
  try {
    const contents = await fs.readFile(path.join(runDir, EDIT_METADATA), "utf8");
    const target = htmlAppUpdateTarget(JSON.parse(contents));
    if (target) return target;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
  }
  throw new Error("This app edit is unavailable. Open Edit in chat from Installed apps.");
}
