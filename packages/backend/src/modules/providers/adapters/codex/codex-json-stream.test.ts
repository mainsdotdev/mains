import { describe, expect, it } from "vitest";
import { createCodexJsonStream } from "./codex-json-stream";

describe("Codex JSON stream framing", () => {
  it("preserves nested, multiline objects and string escapes at every possible split", () => {
    const messages = [{ result: { nested: [{ text: 'Türkçe { \\" }' }] } }, { method: "next", params: {} }];
    const frames = messages.map((message) => JSON.stringify(message, null, 2));
    const text = frames.join("\n");
    for (let split = 0; split <= text.length; split++) {
      const stream = createCodexJsonStream();
      const received = [...stream.push(text.slice(0, split)), ...stream.push(text.slice(split))];
      expect(received.map((frame) => JSON.parse(frame))).toEqual(messages);
    }
  });

  it("ignores text outside frames and clears abandoned partial frames", () => {
    const stream = createCodexJsonStream();
    expect([...stream.push('startup output\n {"partial":')]).toEqual([]);
    stream.clear();
    expect([...stream.push('noise {"fresh":true}\n')]).toEqual(['{"fresh":true}']);
  });

  it("bounds a fragmented message and releases its partial contents on overflow", () => {
    const stream = createCodexJsonStream(32);
    expect([...stream.push('{"text":"')]).toEqual([]);
    expect(() => [...stream.push("x".repeat(32))]).toThrow("exceeded 32 characters");
    expect([...stream.push('{"fresh":true}')]).toEqual(['{"fresh":true}']);
  });

  it("applies the size limit per message rather than to a batch", () => {
    const stream = createCodexJsonStream(16);
    const frames = Array.from({ length: 20 }, (_, id) => JSON.stringify({ id }));
    expect([...stream.push(frames.join("\n"))]).toEqual(frames);
  });

  it("discards only catalog keyword values across arbitrary chunk boundaries", () => {
    const plugin = { name: "video-tool", keywords: [] as string[], interface: {
      displayName: 'Video "Understanding" { ]', capabilities: ["Read"], keywords: ["nested"],
    } };
    const response = (id: number, keywords: string[]) => ({ jsonrpc: "2.0", id, result: {
      marketplaces: [{ plugins: [{ ...plugin, keywords }, { keywords, name: "other" }] }],
      featuredPluginIds: ["video-tool"],
    } });
    const keywords = ['Türkçe ] } \\" [', ',"keywords":[', "multi\nline"];
    const next = response(2, keywords);
    const text = JSON.stringify(response(1, keywords), null, 2) + "\n" + JSON.stringify(next);
    const expected = [response(1, []), next];
    for (let split = 0; split <= text.length; split++) {
      const stream = createCodexJsonStream(1024, (id) => id === 1);
      const frames = [...stream.push(text.slice(0, split)), ...stream.push(text.slice(split))];
      expect(frames.map((frame) => JSON.parse(frame))).toEqual(expected);
    }
    const stream = createCodexJsonStream(1024, (id) => id === 1);
    expect([...text].flatMap((char) => [...stream.push(char)]).map((frame) => JSON.parse(frame))).toEqual(expected);
  });

  it("still bounds retained catalog fields and ignores unrelated requests with the same id", () => {
    const stream = createCodexJsonStream(128, (id) => id === 1);
    const result = { marketplaces: [{ plugins: [{ keywords: ["keep"] }] }] };
    const request = JSON.stringify({ id: 1, method: "other", params: result });
    expect([...stream.push(request)]).toEqual([request]);
    expect(() => [...stream.push(JSON.stringify({ id: 1, result: { ...result, text: "x".repeat(128) } }))])
      .toThrow("exceeded 128 characters");
    expect([...stream.push('{"id":1,"result":{"marketplaces":[{"plugins":[{"keywords":["partial')]).toEqual([]);
    stream.clear();
    expect([...stream.push(request)]).toEqual([request]);
  });
});
