import { afterEach, expect, it, vi } from "vitest";
import { createConnection } from "../../../../test/factories";
import { createTestDb } from "../../../../test/setup-db";
import { connectionsService } from "../../connections";
import { linearIssuesFetcher } from "./linear";

let fixture: ReturnType<typeof createTestDb>;
vi.mock("../../../db/client", () => ({ getDb: () => fixture.db }));

const apiKey = "lin_api_fixture";
const args = {
  connectionId: "linear-1",
  secrets: { apiKey },
  metadata: {},
  resource: {
    id: "resource-1",
    connectionId: "linear-1",
    externalId: "ENG",
    kind: "linear_team",
    name: "Engineering",
    metadata: {},
  },
  limit: 2,
};

// Exercise the SDK's generated queries and raw client, including how both send API keys.
function interceptLinear(reply: (query: string, variables: Record<string, unknown>) => unknown) {
  return vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const request = new Request(input, init);
    expect(request.method).toBe("POST");
    expect(request.headers.get("authorization")).toBe(apiKey);
    const { query, variables } = await request.json();
    return Response.json(reply(query, variables));
  });
}

afterEach(() => { vi.restoreAllMocks(); });

it("discovers teams and their organization URL with the stored Linear API key", async ({ onTestFinished }) => {
  fixture = createTestDb();
  onTestFinished(fixture.cleanup);
  createConnection(fixture.db, { id: args.connectionId, provider: "linear" });
  await connectionsService.saveCredentials({ provider: "linear", connectionId: args.connectionId, apiKey });

  const team = {
    id: "team-1", key: "ENG", name: "Engineering", updatedAt: "2026-01-01T12:00:00Z",
    pinnedResources: [], resourceSections: [],
  };
  const organization = { id: "org-1", urlKey: "example", projectStatuses: [] };
  interceptLinear((query) => {
    if (/\bteams\s*[({]/.test(query)) {
      return { data: { teams: { nodes: [team], pageInfo: { hasNextPage: false } } } };
    }
    expect(query).toMatch(/\borganization\s*\{/);
    return { data: { organization } };
  });

  const { teams } = await connectionsService.getLinearTeams(args.connectionId);
  expect(teams).toMatchObject([{
    id: team.id, key: team.key, name: team.name,
    updatedAt: "2026-01-01T12:00:00.000Z",
    url: "https://linear.app/example/team/ENG",
  }]);
});

it("forwards the incremental filter and page cursor and maps a closed Linear issue", async () => {
  const since = new Date("2026-01-01T00:00:00Z");
  const calls = interceptLinear((query, variables) => {
    expect(query).toMatch(/\bissues\s*\(/);
    expect(variables.filter).toEqual({ team: { key: { eq: "ENG" } }, updatedAt: { gt: since.toISOString() } });
    const first = variables.after === undefined;
    if (!first) expect(variables.after).toBe("next");
    expect(variables.first).toBe(first ? 2 : 1);
    const identifier = first ? "ENG-1" : "ENG-2";
    const issue = {
      id: identifier, identifier, title: "Test", url: `https://linear.app/example/issue/${identifier}`,
      createdAt: since.toISOString(), team: { key: "ENG" },
      state: first
        ? { id: "state-1", name: "Started", type: "started" }
        : { id: "state-2", name: "Released", type: "completed" },
    };
    const pageInfo = { hasNextPage: first, endCursor: first ? "next" : null };
    return { data: { issues: { nodes: [issue], pageInfo } } };
  });

  const issues = await linearIssuesFetcher.fetchForResource({ ...args, since });
  expect(calls).toHaveBeenCalledTimes(2);
  expect(issues).toMatchObject([
    { externalId: "ENG-1", metadata: { statusId: "in_progress" } },
    { externalId: "ENG-2", metadata: { state: "Released", stateId: "state-2", statusId: "done" } },
  ]);
});

it("rejects partial GraphQL responses so sync cannot advance a cursor past missing issues", async () => {
  interceptLinear(() => ({
    data: { issues: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } } },
    errors: [{ message: "Team access denied" }],
  }));
  await expect(linearIssuesFetcher.fetchForResource(args)).rejects.toThrow(/Team access denied/);
});
