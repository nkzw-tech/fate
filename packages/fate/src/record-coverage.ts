import { cloneMask, fromPaths, type FieldMask } from './mask.ts';

// Only the root of a normalized record has a read time. A partial response
// can advance the clock for its own selection, never for retained fields.
export type RecordCoverage = FieldMask & {
  latest?: RecordCoverage | undefined;
  readAt?: number;
  sharedPaths?: ReadonlyArray<string>;
};

const coverageSelections = new WeakSet<CoverageSelection>();

export const isCoverageSelection = (paths: Iterable<string>): paths is CoverageSelection =>
  coverageSelections.has(paths as CoverageSelection);

export class CoverageSelection implements Iterable<string> {
  readonly mask: RecordCoverage;
  readonly paths: ReadonlyArray<string>;
  private stamped?: RecordCoverage;

  // Share one immutable mask across all the rows of a response.
  at(time: number) {
    if (this.stamped?.readAt !== time) {
      this.stamped = { ...this.mask, readAt: time };
    }
    return this.stamped;
  }

  constructor(paths: ReadonlyArray<string>) {
    this.paths = [...paths];
    this.mask = fromPaths(this.paths);
    this.mask.sharedPaths = this.paths;
    coverageSelections.add(this);
  }

  [Symbol.iterator]() {
    return this.paths[Symbol.iterator]();
  }
}

export function cloneCoverage(mask: RecordCoverage): RecordCoverage {
  const copy: RecordCoverage = cloneMask(mask);
  if (mask.readAt !== undefined) {
    copy.readAt = mask.readAt;
    copy.latest = mask.latest;
  }
  return copy;
}
