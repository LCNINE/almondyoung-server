export function loginHref(countryCode: string, returnPath: string): string {
  return `/${countryCode}/login?redirect_to=${encodeURIComponent(`/${countryCode}${returnPath}`)}`
}

export function searchPath(q: string): string {
  return `/beautytop/search?q=${encodeURIComponent(q)}`
}
