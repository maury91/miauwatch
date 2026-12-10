import type { Repository } from 'typeorm';
import { In } from 'typeorm';

import type { Database } from '@database/database';
import { ProviderSearch, type SearchCategory } from '@entities/provider-search.entity';
import { SourceProvider } from '@entities/source-provider.entity';

/** A source of a searched episode or movie, as one provider returned it. */
export interface UnitSourceRow {
  unit: string;
  providerId: string;
  sourceId: number;
  estimate: string[] | null;
  probed: string[] | null;
}

/** SQLite's limit on bound parameters is far above this; it keeps each statement small. */
const CHUNK = 500;

const parseLanguages = (value: string | null): string[] | null => {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string')
      : null;
  } catch {
    return null;
  }
};

/** Which providers returned which sources, and which were asked for what. */
export class ProviderStatsRepository {
  private readonly searches: Repository<ProviderSearch>;
  private readonly sourceProviders: Repository<SourceProvider>;

  constructor(private readonly db: Database) {
    this.searches = db.getRepository(ProviderSearch);
    this.sourceProviders = db.getRepository(SourceProvider);
  }

  /** Credit each provider with the source; ones credited already stay as they are. */
  async addSourceProviders(sourceId: number, providerIds: readonly string[]): Promise<void> {
    const values = [...new Set(providerIds)].filter(Boolean).map(providerId => ({
      sourceId,
      providerId,
    }));
    if (!values.length) return;
    await this.db.write(() =>
      this.sourceProviders
        .createQueryBuilder()
        .insert()
        .into(SourceProvider)
        .values(values)
        .orIgnore()
        .execute()
    );
  }

  /**
   * Record the providers asked for an episode or a movie. A category the search reported is
   * set on every search of the title, so ones recorded before it was known count for it too.
   */
  async recordSearch(search: {
    unit: string;
    title: string;
    position: number;
    category: SearchCategory | null;
    providerIds: readonly string[];
    at?: Date;
  }): Promise<void> {
    const providerIds = [...new Set(search.providerIds)].filter(Boolean);
    if (!providerIds.length && !search.category) return;
    const searchedAt = search.at ?? new Date();
    await this.db.write(async () => {
      if (providerIds.length)
        await this.searches.manager
          .createQueryBuilder()
          .insert()
          .into(ProviderSearch)
          .values(
            providerIds.map(providerId => ({
              unit: search.unit,
              providerId,
              title: search.title,
              position: search.position,
              category: search.category,
              searchedAt,
            }))
          )
          // A search that did not report its category leaves the one known for the row.
          .orUpdate(
            search.category
              ? ['title', 'position', 'category', 'searchedAt']
              : ['title', 'position', 'searchedAt'],
            ['unit', 'providerId']
          )
          .execute();
      if (search.category)
        await this.searches.manager
          .createQueryBuilder()
          .update(ProviderSearch)
          .set({ category: search.category })
          .where('title = :title AND (category IS NULL OR category <> :category)', {
            title: search.title,
            category: search.category,
          })
          .execute();
    });
  }

  /** Every recorded search of a title's episodes (or of a movie). */
  searchesOf(title: string): Promise<ProviderSearch[]> {
    return this.searches.find({ where: { title } });
  }

  /** The latest searches of titles of a category. */
  latestOf(category: SearchCategory, limit: number): Promise<ProviderSearch[]> {
    return this.searches.find({
      where: { category },
      order: { searchedAt: 'DESC' },
      take: limit,
    });
  }

  /** The sources linked to these units (`e:<id>`, `m:<id>`), once per provider that returned them. */
  async sourcesOf(units: readonly string[]): Promise<UnitSourceRow[]> {
    const ids = (prefix: string) => [
      ...new Set(
        units
          .filter(unit => unit.startsWith(prefix))
          .map(unit => Number(unit.slice(prefix.length)))
          .filter(Number.isInteger)
      ),
    ];
    const rows: UnitSourceRow[] = [];
    const run = async (prefix: string, table: string, column: string) => {
      const all = ids(prefix);
      for (let index = 0; index < all.length; index += CHUNK) {
        const chunk = all.slice(index, index + CHUNK);
        const found: Array<{
          id: number;
          providerId: string;
          sourceId: number;
          estimate: string | null;
          probed: string | null;
        }> = await this.searches.manager.query(
          `SELECT DISTINCT l."${column}" AS id, sp."providerId" AS providerId, cs."id" AS sourceId,
             cs."audio_lang_estimate" AS estimate, cs."audio_lang_probed" AS probed
           FROM "${table}" l
           JOIN "content_source" cs ON cs."id" = l."sourceId"
           JOIN "source_provider" sp ON sp."sourceId" = cs."id"
           WHERE l."${column}" IN (${chunk.map(() => '?').join(',')})`,
          chunk
        );
        for (const row of found)
          rows.push({
            unit: `${prefix}${row.id}`,
            providerId: row.providerId,
            sourceId: row.sourceId,
            estimate: parseLanguages(row.estimate),
            probed: parseLanguages(row.probed),
          });
      }
    };
    await run('e:', 'episode_source', 'episodeId');
    await run('m:', 'movie_source', 'movieId');
    return rows;
  }

  /**
   * Fill both tables from the stored sources: each source credited to the provider stored on it,
   * and each episode or movie recorded as searched by the providers of its sources (the ones that
   * returned nothing for it are unknown). Movies are recorded as movies; a show's episodes get
   * their category from its next search. Safe to run again. Returns each table's row count.
   */
  async backfill(): Promise<{ sources: number; searches: number }> {
    return this.db.transaction(async manager => {
      await manager.query(
        `INSERT OR IGNORE INTO "source_provider" ("sourceId", "providerId")
         SELECT "id", "source" FROM "content_source" WHERE "source" IS NOT NULL AND "source" <> ''`
      );
      await manager.query(
        `INSERT OR IGNORE INTO "provider_search" ("unit", "providerId", "title", "position", "category", "searchedAt")
         SELECT 'e:' || es."episodeId", cs."source", 's:' || tv."tmdbId",
                se."seasonNumber" * 10000 + e."episodeNumber", NULL, MAX(cs."createdAt")
         FROM "episode_source" es
         JOIN "content_source" cs ON cs."id" = es."sourceId"
         JOIN "episode" e ON e."id" = es."episodeId"
         JOIN "season" se ON se."id" = e."seasonId"
         JOIN "tv_show" tv ON tv."id" = se."tvShowId"
         WHERE cs."source" IS NOT NULL AND cs."source" <> ''
         GROUP BY es."episodeId", cs."source"`
      );
      await manager.query(
        `INSERT OR IGNORE INTO "provider_search" ("unit", "providerId", "title", "position", "category", "searchedAt")
         SELECT 'm:' || ms."movieId", cs."source", 'm:' || ms."movieId", 0, 'movie', MAX(cs."createdAt")
         FROM "movie_source" ms
         JOIN "content_source" cs ON cs."id" = ms."sourceId"
         WHERE cs."source" IS NOT NULL AND cs."source" <> ''
         GROUP BY ms."movieId", cs."source"`
      );
      const count = async (table: string) =>
        Number((await manager.query(`SELECT COUNT(*) AS n FROM "${table}"`))[0]?.n ?? 0);
      return { sources: await count('source_provider'), searches: await count('provider_search') };
    });
  }

  /** For tests. */
  sourceProvidersOf(sourceIds: readonly number[]): Promise<SourceProvider[]> {
    return this.sourceProviders.find({ where: { sourceId: In([...sourceIds]) } });
  }
}
