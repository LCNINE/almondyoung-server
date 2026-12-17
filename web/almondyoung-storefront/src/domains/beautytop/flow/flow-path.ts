const FLOW_PATH = /^\/[^/]+\/beautytop(?:$|\/(?!opening(?:\/|$)))/

export function isBeautytopFlowPath(pathname: string | null | undefined): boolean {
  return FLOW_PATH.test(pathname ?? "")
}
