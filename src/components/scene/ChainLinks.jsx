import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { useKnowledgeStore } from '../../store/knowledgeStore.js';
import { sceneState } from '../../utils/sceneLayout.js';
import {
  GLOW_WHITEN,
  MAX_POINTS,
  STREAK_STEPS,
  TRACE_DIM,
  hash01,
  pointAlong,
  streakAt,
  titleSide,
} from '../../utils/circuit.js';

// Room for the longest chain of parents (7 levels plus a framework's
// section and language) and the link down to the focus.
const MAX_LINKS = 16;
const MAX_SEGMENTS = MAX_LINKS * (2 * MAX_POINTS - 3);
const MAX_GLOW = MAX_LINKS * STREAK_STEPS;
// Once the parents have landed their traces grow out one after another,
// from the focus up the chain, each over GROW_TIME with a spark at its tip.
const START = 0.9;
const GROW_TIME = 0.45;
const STAGGER = 0.1;
const TIP = 0.5;
const CUT_PX = 7; // corner chamfer, as seen on screen

const _d = new THREE.Vector3();
const _d0 = new THREE.Vector3();
const _d1 = new THREE.Vector3();

/**
 * An orthogonal trace from a to b that runs only across the screen (never
 * into it): b's depth plane, facing the camera, holds the whole trace, and
 * a is first moved back along its own line of sight onto that plane — so it
 * still shows exactly where a is, but no leg runs toward the vanishing point
 * as a slanted line. `vertical`: up, across, up (into a parent above);
 * otherwise across, up / down, across (between two parents in a row).
 * Corners are cut at 45°, CUT_PX on screen. Returns the point count.
 */
function planeRoute(out, a, b, vertical, camera, H) {
  const fwd = camera.getWorldDirection(_d0);
  const right = _d1.setFromMatrixColumn(camera.matrixWorld, 0);
  const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
  const depthA = _d.subVectors(a, camera.position).dot(fwd);
  const depthB = _d.subVectors(b, camera.position).dot(fwd);
  if (depthA <= 0.05 || depthB <= 0.05) return 0;
  const start = new THREE.Vector3().subVectors(a, camera.position).multiplyScalar(depthB / depthA).add(camera.position);
  const delta = new THREE.Vector3().subVectors(b, start);
  const dx = delta.dot(right);
  const dy = delta.dot(up);
  const pts = [start.clone()];
  if (vertical) {
    pts.push(start.clone().addScaledVector(up, dy * 0.5));
    pts.push(pts[1].clone().addScaledVector(right, dx));
  } else {
    pts.push(start.clone().addScaledVector(right, dx * 0.5));
    pts.push(pts[1].clone().addScaledVector(up, dy));
  }
  pts.push(b.clone());
  // Legs too short to see (an endpoint straight above the other) drop out.
  const keep = pts.filter((p, i) => i === 0 || p.distanceTo(pts[i - 1]) > 1e-4);
  const ppu = H / (2 * Math.tan((camera.fov * Math.PI) / 360) * depthB);
  const cut = CUT_PX / ppu;
  let m = 0;
  out[m++].copy(keep[0]);
  for (let j = 1; j + 1 < keep.length; j++) {
    const l0 = keep[j].distanceTo(keep[j - 1]);
    const l1 = keep[j + 1].distanceTo(keep[j]);
    const r = Math.min(cut, l0 * 0.45, l1 * 0.45);
    out[m++].copy(keep[j - 1]).sub(keep[j]).setLength(r).add(keep[j]);
    out[m++].copy(keep[j + 1]).sub(keep[j]).setLength(r).add(keep[j]);
  }
  out[m++].copy(keep[keep.length - 1]);
  return m;
}

/**
 * The 3D circuit-board links of a focused node's chain of parents:
 * orthogonal traces, corners cut at 45° (planeRoute: each lies flat in a
 * plane facing the camera, at the depth of the parent it leads up to), from
 * the top of the focus's title up to its parent, and from each parent to the
 * next one up, a bright streak of current running along each. A trace takes the colour of the parent it leads up to.
 * (The links out to the children are drawn flat, with them — FocusView.)
 */
export function ChainLinks() {
  const focus = useKnowledgeStore((s) => s.focus);
  const traces = useRef();
  const streaks = useRef();
  const started = useRef({ frame: null, at: 0 });

  const buf = useMemo(
    () => ({
      positions: new Float32Array(MAX_SEGMENTS * 6),
      colors: new Float32Array(MAX_SEGMENTS * 6),
      glowPositions: new Float32Array(MAX_GLOW * 6),
      glowColors: new Float32Array(MAX_GLOW * 6),
      cut: Array.from({ length: 2 * MAX_POINTS }, () => new THREE.Vector3()),
      a: new THREE.Vector3(),
      b: new THREE.Vector3(),
      p: new THREE.Vector3(),
      r: new THREE.Vector3(),
      up: new THREE.Vector3(),
      c: new THREE.Color(),
      glow: new THREE.Color(),
      white: new THREE.Color(1, 1, 1),
    }),
    []
  );

  useFrame((state) => {
    const { positions, colors, glowPositions, glowColors, cut, a, b, p, r, up, c, glow, white } = buf;
    const time = state.clock.elapsedTime;
    const frame = sceneState.focusFrame;
    let seg = 0;
    let glows = 0;

    if (frame && focus && traces.current) {
      if (started.current.frame !== frame) started.current = { frame, at: time };
      const t0 = started.current.at + START;
      up.setFromMatrixColumn(state.camera.matrixWorld, 1);

      const addSeg = (x, y) => {
        if (seg >= MAX_SEGMENTS) return;
        positions.set([x.x, x.y, x.z, y.x, y.y, y.z], seg * 6);
        colors.set([c.r, c.g, c.b, c.r, c.g, c.b], seg * 6);
        seg++;
      };
      const addGlow = (x, kx, y, ky) => {
        if (glows >= MAX_GLOW) return;
        glowPositions.set([x.x, x.y, x.z, y.x, y.y, y.z], glows * 6);
        glowColors.set([glow.r * kx, glow.g * kx, glow.b * kx, glow.r * ky, glow.g * ky, glow.b * ky], glows * 6);
        glows++;
      };

      // Nearest first: focus -> parent, parent -> grandparent, ...
      const chain = [...frame.chain].reverse();
      chain.slice(0, MAX_LINKS).forEach((toId, i) => {
        const to = sceneState.registry.get(toId);
        if (!to || to.userData.inFlight) return;
        const grow = Math.min(1, (time - t0 - i * STAGGER) / GROW_TIME);
        if (grow <= 0) return;
        const fromId = i === 0 ? focus.node.id : chain[i - 1];
        if (i === 0) {
          // Up from the top of the focus's letters to the bottom of the
          // parent's badge (0.7 below its title, 0.32 tall: its letters end
          // about 0.84 down).
          a.copy(frame.focusTop);
          b.copy(to.position).addScaledVector(up, -0.84 * to.scale.x);
        } else {
          // Sideways, from the left of one parent's title to the right of
          // the next one up.
          const from = sceneState.registry.get(fromId);
          if (!from) return;
          titleSide(a, from, -1, state.camera);
          titleSide(b, to, 1, state.camera);
        }
        c.set(to.userData.color ?? '#00FF66');
        glow.copy(c).lerp(white, GLOW_WHITEN);
        const h = hash01(fromId, toId);
        const n = planeRoute(cut, a, b, i === 0, state.camera, state.size.height);
        if (n < 2) return;
        let length = 0;
        for (let j = 0; j + 1 < n; j++) length += cut[j].distanceTo(cut[j + 1]);

        const drawn = length * grow;
        let run = 0;
        for (let j = 0; j + 1 < n && run < drawn; j++) {
          const len = cut[j].distanceTo(cut[j + 1]);
          r.copy(cut[j + 1]);
          if (run + len > drawn) r.lerpVectors(cut[j], cut[j + 1], (drawn - run) / len);
          addSeg(cut[j], r);
          run += len;
        }
        // The spark riding a growing trace's tip, then the current running
        // up it once it is complete.
        let head = drawn;
        let trail = Math.min(TIP, drawn);
        if (grow >= 1 && length > 0) ({ head, trail } = streakAt(length, time, h));
        pointAlong(p, cut, n, head - trail);
        for (let k = 1; k <= STREAK_STEPS; k++) {
          pointAlong(r, cut, n, head - trail + (trail * k) / STREAK_STEPS);
          addGlow(p, (k - 1) / STREAK_STEPS, r, k / STREAK_STEPS);
          p.copy(r);
        }
      });
    }

    for (const [obj, count] of [
      [traces.current, seg],
      [streaks.current, glows],
    ]) {
      if (!obj) continue;
      const geom = obj.geometry;
      geom.setDrawRange(0, count * 2);
      geom.attributes.position.needsUpdate = true;
      geom.attributes.color.needsUpdate = true;
    }
  });

  return (
    <group>
      <lineSegments ref={traces} frustumCulled={false} renderOrder={1}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" array={buf.positions} count={MAX_SEGMENTS * 2} itemSize={3} />
          <bufferAttribute attach="attributes-color" array={buf.colors} count={MAX_SEGMENTS * 2} itemSize={3} />
        </bufferGeometry>
        <lineBasicMaterial vertexColors transparent opacity={TRACE_DIM * 1.6} depthWrite={false} />
      </lineSegments>
      <lineSegments ref={streaks} frustumCulled={false} renderOrder={1}>
        <bufferGeometry>
          <bufferAttribute attach="attributes-position" array={buf.glowPositions} count={MAX_GLOW * 2} itemSize={3} />
          <bufferAttribute attach="attributes-color" array={buf.glowColors} count={MAX_GLOW * 2} itemSize={3} />
        </bufferGeometry>
        <lineBasicMaterial vertexColors transparent blending={THREE.AdditiveBlending} depthWrite={false} toneMapped={false} />
      </lineSegments>
    </group>
  );
}
