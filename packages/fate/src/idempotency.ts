import { decodeHydrationValue, encodeHydrationValue } from './hydration.ts';
import {
  defaultMutationMaxAge,
  expiredMutation,
  mutationClockSkew,
  readMutationLifetime,
  validateMutationMaxAge,
} from './mutation-identity.ts';
import { FateRequestError } from './protocol.ts';
import type {
  MutationIdempotency,
  MutationIdempotencyOptions,
} from './server/idempotency-types.ts';
import { sortObjectKeys } from './sortObjectKeys.ts';

export type {
  MutationIdempotency,
  MutationIdempotencyOptions,
} from './server/idempotency-types.ts';

/** Identifies a saved mutation receipt within its storage scope. */
export type MutationReceiptKey = Readonly<{ id: string; key: string }>;

/** Stores a mutation fingerprint and serialized result so a retry can reuse the original response. */
export type MutationReceipt = Readonly<{
  expiresAt?: number;
  fingerprint: string;
  result: ReturnType<typeof encodeHydrationValue>;
}>;

/**
 * All methods and the resolver run in ONE application database transaction.
 * The adapter must serialize concurrent calls for the same scope and ID,
 * including calls from different processes. Bounded receipts may be deleted after
 * expiresAt plus a clock-skew margin. Legacy receipts must remain while legacy
 * identities are accepted.
 */
export interface IdempotencyStore<Context, TransactionContext extends Context = Context> {
  /** Runs receipt handling and the mutation in the same transaction. */
  transaction<T>(
    context: Context,
    scope: string,
    id: string,
    run: (transaction: {
      context: TransactionContext;
      read(): Promise<MutationReceipt | undefined>;
      write(receipt: MutationReceipt): Promise<void>;
    }) => Promise<T>,
  ): Promise<T>;
}

const encoder = new TextEncoder();

function createFingerprinter(receiptKeys?: ReadonlyArray<MutationReceiptKey>) {
  const signers = new Map<string, (data: Uint8Array<ArrayBuffer>) => Promise<ArrayBuffer>>();
  if (receiptKeys !== undefined) {
    if (!Array.isArray(receiptKeys) || !receiptKeys.length) {
      throw new Error('fate: Provide at least one key in receiptKeys or omit the option.');
    }
    for (const { id, key } of receiptKeys) {
      const version = `h1:${id}`;
      if (typeof id !== 'string' || !/^[\w.-]+$/.test(id) || signers.has(version)) {
        throw new Error(
          'fate: Each receiptKeys entry needs a unique ID using letters, digits, dots, dashes or underscores.',
        );
      }
      const bytes = typeof key === 'string' ? encoder.encode(key) : undefined;
      if (!bytes || bytes.length < 32 || !key.trim()) {
        throw new Error('fate: Each secret in receiptKeys must contain at least 32 bytes.');
      }
      let imported: Promise<CryptoKey> | undefined;
      signers.set(version, async (data) => {
        imported ??= crypto.subtle.importKey(
          'raw',
          bytes,
          { hash: 'SHA-256', name: 'HMAC' },
          false,
          ['sign'],
        );
        return crypto.subtle.sign('HMAC', await imported, data);
      });
    }
  }
  // The first configured key writes new receipts. Keep reading unkeyed receipts after adoption.
  signers.set('s1', (data) => crypto.subtle.digest('SHA-256', data));
  const current = signers.keys().next().value!;
  return {
    current,
    async fingerprint(data: Uint8Array<ArrayBuffer>, version = current) {
      const sign = signers.get(version);
      if (!sign) {
        // This is a deployment error. A client must not treat the write as refused.
        throw new FateRequestError(
          'INTERNAL_ERROR',
          'The mutation receipt format or key is unavailable.',
        );
      }
      const digest = new Uint8Array(await sign(data));
      return `${version}:${btoa(String.fromCharCode(...digest))}`;
    },
  };
}

/** Enforces durable deduplication using the application's own transaction adapter. */
export function createMutationIdempotency<
  Context,
  TransactionContext extends Context = Context,
>(options: {
  allowLegacyIdentities?: boolean | undefined;
  maxAge?: number | undefined;
  /** The first key signs new receipts. Retain previous keys until their receipts expire. */
  receiptKeys?: ReadonlyArray<MutationReceiptKey> | undefined;
  scope(context: Context): string | Promise<string>;
  store: IdempotencyStore<Context, TransactionContext>;
}): MutationIdempotency<Context> {
  const maxAge = options.maxAge ?? defaultMutationMaxAge;
  validateMutationMaxAge(maxAge);
  const signer = createFingerprinter(options.receiptKeys);
  return {
    async execute<Result>({
      ctx,
      identity,
      input,
      name,
      resolve,
      select,
      selectionArgs,
    }: MutationIdempotencyOptions<Context, Result>): Promise<Result> {
      const scope = await options.scope(ctx);
      if (!scope || scope !== identity.scope) {
        throw new FateRequestError(
          'UNAUTHORIZED',
          'Mutation identity does not match the authenticated persistence scope.',
        );
      }
      if (
        !identity.id ||
        identity.id.length > 256 ||
        (identity.replayOnly !== undefined && identity.replayOnly !== true)
      ) {
        throw new FateRequestError('BAD_REQUEST', 'Invalid mutation identity.');
      }
      const lifetime = readMutationLifetime(identity.id);
      if (!lifetime && options.allowLegacyIdentities === false) {
        throw expiredMutation();
      }
      const validateLifetime = () => {
        if (!lifetime) {
          return;
        }
        if (lifetime.expiresAt <= Date.now()) {
          throw expiredMutation();
        }
        if (
          lifetime.createdAt > Date.now() + mutationClockSkew ||
          lifetime.expiresAt - lifetime.createdAt > maxAge
        ) {
          throw new FateRequestError(
            'BAD_REQUEST',
            'Mutation lifetime exceeds the server policy or the client clock is ahead.',
          );
        }
      };
      validateLifetime();
      const request = encodeHydrationValue(
        sortObjectKeys({
          input,
          name,
          select: [...select].sort(),
          ...(selectionArgs && { selectionArgs }),
        }),
      );
      // Do the cryptographic work before taking the database lock on the normal path.
      const data = encoder.encode(JSON.stringify([scope, identity.id, request]));
      const fingerprint = await signer.fingerprint(data);
      return options.store.transaction(ctx, scope, identity.id, async (transaction) => {
        validateLifetime();
        const receipt = await transaction.read();
        validateLifetime();
        if (receipt) {
          const saved = receipt.fingerprint;
          const version = saved.slice(0, saved.lastIndexOf(':'));
          let expected = fingerprint;
          if (saved.startsWith('[')) {
            // Older servers stored the canonical request itself.
            expected = JSON.stringify(request);
          } else if (version !== signer.current) {
            expected = await signer.fingerprint(data, version);
            validateLifetime();
          }
          if (saved !== expected) {
            throw new FateRequestError(
              'BAD_REQUEST',
              'Mutation identity was reused with different input.',
            );
          }
          return decodeHydrationValue(receipt.result) as Result;
        }
        if (identity.replayOnly) {
          throw new FateRequestError('NOT_FOUND', 'Mutation receipt was not found.', {
            issues: { fateReceiptMissing: true },
          });
        }
        const result = await resolve(transaction.context);
        const encoded = encodeHydrationValue(result);
        await transaction.write({
          ...(lifetime && { expiresAt: lifetime.expiresAt }),
          fingerprint,
          result: encoded,
        });
        return result;
      });
    },
  };
}
