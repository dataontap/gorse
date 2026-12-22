import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { ReplitConnectors } from "@replit/connectors-sdk";
import { fetchGithubActivity, GITHUB_BRANCH } from "../server/github-transport";

const original = ReplitConnectors.prototype.proxy;
afterEach(() => { ReplitConnectors.prototype.proxy = original; });
const sha = "a".repeat(40), parent = "b".repeat(40), at = "2026-12-21T10:00:00Z";

function github(handler: (path: string, init: any) => Response) {
  const calls: Array<{ connector: string; path: string; method: string }> = [];
  ReplitConnectors.prototype.proxy = (async (connector: string, path: string, init: any) => {
    calls.push({ connector, path, method: init.method });
    if (path === "/graphql") assert.match(JSON.parse(init.body).query, /^query\{/, "only read queries are sent");
    return handler(path, init);
  }) as any;
  return calls;
}
const data = (repository: object) => Response.json({ data: { repository } });

test("commits are read from the Dot branch with line counts and paging", async () => {
  const calls = github((path) => path === "/graphql" ? data({ n0: { additions: 7, deletions: 2 } })
    : Response.json([{ sha, parents: [{ sha: parent }], commit: { message: "Title\n\nBody", author: { name: "A", email: "a@example.com" }, committer: { date: at } } }],
      { headers: { link: '<https://api.github.com/x?page=2>; rel="next"' } }));
  const response = await fetchGithubActivity("/commits", { ref_name: GITHUB_BRANCH, since: at, with_stats: "true", per_page: "100", page: "1" });
  assert.equal(response.headers.get("x-next-page"), "2");
  assert.deepEqual(await response.json(), [{ id: sha, short_id: "aaaaaaa", title: "Title", author_name: "A",
    author_email: "a@example.com", created_at: at, parent_ids: [parent], stats: { additions: 7, deletions: 2 } }]);
  assert.equal(calls[0].connector, "github-source-control");
  const url = new URL(calls[0].path, "https://x");
  assert.equal(url.pathname, "/repos/dataontap/gorse/commits");
  assert.equal(url.searchParams.get("sha"), GITHUB_BRANCH);
  assert.equal(url.searchParams.has("with_stats"), false);
  assert.deepEqual(calls.map((call) => call.method), ["GET", "POST"]);
});

test("tags use the tag date when there is one", async () => {
  let query = 0;
  github((path) => path !== "/graphql" ? Response.json([{ name: "v1", commit: { sha } }])
    : data([{ n0: { messageHeadline: "Release", committedDate: at, author: { name: "A" } } },
      { n0: { target: { tagger: { date: "2026-12-22T00:00:00Z" } } } }, { n0: null }][query++]));
  const [tag] = await (await fetchGithubActivity("/tags", { page: "1" })).json() as any[];
  assert.equal(tag.commit.created_at, at);
  assert.equal(tag.taggerdate, "2026-12-22T00:00:00Z");
  assert.equal(tag.release, null);
});

test("GitHub failures are reported, never shown as empty activity", async () => {
  github(() => Response.json({ message: "Not Found" }, { status: 404 }));
  assert.equal((await fetchGithubActivity("/commits", {})).status, 404);
  github((path) => path === "/graphql" ? Response.json({ errors: [{ message: "rate limited" }] })
    : Response.json([{ name: "x", commit: { sha } }]));
  await assert.rejects(fetchGithubActivity("/branches", {}), /rate limited/);
});
