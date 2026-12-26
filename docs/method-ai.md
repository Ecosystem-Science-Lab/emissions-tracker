# Method: AI use

The package applies the token-based method of Llopis-Garcia (2026), a peer-reviewed method for the AI services that an organization buys. It departs from that method in one place: the energy of a cache-read token comes from newer measurements ([Cached Input](#cached-input)), which are not peer reviewed. The numbers below are those in `factors/ai-energy.json` version 0.4.0 (23 December 2026). All other values are those of the paper's dataset, version 3.2.0 ([Dataset Version](#dataset-version)). The calculation reads the factor file each time a report is built. The AI use files store token counts, so a change to a factor changes every figure, past figures included.

Each figure is an estimate. No AI company publishes the measured energy or emissions of its models per token. A closed model such as Claude Opus therefore takes the factors of a class of open models whose energy was measured ([Model Classes](#model-classes)).

## Recorded Data

For each request to a model, the agent reports the number of tokens that the model processed, in four types: fresh input, cache write, cache read and output. Output includes the reasoning tokens that the model writes. Each stored record contains those counts with the time, the model, the tool, a session ID and a request ID. It contains no prompts, responses or file names. [agents.md](agents.md) describes how the package reads each agent's counts and counts each request once. A request dated after the report date (`--today`) is left out, as a flight or an entry dated after it is. The date of a request is the first 10 characters of its time as written (the agents write UTC). A request with no valid time (no time, or text that does not start with a real calendar day `YYYY-MM-DD`, for example `2026-02-30`, or that `Date.parse` cannot read) is in no month, so the report leaves it out of every figure and counts it. `report` prints that count. A record with no model is also left out of every figure and counted. `report` prints that count. `collect` prints it when it writes a file.

## Calculation

The measurements behind the factors give energy per output token. The method first converts the tokens of a request to effective tokens: the number of output tokens that would use the same accelerator energy.

```
effective tokens = (output + 0.30 × (fresh input + cache write) + W × cache read) / 1.339

small and mid:  W = 0.011  + 0.000125 × output tokens of the request
frontier:       W = 0.0023 + 0.000026 × output tokens of the request

The output in W is counted up to 2,000 tokens.
```

| Value | Meaning | Basis |
|---|---|---|
| 0.30 | Energy of a fresh input token relative to an output token | Measured (ML.ENERGY); the dataset gives a band of 0.10 to 0.40 |
| 0.30 | Energy of a cache-write token relative to an output token | Assumption of this package. The dataset has no value for a cache write. The model processes these tokens in full, so they take the weight of fresh input. |
| W | Energy of a cache-read token relative to an output token. With a reply of 400 tokens: 0.061 (small and mid), 0.013 (frontier) | Measured on two models (Sreenivasa, 2026; Krupp and others, 2026). See [Cached Input](#cached-input). |
| 1.339 | Divisor | The measured energy per output token already includes the energy of the benchmark's own input (1.13 input tokens per output token). The divisor, 1 + 0.30 × 1.13, removes that energy so that it is counted once. |

### Cached Input

A coding agent sends its whole history with each request, and the provider keeps most of it in a cache. Reading the cache takes little energy. Most of the cost comes later: the model reads the whole history again for each token that it writes. The energy of a cache-read token therefore increases with the length of the reply.

**Small and mid classes.** Sreenivasa (2026) measured this cost for Qwen3-30B-A3B on two H100 accelerators, with 16,000 to 240,000 cached tokens and a reply of 256 tokens. The dataset of Llopis-Garcia has the same model on the same hardware: 0.1197 J per output token, which is 0.0894 J after division by 1.339. The weights are the measured joules divided by 0.0894 J.

| Case | Joules per 1,000 cache-read tokens, reply of 256 tokens | Part that does not depend on the reply | Weight |
|---|---|---|---|
| Low | 0.54 | 0.54 | 0.007 |
| Central | 3.85: mean with an 8-bit cache and 4, 8 or 16 sessions on the same accelerators, history of 64,000 tokens or more (3.74 to 3.95) | 1.0 | 0.011 + 0.000125 × output |
| High | 6.1: 16-bit cache and one session (5.9 to 6.5) | 1.5 | 0.017 + 0.0002 × output |

- **Central case.** A provider serves many sessions on the same accelerators, so the package uses the measurements with shared accelerators. The source gives no split between the two parts for shared accelerators. The package uses the split of one session with the same 8-bit cache at 240,000 tokens (1.13 of 4.39 J, 26%).
- **Low case.** Cho and others (2026) fitted the energy of each token type to the runs of coding agents. Their lowest value for a cached token is 0.54 mJ (Qwen3.6-35B-A3B on a B200). The dataset has a similar model on a B200, Qwen3-30B-A3B, at 0.0739 J per output token after the division. Their fit has no term for output times history, so it can count part of the cost of cached input as output. The low case is therefore a lower bound.

**Frontier class.** The energy of a cache read depends on the size of the cache that a model keeps for each token. This size does not increase in proportion to the energy of the model, so the weight relative to an output token is lower for a large model. The class takes its values from Krupp and others (2026), who measured Mistral-Small-2603 on two H200. The mean of the class is 1.19 J per output token (0.87767 kWh per million, without the factors 1.50, 1.10 and 1.20, divided by 1.339).

| Case | Weight | Basis |
|---|---|---|
| Low | 0.0004 | 0.54 mJ of Cho and others, divided by 1.19 J |
| Central | 0.0023 + 0.000026 × output | The fit of Krupp and others adds 8.59 × 10⁻⁹ Wh (0.0000309 J) for each pair of an input token and an output token. Divided by 1.19 J, this is 0.000026. That is 2.8 times the 0.0000111 J of Sreenivasa. They measured no cache hits, so the first part is 1.0 J per 1,000 tokens of Sreenivasa times 2.8, divided by 1.19 J |
| High | 0.011 + 0.000125 × output | Central weight of the other classes. It assumes that the energy of a cache read increases in proportion to the energy of the model |

**Checks against other measurements.** The package takes no value from these two sources.

- Manktelow (2026) measured eight models with cached context. A fit to the published data gives the energy that 1,000 cached tokens add to a request with a reply of 200 tokens (experiment c4, 1,024 to 16,384 cached tokens). The licence of the data is CC BY-NC 4.0, so the package does not include it.

| Model | Class | Measured, J | Central weight of this package, J |
|---|---|---|---|
| Qwen3-30B-A3B, H100 | small | 3.2 to 4.8 | 3.2 |
| Llama-3.3-70B, H100 | mid | 9.8 to 21 | 14 |
| Qwen3-235B-A22B, B200 | frontier | 3.7 to 9.4 | 9.0 (class mean) |
| Llama-3.1-405B, H200 | frontier | 25 to 34 | 9.0 (class mean; high case 43) |

- Wu and others (2026) fitted the energy of requests to three models with a term for output times context. The term is 0.00001 to 0.000025 J with batches of 1 to 128 requests on a 9B model, against 0.0000111 J in the central case above. It does not decrease when more requests share the accelerator. They measured replies of up to 4,096 tokens.

**Rules for all classes**

- **Length of the reply.** Sreenivasa measured replies of 256 tokens only. Krupp and others (2026) measured replies of 500 to 2,000 tokens with 10,000 to 200,000 input tokens and batches of 1 to 16 requests. Their fit has a term for output times input that is linear in both, and it explains 99% of the variation. The package takes the linear form from that result, and it takes the value of the frontier class from it. A longer reply counts as 2,000 tokens, the longest that they measured. This makes the estimate of a request with a longer reply too low if the increase continues.
- **Session totals.** Some rows cover the rest of a whole session (`unlogged`). They have no reply length, so the package uses 256 tokens.
- **Transfer to other models.** Each weight comes from one open model. The two frontier models in the checks differ by a factor of 3 to 9, so the value for a closed model is uncertain. The range includes both.

### Four Terms

The emissions of a request are the sum of four terms:

```
kg CO₂e = effective tokens / 1,000,000 × (electricity × grid factor + server manufacture + construction)
        + all tokens / 1,000,000 × training
```

| Term | Small | Mid | Frontier | Charged on |
|---|---|---|---|---|
| Electricity of the data center, kWh per million tokens | 0.0720 | 0.2357 | 0.8777 | Effective tokens |
| Manufacture and transport of the servers, kg CO₂e per million tokens | 0.00089 | 0.00334 | 0.01284 | Effective tokens |
| Construction of the data center, kg CO₂e per million tokens | 0.00046 | 0.00150 | 0.00560 | Effective tokens |
| Final training runs of the model, kg CO₂e per million tokens | 0.00060 | 0.00293 | 0.01284 | All tokens including cache reads |

The values are those of the dataset's `term_constants.csv`. Electricity is the measured energy of the accelerators on NVIDIA H100 hardware, multiplied by 1.50 for the host server, by 1.10 for idle capacity and by 1.20 for cooling and power distribution (PUE). The training term divides the emissions that Meta disclosed for the training of Llama 3.1 by the tokens that a model serves in a service life of 12 months.

For the frontier class, the manufacture term and the training term have the same value to four digits (0.012843 and 0.012845). The two values have different sources.

### Result per Token Type

The table gives the result of the calculation for one million tokens of one type, at the world average grid. The values for cache reads are for requests with a reply of 400 tokens.

| Class | Output | Fresh input or cache write | Cache read |
|---|---|---|---|
| small | 0.0276 kg CO₂e (53.8 Wh) | 0.0087 kg (16.1 Wh) | 0.0022 kg (3.3 Wh) |
| mid | 0.0916 kg (176 Wh) | 0.0295 kg (52.8 Wh) | 0.0083 kg (10.7 Wh) |
| frontier | 0.3433 kg (656 Wh) | 0.1120 kg (197 Wh) | 0.0170 kg (8.3 Wh) |

Example: 100 output tokens of Claude Opus 5.5, a frontier model, are 0.034 g CO₂e. 100 fresh input tokens are 0.011 g, and 100 cache-read tokens are 0.002 g with a reply of 400 tokens. A statement such as "100 tokens of Opus" has a value only when it gives the token type.

Training is charged on all tokens, so it is a large part of the figure for a coding agent, which reads most of its input from the cache. For a typical coding request in the paper (7,614 fresh input tokens, 76,986 cache-read tokens and 400 output tokens, frontier class), electricity is 50% of the emissions, training is 47%, and server manufacture and construction are 2%.

## Model Classes

The dataset has measurements of open models, in three classes by size. A closed model has no disclosed size, so the dataset places it by the price tier that its vendor gives it:

| Class | Open models (measured) | Closed models (placed by price tier) |
|---|---|---|
| small | 7 models, up to 15 billion parameters | Claude Haiku, GPT mini and nano, GPT-5.6 Terra and Luna, Gemini Flash |
| mid | 5 models, above 15 billion and up to 70 billion parameters | Claude Sonnet, GPT-4o, Gemini Pro |
| frontier | 3 models, above 70 billion parameters | Claude Opus, Fable and Mythos, GPT-5 and later, GPT Codex, o3, GPT-5.6 Sol |

The parameter limits are those for dense models. The dataset counts a mixture-of-experts model by its total parameters, with limits of 50 billion and 200 billion.

`factors/ai-model-classes.json` lists the 411 name patterns in the 220 rows of the dataset's `model_class_mapping.csv`. The package tries a pattern from the start of the model name, and `*` stands for any text. Where several patterns match, the package uses the pattern with the longest text before its first `*`: `gpt-5.4-mini` matches `gpt-5*-mini` (small) before `gpt-5` (frontier). The package tries the name in lower case, without a cloud path or a vendor prefix (`us.anthropic.`), with dots as hyphens, and with spaces as hyphens. Two steps are the package's own and are not in the dataset's calculator: spaces as hyphens, and the out-of-scope rule. By that rule, a pattern for a model that is not a text model wins over a longer pattern for a text model, so `gpt-4o-mini-transcribe` (an audio model) matches `gpt-4o*-transcribe` and not `gpt-4o-mini` (small).

Three rules apply before or after the dataset's patterns. The order is: your `modelClasses`, then the out-of-scope patterns, then `model_classes` of the factor file, then the other dataset patterns. So `gemini-4-neon-tts` (a speech model) is not placed as mid by the Gemini 4 Neon entry of the factor file, and a `modelClasses` entry of yours can still place it.

- **Patterns in the factor file.** `model_classes` in `factors/ai-energy.json` places three Gemini 4 models, which dataset version 3.2.0 does not list. The package places them by the dataset's tier rule, from Google's price list of 13 December 2026: Carbon is frontier, Neon is mid, Hydrogen is small. The dataset places Gemini 4 Argon in the frontier class.
- **Patterns in your settings.** `modelClasses` on the `ai-use` source places a model before every other pattern ([extending.md](extending.md#other-ai-models)).
- **Models that no pattern matches.** A model that no pattern matches takes the frontier class, which gives the highest figure. `emissions-tracker collect` and `emissions-tracker report` name these models. A model that the dataset marks as an image, audio or embedding model also takes the frontier class, because the method does not apply to those models. The out-of-scope rule above decides which of these a name is.

The dataset has a factor of its own for each of 18 measured open models. This package uses the class factor for every model.

## Grid Factor

The grid factor converts electricity to emissions. `factors/grid-intensity.json` lists the dataset's values for 2023: 210 countries, 27 US eGRID subregions, Quebec, the European Union and the world. They are location-based annual averages that include the supply chain of the fuel, from Ember and from the US EPA's eGRID.

AI companies do not say which data center serves a request. The method gives an unknown region the world average, 0.4832 kg CO₂e per kWh, and the package does the same. Your own location has no effect on the result.

Set `region` on the `ai-use` source only when your provider guarantees a region, for example when you use models through Amazon Bedrock, Google Vertex AI or Azure in one region. Give a grid ID (`EU27`, `USA`, `DEU`, `SRVC`) or a cloud region as `provider:region` (`aws:us-east-1`, `azure:swedencentral`, `gcp:europe-north1`). The dataset maps 143 cloud regions to their grids ([configuration.md](configuration.md)).

For the coding request above, the United States average (0.3929 kg CO₂e per kWh) gives a result 9% below the result at the world average.

The time of each request is stored, but the estimate does not use the time of day.

## Range

The low and high values come from the dataset and from the measurements of [cached input](#cached-input).

| | Class energy and hardware | Cache-read weight |
|---|---|---|
| Low | Measured model of the class with the lowest footprint | 0.007 (frontier 0.0004) |
| Central | Mean of the measured models of the class | 0.011 + 0.000125 × output (frontier 0.0023 + 0.000026 × output) |
| High | Conservative high case of the dataset: more host power (1.88), more idle capacity (1.20), PUE 1.45 and lower utilisation | 0.017 + 0.0002 × output (frontier 0.011 + 0.000125 × output) |

For the coding request above, the low value is 0.60 times the central value and the high value is 2.2 times it. With a reply of 1,500 tokens, the two values are 0.45 and 3.3 times it.

The range combines the low ends, and the high ends, of two inputs. It is a pair of scenarios. It is not a statistical confidence interval.

These uncertainties are outside the range:

- **Serving configuration.** The central energy is that of the most efficient server configuration that answers within 50 ms per output token. The paper states that this puts the central value at the low end. With the mean of the measured configurations, the factor is 2.1 times (small), 2.8 times (mid) and 2.3 times (frontier) the central factor.
- **Class of a closed model.** The class is a proxy. A model in the wrong class changes the electricity term by 3.3 times (small to mid) or 3.7 times (mid to frontier).
- **Model development.** The training term includes the final training runs only. With all model development in place of the training term, the paper gives 1.5 to 2.9 times the mid-class factor, as a different boundary.
- **Comparison with measurement.** The paper states that its accuracy against the metered energy of a real service is untested. Published estimates per query for frontier models are 0.7 to 1.6 times the frontier-class energy. Those for mid-class models are 2.4 to 7.2 times the mid-class energy.
- **Long context.** Energy per output token increases with the length of the context. The factors include this effect for cached history. They do not include it for a long fresh input or for the reply itself, so they understate such a request by an unknown amount.
- **Grid year and hour.** The grid factors are annual averages for 2023.

## Boundary

Included: electricity of the data center for inference, manufacture and transport of the servers, construction of the data center, and the final training runs of the model.

Excluded:

- model development other than the final training runs
- network transfer
- electricity of the user's own computer
- web searches and page fetches that a model makes (each record states how many there are, but the calculation gives them no energy; the model requests before and after them are converted)
- water use
- AI use outside the four coding agents

In a greenhouse gas inventory under the GHG Protocol, these emissions are in Scope 3, Category 1 (purchased goods and services). In the paper's terms, the package works at Tier 2a: exact token counts with average factors. A figure that the supplier measures for your own use would replace this estimate.

## Wording for a Public Statement

State the figure as an estimate and name the method. Example:

> Our AI use caused an estimated 12 kg CO₂e in 2026. We calculated the figure from the token counts of each request with the published factors of Llopis-Garcia (2026) for classes of models, and measurements of cached input (Sreenivasa, 2026; Krupp and others, 2026). No AI company publishes measured figures for its models.

## Differences From Version 0.3

Version 0.3 of the factor file gave each cache-read token a fixed weight of 0.05 (0.02 to 0.10), an assumption of the paper. Version 0.4 uses the measurements in [Cached Input](#cached-input). The two central weights are equal at a reply of 312 tokens for the small and mid classes. The estimate is lower for a shorter reply and higher for a longer one. For the frontier class, version 0.4 gives a lower estimate at a reply of up to 1,834 tokens. For the coding request above, version 0.3 gives 4.28 Wh and 3.25 g CO₂e, and version 0.4 gives 2.40 Wh and 2.30 g.

A change to the factors changes past figures too. A copy of an earlier factor file continues to work, with its fixed weight.

## Differences From Version 0.2

Version 0.2 of the factor file used the estimates of Couch (2026) and Hausfather (2026), which are not peer reviewed, and scaled them to other models by list price.

| | Version 0.2 | Version 0.3 |
|---|---|---|
| Source | Two blog articles | Peer-reviewed paper with an open dataset |
| Energy of the frontier class, Wh per million tokens (output, fresh input, cache read) | 1,950, 390, 39 | 656, 197, 33 |
| Grid factor, kg CO₂e per kWh | 0.3497 (US average, eGRID2023, power plants only) | 0.4832 (world average for 2023 including the fuel supply chain) |
| Server manufacture, construction, training | Excluded | Included |
| GPT-5 and later without a suffix, GPT Codex, o3 | mid | frontier |
| GPT-5.6 Terra | mid | small |

For the coding request above, version 0.2 gives 6.75 Wh and 2.36 g CO₂e. Version 0.3 gives 4.28 Wh and 3.25 g CO₂e: less electricity, and more emissions because of the higher grid factor and the three added terms.

## Dataset Version

The package uses version 3.2.0 of the dataset (23 November 2026), except for its cache-read weight. The other token weights and the class values are those that the paper prints.

- **Corrections to version 3.0.0.** Version 3.1.0 gives two cloud regions in Quebec (`azure:canadaeast`, `gcp:northamerica-northeast1`) the Quebec grid, and it gives the Central African Republic a grid factor of 0.0238 in place of 0. Version 3.2.0 adds model names.
- **Check against the dataset's calculator.** For the first example in the dataset's README (`gpt-4o`, Azure Sweden Central, 10 million input tokens, 2 million output tokens), the dataset's calculator gives 0.0871 kg CO₂e and a high case of 0.114. The package gives the same two values, and a test checks them. The README of version 3.0.0 printed 0.0849 for this example, which was an error in the README that version 3.1.0 corrects.
- **Licence of later versions.** Each version from 3.3.0 has a non-commercial licence for six months after its publication, and the licence CC BY 4.0 after that time. This package has the MIT licence, so it includes a version only when that version has the licence CC BY 4.0. `scripts/update-ai-factors.mjs` stops on a version with another licence.
- **Cache-read weight in version 3.8.0.** Version 3.8.0 (5 December 2026) replaces the cache-read weight of 0.05. The new weight is 0.30 × O / (512 + O), where O is the number of output tokens of the request, and its lowest value is 0.03. For a request with 400 output tokens the weight is 0.13. The dataset's author states that the rule is derived and not yet measured, and that the figures for a coding agent's request increase by up to 69%. With the values of version 3.8.2, the coding request above is 5.09 g CO₂e, which is 2.2 times the central value of this package and equal to its high value (5.08 g). This package does not use version 3.8.

## Changing a Factor

1. To use a newer version of the dataset, run `npm run ai-factors:update -- --record <Zenodo record ID>`. The command downloads the files, and it stops on a version that does not have the licence CC BY 4.0. To read files that you downloaded yourself, give `--from <folder>`. With `--from` and a record other than the pinned one, the command also needs `--dataset-version <x.y.z>` and `--license cc-by-4.0`, because it cannot read the licence of files that it did not download. The command rebuilds `factors/ai-model-classes.json` and `factors/grid-intensity.json`. Then copy the class values from `term_constants.csv` and `model_factors.csv`, and the token weights other than the cache-read weight from `token_basis_constants.csv`, into `factors/ai-energy.json`.
2. Raise `version` in `factors/ai-energy.json`.
3. Update this page and the hand calculations in `test/ai.test.mjs` and `test/report.test.mjs`.

To use your own values in one project, copy `factors/ai-energy.json`, change the copy, and set `factors` on the `ai-use` source to its path. A copy can give `"grid": { "kg_co2e_per_kwh": 0.25 }` in place of a grid ID. Give one or the other: a `grid` with both `id` and `kg_co2e_per_kwh` stops the report, with the message to remove `id`. The report also stops, with the name of the file and the field, when a class, a token weight or a factor is missing or is not a number, or when a `model_classes` entry has no `match` or `class`. A `model_classes` entry of the copy is tried after the dataset's patterns for models that are not text models ([Model Classes](#model-classes)). To place a model before those patterns, use `modelClasses` in the settings.

## Sources

- Llopis-Garcia, G. (2026). Accounting for purchased artificial intelligence inference in corporate greenhouse gas inventories: A token-based method. *Sustainable Production and Consumption*, 70, 320–347. [doi:10.1016/j.spc.2026.11.003](https://doi.org/10.1016/j.spc.2026.11.003). Accepted manuscript: [arXiv:2606.10660](https://arxiv.org/abs/2606.10660).
- Llopis-Garcia, G. (2026). AI Inference Emission and Resource Factors for Corporate GHG Inventories, dataset v3.2.0. Zenodo. [doi:10.5281/zenodo.24460344](https://doi.org/10.5281/zenodo.24460344). Licence: CC BY 4.0.
- Chung, J.-W., and others (2025). The ML.ENERGY Benchmark: Toward Automated Inference Energy Measurement and Optimization. [NeurIPS 2025, Datasets and Benchmarks Track](https://neurips.cc/virtual/2025/poster/121781). The dataset takes its energy measurements from the ML.ENERGY Leaderboard, version 3.
- Sreenivasa, M. H. (2026). What It Costs to Remember: The Energy of Cached Context in LLM Agents. Preprint. [arXiv:2612.20495](https://arxiv.org/abs/2612.20495). [Data](https://github.com/MEKHALA/cached-context-energy): CC BY 4.0.
- Cho, S., and others (2026). Long Live the Librarian! A Persistent Search Sub-Agent for Energy-Efficient Multi-Agent Software Engineering Systems. EMNLP 2026. [arXiv:2605.27787](https://arxiv.org/abs/2605.27787).
- Krupp, L., and others (2026). The Real Cost of Context: Predicting Compute Time and Energy Consumption in LLM Prefill and Decode Phases. Preprint. [arXiv:2610.39621](https://arxiv.org/abs/2610.39621).
- Manktelow, J. (2026). Measured Energy per Token for Six Open Language Models on NVIDIA H100, H200 and B200, version 1.1. InferenceCarbon Ltd. Preprint and data. [doi:10.5281/zenodo.24324178](https://doi.org/10.5281/zenodo.24324178). Data: CC BY-NC 4.0. Used as a check only.
- Wu, V., Han, J., Ruf, B., Grari, V., Detyniecki, M., and Ermon, S. (2026). Prefill, Decode, and Context: A Measured Energy Law for Agentic LLM Serving. NeurIPS 2026 Workshop on Resource-Aware Agentic AI. [OpenReview](https://openreview.net/forum?id=IvZ8KlwQfb). Used as a check only.
- Google. [Gemini API pricing](https://ai.google.dev/gemini-api/docs/pricing), read 13 December 2026.

[sources.md](sources.md) lists the sources of the whole package and the values taken from each.
