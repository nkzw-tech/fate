import { Box, CopyButton, Holo, ProjectCard, SegmentedControl } from '@nkzw/design';
import { CodeBlock } from '@nkzw/design/code-block';
import { Grid } from '@nkzw/design/layout';
import { SlidersHorizontalIcon } from '@phosphor-icons/react/SlidersHorizontal';
import { Link } from '@void/react';
import { useState } from 'react';
import Site, { github, Logo } from '../src/Site.tsx';
import { commands, agentPrompt } from '../src/stack.ts';

const examples = {
  Component: `function PostCard({ post }: Props) {
  const data = useView(PostView, post);
  const { title, author, likes } = data;
  return <p>{author.name} · {title} · {likes}</p>;
}`,
  View: `const PostView = view<Post>()({
  title: true,
  likes: true,
  author: { name: true },
});`,
};
function Folds() {
  return (
    <svg
      aria-hidden="true"
      className="folds"
      fill="none"
      preserveAspectRatio="none"
      viewBox="0 0 720 200"
    >
      <linearGradient id="fate-folds">
        <stop stopColor="#348efa" stopOpacity="0" />
        <stop offset=".32" stopColor="#726bff" />
        <stop offset=".55" stopColor="#7decff" />
        <stop offset=".69" stopColor="#9082ff" />
        <stop offset=".83" stopColor="#ffabe9" />
        <stop offset="1" stopColor="#7861ff" />
      </linearGradient>
      <g stroke="url(#fate-folds)">
        {Array.from({ length: 48 }, (_, i) => (
          <path
            d={`M0 ${180 + 2 * i} C200 ${40 + 4 * i} 240 ${280 - i * 8} 430 ${106 + i} S640 ${-60 + i * 6} 760 ${40 - i * 3.4}`}
            key={i}
            opacity={(0.35 + 0.3 * Math.cos(i / 4)).toFixed(3)}
          />
        ))}
      </g>
    </svg>
  );
}

export default function Home() {
  const [tab, setTab] = useState<keyof typeof examples>('View');
  return (
    <Site>
      <main className="home">
        <section className="hero">
          <div>
            <h1 id="hero-title">
              <Logo />
            </h1>
            <p>A modern data client for the web.</p>
            <div className="actions">
              <Link
                className="nkzw-button"
                data-size="large"
                href="/guide/getting-started/"
                prefetch="hover"
              >
                Get started
              </Link>
              <Link
                className="nkzw-button"
                data-size="large"
                href="/guide/why-fate/"
                prefetch="hover"
              >
                Why fate?
              </Link>
            </div>
          </div>
          <div className="example">
            <CodeBlock code={examples[tab]} language="tsx" />
            <SegmentedControl
              label="Example"
              onChange={(value) => setTab(value as keyof typeof examples)}
              options={['View', 'Component'].map((value) => ({ label: value, value }))}
              value={tab}
            />
          </div>
        </section>
        <Grid columns={2}>
          <Box as="section" className="setup">
            <h2>Create a project</h2>
            <p>
              Start with <a href="https://viteplus.dev/guide/">Vite+</a> and Node.js 24 or newer.
              Choose React, Vue or Effect UI.
            </p>
            <div className="command">
              <code>{commands}</code>
              <CopyButton text={commands}>Copy commands</CopyButton>
            </div>
          </Box>
          <Box as="section" className="setup">
            <h2>Set up with an agent</h2>
            <p>
              Copy a prompt to have your coding agent create a full-stack React app with fate and
              Void, run the checks and start the development server.
            </p>
            <div className="actions">
              <CopyButton text={agentPrompt}>Copy prompt</CopyButton>
              <a href={github + '/tree/main/packages/create-fate'}>Explore templates</a>
            </div>
          </Box>
        </Grid>
        <section id="stack">
          <h2 id="stack-title">
            Explore the <i>fate</i> stack
          </h2>
          <Grid columns={3}>
            <ProjectCard
              className="project-fate"
              href="/guide/why-fate/"
              renderLink={({ children }) => <Link href="/guide/why-fate/">{children}</Link>}
              title={<Logo />}
              titleAs="h3"
            >
              A modern data client for the web.
              <Folds />
            </ProjectCard>
            <ProjectCard
              className="project-apollo"
              href="https://design.nakazawa.tech"
              icon={<img alt="" height={32} src="/projects/apollo.svg" width={32} />}
              title={<Holo>Apollo</Holo>}
              titleAs="h3"
            >
              A design system for apps, interactive reports and mockups.
            </ProjectCard>
            <ProjectCard
              className="project-void"
              href="https://void.cloud"
              icon={<img alt="" height={32} src="/projects/void.svg" width={32} />}
              title={<Holo>Void</Holo>}
              titleAs="h3"
            >
              A full-stack framework for building and deploying apps to Cloudflare.
            </ProjectCard>
          </Grid>
          <Grid columns={2}>
            <ProjectCard
              className="project-fbtee"
              href="https://fbtee.dev"
              icon={<img alt="" height={32} src="/projects/fbtee.svg" width={32} />}
              title={<Holo>fbtee</Holo>}
              titleAs="h3"
            >
              An internationalization framework for JavaScript and React.
            </ProjectCard>
            <ProjectCard
              className="project-oxlint"
              href="https://github.com/nkzw-tech/oxlint-config"
              icon={<SlidersHorizontalIcon aria-hidden size={32} weight="duotone" />}
              title={<Holo>@nkzw/oxlint-config</Holo>}
              titleAs="h3"
            >
              Shared lint rules for Oxlint.
            </ProjectCard>
          </Grid>
        </section>
      </main>
    </Site>
  );
}
