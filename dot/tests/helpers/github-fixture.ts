import { githubActivity } from "../../server/github-transport";
// Route the reader's requests to the test's own fetch fixture, by path.
githubActivity.fetch = (path, params) =>
  globalThis.fetch(`https://github.fixture/repo${path}?${new URLSearchParams(params)}`);
