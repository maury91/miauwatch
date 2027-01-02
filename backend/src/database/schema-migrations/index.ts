import type { MigrationInterface } from 'typeorm';

import { AddAiSubtitlesPermission1798466400000 } from './AddAiSubtitlesPermission1798466400000';
import { AddAuditStatusCode1798649374170 } from './AddAuditStatusCode1798649374170';
import { AddAutoplayNext1798416000000 } from './AddAutoplayNext1798416000000';
import { AddEpisodeRuntime1798652189845 } from './AddEpisodeRuntime1798652189845';
import { AddFileLookups1798462800000 } from './AddFileLookups1798462800000';
import { AddGrantCompletedAt1797120000000 } from './AddGrantCompletedAt1797120000000';
import { AddJourneyProviderFacts1797984000000 } from './AddJourneyProviderFacts1797984000000';
import { AddLanguagePreferences1795286483967 } from './AddLanguagePreferences1795286483967';
import { AddMediaProbeVersion1795936251934 } from './AddMediaProbeVersion1795936251934';
import { AddMediaVariant1794649236030 } from './AddMediaVariant1794649236030';
import { AddNotificationChoices1798459200000 } from './AddNotificationChoices1798459200000';
import { AddProfileLibrary1798450340488 } from './AddProfileLibrary1798450340488';
import { AddProfileLinks1798403325174 } from './AddProfileLinks1798403325174';
import { AddProfileStatus1798329600000 } from './AddProfileStatus1798329600000';
import { AddProgressLanguages1797724800000 } from './AddProgressLanguages1797724800000';
import { AddProviderLanguageStats1796835683659 } from './AddProviderLanguageStats1796835683659';
import { AddResourceUsage1798243200000 } from './AddResourceUsage1798243200000';
import { AddShowSourceStats1797897600000 } from './AddShowSourceStats1797897600000';
import { AddSourceJourneys1797811200000 } from './AddSourceJourneys1797811200000';
import { AddSourceLanguages1796515200000 } from './AddSourceLanguages1796515200000';
import { AddSourceTransport1796860800000 } from './AddSourceTransport1796860800000';
import { AddStoragePools1798888196109 } from './AddStoragePools1798888196109';
import { AddSyncMap1798070400000 } from './AddSyncMap1798070400000';
import { AddSyncMapMatchKind1798156800000 } from './AddSyncMapMatchKind1798156800000';
import { AddWatchEvents1798455276436 } from './AddWatchEvents1798455276436';
import { AddWatchOnce1795843200000 } from './AddWatchOnce1795843200000';
import { Baseline1794506434316 } from './Baseline1794506434316';
import { RemoveSavedTitles1798876800000 } from './RemoveSavedTitles1798876800000';

export type SchemaMigration = new () => MigrationInterface;

/**
 * Schema migrations in the order they run. Generate a new one after changing an entity with
 * `bun run db:migration <Name>` (from backend/); it is added to the end of this list.
 * Append only: a released migration is never edited, reordered or removed.
 */
export const schemaMigrations: SchemaMigration[] = [
  Baseline1794506434316,
  AddMediaVariant1794649236030,
  AddLanguagePreferences1795286483967,
  AddWatchOnce1795843200000,
  AddMediaProbeVersion1795936251934,
  AddSourceLanguages1796515200000,
  AddProviderLanguageStats1796835683659,
  AddSourceTransport1796860800000,
  AddGrantCompletedAt1797120000000,
  AddProgressLanguages1797724800000,
  AddSourceJourneys1797811200000,
  AddShowSourceStats1797897600000,
  AddJourneyProviderFacts1797984000000,
  AddSyncMap1798070400000,
  AddSyncMapMatchKind1798156800000,
  AddResourceUsage1798243200000,
  AddProfileStatus1798329600000,
  AddProfileLinks1798403325174,
  AddAutoplayNext1798416000000,
  AddProfileLibrary1798450340488,
  AddWatchEvents1798455276436,
  AddNotificationChoices1798459200000,
  AddFileLookups1798462800000,
  AddAiSubtitlesPermission1798466400000,
  AddAuditStatusCode1798649374170,
  AddEpisodeRuntime1798652189845,
  RemoveSavedTitles1798876800000,
  AddStoragePools1798888196109,
];
