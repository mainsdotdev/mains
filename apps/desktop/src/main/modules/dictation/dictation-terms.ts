/**
 * Words the speech model otherwise replaces with everyday ones: without them
 * "refactor" becomes "red factor" and "pull request" becomes "pool request".
 */
export const DICTATION_TERMS = [
  "Mains", "Claude", "Codex", "Cursor", "GitHub", "Linear", "Figma",
  "refactor", "repo", "commit", "merge", "rebase", "pull request", "PR", "dev branch", "main branch", "worktree", "diff",
  "TypeScript", "JavaScript", "Python", "Swift", "Rust", "SQL", "SQLite", "JSON", "YAML", "Markdown", "HTML", "CSS",
  "React", "Next.js", "Node.js", "Electron", "Tailwind", "Vite", "Redux", "useEffect", "useState", "useMemo", "useRef",
  "re-render", "re-renders", "component", "props", "hook", "async", "await", "boolean", "null", "undefined", "enum",
  "npm", "npm install", "npm test", "ESLint", "Vitest", "CLI", "API", "SDK", "MCP", "IPC", "WebSocket", "OAuth",
  "backend", "frontend", "localhost", "Docker", "regex", "stack trace", "lint", "typecheck", "schema", "migration",
];
