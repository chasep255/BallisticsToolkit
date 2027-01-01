/**
 * AudioManager - Manages audio loading and playback for Steel Simulator
 * Handles Web Audio API context and buffer management, and makes the sounds that depend on the bullet
 */

import { makePlateBreak } from './PlateBreak.js';

const LOG_PREFIX = '[AudioManager]';

// Audio manifest - all audio files to load
const AUDIO_MANIFEST = {
  // Shot sounds
  long_shot:
  {
    path: '../audio/long_shot.mp3',
    type: 'oneshot'
  },

  // Scope sounds
  scope_click:
  {
    path: '../audio/scope_click.mp3',
    type: 'oneshot'
  },

  // Target hit sounds
  steel_hits:
  {
    path: '../audio/steel_hits.mp3',
    type: 'oneshot'
  },

  // Ambient sounds
  background_noise:
  {
    path: '../audio/background_noise.mp3',
    type: 'loop'
  }
};

// Layout of steel_hits.mp3, made by tools/make_steel_sounds.py: a few takes for each plate
// size, then a few of dirt, each in a slot of its own
const HIT_SIZES = [2, 3, 4, 6, 8, 12, 16, 24, 40]; // inches
const HIT_TAKES = 3;
const HIT_SLOT = 1.25; // s
const HIT_LEAD = 0.05; // s of silence before each hit
const HIT_LENGTH = 1.1; // s
const HIT_FULL = 91.44; // m, at full volume this close and nearer

/**
 * Links knocking together. Short scrapes of bright noise: anything that rings on at a clear pitch
 * sounds like a xylophone.
 * @param {...number[]} knocks - [seconds, loud] of each
 */
const clinks = (...knocks) => knocks.flatMap(([start, loud], i) => [
  { noise: 5000 + 900 * (i * 7 % 5), over: 1400 + 350 * (i * 3 % 4), loud, start, rise: 0.0005, fall: 0.005 + 0.002 * (i % 3) },
  { noise: 1700 + 300 * (i * 5 % 4), over: 500, loud: 0.5 * loud, start: start + 0.002, fall: 0.010 }
]);

/**
 * Everything else a bullet lands in, made here from noise below some frequency and falling tones,
 * all dry. loud is against the rifle, fade how fast it drops with distance.
 */
const SOFT_HITS = {
  // A wet smack
  body:
  {
    loud: 0.3,
    fade: 0.9,
    seconds: 0.2,
    parts: [
      { noise: 420, loud: 1.2, fall: 0.022, rise: 0.002 },
      { noise: 420, loud: 0.6, fall: 0.02, start: 0.045, rise: 0.008 },
      { noise: 1100, loud: 0.35, fall: 0.007 },
      { tone: 195, to: 75, loud: 0.7, fall: 0.035, rise: 0.002 }
    ]
  },
  // Turf: a dull thud and a little dirt coming down
  ground:
  {
    loud: 0.24,
    fade: 0.95,
    seconds: 0.5,
    parts: [
      { tone: 120, to: 58, loud: 0.9, fall: 0.045, rise: 0.003 },
      { noise: 380, loud: 0.9, fall: 0.045, rise: 0.003 },
      { noise: 1800, loud: 0.05, fall: 0.09, start: 0.1, rise: 0.05 }
    ]
  },
  // A bank of packed dirt: deeper, longer, and more of it runs down
  berm:
  {
    loud: 0.34,
    fade: 0.9,
    seconds: 0.8,
    parts: [
      { tone: 95, to: 44, loud: 1, fall: 0.075, rise: 0.003 },
      { noise: 260, loud: 1, fall: 0.08, rise: 0.003 },
      { noise: 1500, loud: 0.10, fall: 0.16, start: 0.1, rise: 0.08 }
    ]
  },
  // A post: a knock
  wood:
  {
    loud: 0.24,
    fade: 0.9,
    seconds: 0.18,
    parts: [
      { tone: 430, loud: 0.8, fall: 0.022 },
      { tone: 985, loud: 0.45, fall: 0.011 },
      { noise: 1500, loud: 0.7, fall: 0.006 }
    ]
  },
  // A sign board: a flat slap
  board:
  {
    loud: 0.22,
    fade: 0.9,
    seconds: 0.18,
    parts: [
      { noise: 1100, loud: 1, fall: 0.012 },
      { tone: 240, to: 190, loud: 0.5, fall: 0.03 }
    ]
  },
  // The steel tube of a rack or a flag pole, see clang()
  tube:
  {
    loud: 0.29,
    fade: 0.6
  },
  // A chain that holds: a dull clack, and links that knock together as it shakes
  chain:
  {
    loud: 0.22,
    fade: 0.6,
    seconds: 0.55,
    parts: [
      { noise: 5200, over: 900, loud: 1, fall: 0.006 },
      { noise: 1300, loud: 0.5, fall: 0.012 },
      ...clinks([0.045, 0.5], [0.083, 0.34], [0.142, 0.4], [0.171, 0.22], [0.246, 0.26], [0.338, 0.14], [0.421, 0.08])
    ]
  },
  // One that is cut: a hard crack, and the loose ends thrashing about
  snap:
  {
    loud: 0.36,
    fade: 0.55,
    seconds: 0.9,
    parts: [
      { noise: 9000, over: 1500, loud: 1.5, fall: 0.005 },
      { noise: 2200, over: 300, loud: 1.1, fall: 0.016 },
      { tone: 210, to: 120, loud: 0.35, fall: 0.02 },
      ...clinks([0.038, 0.7], [0.061, 0.45], [0.102, 0.6], [0.129, 0.3], [0.187, 0.5], [0.214, 0.36], [0.293, 0.38], [0.322, 0.2], [0.417, 0.25], [0.473, 0.12], [0.588, 0.14], [0.702, 0.07])
    ]
  }
};

const CRACK_RATE = 22050; // Hz
const CRACK_TAKES = 3;
const ECHO_FADE = 1.1; // s for the echoes to fall to about a third

export class AudioManager
{
  constructor()
  {
    this.audioContext = null;
    this.audioBuffers = new Map();
    this.activeSources = new Set();
    this.loopingSources = new Map(); // Map<soundId, {source, gainNode}>
    this.loadingProgress = 0;

    this.output = null; // Everything goes through one limiter
    this.crackWorker = null;
    this.crackTakes = []; // Sonic cracks ready to play
    this.cracks = new Set(); // Sonic cracks playing now
    this.softHits = new Map(); // By kind, see SOFT_HITS
    this.hillEcho = null; // See hills()
    this.nextBreak = null; // The sound of the next plate to break, made ahead as it takes a while

    // Pre-created gain nodes for instant playback (node pooling)
    this.gainNodePool = [];
    this.poolSize = 10; // Pre-create 10 gain nodes

    console.log(`${LOG_PREFIX} Initialized`);
  }

  /**
   * Initialize audio context (lazily, on first sound play)
   */
  initializeContext()
  {
    if (!this.audioContext)
    {
      this.audioContext = new(window.AudioContext || window.webkitAudioContext)();
      // Shot, crack and steel can all land together
      this.output = this.audioContext.createDynamicsCompressor();
      this.output.threshold.value = -4;
      this.output.knee.value = 4;
      this.output.ratio.value = 12;
      this.output.attack.value = 0.002;
      this.output.release.value = 0.12;
      this.output.connect(this.audioContext.destination);
      console.log(`${LOG_PREFIX} Audio context created (sample rate: ${this.audioContext.sampleRate}Hz)`);

      // Initialize gain node pool for low-latency playback
      this.initializeGainNodePool();
    }

    // Resume context if suspended (browser autoplay policy)
    if (this.audioContext.state === 'suspended')
    {
      this.audioContext.resume().then(() =>
      {
        console.log(`${LOG_PREFIX} Audio context resumed`);
      }).catch((error) =>
      {
        console.warn(`${LOG_PREFIX} Failed to resume audio context:`, error);
      });
    }

    return this.audioContext;
  }

  /**
   * Pre-create gain nodes for instant playback (reduces latency on mobile)
   */
  initializeGainNodePool()
  {
    if (!this.audioContext) return;

    this.gainNodePool = [];
    for (let i = 0; i < this.poolSize; i++)
    {
      const gainNode = this.audioContext.createGain();
      gainNode.connect(this.output);
      this.gainNodePool.push(gainNode);
    }

    console.log(`${LOG_PREFIX} Pre-created ${this.poolSize} gain nodes for low-latency playback`);
  }

  /**
   * Get a gain node from the pool (or create new if pool is empty)
   */
  getGainNode()
  {
    if (this.gainNodePool.length > 0)
    {
      return this.gainNodePool.pop();
    }

    // Pool exhausted, create a new one
    const gainNode = this.audioContext.createGain();
    gainNode.connect(this.output);
    return gainNode;
  }

  /**
   * Return a gain node to the pool for reuse
   */
  returnGainNode(gainNode)
  {
    if (this.gainNodePool.length < this.poolSize)
    {
      // Reset gain value and return to pool
      gainNode.gain.value = 1.0;
      this.gainNodePool.push(gainNode);
    }
    else
    {
      // Pool is full, disconnect and let it be garbage collected
      try
      {
        gainNode.disconnect();
      }
      catch (e)
      {
        // Already disconnected
      }
    }
  }

  /**
   * The rifle going off
   * @param {Object} report - From reportOf()
   */
  playShot(report)
  {
    const buffer = this.audioBuffers.get('long_shot');
    if (!buffer) return;
    const context = this.initializeContext();
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = report.rate;
    const boom = context.createBiquadFilter();
    boom.type = 'lowshelf';
    boom.frequency.value = 220;
    boom.gain.value = report.boom;
    const gain = context.createGain();
    gain.gain.setValueAtTime(report.volume, context.currentTime);
    gain.gain.setTargetAtTime(0, context.currentTime + 0.05, report.ring);
    source.connect(boom).connect(gain).connect(this.output);
    this.activeSources.add(source);
    source.onended = () =>
    {
      this.activeSources.delete(source);
      gain.disconnect();
    };
    source.start();
    source.stop(context.currentTime + 0.05 + report.ring * 7);
  }

  /** The sound of a bullet landing in something that does not ring. Each is made once. */
  softHit(context, kind)
  {
    let buffer = this.softHits.get(kind);
    if (buffer) return buffer;
    const rate = context.sampleRate;
    const { seconds, parts } = SOFT_HITS[kind];
    buffer = context.createBuffer(1, Math.round(seconds * rate), rate);
    const out = buffer.getChannelData(0);
    for (const { noise, over = 0, tone, to = tone, loud, start = 0, rise = 0.001, fall } of parts)
    {
      const keep = noise ? 1 - Math.exp(-2 * Math.PI * noise / rate) : 0;
      let one = 0,
        two = 0,
        low = 0,
        phase = 0;
      const sink = 1 - Math.exp(-2 * Math.PI * over / rate); // Takes away what is below over, Hz
      for (let i = Math.round(start * rate); i < out.length; i++)
      {
        const t = i / rate - start;
        const shape = loud * Math.min(1, t / rise) * Math.exp(-t / fall);
        if (noise)
        {
          one += keep * (Math.random() * 2 - 1 - one);
          two += keep * (one - two);
          low += sink * (two - low);
          out[i] += shape * (two - low) / Math.sqrt(keep); // As loud however dull it is
        }
        else
        {
          phase += 2 * Math.PI * (to + (tone - to) * Math.exp(-t / 0.02)) / rate;
          out[i] += shape * Math.sin(phase);
        }
      }
    }
    const end = Math.round(0.02 * rate);
    let peak = 0;
    for (let i = 0; i < out.length; i++)
    {
      out[i] *= Math.min(1, (out.length - i) / end);
      peak = Math.max(peak, Math.abs(out[i]));
    }
    for (let i = 0; i < out.length; i++) out[i] *= 0.9 / peak;
    this.softHits.set(kind, buffer);
    return buffer;
  }

  /**
   * A bullet lands
   * @param {Object} options
   * @param {string} options.kind - 'steel' or one of SOFT_HITS
   * @param {number} [options.size] - Of a steel plate, meters
   * @param {boolean} [options.broken] - The plate broke up
   * @param {number} options.distance - To the listener, meters
   * @param {Object} options.strike - From strikeOf()
   * @param {number} options.delay - Seconds until it is heard
   */
  playHit({ kind, size, broken = false, distance, strike, delay })
  {
    const context = this.initializeContext();
    const soft = SOFT_HITS[kind];
    const buffer = kind === 'tube' ? this.clang(context) : soft ? this.softHit(context, kind) : this.audioBuffers.get('steel_hits');
    if (!buffer) return;
    const inches = (size ?? 0.2) / 0.0254;
    // Real sound drops faster with distance than steel does here, but it has to be heard over the wind
    const fade = soft ? soft.fade : 0.5;
    let loud = soft ? soft.loud : 0.42 * Math.min(Math.max((inches / 12) ** 0.25, 0.7), 1.2);
    loud *= strike.loud * (HIT_FULL / Math.max(distance, HIT_FULL)) ** fade;

    if (soft)
    {
      // A bigger round into something soft makes a deeper sound
      const deep = ['tube', 'chain', 'snap'].includes(kind) ? 1 : strike.size ** -0.2;
      const source = this.playFrom(context, buffer, distance, loud, (0.92 + Math.random() * 0.16) * deep);
      if (kind === 'tube') source.out.connect(this.hills(context));
      source.start(context.currentTime + delay);
      return;
    }
    if (broken)
    {
      // Bigger plates break deeper
      const pitch = Math.min(Math.max((12 / inches) ** 0.25, 0.75), 1.35) * (0.97 + 0.06 * Math.random());
      this.playFrom(context, this.nextBreak ?? makePlateBreak(), distance, 1.25 * loud, pitch).start(context.currentTime + delay);
      this.nextBreak = null;
      this.prepareBreak();
      return;
    }
    const off = (s) => Math.abs(Math.log(inches / s));
    const row = HIT_SIZES.reduce((best, s, i) => off(s) < off(HIT_SIZES[best]) ? i : best, 0);
    // Between two recorded sizes the pitch goes with the size
    const fit = Math.min(Math.max((HIT_SIZES[row] / inches) ** 0.6, 0.8), 1.25);
    const source = this.playFrom(context, buffer, distance, loud, fit * (0.975 + Math.random() * 0.05));
    // A harder hit wakes more of the high ringing
    const bright = context.createBiquadFilter();
    bright.type = 'highshelf';
    bright.frequency.value = 1800;
    bright.gain.value = Math.min(Math.max(9 * Math.log10(strike.loud) * 2, -9), 4);
    source.out.disconnect();
    source.out.connect(bright).connect(this.output);
    const from = context.currentTime + delay;
    const slot = row * HIT_TAKES + Math.floor(Math.random() * HIT_TAKES);
    source.start(from, slot * HIT_SLOT + HIT_LEAD, HIT_LENGTH);
  }

  /** Have the sound of the next plate to break ready, made when there is time to spare */
  prepareBreak()
  {
    const make = () => this.nextBreak ??= makePlateBreak();
    if (window.requestIdleCallback) window.requestIdleCallback(make,
    {
      timeout: 3000
    });
    else setTimeout(make, 1000);
  }

  /**
   * Work out how this rifle's sonic crack sounds on this range, in the background
   * @param {Object} flight - path, land, ear and c as CrackWorker takes them
   */
  prepareCrack(flight)
  {
    this.stopCracks();
    this.crackWorker = new Worker(new URL('./CrackWorker.js',
      import.meta.url));
    this.crackWorker.onmessage = ({ data }) =>
    {
      if (data.left.length > 0)
      {
        const buffer = this.initializeContext().createBuffer(2, data.left.length, CRACK_RATE);
        buffer.copyToChannel(data.left, 0);
        buffer.copyToChannel(data.right, 1);
        this.crackTakes.push(buffer);
      }
      if (++done === CRACK_TAKES) this.crackWorker.terminate();
    };
    this.crackWorker.onerror = (error) => console.warn(`${LOG_PREFIX} No sonic crack:`, error.message);
    let done = 0;
    for (let i = 0; i < CRACK_TAKES; i++)
    {
      this.crackWorker.postMessage(
      {
        ...flight,
        land: i === 0 ? flight.land : undefined,
        rate: CRACK_RATE,
        seed: Math.floor(Math.random() * 1e9)
      });
    }
  }

  /**
   * The crack rolling away downrange, from the moment of the shot
   * @returns {Object|null} Pass to endCrack when the bullet stops or goes subsonic
   */
  playCrack()
  {
    if (this.crackTakes.length === 0) return null;
    const context = this.initializeContext();
    const source = context.createBufferSource();
    source.buffer = this.crackTakes[Math.floor(Math.random() * this.crackTakes.length)];
    source.playbackRate.value = 0.98 + Math.random() * 0.04;
    const gain = context.createGain();
    source.connect(gain).connect(this.output);
    const crack = {
      source,
      gain,
      ended: false,
      start: context.currentTime
    };
    this.cracks.add(crack);
    source.onended = () =>
    {
      this.cracks.delete(crack);
      gain.disconnect();
    };
    source.start();
    return crack;
  }

  /**
   * The bullet stopped, so no crack was made beyond there. The echoes take a while to die away.
   * @param {Object|null} crack - From playCrack
   * @param {number} heard - Seconds after the shot when the last of it reaches the listener. Echoes go on from there.
   * @param {number} fade - Seconds for those echoes to fall to about a third
   */
  endCrack(crack, heard, fade = ECHO_FADE)
  {
    if (!crack || crack.ended || !this.cracks.has(crack)) return;
    crack.ended = true;
    const from = Math.max(crack.start + heard, this.audioContext.currentTime);
    crack.gain.gain.setValueAtTime(1, from);
    crack.gain.gain.setTargetAtTime(0, from, fade);
    crack.source.stop(from + fade * 5);
  }

  /** Silence every crack and forget the takes, for a new range or rifle */
  stopCracks()
  {
    this.crackWorker?.terminate();
    this.crackWorker = null;
    this.crackTakes = [];
    for (const crack of this.cracks) crack.source.stop();
    this.cracks.clear();
  }

  /**
   * Load all audio files from manifest
   */
  async loadAll()
  {
    const entries = Object.entries(AUDIO_MANIFEST);
    const total = entries.length;

    // Check if all audio is already loaded
    const alreadyLoaded = entries.every(([id]) => this.audioBuffers.has(id));
    if (alreadyLoaded && total > 0)
    {
      // Audio already loaded, nothing to do
      return;
    }

    console.log(`${LOG_PREFIX} Loading ${total} audio files...`);
    this.prepareBreak();

    let loaded = 0;

    const loadPromises = entries.map(async ([id, config]) =>
    {
      // Skip if already loaded
      if (this.audioBuffers.has(id))
      {
        loaded++;
        return;
      }

      try
      {
        const response = await fetch(config.path);
        if (!response.ok)
        {
          throw new Error(`HTTP error! status: ${response.status}`);
        }

        const arrayBuffer = await response.arrayBuffer();

        // We need an audio context to decode, so initialize it
        const context = this.initializeContext();
        const audioBuffer = await context.decodeAudioData(arrayBuffer);

        this.audioBuffers.set(id, audioBuffer);
        loaded++;
        this.loadingProgress = loaded / total;

        console.log(`${LOG_PREFIX} Loaded ${id} (${(audioBuffer.duration).toFixed(1)}s) [${loaded}/${total}]`);
      }
      catch (error)
      {
        console.error(`${LOG_PREFIX} Failed to load ${id}:`, error);
        loaded++;
        this.loadingProgress = loaded / total;
      }
    });

    await Promise.all(loadPromises);
    console.log(`${LOG_PREFIX} All audio loaded successfully`);
  }

  /**
   * Play a sound by ID (immediate playback)
   * @param {string} id - Sound ID from manifest
   * @param {Object} options - Playback options {volume}
   * @returns {AudioBufferSourceNode|null} The audio source node
   */
  playSound(id, options = {})
  {
    const buffer = this.audioBuffers.get(id);
    if (!buffer)
    {
      console.warn(`${LOG_PREFIX} Audio buffer not found: ${id}`);
      return null;
    }

    const context = this.initializeContext();

    try
    {
      const source = context.createBufferSource();
      source.buffer = buffer;

      // Use pooled gain node for lower latency
      const gainNode = this.getGainNode();
      gainNode.gain.value = options.volume !== undefined ? options.volume : 1.0;
      source.connect(gainNode);

      // Track active source
      this.activeSources.add(source);

      // Auto-cleanup when sound ends
      source.onended = () =>
      {
        this.activeSources.delete(source);
        try
        {
          source.disconnect();
          this.returnGainNode(gainNode); // Return gain node to pool
        }
        catch (e)
        {
          // Already disconnected
        }
      };

      // Ensure context is running before playback (should be running after background loop starts)
      // Resume asynchronously if suspended - this should be rare after user interaction
      if (context.state === 'suspended')
      {
        context.resume().catch(e => console.warn(`${LOG_PREFIX} Failed to resume context:`, e));
      }

      // Start immediately at current time for minimal latency
      source.start(context.currentTime);
      return source;
    }
    catch (error)
    {
      console.error(`${LOG_PREFIX} Failed to play sound ${id}:`, error);
      return null;
    }
  }

  /**
   * A bullet on a hollow steel tube, made anew for each hit. The tube bends end to end, which is low,
   * and its wall goes oval, a crowd of tones from 3 kHz up. Which of them wake depends on where it was
   * hit, and none stands out, so it clangs instead of chiming.
   */
  clang(context)
  {
    const rate = context.sampleRate;
    const buffer = context.createBuffer(1, Math.round(0.8 * rate), rate);
    const out = buffer.getChannelData(0);
    const between = (a, b) => a + (b - a) * Math.random();

    // The knock itself
    const keep = 1 - Math.exp(-2 * Math.PI * 5000 / rate),
      sink = 1 - Math.exp(-2 * Math.PI * 500 / rate);
    let one = 0,
      two = 0,
      low = 0;
    for (let i = 0; i < 0.07 * rate; i++)
    {
      one += keep * (Math.random() * 2 - 1 - one);
      two += keep * (one - two);
      low += sink * (two - low);
      out[i] += 0.9 * Math.min(1, i / (0.0005 * rate)) * Math.exp(-i / (0.008 * rate)) * (two - low) / Math.sqrt(keep);
    }

    const ring = (hz, loud, fall) =>
    {
      // Each sample turns and shrinks the one before it, far cheaper than a sine apiece
      const turn = 2 * Math.PI * hz / rate,
        shrink = Math.exp(-1 / (fall * rate)),
        c = shrink * Math.cos(turn),
        d = shrink * Math.sin(turn),
        phase = 2 * Math.PI * Math.random(),
        end = Math.min(out.length, Math.round(7 * fall * rate)),
        rise = 0.0004 * rate;
      let x = loud * Math.cos(phase),
        y = loud * Math.sin(phase);
      for (let i = 0; i < end; i++)
      {
        out[i] += i < rise ? y * i / rise : y;
        const next = x * c - y * d;
        y = x * d + y * c;
        x = next;
      }
    };
    for (let n = 2; n < 13; n++) ring(23.4 * (n + 0.5) ** 2 * between(0.97, 1.03), between(0.05, 0.36) / (1 + 0.08 * n), between(0.08, 0.135) / (1 + 0.12 * n));
    for (let n = 0; n < 14; n++) ring(2940 * Math.hypot(1, 0.13 * n) * between(0.985, 1.015), between(0.035, 0.176), between(0.034, 0.073));

    const fade = Math.round(0.05 * rate);
    for (let i = 1; i <= fade; i++) out[out.length - i] *= i / fade;
    return buffer;
  }

  /** What comes back off the hills after steel tube is hit: many faint, dull copies */
  hills(context)
  {
    if (this.hillEcho) return this.hillEcho;
    const rate = context.sampleRate;
    const buffer = context.createBuffer(1, Math.round(1.2 * rate), rate);
    const out = buffer.getChannelData(0);
    const keep = 1 - Math.exp(-2 * Math.PI * 1300 / rate);
    for (let k = 0; k < 26; k++)
    {
      const late = 0.035 * k + 0.03 * Math.random();
      const loud = 0.12 * Math.exp(-late / 0.33) * (0.3 + 0.7 * Math.random()) * (Math.random() < 0.5 ? -1 : 1);
      const from = Math.round((0.17 + late) * rate);
      for (let i = 0; i < 0.002 * rate && from + i < out.length; i++) out[from + i] += loud * keep * (1 - keep) ** i;
    }
    this.hillEcho = context.createConvolver();
    this.hillEcho.normalize = false;
    this.hillEcho.buffer = buffer;
    this.hillEcho.connect(this.output);
    return this.hillEcho;
  }

  /**
   * The growl of a bullet that glanced off steel. Knocked sideways, it goes end over end and
   * flutters, falling in pitch as it slows. Made anew for each one.
   * @param {Object} options
   * @param {number} options.speed - m/s as it leaves
   * @param {number} options.size - Diameter in meters
   * @param {number} options.distance - To the listener, meters
   * @param {number} options.away - Share of its speed that is away from the listener, -1 to 1
   * @param {number} options.delay - Seconds until it is heard
   * @param {number} options.c - Speed of sound, m/s
   */
  playGrowl({ speed, size, distance, away, delay, c })
  {
    const context = this.initializeContext();
    const rate = 22050; // Hz, plenty for a growl
    const big = size / 0.0067,
      fast = Math.min(speed / 560, 1.3);
    const seconds = Math.min(1 + 0.25 * big, 1.7) * (0.7 + 0.3 * fast) * (0.9 + 0.2 * Math.random());
    const buffer = context.createBuffer(1, Math.round(seconds * rate), rate);
    const out = buffer.getChannelData(0);
    // Most fly on downrange. One that comes back or off to the side is heard a little higher.
    const shift = Math.min(Math.sqrt((1 + 0.9 * speed / c) / Math.max(1 + away * speed / c, 0.3)), 1.5);
    const hum = 1150 * big ** -0.6 * (0.75 + 0.25 * fast) * (0.9 + 0.2 * Math.random()) * shift,
      flutter = 34 * big ** -0.6 * (0.6 + 0.4 * fast) * (0.85 + 0.3 * Math.random()),
      turn = 2 * Math.PI / rate;
    let x = 1,
      y = 0, // The hum, as a point going around a circle
      c1 = 1,
      s1 = 0,
      tumble = 2 * Math.PI * Math.random(),
      shape = 0,
      keep = 0,
      sink = 0,
      one = 0,
      two = 0,
      low = 0;
    for (let i = 0; i < out.length; i++)
    {
      const u = i / out.length;
      if (i % 16 === 0)
      {
        // None of this changes fast enough to work out for every sample
        const side = 0.5 + 0.5 * Math.sin(tumble); // How far it is turned broadside
        tumble += 16 * turn * flutter * (1 - 0.55 * u);
        const pitch = hum * (1 - 0.55 * u ** 0.9) * (1 + 0.0255 * (2 * side - 1));
        c1 = Math.cos(turn * pitch);
        s1 = Math.sin(turn * pitch);
        shape = (1 - u) ** 1.7 * (0.15 + 0.85 * side ** 1.5);
        keep = 1 - Math.exp(-1.3 * turn * pitch);
        sink = 1 - Math.exp(-0.6 * turn * pitch);
      }
      const next = x * c1 - y * s1;
      y = x * s1 + y * c1;
      x = next;
      // Breath that sits around the pitch
      one += keep * (Math.random() * 2 - 1 - one);
      two += keep * (one - two);
      low += sink * (two - low);
      const breath = 1.6 * (two - low) / Math.sqrt(keep);
      // With two overtones, from the same point
      const y2 = 2 * x * y,
        x2 = x * x - y * y;
      const buzz = 0.34 * y + 0.14 * (0.92 * y2 + 0.39 * x2) + 0.07 * (0.45 * (x2 * y + y2 * x) + 0.89 * (x2 * x - y2 * y));
      out[i] = Math.min(1, i / (0.006 * rate)) * shape * (buzz * (1 + 0.6 * breath) + 0.75 * breath);
    }
    const loud = 0.85 * SOFT_HITS.tube.loud * Math.min(Math.max((speed / 560) * big ** 0.8, 0.3), 2);
    const source = this.playFrom(context, buffer, distance, loud * (HIT_FULL / Math.max(distance, HIT_FULL)) ** SOFT_HITS.tube.fade, 1);
    source.out.connect(this.hills(context));
    source.start(context.currentTime + delay + 0.012);
  }

  /** Set up a sound that comes through so many meters of air, ready to start */
  playFrom(context, buffer, distance, loud, rate)
  {
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;
    // Air takes the top off a sound: about 4 kHz left at 100 m, 1.4 kHz at 1000 m
    const air = context.createBiquadFilter();
    air.type = 'lowpass';
    air.frequency.value = Math.min(Math.max(24700 / (distance + 10) ** 0.37 - 500, 1200), 12000);
    const gain = context.createGain();
    gain.gain.value = loud;
    source.connect(air).connect(gain).connect(this.output);
    this.activeSources.add(source);
    source.onended = () =>
    {
      this.activeSources.delete(source);
      gain.disconnect();
    };
    source.out = gain;
    return source;
  }

  /**
   * Start a looping sound with volume control
   * @param {string} id - Sound ID from manifest
   * @param {number} initialVolume - Initial volume (0-1)
   */
  async startLoop(id, initialVolume = 1.0)
  {
    // Stop existing loop if playing
    this.stopLoop(id);

    const buffer = this.audioBuffers.get(id);
    if (!buffer)
    {
      console.warn(`${LOG_PREFIX} Audio buffer not found: ${id}`);
      return;
    }

    const context = this.initializeContext();

    // Ensure context is running (resume if suspended)
    if (context.state === 'suspended')
    {
      await context.resume();
    }

    try
    {
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.loop = true;
      source.loopStart = 0;
      source.loopEnd = buffer.duration;

      const gainNode = context.createGain();
      gainNode.gain.value = initialVolume;

      source.connect(gainNode);
      gainNode.connect(this.output);

      // Start playback - context should be running after user interaction (Start button)
      // Resume if suspended (shouldn't happen, but handle gracefully)
      if (context.state === 'suspended')
      {
        context.resume();
      }
      source.start(0);

      this.loopingSources.set(id,
      {
        source,
        gainNode
      });
      console.log(`${LOG_PREFIX} Started loop: ${id} (volume: ${initialVolume.toFixed(2)})`);
    }
    catch (error)
    {
      console.error(`${LOG_PREFIX} Failed to start loop ${id}:`, error);
    }
  }

  /**
   * Set volume for a looping sound
   * @param {string} id - Sound ID
   * @param {number} volume - Volume (0-1)
   */
  setLoopVolume(id, volume)
  {
    const loopData = this.loopingSources.get(id);
    if (loopData && loopData.gainNode)
    {
      const clampedVolume = Math.max(0, Math.min(1, volume));
      loopData.gainNode.gain.value = clampedVolume;
    }
  }

  /**
   * Stop a looping sound
   * @param {string} id - Sound ID
   */
  stopLoop(id)
  {
    const loopData = this.loopingSources.get(id);
    if (loopData)
    {
      try
      {
        loopData.source.stop();
        loopData.source.disconnect();
        loopData.gainNode.disconnect();
        console.log(`${LOG_PREFIX} Stopped loop: ${id}`);
      }
      catch (e)
      {
        // Already stopped
      }
      this.loopingSources.delete(id);
    }
  }

  /**
   * Dispose all audio resources
   */
  dispose()
  {
    this.stopCracks();
    console.log(`${LOG_PREFIX} Disposing (${this.activeSources.size} active, ${this.loopingSources.size} looping)`);

    // Stop all looping sources
    for (const [id, loopData] of this.loopingSources)
    {
      try
      {
        loopData.source.stop();
        loopData.source.disconnect();
        loopData.gainNode.disconnect();
      }
      catch (e)
      {
        // Already stopped
      }
    }
    this.loopingSources.clear();

    // Stop all active sources
    for (const source of this.activeSources)
    {
      try
      {
        source.stop();
        source.disconnect();
      }
      catch (e)
      {
        // Already stopped
      }
    }
    this.activeSources.clear();

    // Close audio context
    if (this.audioContext)
    {
      this.audioContext.close();
      this.audioContext = null;
      this.hillEcho = null;
    }

    this.audioBuffers.clear();
    console.log(`${LOG_PREFIX} Disposed`);
  }
}