import { isRecord } from './record.ts';
import type { SelectionPlan } from './selection.ts';
import {
  isViewTag,
  type AnyRecord,
  type ConnectionMetadata,
  type EntityId,
  type View,
  type ViewRef,
} from './types.ts';

export const inlineRows = Symbol('inlineRows');

// A list may outlive its parent snapshot. Keep the selection context, never the
// parent's data or its field subscriptions.
export type RowConnection = ConnectionMetadata & {
  [inlineRows]?: {
    cacheOnly: boolean;
    entityId: EntityId;
    localPath: string;
    node: AnyRecord;
    partial: boolean;
    path: string;
    plan: SelectionPlan;
    prefix: string;
    ref: ViewRef<string>;
    scope: string;
    tag?: string;
    view: View<any, any>;
  };
};

export const isMaskedNode = (node: unknown) => {
  if (!isRecord(node)) {
    return false;
  }
  const keys = Object.keys(node);
  return keys.length > 0 && keys.every(isViewTag);
};
