import * as THREE from 'three';

export const CAMERA_FOV = 68;
// CameraController frames a search preview, or a focused node, from this
// orbit radius, on +Z.
export const FOCUS_CAMERA_RADIUS = 11;
export const IDLE_CAMERA_RADIUS = 8;
// The depth the focused node (and the flat layer of its children) sits at.
export const FOCUS_Z = 4.8;
const TAN_HALF = Math.tan((CAMERA_FOV * Math.PI) / 360);

// Per-frame state shared by the 3D scene outside React: roles are written
// by KnowledgeScene when the store changes ('hit' for search results,
// 'parent' for the focus's chain of parents; everything else is the
// floating cloud), every KeywordNode registers its Object3D, and declutter
// stores each label's push.
export const sceneState = {
  roles: new Map(),
  registry: new Map(),
  nudge: new Map(),
  // Bumped whenever the roles or the focus frame change: every node then
  // flies to its new spot once, and the camera swings round to frame it.
  revision: 0,
  layout: computeLayout(16, 9),
  // A focused node: its children are drawn flat (FocusView) on a layer that
  // follows the camera (FocusAnchor), its parents stand in 3D. Written by
  // FocusView once it has laid them out:
  //   anchor    world point of the focus's centre
  //   focusTop  world point of the top of the focus's title
  //   cx, cy    the focus's centre on the flat layer (layer px)
  //   s0        the layer's scale seen from the framing camera — how far
  //             it is zoomed in (few children) or out (many) to fit
  //   ancestors parent id -> { pos, scale } in world units
  //   chain     parent ids, top-down (language first)
  focusFrame: null,
  // The flat layer's element (FocusView), moved every frame (FocusAnchor).
  stageEl: null,
};

/**
 * `center`: where the camera looks while a search preview is shown.
 * `edgeX`: how far right a preview cluster starts before it slides to the
 * centre as the query gets closer to the top match's full title.
 */
export function computeLayout(width, height) {
  const aspect = width / height;
  const edgeX = TAN_HALF * (FOCUS_CAMERA_RADIUS - 2.3) * aspect * 0.6;
  return { center: new THREE.Vector3(0, 0, FOCUS_Z), edgeX };
}

// Pixels per world unit at depth z, seen from the framing camera (on +Z at
// FOCUS_CAMERA_RADIUS, looking at the origin) in a viewport H px tall.
export function framePpu(z, H) {
  return H / (2 * TAN_HALF * (FOCUS_CAMERA_RADIUS - z));
}

// The world point at depth z that the framing camera shows at screen
// point (x, y) of a W x H viewport.
export function frameToWorld(out, x, y, z, W, H) {
  const halfH = TAN_HALF * (FOCUS_CAMERA_RADIUS - z);
  return out.set((x / W * 2 - 1) * halfH * (W / H), (1 - (y / H) * 2) * halfH, z);
}
