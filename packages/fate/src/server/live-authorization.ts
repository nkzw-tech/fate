import { liveEntityTopic } from '../liveTopics.ts';
import { FateRequestError } from '../protocol.ts';
import { resolveSourceByIds, type SourceRegistry } from './executor.ts';
import type { LiveTopic } from './live-topic.ts';
import { referenceScope, type ReferenceScope } from './reference-reads.ts';
import type { SourceDefinition } from './source.ts';

export type LiveAuthorization<Context> = (options: {
  /** Check the entity or list owner's visibility. Root lists and broadcasts have no owner. */
  canRead: () => Promise<boolean>;
  ctx: Context;
  topic: LiveTopic;
}) => boolean | Promise<boolean>;

// One control request can subscribe to several views and lists of the same record.
export function createLiveAuthorization<SourceContext, Context extends SourceContext>(
  authorize: LiveAuthorization<Context>,
  registry: SourceRegistry<SourceContext>,
  entities: ReadonlyMap<string, SourceDefinition>,
  nested: ReadonlyMap<string, string>,
  roots: Readonly<Record<string, unknown>>,
  ctx: Context,
  report: (error: unknown, topic: LiveTopic) => void,
  scope?: ReferenceScope,
) {
  let reads: Map<string, Promise<boolean>> | undefined;
  return async (topic: LiveTopic) => {
    let type: string | undefined;
    let id: string | undefined;
    if (topic.kind === 'entity') {
      type = topic.type;
      id = topic.id;
      if (!id || !entities.has(type)) {
        return false;
      }
    } else {
      const owner = nested.get(topic.procedure);
      if (!owner && !Object.hasOwn(roots, topic.procedure)) {
        return false;
      }
      if (owner && topic.kind === 'connection') {
        if (typeof topic.args.id !== 'string' || !topic.args.id) {
          return false;
        }
        type = owner;
        id = topic.args.id;
      }
    }
    const canRead = () => {
      if (!type || !id) {
        return Promise.resolve(false);
      }
      const key = liveEntityTopic(type, id);
      const cached = reads?.get(key);
      if (cached) {
        return cached;
      }
      const source = entities.get(type)!;
      const field = Object.hasOwn(source.view.fields, 'id') ? 'id' : source.id;
      const pending = resolveSourceByIds({
        ctx,
        ids: [id],
        input: { ...(scope && { [referenceScope]: scope }), select: [field] },
        registry,
        source,
      }).then((rows) =>
        rows.some((row) => {
          const value = row[field];
          return (typeof value === 'string' || typeof value === 'number') && String(value) === id;
        }),
      );
      (reads ??= new Map()).set(key, pending);
      return pending;
    };
    try {
      return (await authorize({ canRead, ctx, topic })) === true;
    } catch (error) {
      if (error instanceof FateRequestError && error.code !== 'INTERNAL_ERROR') {
        return false;
      }
      // Keep policy details private. The control handler can retry this registration
      // without reporting the original exception a second time.
      report(error, topic);
      throw new FateRequestError('INTERNAL_ERROR', 'Internal server error.');
    }
  };
}
