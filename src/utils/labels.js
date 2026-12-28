// How a node reads on screen, shared by the 3D cloud and the 2D focus view.

// "CORS (ASP.NET)" -> "CORS": the suffix only says where a node belongs.
export const bareTitle = (title) => title.replace(/\s+\([^()]+\)$/, '');

// The title without its "(JavaScript)" suffix.
export const briefOf = (node) => node.short_title ?? bareTitle(node.title);

// A "(JavaScript)" suffix only keeps titles unique; the label drops it when
// the badge names that language anyway, or when the view already says where
// the node belongs (`inContext`).
export function labelOf(node, inContext = false) {
  const ownSuffix = !!node.language && node.title.endsWith(`(${node.language})`);
  return inContext || ownSuffix ? briefOf(node) : node.title;
}

// "[FRAMEWORK / RUST] +3": the category, the language it belongs to
// (anything that isn't a language itself) and how many children it has —
// or, while searching, how closely it matches the query.
export function badgeOf(node, percent) {
  const tail =
    percent === undefined
      ? node.child_count ? ` +${node.child_count}` : ''
      : percent > 0 ? ` ${percent}%` : '';
  const ownSuffix = !!node.language && node.title.endsWith(`(${node.language})`);
  const owner = node.owner_language ? ` / ${node.owner_language}` : ownSuffix ? ` / ${node.language}` : '';
  return `[${`${node.category}${owner}`.toUpperCase()}]${tail}`;
}
