import { fate as coreFate, type FateVitePluginOptions as CoreOptions } from '@nkzw/fate/vite';

export type FateVitePluginOptions = Omit<CoreOptions, 'clientModule'>;

export const fate: (options: FateVitePluginOptions) => ReturnType<typeof coreFate> = (options) =>
  coreFate({
    ...options,
    clientModule: 'react-fate',
  });
