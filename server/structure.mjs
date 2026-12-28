// The hierarchy rules shared by export.mjs (what the app shows) and admin.mjs
// (what the admin shows), so both always agree on what a language, a section
// and a listed root are. See stack.txt, part 1.
//
// `rows`: plain node rows ({ id, parent_id, kind, title, category, language }).

// HTML, CSS and SQL are not programming languages (filed under Web /
// Database) but they behave like languages (sections, owned roots).
export const SPECIAL_LANGUAGES = new Set(['HTML', 'CSS', 'SQL']);

// The groups whose items are sections too ("Syntax (Go)" under "Fundamentals (Go)").
export const SECTION_GROUPS = ['Fundamentals', 'Module'];

export const isLanguageRoot = (r) =>
  !!r && r.parent_id === null && (r.category === 'Language' || SPECIAL_LANGUAGES.has(r.title));

export function structureOf(rows, relations) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const topOf = (r) => {
    while (r && r.parent_id !== null) r = byId.get(r.parent_id);
    return r;
  };

  // A language's section: an item right under a language root, or under its
  // "Fundamentals (X)" / "Module (X)".
  const isSection = (r) => {
    if (!r || r.kind !== 'item') return false;
    const parent = byId.get(r.parent_id);
    if (!parent) return false;
    if (parent.parent_id === null) return isLanguageRoot(parent);
    const lang = byId.get(parent.parent_id);
    return isLanguageRoot(lang) && SECTION_GROUPS.some((g) => parent.title === `${g} (${lang.title})`);
  };

  // Relations are one row per pair in the DB (sometimes both ways): both
  // directions, deduplicated.
  const relatedOf = new Map();
  const link = (a, b) => {
    if (a === b || !byId.has(a) || !byId.has(b)) return;
    if (!relatedOf.has(a)) relatedOf.set(a, new Set());
    relatedOf.get(a).add(b);
  };
  for (const { node_id, related_id } of relations) {
    link(node_id, related_id);
    link(related_id, node_id);
  }

  // The roots a section lists (shown as its children): related roots that
  // belong to the section's own language (Framework (Go) -> Gin). Anything
  // else it is related to (a language-neutral hub like Recursion, another
  // language's library) stays a plain related node.
  const listedIds = (r) => {
    if (!isSection(r)) return [];
    const lang = topOf(r).title;
    return [...(relatedOf.get(r.id) ?? [])].filter((id) => {
      const n = byId.get(id);
      return n.parent_id === null && !isLanguageRoot(n) && n.language === lang;
    });
  };

  return { byId, topOf, isSection, relatedOf, listedIds };
}
