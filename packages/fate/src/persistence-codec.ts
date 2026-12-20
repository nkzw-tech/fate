import { pathHasTypeCondition } from './alias.ts';
import type { BoundaryMode } from './error-boundary.ts';
import { decodeHydrationValue, encodeHydrationValue } from './hydration.ts';
import { isRecord } from './record.ts';
import type {
  ListRequestDescriptor,
  NodeRequestDescriptor,
  QueryRequestDescriptor,
  ValueRequestDescriptor,
  RequestDescriptor,
  RequestItemDescriptor,
} from './request-descriptor.ts';
import type { SelectionPlan } from './selection.ts';
import type { AnyRecord, ConnectionLivePolicy } from './types.ts';
import { restoreViewNames } from './view.ts';

type Encoded = ReturnType<typeof encodeHydrationValue>;
type SerializedSelectionPlan = {
  args: Array<readonly [string, { hash: string; ignoreKeys?: Array<string>; value: AnyRecord }]>;
  boundaries?: Array<[string, BoundaryMode]>;
  deferred?: Array<readonly [string, SerializedSelectionPlan]>;
  live: Array<readonly [string, ConnectionLivePolicy]>;
  paths: Array<string>;
};
type SerializedNodeRequest = Omit<NodeRequestDescriptor, 'plan' | 'refViewNames'> & {
  plan: SerializedSelectionPlan;
  refViewNames: Array<string>;
};
type SerializedQueryRequest = Omit<QueryRequestDescriptor, 'plan' | 'refViewNames'> & {
  plan: SerializedSelectionPlan;
  refViewNames: Array<string>;
};
type SerializedValueRequest = Omit<ValueRequestDescriptor, 'plan' | 'refViewNames'> & {
  plan: SerializedSelectionPlan;
  refViewNames: Array<string>;
};
type SerializedListRequest = Omit<ListRequestDescriptor, 'nodeRefViewNames' | 'plan'> & {
  nodeRefViewNames: Array<string>;
  plan: SerializedSelectionPlan;
};
type SerializedRequestItem =
  | SerializedListRequest
  | SerializedNodeRequest
  | SerializedQueryRequest
  | SerializedValueRequest;
type SerializedRequest = {
  items: Array<SerializedRequestItem>;
  key: string;
};

const isStringArray = (value: unknown): value is Array<string> =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string');
const isLivePolicy = (value: unknown): value is ConnectionLivePolicy =>
  isRecord(value) &&
  (value.append === undefined || value.append === 'edge' || value.append === 'visible') &&
  (value.prepend === undefined || value.prepend === 'edge' || value.prepend === 'visible');

const isSerializedPlan = (value: unknown): value is SerializedSelectionPlan =>
  isRecord(value) &&
  (value.boundaries === undefined ||
    (Array.isArray(value.boundaries) &&
      value.boundaries.every(
        (pair) =>
          Array.isArray(pair) &&
          pair.length === 2 &&
          typeof pair[0] === 'string' &&
          (pair[1] === 'null' || pair[1] === 'result'),
      ))) &&
  Array.isArray(value.args) &&
  value.args.every(
    (entry) =>
      Array.isArray(entry) &&
      entry.length === 2 &&
      typeof entry[0] === 'string' &&
      isRecord(entry[1]) &&
      typeof entry[1].hash === 'string' &&
      isRecord(entry[1].value) &&
      (entry[1].ignoreKeys === undefined || isStringArray(entry[1].ignoreKeys)),
  ) &&
  Array.isArray(value.live) &&
  value.live.every(
    (entry) =>
      Array.isArray(entry) &&
      entry.length === 2 &&
      typeof entry[0] === 'string' &&
      isLivePolicy(entry[1]),
  ) &&
  isStringArray(value.paths) &&
  (value.deferred === undefined ||
    (Array.isArray(value.deferred) &&
      value.deferred.every(
        (entry) =>
          Array.isArray(entry) &&
          entry.length === 2 &&
          typeof entry[0] === 'string' &&
          isSerializedPlan(entry[1]),
      )));

const isSerializedRequest = (value: unknown): value is SerializedRequest =>
  isRecord(value) &&
  typeof value.key === 'string' &&
  Array.isArray(value.items) &&
  value.items.every(
    (item) =>
      isRecord(item) &&
      isSerializedPlan(item.plan) &&
      (item.kind === 'list'
        ? isStringArray(item.nodeRefViewNames)
        : (item.kind === 'node' ||
            item.kind === 'nodes' ||
            item.kind === 'query' ||
            item.kind === 'value') &&
          isStringArray(item.refViewNames)),
  );

export const serializePlan = (plan: SelectionPlan): SerializedSelectionPlan => ({
  args: [...plan.args].map(
    ([key, value]) =>
      [
        key,
        { ...value, ignoreKeys: value.ignoreKeys ? [...value.ignoreKeys] : undefined },
      ] as const,
  ),
  ...(plan.boundaries && { boundaries: [...plan.boundaries] }),
  ...(plan.deferred && {
    deferred: plan.deferred.flatMap((entry) =>
      'plan' in entry ? [[entry.ownerPath, serializePlan(entry.plan)] as const] : [],
    ),
  }),
  live: [...plan.live],
  paths: [...plan.paths],
});

export const deserializePlan = (value: SerializedSelectionPlan): SelectionPlan => ({
  args: new Map(
    value.args.map(([key, entry]) => [
      key,
      { ...entry, ignoreKeys: entry.ignoreKeys ? new Set(entry.ignoreKeys) : undefined },
    ]),
  ),
  ...(value.boundaries && { boundaries: new Map(value.boundaries) }),
  ...(value.deferred && {
    deferred: value.deferred.map(([ownerPath, selection]) => ({
      ownerPath,
      plan: deserializePlan(selection),
    })),
  }),
  live: new Map(value.live),
  ...(value.paths.some(pathHasTypeCondition) ? { hasTypeBranches: true as const } : null),
  paths: new Set(value.paths),
});

export const encodeRequests = (requests: ReadonlyArray<RequestDescriptor>) =>
  encodeHydrationValue(
    requests.map((request) => ({
      ...request,
      items: request.items.map((item) => ({
        ...item,
        plan: serializePlan(item.plan),
        ...('refViewNames' in item
          ? { refViewNames: [...item.refViewNames] }
          : { nodeRefViewNames: [...item.nodeRefViewNames] }),
      })),
    })),
    'persistence',
  );

const decodeItem = (item: SerializedRequestItem): RequestItemDescriptor =>
  item.kind === 'list'
    ? {
        ...item,
        nodeRefViewNames: restoreViewNames(item.nodeRefViewNames),
        plan: deserializePlan(item.plan),
      }
    : {
        ...item,
        plan: deserializePlan(item.plan),
        refViewNames: restoreViewNames(item.refViewNames),
      };

export const decodeRequests = (value: Encoded): Array<RequestDescriptor> => {
  const requests: unknown = decodeHydrationValue(value, 'persistence');
  if (!Array.isArray(requests) || !requests.every(isSerializedRequest)) {
    throw new Error('fate: Invalid persisted request descriptors.');
  }
  return requests.map((request) => ({
    ...request,
    items: request.items.map(decodeItem),
  }));
};
