/**
 * AudioManager - Manages audio loading and playback for Steel Simulator
 * Handles Web Audio API context and buffer management
 * Supports immediate and scheduled/delayed sound playback
 */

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

  ricochet:
  {
    path: '../audio/ricochet.mp3',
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
    this.scheduledSources = new Set(); // Track scheduled sources for cleanup
    this.loopingSources = new Map(); // Map<soundId, {source, gainNode}>
    this.loadingProgress = 0;

    this.output = null; // Everything goes through one limiter
    this.crackWorker = null;
    this.crackTakes = []; // Sonic cracks ready to play
    this.cracks = new Set(); // Sonic cracks playing now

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
   * Play a bullet striking a steel plate or dirt
   * @param {Object} hit
   * @param {number} [hit.size] - Plate width in meters. Leave out for dirt
   * @param {number} hit.distance - Meters to the listener
   * @param {number} hit.speed - Bullet speed at impact, m/s
   * @param {number} hit.delay - Seconds until the sound arrives
   */
  playHit({ size, distance, speed, delay })
  {
    const buffer = this.audioBuffers.get('steel_hits');
    if (!buffer) return;
    const context = this.initializeContext();
    let row = HIT_SIZES.length,
      loud = 0.1,
      fade = 1.4; // Dirt is soft: hardly there past a few hundred meters
    if (size !== undefined)
    {
      const inches = size / 0.0254;
      const off = (s) => Math.abs(Math.log(inches / s));
      row = HIT_SIZES.reduce((best, s, i) => off(s) < off(HIT_SIZES[best]) ? i : best, 0);
      fade = 0.5; // Real sound drops faster than this, but distant steel has to be heard over the wind
      loud = 0.42 * Math.min(Math.max((inches / 12) ** 0.25, 0.7), 1.2);
    }
    loud *= Math.min(Math.max(speed / 600, 0.4), 1.2) * (HIT_FULL / Math.max(distance, HIT_FULL)) ** fade;

    const source = context.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = 0.975 + Math.random() * 0.05;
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
    const slot = row * HIT_TAKES + Math.floor(Math.random() * HIT_TAKES);
    source.start(context.currentTime + delay, slot * HIT_SLOT + HIT_LEAD, HIT_LENGTH);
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
   * @returns {Object|null} Pass to endCrack when the bullet stops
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
   * @param {number} heard - Seconds after the shot when the last of it reaches the listener
   */
  endCrack(crack, heard)
  {
    if (!crack || !this.cracks.has(crack)) return;
    const from = Math.max(crack.start + heard, this.audioContext.currentTime);
    crack.gain.gain.setValueAtTime(1, from);
    crack.gain.gain.setTargetAtTime(0, from, ECHO_FADE);
    crack.source.stop(from + ECHO_FADE * 5);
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
        this.scheduledSources.delete(source);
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
   * Play a sound with a delay (scheduled playback)
   * @param {string} id - Sound ID from manifest
   * @param {number} delaySeconds - Delay in seconds before playing
   * @param {Object} options - Playback options {volume}
   * @returns {AudioBufferSourceNode|null} The audio source node
   */
  playSoundDelayed(id, delaySeconds, options = {})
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

      // Track scheduled source
      this.scheduledSources.add(source);
      this.activeSources.add(source);

      // Auto-cleanup when sound ends
      source.onended = () =>
      {
        this.activeSources.delete(source);
        this.scheduledSources.delete(source);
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

      // Schedule playback at current time + delay
      const startTime = context.currentTime + delaySeconds;
      source.start(startTime);
      return source;
    }
    catch (error)
    {
      console.error(`${LOG_PREFIX} Failed to schedule sound ${id}:`, error);
      return null;
    }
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
    console.log(`${LOG_PREFIX} Disposing (${this.activeSources.size} active, ${this.scheduledSources.size} scheduled, ${this.loopingSources.size} looping)`);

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
    this.scheduledSources.clear();

    // Close audio context
    if (this.audioContext)
    {
      this.audioContext.close();
      this.audioContext = null;
    }

    this.audioBuffers.clear();
    console.log(`${LOG_PREFIX} Disposed`);
  }
}