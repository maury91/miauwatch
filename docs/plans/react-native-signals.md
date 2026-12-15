# Preact Signals for React Native screens

**Implemented on 15 December 2026 for native Home only.** The current browser Home,
Tizen web package and remaining screens keep their existing state management. Follow
the [screen migration order](react-native-plan.md#phase-4-screens) as each screen moves
to shared React Native components.

## Home as a reference

[Home's model](../../frontend/src/pages/home/home-signals.ts) owns the selected row,
one signal per logical category, and a computed hero. The
[native screen](../../tizen/js/home-demo/entry.tsx) creates the model once per Home
mount. When a list response arrives, only that row gets a new snapshot. A category
outside the mounted window can finish loading without rendering the track.

| Consumer       | Reads                                          | When it should change                                                    |
| -------------- | ---------------------------------------------- | ------------------------------------------------------------------------ |
| Vertical track | Selected row                                   | Up or Down                                                               |
| Recycled row   | Its current category's focus, column and items | Focus enters or leaves, horizontal movement, or that list arrives        |
| Hero           | Media at the settled row and column            | After 300 ms without a valid move, or when that selection's data arrives |
| Prefetch       | Selected row and explicit retry                | Initial mount, vertical movement, or OK after a failure                  |

A vertical move batches the old row, new row and selected index. The hero keeps its
previous selection throughout the slide. Prefetch checks loaded rows with `peek()`
so publishing a response cannot start another scan. On unmount, stop the effect,
clear pending timers and ignore late completions.

## Applying the pattern

1. **Identify ownership.** Keep server data, authentication, persistence and cache
   invalidation with the existing client or RTK Query. The demo fetches lists directly.
   On screens using RTK Query, keep its selectors and cache as the source of truth.
   Store UI state such as the focused ID or pending seek position in signals. Avoid
   mirroring a query result into a second cache.
2. **Choose the readers first.** Give each independently changing region a small
   snapshot. Pass a stable model or signal to a child and read it there. Reading every
   signal in a parent and passing values down recreates broad renders. Local React
   state is still suitable for a draft or dialog used by one component.
3. **Scope lifetime to the screen.** Create the model with a lazy state initializer.
   Recreate it when account or profile identity changes. Home's demo list order is
   fixed for a mount. For lists that reorder, key state by stable category slug or
   entity ID and remove abandoned entries. Recycled view slots can change owners.
   Their React keys are unsuitable as identities for persistent selection.
4. **Track reads explicitly.** The TV bundler has no signals transform. Home's
   `useHomeValue` uses the scoped hook mode of `useSignals` and closes it in
   `finally`. Keep that version-sensitive call in one place. When a second screen
   needs it, move the helper and its subscription tests to a shared module. Pass
   ordinary values to React Native props. Use `computed` for derivations, `batch`
   for related writes and `peek()` for nonreactive checks in event handlers.
5. **Keep effects narrow.** Debounce expensive previews separately from focus. Make
   retries, cleanup and cancellation explicit. Preserve accessibility state, Back
   navigation and focus restoration. Use native-driven React Native animations for
   movement. Avoid sending frame-by-frame position changes through a signal.
6. **Migrate one interaction at a time.** Remove the old subscription once parity is
   verified. Keep changes local enough to revert without changing the fetch contract,
   the renderer or another screen.

## Screen rollout

| Screen             | First boundary to try                            | Verify before expanding                                                    |
| ------------------ | ------------------------------------------------ | -------------------------------------------------------------------------- |
| Shared Home        | Track, category, settled hero                    | Reorder, empty rows, late data, recycling, return from Details             |
| Details            | Focused action, selected season, episode preview | A late episode result cannot replace the current selection                 |
| Search             | Input, submitted query, focused result, preview  | Rapid typing, stale results, keyboard and Back                             |
| Profiles           | Focused profile and editor draft                 | A profile switch drops previous selections and session-bound data          |
| Settings and setup | Field and validation state, pending operation    | Cancel, retry, save errors and QR expiry                                   |
| Player             | Controls, scrub preview and selected track       | Seek cancellation, track changes and teardown without rerendering playback |

## Verification and measurement

Run the [Home subscription tests](../../frontend/src/pages/home/home-signals.test.ts)
and the native `HomeUpdatesTheSettledHeroWithoutAnotherKey` test as examples. Test
unmounted data updates, rebinding a recycled slot, rapid input, boundaries, and a
single final key followed by silence. A notification left queued until the next key
can look fast while leaving the hero stale. For shared screens also check web SSR,
hydration, Storybook and keyboard/pointer behavior.

The TU8072 comparison used four launches per variant in rotated order with a fixed
150 ms delay for in-memory list responses. Median worker time during three Down
presses 800 ms apart was 795 ms for the original, 625 ms for selective external
store reads, 604 ms for lightweight signals and 603 ms for the Preact prototype.
All 16 runs matched on text and image-source checks, response sizes, scroll offset
and native operation counts. Frame p95 stayed around 23–25 ms. These are prototype
measurements. They do not establish an FPS improvement or a reliable lead over the
other two approaches.

For future comparisons, record the build, device, key sequence, response timing,
worker elapsed time, commit and node counts, frame gaps and input latency. Keep
live-network and controlled runs separate. The standard TV harness reports frame
timings and key latency. The worker totals above required temporary instrumentation
around Jint tasks and their promise jobs.
