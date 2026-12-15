/**
 * Return logical indices in physical slot order for absolutely positioned children.
 * Keep the capacity constant, including at the ends. An overlapping item keeps its
 * slot and a new item replaces the one a full window behind it without reordering
 * the native children. Missing slots at the edges are left empty.
 */
export function recycledWindow(start: number, capacity: number, count: number) {
  const slots: number[] = [];
  const end = Math.min(start + capacity, count);
  for (let index = Math.max(0, start); index < end; index++) {
    slots[index % capacity] = index;
  }
  return slots;
}
