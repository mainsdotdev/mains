import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCodexDriver } from "./codex.driver";
import { generateCodexHomeCardImage } from "./codex-home-card-image";
import { configureBackendRuntime } from "../../../../runtime/backend-runtime";
import { createNodeBackendRuntime } from "../../../../runtime/node-backend-runtime";
import { spawnProvider, killProviderProcess } from "../provider-process";
vi.mock("../provider-process", () => ({ spawnProvider: vi.fn(), killProviderProcess: vi.fn() }));
afterEach(() => vi.clearAllMocks());
function processFixture() {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough() });
    vi.mocked(spawnProvider).mockReturnValue(child as unknown as ReturnType<typeof spawnProvider>);
    return child;
}
describe("Codex isolated one-shot generation", () => {
    it("attaches the bundled style references and collects only the new image thread's PNG", async () => {
        const child = processFixture();
        const home = fs.mkdtempSync(path.join(os.tmpdir(), "mains-card-native-test-"));
        const restore = configureBackendRuntime(createNodeBackendRuntime({ dataDir: home, appVersion: "test" }));
        try {
            const pending = generateCodexHomeCardImage("fixture-codex", { CODEX_HOME: home },
                "chosen-model", "a green pencil", new AbortController().signal);
            await vi.waitFor(() => expect(spawnProvider).toHaveBeenCalledTimes(1));
            const [, args, options] = vi.mocked(spawnProvider).mock.calls[0];
            const argv = args as string[];
            const cwd = String(options?.cwd);
            const inputs = argv.flatMap((value, index) => value === "--image" ? [argv[index + 1]] : []);
            expect(inputs.map((file) => path.basename(file))).toEqual([
                "package.png", "mains.png", "alarm-clock.png", "git-branch.png",
            ]);
            expect(inputs.every((file) => path.dirname(file) === cwd && fs.existsSync(file))).toBe(true);
            expect(argv).toContain("read-only");
            expect(argv).not.toContainEqual(expect.stringMatching(/^include_apply_patch_tool=/));
            for (const flag of ["features.image_generation=true", "features.code_mode_host=true", "features.code_mode=false", "features.shell_tool=false"]) {
                expect(argv).toContain(flag);
            }
            const thread = "00000000-0000-4000-9000-000000000001";
            const target = path.join(home, "generated_images", thread);
            const other = path.join(home, "generated_images", "other-thread");
            fs.mkdirSync(target, { recursive: true });
            fs.mkdirSync(other);
            const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a6i0AAAAASUVORK5CYII=", "base64");
            fs.writeFileSync(path.join(target, "exec-01.png"), png);
            child.stdout.write(JSON.stringify({ type: "thread.started", thread_id: thread }) + "\n");
            child.emit("close", 0);
            expect(await pending).toEqual(png);
            expect(fs.existsSync(target)).toBe(false);
            expect(fs.existsSync(cwd)).toBe(false);
            expect(fs.existsSync(other)).toBe(true);
        } finally {
            restore();
            fs.rmSync(home, { recursive: true, force: true });
        }
    });
    it("uses the chosen model/effort in an empty read-only directory with work tools disabled", async () => {
        const child = processFixture();
        const driver = createCodexDriver({ binary: "fixture-codex" });
        const promise = driver.generateText!("profile", { model: "chosen-model", effort: "high", isolated: true, system: "Write only the welcome" });
        const [, args, options] = vi.mocked(spawnProvider).mock.calls[0];
        const argv = args as string[];
        expect(argv).toContain("chosen-model");
        expect(argv).toContain('model_reasoning_effort="high"');
        expect(argv).toContain("read-only");
        expect(argv).toContain("--ignore-user-config");
        expect(argv).not.toContainEqual(expect.stringMatching(/^include_apply_patch_tool=/));
        expect(argv).toContain('web_search="disabled"');
        for (const feature of ["shell_tool", "unified_exec", "multi_agent", "apps", "plugins", "hooks", "computer_use", "image_generation"])
            expect(argv).toContain(`features.${feature}=false`);
        const cwd = String(options?.cwd);
        expect(fs.readdirSync(cwd)).toEqual([]);
        const output = argv[argv.indexOf("--output-last-message") + 1];
        fs.writeFileSync(output, "welcome");
        child.emit("close", 0);
        expect(await promise).toBe("welcome");
        expect(fs.existsSync(cwd)).toBe(false);
        await driver.shutdown?.();
    });
    it("kills and cleans up an interrupted generation instead of accepting late output", async () => {
        const child = processFixture(), controller = new AbortController();
        const driver = createCodexDriver({ binary: "fixture-codex" });
        const promise = driver.generateText!("profile", { isolated: true, signal: controller.signal });
        const rejected = expect(promise).rejects.toThrow("canceled");
        const cwd = String(vi.mocked(spawnProvider).mock.calls[0][2]?.cwd);
        controller.abort();
        child.emit("close", 0);
        await rejected;
        expect(killProviderProcess).toHaveBeenCalledWith(child);
        expect(fs.existsSync(cwd)).toBe(false);
        await driver.shutdown?.();
    });
});
