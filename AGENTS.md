# Instructions for coding agents

- **To add emissions-tracker to another project:** follow [INTEGRATE.md](INTEGRATE.md) from step 1. Work in that project's repository and leave this one unchanged.
- **To change this package:** follow [CONTRIBUTING.md](CONTRIBUTING.md) for fixtures, factor files and writing style. Follow [.agents/verify.md](.agents/verify.md) with test data only. Its `scripts/check.sh` step runs `npm test` once. [Claude’s /verify](.claude/skills/verify/SKILL.md) uses the same procedure. Before you finish, report the commands, expected and actual results, exit codes, files created or absent, and any checks you could not run.
