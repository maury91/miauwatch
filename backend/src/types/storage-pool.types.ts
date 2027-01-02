/** Profiles that share storage, as administrators see them. */
export interface StoragePoolView {
  id: string;
  name: string;
  /** What its profiles may hold together; null for no maximum. */
  maxBytes: number | null;
  /** What the other pools can't take from it. */
  guaranteedBytes: number;
  /** New profiles join this one. */
  isDefault: boolean;
  people: number;
  /** What its profiles hold; a file several pools use counts for the highest. */
  usedBytes: number | null;
}

export interface StoragePoolsResponse {
  /** The highest first: when the server is full, the last makes room first. */
  pools: StoragePoolView[];
  /** The most downloads may take, and what they settle at; null while that isn't known. */
  limitBytes: number | null;
  targetBytes: number | null;
}
