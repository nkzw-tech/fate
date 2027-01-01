import { Box, Button, Switch } from '@nkzw/design';
import { ArrowClockwiseIcon } from '@phosphor-icons/react/ArrowClockwise';
import { BookmarkSimpleIcon } from '@phosphor-icons/react/BookmarkSimple';
import { HeartIcon } from '@phosphor-icons/react/Heart';
import { MapPinIcon } from '@phosphor-icons/react/MapPin';
import { PlusIcon } from '@phosphor-icons/react/Plus';
import { StarIcon } from '@phosphor-icons/react/Star';
import { XIcon } from '@phosphor-icons/react/X';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { SiteLink } from '../Site.tsx';
import { Bookmark, type City, createTour, loadScreen, post, Reaction } from './client.ts';
import './tour.css';

export function useTour() {
  const [clients] = useState(createTour);
  const [sending, setSending] = useState<City | null>(null);
  return {
    ...clients,
    async react(city: City, liked: boolean, likes: number) {
      if (sending) {
        return;
      }
      setSending(city);
      try {
        await clients.like(city, !liked, likes);
      } finally {
        setSending(null);
      }
    },
    sending,
  };
}

type Demo = { tour: ReturnType<typeof useTour> };

function Heart({ city = 'Tokyo', label, tour }: Demo & { city?: City; label: string }) {
  const client = tour[city];
  const observer = useMemo(
    () => client.observeView(Reaction, client.ref('Post', post.id, Reaction), { live: true }),
    [client],
  );
  const snapshot = useSyncExternalStore(
    observer.subscribe,
    observer.getSnapshot,
    observer.getSnapshot,
  );
  const { liked, likes } = snapshot.status === 'ready' ? snapshot.data : post;
  return (
    <Button
      aria-disabled={!!tour.sending}
      aria-label={`${liked ? 'Unlike' : 'Like'} in ${label}, ${likes} likes`}
      aria-pressed={liked}
      className="tour-heart"
      onClick={() => tour.react(city, liked, likes)}
    >
      <HeartIcon key={String(liked)} weight={liked ? 'fill' : 'bold'} />
      <span key={likes}>{likes}</span>
    </Button>
  );
}

function Mark() {
  return (
    <span className="tour-mark">
      <img alt="fate" src="/icon.svg" />
    </span>
  );
}

export function SharedPost({ tour }: Demo) {
  return (
    <div className="tour shared" data-sending={tour.sending}>
      <svg
        aria-hidden="true"
        className="threads"
        fill="none"
        preserveAspectRatio="none"
        viewBox="0 0 496 320"
      >
        {Array.from({ length: 15 }, (_, i) => (
          <path
            d={`M325 165 C${425 + i * 4} 165 ${482 - i * 3} 236 396 261`}
            key={i}
            opacity=".24"
          />
        ))}
        <path className="pulse" d="M325 165 Q495 165 396 261" pathLength="100" />
      </svg>
      <Box className="feature sheet">
        <img alt="Mount Fuji at sunrise" src={post.photo} />
        <div className="story-info">
          <div className="byline">
            <strong>{post.title}</strong>
            <span>{post.author}</span>
          </div>
          <Heart label="the post" tour={tour} />
        </div>
      </Box>
      <Mark />
      <Box className="reading sheet">
        <img alt="" src={post.photo} />
        <div className="byline">
          <span>Reading list</span>
          <strong>{post.title}</strong>
        </div>
        <Heart label="the reading list" tour={tour} />
      </Box>
      <div className="shared-hint">Tap either heart</div>
      <div className="shared-caption">Both components read the same post from fate’s cache.</div>
    </div>
  );
}

function Composer() {
  const [author, setAuthor] = useState(true);
  const [location, setLocation] = useState(true);
  const [reload, setReload] = useState(0);
  const [screen, setScreen] = useState<Awaited<ReturnType<typeof loadScreen>>>();
  const { data, requests } = screen ?? { data: post, requests: [] };
  useEffect(() => {
    let active = true;
    void loadScreen(author, location).then((result) => {
      if (active) {
        setScreen(result);
      }
    });
    return () => {
      active = false;
    };
  }, [author, location, reload]);
  return (
    <div className="tour composer">
      <svg
        aria-hidden="true"
        className="threads"
        fill="none"
        key={reload + String(author) + String(location)}
        preserveAspectRatio="none"
        viewBox="0 0 496 256"
      >
        {[true, author, location].map(
          (active, i) =>
            active && (
              <g key={i}>
                <path d={`M200 ${40 + i * 88} C280 ${40 + i * 88} 232 128 345 128`} />
                <path
                  className="pulse"
                  d={`M200 ${40 + i * 88} C280 ${40 + i * 88} 232 128 345 128`}
                  pathLength="100"
                />
              </g>
            ),
        )}
      </svg>
      <div className="parts">
        <Box className="part sheet">
          <img alt="" src={data.photo} />
          <div className="byline">
            <span>Post</span>
            <strong>{data.title}</strong>
          </div>
        </Box>
        {(
          [
            ['Author', author, setAuthor, data.author],
            ['Location', location, setLocation, data.location],
          ] as const
        ).map(([name, enabled, set, value]) =>
          enabled ? (
            <Box className="part sheet" key={name}>
              {name === 'Author' ? (
                <img alt="" src="/tour/mina.svg" />
              ) : (
                <span className="pin">
                  <MapPinIcon weight="fill" />
                </span>
              )}
              <div className="byline">
                <span>{name}</span>
                <strong>{value}</strong>
              </div>
              <Button
                aria-label={'Remove ' + name.toLowerCase()}
                icon={<XIcon />}
                iconOnly
                onClick={() => set(false)}
              />
            </Box>
          ) : (
            <Button className="add" icon={<PlusIcon />} key={name} onClick={() => set(true)}>
              Add {name.toLowerCase()}
            </Button>
          ),
        )}
      </div>
      <Mark />
      <Box className="sheet request">
        <div key={reload} role="status">
          <strong>
            {requests.length || '–'} {requests.length > 1 ? 'requests' : 'request'}
          </strong>
          <div className="fields">
            {requests.flat().map((field) => (
              <code key={field}>{field}</code>
            ))}
          </div>
        </div>
        <Button icon={<ArrowClockwiseIcon />} onClick={() => setReload((i) => i + 1)}>
          Reload
        </Button>
      </Box>
    </div>
  );
}

function Save({ tour }: Demo) {
  const client = tour.Tokyo;
  const observer = useMemo(
    () => client.observeView(Bookmark, client.ref('Post', post.id, Bookmark)),
    [client],
  );
  const snapshot = useSyncExternalStore(
    observer.subscribe,
    observer.getSnapshot,
    observer.getSnapshot,
  );
  const saved = snapshot.status === 'ready' && snapshot.data.saved;
  const [fail, setFail] = useState(false);
  const [phase, setPhase] = useState<'idle' | 'pending' | 'confirmed' | 'failed'>('idle');
  const pending = phase === 'pending';
  const status = {
    confirmed: saved ? 'Saved to favorites.' : 'Removed from favorites.',
    failed: saved ? 'Remove failed. Still in favorites.' : 'Save failed. Change undone.',
    idle: saved ? 'In favorites' : 'Save to favorites',
    pending: saved ? 'Saving…' : 'Removing…',
  }[phase];
  async function save() {
    if (pending) {
      return;
    }
    setPhase('pending');
    try {
      await tour.save(!saved, fail);
      setPhase('confirmed');
    } catch {
      setFail(false);
      setPhase('failed');
    }
  }
  return (
    <div className="tour save-demo">
      <div className="album" data-saved={saved}>
        <div className="print back">
          <img alt="" src="/tour/vienna.svg" />
        </div>
        <div className="print front">
          <div className="print-photo">
            <img alt="" src={post.photo} />
            <span aria-hidden="true" className="ribbon">
              <StarIcon size={20} weight="fill" />
            </span>
          </div>
          <div className="story-info">
            <strong>{post.title}</strong>
            <Button
              aria-disabled={pending}
              aria-pressed={saved}
              icon={<BookmarkSimpleIcon weight={saved ? 'fill' : 'regular'} />}
              onClick={save}
            >
              {saved ? 'Saved' : 'Save'}
            </Button>
          </div>
        </div>
      </div>
      <div className="save-controls">
        <span role="status">{status}</span>
        <Switch
          checked={fail}
          disabled={pending}
          label="Fail next save"
          onChange={(value) => {
            setFail(value);
            setPhase('idle');
          }}
        />
      </div>
    </div>
  );
}

function Live({ tour }: Demo) {
  return (
    <div className="tour live-demo" data-sending={tour.sending}>
      <span className="wire" />
      <Mark />
      {(['Tokyo', 'Vienna'] as const).map((city) => (
        <div className="phone" key={city}>
          <img alt="" src={city === 'Tokyo' ? '/tour/tokyo.svg' : '/tour/vienna.svg'} />
          <div className="notice">
            <img alt="" src={post.photo} />
            <strong>{post.title}</strong>
            <Heart city={city} label={city} tour={tour} />
          </div>
        </div>
      ))}
    </div>
  );
}

export function TourSections({ tour }: Demo) {
  return (
    <>
      <section className="lesson">
        <div>
          <h2>One request per screen.</h2>
          <p>
            Each component declares the data it needs in a view. Try removing the author. We no
            longer fetch the author’s name. Add the component back and fate still fetches all the
            data for this screen in a single request.
          </p>
          <SiteLink href="/guide/views/#composing-views">Composing views</SiteLink>
        </div>
        <Composer />
      </section>
      <section className="lesson">
        <div>
          <h2>Optimistic updates.</h2>
          <p>
            When you save a photo, you’d expect it to show up in your favorites right away. What if
            the request fails? Turn on “Fail next save” and click “Save” to see fate roll back the
            change.
          </p>
          <SiteLink href="/guide/actions/#optimistic-updates">
            Optimistic updates with actions
          </SiteLink>
        </div>
        <Save tour={tour} />
      </section>
      <section className="lesson">
        <div>
          <h2>Live views.</h2>
          <p>
            What happens when somebody else likes the same post? Try liking it on either phone. With
            a live view, fate updates the number of likes on the other phone without refetching the
            post.
          </p>
          <SiteLink href="/guide/live-views/">How live views work</SiteLink>
        </div>
        <Live tour={tour} />
      </section>
    </>
  );
}
