import { createApp } from './app';
import { runScheduled } from './scheduled';

export { ModelCoordinator } from './routing/coordinator';
export { TurnRunner } from './turn/runner';

const app = createApp();

export default {
  fetch: app.fetch,
  scheduled(controller, env, ctx) {
    ctx.waitUntil(runScheduled(controller.cron, env));
  },
} satisfies ExportedHandler<Cloudflare.Env>;
