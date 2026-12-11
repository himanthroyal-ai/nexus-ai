import { createSseParser, encodeSseEvent } from '@nexus/shared';
import { exportJWK, generateKeyPair, importJWK, jwtVerify, SignJWT } from 'jose';
import { bench, describe } from 'vitest';

/** Local (Node) reference numbers for the same work the spike Worker measures in production. */
function upstreamChunks(tokens: number, chunkSize = 512): string[] {
  let text = '';
  for (let i = 0; i < tokens; i++) {
    const chunk = {
      id: 'chatcmpl-spike',
      object: 'chat.completion.chunk',
      created: 0,
      model: 'spike-model',
      choices: [{ index: 0, delta: { content: ` tok${String(i % 100)}` }, finish_reason: null }],
    };
    text += `data: ${JSON.stringify(chunk)}\n\n`;
  }
  text += 'data: [DONE]\n\n';
  const chunks: string[] = [];
  for (let i = 0; i < text.length; i += chunkSize) chunks.push(text.slice(i, i + chunkSize));
  return chunks;
}

const encoder = new TextEncoder();
function pipeline(chunks: readonly string[]): number {
  let bytes = 0;
  const parser = createSseParser((message) => {
    if (message.data === '[DONE]') return;
    const chunk = JSON.parse(message.data) as { choices?: { delta?: { content?: string } }[] };
    const text = chunk.choices?.[0]?.delta?.content;
    if (text) bytes += encoder.encode(encodeSseEvent({ type: 'delta', text })).byteLength;
  });
  for (const chunk of chunks) parser.push(chunk);
  return bytes;
}

const oneK = upstreamChunks(1000);
const fourK = upstreamChunks(4000);

describe('SSE pipeline: parse upstream + re-encode', () => {
  bench('1K tokens', () => {
    pipeline(oneK);
  });
  bench('4K tokens', () => {
    pipeline(fourK);
  });
});

const { privateKey, publicKey } = await generateKeyPair('ES256');
const key = await importJWK(await exportJWK(publicKey), 'ES256');
const token = await new SignJWT({ sub: 'spike' })
  .setProtectedHeader({ alg: 'ES256' })
  .setIssuer('nexus-spike')
  .setAudience('nexus')
  .setExpirationTime('1h')
  .sign(privateKey);

describe('ES256 JWT', () => {
  bench('verify (cached key)', async () => {
    await jwtVerify(token, key, {
      issuer: 'nexus-spike',
      audience: 'nexus',
      algorithms: ['ES256'],
    });
  });
});
