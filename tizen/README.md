# Miauwatch for Samsung TVs (native runtime)

The TV app from the [React Native plan](../docs/plans/react-native-plan.md): React runs in
[Jint](https://github.com/sebastienros/jint) on a worker thread, the tree it renders is laid out
by Yoga and drawn with Evas objects, and animations run natively on the TV's frame clock.
Screens import `react-native`, which the TV build resolves to
[`packages/react-native-tizen`](../packages/react-native-tizen/README.md).

Everything in the package is managed code. Samsung TVs refuse to load native libraries shipped
in an app, so Yoga is the vendored C# port in `third_party/Yoga.Net`.

| Folder                   | What it is                                                                                                                                   |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `Miauwatch.Native`       | The runtime without the TV: shadow tree and layout, animated values, the Jint host (timers, fetch, storage, keys), gradients. netstandard2.0 |
| `Miauwatch.Native.Tests` | xunit tests for it on the Mac, with in-memory views and a fake main loop; `JsHostTests` bundles `js/*.tsx` and runs them end to end          |
| `Miauwatch.Tv`           | The Tizen app (`com.miauwatch.tv`): window, remote, Evas views, text, image cache, the benchmark                                             |
| `js/build.mjs`           | Bundles an entry for Jint: esbuild, then TypeScript's ES5 output (Jint can't suspend `await` on .NET work)                                   |
| `js/icons.mjs`           | `~icons/...` imports for the TV: white masks at 24, 36, 48 and 72 px in `res/icons`, drawn tinted (`Icon` in the design system)              |
| `js/stories.mjs`         | The `tv-stories` module: the frontend's story files tagged `tv`, for the TV's Storybook                                                      |
| `js/storybook`           | The TV's Storybook: those stories in a list driven by the remote, rendered by the TV renderer                                                |
| `js/home-demo`           | The spike's Home on the `react-native` API, Phase 1's exit check                                                                             |
| `third_party/Yoga.Net`   | Meta's Yoga 3.2.1 in C#, vendored for netstandard2.0                                                                                         |

## Build and run

Needs the .NET SDK, Node, Tizen Studio's CLI (with a signing profile) and `apps2samsung-cli`.

```bash
tizen/build.sh build
```

```bash
BEACON=http://<this-mac>:8765/ tizen/build.sh run
```

`run` installs on the TV (`TV`, default `192.168.31.154`) and launches. `BEACON` sends the app's
log to a listener, since TVs block `dlog`. `BENCH=true` replays the TV benchmark once Home
renders, logs a summary per window and exits. `SERVER` sets the Miauwatch server.

`TV` and `PROFILE` default to the maintainer's TV and Tizen Studio signing profile, so set both on
your own setup. `TIZEN` is Tizen Studio's CLI (default `~/tizen-studio/tools/ide/bin/tizen`), and
`SIGN=false` skips its signing (apps2samsung-cli re-signs for the TV anyway).

The first launch shows a QR code: the app has its own data folder, so it signs in once.

## Storybook on the TV

```bash
tizen/build.sh run tizen/js/storybook/entry.tsx
```

The design system's stories, from the same story files as the web's Storybook, drawn by the TV
renderer. Up/Down move through the list and the focused story shows beside it; Left/Right jump
between components; OK shows the story full screen and Back returns to the list. `STORY=<id>`
opens one story (Storybook's id, as in the web's URL:
`design-system-controls-button--states-on-solid`). Each story's id is logged (`BEACON`), as is any
error a story throws.

A story file joins with a `tv` tag on its meta (`tags: ['autodocs', 'tv']`) once everything it
renders is React Native; a story that can't run on the TV yet leaves with `tags: ['!tv']`. Stories
render without play functions, controls or the navigation layer (`NavigationStage` is a
passthrough until Phase 3, so the remote moves nothing inside a story). Story helpers have a TV
version (`storyHelpers.tsx`, React Native) beside the web's (`storyHelpers.web.tsx`). The web's
Storybook can filter its sidebar by the `tv` tag. `JsHostTests` renders every tagged story in Jint.

## Tests

```bash
dotnet test tizen/Miauwatch.Native.Tests
```
