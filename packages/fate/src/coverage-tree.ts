import { schemaField, typeCondition } from './alias.ts';
import { embeddedEntity, embeddedRelation, type EmbeddedSchema } from './embedded.ts';
import { argumentFieldKey } from './field-key.ts';
import type { FieldMask } from './mask.ts';
import type { SelectionPlan } from './selection.ts';

export type CoverageField = {
  children?: { fields: Array<CoverageField>; readonly pending?: boolean };
  condition: string | undefined;
  field: string;
  key: string;
  name: string;
  order: number;
  path: string;
};

type CoverageTree = {
  args: Map<string, { connection: boolean; hash: string }>;
  fields: Array<CoverageField>;
};

// Group just one level at a time. A null relation or a complete inline
// mask can cover hundreds of paths without ever needing their child nodes.
class Level {
  private nodes?: Array<CoverageField>;
  private orders: Array<number> | undefined;

  constructor(
    private readonly args: CoverageTree['args'],
    private readonly start: number,
    private readonly first: number,
    private paths: Array<string> = [],
  ) {}

  add(path: string, order: number) {
    // Composed selections can interleave paths from different branches.
    const index = this.paths.length;
    if (order !== this.first + index) {
      (this.orders ??= [])[index] = order;
    }
    this.paths.push(path);
  }

  get pending() {
    return !this.nodes;
  }

  get fields(): Array<CoverageField> {
    if (this.nodes) {
      return this.nodes;
    }
    const fields: Array<CoverageField> = [];
    const byField = new Map<string, CoverageField & { children?: Level }>();
    for (let i = 0; i < this.paths.length; i++) {
      const path = this.paths[i];
      const order = this.orders?.[i] ?? this.first + i;
      const end = path.indexOf('.', this.start);
      const field = path.slice(this.start, end < 0 ? undefined : end);
      let node = byField.get(field);
      if (!node) {
        const prefix = end < 0 ? path : path.slice(0, end);
        const name = schemaField(field);
        node = {
          condition: typeCondition(field),
          field,
          key: argumentFieldKey(name, this.args.get(prefix)?.hash),
          name,
          order: -1,
          path: prefix,
        };
        byField.set(field, node);
        fields.push(node);
      }
      if (end < 0) {
        if (node.order < 0) {
          node.order = order;
        }
      } else {
        (node.children ??= new Level(this.args, end + 1, order)).add(path, order);
      }
    }
    this.paths.length = 0;
    this.orders = undefined;
    return (this.nodes = fields);
  }
}

const trees = new WeakMap<ReadonlySet<string>, CoverageTree>();

// Paths are shared between plans, but callers can override arguments. Only
// storage keys and the presence of masked connections affect the tree.
export function coverageTree(selection: Iterable<string>, { args, paths }: SelectionPlan) {
  const cached = selection === paths && trees.get(paths);
  if (cached && cached.args.size === args.size) {
    let i = 0;
    const entries = cached.args.entries();
    for (const [path, value] of args) {
      const [key, { connection, hash }] = entries.next().value!;
      if (key !== path || value.hash !== hash || !!value.ignoreKeys !== connection) {
        break;
      }
      i++;
    }
    if (i === args.size) {
      return cached.fields;
    }
  }

  const keys: CoverageTree['args'] = new Map();
  const selected = [...selection];
  for (const [path, value] of args) {
    keys.set(path, { connection: !!value.ignoreKeys, hash: value.hash });
    // Masked node views can leave only the connection arguments in this plan.
    if (path && value.ignoreKeys) {
      selected.push(path);
    }
  }
  const fields = new Level(keys, 0, 0, selected).fields;
  if (selection === paths) {
    trees.set(paths, { args: keys, fields });
  }
  return fields;
}

export const childMask = (mask: FieldMask | undefined, key: string) =>
  mask?.all ? mask : mask?.children.get(key);

export const coversField = (mask: FieldMask | undefined) =>
  !!mask && (mask.all || mask.children.size === 0);

export type EmbeddedField = {
  children?: Array<EmbeddedField> | undefined;
  entity?: boolean;
  field: CoverageField;
  inline?: boolean;
  mask?: FieldMask | undefined;
  target?: string | undefined;
};

// Fields stored inline need only their owner's mask. Retain the paths that
// cross an entity or union boundary for a single walk through the actual rows.
export function embeddedFields(
  schema: EmbeddedSchema,
  owner: string | undefined,
  fields: ReadonlyArray<CoverageField>,
  mask: FieldMask | undefined,
  polymorphic: boolean,
  checkMask: (field: CoverageField, mask: FieldMask | undefined) => void,
  miss: (field: CoverageField) => void,
): Array<EmbeddedField> | undefined {
  let result: Array<EmbeddedField> | undefined;
  for (const field of fields) {
    const relation = owner ? embeddedRelation(schema, owner, field.field) : undefined;
    if (embeddedEntity(relation)) {
      (result ??= []).push({ entity: true, field });
      continue;
    }
    const own = childMask(mask, field.key);
    const target = relation && 'embedded' in relation ? relation.embedded : undefined;
    const union = target && schema.types.get(target)?.possibleTypes?.length;
    const inline = polymorphic || !!union;
    if (!inline && !target) {
      checkMask(field, own);
      continue;
    }
    const children =
      field.children &&
      embeddedFields(schema, target, field.children.fields, own, inline, checkMask, miss);
    if (inline || children) {
      (result ??= []).push({
        children,
        field,
        inline,
        mask: own,
        target: union ? target : undefined,
      });
    }
    if (!inline && field.order >= 0 && !coversField(own)) {
      miss(field);
    }
  }
  return result;
}
