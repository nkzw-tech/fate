import { createShopClient } from './client.ts';
const url = new URL(location.href);
const controls = document.getElementsByTagName('select');
const ui = controls.namedItem('ui')!;
const server = controls.namedItem('server')!;
ui.value = url.searchParams.get('ui') === 'react' ? 'react' : 'effect';
server.value = url.searchParams.get('server') === 'native' ? 'native' : 'effect';
for (const control of [ui, server]) {
  control.onchange = () => {
    url.searchParams.set(control.id, control.value);
    location.assign(url);
  };
}
const compare = document.querySelector<HTMLAnchorElement>('#compare')!;
const other = new URL(url);
other.searchParams.set('ui', ui.value === 'react' ? 'effect' : 'react');
compare.href = other.href;
compare.textContent =
  ui.value === 'react' ? 'Open Effect UI in another tab ↗' : 'Open React in another tab ↗';

const root = document.getElementById('root')!;
const client = createShopClient('/' + server.value + '/fate');
const { mount } =
  ui.value === 'react' ? await import('./react.tsx') : await import('./effect-ui.ts');
mount(root, client);
