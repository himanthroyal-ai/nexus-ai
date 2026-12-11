import { createApp } from './app';

export { TurnRunner } from './turn/runner';

const app = createApp();

export default {
  fetch: app.fetch,
} satisfies ExportedHandler<Cloudflare.Env>;
