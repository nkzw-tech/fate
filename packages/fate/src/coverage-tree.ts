import { schemaField, typeCondition } from './alias.ts';
import { embeddedEntity, embeddedRelation, type EmbeddedSchema } from './embedded.ts';
import { argumentFieldKey } from './field-key.ts';
import type { FieldMask } from './mask.ts';
import type { SelectionPlan } from './selection.ts';

export type CoverageNode = {
  children: Array<CoverageNode> | undefined;
  condition: string | undefined;
  field: string;
  name: string;
  path: string;
  selected: boolean;
  storageKey: string;
};

type CoverageTree = {
  args: Array<[string, string]>;
  nodes: Array<CoverageNode> | undefined;
};

const trees = new WeakMap<ReadonlySet<string>, CoverageTree>();

function build(paths: Iterable<string>, args: SelectionPlan['args']) {
  const root: Array<CoverageNode> = [];
  const siblings = new Map<Array<CoverageNode>, Map<string, CoverageNode>>();
  for (const path of paths) {
    const parts = path.split('.');
    let level = root;
    let parent: CoverageNode | undefined;
    for (let i = 0; i < parts.length; i++) {
      const field = parts[i];
      if (!field) {
        return;
      }
      let node = level.at(-1);
      if (node?.field !== field) {
        let index = siblings.get(level);
        if (!index) {
          index = new Map();
          siblings.set(level, index);
        }
        node = index.get(field);
        if (!node) {
          const at = parent ? `${parent.path}.${field}` : field;
          const name = schemaField(field);
          node = {
            children: undefined,
            condition: typeCondition(field),
            field,
            name,
            path: at,
            selected: false,
            storageKey: argumentFieldKey(name, args.get(at)?.hash),
          };
          level.push(node);
          index.set(field, node);
        }
      }
      parent = node;
      if (i === parts.length - 1) {
        node.selected = true;
      } else {
        level = node.children ??= [];
      }
    }
  }
  return root;
}

/** Group selected paths into a tree so that shared prefixes are checked once. */
export function coverageTree(selection: Iterable<string>, { args, paths }: SelectionPlan) {
  if (selection !== paths) {
    return build(selection, args);
  }
  let tree = trees.get(paths);
  if (
    !tree ||
    tree.args.length !== args.size ||
    tree.args.some(([path, hash]) => args.get(path)?.hash !== hash)
  ) {
    tree = {
      args: [...args].map(([path, { hash }]) => [path, hash]),
      nodes: build(paths, args),
    };
    trees.set(paths, tree);
  }
  return tree.nodes;
}

export const childMask = (mask: FieldMask | undefined, key: string) =>
  mask?.all ? mask : mask?.children.get(key);

export const isMaskCovered = (mask: FieldMask | undefined) =>
  !!mask && (mask.all || mask.children.size === 0);

/** Whether every selected path at or below `node` is in `mask`, the node's own mask. */
export function coversSubtree(mask: FieldMask | undefined, node: CoverageNode): boolean {
  if (!mask) {
    return false;
  }
  if (mask.all) {
    return true;
  }
  if (node.selected && mask.children.size) {
    return false;
  }
  if (node.children) {
    for (const child of node.children) {
      if (!coversSubtree(mask.children.get(child.storageKey), child)) {
        return false;
      }
    }
  }
  return true;
}

export type EmbeddedLink = { inner?: Array<EmbeddedLink>; node: CoverageNode };

// Check the embedded fields that stay on their owner and return the ones that
// lead to other entities, or nothing when an owned field is not covered.
export function embeddedLinks(
  schema: EmbeddedSchema,
  owner: string,
  nodes: ReadonlyArray<CoverageNode>,
  mask: FieldMask | undefined,
): Array<EmbeddedLink> | undefined {
  const links: Array<EmbeddedLink> = [];
  for (const node of nodes) {
    const descriptor = embeddedRelation(schema, owner, node.field);
    if (embeddedEntity(descriptor)) {
      links.push({ node });
      continue;
    }
    const own = childMask(mask, node.storageKey);
    if (descriptor && 'embedded' in descriptor && node.children) {
      if (node.selected && !isMaskCovered(own)) {
        return;
      }
      const inner = embeddedLinks(schema, descriptor.embedded, node.children, own);
      if (!inner) {
        return;
      }
      if (inner.length) {
        links.push({ inner, node });
      }
    } else if (!coversSubtree(own, node)) {
      return;
    }
  }
  return links;
}
