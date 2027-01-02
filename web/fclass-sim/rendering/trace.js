// trace.js - Bullet trace: the pressure wake a bullet leaves in the air, seen through the scopes.
//
// The bullet drops a trail of points that drift on the wind and fade. A pass over the finished scope
// picture bends light along that trail, which is what trace is. The steel sim draws it the same way.

import * as THREE from 'three';
import ResourceManager from '../resources/manager.js';
import { sampleWindAtThreeJsPosition } from '../core/btk.js';

const METERS_PER_YARD = 0.9144;
const YARDS_PER_SECOND_PER_MPH = 1760 / 3600;
const TYPICAL_DIAMETER = 0.264; // inches
const LIFE_S = 0.7;
const FADE_S = 0.19; // The wake loses most of its strength in this time
// Limits on how wide the wake looks, as shares of the picture height. Looking nearly straight down
// the path, its true width would bend half the view.
const THINNEST = 0.0038;
const WIDEST = 0.0105;
const POINTS = 24; // As many as the shader takes
const REACH = 1.6; // The ripple ends this many radii from the path
const CHURN_WIDTH = 3; // mils one tile of eddies covers

/** The wake of the bullet in the air */
export class BulletTrace
{
  constructor(windGenerator, diameterInches, speedOfSoundFps)
  {
    this.windGenerator = windGenerator;
    this.speedOfSound = speedOfSoundFps;
    const wide = THREE.MathUtils.clamp(diameterInches / TYPICAL_DIAMETER, 0.6, 3);
    this.wide = wide ** 0.6;
    this.strong = wide ** 0.5;
    this.trail = []; // Oldest first
  }

  /**
   * Note where the bullet was `age` seconds ago
   * @param {Object} position - yards, in the world
   * @param {number} speed - fps. The wake turns faint once the bullet drops below the speed of sound
   */
  add(position, speed, age)
  {
    const { x, y, z } = position;
    const wind = sampleWindAtThreeJsPosition(this.windGenerator, x, y, z);
    const shock = THREE.MathUtils.smoothstep(speed / this.speedOfSound, 1, 1.15);
    this.trail.push({ x, y, z, wind, age, strong: Math.min(1.35, this.strong * (0.2 + 0.8 * shock)) });
  }

  update(dt)
  {
    const drift = YARDS_PER_SECOND_PER_MPH * dt;
    for (const p of this.trail)
    {
      p.age += dt;
      p.x += p.wind.x * drift;
      p.y += p.wind.y * drift;
      p.z += p.wind.z * drift;
    }
    while (this.trail.length > 0 && this.trail[0].age > LIFE_S) this.trail.shift();
  }

  clear()
  {
    this.trail.length = 0;
  }

  /** Nothing in the air to draw */
  get isEmpty()
  {
    return this.trail.length < 2;
  }

  /**
   * Fill the shader's points for one camera
   * @param {THREE.Vector4[]} points - x, y and radius in mils, and strength
   * @param {THREE.Vector4} box - What the trail covers, in mils: left, bottom, right, top
   * @param {number} fovMil - Picture height in mils
   * @returns {number} Points used
   */
  project(camera, points, box, fovMil)
  {
    const { trail, wide } = this;
    const wanted = Math.min(POINTS, trail.length);
    const newest = trail[trail.length - 1].age;
    const flying = newest < 0.03;
    let count = 0;
    box.set(Infinity, Infinity, -Infinity, -Infinity);
    for (let i = 0; i < wanted; i++)
    {
      // Evenly spread, always ending on the newest point
      const p = trail[trail.length - 1 - Math.round((wanted - 1 - i) * (trail.length - 1) / (wanted - 1))];
      const v = this.point.set(p.x, p.y, p.z).applyMatrix4(camera.matrixWorldInverse);
      const depth = -v.z * METERS_PER_YARD;
      if (depth < 1) continue;
      const x = v.x / -v.z * 1000,
        y = v.y / -v.z * 1000;
      // The wake swells a little as it ages
      const radius = THREE.MathUtils.clamp((0.055 + 0.11 * p.age) * wide / depth * 1000, fovMil * THINNEST * wide, fovMil * WIDEST * wide);
      // The shock wave right at the bullet bends light the most
      const shock = flying ? 1 + 0.6 * Math.exp(-(p.age - newest) / 0.018) : 1;
      const ramp = THREE.MathUtils.clamp((depth - 40) / 90, 0, 1);
      points[count++].set(x, y, radius, Math.exp(-p.age / FADE_S) * ramp * shock * p.strong);
      const reach = radius * REACH;
      box.set(Math.min(box.x, x - reach), Math.min(box.y, y - reach), Math.max(box.z, x + reach), Math.max(box.w, y + reach));
    }
    return count;
  }

  point = new THREE.Vector3();
}

/** Bends one scope's finished picture along the wake */
export class WakePass
{
  constructor(renderer)
  {
    this.renderer = renderer;
    this.forward = new THREE.Vector3();
    this.material = new THREE.ShaderMaterial(
    {
      uniforms:
      {
        uPicture: { value: null },
        uNoise: { value: ResourceManager.textures.getTexture('range_noise') },
        uFovMil: { value: 1 },
        uTrace: { value: Array.from({ length: POINTS }, () => new THREE.Vector4()) },
        uBox: { value: new THREE.Vector4() },
        uCount: { value: 0 },
        uAim: { value: new THREE.Vector2() }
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
        uniform float uFovMil;
        uniform vec4 uTrace[${POINTS}]; // x, y, radius, strength
        uniform vec4 uBox; // left, bottom, right, top
        uniform int uCount;
        uniform vec2 uAim; // Where the scope points, mils, wrapped to the eddy tile

        void main() {
          vec2 m = (vUv - 0.5) * uFovMil;
          float vapor = 0.0, total = 0.0;
          vec2 wake = vec2(0.0);
          if (all(greaterThan(m, uBox.xy)) && all(lessThan(m, uBox.zw))) {
            // Small eddies, fixed to the air and not to the scope
            vec2 churn = (textureLod(uNoise, (m + uAim) / ${CHURN_WIDTH.toFixed(1)}, 0.0).rg - 0.5) / 0.17;
            // Seen nearly end-on, many stretches of the wake cover the same spot. Averaging them, led by
            // the strongest, keeps it a thin streak. Adding them up would make the middle of the view swell.
            for (int i = 0; i < ${POINTS - 1}; i++) {
              if (i + 1 >= uCount) break;
              vec4 a = uTrace[i], b = uTrace[i + 1];
              vec2 ab = b.xy - a.xy;
              float t = clamp(dot(m - a.xy, ab) / max(dot(ab, ab), 1e-6), 0.0, 1.0);
              vec2 off = m - (a.xy + ab * t);
              float radius = mix(a.z, b.z, t), strength = mix(a.w, b.w, t);
              float x = length(off) / radius;
              if (x < ${REACH.toFixed(1)}) {
                float side = (1.0 - smoothstep(1.0, ${REACH.toFixed(1)}, x)) * smoothstep(0.25, 0.95, x);
                float core = 1.0 - smoothstep(0.0, 1.0, x);
                float weight = strength * strength * (side + core) + 1e-5;
                // A thin streak needs a sharper bend to show at all
                wake += weight * (radius + 0.0022 * uFovMil) * strength * (off / (length(off) + 1e-4) * (0.80 * side - 0.48 * core) + churn * 0.20 * (core + 0.5 * side));
                total += weight;
                vapor = max(vapor, strength * (core * 0.32 + side * 0.11) * (1.0 + 0.22 * clamp(churn.y, -1.5, 1.5)));
              }
            }
          }
          if (total > 0.0) wake /= total;
          // A ripple, never a smear: at most 0.45% of the view, however close the bullet is
          float most = 0.0045 * uFovMil;
          wake *= most / (most + length(wake));
          gl_FragColor = texture2D(uPicture, vUv + wake / uFovMil);
          gl_FragColor.rgb += vapor * vec3(0.42, 0.45, 0.48);
        }
      `,
      depthTest: false,
      depthWrite: false
    });
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.material);
    this.scene = new THREE.Scene();
    this.scene.add(this.quad);
  }

  /**
   * @param {BulletTrace} trace
   * @param {THREE.PerspectiveCamera} camera - The scope's
   * @param {THREE.Texture} picture - What the scope sees
   * @param {THREE.WebGLRenderTarget} target - Where the bent picture goes
   */
  apply(trace, camera, picture, target)
  {
    const u = this.material.uniforms;
    const fovMil = Math.tan(camera.fov * Math.PI / 360) * 2000;
    camera.updateMatrixWorld();
    u.uCount.value = trace.project(camera, u.uTrace.value, u.uBox.value, fovMil);
    u.uFovMil.value = fovMil;
    u.uPicture.value = picture;
    camera.getWorldDirection(this.forward);
    u.uAim.value.set(Math.atan2(this.forward.x, -this.forward.z) * 1000 % CHURN_WIDTH, Math.asin(this.forward.y) * 1000 % CHURN_WIDTH);
    this.renderer.setRenderTarget(target);
    this.renderer.render(this.scene, this.camera);
  }

  dispose()
  {
    this.quad.geometry.dispose();
    this.material.dispose();
  }
}
