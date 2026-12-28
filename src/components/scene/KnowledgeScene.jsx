import { useLayoutEffect, useMemo } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useKnowledgeStore } from '../../store/knowledgeStore.js';
import { KeywordNode } from './KeywordNode.jsx';
import { ChainLinks } from './ChainLinks.jsx';
import { FocusAnchor } from './FocusAnchor.jsx';
import { createRng, generateShellPositions } from '../../utils/positions.js';
import { computeLayout, sceneState } from '../../utils/sceneLayout.js';
import { COLORS } from '../../utils/palette.js';
import { declutter } from '../../utils/declutter.js';

/**
 * The 3D scene: the root concepts floating on their shells, plus every
 * search hit ('hit' role, by tier) while a query is being typed, or — for a
 * focused node — its chain of parents ('parent', depth 1 = the parent; for
 * a framework or library, the section listing it and its language too),
 * standing where FocusView laid them out. The focus and its children are
 * a flat layer over this (components/ui/FocusView.jsx); the rest of the
 * cloud recedes behind them.
 */
function buildScene(roots, preview, focus) {
  const nodes = new Map(roots.map((n) => [n.id, n]));
  const roles = new Map();
  if (focus) {
    const chain = [...(focus.node.owners ?? []), ...focus.node.path];
    chain.forEach((a, i) => {
      if (!nodes.has(a.id)) nodes.set(a.id, a);
      roles.set(a.id, { type: 'parent', depth: chain.length - i });
    });
  } else if (preview) {
    const tierIndex = {};
    preview.results.forEach((r, i) => {
      const index = tierIndex[r.tier] ?? 0;
      tierIndex[r.tier] = index + 1;
      if (!nodes.has(r.node.id)) nodes.set(r.node.id, r.node);
      if (!roles.has(r.node.id)) roles.set(r.node.id, { type: 'hit', tier: r.tier, index, primary: i === 0 });
    });
  }
  return { nodes: [...nodes.values()], roles };
}

export function KnowledgeScene() {
  const roots = useKnowledgeStore((s) => s.roots);
  const preview = useKnowledgeStore((s) => s.preview);
  const focus = useKnowledgeStore((s) => s.focus);
  const size = useThree((s) => s.size);

  const { nodes, roles } = useMemo(() => buildScene(roots, preview, focus), [roots, preview, focus]);
  const layout = useMemo(() => computeLayout(size.width, size.height), [size.width, size.height]);
  useLayoutEffect(() => {
    sceneState.roles = roles;
    sceneState.revision++;
    sceneState.layout = layout;
  }, [roles, layout]);

  // Roots get fixed shell positions; any other node (a search hit, a
  // parent) flies in from the middle of the cloud.
  const rootPositions = useMemo(() => {
    const rng = createRng(Math.floor(performance.timeOrigin + performance.now()) & 0xffffffff);
    const positions = generateShellPositions(roots.length, rng);
    return new Map(roots.map((n, i) => [n.id, positions[i]]));
  }, [roots]);
  const origin = useMemo(() => [0, 0, 0], []);

  const clearColor = useMemo(() => new THREE.Color(COLORS.bg), []);
  useFrame((state) => {
    const { gl, scene } = state;
    // Animated transparent text must start from a clean framebuffer each
    // frame, or old glyph pixels smear into a solid sheet.
    gl.autoClear = true;
    gl.setClearColor(clearColor, 1);
    scene.background = clearColor;
    gl.clear(true, true, true);
    // Push overlapping hits apart; runs before the keywords' own frames.
    declutter(state);
  }, -1);

  return (
    <>
      {nodes.map((node) => (
        <KeywordNode key={node.id} node={node} initialPosition={rootPositions.get(node.id) ?? origin} />
      ))}
      <ChainLinks />
      <FocusAnchor />
    </>
  );
}
