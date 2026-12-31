import { Holo } from '@nkzw/design';
import { Footer, Header } from '@nkzw/design/site';
import { Link, type LinkProps } from '@void/react';
import { useSyncExternalStore, type ReactNode } from 'react';
import '@nkzw/design/apollo.css';
import '@nkzw/design/site.css';
import '@nkzw/design/nakazawa.css';
import './site.css';

const motion = globalThis.matchMedia?.('(prefers-reduced-motion: no-preference)');
const subscribeToMotion = (notify: () => void) => {
  motion?.addEventListener('change', notify);
  return () => motion?.removeEventListener('change', notify);
};

export const canAnimate = () => motion?.matches ?? false;

export function SiteLink(props: LinkProps) {
  const animate = useSyncExternalStore(subscribeToMotion, canAnimate, () => false);
  return <Link {...props} prefetch="hover" viewTransition={animate} />;
}

export const github = 'https://github.com/nkzw-tech/fate';
export function Logo() {
  return (
    <picture className="logo">
      <source media="(prefers-color-scheme: dark)" srcSet="/fate-logo-dark.svg" />
      <img alt="fate" height="110" src="/fate-logo.svg" width="204" />
    </picture>
  );
}
export default function Site({ active, children }: { active?: string; children: ReactNode }) {
  return (
    <div className="site" data-density="compact" data-nkzw="auto">
      <Header
        actions={
          <a className="version" href={github + '/releases'}>
            v{import.meta.env.FATE_VERSION}
          </a>
        }
        brand={
          <SiteLink href="/">
            <Logo />
          </SiteLink>
        }
        github={github}
      >
        <SiteLink
          aria-current={active === 'Guide' || active === 'Integrations' ? 'page' : undefined}
          href="/guide/why-fate/"
        >
          Guide
        </SiteLink>
        <SiteLink aria-current={active === 'API' ? 'page' : undefined} href="/api/">
          API
        </SiteLink>
        <SiteLink
          aria-current={active === 'Blog' ? 'page' : undefined}
          href="/posts/whats-new-in-fate-2.0/"
        >
          Blog
        </SiteLink>
      </Header>
      {children}
      <Footer
        brand={
          <a className="nkzw-nakazawa" href="https://nakazawa.tech">
            <Holo variant="opal">Nakazawa Tech</Holo>
          </a>
        }
        github={github}
      >
        <a href={github + '/releases'}>Releases</a>
        <a href={github + '/issues'}>Issues</a>
        <a href={github + '/blob/main/CONTRIBUTING.md'}>Contributing</a>
      </Footer>
    </div>
  );
}
