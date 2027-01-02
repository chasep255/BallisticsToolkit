// flags.js - Wind flags for the F-Class simulator: long tapered pennants, simulated as cloth.
//
// Each flag is a small grid of points joined by threads. Gravity and wind pull on every point,
// and ripples run down the cloth, faster in stronger wind. The pull is aimed so that the flag
// settles at the angle and heading of its WindReading, so what a shooter reads is set by the
// wind alone and never by the flutter.

import * as THREE from 'three';
import ResourceManager from '../resources/manager.js';
import * as Range from '../core/range-constants.js';
import { ClothClock, MarkerRow, WindReading, clothMaterial, createClothMesh, gridIndex, gridNormals } from './cloth.js';

const GRAVITY = 10.73; // yd/s²
const DRAG = 3.2; // How quickly air slows the cloth, 1/s
const CALM_DRAG = 9; // Extra when it hangs, so that it comes to rest in place of swinging
const ITERATIONS = 3;
const COLUMNS = 17; // Points along the flag. With fewer it is too stiff to hang straight in light wind
const ROWS = 5;
const MPS_PER_MPH = 0.44704;

/** One flag's cloth. Positions are relative to the middle of its edge at the pole. */
class Pennant
{
  constructor(columns, rows, size, poleRadius)
  {
    this.columns = columns;
    this.rows = rows;
    this.size = size;
    this.poleRadius = poleRadius;
    this.phase = Math.random() * 100;
    this.offset = Math.random() * 6.28;
    this.trim = 0; // Correction to the pull, radians

    const count = columns * rows;
    this.now = new Float32Array(count * 3);
    this.before = new Float32Array(count * 3);
    this.reach = new Float32Array(count); // Farthest a point can get from the pole
    const flat = [];
    for (let i = 0; i < columns; i++)
    {
      const t = i / (columns - 1);
      const width = size.base + (size.tip - size.base) * t;
      for (let j = 0; j < rows; j++)
      {
        const across = (0.5 - j / (rows - 1)) * width;
        const along = t * size.length;
        flat.push([along, across]);
        const p = i * rows + j;
        this.reach[p] = Math.hypot(along, across - (0.5 - j / (rows - 1)) * size.base) * 1.004;
        this.now[p * 3] = along * 0.5;
        this.now[p * 3 + 1] = across - along * 0.86;
        this.now[p * 3 + 2] = Math.sin(t * 9 + j) * 0.02 * t;
      }
    }
    this.before.set(this.now);

    // Threads, from the pole outward so that pull travels down the flag in one pass
    const threads = [];
    const join = (i, j, k, l, stiffness) =>
    {
      if (k >= columns || l < 0 || l >= rows) return;
      const a = i * rows + j,
        b = k * rows + l;
      threads.push([a, b, Math.hypot(flat[a][0] - flat[b][0], flat[a][1] - flat[b][1]), stiffness]);
    };
    for (let i = 0; i < columns; i++)
    {
      for (let j = 0; j < rows; j++)
      {
        if (i > 0) join(i, j, i, j + 1, 0.9);
        join(i, j, i + 1, j, 1);
        join(i, j, i + 1, j + 1, 0.35);
        join(i, j, i + 1, j - 1, 0.35);
        join(i, j, i + 2, j, 0.16); // Keeps it from folding sharply
      }
    }
    this.threadCount = threads.length;
    this.ends = new Uint16Array(threads.flatMap(thread => [thread[0] * 3, thread[1] * 3]));
    this.lengths = new Float32Array(threads.map(thread => thread[2]));
    this.stiffness = new Float32Array(threads.map(thread => thread[3]));
  }

  /** Angle the flag hangs at, from straight down, along a heading. Radians */
  angleAlong(dirX, dirZ)
  {
    const { now, columns, rows } = this;
    const tip = ((columns - 1) * rows + (rows >> 1)) * 3,
      tie = (rows >> 1) * 3;
    return Math.atan2((now[tip] - now[tie]) * dirX + (now[tip + 2] - now[tie + 2]) * dirZ, now[tie + 1] - now[tip + 1]);
  }

  /** Move the cloth one step toward a WindReading */
  step(reading)
  {
    const h = ClothClock.STEP;
    const { now, before, columns, rows, size } = this;
    const dirX = Math.cos(reading.direction),
      dirZ = -Math.sin(reading.direction);
    const speed = reading.speed * MPS_PER_MPH;
    const strength = reading.strength;
    const lift = reading.angle * Math.PI / 180;
    // The upright edge at the pole holds the flag a little high, so aim lower until it reads true
    this.trim = THREE.MathUtils.clamp(this.trim + (lift - this.angleAlong(dirX, dirZ)) * 0.8 * h, -0.25, 0.25);
    const angle = lift + this.trim;

    // Wind and gravity together, pulling along the lift angle
    const pull = GRAVITY * (1 + 1.6 * strength) * h * h;
    const pullX = Math.sin(angle) * dirX * pull,
      pullY = -Math.cos(angle) * pull,
      pullZ = Math.sin(angle) * dirZ * pull;

    // Ripples: pressure from side to side, traveling toward the tip
    this.phase += 2 * Math.PI * (0.35 + 0.20 * speed) * h;
    const ripple = strength * (6 + 3.4 * speed) * h * h;
    const twist = strength * 6 * h * h;
    const keep = Math.exp(-(DRAG + CALM_DRAG * Math.max(0, 1 - strength * 5)) * h);
    for (let i = 1; i < columns; i++)
    {
      const t = i / (columns - 1);
      const grow = 0.25 + 0.75 * t;
      for (let j = 0; j < rows; j++)
      {
        const across = j / (rows - 1) - 0.5;
        const push = ripple * grow * (Math.sin(this.phase - t * 7.5 + across * 1.6) + 0.45 * Math.sin(this.phase * 1.63 - t * 12.4 - across * 2.4 + this.offset)) +
          twist * t * across * 2;
        const p = (i * rows + j) * 3;
        const x = now[p],
          y = now[p + 1],
          z = now[p + 2];
        now[p] = x + (x - before[p]) * keep + pullX - dirZ * push;
        now[p + 1] = y + (y - before[p + 1]) * keep + pullY + 0.25 * push * across;
        now[p + 2] = z + (z - before[p + 2]) * keep + pullZ + dirX * push;
        before[p] = x;
        before[p + 1] = y;
        before[p + 2] = z;
      }
    }

    // The edge at the pole is tied on, facing downwind
    for (let j = 0; j < rows; j++)
    {
      const p = j * 3;
      before[p] = now[p];
      before[p + 1] = now[p + 1];
      before[p + 2] = now[p + 2];
      now[p] = dirX * this.poleRadius * 1.2;
      now[p + 1] = (0.5 - j / (rows - 1)) * size.base;
      now[p + 2] = dirZ * this.poleRadius * 1.2;
    }
    for (let k = 0; k < ITERATIONS; k++) this.hold();
    this.limit();
  }

  /** Pull every thread back toward its own length */
  hold()
  {
    const { now, ends, lengths, stiffness } = this;
    const tied = this.rows * 3;
    for (let k = 0; k < this.threadCount; k++)
    {
      const a = ends[k * 2],
        b = ends[k * 2 + 1];
      const x = now[b] - now[a],
        y = now[b + 1] - now[a + 1],
        z = now[b + 2] - now[a + 2];
      const length = Math.sqrt(x * x + y * y + z * z) + 1e-9;
      const fix = (length - lengths[k]) / length * stiffness[k];
      const shareA = a < tied ? 0 : b < tied ? 1 : 0.5,
        shareB = b < tied ? 0 : a < tied ? 1 : 0.5;
      now[a] += x * fix * shareA;
      now[a + 1] += y * fix * shareA;
      now[a + 2] += z * fix * shareA;
      now[b] -= x * fix * shareB;
      now[b + 1] -= y * fix * shareB;
      now[b + 2] -= z * fix * shareB;
    }
  }

  /** No point gets farther from the pole than the cloth allows, or inside the pole */
  limit()
  {
    const { now, reach, rows } = this;
    const clear = this.poleRadius * 1.15;
    for (let k = rows; k < reach.length; k++)
    {
      const p = k * 3,
        tie = (k % rows) * 3;
      const x = now[p] - now[tie],
        y = now[p + 1] - now[tie + 1],
        z = now[p + 2] - now[tie + 2];
      const far = Math.sqrt(x * x + y * y + z * z);
      if (far > reach[k])
      {
        const scale = reach[k] / far;
        now[p] = now[tie] + x * scale;
        now[p + 1] = now[tie + 1] + y * scale;
        now[p + 2] = now[tie + 2] + z * scale;
      }
      const out = Math.hypot(now[p], now[p + 2]);
      if (out < clear)
      {
        const scale = clear / (out || 1);
        now[p] = out ? now[p] * scale : clear;
        now[p + 2] *= scale;
      }
    }
  }
}

/** Catmull-Rom halfway between b and c */
const halfway = (a, b, c, d) => (9 * (b + c) - a - d) / 16;

/** Fill every other point of each line from the points around it */
function smooth(values, start, lines, lineStep, points, pointStride, lineStride)
{
  const last = points - 1;
  for (let line = 0; line < lines; line += lineStep)
  {
    const row = start + line * lineStride;
    for (let i = 1; i < last; i += 2)
    {
      const a = row + Math.max(i - 3, 0) * pointStride,
        b = row + (i - 1) * pointStride,
        c = row + (i + 1) * pointStride,
        d = row + Math.min(i + 3, last) * pointStride,
        to = row + i * pointStride;
      for (let k = 0; k < 3; k++) values[to + k] = halfway(values[a + k], values[b + k], values[c + k], values[d + k]);
    }
  }
}

export class FlagRenderer
{
  static FLAG_BASE_WIDTH = 60 / 36; // 60 inches
  static FLAG_TIP_WIDTH = 24 / 36; // 24 inches
  static FLAG_LENGTH = 16 / 3; // 16 feet
  static FLAG_MIN_ANGLE = 1; // degrees from vertical in still air

  /**
   * @param {Object} config
   * @param {THREE.Scene} config.scene
   * @param {Object} config.uniforms - From EnvironmentRenderer, for light and shadow
   * @param {Object} config.quality - A preset from graphics-presets.js
   */
  constructor(config)
  {
    this.scene = config.scene;
    this.uniforms = config.uniforms;
    this.quality = config.quality;
    this.size = {
      length: FlagRenderer.FLAG_LENGTH,
      base: FlagRenderer.FLAG_BASE_WIDTH,
      tip: FlagRenderer.FLAG_TIP_WIDTH
    };
    this.bases = []; // [x, z] of each pole
    this.flags = []; // {position, reading, cloth}
    this.clock = new ClothClock();
    this.row = null;
  }

  addFlag(x, z)
  {
    const position = new THREE.Vector3(x, Range.POLE_HEIGHT - this.size.base / 2, z);
    this.bases.push([x, z]);
    this.flags.push(
    {
      position,
      reading: new WindReading(position, FlagRenderer.FLAG_MIN_ANGLE),
      cloth: new Pennant(COLUMNS, ROWS, this.size, Range.POLE_THICKNESS / 2)
    });
  }

  /** Build the meshes, once every flag has been added */
  finalize()
  {
    const { columns, rows } = this.flags[0].cloth;
    this.fine = this.quality.fineCloth; // Drawn with twice the points, on a smooth surface
    this.columns = this.fine ? columns * 2 - 1 : columns;
    this.rows = this.fine ? rows * 2 - 1 : rows;
    const uvs = [],
      index = [];
    this.flags.forEach((flag, n) =>
    {
      gridIndex(index, n * this.columns * this.rows, this.columns, this.rows);
      for (let i = 0; i < this.columns; i++)
        for (let j = 0; j < this.rows; j++) uvs.push(i / (this.columns - 1), 1 - j / (this.rows - 1));
    });
    this.mesh = createClothMesh(uvs, index, clothMaterial(FlagRenderer.createTexture(), this.uniforms, 1));
    this.row = new MarkerRow(this.scene, this.mesh, this.bases, this.uniforms);

    // Let them settle, so nothing drops into place on the first frame
    for (const flag of this.flags)
      for (let i = 0; i < 90; i++) flag.cloth.step(flag.reading);
    this.draw();
  }

  /** Yellow over red, with hems and the canvas band at the pole */
  static createTexture()
  {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffdc00';
    ctx.fillRect(0, 0, 512, 64);
    ctx.fillStyle = '#e80c0c';
    ctx.fillRect(0, 64, 512, 64);
    // Doubled cloth at the edges looks darker
    ctx.fillStyle = 'rgba(40, 10, 0, 0.16)';
    ctx.fillRect(0, 0, 512, 4);
    ctx.fillRect(0, 124, 512, 4);
    ctx.fillRect(0, 63, 512, 2);
    ctx.fillRect(506, 0, 6, 128);
    ctx.fillStyle = '#e4dfd2';
    ctx.fillRect(0, 0, 8, 128);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    return texture;
  }

  /** Move every flag with the wind where it flies */
  updateFlags(windGenerator)
  {
    const deltaTime = ResourceManager.time.getDeltaTime();
    this.clock.advance(deltaTime);
    for (const { reading, cloth } of this.flags)
    {
      reading.update(windGenerator, deltaTime);
      for (let k = 0; k < this.clock.steps; k++) cloth.step(reading);
    }
    this.draw();
  }

  /** How every flag stands right now, for draw() */
  getPose()
  {
    const size = COLUMNS * ROWS * 3;
    const pose = new Float32Array(this.flags.length * size);
    this.flags.forEach(({ cloth }, n) => pose.set(cloth.now, n * size));
    return pose;
  }

  /**
   * Write the surfaces into the mesh, part way between the last two steps
   * @param {Float32Array} [pose] - Draw the flags as they stood at getPose() in place of now
   */
  draw(pose = null)
  {
    const { position: positions, normal: normals } = this.mesh.geometry.attributes;
    const { columns, rows } = this;
    const between = this.clock.between;
    const stride = this.fine ? 2 : 1;
    this.flags.forEach(({ position, cloth }, n) =>
    {
      const first = n * columns * rows;
      const origin = [position.x, position.y, position.z];
      const size = cloth.now.length;
      const now = pose ? pose.subarray(n * size, (n + 1) * size) : cloth.now,
        before = pose ? now : cloth.before;
      for (let i = 0; i < cloth.columns; i++)
      {
        for (let j = 0; j < cloth.rows; j++)
        {
          const from = (i * cloth.rows + j) * 3,
            to = (first + i * stride * rows + j * stride) * 3;
          for (let k = 0; k < 3; k++)
            positions.array[to + k] = origin[k] + before[from + k] + (now[from + k] - before[from + k]) * between;
        }
      }
      if (this.fine)
      {
        // Points in between on a smooth curve: first across each column, then along each row
        smooth(positions.array, first * 3, columns, 2, rows, 3, rows * 3);
        smooth(positions.array, first * 3, rows, 1, columns, rows * 3, 3);
      }
      gridNormals(positions.array, normals.array, first, columns, rows, false);
    });
    positions.needsUpdate = true;
    normals.needsUpdate = true;
  }

  dispose()
  {
    this.row?.dispose();
    this.row = null;
    this.flags = [];
    this.bases = [];
  }
}
