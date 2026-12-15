import { Canvas, useFrame } from '@react-three/fiber';
import gsap from 'gsap';
import { useEffect, useMemo, useRef } from 'react';
import { CatmullRomCurve3, MathUtils, TubeGeometry, Vector3, type Group } from 'three';

// The same shapes as img/logo.svg, in its 48 by 48 space. If you change one, change the other.
const [X, Y, BEND] = [24, 18.3, 14]; // the coin's centre, and how far from it the strap runs
const FOOT = 42.5;
const HALF_STRAP = 3.5;

const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

function strapPoints() {
  const stem = Array.from({ length: 8 }, (_, i) => new Vector3(X - BEND, MathUtils.lerp(FOOT, Y, i / 8), 0));
  const loop = Array.from({ length: 49 }, (_, i) => {
    const angle = Math.PI * (1 + (i / 48) * 1.5);
    return new Vector3(X + BEND * Math.cos(angle), Y + BEND * Math.sin(angle), 0);
  });
  return [...stem, ...loop];
}

function Shape({ refusals }: { refusals: number }) {
  const looking = useRef<Group>(null);
  const shape = useRef<Group>(null);
  const coin = useRef<Group>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const strap = useMemo(() => new TubeGeometry(new CatmullRomCurve3(strapPoints()), 160, HALF_STRAP, 24), []);

  useEffect(() => {
    const move = (e: PointerEvent) => {
      pointer.current = { x: (e.clientX / innerWidth) * 2 - 1, y: (e.clientY / innerHeight) * 2 - 1 };
    };
    if (!still) addEventListener('pointermove', move, { passive: true });
    return () => removeEventListener('pointermove', move);
  }, []);

  // It turns towards the pointer and floats a little.
  useFrame(({ clock }, delta) => {
    if (still || !looking.current) return;
    const { rotation, position } = looking.current;
    rotation.y = MathUtils.damp(rotation.y, -0.38 + pointer.current.x * 0.5, 4, delta);
    rotation.x = MathUtils.damp(rotation.x, 0.1 + pointer.current.y * 0.3, 4, delta);
    position.y = Math.sin(clock.elapsedTime * 1.4) * 0.5;
  });

  // Every answer here is a no: the coin runs for the gap, and the strap pulls it back.
  useEffect(() => {
    if (still || refusals === 0 || !shape.current || !coin.current) return;
    const pull = gsap.timeline({ delay: 0.2 })
      .to(coin.current.position, { x: X - 3.4, y: Y + 3.4, duration: 0.22, ease: 'power3.in' })
      .to(shape.current.rotation, { keyframes: { z: [0, 0.13, -0.06, 0] }, duration: 0.7, ease: 'sine.out' })
      .to(coin.current.position, { x: X, y: Y, duration: 0.8, ease: 'elastic.out(1, 0.45)' }, '<0.08');
    return () => { pull.progress(1).kill(); };
  }, [refusals]);

  const blue = <meshStandardMaterial color="#1f4bb0" roughness={0.38} />;
  return (
    <group ref={looking} rotation={[0.1, -0.38, 0]}>
      <group ref={shape}>
        {/* SVG's y axis points down, so the drawing is flipped and centred. */}
        <group scale={[1, -1, 1]} position={[-X, 23.4, 0]}>
          <mesh geometry={strap}>{blue}</mesh>
          {/* The strap's two round ends. */}
          <mesh position={[X - BEND, FOOT, 0]}><sphereGeometry args={[HALF_STRAP, 32, 24]} />{blue}</mesh>
          <mesh position={[X, Y + BEND, 0]}><sphereGeometry args={[HALF_STRAP, 32, 24]} />{blue}</mesh>
          <group ref={coin} position={[X, Y, 0]}>
            <mesh rotation={[Math.PI / 2, 0, 0]}>
              <cylinderGeometry args={[5.5, 5.5, 3, 64]} />
              <meshStandardMaterial color="#ffc61a" roughness={0.5} />
            </mesh>
          </group>
        </group>
      </group>
    </group>
  );
}

export default function Mark({ refusals, running }: { refusals: number; running: boolean }) {
  return (
    <Canvas
      flat // keeps the brand colours as they are
      aria-hidden="true" dpr={[1, 2]} frameloop={still ? 'demand' : running ? 'always' : 'never'}
      camera={{ position: [0, 0, 104], fov: 32 }} gl={{ alpha: true, antialias: true }}
    >
      <hemisphereLight args={['#ffffff', '#c3cfea', 1.9]} />
      <directionalLight position={[-30, 50, 60]} intensity={1.7} />
      <directionalLight position={[50, -10, 30]} intensity={0.5} color="#9dbcff" />
      <Shape refusals={refusals} />
    </Canvas>
  );
}
