/** Where the request came from, by Cloudflare's reckoning (ADR-016). Unknown in local runs. */
export function requestCountry(request: Request): string | undefined {
  const { cf } = request;
  return cf && 'country' in cf && typeof cf.country === 'string' ? cf.country : undefined;
}
