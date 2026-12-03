# zreview

Review a pull request one feature at a time.

A PR is rarely one change. `zreview` takes a `review.json` that splits it into
features — each with the user scenario, what changed, the domain entities and
what you can do with them, architecture diagrams, before/after screenshots
when the UI moved, the diff, and how it was tested — and opens a local page
with a sidebar. You walk the features, approve or request changes on each,
comment on diff lines or on any passage of text, and submit. The decision
comes back on stdout, so an agent or a script can wait on it.

Built for agents to drive, in the shape of [Plannotator](https://github.com/backnotprop/plannotator):
launch, block until the human decides, print the decision, exit with it.

## Install

Requires [Bun](https://bun.sh). `gh` is optional but recommended — it fetches
the diff and the PR metadata.

```bash
curl -fsSL https://raw.githubusercontent.com/gzaripov/zreview/main/install.sh | bash
```

That clones to `~/code/zreview`, installs Mermaid with `bun install`, puts
`zreview` and `zplan` on PATH with `bun link`, and installs the agent skill
where both Claude Code and omp load it. From a checkout, `./install.sh` does
the same.

`zreview update` re-runs it for the checkout `zreview` runs from: it pulls,
installs and relinks. Merging a change on GitHub does not reach an install
until then, so `review` and `plan` check once a day whether the checkout is
behind its upstream and say so on stderr (`ZREVIEW_NO_UPDATE_CHECK=1` turns
that off). `zreview --version` prints the commit an install runs, the
sidebar shows the build that made the page, and the URL line on stderr
carries it too, so a page that still shows an old bug says which build drew
it.

Manually:

```bash
git clone https://github.com/gzaripov/zreview ~/code/zreview
cd ~/code/zreview && bun install && bun link
ln -sfn ~/code/zreview/skill ~/.agents/skills/zreview
ln -sfn ~/.agents/skills/zreview ~/.claude/skills/zreview
```

Check: `zreview --help`, and in either agent, ask it to "review PR 45 with
zreview" — the skill should load.

## Use

### From an agent

Ask Claude Code or omp to review a PR. The `zreview` skill tells it how: pin
the head, split the diff into features, write `review.json`, run `zreview
review`, wait, act on what comes back. The agent does the analysis; zreview
renders it and collects your decision.

### Reviewing the plan first

Before the code exists, the same page reviews what you intend to ship. Write
the features with their scenario, what each will change, the entities and the
diagrams, `tested` as the test plan, and no `files`:

```bash
zplan plan.json          # or: zreview plan plan.json
```

A plan needs only `pr.repo` and `pr.title` — there is no branch yet. Give the
file an `id` and keep it: the decisions made on the plan follow the PR that
implements it. When the code is written, add the files and the real `pr`
fields, drop `"plan": true`, and run `zreview review`. The reviewer sees which
parts of the spec you reworked since they approved the plan, and the files as
newly arrived.

### By hand

Write `review.json` (schema below), then:

```bash
zplan  plan.json                             # the plan, before any code exists
zreview review review.json                   # opens the page, blocks, prints the summary
zreview review review.json --json            # one JSON record instead
zreview build  review.json -o review.html    # static page, no server, nothing to wait for
```

`review` serves the page on a random localhost port, opens your browser, and
blocks. It fetches the PR's diff through `gh pr diff` and shows each feature's
files inline; pass `--diff <file>` to supply one yourself, or run without `gh`
and the page degrades to file links.

### In the page

- **Sidebar** names the PR and lists the features. The box beside one is
  your decision: a tick for approved, a cross for changes requested, an
  exclamation mark when the author reworked it after you decided. The line
  under the title counts the files you marked viewed (`2 of 9 viewed`) and
  the comments you left. The list scrolls on its own, so **Submit review**
  stays in view at the foot. `pr.exposure`, who the change reaches, sits
  under the PR title, cut to three lines until you open it; a review with
  levels shows it at the top of Mid instead, and lists High, Mid and Low in
  place of the features.
- **Each feature** is set as one document. The author's words run down a
  text column in the statement typeface, and zreview's own notes sit in the
  margin beside them. It shows the user scenario, what changed, the entities
  it adds or changes (what each consists of, what you can do with it, why,
  and serialized examples in the margin, in an editor with a tab per case),
  architecture diagrams drawn in the page's own colours, before/after
  screenshots (click a diagram or a screenshot for full screen; Esc closes),
  the syntax-highlighted diff, and how it was tested.
- **Viewed** — the box in the left margin beside each file, the same box
  that signs a clause. Ticking it folds the file. The line under the Diff
  heading counts them, and a bar at the foot of the page opens the next file
  you have not viewed.
- **A file several features change** shows each feature only its own lines.
  The header counts them against the whole file (`+11 −0 of +193 −4`) and
  links the other features that change it (`also in 2 3`). Hunks that belong
  to other features fold behind a bar that names them, and a click unfolds
  them. Inside a shared hunk, another feature's lines stay in place as
  context, dimmed, tagged with that feature's number. The feature's own lines
  carry a solid stripe in the text colour; lines it shares with another feature are lighter, say
  `also 3`, and fold when they sit away from its own lines, like test setup
  several features claim. A feature's `phrases` are highlighted inside a
  shared paragraph, and the other features' edits there are dimmed. Rendered
  Markdown does the same block by block. Unviewed files open by default unless
  the feature's part of them runs past 150 lines, and files are grouped the
  way Focus review reads them, with Markdown under Docs.
  Viewed, *updated* and the new-line gutter follow the feature's own lines,
  so a rework of one feature's part of a file leaves the other features
  alone. **on GitHub** opens the file at the feature's first line.
- **Focus review** — the link under the Diff heading, or the bar at the foot
  of the page, opens one file at a time, full screen, starting at the first
  you have not viewed. The rail on the
  left groups the feature's files in the order worth reading them: the domain
  types the feature declares, then what stores them, the logic, the
  interfaces it is reached through, the surface, then the tests, the docs,
  config and generated files, and last any file zreview could not place.
  `→` `PgDn` and `←` `PgUp` move, `Enter` marks the file
  viewed and goes on, `C` comments on the whole file, `Esc` returns, `R`
  switches a Markdown file between rendered and source. A horizontal swipe
  works on a touchscreen. Clicking a diff line still comments on that line.
- **Markdown, rendered** — `.md` and `.mdx` files open as the document they
  become. Added blocks are green, removed ones red, and an edited paragraph
  or list item shows its changed words in place. Changed front matter and
  code blocks show their changed lines. Long unchanged stretches fold, and a
  click unfolds them. The `+` on a block comments on its first line, like a
  diff-line comment. **Rendered | Source** in the file's header switches the
  view, and the page remembers the choice. A changed file renders only when
  zreview can fetch the whole file with `gh` at `pr.head` and it matches the
  diff. Otherwise the file shows its source diff. Added and deleted files
  always render.
- **Comment on a diff line** — click it. **Comment on text** — select any
  passage in the scenario, description, or tested block and a Comment button
  appears; the quote stays highlighted with your comment as its tooltip.
  `⌘↵` (`Ctrl ↵`) saves a comment, `Esc` drops it.
- **Your decision** closes each feature as one more clause: *This feature is
  ready to merge.* The box beside it approves, **Request changes** takes a
  note, **Add a note** attaches one to an approval, and **Undo** takes the
  decision back.
- **Theme and typeface** — the moon or sun button at the foot of the sidebar
  switches light and dark; the page starts on your OS setting and remembers
  the switch. `Aa` beside it, or `F`, switches the statements between Charter
  and the system sans.
- **Submit review** returns the decision to the process, and is the only
  thing that ends it. Reloading or closing the tab does not: every change is
  already on disk, so re-run and carry on where you were. **Copy review
  summary** and **Export decisions.json** work with or without a server.

Decisions, notes, comments and viewed files persist across runs in
`~/.local/state/zreview/<repo>#<number>.json` (or `$XDG_STATE_HOME`, or
`$ZREVIEW_STATE_DIR`), keyed on the PR rather than the head, so a re-run after
the author pushes resumes where you were.

Deciding on a feature saves a revision: the prose, the entities, the diagrams
and every file's lines as you had them. Marking a file viewed saves that
file's. On the next run the page shows what the author moved since, not just
that something moved — a note naming the parts that were reworked, a bar in
the left margin beside each reworded passage of the scenario, description
and tested blocks with what it said before in the right margin, and in the
diff a yellow gutter on the lines that are new to you while the lines you
already read stay plain. Focus review marks the same files in its rail and counts the
new lines per file. **Mark as seen** takes the page as your new starting
point; the reworked files' viewed marks clear on their own. `--fresh` ignores the file and starts over. A
static `build` keeps the state in the browser instead.

### Reading by levels

A big PR is easier to judge compressed than through its diff. When
`review.json` has a `purpose`, the page puts the PR in three levels, and you
read them top down:

| Level | It answers | It holds |
|---|---|---|
| **High** | Why do we need it? | the problem and why it is the right one to solve, a map of the domain's entities, the goals and what is out of scope |
| **Mid** | How do we solve it? | how the PR solves the problem, who it reaches, the system it changes, its API and its flows, then per feature: the scenario and its rules, in product words, its diagrams and its before/after screenshots |
| **Low** | How does it behave, and how is it built? | per feature: behaviours and their proof, a capture of a case that is hard to picture, and a tab away its code; new libraries |

Each level is a typeset document that you sign clause by clause. High is one
document. Mid and Low are one per feature, so a big PR does not become one
long page:

- **Signing.** The box beside a clause signs it. `↵` signs the marked clause
  and goes to the next unsigned one; pressed on a clause that is off screen it
  only shows it. **Request a change** (`X`) takes a note instead, and `U`
  undoes either. `J` and `K` move, `N` finds the next unsigned clause. There
  is no approve-all.
- **The margin** is where zreview speaks. A note with a bar beside it needs
  your judgment: the author's own call, something inferred from the change, a
  behaviour nobody tested, a statement nothing above asks for. The clause you
  are on also shows where it was stated and what it connects to. Hover a
  reference to read it, click it to go there.
- **Behaviours** at Low show a title and how they are known. The one you are
  on opens its Given, When, Then lines and its proof, and only then can it be
  signed. Where the proof is a test, its file name is a link to that test's
  line in the diff. A behaviour that has a capture shows it under its line.
- **The domain and the system.** High draws the domain's main entities and
  how they relate. Mid opens on the parts of the system and what calls what,
  then the API as a table (each endpoint, where it runs, who calls it, when,
  and what goes in and out) and the flows: sequence diagrams of the main
  paths across the parts, and the states an entity goes through. Each
  feature's own diagrams follow its rules. The map and the parts are drawn
  from `review.json` and mark in colour what the PR adds or changes. Each of
  these pictures is signed like any clause. Under the map, each entity the
  PR adds or changes says in a line what it is.
- **Nothing missing.** Each level ends with a clause that says so. Sign it,
  or request a change that names what is missing. It covers what the level
  says outside its clauses, so a rework of that text takes the signature
  back: at High the sources, at Mid the summary and who the change
  reaches. At Mid and Low it has a page of its own, The level as a whole,
  and at Low that page also lists the new libraries.
- **The decision.** A level is approved when every clause is signed, and sent
  back as soon as one carries a request. After a rework, a clause whose
  wording or proof moved loses its signature and shows what it said before;
  the others stay signed.
- **Typeface.** Statements are set in Charter, so the author's claims read
  apart from zreview's own notes. `Aa` in the sidebar, or `F`, switches them
  to the system sans and remembers it. Where Charter is not installed the
  page falls back to Iowan Old Style, Palatino Linotype or Georgia.

With levels the sidebar has three entries and nothing else: High, Mid and
Low. Mid and Low are read a feature at a time. On them the three entries
shrink to a rail at the left edge, and the sidebar lists the features
instead, each with its box and how much of it you have read. Each page has
an address of its own, `#@mid/<feature id>` and `#@low/<feature id>`, so a
link can open it. When a feature is done, `↵` or `N` goes on to the next one.

A feature at Low has two tabs, **Behaviours** and **Code**, and `C` switches
between them. The code tab, `#@low/<feature id>/code`, has what changed, the
entities with their fields and examples, the files with their diffs and how
it was tested. Tick a file when you have read it, or open Focus review to
read one file at a time. A test named as a behaviour's proof links to its
line there. Reading the code is optional: the review is decided on the
levels. Comment on a line or on any text to leave a note for the author.

## The contract

stdout is the whole interface.

| Outcome | When | stdout |
|---|---|---|
| `approved` | every feature approved, then Submit | the Markdown summary |
| `changes` | any feature sent back, then Submit | the Markdown summary |
| `incomplete` | Submit with features still open | the Markdown summary |
| `dismissed` | no Submit before `--timeout` (6 h) | nothing |

When the decision is `changes` or `incomplete`, zreview prints the command to
run once the fixes are in. Re-running is how the rework goes back to the
reviewer: the decisions and comments resume, and reworked files come back
marked *updated* with their viewed marks cleared.

With `--json`, one record. Each feature carries its decision, note, and
comments — `line` comments name a file, side and line; `text` comments carry
the quoted passage and its section; `file` comments carry just the path:

```json
{ "decision": "changes",
  "features": {
    "import": { "decision": "changes", "note": "", "at": 1789412507845,
                "comments": [
                  { "kind": "line", "file": "src/importer.ts", "side": "new", "line": 41,
                    "body": "Confirm unescaped slashes in the digest is deliberate." },
                  { "kind": "text", "section": "scenario", "quote": "same pack twice",
                    "body": "Byte-identical, or same UUID?" },
                  { "kind": "file", "file": "src/importer.ts",
                    "body": "This whole path duplicates the exporter." } ] } },
  "summary": "## Review of owner/name#45 at `18b8bf5`\n\n1. …",
  "url": "http://127.0.0.1:65392/" }
```

A layered review is decided by level: `features` is keyed `@high`, `@mid`
and `@low`, next to any feature whose code got a decision of its own. Each
level carries `rows`, one per clause the reviewer decided: `"d"` is `ok` or
`change`, a change carries its `note`, and `seen` is the wording they read. A
clause reworded since has `was` in place of `d`, because that signature no
longer counts. A row is keyed by the clause's id; a scenario by its feature's
id, a library by `lib:<name>`, and the closing clause by the level and a
star, `@mid*`. The summary lists every request under its level. After a
timeout the record keeps the levels that were only partly read.

Exit code is `0` unless you ask for it to mean something:

| Flag | Exit |
|---|---|
| default | `0` for any outcome |
| `--require-approval` | `0` approved, `1` anything else |
| always | `2` when zreview could not run: bad `review.json`, a diagram Mermaid cannot parse, a changed line no feature claims, missing screenshot, existing `--result-file` |

The `2` fires before any server starts, so a bad invocation never opens a tab.

## Flags

```
--json                  one JSON record on stdout
--require-approval      exit code carries the outcome
--result-file <path>    also write the record here, atomically; refuses to overwrite
--diff <file>           unified diff to show; default is `gh pr diff <number>`
--no-open               do not launch a browser (prints the URL on stderr)
--port <n>              fixed port instead of random
--timeout <seconds>     wait this long for a Submit, default 21600 (6 h); 0 waits forever
--fresh                 ignore the saved state for this PR
--max-width <px>        screenshot width cap, default 1200
--quality <n>           JPEG quality, default 82
--no-reencode           inline screenshots as captured
```

## review.json

```json
{
  "pr": { "repo": "owner/name", "number": 45, "url": "https://github.com/owner/name/pull/45",
          "title": "…", "base": "main", "head": "18b8bf5",
          "exposure": "Dark. No user path reaches this yet." },
  "features": [
    { "id": "contract",
      "title": "Portable word-pack contract",
      "scenario": "A producer outside the app writes a word pack; a learner imports it.",
      "description": "Markdown. What changed and why.",
      "entities": [ … ],
      "diagrams": [ { "title": "Contract boundary", "mermaid": "flowchart LR\n  A --> B" } ],
      "screenshots": { "before": "before.png", "after": "after.png", "caption": "…" },
      "files": ["packages/word-pack/src/schema.ts"],
      "tested": "Markdown. Command, observed result, what is not covered." }
  ]
}
```

- `pr.head` is the commit the analysis describes. The page shows it and keys
  the decision state on it.
- `scenario` is the user's situation before any mechanism. If none exists, say
  the feature is infrastructure rather than inventing a user.
- `entities` are the domain types a feature adds, changes, renames, or
  removes. Each has `fields` (what it consists of) and `operations` (what you
  can do with it); every part carries a `meaning` and, where it matters, a
  `why`. `renamed` entities carry `from`. `examples` are serialized
  instances, **required** on every entity and shown beside the fields in a
  read-only editor with a tab per case: a default that fills most fields
  first, then edge cases, each with a `title` and an optional `note` (and
  `lang` for a string value that is not JSON). An entity without one is exit
  `2` naming it. A single `example` satisfies the rule too. A grep can list every struct in a
  diff; it cannot tell a domain entity from `CodingKeys`, so this is authored
  judgment:

  ```json
  "entities": [
    { "name": "WordPack", "kind": "value type", "change": "added", "from": "ContentDocument",
      "summary": "The portable envelope a producer writes and a learner imports.",
      "why": "Read and an import must produce the same object, so the engine never learns where a lesson came from.",
      "fields": [
        { "name": "kind", "type": "Kind", "meaning": "A word list, or a custom lesson that adds theory on top.",
          "why": "Wire value for a custom lesson is still \"spinoff\", so packs already shipped keep decoding." } ],
      "operations": [
        { "name": "decodeWordPack", "type": "(bytes: Uint8Array) → WordPack",
          "meaning": "Enforces the 65,536-byte ceiling first, then parses." } ],
      "examples": [
        { "title": "Lesson with theory", "value": { "momo": 1, "kind": "spinoff", "title": "At the ramen shop", "words": [ { "surface": "食べる" } ], "theory": [ { "title": "Ordering", "body": "Point and say the name." } ] } },
        { "title": "Word list, no theory", "note": "The wire value is still spinoff.", "value": { "momo": 1, "kind": "spinoff", "title": "Verbs", "words": [ { "surface": "食べる" } ] } },
        { "title": "At the byte ceiling", "note": "65,536 bytes exactly; one more is rejected before parsing.", "value": { "momo": 1, "kind": "spinoff", "title": "…", "words": [] } } ] } ]
  ```

- `diagrams` are Mermaid. zreview parses each one with the Mermaid version the
  page renders it with, pinned in `package.json`. If one fails, zreview exits
  `2` naming the feature, the diagram and Mermaid's parse error, before any tab
  opens. That way a diagram never reaches the reviewer as a syntax error.
- `screenshots` is `null` when the feature has no user-visible surface; the
  page says so rather than leaving a blank. Paths are relative to `review.json`.
- `files` are hashed into `#diff-<sha256>` links into the PR's Files tab and
  matched against the diff for inline hunks. When a diff is available every
  changed file must be claimed by a feature and every listed file must be in
  the diff; otherwise zreview exits `2` naming the files, before any tab opens.
- A file several features list says whose each change is. Every feature
  that lists it writes it as an object with `lines`: line numbers as they are
  at `pr.head`, a range as `"550-558"`, and a removed line as `"old:45"`:

  ```json
  "files": [
    { "path": "src/entities/field-management.ts", "lines": ["550-558", "587-588"] },
    "src/api/write.spec.ts"
  ]
  ```

  Every changed line needs a feature, and a line may have two. A removed line
  goes with the lines added in its place when those all belong to the same
  features; otherwise claim it as `old:N`, which also overrides that default.
  When features share a line — a Markdown paragraph is one line — each names
  the words of it that are its own with `"phrases": ["…"]`; a phrase must
  appear in the feature's claimed lines.
  zreview exits `2` before any tab opens when a feature that shares a file
  gives no `lines`, a range names no changed line, or a changed line has no
  feature. The error prints every file it rejects with its changed lines
  numbered the way `lines` takes them, each tagged with the feature it goes
  to now, so list the files first and claim from what it prints.
- zreview groups each feature's files by what kind of file each is, then,
  for code, by what its path says it does: `domain`, `persistence`, `logic`,
  `interfaces`, `surface`, `tests`, `docs`, `config` (with generated files
  and lockfiles), and `other` for a file it does not recognize. Markdown is
  always docs, and a file an entity names is always a domain type. When it
  guesses wrong, `"role": "docs"` on the file's object sets the group.

### Levels in review.json

`purpose` turns the levels on:

```json
{
  "purpose": {
    "subject": "refunds",
    "problem": "A customer who paid twice by mistake has to call support to get the money back.",
    "why": "Support takes about forty such calls a week, and each refund is done by hand.",
    "summary": "How this PR solves the problem, in a sentence or two.",
    "map": {
      "caption": "A refund belongs to a paid order.",
      "entities": [ { "name": "Order", "change": "none" }, { "name": "Refund", "change": "added", "summary": "Money sent back for a paid order." } ],
      "relations": [ { "from": "Refund", "to": "Order", "label": "returns the money of" } ]
    },
    "goals": [ { "id": "G1", "text": "A customer can undo a payment.", "source": "stated", "from": "ticket PAY-12" } ],
    "nonGoals": [ { "id": "N1", "text": "Partial refunds.", "source": "decided", "from": "decision 2" } ],
    "sources": [ { "label": "Ticket PAY-12", "url": "https://…", "read": true } ]
  },
  "architecture": {
    "caption": "The shop asks the payment service for a refund, and the service asks Stripe.",
    "parts": [ { "name": "Shop", "kind": "page", "change": "changed" }, { "name": "Payments", "kind": "service", "change": "added" }, { "name": "Stripe", "kind": "external", "change": "none" } ],
    "calls": [ { "from": "Shop", "to": "Payments", "label": "asks for a refund" }, { "from": "Payments", "to": "Stripe", "label": "refunds the charge" } ],
    "endpoints": [ { "name": "POST /api/refunds", "on": "Payments", "change": "added", "by": ["Shop"], "when": "a customer asks for a refund", "takes": "an order id", "gives": "the refund", "feature": "refund" } ],
    "diagrams": [ { "title": "A refund is paid out", "mermaid": "sequenceDiagram\n  Shop->>Payments: POST /api/refunds: order id\n  Payments->>Stripe: refund the charge\n  Payments-->>Shop: the refund" } ]
  },
  "libraries": [ { "name": "stripe", "version": "17.0.0", "change": "added", "why": "The refund call.", "where": "app/package.json" } ],
  "features": [
    { "id": "refund", "serves": ["G1"],
      "rules": [ { "id": "R1", "text": "A paid order can be refunded once.", "source": "stated", "from": "ticket PAY-12" } ],
      "behaviours": [
        { "id": "B1", "title": "A second refund of the same order is refused", "kind": "error",
          "when": ["the customer asks again"], "then": ["the answer is 409", "no money moves"],
          "checks": ["R1"],
          "evidence": { "by": "test", "file": "src/pay.spec.ts", "name": "refuses a second refund" } } ] }
  ]
}
```

- High asks "Why do we need {subject}?": `problem` is what is wrong or
  missing today and for whom, `why` why it is the right problem to solve,
  each at most 50 words. `summary`, how the PR solves it, opens Mid together
  with `pr.exposure`, who the change reaches, in at most 60 words. A source
  takes a label of at most 12 words and a note of at most 25.
- A PR too small to have goals says `"purpose": { "absent": "why" }` and is
  read on Mid and Low only.
- A review with goals needs `purpose.map` and `architecture`, and the build
  refuses it without them. One with `purpose.absent` has no map, and its
  architecture is optional. Each box has a `name` and a `change`
  (`added`, `changed`, `removed` or `none`); a part also has a `kind`
  (`actor`, `page`, `service`, `store` or `external`). An entity the PR adds
  or changes needs a `summary` and the name a feature's `entities` give it.
  Every arrow joins two boxes and has a label of at most five words, every
  box has an arrow, and each picture takes at most 12 boxes.
- `architecture.endpoints` lists every route, RPC and API operation the PR
  adds, changes or removes, `[]` when none: `on` and `by` name parts, `when`
  takes at most 15 words, `takes` and `gives` at most 10.
  `architecture.diagrams` holds at least one Mermaid diagram with a `title`:
  the sequence of a main path across the parts, or an entity's states.
- Every goal, non-goal and rule says where it comes from. `"source"` is
  `stated` (with `from` naming where), `decided` (the author's call, because
  nothing above settles it) or `inferred` (read off the change, written down
  nowhere). The page asks the reviewer to judge the last two. `flag` is the
  one thing to weigh before signing a statement.
- Nothing floats. `serves` on a feature or a rule lists goal ids, `checks` on
  a behaviour lists rule ids, and one that has neither carries `derived`: why
  it is here though nothing above asks for it.
- `evidence.by` is how a behaviour is known: `test` with the `file` and the
  test's `name` as the diff spells it (`"existing": true` when the test was
  already there), `stand` or `reading` with a `note` of what was seen and
  where, or `none`.
- A behaviour is a `title` that states the outcome, and `kind` (`main`,
  `edge` or `error`). `given`, `when` and `then` are optional lists of steps:
  write a line only where it says more than the title. zreview refuses a
  `given` that sets nothing up ("a customer") and steps that only repeat the
  title.
- A behaviour can carry `screenshots` of its own, `{ "before", "after",
  "caption" }` with either image or both, for a case that is hard to picture
  from words: an error, an empty state, a layout at its limit. The caption
  says what the capture shows of that case. The feature's own `screenshots`
  stay the before and after of its main path, and are read at Mid.
- `libraries` lists what the PR adds, upgrades or removes, `[]` when none.
  When a package manifest changed and nothing is listed, `librariesNote` says
  why.
- Each level has a size it may not outgrow: 5 goals and 5 non-goals of 30
  words, 7 rules of 35 words per feature, 10 behaviours per feature with a
  14-word title and at most 7 steps of 25 words.

A problem in the levels is exit `2` naming each one, before any tab opens.

## Screenshots

The page carries its own images as base64, so nothing is uploaded and private
repositories need no attachment step. Each shot is re-encoded through `sips`
(macOS) to JPEG and downscaled only if wider than `--max-width`. The cap is on
width: phones top out near 1290 px, so at 1200 every phone capture keeps its
native width and only tablet and desktop captures shrink. The re-encode is kept
only when it is smaller than the original — flat UI usually compresses better
as PNG. Nothing is ever upscaled. A real phone screen inlines at roughly 100 KB.

## Layout

```
src/cli.ts        the contract: flags, stdout, exit codes
src/serve.ts      localhost server; resolves on Submit or tab close
src/build.ts      review.json → HTML; diff parsing; screenshot inlining
src/diagrams.ts   parses each diagram with the Mermaid the page renders it with
src/groups.ts     which reading-order group a file goes in
src/update.ts     the build an install runs, and whether it is behind
src/page/         index.html, style.css, app.js — inlined into one file at build
skill/SKILL.md    the agent skill; install.sh links it into ~/.claude/skills
```

`bun test` runs the tests: the file grouping against a table of real paths,
and the rules for which feature a changed line belongs to. A file that lands
in the wrong group is a new row in `src/groups.test.ts`.

Bun, plus one dependency: Mermaid, to check the diagrams. MIT.
