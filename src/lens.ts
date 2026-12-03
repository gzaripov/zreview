import { createHash } from "node:crypto";
import { isAbsolute, resolve } from "node:path";
import { safeParseGraphDoc, type GraphDoc, type View } from "@coldtea/pr-lens-schema";
import { render, renderWalkthroughEmbed, resolveScope, walkthroughRefusal } from "@coldtea/pr-lens-renderer";

export type { GraphDoc };
export type Placed = { view: View; top: boolean };
export type Drawn = {
  top: string[];
  views: Record<string, { title: string; summary?: string; lens: View["lens"]; top: boolean; width: number; height: number; hash: string; tables: { label: string; delta: string; summary?: string }[] }>;
  walk: { width: number; height: number; hash: string; steps: number } | null;
  nodes: Record<string, string>;
  art: string;
};

const THEMES = ["light", "dark"] as const;
const digest = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 16);

export const placedViews = (views: readonly View[], top = true): Placed[] =>
  views.flatMap((view) => [{ view, top }, ...placedViews(view.children ?? [], false)]);

export const isLensDoc = (value: unknown): value is GraphDoc =>
  !!value && typeof value === "object" && (value as { kind?: unknown }).kind === "graph" && Array.isArray((value as { nodes?: unknown }).nodes);

export async function loadLens(value: unknown, base: string): Promise<{ doc?: GraphDoc; problems: string[] }> {
  let raw = value, where = "lens";
  if (typeof value === "string") {
    const file = Bun.file(isAbsolute(value) ? value : resolve(base, value));
    if (!(await file.exists())) return { problems: [`lens: ${value} is not there — the path is relative to review.json`] };
    try { raw = await file.json(); } catch (e) { return { problems: [`lens: ${value} is not valid JSON (${(e as Error).message})`] }; }
    where = `lens ${value}`;
  } else if (!value || typeof value !== "object") {
    return { problems: [`lens: the path of the PR Lens graph document, relative to review.json, or the document itself`] };
  }
  const parsed = safeParseGraphDoc(raw);
  if (!parsed.ok) {
    const issues = parsed.error.issues.length ? parsed.error.issues : [{ path: "", message: parsed.error.message }];
    return { problems: issues.map((i) => `${where}${i.path ? ` ${i.path}` : ""}: ${i.message}`) };
  }
  const walk = renderWalkthroughEmbed(parsed.value, { theme: "light" });
  if (walk.type === "unresolvable") return { problems: [`${where} walkthrough: ${walkthroughRefusal(walk.issues)}`] };
  return { doc: parsed.value, problems: [] };
}

export function drawLens(doc: GraphDoc, shown: Set<string>): Drawn {
  const art: Record<string, string> = {};
  const drawn: Drawn = { top: [], views: {}, walk: null, nodes: Object.fromEntries(doc.nodes.map((n) => [n.id, n.label])), art: "" };
  for (const { view, top } of placedViews(doc.views)) {
    if (!top && !shown.has(view.id)) continue;
    if (top) drawn.top.push(view.id);
    const pair = THEMES.map((theme) => render(doc, { lens: view.lens, theme, view: view.id }));
    pair.forEach((r, i) => (art[`v:${view.id}:${THEMES[i]}`] = r.svg));
    const tables = view.lens === "data-model" ? resolveScope(doc, view.scope).tables.filter((t) => t.delta !== "unchanged" && t.summary) : [];
    drawn.views[view.id] = {
      title: view.title, summary: view.summary, lens: view.lens, top, width: pair[0]!.width, height: pair[0]!.height, hash: digest(pair[0]!.svg),
      tables: tables.map((t) => ({ label: t.label, delta: t.delta, summary: t.summary })),
    };
  }
  for (const theme of THEMES) {
    const walk = renderWalkthroughEmbed(doc, { theme });
    if (walk.type !== "rendered") break;
    art[`w:${theme}`] = walk.embed.svg;
    drawn.walk ??= { width: walk.embed.width, height: walk.embed.height, hash: digest(walk.embed.svg), steps: walk.embed.steps };
  }
  drawn.art = Buffer.from(Bun.gzipSync(Buffer.from(JSON.stringify(art)), { level: 9 })).toString("base64");
  return drawn;
}
