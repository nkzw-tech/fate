// oxlint-disable-next-line workspaces/no-absolute-imports -- Check the declarations that consumers import.
import type { UseRequestOptions, useView } from 'react-fate';

type ViewOptions = NonNullable<Parameters<typeof useView>[2]>;

export const requestOptions: UseRequestOptions = {
  deferred: undefined,
  mode: undefined,
  persist: undefined,
  signal: undefined,
  timeout: undefined,
};
export const viewOptions: ViewOptions = { client: undefined };
