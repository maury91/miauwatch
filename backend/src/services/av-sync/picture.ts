/**
 * A picture's resolution class, ranked as `QUALITIES` (SD 0, HD 1, FHD 2, 2K 3, 4K 4, 8K 5),
 * from its frame. Width decides: a widescreen film's 1080p release is 1920×800. Height only when
 * the width is unknown; -1 when neither is.
 */
export function pictureRank(file: { width: number; height: number }): number {
  if (file.width > 0) {
    const steps = [7000, 3200, 2400, 1700, 1200];
    const index = steps.findIndex(step => file.width >= step);
    return index < 0 ? 0 : 5 - index;
  }
  if (file.height > 0) {
    const steps = [4000, 2000, 1300, 1000, 700];
    const index = steps.findIndex(step => file.height >= step);
    return index < 0 ? 0 : 5 - index;
  }
  return -1;
}
