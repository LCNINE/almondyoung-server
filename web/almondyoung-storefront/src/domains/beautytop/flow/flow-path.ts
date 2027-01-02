const FLOW_PATH = /^\/[^/]+\/beautytop(?:$|\/)/

export function isBeautytopFlowPath(pathname: string | null | undefined): boolean {
  return FLOW_PATH.test(pathname ?? "")
}
