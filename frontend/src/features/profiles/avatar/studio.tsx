import './studio.css';

import {
  type BackAccessory,
  backOptions,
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
  type ToyStyle,
  toyStyles,
} from '@miauwatch/plushies';
import {
  drawPlushie,
  type Gesture,
  gestures,
  idle,
  type Motion,
  motion,
  rest,
} from '@miauwatch/plushies/draw';
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';

import { optionLabel } from './labels';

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
  const [style, chooseStyle] = useState<ToyStyle>('teddy');
  const [back, setBack] = useState<BackAccessory>('none');
  const [feet, setFeet] = useState(true);
  const [look, set] = useState(initial);
  const [error, setError] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const paint = useRef<((pose: Motion) => void) | null>(null);
  const [playing, play] = useState(
    () => !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
  const [action, trigger] = useState<{ gesture: Gesture } | null>(null);
  useEffect(() => {
    let frame = 0;
    const start = performance.now();
    const update = (pose: Motion) => paint.current?.(pose);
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
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 512;
    drawPlushie(canvas, { ...look, style, feet, back })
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
  }, [look, style, feet, back]);
  /* eslint-disable no-restricted-syntax -- Standalone page runs without the app design system providers. */
  return (
    <>
      <header>
        <h1>Plushie studio</h1>
        <button
          onClick={() => {
            set(initial);
            chooseStyle('teddy');
            setFeet(true);
            setBack('none');
          }}
        >
          Reset
        </button>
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
      <div className="toyStyles" role="group" aria-label="Style">
        <span>Style</span>
        {toyStyles.map(name => (
          <button key={name} aria-pressed={style === name} onClick={() => chooseStyle(name)}>
            {optionLabel(name)}
          </button>
        ))}
        {style !== 'classic' && (
          <label>
            <input
              type="checkbox"
              checked={feet}
              onChange={event => setFeet(event.target.checked)}
            />
            Feet
          </label>
        )}
        <label>
          Back
          <select value={back} onChange={event => setBack(event.target.value as BackAccessory)}>
            {backOptions.map(name => (
              <option key={name} value={name}>
                {optionLabel(name)}
              </option>
            ))}
          </select>
        </label>
      </div>
      <section>
        <article>
          <div className="preview" ref={ref} />
          {error && <p role="alert">Couldn’t load the artwork.</p>}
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
