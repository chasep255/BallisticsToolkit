import * as THREE from 'three';
import
{
  mergeGeometries
}
from 'three/addons/utils/BufferGeometryUtils.js';
import
{
  DustCloudFactory
}
from './DustCloud.js';
import
{
  STUFF
}
from './Impact.js';
import
{
  ImpactMarkFactory
}
from './ImpactMark.js';
import
{
  Config
}
from './config.js';
import
{
  bermRise,
  bermRut,
  bermSunlight,
  hash2,
  noise2
}
from './Terrain.js';
import
{
  SUN_DIRECTION,
  createRockMaterial
}
from './Environment.js';

/**
 * Berm - A dirt mound pushed up behind a target rack to catch missed shots
 */
export class Berm
{
  /**
   * Create a berm
   * @param {Object} options
   * @param {Object} options.shape - From bermShape() in Terrain.js
   * @param {THREE.Scene} options.scene - Three.js scene
   * @param {Landscape} options.landscape - Ground to sit on, and the dirt material
   */
  constructor(options)
  {
    const
    {
      shape,
      scene,
      landscape
    } = options;

    this.scene = scene;
    this.shape = shape;
    this.landscape = landscape;

    const spanX = shape.maxX - shape.minX,
      spanZ = shape.near - shape.far;
    const cols = Math.min(64, Math.round(spanX / 0.16)),
      rows = Math.min(44, Math.round(spanZ / 0.18));
    const geometry = new THREE.PlaneGeometry(1, 1, cols, rows);
    const vertices = geometry.attributes.position,
      cover = geometry.attributes.uv; // Grass cover and soil tone, read by the ground material
    const shade = new Float32Array(vertices.count); // Baked light, 1 = open
    for (let i = 0; i < vertices.count; i++)
    {
      const x = shape.minX + (vertices.getX(i) + 0.5) * spanX,
        z = shape.near - (vertices.getY(i) + 0.5) * spanZ;
      const rise = bermRise(shape, x, z);
      // Ruts and lumps only cut into the shape, so a berm never hides more than planned
      const body = Math.min(1, Math.max(0, rise) / (shape.height * 0.3));
      const rut = bermRut(shape, x, z) * body;
      const rough = noise2(x * 2.6, z * 2.6 + shape.seed);
      vertices.setXYZ(i, x, landscape.getHeightAt(x, z) + rise - body * (0.15 * rut + 0.035 * (1 + rough)), z);
      // Bullets keep the face behind the plates bare. Grass creeps in from the sides and back
      const face = Math.exp(-(((x - shape.x) / (shape.width * 0.62)) ** 4)) * (z > shape.foot - shape.front * 1.15 ? 1 : 0.25);
      // Damp soil shows in the bottom of the ruts
      cover.setXY(i, shape.grass * (1 - 0.92 * face) * (1 - 0.6 * rut), Math.min(1, shape.soil + 0.35 * rut));
      // Darker down in the crease where the dirt meets the ground, and where one heap shades another
      const crease = 0.62 + 0.38 * Math.min(1, Math.max(0, rise) / 0.7);
      shade[i] = crease * (1 - 0.42 * rut) * (0.94 + 0.10 * rough) * (shape.heaps.length ? 0.3 + 0.7 * bermSunlight(shape, SUN_DIRECTION, x, z, rise) : 1);
    }
    geometry.setAttribute('shade', new THREE.BufferAttribute(shade, 1));
    geometry.computeVertexNormals();
    this.mesh = new THREE.Mesh(geometry, landscape.bermMaterial);

    scene.add(this.mesh);
  }

  /**
   * Get the berm mesh for impact detection registration
   * @returns {THREE.Mesh}
   */
  getMesh()
  {
    return this.mesh;
  }

  /**
   * Dispose of the berm and clean up resources
   */
  dispose()
  {
    if (this.mesh)
    {
      this.scene.remove(this.mesh);
      if (this.mesh.geometry) this.mesh.geometry.dispose();
      this.mesh = null; // The material belongs to the landscape
    }
  }
}

/**
 * Factory for managing berms
 */
export class BermFactory
{
  static berms = [];
  static mergedMesh = null; // Merged mesh for all berms
  static rocks = null; // Every loose rock, one instanced mesh
  static rockShare = 1; // Part of the rocks to draw
  static scene = null; // Scene reference for cleanup

  /**
   * Create a berm
   * @param {Object} options - Same as Berm constructor
   * @returns {Berm}
   */
  static create(options)
  {
    const berm = new Berm(options);
    this.berms.push(berm);
    return berm;
  }

  /**
   * Merge all berm geometries into a single mesh and register for impact detection
   * @param {THREE.Scene} scene - Three.js scene
   * @param {Object} impactDetector - Impact detector instance (optional)
   */
  static mergeBerms(scene, impactDetector = null)
  {
    if (this.berms.length === 0) return;

    // Store scene reference for cleanup
    this.scene = scene;

    // Collect geometries with transforms
    const geometriesToMerge = [];
    let sharedMaterial = null;

    for (const berm of this.berms)
    {
      if (!berm.mesh) continue;

      // Clone geometry and apply world transform
      const clonedGeometry = berm.mesh.geometry.clone();
      berm.mesh.updateMatrixWorld();
      clonedGeometry.applyMatrix4(berm.mesh.matrixWorld);
      geometriesToMerge.push(clonedGeometry);

      // Register EACH berm individually for collision detection (tight AABBs)
      if (impactDetector)
      {
        const impactGeometry = clonedGeometry.clone();
        impactDetector.addMeshFromGeometry(
          impactGeometry,
          {
            name: 'Berm',
            soundName: 'berm',
            stuff: STUFF.soil,
            onImpact: (impactPosition, normal, velocity, strike) =>
            {
              const pos = new THREE.Vector3(impactPosition.x, impactPosition.y, impactPosition.z);

              // Sand dust for berm impacts
              DustCloudFactory.create(
              {
                position: pos,
                color: Config.BERM_DUST_CONFIG.color,
                kind: Config.BERM_DUST_CONFIG.kind,
                size: Config.BERM_DUST_CONFIG.size * strike.size,
                amount: strike.size,
                normal
              });

              ImpactMarkFactory.create(
              {
                kind: 'dirt',
                position: pos,
                normal: normal,
                size: strike.size
              });
            }
          }
        );
      }

      // Use first berm's material (they should all be similar)
      if (!sharedMaterial)
      {
        sharedMaterial = berm.mesh.material;
      }

      // Remove individual mesh from scene
      scene.remove(berm.mesh);
    }

    if (geometriesToMerge.length === 0) return;

    // Merge all geometries for RENDERING only (single draw call)
    const mergedGeometry = mergeGeometries(geometriesToMerge);

    // Create merged mesh
    this.mergedMesh = new THREE.Mesh(mergedGeometry, sharedMaterial);
    scene.add(this.mergedMesh);
    this.scatterRocks(scene);

    // Dispose original geometries (they've been cloned and merged)
    for (const berm of this.berms)
    {
      if (berm.mesh && berm.mesh.geometry)
      {
        berm.mesh.geometry.dispose();
      }
    }
  }

  /** Loose rocks on the berms and around their feet. Only for looks: bullets pass through them. */
  static scatterRocks(scene)
  {
    const landscape = this.berms[0].landscape;
    const places = [];
    for (const
      {
        shape
      }
      of this.berms)
    {
      const count = Math.round(18 + (shape.maxX - shape.minX) * 3);
      for (let k = 0; k < count; k++)
      {
        const a = hash2(shape.seed + k * 7, k),
          b = hash2(k * 3 + 1, shape.seed - k),
          c = hash2(shape.seed * 3 - k, k * 5);
        const x = shape.minX - 0.6 + a * (shape.maxX - shape.minX + 1.2);
        // Most have rolled down to the foot
        const z = shape.near + 0.5 - b ** 1.6 * (shape.front + shape.depth + 0.6);
        // Keep clear of the target frame
        if (z > shape.foot - 0.1 && Math.abs(x - shape.x) < shape.width / 2 + 0.6) continue;
        // Big ones do not stay up on the slope
        const size = Math.min(z > shape.foot - shape.front * 0.12 ? 0.2 : 0.07, 0.03 + 0.17 * c ** 4);
        const rise = bermRise(shape, x, z);
        const body = Math.min(1, Math.max(0, rise) / (shape.height * 0.3));
        const y = landscape.getHeightAt(x, z) + Math.max(0, rise) - body * (0.15 * bermRut(shape, x, z) + 0.05) + size * (0.12 - 0.34 * body);
        places.push(
        {
          x,
          y,
          z,
          size,
          sun: bermSunlight(shape, SUN_DIRECTION, x, z, Math.max(0, rise)), // Some lie in the shadow of the berm
          order: hash2(k, shape.seed + 17)
        });
      }
    }
    // In mixed order, so drawing only the first part thins all berms evenly
    places.sort((p, q) => p.order - q.order);

    // A lumpy stone. Turning and stretching each copy differently hides that they are all the same
    const stone = new THREE.IcosahedronGeometry(1, 1);
    const at = stone.attributes.position;
    for (let i = 0; i < at.count; i++)
    {
      const px = at.getX(i),
        py = at.getY(i),
        pz = at.getZ(i);
      const r = 0.86 + 0.30 * noise2(px * 1.3 + 4, py * 1.3 + pz * 1.7);
      at.setXYZ(i, px * r, py * r, pz * r);
    }
    stone.computeVertexNormals(); // Faces do not share corners, so the edges stay hard

    this.rocks = new THREE.InstancedMesh(stone, createRockMaterial(landscape.uniforms), places.length);
    const matrix = new THREE.Matrix4(),
      turn = new THREE.Quaternion(),
      angles = new THREE.Euler(),
      position = new THREE.Vector3(),
      scale = new THREE.Vector3();
    places.forEach((p, i) =>
    {
      const r = hash2(i, 5),
        r2 = hash2(i, 9);
      turn.setFromEuler(angles.set(r * 0.9 - 0.45, r2 * 6.283, r2 * 0.9 - 0.45));
      matrix.compose(position.set(p.x, p.y, p.z), turn, scale.set(p.size * (0.9 + 0.5 * r), p.size * (0.5 + 0.3 * r2), p.size));
      this.rocks.setMatrixAt(i, matrix);
    });
    stone.setAttribute('aSun', new THREE.InstancedBufferAttribute(new Float32Array(places.map(p => p.sun)), 1));
    this.rocks.name = 'Rocks';
    this.rocks.raycast = () =>
    {};
    scene.add(this.rocks);
    this.setRockShare(this.rockShare);
  }

  /** @param {number} share - Part of the rocks to draw, 0 to 1 */
  static setRockShare(share)
  {
    this.rockShare = share;
    if (!this.rocks) return;
    this.rocks.count = Math.round(this.rocks.instanceMatrix.count * share);
    this.rocks.visible = this.rocks.count > 0;
  }

  /**
   * Delete all berms
   */
  static deleteAll()
  {
    for (const berm of this.berms)
    {
      berm.dispose();
    }
    this.berms = [];

    // Dispose merged mesh
    if (this.mergedMesh && this.scene)
    {
      this.scene.remove(this.mergedMesh);
      if (this.mergedMesh.geometry) this.mergedMesh.geometry.dispose();
      this.mergedMesh = null;
    }
    if (this.rocks)
    {
      this.rocks.removeFromParent();
      this.rocks.geometry.dispose();
      this.rocks.material.dispose();
      this.rocks.dispose();
      this.rocks = null;
    }
    this.scene = null;
  }

  /**
   * Get all berms
   * @returns {Berm[]}
   */
  static getAll()
  {
    return this.berms;
  }
}