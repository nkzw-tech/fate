import { Holo } from '@nkzw/design';
import { Footer, Header } from '@nkzw/design/site';
import { Link, type LinkProps } from '@void/react';
import { type ReactNode, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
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
function StudioLink() {
  return (
    <a className="nkzw-nakazawa" href="https://nakazawa.tech">
      <Holo variant="opal">Nakazawa Tech</Holo>
    </a>
  );
}

function HomeBrand() {
  const dock = useRef<HTMLAnchorElement>(null);
  useLayoutEffect(() => {
    const target = dock.current!;
    const header = target.closest('header')!;
    const title = header.parentElement!.querySelector<HTMLElement>('#hero-title')!;
    const studio = header.querySelector<HTMLElement>('.nkzw-nakazawa')!;
    let distance = 0;
    let previous = -1;

    function update() {
      const offset = Math.min(distance, Math.max(0, window.scrollY));
      if (offset === previous) {
        return;
      }
      previous = offset;
      const progress = offset / distance;
      studio.style.visibility = progress >= 0.6 ? 'hidden' : '';
      header.toggleAttribute('data-docked', progress === 1);
      header.style.setProperty('--progress', String(progress));
      title.style.setProperty('--progress', String(progress));
    }

    function measure() {
      // Measure the untransformed heading. The example can change the hero's height.
      const from = title.getBoundingClientRect();
      const to = target.getBoundingClientRect();
      distance = Math.max(1, from.top + window.scrollY - to.top);
      title.style.setProperty('--shift', to.left - from.left + 'px');
      title.style.setProperty('--scale', String(to.height / from.height));
      previous = -1;
      update();
    }

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    observer.observe(title.closest('.hero')!);
    window.addEventListener('scroll', update, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener('scroll', update);
    };
  }, []);
  return (
    <>
      <StudioLink />
      <a aria-label="fate home" className="dock" href="#" ref={dock}>
        <Logo />
      </a>
    </>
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
          active ? (
            <SiteLink href="/">
              <Logo />
            </SiteLink>
          ) : (
            <HomeBrand />
          )
        }
        className={active ? undefined : 'home-header'}
        github={github}
      >
        <SiteLink aria-current={active === 'Guide' ? 'page' : undefined} href="/guide/why-fate/">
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
      <Footer brand={<StudioLink />} github={github}>
        <a href={github + '/releases'}>Releases</a>
        <a href={github + '/issues'}>Issues</a>
        <a href={github + '/blob/main/CONTRIBUTING.md'}>Contributing</a>
      </Footer>
    </div>
  );
}
