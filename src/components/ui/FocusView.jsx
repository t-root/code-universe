import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { useKnowledgeStore } from '../../store/knowledgeStore.js';
import { badgeOf, briefOf, labelOf } from '../../utils/labels.js';
import { FOCUS_Z, framePpu, frameToWorld, sceneState } from '../../utils/sceneLayout.js';

/**
 * The focused node: just the hierarchy.
 *
 *   language ─ section ─ ... ─ parent        the chain of parents: in 3D,
 *                                 │          each level a step further back
 *        child ┐                  │                ┌ child
 *        child ┼──────────── FOCUS ───────────────┼ child      flat (2D)
 *        child ┘                │                 └ child
 *                 ┌──────────┬───┴──────┬──────────┐
 *               ⌜related⌝  ⌜related⌝  ⌜related⌝  ⌜related⌝   related nodes,
 *               ⌞       ⌟  ⌞       ⌟  ⌞       ⌟  ⌞       ⌟   framed
 *                    <<PREV [ESC] NEXT>>         pinned to the bottom
 *
 * The focus and its children are a flat layer that follows the camera
 * (FocusAnchor): drag turns the scene around it, wheel / pinch zooms it in
 * and out together with the 3D parents. Every link is a circuit trace
 * (orthogonal, corners cut at 45°, a streak of current running along it)
 * tinted like the node it leads to. Children split into a left and a right
 * side, as many columns per side as the height needs, and the view zooms
 * itself in or out to fit them all. Click a parent or a child to move there.
 */
export function FocusView() {
  const focus = useKnowledgeStore((s) => s.focus);
  if (!focus) return null;
  return <Stage key={focus.node.id} focus={focus} />;
}

const TOP = 74; // px: below the search bar
const MARGIN = 20;
// px kept clear along the bottom of the screen for the navigation bar
// (<<PREV [ESC] NEXT>>), which stays put there whatever the zoom.
const NAV_H = 34;
const ANC_GAP = 46; // between two parents in the top row
const ROW_GAP = 12; // between two children in a column
const COL_GAP = 64; // between two columns of children
const LANE = 6; // px between two parallel traces
const CUT = 6; // corner chamfer
const GROW = 0.4; // s: a trace grows out over this
const STAGGER = 0.035; // s between two children's traces
// px between a trace's end and the letters it reaches (just off touching).
const TOUCH = 1;
// The title's box inside a label, at the label's scale k.
const titleOf = (s, k) => ({ tx: (s.tx ?? 0) * k, tw: (s.tw ?? s.w ?? 0) * k, ty: (s.ty ?? 0) * k, th: (s.th ?? s.h ?? 0) * k });
// The related row(s) under the focus: each label in a corner-bracket frame
// this far around its text, in a grid so the gaps line up for the traces.
// Kept small and few: the band backs the focus up, it doesn't compete with it.
const REL_PAD_X = 4;
const REL_PAD_Y = 3;
const REL_GAP_X = 10;
const REL_GAP_Y = 8;
const REL_MAX = 8; // the most important ones only
const BRACKET = 4; // length of a frame's corner bracket
const PARENT_PX = 20; // a parent's title size (ui.css .fv-node--parent)
// How far the view zooms itself: in on a few children, out for many.
const MIN_ZOOM = 0.15;
const MAX_ZOOM = 1.4;

// Stable pseudo-random value in [0, 1) for a node and a salt: each trace
// keeps its own quirks from one layout to the next.
function rand(id, salt) {
  const x = Math.sin(id * 127.1 + salt * 311.7) * 43758.5453;
  return x - Math.floor(x);
}

// A via pad: a small hexagon round (x, y), flat top and bottom.
const VIA_R = 2.3;
const hexagon = (x, y) =>
  Array.from({ length: 6 }, (_, k) => {
    const a = (k * Math.PI) / 3;
    return `${(x + Math.cos(a) * VIA_R).toFixed(2)},${(y + Math.sin(a) * VIA_R).toFixed(2)}`;
  }).join(' ');

// Points -> SVG path, every corner cut at 45° (`cut` px back along each leg).
function chamfered(pts, cut = CUT) {
  const p = pts.filter((q, i) => i === 0 || Math.abs(q[0] - pts[i - 1][0]) + Math.abs(q[1] - pts[i - 1][1]) > 0.5);
  let d = `M${p[0][0]},${p[0][1]}`;
  for (let i = 1; i < p.length - 1; i++) {
    const [ax, ay] = p[i - 1];
    const [bx, by] = p[i];
    const [cx, cy] = p[i + 1];
    const inLen = Math.hypot(bx - ax, by - ay);
    const outLen = Math.hypot(cx - bx, cy - by);
    const c = Math.min(cut, inLen / 2, outLen / 2);
    d += ` L${bx - ((bx - ax) / inLen) * c},${by - ((by - ay) / inLen) * c}`;
    d += ` L${bx + ((cx - bx) / outLen) * c},${by + ((cy - by) / outLen) * c}`;
  }
  const last = p[p.length - 1];
  return `${d} L${last[0]},${last[1]}`;
}

/**
 * Where everything goes, in stage px (the stage is the viewport divided by
 * `scale`). `size` = measured label sizes at scale 1.
 */
function computeLayout(W, H, focus, size, related) {
  const { node, children } = focus;
  const chain = [...(node.owners ?? []), ...node.path];
  const n = children.length;

  // Children: the first half on the left, the rest on the right (one alone
  // goes right), top to bottom then the next column out.
  const leftCount = n >= 2 ? Math.ceil(n / 2) : 0;
  const sides = [
    { dir: -1, items: children.slice(0, leftCount).map((c, i) => ({ c, i })) },
    { dir: 1, items: children.slice(leftCount).map((c, i) => ({ c, i: i + leftCount })) },
  ];
  const childH = Math.max(0, ...children.map((c) => size.get(`c${c.id}`)?.h ?? 0));
  const rowH = childH + ROW_GAP;

  const fit = (scale) => {
    const SW = W / scale;
    const SH = H / scale;
    // Parents: one row, centred; shrinks on its own if it is too long.
    const ancW = chain.map((a) => size.get(`a${a.id}`)?.w ?? 0);
    const ancH = Math.max(0, ...chain.map((a) => size.get(`a${a.id}`)?.h ?? 0));
    const rowW = ancW.reduce((s, w) => s + w, 0) + ANC_GAP * Math.max(0, chain.length - 1);
    const ancScale = Math.min(1, (SW - 2 * MARGIN) / Math.max(1, rowW));
    const top = TOP / scale;
    const ancBottom = chain.length ? top + ancH * ancScale : top - 30;

    // The focus: a title no wider than a third of the stage.
    const fs = size.get('focus') ?? { w: 0, h: 0 };
    const focusScale = Math.min(1, (SW * 0.34) / Math.max(1, fs.w));
    const fw = fs.w * focusScale;
    const fh = fs.h * focusScale;
    const areaTop = ancBottom + 40;
    // Related: a grid along the bottom, above the navigation bar, with room
    // above it for one horizontal lane per trace running to it.
    const nRel = related.length;
    const relW = Math.max(0, ...related.map((r) => size.get(`r${r.id}`)?.w ?? 0)) + 2 * REL_PAD_X;
    const relH = Math.max(0, ...related.map((r) => size.get(`r${r.id}`)?.h ?? 0)) + 2 * REL_PAD_Y;
    const relCols = nRel ? Math.max(1, Math.min(nRel, Math.floor((SW - 2 * MARGIN + REL_GAP_X) / (relW + REL_GAP_X)))) : 0;
    const relRows = nRel ? Math.ceil(nRel / relCols) : 0;
    const bandH = relRows ? relRows * relH + (relRows - 1) * REL_GAP_Y : 0;
    const bandTop = SH - MARGIN - NAV_H / scale - bandH;
    const busRoom = nRel ? Math.max(36, Math.ceil(nRel / 2) * LANE * 0.8 + 20) : 0;
    const areaBottom = nRel ? bandTop - busRoom : SH - MARGIN - NAV_H / scale;
    const cy = Math.max(areaTop + fh / 2 + 30, Math.min(SH * 0.5, areaBottom - fh / 2 - 10));

    const rowsMax = Math.max(1, Math.floor((areaBottom - areaTop + ROW_GAP) / rowH));
    let needHalf = fw / 2;
    const laid = sides.map((side) => {
      const count = side.items.length;
      const cols = Math.max(1, Math.ceil(count / rowsMax));
      const rows = Math.ceil(count / cols);
      // Room for every trace's own lane between the focus and the columns.
      const gap = Math.max(80, count * LANE + 40);
      const colW = [];
      side.items.forEach((it, k) => {
        const col = Math.floor(k / rows);
        colW[col] = Math.max(colW[col] ?? 0, size.get(`c${it.c.id}`)?.w ?? 0);
      });
      const span = rows * rowH - ROW_GAP;
      const y0 = Math.max(areaTop, Math.min(cy - span / 2, areaBottom - span));
      const colX = []; // inner edge of each column, as a distance from the centre
      let x = fw / 2 + gap;
      colW.forEach((w, col) => {
        colX[col] = x;
        x += w + COL_GAP;
      });
      if (count) needHalf = Math.max(needHalf, x - COL_GAP + MARGIN);
      return { ...side, rows, gap, colX, colW, y0 };
    });
    // Tall enough for the focus between the parents and the related rows?
    const roomy = areaBottom - areaTop >= fh + 40;
    return {
      SW, SH, chain, ancW, ancH, ancScale, top, ancBottom, fw, fh, focusScale, cy, laid, needHalf, roomy,
      relW, relH, relCols, relRows, bandTop, busRoom,
    };
  };

  // Auto zoom: the largest scale at which the widest side still fits —
  // zoomed in on a few children, out as far as it takes for many, so none
  // is ever left off screen. (A smaller stage is also taller, so it may need
  // fewer columns: search rather than divide.)
  const fits = (s) => {
    const l = fit(s);
    return l.needHalf <= l.SW / 2 && l.roomy;
  };
  let scale = MAX_ZOOM;
  if (!fits(MAX_ZOOM)) {
    let lo = MIN_ZOOM;
    let hi = MAX_ZOOM;
    for (let k = 0; k < 14; k++) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) lo = mid;
      else hi = mid;
    }
    scale = lo;
  }
  const L = fit(scale);
  const cx = L.SW / 2;

  // ---- Boxes.
  const boxes = new Map();
  let x = cx - (L.ancW.reduce((s, w) => s + w, 0) * L.ancScale + ANC_GAP * Math.max(0, L.chain.length - 1)) / 2;
  L.chain.forEach((a, i) => {
    const w = L.ancW[i] * L.ancScale;
    boxes.set(`a${a.id}`, { x, y: L.top, w, h: L.ancH * L.ancScale, k: L.ancScale });
    x += w + ANC_GAP;
  });
  const fsz = size.get('focus') ?? {};
  boxes.set('focus', { x: cx - L.fw / 2, y: L.cy - L.fh / 2, w: L.fw, h: L.fh, k: L.focusScale, ...titleOf(fsz, L.focusScale) });
  for (const side of L.laid) {
    side.items.forEach((it, k) => {
      const col = Math.floor(k / side.rows);
      const row = k % side.rows;
      const s = size.get(`c${it.c.id}`) ?? { w: 0, h: 0 };
      const inner = cx + side.dir * side.colX[col];
      // Right side: left-aligned from the inner edge; left side: right-aligned.
      const bx = side.dir > 0 ? inner : inner - s.w;
      boxes.set(`c${it.c.id}`, { x: bx, y: side.y0 + row * rowH, w: s.w, h: s.h, k: 1, col, side: side.dir, ...titleOf(s, 1) });
    });
  }
  // Related: the grid centred under the focus; each label centred in its
  // cell, its frame hugging it.
  const gridW = L.relCols * L.relW + Math.max(0, L.relCols - 1) * REL_GAP_X;
  const gridX = cx - gridW / 2;
  related.forEach((r, k) => {
    const s = size.get(`r${r.id}`) ?? { w: 0, h: 0 };
    const col = k % L.relCols;
    const row = Math.floor(k / L.relCols);
    const cellX = gridX + col * (L.relW + REL_GAP_X);
    const cellY = L.bandTop + row * (L.relH + REL_GAP_Y);
    const mid = cellX + L.relW / 2;
    boxes.set(`r${r.id}`, {
      x: mid - s.w / 2,
      y: cellY + REL_PAD_Y,
      w: s.w,
      h: s.h,
      k: 1,
      row,
      cellX,
      cellY,
      frame: { x: mid - s.w / 2 - REL_PAD_X, y: cellY, w: s.w + 2 * REL_PAD_X, h: s.h + 2 * REL_PAD_Y },
    });
  });

  // ---- Traces.
  // (The parents' row is only laid out here: they stand in 3D, wired up
  // there — ChainLinks.)
  const traces = [];
  const f = boxes.get('focus');
  // Out to the children. On each side, those above the focus's centre line
  // and those below are wired separately, nearest the far end first, so no
  // two traces cross: the one reaching furthest gets the lane nearest the
  // focus and leaves the focus furthest from its centre line.
  const childDelay = 0.25;
  for (const side of L.laid) {
    const ends = side.items.map((it) => {
      const b = boxes.get(`c${it.c.id}`);
      // Level with the middle of its title.
      const y = b.y + b.ty + b.th / 2;
      // A column further out is reached through the gap above its row.
      const via = b.col > 0 ? b.y - ROW_GAP / 2 : y;
      return { it, b, y, via };
    });
    // Out of the side of the focus's title itself (not its wider badge).
    const ex = side.dir > 0 ? f.x + f.tx + f.tw + TOUCH : f.x + f.tx - TOUCH;
    const fMid = f.y + f.ty + f.th / 2;
    for (const up of [true, false]) {
      const group = ends
        .filter((e) => (up ? e.via < fMid : e.via >= fMid))
        .sort((a, b) => (up ? a.via - b.via : b.via - a.via));
      // Like a real board, not a ruler: lanes and the points they leave the
      // focus from are spaced unevenly (still in order, so nothing crosses),
      // and each trace has its own corner cuts and jogs.
      const ids = group.map((e) => e.it.c.id);
      const laneSteps = ids.map((id) => LANE * (0.35 + 1.5 * rand(id, 1)));
      const laneTotal = laneSteps.reduce((a, b) => a + b, 0);
      const laneFit = Math.min(1, (side.gap - 48) / Math.max(1, laneTotal));
      const startSteps = ids.map((id) => 0.3 + rand(id, 2));
      const startTotal = startSteps.reduce((a, b) => a + b, 0);
      const spread = Math.min(f.th * 0.4, group.length * 3.5);
      let laneRun = 0;
      let startRun = 0;
      group.forEach((e, rank) => {
        const id = e.it.c.id;
        laneRun += laneSteps[rank] * laneFit;
        const lane = ex + side.dir * (24 + laneRun - laneSteps[rank] * laneFit * 0.5);
        const sy = fMid + (up ? -1 : 1) * spread * (1 - startRun / startTotal);
        startRun += startSteps[rank];
        // Right up to the first (or last) letter of the child's title.
        const end = side.dir > 0 ? e.b.x + e.b.tx - TOUCH : e.b.x + e.b.tx + e.b.tw + TOUCH;
        // The last run in: often a small jog up or down on the way, which
        // the corner cuts turn into a 45° step.
        let from = lane;
        let viaY = e.via;
        const pts = [[ex, sy], [lane, sy]];
        if (e.b.col > 0) {
          const bus = cx + side.dir * (side.colX[e.b.col] - 12 - rand(id, 4) * 14);
          viaY += (rand(id, 5) - 0.5) * 4;
          pts.push([lane, viaY], [bus, viaY]);
          from = bus;
        }
        const run = Math.abs(end - from);
        const jog = run > 50 && rand(id, 7) < 0.65 ? (rand(id, 8) < 0.5 ? -1 : 1) * (3 + rand(id, 9) * 6) : 0;
        if (jog) {
          const jx = from + side.dir * run * (0.25 + rand(id, 10) * 0.5);
          pts.push([from, e.y + jog], [jx, e.y + jog], [jx, e.y]);
        } else {
          pts.push([from, e.y]);
        }
        pts.push([end, e.y]);
        // A via marks a child that branches on (it has children of its own);
        // a leaf gets none. It sits on the straight run into the child —
        // never on a corner, which the cut doesn't pass through.
        const runFrom = pts[pts.length - 2][0];
        const vias = e.it.c.child_count > 0 ? [[runFrom + (end - runFrom) * (0.55 + rand(id, 11) * 0.2), e.y]] : [];
        traces.push({
          id: `c${id}`,
          color: e.it.c.color,
          delay: childDelay + e.it.i * STAGGER,
          d: chamfered(pts, 3 + rand(id, 12) * 12),
          width: rand(id, 13) < 0.25 ? 1.8 : 1.1,
          // Current runs down each at its own pace.
          speed: 1.8 + rand(id, 14) * 2.2,
          vias,
        });
      });
    }
  }

  // Down to the related rows: the traces leave from under the focus's badge
  // and run along their own lanes above the grid, then drop into the top of
  // each frame (a lower row is reached down the gap left of its column).
  // On each side the nearest gets the lowest lane and leaves nearest the
  // centre, so none crosses another.
  const fBottom = f.y + f.h + 3;
  const relDelay = childDelay + children.length * STAGGER * 0.5;
  for (const dir of [-1, 1]) {
    const group = related
      .map((r, k) => ({ r, k, b: boxes.get(`r${r.id}`) }))
      .filter(({ b }) => (b.frame.x + b.frame.w / 2 < cx ? -1 : 1) === dir)
      .sort((a, b) => Math.abs(a.b.frame.x + a.b.frame.w / 2 - cx) - Math.abs(b.b.frame.x + b.b.frame.w / 2 - cx));
    const step = Math.min(LANE, (L.busRoom - 16) / Math.max(1, group.length));
    group.forEach(({ r, k, b }, rank) => {
      const id = r.id;
      const tx = b.frame.x + b.frame.w / 2;
      const sx = cx + dir * (3 + rank * step * 0.8 + rand(id, 20) * 2);
      const by = L.bandTop - 10 - rank * step - rand(id, 21) * step * 0.4;
      const pts = [[sx, fBottom], [sx, by]];
      if (b.row > 0) {
        // Down the gap left of its column, then in under the row above.
        const gx = b.cellX - REL_GAP_X / 2 + (rand(id, 22) - 0.5) * 6;
        const gy = b.cellY - REL_GAP_Y / 2 + (rand(id, 23) - 0.5) * 4;
        pts.push([gx, by], [gx, gy], [tx, gy]);
      } else {
        // Often a small step sideways on the way across.
        const run = Math.abs(tx - sx);
        const jog = run > 60 && rand(id, 24) < 0.6 ? (rand(id, 25) < 0.5 ? -1 : 1) * (3 + rand(id, 26) * 4) : 0;
        if (jog) {
          const jx = sx + (tx - sx) * (0.3 + rand(id, 27) * 0.4);
          pts.push([jx, by], [jx, by + jog]);
          pts.push([tx, by + jog]);
        } else {
          pts.push([tx, by]);
        }
      }
      pts.push([tx, b.frame.y]);
      // A via: only on one that branches on (as for children).
      const vias = r.child_count > 0 ? [[tx, b.frame.y - Math.min(8, (b.frame.y - pts[pts.length - 2][1]) * 0.5)]] : [];
      traces.push({
        id: `r${id}`,
        color: r.color,
        delay: relDelay + k * STAGGER,
        d: chamfered(pts, 3 + rand(id, 28) * 10),
        width: rand(id, 29) < 0.25 ? 1.6 : 1,
        speed: 1.8 + rand(id, 30) * 2.2,
        vias,
      });
    });
  }

  return { scale, SW: L.SW, SH: L.SH, cx, cy: L.cy, boxes, traces };
}

// A frame's four corner brackets, as one SVG path.
function brackets({ x, y, w, h }) {
  const b = Math.min(BRACKET, w / 3, h / 2);
  const r = x + w;
  const d = y + h;
  return (
    `M${x},${y + b} V${y} H${x + b} M${r - b},${y} H${r} V${y + b} ` +
    `M${r},${d - b} V${d} H${r - b} M${x + b},${d} H${x} V${d - b}`
  );
}

/**
 * The layout in 3D (sceneState.focusFrame): the focus's centre and top as
 * world points at FOCUS_Z, and each parent standing where the framing
 * camera shows it at its spot in the row — each level up a step further
 * back, so the chain recedes into the scene the way it always has. Its
 * scale makes the 3D title the size the row laid it out at.
 */
function toFrame(layout, chain, W, H) {
  const s0 = layout.scale;
  const ancestors = new Map();
  chain.forEach((a, i) => {
    const b = layout.boxes.get(`a${a.id}`);
    if (!b) return;
    const z = FOCUS_Z - 1.4 - (chain.length - 1 - i) * 1.3;
    // The 3D label's origin is the middle of its title.
    const x = (b.x + b.w / 2) * s0;
    const y = (b.y + (2 + PARENT_PX * 0.55) * b.k) * s0;
    const pos = frameToWorld(new THREE.Vector3(), x, y, z, W, H);
    ancestors.set(a.id, { pos, scale: (PARENT_PX * b.k * s0) / framePpu(z, H) });
  });
  const f = layout.boxes.get('focus');
  return {
    anchor: frameToWorld(new THREE.Vector3(), layout.cx * s0, layout.cy * s0, FOCUS_Z, W, H),
    // The top of the focus's letters, where the trace up to its parent starts.
    focusTop: frameToWorld(new THREE.Vector3(), layout.cx * s0, (f.y + f.ty + f.th * 0.12) * s0, FOCUS_Z, W, H),
    cx: layout.cx,
    cy: layout.cy,
    s0,
    ancestors,
    chain: chain.map((a) => a.id),
  };
}

function Stage({ focus }) {
  const { node, children } = focus;
  const canBack = useKnowledgeStore((s) => s.history.length > 0);
  const canForward = useKnowledgeStore((s) => s.future.length > 0);
  const { focusNode, goBack, goForward, resetView } = useKnowledgeStore.getState();
  const root = useRef();
  const stage = useRef();
  const labels = useRef(new Map());
  const [viewport, setViewport] = useState(null);
  const [layout, setLayout] = useState(null);
  const [hot, setHot] = useState(null);

  const chain = useMemo(() => [...(node.owners ?? []), ...node.path], [node]);
  // Related nodes, less the ones already on screen as a parent or a child.
  const related = useMemo(() => {
    const shown = new Set([node.id, ...chain.map((a) => a.id), ...children.map((c) => c.id)]);
    return (node.related ?? []).filter((r) => !shown.has(r.id)).slice(0, REL_MAX);
  }, [node, chain, children]);
  // A child drops its "(CSS)" suffix unless a sibling would then read the same.
  const childLabel = useMemo(() => {
    const count = new Map();
    for (const c of children) count.set(briefOf(c), (count.get(briefOf(c)) ?? 0) + 1);
    return (c) => labelOf(c, count.get(briefOf(c)) === 1);
  }, [children]);

  useLayoutEffect(() => {
    const el = root.current;
    const update = () => setViewport({ w: el.offsetWidth, h: el.offsetHeight });
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!viewport) return;
    const size = new Map();
    for (const [key, el] of labels.current) {
      if (!el) continue;
      // The title's own box inside the label (no padding, no badge): the
      // traces run right up to its letters.
      const t = el.firstElementChild;
      size.set(key, {
        w: el.offsetWidth,
        h: el.offsetHeight,
        tx: t.offsetLeft,
        tw: t.offsetWidth,
        ty: t.offsetTop,
        th: t.offsetHeight,
      });
    }
    const next = computeLayout(viewport.w, viewport.h, focus, size, related);
    setLayout(next);
    // Hand the 3D side its part (KeywordNode, ChainLinks, FocusAnchor,
    // CameraController frames it anew).
    sceneState.focusFrame = toFrame(next, chain, viewport.w, viewport.h);
    sceneState.revision++;
  }, [viewport, focus, chain, related]);

  // The layer itself: FocusAnchor moves it every frame; until then it sits
  // where the framing camera will show it.
  useLayoutEffect(() => {
    if (!layout) return;
    const el = stage.current;
    sceneState.stageEl = el;
    if (!el.style.transform) el.style.transform = `scale(${layout.scale})`;
  }, [layout]);
  useLayoutEffect(
    () => () => {
      sceneState.stageEl = null;
      sceneState.focusFrame = null;
      sceneState.revision++;
    },
    []
  );

  const ref = (key) => (el) => labels.current.set(key, el);
  const place = (key) => {
    const b = layout?.boxes.get(key);
    if (!b) return { visibility: 'hidden' };
    return { left: b.x, top: b.y, transform: b.k !== 1 ? `scale(${b.k})` : undefined };
  };
  const go = (id) => () => focusNode(id);
  const traceStart = (key) => layout?.traces.find((t) => t.id === key)?.delay ?? 0;
  const childStart = (c) => traceStart(`c${c.id}`);

  return (
    <div className="focus-view" ref={root}>
      <div
        ref={stage}
        className="focus-view__stage"
        style={layout ? { width: layout.SW, height: layout.SH } : { width: '100%', height: '100%' }}
      >
        {layout && (
          <svg className="focus-view__wires" width={layout.SW} height={layout.SH}>
            {layout.traces.map((t) => (
              <g
                key={t.id}
                className={`trace ${t.id[0] === 'r' ? 'trace--rel' : ''} ${hot === t.id ? 'is-hot' : ''}`}
                style={{ '--c': t.color, '--d': `${t.delay}s`, '--w': t.width, '--speed': `${t.speed}s` }}
              >
                <path className="trace__line" d={t.d} pathLength="1" />
                <path className="trace__spark" d={t.d} pathLength="1" />
                {t.vias.map(([x, y], k) => (
                  <polygon key={k} className="trace__via" points={hexagon(x, y)} />
                ))}
              </g>
            ))}
            {related.map((r) => {
              const b = layout.boxes.get(`r${r.id}`);
              return b ? (
                <path
                  key={`f${r.id}`}
                  className={`rel-frame ${hot === `r${r.id}` ? 'is-hot' : ''}`}
                  d={brackets(b.frame)}
                  style={{ '--c': r.color, '--d': `${traceStart(`r${r.id}`) + GROW}s` }}
                />
              ) : null;
            })}
          </svg>
        )}

        {/* Parents: only measured here, for the row's layout — they are
            drawn in 3D (KeywordNode). */}
        {chain.map((a) => (
          <span key={a.id} ref={ref(`a${a.id}`)} className="fv-node fv-node--parent fv-node--ghost" aria-hidden>
            <span className="fv-node__title">{briefOf(a)}</span>
            <span className="fv-node__badge">{badgeOf(a)}</span>
          </span>
        ))}

        <div ref={ref('focus')} className="fv-node fv-node--focus" style={{ ...place('focus'), '--c': node.color }}>
          <span className="fv-node__title">{labelOf(node, !!node.short_title)}</span>
          <span className="fv-node__badge">{badgeOf(node)}</span>
        </div>

        {children.map((c) => (
          <button
            key={c.id}
            ref={ref(`c${c.id}`)}
            type="button"
            className={`fv-node fv-node--child ${layout?.boxes.get(`c${c.id}`)?.side < 0 ? 'is-left' : ''}`}
            style={{ ...place(`c${c.id}`), '--c': c.color, '--d': `${childStart(c) + GROW}s` }}
            onClick={go(c.id)}
            onPointerEnter={() => setHot(`c${c.id}`)}
            onPointerLeave={() => setHot(null)}
          >
            <span className="fv-node__title">{childLabel(c)}</span>
            <span className="fv-node__badge">{badgeOf(c)}</span>
          </button>
        ))}

        {related.map((r) => (
          <button
            key={r.id}
            ref={ref(`r${r.id}`)}
            type="button"
            className="fv-node fv-node--related"
            style={{ ...place(`r${r.id}`), '--c': r.color, '--d': `${traceStart(`r${r.id}`) + GROW}s` }}
            onClick={go(r.id)}
            onPointerEnter={() => setHot(`r${r.id}`)}
            onPointerLeave={() => setHot(null)}
          >
            <span className="fv-node__title">{labelOf(r)}</span>
            <span className="fv-node__badge">{badgeOf(r)}</span>
          </button>
        ))}
      </div>

      {/* Back, out to the whole universe, forward: pinned to the bottom of
          the screen, outside the layer that zooms and follows the camera. */}
      <nav className="fv-nav">
        <button type="button" onClick={goBack} disabled={!canBack}>
          {'<<PREV'}
        </button>
        <button type="button" onClick={resetView}>
          [ESC]
        </button>
        <button type="button" onClick={goForward} disabled={!canForward}>
          {'NEXT>>'}
        </button>
      </nav>
    </div>
  );
}
