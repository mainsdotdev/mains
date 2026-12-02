import { homeCardPayload, type HomeCardToolResult } from "./mobile-home-card-source";

export const jiraHomeCardOrigin = "https://mcp.atlassian.com";
export const jiraSiteTool = "getAccessibleAtlassianResources";
export const jiraIssueTool = "searchJiraIssuesUsingJql";
const jiraAssignedIssueQuery = "assignee = currentUser() AND statusCategory != Done ORDER BY duedate ASC, updated DESC";

export interface JiraHomeCardSearch {
  cloudId: string;
  jql: string;
  maxResults: number;
  fields: string[];
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function connectorResult(result: HomeCardToolResult) {
  const payload = homeCardPayload(result);
  if (result.isError || record(payload).error) throw new Error("Jira Home Card source unavailable");
  return payload;
}

function jiraSites(payload: unknown) {
  const outer = record(payload);
  const data = record(outer.data);
  const entries = Array.isArray(payload) ? payload : outer.resources ?? outer.sites ?? data.resources ?? data.sites ?? outer.data;
  if (!Array.isArray(entries)) throw new Error("Invalid Jira site list");
  const sites = new Map<string, URL>();
  for (const entry of entries.slice(0, 50)) {
    const { cloudId, id, url, scopes } = record(entry);
    const siteId = cloudId ?? id;
    if (typeof siteId !== "string" || !siteId || siteId.length > 100 || typeof url !== "string" || url.length > 2048) continue;
    if (Array.isArray(scopes) && scopes.length && !scopes.some(scope => typeof scope === "string" && /jira/iu.test(scope))) continue;
    let site: URL;
    try { site = new URL(url); } catch { continue; }
    if (site.protocol !== "https:" || site.username || site.password || site.port ||
        (!site.hostname.endsWith(".atlassian.net") && !site.hostname.endsWith(".jira.atlassian.cloud"))) continue;
    sites.set(siteId, site);
    if (sites.size === 3) break;
  }
  return sites;
}

function jiraRows(value: unknown, depth = 0): unknown[] | undefined {
  if (Array.isArray(value)) return value;
  if (depth === 4) return;
  const reply = record(value);
  if (reply.totalCount === 0 || reply.total === 0) return [];
  if (Array.isArray(reply.edges)) return reply.edges.slice(0, 24).map(edge => record(edge).node);
  for (const key of ["issues", "nodes", "items", "results", "data", "searchJiraIssuesUsingJql"]) {
    const rows = jiraRows(reply[key], depth + 1);
    if (rows) return rows;
  }
  return undefined;
}

export async function readJiraHomeCards(
  lookup: () => Promise<HomeCardToolResult>, search: (args: JiraHomeCardSearch) => Promise<HomeCardToolResult>,
  isCurrent: () => boolean, limit: number,
): Promise<HomeCardToolResult> {
  const sites = jiraSites(connectorResult(await lookup()));
  if (!isCurrent()) return { content: [], structuredContent: { issues: [] } };
  const pages = await Promise.allSettled([...sites].map(async ([cloudId, site]) => {
    const result = await search({
      cloudId,
      jql: jiraAssignedIssueQuery,
      maxResults: limit,
      fields: ["summary", "status", "duedate"],
    });
    const rows = jiraRows(connectorResult(result));
    if (!rows) throw new Error("Invalid Jira work items");
    return rows.slice(0, limit).flatMap(item => {
      const issue = record(item);
      if (typeof issue.key !== "string" || !/^[A-Z][A-Z0-9_]{0,39}-\d{1,16}$/iu.test(issue.key)) return [];
      const fields = record(issue.fields);
      const status = record(fields.status ?? issue.status);
      if (record(status.statusCategory).key === "done" || record(status.category).key === "done") return [];
      const due = fields.duedate ?? issue.duedate;
      return [{
        id: `${cloudId}:${issue.key}`,
        title: fields.summary ?? issue.summary,
        description: status.name,
        due_on: typeof due === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(due) ? due : undefined,
        url: new URL("/browse/" + issue.key, site).href,
      }];
    });
  }));
  // A temporary error for one site must not clear its cards from the saved feed.
  if (pages.some(page => page.status === "rejected")) throw new Error("Could not check Jira work items");
  const issues = pages.flatMap(page => page.status === "fulfilled" ? page.value : [])
    .sort((a, b) => (a.due_on ?? "9999").localeCompare(b.due_on ?? "9999"));
  return { content: [], structuredContent: { issues } };
}
