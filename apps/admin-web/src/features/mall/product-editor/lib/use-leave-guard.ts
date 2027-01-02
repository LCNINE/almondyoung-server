'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  LEAVE_FALLBACK_MS,
  chooseNavigation,
  createBackGuard,
  isSameAddress,
  navigateTo,
  registerNavigationGuard,
  routeLinkClick,
} from '@/lib/navigation-guard';

export type LeaveGuard = {
  asking: boolean;
  ask: (go: () => void) => void;
  stay: () => void;
  leave: () => void;
  pass: (go: () => boolean) => void;
};

export function useLeaveGuard(
  blocked: boolean,
  fallbackHref: string
): LeaveGuard {
  const router = useRouter();
  const [go, setGo] = useState<(() => void) | null>(null);
  const latest = useRef({ blocked, router, fallbackHref });
  const leaving = useRef(false);
  const backGuard = useRef<ReturnType<typeof createBackGuard> | null>(null);
  const armed = useRef(false);
  const passing = useRef<(() => void) | null>(null);

  function ask(next: () => void) {
    setGo(() => next);
  }

  useLayoutEffect(() => {
    latest.current = { blocked, router, fallbackHref };
  });

  useEffect(() => {
    const shouldAsk = () => latest.current.blocked && !leaving.current;
    let timer: number | undefined;

    function goBack() {
      backGuard.current?.release();
      backGuard.current?.sync(false);
      timer = window.setTimeout(
        () => latest.current.router.replace(latest.current.fallbackHref),
        LEAVE_FALLBACK_MS
      );
      window.history.go(-2);
    }

    const guard = createBackGuard({
      history: window.history,
      href: () => window.location.href,
      confirm: () => {
        if (!shouldAsk()) {
          return true;
        }

        ask(goBack);

        return false;
      },
      discard: () => undefined,
      fallback: () =>
        latest.current.router.replace(latest.current.fallbackHref),
      setTimer: (run, ms) => {
        const id = window.setTimeout(run, ms);

        return () => window.clearTimeout(id);
      },
    });
    backGuard.current = guard;

    if (chooseNavigation(window.history.state) === 'replace') {
      armed.current = true;
      guard.sync(true);
    }

    function onClick(event: MouseEvent) {
      const link =
        event.target instanceof Element
          ? event.target.closest<HTMLAnchorElement>('a[href]')
          : null;

      if (!link || event.button !== 0 || link.hasAttribute('download')) {
        return;
      }

      const url = new URL(link.href, window.location.href);
      const action = routeLinkClick({
        insidePreview: false,
        dirty: shouldAsk(),
        sameOrigin: url.origin === window.location.origin,
        samePage: isSameAddress(url),
        modified:
          event.metaKey || event.ctrlKey || event.shiftKey || event.altKey,
        newTab: link.target !== '' && link.target !== '_self',
      });

      if (action === 'confirm') {
        event.preventDefault();
        event.stopPropagation();
        ask(() =>
          navigateTo(
            latest.current.router,
            `${url.pathname}${url.search}${url.hash}`
          )
        );
      }
    }

    function onUnload(event: BeforeUnloadEvent) {
      guard.left();
      window.clearTimeout(timer);

      if (shouldAsk()) {
        event.preventDefault();
      }
    }

    function onPopState() {
      window.clearTimeout(timer);
      guard.onPopState();
    }

    const unregister = registerNavigationGuard((next) => {
      if (shouldAsk()) {
        ask(next);
      } else {
        next();
      }
    });

    document.addEventListener('click', onClick, true);
    window.addEventListener('beforeunload', onUnload);
    window.addEventListener('popstate', onPopState);

    return () => {
      unregister();
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('beforeunload', onUnload);
      window.removeEventListener('popstate', onPopState);

      if (passing.current) {
        window.removeEventListener('popstate', passing.current);
        passing.current = null;
      }

      window.clearTimeout(timer);
      guard.dispose();
      backGuard.current = null;
      armed.current = false;
    };
  }, []);

  useEffect(() => {
    leaving.current = false;

    if (blocked && !armed.current) {
      armed.current = true;
      backGuard.current?.sync(true);
    }
  }, [blocked]);

  function pass(next: () => boolean) {
    if (chooseNavigation(window.history.state) === 'push') {
      next();

      return;
    }

    passing.current = () => {
      passing.current = null;

      if (!next()) {
        backGuard.current?.sync(true);
      }
    };
    window.addEventListener('popstate', passing.current, { once: true });
    backGuard.current?.sync(false);
  }

  return {
    asking: go !== null,
    ask,
    stay: () => setGo(null),
    leave: () => {
      leaving.current = true;
      setGo(null);
      go?.();
    },
    pass,
  };
}
