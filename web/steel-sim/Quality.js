/**
 * Quality - how much work the graphics do. None of this touches the ballistics.
 */

const LEVELS = {
  high:
  {
    supersample: 2, // Scope picture pixels per screen pixel, each way
    pixelRatio: 2, // Most device pixels to draw per CSS pixel, for the page itself
    samples: 4, // MSAA
    grass: 1, // Plant density
    brush: 1,
    treeDetail: 1,
    rocks: 1, // Share of the loose rocks on the berms
    fur: true, // On the closer prairie dogs and hogs. Also full detail on the closer zombies
    linkSides: [12, 5], // Chain link mesh: steps around the oval, sides of the wire
    terrainStep: 1, // Use every n-th ground grid line
    fineSky: true,
    shadows: true,
    blurTaps: 16,
    airSlabs: 8
  },
  medium:
  {
    supersample: 1.5,
    pixelRatio: 1.5,
    samples: 4,
    grass: 0.45,
    brush: 0.7,
    treeDetail: 0.6,
    rocks: 0.6,
    fur: true,
    linkSides: [8, 4],
    terrainStep: 1,
    fineSky: false,
    shadows: true,
    blurTaps: 12,
    airSlabs: 6
  },
  low:
  {
    supersample: 1,
    pixelRatio: 1.25,
    samples: 2,
    grass: 0.12,
    brush: 0.3,
    treeDetail: 0.28,
    rocks: 0.25,
    fur: false,
    linkSides: [6, 3],
    terrainStep: 2,
    fineSky: false,
    shadows: false,
    blurTaps: 8,
    airSlabs: 4
  }
};
// Only auto goes here, when a machine cannot keep up with low: the same scene in a softer picture
LEVELS.lower = {
  ...LEVELS.low,
  supersample: 0.75,
  pixelRatio: 1,
  samples: 0,
  grass: 0.07
};
LEVELS.lowest = {
  ...LEVELS.lower,
  supersample: 0.55,
  grass: 0.04,
  brush: 0,
  rocks: 0,
  fur: false,
  blurTaps: 6,
  airSlabs: 3
};
const ORDER = ['high', 'medium', 'low', 'lower', 'lowest'];

// Auto steps down when the frame rate stays under this
const MIN_FPS = 42;
const WINDOW_S = 2.0;
const SETTLE_S = 1.5; // Ignore the hitch right after starting or switching

export class QualityManager
{
  // What auto settled on, kept across restarts so it does not have to find out again
  static autoLevel = null;

  /**
   * @param {string} setting - 'auto', 'high', 'medium' or 'low'
   * @param {function(Object)} onChange - Called with the new level's values
   */
  constructor(setting, onChange)
  {
    this.onChange = onChange;
    this.setting = 'auto';
    this.name = null;
    this.reset();
    this.choose(setting);
  }

  get level()
  {
    return LEVELS[this.name];
  }

  choose(setting)
  {
    this.setting = setting === 'auto' || LEVELS[setting] ? setting : 'auto';
    if (this.setting === 'auto' && !QualityManager.autoLevel) QualityManager.autoLevel = QualityManager.guess();
    this.apply(this.setting === 'auto' ? QualityManager.autoLevel : this.setting);
  }

  apply(name)
  {
    this.reset();
    if (name === this.name) return;
    const first = this.name === null;
    this.name = name;
    console.log(`[Quality] ${name}${this.setting === 'auto' ? ' (auto)' : ''}`);
    if (!first) this.onChange(this.level);
  }

  reset()
  {
    this.elapsed = -SETTLE_S;
    this.frames = 0;
  }

  /** Starting point for auto, from what the browser says about the machine */
  static guess()
  {
    let gpu = '';
    try
    {
      const gl = document.createElement('canvas').getContext('webgl2');
      const info = gl.getExtension('WEBGL_debug_renderer_info');
      gpu = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
      gl.getExtension('WEBGL_lose_context')?.loseContext();
    }
    catch (e)
    {
      return 'low';
    }
    if (/swiftshader|llvmpipe|software|basic render/i.test(gpu)) return 'low';
    if (/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent) || /mali|adreno|powervr/i.test(gpu)) return 'medium';
    if (/intel/i.test(gpu) && !/arc/i.test(gpu)) return 'medium';
    return 'high';
  }

  /** Call once a frame with real elapsed seconds. In auto, steps down if the machine cannot keep up. */
  frame(seconds)
  {
    if (this.setting !== 'auto' || document.hidden || seconds > 1)
    {
      this.reset();
      return;
    }
    this.elapsed += seconds;
    if (this.elapsed < 0) return;
    this.frames++;
    if (this.elapsed < WINDOW_S) return;
    const fps = this.frames / this.elapsed;
    this.elapsed = 0;
    this.frames = 0;
    const next = ORDER[ORDER.indexOf(this.name) + 1];
    if (fps < MIN_FPS && next)
    {
      console.log(`[Quality] ${fps.toFixed(0)} fps, stepping down`);
      QualityManager.autoLevel = next;
      this.apply(next);
    }
  }
}
