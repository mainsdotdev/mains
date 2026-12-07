import type { RealtimeVoiceCatalog } from "@mains/contracts/realtime";
import type { CodexAppServer } from "./codex-app-server.client";

function isMissingAccountVoiceRead(error: unknown): boolean {
  return error instanceof Error && "code" in error && (
    error.code === -32601 ||
    (error.code === -32600 && /unknown variant [`'"]account\/voiceSettings\/read[`'"]/.test(error.message))
  );
}

export function createCodexVoicePreferences(ensureServer: () => Promise<CodexAppServer>) {
  const accountServers = new WeakMap<CodexAppServer, boolean>();
  let pendingSelection = Promise.resolve();

  async function readAccountCatalog(server: CodexAppServer): Promise<RealtimeVoiceCatalog | null> {
    try {
      const { selected, voices } = await server.sendRequest("account/voiceSettings/read", undefined);
      if (typeof selected !== "string" || !selected || !Array.isArray(voices) || !voices.length ||
        !voices.every((entry) => typeof entry?.voice === "string" && entry.voice.length > 0)) {
        throw new Error("Codex returned an invalid account voice list.");
      }
      const voiceNames = Object.fromEntries(voices.map(({ voice, name }) => [
        voice, typeof name === "string" && name.trim() ? name : voice,
      ]));
      const available = Object.keys(voiceNames);
      return {
        voices: available,
        defaultVoice: available.includes(selected) ? selected : available[0],
        accountPreference: { selectedVoice: selected, voiceNames },
      };
    } catch (error) {
      if (isMissingAccountVoiceRead(error)) {
        if (accountServers.get(server) === true) {
          accountServers.delete(server);
          return null;
        }
        throw new Error("This Codex build cannot load ChatGPT voice settings.");
      }
      if (error instanceof Error && error.message.includes("ChatGPT authentication required for voice settings")) {
        throw new Error("Sign in to Codex with your ChatGPT account to change its voice.");
      }
      throw error;
    }
  }

  async function readCatalog(server: CodexAppServer): Promise<RealtimeVoiceCatalog> {
    if (accountServers.has(server)) {
      const catalog = await readAccountCatalog(server);
      if (catalog) return catalog;
    }

    const { voices } = await server.sendRequest("thread/realtime/listVoices", {});
    // Codex 0.163 adds a dedicated v3 catalog. Older servers use v1 for v3 calls.
    const available = voices?.v3?.length ? voices.v3 : voices?.v1;
    if (!Array.isArray(available) || available.length === 0
      || !available.every((voice) => typeof voice === "string" && voice.length > 0)) {
      throw new Error("Codex returned an invalid voice list.");
    }
    const defaultVoice = available.includes(voices.defaultV1) ? voices.defaultV1 : available[0];
    return { voices: [...new Set(available)], defaultVoice };
  }

  return {
    enableAccountPreferences(server: CodexAppServer, maySupportLegacyVoice: boolean): void {
      accountServers.set(server, maySupportLegacyVoice);
    },
    usesAccountPreferences(server: CodexAppServer): boolean {
      return accountServers.has(server);
    },
    async list(): Promise<RealtimeVoiceCatalog> {
      return readCatalog(await ensureServer());
    },
    select(voice: string): Promise<"account" | "local"> {
      const selection = pendingSelection.then(async () => {
        const server = await ensureServer();
        const catalog = await readCatalog(server);
        if (!catalog.voices.includes(voice)) {
          throw new Error("This voice is no longer available. Refresh the voice list.");
        }
        if (!catalog.accountPreference) return "local" as const;
        if (catalog.accountPreference.selectedVoice !== voice) {
          await server.sendRequest("account/voiceSettings/write", { voice });
          const confirmed = await readAccountCatalog(server);
          if (confirmed?.accountPreference?.selectedVoice !== voice) {
            throw new Error("Codex could not confirm the selected voice. Refresh the voice list.");
          }
        }
        return "account" as const;
      });
      pendingSelection = selection.then(() => {}, () => {});
      return selection;
    },
  };
}
