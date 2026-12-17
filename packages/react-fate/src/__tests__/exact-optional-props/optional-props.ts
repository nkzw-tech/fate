// Apps compiled with `exactOptionalPropertyTypes` forward their own optional
// values into react-fate's hook options. Each `@ts-expect-error` marks a public
// optional property that still rejects an explicit `undefined`.
// oxlint-disable-next-line workspaces/no-absolute-imports -- Check the declarations that consumers import.
import type { UseRequestOptions, useView } from 'react-fate';

type ViewOptions = NonNullable<Parameters<typeof useView>[2]>;

// `useRequest(request, options)`. `useRefetch` and vue-fate's `useRequest` take `RequestOptions`.
export const requestOptions: ReadonlyArray<UseRequestOptions> = [
  // @ts-expect-error Remove this directive once fixed: UseRequestOptions.signal rejects undefined.
  { signal: undefined },
  // @ts-expect-error Remove this directive once fixed: UseRequestOptions.timeout rejects undefined.
  { timeout: undefined },
];

// `useView(view, ref, options)`.
export const viewOptions: ReadonlyArray<ViewOptions> = [
  // @ts-expect-error Remove this directive once fixed: useView options.client rejects undefined.
  { client: undefined },
];

// Control: these optional properties already accept `undefined`.
export const passing = [
  { deferred: undefined, mode: undefined, persist: undefined } satisfies UseRequestOptions,
];
