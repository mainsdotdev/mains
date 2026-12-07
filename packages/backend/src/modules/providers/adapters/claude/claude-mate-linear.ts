import { z } from "zod";

export const CLAUDE_LINEAR_PLUGIN = "linear@claude-plugins-official";
export const CLAUDE_LINEAR_NATIVE_SERVER = "plugin:linear:linear";
export const CLAUDE_MATE_LINEAR_SERVER = "mains_linear";
export const LINEAR_MCP_URL = "https://mcp.linear.app/mcp";

const listLimit = z.number().int().min(1).max(50).optional();
export const LINEAR_READ_TOOLS = {
  list_issues: {
    description: "Find Linear issues by search text, team or project.",
    shape: { query: z.string().optional(), team: z.string().optional(), project: z.string().optional(), limit: listLimit },
  },
  get_issue: {
    description: "Read a Linear issue using its issue ID or identifier, such as ENG-123.",
    shape: { id: z.string().min(1) },
  },
  list_comments: {
    description: "Read the comments on a Linear issue using its issue ID.",
    shape: { issueId: z.string().min(1) },
  },
  list_projects: {
    description: "Find Linear projects by name or team.",
    shape: { query: z.string().optional(), team: z.string().optional(), limit: listLimit },
  },
  get_project: {
    description: "Read the details of a Linear project using its name or ID.",
    shape: { query: z.string().min(1) },
  },
};

type LinearReadTool = keyof typeof LINEAR_READ_TOOLS;
type LinearStatus = {
  name?: string;
  status?: string;
  tools?: { name?: string; annotations?: { readOnly?: boolean; destructive?: boolean } }[];
};

export function linearReadInventory(statuses: unknown[]) {
  const server = (statuses as LinearStatus[]).find(status => status?.name === CLAUDE_LINEAR_NATIVE_SERVER);
  const tools = (Object.keys(LINEAR_READ_TOOLS) as LinearReadTool[]).filter(name =>
    server?.status === "connected" && server.tools?.some(tool => tool.name === name && tool.annotations?.readOnly === true && tool.annotations.destructive !== true));
  return { status: server?.status, tools };
}
