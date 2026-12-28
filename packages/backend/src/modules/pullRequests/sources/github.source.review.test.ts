import { beforeEach, describe, expect, it, vi } from "vitest";

const { createReview } = vi.hoisted(() => ({ createReview: vi.fn() }));
vi.mock("@octokit/rest", () => ({ Octokit: class { pulls = { createReview }; } }));

import { createGithubPrSource } from "./github.source";

const ref = { owner: "acme", repo: "widget", number: 179 };
const target = { owner: "acme", repo: "widget", pull_number: 179 };
const headOid = "b".repeat(40);

describe("GitHub PR review submission", () => {
  beforeEach(() => { createReview.mockReset().mockResolvedValue({ data: {} }); });

  it.each([
    ["comment", "COMMENT"], ["approve", "APPROVE"], ["request_changes", "REQUEST_CHANGES"],
  ] as const)("submits %s against the reviewed commit", async (decision, event) => {
    await createGithubPrSource({ token: "test" }).submitReview(ref, { decision, body: "Note", headOid });
    expect(createReview).toHaveBeenCalledExactlyOnceWith({ ...target, commit_id: headOid, event, body: "Note" });
  });

  it("omits an empty approval note", async () => {
    await createGithubPrSource({ token: "test" }).submitReview(ref, { decision: "approve", body: "", headOid });
    expect(createReview).toHaveBeenCalledExactlyOnceWith({ ...target, commit_id: headOid, event: "APPROVE" });
  });

  it("surfaces GitHub's refusal", async () => {
    createReview.mockRejectedValue(new Error("Can not approve your own pull request"));
    await expect(createGithubPrSource({ token: "test" }).submitReview(ref, { decision: "approve", body: "", headOid }))
      .rejects.toThrow("Can not approve your own pull request");
  });
});
