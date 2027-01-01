import { Box, Button, Switch } from '@nkzw/design';
import { BookmarkSimpleIcon } from '@phosphor-icons/react/BookmarkSimple';
import { HeartIcon } from '@phosphor-icons/react/Heart';
import { StarIcon } from '@phosphor-icons/react/Star';
import { useMemo, useState, useSyncExternalStore } from 'react';
import { SiteLink } from '../Site.tsx';
import { Bookmark, type City, createTour, post, Reaction } from './client.ts';
import { DirectoryLesson } from './Directory.tsx';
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
      <DirectoryLesson />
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
