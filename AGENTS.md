Run `vp run test:all` to verify changes.

Run `vp check --fix` to fix formatting and lint errors.

Follow [WRITING-DOCS.md](./WRITING-DOCS.md) when writing or editing documentation.

## What to avoid in fate

- Deep equality checks, unnecessary serialization and repeated object traversal.
- Duplicating state or introducing parallel cache mechanisms.
- Compensating for incorrect application data modeling inside the framework.
- App-specific features that can be implemented cleanly in user-land.
- Exposing internal implementation details as public APIs.
- Adding compatibility layers, special cases or workarounds when a simpler architectural fix exists.
