import { Box, CopyButton, Holo, ProjectCard } from '@nkzw/design';
import { Grid } from '@nkzw/design/layout';
import { SlidersHorizontalIcon } from '@phosphor-icons/react/SlidersHorizontal';
import Site, { github, Logo, SiteLink } from '../src/Site.tsx';
import { commands, agentPrompt } from '../src/stack.ts';
import { SharedPost, TourSections, useTour } from '../src/tour/Tour.tsx';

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
  const tour = useTour();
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
              <SiteLink className="nkzw-button" data-size="large" href="/guide/getting-started/">
                Get started
              </SiteLink>
              <SiteLink className="nkzw-button" data-size="large" href="/guide/why-fate/">
                <span>
                  Why <i>fate</i>?
                </span>
              </SiteLink>
            </div>
          </div>
          <SharedPost tour={tour} />
        </section>
        <TourSections tour={tour} />
        <Grid columns={2}>
          <Box as="section" className="setup">
            <h2>Create a project</h2>
            <p>
              Use <a href="https://viteplus.dev/guide/">Vite+</a> to create a new <i>fate</i> app
              with React, Vue or Effect UI. You’ll need Node.js 24 or newer.
            </p>
            <div className="command">
              <code>{commands}</code>
              <CopyButton text={commands}>Copy commands</CopyButton>
            </div>
          </Box>
          <Box as="section" className="setup">
            <h2>Set up with an agent</h2>
            <p>
              Give this prompt to your coding agent to create a React app with <i>fate</i> and Void,
              run the tests and start the development server.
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
              renderLink={({ children }) => <SiteLink href="/guide/why-fate/">{children}</SiteLink>}
              title={<Logo />}
              titleAs="h3"
            >
              Fetch and update data in React, Vue and Effect UI.
              <Folds />
            </ProjectCard>
            <ProjectCard
              className="project-apollo"
              href="https://design.nakazawa.tech"
              icon={<img alt="" height={32} src="/projects/apollo.svg" width={32} />}
              title={<Holo>Apollo</Holo>}
              titleAs="h3"
            >
              Build your app with the same components we use on this site.
            </ProjectCard>
            <ProjectCard
              className="project-void"
              href="https://void.cloud"
              icon={<img alt="" height={32} src="/projects/void.svg" width={32} />}
              title={<Holo>Void</Holo>}
              titleAs="h3"
            >
              Build a full-stack app and deploy it to Cloudflare.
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
              Translate your JavaScript and React apps.
            </ProjectCard>
            <ProjectCard
              className="project-oxlint"
              href="https://github.com/nkzw-tech/oxlint-config"
              icon={<SlidersHorizontalIcon aria-hidden size={32} weight="duotone" />}
              title={<Holo>@nkzw/oxlint-config</Holo>}
              titleAs="h3"
            >
              Use the same Oxlint rules we use to build <i>fate</i>.
            </ProjectCard>
          </Grid>
        </section>
      </main>
    </Site>
  );
}
