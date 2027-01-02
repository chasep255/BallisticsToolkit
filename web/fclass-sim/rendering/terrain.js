// terrain.js - The shape of the range.
//
// One fan-shaped grid of heights is the single source of truth: the ground mesh, grass, trees,
// poles and shadows all read it. Rows get further apart with distance and columns spread out
// with it, so detail goes where it can be seen. The berms at the targets are too steep for the
// grid that far out, so they have a mesh of their own.
//
// Units are yards. X = crossrange, Y = up, Z = -downrange. The pit floor is at 0.

import * as THREE from 'three';
import * as Range from '../core/range-constants.js';

// Grid layout. Rows start ROW_START behind the shooter.
const COLS = 200;
const ROWS = 520;
const ROW_START = 12.0;
const ROW_STEP = 1.2; // Spacing of the first row
const ROW_GROWTH = 0.0045; // Extra spacing per yard of distance
const HALF_WIDTH = 60.0; // Half width at the first row
const HALF_WIDTH_GROWTH = 0.30;
const COL_WARP = 2.2; // Packs columns toward the middle
const COL_WARP_SINH = Math.sinh(COL_WARP);

const PRONE_HEIGHT = 1.1; // How far the firing line is below the shooter's eye
const YARD_LINES = [200, 300, 500, 600, 800, 900, 1000, 1200]; // Yards from the targets with a raised firing point

// The same mapping for shaders. Needs uHeight and uGround samplers bound.
export const TERRAIN_GLSL = `
uniform highp sampler2D uHeight;
uniform sampler2D uGround;
vec2 gridAt(vec2 xz) {
  float d = max(${ROW_START.toFixed(1)} - xz.y, 0.0);
  float row = log(1.0 + ${ROW_GROWTH.toFixed(5)} * d / ${ROW_STEP.toFixed(2)}) / ${ROW_GROWTH.toFixed(5)};
  float s = xz.x / (${HALF_WIDTH.toFixed(1)} + ${HALF_WIDTH_GROWTH.toFixed(4)} * d) * ${COL_WARP_SINH.toFixed(6)};
  float col = (log(s + sqrt(s * s + 1.0)) / ${COL_WARP.toFixed(2)} + 1.0) * 0.5 * ${(COLS - 1).toFixed(1)};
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

export const smoothstep = (a, b, x) =>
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

/** Smooth noise, about -1..1 */
export function noise2(x, y)
{
  const ix = Math.floor(x),
    iy = Math.floor(y);
  const fx = x - ix,
    fy = y - iy;
  const slope = (cx, cy) =>
  {
    const a = hash2(cx, cy) * Math.PI * 2;
    return Math.cos(a) * (x - cx) + Math.sin(a) * (y - cy);
  };
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const near = slope(ix, iy) * (1 - u) + slope(ix + 1, iy) * u;
  const far = slope(ix, iy + 1) * (1 - u) + slope(ix + 1, iy + 1) * u;
  return (near * (1 - v) + far * v) * 1.5;
}

export class Terrain
{
  /**
   * @param {number} rangeDistance - Yards to the targets
   * @param {number} eyeHeight - The shooter's eye above the pit floor
   */
  constructor(rangeDistance, eyeHeight)
  {
    this.rangeDistance = rangeDistance;
    this.firingHeight = eyeHeight - PRONE_HEIGHT;
    this.yardLines = YARD_LINES.map(yards => rangeDistance - yards).filter(d => d > 75);
    this.heights = new Float32Array(COLS * ROWS);
    for (let r = 0; r < ROWS; r++)
    {
      const z = Terrain.rowZ(r);
      for (let c = 0; c < COLS; c++) this.heights[r * COLS + c] = this.shapedHeight(Terrain.colX(c, z), z);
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
    return Terrain.halfWidthAt(z) * Math.sinh(COL_WARP * (col / (COLS - 1) * 2 - 1)) / COL_WARP_SINH;
  }

  shapedHeight(x, z)
  {
    const d = -z;
    const beyond = d - this.rangeDistance;
    const off = Math.abs(x);
    // The firing line stands level with the targets and slopes off to the range floor
    let h = this.firingHeight * (1 - smoothstep(5, 62, d));
    const inLanes = 1 - smoothstep(27, 33, off);
    for (const line of this.yardLines) h += 0.75 * inLanes * (1 - smoothstep(2.5, 9, Math.abs(d - line)));
    // Nearly level between the flags, rolling outside them
    const calm = smoothstep(15, 90, d);
    h += calm * (0.16 * noise2(x / 34, d / 47) + 0.07 * noise2(x / 9 + 30, d / 13));
    const side = smoothstep(33, 130, off);
    h += calm * side * (11 + 6 * noise2(x / 130 + 9, d / 170) + 2.5 * noise2(x / 45, d / 60 + 20));
    // A shallow ditch along the edge of the lanes
    h -= 0.5 * calm * Math.exp(-(((off - 35.5) / 2.2) ** 2));
    // Level under the berms, then up into the hills
    h *= 1 - (1 - smoothstep(34, 62, off)) * smoothstep(-34, -20, beyond) * (1 - smoothstep(38, 52, beyond));
    h += 9 * smoothstep(30, 110, beyond) + 22 * smoothstep(90, 520, beyond) + 5 * smoothstep(60, 200, beyond) * noise2(x / 150 + 3, d / 190);
    return h;
  }

  /** Height of the ground anywhere, following the same triangles that are drawn */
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

  /** Height of what can be stood on anywhere, with the berms and the land beyond the grid */
  surfaceAt(x, z)
  {
    const inside = z <= ROW_START && Math.abs(x) <= Terrain.halfWidthAt(z);
    const ground = inside ? this.heightAt(x, z) : this.shapedHeight(x, z);
    const beyond = -z - this.rangeDistance;
    if (beyond < -21 || beyond > 53 || Math.abs(x) > 48) return ground;
    const rise = this.bermHeight(x, beyond);
    return Math.max(ground, ground * (1 - Math.min(1, rise / 3)) + rise);
  }

  /** Heights as a texture for vertex shaders */
  createHeightTexture()
  {
    const texture = new THREE.DataTexture(this.heights, COLS, ROWS, THREE.RedFormat, THREE.FloatType);
    texture.needsUpdate = true;
    return texture;
  }

  /**
   * Ground texture: slope x, slope z, light (1 = open), wear (1 = bare dirt)
   * @param {Object[]} trees - {x, z, scale, broadleaf} casting shade
   */
  createGroundTexture(sun, trees)
  {
    const data = new Uint8Array(COLS * ROWS * 4);
    const light = this.bakeLight(sun, trees);
    const e = 0.75;
    for (let r = 0; r < ROWS; r++)
    {
      const z = Terrain.rowZ(r);
      for (let c = 0; c < COLS; c++)
      {
        const x = Terrain.colX(c, z);
        const i = r * COLS + c;
        const nx = this.heightAt(x - e, z) - this.heightAt(x + e, z),
          nz = this.heightAt(x, z - e) - this.heightAt(x, z + e);
        const length = Math.hypot(nx, 2 * e, nz);
        data[i * 4] = Math.round((nx / length * 0.5 + 0.5) * 255);
        data[i * 4 + 1] = Math.round((nz / length * 0.5 + 0.5) * 255);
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
      const colAt = (x) => (Math.asinh(x / Terrain.halfWidthAt(z) * COL_WARP_SINH) / COL_WARP + 1) * 0.5 * (COLS - 1);
      const end = Math.min(COLS - 1, Math.floor(colAt(maxX)));
      for (let c = Math.max(0, Math.ceil(colAt(minX))); c <= end; c++) fn(r * COLS + c, Terrain.colX(c, z), z);
    }
  }

  /** Shade from the trees, worked out once so it costs nothing while playing. 1 = open */
  bakeLight(sun, trees)
  {
    const light = new Float32Array(COLS * ROWS).fill(1);
    const flat = Math.hypot(sun.x, sun.z);
    const ax = -sun.x / flat, // The way shadows fall
      az = -sun.z / flat;
    for (const t of trees)
    {
      const s = t.scale;
      const length = 11.5 * s * flat / sun.y;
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
          const wide = 2.9 * (1 - along) + 0.5;
          dark = (1 - smoothstep(wide * 0.35, wide * 1.25, across)) * smoothstep(-0.10, 0.12, along) * (1 - smoothstep(0.82, 1.08, along));
        }
        const under = 1 - smoothstep(0.3, 1, Math.hypot(dx, dz) / (3.0 * s));
        light[i] *= (1 - 0.75 * dark) * (1 - 0.45 * under);
      });
    }
    // Light finds its way into even the thickest woods
    for (let i = 0; i < light.length; i++) light[i] = 0.18 + 0.82 * light[i];
    return light;
  }

  /** How bare the ground is: the service road, and the firing points */
  wearAt(x, z)
  {
    const d = -z;
    const track = Math.abs(x - Terrain.roadX(d));
    let wear = 0.9 * (1 - smoothstep(0.5, 1.1, Math.abs(track - 0.95))) * (1 - smoothstep(-26, -18, d - this.rangeDistance));
    const inLanes = 1 - smoothstep(22, 27, Math.abs(x));
    for (const line of this.yardLines) wear = Math.max(wear, 0.34 * inLanes * (1 - smoothstep(1.0, 3.2, Math.abs(d - line))));
    return Math.max(wear, 0.4 * inLanes * (1 - smoothstep(1, 5, Math.abs(d))));
  }

  /** Two wheel tracks up the right side, outside the flags */
  static roadX(d)
  {
    return 30.5 + 0.5 * noise2(d / 60, 71.3);
  }

  /** @param {number} step - Draw every so many rows and columns */
  createMesh(material, step)
  {
    const positions = new Float32Array(COLS * ROWS * 3),
      uvs = new Float32Array(COLS * ROWS * 2),
      index = [];
    for (let r = 0; r < ROWS; r++)
    {
      const z = Terrain.rowZ(r);
      for (let c = 0; c < COLS; c++)
      {
        const i = r * COLS + c;
        positions.set([Terrain.colX(c, z), this.heights[i], z], i * 3);
        uvs.set([(c + 0.5) / COLS, (r + 0.5) / ROWS], i * 2);
      }
    }
    for (let r = 0; r < ROWS - 1; r += step)
    {
      for (let c = 0; c < COLS - 1; c += step)
      {
        const a = r * COLS + c,
          right = Math.min(step, COLS - 1 - c),
          down = Math.min(step, ROWS - 1 - r) * COLS;
        index.push(a, a + right, a + down, a + right, a + right + down, a + down);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(index);
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    return mesh;
  }

  /**
   * Plain land on both sides, behind the shooter and under the hills. Nothing seen from the
   * firing line reaches it, so only a camera that leaves the line needs it.
   */
  createSurroundings(material)
  {
    const REACH = 3400,
      STRIPS = 20;
    const positions = [],
      index = [];
    const last = Terrain.rowZ(ROWS - 1);
    const add = (x, z, y = this.shapedHeight(x, z)) => positions.push(x, y, z);
    /** Sew rows of points together, `wide` to a row */
    const sew = (first, wide, flip) =>
    {
      for (let i = first; i + wide < positions.length / 3; i++)
      {
        if ((i - first) % wide === wide - 1) continue;
        const d = i + wide;
        if (flip) index.push(i, d, i + 1, i + 1, d, d + 1);
        else index.push(i, i + 1, d, i + 1, d + 1, d);
      }
    };
    const out = (k) => REACH * (k / STRIPS) ** 2.5;
    for (const side of [-1, 1])
    {
      const first = positions.length / 3;
      for (let r = 0; r < ROWS; r++)
      {
        const z = Terrain.rowZ(r);
        for (let k = 0; k <= STRIPS; k++) add(side * (Terrain.halfWidthAt(z) + out(k)), z);
      }
      sew(first, STRIPS + 1, side < 0);
    }

    // Behind the shooter, all the way across
    const first = positions.length / 3;
    const across = [];
    for (let k = STRIPS; k > 0; k--) across.push(-HALF_WIDTH - out(k));
    for (let c = 0; c < COLS; c++) across.push(Terrain.colX(c, ROW_START));
    for (let k = 1; k <= STRIPS; k++) across.push(HALF_WIDTH + out(k));
    for (let k = STRIPS; k >= 0; k--)
      for (const x of across) add(x, ROW_START + out(k));
    sew(first, across.length, false);

    // Under the hills and out past both sides of them
    const under = positions.length / 3;
    for (let k = 0; k <= 12; k++)
    {
      const beyond = 9200 * (k / 12) ** 2,
        level = smoothstep(0, 1000, beyond);
      for (let i = -STRIPS; i <= STRIPS; i++)
      {
        const x = Math.sign(i) * 9000 * Math.abs(i / STRIPS) ** 1.6;
        add(x, last - beyond, this.shapedHeight(x, last) * (1 - level) + 20 * level - 4);
      }
    }
    sew(under, 2 * STRIPS + 1, true);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setIndex(index);
    geometry.computeVertexNormals();
    const mesh = new THREE.Mesh(geometry, material);
    mesh.frustumCulled = false;
    return mesh;
  }

  // ===== BERMS =====

  /**
   * Height of the berms: one in front of the pits that hides the crew, and the backstop
   * @param {number} beyond - Yards past the target line, negative toward the shooter
   */
  bermHeight(x, beyond)
  {
    const off = Math.abs(x);
    const lump = noise2(x / 3.1 + 7, beyond / 2.7),
      swell = noise2(x / 13 + 3, beyond / 11);
    const front = (Range.PITS_HEIGHT - 0.14) * smoothstep(-17.5, -6.6, beyond) * (beyond < -Range.PITS_OFFSET ? 1 : 0) * (1 - smoothstep(25.5, 36, off));
    const climb = Math.max(0, Math.min(1, (beyond - 5) / 22));
    const back = (10.5 + 0.9 * swell) * Math.sin(climb * Math.PI / 2) ** 1.25 * (1 - 0.45 * smoothstep(30, 48, beyond)) * (1 - smoothstep(29, 46, off + swell * 2));
    return front + back + 0.06 * lump * Math.min(1, front + back);
  }

  createBerms(material)
  {
    const across = 121,
      halfWidth = 48;
    const steps = []; // Yards past the target line
    for (let t = -21; t < -Range.PITS_OFFSET - 0.2; t += 0.6) steps.push(t);
    steps.push(-Range.PITS_OFFSET - 0.02, -Range.PITS_OFFSET + 0.02);
    for (let t = -4; t < 54; t += 1) steps.push(t);
    const count = across * steps.length;
    const positions = new Float32Array(count * 3),
      berm = new Float32Array(count * 2), // {wear, light}
      index = [];
    steps.forEach((beyond, r) =>
    {
      for (let c = 0; c < across; c++)
      {
        const i = r * across + c;
        const x = (c / (across - 1) * 2 - 1) * halfWidth,
          z = -this.rangeDistance - beyond;
        const rise = this.bermHeight(x, beyond);
        // Where there is no berm the skirt tucks under the ground
        const edge = Math.min(1, rise / 0.25);
        positions.set([x, this.heightAt(x, z) * (1 - Math.min(1, rise / 3)) + rise - 0.25 * (1 - edge), z], i * 3);
        // Bullets chew up the backstop behind the targets
        const struck = Math.exp(-(((rise - 4.6) / 1.7) ** 2)) * (beyond > 0 ? 1 : 0) * (1 - smoothstep(20, 27, Math.abs(x)));
        berm[i * 2] = struck * (0.50 + 0.35 * noise2(x / 2.6, beyond / 3.3 + 40));
        berm[i * 2 + 1] = 1 - 0.45 * (1 - smoothstep(0, 2.2, beyond > 0 ? rise : 3));
        if (r < steps.length - 1 && c < across - 1) index.push(i, i + 1, i + across, i + 1, i + across + 1, i + across);
      }
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('berm', new THREE.BufferAttribute(berm, 2));
    geometry.setIndex(index);
    geometry.computeVertexNormals();
    return new THREE.Mesh(geometry, material);
  }
}
