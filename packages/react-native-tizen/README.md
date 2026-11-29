# @miauwatch/react-native-tizen

React Native's API for Samsung TVs. Screens import `react-native`; the Tizen build
(`tizen/js/build.mjs`) resolves it here, browsers get react-native-web. The renderer is a
react-reconciler host config that sends flat operations to the TV app ([`tizen/`](../../tizen/README.md)),
which lays them out with Yoga and draws them with Evas. See the
[React Native plan](../../docs/plans/react-native-plan.md).

## Supported

Supported means it behaves like React Native. What differs is listed below.

- **Components:** `View`, `Text` (nested `Text` flattens to one string with the outer style),
  `Image` (`source.uri`, `resizeMode` cover/contain/stretch, `fadeDuration`, default 250 ms,
  native), `ImageBackground`, `ScrollView` (`scrollTo`, animated natively), `FlatList`,
  `Pressable`.
- **Styles:** Yoga's flexbox (sizes, `%`, `auto`, margins, padding, borders, `gap`, positions,
  `flexWrap`, `aspectRatio`, `display: none`), colors in every React Native form,
  `borderRadius`, `borderColor`/`borderWidth`, `opacity`, `overflow: hidden`, `transform` with
  `translateX`/`translateY`, text styles (Poppins, weights 400–700, `lineHeight`,
  `letterSpacing`, `textAlign`, `numberOfLines`).
- **APIs:** `StyleSheet`, `Animated` (`Value`, `interpolate`, `timing`, `parallel`, `sequence`,
  `delay`), `Easing`, `Platform` (`OS: 'tizen'`, `isTV`), `Dimensions`, `useWindowDimensions`,
  `PixelRatio`, `AppRegistry`, `useTVEventHandler`, `BackHandler`, `findNodeHandle`,
  `measure`/`measureInWindow` on refs, `onLayout`.
- **Extensions** (react-native-web ignores them): `experimental_gradients` (linear and radial
  layers, rasterized natively), `experimental_mask` (a gradient alpha mask over the children),
  `experimental_cornerColor` (corner caps in a solid colour instead of clipping).

## Differs from React Native

- **Animated** always runs natively: JavaScript samples the easing at 60 fps once, and the TV
  interpolates the frames. Only `opacity` and `translateX`/`translateY` take animated values.
  `spring` and `decay` are not there yet.
- **Pressable** has no focus yet: focus is `shared/navigation`'s, wired in Phase 3.
- **FlatList** mounts every item (no windowing yet).
- **Remote keys:** `useTVEventHandler` gets key down only, with the Tizen key name in `key`.
  Back goes to `BackHandler`; with no handler taking it, the app exits.
- Not there yet: `Modal`, `TextInput`, `ActivityIndicator`, `scale`/`rotate` transforms,
  shadows.

## Tests

```bash
npx vitest run --root packages/react-native-tizen
```

`src/testing.ts` installs a fake host that records the operations, for tests of the renderer and
of components.
