import { Box, Button, SegmentedControl } from '@nkzw/design';
import { ArrowCounterClockwiseIcon } from '@phosphor-icons/react/ArrowCounterClockwise';
import { ArrowsLeftRightIcon } from '@phosphor-icons/react/ArrowsLeftRight';
import { useEffect, useState } from 'react';
import { SiteLink } from '../Site.tsx';
import {
  components,
  createDirectory,
  defaults,
  people,
  type DirectoryResult,
  type Person,
} from './photographers.ts';
import './directory.css';

const start = { id: null as string | null, list: defaults, profile: defaults };
const preview = people.map(({ avatar, city, id, name, photo }) => ({
  avatar,
  city,
  id,
  name,
  photo,
}));

function animateOnArrival(flow: HTMLDivElement | null) {
  if (!flow) {
    return;
  }
  const observer = new IntersectionObserver(
    ([entry]) => {
      if (entry.isIntersecting && entry.intersectionRatio >= 0.6) {
        flow.dataset.visible = 'true';
        observer.disconnect();
      }
    },
    { threshold: 0.6 },
  );
  observer.observe(flow);
  return () => observer.disconnect();
}

function Photocard({ person, profile }: { person: Person; profile: boolean }) {
  return (
    <>
      {'photo' in person ? (
        <img alt={person.city} className="landscape" src={person.photo} />
      ) : (
        <span className="bio">{person.bio}</span>
      )}
      <span className="signature">
        {'avatar' in person ? (
          <img alt={person.name} src={person.avatar} />
        ) : (
          <span className="initials">
            {person.name
              .split(' ')
              .map((word) => word[0])
              .join('')}
          </span>
        )}
        <span>
          <strong>{person.name}</strong>
          <span>{'followers' in person ? person.followers + ' followers' : person.city}</span>
        </span>
        {!profile && <span className="open-profile">Profile</span>}
      </span>
    </>
  );
}

function Connections({
  fields,
  parts,
}: {
  fields: Array<string>;
  parts: ReturnType<typeof components>;
}) {
  return (
    <svg
      aria-hidden="true"
      className="connections"
      fill="none"
      preserveAspectRatio="none"
      viewBox="0 0 120 300"
    >
      {parts.map(({ fields: selection }, i) =>
        selection.map((field, j) => {
          const from = 46 + i * 104 + (j - (selection.length - 1) / 2) * 14;
          const to = 150 + (fields.indexOf(field) - (fields.length - 1) / 2) * 38;
          const d = `M0 ${from} C54 ${from} 66 ${to} 120 ${to}`;
          return (
            <g data-field={field} key={field}>
              <path d={d} opacity=".55" />
              <path className="packet" d={d} pathLength="100" />
            </g>
          );
        }),
      )}
    </svg>
  );
}

function Directory({ reset }: { reset: () => void }) {
  const [load] = useState(createDirectory);
  const [{ result, state, step }, show] = useState<{
    result?: DirectoryResult;
    state: typeof start;
    step: number;
  }>({ state: start, step: 0 });
  async function change(next: typeof start) {
    const data = await load(next.id, next.id ? next.profile : next.list);
    show({ result: data, state: next, step: step + 1 });
  }
  const page = state.id ? 'profile' : 'list';
  const layout = state[page];
  const parts = components(layout);
  const needs = parts.flatMap((part) => part.fields);
  const { requests, rows } = result ?? { requests: [], rows: preview };
  const fields = requests.length ? requests.flat() : [...new Set(needs)];
  useEffect(() => {
    void load(null, defaults).then((data) => show({ result: data, state: start, step: 1 }));
  }, [load]);
  function open(id: string | null) {
    void change({ ...state, id });
  }
  return (
    <div className="tour directory">
      <div className="directory-app">
        <SegmentedControl
          label="Screen"
          onChange={(value) => open(value === 'list' ? null : people[0].id)}
          options={[
            { label: 'List', value: 'list' },
            { label: 'Profile', value: 'profile' },
          ]}
          value={page}
          wide
        />
        <div className="people" data-page={page} key={step}>
          {rows.map((person) =>
            page === 'list' ? (
              <button
                aria-label={'Open ' + person.name + '’s profile'}
                className="sheet person"
                key={person.id}
                onClick={() => open(person.id)}
                type="button"
              >
                <Photocard person={person} profile={false} />
              </button>
            ) : (
              <Box className="sheet person" key={person.id}>
                <Photocard person={person} profile />
              </Box>
            ),
          )}
        </div>
      </div>
      <div className="directory-flow" ref={animateOnArrival}>
        <div className="components">
          {parts.map(({ fields, label, replacement, slot }) => {
            return (
              <button
                aria-label={`Swap ${label} for ${replacement}`}
                className="sheet component"
                key={slot}
                onClick={() => change({ ...state, [page]: { ...layout, [slot]: !layout[slot] } })}
                title={`Swap ${label} for ${replacement}`}
                type="button"
              >
                <strong>
                  {label}
                  <ArrowsLeftRightIcon weight="bold" />
                </strong>
                <span key={label}>
                  {fields.map((field) => (
                    <code data-field={field} key={field}>
                      {field}
                    </code>
                  ))}
                </span>
              </button>
            );
          })}
        </div>
        <Connections fields={fields} key={step} parts={parts} />
        <Box className="sheet receipt" data-cached={result && !requests.length}>
          <div role="status">
            <strong>
              <img alt="fate" src="/icon.svg" />
              {result ? requests.length : '–'} {requests.length === 1 ? 'request' : 'requests'}
            </strong>
            <span>
              {!result ? 'Loading…' : requests.length ? 'From the server' : 'From the cache'}
            </span>
          </div>
          <div className="received" key={step}>
            {fields.map((field) => {
              const uses = needs.filter((key) => key === field).length;
              return (
                <div key={field}>
                  <code data-field={field}>{field}</code>
                  {uses > 1 && <span>{uses} views</span>}
                </div>
              );
            })}
          </div>
          <Button icon={<ArrowCounterClockwiseIcon />} onClick={reset}>
            Reset
          </Button>
        </Box>
      </div>
    </div>
  );
}

export function DirectoryLesson() {
  const [reset, setReset] = useState(0);
  return (
    <section className="lesson directory-lesson">
      <div>
        <h2>
          One request per screen. <span>Sometimes none.</span>
        </h2>
        <p>
          Let’s say we’re building a list of photographers. The avatar and the byline both need the
          photographer’s name. <i>fate</i> only requests it once.
        </p>
      </div>
      <Directory key={reset} reset={() => setReset((i) => i + 1)} />
      <div className="try-directory">
        Open a profile. If the list already fetched all the fields, <i>fate</i> skips the request.
        Try swapping the cover for a bio.{' '}
        <SiteLink href="/guide/views/#composing-views">Composing views</SiteLink>
      </div>
    </section>
  );
}
