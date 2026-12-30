import './studio.css';

import type { PlushieViewer } from 'plushies/viewer';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { drawPlushie } from './drawPlushie';
import {
  EYES,
  FABRICS,
  GLASSES,
  HATS,
  KINDS,
  MOUSTACHES,
  MOUTHS,
  NECKS,
  PINS,
  type PlushieLook,
  randomLook,
} from './look';
import { type Gesture, gestures, idle, type Motion, motion, rest } from './motion';
import { loadPlushies } from './runtime';

const initial: PlushieLook = {
  kind: 'squircle',
  fabric: 'plush',
  color: '#f59787',
  eyes: 'dot',
  mouth: 'cat',
  cheeks: true,
  hat: 'beanie',
  pin: 'flower',
  neck: 'none',
  glasses: 'none',
  moustache: 'none',
};
const options = {
  kind: KINDS,
  fabric: FABRICS,
  hat: HATS,
  eyes: EYES,
  mouth: MOUTHS,
  glasses: GLASSES,
  pin: PINS,
  neck: NECKS,
  moustache: MOUSTACHES,
};

export function Studio() {
  const [look, set] = useState(initial);
  const [failed, fail] = useState(false);
  const [error, setError] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const latestLook = useRef(look);
  const stage = useRef<HTMLDivElement>(null);
  const viewer = useRef<PlushieViewer | null>(null);
  const paint = useRef<((pose: Motion) => void) | null>(null);
  const [playing, play] = useState(
    () => !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
  const [action, trigger] = useState<{ gesture: Gesture } | null>(null);
  useEffect(() => {
    let active = true;
    loadPlushies()
      .then(({ viewer: runtime, THREE }) => {
        if (!active || !stage.current) return;
        viewer.current = runtime.mountPlushie(stage.current, THREE, {
          ...latestLook.current,
          idle: false,
          maxPixelRatio: 1.5,
        });
      })
      .catch(() => {
        if (active) fail(true);
      });
    return () => {
      active = false;
      viewer.current?.dispose();
      viewer.current = null;
    };
  }, []);
  useEffect(() => {
    let frame = 0;
    const start = performance.now();
    const update = (pose: Motion) => {
      paint.current?.(pose);
      const view = viewer.current;
      if (view) view.set({ ...pose, hop: pose.hop * view.canvas.clientHeight });
    };
    const tick = (now: number) => {
      const ms = now - start;
      if (action && ms >= 2300) {
        trigger(null);
        return;
      }
      update(action ? motion(action.gesture, ms) : idle(ms));
      frame = requestAnimationFrame(tick);
    };
    if (playing || action) frame = requestAnimationFrame(tick);
    else update(rest);
    return () => cancelAnimationFrame(frame);
  }, [playing, action]);
  useEffect(() => {
    let active = true;
    latestLook.current = look;
    viewer.current?.restyle(look);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 512;
    drawPlushie(canvas, look)
      .then(render => {
        if (active) {
          paint.current = render;
          ref.current?.replaceChildren(canvas);
          setError(false);
        }
      })
      .catch(() => {
        if (active) setError(true);
      });
    return () => {
      active = false;
    };
  }, [look]);
  /* eslint-disable no-restricted-syntax -- Standalone comparison page runs without the app design system providers. */
  return (
    <>
      <header>
        <h1>Plushie studio</h1>
        <button onClick={() => set(initial)}>Reset</button>
        <button onClick={() => set(randomLook())}>Surprise me</button>
      </header>
      <nav aria-label="Animation">
        <button
          aria-pressed={playing}
          onClick={() => {
            trigger(null);
            play(!playing);
          }}
        >
          {playing ? 'Pause idle' : 'Play idle'}
        </button>
        {gestures.map(gesture => (
          <button key={gesture} onClick={() => trigger({ gesture })}>
            {gesture}
          </button>
        ))}
      </nav>
      <section>
        <article>
          <h2>2D · Canvas</h2>
          <div className="preview" ref={ref} />
          {error && <p role="alert">Couldn’t load the artwork.</p>}
        </article>
        <article>
          <h2>3D · Three.js</h2>
          <div className="preview">
            {failed ? (
              <p role="alert">WebGL unavailable. Try a browser with hardware acceleration.</p>
            ) : (
              <div ref={stage} className="preview" />
            )}
          </div>
        </article>
      </section>
      <footer>
        {Object.entries(options).map(([key, values]) => (
          <label key={key}>
            {key}
            <select
              value={look[key as keyof typeof options]}
              onChange={e => set({ ...look, [key]: e.target.value })}
            >
              {values.map(v => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
        ))}
        <label>
          Colour
          <input
            type="color"
            value={look.color}
            onChange={e => set({ ...look, color: e.target.value })}
          />
        </label>
        <label>
          Cheeks
          <input
            type="checkbox"
            checked={look.cheeks}
            onChange={e => set({ ...look, cheeks: e.target.checked })}
          />
        </label>
      </footer>
    </>
  );
}
createRoot(document.getElementById('studio')!).render(<Studio />);
