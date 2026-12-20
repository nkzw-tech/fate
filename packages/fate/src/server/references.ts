import type { ReferenceField } from '../data-view.ts';
import { FateRequestError } from '../protocol.ts';
import { isRecord } from '../record.ts';
import type { AnyRecord } from '../types.ts';
import {
  dynamicColumns,
  filterToViewFields,
  referencePage,
  type ReferencePages,
  type ViewPlanNode,
} from './dataView.ts';
import type { SourceRegistry } from './executor.ts';
import { appendOwners, sourceForView } from './owner-lists.ts';
import { getScopedArgs, nestedArgs } from './queryArgs.ts';
import { referenceScope, readReferences, type ReferenceScope } from './reference-reads.ts';
import { aliasBudget } from './selection-limits.ts';
import { createSourcePlan, type SourceInput, type SourceDefinition } from './source.ts';
import { isPromise } from './validation.ts';

export type ReferenceSelection = {
  dependencies?: Set<string>;
  field: ReferenceField;
  name: string;
  select: Set<string>;
};
type Target = { record: unknown; value: unknown };
export type ReferenceValues = Map<string, Map<AnyRecord, Target | null>> & {
  cursorFields?: Map<string, Map<AnyRecord, AnyRecord>>;
  pages?: ReferencePages;
};

function referenceId(item: AnyRecord, { field, name }: ReferenceSelection) {
  const value = item[field.from ?? name];
  if (value == null) {
    return;
  }
  const id = !field.from && isRecord(value) ? value.id : value;
  if (typeof id !== 'string' && typeof id !== 'number') {
    throw new Error(`fate: Invalid ID for reference '${name}'.`);
  }
  return String(id);
}

export async function resolveReferences<Context>(
  ctx: Context,
  input: SourceInput & { source: SourceDefinition },
  registry: SourceRegistry<Context>,
  root: ViewPlanNode<Context>,
  items: Array<AnyRecord>,
): Promise<ReferenceValues> {
  const parent = input[referenceScope];
  const scope: ReferenceScope =
    parent && Object.is(parent.ctx, ctx) && parent.registry === registry
      ? parent
      : { ctx, registry };
  const values: ReferenceValues = new Map();
  const reads = new Map<string, Promise<void>>();
  const options = {
    context: ctx,
    fieldFailure: input.fieldFailure,
    nestedCursorApplied: input.source.nestedCursorApplied,
    references: values,
  };
  const read = async (path: string, selection: ReferenceSelection) => {
    const { dependencies, field } = selection;
    const select = dependencies ? selection.select.union(dependencies) : selection.select;
    const source = sourceForView(registry, field.view);
    const executor = registry.get(source);
    if (!executor?.byIds) {
      throw new Error(
        `fate: Reference '${path}' requires a byIds handler for '${field.view.typeName}'.`,
      );
    }
    let owners = items;
    let node = root;
    for (const part of path.split('.').slice(0, -1)) {
      node = node.relations.get(part)!;
      const next: Array<AnyRecord> = [];
      let pending: Array<unknown> | undefined;
      for (const owner of owners) {
        const raw = owner[part];
        const value =
          node.window && Array.isArray(raw) ? referencePage(raw, node, options, path, reads) : raw;
        // Start computed cursor reads for all owners before awaiting the first.
        if (pending || isPromise(value)) {
          (pending ??= []).push(value);
        } else {
          appendOwners(next, value);
        }
      }
      if (pending) {
        for (const value of await Promise.all(pending)) {
          appendOwners(next, value);
        }
      }
      owners = next;
    }
    const links = new Map<AnyRecord, Target | null>();
    values.set(path, links);
    const targets = new Map<string, Target>();
    for (const owner of owners) {
      const id = referenceId(owner, selection);
      if (id === undefined) {
        links.set(owner, null);
        continue;
      }
      let target = targets.get(id);
      if (!target) {
        target = { record: null, value: null };
        targets.set(id, target);
      }
      links.set(owner, target);
    }
    if (!targets.size) {
      return;
    }
    const { fieldFailure } = input;
    const selectionArgs = nestedArgs(input.selectionArgs, path);
    const plan = createSourcePlan({
      [aliasBudget]: input[aliasBudget],
      args: getScopedArgs(input.selectionArgs, path),
      ctx,
      fieldFailure: fieldFailure && ((error, key) => fieldFailure(error, path + '.' + key)),
      maxPageSize: input.maxPageSize,
      [referenceScope]: scope,
      registry,
      select,
      selectionArgs,
      source,
    });
    const rows = await readReferences(
      scope,
      source,
      {
        args: plan.args,
        maxPageSize: input.maxPageSize,
        projection: plan.root[dynamicColumns],
        select,
        selectionArgs,
      },
      [...targets.keys()],
      (ids) => executor.byIds!({ ctx, ids, plan }),
      (error, ids) => {
        if (!fieldFailure || error instanceof FateRequestError) {
          throw error;
        }
        const failure = fieldFailure(error, path);
        for (const id of ids) {
          const target = targets.get(id)!;
          target.record = target.value = failure;
        }
      },
    );
    // A memo may require more fields than the client selected on this reference.
    const mask = select.size !== selection.select.size;
    for (const record of await plan.resolveMany(rows)) {
      const target = targets.get(String(record.id))!;
      target.record = record;
      target.value = mask
        ? filterToViewFields(record, field.view, selection.select, null, true)
        : record;
    }
  };
  for (const [path, selection] of root.references!) {
    reads.set(path, read(path, selection));
  }
  await Promise.all(reads.values());
  return values;
}
