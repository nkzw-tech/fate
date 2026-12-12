import { act, type ReactNode } from 'react';
import { hydrateRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { expect, onTestFinished, vi } from 'vite-plus/test';

// @ts-expect-error React act environment flag.
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

export default async function renderHydrated(
  server: ReactNode,
  browser: ReactNode,
  selector = 'p',
) {
  const container = document.createElement('div');
  container.innerHTML = renderToString(server);
  const nodes = [...container.querySelectorAll(selector)];
  const serverText = nodes.map((node) => node.textContent);
  const expectServerNodes = () => {
    expect(nodes.length).toBeGreaterThan(0);
    const current = container.querySelectorAll(selector);
    expect(current).toHaveLength(nodes.length);
    nodes.forEach((node, index) => expect(current[index]).toBe(node));
  };
  const onRecoverableError = vi.fn();
  let root: ReturnType<typeof hydrateRoot>;
  onTestFinished(async () => {
    await act(async () => root?.unmount());
    expect(onRecoverableError).not.toHaveBeenCalled();
  });
  await act(async () => {
    root = hydrateRoot(container, browser, { onRecoverableError });
  });
  return {
    container,
    expectServerNodes,
    render: (app: ReactNode) => act(async () => root.render(app)),
    serverText,
  };
}
