import { schemaField, typeCondition } from './alias.ts';
import { isFieldFailure } from './field-errors.ts';
import { getNodeRefId, isNodeRef } from './node-ref.ts';
import { isRecord, setRecordValue } from './record.ts';
import { parseEntityId } from './ref.ts';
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
  /** Entity members of each union or interface whose other members have no identity. */
  members?: ReadonlyMap<string, ReadonlyArray<string>> | undefined;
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

// The read path follows a declared link into the target record. Two union
// members can share a storage key while only one returns a link.
export function embeddedLinkPath(
  schema: EmbeddedSchema,
  owner: string,
  path: string,
  start: number,
) {
  for (let end = path.indexOf('.', start); end !== -1; end = path.indexOf('.', start)) {
    if (schema.types.get(owner)?.possibleTypes?.length) {
      break;
    }
    const field = embeddedRelation(schema, owner, path.slice(start, end));
    if (!field || !('embedded' in field)) {
      return embeddedEntity(field) ? path.slice(0, end) : undefined;
    }
    owner = field.embedded;
    start = end + 1;
  }
}

export function mixedEntity(schema: EmbeddedSchema, type: string, value: unknown) {
  const members = schema.members?.get(type);
  if (!members || !value || typeof value !== 'object') {
    return;
  }
  const name = isNodeRef(value)
    ? parseEntityId(getNodeRefId(value)).type
    : (value as AnyRecord).__typename;
  return typeof name === 'string' && members.includes(name) && schema.entities.has(name)
    ? name
    : undefined;
}

export const hasMixedEntities = (schema: EmbeddedSchema, type: string) =>
  schema.members?.get(type)?.some((name) => schema.entities.has(name)) ?? false;

// Visit only declared relationships. The store supplies storage keys, while
// mutation results still contain selection aliases and need the full path.
export function mapEmbeddedEntities(
  schema: EmbeddedSchema,
  type: string,
  value: unknown,
  visit: (type: string, value: unknown, path: string) => unknown,
  prefix?: string,
  members?: (value: Array<unknown>) => Array<unknown>,
): unknown {
  if (Array.isArray(value)) {
    const items = members && hasMixedEntities(schema, type) ? members(value) : value;
    let copy: Array<unknown> | undefined;
    for (let i = 0; i < items.length; i++) {
      const next = mapEmbeddedEntities(schema, type, items[i], visit, prefix, members);
      if (next !== items[i]) {
        (copy ??= items.slice())[i] = next;
      }
    }
    return copy ?? items;
  }
  if (!isRecord(value) || isFieldFailure(value)) {
    return value;
  }
  const member = mixedEntity(schema, type, value);
  if (member) {
    return visit(member, value, prefix ?? '');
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
        ? mapEmbeddedEntities(schema, relation.embedded, child, visit, path, members)
        : child;
    if (next !== child) {
      setRecordValue((copy ??= { ...value }), key, next);
    }
  }
  return copy ?? value;
}
