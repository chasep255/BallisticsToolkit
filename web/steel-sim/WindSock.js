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
 * Wind socks: tapered open tubes that hang from a swivel arm on top of a pole.
 * They droop and fold when calm, then fill from the mouth and lift toward
 * horizontal, pointing downwind, as the wind builds. Being round, they make a
 * head or tail wind easier to read than a flat flag.
 *
 * The line down the middle of the sock moves like a weighted rope pulled along
 * liftAngle(), and the cloth is drawn around it, round where air fills it.
 *
 * WindSockFactory has the same methods as WindFlagFactory, so the simulator can
 * use either. All units are SI.
 */

const NODES = 8; // End of the arm, mouth, then down to the tail
const DRAG = 3.2; // How quickly air slows the sock, 1/s
const STRINGS = 4;
const FINE_RANGE = 500; // Farther than this in meters, socks are drawn with half the points each way
const ARM = 0.24; // Length of the swivel arm that holds the sock clear of the pole, m
const ARM_RADIUS = 0.011; // m

class Sock
{
  constructor(base, config)
  {
    this.base = new THREE.Vector3(base.x, base.y, base.z);
    this.anchor = new THREE.Vector3(base.x, base.y + config.poleHeight, base.z);
    this.phase = Math.random() * 100;
    this.offset = Math.random() * 6.28;
    this.windX = 0.5;
    this.windZ = 0;
    this.headingX = 1;
    this.headingZ = 0;
    this.strength = 0;
    this.now = new Float32Array(NODES * 3);
    this.before = new Float32Array(NODES * 3);
    this.lengths = new Float32Array(NODES);
    for (let i = 1; i < NODES; i++)
    {
      this.lengths[i] = i === 1 ? config.stringLength : config.sockLength / (NODES - 2);
      this.now[i * 3 + 1] = this.now[i * 3 - 2] - this.lengths[i];
    }
    this.before.set(this.now);
  }

  /** Move the sock one step in this wind (m/s) */
  step(windX, windZ, config)
  {
    const h = ClothClock.STEP;
    const
    {
      now,
      before,
      lengths
    } = this;
    const ease = 1 - Math.exp(-h / 0.25);
    this.windX += (windX - this.windX) * ease;
    this.windZ += (windZ - this.windZ) * ease;
    const speed = Math.hypot(this.windX, this.windZ);
    const dirX = speed > 1e-4 ? this.windX / speed : 1,
      dirZ = speed > 1e-4 ? this.windZ / speed : 0;
    // The swivel turns to face the wind, slowly when there is little of it
    const turn = 1 - Math.exp(-h * (0.6 + speed));
    const x = this.headingX + (dirX - this.headingX) * turn,
      z = this.headingZ + (dirZ - this.headingZ) * turn;
    const size = Math.hypot(x, z);
    if (size > 1e-3)
    {
      this.headingX = x / size;
      this.headingZ = z / size;
    }
    const angle = liftAngle(speed, config);
    this.strength = angle / (Math.PI / 2);

    const pull = GRAVITY * (1 + 1.6 * this.strength) * h * h;
    const pullX = Math.sin(angle) * dirX * pull,
      pullY = -Math.cos(angle) * pull,
      pullZ = Math.sin(angle) * dirZ * pull;
    this.phase += 2 * Math.PI * (0.5 + 0.34 * speed) * h;
    const wag = this.strength * (2.2 + 1.7 * speed) * h * h;
    const keep = Math.exp(-DRAG * h);
    for (let i = 1; i < NODES; i++)
    {
      const t = i / (NODES - 1);
      const side = wag * t * (Math.sin(this.phase - t * 5) + 0.5 * Math.sin(this.phase * 0.47 - t * 2 + this.offset));
      const lift = wag * t * 0.6 * Math.sin(this.phase * 1.37 - t * 6 + this.offset);
      const p = i * 3;
      const px = now[p],
        py = now[p + 1],
        pz = now[p + 2];
      now[p] = px + (px - before[p]) * keep + pullX - dirZ * side;
      now[p + 1] = py + (py - before[p + 1]) * keep + pullY + lift;
      now[p + 2] = pz + (pz - before[p + 2]) * keep + pullZ + dirX * side;
      before[p] = px;
      before[p + 1] = py;
      before[p + 2] = pz;
    }
    for (let k = 0; k < 4; k++)
    {
      for (let i = 1; i < NODES; i++)
      {
        const a = (i - 1) * 3,
          b = i * 3;
        const dx = now[b] - now[a],
          dy = now[b + 1] - now[a + 1],
          dz = now[b + 2] - now[a + 2];
        const length = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-9;
        const fix = (length - lengths[i]) / length;
        const shareA = i === 1 ? 0 : 0.5;
        now[a] += dx * fix * shareA;
        now[a + 1] += dy * fix * shareA;
        now[a + 2] += dz * fix * shareA;
        now[b] -= dx * fix * (1 - shareA);
        now[b + 1] -= dy * fix * (1 - shareA);
        now[b + 2] -= dz * fix * (1 - shareA);
      }
    }
  }
}

/** Sines and cosines around a ring, once and for all */
function ringTable(rows)
{
  return Array.from(
  {
    length: rows
  }, (_, j) =>
  {
    const angle = j / (rows - 1) * Math.PI * 2;
    // For 1, 2, 4 and 5 waves around: sine, cosine, sine, cosine...
    return [1, 2, 4, 5].flatMap(n => [Math.sin(angle * n), Math.cos(angle * n)]);
  });
}

const armMatrix = new THREE.Matrix4();

export class WindSockFactory
{
  static socks = [];
  static config = null;
  static poleMesh = null; // InstancedMesh for poles
  static sockMesh = null; // One mesh holding every sock
  static armMesh = null; // InstancedMesh for the swivel arms
  static stringLines = null; // Strings from the arm to the mouth
  static clock = null;

  /**
   * Create all socks at the given ground positions.
   * @param {THREE.Scene} scene
   * @param {Array} positions - Array of {x, y, z} ground positions (meters)
   * @param {Object} uniforms - Landscape uniforms, for light and shadow
   */
  static createFlagsAtPositions(scene, positions, uniforms)
  {
    this.deleteAll();
    if (positions.length === 0)
    {
      console.warn('[WindSockFactory] No positions provided');
      return;
    }

    const c = Config.WIND_SOCK_CONFIG;
    this.config = {
      ...c,
      minAngle: c.sockMinAngle,
      maxAngle: c.sockMaxAngle,
      flatSpeed: c.sockAngleFlatSpeed,
      responseExp: c.sockAngleResponseExp
    };
    this.clock = new ClothClock();
    // The seam is there twice, for the texture
    const fine = {
      columns: c.lengthSegments + 1,
      ring: ringTable(c.radialSegments + 1)
    };
    const coarse = {
      columns: c.lengthSegments / 2 + 1,
      ring: ringTable(c.radialSegments / 2 + 1)
    };
    let vertices = 0;
    const uvs = [],
      index = [];
    this.socks = positions.map(base =>
    {
      const sock = new Sock(base, c);
      sock.shape = Math.hypot(base.x, base.z) < FINE_RANGE ? fine : coarse;
      sock.firstVertex = vertices;
      const columns = sock.shape.columns,
        rows = sock.shape.ring.length;
      gridIndex(index, vertices, columns, rows);
      for (let i = 0; i < columns; i++)
        for (let j = 0; j < rows; j++) uvs.push(i / (columns - 1), j / (rows - 1));
      vertices += columns * rows;
      return sock;
    });
    const geometry = new THREE.BufferGeometry();
    for (const name of ['position', 'normal'])
      geometry.setAttribute(name, new THREE.BufferAttribute(new Float32Array(vertices * 3), 3).setUsage(THREE.DynamicDrawUsage));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(index);
    const arm = new THREE.CylinderGeometry(ARM_RADIUS, ARM_RADIUS, ARM, 8);
    arm.rotateZ(Math.PI / 2);
    arm.translate(ARM / 2, 0, 0);
    this.armMesh = new THREE.InstancedMesh(arm, new THREE.MeshStandardMaterial(
    {
      color: 0x55585a,
      roughness: 0.5,
      metalness: 0.6
    }), positions.length);

    this.sockMesh = new THREE.Mesh(geometry, clothMaterial(this.createSockTexture(), uniforms, 0.55));

    const strings = new THREE.BufferGeometry();
    strings.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions.length * STRINGS * 6), 3).setUsage(THREE.DynamicDrawUsage));
    this.stringLines = new THREE.LineSegments(strings, new THREE.LineBasicMaterial(
    {
      color: 0x333333
    }));
    for (const mesh of [this.sockMesh, this.armMesh, this.stringLines])
    {
      mesh.frustumCulled = false;
      mesh.raycast = () =>
      {}; // Focus on what is behind it
      scene.add(mesh);
    }
    this.poleMesh = createPoles(scene, positions, c.poleHeight, c.poleThickness, uniforms);

    this.socks.forEach((sock, s) =>
    {
      for (let i = 0; i < 90; i++) sock.step(0.5, 0, this.config);
      this.draw(sock, s, 1);
    });
  }

  /** Orange and white bands with seams between them. Bands run along the length (UV.x). */
  static createSockTexture()
  {
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 32;
    const ctx = canvas.getContext('2d');
    const bands = 5;
    const bandWidth = canvas.width / bands;
    for (let i = 0; i < bands; i++)
    {
      ctx.fillStyle = (i % 2 === 0) ? '#ff5a00' : '#eeeae2';
      ctx.fillRect(i * bandWidth, 0, Math.ceil(bandWidth), canvas.height);
    }
    ctx.fillStyle = 'rgba(30, 15, 0, 0.28)';
    for (let i = 1; i < bands; i++) ctx.fillRect(i * bandWidth - 1.5, 0, 3, canvas.height);
    ctx.fillRect(0, 0, 7, canvas.height); // Sleeve over the hoop
    ctx.fillRect(252, 0, 4, canvas.height);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    return texture;
  }

  /**
   * Move every sock with the wind where it stands
   * @param {Object} windGenerator - BTK WindGenerator instance
   * @param {number} deltaTime - Time step in seconds
   * @param {THREE.Camera} camera - Socks outside its picture are only kept roughly up to date
   */
  static updateAll(windGenerator, deltaTime, camera)
  {
    if (!this.sockMesh || !windGenerator) return;
    const clock = this.clock;
    clock.advance(deltaTime);
    let changed = false;
    this.socks.forEach((sock, i) =>
    {
      const visible = inView(camera, sock.anchor, this.config.sockLength + this.config.stringLength + ARM);
      if (!visible && (clock.frame + i) % 6 !== 0) return;
      const steps = visible ? clock.steps : 1;
      if (steps > 0)
      {
        const wind = windGenerator.sample(sock.anchor.x, sock.anchor.y, sock.anchor.z);
        const x = wind.x,
          z = wind.z;
        wind.delete();
        for (let k = 0; k < steps; k++) sock.step(x, z, this.config);
      }
      if (!visible) return;
      this.draw(sock, i, clock.between);
      changed = true;
    });
    if (!changed) return;
    this.sockMesh.geometry.attributes.position.needsUpdate = true;
    this.sockMesh.geometry.attributes.normal.needsUpdate = true;
    this.stringLines.geometry.attributes.position.needsUpdate = true;
    this.armMesh.instanceMatrix.needsUpdate = true;
  }

  /** Write a sock's surface into the mesh, part way between its last two steps */
  static draw(sock, number, between)
  {
    const positions = this.sockMesh.geometry.attributes.position.array;
    const normals = this.sockMesh.geometry.attributes.normal.array;
    const strings = this.stringLines.geometry.attributes.position.array;
    const config = this.config;
    const
    {
      columns,
      ring
    } = sock.shape;
    const rows = ring.length;
    const
    {
      now,
      before,
      anchor,
      strength,
      phase,
      offset
    } = sock;
    const first = sock.firstVertex;
    // The end of the arm, which the strings are tied to
    const swivelX = anchor.x + sock.headingX * ARM,
      swivelZ = anchor.z + sock.headingZ * ARM;
    this.armMesh.setMatrixAt(number, armMatrix.set(sock.headingX, 0, -sock.headingZ, anchor.x, 0, 1, 0, anchor.y, sock.headingZ, 0, sock.headingX, anchor.z, 0, 0, 0, 1));
    const middle = this.middle ??= new Float32Array(NODES * 3);
    for (let i = 0; i < middle.length; i++) middle[i] = before[i] + (now[i] - before[i]) * between;
    // Across the wind and level, so always square to the sock
    const sideX = -sock.headingZ,
      sideZ = sock.headingX;

    for (let i = 0; i < columns; i++)
    {
      const t = i / (columns - 1);
      // Smooth curve through the nodes, from the mouth (node 1) to the tail
      const at = 1 + t * (NODES - 2);
      const node = Math.min(Math.floor(at), NODES - 2);
      const u = at - node;
      const a = Math.max(node - 1, 0) * 3,
        b = node * 3,
        c = b + 3,
        d = Math.min(node + 2, NODES - 1) * 3;
      let cx, cy, cz, tx, ty, tz;
      for (let k = 0; k < 3; k++)
      {
        const p0 = middle[a + k],
          p1 = middle[b + k],
          p2 = middle[c + k],
          p3 = middle[d + k];
        const m1 = (p2 - p0) / 2,
          m2 = (p3 - p1) / 2;
        const c3 = 2 * (p1 - p2) + m1 + m2,
          c2 = 3 * (p2 - p1) - 2 * m1 - m2;
        const value = ((c3 * u + c2) * u + m1) * u + p1;
        const slope = (3 * c3 * u + 2 * c2) * u + m1;
        if (k === 0) cx = value, tx = slope;
        else if (k === 1) cy = value, ty = slope;
        else cz = value, tz = slope;
      }
      const length = Math.sqrt(tx * tx + ty * ty + tz * tz) || 1;
      tx /= length;
      ty /= length;
      tz /= length;
      // Up, square to the sock and to its side
      let ux = -sideZ * ty,
        uy = sideZ * tx - sideX * tz,
        uz = sideX * ty;
      const upLength = Math.sqrt(ux * ux + uy * uy + uz * uz) || 1;
      ux /= upLength;
      uy /= upLength;
      uz /= upLength;

      // Air fills it from the mouth, where a hoop always holds it open
      const filled = THREE.MathUtils.smoothstep((strength * 1.75 + 0.1 - 0.5 * t) / 0.6, 0, 1);
      const fill = Math.max(filled, 1 - t / 0.22);
      const empty = 1 - fill;
      const radius = config.sockMouthRadius + (config.sockTailRadius - config.sockMouthRadius) * t;
      const wide = radius * (1 + 0.28 * empty),
        tall = radius * (0.24 + 0.76 * fill);
      // Folds where it is empty, ripples running down it, and a little unevenness
      const loose = Math.min(t * 5, 1);
      const foldAt = t * 5 + offset,
        rippleAt = phase * 2.1 - t * 15,
        bumpAt = offset + t * 3;
      const foldS = empty * 0.2 * Math.cos(foldAt),
        foldC = empty * 0.2 * Math.sin(foldAt);
      const rippleS = strength * 0.075 * loose * Math.cos(rippleAt),
        rippleC = strength * 0.075 * loose * Math.sin(rippleAt);
      const bumpS = -0.03 * loose * Math.sin(bumpAt),
        bumpC = 0.03 * loose * Math.cos(bumpAt);
      for (let j = 0; j < rows; j++)
      {
        const w = ring[j];
        const folds = 1 + w[4] * foldS + w[5] * foldC + w[2] * rippleS + w[3] * rippleC + w[6] * bumpS + w[7] * bumpC;
        const s = w[0] * wide * folds,
          v = w[1] * tall * folds;
        const p = (first + i * rows + j) * 3;
        positions[p] = swivelX + cx + sideX * s + ux * v;
        positions[p + 1] = anchor.y + cy + uy * v;
        positions[p + 2] = swivelZ + cz + sideZ * s + uz * v;
      }
    }
    gridNormals(positions, normals, first, columns, rows, true);

    for (let k = 0; k < STRINGS; k++)
    {
      const to = (number * STRINGS + k) * 6;
      const from = (first + Math.round((k + 0.5) / STRINGS * (rows - 1))) * 3;
      strings[to] = swivelX;
      strings[to + 1] = anchor.y;
      strings[to + 2] = swivelZ;
      for (let m = 0; m < 3; m++) strings[to + 3 + m] = positions[from + m];
    }
  }

  /** Let bullets hit the poles */
  static registerWithImpactDetector(impactDetector)
  {
    if (!impactDetector || !this.poleMesh) return [];
    return registerPoles(impactDetector, this.poleMesh, this.socks.map(sock => sock.base), this.config.poleHeight, this.config.poleThickness, 'SockPole');
  }

  /** Where a bullet going from one point to another meets the cloth, see findCloth() */
  static findCloth(from, to)
  {
    return this.sockMesh ? findCloth(this.sockMesh, this.socks.map(sock => (
      {
        center: sock.anchor,
        firstVertex: sock.firstVertex,
        columns: sock.shape.columns,
        rows: sock.shape.ring.length,
        cloth: sock
      })), this.config.sockLength + this.config.stringLength + ARM, from, to) : null;
  }

  /** Where each sock is, for things that walk around them */
  static getAll()
  {
    return this.socks.map(sock => (
    {
      position: sock.anchor
    }));
  }

  static deleteAll()
  {
    removeMesh(this.poleMesh);
    removeMesh(this.sockMesh);
    removeMesh(this.armMesh);
    removeMesh(this.stringLines);
    this.poleMesh = null;
    this.sockMesh = null;
    this.armMesh = null;
    this.stringLines = null;
    this.socks = [];
  }
}
