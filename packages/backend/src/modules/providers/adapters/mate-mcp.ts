export function selectableMateMcpServer(name: string): boolean {
  return name.length > 0 && name.length <= 128 && name.trim() === name &&
    !["mains", "mains_voice", "mains_linear", "codex_apps", "__proto__", "constructor", "prototype"].includes(name);
}

export function selectMateMcpServers<T>(servers: Record<string, T>, selection: readonly string[]): Record<string, T> {
  return Object.fromEntries(Object.entries(servers).filter(([name]) => selectableMateMcpServer(name) && selection.includes(name)));
}
