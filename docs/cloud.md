# Recording AI use in cloud coding sessions

A cloud coding session (Claude Code on the web or in the Claude app, and similar products from other agents) runs in a fresh container. The settings that `emissions-tracker setup` writes to a person's own machine are not in that container, and the agent's session files are deleted with it. The repository's own files are there, so the repository contains the setup for cloud sessions.

## Stop Hook

Run this once in the repository and commit `.claude/settings.json`:

```bash
emissions-tracker tag --cloud
```

It adds a Claude Code Stop hook. After each turn of a cloud session, the hook runs `emissions-tracker hook`, which reads the session's files and records its model requests. On a person's own machine the hook exits at once, because it checks `CLAUDE_CODE_REMOTE`, which only cloud sessions set.

The container usually has no copy of emissions-tracker, so the hook command looks in three places in turn: an installed `emissions-tracker`, the project's `node_modules`, and then `npx` from GitHub. The `npx` route takes about 3 seconds the first time in a session and about 1 second after that. To skip it, add this line to the cloud environment's setup script:

```bash
npm install -g github:Ecosystem-Science-Lab/emissions-tracker
```

To run your own command in the hook instead (for example a project script), give it with `--hook-command`. `tag --remove-cloud` removes the hook.

Rename the options in each repository that has the Stop hook before you update to this version. The hook runs the package from `main` with `npx`, so a repository that still uses an earlier option name records nothing after the update.

The hook counts the folders matched by `match` in `emissions-tracker.json`. Without one, it counts the repository's own folder.

## Where the Hook Records

**Without a collector**, the hook writes the session's calls to `<dir>/requests/cloud-<session>.jsonl` in the repository, where `<dir>` is set on the `ai-use` source (default `data/ai-use`). If the settings list no `ai-use` source, or the first `ai-use` source reads no folder (for example, `dir` is false), the hook writes no file and prints a line that says so. The agent must commit that file during the session, so add a line to the repository's agent instructions:

```markdown
- In a cloud session, commit and push the files in data/ai-use/requests/ before the session ends.
```

The hook runs after the agent's last reply of a turn, so the hook writes the counts of the final turn after the agent's last opportunity to commit the file. Those few requests are recorded only if the session continues. Sending to a collector avoids this.

**With a collector**, the hook sends the calls to it after every turn and writes nothing in the repository. Two settings are needed.

1. **Endpoint.** Add it to `emissions-tracker.json`. It is not a secret, so it can be committed:

   ```json
   { "collector": { "endpoint": "https://example.org/ai-use" } }
   ```

   Or set `EMISSIONS_TRACKER_ENDPOINT` as an environment variable of the cloud environment.

2. **Token.** Save it as a network secret of the cloud environment, for the collector's host, sent in the `Authorization` header with the `Bearer` prefix. In Claude Code on the web, open the cloud environment menu in the session's title bar, choose Edit, and add it under Network secrets. The platform's proxy adds the header to requests to that host, so the token is never stored in the container or the repository. The hook sends a placeholder token, which the proxy replaces. The hook also sends the placeholder when `emissions-tracker setup` saved a token on the machine for another endpoint, and prints that it did not send the saved token.

   If the platform has no network secrets, set `EMISSIONS_TRACKER_TOKEN` as an environment variable of the cloud environment instead. Everyone who uses the environment, and every command in its sessions, can read it, so use a token that serves only this collector.

If the cloud environment limits network access, its allowed hosts must include the collector's host. On Claude Code on the web, saving a network secret for a host also allows that host.

When a send fails (no token, a wrong token, a token with a line break, another control character or a character above U+00FF, or the collector is down), the hook writes the AI use file instead. If the settings list no ai-use source, or the first ai-use source reads no folder (for example, `dir` is false), the hook writes no file after a failed send. It prints a line that says so, and the calls are kept only in the collector, if a later send in the same session succeeds. A send that has no answer after 60 seconds also counts as failed, and so does a send still running 80 seconds after the hook started. The hook then still has time to write the file before Claude Code stops it at 120 seconds. `--send-timeout <seconds>` changes the 60 (at most 80). The report counts a request once even when it is in both that file and the collector's store.

## Telemetry in Cloud Sessions

Claude Code also reads its telemetry settings from environment variables, so the variables in [agents.md](agents.md) can be set as environment variables of the cloud environment, with the token saved as a network secret as above. This has not been verified on Claude Code on the web, and the platform may reserve some of these names. Check it by sending one prompt and looking for `stored 1` in the collector's log. The hook works with or without telemetry, and the collector counts each request once.

## Check of Cloud Session Recording

In a cloud session, after one turn:

- without a collector, `ls data/ai-use/requests/` shows a `cloud-<session>.jsonl` file (a session with no records writes no file, and the hook prints `No records, so no file was written.`);
- with a collector, its log shows `pushed N, stored N` for the session.

To run the hook manually and see what it does, run `emissions-tracker hook --always < /dev/null` in the repository.

## Agents Without Hooks

Codex, Gemini CLI and other agents that run in the cloud may not offer a hook that runs after each turn. In their instruction file (`AGENTS.md`, `GEMINI.md`), ask the agent to run one of these before the session ends:

```bash
emissions-tracker collect --label cloud-<date>      # then commit the AI use file
emissions-tracker push                              # with the endpoint and token set as above
```
