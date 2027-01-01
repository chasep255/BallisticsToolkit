import * as THREE from 'three';
import
{
  DustCloudFactory
}
from './DustCloud.js';

/**
 * Chunks - what a heavy bullet knocks out of an animal. They fly, trail a few drops, bounce once or
 * twice and lie there a while. SI units.
 */

const MAX_CHUNKS = 160;
const SECONDS = 20;
const SHRINK_S = 1;
const PIECE_SECONDS = 12;
const between = (lo, hi) => lo + (hi - lo) * Math.random();

const _matrix = new THREE.Matrix4(),
  _scale = new THREE.Vector3(),
  _turn = new THREE.Quaternion();

/** The bone that holds each point of a skin the most */
export function ownersOf(skin)
{
  const { skinWeight, skinIndex, position } = skin.geometry.attributes;
  return Uint8Array.from(
  {
    length: position.count
  }, (_, i) =>
  {
    let most = 0;
    for (let k = 1; k < 4; k++)
    {
      if (skinWeight.getComponent(i, k) > skinWeight.getComponent(i, most)) most = k;
    }
    return skinIndex.getComponent(i, most);
  });
}

/**
 * Cut a part out of a model in the pose it was made in, and close the cut with raw meat
 * @param {THREE.BufferGeometry} source - Colors have alpha 0 where there is no hair
 * @param {Function} partOf - index of a point => name of the part that it belongs to
 * @param {string} name - The one to cut out
 * @returns {Object} {geometry, center, low: how high its middle lies off the ground}
 */
export function cutPart(source, partOf, name)
{
  const index = source.index.array,
    data = {
      position: [],
      normal: [],
      color: []
    },
    faces = [],
    seen = new Map(),
    rims = {}; // Points along the cut, by the part on the other side
  const sizes = {
    position: 3,
    normal: 3,
    color: 4
  };
  const take = (i) =>
  {
    if (!seen.has(i))
    {
      seen.set(i, seen.size);
      for (const key in sizes)
        for (let k = 0; k < sizes[key]; k++) data[key].push(source.attributes[key].getComponent(i, k));
    }
    return seen.get(i);
  };
  for (let i = 0; i < index.length; i += 3)
  {
    const corners = [index[i], index[i + 1], index[i + 2]];
    const other = corners.find(k => partOf(k) !== name);
    if (other === undefined) faces.push(...corners.map(take));
    else
    {
      const rim = rims[partOf(other)] ??= new Set();
      corners.filter(k => partOf(k) === name).forEach(k => rim.add(k));
    }
  }
  const raw = [0.16, 0.008, 0.007, 0];
  const p = new THREE.Vector3();
  const ball = new THREE.IcosahedronGeometry(1, 4);
  for (const rim of Object.values(rims))
  {
    const edge = new THREE.Box3();
    for (const i of rim)
    {
      if (!seen.has(i)) continue;
      raw.forEach((c, k) => data.color[seen.get(i) * 4 + k] = c);
      edge.expandByPoint(p.fromBufferAttribute(source.attributes.position, i));
    }
    if (edge.isEmpty()) continue;
    // Torn meat, as wide as the cut and only a little proud of it
    const middle = edge.getCenter(new THREE.Vector3()),
      half = edge.getSize(new THREE.Vector3()).multiplyScalar(0.46);
    const thin = ['x', 'y', 'z'].reduce((a, b) => half[a] < half[b] ? a : b);
    half[thin] = Math.min(half[thin], 0.035);
    const first = data.position.length / 3;
    for (let i = 0; i < ball.attributes.position.count; i++)
    {
      p.fromBufferAttribute(ball.attributes.position, i);
      const lumps = Math.sin(7 * p.x + 3 * p.y) * Math.sin(6 * p.z + 2 * p.x) + 0.6 * Math.sin(15 * p.y + 5 * p.z) * Math.sin(13 * p.x);
      data.normal.push(...p.clone().addScaledVector(_scale.set(Math.cos(7 * p.x + 3 * p.y), Math.cos(15 * p.y), Math.cos(6 * p.z)), 0.45).normalize().toArray());
      const shade = 0.55 + 0.45 * lumps,
        fat = Math.max(0, lumps - 0.9);
      p.multiplyScalar(1 + 0.10 * lumps).multiply(half).add(middle);
      data.position.push(p.x, p.y, p.z);
      data.color.push(raw[0] * shade + 0.25 * fat, raw[1] + 0.14 * fat, raw[2] + 0.11 * fat, 0);
      faces.push(first + i);
    }
  }
  ball.dispose();
  const geometry = new THREE.BufferGeometry();
  for (const key in sizes) geometry.setAttribute(key, new THREE.Float32BufferAttribute(data[key], sizes[key]));
  geometry.setIndex(faces);
  geometry.computeBoundingBox();
  const size = geometry.boundingBox.getSize(new THREE.Vector3());
  return {
    geometry,
    center: geometry.boundingBox.getCenter(new THREE.Vector3()),
    low: 0.4 * Math.min(size.x, size.y, size.z)
  };
}

export class ChunkFactory
{
  static mesh = null;
  static chunks = [];
  static pieces = [];
  static scene = null;
  static surface = null;
  static blood = new THREE.Color().setRGB(0.42, 0.03, 0.025, THREE.SRGBColorSpace);

  /**
   * @param {THREE.Scene} scene
   * @param {Function} surface - (x, z) => height of whatever is there, meters
   */
  static init(scene, surface)
  {
    this.surface = surface;
    this.scene = scene;
    const geometry = new THREE.IcosahedronGeometry(1, 1);
    const at = geometry.attributes.position,
      p = new THREE.Vector3();
    for (let i = 0; i < at.count; i++)
    {
      p.fromBufferAttribute(at, i);
      p.multiplyScalar(0.8 + 0.25 * Math.sin(p.x * 4.1 + p.y * 2.3) + 0.2 * Math.sin(p.z * 5.3 - p.y * 3.7));
      at.setXYZ(i, p.x, p.y, p.z);
    }
    geometry.computeVertexNormals();
    this.mesh = new THREE.InstancedMesh(geometry, new THREE.MeshStandardMaterial(
    {
      roughness: 0.4
    }), MAX_CHUNKS);
    this.mesh.setColorAt(0, this.blood); // Makes room for the colors
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    scene.add(this.mesh);
  }

  /**
   * @param {THREE.Vector3} position
   * @param {THREE.Vector3} way - The way the bullet was going
   * @param {Object} options
   * @param {number} options.count
   * @param {number} options.size - Radius of a big one, m
   * @param {number} options.speed - m/s
   * @param {THREE.Color} options.coat - Some have hide on them
   */
  static burst(position, way, { count, size, speed, coat })
  {
    if (!this.mesh) return;
    for (let i = 0; i < count; i++)
    {
      const velocity = new THREE.Vector3(between(-1, 1), between(-0.2, 1.3), between(-1, 1)).addScaledVector(way, between(-0.2, 1.1)).multiplyScalar(speed * between(0.4, 1));
      const s = size * between(0.35, 1);
      this.chunks.push(
      {
        position: position.clone(),
        velocity,
        axis: new THREE.Vector3(between(-1, 1), between(-1, 1), between(-1, 1)).normalize(),
        angle: between(0, 6),
        spin: between(8, 25),
        shape: new THREE.Vector3(s * between(0.6, 1.4), s * between(0.5, 0.9), s),
        color: Math.random() < 0.35 ? coat.clone() : this.blood.clone().multiplyScalar(between(0.5, 1.3)),
        left: SECONDS * between(0.8, 1),
        drip: 0
      });
    }
    if (this.chunks.length > MAX_CHUNKS) this.chunks.splice(0, this.chunks.length - MAX_CHUNKS);
  }

  /**
   * A whole part of an animal comes off
   * @param {Object} part - {geometry, center, radius} from cutPart()
   * @param {THREE.Matrix4} matrix - Where the model that it was cut from stands now
   * @param {THREE.Material} material - Its own, thrown away with it
   * @param {THREE.Vector3} velocity - m/s
   */
  static throwPart(part, matrix, material, velocity)
  {
    const pivot = new THREE.Group(),
      mesh = new THREE.Mesh(part.geometry, material);
    mesh.position.copy(part.center).negate();
    pivot.add(mesh);
    matrix.decompose(pivot.position, pivot.quaternion, pivot.scale);
    pivot.position.copy(part.center).applyMatrix4(matrix);
    this.scene.add(pivot);
    this.pieces.push(
    {
      pivot,
      material,
      velocity: velocity.clone(),
      axis: new THREE.Vector3(between(-1, 1), between(-1, 1), between(-1, 1)).normalize(),
      spin: between(4, 12),
      low: part.low * pivot.scale.x,
      left: PIECE_SECONDS,
      drip: 0
    });
  }

  static updatePieces(dt)
  {
    this.pieces = this.pieces.filter((piece) =>
    {
      piece.left -= dt;
      const { pivot, velocity } = piece,
        at = pivot.position;
      if (piece.left <= 0)
      {
        pivot.removeFromParent();
        piece.material.dispose(); // The shape is shared
        return false;
      }
      piece.material.opacity = Math.min(1, piece.left / 1.5);
      if (piece.spin === 0) return true;
      velocity.y -= 9.81 * dt;
      at.addScaledVector(velocity, dt);
      pivot.quaternion.premultiply(_turn.setFromAxisAngle(piece.axis, piece.spin * dt));
      const floor = this.surface(at.x, at.z) + piece.low;
      if (at.y < floor)
      {
        at.y = floor;
        velocity.set(velocity.x * 0.45, Math.abs(velocity.y) * 0.25, velocity.z * 0.45);
        piece.spin = velocity.length() < 0.7 ? 0 : piece.spin * 0.45;
      }
      if ((piece.drip += dt) > 0.035)
      {
        piece.drip = 0;
        this.drip(at, velocity, 0.025);
      }
      return true;
    });
  }

  /** A drop that falls behind something flying */
  static drip(position, velocity, size)
  {
    DustCloudFactory.emit(position, velocity.clone().multiplyScalar(0.5), size, 0, between(0.3, 0.8), this.blood, 1, 1, 1,
    {
      drag: 0.8,
      smear: 1.5
    });
  }

  static update(dt)
  {
    if (this.pieces.length) this.updatePieces(dt);
    if (!this.mesh || (this.chunks.length === 0 && this.mesh.count === 0)) return;
    this.chunks = this.chunks.filter(chunk => (chunk.left -= dt) > 0);
    this.chunks.forEach((chunk, i) =>
    {
      const { position, velocity, shape } = chunk;
      if (chunk.spin > 0)
      {
        velocity.y -= 9.81 * dt;
        velocity.multiplyScalar(Math.exp(-0.15 * dt));
        position.addScaledVector(velocity, dt);
        chunk.angle += chunk.spin * dt;
        const floor = this.surface(position.x, position.z) + 0.5 * shape.y;
        if (position.y < floor)
        {
          position.y = floor;
          velocity.set(velocity.x * 0.4, Math.abs(velocity.y) * 0.25, velocity.z * 0.4);
          chunk.spin = velocity.length() < 0.6 ? 0 : chunk.spin * 0.4;
        }
        chunk.drip += dt;
        if (chunk.drip > 0.06 && velocity.lengthSq() > 4)
        {
          chunk.drip = 0;
          this.drip(position, velocity, 0.25 * shape.z);
        }
      }
      _scale.copy(shape).multiplyScalar(Math.min(1, chunk.left / SHRINK_S));
      this.mesh.setMatrixAt(i, _matrix.compose(position, _turn.setFromAxisAngle(chunk.axis, chunk.angle), _scale));
      this.mesh.setColorAt(i, chunk.color);
    });
    this.mesh.count = this.chunks.length;
    this.mesh.instanceMatrix.needsUpdate = this.mesh.instanceColor.needsUpdate = true;
  }

  static deleteAll()
  {
    this.mesh?.removeFromParent();
    this.mesh?.geometry.dispose();
    this.mesh?.material.dispose();
    this.mesh?.dispose();
    this.mesh = null;
    this.chunks = [];
    for (const piece of this.pieces)
    {
      piece.pivot.removeFromParent();
      piece.material.dispose();
    }
    this.pieces = [];
    this.scene = null;
  }
}
