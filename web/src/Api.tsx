import { Badge } from '@nkzw/design';
import { CodeBlock } from '@nkzw/design/code-block';
import { AtomIcon } from '@phosphor-icons/react/Atom';
import { BracketsCurlyIcon } from '@phosphor-icons/react/BracketsCurly';
import { CirclesThreePlusIcon } from '@phosphor-icons/react/CirclesThreePlus';
import { CubeIcon } from '@phosphor-icons/react/Cube';
import { StackIcon } from '@phosphor-icons/react/Stack';
import { TreeStructureIcon } from '@phosphor-icons/react/TreeStructure';
import { modules, referenceKind, type Reference } from '../../scripts/api.ts';
import Body from './Body.tsx';
import type { Page } from './content.ts';
import { SiteLink } from './Site.tsx';
import './api.css';

export const packageIcons = {
  Client: CubeIcon,
  Effect: CirclesThreePlusIcon,
  React: AtomIcon,
  Server: TreeStructureIcon,
  Vue: StackIcon,
};
const packages = new Map(modules.map((m) => [m[0] as string, m]));
const url = (path: string) => `/api/${path}/` as const;

function Overview() {
  return (
    <>
      <h1>API reference</h1>
      <div className="api-grid">
        {modules.slice(0, 6).map(([id, path, title, , description]) => {
          const Icon = packageIcons[title as keyof typeof packageIcons] ?? BracketsCurlyIcon;
          return (
            <SiteLink href={url(path)} key={id}>
              <span className="api-mark">
                <Icon aria-hidden size={24} weight="duotone" />
              </span>
              <strong>{title}</strong>
              <p>{description}</p>
              <code>{id}</code>
            </SiteLink>
          );
        })}
      </div>
      <h2>More packages</h2>
      {modules.slice(6).map(([id, path, title, , description]) => (
        <SiteLink className="api-row" href={url(path)} key={id}>
          <strong>{title}</strong>
          <code>{id}</code>
          <p>{description}</p>
        </SiteLink>
      ))}
    </>
  );
}

function TypeText({ entry, value }: { entry: Reference; value: string }) {
  const content = (
    <code className="api-type">
      {value.split(/(\b[A-Z]\w*\b)/).map((part, i) => {
        const target = entry.related.find((r) => r.name === part);
        return target ? (
          <SiteLink href={url(target.path)} key={i}>
            {part}
          </SiteLink>
        ) : (
          part
        );
      })}
    </code>
  );
  return value.length > 450 ? (
    <details className="api-expanded-type">
      <summary>Show full type</summary>
      {content}
    </details>
  ) : (
    content
  );
}

function Calls({ entry }: { entry: Reference }) {
  return entry.calls.map(({ parameters, result }, i) => (
    <div className="api-call" key={i}>
      {entry.calls.length > 1 && (
        <h3>
          <code>
            {entry.name}({parameters.map((p) => p.name + (p.optional ? '?' : '')).join(', ')})
          </code>
        </h3>
      )}
      <dl>
        {parameters.map((p) => (
          <div key={p.name}>
            <dt>
              <code>{p.name}</code>
              {p.optional && <small>Optional</small>}
            </dt>
            <dd>
              <TypeText entry={entry} value={p.type} />
            </dd>
          </div>
        ))}
        <div>
          <dt>Returns</dt>
          <dd>
            <TypeText entry={entry} value={result} />
          </dd>
        </div>
      </dl>
    </div>
  ));
}

function Declaration({ entry }: { entry: Reference }) {
  const code = <CodeBlock code={entry.signatures.join('\n\n')} language="ts" />;
  return entry.calls.length || entry.members.length ? (
    <details className="api-signature">
      <summary>Type signature</summary>
      {code}
    </details>
  ) : (
    code
  );
}

export default function Api({ page }: { page: Page }) {
  const { lists, module: id, ref } = page.api!;
  if (!id) {
    return <Overview />;
  }
  const [, path, , guide] = packages.get(id)!;
  return (
    <>
      <div className="api-meta">
        <SiteLink href={ref ? url(path) : '/api/'}>{ref ? id : 'API reference'}</SiteLink>
        {!ref && <code>{id}</code>}
        {ref && (
          <>
            <Badge variant="soft">{referenceKind(ref)}</Badge>
            <a href={ref.source}>Source</a>
          </>
        )}
      </div>
      <h1 id={page.id}>{page.title}</h1>
      <Body source={page.intro} />
      {ref?.deprecated && (
        <p className="api-warning">
          <strong>Deprecated</strong> {ref.deprecated}
        </p>
      )}
      {ref && !ref.example && <CodeBlock code={ref.importStatement} language="ts" />}
      {ref && !ref.calls.length && !ref.members.length && !ref.example && (
        <Declaration entry={ref} />
      )}
      {page.sections.map(({ id: anchor, label }, i) => (
        <section key={anchor}>
          <h2 id={anchor}>
            <a href={'#' + anchor}>{label}</a>
          </h2>
          {lists &&
            lists[i].items.map((r) => (
              <SiteLink className="api-row" href={url(r.path)} key={r.path}>
                <strong>{r.name}</strong>
                <p>{r.description}</p>
              </SiteLink>
            ))}
          {ref && (
            <>
              {anchor === 'example' && ref.example && (
                <CodeBlock code={ref.importStatement + '\n\n' + ref.example} language="tsx" />
              )}
              {(anchor === 'overloads' || anchor === 'parameters') && <Calls entry={ref} />}
              {anchor === 'members' &&
                ref.members.map((m) => (
                  <div className="api-member" key={m.name}>
                    <h3 id={m.name.toLowerCase()}>
                      <a href={'#' + m.name.toLowerCase()}>{m.name}</a>
                    </h3>
                    {m.description && <Body source={m.description} />}
                    <TypeText entry={ref} value={m.signature} />
                  </div>
                ))}
              {anchor === 'related-types' && (
                <div className="api-types">
                  {ref.related.map((r) => (
                    <SiteLink href={url(r.path)} key={r.path}>
                      {r.name}
                    </SiteLink>
                  ))}
                </div>
              )}
            </>
          )}
        </section>
      ))}
      {ref && (ref.calls.length > 0 || ref.members.length > 0 || ref.example) && (
        <Declaration entry={ref} />
      )}
      {ref?.see.map((text) => (
        <Body key={text} source={text} />
      ))}
      <div className="api-bottom">
        <SiteLink href={`/${guide}/`}>Read the guide</SiteLink>
        {ref && ref.imports.length > 1 && (
          <span>
            Also exported by{' '}
            {ref.imports.slice(1).map((other) => (
              <SiteLink href={url(packages.get(other)![1])} key={other}>
                {other}
              </SiteLink>
            ))}
          </span>
        )}
      </div>
    </>
  );
}
