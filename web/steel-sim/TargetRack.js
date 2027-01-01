import * as THREE from 'three';
import
{
  mergeGeometries
}
from 'three/addons/utils/BufferGeometryUtils.js';
import
{
  Config
}
from './config.js';
import
{
  EYE_BOLT,
  SteelTarget,
  SteelTargetFactory,
  eyeDrop
}
from './SteelTarget.js';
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
  weather
}
from './Environment.js';
import
{
  SHADOW_LAYER
}
from './RackShadows.js';

const CHAIN_SPREAD = 0.30; // Sideways run of a chain for each meter it climbs
const EYE_BOLT_GAP = 0.04; // m, from an eye bolt to halfway to the next plate, or to the post

/** Steel bar between two points, in world meters */
export function bar(from, to, radius, sides = 12)
{
  const along = to.clone().sub(from);
  const geometry = new THREE.CylinderGeometry(radius, radius, along.length(), sides);
  geometry.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), along.normalize()));
  const middle = from.clone().add(to).multiplyScalar(0.5);
  geometry.userData.bar = {
    axis: along,
    middle,
    radius
  }; // Lets impact marks wrap around it, and bullets glance off its true shape
  return geometry.translate(middle.x, middle.y, middle.z);
}

/**
 * Wrapper class for managing a rack of steel targets with beam and support posts
 * 
 * Creates and owns all its resources (beam mesh, support posts, array of SteelTarget instances).
 * Handles automatic spacing and positioning of targets.
 * 
 * Requires window.btk to be initialized (loaded by main application).
 */
export class TargetRack
{

  /**
   * Create a new target rack defined by two corners in meters
   *
   * @param {Object} options - Configuration options
   * @param {{x:number,y:number,z:number}} options.bottomLeft - Bottom-left corner in meters
   * @param {{x:number,y:number,z:number}} options.topRight - Top-right corner in meters
   * @param {THREE.Scene} options.scene - Three.js scene to add meshes to (required)
   */
  constructor(options)
  {
    const
    {
      bottomLeft,
      topRight,
      scene
    } = options;

    if (!scene) throw new Error('Scene is required');
    if (!bottomLeft) throw new Error('bottomLeft corner is required');
    if (!topRight) throw new Error('topRight corner is required');

    // Use BTK from window (must be initialized by main application)
    const btk = window.btk;

    this.scene = scene;

    // Store corners
    this.bottomLeft = {
      ...bottomLeft
    };
    this.topRight = {
      ...topRight
    };

    // Derived rack dimensions
    this.width = this.topRight.x - this.bottomLeft.x;
    this.height = this.topRight.y - this.bottomLeft.y;
    this.center = {
      x: (this.bottomLeft.x + this.topRight.x) / 2,
      y: (this.bottomLeft.y + this.topRight.y) / 2,
      z: (this.bottomLeft.z + this.topRight.z) / 2
    };

    // Beam height (top of rack)
    this.beamY = this.topRight.y;

    this.targets = []; // Array of SteelTarget instances
    this.frameMeshes = []; // One per bar, for impacts. Drawn as one merged mesh by the factory
  }

  /**
   * Add a target configuration to the rack.
   * Does NOT create the target - call buildTargets() after all addTarget() calls.
   * @param {Object} options - Target configuration
   * @param {number} options.width - Width in meters (required)
   * @param {number} options.height - Height in meters (required)
   * @param {number} options.thickness - Thickness in meters (default from config)
   * @param {boolean} options.isOval - True for oval shape (default false)
   */
  addTarget(options)
  {
    const
    {
      width,
      height,
      thickness = 0.5,
      isOval = false
    } = options;

    if (width === undefined || width === null) throw new Error('Width is required');
    if (height === undefined || height === null) throw new Error('Height is required');

    // Just store the configuration - target created in buildTargets()
    this.targets.push(
    {
      width,
      height,
      thickness,
      isOval,
      steelTarget: null
    });
  }

  /**
   * Build all targets from stored configurations.
   * Call once after all addTarget() calls, before SteelTargetFactory.finalize().
   */
  buildTargets()
  {
    const totalTargets = this.targets.length;
    if (totalTargets === 0) return;

    // Create each target at its calculated position
    for (let i = 0; i < totalTargets; i++)
    {
      const targetConfig = this.targets[i];

      // Evenly distribute centers across the rack width
      const fraction = (i + 0.5) / totalTargets;
      const targetX = this.bottomLeft.x + fraction * (this.topRight.x - this.bottomLeft.x);

      targetConfig.steelTarget = SteelTargetFactory.create(
      {
        position:
        {
          x: targetX,
          y: this.center.y,
          z: this.center.z
        },
        width: targetConfig.width,
        height: targetConfig.height,
        thickness: targetConfig.thickness,
        isOval: targetConfig.isOval,
        beamHeight: this.beamY,
        outwardOffset: this.chainSpread(targetConfig),
        scene: this.scene
      });
    }

    this.buildFrame();
  }


  /**
   * How far out each chain runs on its way up to the beam, so a pair hangs in a V. Plates that
   * hang close together get a steeper one, which keeps their eye bolts apart.
   * @private
   * @returns {number} Meters, per side
   */
  chainSpread(
  {
    width,
    height,
    isOval
  })
  {
    // Same places on the plate as SteelTarget uses
    const attachX = isOval ? width / 2 * Math.SQRT1_2 : width / 3,
      attachY = isOval ? width / 2 * Math.SQRT1_2 : height / 2;
    const room = this.width / this.targets.length / 2 - EYE_BOLT_GAP - attachX;
    return Math.max(0, Math.min(CHAIN_SPREAD * (this.beamY - this.center.y - attachY), room));
  }

  /**
   * Lay out the bars of the frame: beam, two posts, and a brace running back from each post
   * @private
   */
  buildFrame()
  {
    this.removeFrame();
    const radius = Config.TARGET_CONFIG.postRadius;
    const top = this.beamY,
      ground = this.bottomLeft.y,
      z = this.center.z;
    const V = (x, y, zz) => new THREE.Vector3(x, y, zz);
    const bars = [
      bar(V(this.bottomLeft.x - radius * 1.5, top, z), V(this.topRight.x + radius * 1.5, top, z), Config.TARGET_CONFIG.beamRadius)
    ];
    for (const x of [this.bottomLeft.x, this.topRight.x])
    {
      bars.push(bar(V(x, ground - 0.3, z), V(x, top, z), radius));
      bars.push(bar(V(x, ground - 0.1, z - 0.22 - this.height * 0.45), V(x, top - this.height * 0.14, z), radius * 0.72));
    }
    this.frameMeshes = bars.map(geometry => new THREE.Mesh(geometry));
  }

  /** Fittings that are drawn but too small to matter to a bullet */
  getFittings()
  {
    const fittings = [];
    for (const target of this.getTargets())
    {
      for (const chain of target.chains)
      {
        // Eye bolt through the beam, with a nut on top
        const beam = chain.top.y + eyeDrop(),
          under = beam - Config.TARGET_CONFIG.beamRadius;
        const add = (geometry, y) => fittings.push(geometry.translate(chain.top.x, y, chain.top.z).toNonIndexed());
        // Turned to be square to the top link
        const eye = new THREE.TorusGeometry(EYE_BOLT.radius, EYE_BOLT.wire, 8, 20);
        if (chain.links % 2 === 0) eye.rotateY(Math.PI / 2);
        add(eye, under - EYE_BOLT.below);
        add(new THREE.CylinderGeometry(EYE_BOLT.wire, EYE_BOLT.wire, 0.02, 8), under);
        add(new THREE.CylinderGeometry(0.013, 0.013, 0.012, 6), beam + Config.TARGET_CONFIG.beamRadius + 0.005);
      }
    }
    for (const x of [this.bottomLeft.x, this.topRight.x])
    {
      fittings.push(new THREE.BoxGeometry(0.20, 0.016, 0.20).translate(x, this.bottomLeft.y + 0.012, this.center.z).toNonIndexed());
      fittings.push(new THREE.CylinderGeometry(0.034, 0.034, 0.075, 12).translate(x, this.beamY - 0.05, this.center.z).toNonIndexed());
    }
    return fittings;
  }

  /**
   * Get the frame meshes for collision detection
   * @returns {THREE.Mesh[]} Array of frame meshes
   */
  getFrameMeshes()
  {
    return this.frameMeshes;
  }

  /**
   * Register frame meshes with the impact detector
   * @param {ImpactDetector} impactDetector - The impact detector to register with
   */
  registerWithImpactDetector(impactDetector)
  {
    if (!impactDetector) return;

    const frameMeshes = this.getFrameMeshes();
    for (const mesh of frameMeshes)
    {
      // Clone geometry and apply world transform
      const transformedGeometry = mesh.geometry.clone();
      mesh.updateMatrixWorld();
      transformedGeometry.applyMatrix4(mesh.matrixWorld);

      impactDetector.addMeshFromGeometry(
        transformedGeometry,
        {
          name: 'RackFrame',
          soundName: 'tube',
          stuff: STUFF.steel,
          deep: 2 * mesh.geometry.userData.bar.radius,
          bar: mesh.geometry.userData.bar,
          mesh: mesh, // Store mesh reference for decal projection
          onImpact: (impactPosition, normal, velocity, strike, targetMesh) =>
          {
            const pos = new THREE.Vector3(impactPosition.x, impactPosition.y, impactPosition.z);

            // Small metal dust puff
            DustCloudFactory.create(
            {
              position: pos,
              color: Config.METAL_FRAME_DUST_CONFIG.color,
              kind: Config.METAL_FRAME_DUST_CONFIG.kind,
              size: Config.METAL_FRAME_DUST_CONFIG.size * strike.size,
              amount: strike.size,
              normal
            });

            ImpactMarkFactory.create(
            {
              kind: 'frame',
              size: strike.hole,
              position: pos,
              normal: normal,
              bar: targetMesh.geometry.userData.bar
            });
          }
        }
      );
    }
  }

  /** @private */
  removeFrame()
  {
    this.frameMeshes.forEach(mesh => mesh.geometry.dispose());
    this.frameMeshes = [];
  }

  /**
   * Get all targets in this rack
   * @returns {SteelTarget[]} Array of all targets
   */
  getTargets()
  {
    return this.targets.map(t => t.steelTarget).filter(t => t !== null);
  }

  /**
   * Get total rack width in meters
   * @returns {number} Width in meters
   */
  getWidth()
  {
    return this.width;
  }

  /**
   * Clean up all resources (frame, targets)
   */
  dispose()
  {
    // Dispose all targets and remove from factory
    for (const targetConfig of this.targets)
    {
      if (targetConfig.steelTarget)
      {
        SteelTargetFactory.delete(targetConfig.steelTarget);
      }
    }
    this.targets = [];

    this.removeFrame();
  }
}

/**
 * Factory class for managing collections of target racks
 */
export class TargetRackFactory
{
  /**
   * Static collection of all active target racks
   * @type {TargetRack[]}
   */
  static racks = [];

  /** All frames merged into one mesh */
  static frameMesh = null;
  static frameScene = null;

  /**
   * Create a new target rack and add it to the collection
   * @param {Object} options - Configuration options for TargetRack
   * @returns {TargetRack} The created rack instance
   */
  static create(options)
  {
    const rack = new TargetRack(options);
    TargetRackFactory.racks.push(rack);
    return rack;
  }

  /**
   * Delete a specific rack by reference
   * @param {TargetRack} rack - The rack instance to delete
   * @returns {boolean} True if rack was found and deleted, false otherwise
   */
  static delete(rack)
  {
    const index = TargetRackFactory.racks.indexOf(rack);
    if (index !== -1)
    {
      rack.dispose();
      TargetRackFactory.racks.splice(index, 1);
      return true;
    }
    return false;
  }

  /**
   * Get all target racks
   * @returns {TargetRack[]} Array of all active racks
   */
  static getAll()
  {
    return TargetRackFactory.racks;
  }

  /**
   * Get number of active racks
   * @returns {number} Number of racks
   */
  static getCount()
  {
    return TargetRackFactory.racks.length;
  }

  /**
   * Get all targets from all racks
   * @returns {SteelTarget[]} Array of all targets from all racks
   */
  static getAllTargets()
  {
    const allTargets = [];
    for (const rack of TargetRackFactory.racks)
    {
      allTargets.push(...rack.getTargets());
    }
    return allTargets;
  }

  /**
   * Draw every frame as one mesh (call once after all racks are created)
   * @param {THREE.Scene} scene - Three.js scene
   * @param {Object} uniforms - Landscape uniforms, for weathering and shadows
   */
  static initializeFrames(scene, uniforms)
  {
    const parts = [];
    for (const rack of this.racks)
    {
      parts.push(...rack.getFrameMeshes().map(mesh => mesh.geometry.toNonIndexed()), ...rack.getFittings());
    }
    if (parts.length === 0) return;
    this.frameScene = scene;
    this.frameMesh = new THREE.Mesh(mergeGeometries(parts), weather(new THREE.MeshStandardMaterial(
    {
      color: 0x7f8284,
      roughness: 0.52,
      metalness: 0.75
    }), uniforms,
    {
      key: 'frame',
      surface: `
        // Galvanized, streaked and rusting from the ground up
        float streak = texture2D(uNoise, vec2(vWeather.x * 3.1, vWeather.y * 0.6 + vWeather.z)).r;
        float rust = smoothstep(0.52, 0.72, texture2D(uNoise, vWeather.xy * 1.3 + vWeather.z).b * 0.6 + streak * 0.4);
        diffuseColor.rgb = mix(diffuseColor.rgb * (0.75 + 0.5 * streak), vec3(0.21, 0.105, 0.05), rust * 0.85);
        rough = mix(rough, 0.9, rust);
        metal = mix(metal, 0.1, rust);`
    }));
    this.frameMesh.frustumCulled = false;
    this.frameMesh.layers.enable(SHADOW_LAYER);
    scene.add(this.frameMesh);
    parts.forEach(geometry => geometry.dispose());
  }

  /**
   * Delete all target racks
   */
  static deleteAll()
  {
    for (const rack of TargetRackFactory.racks)
    {
      rack.dispose();
    }
    TargetRackFactory.racks = [];

    if (this.frameMesh)
    {
      this.frameScene.remove(this.frameMesh);
      this.frameMesh.geometry.dispose();
      this.frameMesh.material.dispose();
      this.frameMesh = null;
    }
    this.frameScene = null;
  }
}