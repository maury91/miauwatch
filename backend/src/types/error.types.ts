/**
 * Body of every error the API answers with. `error` and `message` carry the same human readable
 * text (older clients read one or the other); `code` is stable for programs; `errorId` is in the
 * server log next to the full error, so a report can be matched with it.
 */
/** The sources a playback session request found in formats its client can't play. */
export interface UnplayableSources {
  ids: number[];
  /**
   * The title has no other source, besides the ones the request avoided. False when the search
   * stopped at its limit, or other sources were left out for another reason.
   */
  all: boolean;
}

export interface ApiErrorBody {
  success: false;
  status: number;
  code: string;
  error: string;
  message: string;
  errorId: string;
  /** How to fix it, when the user (or an admin) can. */
  hint?: string;
  /** Set when a service must be configured or repaired before this works. */
  needsConfiguration?: boolean;
  service?: string;
  serviceName?: string;
  /** The raw message behind a failure whose text is not meant for users; sent to admins only. */
  detail?: string;
  /** Why no playback session could be created (422). */
  unplayableSources?: UnplayableSources;
}
