import { Canvas, useFrame } from '@react-three/fiber';
import gsap from 'gsap';
import { useEffect, useMemo, useRef } from 'react';
import { CatmullRomCurve3, ExtrudeGeometry, MathUtils, TubeGeometry, Vector3, type Group } from 'three';
import { SVGLoader } from 'three/examples/jsm/loaders/SVGLoader.js';

// The same shapes as img/logo.svg, in its 48 by 48 space. If you change one, change the other.
const CAP = 'M9.5 21.5C9 12 13 5.5 20 4.5c7-1 10 2.5 15 2 6-.6 9.5 4 8.5 8.5-.8 3.6-3.5 5-6 5.5C29 15.5 18 16 9.5 21.5Z';
const BAND = [[8, 25.5], [13.4, 21.9], [19.2, 20], [25.2, 19.4], [30.8, 19.9], [35.8, 21.1], [40, 23]] as const;

const still = matchMedia('(prefers-reduced-motion: reduce)').matches;

function Head({ refusals }: { refusals: number }) {
  const looking = useRef<Group>(null);
  const head = useRef<Group>(null);
  const pointer = useRef({ x: 0, y: 0 });

  const [cap, band] = useMemo(() => {
    const { paths } = new SVGLoader().parse(`<svg xmlns="http://www.w3.org/2000/svg"><path d="${CAP}"/></svg>`);
    const depth = 7;
    const cloth = new ExtrudeGeometry(paths[0]!.toShapes(), {
      depth, bevelSize: 1.2, bevelOffset: -1.2, bevelThickness: 2.6, bevelSegments: 10, curveSegments: 32,
    }).translate(0, 0, -depth / 2);
    const curve = new CatmullRomCurve3(BAND.map(([x, y], i) => new Vector3(x, y, 5.5 * Math.sin((i / (BAND.length - 1)) * Math.PI))));
    return [cloth, new TubeGeometry(curve, 48, 1.75, 16)];
  }, []);

  useEffect(() => {
    const move = (e: PointerEvent) => {
      pointer.current = { x: (e.clientX / innerWidth) * 2 - 1, y: (e.clientY / innerHeight) * 2 - 1 };
    };
    if (!still) addEventListener('pointermove', move, { passive: true });
    return () => removeEventListener('pointermove', move);
  }, []);

  // It looks towards the pointer and breathes a little.
  useFrame(({ clock }, delta) => {
    if (still || !looking.current) return;
    const { rotation, position } = looking.current;
    rotation.y = MathUtils.damp(rotation.y, -0.38 + pointer.current.x * 0.5, 4, delta);
    rotation.x = MathUtils.damp(rotation.x, 0.1 + pointer.current.y * 0.3, 4, delta);
    position.y = Math.sin(clock.elapsedTime * 1.4) * 0.5;
  });

  // Every answer here is a no, so it shakes its head.
  useEffect(() => {
    if (still || refusals === 0 || !head.current) return;
    const shake = gsap.timeline({ delay: 0.3 })
      .to(head.current.rotation, { keyframes: { y: [0, -0.7, 0.65, -0.5, 0.3, 0] }, duration: 0.95, ease: 'sine.inOut' })
      .to(head.current.rotation, { keyframes: { z: [0, 0.07, -0.05, 0] }, duration: 0.95, ease: 'sine.inOut' }, 0);
    return () => { shake.progress(1).kill(); };
  }, [refusals]);

  return (
    <group ref={looking} rotation={[0.1, -0.38, 0]}>
      <group ref={head}>
        {/* SVG's y axis points down, so the drawing is flipped and centred. */}
        <group scale={[1, -1, 1]} position={[-24.5, 23, 0]}>
          <mesh position={[24, 30, 0]}>
            <torusGeometry args={[12, 3.6, 40, 96]} />
            <meshStandardMaterial color="#1f4bb0" roughness={0.38} />
          </mesh>
          <mesh geometry={cap}><meshStandardMaterial color="#ffc61a" roughness={0.62} /></mesh>
          <mesh geometry={band}><meshStandardMaterial color="#ffd04a" roughness={0.62} /></mesh>
        </group>
      </group>
    </group>
  );
}

export default function Oga({ refusals, running }: { refusals: number; running: boolean }) {
  return (
    <Canvas
      flat // keeps the brand colours as they are
      aria-hidden="true" dpr={[1, 2]} frameloop={still ? 'demand' : running ? 'always' : 'never'}
      camera={{ position: [0, 0, 92], fov: 32 }} gl={{ alpha: true, antialias: true }}
    >
      <hemisphereLight args={['#ffffff', '#c3cfea', 1.9]} />
      <directionalLight position={[-30, 50, 60]} intensity={1.7} />
      <directionalLight position={[50, -10, 30]} intensity={0.5} color="#9dbcff" />
      <Head refusals={refusals} />
    </Canvas>
  );
}
