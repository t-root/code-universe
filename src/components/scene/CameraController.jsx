import { useEffect, useRef } from 'react';
import { useThree, useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import { useKnowledgeStore } from '../../store/knowledgeStore.js';
import { damp } from '../../utils/animations.js';
import { FOCUS_CAMERA_RADIUS, FOCUS_Z, IDLE_CAMERA_RADIUS, sceneState } from '../../utils/sceneLayout.js';
import { deviceQuaternion, pageTwist, toPage } from '../../utils/screenRotation.js';

/**
 * Orbits the camera horizontally at eye level around the origin.
 *
 *   - Mouse / one-finger drag → rotate; wheel / pinch / vertical swipe →
 *     zoom in and out (the radius) — over a focused node's flat layer too,
 *     which zooms along (FocusAnchor)
 *   - Turning the device about the page's vertical axis → rotate, when the
 *     motion sensor is on (the [IMU] button, motionSensor.js)
 *   - Idle → slow auto-rotation
 *   - A new search preview or focused node → swing back to face +Z at the
 *     framing radius the layouts are computed for (a focused node's view
 *     has already zoomed itself to fit all its children, FocusView)
 */
export function CameraController() {
  const { camera, gl } = useThree();
  const orbit = useRef({ radius: IDLE_CAMERA_RADIUS, theta: 0.4 });
  const dragging = useRef(false);
  const lastPointer = useRef({ x: 0, y: 0 });
  const lastPinchDistance = useRef(null);
  const sensor = useRef({
    active: false,
    quat: new THREE.Quaternion(),
    offset: new THREE.Quaternion(),
    // Set on switching on: the next reading becomes the centre pose.
    needsOffset: false,
    twist: 0,
    // Camera angle the centre pose looks from.
    base: 0,
  });
  const autoRadius = useRef(0);
  const autoTheta = useRef(null);
  const lastRevision = useRef(-1);
  const lastMode = useRef('idle');

  useEffect(() => {
    const dom = gl.domElement;
    // Never through a focused node's flat layer.
    const clampRadius = () => {
      const min = useKnowledgeStore.getState().mode === 'focused' ? FOCUS_Z + 1.2 : 4;
      orbit.current.radius = THREE.MathUtils.clamp(orbit.current.radius, min, 36);
    };
    const zoom = (delta) => {
      orbit.current.radius += delta;
      autoRadius.current = 0;
      clampRadius();
    };

    // Drags start on the canvas itself (the 2D focus view and the search bar
    // lie on top of it, their labels take clicks); the wheel zooms over the
    // focus view as well.
    const onFocusView = (t) => t instanceof Element && !!t.closest('.focus-view');
    const onDown = (e) => {
      if (e.target !== dom || e.pointerType === 'touch') return;
      dragging.current = true;
      lastPointer.current = toPage(e.clientX, e.clientY);
    };
    const onMove = (e) => {
      if (e.pointerType === 'touch' || !dragging.current) return;
      const p = toPage(e.clientX, e.clientY);
      orbit.current.theta += (p.x - lastPointer.current.x) * 0.005;
      lastPointer.current = p;
    };
    const onUp = (e) => {
      if (e.pointerType !== 'touch') dragging.current = false;
    };
    const onWheel = (e) => {
      if (e.target !== dom && !onFocusView(e.target)) return;
      e.preventDefault();
      zoom(e.deltaY * 0.012);
    };

    const touchDistance = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const ours = (e) => e.target === dom || onFocusView(e.target);
    const onTouchStart = (e) => {
      if (!ours(e)) return;
      if (e.touches.length === 2) {
        dragging.current = false;
        lastPinchDistance.current = touchDistance(e.touches);
      } else if (e.touches.length === 1) {
        dragging.current = true;
        lastPinchDistance.current = null;
        lastPointer.current = toPage(e.touches[0].clientX, e.touches[0].clientY);
      }
    };
    const onTouchMove = (e) => {
      if (!ours(e)) return;
      e.preventDefault();
      if (e.touches.length === 2) {
        const distance = touchDistance(e.touches);
        if (lastPinchDistance.current !== null) zoom(-(distance - lastPinchDistance.current) * 0.012);
        lastPinchDistance.current = distance;
        return;
      }
      if (!dragging.current || e.touches.length !== 1) return;
      const p = toPage(e.touches[0].clientX, e.touches[0].clientY);
      const dx = p.x - lastPointer.current.x;
      const dy = p.y - lastPointer.current.y;
      lastPointer.current = p;
      // Horizontal swipe rotates; vertical swipe zooms (down = closer).
      orbit.current.theta -= dx * 0.005;
      zoom(-dy * 0.018);
    };
    const onTouchEnd = (e) => {
      dragging.current = e.touches.length === 1;
      lastPinchDistance.current = null;
      if (e.touches.length === 1) lastPointer.current = toPage(e.touches[0].clientX, e.touches[0].clientY);
    };

    window.addEventListener('pointerdown', onDown);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('touchstart', onTouchStart, { passive: false });
    window.addEventListener('touchmove', onTouchMove, { passive: false });
    window.addEventListener('touchend', onTouchEnd, { passive: true });
    window.addEventListener('touchcancel', onTouchEnd, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('touchstart', onTouchStart);
      window.removeEventListener('touchmove', onTouchMove);
      window.removeEventListener('touchend', onTouchEnd);
      window.removeEventListener('touchcancel', onTouchEnd);
    };
  }, [gl]);

  // Device orientation: only turning about the page's vertical axis steers
  // the camera. The pose the sensor was switched on in is the centre: held
  // there, the camera stays where it was looking; turned away, it swings by
  // twice the turn. The centre pose is the first reading after switching on
  // (on iOS no readings arrive before permission is granted).
  useEffect(() => {
    const s = sensor.current;
    const onOrientation = (e) => {
      if (!s.active) return;
      deviceQuaternion(s.quat, e);
      if (s.needsOffset) {
        s.offset.copy(s.quat);
        s.needsOffset = false;
      }
      s.twist = pageTwist(s.offset, s.quat);
    };
    const onToggle = (e) => {
      s.active = Boolean(e.detail?.enabled);
      if (s.active) {
        s.needsOffset = true;
        s.twist = 0;
        s.base = orbit.current.theta;
        autoTheta.current = null;
      }
    };
    window.addEventListener('deviceorientation', onOrientation, true);
    window.addEventListener('code-universe:sensor', onToggle);
    return () => {
      window.removeEventListener('deviceorientation', onOrientation, true);
      window.removeEventListener('code-universe:sensor', onToggle);
    };
  }, []);

  useFrame((_, dt) => {
    const { mode } = useKnowledgeStore.getState();
    const o = orbit.current;
    const s = sensor.current;

    const framing = mode === 'preview' || (mode === 'focused' && sceneState.focusFrame);
    if (framing && sceneState.revision !== lastRevision.current) {
      autoRadius.current = FOCUS_CAMERA_RADIUS;
      if (s.active) {
        // Steering: the centre pose now looks head-on (the nearest turn to
        // the old centre), so the camera swings there with the device.
        s.base = Math.PI / 2 + Math.round((s.base - Math.PI / 2) / (Math.PI * 2)) * Math.PI * 2;
      } else {
        autoTheta.current = Math.PI / 2;
      }
    }
    if (mode === 'idle' && lastMode.current !== 'idle') {
      autoRadius.current = IDLE_CAMERA_RADIUS;
      autoTheta.current = null;
    }
    lastRevision.current = sceneState.revision;
    lastMode.current = mode;

    if (s.active) o.theta = damp(o.theta, s.base - s.twist * 2.0, 5, dt);
    else if (mode === 'idle' && !dragging.current) o.theta += dt * 0.04;

    if (autoTheta.current !== null) {
      let diff = autoTheta.current - o.theta;
      while (diff > Math.PI) diff -= Math.PI * 2;
      while (diff < -Math.PI) diff += Math.PI * 2;
      o.theta = damp(o.theta, o.theta + diff, 2.5, dt);
      if (Math.abs(diff) < 0.02) autoTheta.current = null;
    }
    if (autoRadius.current > 0) {
      o.radius = damp(o.radius, autoRadius.current, 2.2, dt);
      if (Math.abs(o.radius - autoRadius.current) < 0.05) autoRadius.current = 0;
    }

    camera.position.x = damp(camera.position.x, o.radius * Math.cos(o.theta), 2.5, dt);
    camera.position.y = damp(camera.position.y, 0, 2.5, dt);
    camera.position.z = damp(camera.position.z, o.radius * Math.sin(o.theta), 2.5, dt);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
  }, -2);

  return null;
}
