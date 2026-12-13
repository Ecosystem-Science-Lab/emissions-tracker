// A custom agent used by the tests: reports one call.
export default {
  id: "fixture",
  tool: "fixture-tool",
  async collect({ match }) {
    const call = { id: "fixture:1", request_id: null, ts: "2026-04-01T10:00:00.000Z", model: "fixture-model-mini", session: "f1", agent: null,
      input: 100, cache_write: 0, cache_write_1h: 0, cache_read: 0, output: 10, thinking: 0, web_search: 0, web_fetch: 0, geo: null };
    return { calls: match.test("/home/dev/code/my-project") ? [call] : [], files: 1 };
  },
};
