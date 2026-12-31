import { fate as coreFate, type FateVitePluginOptions as CoreOptions } from '@nkzw/fate/vite';

/** Configures client generation for React, including the schema module and transport. */
export type FateVitePluginOptions = Omit<CoreOptions, 'clientModule'>;

/** Adds typed React client generation to a Vite app. */
export const fate: (options: FateVitePluginOptions) => ReturnType<typeof coreFate> = (options) =>
  coreFate({
    ...options,
    clientModule: 'react-fate',
  });
