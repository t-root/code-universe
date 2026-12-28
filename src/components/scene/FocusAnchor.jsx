import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { FOCUS_CAMERA_RADIUS, FOCUS_Z, sceneState } from '../../utils/sceneLayout.js';

const v = new THREE.Vector3();
const d = new THREE.Vector3();
const dir = new THREE.Vector3();

/**
 * Keeps the flat layer of a focused node (FocusView: the focus and its
 * children) stuck to its spot in the 3D scene: every frame it is moved to
 * where the camera shows the focus's anchor point, and scaled by how near
 * that point is — so zooming and turning the camera carry the flat layer
 * along with the 3D parents above it, as if it stood in the scene, always
 * facing the camera.
 */
export function FocusAnchor() {
  useFrame((state) => {
    const frame = sceneState.focusFrame;
    const el = sceneState.stageEl;
    if (!frame || !el) return;
    const { camera, size } = state;
    camera.getWorldDirection(dir);
    const depth = d.subVectors(frame.anchor, camera.position).dot(dir);
    if (depth <= 0.2) {
      el.style.visibility = 'hidden';
      return;
    }
    el.style.visibility = '';
    v.copy(frame.anchor).project(camera);
    const x = (v.x + 1) * 0.5 * size.width;
    const y = (1 - v.y) * 0.5 * size.height;
    // Seen from the framing camera the layer is at scale s0; nearer or
    // further, in proportion.
    const s = frame.s0 * ((FOCUS_CAMERA_RADIUS - FOCUS_Z) / depth);
    el.style.transform = `translate(${x - frame.cx * s}px, ${y - frame.cy * s}px) scale(${s})`;
  });
  return null;
}
