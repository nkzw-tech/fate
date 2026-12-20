import type { FateRecord, SelectionArgs } from '@nkzw/fate';
import type { LiveConnectionSourceEvent, LiveSourceEvent } from '@nkzw/fate/server';
import { isRecord, selectionArgs as selectionArgsSchema } from '@nkzw/fate/server';
import builder, { JSONScalar } from './builder.tsx';
import type { AppContext } from './context.tsx';
import { fate, live, viewsByType } from './fate.ts';
import decodeGlobalID from './lib/decodeGlobalID.tsx';

type ViewType = keyof typeof viewsByType;

type LiveNodePayload = {
  data?: unknown;
  delete?: boolean;
  fieldErrors?: LiveSourceEvent['fieldErrors'];
  id?: string | number;
  select?: Array<string>;
};

type LiveConnectionPayload = {
  cursor?: string;
  fieldErrors?: LiveConnectionSourceEvent['fieldErrors'];
  id?: string | number;
  node?: unknown;
  nodeType?: string;
  targetCursor?: string;
  type: LiveConnectionSourceEvent['type'];
};

const asRecord = (value: unknown) => (isRecord(value) ? value : undefined);

const decodeLiveId = (type: string, id: string) => {
  const decoded = decodeGlobalID(id);
  if (decoded.typename !== type) {
    throw new Error(`Expected '${type}' but received '${decoded.typename}'.`);
  }
  return decoded.id;
};

const asViewType = (type: string): ViewType => {
  if (!(type in viewsByType)) {
    throw new Error(`Unknown fate live type '${type}'.`);
  }
  return type as ViewType;
};

// Topic metadata (including deletions) is public here. Private apps must also
// authorize the topic before subscribing. Always read rows as the subscriber.
async function* entityEvents(type: string, id: string) {
  for await (const [event] of live.subscribe(type, id)) {
    yield event;
  }
}

async function* connectionEvents(procedure: string, args: FateRecord | undefined) {
  for await (const [event] of live.subscribeConnection({ args, procedure })) {
    yield event;
  }
}

const resolveNodePayload = async ({
  args,
  context,
  event,
  select,
  type,
}: {
  args?: SelectionArgs;
  context: AppContext;
  event: LiveSourceEvent;
  select: Array<string>;
  type: string;
}): Promise<LiveNodePayload> => {
  if (event.type === 'delete') {
    return {
      delete: true,
      id: event.id,
    };
  }

  const viewType = asViewType(type);
  const eventSelect = event.changed?.filter((path) => select.includes(path));
  const liveSelect = eventSelect?.length ? eventSelect : select;
  const data = await fate.resolveById({
    ctx: context,
    id: String(event.id),
    input: {
      select: liveSelect,
      selectionArgs: args,
    },
    view: viewsByType[viewType] as never,
  });

  return {
    data,
    fieldErrors: event.fieldErrors,
    id: event.id,
    select: liveSelect,
  };
};

const resolveConnectionPayload = async ({
  context,
  event,
  select,
  selectionArgs,
  type,
}: {
  context: AppContext;
  event: LiveConnectionSourceEvent;
  select: Array<string>;
  selectionArgs?: SelectionArgs;
  type: string;
}): Promise<LiveConnectionPayload> => {
  if (type === 'SearchResult' || event.type === 'invalidate' || event.id == null) {
    return { type: 'invalidate' };
  }

  if (event.type === 'deleteEdge') {
    return {
      id: event.id,
      nodeType: event.nodeType ?? type,
      type: event.type,
    };
  }

  const nodeType = asViewType(event.nodeType ?? type);
  const node = await fate.resolveById({
    ctx: context,
    id: String(event.id),
    input: {
      select,
      selectionArgs,
    },
    view: viewsByType[nodeType] as never,
  });

  return {
    cursor: event.cursor,
    fieldErrors: event.fieldErrors,
    id: event.id,
    node,
    nodeType,
    targetCursor: event.targetCursor,
    type: event.type,
  };
};

const FateLiveNodeEvent = builder.objectRef<LiveNodePayload>('FateLiveNodeEvent').implement({
  fields: (t) => ({
    data: t.field({
      nullable: true,
      resolve: (event) => event.data,
      type: JSONScalar,
    }),
    delete: t.boolean({
      nullable: true,
      resolve: (event) => event.delete,
    }),
    fieldErrors: t.field({
      nullable: true,
      resolve: (event) => event.fieldErrors,
      type: JSONScalar,
    }),
    id: t.string({
      nullable: true,
      resolve: (event) => (event.id == null ? null : String(event.id)),
    }),
    select: t.field({
      nullable: true,
      resolve: (event) => event.select,
      type: ['String'],
    }),
  }),
});

const FateLiveConnectionEvent = builder
  .objectRef<LiveConnectionPayload>('FateLiveConnectionEvent')
  .implement({
    fields: (t) => ({
      cursor: t.string({
        nullable: true,
        resolve: (event) => event.cursor,
      }),
      fieldErrors: t.field({
        nullable: true,
        resolve: (event) => event.fieldErrors,
        type: JSONScalar,
      }),
      id: t.string({
        nullable: true,
        resolve: (event) => (event.id == null ? null : String(event.id)),
      }),
      node: t.field({
        nullable: true,
        resolve: (event) => event.node,
        type: JSONScalar,
      }),
      nodeType: t.string({
        nullable: true,
        resolve: (event) => event.nodeType,
      }),
      targetCursor: t.string({
        nullable: true,
        resolve: (event) => event.targetCursor,
      }),
      type: t.string({
        nullable: false,
        resolve: (event) => event.type,
      }),
    }),
  });

builder.subscriptionFields((t) => ({
  fateLiveConnection: t.field({
    args: {
      args: t.arg({ type: JSONScalar }),
      procedure: t.arg.string({ required: true }),
      select: t.arg({ required: true, type: ['String'] }),
      selectionArgs: t.arg({ type: JSONScalar }),
      type: t.arg.string({ required: true }),
    },
    resolve: (event, { select, selectionArgs, type }, context) =>
      resolveConnectionPayload({
        context,
        event: event as LiveConnectionSourceEvent,
        select,
        selectionArgs: selectionArgsSchema.parse(selectionArgs ?? undefined),
        type,
      }),
    subscribe: (_root, { args, procedure }) => connectionEvents(procedure, asRecord(args)),
    type: FateLiveConnectionEvent,
  }),
  fateLiveNode: t.field({
    args: {
      args: t.arg({ type: JSONScalar }),
      id: t.arg.id({ required: true }),
      select: t.arg({ required: true, type: ['String'] }),
      type: t.arg.string({ required: true }),
    },
    resolve: (event, { args, select, type }, context) =>
      resolveNodePayload({
        args: selectionArgsSchema.parse(args ?? undefined),
        context,
        event: event as LiveSourceEvent,
        select,
        type,
      }),
    subscribe: (_root, { id, type }) => entityEvents(type, decodeLiveId(type, String(id))),
    type: FateLiveNodeEvent,
  }),
}));
