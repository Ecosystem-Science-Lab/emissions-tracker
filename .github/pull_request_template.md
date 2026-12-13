## Change

<!-- The problem, and the change that corrects it. Link the issue if one exists. -->

## Effect on Reported Figures

<!-- Write "None", or give each figure of the sample report that changes, with its value before and after:
     node bin/emissions-tracker.mjs report --config examples/data/emissions-tracker.json --today 2026-12-13 -->

## Checks

- [ ] `npm test` passes.
- [ ] Each new or changed behaviour has a test.
- [ ] For a changed factor: the factor file has a new `version`, and `docs/sources.md` gives the source, its date, and the page or table of the value.
- [ ] `README.md` and the pages in `docs/` agree with the change.
- [ ] The change contains no real token, collector address, name or session text. This includes the test fixtures.
