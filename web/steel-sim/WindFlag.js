import * as THREE from 'three';
import
{
  Config
}
from './config.js';
import
{
  GRAVITY,
  ClothClock,
  clothMaterial,
  createPoles,
  gridIndex,
  gridNormals,
  inView,
  liftAngle,
  registerPoles,
  removeMesh,
  findCloth
}
from './WindMarkers.js';

/**
 * Wind flags: long tapered pennants, simulated as cloth.
 *
 * Each flag is a small grid of points joined by threads. The wind at the flag
 * and gravity pull on every point, and ripples of pressure run down the cloth,
 * faster in stronger wind. The pull is aimed so that the flag settles at
 * liftAngle(), so the angle a shooter reads is set by the wind alone.
 */

const FINE_RANGE = 500; // Closer than this in meters, flags have more points and a smoothed surface
const DRAG = 3.4; // How quickly air slows the cloth, 1/s
const ITERATIONS = 3;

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
    this.windX = 0.5;
    this.windZ = 0;
    this.trim = 0; // Correction to the pull, radians

    const count = columns * rows;
    this.now = new Float32Array(count * 3);
    this.before = new Float32Array(count * 3);
    this.reach = new Float32Array(count); // Farthest a point can get from the pole, meters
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
        join(i, j, i + 2, j, 0.12); // Keeps it from folding sharply
      }
    }
    this.threadCount = threads.length;
    this.ends = new Uint16Array(threads.flatMap(thread => [thread[0] * 3, thread[1] * 3]));
    this.lengths = new Float32Array(threads.map(thread => thread[2]));
    this.stiffness = new Float32Array(threads.map(thread => thread[3]));
  }

  /** Move the cloth one step in this wind (m/s) */
  step(windX, windZ, config)
  {
    const h = ClothClock.STEP;
    const
    {
      now,
      before,
      columns,
      rows,
      size
    } = this;

    // The air around the flag takes a moment to change
    const ease = 1 - Math.exp(-h / 0.25);
    this.windX += (windX - this.windX) * ease;
    this.windZ += (windZ - this.windZ) * ease;
    const speed = Math.hypot(this.windX, this.windZ);
    const dirX = speed > 1e-4 ? this.windX / speed : 1,
      dirZ = speed > 1e-4 ? this.windZ / speed : 0;
    const lift = liftAngle(speed, config);
    // The upright edge at the pole holds the flag a little high, so aim lower until it reads true
    const tip = ((columns - 1) * rows + (rows >> 1)) * 3,
      tie = (rows >> 1) * 3;
    const reads = Math.atan2((now[tip] - now[tie]) * dirX + (now[tip + 2] - now[tie + 2]) * dirZ, now[tie + 1] - now[tip + 1]);
    this.trim = THREE.MathUtils.clamp(this.trim + (lift - reads) * 0.8 * h, -0.25, 0.25);
    const angle = lift + this.trim;
    const strength = lift / (Math.PI / 2);

    // Wind and gravity together, pulling along the lift angle
    const pull = GRAVITY * (1 + 1.6 * strength) * h * h;
    const pullX = Math.sin(angle) * dirX * pull,
      pullY = -Math.cos(angle) * pull,
      pullZ = Math.sin(angle) * dirZ * pull;

    // Ripples: pressure from side to side, traveling toward the tip
    const rate = 2 * Math.PI * (0.45 + 0.42 * speed); // rad/s
    this.phase += rate * h;
    const ripple = strength * (9 + 7.5 * speed) * h * h;
    const twist = strength * 7 * h * h;
    const keep = Math.exp(-DRAG * h);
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
    const
    {
      now,
      ends,
      lengths,
      stiffness
    } = this;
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
    const
    {
      now,
      reach,
      rows
    } = this;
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

export class WindFlagFactory
{
  static flags = []; // { base, position, cloth, firstVertex, columns, rows, fine }
  static config = null;
  static poleMesh = null; // InstancedMesh for poles
  static flagMesh = null; // One mesh holding every flag
  static clock = null;

  /**
   * Create all flags at specified positions
   * @param {THREE.Scene} scene - Three.js scene
   * @param {Array} positions - Array of {x, y, z} ground positions (meters)
   * @param {Object} uniforms - Landscape uniforms, for light and shadow
   */
  static createFlagsAtPositions(scene, positions, uniforms)
  {
    this.deleteAll();
    if (positions.length === 0)
    {
      console.warn('[WindFlagFactory] No positions provided');
      return;
    }

    const c = Config.WIND_FLAG_CONFIG;
    this.config = {
      minAngle: c.flagMinAngle,
      maxAngle: c.flagMaxAngle,
      flatSpeed: c.flagAngleFlatSpeed,
      responseExp: c.flagAngleResponseExp,
      poleHeight: c.poleHeight,
      poleThickness: c.poleThickness
    };
    const size = {
      length: c.flagLength,
      base: c.flagBaseWidth,
      tip: c.flagTipWidth
    };
    this.reach = size.length + size.base;
    this.clock = new ClothClock();

    let vertices = 0;
    const uvs = [],
      index = [];
    this.flags = positions.map(base =>
    {
      const fine = Math.hypot(base.x, base.z) < FINE_RANGE;
      const cloth = fine ? new Pennant(17, 5, size, c.poleThickness / 2) : new Pennant(11, 4, size, c.poleThickness / 2);
      const columns = fine ? cloth.columns * 2 - 1 : cloth.columns,
        rows = fine ? cloth.rows * 2 - 1 : cloth.rows;
      const flag = {
        base: new THREE.Vector3(base.x, base.y, base.z),
        position: new THREE.Vector3(base.x, base.y + c.poleHeight - c.flagBaseWidth / 2, base.z),
        cloth,
        fine,
        columns,
        rows,
        firstVertex: vertices
      };
      gridIndex(index, vertices, columns, rows);
      for (let i = 0; i < columns; i++)
        for (let j = 0; j < rows; j++) uvs.push(i / (columns - 1), 1 - j / (rows - 1));
      vertices += columns * rows;
      return flag;
    });

    const geometry = new THREE.BufferGeometry();
    for (const name of ['position', 'normal'])
      geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(vertices * 3), 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(index);
    this.flagMesh = new THREE.Mesh(geometry, clothMaterial(this.createFlagTexture(), uniforms, 1));
    this.flagMesh.frustumCulled = false;
    this.flagMesh.raycast = () =>
    {}; // Focus on what is behind the cloth
    scene.add(this.flagMesh);
    this.poleMesh = createPoles(scene, positions, c.poleHeight, c.poleThickness, uniforms);

    // Let them settle, so nothing drops into place on the first frame
    for (const flag of this.flags)
    {
      for (let i = 0; i < 90; i++) flag.cloth.step(0.5, 0, this.config);
      this.draw(flag, 1);
    }
  }

  /** Yellow over red, with hems, a seam and the canvas band at the pole */
  static createFlagTexture()
  {
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#f2c200';
    ctx.fillRect(0, 0, 512, 64);
    ctx.fillStyle = '#cf1212';
    ctx.fillRect(0, 64, 512, 64);
    // Doubled cloth at the edges looks darker
    ctx.fillStyle = 'rgba(40, 10, 0, 0.20)';
    ctx.fillRect(0, 0, 512, 5);
    ctx.fillRect(0, 123, 512, 5);
    ctx.fillRect(0, 62, 512, 4);
    ctx.fillRect(505, 0, 7, 128);
    ctx.fillStyle = '#d9d3c4';
    ctx.fillRect(0, 0, 11, 128);
    ctx.fillStyle = '#5b4a22';
    for (const y of [10, 64, 118]) ctx.fillRect(3, y - 3, 5, 6);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    return texture;
  }

  /**
   * Move every flag with the wind where it stands
   * @param {Object} windGenerator - BTK WindGenerator instance
   * @param {number} deltaTime - Time step in seconds
   * @param {THREE.Camera} camera - Flags outside its picture are only kept roughly up to date
   */
  static updateAll(windGenerator, deltaTime, camera)
  {
    if (!this.flagMesh || !windGenerator) return;
    const clock = this.clock;
    clock.advance(deltaTime);
    let changed = false;
    this.flags.forEach((flag, i) =>
    {
      const visible = inView(camera, flag.position, this.reach);
      if (!visible && (clock.frame + i) % 6 !== 0) return;
      const steps = visible ? clock.steps : 1;
      if (steps > 0)
      {
        const wind = windGenerator.sample(flag.position.x, flag.position.y, flag.position.z);
        const x = wind.x,
          z = wind.z;
        wind.delete();
        for (let k = 0; k < steps; k++) flag.cloth.step(x, z, this.config);
      }
      if (!visible) return;
      this.draw(flag, clock.between);
      changed = true;
    });
    if (!changed) return;
    this.flagMesh.geometry.attributes.position.needsUpdate = true;
    this.flagMesh.geometry.attributes.normal.needsUpdate = true;
  }

  /** Write a flag's surface into the mesh, part way between its last two steps */
  static draw(flag, between)
  {
    const positions = this.flagMesh.geometry.attributes.position.array;
    const normals = this.flagMesh.geometry.attributes.normal.array;
    const
    {
      cloth,
      columns,
      rows,
      firstVertex,
      position
    } = flag;
    const stride = flag.fine ? 2 : 1;
    const origin = [position.x, position.y, position.z];
    const start = firstVertex * 3;
    for (let i = 0; i < cloth.columns; i++)
    {
      for (let j = 0; j < cloth.rows; j++)
      {
        const from = (i * cloth.rows + j) * 3,
          to = start + (i * stride * rows + j * stride) * 3;
        for (let k = 0; k < 3; k++)
          positions[to + k] = origin[k] + cloth.before[from + k] + (cloth.now[from + k] - cloth.before[from + k]) * between;
      }
    }
    if (flag.fine)
    {
      // Points in between on a smooth curve: first across each column, then along each row
      this.smooth(positions, start, columns, 2, rows, 3, rows * 3);
      this.smooth(positions, start, rows, 1, columns, rows * 3, 3);
    }
    gridNormals(positions, normals, firstVertex, columns, rows, false);
  }

  /** Fill every other point of each line from the points around it */
  static smooth(values, start, lines, lineStep, points, pointStride, lineStride)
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

  /** Let bullets hit the poles */
  static registerWithImpactDetector(impactDetector)
  {
    if (!impactDetector || !this.poleMesh) return [];
    return registerPoles(impactDetector, this.poleMesh, this.flags.map(flag => flag.base), this.config.poleHeight, this.config.poleThickness, 'FlagPole');
  }

  /** Where a bullet going from one point to another meets the cloth, see findCloth() */
  static findCloth(from, to)
  {
    return this.flagMesh ? findCloth(this.flagMesh, this.flags.map(flag => (
      {
        center: flag.position,
        firstVertex: flag.firstVertex,
        columns: flag.columns,
        rows: flag.rows,
        cloth: flag.cloth
      })), this.reach, from, to) : null;
  }

  /** Where each flag is, for things that walk around them */
  static getAll()
  {
    return this.flags.map(flag => (
    {
      position: flag.position
    }));
  }

  static deleteAll()
  {
    removeMesh(this.poleMesh);
    removeMesh(this.flagMesh);
    this.poleMesh = null;
    this.flagMesh = null;
    this.flags = [];
  }
}
