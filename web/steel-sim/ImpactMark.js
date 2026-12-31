import * as THREE from 'three';
import
{
  SUN_DIRECTION
}
from './Environment.js';

const CELL = 160; // Pixels per picture
const CELLS = 4; // Pictures along each side of the atlas
const BEND_STEPS = 8; // Strips across a mark, so it can wrap around a bar
const VERTICES = (BEND_STEPS + 1) * 2;

// Pictures of each kind (rows of the atlas, some share one), and size on the surface in meters
const KINDS = {
  dirt:
  {
    cells: [0, 1, 2, 3],
    width: 0.27,
    length: 0.27,
    turn: 0.5, // rad either way from pointing uphill
    lift: 0.06 // m toward the eye, clears the facets of the ground
  },
  ground:
  {
    cells: [4, 5, 6, 7],
    width: 0.30,
    length: 0.75,
    turn: 0.12,
    lift: 0.35 // Over the blades too, which are torn up and thrown with dirt
  },
  frame:
  {
    cells: [8, 9, 10, 11],
    width: 0.060,
    length: 0.060,
    turn: 0,
    lift: 0.004
  },
  wood:
  {
    cells: [12, 13],
    width: 0.050,
    length: 0.085,
    turn: 0,
    lift: 0.004
  },
  board:
  {
    cells: [14, 15],
    width: 0.045,
    length: 0.045,
    turn: Math.PI,
    lift: 0.004
  }
};

const smooth = (from, to, x) =>
{
  const t = Math.max(0, Math.min(1, (x - from) / (to - from)));
  return t * t * (3 - 2 * t);
};

/** Smooth noise from -1 to 1 that is the same every time */
function noise(x, y, seed)
{
  const hash = (i, j) =>
  {
    let h = Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(seed, 1274126177);
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 2147483648 - 1;
  };
  const i = Math.floor(x),
    j = Math.floor(y);
  const u = (x - i) * (x - i) * (3 - 2 * (x - i)),
    v = (y - j) * (y - j) * (3 - 2 * (y - j));
  const a = hash(i, j),
    b = hash(i + 1, j),
    c = hash(i, j + 1),
    d = hash(i + 1, j + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

/**
 * What each picture looks like at x, y (-1 to 1, y up the slope or along the shot).
 * Fills out[0..2] with how much the surface is brightened or darkened (1 = unchanged)
 * and out[3] with its height in half widths of the mark.
 */
const PAINTERS = {
  dirt(x, y, seed, out)
  {
    const angle = Math.atan2(y, x),
      r = Math.hypot(x, y);
    const ragged = noise(Math.cos(angle) * 2.2 + 5, Math.sin(angle) * 2.2 + 5, seed);
    const rim = 0.30 * (1 + 0.28 * ragged);
    const lumps = noise(x * 11, y * 11, seed + 1) * 0.5 + noise(x * 23, y * 23, seed + 2) * 0.3 + noise(x * 41, y * 41, seed + 4) * 0.2;
    const inside = 1 - smooth(rim * 0.55, rim * 1.08, r);
    const collar = Math.exp(-(((r - rim * 1.22) / 0.10) ** 2));
    // Clods thrown out along rays, and a tongue of loose soil that slid downhill
    const rays = 0.5 + 0.5 * noise(Math.cos(angle) * 6 + 9, Math.sin(angle) * 6 + 9, seed + 3);
    const thrown = smooth(0.42, 0.95, lumps * 0.6 + 0.5 - 0.40 * smooth(rim, 0.95, r) + 0.34 * rays) * smooth(rim, rim * 1.3, r) * (1 - smooth(0.72, 0.97, r));
    const slide = Math.exp(-((x / 0.24) ** 2)) * smooth(0, 0.3, -y) * (1 - smooth(0.55, 0.95, -y)) * (0.7 + 0.3 * lumps);
    const damp = Math.min(1, inside * 0.95 + slide * 0.35 + thrown * 0.55);
    out[0] = 1 - 0.56 * damp + 0.12 * collar;
    out[1] = 1 - 0.62 * damp + 0.10 * collar;
    out[2] = 1 - 0.66 * damp + 0.08 * collar;
    out[3] = -0.30 * inside + (0.065 + 0.05 * lumps) * collar + 0.022 * thrown * (1 + lumps) + 0.02 * slide;
  },

  // A bullet comes in flat here, so it plows a furrow and throws the soil ahead of it
  ground(x, y, seed, out)
  {
    const lumps = noise(x * 8, y * 18, seed + 1) * 0.6 + noise(x * 19, y * 42, seed + 2) * 0.4;
    const wander = 0.10 * noise(y * 3, 3, seed);
    const along = smooth(-0.92, -0.35, y) * (1 - smooth(0.05, 0.32, y));
    const wide = 0.30 * along * (1 + 0.3 * noise(y * 6, 8, seed + 3)) + 0.001;
    const inside = along * (1 - smooth(0.6, 1.1, Math.abs(x - wander) / wide));
    const collar = Math.exp(-(((Math.abs(x - wander) - wide * 1.25) / 0.09) ** 2)) * along;
    const fan = smooth(-0.1, 0.25, y) * (1 - smooth(0.45, 0.98, y)) * Math.exp(-((x / (0.28 + 0.45 * Math.max(0, y))) ** 4));
    const thrown = fan * smooth(0.30, 0.65, lumps * 0.5 + 0.5 + 0.12 - 0.25 * y) * (1 - smooth(0.8, 1, Math.abs(x)));
    const soil = Math.min(1, inside + collar * 0.8 + thrown * 0.85);
    const deep = inside * 0.35;
    out[0] = 1 + (0.16 - deep) * soil;
    out[1] = 1 - (0.26 + deep) * soil;
    out[2] = 1 - (0.10 + deep) * soil;
    out[3] = -0.20 * inside + (0.08 + 0.04 * lumps) * collar + 0.05 * thrown * (1 + lumps);
  },

  frame(x, y, seed, out)
  {
    const angle = Math.atan2(y, x),
      r = Math.hypot(x, y);
    const c = Math.cos(angle),
      s = Math.sin(angle);
    const streaks = noise(c * 9 + 20, s * 9 + 20, seed);
    const edge = 0.46 * (1 + 0.22 * noise(c * 3 + 7, s * 3 + 7, seed + 1) + 0.16 * streaks);
    const bare = 1 - smooth(edge - 0.05, edge + 0.05, r);
    const lead = 1 - smooth(0.10, 0.34, r * (1 + 0.2 * streaks));
    const fleck = smooth(0.42, 0.6, streaks) * (1 - smooth(0.6, 0.95, r));
    const tone = (1.75 + 0.2 * streaks) * (1 - lead) + 0.62 * lead;
    const soot = 0.35 * (1 - smooth(edge, 0.9, r));
    const value = (1 - soot) + (tone - (1 - soot)) * Math.max(bare, fleck * 0.8);
    out[0] = out[1] = out[2] = value;
    out[3] = -0.10 * (1 - smooth(0, 0.36, r)) - 0.012 * bare;
  },

  wood(x, y, seed, out)
  {
    const r = Math.hypot(x, y * 1.7);
    const fibers = noise(x * 16, y * 1.6, seed);
    const torn = 1 - smooth(0.30, 0.42, Math.abs(x) + 0.16 * fibers + 0.42 * Math.max(0, Math.abs(y) - 0.25) ** 0.8);
    const hole = 1 - smooth(0.17, 0.25, r + 0.04 * fibers);
    const fresh = torn * (1 - hole);
    out[0] = 1 + (0.95 + 0.18 * fibers) * fresh - 0.93 * hole;
    out[1] = 1 + (0.78 + 0.18 * fibers) * fresh - 0.95 * hole;
    out[2] = 1 + (0.50 + 0.15 * fibers) * fresh - 0.96 * hole;
    out[3] = -0.30 * hole + (0.05 + 0.05 * fibers) * torn;
  },

  board(x, y, seed, out)
  {
    const angle = Math.atan2(y, x),
      r = Math.hypot(x, y);
    const c = Math.cos(angle),
      s = Math.sin(angle);
    const ragged = noise(c * 4 + 3, s * 4 + 3, seed);
    const hole = 1 - smooth(0.17, 0.21, r * (1 + 0.10 * ragged));
    const bent = Math.exp(-(((r - 0.27) / 0.09) ** 2));
    const chipped = (1 - smooth(0.02, 0.05, r - 0.33 * (1 + 0.35 * ragged))) * (1 - hole);
    const cracks = smooth(0.55, 0.75, noise(c * 11 + 30, s * 11 + 30, seed + 1)) * (1 - smooth(0.4, 0.9, r)) * (1 - hole);
    out[0] = out[1] = out[2] = Math.max(0.03, 1 - 0.97 * hole - 0.48 * chipped - 0.35 * cracks);
    out[3] = -0.25 * hole + 0.10 * bent;
  }
};

/**
 * ImpactMarkFactory - Bullet marks on everything but the plates, which carry their own
 *
 * All marks are one mesh with a fixed number of slots. Marks persist until the
 * simulation restarts, or until the slots run out and the oldest is replaced.
 * They multiply what is already drawn, so soil keeps its color, shadows stay on
 * top, and a dent only has to say how much more or less sun it catches.
 */
export class ImpactMarkFactory
{
  static MAX_MARKS = 96;

  static scene = null;
  static mesh = null;
  static textures = null; // {tint, relief}, kept between restarts
  static next = 0; // Marks made so far, the next one goes in the slot after

  /** Paint the pictures ahead of time. Needs no renderer. */
  static prepare()
  {
    if (!this.textures) this.textures = this.createTextures();
  }

  /**
   * Initialize the factory
   * @param {THREE.Scene} scene - The Three.js scene
   */
  static init(scene)
  {
    this.scene = scene;
    this.next = 0;
    this.prepare();

    const geometry = new THREE.BufferGeometry();
    for (const [name, size] of [
        ['position', 3],
        ['uv', 2],
        ['sun', 3],
        ['lift', 1]
      ])
    {
      const attribute = new THREE.BufferAttribute(new Float32Array(this.MAX_MARKS * VERTICES * size), size);
      attribute.setUsage(THREE.DynamicDrawUsage);
      geometry.setAttribute(name, attribute);
    }
    const index = [];
    for (let mark = 0; mark < this.MAX_MARKS; mark++)
    {
      for (let i = 0; i < BEND_STEPS; i++)
      {
        const a = mark * VERTICES + i * 2;
        index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
    }
    geometry.setIndex(index);
    geometry.setDrawRange(0, 0);

    this.mesh = new THREE.Mesh(geometry, this.createMaterial());
    this.mesh.frustumCulled = false; // Marks are all over the range
    this.mesh.renderOrder = 1; // After the surfaces they are on
    this.mesh.visible = false;
    scene.add(this.mesh);
  }

  /** Paint the atlas: how marks tint a surface, and which way their dents face */
  static createTextures()
  {
    const size = CELL * CELLS;
    const tint = new Uint8Array(size * size * 4),
      relief = new Uint8Array(size * size * 4);
    const heights = new Float32Array(CELL * CELL);
    const out = [1, 1, 1, 0];
    for (const [name, kind] of Object.entries(KINDS))
    {
      const stretch = kind.length / kind.width;
      for (const cell of kind.cells)
      {
        const left = (cell % CELLS) * CELL,
          bottom = Math.floor(cell / CELLS) * CELL;
        for (let j = 0; j < CELL; j++)
        {
          for (let i = 0; i < CELL; i++)
          {
            const x = (i + 0.5) / CELL * 2 - 1,
              y = (j + 0.5) / CELL * 2 - 1;
            PAINTERS[name](x, y, cell * 17 + 3, out);
            // Nothing may reach the edge, where the next picture starts
            const fade = 1 - smooth(0.86, 0.97, Math.max(Math.abs(x), Math.abs(y)));
            const at = ((bottom + j) * size + left + i) * 4;
            for (let c = 0; c < 3; c++) tint[at + c] = Math.max(0, Math.min(255, Math.round((1 + (out[c] - 1) * fade) * 127.5)));
            tint[at + 3] = 255;
            heights[j * CELL + i] = out[3] * fade;
          }
        }
        for (let j = 0; j < CELL; j++)
        {
          for (let i = 0; i < CELL; i++)
          {
            const height = (a, b) => heights[Math.max(0, Math.min(CELL - 1, b)) * CELL + Math.max(0, Math.min(CELL - 1, a))];
            const slopeX = (height(i + 1, j) - height(i - 1, j)) * CELL / 4,
              slopeY = (height(i, j + 1) - height(i, j - 1)) * CELL / 4 / stretch;
            const steep = Math.hypot(slopeX, slopeY, 1);
            const at = ((bottom + j) * size + left + i) * 4;
            relief[at] = Math.round((0.5 - 0.5 * slopeX / steep) * 255);
            relief[at + 1] = Math.round((0.5 - 0.5 * slopeY / steep) * 255);
            relief[at + 3] = 255;
          }
        }
      }
    }
    const texture = (data) =>
    {
      const made = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
      made.minFilter = THREE.LinearMipmapLinearFilter;
      made.magFilter = THREE.LinearFilter;
      made.generateMipmaps = true;
      made.anisotropy = 4;
      made.needsUpdate = true;
      return made;
    };
    return {
      tint: texture(tint),
      relief: texture(relief)
    };
  }

  static createMaterial()
  {
    return new THREE.ShaderMaterial(
    {
      uniforms:
      {
        tint:
        {
          value: this.textures.tint
        },
        relief:
        {
          value: this.textures.relief
        }
      },
      vertexShader: `
        attribute vec3 sun;
        attribute float lift;
        varying vec2 vUv;
        varying vec3 vSun;
        varying float vHaze;
        void main() {
          vUv = uv;
          vSun = sun;
          vec4 seen = modelViewMatrix * vec4(position, 1.0);
          float away = length(seen.xyz);
          vHaze = exp(-away / 14000.0);
          // Straight toward the eye, so the mark stays put on screen but wins over its surface
          seen.xyz *= 1.0 - min(0.5, lift / away);
          gl_Position = projectionMatrix * seen;
        }`,
      fragmentShader: `
        uniform sampler2D tint;
        uniform sampler2D relief;
        varying vec2 vUv;
        varying vec3 vSun;
        varying float vHaze;
        const float SKY = 0.30; // Light that comes from all around, as a share of full sun
        void main() {
          vec3 color = texture2D(tint, vUv).rgb * 2.0;
          vec2 lean = texture2D(relief, vUv).rg * 2.0 - 1.0;
          vec3 n = vec3(lean, sqrt(max(0.0, 1.0 - dot(lean, lean))));
          float light = (SKY + max(0.0, dot(n, normalize(vSun)))) / (SKY + max(0.0, normalize(vSun).z));
          gl_FragColor = vec4(mix(vec3(1.0), color * min(light, 1.8), vHaze) * 0.5, 1.0);
        }`,
      // Twice source times destination: half gray leaves the surface alone
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.DstColorFactor,
      blendDst: THREE.SrcColorFactor,
      blendSrcAlpha: THREE.ZeroFactor,
      blendDstAlpha: THREE.OneFactor,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide
    });
  }

  /**
   * Create a new impact mark
   * @param {Object} options
   * @param {string} options.kind - Key of KINDS
   * @param {THREE.Vector3} options.position - Impact position
   * @param {THREE.Vector3} options.normal - Surface normal
   * @param {THREE.Vector3} options.up - Which way the picture points: uphill (default), or along the shot
   * @param {Object} options.bar - {axis, radius} in meters when the surface is a round bar
   * @param {number} options.size - Size multiplier (default: 1.0)
   */
  static create(options)
  {
    if (!this.mesh)
    {
      console.error('[ImpactMarkFactory] Not initialized. Call init(scene) first.');
      return;
    }
    const kind = KINDS[options.kind];
    const bar = options.bar;
    const size = (options.size ?? 1) * (0.85 + 0.3 * Math.random());
    const pick = (from) => from[Math.floor(Math.random() * from.length)];

    const n = new THREE.Vector3().copy(options.normal).normalize();
    // Along the bar, or as asked, flattened onto the surface
    const v = new THREE.Vector3().copy(bar ? bar.axis : options.up ?? THREE.Object3D.DEFAULT_UP);
    v.addScaledVector(n, -v.dot(n));
    if (v.lengthSq() < 1e-6) v.set(0, 0, -1).addScaledVector(n, n.z);
    v.normalize().applyAxisAngle(n, (Math.random() * 2 - 1) * kind.turn);
    if (bar && Math.random() < 0.5) v.negate();
    const u = new THREE.Vector3().crossVectors(v, n);

    const cell = pick(kind.cells);
    const flip = Math.random() < 0.5 ? -1 : 1;
    const sun = [SUN_DIRECTION.dot(u) * flip, SUN_DIRECTION.dot(v), SUN_DIRECTION.dot(n)];
    const slot = this.next % this.MAX_MARKS;
    const
    {
      position,
      uv,
      sun: sunAt,
      lift
    } = this.mesh.geometry.attributes;
    const corner = new THREE.Vector3();
    const reach = kind.width * size / 2;
    for (let i = 0; i <= BEND_STEPS; i++)
    {
      const across = i / BEND_STEPS * 2 - 1;
      let side = across * reach,
        drop = 0;
      if (bar)
      {
        const angle = Math.max(-1.5, Math.min(1.5, side / bar.radius));
        side = Math.sin(angle) * bar.radius;
        drop = (1 - Math.cos(angle)) * bar.radius;
      }
      for (let end = 0; end < 2; end++)
      {
        const at = slot * VERTICES + i * 2 + end;
        corner.copy(options.position).addScaledVector(u, side).addScaledVector(v, (end - 0.5) * kind.length * size).addScaledVector(n, -drop);
        position.setXYZ(at, corner.x, corner.y, corner.z);
        uv.setXY(at, (cell % CELLS + 0.5 + across * flip * 0.5) / CELLS, (Math.floor(cell / CELLS) + end) / CELLS);
        sunAt.setXYZ(at, sun[0], sun[1], sun[2]);
        lift.setX(at, kind.lift);
      }
    }
    for (const attribute of [position, uv, sunAt, lift])
    {
      attribute.addUpdateRange(slot * VERTICES * attribute.itemSize, VERTICES * attribute.itemSize);
      attribute.needsUpdate = true;
    }

    this.next++;
    this.mesh.visible = true;
    this.mesh.geometry.setDrawRange(0, this.getCount() * BEND_STEPS * 6);
  }

  /**
   * Delete all impact marks
   */
  static deleteAll()
  {
    this.next = 0;
    if (!this.mesh) return;
    this.mesh.visible = false;
    this.mesh.geometry.setDrawRange(0, 0);
  }

  /**
   * Dispose all resources
   */
  static dispose()
  {
    this.deleteAll();
    if (this.mesh)
    {
      this.scene?.remove(this.mesh);
      this.mesh.geometry.dispose();
      this.mesh.material.dispose();
      this.mesh = null;
    }
    if (this.textures)
    {
      this.textures.tint.dispose(); // Leaves the pixels, which the next start uploads again
      this.textures.relief.dispose();
    }
    this.scene = null;
  }

  /**
   * Get current mark count
   */
  static getCount()
  {
    return Math.min(this.next, this.MAX_MARKS);
  }
}
