# Sources

This page lists each source of a factor, a data file or a method in the package. Each method page gives the values and the calculation.

## AI Use

Method page: [method-ai.md](method-ai.md). Files: `factors/ai-energy.json`, `factors/ai-model-classes.json`, `factors/grid-intensity.json`.

| Source | Used for |
|---|---|
| Llopis-Garcia, G. (2026). Accounting for purchased artificial intelligence inference in corporate greenhouse gas inventories: A token-based method. *Sustainable Production and Consumption*, 70, 320–347. [doi:10.1016/j.spc.2026.11.003](https://doi.org/10.1016/j.spc.2026.11.003). Accepted manuscript: [arXiv:2606.10660](https://arxiv.org/abs/2606.10660) | Calculation: effective tokens, the four terms, the model classes, the rule for an unknown region |
| Llopis-Garcia, G. (2026). AI Inference Emission and Resource Factors for Corporate GHG Inventories, dataset v3.2.0. Zenodo. [doi:10.5281/zenodo.24460344](https://doi.org/10.5281/zenodo.24460344). Licence: CC BY 4.0 | Every value in the three factor files except the cache-read weight: other token weights, class energies, hardware, construction and training terms, model name patterns, grid factors, cloud regions. The method for matching a model name follows the dataset's calculator, `ai_inference_emissions.py` |
| Chung, J.-W., and others (2025). The ML.ENERGY Benchmark: Toward Automated Inference Energy Measurement and Optimization. [NeurIPS 2025, Datasets and Benchmarks Track](https://neurips.cc/virtual/2025/poster/121781) | Measured accelerator energy of the open models, which the dataset takes from the ML.ENERGY Leaderboard, version 3 |
| Sreenivasa, M. H. (2026). What It Costs to Remember: The Energy of Cached Context in LLM Agents. Preprint, 13 December 2026. [arXiv:2612.20495](https://arxiv.org/abs/2612.20495). [Data](https://github.com/MEKHALA/cached-context-energy), licence CC BY 4.0 | Central and high weight of a cache-read token in the small and mid classes, and 1.0 J of the central weight in the frontier class. Central: `hit per call` at 0 and at 65,536 to 245,760 tokens with 4, 8 and 16 sessions (section B of `share_kvfp8_tp2_20261108_1831.jsonl.summary.md`), and `hit prefill` of one session (section A). High: Table 2 and Figure 3 of the paper. The package divides these joules by the dataset's energy per output token of the same model |
| Cho, S., and others (2026). Long Live the Librarian! A Persistent Search Sub-Agent for Energy-Efficient Multi-Agent Software Engineering Systems. EMNLP 2026. [arXiv:2605.27787](https://arxiv.org/abs/2605.27787) | Low weight of a cache-read token in all classes: 0.54 mJ per cached token, Table 2, row A3B / B200 |
| Krupp, L., and others (2026). The Real Cost of Context: Predicting Compute Time and Energy Consumption in LLM Prefill and Decode Phases. Preprint, version 2. [arXiv:2610.39621](https://arxiv.org/abs/2610.39621) | Linear increase of the cache-read weight with the length of the reply (sections 3.1 and 3.4), and the limit of 2,000 tokens, the longest reply measured. Central weight in the frontier class: energy coefficient of input times output, 8.59 × 10⁻⁹ Wh, Table 2 |
| Ember. [Yearly electricity data](https://ember-energy.org/data/yearly-electricity-data/), carbon intensity for 2023 | Grid factors of countries, the European Union and the world, through the dataset |
| US Environmental Protection Agency. [eGRID2023 summary data](https://www.epa.gov/egrid/summary-data) | Grid factors of the 27 US subregions, through the dataset, which multiplies them by 1.1232 to add the supply chain of the fuel |
| Google. [Gemini API pricing](https://ai.google.dev/gemini-api/docs/pricing), read 13 December 2026 | Class of the Gemini 4 models Carbon, Neon and Hydrogen, which the dataset does not list |
| WRI and WBCSD (2011). [Corporate Value Chain (Scope 3) Accounting and Reporting Standard](https://ghgprotocol.org/corporate-value-chain-scope-3-standard). GHG Protocol | Category of these emissions in an inventory: Scope 3, Category 1 |

## Air Travel

Method page: [method-travel.md](method-travel.md). Files: `factors/flights-desnz-2026.json`, `factors/airports.json`.

| Source | Used for |
|---|---|
| UK Department for Energy Security and Net Zero (2026). [Greenhouse gas reporting: conversion factors 2026](https://www.gov.uk/government/publications/greenhouse-gas-reporting-conversion-factors-2026), flat format, revised July 2026. Contains public sector information licensed under the Open Government Licence v3.0 | Emission factors per passenger-km by cabin class, with and without radiative forcing, and well-to-tank factors |
| OurAirports. [Open data downloads](https://ourairports.com/data/). Public domain | Airport codes, names, countries and coordinates |

## Equivalents

Method page: [method-other.md](method-other.md#equivalents). File: `src/report/equivalents.mjs`.

| Source | Used for |
|---|---|
| US Environmental Protection Agency. [Greenhouse Gas Equivalencies Calculator, calculations and references](https://www.epa.gov/energy/greenhouse-gas-equivalencies-calculator-calculations-and-references), page updated 4 August 2026 | Emissions per mile of an average gasoline passenger vehicle: 3.93 × 10⁻⁴ metric tons CO₂e |
| Global Carbon Budget (2026), through [Our World in Data](https://ourworldindata.org/grapher/co-emissions-per-capita), data updated 10 November 2026 | World average CO₂ per person in 2025: 4.737 metric tons |

## Other Entries and Examples

The package has no factors for other entries. The method page names two places to find them: the DESNZ conversion factors above and the [US EPA emission factors hub](https://www.epa.gov/climateleadership/ghg-emission-factors-hub).

The example settings use 0.3497 kg CO₂e per kWh for office electricity. This is the US average of [eGRID2023](https://www.epa.gov/egrid/summary-data) (Revision 2, June 2025): 770.884 lb CO₂e per MWh.

## Agents

[agents.md](agents.md) describes how the package reads each coding agent's records. The record formats come from captured output of each tool. The Antigravity status line follows [Google's documentation](https://antigravity.google/docs/cli/statusline).

## Sources of Earlier Versions

Version 0.2 of `factors/ai-energy.json` used these sources. Later versions do not use them.

- Couch, S. (2026). [Electricity use of AI coding agents](https://www.simonpcouch.com/blog/2026-01-20-cc-impact/).
- Hausfather, Z. (2026). [The real energy use of agentic AI](https://www.theclimatebrink.com/p/the-real-energy-use-of-agentic-ai). The Climate Brink.
- Bahi, A. (2026). [TokWatt 0.1.0](https://github.com/AraoufBh/tokwatt).

## Related Work

The package takes no value from these papers. They describe other measurements and estimates of the energy of AI inference. [method-ai.md](method-ai.md#cached-input) uses the first two to check the weight of a cache-read token.

- Manktelow, J. (2026). Measured Energy per Token for Six Open Language Models on NVIDIA H100, H200 and B200, Analyzed by Batch, Context, Precision, Tensor Parallelism, Speculative Decoding and Prefix Caching, version 1.1. InferenceCarbon Ltd. [doi:10.5281/zenodo.24324178](https://doi.org/10.5281/zenodo.24324178). Data: CC BY-NC 4.0. The check uses `e_per_request_j` of the cached-prefix runs in `features.parquet`.
- Wu, V., and others (2026). Prefill, Decode, and Context: A Measured Energy Law for Agentic LLM Serving. NeurIPS 2026 Workshop on Resource-Aware Agentic AI. [OpenReview](https://openreview.net/forum?id=IvZ8KlwQfb). The check uses the context coefficient in Table 7.
- OpenAI (2026). [Inference energy and water use](https://cdn.openai.com/pdf/inference-energy-and-water-use.pdf). It divides measured energy over uncached input and output tokens, and gives cached tokens no share.
- Oviedo, F., Kazhamiaka, F., Choukse, E., and others (2026). Energy use of AI inference, efficiency pathways, and test-time scaling. *Joule*, 10, 102430. [doi:10.1016/j.joule.2026.102430](https://doi.org/10.1016/j.joule.2026.102430).
- Vartziotis, T., and others (2026). Re-Reading Is Not Free: Token Traces and Cache-Aware Energy Estimation for LLM Agents in Software Engineering. Preprint. [arXiv:2611.20873](https://arxiv.org/abs/2611.20873). A model of the energy of cached input, which its authors have not compared with measurements at long context.
- Pizzini Cavagna, H., and others (2026). The SIMPLE Law for Energy Cost of LLM Inference. Preprint. [arXiv:2611.03330](https://arxiv.org/abs/2611.03330). A model fitted to measurements, which also gives cached history an energy cost for each token of the reply.
- Rincé, S., and Banse, A. (2025). EcoLogits: Evaluating the Environmental Impacts of Generative AI. *Journal of Open Source Software*, 10(111), 7471. [doi:10.21105/joss.07471](https://doi.org/10.21105/joss.07471).
- Luccioni, A. S., Jernite, Y., and Strubell, E. (2024). Power Hungry Processing: Watts Driving the Cost of AI Deployment? *ACM Conference on Fairness, Accountability, and Transparency*, 85–99. [doi:10.1145/3630106.3658542](https://doi.org/10.1145/3630106.3658542).
