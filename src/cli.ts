#!/usr/bin/env bun
// zreview — review a pull request one feature at a time.
//
//   zreview plan   <plan.json>   [same options as review]   — or: zplan <plan.json>
//   zreview review <review.json> [--json] [--require-approval] [--result-file <path>]
//                                [--no-open] [--port <n>] [--timeout <seconds>] [--fresh]
//                                [--max-width <px>] [--quality <n>] [--no-reencode]
//   zreview build  <review.json> [-o <review.html>] [--max-width <px>] [--quality <n>] [--no-reencode]
//
// `review` serves the page on localhost, opens it, and blocks until the reviewer
// submits. `plan` is the same page before any code exists. The decision goes to stdout: the Markdown summary
// by default, one JSON record with --json. Exit 0 unless --require-approval,
// which makes the exit code carry the outcome: 0 approved, 1 anything else.
// Exit 2 means zreview itself could not run: bad input, missing file,
// unwritable result file.

import { parseArgs } from "node:util";
import { link, stat, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { $ } from "bun";
import { buildHtml, loadReview, ReviewError } from "./build.ts";
import { serve, type Outcome } from "./serve.ts";
import { loadState, statePath } from "./state.ts";
import { behind, buildId, home } from "./update.ts";

const USAGE = `zreview — review a pull request one feature at a time

  zreview plan   <plan.json>   [same options as review]   — or: zplan <plan.json>
  zreview review <review.json> [--json] [--require-approval] [--result-file <path>]
                               [--no-open] [--port <n>] [--timeout <seconds>] [--fresh]
  zreview build  <review.json> [-o <review.html>]
  zreview update                pull the latest zreview and reinstall it
  zreview --version

  both: [--max-width <px>] [--quality <n>] [--no-reencode]

plan    the features before any code: no files, no diff, no branch needed.
        Keep the same "id" in the file and the decisions follow the PR that
        implements it, with the reworked spec marked when you review the code.
review  serves the page, opens it, blocks until Submit, prints the decision
        Submit is the only thing that ends it: reloading or closing the tab does
        not, because the state is on disk — re-run and carry on. With no Submit
        it waits 6 h, then returns what was decided. --timeout 0 waits forever.
        decisions, comments and viewed files persist per PR under ~/.local/state/zreview;
        --fresh starts over
build   writes a self-contained review.html and exits
update  re-runs install.sh: pulls this checkout, installs, relinks the CLI and the skill.
        review and plan say once a day when this install is behind its upstream;
        ZREVIEW_NO_UPDATE_CHECK=1 turns that off

stdout  the Markdown summary; one JSON record with --json; nothing when dismissed
exit    0 always, unless --require-approval: 0 approved, 1 otherwise. 2 = could not run`;

function die(message: string, code = 2): never {
  console.error(message);
  process.exit(code);
}

/** Refuse before a browser opens: an existing result file or a missing directory is a usage error, not a review outcome. */
async function checkResultPath(path: string) {
  if (await Bun.file(path).exists()) die(`--result-file ${path} already exists; refusing to overwrite`);
  const dir = dirname(path);
  if (!(await stat(dir).catch(() => null))?.isDirectory()) die(`--result-file: directory does not exist: ${dir}`);
}

/** Atomic and no-clobber. The record is written fully to a temp file, then hard-linked into place; link() refuses an existing path. */
async function writeResult(path: string, outcome: Outcome): Promise<boolean> {
  const tmp = `${path}.${process.pid}.tmp`;
  await Bun.write(tmp, JSON.stringify(outcome, null, 2));
  try {
    await link(tmp, path);
  } catch (e) {
    await unlink(tmp).catch(() => {});
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    console.error(`--result-file ${path} appeared during the review; not overwriting. The record is on stdout.`);
    return false;
  }
  await unlink(tmp);
  return true;
}

/** --diff <file>, else `gh pr diff`, else no diff. A missing diff degrades the page; it must not block the review. */
async function loadDiff(path: string | undefined, repo: string, number: number): Promise<string | undefined> {
  if (path) {
    const f = Bun.file(path);
    if (!(await f.exists())) die(`--diff: not found: ${path}`);
    return f.text();
  }
  if (!(await Bun.which("gh"))) { console.error("zreview: gh not on PATH, reviewing without the diff (pass --diff <file>)"); return undefined; }
  const r = await $`gh pr diff ${number} --repo ${repo}`.quiet().nothrow();
  if (r.exitCode !== 0) { console.error(`zreview: gh pr diff failed, reviewing without the diff: ${r.stderr.toString().trim()}`); return undefined; }
  return r.stdout.toString();
}

async function headText(repo: string, head: string, path: string): Promise<string | undefined> {
  const route = `repos/${repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}?ref=${encodeURIComponent(head)}`;
  const r = await $`gh api -H ${"Accept: application/vnd.github.raw+json"} ${route}`.quiet().nothrow();
  return r.exitCode === 0 ? r.stdout.toString() : undefined;
}
const argv = process.argv.slice(2);   // process.argv, not Bun.argv: the zplan shim prepends its command
if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") { console.log(USAGE); process.exit(0); }
if (argv[0] === "--version" || argv[0] === "-v") { console.log(`zreview ${await buildId()}`); process.exit(0); }
if (argv[0] === "update") {
  const run = Bun.spawnSync(["bash", join(home, "install.sh")], { env: { ...process.env, ZREVIEW_SRC: home }, stdout: "inherit", stderr: "inherit" });
  process.exit(run.exitCode ?? 1);
}

const command = ["review", "build", "plan"].includes(argv[0]) ? argv.shift()! : "review";
const parsed = (() => { try { return parseArgs({
  args: argv,
  options: {
    out: { type: "string", short: "o", default: "review.html" },
    json: { type: "boolean", default: false },
    "require-approval": { type: "boolean", default: false },
    "result-file": { type: "string" },
    "no-open": { type: "boolean", default: false },
    port: { type: "string", default: "0" },
    timeout: { type: "string", default: "21600" },
    "max-width": { type: "string", default: "1200" },
    quality: { type: "string", default: "82" },
    "no-reencode": { type: "boolean", default: false },
    diff: { type: "string" },
    fresh: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
  allowPositionals: true,
}); } catch (e) { die(`${(e as Error).message}\n\n${USAGE}`); } })();
const { values: opt, positionals } = parsed;
if (opt.help) { console.log(USAGE); process.exit(0); }
const src = positionals[0] ?? die(USAGE);
if (opt["result-file"]) await checkResultPath(opt["result-file"]);

try {
  const loaded = await loadReview(src, command === "plan");
  const pr = loaded.pr;
  if (loaded.plan) console.error("zreview: plan review — no code yet, so no diff. Run `zreview review` with the files once it is built.");
  const state = opt.fresh ? null : await loadState(loaded);
  if (state) console.error(`zreview: resuming from ${statePath(loaded)} (--fresh to start over)`);
  const build = await buildId();
  if (command !== "build") {
    behind().then((b) => b && console.error(`zreview: this install is ${b.count} commit${b.count === 1 ? "" : "s"} behind ${b.upstream}; run \`zreview update\` to get ${b.count === 1 ? "it" : "them"}`)).catch(() => {});
  }
  const built = await buildHtml(src, {
    build,
    maxWidth: opt["no-reencode"] ? 0 : Number(opt["max-width"]),
    quality: Number(opt.quality),
    served: command !== "build",
    plan: command === "plan",
    diffText: loaded.plan ? undefined : await loadDiff(opt.diff, pr.repo, pr.number!),
    headText: !loaded.plan && pr.head && Bun.which("gh") ? (path) => headText(pr.repo, pr.head!, path) : undefined,
  });

  if (command === "build") {
    await Bun.write(opt.out, built.html);
    const feats = built.review.features;
    const lensViews = typeof built.review.lens === "object" && "views" in built.review.lens ? Object.keys(built.review.lens.views).length : 0;
    console.error(`wrote ${opt.out} (${Math.round(Bun.file(opt.out).size / 1024)} KB): ${feats.length} features, ` +
      `${feats.filter((f) => f.screenshots).length} with screenshots, ${feats.reduce((n, f) => n + (f.diagrams?.length ?? 0), 0)} diagrams` +
      (lensViews ? `, ${lensViews} lens views` : ""));
    for (const line of built.log) console.error(`  ${line}`);
    process.exit(0);
  }

  const outcome = await serve(built.html, built.review, {
    port: Number(opt.port),
    open: !opt["no-open"],
    timeoutSeconds: Number(opt.timeout) || undefined,      // --timeout 0 waits forever
    persist: true,
    initialState: state,
    stateSlot: built.stateSlot,
    build,
  });

  if (opt.json) console.log(JSON.stringify(outcome));
  else if (outcome.decision === "dismissed") console.error("zreview: no review submitted");
  else console.log(outcome.summary);

  // The reviewer is waiting to see the rework, and re-running is the only way to hand it back.
  if (outcome.decision === "changes" || outcome.decision === "incomplete") {
    console.error(`zreview: make the fixes, then run this again to hand them back:\n  zreview review ${src}` +
      `${opt.diff ? ` --diff ${opt.diff}` : ""}\nThe decisions and comments resume, and the files you reworked show as updated.`);
  }

  const written = opt["result-file"] ? await writeResult(opt["result-file"], outcome) : true;
  if (!written) process.exit(2);
  process.exit(opt["require-approval"] && outcome.decision !== "approved" ? 1 : 0);
} catch (e) {
  if (e instanceof ReviewError) die(e.message);
  throw e;
}
