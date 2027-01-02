// vegetation.js - Grass, brush and trees, all bending with the same wind field the bullets fly
// through. Units are yards.

import * as THREE from 'three';
import ResourceManager from '../resources/manager.js';
import { CLOUD_GLSL, GRASS_GLSL, HAZE_GLSL, LIGHT_GLSL, WIND_GLSL } from './light.js';
import { TERRAIN_GLSL, Terrain, hash2, noise2, smoothstep } from './terrain.js';

// Sharpen a card's cutout so distant leaves keep their coverage under MSAA
const CUTOUT_GLSL = `
float cutout(float alpha, vec2 uv) {
  vec2 dx = dFdx(uv) * 512.0, dy = dFdy(uv) * 512.0;
  float mip = max(0.0, 0.5 * log2(max(dot(dx, dx), dot(dy, dy))));
  alpha *= 1.0 + mip * 0.22;
  return clamp((alpha - 0.4) / max(fwidth(alpha), 0.0001) + 0.5, 0.0, 1.0);
}
`;

const texture = (id) => ({ value: ResourceManager.textures.getTexture(id) });

/** Without multisampling there is no coverage to dither into, so leaves are cut off square */
const edges = (samples) => (
{
  defines: samples > 0 ? {} : { HARD_EDGES: '' },
  alphaToCoverage: samples > 0
});

// ===== GRASS AND BRUSH =====

const ROUND_VIEW = 0.6; // rad, how wide a view the free camera's plants are picked for

const PLANTS = {
  grass:
  {
    texture: 'range_tuft',
    spacing: 0.42, // yards between plants up close
    fullRange: 6.2, // Spacing doubles each time distance doubles past this far, in yards times radians of view
    width: 0.62,
    height: 0.36,
    cards: 2,
    minAngle: 0.005, // Leave out plants shorter than this share of the view
    flex: 0.055,
    max: 26000
  },
  brush:
  {
    texture: 'range_sage',
    spacing: 3.4,
    fullRange: 21,
    width: 1.7,
    height: 1.25,
    cards: 3,
    minAngle: 0.006,
    flex: 0.011,
    max: 3000
  }
};

const PLANT_VERTEX = `
  attribute vec4 aPlant; // x, z, turn + 10 * thinning level, size
  uniform float uFlex, uTime, uWindLength;
  uniform vec2 uDrift;
  varying vec2 vUv;
  varying float vTip, vLight, vSun, vDepth, vFar;
  varying vec3 vTone;
  uniform sampler2D uNoise, uWind;
  ${LIGHT_GLSL}
  ${TERRAIN_GLSL}
  ${WIND_GLSL}
  ${CLOUD_GLSL}
  ${GRASS_GLSL}
  void main() {
    vec2 xz = aPlant.xy;
    float rnd = hash12(floor(xz * 7.0));
    vec4 g = textureLod(uGround, gridUv(gridAt(xz)), 0.0);
    vec3 macro = textureLod(uNoise, xz / 210.0, 0.0).rgb;
    float mown = mownAt(xz, textureLod(uNoise, xz / 37.0, 2.0).r);
    #ifdef BRUSH
      float keep = step(g.a, 0.2) * smoothstep(0.46, 0.56, textureLod(uNoise, xz / 70.0, 0.0).g);
    #else
      float keep = step(rnd, 1.0 - smoothstep(0.35, 0.85, g.a) * 0.97) * (1.0 - g.a * 0.55) * 1.25 * (1.0 - mown);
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
    // Plants rock slowly, nearly in step with their neighbors. Each on its own beat looks like shaking.
    float rock = sin(uTime * 1.2 + textureLod(uNoise, xz / 120.0, 3.0).r * 30.0 + rnd * 1.2);
    vec2 push = wind * uFlex * (0.60 + 0.06 * rock * (1.0 - 0.6 * vFar)) * vTip * vTip;
    push /= 1.0 + length(push) * 1.1;
    local.xz += push * (0.4 * size + length(local));
    local.y *= 1.0 - 0.35 * min(1.0, dot(push, push));
    vec3 world = vec3(xz.x, groundAt(xz) - 0.02, xz.y) + local;
    #ifdef BRUSH
      vTone = vec3(0.46, 0.60, 0.30) * (0.7 + 0.45 * fract(rnd * 9.0));
    #else
      vTone = grassTint(macro, xz, mown) * (0.82 + 0.40 * fract(rnd * 9.0));
    #endif
    // The same slope light as the ground they stand on, so they do not look pasted there
    vec3 slope = vec3(g.x * 2.0 - 1.0, 0.0, g.y * 2.0 - 1.0);
    slope.y = sqrt(max(0.05, 1.0 - dot(slope.xz, slope.xz)));
    vLight = g.b;
    vSun = g.b * cloudSun(xz) * (0.12 + 0.86 * max(dot(slope, SUN_DIR), 0.0));
    vUv = uv;
    vec4 v = viewMatrix * vec4(world, 1.0);
    vDepth = -v.z;
    gl_Position = projectionMatrix * v;
  }
`;

const PLANT_FRAGMENT = `
  precision highp float;
  uniform sampler2D uCard;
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
      vec3 c = t.rgb * vTone * 1.7;
      float shade = mix(0.55 + 0.45 * vTip, 0.95, vFar * 0.5);
    #else
      vec3 c = vec3(dot(t.rgb, vec3(0.4, 0.45, 0.15))) * vTone * 3.0;
      float shade = mix(0.46 + 0.62 * vTip, 0.86 + 0.22 * vTip, vFar);
    #endif
    vec3 light = SUN * vSun + skyLight(0.8) * (0.45 + 0.55 * vLight);
    gl_FragColor = vec4(throughHaze(c * light * shade, vDepth), a);
  }
`;

/**
 * The small plants of one kind that one camera sees. Plants have fixed places in the world,
 * thinning out with distance, so their number stays about the same at any magnification.
 */
class PlantField
{
  constructor(scene, terrain, uniforms, name, density, samples)
  {
    const kind = PLANTS[name];
    this.scene = scene;
    this.kind = kind;
    this.name = name;
    this.terrain = terrain;
    this.density = density;
    this.data = new Float32Array(kind.max * 4);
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

    const edge = edges(samples);
    if (name === 'brush') edge.defines.BRUSH = '';
    this.mesh = new THREE.Mesh(geometry, new THREE.ShaderMaterial(
    {
      ...edge,
      uniforms: { ...uniforms, uCard: texture(kind.texture), uFlex: { value: kind.flex } },
      vertexShader: PLANT_VERTEX,
      fragmentShader: PLANT_FRAGMENT,
      side: THREE.DoubleSide
    }));
    this.mesh.frustumCulled = false;
    this.mesh.visible = false; // Only while its own camera draws
    scene.add(this.mesh);
  }

  /** Collect the plants this camera can see. Skipped while the view stays inside the last gathered margin. */
  gather(camera, yaw, pitch, fov)
  {
    const p = camera.position;
    const last = this.lastView;
    if (last && Math.abs(yaw - last.yaw) < last.margin && Math.abs(pitch - last.pitch) < last.margin && fov <= last.fov && fov > last.fov * 0.8) return;
    const margin = fov * 0.12;
    this.lastView = { yaw, pitch, fov: fov * 1.0001, margin };

    const kind = this.kind,
      terrain = this.terrain;
    const half = fov / 2 + margin;
    const base = kind.spacing / Math.sqrt(this.density);
    // Past this distance a plant is too small in the picture to be worth drawing. Nothing grows
    // on the berms, which cover whatever is beyond them.
    const farthest = Math.min(terrain.rangeDistance - 16, kind.height / (kind.minAngle * fov));
    const nearest = 2.5;
    const fullRange = kind.fullRange / fov; // More magnification shows less ground, so full density reaches further out
    const tanYaw = Math.tan(yaw);
    const spread = Math.tan(half) / Math.cos(yaw) * 1.04;
    let count = 0;
    let horizon = -Infinity;
    let distance = nearest;
    while (distance < farthest && count < kind.max)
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
      const ground = [mid - reach, mid, mid + reach].map(x => terrain.heightAt(x, z));
      const slack = 0.25 + reach * 0.05;
      const top = (Math.max(...ground) + kind.height * 1.4 + slack - p.y) / d;
      const bottom = (Math.min(...ground) - slack - p.y) / d;
      const hidden = top < horizon;
      horizon = Math.max(horizon, bottom);
      if (hidden || top < pitch - half || bottom > pitch + half) continue;

      // Thin evenly to a quarter by the end of each doubling, which is what the next one starts with
      const keep = 1 - 0.75 * Math.max(0, d / (fullRange * 2 ** (level - 1)) - 1);
      const fade = Math.min(1, (farthest - d) / (farthest * 0.3));
      const across = step * 0.72;
      const first = Math.ceil((mid - reach) / across),
        end = Math.floor((mid + reach) / across);
      for (let i = first; i <= end && count < kind.max; i++)
      {
        const r = hash2(i * 3 + level, row * 5 + 1);
        if (r > keep) continue;
        const r2 = hash2(i * 7 + 2, row * 3 + level);
        const x = (i + (r2 - 0.5) * 0.9) * across;
        if (!this.growsAt(x, r)) continue;
        this.put(count++, x, z + (r - 0.5) * step * 0.9, r2, level, fade);
      }
    }
    this.show(count);
  }

  /** Collect the plants all around a camera that can be anywhere */
  gatherRound(camera)
  {
    const { kind, terrain } = this,
      p = camera.position;
    const above = p.y - terrain.surfaceAt(p.x, p.z);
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
        if (z > 0) continue;
        const bermed = -z > terrain.rangeDistance - 19 && -z < terrain.rangeDistance + 56;
        const reach = Math.sqrt(Math.max(0, outer * outer - (z - p.z) ** 2)),
          half = Terrain.halfWidthAt(z);
        for (let i = Math.ceil((p.x - reach) / across); i * across < p.x + reach && count < kind.max; i++)
        {
          const d = Math.hypot(i * across - p.x, z - p.z);
          if (d < inner) continue;
          const fade = Math.min(1, (farthest - Math.hypot(d, above)) / (farthest * 0.3));
          if (fade <= 0) continue;
          const r = hash2(i * 3 + level, row * 5 + 1);
          if (r > 1 - 0.75 * Math.max(0, d / (fullRange * 2 ** (level - 1)) - 1)) continue;
          const r2 = hash2(i * 7 + 2, row * 3 + level);
          const x = (i + (r2 - 0.5) * 0.9) * across;
          if (!this.growsAt(x, r) || Math.abs(x) > half || (bermed && Math.abs(x) < 50)) continue;
          this.put(count++, x, z + (r - 0.5) * step * 0.9, r2, level, fade);
        }
      }
    }
    this.show(count);
  }

  /** The lanes are mown */
  growsAt(x, r)
  {
    return Math.abs(x) >= (this.name === 'brush' ? 35.5 + r * 3 : 25);
  }

  put(n, x, z, turn, level, fade)
  {
    const o = n * 4;
    this.data[o] = x;
    this.data[o + 1] = z;
    this.data[o + 2] = turn * 6.283 + level * 10;
    this.data[o + 3] = fade * (1 + Math.min(level, 4) * 0.10);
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
    this.mesh.material.dispose();
  }
}

// ===== TREES =====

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
  const { lerp } = THREE.MathUtils;
  b.trunk(new THREE.Vector3(0, -0.6, 0), new THREE.Vector3(0.1, 11.4, 0.05), 0.24, 0.03, detail > 0.5 ? 8 : 4);
  const count = Math.round(130 * detail);
  const wide = detail > 0.5 ? 1 : 1 + (0.5 - detail) * 1.5;
  for (let i = 0; i < count; i++)
  {
    const t = (i + 0.5) / count;
    const y = lerp(1.3, 11.5, t ** 0.92);
    const reach = lerp(2.9, 0.42, t ** 1.15) * b.random(0.7, 1.12) * wide;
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
    const c = new THREE.Vector3(v.x * 3.9, 7.0 + v.y * 4.7, v.z * 3.9);
    const s = b.random(0.85, 1.3) * (detail > 0.5 ? 1 : 1.7 + Math.max(0, 0.3 - detail) * 3);
    const axis = spin();
    const side = new THREE.Vector3().crossVectors(axis, new THREE.Vector3(0, 1, 0)).normalize().multiplyScalar(s);
    b.card(c.clone().addScaledVector(axis, -s), axis.clone().multiplyScalar(s * 2), side, v.clone().add(new THREE.Vector3(0, 0.35, 0)).normalize(), 1, 0.35 + 0.65 * v.length());
  }
  return b.build();
}

const TREE_VERTEX = `
  attribute vec3 color;
  uniform float uTime, uWindLength;
  uniform vec2 uDrift;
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
    world.xz += wind * 0.030 * h * h * sway;
    world += color.r * min(speed, 9.0) * 0.013 * vec3(sin(uTime * 1.7 + world.x * 1.7 + r * 9.0), sin(uTime * 2.1 + world.z * 1.9), sin(uTime * 1.4 + world.y * 1.3));
    vN = normalize(mat3(instanceMatrix) * normal);
    vInner = color.g;
    vLight = cloudSun(root.xz);
    vTint = (0.72 + 0.42 * fract(r * 7.0)) * mix(vec3(1.0), vec3(1.14, 1.04, 0.76), fract(r * 23.0) * 0.5);
    vUv = uv;
    vLocal = position;
    vec4 v = viewMatrix * vec4(world, 1.0);
    vDepth = -v.z;
    gl_Position = projectionMatrix * v;
  }
`;

const TREE_FRAGMENT = `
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
      col = dot(texture2D(uBark, vec2(vUv.y * 0.35, vUv.x * 2.0)).rgb, vec3(0.4, 0.4, 0.2)) * vec3(0.46, 0.38, 0.31);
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
      light = (SUN * wrap * vLight + skyLight(n.y)) * (0.30 + 0.70 * vInner) * (0.50 + 0.50 * smoothstep(0.5, 8.0, vLocal.y));
    }
    gl_FragColor = vec4(throughHaze(col * light, vDepth), a);
  }
`;

/**
 * Where the trees stand: a wall of woods along both sides and behind the targets. Seen from the
 * firing line every flag has it for a background, which is what makes the flags easy to read.
 */
export function placeTrees(terrain)
{
  const trees = [];
  const cell = 7.5;
  const beyondTargets = terrain.rangeDistance + 52;
  for (let row = 4; row * cell < beyondTargets + 330; row++)
  {
    const d = row * cell;
    const closing = smoothstep(beyondTargets - 30, beyondTargets + 10, d); // The woods close in behind the backstop
    const reach = 82 + closing * 30;
    for (let col = Math.ceil(-reach / cell); col * cell <= reach; col++)
    {
      const r = hash2(col + 500, row),
        r2 = hash2(col, row + 900),
        r3 = hash2(col + 77, row + 31);
      const x = (col + (r - 0.5) * 0.9) * cell,
        z = -(d + (r2 - 0.5) * cell);
      const edge = (40 + 3.5 * noise2(d / 45, x > 0 ? 3 : 8)) * (1 - closing);
      if (Math.abs(x) < edge || (closing > 0 && closing < 1 && Math.abs(x) < 50)) continue;
      const deep = Math.abs(x) - edge;
      if (r3 > (deep < 18 ? 0.88 : 0.5)) continue;
      trees.push(
      {
        x,
        z,
        y: terrain.heightAt(x, z) - 0.1,
        // Tallest a little way in, as at the edge of any woods
        scale: 1.12 + 0.42 * hash2(row, col + 3) + 0.25 * smoothstep(0, 14, deep),
        turn: r2 * 6.283,
        broadleaf: hash2(col + 9, row + 5) < 0.30 + 0.35 * noise2(x / 60 + 20, d / 80)
      });
    }
  }
  return trees;
}

// Trees further out carry fewer branches, and are split by bearing so a scope only draws the
// part of the woods it is pointed at
const TREE_STAGES = [
{
  beyond: 0,
  detail: 1,
  sectors: 2
},
{
  beyond: 190,
  detail: 0.42,
  sectors: 8
},
{
  beyond: 520,
  detail: 0.26,
  sectors: 10
}];

export class Vegetation
{
  /**
   * @param {Object} uniforms - From EnvironmentRenderer
   * @param {Object[]} trees - From placeTrees()
   * @param {Object} quality - A preset from graphics-presets.js
   */
  constructor(scene, terrain, uniforms, trees, quality)
  {
    this.scene = scene;
    this.uniforms = uniforms;
    this.terrain = terrain;
    this.quality = quality;
    this.views = new Map(); // View name -> its PlantFields
    const samples = quality.msaaSamples;
    const treeMaterial = (card, tint) => new THREE.ShaderMaterial(
    {
      ...edges(samples),
      uniforms: { ...uniforms, uCard: texture(card), uBark: texture('bark_color'), uTint: { value: new THREE.Color(...tint) } },
      vertexShader: TREE_VERTEX,
      fragmentShader: TREE_FRAGMENT,
      side: THREE.DoubleSide
    });
    this.treeMaterials = [treeMaterial('range_pine', [0.80, 0.90, 0.62]), treeMaterial('range_leaves', [0.50, 0.58, 0.36])];
    this.treeMeshes = [];
    this.plantTrees(trees);
  }

  plantTrees(trees)
  {
    const groups = new Map();
    for (const tree of trees)
    {
      const d = Math.hypot(tree.x, tree.z);
      const stage = d > TREE_STAGES[2].beyond ? 2 : d > TREE_STAGES[1].beyond ? 1 : 0;
      const bearing = Math.floor((THREE.MathUtils.clamp(Math.atan2(tree.x, -tree.z) / 0.4, -0.999, 0.999) + 1) * TREE_STAGES[stage].sectors / 2);
      const key = `${stage}${tree.broadleaf ? 1 : 0}${bearing}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(tree);
    }
    const geometries = {};
    const matrix = new THREE.Matrix4(),
      turn = new THREE.Quaternion(),
      up = new THREE.Vector3(0, 1, 0);
    for (const [key, list] of groups)
    {
      const stage = Number(key[0]),
        kind = Number(key[1]);
      const detail = Math.max(0.1, this.quality.treeDetail * TREE_STAGES[stage].detail);
      const geometry = geometries[key.slice(0, 2)] ??= kind ? broadleafGeometry(detail, 2 + stage) : pineGeometry(detail, 5 + stage);
      const mesh = new THREE.InstancedMesh(geometry, this.treeMaterials[kind], list.length);
      list.forEach((t, i) => mesh.setMatrixAt(i, matrix.compose(new THREE.Vector3(t.x, t.y, t.z), turn.setFromAxisAngle(up, t.turn), new THREE.Vector3(t.scale, t.scale, t.scale))));
      this.scene.add(mesh);
      this.treeMeshes.push(mesh);
    }
  }

  /**
   * Show the grass and brush one camera can see, just before it draws
   * @param {string} name - Each view keeps its own, so they do not gather in turns
   * @param {THREE.PerspectiveCamera} camera
   */
  prepareView(name, camera)
  {
    camera.updateMatrixWorld();
    const e = camera.matrixWorld.elements;
    const yaw = Math.atan2(-e[8], e[10]),
      pitch = Math.asin(-e[9]);
    const fov = 2 * Math.atan(Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * Math.max(1, camera.aspect));
    for (const field of this.pickView(name)) field.gather(camera, yaw, pitch, fov);
  }

  /** The same for a camera that can be anywhere and look any way */
  prepareRound(camera)
  {
    for (const field of this.pickView('round')) field.gatherRound(camera);
  }

  /** Hide the plants of every other view, and return the fields of this one */
  pickView(name)
  {
    const { grass, brush, msaaSamples } = this.quality;
    if (!this.views.has(name))
    {
      const wanted = [['grass', grass], ['brush', brush]].filter(([, density]) => density > 0);
      this.views.set(name, wanted.map(([kind, density]) => new PlantField(this.scene, this.terrain, this.uniforms, kind, density, msaaSamples)));
    }
    for (const [view, fields] of this.views)
      for (const field of fields) field.mesh.visible = view === name;
    return this.views.get(name);
  }

  dispose()
  {
    for (const mesh of this.treeMeshes)
    {
      this.scene.remove(mesh);
      mesh.geometry.dispose();
      mesh.dispose();
    }
    this.treeMeshes = [];
    this.treeMaterials.forEach(material => material.dispose());
    for (const fields of this.views.values()) fields.forEach(field => field.dispose());
    this.views.clear();
  }
}
