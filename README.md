<a id="english"></a>

<p align="center"><strong>English</strong> | <a href="README.zh-CN.md">简体中文</a></p>

<a id="open-etf-agent"></a>

# Fundlix

**A self-hosted personal finance workspace for comparing household decisions and tracing investment research back to its sources.**

If you paused saving for three months, would your cash cover living costs? **[Calculate your own cash buffer](https://fundlix.net/try/#household-trial)**. No installation, account or model key. Your numbers stay in the browser; this is a calculation, not a hosted Agent session.

[Inspect a fund comparison](https://fundlix.net/try/#fund-vs-benchmark) · [Self-host the Workspace](#try-workspace) · [Product guide](https://fundlix.net/) · [Developer docs](https://fundlix.net/developers/agent/) · [Latest release](https://github.com/hpoenixf/fundlix/releases/latest) · [Find a starter task](https://github.com/hpoenixf/fundlix/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22good%20first%20issue%22%20no%3Aassignee)

<a id="quickstart"></a>
## Quickstart

**When is a fund’s net asset value measured, and when is it disclosed?** With npm and [supported Node.js](packages/cli/README.md) (22.23.2–22.x, 24.12.0–24.x, or 26.15.1–26.x), run this in an empty directory. It reads an **offline, synthetic example, not a live quote**. The first download needs internet access; the example needs no account, model key or database.

```sh
npx --yes --ignore-scripts @fundlix/cli@2.3.2 data
```

The fund code (510300) is real, but the dates and value are fictional: CNY 1.2345 per share on February 29, 2028, disclosed on March 1. Compare `observedOn` with `disclosedOn` in the output. To reopen the same record without fetching it again, run `npx --yes --ignore-scripts @fundlix/cli@2.3.2 read RUN_ID` in the same directory, replacing `RUN_ID` with the ID it printed.

<details>
<summary>Developer examples: the T3 report, PDF readback, supported Node.js and source setup</summary>

In an empty directory with supported Node.js and npm, run this synthetic example. Only the first download needs npm access; the example needs no API key, model or database.

```sh
npx --yes --ignore-scripts @fundlix/cli@2.3.2 demo --case T3
```

Find the completed **T3** entry and open `report.md` in its `directory`. An excerpt from that report:

```text
Baseline A: 120 rows/export. Current B: 300 rows/export.
```

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="docs/assets/fundlix-report-preview.png" />
  <img src="docs/assets/fundlix-report-readback.gif" alt="Three steps: open a synthetic financial report, inspect the cited PDF page, and reopen the same report" width="900" />
</picture>

The image shows a different bundled example: [trace the Orion Workspace report back to its PDF](docs/assets/fundlix-report-readback.gif). It is not the terminal demo output.

Formerly Open ETF Agent. [Architecture and module map](#module-map) · [Documentation](#documentation)

The Node 22 and 24 lanes listed above are verified on Linux and are for offline CLI only. The demo needs no model key after installation. Use patched Node 26 for self-hosting, account setup, and other non-CLI paths; the [reproducible release build](scripts/deploy/build-open-release.sh) and optional [pinned web proxy profile](src/web/platform-profile.mts) are pinned to **26.15.1**.

Try the [standalone CLI](https://www.npmjs.com/package/@fundlix/cli) from an empty directory: `npm exec --yes --ignore-scripts --package=@fundlix/cli@latest -- fundlix demo`. The first install needs npm access; the demo then writes four synthetic reports under `runs/` without a model key or database. To reproduce the [verified 2.3.2 npm install](https://github.com/hpoenixf/fundlix/actions/runs/53091328434/job/164403693801), run `npm exec --yes --ignore-scripts --package=@fundlix/cli@2.3.2 -- fundlix demo` instead. The earlier [2.0.2 npm install evidence](https://github.com/hpoenixf/fundlix/actions/runs/50633535029/job/156237761089) remains available. The npm CLI and the server release have separate version numbers. See the [CLI guide](packages/cli/README.md) for other commands, or use the POSIX commands below to run from source.

```sh
# Clone main for current development; use a release tag for a fixed version
git clone https://github.com/hpoenixf/fundlix.git
cd fundlix
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm run agent -- --case document-compare
```

Run `npm run data` for an offline ETF example or [use your own data source](docs/fund-data.md).

The [synthetic report](docs/financial-report.en.md#run-the-offline-example) links back to the original sample PDF pages.

</details>

## The Fundlix ecosystem

| Tool | What it helps you do | Start here |
| --- | --- | --- |
| **Fundlix Agent / CLI** | Ask a research question, check the cited sources, and reopen the same report. | [CLI guide](packages/cli/README.md) |
| **Fundlix Data** | Read financial data with its date, source, and units. The standard Fundlix installation includes it, and you can use it on its own. | [Data guide](https://github.com/hpoenixf/fundlix-data/blob/main/README.md) |
| **Fundlix Eval** | Grade saved answers without asking the same question again. Use model or human review when a rule alone is not enough. | [Eval guide](https://github.com/hpoenixf/fundlix-eval/blob/main/README.md) |
| **Fundlix Suite** | Check that development tasks link to their acceptance evidence. It checks structure, not answer quality. | [Suite guide](https://github.com/hpoenixf/fundlix-suite/blob/main/README.md) |
| **Fundlix DevOps** | Reuse deployment and acceptance-receipt workflows across projects; try rolling back to the exact previous artifact in the local demo. | [DevOps guide](https://github.com/hpoenixf/fundlix-devops) |

<a id="try-workspace"></a>
Optional BYOK: [local pipe and OpenBao example](docs/research-project.md#optional-byok-through-a-local-pipe).

## Try the research workspace

From the checkout, run `docker compose up --build --wait` and open the [local workspace](http://127.0.0.1:19876). Requires Docker Engine 28+ and Compose v2 with `--wait`. Its own PostgreSQL has no published database port. The sample uses no live model, email or real account data; it is not a shared hosted demo.

Without Docker, [prepare PostgreSQL](docs/local-gui.md#start), then run `npm run workspace`. To research your own material, [configure an authorized model and tools](docs/local-gui-live.md); don't add `--live` to the offline example.

[Try seven more mechanism examples →](docs/module-guide.md#try-seven-more-kinds-of-example)

<a id="reading"></a>
## Start with a question, not a version number

<!-- Recent reading source: hpoenixf/fundlix-article@403512e162447baf9c05012dcfe02630da830d51 README.en.md; Chinese-source Git history order, translated editions are not separate entries. -->
[Scheduled Research Beyond a Conversation](https://github.com/hpoenixf/fundlix-article/blob/403512e162447baf9c05012dcfe02630da830d51/en/articles/agent-autonomous-scheduled-research.md) · [The agent’s answer disappeared. Don’t rerun it yet.](https://github.com/hpoenixf/fundlix-article/blob/403512e162447baf9c05012dcfe02630da830d51/en/articles/open-etf-agent-missing-answer-replay-workshop.md) · [From two financial filings to a chart someone can recompute](https://github.com/hpoenixf/fundlix-article/blob/403512e162447baf9c05012dcfe02630da830d51/en/articles/open-etf-agent-recompute-financial-chart-workshop.md)

<!-- module-map:start -->
<a id="module-map"></a>
## What is here, and how far does it go?

**Reviewed version: v2.4.1** · [Modules, source & evidence](docs/module-status.md) · [Interactive map](https://hpoenixf.com/fundlix-article/en/fundlix#module-map) · [Full matrix](docs/assets/module-map.svg) · [Six-layer article](https://github.com/hpoenixf/fundlix-article/blob/249f0b866f9446f33b57f186fbc6d35b5d82c119/articles/open-etf-agent-v010-system-design.md) · [Version evidence](docs/verification/README.md)

These six layers map the public implementation, not a completion percentage.
<!-- module-map:end -->

<a id="versions"></a>
<a id="latest-three-modules"></a>
## Releases and development status

**Three recent GitHub releases**

- **[v2.4.1](https://github.com/hpoenixf/fundlix/releases/tag/v2.4.1) · Compare two retirement savings targets, check your cash floor and save a confirmed snapshot.** [Scope and verification](docs/handoffs/v2.4.1-release-preflight.md)
- **[v2.4.0](https://github.com/hpoenixf/fundlix/releases/tag/v2.4.0) · Calculate statement due dates, compare purchasing power and track drawdowns. Look up memory imports by batch.** [Scope and verification](docs/handoffs/v2.4.0-release-preflight.md)
- **[v2.3.2](https://github.com/hpoenixf/fundlix/releases/tag/v2.3.2) · Compare household costs and available cash, inspect research recovery and review report changes.** [Scope and verification](docs/handoffs/v2.3.2-release-preflight.md)

GitHub releases cover the open-source project; hosted environments roll out separately.

[Latest official release](https://github.com/hpoenixf/fundlix/releases/latest) · [All releases](https://github.com/hpoenixf/fundlix/releases) · [Verification records](docs/verification/README.md) · [Version lineage](versions.json) · [Fixed versions and commands](docs/module-guide.md#versions)

[Earlier releases and full original README (fixed commit)](https://github.com/hpoenixf/fundlix/blob/13801118fb18ee856aadeb7d6e488574910f200f/README.md#versions)

<a id="architecture"></a>
## Architecture: follow one execution path

Request → authority and context → execution → original evidence → save → reopen or deliver. [Execution path and exercises](docs/module-guide.md).

<a id="scope"></a>
## Scope and safety

No trade execution. Verify findings against original sources. Trusted plugins run local JavaScript without a sandbox; the PDF reader is not OCR or a hostile-file sandbox. Unknown dispatched requests are not automatically retried; stopping a host does not cancel a user task. [Before upgrading](docs/upgrade-guide.md), resolve or isolate incompatible active runs.

<a id="live-evidence"></a>
[Verification records](docs/verification/README.md) specify what each build tested. Completion does not establish financial accuracy or production readiness.

<a id="live-entry"></a>
Choose the [offline demo or real Research CLI](docs/research-cli-start.md). Real questions use your authorized provider and never fall back to a fixture.

<a id="documentation"></a>
## Go deeper

- [Full module commands and version history](docs/module-guide.md)
- [Verification evidence index](docs/verification/README.md)
- [Article-to-code mapping](docs/articles-and-code.md)

<a id="roadmap"></a>
[Roadmap](docs/plan/v1-to-v2.md) for planned work; use [releases and module snapshots](#versions) to confirm what has shipped.

## Author

**By hpoenixf: 10 years of software development experience, including 5 years building financial business systems.** Agent engineering, runnable examples and verification evidence. [Personal blog](https://hpoenixf.com/) · [Engineering articles](https://hpoenixf.com/fundlix-article/en/)

## License

Original code and accompanying original documentation are [MIT](LICENSE), Copyright © 2026 Huang Pengfei. Third-party dependencies, the accompanying Evidence Kit and NOTICE retain their own licenses and attribution. This license does not cover external private source, manuscripts or other outside content. `private: true` prevents accidental npm publication; it does not restrict MIT rights.

### Feedback and contributions

1. **Starter issue:** open the [unassigned candidates](https://github.com/hpoenixf/fundlix/issues?q=is%3Aissue%20is%3Aopen%20label%3A%22good%20first%20issue%22%20no%3Aassignee), read the claiming rules, comments and linked PRs, then post `claim` on its own if eligible. Start after assignment; hold one active claim at a time.
2. **Other work:** open a PR directly; no claim is required. Use the GitHub issue number (`#123` = `FLX-123`). Use `Refs #123` for a partial change and `Closes #123` only when the default-branch merge completes the issue.
3. **For review:** include the verification command, its result, and what you did not test. AI-assisted contributions are welcome under the same review standards.

[Contributor quick reference](docs/contributor-checklist.md#checklist-en) · [Repository layout and checks](CONTRIBUTING.md).

[Maintenance checks](docs/verification/README.md#repository-maintenance).

Open an [issue](https://github.com/hpoenixf/fundlix/issues) with the **stage/commit, Node version, minimal reproduction, expected behavior and actual result**. Do not include keys, private material, databases, real holdings or unsanitized logs.

<details>
<summary>Older section bookmarks (expand)</summary>

## Moved section links

Existing bookmarks continue to resolve; each link opens its corresponding guide section.

<a id="what-you-can-inspect"></a>
[What you can inspect](docs/module-guide.md#what-you-can-inspect)

<a id="v013--one-durable-ordinary-reply"></a>
[v0.13 · One durable ordinary reply](docs/module-guide.md#v013--one-durable-ordinary-reply)

<a id="v012--fixed-task-time"></a>
[v0.12 · Fixed task time](docs/module-guide.md#v012--fixed-task-time)

<a id="v011-one-local-pdf-one-physical-page-original-bytes-retained"></a>
[v0.11: one local PDF, one physical page, original bytes retained](docs/module-guide.md#v011-one-local-pdf-one-physical-page-original-bytes-retained)

<a id="v010-one-source-selection-one-result-one-report-and-csv"></a>
[v0.10: one source selection, one result, one report and CSV](docs/module-guide.md#v010-one-source-selection-one-result-one-report-and-csv)

<a id="v09-another-process-continues-the-original-run"></a>
[v0.9: another process continues the original Run](docs/module-guide.md#v09-another-process-continues-the-original-run)

<a id="v06-read-download-and-verify-over-real-http"></a>
[v0.6: read, download and verify over real HTTP](docs/module-guide.md#v06-read-download-and-verify-over-real-http)

<a id="v07-trusted-contributions-and-same-run-continuation"></a>
[v0.7: trusted contributions and same-Run continuation](docs/module-guide.md#v07-trusted-contributions-and-same-run-continuation)

<a id="v08-commit-and-read-back-one-answer-block"></a>
[v0.8: commit and read back one answer block](docs/module-guide.md#v08-commit-and-read-back-one-answer-block)

<a id="version-history-ten-fixed-snapshots"></a>
[Complete version history](docs/module-guide.md#versions)

<a id="architecture-keep-responsibilities-visible"></a>
[Architecture: keep responsibilities visible](docs/module-guide.md#architecture-keep-responsibilities-visible)

<a id="evidence-and-its-limits"></a>
[Evidence and its limits](docs/module-guide.md#evidence-and-its-limits)

<a id="real-calls-16-http-requests-not-16-capability-certifications"></a>
[Real calls: 16 HTTP requests, not 16 capability certifications](docs/module-guide.md#real-calls-16-http-requests-not-16-capability-certifications)

<a id="restricted-live-runner-separate-from-the-demo-cli"></a>
[Restricted live runner: separate from the demo CLI](docs/module-guide.md#restricted-live-runner-separate-from-the-demo-cli)

<a id="articles-and-code"></a>
[Articles and code](docs/module-guide.md#articles-and-code)

<a id="roadmap-planned-is-not-shipped"></a>
[Roadmap: planned is not shipped](docs/module-guide.md#roadmap-planned-is-not-shipped)

[Historical English overview](docs/module-guide.md#english)

</details>
