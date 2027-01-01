/**
 * PlateBreak - the sound of a steel plate going to pieces, made anew for each one.
 *
 * The plate starts to clang, and the clang tears off as the cracks reach the edges. A few pieces
 * knock about after that. Tones are scattered or shaken by noise, or the steel would play a tune.
 */

const RATE = 32000; // Hz
const SECONDS = 1.1;
const TORN = 0.13; // s until the cracks are through

const between = (a, b) => a + (b - a) * Math.random();

/** Share of the way a one pole filter at some frequency moves in one sample */
const poleAt = (hz) => 1 - Math.exp(-2 * Math.PI * hz / RATE);

/** Noise between two frequencies, dying away */
function burst(out, { at = 0, over, under, loud, fall })
{
  const keep = poleAt(under),
    sink = poleAt(over),
    from = Math.round(at * RATE),
    end = Math.min(out.length - from, Math.round(7 * fall * RATE)),
    level = loud / Math.sqrt(keep); // As loud however dull it is
  let one = 0,
    two = 0,
    low = 0;
  for (let i = 0; i < end; i++)
  {
    one += keep * (Math.random() * 2 - 1 - one);
    two += keep * (one - two);
    low += sink * (two - low);
    out[from + i] += level * Math.min(1, i / (0.0005 * RATE)) * Math.exp(-i / (fall * RATE)) * (two - low);
  }
}

/** One tone, dying away */
function ring(out, hz, loud, fall)
{
  // Each sample turns and shrinks the one before it, far cheaper than a sine apiece
  const turn = 2 * Math.PI * hz / RATE,
    shrink = Math.exp(-1 / (fall * RATE)),
    c = shrink * Math.cos(turn),
    d = shrink * Math.sin(turn),
    phase = 2 * Math.PI * Math.random(),
    rise = 0.0004 * RATE,
    end = Math.min(out.length, Math.round(6 * fall * RATE));
  let x = loud * Math.cos(phase),
    y = loud * Math.sin(phase);
  for (let i = 0; i < end; i++)
  {
    out[i] += i < rise ? y * i / rise : y;
    const next = x * c - y * d;
    y = x * d + y * c;
    x = next;
  }
}

/** A jagged piece knocking on something. big 1 = the size of a fist. */
function shard(out, at, big, loud)
{
  burst(out, { at, over: 900 / big, under: 7500, loud: 1.3 * loud, fall: 0.004 });
  const tones = new Float32Array(Math.round(0.35 * RATE)),
    count = 20;
  for (let i = 0; i < count; i++)
  {
    ring(tones, (800 + 5600 * ((i + Math.random()) / count) ** 1.3) / big ** 0.7, loud * between(0.05, 0.17), between(0.016, 0.052) * big ** 0.4);
  }
  // Shaken by noise, which blurs the tones into a clatter
  const keep = poleAt(420),
    from = Math.round(at * RATE);
  let one = 0,
    two = 0;
  for (let i = 0; i < tones.length && from + i < out.length; i++)
  {
    one += keep * (Math.random() * 2 - 1 - one);
    two += keep * (one - two);
    out[from + i] += tones[i] * (0.12 + 11 * two);
  }
}

/** @returns {AudioBuffer} A foot wide plate breaking up, close by */
export function makePlateBreak()
{
  const buffer = new AudioBuffer({ length: Math.round(SECONDS * RATE), sampleRate: RATE, numberOfChannels: 1 });
  const out = buffer.getChannelData(0);

  // The clang, torn off
  const count = 70;
  for (let i = 0; i < count; i++)
  {
    ring(out, 210 * 36 ** ((i + Math.random()) / count), 1.5 * between(0.05, 0.17) * (i < 8 ? 0.6 : 1), between(0.07, 0.2) / (1 + 0.012 * i));
  }
  for (let i = Math.round(TORN * RATE); i < out.length; i++) out[i] *= Math.exp(-(i / RATE - TORN) / 0.022);

  // The blow, and the weight of the plate behind it
  burst(out, { over: 700, under: 11000, loud: 2, fall: 0.006 });
  burst(out, { over: 220, under: 2000, loud: 2.2, fall: 0.045 });
  let phase = 0;
  for (let i = 0; i < 0.75 * RATE; i++)
  {
    const t = i / RATE;
    phase += 2 * Math.PI * (48 + 92 * Math.exp(-t / 0.03)) / RATE;
    out[i] += 1.05 * Math.min(1, t / 0.002) * Math.exp(-t / 0.11) * Math.sin(phase);
  }

  // The cracks running: a crowd of snaps, most of them early
  for (let i = 0; i < 34; i++)
  {
    const late = Math.random() ** 1.6;
    burst(out,
    {
      at: TORN - 0.03 + 0.09 * late,
      over: between(700, 1800),
      under: between(4500, 10000),
      loud: 1.6 * (1 - 0.75 * late) * between(0.3, 1),
      fall: between(0.0015, 0.006)
    });
  }
  burst(out, { at: TORN, over: 200, under: 2500, loud: 1.3, fall: 0.03 });
  for (let i = 0; i < 6; i++) shard(out, TORN + 0.5 * Math.random() ** 1.4, between(1, 2.2), between(0.3, 0.6));

  // Pushed hard, as loud steel sounds
  const peak = out.reduce((most, x) => Math.max(most, Math.abs(x)), 0),
    fade = 0.045 * RATE;
  for (let i = 0; i < out.length; i++) out[i] = 0.965 * Math.tanh(2.4 * out[i] / peak) * Math.min(1, (out.length - i) / fade);
  return buffer;
}
