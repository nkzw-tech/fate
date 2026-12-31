import { Box, CopyButton, ProjectCard, SegmentedControl } from '@nkzw/design';
import { CodeBlock } from '@nkzw/design/code-block';
import { Grid } from '@nkzw/design/layout';
import { Link } from '@void/react';
import { useState } from 'react';
import Site, { github, Logo } from '../src/Site.tsx';
import { layers, commands, agentPrompt } from '../src/stack.ts';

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
                Get started →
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
              <a href={github + '/tree/main/packages/create-fate'}>Explore templates ↗</a>
            </div>
          </Box>
        </Grid>
        <section id="stack">
          <h2 id="stack-title">
            Explore the <i>fate</i> stack
          </h2>
          {layers.map((layer, index) => (
            <section key={layer.name}>
              <h3 id={`layer-${index}`}>
                {layer.name}
                {'note' in layer && <small>{layer.note}</small>}
              </h3>
              <Grid columns={Math.min(layer.projects.length, 3) as 1 | 2 | 3}>
                {layer.projects.map((project) => (
                  <ProjectCard
                    href={project.href}
                    key={project.name}
                    motion="lift"
                    title={<span data-nkzw-accent={project.tone}>{project.name}</span>}
                    titleAs="h4"
                  >
                    {project.description}
                  </ProjectCard>
                ))}
              </Grid>
            </section>
          ))}
        </section>
      </main>
    </Site>
  );
}
