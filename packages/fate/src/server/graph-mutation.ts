import { isFieldError, publicFieldError } from '../field-errors.ts';
import { assertProtocolResponse } from '../httpTransport.ts';
import { FateRequestError, type FateOperation, type FateOperationResult } from '../protocol.ts';
import { graphHeaders, graphSelection, projectGraphRow } from './graph-read.ts';
import { getBinding, type BoundSource } from './graph.ts';

// A mutation is a single operation owned by the other server. A resolver
// returning its data alone would lose a committed result's field failures.
export async function writeGraph(
  source: BoundSource,
  operation: FateOperation,
  ctx: unknown,
  hops: number,
  maxPageSize: number | undefined,
  report: (error: unknown, operation: FateOperation) => void,
): Promise<FateOperationResult> {
  const { id, mutation, select } = operation;
  let plan: ReturnType<typeof graphSelection> | FateRequestError;
  try {
    plan = graphSelection(source.view, select, operation.selectionArgs);
  } catch (error) {
    if (!mutation || !(error instanceof FateRequestError) || error.code !== 'BAD_REQUEST') {
      throw error;
    }
    // A deploy can remove a selection after the owner committed. Ask only for
    // its receipt, using the original arguments. Never forward a new write.
    plan = error;
    operation = { ...operation, mutation: { ...mutation, replayOnly: true } };
  }
  const headers = graphHeaders(hops);
  const request = new Request('https://fate.invalid/fate', {
    body: JSON.stringify({
      operations: [
        {
          // The owner fingerprints the original arguments before applying page defaults.
          ...operation,
          maxPageSize,
          select: !select.includes('id') ? [...select, 'id'] : select,
        },
      ],
      version: 4,
    }),
    headers: { ...headers, 'content-type': 'application/json' },
    method: 'POST',
    signal: AbortSignal.timeout(30_000),
  });
  const response = await getBinding(source)!.fetch(request, ctx);
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401) {
      throw new FateRequestError('UNAUTHORIZED', 'Graph sign-in required.');
    }
    if (response.status === 400 || response.status === 413) {
      throw new FateRequestError('BAD_REQUEST', 'Graph mutation rejected.');
    }
    throw new FateRequestError('INTERNAL_ERROR', 'Graph mutation unavailable.');
  }
  const { results } = assertProtocolResponse(await response.json());
  const [result] = results;
  if (results.length !== 1 || result.id !== id || typeof result.ok !== 'boolean') {
    throw new Error('fate: Invalid graph mutation result.');
  }
  if (!result.ok && !result.committed) {
    const { code, issues, message } = result.error;
    if (plan instanceof FateRequestError && !mutation?.replayOnly && code === 'NOT_FOUND') {
      throw plan;
    }
    throw new FateRequestError(code, message, { issues });
  }
  try {
    if (plan instanceof FateRequestError) {
      throw plan;
    }
    const data =
      result.data == null
        ? result.data
        : projectGraphRow(result.data, plan.tree, source.view, true);
    if (result.ok) {
      return { data, id, ok: true };
    }
    if (result.fieldErrors && !result.fieldErrors.every(isFieldError)) {
      throw new Error('fate: Invalid graph field errors.');
    }
    return {
      committed: true,
      data,
      error: { code: 'INTERNAL_ERROR', message: result.error.message },
      fieldErrors: result.fieldErrors?.map(publicFieldError),
      id,
      ok: false,
    };
  } catch (error) {
    report(error, operation);
    return {
      committed: true,
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error.' },
      id,
      ok: false,
    };
  }
}
