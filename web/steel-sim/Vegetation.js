import * as THREE from 'three';
import
{
  Terrain,
  TERRAIN_GLSL,
  hash2,
  noise2
}
from './Terrain.js';
import
{
  LIGHT_GLSL,
  HAZE_GLSL,
  CLOUD_GLSL,
  WIND_GLSL,
  GRASS_TINT_GLSL,
  SUN_DIRECTION
}
from './Environment.js';

/**
 * Vegetation - grass, brush and trees, all bending with the same wind field the
 * bullets fly through.
 */

const noRaycast = () =>
{};

/** Sharpen a card's cutout so distant leaves keep their coverage under MSAA */
const CUTOUT_GLSL = `
float cutout(float alpha, vec2 uv) {
  vec2 dx = dFdx(uv) * 512.0, dy = dFdy(uv) * 512.0;
  float mip = max(0.0, 0.5 * log2(max(dot(dx, dx), dot(dy, dy))));
  alpha *= 1.0 + mip * 0.22;
  return clamp((alpha - 0.4) / max(fwidth(alpha), 0.0001) + 0.5, 0.0, 1.0);
}
`;

// ===== GRASS AND BRUSH =====

/**
 * One kind of small plant. Plants have fixed places in the world, thinning out with
 * distance. Each scope draws only the ones inside its own view, so the count stays
 * about the same at any magnification.
 */
const PLANTS = {
  grass:
  {
    texture: 'range_tuft',
    spacing: 0.42, // meters between plants up close
    fullRange: 6.2, // Spacing doubles each time distance doubles past this far, in meters times radians of view
    width: 0.62,
    height: 0.34,
    cards: 2,
    minAngle: 0.0055, // drop plants shorter than this share of the view
    flex: 0.055,
    max: 30000
  },
  brush:
  {
    texture: 'range_sage',
    spacing: 4.2,
    fullRange: 21,
    width: 1.35,
    height: 1.0,
    cards: 3,
    minAngle: 0.006,
    flex: 0.011,
    max: 3000
  }
};

const ROUND_VIEW = 0.6; // rad, how wide a view the free camera's plants are picked for
const GUST_TILE = 130; // Meters the noise covers once; gusts come out about 23 m across
const GUST_BLUR = 3; // Mip level of the noise. Its fine detail would flicker as it is carried past.

const plantVertex = `
  attribute vec4 aPlant; // x, z, turn + 10 * thinning level, size
  uniform float uFlex, uTime;
  uniform vec3 uEye;
  varying vec2 vUv;
  varying float vTip, vLight, vSun, vDepth, vFar;
  varying vec3 vTone;
  uniform sampler2D uNoise, uWind;
  ${LIGHT_GLSL}
  ${TERRAIN_GLSL}
  ${WIND_GLSL}
  ${GRASS_TINT_GLSL}
  // Gusts carried downwind, a little slower than the wind, 0 to 1. Two copies of the pattern take
  // turns: each is carried for a few seconds, then starts over while it is faded out. Never
  // multiply total time by the wind: the pattern would jump whenever the wind changed.
  float gustAt(vec2 xz, vec2 wind) {
    wind /= 1.0 + length(wind) / 5.0;
    float t = uTime / 9.0;
    float a = fract(t), b = fract(t + 0.5);
    vec2 jumpA = floor(t) * vec2(0.37, 0.61), jumpB = floor(t + 0.5) * vec2(0.71, 0.23) + 0.5;
    float first = textureLod(uNoise, (xz - wind * a * 9.0) / ${GUST_TILE.toFixed(1)} + fract(jumpA), ${GUST_BLUR.toFixed(1)}).g;
    float second = textureLod(uNoise, (xz - wind * b * 9.0) / ${GUST_TILE.toFixed(1)} + fract(jumpB), ${GUST_BLUR.toFixed(1)}).g;
    return smoothstep(0.30, 0.70, mix(first, second, abs(a * 2.0 - 1.0)));
  }
  void main() {
    vec2 xz = aPlant.xy;
    float rnd = hash12(floor(xz * 7.0));
    vec4 g = textureLod(uGround, gridUv(gridAt(xz)), 0.0);
    vec3 macro = textureLod(uNoise, xz / 210.0, 0.0).rgb;
    float wear = max(g.a, smoothstep(0.66, 0.84, macro.b) * 0.5);
    #ifdef BRUSH
      float keep = step(wear, 0.25) * smoothstep(0.50, 0.60, textureLod(uNoise, xz / 90.0, 0.0).g);
    #else
      float keep = step(rnd, 1.0 - smoothstep(0.35, 0.85, wear) * 0.97) * (1.0 - wear * 0.55);
    #endif
    float size = aPlant.w * keep * (0.72 + 0.56 * fract(rnd * 17.0));
    // Where plants thin out each one stands for a wider clump, and blends into the ground
    float level = floor(aPlant.z / 10.0);
    vFar = clamp(level * 0.5, 0.0, 1.0);
    float turn = aPlant.z - level * 10.0;
    float c = cos(turn), s = sin(turn);
    vec3 local = vec3(position.x * c - position.z * s, position.y, position.x * s + position.z * c) * size;
    local.xz *= 1.0 + min(level, 3.0) * 0.45;
    vTip = uv.y;
    vec2 wind = windAt(xz);
    // Plants also rock slowly, nearly in step with their neighbors. Each on its own beat
    // looks like shaking, and thousands of thin blades doing that flicker in a scope.
    float rock = sin(uTime * 1.2 + textureLod(uNoise, xz / 120.0, 3.0).r * 30.0 + rnd * 1.2);
    // Wind mostly shows as a steady lean. Far blades are thinner than a pixel, where moving is only flicker.
    float ripple = 0.60 + (0.26 * (gustAt(xz, wind) - 0.5) + 0.035 * rock) * (1.0 - 0.6 * vFar) / (1.0 + length(wind) / 8.0);
    vec2 push = wind * uFlex * ripple * vTip * vTip;
    push /= 1.0 + length(push) * 1.1;
    local.xz += push * (0.4 + length(local));
    local.y *= 1.0 - 0.35 * min(1.0, dot(push, push));
    vec3 world = vec3(xz.x, groundAt(xz) - 0.03, xz.y) + local;
    #ifdef BRUSH
      vTone = vec3(0.62, 0.66, 0.50) * (0.7 + 0.45 * fract(rnd * 9.0));
    #else
      vTone = grassTint(macro, xz) * (0.80 + 0.45 * fract(rnd * 9.0));
    #endif
    // The same slope light as the ground they stand on, so they do not look pasted there
    vec3 slope = vec3(g.x * 2.0 - 1.0, 0.0, g.y * 2.0 - 1.0);
    slope.y = sqrt(max(0.05, 1.0 - dot(slope.xz, slope.xz)));
    vLight = g.b;
    vSun = g.b * (0.15 + 0.80 * max(dot(slope, SUN_DIR), 0.0));
    vUv = uv;
    vec4 v = viewMatrix * vec4(world, 1.0);
    vDepth = -v.z;
    gl_Position = projectionMatrix * v;
  }
`;

const plantFragment = `
  precision highp float;
  uniform sampler2D uCard, uNoise;
  uniform float uTime;
  varying vec2 vUv;
  varying float vTip, vLight, vSun, vDepth, vFar;
  varying vec3 vTone;
  ${LIGHT_GLSL}
  ${HAZE_GLSL}
  ${CUTOUT_GLSL}
  void main() {
    vec4 t = texture2D(uCard, vUv);
    float a = cutout(t.a, vUv);
    if (a < 0.02) discard;
    #ifdef HARD_EDGES
      if (a < 0.5) discard;
    #endif
    #ifdef BRUSH
      vec3 c = t.rgb * vTone * 1.5;
      float shade = mix(0.55 + 0.45 * vTip, 0.95, vFar * 0.5);
    #else
      vec3 c = mix(t.rgb, vec3(dot(t.rgb, vec3(0.4, 0.45, 0.15))), 0.7) * vTone * 2.5;
      float shade = mix(0.42 + 0.62 * vTip, 0.86 + 0.22 * vTip, vFar);
    #endif
    vec3 light = SUN * vSun + skyLight(0.8) * (0.45 + 0.55 * vLight);
    gl_FragColor = vec4(throughHaze(c * light * shade, vDepth), a);
  }
`;

class PlantField
{
  constructor(scene, terrain, uniforms, textures, name)
  {
    const kind = PLANTS[name];
    this.kind = kind;
    this.name = name;
    this.terrain = terrain;
    this.density = 1;
    this.max = kind.max;
    this.data = new Float32Array(this.max * 4);
    this.lastView = null;

    const geometry = new THREE.InstancedBufferGeometry();
    const positions = [],
      uvs = [];
    for (let k = 0; k < kind.cards; k++)
    {
      const a = Math.PI * k / kind.cards;
      const x = Math.cos(a) * kind.width / 2,
        z = Math.sin(a) * kind.width / 2,
        h = kind.height;
      positions.push(-x, 0, -z, x, 0, z, x, h, z, -x, 0, -z, x, h, z, -x, h, -z);
      uvs.push(0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1);
    }
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    this.attribute = new THREE.InstancedBufferAttribute(this.data, 4);
    this.attribute.setUsage(THREE.DynamicDrawUsage);
    geometry.setAttribute('aPlant', this.attribute);
    geometry.instanceCount = 0;

    this.material = new THREE.ShaderMaterial(
    {
      defines: name === 'brush' ?
      {
        BRUSH: ''
      } :
      {},
      uniforms:
      {
        ...uniforms,
        uCard:
        {
          value: textures.getTexture(kind.texture)
        },
        uFlex:
        {
          value: kind.flex
        }
      },
      vertexShader: plantVertex,
      fragmentShader: plantFragment,
      side: THREE.DoubleSide,
      alphaToCoverage: true
    });
    this.mesh = new THREE.Mesh(geometry, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.raycast = noRaycast;
    this.mesh.name = name;
    this.scene = scene;
    scene.add(this.mesh);
  }

  /** Collect the plants this camera can see. Skipped while the view stays inside the last gathered margin. */
  gather(camera, yaw, pitch, fov)
  {
    this.mesh.visible = this.density > 0;
    if (!this.mesh.visible) return;
    const p = camera.position;
    const last = this.lastView;
    if (last && last.x === p.x && last.y === p.y && last.z === p.z && last.density === this.density &&
      Math.abs(yaw - last.yaw) < last.margin && Math.abs(pitch - last.pitch) < last.margin && fov <= last.fov && fov > last.fov * 0.8) return;
    const margin = fov * 0.12;
    this.lastView = {
      x: p.x,
      y: p.y,
      z: p.z,
      yaw,
      pitch,
      fov: fov * 1.0001,
      margin,
      density: this.density
    };

    const kind = this.kind;
    const terrain = this.terrain;
    const half = fov / 2 + margin;
    const base = kind.spacing / Math.sqrt(this.density);
    // Past this distance a plant is too small in the picture to be worth drawing
    const farthest = Math.min(2300, kind.height / (kind.minAngle * fov));
    const nearest = p.z === 0 ? 24 : 1.5;
    // More magnification shows less ground, so full density can reach further out
    const fullRange = kind.fullRange / fov;
    const tanYaw = Math.tan(yaw);
    const spread = Math.tan(half) / Math.cos(yaw) * 1.04;
    const lowest = pitch - half,
      highest = pitch + half;
    let count = 0;
    let horizon = -Infinity;
    let distance = nearest;
    while (distance < farthest && count < this.max)
    {
      const level = Math.max(0, Math.ceil(Math.log2(distance / fullRange)));
      const step = base * 2 ** level;
      const row = Math.ceil((distance - p.z) / step); // Rows sit at fixed world Z
      const z = -row * step;
      const d = p.z - z;
      distance = d + step;
      if (d < nearest) continue;
      const mid = p.x + tanYaw * d;
      const reach = spread * d + 0.8;

      // Skip rows outside the picture or behind higher ground
      const h0 = terrain.heightAt(mid - reach, z),
        h1 = terrain.heightAt(mid, z),
        h2 = terrain.heightAt(mid + reach, z);
      const slack = 0.25 + reach * 0.02;
      const top = (Math.max(h0, h1, h2) + kind.height * 1.4 + slack - p.y) / d;
      const bottom = (Math.min(h0, h1, h2) - slack - p.y) / d;
      const hidden = top < horizon;
      horizon = Math.max(horizon, bottom);
      if (hidden || top < lowest || bottom > highest) continue;

      // Thin evenly to a quarter by the end of each doubling, which is what the next one starts with
      const keep = 1 - 0.75 * Math.max(0, d / (fullRange * 2 ** (level - 1)) - 1);
      const fade = Math.min(1, (farthest - d) / (farthest * 0.3));
      const across = step * 0.72;
      const first = Math.ceil((mid - reach) / across),
        end = Math.floor((mid + reach) / across);
      for (let i = first; i <= end && count < this.max; i++)
      {
        const r = hash2(i * 3 + level, row * 5 + 1);
        if (r > keep) continue;
        const r2 = hash2(i * 7 + 2, row * 3 + level);
        const x = (i + (r2 - 0.5) * 0.9) * across;
        // Keep brush out of the lanes, where it would hide targets
        if (this.name === 'brush' && Math.abs(x) < 34 + r * 6) continue;
        const o = count * 4;
        this.data[o] = x;
        this.data[o + 1] = z + (r - 0.5) * step * 0.9;
        this.data[o + 2] = r2 * 6.283 + level * 10;
        this.data[o + 3] = fade * (1 + Math.min(level, 4) * 0.10);
        count++;
      }
    }
    this.show(count);
  }

  /** Collect the plants on every side of a camera that can look any way, the same ones in the same places */
  gatherRound(camera)
  {
    this.mesh.visible = this.density > 0;
    if (!this.mesh.visible) return;
    this.lastView = null; // The scope has to gather its own again
    const kind = this.kind,
      p = camera.position;
    const above = p.y - this.terrain.heightAt(p.x, p.z);
    const fullRange = kind.fullRange / ROUND_VIEW,
      farthest = kind.height / (kind.minAngle * ROUND_VIEW);
    let count = 0;
    for (let level = 0; fullRange * 2 ** (level - 1) < farthest; level++)
    {
      const step = kind.spacing / Math.sqrt(this.density) * 2 ** level,
        across = step * 0.72;
      const inner = level === 0 ? 0 : fullRange * 2 ** (level - 1),
        outer = Math.min(farthest, fullRange * 2 ** level);
      for (let row = Math.ceil((-p.z - outer) / step); row * step < outer - p.z; row++)
      {
        const z = -row * step;
        const reach = Math.sqrt(Math.max(0, outer * outer - (z - p.z) ** 2));
        for (let i = Math.ceil((p.x - reach) / across); i * across < p.x + reach && count < this.max; i++)
        {
          const d = Math.hypot(i * across - p.x, z - p.z);
          if (d < inner) continue;
          const fade = Math.min(1, (farthest - Math.hypot(d, above)) / (farthest * 0.3));
          if (fade <= 0) continue;
          const r = hash2(i * 3 + level, row * 5 + 1);
          if (r > 1 - 0.75 * Math.max(0, d / (fullRange * 2 ** (level - 1)) - 1)) continue;
          const r2 = hash2(i * 7 + 2, row * 3 + level);
          const x = (i + (r2 - 0.5) * 0.9) * across;
          if ((this.name === 'brush' && Math.abs(x) < 34 + r * 6) || !Terrain.covers(x, z)) continue;
          const o = count * 4;
          this.data[o] = x;
          this.data[o + 1] = z + (r - 0.5) * step * 0.9;
          this.data[o + 2] = r2 * 6.283 + level * 10;
          this.data[o + 3] = fade * (1 + Math.min(level, 4) * 0.10);
          count++;
        }
      }
    }
    this.show(count);
  }

  show(count)
  {
    this.mesh.geometry.instanceCount = count;
    this.attribute.clearUpdateRanges();
    this.attribute.addUpdateRange(0, count * 4);
    this.attribute.needsUpdate = true;
  }

  dispose()
  {
    this.scene.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.material.dispose();
  }
}

// ===== TREES =====

const TREE_SECTORS = 12;

/** Collects cards and trunks into one tree mesh. Color holds flutter (r) and openness to light (g). */
class TreeBuilder
{
  constructor(seed)
  {
    this.position = [];
    this.normal = [];
    this.uv = [];
    this.color = [];
    this.seed = seed;
    this.n = 0;
  }

  random(lo = 0, hi = 1)
  {
    return lo + (hi - lo) * hash2(this.n++, this.seed);
  }

  card(base, along, side, normal, flutter, inner)
  {
    const corners = [
      [base.clone().sub(side), 0, 0, 0],
      [base.clone().add(along).sub(side), 1, 0, 1],
      [base.clone().add(along).add(side), 1, 1, 1],
      [base.clone().add(side), 0, 1, 0]
    ];
    for (const i of [0, 1, 2, 0, 2, 3])
    {
      const [p, u, v, tip] = corners[i];
      const n = p.clone().normalize().multiplyScalar(0.4).add(normal).normalize();
      this.position.push(p.x, p.y, p.z);
      this.normal.push(n.x, n.y, n.z);
      this.uv.push(u, v);
      this.color.push(flutter * (0.3 + 0.7 * tip), inner + (1 - inner) * tip, 0);
    }
  }

  trunk(a, b, ra, rb, sides)
  {
    const d = b.clone().sub(a).normalize();
    const u = new THREE.Vector3().crossVectors(d, new THREE.Vector3(1, 0, 0)).normalize();
    const v = new THREE.Vector3().crossVectors(d, u);
    const at = (end, radius, k) =>
    {
      const angle = 2 * Math.PI * k / sides;
      const n = u.clone().multiplyScalar(Math.cos(angle)).addScaledVector(v, Math.sin(angle));
      return [end.clone().addScaledVector(n, radius), n];
    };
    for (let k = 0; k < sides; k++)
    {
      const quad = [at(a, ra, k), at(b, rb, k), at(b, rb, k + 1), at(a, ra, k + 1)];
      for (const i of [0, 1, 2, 0, 2, 3])
      {
        const [p, n] = quad[i];
        this.position.push(p.x, p.y, p.z);
        this.normal.push(n.x, n.y, n.z);
        this.uv.push(-1 - k / sides, p.y); // Negative u marks bark
        this.color.push(0, 1, 0);
      }
    }
  }

  build()
  {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(this.position, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(this.normal, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(this.color, 3));
    return geometry;
  }
}

function pineGeometry(detail, seed)
{
  const b = new TreeBuilder(seed);
  const lerp = THREE.MathUtils.lerp;
  b.trunk(new THREE.Vector3(0, -0.6, 0), new THREE.Vector3(0.1, 11.4, 0.05), 0.24, 0.03, detail > 0.5 ? 8 : 4);
  const count = Math.round(130 * detail);
  const wide = detail > 0.5 ? 1 : 1 + (0.5 - detail) * 0.9;
  for (let i = 0; i < count; i++)
  {
    const t = (i + 0.5) / count;
    const y = lerp(1.7, 11.5, t ** 0.92);
    const reach = lerp(2.7, 0.42, t ** 1.15) * b.random(0.7, 1.12) * wide;
    const a = i * 2.39996 + b.random(-0.3, 0.3);
    const out = new THREE.Vector3(Math.cos(a), lerp(-0.24, 0.65, t) + b.random(-0.12, 0.12), Math.sin(a)).normalize();
    const side = new THREE.Vector3().crossVectors(out, new THREE.Vector3(0, 1, 0)).normalize()
      .applyAxisAngle(out, b.random(-0.5, 0.5)).multiplyScalar(reach * 0.52 * (wide > 1 ? 1.3 : 1));
    const normal = new THREE.Vector3(Math.cos(a), 0.75, Math.sin(a)).normalize();
    b.card(new THREE.Vector3(0, y, 0), out.clone().multiplyScalar(reach), side, normal, 0.8, 0.25);
    if (detail > 0.5 && i % 2 === 0)
    {
      const droop = out.clone().add(new THREE.Vector3(0, -0.12, 0)).multiplyScalar(reach * 0.8);
      b.card(new THREE.Vector3(0, y - 0.1, 0), droop, side.clone().applyAxisAngle(out, 1.3).multiplyScalar(0.7), normal, 0.8, 0.2);
    }
  }
  return b.build();
}

function broadleafGeometry(detail, seed)
{
  const b = new TreeBuilder(seed);
  const spin = () => new THREE.Vector3(b.random(-1, 1), b.random(-1, 1), b.random(-1, 1)).normalize();
  b.trunk(new THREE.Vector3(0, -0.6, 0), new THREE.Vector3(0.3, 4.2, 0.1), 0.42, 0.28, detail > 0.5 ? 8 : 4);
  for (let k = 0; k < (detail > 0.5 ? 7 : 4); k++)
  {
    const a = k * 0.9 + b.random();
    b.trunk(new THREE.Vector3(0.3, b.random(2.8, 4.2), 0.1), new THREE.Vector3(Math.cos(a) * 2.6, b.random(6, 9.5), Math.sin(a) * 2.6), 0.19, 0.04, detail > 0.5 ? 6 : 3);
  }
  const count = Math.round(150 * detail);
  for (let i = 0; i < count; i++)
  {
    const v = spin().multiplyScalar(b.random() ** 0.4);
    const c = new THREE.Vector3(v.x * 3.9, 7.4 + v.y * 4.3, v.z * 3.9);
    const s = b.random(0.85, 1.3) * (detail > 0.5 ? 1 : 1.7);
    const axis = spin();
    const side = new THREE.Vector3().crossVectors(axis, new THREE.Vector3(0, 1, 0)).normalize().multiplyScalar(s);
    b.card(c.clone().addScaledVector(axis, -s), axis.clone().multiplyScalar(s * 2), side, v.clone().add(new THREE.Vector3(0, 0.35, 0)).normalize(), 1, 0.35 + 0.65 * v.length());
  }
  return b.build();
}

const treeVertex = `
  attribute vec3 color;
  uniform float uTime;
  uniform sampler2D uNoise, uWind;
  varying vec2 vUv;
  varying vec3 vN, vTint, vLocal;
  varying float vInner, vLight, vDepth;
  ${WIND_GLSL}
  ${CLOUD_GLSL}
  void main() {
    vec3 root = instanceMatrix[3].xyz;
    vec2 wind = windAt(root.xz);
    float speed = length(wind);
    float r = hash12(root.xz);
    vec3 world = (instanceMatrix * vec4(position, 1.0)).xyz;
    float h = clamp(position.y / 12.0, 0.0, 1.0);
    float sway = 0.6 + 0.4 * sin(uTime * (0.6 + r * 0.3) + r * 30.0);
    world.xz += wind * 0.026 * h * h * sway;
    world += color.r * min(speed, 9.0) * 0.013 * vec3(sin(uTime * 1.7 + world.x * 1.7 + r * 9.0), sin(uTime * 2.1 + world.z * 1.9), sin(uTime * 1.4 + world.y * 1.3));
    vN = normalize(mat3(instanceMatrix) * normal);
    vInner = color.g;
    vLight = cloudSun(root.xz);
    vTint = (0.75 + 0.5 * fract(r * 7.0)) * mix(vec3(1.0), vec3(1.18, 1.03, 0.72), fract(r * 23.0) * 0.6);
    vUv = uv;
    vLocal = position;
    vec4 v = viewMatrix * vec4(world, 1.0);
    vDepth = -v.z;
    gl_Position = projectionMatrix * v;
  }
`;

const treeFragment = `
  precision highp float;
  uniform sampler2D uCard, uBark;
  uniform vec3 uTint;
  varying vec2 vUv;
  varying vec3 vN, vTint, vLocal;
  varying float vInner, vLight, vDepth;
  ${LIGHT_GLSL}
  ${HAZE_GLSL}
  ${CUTOUT_GLSL}
  void main() {
    vec3 n = normalize(vN);
    vec3 col;
    float a = 1.0;
    vec3 light;
    if (vUv.x < -0.5) {
      col = texture2D(uBark, vec2(vUv.x * 2.0, vUv.y * 0.6)).rgb * vec3(0.52, 0.42, 0.34);
      light = SUN * max(dot(n, SUN_DIR), 0.0) * vLight + skyLight(n.y) * 0.7;
    } else {
      vec4 t = texture2D(uCard, vUv);
      a = cutout(t.a, vUv);
      if (a < 0.02) discard;
      #ifdef HARD_EDGES
        if (a < 0.5) discard;
      #endif
      col = t.rgb * uTint * vTint;
      // Light wraps round the crown and leaks through the edges
      float wrap = clamp((dot(n, SUN_DIR) + 0.35) / 1.35, 0.0, 1.0);
      // Low branches sit in the shade of the ones above
      light = (SUN * wrap * vLight + skyLight(n.y)) * (0.30 + 0.70 * vInner) * (0.58 + 0.42 * smoothstep(1.0, 8.0, vLocal.y));
    }
    gl_FragColor = vec4(throughHaze(col * light, vDepth), a);
  }
`;

/** Where the trees stand: scattered up the valley sides and thick along the skyline */
export function placeTrees(terrain)
{
  const trees = [];
  const cell = 9.5;
  for (let row = 6; row * cell < 2360; row++)
  {
    const d = row * cell;
    const width = Terrain.halfWidthAt(-d) - 4;
    const cols = Math.floor(width / cell);
    for (let col = -cols; col <= cols; col++)
    {
      const r = hash2(col + 500, row),
        r2 = hash2(col, row + 900),
        r3 = hash2(col + 77, row + 31);
      const x = (col + (r - 0.5) * 0.9) * cell;
      const z = -(d + (r2 - 0.5) * cell);
      const off = Math.abs(x);
      // Lanes stay open; past the last target the woods close across
      const skyline = d > 1790;
      const edge = skyline ? 0 : 55 + 12 * noise2(d / 90, x > 0 ? 3 : 8);
      if (off < edge) continue;
      const patch = noise2(x / 95 + 13, d / 120) * 0.5 + noise2(x / 37, d / 41 + 7) * 0.3 + 0.5;
      let chance = THREE.MathUtils.smoothstep(patch, 0.42, 0.85) * 0.52;
      chance = Math.max(chance, 0.035);
      if (skyline) chance = Math.max(chance, 0.34 + 0.2 * noise2(x / 60, 5));
      // Room for the first few hundred meters to breathe
      chance *= THREE.MathUtils.smoothstep(d, 40, 320) * 0.7 + 0.3;
      if (r3 > chance) continue;
      const low = terrain.heightAt(x, z) < 1.5;
      trees.push(
      {
        x,
        z,
        y: terrain.heightAt(x, z) - 0.1,
        scale: 0.62 + 0.75 * hash2(row, col + 3) ** 1.4,
        turn: r2 * 6.283,
        broadleaf: low && hash2(col + 9, row + 5) < 0.45
      });
    }
  }
  return trees;
}

export class Vegetation
{
  /**
   * @param {THREE.Scene} scene
   * @param {Terrain} terrain
   * @param {Object} uniforms - Shared environment uniforms plus uHeight and uGround
   * @param {Object[]} trees - From placeTrees()
   */
  constructor(scene, terrain, uniforms, textures, trees, quality)
  {
    this.scene = scene;
    this.trees = trees;
    this.fields = ['grass', 'brush'].map(name => new PlantField(scene, terrain, uniforms, textures, name));
    const treeMaterial = (card, tint) => new THREE.ShaderMaterial(
    {
      uniforms:
      {
        ...uniforms,
        uCard:
        {
          value: textures.getTexture(card)
        },
        uBark:
        {
          value: textures.getTexture('bark_color')
        },
        uTint:
        {
          value: new THREE.Color(...tint)
        }
      },
      vertexShader: treeVertex,
      fragmentShader: treeFragment,
      side: THREE.DoubleSide,
      alphaToCoverage: true
    });
    this.treeMaterials = [treeMaterial('range_pine', [0.98, 0.98, 0.78]), treeMaterial('range_leaves', [0.68, 0.64, 0.50])];
    this.treeMeshes = [];
    this.setQuality(quality);
  }

  setQuality(quality)
  {
    for (const field of this.fields)
    {
      field.density = field.name === 'grass' ? quality.grass : quality.brush;
      this.setEdges(field.material, quality);
    }
    this.treeMaterials.forEach(m => this.setEdges(m, quality));
    if (this.treeDetail === quality.treeDetail) return;
    this.treeDetail = quality.treeDetail;
    this.clearTrees();
    // Close trees carry more branches than the ones far up the valley. The far ones are split
    // by bearing so a scope only draws the part of the woods it is pointed at.
    const groups = new Map();
    for (const tree of this.trees)
    {
      const distant = tree.z < -330 ? 1 : 0;
      const bearing = Math.floor((Math.atan2(tree.x, -tree.z) / 0.24 + 1) * TREE_SECTORS / 2);
      const key = `${distant}${tree.broadleaf ? 1 : 0}${distant ? bearing : ''}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(tree);
    }
    const geometries = {};
    const matrix = new THREE.Matrix4(),
      turn = new THREE.Quaternion(),
      up = new THREE.Vector3(0, 1, 0);
    for (const [key, list] of groups)
    {
      const distant = Number(key[0]),
        kind = Number(key[1]);
      const detail = quality.treeDetail * (distant ? 0.40 : 1);
      const geometry = geometries[key.slice(0, 2)] ??= kind ? broadleafGeometry(detail, 2 + distant) : pineGeometry(detail, 4 + distant);
      const mesh = new THREE.InstancedMesh(geometry, this.treeMaterials[kind], list.length);
      list.forEach((t, i) =>
      {
        matrix.compose(new THREE.Vector3(t.x, t.y, t.z), turn.setFromAxisAngle(up, t.turn), new THREE.Vector3(t.scale, t.scale, t.scale));
        mesh.setMatrixAt(i, matrix);
      });
      mesh.raycast = noRaycast;
      mesh.name = 'Trees';
      this.scene.add(mesh);
      this.treeMeshes.push(mesh);
    }
  }

  /** Without multisampling there is no coverage to dither into, so cut leaves off square */
  setEdges(material, quality)
  {
    const hard = quality.samples === 0;
    if (hard === ('HARD_EDGES' in material.defines)) return;
    if (hard) material.defines.HARD_EDGES = '';
    else delete material.defines.HARD_EDGES;
    material.alphaToCoverage = !hard;
    material.needsUpdate = true;
  }

  /** The same for a camera near the ground that can look any way */
  prepareRound(camera)
  {
    for (const field of this.fields) field.gatherRound(camera);
  }

  /** Gather the grass a camera can see just before it draws */
  prepareView(camera, fovRad)
  {
    const e = camera.matrixWorld.elements;
    const yaw = Math.atan2(-e[8], e[10]);
    const pitch = Math.asin(-e[9]);
    for (const field of this.fields) field.gather(camera, yaw, pitch, fovRad);
  }

  clearTrees()
  {
    for (const mesh of this.treeMeshes)
    {
      this.scene.remove(mesh);
      mesh.geometry.dispose();
      mesh.dispose();
    }
    this.treeMeshes = [];
  }

  dispose()
  {
    this.clearTrees();
    this.treeMaterials.forEach(m => m.dispose());
    this.fields.forEach(f => f.dispose());
  }
}
