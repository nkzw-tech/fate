import { isRecord } from '../record.ts';
import type { ViewPlan, ViewPlanNode } from './dataView.ts';
import type { SourcePlanNode } from './source.ts';
import { stableStringify } from './stableStringify.ts';

type AnyRecord = Record<string, unknown>;

const toPrismaOrderBy = (orderBy: Array<{ direction: 'asc' | 'desc'; field: string }>) =>
  orderBy.map((entry) => ({ [entry.field]: entry.direction }));

// Only columns can be combined. Prisma options may contain opaque values, so
// two independent filters are not interchangeable even when they look alike.
const matchesOptions = (a: AnyRecord, b: AnyRecord, implicitOrder = false) =>
  Object.keys(a).every(
    (key) => key === 'select' || (implicitOrder && key === 'orderBy') || Object.is(a[key], b[key]),
  );

const conflict = (path: string) => new Error(`fate: Conflicting Prisma selections for '${path}'.`);

const mergeSelect = <Context>(
  target: AnyRecord,
  addition: AnyRecord,
  path: string,
  node?: SourcePlanNode<Context>,
) => {
  for (const [key, value] of Object.entries(addition)) {
    if (!value) {
      continue;
    }
    const previous = Object.hasOwn(target, key) ? target[key] : undefined;
    if (previous === value) {
      continue;
    }
    const field = path + '.' + key;
    if (!previous) {
      if (isRecord(value) && isRecord(value.select)) {
        // Later resolvers may extend this projection. Never mutate a declaration.
        const select = {};
        mergeSelect(select, value.select, field);
        target[key] = { ...value, select };
      } else {
        target[key] = value;
      }
      continue;
    }
    // The adapter adds an ID tie-breaker even to unordered lists. A resolver
    // asking only for columns can use that order, but cannot replace it.
    const child = node?.relations.get(key);
    const relation = child && sourceNode(child);
    const implicitOrder =
      !!relation &&
      !relation.window &&
      !relation.source.orderBy?.length &&
      !node?.source.relations?.[key]?.orderBy?.length;
    if (
      !isRecord(previous) ||
      !isRecord(value) ||
      !matchesOptions(previous, value, implicitOrder) ||
      !matchesOptions(value, previous) ||
      isRecord(previous.select) !== isRecord(value.select)
    ) {
      throw conflict(field);
    }
    if (isRecord(previous.select) && isRecord(value.select)) {
      mergeSelect(previous.select, value.select, field, relation);
    }
  }
};

type CountGroup = {
  requests: Array<{ field: string; needName: string }>;
  where?: unknown;
};
export type CountGroups = Map<string, Map<string, CountGroup>>;

// Build once for both projection and grouped hydration. A single filter fits
// in Prisma's _count. Multiple filters need separate grouped reads.
const groupCounts = <Context>(node: ViewPlanNode<Context>): CountGroups => {
  const counts: CountGroups = new Map();
  for (const [field, computed] of node.computeds) {
    for (const [needName, selection] of Object.entries(computed.select ?? {})) {
      if (selection.kind !== 'count') {
        continue;
      }
      const { relation, where } = selection;
      let groups = counts.get(relation);
      if (!groups) {
        groups = new Map();
        counts.set(relation, groups);
      }
      const signature = stableStringify(where ?? null);
      let group = groups.get(signature);
      if (!group) {
        group = { requests: [], where };
        groups.set(signature, group);
      }
      group.requests.push({ field, needName });
    }
  }
  return counts;
};

const assignDependencyPath = (select: AnyRecord, path: string) => {
  const segments = path.split('.');
  let current = select;
  const last = segments.pop()!;
  for (const segment of segments) {
    const relation = (current[segment] ??= { select: {} });
    if (!isRecord(relation) || !isRecord(relation.select)) {
      throw conflict(path);
    }
    current = relation.select;
  }
  if (isRecord(current[last])) {
    throw conflict(path);
  }
  current[last] = true;
};

const sourceNode = <Context>(node: ViewPlanNode<Context>) =>
  'source' in node ? (node as SourcePlanNode<Context>) : undefined;

const applyComputedSelections = <Context>(node: ViewPlanNode<Context>, select: AnyRecord) => {
  if (!node.counts) {
    return;
  }
  const counts = (node.counts.groups ??= groupCounts(node));
  for (const [name, groups] of counts) {
    if (groups.size > 1) {
      const relation = sourceNode(node)?.source.relations?.[name];
      if (relation?.kind === 'many') {
        select[relation.localKey] = true;
      }
      continue;
    }
    const count = (select._count ??= { select: {} });
    if (!isRecord(count) || !isRecord(count.select)) {
      throw conflict('_count');
    }
    const { where } = groups.values().next().value!;
    if (where && count.select[name] === true) {
      throw conflict('_count.' + name);
    }
    count.select[name] = where ? { where } : true;
  }
};

const buildNodeSelect = <Context>(node: ViewPlanNode<Context>) => {
  const select: AnyRecord = {};

  for (const field of node.selectedFields) {
    if (field === 'cursor') {
      continue;
    }
    if (field.includes('.')) {
      assignDependencyPath(select, field);
    } else if (isRecord(select[field])) {
      throw conflict(field);
    } else {
      select[field] = true;
    }
  }

  for (const [field, relation] of node.relations) {
    const relationSelect = buildNodeSelect(relation);
    const { window } = relation;
    const kind = sourceNode(node)?.source.relations?.[field]?.kind;
    const orderBy =
      kind === 'many' || kind === 'manyToMany'
        ? toPrismaOrderBy(sourceNode(relation)?.orderBy ?? [])
        : [];
    select[field] = {
      ...(window && { take: window.direction === 'backward' ? -window.take : window.take }),
      ...(window?.cursor !== undefined && { cursor: { id: window.cursor }, skip: 1 }),
      ...(orderBy.length ? { orderBy } : null),
      select: relationSelect,
    };
  }

  applyComputedSelections(node, select);
  for (const resolver of node.resolvers.values()) {
    if (isRecord(resolver.select)) {
      mergeSelect(select, resolver.select, node.path ?? node.view.typeName, sourceNode(node));
    }
  }
  return select;
};

/** Converts a source plan into a Prisma selection for the fields and relations it needs. */
export function toPrismaSelect<Item extends AnyRecord, Context = unknown>(
  plan: ViewPlan<Item, Context>,
): AnyRecord {
  return buildNodeSelect(plan.root);
}
