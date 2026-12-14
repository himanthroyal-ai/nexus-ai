import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { audioContainer, audioDuration, opusPacketMs } from '../src/speech';

/**
 * Recordings Chromium and Firefox made from their fake microphones, 3.2 seconds each
 * (MediaRecorder, 32 kbps).
 */
const fixture = (name: string) =>
  new Uint8Array(readFileSync(new URL(`./fixtures/audio/${name}`, import.meta.url)));

// ── Building test files ─────────────────────────────────────────────────────────────────────

const concat = (...parts: (Uint8Array | number[])[]) => {
  const all = parts.map((part) => Uint8Array.from(part));
  const out = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of all) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};
const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));
const be = (value: number, length: number) =>
  Array.from({ length }, (_, index) => (value >>> (8 * (length - 1 - index))) & 0xff);
const le = (value: number, length: number) =>
  Array.from({ length }, (_, index) => Math.floor(value / 256 ** index) & 0xff);

/** An EBML element: its id's bytes, then its size as an 8-byte vint (or unknown). */
const element = (id: number[], body: Uint8Array | number[] | null) =>
  body === null
    ? concat(id, [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff])
    : concat(id, [0x01, ...be(0, 3), ...be(body.length, 4)], body);

/** An Opus packet of one 20 ms CELT frame (config 31), or of `toc` given. */
const packet = (toc = 0xf8) => [toc, 0x01, 0x02, 0x03];

/** A WebM recording as MediaRecorder writes it: unknown sizes, one cluster per `clusters`. */
function webm(
  clusters: { time: number; blocks: { rel: number; packet: number[] }[] }[],
  codec = 'A_OPUS',
  laced = false,
) {
  const header = element([0x1a, 0x45, 0xdf, 0xa3], element([0x42, 0x82], ascii('webm')));
  const info = element([0x15, 0x49, 0xa9, 0x66], element([0x2a, 0xd7, 0xb1], be(1_000_000, 3)));
  const tracks = element(
    [0x16, 0x54, 0xae, 0x6b],
    element([0xae], concat(element([0xd7], [1]), element([0x86], ascii(codec)))),
  );
  const body = clusters.map((cluster) =>
    concat(
      element([0x1f, 0x43, 0xb6, 0x75], null),
      element([0xe7], be(cluster.time, 2)),
      ...cluster.blocks.map((block) =>
        element(
          [0xa3],
          concat([0x81], be(block.rel & 0xffff, 2), [laced ? 0x82 : 0x80], block.packet),
        ),
      ),
    ),
  );
  return concat(header, element([0x18, 0x53, 0x80, 0x67], null), info, tracks, ...body);
}

/** Ogg pages, each holding whole packets: OpusHead, OpusTags, then the audio. */
function ogg(packets: number[][], options: { granule?: number; serials?: number[] } = {}) {
  const head = [...ascii('OpusHead'), 1, 1, ...le(312, 2), ...le(48_000, 4), 0, 0, 0];
  const all = [head, ascii('OpusTags'), ...packets];
  return concat(
    ...all.map((data, index) => {
      const last = index === all.length - 1;
      const granule = last ? (options.granule ?? 0) : index < 2 ? 0 : -1;
      const serial = options.serials?.[index] ?? 7;
      const segments: number[] = [];
      for (let left = data.length; ; left -= 255) {
        segments.push(Math.min(left, 255));
        if (left < 255) break;
      }
      return concat(
        ascii('OggS'),
        [0, 0],
        granule === -1 ? Array<number>(8).fill(0xff) : le(granule, 8),
        le(serial, 4),
        le(index, 4),
        [0, 0, 0, 0],
        [segments.length, ...segments],
        data,
      );
    }),
  );
}

describe('the container a type names', () => {
  it('reads the type a browser gives a recording', () => {
    expect(audioContainer('audio/webm;codecs=opus')).toBe('webm');
    expect(audioContainer('Audio/OGG; codecs=opus')).toBe('ogg');
    expect(audioContainer('audio/mp4;codecs=mp4a.40.2')).toBe('mp4');
    expect(audioContainer('audio/mpeg')).toBeUndefined();
    expect(audioContainer('video/webm')).toBeUndefined();
  });
});

describe('an Opus packet’s length', () => {
  it('comes from its first byte, as RFC 6716 sets out', () => {
    expect(opusPacketMs(Uint8Array.from([0xf8]))).toBe(20); // CELT 20 ms, one frame
    expect(opusPacketMs(Uint8Array.from([0xf9]))).toBe(40); // two frames
    expect(opusPacketMs(Uint8Array.from([0x18]))).toBe(60); // SILK 60 ms
    expect(opusPacketMs(Uint8Array.from([0x19]))).toBe(120); // SILK 60 ms, two frames
    expect(opusPacketMs(Uint8Array.from([0x0b, 0x02]))).toBe(40); // SILK 20 ms, two frames
    expect(opusPacketMs(Uint8Array.from([0x83, 0x03]))).toBe(7.5); // CELT 2.5 ms × 3
    expect(opusPacketMs(new Uint8Array())).toBe(0);
  });

  it('is refused for a packet that can’t be valid', () => {
    expect(opusPacketMs(Uint8Array.from([0x1b, 0x03]))).toBeUndefined(); // 3 × 60 ms > 120 ms
    expect(opusPacketMs(Uint8Array.from([0xfb, 0x00]))).toBeUndefined(); // no frames
    expect(opusPacketMs(Uint8Array.from([0xfb]))).toBeUndefined(); // count missing
  });
});

describe('how long a recording plays', () => {
  it('measures what browsers record', () => {
    for (const [name, type, codec] of [
      ['chrome-opus.webm', 'audio/webm;codecs=opus', 'opus'],
      ['chrome-opus.mp4', 'audio/mp4;codecs=opus', 'opus'],
      ['chrome-aac.mp4', 'audio/mp4;codecs=mp4a.40.2', 'aac'],
      ['firefox-opus.webm', 'audio/webm;codecs=opus', 'opus'],
      ['firefox-opus.ogg', 'audio/ogg;codecs=opus', 'opus'],
    ] as const) {
      const found = audioDuration(fixture(name), type);
      expect(found?.codec, name).toBe(codec);
      expect(found?.seconds, name).toBeGreaterThan(3.0);
      expect(found?.seconds, name).toBeLessThan(3.4);
    }
  });

  it('only in the container its type declares', () => {
    expect(audioDuration(fixture('chrome-opus.webm'), 'audio/mp4')).toBeUndefined();
    expect(audioDuration(fixture('chrome-aac.mp4'), 'audio/webm')).toBeUndefined();
    expect(audioDuration(fixture('chrome-opus.webm'), 'audio/mpeg')).toBeUndefined();
  });

  it('counts what the packets play when the timestamps say less', () => {
    // 50 packets of 120 ms, all stamped at time 0: six seconds, not none.
    const blocks = Array.from({ length: 50 }, () => ({ rel: 0, packet: packet(0x19) }));
    expect(audioDuration(webm([{ time: 0, blocks }]), 'audio/webm')?.seconds).toBeCloseTo(6, 5);
    // And the timestamps when they say more: a cluster at 125 s.
    const stretched = webm([
      { time: 0, blocks: [{ rel: 0, packet: packet() }] },
      { time: 65_000, blocks: [{ rel: 32_000, packet: packet() }] },
    ]);
    expect(audioDuration(stretched, 'audio/webm')?.seconds).toBeCloseTo(97.02, 2);
  });

  it('reads an Ogg recording from Firefox, packets and position alike', () => {
    const packets = Array.from({ length: 100 }, () => packet());
    // 100 × 20 ms, less the 312 samples skipped at the start.
    const plain = audioDuration(ogg(packets, { granule: 96_312 }), 'audio/ogg');
    expect(plain?.seconds).toBeCloseTo(2, 3);
    // A position that claims less than the packets play doesn't shorten it.
    expect(audioDuration(ogg(packets, { granule: 1_000 }), 'audio/ogg')?.seconds).toBeCloseTo(
      2 - 312 / 48_000,
      3,
    );
    // A packet longer than one segment (255 bytes) is put back together first.
    const long = [0xf8, ...Array<number>(600).fill(7)];
    expect(audioDuration(ogg([long, long]), 'audio/ogg')?.seconds).toBeCloseTo(
      0.04 - 312 / 48_000,
      3,
    );
  });

  it('refuses what it can’t measure', () => {
    const one = [{ time: 0, blocks: [{ rel: 0, packet: packet() }] }];
    expect(audioDuration(webm(one, 'A_VORBIS'), 'audio/webm')).toBeUndefined();
    expect(audioDuration(webm(one, 'A_OPUS', true), 'audio/webm')).toBeUndefined();
    expect(audioDuration(webm([{ time: 0, blocks: [] }]), 'audio/webm')).toBeUndefined();
    const invalid = [{ time: 0, blocks: [{ rel: 0, packet: [0xfb, 0x00] }] }];
    expect(audioDuration(webm(invalid), 'audio/webm')).toBeUndefined();
    // Not a WebM file at all, or nothing.
    expect(audioDuration(Uint8Array.from(ascii('RIFF....WAVEfmt ')), 'audio/webm')).toBeUndefined();
    expect(audioDuration(new Uint8Array(), 'audio/webm')).toBeUndefined();
    // Ogg: two streams in one file, or no OpusHead.
    const two = ogg([packet()], { serials: [7, 7, 8] });
    expect(audioDuration(two, 'audio/ogg')).toBeUndefined();
    const vorbis = ogg([packet()]);
    vorbis.set(ascii('VorbisHd'), 28);
    expect(audioDuration(vorbis, 'audio/ogg')).toBeUndefined();
    // MP4: a file cut off partway through a box.
    const mp4 = fixture('chrome-aac.mp4');
    expect(audioDuration(mp4.subarray(0, 700), 'audio/mp4')).toBeUndefined();
    // An MP4 whose packets the reader can't reach (a sample entry it doesn't know).
    const unknown = fixture('chrome-opus.mp4');
    const at = Buffer.from(unknown).indexOf('Opus');
    unknown.set(ascii('fLaC'), at);
    expect(audioDuration(unknown, 'audio/mp4')).toBeUndefined();
  });

  it('keeps an AAC recording’s length to its own sample rate', () => {
    // The same packets claimed at a quarter of the rate (12 kHz) play four times as long.
    const mp4 = fixture('chrome-aac.mp4');
    const esds = Buffer.from(mp4).indexOf('esds');
    const specific = Buffer.from(mp4).indexOf(Buffer.from([0x05, 0x80]), esds);
    const config = specific + 5; // past the tag and its four-byte size
    expect(mp4[config] ?? 0).not.toBe(0);
    const before = audioDuration(mp4, 'audio/mp4')?.seconds ?? 0;
    // Frequency index 3 (48 kHz) becomes 9 (12 kHz): bits 5–8 of AudioSpecificConfig.
    const two = ((mp4[config] ?? 0) << 8) | (mp4[config + 1] ?? 0);
    const changed = (two & ~(0xf << 7)) | (9 << 7);
    mp4[config] = changed >> 8;
    mp4[config + 1] = changed & 0xff;
    const after = audioDuration(mp4, 'audio/mp4')?.seconds ?? 0;
    expect(after).toBeCloseTo(before * 4, 1);
  });
});
