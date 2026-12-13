# Method: AI use

The numbers below are those in `factors/ai-energy.json` version 0.2.0 (9 December 2026). The calculation reads that file, so a change there changes every figure, past ones included: the AI use files store tokens, and the conversion happens when a report is built.

## How Use Is Recorded

Each request to a model reports the number of tokens it processed, in four types: fresh input, cache write, cache read and output. Each stored record holds those counts with the time, the model, the tool, a session ID and a request ID. It holds no prompts, responses or file names. [agents.md](agents.md) describes how each agent's counts are read and how each request is counted once.

## Converting Tokens to Electricity

None of the companies whose models are covered publishes the energy per token of its models. The factors are third-party estimates.

| Token type | Wh per million tokens | Basis |
|---|---|---|
| Fresh input | 390 | Couch (2026) |
| Cache write | 490 | Fresh input plus 25%, the price premium for a cache write |
| Output | 1,950 | Couch (2026) |
| Cache read | 39 (3.9 to 97.5) | 10% of fresh input, tested from 1% to 25%; Hausfather (2026) |

Couch derives the input and output factors from an Epoch AI estimate of 40 Wh for a GPT-4o request with 100,000 input tokens. He divides that energy between input and output by the five-to-one ratio of their API prices, and describes the result as pessimistic. The factors assume that energy use is proportional to price; Couch notes that price ratios also reflect business strategy.

These factors refer to Claude Opus 4.5, the model Couch used most. Every other model is placed in a class by its list price per million output tokens on the pricing pages of Anthropic, OpenAI and Google on 9 December 2026:

| Class | List price per million output tokens | Multiplier | Examples |
|---|---|---|---|
| frontier | $20 or more | 1.0 | Claude Opus, GPT-5.5, the -pro models |
| mid | $8 to under $20 | 0.6 | Claude Sonnet, GPT-5.4, Gemini 3.1 Pro |
| small | under $8 | 0.2 | Claude Haiku, GPT-5 mini, Gemini Flash |
| unplaced | any model not matched | 1.0 | |

The multipliers are the price ratios of Sonnet 4.5 and Haiku 4.5 to Opus 4.5. Hausfather reports that smaller models use "perhaps 5 to 7 times less energy per token". A model the patterns do not match keeps the reference factors, which errs high. The `match` patterns in the factor file decide the class; add a pattern when a new model family appears. To place a model without editing the factor file, give `modelClasses` on the `ai-use` source ([extending.md](extending.md#other-ai-models)).

## Converting Electricity to Emissions

Electricity is converted at 0.3497 kg CO₂e per kWh, the United States average for 2023 in the EPA's eGRID data (location-based). Providers do not disclose which data center serves a request, so a national average is used. To use another grid factor, copy the factor file, change `grid.kg_co2e_per_kwh`, raise `version`, and set `factors` on the `ai-use` source in `emissions-tracker.json` to your copy ([configuration.md](configuration.md)).

The time of each request is stored, but the estimate does not use the time of day, because hourly grid data applies to a specific location.

## What the Range Covers

The low, central and high values differ in one assumption: the energy of a cache read, at 1%, 10% and 25% of a fresh input token. Cache reads are most of a coding agent's tokens, so this assumption changes the total more than any other.

The range leaves out the uncertainty in the input and output factors, the model scaling and the grid factor. Hausfather describes his own estimate, which uses the same approach, as uncertain "by a factor of ~2 in either direction".

## What Is Left Out

- model training
- manufacture of the computing hardware
- network transfer
- the electricity of the user's own computer
- the web searches and page fetches a model makes (each record states how many there are, but the calculation gives them no energy; the model requests before and after them are converted)
- AI use outside the four coding agents

The sources do not state whether the underlying energy estimate includes data-center cooling and idle capacity.

## Changing a Factor

1. Edit `factors/ai-energy.json` (or your own copy) and raise `version`.
2. Update this page and the hand calculations in `test/ai.test.mjs`.

## Sources

- Couch, S. (2026). [Electricity use of AI coding agents](https://www.simonpcouch.com/blog/2026-01-20-cc-impact/).
- Hausfather, Z. (2026). [The real energy use of agentic AI](https://www.theclimatebrink.com/p/the-real-energy-use-of-agentic-ai). The Climate Brink.
- Bahi, A. (2026). [TokWatt 0.1.0](https://github.com/AraoufBh/tokwatt), a database of AI inference energy estimates.
- US Environmental Protection Agency. [eGRID2023 summary data](https://www.epa.gov/egrid/summary-data).
- Pricing pages of [Anthropic](https://platform.claude.com/docs/en/about-claude/pricing), [OpenAI](https://developers.openai.com/api/docs/pricing) and [Google](https://ai.google.dev/gemini-api/docs/pricing), read 9 December 2026.
