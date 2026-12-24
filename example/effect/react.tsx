import { Box, Button } from '@nkzw/design';
import { Suspense, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { FateClient, useLiveView, useRequest, useViews, type ViewRef } from 'react-fate';
import { AlbumView, catalog, type Client, type roots, summary } from './client.ts';
import type { Change } from './inventory.ts';

function Sleeve({
  album,
  hold,
  pending,
}: {
  album: ViewRef<'Album'>;
  hold: (change: Change) => Promise<void>;
  pending: boolean;
}) {
  const { artist, copies, held, id, price, title } = useLiveView(AlbumView, album);
  const left = copies - held;
  return (
    <Box as="article">
      <img alt="" src={'/' + id + '.svg'} />
      <div className="line">
        <h3>{title}</h3>
        <b>${price}</b>
      </div>
      <p>{artist}</p>
      <div className="line">
        <small>{left ? left + ' left' : 'All held'}</small>
        <Button
          action={() => hold({ delta: 1, id })}
          aria-label={'Hold ' + title}
          disabled={!left || pending}
          type="button"
        >
          + Hold
        </Button>
      </div>
    </Box>
  );
}

function Counter({ client }: { client: Client }) {
  const { albums } = useRequest<typeof catalog, typeof roots>(catalog);
  const { count, held, total } = summary(useViews(AlbumView, albums));
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const change = async (input: Change) => {
    setPending(true);
    try {
      const { error } = await client.mutations.changeHold({ input, view: AlbumView });
      setMessage(error?.message ?? '');
    } catch {
      setMessage('Could not save. Check the connection.');
    } finally {
      setPending(false);
    }
  };
  return (
    <>
      <section className="records">
        {albums.map((album) => (
          <Sleeve album={album} hold={change} key={album.id} pending={pending} />
        ))}
      </section>
      <Box as="aside">
        <div className="line">
          <h2>Pickup crate</h2>
          <strong>{count}</strong>
        </div>
        <p>Holds are shared across all counters.</p>
        {held.length === 0 && <p className="empty">Hold a record to add it here.</p>}
        {held.map(({ copies, held, id, price, title }) => (
          <div className="hold" key={id}>
            <img alt="" src={'/' + id + '.svg'} />
            <div>
              <h3>{title}</h3>
              <div className="step">
                <Button
                  action={() => change({ delta: -1, id })}
                  aria-label={'Release ' + title}
                  disabled={pending}
                  type="button"
                >
                  −
                </Button>
                <span>{held}</span>
                <Button
                  action={() => change({ delta: 1, id })}
                  aria-label={'Add another ' + title}
                  disabled={pending || held === copies}
                  type="button"
                >
                  +
                </Button>
              </div>
            </div>
            <b>${held * price}</b>
          </div>
        ))}
        <div className="line total">
          <span>Total on hold</span>
          <b>${total}</b>
        </div>
        {message && <p role="alert">{message}</p>}
      </Box>
    </>
  );
}

export function mount(root: HTMLElement, client: Client) {
  createRoot(root).render(
    <FateClient client={client}>
      <Suspense fallback="Loading records…">
        <Counter client={client} />
      </Suspense>
    </FateClient>,
  );
}
