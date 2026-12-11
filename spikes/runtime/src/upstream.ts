const encoder = new TextEncoder();

function clampedParam(url: URL, name: string, fallback: number, max: number): number {
  const value = Number(url.searchParams.get(name) ?? fallback);
  return Number.isFinite(value) ? Math.min(Math.max(Math.trunc(value), 1), max) : fallback;
}

function sseChunk(i: number): string {
  const chunk = {
    id: 'chatcmpl-spike',
    object: 'chat.completion.chunk',
    created: 0,
    model: 'spike-model',
    choices: [{ index: 0, delta: { content: ` tok${String(i % 100)}` }, finish_reason: null }],
  };
  return `data: ${JSON.stringify(chunk)}\n\n`;
}

/**
 * Streams an OpenAI-style chat completion of `?tokens=N` events, one token per event.
 * `?per=K` packs K events into each network chunk (default 1, the worst case); real
 * providers' bytes often arrive several events per read. Pauses about every 20 tokens.
 */
export default {
  fetch(request: Request): Response {
    const url = new URL(request.url);
    const tokens = clampedParam(url, 'tokens', 1000, 8000);
    const per = clampedParam(url, 'per', 1, 50);

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        let sincePause = 0;
        for (let i = 0; i < tokens; i += per) {
          let text = '';
          for (let j = i; j < Math.min(i + per, tokens); j++) text += sseChunk(j);
          controller.enqueue(encoder.encode(text));
          sincePause += per;
          if (sincePause >= 20) {
            sincePause = 0;
            await scheduler.wait(1);
          }
        }
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    });
    return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
  },
} satisfies ExportedHandler;
