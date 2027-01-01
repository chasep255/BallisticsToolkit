import * as THREE from 'three';
import
{
  Config
}
from './config.js';

/**
 * Terrain - the shape of the range.
 *
 * One grid of heights is the single source of truth: the ground mesh, bullet
 * impacts, target placement, animals, grass and the focus raycast all read it.
 * The grid is fan shaped. Rows get further apart with distance and columns
 * spread out with it, so detail goes where a scope at the bench can see it.
 *
 * Units are meters. X = crossrange, Y = up, Z = -downrange.
 */

// Grid layout. Rows start ROW_START behind the shooter.
const COLS = 224;
const ROWS = 514;
const ROW_START = 12.0;
const ROW_STEP = 1.2; // Spacing of the first row
const ROW_GROWTH = 0.0045; // Extra spacing per meter of distance
const HALF_WIDTH = 60.0; // Half width at the first row
const EDGE_BLEND = 90; // m over which the edge of the map turns into open country
const HALF_WIDTH_GROWTH = 0.235; // tan of a little more than the widest view
const COL_WARP = 2.0; // Packs columns toward the middle
const COL_WARP_SINH = Math.sinh(COL_WARP);

/** The same mapping for shaders. Needs uHeight and uGround samplers bound. */
export const TERRAIN_GLSL = `
uniform highp sampler2D uHeight;
uniform sampler2D uGround;
vec2 gridAt(vec2 xz) {
  float d = max(${ROW_START.toFixed(1)} - xz.y, 0.0);
  float row = log(1.0 + ${ROW_GROWTH.toFixed(5)} * d / ${ROW_STEP.toFixed(2)}) / ${ROW_GROWTH.toFixed(5)};
  float s = xz.x / (${HALF_WIDTH.toFixed(1)} + ${HALF_WIDTH_GROWTH.toFixed(4)} * d) * ${COL_WARP_SINH.toFixed(6)};
  float col = (log(s + sqrt(s * s + 1.0)) / ${COL_WARP.toFixed(1)} + 1.0) * 0.5 * ${(COLS - 1).toFixed(1)};
  return clamp(vec2(col, row), vec2(0.0), vec2(${(COLS - 1).toFixed(1)}, ${(ROWS - 1).toFixed(1)}));
}
vec2 gridUv(vec2 grid) { return (grid + 0.5) / vec2(${COLS.toFixed(1)}, ${ROWS.toFixed(1)}); }
float groundAt(vec2 xz) {
  vec2 g = min(gridAt(xz), vec2(${(COLS - 1.001).toFixed(3)}, ${(ROWS - 1.001).toFixed(3)}));
  ivec2 i = ivec2(g);
  vec2 f = g - vec2(i);
  float a = texelFetch(uHeight, i, 0).r, b = texelFetch(uHeight, i + ivec2(1, 0), 0).r;
  float c = texelFetch(uHeight, i + ivec2(0, 1), 0).r, d = texelFetch(uHeight, i + ivec2(1, 1), 0).r;
  return f.x + f.y < 1.0 ? a + (b - a) * f.x + (c - a) * f.y : d + (c - d) * (1.0 - f.x) + (b - d) * (1.0 - f.y);
}
`;

const smoothstep = (a, b, x) =>
{
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Repeatable 0..1 random number for a pair of integers */
export function hash2(x, y)
{
  let h = Math.imul(x | 0, 374761393) + Math.imul(y | 0, 668265263) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// Slopes at the corners of the noise, which neighboring points ask for again and again
const CORNERS = 8192;
const cornerX = new Int32Array(CORNERS).fill(0x7fffffff),
  cornerY = new Int32Array(CORNERS),
  cornerCos = new Float64Array(CORNERS),
  cornerSin = new Float64Array(CORNERS);

function cornerAt(cx, cy)
{
  const i = (Math.imul(cx, 73) + Math.imul(cy, 1031)) & (CORNERS - 1);
  if (cornerX[i] !== cx || cornerY[i] !== cy)
  {
    const a = hash2(cx, cy) * Math.PI * 2;
    cornerX[i] = cx;
    cornerY[i] = cy;
    cornerCos[i] = Math.cos(a);
    cornerSin[i] = Math.sin(a);
  }
  return i;
}

/** Smooth noise, about -1..1 */
export function noise2(x, y)
{
  const ix = Math.floor(x),
    iy = Math.floor(y);
  const fx = x - ix,
    fy = y - iy;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  let i = cornerAt(ix, iy);
  const a = cornerCos[i] * fx + cornerSin[i] * fy;
  i = cornerAt(ix + 1, iy);
  const b = cornerCos[i] * (x - (ix + 1)) + cornerSin[i] * fy;
  i = cornerAt(ix, iy + 1);
  const c = cornerCos[i] * fx + cornerSin[i] * (y - (iy + 1));
  i = cornerAt(ix + 1, iy + 1);
  const d = cornerCos[i] * (x - (ix + 1)) + cornerSin[i] * (y - (iy + 1));
  const top = a * (1 - u) + b * u;
  const bottom = c * (1 - u) + d * u;
  return (top * (1 - v) + bottom * v) * 1.5;
}

// ===== BERMS =====

/**
 * How the dirt behind a rack was pushed up. Heights are in rack heights, lengths in meters.
 * height, width (extra), depth of the top, lean (one end higher), notch (dip in the middle),
 * wings (left and right arms reaching toward the shooter), piles (loose heaps dumped beside it),
 * grass (0 bare .. 1 overgrown), soil (0 sandy .. 1 dark)
 */
const BERM_STYLES = {
  fresh:
  {
    height: 1.25,
    soil: 0.15
  },
  tall:
  {
    height: 1.95,
    width: 0.4,
    depth: 1.8,
    grass: 0.35,
    soil: 0.4
  },
  long:
  {
    height: 1.25,
    width: 3.4,
    depth: 0.8,
    grass: 0.75,
    soil: 0.6
  },
  leaning:
  {
    height: 1.6,
    width: 0.8,
    lean: 0.24,
    grass: 0.3,
    soil: 0.25
  },
  bay:
  {
    height: 1.55,
    wings: [1, 1],
    grass: 0.5,
    soil: 0.35
  },
  corner:
  {
    height: 1.4,
    wings: [1, 0],
    lean: -0.14,
    soil: 0.8
  },
  twin:
  {
    height: 1.75,
    width: 1.8,
    notch: 0.27,
    grass: 0.6,
    soil: 0.5
  },
  dumped:
  {
    height: 1.35,
    piles: 3,
    soil: 1.0
  }
};

/** Work out one rack's berm in world meters, or null if it has none */
export function bermShape(rack)
{
  if (rack.hasBerm === false) return null;
  const style = BERM_STYLES[rack.berm] ?? BERM_STYLES.fresh;
  const seed = Math.round(rack.x * 13 + rack.z * 7);
  // Tall frames do not need as much dirt above them
  const extra = 1 + (style.height - 1) * Math.min(1, 1 / rack.rackHeight);
  const height = rack.rackHeight * extra;
  const width = rack.rackWidth * 1.1 + (style.width ?? 0);
  const lean = style.lean ?? 0;
  const shape = {
    x: rack.x,
    foot: rack.z - 0.5, // The front slope starts just behind the frame
    height,
    width,
    depth: style.depth ?? 1.0,
    lean,
    notch: style.notch ?? 0,
    // Loose dirt will not stand steeper than about its angle of repose. The face
    // toward the shooter is dressed a little steeper, the back is left to slump.
    front: height * 0.75,
    back: height * 1.7,
    side: height * (1 + Math.abs(lean)) * 1.35,
    grass: style.grass ?? 0,
    soil: style.soil ?? 0,
    seed,
    heaps: [] // Ridges of dirt: {x, near, far, height, run}, near and far are world z
  };
  (style.wings ?? []).forEach((on, k) =>
  {
    if (!on) return;
    const h = height * 0.62;
    shape.heaps.push(
    {
      x: rack.x + (k ? 1 : -1) * (width / 2 + 0.95 + h * 1.3),
      near: rack.z + 0.9 + hash2(seed, k) * 0.8,
      far: rack.z - 0.5 - height,
      height: h,
      run: h * 1.4
    });
  });
  for (let k = 0; k < (style.piles ?? 0); k++)
  {
    const h = 0.45 + 0.45 * hash2(seed, k + 5);
    const z = rack.z - 0.2 - 1.6 * hash2(seed + 3, k);
    shape.heaps.push(
    {
      x: rack.x - (width / 2 + 1.1 + k * 1.25 + 0.4 * hash2(seed + 1, k)),
      near: z,
      far: z - 0.25,
      height: h,
      run: h * 1.4
    });
  }
  const halfWidth = width / 2 + shape.side + 0.4;
  shape.minX = Math.min(rack.x - halfWidth, ...shape.heaps.map(h => h.x - h.run)) - 0.1;
  shape.maxX = Math.max(rack.x + halfWidth, ...shape.heaps.map(h => h.x + h.run)) + 0.1;
  shape.near = Math.max(shape.foot + 0.2, ...shape.heaps.map(h => h.near + h.run + 0.1));
  shape.far = shape.foot - (shape.front + shape.depth + shape.back + 0.4);
  return shape;
}

/**
 * Height of a berm above the ground it stands on, in meters. A little below zero outside
 * its edge, so the skirt tucks into the ground.
 */
export function bermRise(shape, x, z)
{
  const dx = x - shape.x,
    dz = shape.foot - z;
  const half = shape.width / 2 + shape.side;
  const lump = noise2(dx * 1.1 + shape.seed, dz * 1.3 + shape.seed * 0.7);
  const across = (half - Math.abs(dx) + lump * 0.25) / shape.side;
  const along = Math.min(dz / shape.front, (shape.front + shape.depth + shape.back - dz + lump * 0.2) / shape.back);
  const t = Math.min(1, Math.max(0, Math.min(across, along)));
  // Rounded shoulders, and a crest that wanders
  const crest = (1 + shape.lean * Math.max(-1, Math.min(1, dx / (shape.width * 0.6)))) *
    (1 - shape.notch * Math.exp(-((dx / (shape.width * 0.17)) ** 2))) * (1 + 0.10 * noise2(dx * 0.8 + shape.seed * 1.7, dz * 0.7));
  let edge = t;
  let rise = shape.height * crest * Math.sin(t * Math.PI / 2) ** 1.15;
  for (const heap of shape.heaps)
  {
    const away = Math.hypot(x - heap.x, z - Math.max(heap.far, Math.min(heap.near, z)));
    const s = Math.min(1, Math.max(0, 1 - (away - lump * 0.12) / heap.run));
    edge = Math.max(edge, s);
    rise = Math.max(rise, heap.height * (1 + 0.14 * lump) * Math.sin(s * Math.PI / 2) ** 1.2);
  }
  return rise + lump * 0.05 * edge - 0.10 * (1 - edge);
}

/**
 * Gullies rain has cut down the sides of a berm, 0 = none to 1 = deepest. They run downhill from
 * the crest and fan out round the ends.
 */
export function bermRut(shape, x, z)
{
  const crest = shape.foot - shape.front - shape.depth / 2;
  const dx = x - shape.x;
  const end = Math.max(-shape.width / 2, Math.min(shape.width / 2, dx));
  const out = Math.hypot(dx - end, z - crest);
  // Position around the berm, so the lines spread at the ends like spokes
  const around = end + Math.atan2(dx - end, Math.abs(z - crest)) * 1.8 + (z < crest ? 40 : 0);
  const wander = 0.35 * noise2(x * 0.9 + shape.seed, z * 0.9);
  const line = 1 - Math.abs(noise2((around + wander) * 1.05 + shape.seed * 0.37, out * 0.16 + shape.seed));
  const top = shape.depth / 2 + shape.front * 0.12;
  return smoothstep(0.70, 0.98, line) * smoothstep(top, top + shape.front * 0.45, out) * (1 - 0.6 * shape.grass);
}

/** Sun reaching a point on or beside a berm past the berm itself, 0 to 1 with a soft edge */
export function bermSunlight(shape, sun, x, z, rise)
{
  const flat = Math.hypot(sun.x, sun.z);
  const climb = sun.y / flat;
  let open = 1;
  for (let s = 0.7; open > 0 && s * climb < shape.height * 1.3 - rise; s += 0.55 + s * 0.08)
  {
    const gap = rise + s * climb - Math.max(0, bermRise(shape, x + sun.x / flat * s, z + sun.z / flat * s));
    open = Math.min(open, smoothstep(-0.25, 0.12, gap / (0.6 + 0.1 * s)));
  }
  return open;
}

export class Terrain
{
  /**
   * @param {Object[]} racks - {x, z, rackWidth, rackHeight, hasBerm, berm} for each rack to seat in the ground
   */
  constructor(racks)
  {
    this.cols = COLS;
    this.rows = ROWS;
    this.eyeY = Config.SHOOTER_HEIGHT;
    this.datum = 0;
    this.datum = this.naturalHeight(0, 0);
    this.pads = [];
    this.buildPads(racks);
    this.heights = new Float32Array(COLS * ROWS);
    for (let r = 0; r < ROWS; r++)
    {
      const z = Terrain.rowZ(r);
      for (let c = 0; c < COLS; c++)
      {
        this.heights[r * COLS + c] = this.shapedHeight(Terrain.colX(c, z), z);
      }
    }
  }

  static rowZ(row)
  {
    return ROW_START - ROW_STEP * (Math.exp(ROW_GROWTH * row) - 1) / ROW_GROWTH;
  }

  static halfWidthAt(z)
  {
    return HALF_WIDTH + HALF_WIDTH_GROWTH * Math.max(0, ROW_START - z);
  }

  static colX(col, z)
  {
    const t = col / (COLS - 1) * 2 - 1;
    return Terrain.halfWidthAt(z) * Math.sinh(COL_WARP * t) / COL_WARP_SINH;
  }

  /** The land before anything was built on it */
  naturalHeight(x, z)
  {
    const d = -z;
    // Off the firing knoll, down across a draw, over a low rise, then up the far side
    const along = -6.2 * smoothstep(22, 270, d) + 5.4 * smoothstep(330, 530, d) - 4.6 * smoothstep(560, 740, d) +
      14.0 * smoothstep(760, 1180, d) + 25.0 * smoothstep(1130, 1980, d) + 16.0 * smoothstep(1800, 2300, d);
    // The valley walls close in on both sides, unevenly, with spurs running down into it
    const middle = 9 * noise2(d / 420, 3.7);
    const off = Math.abs(x - middle);
    const wall = smoothstep(26, 230, off + 14 * noise2(x / 120 + 40, d / 210)) * smoothstep(40, 420, d);
    const spur = 1 - Math.abs(noise2(d / 170 + (x > middle ? 11 : 31), x / 420));
    const sides = wall * (12 + 9 * noise2(x / 310 + 9, d / 380) + 13 * spur * spur) + 0.018 * Math.max(0, off - 60) * smoothstep(200, 900, d);
    // Rolling ground, quiet right at the bench and bolder further out
    const calm = smoothstep(8, 130, Math.hypot(x, d)) * (0.75 + smoothstep(250, 1300, d) * 1.1);
    const rolls = calm * (2.3 * noise2(x / 105 + 5, d / 150) + 0.95 * noise2(x / 41, d / 58 + 20) * (0.7 + wall) + 0.10 * noise2(x / 11, d / 13));
    return along + sides + rolls - this.datum;
  }

  /** Land with the target pads graded into it */
  shapedHeight(x, z)
  {
    const h = this.naturalHeight(x, z);
    let left = 1, // Share of natural ground still showing
      sum = 0,
      total = 0;
    for (const p of this.pads)
    {
      const dx = x - p.x,
        dz = z - p.z;
      const reach = p.flat + p.apron;
      if (Math.abs(dx) > reach || Math.abs(dz) > reach) continue;
      const r = Math.hypot(dx, dz);
      if (r >= reach) continue;
      // Weights go to infinity on the level part, so one pad's apron never tilts another pad
      const natural = smoothstep(p.flat, reach, r);
      const weight = (1 - natural) / (natural + 1e-4);
      left *= natural;
      sum += p.y * weight;
      total += weight;
    }
    return total > 0 ? h * left + sum / total * (1 - left) : h;
  }

  /**
   * Grade a level pad for each rack, near to far. Where the ground or an earlier berm
   * would hide a rack from the bench, its pad is raised until the whole frame shows.
   */
  buildPads(racks)
  {
    const sorted = [...racks].sort((a, b) => b.z - a.z);
    for (const rack of sorted)
    {
      const flat = rack.rackWidth * 1.1 + 1.6;
      let y = this.shapedHeight(rack.x, rack.z);
      for (const side of [-0.5, 0, 0.5])
      {
        const tx = rack.x + side * rack.rackWidth;
        const length = Math.hypot(tx, rack.z);
        for (let s = 20; s < length - flat; s += 1.5)
        {
          const t = s / length;
          const block = this.blockerHeight(tx * t, rack.z * t) + 0.45;
          y = Math.max(y, this.eyeY + (block - this.eyeY) / t);
        }
      }
      const rise = Math.abs(y - this.naturalHeight(rack.x, rack.z));
      this.pads.push(
      {
        x: rack.x,
        z: rack.z,
        y,
        flat,
        apron: 9 + rise * 7,
        rackWidth: rack.rackWidth,
        rackHeight: rack.rackHeight,
        berm: bermShape(rack)
      });
    }
  }

  /**
   * The nearest spot to (x, z) where something standing on the ground shows from the bench,
   * all but its bottom 0.4 m, without standing in front of a rack
   * @param {Object[]} taken - {x, z} of spots already used, to keep 10 m away from
   * @returns {{x: number, z: number}} Meters. The spot asked for if nothing close by is better
   */
  openSpot(x, z, taken = [])
  {
    const tries = [];
    for (let dz = -60; dz <= 60; dz += 6)
      for (let dx = -14; dx <= 14; dx += 2) tries.push([dx, dz]);
    // Moving sideways changes the look of the range more than moving nearer or farther
    const cost = ([dx, dz]) => Math.hypot(dx * 3, dz);
    tries.sort((a, b) => cost(a) - cost(b));
    for (const [dx, dz] of tries)
    {
      const px = x + dx,
        pz = z + dz;
      if (this.pads.some(p => Math.hypot(px - p.x, pz - p.z) < p.flat + 1 ||
          (p.z < pz && Math.abs(px / pz - p.x / p.z) * -p.z < p.rackWidth / 2 + 0.5))) continue;
      if (taken.some(p => Math.hypot(px - p.x, pz - p.z) < 10)) continue;
      if (this.hiddenHeight(px, pz) < 0.4) return {
        x: px,
        z: pz
      };
    }
    return {
      x,
      z
    };
  }

  /** How far up from the ground at (x, z) hills and berms block the view from the bench, meters */
  hiddenHeight(x, z)
  {
    const length = Math.hypot(x, z);
    const foot = this.heightAt(x, z);
    let hidden = 0;
    for (let s = 10; s < length - 1; s += 1.5)
    {
      const t = s / length;
      const block = this.blockerHeight(x * t, z * t, this.heightAt(x * t, z * t));
      hidden = Math.max(hidden, this.eyeY + (block - this.eyeY) / t - foot);
    }
    return hidden;
  }

  /** Ground, plus the berms already standing on it */
  blockerHeight(x, z, ground = this.shapedHeight(x, z))
  {
    let h = ground;
    for (const
      {
        berm
      }
      of this.pads)
    {
      if (berm && x > berm.minX && x < berm.maxX && z < berm.near && z > berm.far) h = Math.max(h, ground + bermRise(berm, x, z));
    }
    return h;
  }

  /**
   * Height of the ground anywhere, following the same triangles that are drawn
   * @returns {number} Height in meters. Past the edge of the map the edge height carries on
   */
  heightAt(x, z)
  {
    const d = Math.max(0, ROW_START - z);
    let row = Math.log(1 + ROW_GROWTH * d / ROW_STEP) / ROW_GROWTH;
    let col = (Math.asinh(x / (HALF_WIDTH + HALF_WIDTH_GROWTH * d) * COL_WARP_SINH) / COL_WARP + 1) * 0.5 * (COLS - 1);
    row = Math.min(ROWS - 1.001, Math.max(0, row));
    col = Math.min(COLS - 1.001, Math.max(0, col));
    const r = Math.floor(row),
      c = Math.floor(col);
    const v = row - r,
      u = col - c;
    const i = r * COLS + c;
    const h = this.heights;
    if (u + v < 1) return h[i] + (h[i + 1] - h[i]) * u + (h[i + COLS] - h[i]) * v;
    return h[i + COLS + 1] + (h[i + COLS] - h[i + COLS + 1]) * (1 - u) + (h[i + 1] - h[i + COLS + 1]) * (1 - v);
  }

  /** Unit normal of the ground at a point */
  normalAt(x, z, target = new THREE.Vector3())
  {
    const e = 0.75;
    return target.set(this.heightAt(x - e, z) - this.heightAt(x + e, z), 2 * e, this.heightAt(x, z - e) - this.heightAt(x, z + e)).normalize();
  }

  /**
   * Distance along a ray to the ground
   * @returns {number|null} Meters, or null when the ray never comes down
   */
  rayDistance(origin, direction, near = 0, far = 2600)
  {
    let t = near;
    let last = near;
    for (let i = 0; i < 4000 && t < far; i++)
    {
      const gap = origin.y + direction.y * t - this.heightAt(origin.x + direction.x * t, origin.z + direction.z * t);
      if (gap <= 0)
      {
        let lo = last,
          hi = t;
        for (let k = 0; k < 24; k++)
        {
          const mid = (lo + hi) / 2;
          if (origin.y + direction.y * mid > this.heightAt(origin.x + direction.x * mid, origin.z + direction.z * mid)) lo = mid;
          else hi = mid;
        }
        return hi;
      }
      last = t;
      // The ground is never steeper than about 1:1.5, so this cannot step through it
      t += Math.max(0.4, gap * 0.6);
    }
    return null;
  }

  /** Heights as a texture for vertex shaders */
  createHeightTexture()
  {
    const texture = new THREE.DataTexture(this.heights, COLS, ROWS, THREE.RedFormat, THREE.FloatType);
    texture.needsUpdate = true;
    return texture;
  }

  /**
   * Ground texture: slope x, slope z, light (1 = open), wear (1 = bare dirt).
   * @param {THREE.Vector3} sun - Unit vector toward the sun
   * @param {Object[]} trees - {x, z, scale, broadleaf} casting shade
   */
  createGroundTexture(sun, trees)
  {
    const data = new Uint8Array(COLS * ROWS * 4);
    const light = this.bakeLight(sun, trees);
    const n = new THREE.Vector3();
    for (let r = 0; r < ROWS; r++)
    {
      const z = Terrain.rowZ(r);
      for (let c = 0; c < COLS; c++)
      {
        const x = Terrain.colX(c, z);
        const i = r * COLS + c;
        this.normalAt(x, z, n);
        data[i * 4] = Math.round((n.x * 0.5 + 0.5) * 255);
        data[i * 4 + 1] = Math.round((n.z * 0.5 + 0.5) * 255);
        data[i * 4 + 2] = Math.round(light[i] * 255);
        data[i * 4 + 3] = Math.round(this.wearAt(x, z) * 255);
      }
    }
    const texture = new THREE.DataTexture(data, COLS, ROWS, THREE.RGBAFormat, THREE.UnsignedByteType);
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.needsUpdate = true;
    return texture;
  }

  /** Call fn(index, x, z) for every grid point in a box */
  eachPoint(minX, maxX, minZ, maxZ, fn)
  {
    const rowAt = (z) => Math.log(1 + ROW_GROWTH * Math.max(0, ROW_START - z) / ROW_STEP) / ROW_GROWTH;
    const last = Math.min(ROWS - 1, Math.floor(rowAt(minZ)));
    for (let r = Math.max(0, Math.ceil(rowAt(maxZ))); r <= last; r++)
    {
      const z = Terrain.rowZ(r);
      const width = Terrain.halfWidthAt(z);
      const colAt = (x) => (Math.asinh(x / width * COL_WARP_SINH) / COL_WARP + 1) * 0.5 * (COLS - 1);
      const end = Math.min(COLS - 1, Math.floor(colAt(maxX)));
      for (let c = Math.max(0, Math.ceil(colAt(minX))); c <= end; c++) fn(r * COLS + c, Terrain.colX(c, z), z);
    }
  }

  /**
   * Work out once how much light reaches each grid point, so none of it costs anything while
   * playing: long shadows from trees and berms, and the soft darkening where things meet the ground.
   * @returns {Float32Array} 1 = open
   */
  bakeLight(sun, trees)
  {
    const light = new Float32Array(COLS * ROWS).fill(1);
    const flat = Math.hypot(sun.x, sun.z);
    const ax = -sun.x / flat, // The way shadows fall
      az = -sun.z / flat;
    const stretch = flat / sun.y; // Shadow length per meter of height

    for (const t of trees)
    {
      const s = t.scale;
      const length = 11.5 * s * stretch;
      const reach = 4.5 * s;
      const tipX = t.x + ax * length,
        tipZ = t.z + az * length;
      this.eachPoint(Math.min(t.x, tipX) - reach, Math.max(t.x, tipX) + reach, Math.min(t.z, tipZ) - reach, Math.max(t.z, tipZ) + reach, (i, x, z) =>
      {
        const dx = x - t.x,
          dz = z - t.z;
        const along = (dx * ax + dz * az) / length; // 0 at the trunk, 1 at the tip
        const across = Math.abs(dx * az - dz * ax) / s;
        let dark;
        if (t.broadleaf) dark = 1 - smoothstep(0.45, 1.15, Math.hypot(across / 4.0, (along - 0.64) / 0.40));
        else
        {
          // A pine throws a long spear
          const wide = 2.9 * (1 - along) + 0.5;
          dark = (1 - smoothstep(wide * 0.35, wide * 1.25, across)) * smoothstep(-0.10, 0.12, along) * (1 - smoothstep(0.82, 1.08, along));
        }
        // Little sky reaches the ground right under the branches
        const under = 1 - smoothstep(0.3, 1, Math.hypot(dx, dz) / (3.0 * s));
        light[i] *= (1 - 0.82 * dark) * (1 - 0.45 * under);
      });
    }
    // Light finds its way into even the thickest woods
    for (let i = 0; i < light.length; i++) light[i] = 0.16 + 0.84 * light[i];

    for (const p of this.pads)
    {
      const shape = p.berm;
      if (shape)
      {
        const length = shape.height * 1.3 * stretch;
        this.eachPoint(shape.minX - 2 + Math.min(0, ax * length), shape.maxX + 2 + Math.max(0, ax * length),
          shape.far - 2 + Math.min(0, az * length), shape.near + 2 + Math.max(0, az * length), (i, x, z) =>
          {
            const rise = Math.max(0, bermRise(shape, x, z));
            // How much of the sky the dirt blocks
            let wall = 0;
            for (let k = 0; k < 6; k++)
            {
              const a = k * Math.PI / 3;
              wall += Math.min(1, Math.max(0, bermRise(shape, x + Math.cos(a) * 1.3, z + Math.sin(a) * 1.3) - rise) / 1.3) / 6;
            }
            light[i] *= (0.3 + 0.7 * bermSunlight(shape, sun, x, z, rise)) * (1 - 0.8 * wall);
          });
      }
      // Trampled, shaded ground right under the frame
      const half = (p.flat - 1.6) / 2.2;
      this.eachPoint(p.x - half - 1, p.x + half + 1, p.z - 1.2, p.z + 1.2, (i, x, z) =>
      {
        const away = Math.hypot(Math.max(0, Math.abs(x - p.x) - half), z - p.z);
        light[i] *= 1 - 0.22 * (1 - smoothstep(0.2, 1.2, away));
      });
    }
    return light;
  }

  /** How far traffic has worn the grass away: the service track and the target pads */
  wearAt(x, z)
  {
    const track = Math.abs(x - this.trackX(z));
    let wear = 0.85 * (1 - smoothstep(1.0, 2.6, Math.abs(track - 0.2)));
    for (const p of this.pads)
    {
      const r = Math.hypot(x - p.x, (z - p.z) * 0.8);
      wear = Math.max(wear, 0.8 * (1 - smoothstep(p.flat * 0.5, p.flat + 2.5, r)));
    }
    return wear;
  }

  /**
   * Wear the grass away in round spots, and let it grow back where the last spots were
   * @param {THREE.DataTexture} texture - From createGroundTexture()
   * @param {Object[]} spots - {x, z}
   * @param {number} radius - In meters
   */
  wearSpots(texture, spots, radius)
  {
    const data = texture.image.data;
    for (const [i, wear] of this.spotWear ?? []) data[i] = wear;
    this.spotWear = new Map();
    for (const s of spots)
    {
      this.eachPoint(s.x - radius, s.x + radius, s.z - radius, s.z + radius, (i, x, z) =>
      {
        const a = i * 4 + 3;
        const wear = 255 * 0.95 * (1 - smoothstep(0.35, 1, Math.hypot(x - s.x, z - s.z) / radius));
        if (wear <= data[a]) return;
        if (!this.spotWear.has(a)) this.spotWear.set(a, data[a]);
        data[a] = Math.round(wear);
      });
    }
    texture.needsUpdate = true;
  }

  /** Center line of the service track that runs up the range */
  trackX(z)
  {
    const d = -z;
    return 27 * smoothstep(20, 140, d) - 7 * smoothstep(520, 640, d) + 6 * noise2(d / 160, 71.3);
  }

  /**
   * Ground mesh
   * @param {THREE.Material} material
   * @param {number} step - Use every step-th column and row
   */
  createMesh(material, step = 1)
  {
    const geometry = new THREE.BufferGeometry();
    const positions = new Float32Array(COLS * ROWS * 3);
    const uvs = new Float32Array(COLS * ROWS * 2);
    for (let r = 0; r < ROWS; r++)
    {
      const z = Terrain.rowZ(r);
      for (let c = 0; c < COLS; c++)
      {
        const i = r * COLS + c;
        positions[i * 3] = Terrain.colX(c, z);
        positions[i * 3 + 1] = this.heights[i];
        positions[i * 3 + 2] = z;
        uvs[i * 2] = (c + 0.5) / COLS;
        uvs[i * 2 + 1] = (r + 0.5) / ROWS;
      }
    }
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(Terrain.meshIndex(step));
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.name = 'Ground';
    // Marching the height field is exact and far cheaper than testing every triangle
    mesh.raycast = (raycaster, intersects) =>
    {
      const distance = this.rayDistance(raycaster.ray.origin, raycaster.ray.direction, raycaster.near, Math.min(raycaster.far, 2600));
      if (distance === null) return;
      intersects.push(
      {
        distance,
        point: raycaster.ray.at(distance, new THREE.Vector3()),
        object: mesh
      });
    };
    return mesh;
  }

  /**
   * Plain land on both sides and behind the bench. Nothing seen from the bench reaches it, so only a camera
   * that leaves the bench needs it.
   */
  createSurroundings(material)
  {
    const REACH = 3200, // m
      STRIPS = 22;
    const positions = [],
      uvs = [],
      index = [];
    // The ground there looks like the nearest part of the map in a mirror, squeezed more the farther out it is
    const mirror = (away, room) => room * (1 - Math.exp(-away / room));
    const colAt = (x, z) => (Math.asinh(x / Terrain.halfWidthAt(z) * COL_WARP_SINH) / COL_WARP + 1) * 0.5 * (COLS - 1);
    const rowAt = z => Math.log(1 + ROW_GROWTH * (ROW_START - z) / ROW_STEP) / ROW_GROWTH;
    const add = (x, z, away) =>
    {
      const half = Terrain.halfWidthAt(z),
        beside = Math.max(0, Math.abs(x) - half);
      const col = beside > 0 ? colAt(Math.sign(x) * (half - mirror(beside, half * 0.8)), z) : colAt(x, z),
        last = Terrain.rowZ(ROWS - 1);
      const row = rowAt(z > ROW_START ? ROW_START - mirror(z - ROW_START, 40) : z < last ? last + mirror(last - z, 400) : z);
      positions.push(x, this.surroundingHeight(x, z, away), z);
      uvs.push((col + 0.5) / COLS, (row + 0.5) / ROWS);
    };
    /** Sew rows of points together, `wide` to a row */
    const sew = (first, wide, flip) =>
    {
      for (let i = first; i + wide < positions.length / 3; i++)
      {
        if ((i - first) % wide === wide - 1) continue;
        const a = i,
          b = i + 1,
          d = i + wide,
          e = d + 1;
        if (flip) index.push(a, d, b, b, d, e);
        else index.push(a, b, d, b, e, d);
      }
    };
    for (const side of [-1, 1])
    {
      const first = positions.length / 3;
      for (let row = 0; row < ROWS; row++)
      {
        const z = Terrain.rowZ(row);
        for (let k = 0; k <= STRIPS; k++)
        {
          const away = REACH * (k / STRIPS) ** 2.5;
          add(side * (Terrain.halfWidthAt(z) + away), z, away);
        }
      }
      sew(first, STRIPS + 1, side < 0);
    }
    const first = positions.length / 3;
    const across = []; // Along the first row, then on past both ends of it
    for (let k = STRIPS; k > 0; k--) across.push(-HALF_WIDTH - REACH * (k / STRIPS) ** 2.5);
    for (let col = 0; col < COLS; col++) across.push(Terrain.colX(col, ROW_START));
    for (let k = 1; k <= STRIPS; k++) across.push(HALF_WIDTH + REACH * (k / STRIPS) ** 2.5);
    for (let k = STRIPS; k >= 0; k--)
    {
      const back = REACH * (k / STRIPS) ** 2.5;
      for (const x of across) add(x, ROW_START + back, Math.max(back, Math.abs(x) - HALF_WIDTH));
    }
    sew(first, across.length, false);

    // Under the mountains and out past both sides of them
    const end = Terrain.rowZ(ROWS - 1),
      under = positions.length / 3;
    for (let k = 0; k <= 12; k++)
    {
      const beyond = 9200 * (k / 12) ** 2;
      for (let i = -STRIPS; i <= STRIPS; i++)
      {
        const x = Math.sign(i) * 9000 * Math.abs(i / STRIPS) ** 1.6;
        add(x, end - beyond, 0);
        const level = THREE.MathUtils.smoothstep(beyond, 0, 1000);
        const at = positions.length - 2;
        positions[at] = this.surroundingHeight(x, end) * (1 - level) + 12 * level - 4;
      }
    }
    sew(under, 2 * STRIPS + 1, true);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(index);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    mesh.name = 'Surroundings';
    mesh.raycast = () =>
    {};
    return mesh;
  }

  /** Height past the edge of the map, which eases over into the natural land */
  surroundingHeight(x, z, away = Math.max(0, Math.abs(x) - Terrain.halfWidthAt(z)))
  {
    const k = THREE.MathUtils.smoothstep(away, 0, EDGE_BLEND);
    return this.heightAt(x, z) * (1 - k) + (k > 0 ? this.naturalHeight(x, z) * k : 0);
  }

  /** Whether the map covers this place */
  static covers(x, z)
  {
    return z < ROW_START && Math.abs(x) < Terrain.halfWidthAt(z);
  }

  static meshIndex(step)
  {
    const index = [];
    const next = (i, last) => Math.min(i + step, last);
    for (let r = 0; r < ROWS - 1; r = next(r, ROWS - 1))
    {
      const r1 = next(r, ROWS - 1);
      for (let c = 0; c < COLS - 1; c = next(c, COLS - 1))
      {
        const c1 = next(c, COLS - 1);
        const a = r * COLS + c,
          b = r * COLS + c1,
          d = r1 * COLS + c,
          e = r1 * COLS + c1;
        index.push(a, b, d, b, e, d);
      }
    }
    return new THREE.BufferAttribute(new Uint32Array(index), 1);
  }
}
