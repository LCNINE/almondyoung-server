const SIDEBAR_CLOSED_PATHS = ['/order/stall-board'];

export function sidebarOpenOnEntry(pathname: string): boolean {
  return !SIDEBAR_CLOSED_PATHS.some((p) => pathname.startsWith(p));
}
