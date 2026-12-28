import { useEffect, useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import { Text, Billboard } from '@react-three/drei';
import * as THREE from 'three';
import { useKnowledgeStore } from '../../store/knowledgeStore.js';
import { clusterTarget, createFlight, damp, floatingOffset, wanderingOffset } from '../../utils/animations.js';
import { CAMERA_FOV, sceneState } from '../../utils/sceneLayout.js';
import { COLORS, FONT } from '../../utils/palette.js';
import { badgeOf, briefOf, labelOf } from '../../utils/labels.js';

const TIER_DELAY = { center: 0, near: 0.05, medium: 0.12 };
const TAN_HALF_FOV = Math.tan((CAMERA_FOV * Math.PI) / 360);

/**
 * One keyword in 3D: a billboarded label plus a small category badge.
 * Floats in the cloud, flies into the preview cluster as a search hit, or
 * — as one of a focused node's parents — to its spot in the chain above
 * the focus (sceneState.focusFrame). Everything per-frame mutates refs
 * directly.
 */
export function KeywordNode({ node, initialPosition }) {
  const groupRef = useRef();
  const labelMaterial = useRef();
  const badgeMaterial = useRef();
  const flight = useRef(null);
  const layoutKey = useRef(null);
  const textWidth = useRef(0);
  const hovered = useRef(false);

  const color = node.color; // from the node's category in the DB
  const baseScale = (0.16 + ((node.importance ?? 5) / 10) * 0.23) * (node.scale ?? 1);
  // While searching, the badge shows how closely this word matches the
  // query instead of its child count.
  const percent = useKnowledgeStore((s) =>
    s.mode === 'preview' ? s.preview.results.find((r) => r.node.id === node.id)?.percent : undefined
  );
  const badge = badgeOf(node, percent);
  // In a focused node's chain of parents the view already says where it
  // belongs: the title drops its "(JavaScript)" suffix (as FocusView lays
  // the row out).
  const isParent = useKnowledgeStore((s) => {
    const f = s.focus?.node;
    return !!f && (f.path.some((p) => p.id === node.id) || (f.owners ?? []).some((o) => o.id === node.id));
  });
  const label = isParent ? briefOf(node) : labelOf(node);
  const phase = (node.id * 2.399) % (Math.PI * 2);

  const basePos = useMemo(() => new THREE.Vector3(...initialPosition), [initialPosition]);
  const target = useMemo(() => new THREE.Vector3(), []);
  const offset = useMemo(() => new THREE.Vector3(), []);
  const anchor = useMemo(() => new THREE.Vector3(), []);

  useEffect(() => {
    const g = groupRef.current;
    sceneState.registry.set(node.id, g);
    return () => {
      if (sceneState.registry.get(node.id) === g) sceneState.registry.delete(node.id);
    };
  }, [node.id]);

  useFrame((state, dt) => {
    const g = groupRef.current;
    const time = state.clock.elapsedTime;
    const { mode, preview } = useKnowledgeStore.getState();
    const role = sceneState.roles.get(node.id);
    const L = sceneState.layout;
    const closeness = preview?.closeness ?? 0;

    // ---- Where it should be.
    let steady = false;
    // A parent's spot, once FocusView has laid the chain out.
    const spot = role?.type === 'parent' ? sceneState.focusFrame?.ancestors.get(node.id) : undefined;
    if (role?.type === 'parent') {
      // Held still: the chain's traces are routed from these very spots.
      target.copy(spot ? spot.pos : g.position);
      steady = true;
    } else if (role?.type === 'hit') {
      // The whole cluster starts toward the right edge and slides to the
      // centre as the query gets closer to the top match's full title.
      const k = 1 - closeness;
      anchor.set(L.edgeX * k, k, -2.5 * k);
      target.copy(clusterTarget(role.tier, role.index, node.id * 7.3)).add(anchor);
      steady = role.primary;
    } else {
      target.copy(basePos);
      if (mode !== 'idle') {
        // Not part of the current query: recede into a rear layer.
        target.multiplyScalar(1.08);
        target.z = -Math.abs(basePos.z) * 0.35 - 1;
      }
    }
    if (!steady) {
      const amp = role || mode !== 'idle' ? 0.12 : 0.4;
      offset.copy(floatingOffset(time, phase, amp, amp, amp * 0.75));
      const wander = role ? 0.16 : mode !== 'idle' ? 0.8 : 1.55;
      offset.add(wanderingOffset(time, phase + node.id * 1.37, wander, wander * 0.72, wander * 0.9));
      target.add(offset);
    }

    // ---- Declutter: remember the planned spot, then ease toward the push
    // that keeps this label off its neighbours (utils/declutter.js).
    (g.userData.base ??= new THREE.Vector3()).copy(target);
    const want = sceneState.nudge.get(node.id);
    const nudge = (g.userData.nudge ??= new THREE.Vector3());
    nudge.set(
      damp(nudge.x, want?.x ?? 0, 10, dt),
      damp(nudge.y, want?.y ?? 0, 10, dt),
      damp(nudge.z, want?.z ?? 0, 10, dt)
    );
    target.add(nudge);

    // ---- How it gets there: an arc once per layout change, then settle.
    const key = `${role?.type ?? mode}|${role?.tier ?? ''}|${role?.index ?? ''}|${sceneState.revision}`;
    if (key !== layoutKey.current) {
      layoutKey.current = key;
      const distance = g.position.distanceTo(target);
      flight.current = createFlight(g.position, target, {
        delay: (TIER_DELAY[role?.tier] ?? 0) + (node.id % 12) * 0.02,
        duration: Math.min(1.6, 0.25 + distance * 0.08),
        arcHeight: 0.6 + Math.min(2.4, distance * 0.18),
      });
      flight.current.startTime = time;
    }
    const f = flight.current;
    if (f) {
      f.end.copy(target);
      if (!f.hasStarted && time - f.startTime >= f.delay) {
        f.hasStarted = true;
        f.startTime = time;
      }
      if (f.hasStarted) {
        const t = Math.min(1, (time - f.startTime) / f.duration);
        f.pointAt(g.position, 1 - Math.pow(1 - t, 3));
        if (t >= 1) flight.current = null;
      }
    } else if (role?.type === 'parent') {
      // Landed: exactly on its spot, where its traces start.
      g.position.copy(target);
    } else {
      g.position.set(
        damp(g.position.x, target.x, 6, dt),
        damp(g.position.y, target.y, 6, dt),
        damp(g.position.z, target.z, 6, dt)
      );
    }
    // Still landing (ChainLinks waits for a parent to land before wiring it).
    g.userData.inFlight = !!flight.current;

    // ---- How big and how bright. Unrelated keywords: a quiet backdrop,
    // quieter still behind a focused node.
    let scale = baseScale;
    let opacity = mode === 'idle' ? 0.38 : mode === 'focused' ? 0.07 : 0.22;
    if (role?.type === 'parent') {
      // Exactly the size the row was laid out at (sceneState.focusFrame).
      scale = spot ? spot.scale : 0.001;
      opacity = spot ? 0.9 : 0;
      if (hovered.current) {
        scale *= 1.12;
        opacity = 1;
      }
    } else if (role?.type === 'hit') {
      if (role.primary) {
        scale = baseScale * (1 + 0.5 * closeness);
        opacity = 0.55 + 0.45 * closeness;
      } else {
        scale = baseScale * (role.tier === 'near' ? 0.82 : 0.68);
        opacity = role.tier === 'near' ? 0.85 : 0.7;
      }
    } else if (mode !== 'idle') {
      scale = baseScale * 0.9;
    }
    // Background words lying under a search hit get out of the way.
    if (g.userData.occluded) opacity *= 0.15;
    if (hovered.current && mode !== 'focused') {
      scale *= 1.4;
      opacity = 1;
    }
    // Never let a label loom over the camera.
    const distance = g.position.distanceTo(state.camera.position);
    if (role?.type !== 'parent') scale *= THREE.MathUtils.clamp(distance / 6, 0.12, 1);
    // Nor be wider than a share of the visible width at its depth.
    if (textWidth.current > 0 && role?.type !== 'parent') {
      const visibleW = 2 * TAN_HALF_FOV * distance * (state.size.width / state.size.height);
      scale = Math.min(scale, (visibleW * 0.45) / textWidth.current);
    }
    g.scale.setScalar(damp(g.scale.x, scale, 5, dt));

    const material = labelMaterial.current;
    material.opacity = damp(material.opacity, opacity, 4, dt);
    const tint = role?.primary && closeness > 0.5 ? COLORS.highlight : color;
    material.color.set(tint);
    badgeMaterial.current.color.set(tint);
    badgeMaterial.current.opacity = material.opacity * 0.75;
    g.userData.opacity = material.opacity;
    g.userData.color = color;
  });

  const measure = (mesh) => {
    const b = mesh.textRenderInfo?.blockBounds;
    if (b && groupRef.current) {
      textWidth.current = b[2] - b[0];
      groupRef.current.userData.textWidth = textWidth.current;
      // Where the glyphs are (at scale 1): the chain's traces run right up
      // to the side of a parent's title (ChainLinks, titleSide).
      const v = mesh.textRenderInfo.visibleBounds;
      if (v) groupRef.current.userData.titleBox = { x0: v[0], y0: v[1], x1: v[2], y1: v[3] };
    }
  };

  // Behind a focused node the cloud is only a backdrop: it takes no clicks
  // (its parents do).
  const interactive = () =>
    useKnowledgeStore.getState().mode !== 'focused' || sceneState.roles.get(node.id)?.type === 'parent';
  const handleClick = (e) => {
    if (!interactive()) return;
    e.stopPropagation();
    useKnowledgeStore.getState().focusNode(node.id);
  };
  const handlePointerOver = (e) => {
    if (!interactive()) return;
    e.stopPropagation();
    hovered.current = true;
    document.body.style.cursor = 'pointer';
  };
  const handlePointerOut = () => {
    hovered.current = false;
    document.body.style.cursor = 'auto';
  };

  return (
    <group ref={groupRef} position={initialPosition} scale={0.001}>
      <Billboard>
        <Text
          font={FONT}
          fontSize={1}
          anchorX="center"
          anchorY="middle"
          onClick={handleClick}
          onPointerOver={handlePointerOver}
          onPointerOut={handlePointerOut}
          renderOrder={2}
          onSync={measure}
        >
          {label}
          <meshBasicMaterial
            ref={labelMaterial}
            attach="material"
            color={color}
            transparent
            opacity={0}
            depthWrite={false}
            toneMapped={false}
          />
        </Text>
        <Text
          font={FONT}
          position={[0, -0.7, 0]}
          fontSize={0.32}
          anchorX="center"
          anchorY="middle"
          renderOrder={3}
          onSync={(mesh) => {
            const b = mesh.textRenderInfo?.blockBounds;
            if (b && groupRef.current) groupRef.current.userData.badgeWidth = b[2] - b[0];
          }}
        >
          {badge}
          <meshBasicMaterial
            ref={badgeMaterial}
            attach="material"
            color={color}
            transparent
            opacity={0}
            depthWrite={false}
            toneMapped={false}
          />
        </Text>
      </Billboard>
    </group>
  );
}
