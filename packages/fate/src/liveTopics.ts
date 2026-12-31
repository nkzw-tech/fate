import { filterConnectionArgs, hashArgs } from './args.ts';

const encodeTopicPart = (value: string | number): string => encodeURIComponent(String(value));

export const normalizeConnectionArgs = (args?: Record<string, unknown>) => {
  const filtered = filterConnectionArgs(args);
  if (!filtered) {
    return undefined;
  }

  const id = filtered.id;
  return typeof id === 'string' || typeof id === 'number'
    ? { ...filtered, id: String(id) }
    : filtered;
};

/**
 * Builds the live topic for one entity from its type and ID.
 *
 * @example
 * const topic = liveEntityTopic('Post', post.id);
 */
export const liveEntityTopic = (type: string, id: string | number): string =>
  `entity:${encodeTopicPart(type)}:${encodeTopicPart(id)}`;

/** Builds a live topic for a list belonging to one owner. */
export const liveOwnerTopic = (procedure: string, id: string | number): string =>
  `owner:${encodeTopicPart(procedure)}:${encodeTopicPart(id)}`;

const connectionTopic = (procedure: string, filters?: Record<string, unknown>): string =>
  `connection:${encodeTopicPart(procedure)}:${encodeTopicPart(hashArgs(filters ?? {}))}`;

/** Builds the live topic for one list procedure and a specific set of arguments. */
export const liveConnectionTopic = (procedure: string, args?: Record<string, unknown>): string =>
  connectionTopic(procedure, normalizeConnectionArgs(args));

/** Builds a topic that addresses a list procedure across all argument combinations. */
export const liveGlobalConnectionTopic = (procedure: string): string =>
  `connection:${encodeTopicPart(procedure)}:*`;

export const liveConnectionTopics = (
  procedure: string,
  args?: Record<string, unknown>,
  ownerId?: string | number,
) => {
  // An owner ID also restricts membership. Pagination only changes the window.
  const filters = normalizeConnectionArgs(args);
  return {
    exact: connectionTopic(procedure, filters),
    filtered: !!filters,
    global: liveGlobalConnectionTopic(procedure),
    owner: ownerId === undefined ? undefined : liveOwnerTopic(procedure, ownerId),
  };
};
