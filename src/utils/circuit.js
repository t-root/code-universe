import * as THREE from 'three';

// Circuit-board wiring for the 3D links between the focus and its parents
// (ChainLinks): a bright streak of "current" running along each trace like
// electricity down a wire, and where a trace meets a keyword's title.

export const MAX_POINTS = 5; // per routed trace, endpoints included (so also segments per trace)
// The moving streak: world length, speed and how many fading pieces.
const STREAK_LENGTH = 0.9;
const STREAK_SPEED = 1.1;
export const STREAK_STEPS = 10;
// How far a streak's colour is lit toward white from its trace's.
export const GLOW_WHITEN = 0.45;
// How bright a trace is under its streak.
export const TRACE_DIM = 0.35;

// Stable pseudo-random value in [0, 1) for a pair of ids, so a trace keeps
// the same shape frame after frame while its endpoints move.
export function hash01(a, b) {
  const x = Math.sin(a * 127.1 + b * 311.7) * 43758.5453;
  return x - Math.floor(x);
}

// Point `dist` along the polyline pts[0..n-1], clamped to its ends.
export function pointAlong(out, pts, n, dist) {
  if (dist <= 0) return out.copy(pts[0]);
  for (let j = 0; j + 1 < n; j++) {
    const len = pts[j].distanceTo(pts[j + 1]);
    if (dist <= len) return out.lerpVectors(pts[j], pts[j + 1], len > 0 ? dist / len : 0);
    dist -= len;
  }
  return out.copy(pts[n - 1]);
}

// Where a trace's streak is at `time`: its head's distance along the trace
// and which pass this is (how many streaks have run down it before). It runs
// from the start outward, fully leaving the far end before the next enters.
export function streakAt(length, time, h) {
  const trail = Math.min(STREAK_LENGTH, length * 0.6);
  const span = length + trail;
  const t = (time * STREAK_SPEED) / span + h;
  return { head: (t % 1) * span, trail, pass: Math.floor(t) };
}

const _right = new THREE.Vector3();
const _up = new THREE.Vector3();

// Where a trace that only reaches a keyword's text meets it: the side of
// its title (`side` -1 left, +1 right) at the title's mid-height, from the
// glyph bounds KeywordNode measures; its centre until they are measured.
export function titleSide(out, g, side, camera) {
  out.copy(g.position);
  const box = g.userData.titleBox;
  if (!box) return out;
  const s = g.scale.x;
  _right.setFromMatrixColumn(camera.matrixWorld, 0);
  _up.setFromMatrixColumn(camera.matrixWorld, 1);
  return out
    .addScaledVector(_right, (side > 0 ? box.x1 : box.x0) * s)
    .addScaledVector(_up, ((box.y0 + box.y1) / 2) * s);
}
