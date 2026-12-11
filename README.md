# pi-trim

**Less Pi in Pi.**

Strip Pi-specific identity and documentation from the system prompt while keeping the coding assistant, tool schemas, `<rules>`, and your instructions intact. The `aggressive` mode used by default also removes Pi's `<tools>` summary and its stock helper sentence.

**Works with Pi 1.9.0 out of the box.** No configuration is needed for a fresh install. The default `aggressive` mode cuts Pi 1.9.0's default system text from **459 to 124 tokens (73.0%)**. The conservative `default` mode cuts it to 199 tokens (56.6%).

[![CI](https://github.com/zhexusun10/pi-trim/actions/workflows/ci.yml/badge.svg)](https://github.com/zhexusun10/pi-trim/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/pi-trim)](https://www.npmjs.com/package/pi-trim)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Pi 1.9.0](https://img.shields.io/badge/Pi-1.9.0-blue.svg)](https://pi.dev)

[简体中文](docs/README.zh-CN.md) · [Measured results](benchmarks/README.md) · [Source](extensions/index.ts)

![Pi system text in aggressive mode: 459 to 124 tokens, measured with o200k_base](https://raw.githubusercontent.com/zhexusun10/pi-trim/main/assets/before-after.png)

## Install

Install the latest code directly from GitHub:

```bash
pi install git:github.com/zhexusun10/pi-trim
```

Or install the published npm version:

```bash
pi install npm:pi-trim
# Update an existing npm installation:
pi update npm:pi-trim
```

Restart Pi or run `/reload`. With no saved mode, `aggressive` is already active; run `/pi-trim status` to check.

## What changes?

What happens if Pi knows less about Pi?

Pi already keeps its default prompt small. In `default` mode, `pi-trim` removes three recognizable pieces of Pi's own boilerplate:

| Before | After |
| --- | --- |
| `You are an expert coding assistant operating inside pi, a coding agent harness.` | `You are an expert coding assistant.` |
| `You are a coding assistant running inside pi, a coding agent harness.` (introduced in Pi 1.5.0) | `You are a coding assistant.` |
| Pi's `<docs>` section: pointers to its README, SDK, extensions, themes, skills, and TUI documentation | Removed from the provider-bound system messages |
| The exact rule telling the model to inspect `PI_*` environment variables | Removed |

Tool descriptions and schemas, other rules, project instructions, skills, addenda, custom sections, and conversation messages remain intact. A user-defined docs section with different contents is preserved. This is a targeted transformation, not a filter for every occurrence of `pi` or `docs`.

With no saved preference or session-branch setting, pi-trim starts in `aggressive` mode. It also removes Pi's `<tools>` summary list (including `Additional tools may be available.`) and the stock `Help users inspect files, run commands, and modify code.` sentence from the Pi preamble. API tool definitions, `<rules>`, and custom `<tools>` sections are preserved. Run `/pi-trim mode default` to keep the summary and helper sentence.

You can still ask the model about Pi, but its automatic documentation pointers are gone. Provide the relevant paths or links yourself when doing Pi SDK or extension work.

## Trimmed system prompt

Here is the full Pi 1.9.0 system text after trimming in `aggressive` mode, with the default read/bash/edit/write tools and no project instructions, skills, or addenda. `/workspace` stands in for the actual working directory. API tool definitions are sent separately.

```text
You are a coding assistant.

<rules>
- Use bash for file operations like ls, rg, find
- Use read to examine files instead of cat or sed.
- Use edit for targeted changes. Batch changes to one file in a single call.
- Each edits[].oldText must exactly and uniquely match the original file. Keep matches short and non-overlapping; merge nearby changes without including large unchanged regions.
- Use write only for new files or complete rewrites.
- Be concise in your responses
- Show file paths clearly when working with files
</rules>

<cwd>
/workspace
</cwd>
```

## Inspect and configure

```text
/pi-trim
/pi-trim status
/pi-trim diff
/pi-trim mode
/pi-trim mode default|aggressive
```

`status` reports the active mode (`default` or `aggressive`), original and remaining character counts, a **chars / 4 token estimate**, and changed sections. `diff` shows the exact removed or replaced text. `/pi-trim mode` toggles between `default` and `aggressive` (or sets the named mode directly), saves the preference to `pi-trim.json` in your Pi agent directory so it persists across new sessions, and records it on the current session branch.

Before the first model request, the command previews the base prompt. Afterwards, it describes the system text in the most recent request, including system-message updates. Tool schemas are excluded. Other extensions running later can change that request again.

![Illustrated pi-trim command demo, based on the measured fixture](https://raw.githubusercontent.com/zhexusun10/pi-trim/main/assets/demo.gif)

The animation is an illustrated command demo, not a recording of a live model session.

## Measured prompt reduction

| Pi 1.9.0 default system text | Tokens |
| --- | ---: |
| Before | 459 |
| After (`default` mode) | 199 (-56.6%) |
| After (`aggressive` mode) | **124 (-73.0%)** |

Measured using `gpt-tokenizer` 4.0.0, `o200k_base`, with default read/bash/edit/write tool snippets and guidelines. Installation paths are normalized to `/opt/pi`, and the working directory to `/workspace`. No project instructions, skills, or addenda. Tool schemas and provider formatting are excluded.

These are tokenizer counts for the published fixture, not provider billing totals. Adding your project context reduces the percentage saved. Smaller prompts do not establish better task success, latency, or cost; see the [benchmark methodology and results](benchmarks/README.md).

```bash
npm ci --ignore-scripts
npm run benchmark
```

## Coding-task comparison

A historical single paired pass using Pi 1.0 over ten small JavaScript tasks with `openai-codex / gpt-6-sol`:

| Metric | Default Pi | pi-trim |
| --- | ---: | ---: |
| Task success | 10 / 10 | 10 / 10 |
| Total input tokens, including cached input | 63,903 | 50,699 (-20.7%) |
| Median first text delta (includes CLI startup) | 14.179 s | 13.673 s |
| Pi-reported model-price cost estimate | $0.090297 | $0.095274 (+5.5%) |

Aggregate tool-call counts were identical. This run does **not** establish better latency, quality, or cost: it is small, cache state was uncontrolled, and there were timing outliers. [Raw data, full metrics, and caveats](benchmarks/README.md#initial-coding-task-results).

## How it works

The extension hooks `context_with_system` before each model call. It clones recognized system messages, transforms only the relevant content or named sections, and returns the replacement messages. It preserves tool additions/removals and section-deletion markers in mid-session updates. Pi's stored transcript is not rewritten.

The extension itself makes **no network requests, telemetry, or model calls**, and never patches Pi installation files or rewrites Pi's transcript. System-prompt trimming runs purely in memory; only `/pi-trim mode` saves and reads its mode preference in `pi-trim.json` inside your Pi agent directory (`~/.pi/agent/pi-trim.json` or `$PI_CODING_AGENT_DIR/pi-trim.json`). Pi's own behavior and installation operations are separate.

The generated default prompts of **Pi 1.0.0, 1.4.0, 1.5.0, and 1.9.0** are tested with Node.js 22.19+. The manifest follows [Pi's host-provided peer dependency convention](https://pi.dev/docs/latest/packages); it does not bundle Pi. Earlier Pi versions without `context_with_system` are unsupported. Upstream prompt changes may require new matching rules; unknown content passes through.

## Update and remove

For npm installations:

```bash
pi update npm:pi-trim
pi remove npm:pi-trim
```

For GitHub installations:

```bash
pi update git:github.com/zhexusun10/pi-trim
pi remove git:github.com/zhexusun10/pi-trim
```

Restart Pi or run `/reload` after updating or removing.

Migrating from the old `strip-pi-docs.ts` script? See the [migration guide](docs/migration.md), especially if it previously patched your Pi installation.

## Development

```bash
npm ci --ignore-scripts
npm run check
npm test
npm run benchmark
pi -e .
```

No build step or runtime dependencies. Pi loads the TypeScript extension directly. Tests cover preservation of project context, tools, custom sections, text blocks, and mid-session updates. CI also checks real Pi-generated prompts and sends a request through the Pi CLI to a local faux provider, without network access or model credentials.

For real coding-task comparisons, see [benchmarks/README.md](benchmarks/README.md). Contributions and bug reports are welcome; include the Pi version and a minimal prompt example with private content removed.

## License

MIT. An independent community package, not an official Pi product.
