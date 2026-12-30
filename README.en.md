# meiseki

**An Agent Skill that strips high-reading-load syntax out of AI-written Japanese documents and rewrites them into prose you can understand in a single pass.**

<p align="center"><a href="./assets/meiseki-promo.en.mp4"><img src="./assets/meiseki-promo-poster.en.png" alt="meiseki promo video (55 s)" width="720"></a></p>



https://github.com/user-attachments/assets/5463300a-a4b8-483b-a2e2-5756c7f43aef



`meiseki`（明晰）= "lucid; clear and understandable." The one and only goal is **clarity — a reader with no prior context can read the text once and understand it correctly.**
It never adds voice, stance, or personality to the text. It runs in the **opposite direction** from `stop-ai-slop-jp`-style tools, which inject subjectivity by rewriting generic statements into first-person opinions — meiseki adds no voice and aims for neutral clarity.

> For the background and motivation, see the author's article (Japanese):
> [AIの日本語を「自然」ではなく「明晰」にする ― meiseki という明晰化プラグインを作った話](https://zenn.dev/bamboo_nova/articles/c782c9de31e24b) (Zenn).

日本語版 README は [README.md](./README.md) を参照してください。

## Table of contents

- [At a glance](#at-a-glance)
- [Bundled skills](#bundled-skills)
- [Requirements](#requirements)
- [Installation](#installation)
- [Setup](#setup)
- [Proofreading skill meiseki:tensaku](#proofreading-skill-meisekitensaku)
- [Clarity skill meiseki:meiseki](#clarity-skill-meisekimeiseki)
- [Plain Japanese skill meiseki:yorisoi](#plain-japanese-skill-meisekiyorisoi)
- [Reading-comprehension check skill meiseki:rikai](#reading-comprehension-check-skill-meisekirikai)
- [PDF conversion skill meiseki:jp-pdf](#pdf-conversion-skill-meisekijp-pdf)
- [Auto-apply hook (when used as a plugin)](#autoapply-hook-when-used-as-a-plugin)
- [Directory layout](#directory-layout)
- [References](#references)
- [Disclaimer](#disclaimer)
- [Acknowledgments](#acknowledgments)
- [License](#license)

## At a glance

<p align="center"><img src="./assets/meiseki-overview.en.png" alt="meiseki at a glance. A document goes through tensaku (correct), meiseki (clarify), and meaning-check (verify)" width="900"></p>

## Bundled skills

| Skill | What it does |
|---|---|
| 🖊️ **tensaku** | Flags errors, logic gaps, ambiguity, and inconsistent terms by severity. Fills gaps the document itself can settle, citing the source, and asks the writer only about points that depend on their intent |
| 📝 **meiseki** | Strips high-reading-load syntax out of AI-written Japanese and rewrites it into prose you understand in one pass, without changing voice or meaning |
| ⚖️ **meaning-check** | Verifies that a rewrite kept the meaning. Always runs a deterministic check of numbers and identifiers; with a Jev key, also judges each paragraph |
| 🤝 **yorisoi** | Rewrites text into Plain Japanese following the Immigration Services Agency guideline, with machine-checked vocabulary levels and a document-level N estimate |
| ✅ **rikai** | Builds comprehension quizzes from a document; wrong answers return later from a different angle, and explanations accumulate in a picture notebook (HTML) and a textbook (PDF) |
| 📄 **jp-pdf** | Converts Japanese Markdown into styled offline PDFs |

Ask "proofread this" (「添削して」) or "tighten this up" (「厳密に整えて」) and it runs tensaku → meiseki → meaning-check. "Make it readable" (「読みやすくして」) runs meiseki → meaning-check. The hook asks for tensaku → meiseki → meaning-check on newly created `.md` files, and for meiseki → meaning-check when an existing `.md` is rewritten. Change the stage list with `hook.pipeline` in `.meiseki.json` ([`examples/config/`](examples/config/)).

## Requirements

- Node.js installed
- For `rikai`: Python 3.8 or later (to serve the form). To also build the textbook PDF, xelatex (optional; see the `rikai` section for installation)

## Installation

### As an Agent Skill

Run the following in an environment with Node.js installed.

```
npx skills add https://github.com/bamboo-nova/meiseki --skill meiseki
```

### As a Claude Code plugin (optional)

`claude plugin install` takes **a plugin name registered in a marketplace** (not a path).
So `claude plugin install ./meiseki` and `claude plugin install .` fail. The correct way is to
first register the bundled `.claude-plugin/marketplace.json` as a marketplace, then install by name.

```bash
# 1. Register this plugin's marketplace (.claude-plugin/marketplace.json)
claude plugin marketplace add ./meiseki

# 2. Install as "plugin-name@marketplace-name"
claude plugin install meiseki@bamboo-nova-ja-tools
```

If you just want to load it temporarily during development without installing:

```bash
claude --plugin-dir ./meiseki
```

> You can validate the manifest with `claude plugin validate ./meiseki`.

### As a Codex CLI plugin

Codex CLI (verified on the 0.149 series) supports the Agent Skills standard and a plugin mechanism, and can load meiseki as is.

```bash
# 1. Register this repository as a marketplace (Codex can read the Claude marketplace.json too)
codex plugin marketplace add ./meiseki

# 2. Install (the version is resolved from .codex-plugin/plugin.json)
codex plugin add meiseki@bamboo-nova-ja-tools
```

The meiseki skill (`meiseki:meiseki`) is now available from Codex.
The auto-apply hook (`hooks/codex-hooks.json`) is bundled as well, but Codex hooks
**require an explicit one-time trust grant for security reasons**. Run `/hooks` in an
interactive Codex session and trust the meiseki hook to enable it.

- Alternative without the plugin: copy `.agents/skills/meiseki/` into
  `~/.agents/skills/` to use the skill in every project. For the hook, write the
  absolute path to `scripts/core/codex-hook.sh` into the project's `.codex/hooks.json`
  and the same check will run.
- If the Codex sandbox blocks network access, `npx` inside the hook cannot fetch
  packages and the check passes through silently (fail-open). Running
  `npm run lint -- <any md>` once beforehand warms the cache and makes it reliable.

### Updating an existing installation

When updating from an older version, uninstall once and reinstall.

```bash
claude plugin uninstall meiseki
claude plugin marketplace update bamboo-nova-ja-tools
claude plugin install meiseki@bamboo-nova-ja-tools
```

Restart the session after updating to activate the new hook.

## Setup

Everything here is optional. Every skill works without any setup.

### Jev API key

With a key for Jev (TypeSafe's decision-only model), the following judgments get faster and more reliable.

| Skill | What Jev judges | Default sending policy |
|---|---|---|
| meiseki | Contextual judgments before the rewrite (substance of stock phrases, repeated paragraphs, double negatives) | Send without asking (`allow`) |
| meaning-check | Whether each paragraph kept its meaning through the rewrite | Send without asking (`allow`) |
| yorisoi | Difficulty of the whole document (N1–N5) | Ask every time (`ask`). Used only when explicitly requested or when `yorisoi.jevLevel` is `true` |

rikai does not use Jev. The `jev.rikai` setting is used only by a development benchmark that measures rikai's question quality.

Without a key, the same judgments are made by the LLM and the deterministic check. What gets sent and how to stop it are covered in [Jev fast-decision layer](#jev-fast-decision-layer).

There are four ways to set the key. No special tooling is required.

1. **Key file (standard):** run `npm run jev:setup` and paste the key. It is saved to `~/.config/meiseki/jev.key` with mode 0600, and your input is not echoed
2. **Claude Code settings:** add `"TYPESAFE_API_KEY": "..."` to `"env"` in `~/.claude/settings.json`. It is passed to the skill's environment automatically, the same way MCP server keys are
3. **Environment variable:** set `TYPESAFE_API_KEY` in your shell. It takes precedence over the other methods, which suits CI
4. **Key command:** for password managers such as 1Password. Add `export TYPESAFE_JEV_KEY_CMD='op read "op://Private/TypeSafe Jev/credential"'` to your shell config. Only the command is stored; the key itself is never written to any file

- In a Claude Code session, ask "I want to set up the Jev key" and the skill shows the command to run. You run it with the `!` prefix in the terminal, so the key never appears on screen or in the conversation log
- If you installed from the marketplace, you can set the key without cloning the repository:

  ```bash
  MEISEKI_DIR=$(ls -d ~/.claude/plugins/cache/bamboo-nova-ja-tools/meiseki/* | sort -V | tail -1)
  node "$MEISEKI_DIR/scripts/core/jev-judge.js" --setup
  ```

- The key lives in `~/.config/meiseki/`, separate from where the plugin is installed. It keeps working after plugin updates
- Verify with `npm run jev:check`. Without a key, Jev is not used and everything runs without it

<details>
<summary>Notes (1Password secret references, key cache, plain-text methods)</summary>

- With 1Password, you can paste a secret reference (`op://Vault/Item/credential`) instead of the key when setting up the key file (method 1). Only the fetch command is stored (`~/.config/meiseki/jev.cmd`), and the key is fetched from 1Password on each run
- Keys fetched through a secret reference in the key file or through the key command (method 4) are cached for one day in the OS secure store: the Keychain on macOS, libsecret on Linux, DPAPI on Windows. As a result, 1Password asks for approval at most once a day
- Change the cache period with `TYPESAFE_JEV_KEY_TTL` (seconds, up to `86400`); `0` disables caching. After it expires, the key is fetched again on next use. To clear it now, run `node scripts/core/jev-judge.js --clear-cache`. Where no supported store exists, the key is fetched every time without caching
- A sandbox or OS protection can keep an agent from reaching the secret manager. Then the key cannot be refetched after the cache expires, so meiseki shows the command that refetches it. Run that `node "<meiseki path>/scripts/core/jev-judge.js" --check` once in another terminal or agent that can use the secret manager; the key goes into the cache and works from the original environment too
- Methods that paste the key directly (a key pasted into the key file, Claude Code settings, or an environment variable) leave it in plain text in a user-level file, protected by file permissions. To keep the key off disk, use a secret reference or the key command

</details>

### Config file

Settings such as sending to Jev and the hook's stages and thresholds are written in JSON. There are two places for them.

| Location | Scope | Best for |
|---|---|---|
| `~/.config/meiseki/config.json` | Every project | Your own defaults, so you do not need a file in each working folder |
| The project's `.meiseki.json` | That folder and below | Per-project overrides |

Each item is looked up in this order: environment variables, the nearest `.meiseki.json` (searching up through parent folders), `~/.config/meiseki/config.json`, then the default. So the user-wide config applies even when a project has no `.meiseki.json`.

Below is every item at its default value. Keep only the items you want to change.

```json
{
  "jev": {
    "meiseki": "allow",
    "yorisoi": "ask",
    "meaning": "allow",
    "rikai": "ask"
  },
  "jevOptions": {
    "parallel": 8,
    "timeoutMs": null
  },
  "hook": {
    "enabled": true,
    "pipeline": ["tensaku", "meiseki", "meaning-check"],
    "totalMax": 3,
    "primaryMax": 0,
    "primaryRule": "no-double-negative-ja",
    "mask": true
  },
  "yorisoi": {
    "jevLevel": false
  }
}
```

| Item | Meaning | Default |
|---|---|---|
| `jev.meiseki` | Whether meiseki's contextual judgments may be sent to Jev | `allow` |
| `jev.meaning` | Whether meaning-check's meaning judgment may be sent | `allow` |
| `jev.yorisoi` | Whether yorisoi's difficulty judgment may be sent | `ask` |
| `jev.rikai` | Whether rikai's development benchmark may send | `ask` |
| `jevOptions.parallel` | Concurrent requests for the meaning judgment (1–8) | `8` |
| `jevOptions.timeoutMs` | Timeout per request in milliseconds. `null` means 10 s for contextual judgments and 30 s for the meaning judgment | `null` |
| `hook.enabled` | Whether the on-write check runs | `true` |
| `hook.pipeline` | Stages the hook runs. New `.md` files get this list; edited `.md` files get it without tensaku. `[]` runs none | `["tensaku", "meiseki", "meaning-check"]` |
| `hook.totalMax` | Ask for the skill when findings reach this count | `3` |
| `hook.primaryMax` | How many findings of the primary rule are allowed | `0` |
| `hook.primaryRule` | The primary rule (suffix match on the rule name) | `no-double-negative-ja` |
| `hook.mask` | Whether code, quotes, references, and the like are excluded from the check | `true` |
| `yorisoi.jevLevel` | Whether yorisoi's difficulty judgment uses Jev. Not used when `jev.yorisoi` is `deny` | `false` |

`jev` takes three values. `allow` sends without asking. `ask` makes the skill ask each time and sends only with your consent; where it cannot ask (CI, for example), nothing is sent. `deny` never sends. To stop everything, write `{ "jev": "deny" }`.

- See the effective settings and where each comes from with `node <path to meiseki>/scripts/core/meiseki-config.js --show`
- The Jev endpoint and model, and the textlint configuration, can be changed only in the user-wide config or environment variables, so that a `.meiseki.json` in someone else's repository cannot swap them. The list is in [`examples/config/`](examples/config/)
- Keys and key commands cannot go in any config file
- Files that are not valid JSON (trailing commas, comments) and out-of-range values are ignored without an error

## Proofreading skill `meiseki:tensaku`

Brings regulations, specifications, design docs, procedures, and reports closer to "correct, and readable in only one way". meiseki handles readability only and never changes meaning. tensaku fixes errors and ambiguity in the content, so it may change meaning.

### What it fixes

| Aspect | Examples |
|---|---|
| Accuracy | Conflicting numbers or dates, factual errors |
| Logic and structure | Missing grounds, leaps to a conclusion, weak reasons for a rejected option |
| Ambiguity | Deadlines with no start date, omitted subjects, demonstratives with no clear referent |
| Consistency of terms | One thing called by several names, inconsistent notation |
| Overclaiming | "Always", "completely", and other claims stronger than the evidence |

Each finding is ranked major, moderate, or minor, with a reason and a suggested fix. The strength of a finding matches the strength of its evidence; it never calls something an error when it is not.

### Decide from context, ask only what the context can't settle

1. It first looks for clues across the whole document. If a definition, a neighboring step, or a table settles the answer, it fixes the text without asking and cites the source (such as "Article 2") in the change list
2. Only points with no clue in the document, where the answer depends on the writer's intent, become questions with options, asked together once. It never guesses
3. When nobody can answer (for example, when the hook runs it automatically), it applies only intent-independent fixes and fixes grounded in the context, and keeps the questions for later

### Output

- Writes the draft with approved changes (R1) back into the document
- Writes the change list with sources, and the questions, to `<document>.tensaku.md` next to it. The hook ignores this file
- meiseki then makes R1 readable, and meaning-check compares the result with R1 to catch any drift in meaning. Changes tensaku made on purpose are not undone

### Usage

Ask "proofread this" (「添削して」), "tighten this up" (「厳密に整えて」), or "copyedit this" (「校閲して」) and it runs tensaku → meiseki → meaning-check. Ask "just show the issues" (「指摘だけ見せて」) and only tensaku runs, without rewriting the document.

Examples are in [`examples/tensaku/`](examples/tensaku/). `npm run check:tensaku -- <md>` lists candidates such as overlong sentences, sentences with many commas, and deadlines with no start date, with line numbers. The LLM decides which candidates to fix.

## Clarity skill `meiseki:meiseki`

The core skill the plugin is named after. It strips high-reading-load syntax out of AI-written Japanese and rewrites it into prose you can understand in a single pass.

### What it fixes

It targets **syntax** that is hard to parse even for native Japanese readers (the cause of hard-to-read text is syntax, not difficult vocabulary).

- Double negatives (litotes) / nested negation and conditionals
- Long pre-nominal modifiers / long subject–predicate distance / overloaded single sentences
- Chains of the particle「の」/ excessive nominalization and Sino-Japanese compounds
- Redundant or empty expressions (e.g.「することができます」)
- Excessive formatting such as overused bold-plus-colon bullet lists
- Three or more coordinate items buried in one sentence (unfolded into a bullet list)
- LLM boilerplate phrases (「重要なのは〜」,「掘り下げる」,「多角的」,「〜に他ならない」, etc. — machine-detected with the bundled prh dictionary)
- AI-flavored formatting and hype words (emoji bullet lists, bold-plus-colon list boilerplate,「革命的」("revolutionary"),「ゲームチェンジャー」("game changer"), etc. — machine-detected with `textlint-rule-preset-ai-writing`)
- Paragraph-level redundancy (repeated restatements of the same claim, re-summarizing right after a description, parallel facts scattered across paragraphs)

**In scope**: technical articles, READMEs, design documents, internal documentation, explanatory blog prose.
**Out of scope**: code itself, short social-media posts, creative writing such as fiction and poetry, and precision-critical legal / medical / academic texts.

### Architecture (three layers; the Jev layer is optional)

```mermaid
flowchart TD
    IN([Input: Japanese document]) --> T
    T["(1) textlint<br/>deterministic layer (npx)"]
    T -->|Mechanically decidable findings| LLM
    T -->|"Needs contextual judgment (G/H/A)"| JEV
    JEV["(2) Jev<br/>fast-decision layer (optional)"]
    JEV -->|Confident answers settle here| LLM
    JEV -.->|Uncertain / no key / failure| LLM
    LLM["(3) LLM<br/>rewrite layer (A–H)"]
    LLM --> MC["(4) Meaning check<br/>count markers before/after (deterministic)"]
    MC -->|no risk| V["Re-run textlint<br/>verify before→after"]
    MC -.->|"risk: fix once<br/>else restore original"| V
    V --> OUT([Output: clarified body only])
```

Layer roles: (1) detects double negatives, sentence length, redundancy, and LLM boilerplate with line/column info and produces RLS (before). (2) bundles the findings that need contextual judgment (G boilerplate substance / H paragraph repetition / A litotes) into one request and answers them instantly as yes/no probabilities. (3) handles the remaining judgments plus the rewrite itself. (4) counts markers such as numbers, negations, conditions, and certainty before and after the rewrite, and finds paragraphs whose meaning may have changed (see [Meaning check](#meaning-check-since-v0110) below).

- **Detection and scoring belong to textlint (deterministic layer)**; **rewriting belongs to the LLM layer** — unchanged since the first release.
- The Jev layer takes over **only the contextual judgments** the LLM used to spend time on.
  Without a key, layer (2) is skipped entirely and the plugin behaves exactly like the original two layers.
  For measured speed (roughly 70x) and adoption criteria, see [Jev fast-decision layer](#jev-fast-decision-layer) below.
- No MCP server. textlint runs via `npx`; Jev is called through the bundled `scripts/core/jev-judge.js`.
- Full plugin structure maps (component inventory and execution flow) live in `docs/diagrams/`.

### Usage

Just hand the target Japanese text to the skill. Example triggers (in Japanese):

- 「この README を読みやすく直して」("Make this README easier to read")
- 「この説明文、AIっぽいので明晰化して」("This description sounds AI-written — clarify it")
- 「冗長な日本語を削って一読で分かるようにして」("Trim the redundant Japanese so it's clear in one pass")

By default only the **rewritten body text** is returned. Say「どこを直したか教えて」("tell me what you changed") to get the list of changes as well.
Say「スコアも出して」("show the score too") to include the reading-load score (before→after).

### Markdown-syntax and mojibake checks

Markdown documents also get a syntax check via markdownlint (run via `npx`).
Both the before and after versions are linted, so the rewrite is mechanically guaranteed not to
break Markdown syntax (list markers, blank lines, headings, etc.) — a regression guard.
Pre-existing violations are not fixed; they are only reported at the end. If `npx` is unavailable,
the check is skipped (fail-open, same as textlint). The rule set lives in
`references/markdownlint.config.jsonc`.
Manual run: `npm run lint:md -- <md>`.

Mojibake is also detected (category I: NFD-decomposed kana, control characters,
zero-width spaces, garbled half-width katakana, U+FFFD). These are reported instead of rewritten, and the user decides how
to handle them — control characters can be intentional, and U+FFFD marks a character whose
original is lost, so guessing a replacement would fabricate meaning.

### Meaning check

A bundled script mechanically compares the text before and after the rewrite to confirm that nothing that must stay the same has changed. Having the rewriting LLM re-read its own output gives no way to notice what it missed. The most serious failure is flipping the logic when folding a double negative (`「影響がないとは言えません」` "it cannot be said there is no impact" → `「影響しません」` "there is no impact").

Findings come in two levels, depending on whether a correct paraphrase can change them.

| Compared | Flagged when | Level |
|---|---|---|
| Protected regions (code, quotes, math, URLs) | even one character changes | risk |
| Numbers (value and unit), identifiers (API and function names), terms in 「」 | they disappear from the whole document, or ones absent from the original appear | risk |
| Number of negations | the change within a paragraph is odd (folding a double negative correctly removes them in pairs, so an even decrease is treated as a fold) | needs check |
| Condition / exception / limitation markers (`場合`, `ただし`, `のみ`, …) | they decrease within a paragraph | needs check |
| Certainty / obligation / universal / partial markers (`ことがある`, `べき`, `常に`, `一部`, …) | they decrease within a paragraph (e.g. a hedge `ことがある` turned into an assertion `する`) | needs check |
| Number qualifiers (`最大`, `約`, `以上`, …) | the same value gets a different kind of qualifier (`最大 5 回` and `5 回まで` count as the same) | needs check |

Facts (numbers, identifiers, code) cannot be paraphrased, so any change is a risk. Negation, condition, and certainty markers also shift under correct paraphrases (`場合には` → `〜と`, `保証するものではありません` → `保証しません`), so they only need a check.

- Markers are counted by class, so paraphrases and inflections collapse together: `ことがある`, `こともある`, and `場合がある` each count as one "possibility" marker
- Paragraphs are aligned by character overlap. meiseki splits and merges sentences and deletes paragraphs, so comparison is per paragraph, not per sentence
- For a paragraph flagged as a risk, the LLM makes one fix and the check runs again. If the risk remains, the script restores that paragraph to the original. This enforces the guardrail "leave text in its original form when it cannot be fixed without changing its meaning"
- For a paragraph that needs a check, the LLM compares it with the original and confirms that what the marker expressed is still there. If not, it fixes the paragraph. These are never restored automatically
- On 50 correct rewrites of fictional explanatory text, only 1 pair was flagged as a risk (a legitimate flag: the rewrite wrote a number computed from the original). On 50 meaning-changing rewrites, 48 were flagged as a risk or as needing a check. The data is in `experiments/fidelity-benchmark/`
- The script only reports marker changes; it does not decide whether meaning was preserved. No findings does not mean a pass, so the LLM's own checks still follow
- Run time grows roughly linearly with length: about 0.1 s for 25,000 characters and about 0.9 s for 250,000 characters (measured on an Apple M1). At every size it stays under 5% of one textlint run, so the overall rewrite speed barely changes. The method and raw data are in `experiments/meaning-benchmark/` (re-measure with `npm run bench:meaning`)
- No dependencies and no network, so it behaves the same on every host. Where `node` is unavailable, the mechanical check is skipped and only the LLM checks run (fail-open, like textlint)

To run it by hand (exit codes: 0 = no findings, 1 = a risk or a needs-check finding, 2 = cannot judge, 3 = out of scope, i.e. no Japanese):

```bash
npm run check:meaning -- --before before.md --after after.md          # show findings
npm run check:meaning -- --before before.md --after after.md --json   # JSON output
npm run check:meaning -- --before before.md --after after.md --revert-risky --out final.md   # restore flagged paragraphs
npm run test:meaning   # tests: 10 meaning-preserving pairs, 7 kinds of meaning changes, and more (examples in examples/meaning/)
```

### Meaning judgment with Jev (optional)

When Jev is available, the skill gives Jev the original and rewritten text of every changed paragraph side by side and asks whether the meaning was preserved. The deterministic check only counts markers, so correct paraphrases also need a check, and adding more counting rules cannot keep up with every paraphrase. So the meaning judgment itself goes to Jev.

| Aspect | Question type | Example answers |
|---|---|---|
| Certainty | Choice | same / stronger (possibility → assertion) / weaker |
| Scope | Choice | same / wider / narrower |
| Conditions and exceptions | Choice | kept / dropped / changed / added |
| Negation direction | Choice | same / flipped |
| Missing information | Noul | is a fact from the original missing from the rewrite? |
| Overall | Score | 4 levels from same meaning to opposite meaning |

- If any aspect is judged changed, the paragraph is flagged (no averaging). A flagged paragraph gets one fix and is restored to the original if it is still flagged
- Numbers, identifiers, and code are still judged by the deterministic check. Without Jev, the LLM compares the needs-check findings
- Accuracy: thresholds were chosen using only 100 fictional pairs (tuning set). They were then measured once on a separate 100 pairs that had been written and frozen in advance (held-out set): 96% (48/50) of meaning-changing rewrites detected, 2% (1/50) of correct rewrites flagged. Strengthened certainty is the most common miss, so the LLM still compares certainty findings itself even when Jev is used. Procedure, data, and raw results are in `experiments/fidelity-benchmark/`
- Sending: every changed paragraph is sent, which can be most of the document. The scope is `meaning`, default `allow` (sent without asking), because TypeSafe can apply ZDR (no retention of sent text) to any organization on request. Set it to `ask` in `.meiseki.json` to confirm first, or `deny` to never send
- Speed: each Jev request takes 2–5 s regardless of text size. Up to 8 changed-paragraph groups go into one request, and multiple requests are sent up to 8 at a time from the same process. It never stops to ask because of length. Running textlint, markdownlint, and Jev together, Step 6 took 2.9 s for 300 characters and 7.2 s for 96,000 characters (Jev adds 2 s or less). Per-step measurements are in `experiments/pipeline-benchmark/`

```bash
npm run check:meaning-jev -- --before before.md --after after.md          # show the judgment
npm run check:meaning-jev -- --before before.md --after after.md --revert --out final.md   # restore flagged paragraphs
npm run bench:meaning-jev -- --set dev --rescore experiments/fidelity-benchmark/results/dev/raw.json   # re-score saved raw data
```

### Jev fast-decision layer

TypeSafe's Jev (a decision-only model that returns typed judgments) can serve as an optional fast-decision layer.
It activates only when an API key is configured; without one, behavior is exactly as before (fully optional).

**The measured effect is roughly a 70x speedup** (2026-10-11/12, jev-1.13.0): the 8 contextual judgments meiseki makes during a rewrite come back in about 250ms from Jev, versus 18 seconds from an LLM.

| Method | Time for 8 contextual judgments |
|---|---|
| **Jev, batched (production shape)** | **218-260ms** |
| Jev, one call per question | 2.0s total |
| LLM (claude -p, median) | 18.0s |

A batched Jev call costs about the same as a single question, which is why the skill sends all questions in one request.
On accuracy, adopting only confident answers (p >= 0.8 / p <= 0.2) produced **zero wrong adoptions** in the measurements; uncertain judgments still go to the LLM as before.

On 2026-10-12 we expanded the judgment set to 20 questions and re-measured. A single batched call still took 276-325ms (the LLM took 23-24 seconds — about 77x by medians), and adoption-band judgments were wrong 0 times out of 36 across 3 runs. The LLM side varies between 9 and 24 seconds day to day, so the honest reading of the gap is a 30-70x range. Raw data lives in `experiments/jev-benchmark/`.

It is used in two places: meiseki's pre-rewrite contextual judgments (the 8 questions in the table above), and yorisoi's document-level N1-N5 scoring in assessment mode. The yorisoi side is also measured: it ordered all 3 before/after pairs correctly at an average of 387ms per document (the same scoring via an LLM took a median of 20.7s — roughly 9x). That mode sends the near-full text, though, so it runs only on explicit request even with a key (the default is the jReadability band label).

- For how to set the key, see [Setup](#jev-api-key)
- The auto-apply hook never uses Jev (it stays fully offline)

On data transmission and privacy: enabling Jev sends the text under judgment to TypeSafe's servers. meiseki sends only excerpts of the flagged sentences/paragraphs plus the questions. yorisoi's document-level estimate would send the first 48,000 characters of the document (effectively the whole thing), so **it stays disabled by default even with a key configured** — the skill asks for your consent first and runs it only when you agree (ask-by-default opt-in). TypeSafe states it does not train on customer data, but **accounts are not ZDR (zero data retention) by default** — requests may be kept for some period for operations, abuse prevention, or debugging. Any organization can turn on ZDR for free: request it from TypeSafe support, then confirm it under Settings → Organization in the console (see [TypeSafe's ZDR article](https://help.typesafe.ai/articles/9520184411-do-you-offer-zdr)).

For documents that must not leave your machine, disable Jev with any of the following. Each is a complete fallback to the previous behavior; no functionality is lost.

- Put a `.meiseki-no-jev` file (empty is fine) at the project root. Ancestor directories are scanned, so this reliably stops transmission for the whole repository
- Write a per-scope policy in the project's `.meiseki.json`, e.g. `{"jev": {"meiseki": "ask", "yorisoi": "deny"}}`. `deny` always blocks; `ask` makes the skill confirm with you each time before running (defaults: meiseki=allow, yorisoi=ask, meaning=allow, rikai=ask). `.meiseki.json` can also hold Jev concurrency, hook on/off and thresholds, and yorisoi's Jev opt-in, so most environment variables can live in one file. A ready-to-copy example, plus where the file is looked up, what each value means, and how to check the active settings, is in [`examples/config/`](examples/config/) (written in Japanese)
- Set the environment variable `MEISEKI_JEV_DISABLE=1` (per session / CI)
- Simply do not configure a key (the default state)
- The dataset, reproduction steps, and raw results behind these numbers live in `experiments/jev-benchmark/` (re-measure any time with `npm run bench:jev`)

On hosts other than Claude Code (Codex CLI, Devin, etc.) and in CI: key configuration (key file, environment variable, key command), the `.meiseki.json` policy, and the `.meiseki-no-jev` marker are all read directly by the bundled Node scripts, so **they work identically on every host**. Only the `ask` confirmation depends on the host's interaction facility — AskUserQuestion on Claude Code, `request_user_input` or a text question on Codex. Where no confirmation is possible (CI, autonomous runs), `ask` can never receive consent and therefore **behaves like deny** (fails safe).

### Rule rationale for `references/textlint.config.json` (the key differentiator)

The full presets also enforce rules **unrelated to reading load** — orthographic variants, exclamation marks, katakana long vowels — and "over-polish" the text.
meiseki keeps **only the rules that affect reading load** and turns everything else off with `false`.

| Enabled (true) | Role |
|---|---|
| `no-double-negative-ja` | Double negatives (top-priority category A) |
| `sentence-length` (max 90) | Sentence length (B) |
| `max-ten` (max 3) | Excessive commas (B) |
| `max-kanji-continuous-len` (max 6) | Long kanji runs = heavy Sino-Japanese compounds (C) |
| `ja-no-redundant-expression` | Redundant expressions such as「することができる」(C/D) |
| `no-doubled-joshi` (min_interval 1) | Repeated particles (B) |
| `no-doubled-conjunction` | Repeated conjunctions (D) |
| `no-doubled-conjunctive-particle-ga` | Consecutive adversative「が」= a sign of overloading (B) |
| `ja-no-weak-phrase` | Weak phrases (D — never used to strengthen a stance) |
| `prh` (bundled dictionary `prh-llm-phrases.yml`) | LLM boilerplate (G). **Detection only** — the LLM decides in context whether to cut or keep. Also detects, via the A1 supplement section, separated / polite-form double negatives that `no-double-negative-ja` misses (e.g.「〜ないとは言えません」) |
| `preset-ai-writing/no-ai-list-formatting` | Emoji bullets, bold-plus-colon list boilerplate (E) |
| `preset-ai-writing/no-ai-emphasis-patterns` | Excessive bold inside lists (E) |
| `preset-ai-writing/no-ai-hype-expressions` | Hype words such as「革命的」(G). Detection only, like prh; the LLM judges context |
| `preset-ai-writing/ai-tech-writing-guideline` | Conciseness findings such as redundant auxiliaries and vague phrasing (D). Enabled explicitly because its default severity is info |

Rules disabled (false):

- `arabic-kanji-numbers`, `no-mix-dearu-desumasu`, `ja-no-mixed-period`
- `no-dropping-the-ra`, `no-exclamation-question-mark`, `no-nfd`

> **Note on preset tracking**: changing the pinned versions of the `textlint` package or
> `textlint-rule-preset-ja-technical-writing` may change that preset's rule keys and defaults.
> When updating, check the preset's README for the rule list and verify the keys above still exist
> and match. If new bundled rules unrelated to reading load appear, turn them off with `false` likewise.

### Reading Load Score (RLS)

```
RLS = Σ(findings per category × weight) ÷ number of sentences in the body × 100   (lower is easier to read)
```

| Category | textlint rules | Weight |
|---|---|---|
| A Nested negation (top priority) | `no-double-negative-ja` | 3 |
| B Distance / length | `sentence-length`, `max-ten`, `no-doubled-conjunctive-particle-ga` | 2 |
| C Sino-Japanese compounds / nominalization | `max-kanji-continuous-len`, `ja-no-redundant-expression` | 2 |
| D Redundant / empty | `ja-no-redundant-expression`, `no-doubled-conjunction`, `ja-no-weak-phrase`, `ai-tech-writing-guideline` | 1 |
| E Formatting | `no-ai-list-formatting`, `no-ai-emphasis-patterns` (+ LLM judgment) | 1 |
| F Structuring (enumeration) | (LLM judgment) | 1 |
| G Boilerplate | `prh` (bundled dictionary), `no-ai-hype-expressions` | 1 |
| H Paragraph redundancy | (LLM judgment) | 1 |

**Acceptance criteria: after < before is mandatory; category A (double negatives) must in principle be 0.** Intentional litotes is the only exception.

### Acceptance checklist

- [ ] Output is body text only (no analysis, headings, or commentary attached)
- [ ] Opening generalities (「近年〜」"In recent years...") are removed
- [ ] 「することができます」has become「できます」
- [ ] 「〜の〜の〜」chains are untangled
- [ ] Long pre-nominal modifiers are split; subject and predicate are close together
- [ ] **Double negatives are folded without flipping the logic** (e.g.「招かないとは言えません」→「負荷が増えることがある」"the load can increase";「増えない」"does not increase" is a mistranslation = fail)
- [ ] The polite/plain style (敬体／常体) is preserved
- [ ] API names, proper nouns, and numbers are unchanged
- [ ] Sentences that were already plain are not rewritten needlessly
- [ ] **No voice or stance has been injected** (no added first-person opinions like「自分は」, no added assertive emphasis)
- [ ] LLM boilerplate (「重要なのは〜」,「掘り下げる」, etc.) is removed (usages with real substance in context are kept)
- [ ] Paragraph-level restatements and re-summaries are removed (claims, examples, evidence, and exceptions are not lost)
- [ ] The meaning check leaves no risk (paragraphs that could not be fixed have been restored to the original)
- [ ] Re-running textlint shows the reading-load score is lower than before (category A is 0)

## Plain Japanese skill `meiseki:yorisoi`

`yorisoi`（寄り添い）= "staying close to the reader." The rewrite meets readers at their own vocabulary level.

A second skill that rewrites documents into "yasashii nihongo" (plain Japanese) for foreign
residents and Japanese learners. It differs from meiseki in **target reader**: use meiseki to
polish prose for native readers, and yorisoi for readers still learning Japanese. Example triggers:

- 「このお知らせをやさしい日本語にして」("Rewrite this notice in plain Japanese")
- 「外国人にもわかるように書き直して」("Rewrite it so non-native readers understand")
- 「やさしい日本語かチェックして」("Just check it" — report-only mode, no rewriting)

It keeps the same two-layer architecture and adds an **official external norm** as its basis.

- Normative basis: the [Guidelines for Plain Japanese for Residency Support](https://www.moj.go.jp/isa/support/portal/plainjapanese_guideline.html)
  (Immigration Services Agency & Agency for Cultural Affairs, August 2020). Bans on double
  negatives, avoidance of passive and speculative phrasing, simplified honorifics, and notation
  rules (Western calendar years, AM/PM times, no "〜" ranges) are machine-detected by textlint
  plus a bundled prh dictionary (`prh-yorisoi.yml`)
- Vocabulary-level checking: a bundled script (`scripts/core/yorisoi-vocab-check.js`) tokenizes the
  text with kuromoji.js (auto-fetched on first run) and reports words above the target level with
  line positions. The default target is **roughly N4** (changeable, e.g. 「N3 で」)
- **Every "N-level" label is an estimate.** The official JLPT vocabulary lists have been
  unpublished since 2010, so the bundled lists (tanos.co.uk-derived, CC BY) and NINJAL's basic
  vocabulary survey data (CC BY 4.0) approximate them. If you obtain the JEV vocabulary list
  yourself and drop it in, it takes precedence (see `references/vocab/README.md`)
- Scoring: a "yasashisa load score" (YLS, same form as RLS) verifies before→after
- Important words that cannot be simplified are kept with an inline gloss in the guideline's
  format:「余震＜＝後から来る地震＞」("aftershock <= an earthquake that comes later>")
- **Not** wired into the auto-apply hook (on-demand only). Furigana and word spacing are out of
  scope

Development commands: `npm run lint:yorisoi -- <md>` (syntax detection) and
`npm run vocab:yorisoi -- <md>` (vocabulary check). Worked examples with measured scores live in
`examples/yorisoi/`.

## Reading-comprehension check skill `meiseki:rikai`

`rikai`（理解）= "understanding; comprehension." It checks whether a document was understood, not just read.

`rikai` is the third skill. It asks multiple-choice questions drawn from a source document and checks whether the reader understands its claims, assumptions, and exceptions.

Example triggers:

- "Check my understanding of this document"
- "Quiz me on this document"
- "Continue reviewing from last time"

All questions are placed on a single-page form that opens in the browser. Answer every question, submit once, and a results table appears in the terminal. The default is 10 questions; ask for a different number if you like ("5 questions").

Questions and explanations are written in the language you ask in (ask in Japanese and you get Japanese; ask in English and you get English). Quotations from the source stay in the source's language. If a document already has explainers, new topics are added in their language; ask to switch and they are rewritten in the new one.

Answers are collected by the first available method:

1. Local server. A bundled script serves the form on `127.0.0.1` and receives the submission. In Claude Code the session resumes as soon as you submit
2. Pasted answer code. The form shows a code such as `1:b 2:a`, which you paste into the terminal
3. Plain text. Where no browser is available, all questions are shown as text

Topics you got wrong last time are included first when the next quiz is assembled. Questions appear in random order, and the results table tells you which ones were review questions. A topic is never asked twice in the same session.

Only topics you got wrong are reviewed. A topic answered correctly with no prior mistake graduates immediately and is not asked again.

Under the **three-attempt rule**, a topic you once got wrong graduates after three correct answers in total. A later mistake does not reset the count.

Explanations accumulate in two explainers with different roles. Each source document has one pair, and the topics you attempt are added after every session.

| File | Role |
|---|---|
| `report.explainer.html` | Picture notebook. Builds intuition with large pictures and one-line analogies. A standalone file that makes no network requests |
| `report.explainer.pdf` | Textbook. Works through definitions, formulas, and worked examples. Typeset with LaTeX; the manuscript is `report.explainer.tex` |

Learning history is saved in a `study.md` file inside a `.rikai/` folder next to the source document. The explainers live in the same folder.

When the source name ends in `.md`, that extension is replaced with `.study.md`.

Otherwise `.study.md` is appended to the original name, for example `report.pdf.study.md`.

The body of `study.md` holds a writer feedback report that aggregates the passages most often misread.

The writer can revise those passages with `meiseki`, then run `rikai` again to close the feedback loop.

### Progress dashboard and manual graduation

`.rikai/dashboard.html` gathers the progress of every document in that folder on one page: the share of each status per document, what comes up for review next, the most misread passages (the same aggregation as the writer feedback report), a collapsible attempt history per topic, and links to the explainers. It is rebuilt after every session, and "show me my progress" rebuilds it without a quiz. It is a standalone static HTML file that makes no network requests, and the same `study.md` files always produce the same page.

A topic you have mastered outside `rikai` (through exercises, say) can be graduated by asking "mark this topic as reviewed". Nothing is added to the attempt history; the topic gets a `manual_graduation` record (time and reason) in `study.md`. The dashboard and explainers show it as "Mastered (manual)", and "put it back under review" undoes it. The dashboard only reads; `rikai` is the only thing that writes `study.md`.

Serving the form requires Python 3.

The textbook PDF is optional and needs xelatex. Without it, quizzes, grading, and the picture notebook still work. The manuscript (`.tex`) is extended every session, so once you install xelatex the next build produces a PDF covering every topic so far. `rikai` never installs it for you.

| OS | How to install |
|---|---|
| macOS | `brew install --cask mactex-no-gui`, or [MacTeX](https://www.tug.org/mactex/) |
| Debian / Ubuntu | `sudo apt install texlive-xetex texlive-lang-japanese texlive-latex-extra texlive-pictures` |
| Other Linux | [TeX Live](https://www.tug.org/texlive/) |
| Windows | `install-tl-windows.exe` from [TeX Live](https://www.tug.org/texlive/windows.html) |

IPAexGothic is the preferred Japanese font; if it is missing, a font already on the system is used (Hiragino Sans, Yu Gothic, or Noto Sans CJK JP).

`rikai` is excluded from the auto-apply hook and runs only on request.

See `examples/rikai/` for a source document, learning history, explainers, writer feedback report, and reproduction steps.

## PDF conversion skill `meiseki:jp-pdf`

Converts Japanese Markdown into styled offline PDFs. The pipeline is pandoc → xelatex only — no Chrome, no external services. rikai's textbook uses the same approach (xelatex with the IPAex font), but rikai builds it with its own style (`rikai-textbook.sty`) and script, without calling this skill.

- Trigger examples: "turn this Markdown into a PDF", "generate a Japanese PDF"
- Prefers IPAexGothic and supports embedded SVG figures, colored headings, callout quotes, and striped tables
- See `.agents/skills/jp-pdf/SKILL.md` for prerequisites (pandoc, xelatex, librsvg) and detailed usage

## Auto-apply hook (when used as a plugin)

When enabled as a plugin, **a check runs automatically every time Claude Writes / Edits a Japanese Markdown file**.
The hook itself never calls an LLM. It runs only textlint (the deterministic layer), and when
the reading load is high it feeds back to Claude: "apply the meiseki skill and rewrite."
Claude then applies meiseki within the same session and rewrites the file.

```
Claude Writes / Edits report.md
        │
        ▼
[PostToolUse hook] scripts/core/meiseki-check.sh (the check core is scripts/core/meiseki-lint-core.sh)
  ├─ Out of scope (non-.md / excluded path / no Japanese / opt-out) → do nothing
  ├─ Re-run guard (content hash) → already judged / limit reached → exit without linting
  ├─ Mask out-of-scope regions (code, math, quotes, references, figure/table captions)
  ├─ Run textlint → no findings / minor → do nothing
  └─ Double negative present or 3+ findings
       → decision:"block" + finding summary fed back to Claude
       → Claude applies meiseki and re-Writes (until textlint passes)
```

- **Trigger condition**: at least one `no-double-negative-ja` finding (category A), or 3+ textlint findings in total.
  Separated / polite-form double negatives (caught by the prh supplement dictionary) count toward the total as ordinary prh findings.
  Note that the acceptance criterion in SKILL.md §7 is the **relative comparison** "after < before" with no absolute threshold;
  this trigger condition is therefore a simplified hook-side criterion (see the top of `scripts/core/meiseki-check.sh`).
- **Masking of out-of-scope regions**: the out-of-scope declaration in SKILL.md §3 is also implemented on the hook side.
  Code fences (including mermaid), math (`$...$` / `$$...$$` / `\begin{...}`), quote blocks,
  figure/table caption lines (`図1:` / `Table 1.` etc.), reference sections (from a heading like
  `## 参考文献` / `## References` to the next heading — **the whole section is masked, so it does not
  depend on the entry format: Nature / ASA / APA / IEEE / Japanese styles all work**), inline IEEE-style
  `[1] ...` lines, and footnote definitions `[^1]:` are replaced with blank lines before linting and do
  not affect the judgment. This addresses false positives on references, math, and captions in academic documents.
- **Tests**: `npm run test:hook` (= `scripts/tests/test-meiseki-check.sh`) is provided.
  It automatically tests the supplement dictionary's detection coverage and the hook's judgment, exclusions, masking, opt-out, and loop prevention.
- **Exclusions**: `CLAUDE.md` / `AGENTS.md` / `MEMORY.md` / `SKILL.md` / `*.study.md`; anything under `.claude/`, `plans/`, `memory/`,
  `node_modules/`, `.git/`, `scratchpad/`, `/tmp`; anything under `examples/` or `references/`;
  files containing no Japanese.
- **Loop prevention**: at most 2 blocks per file per session; after that, warnings only (changed content is still re-checked, and the warning reports the current result)
  (to stay consistent with the guardrail that prh findings are "not confirmed deletions").
  Judgments are recorded in a state file keyed by content hash (`$TMPDIR/meiseki-hook-state.tsv`);
  re-writing identical content replays the previous judgment without running textlint.
  Even in a different session (e.g. after a restart), content already blocked gets a warning only and is not re-blocked.
- **Fail-open**: in environments where textlint cannot run (offline, etc.), writes are never blocked.
- **Mojibake check**: NFD-decomposed kana, invalid control characters,
  zero-width spaces, garbled half-width katakana (e.g. "ﾃｺﾞｺﾞﾆ", a common LLM output glitch),
  and U+FFFD (�) trigger a warning (additionalContext) instead of a block,
  asking the user how to proceed — a rewrite cannot fix these, and control characters or
  half-width kana are sometimes intentional. Files that are not valid UTF-8 (e.g. Shift_JIS) get the same warning.
  None of these count toward RLS or the block threshold.
- **Disabling**: set the environment variable `MEISEKI_HOOK_DISABLE=1`, set `"hook": {"enabled": false}` in `.meiseki.json` (that folder and below only), or disable the plugin itself. Thresholds can also be set under `hook` in `.meiseki.json` (see [`examples/config/`](examples/config/)).
  Per file, add `meiseki: skip` to the frontmatter or write `<!-- meiseki-disable -->` anywhere in
  the body to exclude just that file.
- **About PDFs**: a PDF cannot be fixed after generation, so this hook guarantees clarity at the
  source-Markdown stage (PDF generation via pandoc etc. starts from already-clarified md).

> Hook additions and changes take effect after a session restart (or plugin reload).
> The first `npx` run may take tens of seconds to fetch packages (cached afterwards).
> If installed only as an Agent Skill (`npx skills add`), no hook is attached; the skill
> fires only when you ask, as before.

## Directory layout

```
meiseki/
├── .claude-plugin/          # Claude Code plugin manifest
├── .codex-plugin/           # Codex CLI plugin manifest
├── hooks/
│   ├── hooks.json           # PostToolUse hook definition for Claude Code
│   └── codex-hooks.json     # PostToolUse hook definition for Codex CLI
├── scripts/
│   ├── core/                    # Main processing (used by hooks and skills)
│   │   ├── meiseki-check.sh         # Claude Code adapter: JSON I/O and re-run guard
│   │   ├── codex-hook.sh            # Codex adapter: extracts paths from the apply_patch envelope and bridges
│   │   ├── meiseki-lint-core.sh     # Deterministic-layer core: masking + textlint + threshold check (host-agnostic)
│   │   ├── meiseki-config.js        # Settings loader (env var > .meiseki.json > user config > default; --show to inspect)
│   │   ├── jev-judge.js             # Jev decision client (key resolution, policy, --setup/--check)
│   │   ├── jev-meaning.js           # Meaning judgment with Jev (per-aspect questions, restore; npm run check:meaning-jev)
│   │   ├── meiseki-invariants.js    # Meaning-check wrapper (body ships with the skill; npm run check:meaning)
│   │   ├── tensaku-counts.js        # Candidate counts for proofreading (sentence length, commas, rhetoric, deadlines with no start date; npm run check:tensaku)
│   │   └── yorisoi-vocab-check.js   # Wrapper for the vocabulary-level checker (body ships with the skill)
│   ├── bench/                   # Benchmarks (npm run bench:*; steps in experiments/README.md)
│   │   ├── bench-meaning-jev.py     # Meaning-judgment accuracy (tuning and held-out sets)
│   │   ├── bench-fidelity.py        # Sample validation and the first-round (quiz) method
│   │   ├── check_fidelity.py        # Scoring for the first-round method (for comparison)
│   │   ├── bench-pipeline.py        # Per-step run time
│   │   ├── bench-jev-batch.js       # Groups per request vs. latency and judgments
│   │   ├── bench-meaning.js         # Deterministic check run time
│   │   └── bench-jev.js             # Jev fast-decision layer speed and agreement
│   ├── tests/                   # Automated tests (npm run test:*)
│   │   ├── test-meaning.js          # Meaning check and Jev judgment (no sending)
│   │   ├── test-meiseki-check.sh    # Hook, prh dictionary, Jev, and settings files
│   │   ├── test-yorisoi.sh          # yorisoi detection and vocabulary checks
│   │   └── test_rikai_*.py          # rikai scripts
│   ├── codex-hook.sh            # Compatibility forwarder (keeps Codex configs with the old path working)
│   └── jev-judge.js             # Compatibility forwarder (keeps the old `scripts/jev-judge.js --setup` instructions working)
├── .agents/skills/          # Standard Agent Skills location (shared by Claude Code and Codex)
│   ├── tensaku/
│   │   ├── SKILL.md         # Rigorous proofreading skill (findings, questions, change list)
│   │   └── references/      # Per-aspect checklist (checklist.md) and fictional proofreading examples (examples.md)
│   ├── meaning-check/
│   │   └── SKILL.md         # Meaning check (deterministic check → Jev judgment; uses meiseki's check script)
│   ├── meiseki/
│   │   ├── SKILL.md         # LLM orchestrator for the clarity skill
│   │   ├── scripts/meiseki-invariants.js # Meaning check (compares markers before/after, restores originals; no dependencies)
│   │   └── references/
│   │       ├── patterns.md             # High-load syntax catalog A–H
│   │       ├── prh-llm-phrases.yml     # Detection dictionary for LLM boilerplate (category G, detection only)
│   │       ├── textlint.config.json    # textlint config narrowed to rules that affect reading load
│   │       └── markdownlint.config.jsonc # Minimal rule set for the Markdown-syntax regression guard
│   ├── yorisoi/
│   │   ├── SKILL.md         # LLM orchestrator for the plain-Japanese skill
│   │   ├── scripts/vocab-check.js      # Vocabulary-level checker (morphological analysis + bundled lists)
│   │   └── references/
│   │       ├── patterns-yorisoi.md    # Guideline-derived rewrite catalog YA–YH
│   │       ├── prh-yorisoi.yml        # Detection dictionary: passive, speculation, honorifics, notation
│   │       ├── textlint-yorisoi.config.json
│   │       └── vocab/                  # Vocabulary lists (sources and licenses in its README)
│   ├── rikai/
│   │   ├── SKILL.md         # LLM orchestrator for the comprehension-check skill
│   │   ├── references/
│   │   │   ├── question-design.md     # Rules for multiple-choice and fresh-angle review questions
│   │   │   ├── study-format.md        # Storage format for learning history and the writer feedback report
│   │   │   ├── quiz-format.md         # Format of quiz data, answers, and answer codes
│   │   │   ├── explainer-html.md      # How to write the picture notebook
│   │   │   └── explainer-textbook.md  # How to write the textbook
│   │   ├── assets/          # Templates for the quiz form and picture notebook, LaTeX style for the textbook
│   │   └── scripts/         # build_quiz.py / quiz_server.py / build_textbook.py (Python standard library only)
│   └── jp-pdf/              # Japanese Markdown -> styled PDF (pandoc/xelatex)
│       ├── SKILL.md
│       ├── scripts/         # build_pdf.py / svglib.py
│       └── assets/style.tex
├── experiments/                 # Experiments (index and reproduction steps in experiments/README.md)
│   ├── jev-benchmark/           # Jev benchmark dataset, reproduction steps, and raw measurements
│   ├── meaning-benchmark/       # Meaning-check run-time method and raw measurements
│   ├── fidelity-benchmark/      # Meaning-judgment accuracy (100-pair tuning and held-out sets, plan, raw data)
│   └── pipeline-benchmark/      # Per-step run time (formatting vs meaning judgment, Jev batching)
├── examples/
│   ├── tensaku/             # Proofreading examples (original, questions and change list, approved draft; 7 cases)
│   ├── meiseki/             # Clarity examples (9 before/after pairs + measured RLS)
│   ├── yorisoi/            # Plain-Japanese examples (3 before/after pairs + measured YLS)
│   ├── rikai/              # Example source, learning history, and explainers (picture notebook and textbook)
│   ├── meaning/             # Meaning-check examples (7 kinds of meaning changes, a safe rewrite, restoring originals)
│   ├── config/              # Example .meiseki.json (policy for sending text to Jev) with notes
│   └── markdownlint/        # Markdown-syntax check examples (samples firing all 13 rules)
├── assets/                # Overview diagrams and promo videos shown in the README
├── package.json             # Provides npm run lint / lint:yorisoi / lint:md / vocab:yorisoi / test:* for development
└── README.md
```

## References

The design of G (LLM boilerplate) and H (paragraph redundancy) draws on
k16shikano's [日本語技術文書の文章規範](https://gist.github.com/k16shikano/fd287c3133457c4fd8f5601d34aa817d)
(the japanese-tech-writing skill), in particular its sections on banning LLM-ish empty phrases,
eliminating redundancy, and structuring paragraphs and argumentation.

The yorisoi skill draws on the following resources:

- [Guidelines for Plain Japanese for Residency Support](https://www.moj.go.jp/isa/support/portal/plainjapanese_guideline.html) (August 2020) — the basis for the rewrite rules
- [tanos.co.uk JLPT vocabulary lists](http://www.tanos.co.uk/jlpt/) (CC BY, unofficial estimates)
- [NINJAL basic vocabulary survey data](https://mmsrv.ninjal.ac.jp/bvjsl84/) (CC BY 4.0)
- [JEV vocabulary list](https://jhlee.sakura.ne.jp/JEV/) (redistribution prohibited; optional, user-supplied)
- [jReadability](https://jreadability.net/) — the published formula behind the supplementary readability estimate

## Disclaimer

- This Agent Skill and plugin are provided "AS IS", **without any warranty** as to the accuracy, completeness, or fitness for a particular purpose of their output.
- Because meiseki **rewrites** text, the clarification process may alter the original meaning, nuance, or factual content. **Always review and verify the output yourself before using it.** Final responsibility for the content rests with the user.
- Documents requiring strict precision — legal, medical, contractual, academic — are **out of scope** (see "What it fixes"). The author accepts no responsibility for outcomes arising from such uses.
- The yorisoi skill's vocabulary-level labels ("roughly N4" etc.) are **estimates based on unofficial lists** and do not match any official JLPT standard.
- The yorisoi skill follows the official guidelines but is **not an approved or certified tool**. Simplification can alter meaning. Before publishing rewritten output as official information (administrative procedures, disaster notices, etc.), **have it reviewed by qualified staff** (Japanese-language education or multicultural affairs officers).
- The author and rights holders accept no liability for any direct or indirect damages arising from the use of, or inability to use, this Agent Skill and plugin (see `LICENSE` for details).
- Enabling the optional Jev fast-decision layer transmits the text under judgment to TypeSafe's servers (excerpts of flagged passages for meiseki; for yorisoi's document-level estimate, the first 48,000 characters — and that path runs only on explicit request). TypeSafe states it does not train on customer data, but accounts are not ZDR by default and requests may be retained for operational purposes (ZDR can be turned on for free on request). **For documents containing confidential information, disable Jev (e.g. with a `.meiseki-no-jev` marker) before use.** Handling of transmitted data is governed by TypeSafe's terms; the author accepts no responsibility for it.
- This Agent Skill and plugin depend on third-party OSS such as textlint. The behavior and security of those dependencies are governed by their respective providers' terms and licenses.

## Acknowledgments

- Machine detection for E (formatting), G (hype words), and D (conciseness) uses [textlint-rule-preset-ai-writing](https://github.com/textlint-ja/textlint-rule-preset-ai-writing) (textlint-ja, MIT License).
- Thanks also to the authors and communities of [textlint](https://github.com/textlint/textlint) itself, [textlint-rule-preset-ja-technical-writing](https://github.com/textlint-ja/textlint-rule-preset-ja-technical-writing), [textlint-rule-prh](https://github.com/textlint-rule/textlint-rule-prh), and every other OSS dependency. Each package is governed by its own license.
- The yorisoi skill's vocabulary lists use Jonathan Waller's [tanos.co.uk JLPT lists](http://www.tanos.co.uk/jlpt/) (CC BY) via [jamsinclair/open-anki-jlpt-decks](https://github.com/jamsinclair/open-anki-jlpt-decks) and [elzup/jlpt-word-list](https://github.com/elzup/jlpt-word-list) (MIT), and NINJAL's [basic vocabulary survey data](https://mmsrv.ninjal.ac.jp/bvjsl84/) (CC BY 4.0).
- Morphological analysis for the vocabulary check uses [kuromoji.js](https://github.com/takuyaa/kuromoji.js) (Apache-2.0) and [kuromojin](https://github.com/azu/kuromojin) (MIT).

## License

MIT
