# Security

## Report a Vulnerability

Report a vulnerability in private. Open the **Security** tab of this repository and select **Report a vulnerability**, or use this address:

https://github.com/Ecosystem-Science-Lab/emissions-tracker/security/advisories/new

A public issue is visible to everyone before a correction exists, so use the private report for each security problem.

Include these items in the report:

- The commit of the package that you use.
- The command or the request that shows the problem.
- The result that you saw and the result that you expected.

Before you send the report, replace each real token, collector address and name with a placeholder.

## Parts of the Package That Handle Secrets

- **Collector token.** `setup` writes the token to `~/.emissions-tracker/config.json` (or the folder that `EMISSIONS_TRACKER_HOME` names) and to the settings files of Claude Code and Gemini CLI, which send it with their telemetry. `push` and the cloud hook send it to the collector. Backup copies that an earlier version made (names ending in `.bak-<time>`) can contain it. An earlier version also accepted a collector address with a user name and password, and kept that address in `removed_endpoint` and in backup copies. Run `setup --remove`, and delete those backup copies. See [docs/collector.md](docs/collector.md) and [docs/cloud.md](docs/cloud.md).
- **Collector.** `serve` and the library handler accept records over HTTP and check the token. See [docs/collector.md](docs/collector.md).
- **Records.** [docs/privacy.md](docs/privacy.md) lists the fields that the package records and the fields that it publishes.

## Versions

Corrections go to the `main` branch first and then to the next release. Only the latest release and `main` get corrections.
