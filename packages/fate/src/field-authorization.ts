import type { FieldParameters } from './argument-schema.ts';
import { isRecord } from './record.ts';
import type { AnyRecord } from './types.ts';

export const policyKeys = Symbol.for('fate.policyKeys');

type Check<Item, Context, Schema> = (
  item: Item,
  ctx: Context,
  ...args: FieldParameters<Schema>
) => boolean | Promise<boolean>;

export type Authorization<
  Item extends AnyRecord,
  Context,
  Key extends keyof Item & string,
  Schema = undefined,
> =
  | {
      /** @deprecated Use authorize: { select, check } to isolate policy inputs. */
      authorize?:
        | {
            check(
              item: Item,
              ctx: Context,
              ...args: FieldParameters<Schema>
            ): boolean | Promise<boolean>;
          }['check']
        | undefined;
    }
  | {
      authorize: {
        check: Check<Pick<Item, 'id' | NoInfer<Key>>, Context, Schema>;
      } & ([Key] extends [never] ? { select?: undefined } : { select: Record<Key, true> });
    };

// Normalize once at definition time. Keep the callable field shape for existing consumers.
export function fieldAuthorization<
  Item extends AnyRecord,
  Context,
  Key extends keyof Item & string,
>(authorize: Authorization<Item, Context, Key>['authorize']) {
  if (typeof authorize === 'function' || authorize === undefined) {
    return { authorize };
  }
  const { check, select } = authorize;
  if (typeof check !== 'function' || (select !== undefined && !isRecord(select))) {
    throw new Error('fate: Expected an authorization check and optional column selection.');
  }
  const keys = ['id'];
  if (select) {
    for (const key of Object.keys(select)) {
      if (select[key as Key] !== true || !key || key.includes('.') || key === 'cursor') {
        throw new Error(`fate: Authorization requires a stored column for '${key}'.`);
      }
      if (key !== 'id') {
        keys.push(key);
      }
    }
  }
  return { authorize: check, [policyKeys]: keys };
}
