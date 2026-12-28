import { createChatPresence } from "./chat-presence";

/** Only the actual main transcript registers; editor/composer targets do not. */
export const voiceChatPresence = createChatPresence();
