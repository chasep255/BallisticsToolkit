import * as THREE from 'three';
import
{
  Trace,
  TRACE_POINTS,
  TRACE_REACH,
  TRACE_TRAILS
}
from './Trace.js';

/**
 * ScopeOptics - what the air and the glass do to the picture.
 *
 * One pass turns the raw scene into what the shooter sees: heat shimmer carried by the
 * real wind, focus blur by distance, bullet trace, and exposure. Angles are in mils
 * with y up, so everything holds at any magnification.
 */

const MAX_SLABS = 8;

// How far the shimmer bends the picture. Real shimmer over a range like this is a few hundredths
// of a mil, about a screen pixel. This is a little more, so it reads on a monitor. Much more, in
// wide waves, looks like the ground is under water, so streaks of light and dark do the rest.
const SHIMMER_GAIN = 2.6;
const SHADE = 0.26; // How much the brightest and darkest streaks of hot air stand out
const SHADE_FULL = 0.07; // mils of bend that give a streak its full strength

// The pattern is fixed to the range, not to the scope, and measured in mils.
// Real eddies cross the view dozens of times a second, which a screen can only show as
// jitter, so they drift at a share of their true speed. Twice the wind still runs twice as fast.
const PATTERN_WIDTH = 7; // mils the pattern covers once, with streaks of 1 to 3
const PATTERN_HEIGHT = 4;
const PATTERN_DETAIL = 2; // Finest mip level used
const DRIFT_SHARE = 0.7;
const DRIFT_REACH = 400; // m, evens out how much faster near air streams past than far air
const RISE = 0.7; // m/s, warm air climbing

// Shimmer is too fine to see at low magnification. View heights in mils:
const FOV_CLEAR = 42; // None at this and wider, about 8x
const FOV_FULL = 14; // All of it at this and narrower, about 24x

export function createOpticsMaterial(sceneTexture, depthTexture, noiseTexture)
{
  const vectors = (count) => Array.from(
  {
    length: count
  }, () => new THREE.Vector4());
  return new THREE.ShaderMaterial(
  {
    defines:
    {
      BLUR_TAPS: 16,
      SLABS: MAX_SLABS
    },
    uniforms:
    {
      uPicture:
      {
        value: sceneTexture
      },
      uDepth:
      {
        value: depthTexture
      },
      uNoise:
      {
        value: noiseTexture
      },
      uNear:
      {
        value: 1
      },
      uFar:
      {
        value: 1000
      },
      uFovMil:
      {
        value: 80
      },
      uFocus:
      {
        value: 100
      },
      uBlur:
      {
        value: 1
      },
      uMirage:
      {
        value: 1
      },
      uPixels:
      {
        value: 1000
      },
      uSlabs:
      {
        value: vectors(MAX_SLABS)
      },
      uSlabGround:
      {
        value: new Float32Array(MAX_SLABS)
      },
      uTrace:
      {
        value: vectors(TRACE_POINTS)
      },
      uTrailBox:
      {
        value: vectors(TRACE_TRAILS)
      },
      uTrailRange:
      {
        value: Array.from(
        {
          length: TRACE_TRAILS
        }, () => new THREE.Vector2())
      },
      uTrailCount:
      {
        value: 0
      }
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      precision highp float;
      varying vec2 vUv;
      uniform sampler2D uPicture, uNoise;
      uniform highp sampler2D uDepth;
      uniform float uNear, uFar, uFovMil, uFocus, uBlur, uMirage, uPixels;
      uniform vec4 uSlabs[${MAX_SLABS}]; // drift x, drift y (in patterns), distance m, thickness m
      uniform float uSlabGround[${MAX_SLABS}]; // where the ground under each slab sits in the picture, mils
      uniform vec4 uTrace[${TRACE_POINTS}]; // x, y, radius, strength
      uniform vec4 uTrailBox[${TRACE_TRAILS}]; // left, bottom, right, top
      uniform vec2 uTrailRange[${TRACE_TRAILS}]; // first and last point
      uniform int uTrailCount;

      float sceneDistance(vec2 uv) {
        float z = textureLod(uDepth, uv, 0.0).r;
        return uNear * uFar / (uFar - z * (uFar - uNear));
      }

      // Filmic curve: keeps highlights from clipping and gives the darks some weight
      vec3 film(vec3 x) {
        x *= 0.88;
        return clamp(x * (2.51 * x + 0.03) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
      }

      void main() {
        vec2 m = (vUv - 0.5) * uFovMil;
        float d = sceneDistance(vUv);

        // Mirage. Each slab of air holds streaks carried by that slab's own wind, so near air
        // streams past faster than far air.
        // - Strength follows daytime turbulence, Cn2 ~ height^(-4/3): strongest where the
        //   line of sight skims hot ground.
        // - A slab bends the image by its share of the remaining path, so air beside the
        //   plate moves the plate less than the same air near the shooter.
        // - The 56 mm objective smears a slab by 56 * |1/s - 1/f| mil, so focusing short of
        //   the target brings up the shimmer in between.
        // - Whatever is well short of the focus is left alone.
        vec2 shift = vec2(0.0);
        float streaks = 0.0;
        if (uMirage > 0.0) {
          float settled = smoothstep(0.2, 0.8, d / uFocus);
          for (int i = 0; i < SLABS; i++) {
            float s = uSlabs[i].z;
            if (s >= d) break;
            float h = max((m.y - uSlabGround[i]) * 0.001 * s, 0.8);
            float cn2 = uMirage * 2.6e-13 * pow(h, -1.3333);
            float rms = settled * 1000.0 * ${SHIMMER_GAIN.toFixed(2)} * sqrt(7.6 * cn2 * uSlabs[i].w * pow(1.0 - s / d, 1.6667));
            float smear = 56.0 * abs(1.0 / s - 1.0 / uFocus);
            float lod = log2(max(max(smear, uFovMil / 1000.0) * ${(256 / PATTERN_HEIGHT).toFixed(1)}, ${(2 ** PATTERN_DETAIL).toFixed(1)}));
            vec2 q = m / vec2(${PATTERN_WIDTH.toFixed(1)}, ${PATTERN_HEIGHT.toFixed(1)}) - uSlabs[i].xy + float(i) * vec2(0.37, 0.61);
            vec2 n = (textureLod(uNoise, q, lod).rg - 0.5) / 0.17;
            shift += n * rms * vec2(0.35, 1.0);
            streaks += n.y * rms;
          }
        }

        // Trace: the pressure wake bends light along the flown path
        float vapor = 0.0;
        vec2 wake = vec2(0.0);
        for (int n = 0; n < ${TRACE_TRAILS}; n++) {
          if (n >= uTrailCount) break;
          vec4 box = uTrailBox[n];
          if (any(lessThan(m, box.xy)) || any(greaterThan(m, box.zw))) continue;
          int last = int(uTrailRange[n].y + 0.5);
          for (int i = int(uTrailRange[n].x + 0.5); i < last; i++) {
            vec4 a = uTrace[i], b = uTrace[i + 1];
            vec2 ab = b.xy - a.xy;
            float t = clamp(dot(m - a.xy, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
            vec2 off = m - (a.xy + ab * t);
            float radius = mix(a.z, b.z, t), strength = mix(a.w, b.w, t);
            float x = length(off) / radius;
            if (x < ${TRACE_REACH.toFixed(1)}) {
              float rim = smoothstep(${TRACE_REACH.toFixed(1)}, 1.0, x) * smoothstep(0.25, 0.95, x);
              wake += normalize(off + 1e-5) * radius * strength * 0.07 * (rim - 0.55 * smoothstep(0.75, 0.0, x));
              vapor = max(vapor, strength * (smoothstep(1.0, 0.0, x) * 0.40 + rim * 0.26));
            }
          }
        }

        // A ripple, never a smear: at most 0.25% of the view, however close the bullet is
        float most = 0.0025 * uFovMil;
        shift += wake * most / (most + length(wake));

        // Focus blur: dioptre error between this depth and the focus setting, capped at 1 mil
        float circle = uBlur * min(16.0 * abs(1.0 / max(d, 4.0) - 1.0 / uFocus), 1.0);
        vec2 at = vUv + shift / uFovMil;
        vec3 col = vec3(0.0);
        float px = circle / uFovMil * uPixels;
        if (px < 0.35) {
          col = textureLod(uPicture, at, 0.0).rgb;
        } else {
          float spin = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) * 6.2831853;
          for (int i = 0; i < BLUR_TAPS; i++) {
            float r = sqrt((float(i) + 0.5) / float(BLUR_TAPS)) * circle / uFovMil;
            float an = float(i) * 2.3999632 + spin;
            // Limit single glints so they do not speckle the blur
            col += min(textureLod(uPicture, at + vec2(cos(an), sin(an)) * r, 0.0).rgb, vec3(4.0));
          }
          col /= float(BLUR_TAPS);
        }
        col *= 1.0 + ${SHADE.toFixed(2)} * clamp(streaks / ${SHADE_FULL.toFixed(2)}, -1.0, 1.0);
        col += vapor * vec3(0.42, 0.45, 0.48);

        // The edge of the eyepiece is a little darker
        col *= 1.0 - 0.30 * smoothstep(0.55, 1.0, length(vUv - 0.5) * 2.0);
        gl_FragColor = vec4(film(col), 1.0);
        #include <colorspace_fragment>
      }
    `,
    transparent: true, // Keeps the drawing order on the page
    depthTest: false,
    depthWrite: false,
    toneMapped: false
  });
}

/** Keeps the moving parts of the optics material up to date for one scope */
export class ScopeOptics
{
  constructor(material, landscape, windGenerator)
  {
    this.material = material;
    this.landscape = landscape;
    this.windGenerator = windGenerator;
    this.phases = Array.from(
    {
      length: MAX_SLABS
    }, (_, i) => new THREE.Vector2(i * 0.37 % 1, i * 0.61 % 1));
    this.right = new THREE.Vector3();
    this.up = new THREE.Vector3();
    this.forward = new THREE.Vector3();
    this.point = new THREE.Vector3();
  }

  setQuality(quality)
  {
    this.material.defines.BLUR_TAPS = quality.blurTaps;
    this.material.defines.SLABS = quality.airSlabs;
    this.material.needsUpdate = true;
  }

  /**
   * @param {THREE.PerspectiveCamera} camera
   * @param {Object} state - focus (m), effects (bool), chase (bool), pixels (picture height)
   */
  update(camera, state, dt)
  {
    const u = this.material.uniforms;
    camera.updateMatrixWorld();
    const fovMil = Math.tan(camera.fov * Math.PI / 360) * 2000;
    u.uNear.value = camera.near;
    u.uFar.value = camera.far;
    u.uFovMil.value = fovMil;
    u.uFocus.value = Math.max(state.focus, 5);
    u.uPixels.value = state.pixels;
    u.uBlur.value = state.effects ? 1 : 0;
    u.uTrailCount.value = Trace.project(camera, u.uTrace.value, u.uTrailBox.value, u.uTrailRange.value, fovMil, state.chase);

    camera.matrixWorld.extractBasis(this.right, this.up, this.forward);
    this.forward.negate();
    const zoomed = THREE.MathUtils.smoothstep(1 / fovMil, 1 / FOV_CLEAR, 1 / FOV_FULL);
    if (!state.effects || zoomed === 0)
    {
      u.uMirage.value = 0;
      return;
    }

    // Air as far as the focus, or the ground being looked at, whichever is further
    const seen = this.landscape.terrain.rayDistance(camera.position, this.forward, 20, 2300) ?? 2300;
    const reach = Math.max(seen, state.focus, 60) * 1.05;
    const slabs = this.material.defines.SLABS;
    const width = reach / slabs;
    // Where the scope points, in patterns
    const aimX = Math.atan2(this.forward.x, -this.forward.z) * 1000 / PATTERN_WIDTH,
      aimY = Math.asin(this.forward.y) * 1000 / PATTERN_HEIGHT;
    let speed = 0;
    for (let i = 0; i < slabs; i++)
    {
      const s = (i + 0.5) * width;
      const p = this.point.copy(camera.position).addScaledVector(this.forward, s);
      const w = this.windGenerator.sample(p.x, p.y, p.z);
      const across = w.x * this.right.x + w.y * this.right.y + w.z * this.right.z;
      speed += Math.hypot(w.x, w.y, w.z) / slabs;
      w.delete();
      // Warm air climbs while the wind carries it sideways
      const phase = this.phases[i];
      const milsPerMeter = DRIFT_SHARE * 1000 / (DRIFT_REACH + s);
      phase.x = (phase.x + across * milsPerMeter / PATTERN_WIDTH * dt) % 1;
      phase.y = (phase.y + RISE * milsPerMeter / PATTERN_HEIGHT * dt) % 1;
      u.uSlabs.value[i].set((phase.x - aimX) % 1, (phase.y - aimY) % 1, s, width);
      p.y = this.landscape.getHeightAt(p.x, p.z);
      p.applyMatrix4(camera.matrixWorldInverse);
      u.uSlabGround.value[i] = p.y / Math.max(1, -p.z) * 1000;
    }
    // Strong wind mixes the hot layer away. The shimmer goes with the square root of this.
    u.uMirage.value = zoomed ** 2 / (1 + (speed / 5.5) ** 2);
  }
}
