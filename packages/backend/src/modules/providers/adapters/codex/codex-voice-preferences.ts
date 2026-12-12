import { codexEnglishPreviewUrl, type RealtimeVoiceCatalog, type RealtimeVoiceDetails } from "@mains/contracts/realtime";
import type { CodexAppServer } from "./codex-app-server.client";

export interface AccountVoiceCapabilities {
  maySupportLegacyVoice: boolean;
  supportsPreviewLanguage: boolean;
}

function isMissingAccountVoiceRead(error: unknown): boolean {
  return error instanceof Error && "code" in error && (
    error.code === -32601 ||
    (error.code === -32600 && /unknown variant [`'"]account\/voiceSettings\/read[`'"]/.test(error.message))
  );
}

export function createCodexVoicePreferences(ensureServer: () => Promise<CodexAppServer>) {
  const accountServers = new WeakMap<CodexAppServer, AccountVoiceCapabilities>();
  let pendingSelection = Promise.resolve();

  async function readSettings(server: CodexAppServer) {
    const capabilities = accountServers.get(server);
    if (capabilities?.supportsPreviewLanguage) {
      try {
        return await server.sendRequest("account/voiceSettings/read", { spokenLanguage: "en" });
      } catch (error) {
        // Some builds advertise a newer CLI but still accept only the old, parameterless read.
        if (!(error instanceof Error) || !("code" in error) ||
            !(error.code === -32602 || (error.code === -32600 && /unknown (field|parameter).*spokenLanguage/i.test(error.message)))) {
          throw error;
        }
        capabilities.supportsPreviewLanguage = false;
      }
    }
    return server.sendRequest("account/voiceSettings/read", undefined);
  }

  async function readAccountCatalog(server: CodexAppServer): Promise<RealtimeVoiceCatalog | null> {
    try {
      const { selected, voices } = await readSettings(server);
      if (typeof selected !== "string" || !selected || !Array.isArray(voices) || !voices.length ||
        !voices.every((entry) => typeof entry?.voice === "string" && entry.voice.length > 0)) {
        throw new Error("Codex returned an invalid account voice list.");
      }
      const voiceNames = Object.fromEntries(voices.map(({ voice, name }) => [
        voice, typeof name === "string" && name.trim() ? name : voice,
      ]));
      const details = new Map<string, RealtimeVoiceDetails>();
      for (const { voice, accent, description, previewUrl } of voices) {
        const entry: RealtimeVoiceDetails = {};
        if (typeof accent === "string" && accent.trim()) entry.accent = accent.trim();
        if (typeof description === "string" && description.trim()) entry.description = description.trim();
        const english = codexEnglishPreviewUrl(previewUrl);
        if (english) entry.previewUrl = english;
        if (entry.accent || entry.description || entry.previewUrl) details.set(voice, entry);
      }
      const available = Object.keys(voiceNames);
      return {
        voices: available,
        defaultVoice: available.includes(selected) ? selected : available[0],
        accountPreference: {
          selectedVoice: selected, voiceNames,
          ...(details.size ? { voiceDetails: Object.fromEntries(details) } : {}),
        },
      };
    } catch (error) {
      if (isMissingAccountVoiceRead(error)) {
        if (accountServers.get(server)?.maySupportLegacyVoice) {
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
    enableAccountPreferences(server: CodexAppServer, capabilities: AccountVoiceCapabilities): void {
      accountServers.set(server, capabilities);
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
