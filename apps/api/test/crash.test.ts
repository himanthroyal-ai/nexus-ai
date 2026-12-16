import { INTERNAL_ERROR_MESSAGE } from '@nexus/core';
import type { StreamEvent } from '@nexus/shared';
import { describe, expect, it, vi } from 'vitest';
import type { TurnRecord } from '../src/db/system-repo';
import { closeCrashedTurn } from '../src/turn/crash';
import type { EventSink } from '../src/turn/events';

const TURN = { ownerId: 'user-1', assistantId: 'a2', traceId: 'trace-1', startedAt: 1_000 };

function sink() {
  const sent: StreamEvent[] = [];
  let open = true;
  const events: EventSink = {
    send(...more) {
      if (open) sent.push(...more);
    },
    close() {
      open = false;
    },
    get open() {
      return open;
    },
  };
  return { events, sent, isOpen: () => open };
}

describe('closeCrashedTurn', () => {
  it('says so in the stream, ends it, and closes the answer as failed', async () => {
    const saved: { ownerId: string; assistantId: string; record: TurnRecord }[] = [];
    const system = {
      finalizeTurn(ownerId: string, assistantId: string, record: TurnRecord) {
        saved.push({ ownerId, assistantId, record });
        return Promise.resolve('saved' as const);
      },
    };
    const stream = sink();

    await closeCrashedTurn(system, TURN, stream.events, () => 4_000);

    expect(stream.sent).toEqual([
      {
        type: 'error',
        error: {
          code: 'internal',
          message: INTERNAL_ERROR_MESSAGE,
          traceId: 'trace-1',
          retryable: true,
        },
      },
      { type: 'done', status: 'error' },
    ]);
    expect(stream.isOpen()).toBe(false);
    expect(saved).toEqual([
      {
        ownerId: 'user-1',
        assistantId: 'a2',
        record: {
          content: '',
          status: 'error',
          inputTokens: 0,
          outputTokens: 0,
          latencyMs: 3_000,
          traceId: 'trace-1',
          outcome: 'error',
          errorCode: 'internal',
        },
      },
    ]);
  });

  it('leaves an answer the turn had closed as it was', async () => {
    const info = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const system = { finalizeTurn: () => Promise.resolve('already_closed' as const) };
    await closeCrashedTurn(system, TURN, sink().events);
    expect(info.mock.calls.map((call) => JSON.stringify(call[0]))).toContainEqual(
      expect.stringContaining('crashed_turn_already_closed'),
    );
  });

  it('logs an answer it could not close, and still ends the stream', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const system = { finalizeTurn: () => Promise.reject(new Error('database down')) };
    const stream = sink();
    await expect(closeCrashedTurn(system, TURN, stream.events)).resolves.toBeUndefined();
    expect(stream.sent.at(-1)).toEqual({ type: 'done', status: 'error' });
    expect(stream.isOpen()).toBe(false);
    const logged = error.mock.calls.map((call) => JSON.stringify(call[0]));
    expect(logged).toContainEqual(expect.stringContaining('crashed_turn_not_closed'));
    expect(logged.join('\n')).not.toContain('user-1');
  });
});
