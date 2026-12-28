/**
 * Copy text to the clipboard, and whether it worked. A home server is often opened over plain
 * HTTP, where browsers offer no `navigator.clipboard`: there it copies what `field`, which holds
 * the text, has selected.
 */
export async function copyText(text: string, field: HTMLInputElement | null): Promise<boolean> {
  try {
    if (navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Refused: the older way may still be allowed
  }
  if (!field) return false;
  const focused = document.activeElement;
  field.focus({ preventScroll: true });
  field.select();
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}
