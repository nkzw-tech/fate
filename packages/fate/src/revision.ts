import {
  createDerivedNode,
  createSourceNode,
  disposeAll,
  readDerived,
  readDerivedOutsideComputation,
  readSource,
  releaseRetain,
  retainDerivedNode,
  type DerivedNode,
  type Retain,
  type SourceNode,
  writeSource,
} from '@isograph/pico';

export type Revision = SourceNode<number>;
export const createRevision = (): Revision => createSourceNode(0);
export const publishRevision = writeSource<number>;

const leases = new FinalizationRegistry<Retain<number>>((lease) => {
  releaseRetain(lease);
  // Every live selection retains its root. Drain abandoned graphs even if the client stays idle.
  disposeAll();
});

function revisionNode(inputs: ReadonlyArray<Revision>): DerivedNode<number> {
  return createDerivedNode((reader) => {
    let latest = 0;
    for (const input of inputs) {
      latest = Math.max(latest, readSource(reader, input));
    }
    return latest;
  });
}

function groupRevisions(inputs: ReadonlyArray<Revision>): DerivedNode<number> {
  // Changing one field recomputes its group and the root instead of scanning the whole selection.
  const width = 128;
  if (inputs.length <= width) {
    return revisionNode(inputs);
  }
  const groups: Array<DerivedNode<number>> = [];
  for (let start = 0; start < inputs.length; start += width) {
    groups.push(revisionNode(inputs.slice(start, start + width)));
  }
  return createDerivedNode((reader) => {
    let latest = 0;
    for (const group of groups) {
      latest = Math.max(latest, readDerived(reader, group));
    }
    return latest;
  });
}

/** Share a selection's latest revision across successive snapshots. */
export class RevisionSelection {
  private graph?: DerivedNode<number>;

  constructor(private readonly inputs: ReadonlyArray<Revision>) {}

  isCurrent(captured: number) {
    if (!this.graph) {
      for (const input of this.inputs) {
        if (input.value > captured) {
          return false;
        }
      }
      // A few direct reads cost less than retaining and marking a graph per small view.
      if (this.inputs.length <= 8) {
        return true;
      }
      this.graph = groupRevisions(this.inputs);
      leases.register(this, retainDerivedNode(this.graph));
      return true;
    }
    return readDerivedOutsideComputation(this.graph) <= captured;
  }
}
