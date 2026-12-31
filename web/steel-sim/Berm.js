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
  bermRise
}
from './Terrain.js';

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

    const spanX = shape.maxX - shape.minX,
      spanZ = shape.near - shape.far;
    const cols = Math.min(64, Math.round(spanX / 0.16)),
      rows = Math.min(44, Math.round(spanZ / 0.18));
    const geometry = new THREE.PlaneGeometry(1, 1, cols, rows);
    const vertices = geometry.attributes.position,
      cover = geometry.attributes.uv; // Grass cover and soil tone, read by the ground material
    for (let i = 0; i < vertices.count; i++)
    {
      const x = shape.minX + (vertices.getX(i) + 0.5) * spanX,
        z = shape.near - (vertices.getY(i) + 0.5) * spanZ;
      const rise = bermRise(shape, x, z);
      vertices.setXYZ(i, x, landscape.getHeightAt(x, z) + rise, z);
      // Bullets keep the face behind the plates bare. Grass creeps in from the sides and back
      const face = Math.exp(-(((x - shape.x) / (shape.width * 0.62)) ** 4)) * (z > shape.foot - shape.front * 1.15 ? 1 : 0.25);
      cover.setXY(i, shape.grass * (1 - 0.92 * face), shape.soil);
    }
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
            soundName: 'dirt',
            onImpact: (impactPosition, normal, velocity, scene, windGenerator, targetMesh) =>
            {
              const pos = new THREE.Vector3(impactPosition.x, impactPosition.y, impactPosition.z);

              // Sand dust for berm impacts
              DustCloudFactory.create(
              {
                position: pos,
                color: Config.BERM_DUST_CONFIG.color,
                kind: Config.BERM_DUST_CONFIG.kind,
                size: Config.BERM_DUST_CONFIG.size,
                normal
              });

              ImpactMarkFactory.create(
              {
                kind: 'dirt',
                position: pos,
                normal: normal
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

    // Dispose original geometries (they've been cloned and merged)
    for (const berm of this.berms)
    {
      if (berm.mesh && berm.mesh.geometry)
      {
        berm.mesh.geometry.dispose();
      }
    }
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