import { AuditLog } from '@entities/audit-log.entity';
import { AvailabilityRequest } from '@entities/availability-request.entity';
import { BackgroundJob } from '@entities/background-job.entity';
import { ContentSource } from '@entities/content-source.entity';
import { Episode } from '@entities/episode.entity';
import { EpisodeSource } from '@entities/episode-source.entity';
import { MediaList, MediaListItem } from '@entities/list.entity';
import { MediaProbe } from '@entities/media-probe.entity';
import { MediaRating } from '@entities/media-rating.entity';
import { MediaVariant } from '@entities/media-variant.entity';
import { MigrationVersion } from '@entities/migration-version.entity';
import { Movie } from '@entities/movie.entity';
import { MovieSource } from '@entities/movie-source.entity';
import { Notification } from '@entities/notification.entity';
import { PasswordReset } from '@entities/password-reset.entity';
import { PlaybackGrant } from '@entities/playback-grant.entity';
import { ProfileInvitation } from '@entities/profile-invitation.entity';
import { ProfileLibraryItem } from '@entities/profile-library.entity';
import { Progress } from '@entities/progress.entity';
import { ProviderSearch } from '@entities/provider-search.entity';
import { QrLoginRequest } from '@entities/qr-login-request.entity';
import { RecentSearch } from '@entities/recent-search.entity';
import { RefreshToken } from '@entities/refresh-token.entity';
import { ResourceUsageBucket, StorageUsageSample } from '@entities/resource-usage.entity';
import { Season } from '@entities/season.entity';
import { SourceJourney, SourceJourneyEvent } from '@entities/source-journey.entity';
import { SourceProvider } from '@entities/source-provider.entity';
import { Storage } from '@entities/storage.entity';
import { StorageFile } from '@entities/storage-file.entity';
import { StorageFileClaim } from '@entities/storage-file-claim.entity';
import { StoragePool } from '@entities/storage-pool.entity';
import { StorageRequest } from '@entities/storage-request.entity';
import { SyncMap } from '@entities/sync-map.entity';
import { TVShow } from '@entities/tvshow.entity';
import { UnitSourceProvider } from '@entities/unit-source-provider.entity';
import { User } from '@entities/user.entity';
import { WatchEvent } from '@entities/watch-event.entity';

/** Every entity in the backend database. Schema changes to them need a schema migration. */
export const ENTITIES = [
  Movie,
  ContentSource,
  MovieSource,
  Notification,
  AvailabilityRequest,
  TVShow,
  Season,
  Episode,
  EpisodeSource,
  MediaList,
  MediaListItem,
  MediaRating,
  User,
  RefreshToken,
  ProfileInvitation,
  PasswordReset,
  ProfileLibraryItem,
  StorageRequest,
  StoragePool,
  AuditLog,
  BackgroundJob,
  QrLoginRequest,
  Storage,
  StorageFile,
  StorageFileClaim,
  Progress,
  WatchEvent,
  PlaybackGrant,
  MediaProbe,
  MediaVariant,
  RecentSearch,
  SourceProvider,
  ProviderSearch,
  UnitSourceProvider,
  SourceJourney,
  SourceJourneyEvent,
  ResourceUsageBucket,
  StorageUsageSample,
  SyncMap,
  MigrationVersion,
];
