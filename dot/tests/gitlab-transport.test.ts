import { it } from "node:test";
import assert from "node:assert/strict";
import { ReplitConnectors } from "@replit/connectors-sdk";
import { fetchGitlabActivity, gitlabTransportConfigured } from "../server/gitlab-transport";

it("uses the managed connection without reading the retired manual token or duplicating the API prefix", async () => {
  const original = ReplitConnectors.prototype.proxy;
  const prior = process.env.GITLAB_ACTIVITY_TRANSPORT;
  const token = process.env.GITLAB_TOKEN;
  process.env.GITLAB_ACTIVITY_TRANSPORT = "connector";
  delete process.env.GITLAB_TOKEN;
  const calls: unknown[] = [];
  ReplitConnectors.prototype.proxy = async (...args) => {
    calls.push(args);
    return new Response("[]", { headers: { "x-next-page": "2" } });
  };
  try {
    assert.equal(gitlabTransportConfigured(), true);
    const response = await fetchGitlabActivity("https://gitlab.com/api/v4", "group/project", "/repository/branches", { per_page: "100" });
    assert.equal(response.headers.get("x-next-page"), "2");
    const [name, path, options] = calls[0] as any[];
    assert.equal(name, "gitlab-source-control");
    assert.equal(path, "/projects/group%2Fproject/repository/branches?per_page=100");
    assert.equal(options.method, "GET");
    assert.equal(options.headers, undefined);
  } finally {
    ReplitConnectors.prototype.proxy = original;
    if (prior === undefined) delete process.env.GITLAB_ACTIVITY_TRANSPORT; else process.env.GITLAB_ACTIVITY_TRANSPORT = prior;
    if (token === undefined) delete process.env.GITLAB_TOKEN; else process.env.GITLAB_TOKEN = token;
  }
});

it("fails explicitly on connector denial without falling back to another identity", async () => {
  const original = ReplitConnectors.prototype.proxy;
  const prior = process.env.GITLAB_ACTIVITY_TRANSPORT;
  process.env.GITLAB_ACTIVITY_TRANSPORT = "connector";
  ReplitConnectors.prototype.proxy = async () => new Response("denied", { status: 403 });
  try {
    const response = await fetchGitlabActivity("https://gitlab.com/api/v4", "group/project", "", {});
    assert.equal(response.status, 403);
  } finally {
    ReplitConnectors.prototype.proxy = original;
    if (prior === undefined) delete process.env.GITLAB_ACTIVITY_TRANSPORT; else process.env.GITLAB_ACTIVITY_TRANSPORT = prior;
  }
});
