import { Box, Button, Switch } from '@nkzw/design';
import { BookmarkSimpleIcon } from '@phosphor-icons/react/BookmarkSimple';
import { HeartIcon } from '@phosphor-icons/react/Heart';
import { StarIcon } from '@phosphor-icons/react/Star';
import { XCircleIcon } from '@phosphor-icons/react/XCircle';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { SiteLink } from '../Site.tsx';
import { Bookmark, type City, createTour, post, Reaction } from './client.ts';
import { DirectoryLesson } from './Directory.tsx';
import './tour.css';

const cities = ['Tokyo', 'Vienna'] as const;

export function useTour() {
  const [clients] = useState(createTour);
  const [signals, setSignals] = useState({ Tokyo: 0, Vienna: 0 });
  return {
    ...clients,
    automatic: !signals.Tokyo && !signals.Vienna,
    react(city: City, liked: boolean, likes: number) {
      setSignals((current) => ({ ...current, [city]: current[city] + 1 }));
      return clients.like(city, !liked, likes);
    },
    signals,
  };
}

type Demo = { tour: ReturnType<typeof useTour> };

function useReaction(tour: Demo['tour'], city: City) {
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
  return snapshot.status === 'ready' ? snapshot.data : post;
}

type HeartProps = Demo & { city?: City; label: string };
function Heart(props: HeartProps) {
  const reaction = useReaction(props.tour, props.city ?? 'Tokyo');
  return <HeartButton {...props} reaction={reaction} />;
}

function HeartButton({
  city = 'Tokyo',
  label,
  reaction: { liked, likes },
  tour,
}: HeartProps & { reaction: ReturnType<typeof useReaction> }) {
  return (
    <Button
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
  const area = useRef<HTMLDivElement>(null);
  const reaction = useReaction(tour, 'Tokyo');
  const { automatic, previewLike } = tour;
  useEffect(() => {
    const element = area.current;
    if (!automatic || !element) {
      return;
    }
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    let timer: ReturnType<typeof setInterval>;
    const observer = new IntersectionObserver(
      ([entry]) => {
        clearInterval(timer);
        if (entry.intersectionRatio >= 0.6) {
          timer = setInterval(() => {
            if (!document.hidden && !motion.matches && !element.matches(':hover, :focus-within')) {
              previewLike();
            }
          }, 2000);
        }
      },
      { threshold: 0.6 },
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      clearInterval(timer);
    };
  }, [automatic, previewLike]);

  return (
    <div className="tour shared" ref={area}>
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
        <path
          className="pulse"
          d="M325 165 Q495 165 396 261"
          key={String(reaction.liked)}
          pathLength="100"
        />
      </svg>
      <Box className="feature sheet">
        <img alt="Mount Fuji at sunrise" src={post.photo} />
        <div className="story-info">
          <div className="byline">
            <strong>{post.title}</strong>
            <span>{post.author}</span>
          </div>
          <HeartButton label="the post" reaction={reaction} tour={tour} />
        </div>
      </Box>
      <Mark key={String(reaction.liked)} />
      <Box className="reading sheet">
        <img alt="" src={post.photo} />
        <div className="byline">
          <span>Reading list</span>
          <strong>{post.title}</strong>
        </div>
        <Heart label="the reading list" tour={tour} />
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
  const [phase, setPhase] = useState<'idle' | 'pending' | 'failed'>('idle');
  const failed = phase === 'failed';
  useEffect(() => {
    if (failed) {
      const timer = setTimeout(() => setPhase('idle'), 1600);
      return () => clearTimeout(timer);
    }
  }, [failed]);

  async function save() {
    if (phase === 'pending') {
      return;
    }
    setPhase('pending');
    setFail(false);
    try {
      await tour.save(!saved, fail);
      setPhase('idle');
    } catch {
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
              aria-disabled={phase === 'pending'}
              aria-live="polite"
              aria-pressed={saved}
              fixedWidth={92}
              icon={
                failed ? (
                  <XCircleIcon />
                ) : (
                  <BookmarkSimpleIcon weight={saved ? 'fill' : 'regular'} />
                )
              }
              onClick={save}
              tone={failed ? 'danger' : 'neutral'}
            >
              {failed ? 'Failed' : saved ? 'Saved' : 'Save'}
            </Button>
          </div>
        </div>
      </div>
      <div className="save-controls">
        <Switch checked={fail} label="Fail next save" onChange={setFail} />
      </div>
    </div>
  );
}

function Live({ tour }: Demo) {
  return (
    <div className="tour live-demo">
      <span aria-hidden="true" className="wire">
        {cities.map(
          (city) =>
            tour.signals[city] > 0 && <span data-from={city} key={city + tour.signals[city]} />,
        )}
      </span>
      <Mark key={tour.signals.Tokyo + tour.signals.Vienna} />
      {cities.map((city) => (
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
            the request fails? Turn on “Fail next save” and click “Save” to see <i>fate</i> roll
            back the change.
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
            a live view, <i>fate</i> updates the number of likes on the other phone without
            refetching the post.
          </p>
          <SiteLink href="/guide/live-views/">How live views work</SiteLink>
        </div>
        <Live tour={tour} />
      </section>
    </>
  );
}
