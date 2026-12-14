/**
 * Which of a conversation's images a prompt shows (ARCHITECTURE §9, Images). The message being
 * answered shows all of its own; earlier messages show theirs too, newest first, while there is
 * room among MAX_PROMPT_IMAGES, so a follow-up ("and the colour of the car?") can still see
 * them. A message shows all of its images or none, and the rest are named in its text instead.
 */

/** The most images one prompt shows: a message sends at most 4 (IMAGE_LIMITS). */
export const MAX_PROMPT_IMAGES = 4;

/** A message of the thread, by the ids of its images (none for most). */
export interface ImageMessage {
  readonly images: readonly { readonly id: string }[];
}

/**
 * The ids of the images the prompt shows, for a thread oldest first that ends with the message
 * being answered. Counting from that message back, each message's images join while they all
 * fit; the first that doesn't fit ends the count, so no older image shows past a newer one
 * left out.
 */
export function shownImageIds(thread: readonly ImageMessage[]): ReadonlySet<string> {
  const shown = new Set<string>();
  for (let index = thread.length - 1; index >= 0; index -= 1) {
    const images = thread[index]?.images ?? [];
    if (images.length === 0) continue;
    if (shown.size + images.length > MAX_PROMPT_IMAGES) break;
    for (const image of images) shown.add(image.id);
  }
  return shown;
}

/**
 * What a message's text says in place of images it doesn't show: ones the prompt has no room
 * for, or whose files are gone. In the app's words, set apart from the user's.
 */
export function imagesNotShown(count: number): string {
  return count === 1
    ? '[The user attached an image here, which this prompt does not show.]'
    : `[The user attached ${String(count)} images here, which this prompt does not show.]`;
}
