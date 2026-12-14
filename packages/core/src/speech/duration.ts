/**
 * How long a recording plays, read from its own bytes (ARCHITECTURE §9, Voice). Speech-to-text
 * is charged by the second of audio, and a file's size says little about its length: a hostile
 * client could fit twenty minutes into a megabyte. So the server measures every recording before
 * any provider hears it, and counts that length against the person's daily allowance.
 *
 * The length comes from the audio, not only from timestamps the client wrote:
 * - Opus (WebM from Chrome, Edge and Android; Ogg from Firefox; MP4 from Chrome): the first byte
 *   of each packet says how long it plays (RFC 6716 §3.1).
 * - AAC (MP4 from Safari): each packet is 1,024 samples, at the rate the audio's own
 *   configuration states.
 * The container's timestamps count too, and the longer of the two is the answer. A file this
 * can't read (another codec, lacing, several tracks, or damage) has no length, and is refused.
 */

export type AudioContainer = 'webm' | 'ogg' | 'mp4';

export interface AudioDuration {
  readonly container: AudioContainer;
  readonly codec: 'opus' | 'aac';
  /** How long it plays, in seconds. */
  readonly seconds: number;
}

/** The container a declared type names: `audio/webm;codecs=opus` is WebM. */
export function audioContainer(mimeType: string): AudioContainer | undefined {
  const base = (mimeType.split(';')[0] ?? '').trim().toLowerCase();
  if (base === 'audio/webm') return 'webm';
  if (base === 'audio/ogg') return 'ogg';
  if (base === 'audio/mp4' || base === 'audio/x-m4a') return 'mp4';
  return undefined;
}

/**
 * The length of the recording these bytes hold, in the container its type declares; undefined
 * when they aren't a recording of that kind this can measure.
 */
export function audioDuration(bytes: Uint8Array, mimeType: string): AudioDuration | undefined {
  const container = audioContainer(mimeType);
  let found: Omit<AudioDuration, 'container'> | undefined;
  if (container === 'webm') found = webm(bytes);
  if (container === 'ogg') found = ogg(bytes);
  if (container === 'mp4') found = mp4(bytes);
  if (!container || !found || !Number.isFinite(found.seconds) || found.seconds <= 0) {
    return undefined;
  }
  return { container, ...found };
}

// ── Opus packets ────────────────────────────────────────────────────────────────────────────

/** Frame lengths by configuration (RFC 6716, Table 2), in milliseconds. */
function opusFrameMs(config: number): number {
  if (config < 12) return [10, 20, 40, 60][config % 4] ?? 0; // SILK
  if (config < 16) return [10, 20][config % 2] ?? 0; // Hybrid
  return [2.5, 5, 10, 20][config % 4] ?? 0; // CELT
}

/**
 * How long one Opus packet plays, in milliseconds, from its table-of-contents byte; undefined
 * for a packet that isn't valid. An empty packet plays for nothing.
 */
export function opusPacketMs(packet: Uint8Array): number | undefined {
  const toc = packet[0];
  if (toc === undefined) return 0;
  const code = toc & 0x03;
  let frames = 1;
  if (code === 1 || code === 2) frames = 2;
  if (code === 3) {
    const count = packet[1];
    if (count === undefined) return undefined;
    frames = count & 0x3f;
  }
  const ms = opusFrameMs(toc >> 3) * frames;
  // At most 120 ms a packet; a packet of no frames is invalid.
  return ms > 0 && ms <= 120 ? ms : undefined;
}

// ── Reading bytes ───────────────────────────────────────────────────────────────────────────

function uint(bytes: Uint8Array, at: number, length: number): number {
  let value = 0;
  for (let index = 0; index < length; index += 1) value = value * 256 + (bytes[at + index] ?? 0);
  return value;
}

function uintLe(bytes: Uint8Array, at: number, length: number): number {
  let value = 0;
  for (let index = length - 1; index >= 0; index -= 1) {
    value = value * 256 + (bytes[at + index] ?? 0);
  }
  return value;
}

function ascii(bytes: Uint8Array, at: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(at, at + length));
}

// ── WebM (Matroska) ─────────────────────────────────────────────────────────────────────────

const EBML_HEADER = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const CLUSTER = 0x1f43b675;
const INFO = 0x1549a966;
const TRACKS = 0x1654ae6b;
const TRACK_ENTRY = 0xae;
const BLOCK_GROUP = 0xa0;
/** Elements read by going inside them, whatever their size says (a recorder leaves it unknown). */
const MASTERS = new Set([SEGMENT, CLUSTER, INFO, TRACKS, TRACK_ENTRY, BLOCK_GROUP]);

interface Vint {
  readonly value: number;
  readonly length: number;
  /** All value bits set: the size isn't known (a live recording's segment and clusters). */
  readonly unknown: boolean;
}

/** An EBML variable-length integer: its length is the count of leading zero bits, plus one. */
function vint(bytes: Uint8Array, at: number, keepMarker: boolean): Vint | undefined {
  const first = bytes[at];
  if (first === undefined || first === 0) return undefined;
  let length = 1;
  while (!(first & (0x80 >> (length - 1)))) length += 1;
  if (at + length > bytes.length) return undefined;
  const marker = 0x80 >> (length - 1);
  let value = keepMarker ? first : first & (marker - 1);
  let allOnes = (first & (marker - 1)) === marker - 1;
  for (let index = 1; index < length; index += 1) {
    const byte = bytes[at + index] ?? 0;
    value = value * 256 + byte;
    if (byte !== 0xff) allOnes = false;
  }
  return { value, length, unknown: !keepMarker && allOnes };
}

function webm(bytes: Uint8Array): Omit<AudioDuration, 'container'> | undefined {
  let at = 0;
  let codec: string | undefined;
  let tracks = 0;
  let scale = 1_000_000; // nanoseconds per timecode unit, unless the file says otherwise
  let cluster = 0;
  let first: number | undefined;
  let last = 0;
  let lastMs = 0;
  let packetMs = 0;
  let sawHeader = false;

  while (at < bytes.length) {
    const id = vint(bytes, at, true);
    if (!id || id.length > 4) return undefined;
    const size = vint(bytes, at + id.length, false);
    if (!size) return undefined;
    const body = at + id.length + size.length;
    const end = body + size.value;

    if (!sawHeader) {
      // A WebM file starts with its EBML header; nothing else is read as one.
      if (id.value !== EBML_HEADER || size.unknown) return undefined;
      sawHeader = true;
      at = end;
      continue;
    }
    if (MASTERS.has(id.value)) {
      if (id.value === TRACK_ENTRY) tracks += 1;
      at = body;
      continue;
    }
    if (size.unknown) return undefined;
    // A recording cut short ends inside its last element: what came before still counts.
    if (end > bytes.length) break;

    switch (id.value) {
      case 0x2ad7b1: // TimecodeScale
        scale = uint(bytes, body, size.value);
        break;
      case 0x86: // CodecID
        codec = ascii(bytes, body, size.value);
        break;
      case 0xe7: // a cluster's Timecode
        cluster = uint(bytes, body, size.value);
        break;
      case 0xa3: // SimpleBlock
      case 0xa1: {
        // Block: the track number, a signed 16-bit time from the cluster's, flags, the frame.
        const track = vint(bytes, body, false);
        if (!track) return undefined;
        const flags = bytes[body + track.length + 2] ?? 0;
        if ((flags & 0x06) !== 0) return undefined; // laced: several frames, not read here
        const time = cluster + ((uint(bytes, body + track.length, 2) << 16) >> 16);
        const ms = opusPacketMs(bytes.subarray(body + track.length + 3, end));
        if (ms === undefined) return undefined;
        packetMs += ms;
        first = Math.min(first ?? time, time);
        if (time >= last) {
          last = time;
          lastMs = ms;
        }
        break;
      }
      default:
        break;
    }
    at = end;
  }
  if (codec !== 'A_OPUS' || tracks !== 1 || first === undefined || scale <= 0) return undefined;
  const stamped = ((last - first) * scale) / 1e9 + lastMs / 1000;
  return { codec: 'opus', seconds: Math.max(stamped, packetMs / 1000) };
}

// ── Ogg ─────────────────────────────────────────────────────────────────────────────────────

function ogg(bytes: Uint8Array): Omit<AudioDuration, 'container'> | undefined {
  let at = 0;
  let serial: number | undefined;
  let granule = 0;
  let preSkip = 0;
  let packets = 0;
  let packetMs = 0;
  let packet: Uint8Array[] = [];

  const finish = (): boolean => {
    const whole = new Uint8Array(packet.reduce((sum, part) => sum + part.length, 0));
    let offset = 0;
    for (const part of packet) {
      whole.set(part, offset);
      offset += part.length;
    }
    packet = [];
    packets += 1;
    if (packets === 1) {
      // OpusHead: its signature, version, channels, then the samples to skip at the start.
      if (ascii(whole, 0, 8) !== 'OpusHead') return false;
      preSkip = uintLe(whole, 10, 2);
      return true;
    }
    if (packets === 2) return ascii(whole, 0, 8) === 'OpusTags';
    const ms = opusPacketMs(whole);
    if (ms === undefined) return false;
    packetMs += ms;
    return true;
  };

  while (at < bytes.length) {
    if (ascii(bytes, at, 4) !== 'OggS' || at + 27 > bytes.length) return undefined;
    const pageSerial = uintLe(bytes, at + 14, 4);
    serial ??= pageSerial;
    if (pageSerial !== serial) return undefined; // one stream only
    const position = uintLe(bytes, at + 6, 6); // the low 48 bits: years of audio
    const segments = bytes[at + 26] ?? 0;
    const table = at + 27;
    let data = table + segments;
    if (data > bytes.length) return undefined;
    for (let index = 0; index < segments; index += 1) {
      const length = bytes[table + index] ?? 0;
      if (data + length > bytes.length) return undefined;
      packet.push(bytes.subarray(data, data + length));
      data += length;
      // A segment shorter than 255 bytes ends its packet.
      if (length < 255 && !finish()) return undefined;
    }
    // -1 (all ones) means no packet ends on this page.
    const none = bytes.subarray(at + 6, at + 14).every((byte) => byte === 0xff);
    if (!none) granule = Math.max(granule, position);
    at = data;
  }
  if (packets < 3) return undefined;
  const stamped = (granule - preSkip) / 48_000;
  return { codec: 'opus', seconds: Math.max(stamped, packetMs / 1000 - preSkip / 48_000) };
}

// ── MP4 ─────────────────────────────────────────────────────────────────────────────────────

interface Box {
  readonly type: string;
  readonly start: number;
  readonly body: number;
  readonly end: number;
}

function boxes(bytes: Uint8Array, from: number, to: number): Box[] | undefined {
  const found: Box[] = [];
  let at = from;
  while (at + 8 <= to) {
    let size = uint(bytes, at, 4);
    const type = ascii(bytes, at + 4, 4);
    let header = 8;
    if (size === 1) {
      size = uint(bytes, at + 8, 8);
      header = 16;
    } else if (size === 0) {
      size = to - at;
    }
    if (size < header || at + size > to) return undefined;
    found.push({ type, start: at, body: at + header, end: at + size });
    at += size;
  }
  return found;
}

function child(bytes: Uint8Array, parent: Box | undefined, type: string): Box | undefined {
  if (!parent) return undefined;
  return boxes(bytes, parent.body, parent.end)?.find((box) => box.type === type);
}

/** Sample rates by AAC's frequency index (ISO/IEC 14496-3). */
const AAC_RATES = [
  96_000, 88_200, 64_000, 48_000, 44_100, 32_000, 24_000, 22_050, 16_000, 12_000, 11_025, 8_000,
  7_350,
];

/** An MPEG-4 descriptor's tag, its size (in up to four 7-bit bytes) and where its body starts. */
function descriptor(bytes: Uint8Array, at: number): { tag: number; size: number; body: number } {
  let size = 0;
  let index = at + 1;
  for (let read = 0; read < 4; read += 1) {
    const byte = bytes[index] ?? 0;
    index += 1;
    size = size * 128 + (byte & 0x7f);
    if (!(byte & 0x80)) break;
  }
  return { tag: bytes[at] ?? 0, size, body: index };
}

/** The AAC sample rate an `esds` box's decoder configuration states. */
function aacRate(bytes: Uint8Array, esds: Box): number | undefined {
  // ES descriptor (tag 3): its id, flags and any optional fields, then the decoder config.
  const es = descriptor(bytes, esds.body + 4);
  if (es.tag !== 3) return undefined;
  const flags = bytes[es.body + 2] ?? 0;
  let at = es.body + 3;
  if (flags & 0x80) at += 2;
  if (flags & 0x40) at += 1 + (bytes[at] ?? 0);
  if (flags & 0x20) at += 2;
  const config = descriptor(bytes, at);
  if (config.tag !== 4) return undefined;
  const specific = descriptor(bytes, config.body + 13);
  if (specific.tag !== 5) return undefined;
  // AudioSpecificConfig: 5 bits of object type (31: 6 more), then the frequency index.
  let bit = specific.body * 8;
  const bits = (count: number) => {
    let value = 0;
    for (let index = 0; index < count; index += 1, bit += 1) {
      value = value * 2 + (((bytes[bit >> 3] ?? 0) >> (7 - (bit & 7))) & 1);
    }
    return value;
  };
  if (bits(5) === 31) bits(6);
  const index = bits(4);
  return index === 15 ? bits(24) : AAC_RATES[index];
}

function mp4(bytes: Uint8Array): Omit<AudioDuration, 'container'> | undefined {
  const top = boxes(bytes, 0, bytes.length);
  if (top?.[0]?.type !== 'ftyp') return undefined;
  const moov = top.find((box) => box.type === 'moov');
  const traks = moov ? (boxes(bytes, moov.body, moov.end) ?? []) : [];
  const trak = traks.filter((box) => box.type === 'trak');
  if (trak.length !== 1) return undefined;
  const mdia = child(bytes, trak[0], 'mdia');
  const mdhd = child(bytes, mdia, 'mdhd');
  const stbl = child(bytes, child(bytes, mdia, 'minf'), 'stbl');
  const stsd = child(bytes, stbl, 'stsd');
  if (!mdhd || !stbl || !stsd) return undefined;
  const timescale = uint(bytes, mdhd.body + ((bytes[mdhd.body] ?? 0) === 1 ? 20 : 12), 4);
  // The sample entry: past stsd's version, flags and count; an audio entry's fields are 28 bytes.
  const entry = boxes(bytes, stsd.body + 8, stsd.end)?.[0];
  if (!entry || timescale <= 0) return undefined;
  let codec: 'opus' | 'aac';
  let rate = 0;
  if (entry.type === 'Opus') {
    codec = 'opus';
  } else if (entry.type === 'mp4a') {
    codec = 'aac';
    const esds = boxes(bytes, entry.body + 28, entry.end)?.find((box) => box.type === 'esds');
    rate = esds ? (aacRate(bytes, esds) ?? 0) : 0;
    if (rate < 7_350 || rate > 96_000) return undefined;
  } else {
    return undefined;
  }

  // Samples written up front (a file saved whole): their count and durations.
  let units = 0;
  let samples = 0;
  const stts = child(bytes, stbl, 'stts');
  if (stts) {
    const count = uint(bytes, stts.body + 4, 4);
    for (let index = 0; index < count; index += 1) {
      const at = stts.body + 8 + index * 8;
      if (at + 8 > stts.end) return undefined;
      samples += uint(bytes, at, 4);
      units += uint(bytes, at, 4) * uint(bytes, at + 4, 4);
    }
  }
  // An Opus packet's length is read from the packet, which only fragments locate here.
  if (codec === 'opus' && samples > 0) return undefined;

  const trex = child(bytes, child(bytes, moov, 'mvex'), 'trex');
  const trexDuration = trex ? uint(bytes, trex.body + 12, 4) : 0;
  const trexSize = trex ? uint(bytes, trex.body + 16, 4) : 0;
  let packetMs = 0;
  for (const moof of top.filter((box) => box.type === 'moof')) {
    for (const traf of (boxes(bytes, moof.body, moof.end) ?? []).filter((b) => b.type === 'traf')) {
      const tfhd = child(bytes, traf, 'tfhd');
      if (!tfhd) return undefined;
      const tfFlags = uint(bytes, tfhd.body + 1, 3);
      let at = tfhd.body + 8;
      let base = moof.start;
      if (tfFlags & 0x01) {
        base = uint(bytes, at, 8);
        at += 8;
      }
      if (tfFlags & 0x02) at += 4;
      let defaultDuration = trexDuration;
      let defaultSize = trexSize;
      if (tfFlags & 0x08) {
        defaultDuration = uint(bytes, at, 4);
        at += 4;
      }
      if (tfFlags & 0x10) defaultSize = uint(bytes, at, 4);

      let offset = base;
      for (const trun of (boxes(bytes, traf.body, traf.end) ?? []).filter(
        (b) => b.type === 'trun',
      )) {
        const flags = uint(bytes, trun.body + 1, 3);
        const count = uint(bytes, trun.body + 4, 4);
        let field = trun.body + 8;
        if (flags & 0x01) {
          offset = base + (uint(bytes, field, 4) | 0); // signed
          field += 4;
        }
        if (flags & 0x04) field += 4;
        const each = 4 * [0x100, 0x200, 0x400, 0x800].filter((flag) => (flags & flag) !== 0).length;
        if (field + count * each > trun.end) return undefined;
        for (let index = 0; index < count; index += 1) {
          let duration = defaultDuration;
          let size = defaultSize;
          if (flags & 0x100) {
            duration = uint(bytes, field, 4);
            field += 4;
          }
          if (flags & 0x200) {
            size = uint(bytes, field, 4);
            field += 4;
          }
          if (flags & 0x400) field += 4;
          if (flags & 0x800) field += 4;
          units += duration;
          samples += 1;
          if (codec === 'opus') {
            if (offset + size > bytes.length) return undefined;
            const ms = opusPacketMs(bytes.subarray(offset, offset + size));
            if (ms === undefined) return undefined;
            packetMs += ms;
          }
          offset += size;
        }
      }
    }
  }
  if (samples === 0) return undefined;
  const stamped = units / timescale;
  const played = codec === 'aac' ? (samples * 1024) / rate : packetMs / 1000;
  return { codec, seconds: Math.max(stamped, played) };
}
