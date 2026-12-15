// Phase 1's exit check (docs/plans/react-native-plan.md): the spike's Home, on the `react-native`
// API. Same data and auth (the frontend's backend client, TV token transport, refresh on 401),
// same geometry and animations as the spike's run 10, with recycled carousel slots
// and Animated's native driver. The rail and the corner logo are the design system's. The TV runtime times every key itself (JsHost's key-to-screen stats).
import { formatTimeRemaining } from '@features/auth/lib/formatTimeRemaining';
import { qrApprovalUrl } from '@features/auth/lib/qrApprovalUrl';
import type {
  ListDto,
  ListResponse,
  ListsPageResponse,
  LoginResponse,
  MediaDto,
  QrLoginClaimPending,
  QrLoginResponse,
} from '@miauwatch/backend';
import { HERO_SHADE } from '@pages/home/hero/heroShade.metrics';
import { BrandLogo } from '@shared/brand/logo/BrandLogo';
import { getHeroBackdropLayout, getHeroTextGeometry } from '@pages/home/hero-backdrop-layout';
import { createHomeSignals, type HomeSignals, useHomeValue } from '@pages/home/home-signals';
import { HOME_VH } from '@pages/home/homeLayout';
import { effect, type Signal, signal, useSignal } from '@preact/signals-react';
import { authenticatedRequest } from '@shared/api/authenticated-request';
import { backendClient } from '@shared/api/backend-client';
import { collectionGeometry, itemExtent } from '@shared/design-system/carousel/collectionGeometry';
import { recycledWindow } from '@shared/design-system/carousel/recycledWindow';
import { useRecycledTranslation } from '@shared/design-system/carousel/useRecycledTranslation';
import {
  outlineDistanceRem,
  tileMetrics,
} from '@shared/design-system/collection-tile/collectionTile.metrics';
import { NavItem, NavRail } from '@shared/design-system/nav-rail/NavRail';
import { artworkUrl, cardImageUrl, getMediaTitle } from '@shared/lib/media.utils';
import ErrorCorrectLevel from 'qr.js/lib/ErrorCorrectLevel';
import QRCodeImpl from 'qr.js/lib/QRCode';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  AppRegistry,
  type GradientLayer,
  Image,
  StyleSheet,
  Text,
  useTVEventHandler,
  View,
} from 'react-native';
import NotificationsIcon from '~icons/mdi/bell-outline';
import SettingsIcon from '~icons/mdi/cog-outline';
import SearchIcon from '~icons/mdi/magnify';

const SESSION_KEY = 'miauwatch.session';
const WIDTH = 1920;
const HEIGHT = 1080;
const vh = (n: number) => (n / 100) * HEIGHT;
const now = () => performance.now();

// Home's geometry: the design system's collection geometry and Home's row sizes (home-layout.ts).
const geometry = collectionGeometry({ width: WIDTH, height: HEIGHT });
const CARD_W = geometry.itemWidth;
const CARD_H = (CARD_W * 9) / 16;
const STEP = geometry.itemWidth + geometry.gap;
const ROW_HEIGHT = vh(33);
const ROWS_TOP = vh(42 + 6);
const ROW_TITLE = vh(5);
const CARDS_TOP = vh(5 + 1);
const HERO_HEIGHT = vh(55);
const ROWS_BEFORE = 2;
const ROWS_AFTER = 2;
const CARDS_BEFORE = 1;
const CARDS_AFTER = 1;
const MAX_ROWS = 12;

const PAGE = '#000';
const SLIDE_MS = 250;
const ROWS_MS = 300;
// The main app's tile: frame radius, and the focus outline around it (width, distance, radius).
const REM = 16;
const CARD_RADIUS = parseFloat(tileMetrics.radius) * REM;
const RING = outlineDistanceRem * REM;
const RING_WIDTH = parseFloat(tileMetrics.outlineWidth) * REM;
const RING_RADIUS = CARD_RADIUS + RING;

// --- Data (the frontend's client and auth) -------------------------------------------------------

async function getLists(session: string) {
  return authenticatedRequest<ListsPageResponse>({
    requestFn: () =>
      backendClient.api.lists.$get(
        { query: { page: '0', limit: '20' } },
        { headers: { 'X-Session-Id': session } }
      ),
    session,
    errorContext: 'lists',
  });
}

async function getList(session: string, slug: string) {
  return authenticatedRequest<ListResponse>({
    requestFn: () =>
      backendClient.api.list[':slug'].$get(
        { param: { slug }, query: { lang: 'en', page: '0', limit: '20', priority: 'visible' } },
        { headers: { 'X-Session-Id': session } }
      ),
    session,
    errorContext: `list ${slug}`,
  });
}

function cardArtwork(media: MediaDto): string {
  const type = media._type === 'movie' ? 'movie' : 'tv';
  if (media.backdrop && (media.logo || getMediaTitle(media))) {
    return cardImageUrl(type, media.mediaId, media.artworkRevision ?? 0, CARD_W);
  }
  return artworkUrl(media.backdrop, 'card', CARD_W);
}

// --- Rows -----------------------------------------------------------------------------------------

// Slots that stay in the window keep both their media and their absolute position.
const Card = memo(function Card({ media, index }: { media: MediaDto; index: number }) {
  return (
    <View
      style={{
        position: 'absolute',
        left: itemExtent(index, geometry).start,
        width: CARD_W,
        height: CARD_H,
        backgroundColor: '#1f2937',
        borderRadius: CARD_RADIUS,
        // Corner caps in the page's colour instead of a mask per card.
        experimental_cornerColor: PAGE,
      }}
    >
      <Image style={StyleSheet.absoluteFill} source={{ uri: cardArtwork(media) }} />
    </View>
  );
});

// Advance in chunks so most horizontal keys only move the track.
const WINDOW_CHUNK = 2;
const CARD_SLOTS = CARDS_BEFORE + WINDOW_CHUNK + geometry.perPage + CARDS_AFTER;
const Cards = memo(function Cards({ items, base }: { items: MediaDto[]; base: number }) {
  return recycledWindow(base - CARDS_BEFORE, CARD_SLOTS, items.length).map((index, slot) => (
    <Card key={slot} index={index} media={items[index]} />
  ));
});

const Row = memo(function Row({
  list,
  home,
  index,
}: {
  list: ListDto;
  home: HomeSignals;
  index: number;
}) {
  const { focused, first, items } = useHomeValue(home.rows[index]);
  const base = Math.floor(first / WINDOW_CHUNK) * WINDOW_CHUNK;
  const translateX = useRecycledTranslation(-first * STEP, SLIDE_MS, index);
  return (
    <View
      style={{
        position: 'absolute',
        top: index * ROW_HEIGHT,
        left: 0,
        right: 0,
        height: ROW_HEIGHT,
      }}
    >
      <Text style={[styles.rowTitle, { color: focused ? '#f9fafb' : '#9ca3af' }]} numberOfLines={1}>
        {list.name}
      </Text>
      {items ? (
        <Animated.View
          style={{ marginTop: CARDS_TOP - ROW_TITLE, height: CARD_H, transform: [{ translateX }] }}
        >
          <Cards items={items} base={base} />
        </Animated.View>
      ) : (
        <Text style={styles.loading}>Loading…</Text>
      )}
    </View>
  );
});

// Fixed on screen over the focused row's first slot; drawn once. Hidden while the rail has focus.
function Ring({ railFocus }: { railFocus: Signal<RailItem | null> }) {
  const inRail = useHomeValue(railFocus) !== null;
  return <View style={[styles.ring, inRail && styles.hidden]} />;
}

// --- Rail and logo: Home's sidebar (HomeSidebar) and the corner logo, from the design system -----

const RAIL_ITEMS = ['notifications', 'search', 'settings'] as const;
type RailItem = (typeof RAIL_ITEMS)[number];

// The rail expands while it holds focus; only it re-renders when focus moves inside it.
function HomeRail({ railFocus }: { railFocus: Signal<RailItem | null> }) {
  const focused = useHomeValue(railFocus);
  return (
    <View style={styles.rail}>
      <NavRail
        label="Home"
        expanded={focused !== null}
        end={<NavItem icon={<SettingsIcon />} label="Settings" focused={focused === 'settings'} />}
      >
        <NavItem
          icon={<NotificationsIcon />}
          label="Notifications"
          focused={focused === 'notifications'}
        />
        <NavItem icon={<SearchIcon />} label="Search" focused={focused === 'search'} />
      </NavRail>
    </View>
  );
}

// The corner logo lines up with the cards (Logo's `home` position): 3vh from the top, 4vh tall.
const LOGO_HEIGHT = vh(4);

// --- Hero: the main app's backdrop placement and shade (heroShade.art.ts), as native gradients ---

const DETAILS_LEFT = geometry.peek;
const heroText = getHeroTextGeometry(WIDTH, DETAILS_LEFT);
const backdrop = getHeroBackdropLayout(WIDTH, DETAILS_LEFT)!;
const BACKDROP_HEIGHT = (backdrop.width * 9) / 16;
// object-position: the backdrop's focus point (targetY) stays where the hero shows it.
const BACKDROP_TOP = -(BACKDROP_HEIGHT - HERO_HEIGHT) * backdrop.targetY;
const clamp01 = (value: number) => Math.min(1, Math.max(0, value));

// The layers paintHeroShade draws with canvas 2D, in the same order (bottom, side, radial, band).
function heroShade(width: number, height: number): GradientLayer[] {
  const at = (fromFree: number) => heroText.textRight + fromFree * heroText.freeWidth;
  const { side, radial, band } = HERO_SHADE;
  const bandTop = vh(band.topVh);
  const bandHeight = vh(band.heightVh);
  const bandLeft = at(band.leftFree);
  return [
    { type: 'linear', x0: 0, y0: height, x1: 0, y1: 0, stops: HERO_SHADE.bottom },
    {
      type: 'linear',
      x0: 0,
      y0: 0,
      x1: width,
      y1: 0,
      stops: [
        [0, side.color],
        [clamp01(backdrop.left / width), side.color],
        [
          clamp01((backdrop.left + heroText.detailsWidth * side.edgeFade) / width),
          side.edgeFadeColor,
        ],
        [clamp01(at(side.midFree) / width), side.midColor],
        [clamp01(at(side.endFree) / width), 'rgba(3,5,13,0)'],
      ],
    },
    {
      type: 'radial',
      cx: at(radial.centerFree),
      cy: 0,
      rx: width * radial.radiusX,
      ry: height * radial.radiusY,
      stops: radial.stops,
    },
    {
      type: 'linear',
      x0: 0,
      y0: bandTop,
      x1: 0,
      y1: bandTop + bandHeight,
      stops: band.stops,
      rect: { left: bandLeft, top: bandTop, width: width - bandLeft, height: bandHeight },
    },
  ];
}
const HERO_SHADE_LAYERS = heroShade(WIDTH, HERO_HEIGHT);

// The backdrop is keyed by media, so each settled focus mounts a new Image that fades in natively.
const Hero = memo(function Hero({ media }: { media: MediaDto | undefined }) {
  const year =
    media && (media._type === 'movie' ? media.releaseDate : media.firstAirDate)?.slice(0, 4);
  return (
    <View style={styles.hero}>
      {media?.backdrop ? (
        <Image
          key={`${media._type}:${media.id}`}
          style={styles.backdrop}
          source={{ uri: artworkUrl(media.backdrop, 'backdrop', WIDTH) }}
        />
      ) : null}
      <View style={[StyleSheet.absoluteFill, { experimental_gradients: HERO_SHADE_LAYERS }]} />
      {media ? (
        <View style={styles.details}>
          <Text style={styles.title} numberOfLines={1}>
            {getMediaTitle(media)}
          </Text>
          <Text style={styles.meta} numberOfLines={1}>
            {[
              year,
              media.rating ? `★ ${media.rating.toFixed(1)}` : '',
              media.genres.slice(0, 3).join(', '),
            ]
              .filter(Boolean)
              .join('  ·  ')}
          </Text>
          <Text style={styles.overview} numberOfLines={4}>
            {media.overview}
          </Text>
        </View>
      ) : null}
    </View>
  );
});

function HeroSlot({ home }: { home: HomeSignals }) {
  return <Hero media={useHomeValue(home.hero)} />;
}

// --- Home -----------------------------------------------------------------------------------------

// The rows' viewport starts where the main app's rows container does (rowsTop) and fades the rows in
// with its mask (homePage.css.ts), so rows sliding up fade into the hero.
const VIEW_TOP = vh(HOME_VH.rowsTop);
const ROWS_OFFSET = ROWS_TOP - VIEW_TOP;
const VIEWPORT_HEIGHT = HEIGHT - VIEW_TOP;
const ROWS_MASK: GradientLayer[] = [
  {
    type: 'linear',
    x0: 0,
    y0: 0,
    x1: 0,
    y1: VIEWPORT_HEIGHT,
    stops: [
      [HOME_VH.rowsFadeFrom / (100 - HOME_VH.rowsTop), 'rgba(0,0,0,0)'],
      [HOME_VH.rowsFadeTo / (100 - HOME_VH.rowsTop), '#000'],
    ],
  },
];
// The carousel's edges: the peeking cards fade into the page. Static, never animated.
const edgeFade = (toRight: boolean): GradientLayer[] => [
  {
    type: 'linear',
    x0: toRight ? 0 : geometry.peek,
    y0: 0,
    x1: toRight ? geometry.peek : 0,
    y1: 0,
    stops: [
      [0, PAGE],
      [1, 'rgba(0,0,0,0)'],
    ],
  },
];

const LIST_ATTEMPTS = 3;
const BENCH_ROWS = 3;

function useHomeLists(session: string, lists: ListDto[], home: HomeSignals) {
  const retry = useSignal(0);
  useEffect(() => {
    const requested = new Set<number>();
    const retries = new Set<ReturnType<typeof setTimeout>>();
    let active = true;
    let reported = false;
    if (!lists.length) console.log('home empty');

    function fetchList(index: number, attempt = 1) {
      const slug = lists[index].slug;
      const start = now();
      const failed = (reason: string) => {
        if (!active) return;
        console.warn(`list ${slug} failed (${attempt}/${LIST_ATTEMPTS}): ${reason}`);
        if (attempt === LIST_ATTEMPTS) {
          requested.delete(index);
          return;
        }
        const timer = setTimeout(() => {
          retries.delete(timer);
          fetchList(index, attempt + 1);
        }, 2000 * attempt);
        retries.add(timer);
      };
      getList(session, slug)
        .then(result => {
          if (!active) return;
          if ('error' in result) {
            failed(`${result.error.status} ${result.error.data}`);
            return;
          }
          console.log(
            `GET /api/list/${slug}: ${(now() - start).toFixed(0)} ms, ${result.data.results.length} items`
          );
          home.publish(index, result.data.results);
          if (!reported) {
            const first = home.rows.slice(0, BENCH_ROWS);
            if (first.every(row => row.peek().items)) {
              reported = true;
              console.log(
                first.some(row => row.peek().items?.length) ? 'home ready' : 'home empty'
              );
            }
          }
        })
        .catch(error => failed(String(error)));
    }

    // Only navigation and an explicit retry restart prefetch. Publishing a list
    // wakes its own subscribers without walking the window a second time.
    const stop = effect(() => {
      const row = home.selected.value;
      void retry.value;
      const timer = setTimeout(() => {
        const last = Math.min(lists.length - 1, row + ROWS_AFTER + 1);
        for (let r = Math.max(0, row - 1); r <= last; r++) {
          if (requested.has(r) || home.rows[r].peek().items) continue;
          requested.add(r);
          fetchList(r);
        }
      }, 0);
      return () => clearTimeout(timer);
    });
    return () => {
      active = false;
      stop();
      retries.forEach(timer => clearTimeout(timer));
      home.dispose();
    };
  }, [session, lists, home, retry]);
  return retry;
}

function RowsTrack({ lists, home }: { lists: ListDto[]; home: HomeSignals }) {
  const row = useHomeValue(home.selected);
  const translateY = useRecycledTranslation(-row * ROW_HEIGHT, ROWS_MS);
  // The mounted rows follow focus after the slide, in their own commit: Up/Down then only moves rows
  // that already exist. If focus outruns the window it catches up at once.
  const [mountedRow, setMountedRow] = useState(0);
  const windowRow = Math.abs(row - mountedRow) <= 1 ? mountedRow : row;
  useEffect(() => {
    if (row === mountedRow) return undefined;
    const timer = setTimeout(() => setMountedRow(row), ROWS_MS + 50);
    return () => clearTimeout(timer);
  }, [row, mountedRow]);

  const firstRow = windowRow - ROWS_BEFORE;
  const rows = useMemo(
    () =>
      recycledWindow(firstRow, ROWS_BEFORE + 1 + ROWS_AFTER, lists.length).map((index, slot) => (
        <Row key={slot} list={lists[index]} home={home} index={index} />
      )),
    [firstRow, lists, home]
  );
  return (
    <Animated.View
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        top: ROWS_OFFSET,
        transform: [{ translateY }],
      }}
    >
      {rows}
    </Animated.View>
  );
}

function Home({ session, lists }: { session: string; lists: ListDto[] }) {
  const [home] = useState(() => createHomeSignals(lists.length));
  // The rail item holding focus, or null while the rows have it. Entered at the last one (Search
  // the first time), as the web's navigation layer does.
  const [railFocus] = useState(() => signal<RailItem | null>(null));
  const lastRailItem = useRef<RailItem>('search');
  const retry = useHomeLists(session, lists, home);
  useTVEventHandler(event => {
    const key = event.eventType;
    const inRail = railFocus.peek();
    if (inRail !== null) {
      const index = RAIL_ITEMS.indexOf(inRail);
      if (key === 'right') railFocus.value = null;
      else if (key === 'up' && index > 0) railFocus.value = RAIL_ITEMS[index - 1];
      else if (key === 'down' && index < RAIL_ITEMS.length - 1)
        railFocus.value = RAIL_ITEMS[index + 1];
      lastRailItem.current = railFocus.peek() ?? lastRailItem.current;
      return;
    }
    if (key === 'select') retry.value++;
    else if (!home.move(key) && key === 'left') railFocus.value = lastRailItem.current;
  });
  return (
    <View style={styles.page}>
      <HeroSlot home={home} />
      <View style={styles.viewport}>
        <RowsTrack lists={lists} home={home} />
        <View style={[styles.edge, { left: 0, experimental_gradients: EDGE_START }]} />
        <View style={[styles.edge, { right: 0, experimental_gradients: EDGE_END }]} />
        <Ring railFocus={railFocus} />
      </View>
      <View style={styles.logo}>
        <BrandLogo height={LOGO_HEIGHT} label="Miauwatch" />
      </View>
      <HomeRail railFocus={railFocus} />
    </View>
  );
}
const EDGE_START = edgeFade(true);
const EDGE_END = edgeFade(false);

// --- QR login (when there is no stored session) ---------------------------------------------------

/** The code's dark modules as runs per row: [start, length] in modules. */
function qrRuns(value: string): { size: number; rows: [number, number][][] } {
  const qr = new QRCodeImpl(-1, ErrorCorrectLevel.M);
  qr.addData(value);
  qr.make();
  const modules: boolean[][] = qr.modules;
  const rows = modules.map(row => {
    const runs: [number, number][] = [];
    for (let x = 0; x < row.length; x++) {
      if (!row[x]) continue;
      if (runs.length && runs[runs.length - 1][0] + runs[runs.length - 1][1] === x)
        runs[runs.length - 1][1]++;
      else runs.push([x, 1]);
    }
    return runs;
  });
  return { size: modules.length, rows };
}

const QR_SIZE = 480;
const QR_RETRIES = 3;

// One View per dark run; whole-pixel modules so no row blurs into the next.
function QRCode({ value }: { value: string }) {
  const { size, rows } = useMemo(() => qrRuns(value), [value]);
  const cell = Math.floor(QR_SIZE / size);
  return (
    <View style={{ width: cell * size, height: cell * size }}>
      {rows.map((runs, y) => (
        <View key={y} style={{ height: cell, flexDirection: 'row' }}>
          {runs.map(([x, length], i) => (
            <View
              key={x}
              style={{
                marginLeft: (x - (i ? runs[i - 1][0] + runs[i - 1][1] : 0)) * cell,
                width: length * cell,
                backgroundColor: '#000',
              }}
            />
          ))}
        </View>
      ))}
    </View>
  );
}

function Login({ onSession }: { onSession: (session: string) => void }) {
  const [code, setCode] = useState<{ data: QrLoginResponse; url: string } | null>(null);
  const [left, setLeft] = useState(0);
  const [status, setStatus] = useState('Getting a code…');
  // Bumped to ask for a new code: when one expires, or after a failed request.
  const [attempt, setAttempt] = useState(0);
  // Failed requests in a row: retried on their own up to QR_RETRIES times, then on OK.
  const failures = useRef(0);
  const [gaveUp, setGaveUp] = useState(false);
  useTVEventHandler(event => {
    if (gaveUp && event.eventType === 'select') {
      failures.current = 0;
      setGaveUp(false);
      setStatus('Getting a code…');
      setAttempt(n => n + 1);
    }
  });

  useEffect(() => {
    let retry: ReturnType<typeof setTimeout> | undefined;
    backendClient.api.auth.qr
      .$post()
      .then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<QrLoginResponse>;
      })
      .then(data => {
        failures.current = 0;
        setCode({ data, url: qrApprovalUrl(data.approvalPath) });
        setStatus('Scan with a phone signed in to Miauwatch');
      })
      .catch(error => {
        failures.current++;
        if (failures.current <= QR_RETRIES) {
          setStatus(`Failed: ${error}. Trying again in 5 s…`);
          retry = setTimeout(() => setAttempt(n => n + 1), 5000);
        } else {
          setGaveUp(true);
          setStatus(`Failed: ${error}. Press OK to try again.`);
        }
      });
    return () => clearTimeout(retry);
  }, [attempt]);

  useEffect(() => {
    if (!code) return undefined;
    const expiresAt = new Date(code.data.expiresAt).getTime();
    let lastPoll = 0;
    let polling = false;
    const interval = setInterval(() => {
      const remaining = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000));
      setLeft(remaining);
      if (remaining === 0) {
        // Expired: stop polling this request and get a new code (and QR).
        clearInterval(interval);
        setCode(null);
        setStatus('Code expired, getting a new one…');
        setAttempt(n => n + 1);
        return;
      }
      if (polling || Date.now() - lastPoll < code.data.pollInterval * 1000) return;
      polling = true;
      lastPoll = Date.now();
      backendClient.api.auth.qr[':requestId'].claim
        .$post({
          param: { requestId: code.data.requestId },
          json: { claimToken: code.data.claimToken },
        })
        .then(r => r.json() as Promise<LoginResponse | QrLoginClaimPending>)
        .then(body => {
          if ('session' in body) {
            clearInterval(interval);
            onSession(body.session);
          }
        })
        .catch(error => console.warn(`claim failed: ${error}`))
        .then(() => {
          polling = false;
        });
    }, 1000);
    return () => clearInterval(interval);
  }, [code, onSession]);

  return (
    <View style={styles.screen}>
      <Text style={styles.brand}>Miauwatch</Text>
      <View style={{ flexDirection: 'row', marginTop: 80, gap: 80 }}>
        <View style={styles.qrFrame}>{code ? <QRCode value={code.url} /> : null}</View>
        <Text style={styles.status}>{status}</Text>
      </View>
      {code ? (
        <Text style={styles.expires}>{`Expires in ${formatTimeRemaining(left)}`}</Text>
      ) : null}
    </View>
  );
}

// --- Start --------------------------------------------------------------------------------------

type Screen =
  | { kind: 'message'; text: string }
  | { kind: 'login' }
  | { kind: 'home'; session: string; lists: ListDto[] };

function App() {
  const [screen, setScreen] = useState<Screen>({ kind: 'message', text: 'Loading lists…' });

  const showHome = async (session: string) => {
    setScreen({ kind: 'message', text: 'Loading lists…' });
    const start = now();
    const lists = await getLists(session);
    if ('error' in lists) {
      setScreen({ kind: 'login' });
      return;
    }
    console.log(
      `GET /api/lists: ${(now() - start).toFixed(0)} ms, ${lists.data.results.length} lists`
    );
    const shown = lists.data.results.slice(0, MAX_ROWS);
    setScreen({ kind: 'home', session, lists: shown });
  };

  useEffect(() => {
    const stored = localStorage.getItem(SESSION_KEY);
    if (stored) showHome(stored);
    else setScreen({ kind: 'login' });
  }, []);

  useEffect(() => {
    // Startup's end in the TV's log (the benchmark waits for "home ready").
    if (screen.kind === 'home') console.log('home first render');
  }, [screen]);

  if (screen.kind === 'login') {
    return (
      <Login
        onSession={session => {
          localStorage.setItem(SESSION_KEY, session);
          console.log('signed in with the QR code');
          showHome(session);
        }}
      />
    );
  }
  if (screen.kind === 'home') return <Home session={screen.session} lists={screen.lists} />;
  return (
    <View style={styles.screen}>
      <Text style={styles.status}>{screen.text}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  page: { width: WIDTH, height: HEIGHT, backgroundColor: PAGE },
  screen: {
    width: WIDTH,
    height: HEIGHT,
    backgroundColor: '#0b0f19',
    paddingLeft: 120,
    paddingTop: 90,
  },
  brand: { fontSize: 64, color: '#f9fafb' },
  qrFrame: {
    width: 560,
    height: 560,
    backgroundColor: '#ffffff',
    alignItems: 'center',
    justifyContent: 'center',
  },
  status: { fontSize: 36, color: '#e5e7eb', marginTop: 40, width: 1000 },
  expires: { fontSize: 32, color: '#9ca3af', marginTop: 30 },
  hero: {
    position: 'absolute',
    left: 0,
    top: 0,
    width: WIDTH,
    height: HERO_HEIGHT,
    overflow: 'hidden',
  },
  backdrop: {
    position: 'absolute',
    left: backdrop.left,
    top: BACKDROP_TOP,
    width: backdrop.width,
    height: BACKDROP_HEIGHT,
  },
  details: { marginLeft: DETAILS_LEFT, marginTop: vh(10), width: heroText.detailsWidth, gap: 10 },
  title: { fontSize: 56, color: '#f9fafb' },
  meta: { fontSize: 24, color: '#9ca3af' },
  overview: { fontSize: 24, lineHeight: 34, color: '#d1d5db' },
  viewport: {
    position: 'absolute',
    left: 0,
    top: VIEW_TOP,
    width: WIDTH,
    height: VIEWPORT_HEIGHT,
    experimental_mask: ROWS_MASK,
  },
  rowTitle: { marginLeft: geometry.peek, height: ROW_TITLE, width: 1200, fontSize: 30 },
  loading: {
    marginLeft: geometry.peek,
    marginTop: CARDS_TOP - ROW_TITLE + 80,
    fontSize: 24,
    color: '#6b7280',
  },
  edge: { position: 'absolute', top: 0, width: geometry.peek, height: VIEWPORT_HEIGHT },
  hidden: { opacity: 0 },
  rail: { position: 'absolute', left: 0, top: 0, height: HEIGHT },
  logo: { position: 'absolute', left: geometry.peek, top: vh(3) },
  ring: {
    position: 'absolute',
    left: itemExtent(0, geometry).start - RING,
    top: ROWS_OFFSET + CARDS_TOP - RING,
    width: CARD_W + 2 * RING,
    height: CARD_H + 2 * RING,
    borderColor: '#ffffff',
    borderWidth: RING_WIDTH,
    borderRadius: RING_RADIUS,
  },
});

AppRegistry.registerComponent('main', () => App);
