// Flattens server/data.db into public/data.json — the ONLY thing the app
// reads at runtime. The app only lists the hierarchy (who is whose parent),
// so only that ships: titles, parents, categories, aliases for search, and
// which nodes are related (shown under the focused one). The
// study notes (description, blocks) stay in the DB for authoring only.
//
// Kept small:
// - a category's colour and 3D label scale ship once, in `categories`;
// - nodes come already in display order (order_index, then title), so the
//   order itself doesn't ship;
// - a field that is null, empty or 0 is left out, and so is a node's
//   `language` when it is its root's (src/api.js fills both back);
// - `related_ids` leaves out what the app never shows as related: the node's
//   own ancestors and children, the roots it lists, and the owners every way
//   into it passes through (they are already on screen as its parents);
// - aliases that only repeat the title (search matches the title anyway).
//
// src/api.js fetches it once, client-side. This is what lets `npm run build`
// produce a dist/ that's a plain static site with no backend: the SQLite
// database only exists as the authoring source, read by this script at
// build/dev time, never shipped to the browser.
//
// Run automatically before `dev`/`build` (see package.json `pre*` scripts);
// run by hand after editing data.db directly.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { isLanguageRoot, structureOf } from './structure.mjs';

const OUT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../public/data.json');

const db = openDb();

const rows = db
  .prepare(
    `SELECT n.id, n.parent_id, n.kind, n.title, n.category, n.language, n.importance, n.order_index
     FROM nodes n
     JOIN categories cat ON cat.name = n.category`
  )
  .all();

const { byId, topOf, relatedOf, listedIds } = structureOf(rows, db.prepare('SELECT node_id, related_id FROM relations').all());

const aliasesByNode = new Map();
for (const { node_id, alias } of db.prepare('SELECT node_id, alias FROM aliases').all()) {
  if (!aliasesByNode.has(node_id)) aliasesByNode.set(node_id, []);
  aliasesByNode.get(node_id).push(alias);
}

const childIds = new Map();
for (const r of rows) {
  if (r.parent_id === null) continue;
  if (!childIds.has(r.parent_id)) childIds.set(r.parent_id, new Set());
  childIds.get(r.parent_id).add(r.id);
}

const listedOf = new Map(rows.map((r) => [r.id, listedIds(r)]));
const listedIn = new Map(); // root id -> the sections that list it
for (const [sid, ids] of listedOf) {
  for (const id of ids) {
    if (!listedIn.has(id)) listedIn.set(id, []);
    listedIn.get(id).push(sid);
  }
}

// The programming languages are the roots filed under 'Language' (and HTML,
// CSS, SQL). Any other root whose `language` is one of them (a framework,
// library, module...) carries it as `owner_language`, so the scene can say
// whose it is. Values like 'Web', 'Concept' or 'Tooling' aren't languages.
const languageByTitle = new Map(rows.filter(isLanguageRoot).map((r) => [r.title, r]));
const ownerLanguageOf = (r) =>
  r.parent_id === null && !isLanguageRoot(r) && languageByTitle.has(r.language) ? r.language : null;

const ancestorIds = (r) => {
  const out = [];
  for (let p = byId.get(r.parent_id); p; p = byId.get(p.parent_id)) out.push(p.id);
  return out;
};

// The owners shown above a root (src/api.js ownersOf): the section the user
// came through and its ancestors, or its language alone when no section
// lists it. Only the ones on screen whichever way the user came in count.
const alwaysOwners = new Map();
const ownersOf = (top) => {
  if (alwaysOwners.has(top.id)) return alwaysOwners.get(top.id);
  let owners = new Set();
  const sections = listedIn.get(top.id) ?? [];
  if (sections.length) {
    const chains = sections.map((sid) => new Set([sid, ...ancestorIds(byId.get(sid))]));
    owners = new Set([...chains[0]].filter((id) => chains.every((c) => c.has(id))));
  } else if (ownerLanguageOf(top)) {
    owners.add(languageByTitle.get(top.language).id);
  }
  alwaysOwners.set(top.id, owners);
  return owners;
};

const relatedIds = (r) => {
  const hidden = new Set([
    ...ancestorIds(r),
    ...(childIds.get(r.id) ?? []),
    ...listedOf.get(r.id),
    ...ownersOf(topOf(r)),
  ]);
  return [...(relatedOf.get(r.id) ?? [])].filter((id) => !hidden.has(id));
};

// A language's section carries the language in its title so titles stay
// unique ("Hàm (Go)"); next to its language the short name is enough.
// Same for anything deeper in a language's tree ("Loop (Go)" -> "Loop").
const shortTitle = (r) => {
  const top = topOf(r);
  const suffix = top !== r && isLanguageRoot(top) ? ` (${top.title})` : null;
  return suffix && r.title.endsWith(suffix) ? r.title.slice(0, -suffix.length) : null;
};

const categories = Object.fromEntries(
  db.prepare('SELECT name, color, scale FROM categories').all().map((c) => [c.name, { color: c.color, scale: c.scale }])
);

// Leaves out what the client defaults anyway (null, [], 0).
const compact = (o) =>
  Object.fromEntries(
    Object.entries(o).filter(([, v]) => v !== null && v !== undefined && v !== 0 && !(Array.isArray(v) && v.length === 0))
  );

// Below a root, a missing `language` means "the root's"; a node that has
// none while its root has one ships '' (src/api.js reads it as null).
const languageField = (r) => {
  if (r.parent_id === null) return r.language;
  if (r.language === topOf(r).language) return null;
  return r.language ?? '';
};

const byOrderThenTitle = (a, b) => a.order_index - b.order_index || a.title.localeCompare(b.title);
const nodes = [...rows].sort(byOrderThenTitle).map((r) => {
  const short = shortTitle(r);
  const same = new Set([r.title, short].filter(Boolean).map((t) => t.toLowerCase()));
  return compact({
    id: r.id,
    parent_id: r.parent_id,
    title: r.title,
    category: r.category,
    language: languageField(r),
    importance: r.importance,
    short_title: short,
    listed_ids: listedOf.get(r.id),
    owner_language: ownerLanguageOf(r),
    child_count: (childIds.get(r.id)?.size ?? 0) + listedOf.get(r.id).length,
    aliases: (aliasesByNode.get(r.id) ?? []).filter((a) => !same.has(a.toLowerCase())),
    related_ids: relatedIds(r),
  });
});

fs.writeFileSync(OUT, JSON.stringify({ categories, nodes }));
console.log(`Wrote ${nodes.length} nodes to ${OUT} (${(fs.statSync(OUT).size / 1024).toFixed(0)} KB)`);
