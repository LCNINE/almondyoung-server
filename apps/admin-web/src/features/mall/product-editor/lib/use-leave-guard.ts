'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

export type LeaveGuard = {
  asking: boolean;
  ask: (href: string) => void;
  stay: () => void;
  leave: () => void;
};

function findInAppHref(event: MouseEvent): string | null {
  const link =
    event.target instanceof Element
      ? event.target.closest<HTMLAnchorElement>('a[href]')
      : null;
  const opensElsewhere =
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey;

  if (!link || opensElsewhere || link.hasAttribute('download')) {
    return null;
  }

  const url = new URL(link.href, window.location.href);
  const samePage =
    url.pathname === window.location.pathname &&
    url.search === window.location.search;

  if (
    (link.target && link.target !== '_self') ||
    url.origin !== window.location.origin ||
    samePage
  ) {
    return null;
  }

  return `${url.pathname}${url.search}${url.hash}`;
}

export function useLeaveGuard(shouldWarn: () => boolean): LeaveGuard {
  const router = useRouter();
  const [href, setHref] = useState<string | null>(null);
  const latest = useRef(shouldWarn);

  useLayoutEffect(() => {
    latest.current = shouldWarn;
  });

  useEffect(() => {
    function onUnload(event: BeforeUnloadEvent) {
      if (latest.current()) {
        event.preventDefault();
      }
    }

    function onClick(event: MouseEvent) {
      const target = findInAppHref(event);

      if (target && latest.current()) {
        event.preventDefault();
        event.stopPropagation();
        setHref(target);
      }
    }

    window.addEventListener('beforeunload', onUnload);
    document.addEventListener('click', onClick, true);

    return () => {
      window.removeEventListener('beforeunload', onUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, []);

  return {
    asking: href !== null,
    ask: setHref,
    stay: () => setHref(null),
    leave: () => {
      if (href) {
        router.push(href);
      }

      setHref(null);
    },
  };
}
