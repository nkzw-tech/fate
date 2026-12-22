import type { ReferenceField } from '../data-view.ts';
import { FateRequestError } from '../protocol.ts';
import { isRecord } from '../record.ts';
import type { AnyRecord } from '../types.ts';
import { cursorMode } from './connection.ts';
import {
  cursorPlan,
  dynamicColumns,
  createProjection,
  referencePage,
  type ReferencePages,
  type ViewPlanNode,
} from './dataView.ts';
import type { SourceRegistry } from './executor.ts';
import { appendOwners, sourceForView } from './owner-lists.ts';
import { getScopedArgs, nestedArgs } from './queryArgs.ts';
import { referenceScope, readReferences, type ReferenceScope } from './reference-reads.ts';
import { aliasBudget } from './selection-limits.ts';
import { buildSourcePlan, type SourceInput, type SourceDefinition } from './source.ts';
import { isPromise } from './validation.ts';

export type ReferenceSelection = {
  dependencies?: Set<string>;
  field: ReferenceField;
  name: string;
  select: Set<string>;
};
type Target = { prepared?: AnyRecord; record: unknown; row?: AnyRecord; value: unknown };
// While finding the page, keep the resolved inputs for this reference and
// its dependencies. The visible pass can then request only additional fields.
export type CursorProjection<Context> = {
  children?: Map<string, CursorProjection<Context>>;
  prior?: CursorProjection<Context> | undefined;
  root?: ViewPlanNode<Context>;
  select: Set<string>;
  targets: Map<string, Target>;
  visible?: CursorProjection<Context>;
};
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
  parentProjection?: CursorProjection<Context>,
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
    mode: cursorMode(input.source.nestedCursorApplied),
    references: values,
  };
  let projections: Array<() => Promise<void>> | undefined;
  const read = async (
    path: string,
    selection: ReferenceSelection,
    previous?: CursorProjection<Context>,
  ) => {
    const { dependencies, field } = selection;
    const select = dependencies ? selection.select.union(dependencies) : selection.select;
    let cursor: Set<string> | undefined;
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
      // A cursor input must be read for every candidate. Keep the outermost
      // requirement when the same reference participates in multiple pages.
      const required = !previous && node[cursorPlan]?.references.get(path);
      const next: Array<AnyRecord> = [];
      let pending: Array<unknown> | undefined;
      for (const owner of owners) {
        const raw = owner[part];
        let value = raw;
        if (node.window && Array.isArray(raw) && raw.length) {
          if (required) {
            cursor ??= required;
          } else {
            const page = referencePage(raw, node, options, reads);
            value = isPromise(page) ? page.then((result) => result.nodes) : page.nodes;
          }
        }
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
    if (cursor?.size === select.size) {
      cursor = undefined;
    }
    const links = new Map<AnyRecord, Target | null>();
    values.set(path, links);
    const targets = new Map<string, Target>();
    // A reference inside another cursor may itself have two passes. Reuse
    // its visible inputs when the enclosing page projects it again.
    const prepared = previous
      ? (previous.prior?.visible ?? previous)
      : parentProjection?.prior?.children?.get(path);
    for (const owner of owners) {
      const id = referenceId(owner, selection);
      if (id === undefined) {
        links.set(owner, null);
        continue;
      }
      const prior = prepared?.targets.get(id);
      if (prepared && !isRecord(prior?.record)) {
        links.set(owner, prior ?? null);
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
    let projection: CursorProjection<Context> | undefined;
    if (cursor || prepared || parentProjection) {
      projection = { prior: prepared, select: cursor ?? select, targets };
      if (previous && parentProjection) {
        previous.visible = projection;
      } else if (parentProjection) {
        (parentProjection.children ??= new Map()).set(path, projection);
      }
    }
    const plan = buildSourcePlan(
      {
        [aliasBudget]: input[aliasBudget],
        args: getScopedArgs(input.selectionArgs, path),
        ctx,
        fieldFailure: fieldFailure && ((error, key) => fieldFailure(error, path + '.' + key)),
        maxPageSize: input.maxPageSize,
        [referenceScope]: scope,
        registry,
        select: cursor ?? select,
        selectionArgs,
        source,
      },
      projection,
    );
    const { root: query } = plan;
    const reuseRows =
      prepared?.root &&
      !query.resolvers.size &&
      !projection?.root?.relations.size &&
      !query.counts &&
      query.selectedFields.isSubsetOf(prepared.root.selectedFields);
    const rows = reuseRows
      ? [...targets.keys()].map((id) => prepared!.targets.get(id)!.row!)
      : await readReferences(
          scope,
          source,
          {
            args: plan.args,
            maxPageSize: input.maxPageSize,
            prepared: prepared?.select,
            projection: plan.root[dynamicColumns],
            select: cursor ?? select,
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
    const records = await plan.resolveMany(rows);

    if (cursor) {
      (projections ??= []).push(() => read(path, selection, projection));
    }
    // A memo may require more fields than the client selected on this reference.
    const project =
      !cursor && select.size !== selection.select.size
        ? createProjection(field.view, selection.select, true)
        : undefined;
    for (const record of records) {
      const target = targets.get(String(record.id))!;
      target.record = record;
      if (cursor) {
        continue;
      }
      target.value = project ? project(record) : record;
    }
  };
  for (const [path, selection] of root.references!) {
    reads.set(path, read(path, selection));
  }
  await Promise.all(reads.values());
  if (projections) {
    await Promise.all(projections.map((project) => project()));
  }
  return values;
}
