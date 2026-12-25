import {
  Badge,
  Box,
  Button,
  Card,
  Checkbox,
  Grid,
  Page,
  Select,
  Switch,
  TextField,
} from '@nkzw/design';
import { createIndexedDBStorage } from '@nkzw/fate-indexeddb';
import { createPersistence } from '@nkzw/fate/persistence';
import { Component, type ReactNode, Suspense, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';
import {
  clientRoot,
  createClient,
  createHTTPTransport,
  FateClient,
  useListView,
  useRequest,
  useView,
  type ViewRef,
} from 'react-fate';
import { mutations, type NotesAPI, NoteView } from './model.ts';
import './style.css';

const account = new URLSearchParams(location.search).get('account') === 'bob' ? 'bob' : 'alice';
let offline = sessionStorage.getItem('offline') === 'true';
let loseResponse = false;
const transport = createHTTPTransport<NotesAPI>({
  async fetch(url, init) {
    if (offline) {
      throw new TypeError('Offline');
    }
    const response = await fetch(url, init);
    if (loseResponse && String(init?.body).includes('"mutation"')) {
      loseResponse = false;
      // The server has committed. Drop only its response to exercise deduplication.
      await response.text();
      throw new TypeError('Response lost after server commit');
    }
    return response;
  },
  headers: { 'x-example-account': account },
  live: false,
  url: '/api/fate',
});
const roots = { notes: clientRoot('Note') };
const client = createClient<[typeof roots, typeof mutations]>({
  mutations,
  persistence: createPersistence({
    key: `notes:${account}`,
    maxAge: 24 * 60 * 60 * 1000,
    maxBytes: 25 * 1024 * 1024,
    online: () => !offline && navigator.onLine,
    storage: createIndexedDBStorage(),
  }),
  roots,
  transport,
  types: [{ fields: { likes: 'scalar', title: 'scalar' }, type: 'Note' }],
});
const session = client.persistence!;
const NotesView = {
  items: { cursor: true, node: NoteView },
  pagination: { hasNext: true, hasPrevious: true },
} as const;
const request = { notes: { list: NotesView } };

function NoteRow({ noteRef, report }: { noteRef: ViewRef<'Note'>; report(message: string): void }) {
  const note = useView(NoteView, noteRef);
  if (!note) {
    return null;
  }
  const handle = (promise: ReturnType<typeof client.mutations.like>) => {
    void promise
      .then(({ error }) => {
        if (error) {
          report(error.message);
        }
      })
      .catch((error: Error) => report(error.message));
  };
  return (
    <Card className="note">
      <h3>{note.title}</h3>
      <div className="nkzw-row" data-nkzw-gap="12">
        <Badge>{note.likes} likes</Badge>
        <Button
          onClick={() =>
            handle(
              client.mutations.like({
                input: { id: note.id },
                optimistic: true,
                view: NoteView,
              }),
            )
          }
          type="button"
        >
          Like
        </Button>
        <Button
          onClick={() => {
            void client.mutations
              .remove({ delete: true, input: { id: note.id } })
              .catch((error: Error) => report(error.message));
          }}
          type="button"
        >
          Delete
        </Button>
      </div>
    </Card>
  );
}

function Notes({ report }: { report(message: string): void }) {
  const { notes } = useRequest<typeof request, typeof roots>(request, {
    mode: 'stale-while-revalidate',
    persist: { maxAge: 3 * 24 * 60 * 60 * 1000 },
  });
  const [items] = useListView(NotesView, notes);
  return (
    <Grid columns={2}>
      {items.map(({ node }) =>
        node ? <NoteRow key={node.id} noteRef={node} report={report} /> : null,
      )}
    </Grid>
  );
}

class RequestBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override render() {
    return this.state.error ? (
      <p className="nkzw-row" data-nkzw-gap="12" role="alert">
        {this.state.error.message}{' '}
        <Button onClick={() => this.setState({ error: null })} type="button">
          Retry reads
        </Button>
      </p>
    ) : (
      this.props.children
    );
  }
}

function App() {
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  const [isOffline, setOffline] = useState(offline);
  const [transient, setTransient] = useState(false);
  const [message, setMessage] = useState('');
  return (
    <FateClient client={client}>
      <div data-nkzw="auto">
        <Page width="standard">
          <main className="nkzw-stack" data-nkzw-gap="24">
            <img alt="fate" height={36} src="/fate-logo.svg" width={67} />
            <header>
              <h1>Offline notes</h1>
              <p>Add a note, go offline and like it, then reconnect to sync your changes.</p>
            </header>
            <div className="workspace">
              <div className="nkzw-stack" data-nkzw-gap="24">
                <Box>
                  <h2>Create a note</h2>
                  <form
                    className="nkzw-stack"
                    data-nkzw-gap="12"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const form = event.currentTarget;
                      const data = new FormData(form);
                      const input = {
                        id: crypto.getRandomValues(new Uint32Array(4)).join('-'),
                        title: String(data.get('title')),
                      };
                      void client.mutations
                        .save({
                          input,
                          optimistic: { ...input, likes: 0 },
                          persist: !transient,
                        })
                        .then(({ error }) => {
                          if (error) {
                            setMessage(error.message);
                          }
                        })
                        .catch((error: Error) => setMessage(error.message));
                      form.reset();
                      setTransient(false);
                    }}
                  >
                    <div className="nkzw-row">
                      <TextField
                        aria-label="Note title"
                        className="note-title"
                        name="title"
                        placeholder="A note to keep…"
                        required
                      />
                      <Button type="submit">Add note</Button>
                    </div>
                    <Checkbox
                      checked={transient}
                      label="Skip persistence for this call"
                      onChange={setTransient}
                    />
                  </form>
                </Box>
                {snapshot.status === 'ready' && (
                  <section aria-label="Notes" className="nkzw-stack" data-nkzw-gap="16">
                    <h2>Notes</h2>
                    <RequestBoundary>
                      <Suspense fallback={<p>Loading notes…</p>}>
                        <Notes report={setMessage} />
                      </Suspense>
                    </RequestBoundary>
                  </section>
                )}
              </div>
              <aside className="nkzw-stack" data-nkzw-gap="16">
                <Box>
                  <h2>Connection controls</h2>
                  <section
                    aria-label="Connection controls"
                    className="nkzw-stack"
                    data-nkzw-gap="12"
                  >
                    <label className="nkzw-row nkzw-between" data-nkzw-gap="12">
                      Account{' '}
                      <Select
                        onChange={(next) => {
                          session.dispose();
                          location.search = `account=${next}`;
                        }}
                        value={account}
                      >
                        <option value="alice">Alice</option>
                        <option value="bob">Bob</option>
                      </Select>
                    </label>
                    <Switch
                      checked={isOffline}
                      label="Offline"
                      onChange={(value) => {
                        offline = value;
                        sessionStorage.setItem('offline', String(offline));
                        setOffline(offline);
                        session.retry();
                      }}
                    />
                    <Button
                      onClick={() => {
                        loseResponse = true;
                        setMessage(
                          'The next mutation response will be lost after the server commits.',
                        );
                      }}
                      type="button"
                    >
                      Lose next response
                    </Button>
                    <Button
                      onClick={() => {
                        void session
                          .flush()
                          .then(() => location.reload())
                          .catch((error: Error) => setMessage(error.message));
                      }}
                      type="button"
                    >
                      Reload
                    </Button>
                    <Button
                      disabled={isOffline}
                      onClick={() => {
                        void client
                          .request(request, { mode: 'network-only' })
                          .then(() => setMessage('Server state refreshed.'))
                          .catch((error: Error) => setMessage(error.message));
                      }}
                      type="button"
                    >
                      Refresh from server
                    </Button>
                  </section>
                  <p role="status">
                    {snapshot.status} ·{' '}
                    {snapshot.mutations.filter((entry) => entry.status !== 'failed').length} pending{' '}
                    {message && `· ${message}`}
                  </p>
                  {snapshot.error && <p role="alert">{snapshot.error.message}</p>}
                </Box>
                {snapshot.mutations.length > 0 && (
                  <Card>
                    <h3>Pending delivery</h3>
                    {snapshot.mutations.map((entry) => (
                      <p className="nkzw-row" data-nkzw-gap="12" key={entry.id}>
                        {entry.name} · {entry.status} {entry.error && `· ${entry.error}`}{' '}
                        {entry.status === 'failed' && (
                          <Button
                            onClick={() => {
                              void session.discard(entry.id);
                            }}
                            type="button"
                          >
                            Dismiss
                          </Button>
                        )}
                      </p>
                    ))}
                  </Card>
                )}
              </aside>
            </div>
          </main>
        </Page>
      </div>
    </FateClient>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
import.meta.hot?.dispose(() => session.dispose());
