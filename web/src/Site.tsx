import { Holo } from '@nkzw/design';
import { Footer, Header } from '@nkzw/design/site';
import { Link } from '@void/react';
import type { ReactNode } from 'react';
import '@nkzw/design/apollo.css';
import '@nkzw/design/site.css';
import '@nkzw/design/nakazawa.css';
import './site.css';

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
          <Link href="/" prefetch="hover">
            <Logo />
          </Link>
        }
        github={github}
      >
        <Link
          aria-current={active === 'Guide' || active === 'Integrations' ? 'page' : undefined}
          href="/guide/why-fate/"
          prefetch="hover"
        >
          Guide
        </Link>
        <Link aria-current={active === 'API' ? 'page' : undefined} href="/api/" prefetch="hover">
          API
        </Link>
        <Link
          aria-current={active === 'Blog' ? 'page' : undefined}
          href="/posts/whats-new-in-fate-2.0/"
          prefetch="hover"
        >
          Blog
        </Link>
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
