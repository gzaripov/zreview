// Turn review.json into one self-contained HTML page.
//
// Screenshots are re-encoded through sips (macOS) to JPEG and downscaled only
// when wider than maxWidth. The cap is on width: phones top out near 1290 px,
// so at 1200 every phone capture keeps its native width and only tablet and
// desktop captures shrink. The re-encode is kept only when it is smaller than
// the original or the image was downscaled, because flat UI usually compresses
// better as PNG. Nothing is upscaled.

import { $ } from "bun";
import { createHash, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { diagramError, mermaidVersion } from "./diagrams.ts";
import { GROUP_KEYS, GROUPS, groupOf, isGroup } from "./groups.ts";
import { drawLens, isLensDoc, loadLens, type Drawn, type GraphDoc } from "./lens.ts";
import { alignment, diffProblems, findings, isLayered, levelProblems, type Alignment, type Architecture, type Behaviour, type Library, type Purpose, type Rule } from "./levels.ts";

export type Shots = { before?: string; after?: string; caption?: string; before_src?: string; after_src?: string };
export type DiffLine = { t: " " | "+" | "-"; old?: number; new?: number; text: string };
export type Hunk = { header: string; lines: DiffLine[] };
export type FileDiff = { path: string; hunks: Hunk[]; add: number; del: number; status?: string };
export type FileRef = {
  path: string; url: string; lines?: (string | number)[]; phrases?: string[]; role?: string; group?: string;
  own?: { new: number[]; old: number[] };
  hunks?: Hunk[]; add?: number; del?: number; status?: string; text?: { before: string; after: string };
};
/** A field is what an entity consists of; an operation is what you can do with it. Both carry the reasoning, not just the type. */
export type Part = { name: string; type?: string; meaning: string; why?: string; change?: "added" | "changed" | "removed" };
export type Entity = {
  name: string; kind?: string; change: "added" | "changed" | "renamed" | "removed";
  from?: string; summary: string; why?: string; file?: string; label?: string;
  fields?: Part[]; operations?: Part[];
  /** A serialized instance. An object is pretty-printed as JSON; a string is shown verbatim. Kept for old review.json files; prefer `examples`. */
  example?: unknown;
  /** Serialized instances: a default that covers most fields first, then edge cases. Shown as tabs in a read-only editor.
   *  Required — an entity nobody showed an instance of is a declaration, not a domain type. `example` satisfies it too; loadReview enforces this. */
  examples?: { title: string; note?: string; lang?: string; value: unknown }[];
};
export type Feature = {
  id: string; title: string; scenario: string; description: string;
  entities?: Entity[];
  diagrams?: { title?: string; mermaid: string; from?: string }[];
  lens?: string[];
  screenshots?: Shots | null;
  files?: (string | FileRef)[];
  tested?: string;
  serves?: string[]; derived?: string;
  rules?: Rule[];
  behaviours?: Behaviour[];
};
export type Review = {
  /** Names this review's state across runs. Set it on the plan and keep it, and the decisions made on the
   *  plan follow the PR that implements it. Without one the key is the PR number, or the title while there
   *  is no number — which breaks the moment the title is reworded. */
  id?: string;
  /** A plan review: the features are what will be shipped, and no code exists yet. Features carry no files,
   *  and `pr.number`, `pr.url` and `pr.head` may be missing because the branch is not there either. */
  plan?: boolean;
  pr: { repo: string; number?: number; url?: string; title: string; base?: string; head?: string; exposure?: string };
  features: Feature[];
  groups?: typeof GROUPS;
  purpose?: Purpose;
  lens?: string | GraphDoc | Drawn;
  architecture?: Architecture;
  libraries?: Library[]; librariesNote?: string;
  alignment?: Alignment;
};
export type BuildOptions = {
  maxWidth: number; quality: number; served: boolean; diffText?: string; plan?: boolean; build?: string;
  headText?: (path: string) => Promise<string | undefined>;
};

/** Parse a unified diff (git / `gh pr diff`) into per-file hunks with old and new line numbers. */
export function parseUnifiedDiff(text: string): Map<string, FileDiff> {
  const files = new Map<string, FileDiff>();
  let file: FileDiff | null = null;
  let hunk: Hunk | null = null;
  let oldNo = 0, newNo = 0;
  for (const raw of text.split("\n")) {
    if (raw.startsWith("diff --git ")) {
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(raw);
      file = { path: m ? m[2] : raw.slice(11), hunks: [], add: 0, del: 0 };
      files.set(file.path, file);
      hunk = null;
      continue;
    }
    if (!file) continue;
    if (/^(new file|deleted file|rename to|Binary files)/.test(raw)) {
      file.status = raw.startsWith("new") ? "added" : raw.startsWith("deleted") ? "deleted" : raw.startsWith("rename") ? "renamed" : "binary";
      continue;
    }
    const at = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (at) { oldNo = +at[1]; newNo = +at[2]; hunk = { header: raw, lines: [] }; file.hunks.push(hunk); continue; }
    if (!hunk || raw.startsWith("\\")) continue;
    const t = raw[0], body = raw.slice(1);
    if (t === "+") { hunk.lines.push({ t, new: newNo++, text: body }); file.add++; }
    else if (t === "-") { hunk.lines.push({ t, old: oldNo++, text: body }); file.del++; }
    else if (t === " " || raw === "") { hunk.lines.push({ t: " ", old: oldNo++, new: newNo++, text: body }); }
  }
  return files;
}

export class ReviewError extends Error {}

type Span = { side: "new" | "old"; from: number; to: number; raw: string };
type Listing = { feature: Feature; ref: FileRef; spans?: Span[] };
export type Ownership = { owners: Map<string, Map<DiffLine, string[]>>; problems: string[]; rejected: Set<string> };

export const CLAIM_RULES =
  `When several features list a file, each says which of its changed lines are its own: "lines": ["550-558", "587", "old:45"], ` +
  `numbered as they are at pr.head, with old:N for a removed line. Every changed line needs a feature, and a line may have two. ` +
  `A removed line goes with the lines added in its place when those all belong to the same features; claim it with old:N ` +
  `when they do not, or to give it to another feature. When features share a line, such as one Markdown paragraph, ` +
  `"phrases": ["…"] names the words of it this feature changed.`;

function spanOf(raw: unknown): Span | null {
  const m = /^(old:)?(\d+)(?:-(\d+))?$/.exec(String(raw).replace(/\s/g, ""));
  if (!m) return null;
  const from = Number(m[2]), to = Number(m[3] ?? m[2]);
  return from > 0 && to >= from ? { side: m[1] ? "old" : "new", from, to, raw: String(raw) } : null;
}

const lineNo = (l: DiffLine) => (l.t === "+" ? l.new! : l.old!);
const lineName = (l: DiffLine) => (l.t === "+" ? String(l.new) : `old:${l.old}`);

function changeBlocks(diff: FileDiff): DiffLine[][] {
  const blocks: DiffLine[][] = [];
  for (const h of diff.hunks) {
    let run: DiffLine[] = [];
    for (const l of h.lines) {
      if (l.t !== " ") { run.push(l); continue; }
      if (run.length) blocks.push(run);
      run = [];
    }
    if (run.length) blocks.push(run);
  }
  return blocks;
}

function lineRuns(lines: DiffLine[]): string {
  const runs: DiffLine[][] = [];
  for (const l of lines) {
    const run = runs.at(-1), last = run?.at(-1);
    if (run && last && last.t === l.t && lineNo(l) === lineNo(last) + 1) run.push(l);
    else runs.push([l]);
  }
  const names = runs.map((run) => (run.length > 1 ? `${lineName(run[0]!)}-${lineNo(run.at(-1)!)}` : lineName(run[0]!)));
  return names.length > 10 ? `${names.slice(0, 10).join(", ")} and ${names.length - 10} more` : names.join(", ");
}

export function numberedLines(path: string, diff: FileDiff, owners?: Map<DiffLine, string[]>): string {
  const blocks = changeBlocks(diff).map((block) => block.map((l) => {
    const who = owners ? `[${owners.get(l)?.join(", ") || "unclaimed"}] ` : "";
    return `  ${lineName(l).padEnd(10)} ${l.t} ${who}${l.text.replaceAll("\t", "  ")}`;
  }).join("\n"));
  return `${path}\n${blocks.join("\n\n")}`;
}

const sameSet = <T>(a: Set<T>, b: Set<T>) => a.size === b.size && [...a].every((x) => b.has(x));
const plain = (s: string) => s.replace(/[`*_]/g, "").replace(/\s+/g, " ").trim();

export function resolveOwnership(features: Feature[], diffs: Map<string, FileDiff>): Ownership {
  const problems: string[] = [];
  const rejected = new Set<string>();
  const reject = (path: string, problem: string) => { problems.push(problem); if (diffs.get(path)?.hunks.length) rejected.add(path); };
  const byPath = new Map<string, Listing[]>();
  for (const feature of features) {
    for (const ref of (feature.files ?? []) as FileRef[]) {
      const listing: Listing = { feature, ref };
      if (ref.lines !== undefined) {
        listing.spans = [];
        if (!Array.isArray(ref.lines) || !ref.lines.length) {
          reject(ref.path, `feature ${feature.id}, ${ref.path}: "lines" must list at least one line or range, like ["550-558", "587", "old:45"]`);
        }
        for (const raw of Array.isArray(ref.lines) ? ref.lines : []) {
          const span = spanOf(raw);
          if (span) listing.spans.push(span);
          else reject(ref.path, `feature ${feature.id}, ${ref.path}: ${JSON.stringify(raw)} is not a line or a range — write "550", "550-558", or "old:45" for a removed line`);
        }
      }
      const same = byPath.get(ref.path);
      if (same) same.push(listing);
      else byPath.set(ref.path, [listing]);
    }
  }

  const owners = new Map<string, Map<DiffLine, string[]>>();
  for (const [path, listings] of byPath) {
    const diff = diffs.get(path);
    if (!diff?.hunks.length) continue;
    const changed = diff.hunks.flatMap((h) => h.lines.filter((l) => l.t !== " "));
    const checkPhrases = (x: Listing, mine: DiffLine[]) => {
      const phrases = x.ref.phrases;
      if (phrases === undefined) return;
      if (!Array.isArray(phrases) || phrases.some((p) => typeof p !== "string" || !plain(p))) {
        reject(path, `feature ${x.feature.id}, ${path}: "phrases" must list the words this feature changed, as strings`);
        return;
      }
      for (const phrase of phrases) {
        if (!mine.some((l) => plain(l.text).includes(plain(phrase)))) {
          reject(path, `feature ${x.feature.id}, ${path}: phrase ${JSON.stringify(phrase)} is in none of the changed lines this feature claims`);
        }
      }
    };
    if (listings.length === 1 && !listings[0]!.spans) {
      owners.set(path, new Map(changed.map((l) => [l, [listings[0]!.feature.id]])));
      checkPhrases(listings[0]!, changed);
      continue;
    }
    const silent = listings.filter((x) => !x.spans);
    if (silent.length) {
      reject(path, `${path}: listed by ${listings.length} features, and ${silent.map((x) => x.feature.id).join(", ")} ${silent.length === 1 ? "gives" : "give"} no "lines"`);
    }

    const own = new Map<DiffLine, Set<Listing>>();
    const give = (l: DiffLine, x: Listing) => {
      const set = own.get(l);
      if (set) set.add(x);
      else own.set(l, new Set([x]));
    };
    for (const x of listings) {
      for (const span of x.spans ?? []) {
        const hit = changed.filter((l) => (l.t === "+" ? "new" : "old") === span.side && lineNo(l) >= span.from && lineNo(l) <= span.to);
        if (!hit.length) reject(path, `feature ${x.feature.id}, ${path}: "${span.raw}" names no ${span.side === "new" ? "added" : "removed"} line`);
        for (const l of hit) give(l, x);
      }
    }
    for (const block of changeBlocks(diff)) {
      const added = block.filter((l) => l.t === "+").map((l) => own.get(l));
      const first = added[0];
      if (!first || !added.every((set) => set && sameSet(set, first))) continue;
      for (const l of block) if (l.t === "-" && !own.has(l)) for (const x of first) give(l, x);
    }

    const unclaimed = changed.filter((l) => !own.has(l));
    if (unclaimed.length && !silent.length) reject(path, `${path}: no feature claims ${lineRuns(unclaimed)}`);
    for (const x of listings) {
      const mine = changed.filter((l) => own.get(l)?.has(x));
      checkPhrases(x, mine);
      x.ref.own = {
        new: mine.filter((l) => l.t === "+").map((l) => l.new!),
        old: mine.filter((l) => l.t === "-").map((l) => l.old!),
      };
    }
    owners.set(path, new Map(changed.map((l) => [l, [...(own.get(l) ?? [])].map((x) => x.feature.id)])));
  }
  return { owners, problems, rejected };
}

export const isMarkdown = (path: string) => /\.(md|markdown|mdx)$/i.test(path);

/** JSON to put inside a <script>. Every `<` is escaped: `</script` would end the element early, and `<!--`
 *  followed by `<script` would hide the element's own `</script>` from the HTML parser. JSON.parse and JS
 *  both read `\u003c` back as `<`. */
export const inlineJson = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");
const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

export function beforeAndAfter(after: string, hunks: Hunk[]): { before: string; after: string } | undefined {
  const next = after.split("\n"), prev: string[] = [], last = hunks.at(-1)?.lines.at(-1);
  let at = 0;
  for (const h of hunks) {
    const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(h.header);
    if (!m) return undefined;
    const start = m[2] === "0" ? Number(m[1]) : Number(m[1]) - 1;
    if (start < at) return undefined;
    prev.push(...next.slice(at, start));
    at = start;
    for (const l of h.lines) {
      if (l === last && l.t === " " && l.text === "" && next[at] !== "") break;
      if (l.t !== "+") prev.push(l.text);
      if (l.t !== "-") { if (next[at] !== l.text) return undefined; at++; }
    }
  }
  prev.push(...next.slice(at));
  return { before: prev.join("\n"), after };
}

/** At most `n` calls of `fn` in flight. A finishing call hands its slot straight to the next waiting one. */
function limited<A extends unknown[], R>(n: number, fn: (...args: A) => Promise<R>): (...args: A) => Promise<R> {
  let active = 0;
  const waiting: (() => void)[] = [];
  return async (...args) => {
    if (active < n) active++;
    else await new Promise<void>((go) => waiting.push(go));
    try { return await fn(...args); }
    finally { const next = waiting.shift(); if (next) next(); else active--; }
  };
}

async function markdownText(ref: FileRef, headText: BuildOptions["headText"]): Promise<FileRef["text"]> {
  const side = (skip: string) => ref.hunks!.flatMap((h) => h.lines.filter((l) => l.t !== skip).map((l) => l.text)).join("\n");
  if (ref.status === "added") return { before: "", after: side("-") };
  if (ref.status === "deleted") return { before: side("+"), after: "" };
  const after = await headText?.(ref.path);
  return after === undefined ? undefined : beforeAndAfter(after, ref.hunks!);
}

async function pixelWidth(path: string): Promise<number | null> {
  const out = await $`sips -g pixelWidth ${path}`.quiet().nothrow();
  const m = /pixelWidth:\s*(\d+)/.exec(out.stdout.toString());
  return m ? Number(m[1]) : null;
}

async function reencode(path: string, maxWidth: number, quality: number): Promise<{ bytes: Uint8Array; downscaled: boolean } | null> {
  if (!(await Bun.which("sips"))) return null;
  const width = await pixelWidth(path);
  const downscaled = !!width && width > maxWidth;
  const resize = downscaled ? ["--resampleWidth", String(maxWidth)] : [];
  const out = join(tmpdir(), `zreview-${randomUUID()}.jpg`);
  const r = await $`sips ${resize} -s format jpeg -s formatOptions ${quality} ${path} --out ${out}`.quiet().nothrow();
  const file = Bun.file(out);
  if (r.exitCode !== 0 || !(await file.exists()) || file.size === 0) return null;
  return { bytes: new Uint8Array(await file.arrayBuffer()), downscaled };
}

async function dataUri(rel: string, base: string, opts: BuildOptions, log: string[]): Promise<string> {
  const path = isAbsolute(rel) ? rel : resolve(base, rel);
  const original = Bun.file(path);
  if (!(await original.exists())) throw new ReviewError(`screenshot not found: ${path}`);
  const raw = new Uint8Array(await original.arrayBuffer());
  const encoded = opts.maxWidth > 0 ? await reencode(path, opts.maxWidth, opts.quality) : null;
  const use = encoded && (encoded.downscaled || encoded.bytes.length < raw.length)
    ? { bytes: encoded.bytes, mime: "image/jpeg" }
    : { bytes: raw, mime: original.type || "image/png" };
  log.push(`${rel}: ${Math.round(raw.length / 1024)} KB -> ${Math.round(use.bytes.length / 1024)} KB (${use.mime.slice(6)})`);
  return `data:${use.mime};base64,${Buffer.from(use.bytes).toString("base64")}`;
}

const fileLink = (pr: Review["pr"], path: string) =>
  ({ path, url: `${pr.url}/files#diff-${createHash("sha256").update(path).digest("hex")}` });

export async function loadReview(path: string, forcePlan = false): Promise<Review> {
  const file = Bun.file(path);
  if (!(await file.exists())) throw new ReviewError(`not found: ${path}`);
  let review: Review;
  try { review = await file.json(); } catch (e) { throw new ReviewError(`${path}: not valid JSON (${(e as Error).message})`); }
  if (forcePlan) review.plan = true;               // `zreview plan` / `zplan`, whatever the file says
  // A plan has no branch to name, so it needs only somewhere to put it and something to call it.
  const required = review.plan ? (["repo", "title"] as const) : (["repo", "number", "url", "title", "base", "head"] as const);
  for (const key of required) {
    if (!(key in (review.pr ?? {}))) throw new ReviewError(`${path}: pr.${key} is required${review.plan ? " even in a plan" : ""}`);
  }
  if (review.lens !== undefined) {
    const loaded: { doc?: GraphDoc; problems: string[] } = isLayered(review) ? await loadLens(review.lens, dirname(resolve(path))) : { problems: [`lens: only a review with levels draws one — add "purpose"`] };
    if (loaded.problems.length) throw new ReviewError(`${path}: ${loaded.problems.length} problem${loaded.problems.length === 1 ? "" : "s"} in the lens document:\n  ${loaded.problems.join("\n  ")}`);
    review.lens = loaded.doc;
  }
  const problems: string[] = [];
  const checkDiagram = async (where: string, d: { mermaid?: unknown } | undefined) => {
    if (typeof d?.mermaid !== "string" || !d.mermaid.trim()) { problems.push(`${where}: needs mermaid, the diagram source`); return; }
    const error = await diagramError(d.mermaid).catch((e: Error) => {
      throw new ReviewError(`${path}: cannot check the diagrams — ${e.message}`);
    });
    if (error) problems.push(`${where}: Mermaid ${mermaidVersion} cannot parse it — ${error.replaceAll("\n", "\n    ")}`);
  };
  for (const f of review.features ?? []) {
    for (const key of ["id", "title", "scenario", "description"] as const) {
      if (!(key in f)) throw new ReviewError(`${path}: feature ${f.id ?? "?"} lacks ${key}`);
    }
    if (review.plan && (f.files ?? []).length) {
      problems.push(`feature ${f.id}: a plan lists no files — use \`zreview review\` (and drop "plan": true) now that the code exists`);
    }
    for (const [i, file] of (f.files ?? []).entries()) {
      if (typeof file !== "string" && typeof file?.path !== "string") {
        problems.push(`feature ${f.id} file ${i + 1}: a path, or { "path": …, "lines": [ … ] }`);
      } else if (typeof file !== "string" && file.role !== undefined && !isGroup(file.role)) {
        problems.push(`feature ${f.id}, ${file.path}: role ${JSON.stringify(file.role)} is not one of ${GROUP_KEYS.join(", ")}`);
      }
    }
    for (const e of f.entities ?? []) {
      const where = `feature ${f.id} entity ${e.name ?? "?"}`;
      // An entity with no instance is a declaration, not a domain type: the reviewer cannot picture what it holds.
      if (!e.examples?.length && e.example === undefined) {
        problems.push(`${where}: needs examples — a default filling most fields, then the edge cases worth looking at`);
        continue;
      }
      (e.examples ?? []).forEach((x, i) => {
        if (!x || typeof x !== "object") problems.push(`${where} example ${i + 1}: must be an object with a title and a value`);
        else if (!x.title) problems.push(`${where} example ${i + 1}: needs a title naming the case it shows`);
        else if (!("value" in x)) problems.push(`${where} example ${x.title}: needs a value, the serialized instance`);
      });
    }
    for (const [i, d] of (f.diagrams ?? []).entries()) await checkDiagram(`feature ${f.id} diagram ${d?.title || i + 1}`, d);
  }
  if (problems.length) throw new ReviewError(`${path}: ${problems.length} problem${problems.length === 1 ? "" : "s"} in the features:\n  ${problems.join("\n  ")}`);
  const levels = levelProblems(review);
  if (levels.length) throw new ReviewError(`${path}: ${levels.length} problem${levels.length === 1 ? "" : "s"} in the levels:\n  ${levels.join("\n  ")}`);
  return review;
}
export async function buildHtml(reviewPath: string, opts: BuildOptions): Promise<{ html: string; review: Review; log: string[] }> {
  const review = await loadReview(reviewPath, opts.plan);
  const base = dirname(resolve(reviewPath));
  const log: string[] = [];
  const diffs = opts.diffText ? parseUnifiedDiff(opts.diffText) : null;
  const claimed = new Set<string>();
  for (const f of review.features ?? []) {
    f.files = (f.files ?? []).map((p) => (typeof p === "string" ? fileLink(review.pr, p) : { ...fileLink(review.pr, p.path), ...p }));
    const entityFiles = new Set((f.entities ?? []).map((e) => e.file).filter((p): p is string => !!p));
    for (const ref of f.files as FileRef[]) {
      ref.group = ref.role ?? groupOf(ref.path, entityFiles);
      claimed.add(ref.path);
      const d = diffs?.get(ref.path);
      if (d) Object.assign(ref, { hunks: d.hunks, add: d.add, del: d.del, status: d.status });
    }
    for (const shots of [f.screenshots, ...(f.behaviours ?? []).map((b) => b.screenshots)]) {
      if (shots?.before) shots.before_src = await dataUri(shots.before, base, opts, log);
      if (shots?.after) shots.after_src = await dataUri(shots.after, base, opts, log);
    }
  }
  if (diffs) {
    const unclaimed = [...diffs.keys()].filter((p) => !claimed.has(p)).sort();
    const missing = [...claimed].filter((p) => !diffs.has(p)).sort();
    const ownership = resolveOwnership(review.features, diffs);
    const problems = [
      ...unclaimed.map((p) => `${p}: changed in the PR but no feature lists it`),
      ...missing.map((p) => `${p}: listed by a feature but not changed in the PR`),
      ...ownership.problems,
    ];
    if (problems.length) {
      const listing = [...ownership.rejected].map((p) => numberedLines(p, diffs.get(p)!, ownership.owners.get(p))).join("\n\n");
      throw new ReviewError(`${reviewPath}: ${problems.length} problem${problems.length === 1 ? "" : "s"} with what the features claim of the PR:\n  ${problems.join("\n  ")}` +
        (ownership.problems.length ? `\n\n${CLAIM_RULES}` : "") +
        (listing ? `\n\nThe changed lines of ${ownership.rejected.size === 1 ? "that file" : "those files"}, numbered the way "lines" takes them, ` +
          `with the feature each goes to now:\n\n${listing}` : ""));
    }
    const evidence = diffProblems(review, diffs);
    if (evidence.length) {
      throw new ReviewError(`${reviewPath}: ${evidence.length} problem${evidence.length === 1 ? "" : "s"} with what the levels say of the PR:\n  ${evidence.join("\n  ")}`);
    }
  } else if (review.features.some((f) => (f.files as FileRef[]).some((ref) => ref.lines))) {
    log.push(`no diff, so the files' "lines" are not checked and every file shows as a link`);
  }
  if ("purpose" in review) {
    review.alignment = alignment(review, diffs);
    log.push(...findings(review, review.alignment));
    if (!diffs) log.push(`no diff, so the tests the behaviours name are not checked against it`);
  }
  const texts = new Map<string, Promise<FileRef["text"]>>();
  // A docs PR can change hundreds of Markdown files: fetch six at a time, not one gh process for each at once.
  const headText = opts.headText && limited(6, opts.headText);
  await Promise.all(review.features.flatMap((f) => (f.files as FileRef[]).map(async (ref) => {
    if (!ref.hunks?.length || !isMarkdown(ref.path)) return;
    if (!texts.has(ref.path)) texts.set(ref.path, markdownText(ref, headText));
    ref.text = await texts.get(ref.path);
    if (!ref.text) log.push(`${ref.path}: no whole file to render at ${review.pr.head}, so the page shows its source diff`);
  })));
  if (isLensDoc(review.lens)) review.lens = drawLens(review.lens, new Set(review.features.flatMap((f) => f.lens ?? [])));
  review.groups = GROUPS;
  const payload = inlineJson(review);
  const page = join(import.meta.dir, "page");
  const [index, style, app] = await Promise.all(
    ["index.html", "style.css", "app.js"].map((name) => Bun.file(join(page, name)).text()),
  );
  // One pass over index.html: what goes in for one placeholder is never read as another, whatever the diff
  // quotes. A served page gets a marker for its state that only this build knows; serve() fills it in on
  // every request, so a reload shows what the reviewer has done rather than what existed at startup.
  const stateSlot = opts.served ? `__STATE_${randomUUID().replaceAll("-", "")}__` : "null";
  const title = review.plan ? `Plan: ${review.pr.repo} — ${review.pr.title}` : `Review: ${review.pr.repo}#${review.pr.number}`;
  const values: Record<string, string> = {
    TITLE: escapeHtml(title), MERMAID: mermaidVersion, STYLE: style, SERVED: String(opts.served),
    STATE: stateSlot, REVIEW_JSON: payload, APP: app, BUILD: escapeHtml(opts.build ?? ""),
  };
  const html = index.replace(/__(TITLE|MERMAID|STYLE|SERVED|STATE|REVIEW_JSON|APP|BUILD)__/g, (_, key: string) => values[key]!);
  return { html, review, log, stateSlot };
}
