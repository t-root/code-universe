import * as THREE from 'three';
import { sceneState } from './sceneLayout.js';
import { pageRect } from './screenRotation.js';

// Screen-space label declutter for the search preview, run once per frame
// before the keywords move.
//
// Every search hit is projected to the screen as a rectangle — title plus
// badge — at where it is drawn minus the push it already has. Overlapping
// rectangles are pushed apart, mostly vertically since labels are wide; the
// top hit and the search bar don't move. The push is stored per node in
// sceneState.nudge (world units) and each KeywordNode eases toward it.
// Background keywords whose rectangle falls on a hit are flagged
// userData.occluded so they fade out.

const PAD = 7; // px of breathing room around each label
const ITERATIONS = 6;
// A title is 1 unit tall at scale 1 with the badge 0.7 below it (0.32 tall):
// the block spans +0.5 .. -0.86 around the node's origin.
const LABEL_TOP = 0.5;
const LABEL_BOTTOM = 0.86;

const v = new THREE.Vector3();
const d = new THREE.Vector3();
const camDir = new THREE.Vector3();
const right = new THREE.Vector3();
const up = new THREE.Vector3();
const unpushed = new THREE.Vector3();
const pairSign = new Map(); // "a|b" -> +1 / -1: which way a goes, kept while they overlap

// Screen position (px) of a world point and pixels per world unit at its depth.
function project(p, camera, W, H, tanHalf) {
  const depth = d.copy(p).sub(camera.position).dot(camDir);
  if (depth <= 0.05) return null;
  v.copy(p).project(camera);
  return { x: (v.x + 1) * 0.5 * W, y: (1 - v.y) * 0.5 * H, ppu: H / (2 * tanHalf * depth) };
}

function labelRect(g, base, camera, W, H, tanHalf) {
  const s = project(base, camera, W, H, tanHalf);
  if (!s) return null;
  const scale = g.scale.x;
  if (!Number.isFinite(scale) || !Number.isFinite(s.x) || !Number.isFinite(s.y)) return null;
  const width = Math.max(g.userData.textWidth ?? 1, g.userData.badgeWidth ?? 0, 0.6) * scale * s.ppu;
  const top = LABEL_TOP * scale * s.ppu;
  const bottom = LABEL_BOTTOM * scale * s.ppu;
  return {
    cx: s.x,
    cy: s.y + (bottom - top) / 2,
    hw: width / 2 + PAD,
    hh: (top + bottom) / 2 + PAD,
    ppu: s.ppu,
  };
}

export function declutter(state) {
  const { camera, size } = state;
  const W = size.width;
  const H = size.height;
  const tanHalf = Math.tan((camera.fov * Math.PI) / 360);
  camera.getWorldDirection(camDir);
  right.setFromMatrixColumn(camera.matrixWorld, 0);
  up.setFromMatrixColumn(camera.matrixWorld, 1);
  const nudge = sceneState.nudge;

  // ---- Search hits.
  const items = [];
  for (const [id, role] of sceneState.roles) {
    const g = sceneState.registry.get(id);
    if (!g || !g.userData.base || g.scale.x < 0.01) continue;
    const base = unpushed.copy(g.position);
    if (g.userData.nudge) base.sub(g.userData.nudge);
    const r = labelRect(g, base, camera, W, H, tanHalf);
    if (!r) continue;
    r.id = id;
    r.dx = 0;
    r.dy = 0;
    r.fixed = role.type === 'hit' && role.primary;
    items.push(r);
  }
  // The 2D search bar sits over the top of the canvas: nothing may hide under it.
  const bar = items.length && document.querySelector('.search-bar');
  if (bar) {
    const b = pageRect(bar);
    items.push({ cx: b.cx, cy: b.cy, hw: b.hw + PAD, hh: b.hh + PAD, dx: 0, dy: 0, fixed: true });
  }

  // ---- Relax overlaps.
  const seen = new Set();
  for (let it = 0; it < ITERATIONS; it++) {
    for (let i = 0; i < items.length; i++) {
      const a = items[i];
      for (let j = i + 1; j < items.length; j++) {
        const b = items[j];
        if (a.fixed && b.fixed) continue;
        const ax = a.cx + a.dx, ay = a.cy + a.dy;
        const bx = b.cx + b.dx, by = b.cy + b.dy;
        const ox = a.hw + b.hw - Math.abs(ax - bx);
        const oy = a.hh + b.hh - Math.abs(ay - by);
        if (ox <= 0 || oy <= 0) continue;
        const key = `${a.id ?? 'o' + i}|${b.id ?? 'o' + j}`;
        seen.add(key);
        const wa = a.fixed ? 0 : b.fixed ? 1 : 0.5;
        const wb = 1 - wa;
        // Vertical unless the horizontal overlap is much smaller.
        if (oy <= ox * 1.6) {
          let sign = pairSign.get(key);
          if (sign === undefined) {
            sign = Math.abs(ay - by) > 1 ? Math.sign(ay - by) : (a.id ?? i) < (b.id ?? j) ? -1 : 1;
            pairSign.set(key, sign);
          }
          a.dy += sign * oy * wa;
          b.dy -= sign * oy * wb;
        } else {
          const sign = Math.sign(ax - bx) || 1;
          a.dx += sign * ox * wa;
          b.dx -= sign * ox * wb;
        }
      }
    }
  }
  for (const key of pairSign.keys()) if (!seen.has(key)) pairSign.delete(key);

  // ---- Screen push -> world offset at each label's depth.
  const active = new Set();
  for (const r of items) {
    if (r.id === undefined) continue;
    active.add(r.id);
    if (r.fixed || (r.dx === 0 && r.dy === 0) || !Number.isFinite(r.dx + r.dy + r.ppu)) {
      nudge.delete(r.id);
      continue;
    }
    let n = nudge.get(r.id);
    if (!n) nudge.set(r.id, (n = new THREE.Vector3()));
    n.copy(right).multiplyScalar(r.dx / r.ppu).addScaledVector(up, -r.dy / r.ppu);
  }
  for (const id of nudge.keys()) if (!active.has(id)) nudge.delete(id);

  // ---- Background keywords under a hit fade out.
  const shown = items.map((r) => ({ cx: r.cx + r.dx, cy: r.cy + r.dy, hw: r.hw, hh: r.hh }));
  const overlaps = (a, b) => Math.abs(a.cx - b.cx) < a.hw + b.hw - PAD && Math.abs(a.cy - b.cy) < a.hh + b.hh - PAD;
  for (const [id, g] of sceneState.registry) {
    let hidden = false;
    if (shown.length && !sceneState.roles.has(id)) {
      const r = labelRect(g, g.position, camera, W, H, tanHalf);
      if (r) hidden = shown.some((s) => overlaps(r, s));
    }
    g.userData.occluded = hidden;
  }
}
