import {
  libraryApi,
  type LibraryFilters,
  useGetLibraryInfiniteQuery,
  useGetLibrarySummaryQuery,
} from '@features/library/api/library.api';
import { itemTitle, stateLabel } from '@features/library/lib/library-copy';
import { RemoveDialog } from '@features/library/ui/RemoveDialog';
import { useUpdatePlaybackPreferencesMutation } from '@features/profiles/api/profiles.api';
import type {
  LibraryItem,
  LibrarySuggestion,
  LibrarySummary,
  PlayableRef,
  UserDto,
} from '@miauwatch/backend';
import { savesState, useChoice, useSaveQueue } from '@pages/profile/useChoices';
import { skipToken } from '@reduxjs/toolkit/query';
import {
  ActionGroup,
  Artwork,
  Button,
  Checkbox,
  IconButton,
  List,
  ListItem,
  Message,
  ProgressBar,
  ProgressSpinner,
  Section,
  Select,
  SettingRow,
  Stack,
  Surface,
  Text,
} from '@shared/design-system';
import { type Translate, useT } from '@shared/i18n';
import { formatBytes } from '@shared/lib/format-bytes';
import { artworkUrl } from '@shared/lib/media.utils';
import { useAppDispatch, useAppSelector } from '@store/hooks';
import { selectCurrentSessionId, selectCurrentUser } from '@store/slices/auth';
import { useState } from 'react';

import { SettingsLayout } from '../settings/SettingsLayout';
import { AskStorageDialog } from './AskStorageDialog';
import * as styles from './myStoragePage.css';

import DeleteIcon from '~icons/mdi/delete-outline';
import MovieIcon from '~icons/mdi/movie-open-outline';

const NAV = {
  auto: 'my-storage-auto',
  cleanup: 'my-storage-cleanup',
  ask: 'my-storage-ask',
  watched: 'my-storage-watched',
  retry: 'my-storage-retry',
  retryList: 'my-storage-retry-list',
  kind: 'my-storage-kind',
  filterWatched: 'my-storage-filter-watched',
  sort: 'my-storage-sort',
  select: 'my-storage-select',
  selectAll: 'my-storage-select-all',
  remove: 'my-storage-remove',
  done: 'my-storage-done',
  more: 'my-storage-more',
} as const;

/** While something downloads or waits, how often the page is read again. */
const POLL_MS = 10_000;
/** From this share of the quota on, the page says what can be done about it. */
const ALMOST_FULL = 0.95;

/** After how many days what was watched may be removed. */
const CLEANUP_DAYS = [7, 14, 30] as const;
const NEVER = 'never';

const SHOW_PREFIX = 'show:';
type Watched = 'any' | 'no' | 'yes';
type Sort = LibraryFilters['sort'];
/** Watched longest ago first: those are the ones to remove. */
const ORDER: Record<Sort, LibraryFilters['order']> = {
  added: 'desc',
  size: 'desc',
  lastWatched: 'asc',
};

/** What the page asks about; a title removed alone goes by its name. */
type OpenDialog = { type: 'ask' } | { type: 'remove'; ids: string[]; name?: string };

function filtersOf(kind: string, watched: Watched, sort: Sort): LibraryFilters {
  return {
    sort,
    order: ORDER[sort],
    ...(kind.startsWith(SHOW_PREFIX)
      ? { showMediaId: Number(kind.slice(SHOW_PREFIX.length)) }
      : kind !== 'all' && { kind: kind as 'episode' | 'movie' }),
    ...(watched !== 'any' && { watched: watched === 'yes' }),
  };
}

/** What the watching profile keeps on the server, how much it takes, and removing it. */
export default function MyStoragePage({
  onDismiss,
  onOpenTitle,
}: {
  onDismiss: () => void;
  onOpenTitle: (playable: PlayableRef) => void;
}) {
  const t = useT();
  const dispatch = useAppDispatch();
  const session = useAppSelector(selectCurrentSessionId) ?? '';
  const user = useAppSelector(selectCurrentUser);
  const [busy, setBusy] = useState(false);
  const polling = { refetchOnMountOrArgChange: true, pollingInterval: busy ? POLL_MS : 0 };
  const summary = useGetLibrarySummaryQuery(session || skipToken, polling);

  const [kind, setKind] = useState('all');
  const [watched, setWatched] = useState<Watched>('any');
  const [sort, setSort] = useState<Sort>('added');
  const list = useGetLibraryInfiniteQuery(
    session ? { session, ...filtersOf(kind, watched, sort) } : skipToken,
    polling
  );
  // Only the titles of these filters: the earlier ones would be selected and removed by mistake
  const pages = list.currentData?.pages;
  const items = pages?.flatMap(page => page.items) ?? [];

  // Until both agree: the list may have been read just before the summary's last title finished
  const unfinished =
    (summary.data?.downloading ?? 0) + (summary.data?.waiting ?? 0) > 0 ||
    items.some(({ state }) => state === 'awaiting_storage' || state === 'downloading');
  if (unfinished !== busy) setBusy(unfinished);

  /** The titles ticked; null while not selecting. */
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null);
  // A title may leave the list while it is ticked
  const ticked = items.filter(({ id }) => selected?.has(id)).map(({ id }) => id);
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  /** What was just done; removals are said by the list, where the user is. */
  const [notice, setNotice] = useState<{ text: string; byList: boolean } | null>(null);
  const open = (next: OpenDialog) => {
    setNotice(null);
    setDialog(next);
  };
  const close = () => setDialog(null);
  const filter = (change: () => void) => {
    setNotice(null);
    if (selected) setSelected(new Set());
    change();
  };

  const [savePlayback] = useUpdatePlaybackPreferencesMutation();
  const queue = useSaveQueue();
  const auto = useChoice<boolean>(queue, async autoDownloadWatchlist => {
    await savePlayback({ session, preferences: { autoDownloadWatchlist } }).unwrap();
    // The server starts or stops waiting for the watchlist's titles
    dispatch(libraryApi.util.invalidateTags(['Library']));
  });
  const cleanup = useChoice<{ days: UserDto['libraryCleanupDays'] }>(queue, ({ days }) =>
    savePlayback({ session, preferences: { libraryCleanupDays: days } }).unwrap()
  );
  const cleanupDays = cleanup.draft ? cleanup.draft.days : user?.libraryCleanupDays;

  const { data } = summary;
  const filtered = kind !== 'all' || watched !== 'any';
  return (
    <SettingsLayout
      title={t('library.title')}
      description={t('library.description')}
      onBack={onDismiss}
      backLabel={t('common.back')}
      initialNavId={NAV.auto}
      overlay={
        <>
          {dialog?.type === 'ask' && data && data.quotaBytes !== null && (
            <AskStorageDialog
              session={session}
              quotaBytes={data.quotaBytes}
              request={data.request}
              onDone={text => {
                close();
                setNotice({ text, byList: false });
              }}
              onClose={close}
            />
          )}
          {dialog?.type === 'remove' && (
            <RemoveDialog
              session={session}
              ids={dialog.ids}
              name={dialog.name}
              onDone={text => {
                close();
                setSelected(null);
                setNotice({ text, byList: true });
              }}
              onClose={close}
            />
          )}
        </>
      }
    >
      <div className={styles.status} role="status">
        {notice?.byList === false && <Message tone="success">{notice.text}</Message>}
      </div>
      <div className={styles.sections}>
        {summary.isLoading && <ProgressSpinner label={t('library.loading')} showLabel />}
        {!data && summary.error && (
          <Message
            tone="danger"
            toneLabel={t('common.error')}
            live="assertive"
            actions={
              <Button
                navId={NAV.retry}
                loading={summary.isFetching}
                onClick={() => {
                  void summary.refetch();
                  void list.refetch();
                }}
              >
                {t('common.tryAgain')}
              </Button>
            }
          >
            {t('library.loadFailed')}
          </Message>
        )}
        {data && (
          <Usage
            summary={data}
            onAsk={() => open({ type: 'ask' })}
            onShowWatched={() => filter(() => setWatched('yes'))}
          />
        )}
        <div>
          <List>
            <SettingRow
              title={t('library.auto')}
              description={t('library.autoDescription')}
              toggle={{
                navId: NAV.auto,
                checked: auto.draft ?? user?.autoDownloadWatchlist ?? false,
                onCheckedChange: auto.choose,
              }}
            />
            {/* A server from before the setting sends no value for it */}
            {cleanupDays !== undefined && (
              <SettingRow
                title={t('library.cleanup')}
                description={t('library.cleanupDescription')}
                control={props => (
                  <Select
                    {...props}
                    navId={NAV.cleanup}
                    value={String(cleanupDays ?? NEVER)}
                    items={[
                      { value: NEVER, label: t('library.cleanupNever') },
                      ...CLEANUP_DAYS.map(count => ({
                        value: String(count),
                        label: t('library.cleanupAfter', { count }),
                      })),
                    ]}
                    onChange={value =>
                      cleanup.choose({
                        days: CLEANUP_DAYS.find(days => String(days) === value) ?? null,
                      })
                    }
                  />
                )}
              />
            )}
          </List>
          {savesState([auto, cleanup]) === 'failed' && (
            <Message tone="danger" toneLabel={t('common.error')} live="assertive">
              {t('preferences.saveFailed')}
            </Message>
          )}
        </div>
        {data && (data.suggestions?.length ?? 0) > 0 && (
          <Section
            title={t('library.suggestions')}
            description={t('library.suggestionsDescription')}
          >
            <List label={t('library.suggestions')} divided>
              {data.suggestions.map(suggestion => (
                <Suggestion
                  key={`${suggestion.kind}:${suggestion.mediaId}`}
                  suggestion={suggestion}
                  onRemove={name => open({ type: 'remove', ids: suggestion.ids, name })}
                />
              ))}
            </List>
          </Section>
        )}
        {data && (
          <Section title={t('library.kept')}>
            <div className={styles.filters}>
              <Select
                navId={NAV.kind}
                label={t('library.filterKind')}
                value={kind}
                items={[
                  { value: 'all', label: t('library.all') },
                  { value: 'movie', label: t('library.movies') },
                  { value: 'episode', label: t('library.episodes') },
                  ...data.shows.map(show => ({
                    value: `${SHOW_PREFIX}${show.mediaId}`,
                    label: show.title,
                  })),
                  // Its last episode was just removed: the choice stays until another is made
                  ...(kind.startsWith(SHOW_PREFIX) &&
                  !data.shows.some(show => `${SHOW_PREFIX}${show.mediaId}` === kind)
                    ? [{ value: kind, label: t('library.episodes') }]
                    : []),
                ]}
                onChange={value => filter(() => setKind(value))}
              />
              <Select
                navId={NAV.filterWatched}
                label={t('library.filterWatched')}
                value={watched}
                items={[
                  { value: 'any', label: t('library.watchedAny') },
                  { value: 'yes', label: t('library.watchedYes') },
                  { value: 'no', label: t('library.watchedNo') },
                ]}
                onChange={value => filter(() => setWatched(value as Watched))}
              />
              <Select
                navId={NAV.sort}
                label={t('library.sortBy')}
                value={sort}
                items={(['added', 'size', 'lastWatched'] as const).map(value => ({
                  value,
                  label: t(`library.sort.${value}`),
                }))}
                onChange={value => filter(() => setSort(value as Sort))}
              />
            </div>
            <div className={styles.status} role="status">
              {notice?.byList && <Message tone="success">{notice.text}</Message>}
            </div>
            {list.isFetching && !pages && <ProgressSpinner label={t('library.loading')} />}
            {!pages && !list.isFetching && list.error && (
              <Message
                tone="danger"
                toneLabel={t('common.error')}
                actions={
                  <Button navId={NAV.retryList} onClick={() => void list.refetch()}>
                    {t('common.tryAgain')}
                  </Button>
                }
              >
                {t('library.loadFailed')}
              </Message>
            )}
            {pages && items.length === 0 && (
              <Text tone="secondary">{t(filtered ? 'library.noMatches' : 'library.empty')}</Text>
            )}
            {pages && items.length > 0 && (
              <>
                <div className={styles.toolbar}>
                  <Text tone="secondary">
                    {selected
                      ? t('library.selected', { count: ticked.length })
                      : t('library.results', {
                          count: pages[0]!.total,
                          size: formatBytes(pages[0]!.totalBytes),
                        })}
                  </Text>
                  <ActionGroup>
                    {selected ? (
                      <>
                        <Button
                          navId={NAV.selectAll}
                          onClick={() => setSelected(new Set(items.map(({ id }) => id)))}
                        >
                          {t('library.selectAll')}
                        </Button>
                        <Button
                          navId={NAV.remove}
                          disabled={ticked.length === 0}
                          onClick={() => open({ type: 'remove', ids: ticked })}
                        >
                          {t('library.remove')}
                        </Button>
                        <Button navId={NAV.done} onClick={() => setSelected(null)}>
                          {t('library.done')}
                        </Button>
                      </>
                    ) : (
                      <Button
                        navId={NAV.select}
                        onClick={() => {
                          setNotice(null);
                          setSelected(new Set());
                        }}
                      >
                        {t('library.select')}
                      </Button>
                    )}
                  </ActionGroup>
                </div>
                {selected ? (
                  <Stack gap="xs">
                    {items.map(item => (
                      <Checkbox
                        key={item.id}
                        navId={`my-storage-tick:${item.id}`}
                        label={itemTitle(t, item)}
                        description={factsOf(t, item).join(' · ')}
                        checked={selected.has(item.id)}
                        onCheckedChange={checked => {
                          const next = new Set(ticked);
                          if (checked) next.add(item.id);
                          else next.delete(item.id);
                          setSelected(next);
                        }}
                      />
                    ))}
                  </Stack>
                ) : (
                  <List label={t('library.kept')} divided>
                    {items.map(item => (
                      <Row
                        key={item.id}
                        item={item}
                        onOpen={() => onOpenTitle(item.playable)}
                        onRemove={() =>
                          open({ type: 'remove', ids: [item.id], name: itemTitle(t, item) })
                        }
                      />
                    ))}
                  </List>
                )}
                {list.hasNextPage && (
                  <div className={styles.more}>
                    <Button
                      navId={NAV.more}
                      loading={list.isFetchingNextPage}
                      onClick={() => void list.fetchNextPage()}
                    >
                      {t('library.showMore')}
                    </Button>
                  </div>
                )}
              </>
            )}
          </Section>
        )}
      </div>
    </SettingsLayout>
  );
}

/** How much of its space the profile uses, and what it can do when that runs out. */
function Usage({
  summary,
  onAsk,
  onShowWatched,
}: {
  summary: LibrarySummary;
  onAsk: () => void;
  onShowWatched: () => void;
}) {
  const t = useT();
  const { usedBytes, quotaBytes, movies, episodes, downloading, waiting, watched, request } =
    summary;
  const used = formatBytes(usedBytes);
  const share = quotaBytes ? usedBytes / quotaBytes : quotaBytes === 0 ? 1 : null;
  return (
    <Surface as="section" border radius="lg" padding="lg" aria-label={t('library.usage')}>
      <div className={styles.usage}>
        {share === null || quotaBytes === null ? (
          <Text variant="heading">{t('library.usedUnlimited', { used })}</Text>
        ) : (
          <ProgressBar
            label={t('library.usage')}
            value={share}
            valueText={t('library.usedOf', { used, quota: formatBytes(quotaBytes) })}
            showLabel
            size="lg"
          />
        )}
        <div className={styles.facts}>
          {movies.count > 0 && (
            <Text tone="secondary">
              {t('library.moviesTotal', { count: movies.count, size: formatBytes(movies.bytes) })}
            </Text>
          )}
          {episodes.count > 0 && (
            <Text tone="secondary">
              {t('library.episodesTotal', {
                count: episodes.count,
                size: formatBytes(episodes.bytes),
              })}
            </Text>
          )}
          {downloading > 0 && (
            <Text tone="secondary">{t('library.downloadingTotal', { count: downloading })}</Text>
          )}
          {waiting > 0 && (
            <Text tone="secondary">{t('library.waitingTotal', { count: waiting })}</Text>
          )}
        </div>
        {!summary.canDownload ? (
          <Message>{t('library.notAllowed')}</Message>
        ) : !summary.available ? (
          <Message>{t('library.notAvailable')}</Message>
        ) : (
          share !== null &&
          share >= ALMOST_FULL && (
            <Message
              tone="warning"
              toneLabel={t('common.warning')}
              actions={
                watched.count > 0 ? (
                  <Button navId={NAV.watched} onClick={onShowWatched}>
                    {t('library.showWatched')}
                  </Button>
                ) : undefined
              }
            >
              {watched.count > 0
                ? t('library.almostFullWatched', {
                    count: watched.count,
                    size: formatBytes(watched.bytes),
                  })
                : t('library.almostFull')}
            </Message>
          )
        )}
        {request && (
          <Text>{t('library.asked', { size: formatBytes(request.requestedBytes) })}</Text>
        )}
        {quotaBytes !== null && (
          <ActionGroup>
            <Button navId={NAV.ask} onClick={onAsk}>
              {t(request ? 'library.changeRequest' : 'library.askMore')}
            </Button>
          </ActionGroup>
        )}
        <Text variant="caption" tone="secondary">
          {t('library.sharedNote')}
        </Text>
      </div>
    </Surface>
  );
}

function factsOf(t: Translate, item: LibraryItem): string[] {
  return [
    stateLabel(t, item),
    // A failed copy takes nothing
    ...(item.state !== 'failed' && item.bytes > 0 ? [formatBytes(item.bytes)] : []),
    ...(item.watched ? [t('library.watched')] : []),
    ...(item.origin === 'watchlist' ? [t('library.fromWatchlist')] : []),
  ];
}

/** A movie or show that could go, with a button to remove it once confirmed. */
function Suggestion({
  suggestion: { kind, mediaId, title, poster, reason, ids, bytes },
  onRemove,
}: {
  suggestion: LibrarySuggestion;
  onRemove: (name: string) => void;
}) {
  const t = useT();
  const name = kind === 'show' ? t('library.suggestedShow', { title, count: ids.length }) : title;
  const size = formatBytes(bytes);
  return (
    <ListItem
      leading={<Poster path={poster} />}
      title={name}
      description={t(
        reason === 'watched' ? 'library.suggestedWatched' : 'library.suggestedUnused',
        { size }
      )}
      trailing={
        <IconButton
          navId={`my-storage-suggestion:${kind}:${mediaId}`}
          label={t('library.removeName', { name })}
          tooltip={t('library.remove')}
          icon={<DeleteIcon />}
          onClick={() => onRemove(name)}
        />
      }
    />
  );
}

function Poster({ path }: { path: string | null }) {
  return (
    <span className={styles.poster}>
      <Artwork
        src={path ? artworkUrl(path, 'card', 96) : null}
        ratio="portrait"
        fallback={<MovieIcon />}
      />
    </span>
  );
}

function Row({
  item,
  onOpen,
  onRemove,
}: {
  item: LibraryItem;
  onOpen: () => void;
  onRemove: () => void;
}) {
  const t = useT();
  const name = itemTitle(t, item);
  return (
    <ListItem
      navId={`my-storage-item:${item.id}`}
      leading={<Poster path={item.poster} />}
      title={name}
      description={
        <span className={styles.details}>
          {(item.episodeName ?? item.year) && <span>{item.episodeName ?? item.year}</span>}
          <span>{factsOf(t, item).join(' · ')}</span>
        </span>
      }
      onClick={onOpen}
      trailing={
        <IconButton
          navId={`my-storage-remove:${item.id}`}
          label={t('library.removeName', { name })}
          tooltip={t('library.remove')}
          icon={<DeleteIcon />}
          onClick={onRemove}
        />
      }
    />
  );
}
