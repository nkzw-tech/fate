import {
  liveConnectionTopic,
  liveEntityTopic,
  liveGlobalConnectionTopic,
  liveOwnerTopic,
} from '../liveTopics.ts';
import { isRecord } from '../record.ts';
import type { AnyRecord } from '../types.ts';

/** Identifies the entity or connection targeted by a live subscription. */
export type LiveTopic =
  | { readonly id: string; readonly kind: 'entity'; readonly type: string }
  | { readonly args: Readonly<AnyRecord>; readonly kind: 'connection'; readonly procedure: string }
  | { readonly kind: 'global'; readonly procedure: string };

const invalid = () => {
  throw new Error('Invalid live topic.');
};

// Read the type tags emitted by stableSerialize. Only quoted strings use JSON syntax.
function readArgs(input: string) {
  let index = 0;
  const take = (token: string) => {
    if (!input.startsWith(token, index)) {
      return false;
    }
    index += token.length;
    return true;
  };
  const string = (): string => {
    const match = /^"(?:[^"\\]|\\.)*"/.exec(input.slice(index));
    if (!match) {
      return invalid();
    }
    index += match[0].length;
    return JSON.parse(match[0]);
  };
  const read = ():
    | AnyRecord
    | Array<unknown>
    | string
    | number
    | boolean
    | bigint
    | Date
    | null
    | undefined => {
    if (take('object:{')) {
      const result: AnyRecord = Object.create(null);
      if (!take('}')) {
        do {
          const key = string();
          if (!take(':')) {
            return invalid();
          }
          result[key] = read();
        } while (take(','));
        if (!take('}')) {
          return invalid();
        }
      }
      return result;
    }
    if (take('array:[')) {
      const result: Array<unknown> = [];
      if (!take(']')) {
        do {
          result.push(read());
        } while (take(','));
        if (!take(']')) {
          return invalid();
        }
      }
      return result;
    }
    if (take('string:')) {
      return string();
    }
    if (take('null')) {
      return null;
    }
    if (take('undefined')) {
      return undefined;
    }
    if (take('boolean:true')) {
      return true;
    }
    if (take('boolean:false')) {
      return false;
    }
    const match = /^(number|bigint|date):([-+\d.eE]+)/.exec(input.slice(index));
    if (!match) {
      return invalid();
    }
    index += match[0].length;
    const [, type, value] = match;
    return type === 'bigint'
      ? BigInt(value)
      : type === 'date'
        ? new Date(Number(value))
        : Number(value);
  };
  return read();
}

// Void caps topics at 512 characters. Re-encode to reject aliases, extra
// arguments (including pagination), and malformed or trailing input.
export function parseLiveTopic(topic: string, owners?: ReadonlySet<string>): LiveTopic | undefined {
  if (topic.length > 512) {
    return;
  }
  const [kind, name, value, extra] = topic.split(':');
  if (!name || !value || extra !== undefined) {
    return;
  }
  try {
    const procedure = decodeURIComponent(name);
    if (kind === 'entity') {
      const id = decodeURIComponent(value);
      if (topic === liveEntityTopic(procedure, id)) {
        return { id, kind, type: procedure };
      }
    } else if (kind === 'owner' && owners?.has(procedure)) {
      const id = decodeURIComponent(value);
      if (topic === liveOwnerTopic(procedure, id)) {
        return { args: { id }, kind: 'connection', procedure };
      }
    } else if (kind === 'connection') {
      if (topic === liveGlobalConnectionTopic(procedure)) {
        return { kind: 'global', procedure };
      }
      const args = readArgs(decodeURIComponent(value));
      if (isRecord(args) && topic === liveConnectionTopic(procedure, args)) {
        return { args, kind, procedure };
      }
    }
  } catch {
    // Invalid URI escaping or argument encoding.
  }
}
