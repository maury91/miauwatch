# @miauwatch/plushies

The profile avatars: which options a Plushie has, and 2D drawings of it that move. It knows nothing of the app: names of options, layout and controls are the frontend's (`frontend/src/features/profiles`).

| Import                      | What it has                                                                                                           |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `@miauwatch/plushies`       | Looks (`lookFor`, `randomLook`, `toAvatar`), the option lists, outlines and the options' pictures (`spriteCell`)      |
| `@miauwatch/plushies/react` | `PlushieLive`, which breathes, glances around and hops, and `PlushiePicture`, a still one. Both load the drawing code |
| `@miauwatch/plushies/draw`  | `drawPlushie`, for a canvas of your own. Large, as it includes the fabrics                                            |
| `@miauwatch/plushies/vite`  | The Vite plugin that lets devices keep finished drawings, and draw them afresh after an update that changes them      |

It is used from source and needs Vite: the worker, the fabrics and the pictures are Vite imports.

## How it draws

`drawPlushie.ts` turns a look into layers (shadow, body, face, hat, wings), each drawn once at rest. `plushieStage.ts` stacks them as canvases and lets the browser animate their transforms, so moving paints nothing. The body's fabric is the slow part: `coat.ts` works it out in a worker, or in short steps on the page where workers do not run. `keptDrawings.ts` keeps finished drawings in IndexedDB for the next run.

The options and "Surprise me" come from `@miauwatch/service-contracts/profiles/v1`, which the backend shares.

## Pictures

`artwork/` has the originals of the options' pictures. `npm run sprites` cuts them into `sprites/`, which is not committed; the frontend's dev, build and Storybook scripts, and this package's tests, do it when needed. `src/sprite-sheets.json` describes the sheets.

The outlines come from [plushies](https://github.com/prathje/plushies) (MIT, see `LICENSE-plushies`).
