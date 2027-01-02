export class TeaserError extends Error {
  constructor(readonly status: number) {
    super(`teaser ${status}`)
  }
}

export async function fetchTeaser<T>(
  params: Record<string, string>,
  signal: AbortSignal
): Promise<T> {
  const response = await fetch(
    `/api/beautytop/teaser?${new URLSearchParams(params)}`,
    {
      signal,
      credentials: "same-origin",
      cache: "no-store",
    }
  )
  if (!response.ok) throw new TeaserError(response.status)

  return ((await response.json()) as { data: T }).data
}
