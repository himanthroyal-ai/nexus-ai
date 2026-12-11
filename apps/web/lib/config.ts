/**
 * Origin of the API. Empty in production: the UI and API are served by the same Worker.
 * `next dev` sets it via `.env.development` because the dev servers run on different ports.
 */
export const API_ORIGIN: string = process.env.NEXT_PUBLIC_API_ORIGIN ?? '';
