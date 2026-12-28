import { schemaField, typeCondition } from './alias.ts';
import { isFieldFailure } from './field-errors.ts';
import { isRecord, setRecordValue } from './record.ts';
import type { AnyRecord, RelationDescriptor, TypeConfig } from './types.ts';

export const relationType = (field?: RelationDescriptor) =>
  !field || field === 'scalar'
    ? undefined
    : 'type' in field
      ? field.type
      : 'listOf' in field
        ? field.listOf
        : field.embedded;

// A selection shared by a union has no type condition. It can still follow a
// relationship when all branches lead to the same type.
export function outputRelation(
  types: ReadonlyMap<string, TypeConfig>,
  type: string,
  field: string,
) {
  const config = types.get(type);
  const direct = config?.fields?.[field];
  const variants = config?.possibleTypes;
  if (direct || !variants?.length) {
    return direct;
  }
  const first = types.get(variants[0])?.fields?.[field];
  const child = relationType(first);
  return child && variants.every((name) => relationType(types.get(name)?.fields?.[field]) === child)
    ? first
    : undefined;
}

export type EmbeddedSchema = {
  aliases?: Readonly<Record<string, Readonly<Record<string, string>>>> | undefined;
  entities: ReadonlyMap<string, TypeConfig>;
  mutationType(key: string): string | undefined;
  types: ReadonlyMap<string, TypeConfig>;
};

export function embeddedOwner(schema: EmbeddedSchema, type: string, value: AnyRecord) {
  const name = value.__typename;
  return typeof name === 'string' && schema.types.get(type)?.possibleTypes?.includes(name)
    ? name
    : type;
}

// Explicit page aliases are snapshots. Ordinary objects without identity can
// contain references, but are never themselves given an identity.
export function embeddedRelation(schema: EmbeddedSchema, type: string, key: string) {
  const owner = typeCondition(key) ?? type;
  const field = schemaField(key);
  if (schema.aliases?.[owner]?.[field]) {
    return;
  }
  const relation = outputRelation(schema.types, owner, field);
  if (!relation || relation === 'scalar') {
    return;
  }
  // A hand-wired client may intentionally omit some server types.
  const entity = embeddedEntity(relation);
  return entity && !schema.entities.has(entity) ? undefined : relation;
}

export function embeddedEntity(relation: RelationDescriptor | undefined) {
  if (!relation || relation === 'scalar') {
    return;
  }
  if ('type' in relation) {
    return relation.type;
  }
  if ('listOf' in relation && relation.array) {
    return relation.listOf;
  }
}

// Visit only declared relationships. The store supplies storage keys, while
// mutation results still contain selection aliases and need the full path.
export function mapEmbeddedEntities(
  schema: EmbeddedSchema,
  type: string,
  value: unknown,
  visit: (type: string, value: unknown, path: string) => unknown,
  prefix?: string,
): unknown {
  if (Array.isArray(value)) {
    let copy: Array<unknown> | undefined;
    for (let i = 0; i < value.length; i++) {
      const next = mapEmbeddedEntities(schema, type, value[i], visit, prefix);
      if (next !== value[i]) {
        (copy ??= value.slice())[i] = next;
      }
    }
    return copy ?? value;
  }
  if (!isRecord(value) || isFieldFailure(value)) {
    return value;
  }
  const owner = embeddedOwner(schema, type, value);
  let copy: AnyRecord | undefined;
  for (const key of Object.keys(value)) {
    const child = value[key];
    if (!child || typeof child !== 'object' || isFieldFailure(child)) {
      continue;
    }
    const relation = embeddedRelation(
      schema,
      owner,
      prefix === undefined ? key.split('(', 1)[0] : key,
    );
    if (!relation) {
      continue;
    }
    const path = prefix === undefined ? undefined : prefix ? prefix + '.' + key : key;
    const entity = embeddedEntity(relation);
    const next = entity
      ? visit(entity, child, path ?? '')
      : 'embedded' in relation
        ? mapEmbeddedEntities(schema, relation.embedded, child, visit, path)
        : child;
    if (next !== child) {
      setRecordValue((copy ??= { ...value }), key, next);
    }
  }
  return copy ?? value;
}

/**
 * Finds where paths below one embedded field enter another entity. Returns a
 * function that takes a path and the offset of its second segment, and gives
 * the offset of the separator after that link, or -1 when no field follows one.
 */
export function embeddedLinkScanner(schema: EmbeddedSchema, owner: string) {
  // Sibling paths are usually adjacent, so reuse what the previous one resolved.
  const ends: Array<number> = [];
  const owners: Array<string> = [owner];
  let previous = '';
  let decisive = -1;
  let linked = false;
  return (path: string, start: number): number => {
    let depth = 0;
    while (depth < ends.length && path.startsWith(previous.slice(0, ends[depth] + 1))) {
      start = ends[depth++] + 1;
    }
    previous = path;
    if (decisive !== -1 && depth > decisive) {
      return linked ? ends[decisive] : -1;
    }
    ends.length = depth;
    owners.length = depth + 1;
    decisive = -1;
    for (let end = path.indexOf('.', start); end !== -1; end = path.indexOf('.', start)) {
      const descriptor = embeddedRelation(schema, owners[depth], path.slice(start, end));
      ends.push(end);
      if (!descriptor || !('embedded' in descriptor)) {
        decisive = depth;
        linked = !!embeddedEntity(descriptor);
        return linked ? end : -1;
      }
      owners[++depth] = descriptor.embedded;
      start = end + 1;
    }
    return -1;
  };
}
