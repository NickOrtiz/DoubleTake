import { anchor } from "./checklist.ts";
import type { Evidence, Outcome, Region, Result, Shot } from "./schema.ts";

const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const MAX_REGIONS = 8;
const LABEL: Record<Outcome, string> = {
  changed: "Changed", unsteady: "Not certain", "only-before": "Page is missing", "only-after": "New page", "no-before": "No before picture", failed: "Could not compare", "not-run": "Not checked", unchanged: "No change",
};
const MARK: Record<Outcome, string> = { changed: "≠", unsteady: "?", "only-before": "×", "only-after": "+", "no-before": "∅", failed: "!", "not-run": "–", unchanged: "=" };
const ORDER: Outcome[] = ["only-before", "changed", "unsteady", "failed", "no-before", "not-run", "only-after", "unchanged"];
const rank = (r: Result) => ORDER.indexOf(r.outcome) + (r.slight ? 0.5 : 0);
const ROLE = { listed: "On the QA list", "same-code": "Uses the same code as a page on the QA list", sample: "Checked because a change can affect any page", "not-expected": "Blast Radius did not expect this page to change" };
const why = (r: Result) => (r.plan ? `<p class="soft">${ROLE[r.plan.role]}${r.plan.areas.length ? `: ${esc(r.plan.areas.join(", "))}` : ""}.</p>` : "");
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** Without a size, a picture that has not loaded has no height. A crop from far down the page then stays out of view and never loads. */
const size = (i: { width: number; height: number }) => `width="${i.width}" height="${i.height}"`;

/** Shows part of a full screenshot with CSS, so no extra image files are needed. */
function crop(shot: Shot, span: Region["before"], label: string): string {
  const img = shot.image!;
  if (!span) return `<figure><figcaption>${label}</figcaption><p class="none">Nothing here</p></figure>`;
  return `<figure><figcaption>${label}</figcaption><div class="scroll"><div class="crop" style="aspect-ratio:${img.width}/${span.height}"><img loading="lazy" ${size(img)} src="${esc(img.file)}" alt="${label}, from ${span.top} to ${span.top + span.height} pixels down the page" style="top:${((-span.top / span.height) * 100).toFixed(4)}%"></div></div></figure>`;
}

function full(r: Result): string {
  const [b, a] = [r.before?.image, r.after?.image];
  const pictures = [b && ["Before", b.file], a && ["After", a.file], r.diff && ["Difference", r.diff]].filter((x) => x) as [string, string][];
  if (!pictures.length) return "";
  const wipe = b && a && r.diff ? `<div class="wipe"><label>Slide between before and after <input type="range" min="0" max="100" value="50"></label><div class="stack" style="aspect-ratio:${Math.max(b.width, a.width)}/${Math.max(b.height, a.height)};max-width:${Math.max(b.width, a.width)}px"><img loading="lazy" ${size(b)} src="${esc(b.file)}" alt="Before" style="width:${(100 * b.width) / Math.max(b.width, a.width)}%"><img loading="lazy" class="top" ${size(a)} src="${esc(a.file)}" alt="After" style="width:${(100 * a.width) / Math.max(b.width, a.width)}%"></div></div>` : "";
  return `<details><summary>Full page</summary>${r.diff ? '<p class="key"><b class="k pink"></b> Pixels that differ <b class="k green"></b> Rows that were added <b class="k amber"></b> Rows that were removed</p>' : ""}
<div class="three">${pictures.map(([label, file]) => `<figure><figcaption>${label} (<a href="${esc(file)}">open</a>)</figcaption><div class="scroll"><img loading="lazy" src="${esc(file)}" alt="${label}, full page"></div></figure>`).join("")}</div>${wipe}</details>`;
}

function one(r: Result, e: Evidence): string {
  const s = e.settings.screens.find((x) => x.id === r.screen);
  const warnings = [...new Set([...(r.before?.warnings ?? []).map((w) => `Before: ${w}`), ...(r.after?.warnings ?? []).map((w) => `After: ${w}`)])];
  const regions = r.before?.image && r.after?.image ? r.regions.slice(0, MAX_REGIONS) : [];
  return `<section class="one" data-outcome="${r.outcome}" data-screen="${esc(r.screen)}">
<h3><span class="tag ${r.outcome}"><span aria-hidden="true">${MARK[r.outcome]}</span> ${LABEL[r.outcome]}${r.slight ? " (slight)" : ""}</span> ${esc(r.screen)}${s ? `, ${s.width} pixels wide` : ""}</h3>
<p>${esc(r.reason)}</p>${warnings.length ? `<ul class="warn">${warnings.map((w) => `<li>${esc(w)}.</li>`).join("")}</ul>` : ""}
${regions.map((g, i) => `<div class="region"><h4>Part ${i + 1} of ${r.regions.length}</h4><div class="two">${crop(r.before!, g.before, "Before")}${crop(r.after!, g.after, "After")}</div></div>`).join("")}
${r.regions.length > MAX_REGIONS ? `<p>${plural(r.regions.length - MAX_REGIONS, "more changed part")}. Open the full page to see all of them.</p>` : ""}${full(r)}</section>`;
}

const CSS = `:root{color-scheme:light dark;--bg:#fff;--fg:#16181d;--soft:#5b6270;--line:#d9dce3;--card:#f6f7f9;--link:#1f4fd1}
@media(prefers-color-scheme:dark){:root{--bg:#14161a;--fg:#eceef2;--soft:#a7aebb;--line:#343943;--card:#1c1f25;--link:#9db8ff}}
*{box-sizing:border-box}[hidden]{display:none!important}body{margin:0 auto;max-width:1360px;padding:32px 24px 80px;background:var(--bg);color:var(--fg);font:16px/1.5 system-ui,sans-serif}
h1{font-size:28px;margin:0 0 4px}h2{font-size:20px;margin:0;overflow-wrap:anywhere}h3{font-size:16px;margin:0 0 8px}h4{font-size:14px;margin:16px 0 8px;color:var(--soft)}a{color:var(--link)}
p{margin:0 0 8px;max-width:75ch}.soft,.key{color:var(--soft)}dl{display:grid;grid-template-columns:max-content 1fr;gap:4px 16px;margin:16px 0;overflow-wrap:anywhere}dt{color:var(--soft)}dd{margin:0}
.lead{font-size:20px;margin:16px 0}.notes{border:1px solid var(--line);border-left:4px solid #d79b41;padding:12px 16px;border-radius:8px}.notes ul{margin:4px 0 0}.stop{border:2px solid #c0341d;padding:12px;border-radius:8px}
form{display:flex;flex-wrap:wrap;gap:16px;margin:24px 0;padding:12px 0;border-block:1px solid var(--line)}select,input{font:inherit}label{display:inline-flex;gap:8px;align-items:center}
article{margin:0 0 24px;padding:20px;border:1px solid var(--line);border-radius:10px}.one{margin-top:16px;padding-top:16px;border-top:1px solid var(--line)}
.tag{display:inline-block;padding:2px 10px;border-radius:99px;margin-right:6px;background:#e4e7ec;color:#22262e}.changed{background:#ffd9e6;color:#7a0034}.unsteady,.not-run,.no-before{background:#ffeab8;color:#5c3d00}.only-before,.failed{background:#ffd5cc;color:#7a1800}.only-after{background:#d5f0dc;color:#0c4a20}
.two,.three{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr))}figure{margin:0;min-width:0}figcaption{font-size:14px;color:var(--soft);margin-bottom:4px}
.scroll{max-height:640px;overflow:auto;border:1px solid var(--line);background:var(--card)}.scroll img{display:block;width:100%}.scroll img,.stack img{height:auto}.crop{position:relative;overflow:hidden}.crop img{position:absolute;left:0}.none{padding:24px;background:var(--card);border:1px dashed var(--line)}
details{margin-top:12px}summary{cursor:pointer;color:var(--link)}.wipe{margin-top:20px}.stack{position:relative;margin-top:8px;border:1px solid var(--line);overflow:hidden}.stack img{position:absolute;left:0;top:0}.stack .top{clip-path:inset(0 0 0 var(--at,50%))}
.k{display:inline-block;width:12px;height:12px;margin-left:12px}.pink{background:#d6005a}.green{background:#5ab46e}.amber{background:#d79b41}.warn{margin:0 0 8px;color:var(--soft)}ul{padding-left:20px}`;
const JS = `document.documentElement.classList.add("js");
for(const i of document.querySelectorAll(".wipe input"))i.addEventListener("input",()=>i.closest(".wipe").querySelector(".stack").style.setProperty("--at",i.value+"%"));
const f=document.querySelector("form"),n=document.querySelector("#shown");f.hidden=false;
const go=()=>{const o=f.outcome.value,s=f.screen.value;let c=0;for(const a of document.querySelectorAll("article")){let any=false;for(const x of a.querySelectorAll(".one")){const ok=(!o||x.dataset.outcome===o)&&(!s||x.dataset.screen===s);x.hidden=!ok;if(ok){any=true;c++}}a.hidden=!any}const u=document.querySelector("#unchanged");if(u)u.hidden=!!o&&o!=="unchanged";n.textContent=c+" shown"};
f.addEventListener("change",go);f.addEventListener("submit",e=>e.preventDefault());go();`;

/** One file that opens without a server. It only uses the images next to it. */
export function toHtml(e: Evidence): string {
  const review = e.results.filter((r) => r.outcome !== "unchanged");
  const same = e.results.filter((r) => r.outcome === "unchanged");
  const pages = new Map<string, Result[]>();
  const key = (r: Result) => `${r.path}\n${r.afterPath}`;
  for (const r of [...review].sort((a, b) => rank(a) - rank(b) || (b.metrics?.visiblePixels ?? 0) - (a.metrics?.visiblePixels ?? 0) || a.id.localeCompare(b.id))) pages.set(key(r), [...(pages.get(key(r)) ?? []), r]);
  // The checklist links to the first comparison of each page, whatever order the report uses.
  const first = new Map<string, Result>();
  for (const r of e.results) if (!first.has(key(r))) first.set(key(r), r);
  const numbers = ORDER.filter((o) => e.counts[o]).map((o) => `${e.counts[o]} ${LABEL[o].toLowerCase()}`).join(", ");
  const blocked = [...new Set(e.results.flatMap((r) => [...(r.before?.blockedHosts ?? []), ...(r.after?.blockedHosts ?? [])]))].sort();
  const pageCount = new Set(e.results.map(key)).size;
  const title = `Double Take${e.title ? `: ${e.title}` : ""}`;
  const when = (iso: string) => `${iso.slice(0, 16).replace("T", " ")} UTC`;
  const side = (s: Evidence["after"]) => {
    const code = s.code && `commit ${s.code.commit.slice(0, 8)}${s.code.uncommitted ? " with uncommitted changes" : ""}`;
    return `<a href="${esc(s.address)}">${esc(s.address)}</a>, ${esc([s.version && `version ${s.version}`, code].filter(Boolean).join(", ") || "version not given")}`;
  };
  const outcomes = ORDER.filter((o) => e.counts[o] && o !== "unchanged");
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(title)}</title><style>${CSS}</style></head><body>
<header><h1>${esc(title)}</h1><p class="soft">${esc(when(e.startedAt))}</p>
${e.complete ? "" : '<p class="stop"><strong>This run did not finish.</strong> Pages marked "Not checked" have no result.</p>'}
<p class="lead">${plural(pageCount, "page")}, ${plural(e.results.length, "comparison")}: ${esc(numbers)}.</p>
<p>A change is not always a fault. Compare each one with the ticket. "No change" means that the full page looks the same when it first loads. It does not test menus, forms, hover, keyboard use or other browsers.</p>
${e.notes.length ? `<div class="notes"><strong>Before you trust this report</strong><ul>${e.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul></div>` : ""}
<dl><dt>Before</dt><dd>${side(e.before)}${e.before.snapshot ? `. Pictures saved ${esc(when(e.before.snapshot.startedAt))}` : ""}</dd><dt>After</dt><dd>${side(e.after)}</dd><dt>Browser</dt><dd>${esc(e.settings.browser)}, ${esc(e.settings.screens.map((s) => `${s.id} ${s.width} × ${s.height}`).join(", "))}</dd>
${blocked.length ? `<dt>Blocked</dt><dd>Content from these sites was blocked and is not in the pictures: ${esc(blocked.join(", "))}</dd>` : ""}</dl></header>
<form hidden><label>Result <select name="outcome"><option value="">All</option>${outcomes.map((o) => `<option value="${o}">${LABEL[o]}</option>`).join("")}</select></label><label>Screen <select name="screen"><option value="">All</option>${e.settings.screens.map((s) => `<option>${esc(s.id)}</option>`).join("")}</select></label><span id="shown" role="status"></span></form>
<main>${[...pages.values()].map((list) => `<article id="${esc(anchor(first.get(key(list[0]!))!))}"><h2>${esc(list[0]!.path)}${list[0]!.afterPath !== list[0]!.path ? ` → ${esc(list[0]!.afterPath)}` : ""}</h2>${why(list[0]!)}${list.map((r) => one(r, e)).join("")}</article>`).join("\n")}
${review.length ? "" : "<p>Nothing to review.</p>"}
${same.length ? `<details id="unchanged"><summary>${plural(same.length, "comparison")} with no change</summary><ul>${same.map((r) => `<li>${esc(r.path)}, ${esc(r.screen)}${r.before?.image ? ` (<a href="${esc(r.before.image.file)}">before</a>, <a href="${esc(r.after!.image!.file)}">after</a>)` : ""}</li>`).join("")}</ul></details>` : ""}
${e.plan?.manualChecks.length ? `<details><summary>${plural(new Set(e.plan.manualChecks.map((m) => m.description)).size, "check")} that pictures cannot do</summary><ul>${[...new Set(e.plan.manualChecks.map((m) => m.description))].map((d) => `<li>${esc(d)}</li>`).join("")}</ul></details>` : ""}
${e.plan?.unknowns.length ? `<details><summary>What Blast Radius does not know</summary><ul>${e.plan.unknowns.map((u) => `<li>${esc(u)}</li>`).join("")}</ul></details>` : ""}</main>
<script>${JS}</script></body></html>
`;
}
