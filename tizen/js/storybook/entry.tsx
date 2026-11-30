// The TV's Storybook (docs/plans/react-native-plan.md, Phase 2): the frontend's stories tagged
// `tv`, rendered by the TV renderer from the same components the web's Storybook shows.
//
//   tizen/build.sh run tizen/js/storybook/entry.tsx            the list, the focused story beside it
//   STORY=<id> tizen/build.sh run tizen/js/storybook/entry.tsx opens that story (the web's ids)
//
// Up/Down move through the stories, Left/Right to the previous/next component, OK shows the
// story full screen and Back returns to the list (Back on the list leaves the app).
import { color, space, tvSafeArea, typeStyle } from '@shared/design-system/foundations';
import {
  Component,
  memo,
  type ReactNode,
  type RefObject,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  AppRegistry,
  BackHandler,
  FlatList,
  type FlatListHandle,
  StyleSheet,
  Text,
  useTVEventHandler,
  View,
} from 'react-native';
import files from 'tv-stories';

import { type Story, tvStories } from './csf';

declare const host: { config(key: string): string | null };

/** A component's title, then its stories. */
type Row = { kind: 'title'; title: string } | { kind: 'story'; story: Story; index: number };

const ROW_HEIGHT = 48;
const TITLE_HEIGHT = 64;
/** The preview follows focus once it rests this long: each story mounts in full. */
const PREVIEW_DELAY_MS = 250;

function StoryBook() {
  const stories = useMemo(() => tvStories(files), []);
  const rows = useMemo(() => {
    const result: Row[] = [];
    stories.forEach((story, index) => {
      if (stories[index - 1]?.title !== story.title)
        result.push({ kind: 'title', title: story.title });
      result.push({ kind: 'story', story, index });
    });
    return result;
  }, [stories]);
  const rowOf = useMemo(() => {
    const map: number[] = [];
    rows.forEach((row, i) => {
      if (row.kind === 'story') map[row.index] = i;
    });
    return map;
  }, [rows]);

  const requested = host.config('story');
  const start = Math.max(
    0,
    stories.findIndex(story => story.id === requested)
  );
  const [focus, setFocus] = useState(start);
  const [preview, setPreview] = useState(start);
  const [open, setOpen] = useState(requested !== null && stories[start]?.id === requested);
  const list = useRef<FlatListHandle>(null);
  // Rows follow focus through this store, so a key re-renders the two rows that change, not the list
  const focusStore = useMemo(() => createFocusStore(start), [start]);
  useEffect(() => focusStore.set(focus), [focus, focusStore]);

  useEffect(() => {
    if (requested && stories[start]?.id !== requested) console.log(`story ${requested}: not found`);
  }, [requested, start, stories]);

  useEffect(() => {
    const timer = setTimeout(() => setPreview(focus), PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [focus]);

  // Also when the list comes back: after Back, or opened full screen by STORY from the start
  useEffect(() => {
    if (!open) list.current?.scrollToIndex({ index: rowOf[focus] ?? 0, viewPosition: 0.5 });
  }, [focus, rowOf, open]);

  const shown = stories[open ? focus : preview];
  useEffect(() => {
    if (shown) console.log(`story ${shown.id}${open ? ' (full screen)' : ''}`);
  }, [shown, open]);

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!open) return false;
      setOpen(false);
      return true;
    });
    return () => subscription.remove();
  }, [open]);

  useTVEventHandler(event => {
    if (open || !stories.length) return;
    const title = stories[focus]!.title;
    switch (event.eventType) {
      case 'up':
        setFocus(Math.max(0, focus - 1));
        break;
      case 'down':
        setFocus(Math.min(stories.length - 1, focus + 1));
        break;
      case 'left': {
        // The first story of this component, or of the one before if already there
        let i = focus;
        while (i > 0 && stories[i - 1]!.title === title) i--;
        if (i === focus && i > 0) {
          const before = stories[i - 1]!.title;
          while (i > 0 && stories[i - 1]!.title === before) i--;
        }
        setFocus(i);
        break;
      }
      case 'right': {
        let i = focus;
        while (i < stories.length - 1 && stories[i]!.title === title) i++;
        if (stories[i]!.title !== title) setFocus(i);
        break;
      }
      case 'select':
        setPreview(focus);
        setOpen(true);
        break;
    }
  });

  if (!stories.length) {
    return (
      <View style={styles.screen}>
        <Text style={[styles.heading, styles.padded]}>
          No stories tagged tv: add tags: [&apos;tv&apos;] to a story file&apos;s meta.
        </Text>
      </View>
    );
  }

  if (open && shown) {
    return (
      <View style={[styles.screen, styles.padded]}>
        <StoryCanvas story={shown} />
      </View>
    );
  }

  return (
    <View style={[styles.screen, styles.row]}>
      <View style={styles.sidebar}>
        <Text style={styles.heading}>Stories</Text>
        <Text style={styles.hint}>
          {stories.length} on the TV · OK opens · Left/Right: components
        </Text>
        <StoryList rows={rows} focus={focusStore} list={list} />
      </View>
      <View style={styles.preview}>
        {shown && (
          <>
            <Text style={styles.hint}>
              {shown.title} · {shown.name} · {shown.id}
            </Text>
            <StoryCanvas story={shown} />
          </>
        )}
      </View>
    </View>
  );
}

const heightOf = (row: Row) => (row.kind === 'title' ? TITLE_HEIGHT : ROW_HEIGHT);

interface FocusStore {
  get(): number;
  set(index: number): void;
  subscribe(listener: () => void): () => void;
}

function createFocusStore(initial: number): FocusStore {
  let current = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => current,
    set(index) {
      if (index === current) return;
      current = index;
      listeners.forEach(listener => listener());
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The sidebar's list. Rendered once: rows read focus from the store. */
const StoryList = memo(function StoryList({
  rows,
  focus,
  list,
}: {
  rows: readonly Row[];
  focus: FocusStore;
  list: RefObject<FlatListHandle | null>;
}) {
  const offsets = useMemo(() => {
    const result: number[] = [];
    let offset = 0;
    for (const row of rows) {
      result.push(offset);
      offset += heightOf(row);
    }
    return result;
  }, [rows]);
  return (
    <FlatList
      ref={list}
      style={styles.list}
      data={rows}
      keyExtractor={row => (row.kind === 'title' ? `title:${row.title}` : row.story.id)}
      getItemLayout={(data, index) => ({
        index,
        offset: offsets[index]!,
        length: heightOf(data[index]!),
      })}
      renderItem={({ item }) =>
        item.kind === 'title' ? (
          <Text style={styles.title} numberOfLines={1}>
            {item.title.replace(/^Design System\//, '')}
          </Text>
        ) : (
          <StoryRow story={item.story} index={item.index} focus={focus} />
        )
      }
    />
  );
});

function StoryRow({ story, index, focus }: { story: Story; index: number; focus: FocusStore }) {
  const focused = useSyncExternalStore(focus.subscribe, () => focus.get() === index);
  return (
    <View style={[styles.item, focused && styles.itemFocused]}>
      <Text numberOfLines={1} style={[styles.itemLabel, focused && styles.itemLabelFocused]}>
        {story.name}
      </Text>
    </View>
  );
}

/** The story, or what it threw, keyed by story so each starts afresh. Re-renders only for another story. */
const StoryCanvas = memo(function StoryCanvas({ story }: { story: Story }) {
  return (
    <View style={styles.canvas}>
      <StoryBoundary key={story.id} id={story.id}>
        {story.render()}
      </StoryBoundary>
    </View>
  );
});

class StoryBoundary extends Component<
  { id: string; children: ReactNode },
  { error: Error | null }
> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidCatch(error: Error) {
    console.error(`story ${this.props.id} failed: ${error.message}`);
  }

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <View style={styles.error}>
        <Text style={styles.errorTitle}>This story failed on the TV</Text>
        <Text style={styles.hint}>{error.message}</Text>
      </View>
    );
  }
}

const styles = StyleSheet.create({
  screen: { width: '100%', height: '100%', backgroundColor: color.canvas },
  row: { flexDirection: 'row' },
  padded: { paddingHorizontal: tvSafeArea.x, paddingVertical: tvSafeArea.y },
  sidebar: {
    width: 560,
    paddingStart: tvSafeArea.x,
    paddingEnd: space.md,
    paddingTop: tvSafeArea.y,
    backgroundColor: color.surface,
  },
  heading: { ...typeStyle.title, color: color.text },
  hint: { ...typeStyle.caption, color: color.textSecondary, marginBottom: space.md },
  list: { flex: 1 },
  title: {
    ...typeStyle.label,
    height: TITLE_HEIGHT,
    paddingTop: space.lg,
    color: color.textSecondary,
  },
  item: {
    height: ROW_HEIGHT,
    justifyContent: 'center',
    paddingHorizontal: space.md,
    borderRadius: 999,
  },
  itemFocused: { backgroundColor: color.actionFocus },
  itemLabel: { ...typeStyle.body, color: color.text },
  itemLabelFocused: { color: color.onActionFocus },
  preview: {
    flex: 1,
    paddingStart: space.xl,
    paddingEnd: tvSafeArea.x,
    paddingTop: tvSafeArea.y,
    paddingBottom: tvSafeArea.y,
  },
  canvas: { flex: 1, alignItems: 'flex-start' },
  error: { padding: space.lg, borderRadius: 16, backgroundColor: '#3a1214' },
  errorTitle: { ...typeStyle.heading, color: color.danger },
});

AppRegistry.registerComponent('main', () => StoryBook);
