/**
 * A conversation is a tree: editing a message or regenerating an answer adds a sibling, and
 * the visible thread is the path from a root to the active leaf (ARCHITECTURE §5.1).
 */
export interface TreeNode {
  readonly id: string;
  readonly parentId: string | null;
  /** ISO 8601 in UTC, as `toISOString()` writes it. Siblings are ordered by it, oldest first. */
  readonly createdAt: string;
}

export interface MessageTree<T extends TreeNode> {
  get(id: string): T | undefined;
  /** The children of a message, or the roots for `null`, oldest first. */
  children(parentId: string | null): readonly T[];
  /** The messages from the root down to `id`; empty when `id` is unknown. */
  path(id: string): T[];
  /** `id` and its siblings, oldest first. */
  siblings(id: string): readonly T[];
  /** The newest leaf under `id`, following the newest child at each step (or `id` itself). */
  latestLeaf(id: string): T | undefined;
}

export function messageTree<T extends TreeNode>(messages: readonly T[]): MessageTree<T> {
  const byId = new Map(messages.map((message) => [message.id, message]));
  const childrenOf = new Map<string | null, T[]>();
  for (const message of messages) {
    // A parent that isn't in the list makes the message a root, so nothing is lost.
    const parent =
      message.parentId !== null && byId.has(message.parentId) ? message.parentId : null;
    const list = childrenOf.get(parent);
    if (list) list.push(message);
    else childrenOf.set(parent, [message]);
  }
  for (const list of childrenOf.values()) list.sort(olderFirst);

  const tree: MessageTree<T> = {
    get: (id) => byId.get(id),

    children: (parentId) => childrenOf.get(parentId) ?? [],

    path(id) {
      const path: T[] = [];
      let node = byId.get(id);
      // Bounded by the number of messages, so a damaged tree can't loop forever.
      while (node && path.length <= messages.length) {
        path.push(node);
        node = node.parentId === null ? undefined : byId.get(node.parentId);
      }
      return path.reverse();
    },

    siblings(id) {
      const node = byId.get(id);
      if (!node) return [];
      return tree.children(
        node.parentId !== null && byId.has(node.parentId) ? node.parentId : null,
      );
    },

    latestLeaf(id) {
      let node = byId.get(id);
      for (let steps = 0; node && steps <= messages.length; steps += 1) {
        const newest = tree.children(node.id).at(-1);
        if (!newest) return node;
        node = newest;
      }
      return node;
    },
  };
  return tree;
}

/**
 * The visible thread: the path to the active leaf. Without one (or with a stale one), the
 * newest branch is shown.
 */
export function visibleThread<T extends TreeNode>(
  tree: MessageTree<T>,
  activeLeafId: string | null,
): T[] {
  if (activeLeafId !== null && tree.get(activeLeafId)) return tree.path(activeLeafId);
  const newestRoot = tree.children(null).at(-1);
  const leaf = newestRoot ? tree.latestLeaf(newestRoot.id) : undefined;
  return leaf ? tree.path(leaf.id) : [];
}

function olderFirst(a: TreeNode, b: TreeNode): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}
