import * as THREE from 'three';
import
{
  mergeGeometries
}
from 'three/addons/utils/BufferGeometryUtils.js';
import
{
  noise2
}
from './Terrain.js';

const MOUND_SEGMENTS = 26; // Points around a mound
const MOUND_RINGS = [0, 0.5, 0.8, 1, 1.15, 1.35, 1.6, 1.9, 2.3, 2.8, 3.4, 4.1, 5]; // In hole radii, the rim is at 1.6

const smoothstep = (a, b, x) =>
{
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/**
 * PrairieDog - Individual prairie dog instance for hunting targets
 * Tracks position, animation state, and instance index
 */
export class PrairieDog
{
  /**
   * Create a new prairie dog instance
   * @param {THREE.Vector3} basePosition - Base position on ground (meters)
   * @param {number} instanceIndex - Index in InstancedMesh
   */
  constructor(basePosition, instanceIndex)
  {
    this.basePosition = basePosition.clone();
    this.instanceIndex = instanceIndex;

    // Random starting state: 50% chance to start raised or lowered
    const startRaised = Math.random() < 0.5;
    this.currentHeight = startRaised ? PrairieDogFactory.raisedOffset : PrairieDogFactory.loweredOffset;
    this.targetHeight = this.currentHeight;
    this.animationState = 'idle'; // 'idle', 'raising', 'lowering'
    this.objectId = -1; // Will be set when registered with ImpactDetector
    this.hitAnimationSpeed = null; // Custom speed for hit animation (null = use default)
    this.isDead = false; // True if prairie dog has been killed

    // Random up/down timing (30% raised, 70% lowered)
    this.stateTimer = 0; // Time in current state
    // Set initial timer based on starting state
    if (startRaised)
    {
      this.nextStateChange = 5 + Math.random() * 30; // Raised: 5-35 seconds (avg 20s)
    }
    else
    {
      this.nextStateChange = 15 + Math.random() * 60; // Lowered: 15-75 seconds (avg 45s)
    }

    // Respawn timing
    this.respawnTimer = 0; // Time since death
    this.respawnDelay = 60; // 1 minute respawn
  }

  /**
   * Get current world position (base + height offset)
   * @returns {THREE.Vector3} Current world position
   */
  getWorldPosition()
  {
    return new THREE.Vector3(
      this.basePosition.x,
      this.basePosition.y + this.currentHeight,
      this.basePosition.z
    );
  }

  /**
   * Raise the prairie dog
   */
  raise()
  {
    // Use factory-computed raised offset so ~2/3 of the body is above ground
    this.targetHeight = PrairieDogFactory.raisedOffset;
    this.animationState = 'raising';
  }

  /**
   * Lower the prairie dog
   */
  lower()
  {
    // Use factory-computed lowered offset so the whole body is below ground
    this.targetHeight = PrairieDogFactory.loweredOffset;
    this.animationState = 'lowering';
  }

  /**
   * Handle impact: shoot up briefly, then lower quickly
   */
  hit()
  {
    // Mark as dead - no more impact detection
    this.isDead = true;

    // Shoot up higher than normal raised position
    const btk = window.btk;
    const shootUpHeight = PrairieDogFactory.raisedOffset + btk.Conversions.inchesToMeters(4); // 4 inches higher
    this.targetHeight = shootUpHeight;
    this.animationState = 'raising';
    this.hitAnimationSpeed = PrairieDogFactory.config.animationSpeed * 3; // Fast raise
  }

  /**
   * Check if prairie dog is raised
   * @returns {boolean} True if raised
   */
  isRaised()
  {
    return this.currentHeight > 0.01; // Small threshold for floating point
  }
}

/**
 * Factory class for managing prairie dog hunting targets
 * Uses InstancedMesh for efficient rendering
 */
export class PrairieDogFactory
{
  /**
   * Static collection of all prairie dogs
   * @type {PrairieDog[]}
   */
  static prairieDogs = [];

  /**
   * Shared InstancedMesh for all prairie dogs
   * @type {THREE.InstancedMesh|null}
   */
  static instancedMesh = null;

  /**
   * Every mound, in one mesh
   * @type {THREE.Mesh|null}
   */
  static moundMesh = null;

  /**
   * Shared geometry from loaded GLB model
   * @type {THREE.BufferGeometry|null}
   */
  static sharedGeometry = null;

  /**
   * Shared material from loaded GLB model
   * @type {THREE.Material|null}
   */
  static sharedMaterial = null;

  /**
   * Scene reference
   * @type {THREE.Scene|null}
   */
  static scene = null;

  /**
   * Configuration from Config.PRAIRIE_DOG_CONFIG
   * @type {Object|null}
   */
  static config = null;

  /**
   * Reference to ImpactDetector for enabling/disabling colliders on respawn
   * @type {ImpactDetector|null}
   */
  static impactDetector = null;

  /**
   * Bounding box of the model in *world space* after applying base rotation and scale,
   * but before any translation. Used to compute how much of the body is above ground.
   * @type {THREE.Box3|null}
   */
  static worldBounds = null;

  /**
   * Precomputed heights (along world Y) after rotation and scale.
   * height = maxY - minY
   * @type {number}
   */
  static modelHeight = 0;

  /**
   * Precomputed raised and lowered offsets along Y so:
   * - lowered: whole body is below ground (maxY <= 0)
   * - raised: 2/3 of the body height is above ground
   * These are *offsets* added to basePosition.y when updating instances.
   * @type {number}
   */
  static raisedOffset = 0;
  static loweredOffset = 0;

  /**
   * Computed scale factor to achieve target height
   * @type {number}
   */
  static computedScale = 1.0;

  /**
   * Radius of the burrow, from the width of the body
   * @type {number}
   */
  static holeRadius = 0.1;

  /**
   * Offset to center prairie dog horizontally in mound
   * @type {number}
   */
  static modelCenterOffsetX = 0;
  static modelCenterOffsetZ = 0;

  /**
   * Reusable objects for matrix updates
   */
  static instanceMatrix = new THREE.Matrix4();
  static instancePosition = new THREE.Vector3();
  static instanceRotation = new THREE.Quaternion();
  static instanceScale = new THREE.Vector3(1, 1, 1);

  /**
   * Base rotation quaternion - rotate 90 degrees around X axis to stand up
   * (model is on its back, needs to be rotated to stand upright)
   */
  static baseRotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), Math.PI / 2);

  /**
   * Initialize factory with pre-loaded model
   * @param {THREE.Scene} scene - Three.js scene
   * @param {Object} config - Configuration from Config.PRAIRIE_DOG_CONFIG
   * @param {Object} preloadedModel - Optional pre-loaded model from ModelManager {geometry, material}
   * @returns {Promise<void>} Promise that resolves when initialized
   */
  static async init(scene, config, preloadedModel = null)
  {
    if (PrairieDogFactory.instancedMesh)
    {
      // Already initialized
      return;
    }

    PrairieDogFactory.scene = scene;
    PrairieDogFactory.config = config;

    // Extract geometry and material from pre-loaded model scene
    const meshes = [];
    preloadedModel.scene.traverse((child) =>
    {
      if (child.isMesh)
      {
        meshes.push(child);
      }
    });

    if (meshes.length === 0)
    {
      throw new Error('PrairieDog: No meshes found in GLB model');
    }

    // Use first mesh (or merge if multiple)
    const firstMesh = meshes[0];
    PrairieDogFactory.sharedGeometry = firstMesh.geometry.clone();
    PrairieDogFactory.sharedMaterial = firstMesh.material.clone();

    // If multiple meshes, merge geometries
    if (meshes.length > 1)
    {
      const geometries = meshes.map(m => m.geometry.clone());
      const mergedGeometry = mergeGeometries(geometries);
      PrairieDogFactory.sharedGeometry = mergedGeometry;
    }

    // Calculate bounding box to determine model height
    // After rotating 90° around X-axis, the original Z dimension becomes Y (vertical)
    PrairieDogFactory.sharedGeometry.computeBoundingBox();
    const localBox = PrairieDogFactory.sharedGeometry.boundingBox.clone();

    // Original model height in Z dimension (before rotation)
    const originalHeight = localBox.max.z - localBox.min.z;

    // Calculate scale factor to achieve target height
    // After rotation, Z becomes Y, so we scale to make originalHeight * scale = targetHeight
    const targetHeight = config.targetHeight || btk.Conversions.inchesToMeters(16);
    const scale = originalHeight > 0 ? (targetHeight / originalHeight) : 1.0;

    // Store the computed scale for use in rendering
    PrairieDogFactory.computedScale = scale;

    const rotation = PrairieDogFactory.baseRotation;
    const transform = new THREE.Matrix4().compose(
      new THREE.Vector3(0, 0, 0),
      rotation,
      new THREE.Vector3(scale, scale, scale)
    );

    // World-space bounds for a prairie dog positioned at the origin
    const worldBox = new THREE.Box3().copy(localBox).applyMatrix4(transform);
    PrairieDogFactory.worldBounds = worldBox;
    PrairieDogFactory.modelHeight = worldBox.max.y - worldBox.min.y;

    // The head and chest, without the tail, decide where the body is and how wide a hole it needs
    const body = new THREE.Box3(),
      point = new THREE.Vector3();
    const points = PrairieDogFactory.sharedGeometry.attributes.position;
    for (let i = 0; i < points.count; i++)
    {
      point.fromBufferAttribute(points, i).applyMatrix4(transform);
      if (point.y > (worldBox.min.y + worldBox.max.y) / 2) body.expandByPoint(point);
    }
    PrairieDogFactory.holeRadius = Math.max(body.max.x - body.min.x, body.max.z - body.min.z) / 2 + 0.02;

    // Store offset to center the body in the mound
    PrairieDogFactory.modelCenterOffsetX = -(body.min.x + body.max.x) / 2;
    PrairieDogFactory.modelCenterOffsetZ = -(body.min.z + body.max.z) / 2;

    // Compute offsets so:
    // - Lowered: whole body is below ground (maxY <= 0)
    // - Raised: standing in the mouth of the hole, feet just below the rim of the mound
    //
    // When we place an instance with basePosition.y and currentHeight = h,
    // the vertical extent is:
    //   [baseY + h + worldMinY, baseY + h + worldMaxY]
    //
    // Ground plane is at baseY (Landscape.getHeightAt), currently 0.
    // So we can reason with baseY = 0, and just solve for h.
    const H = PrairieDogFactory.modelHeight;
    if (H > 0)
    {
      // Lowered: bring the top just below ground (slight epsilon underground)
      const epsilon = 0.01;
      PrairieDogFactory.loweredOffset = -worldBox.max.y - epsilon;

      // Raised: feet partway up the mound
      PrairieDogFactory.raisedOffset = -worldBox.min.y + config.moundHeight * 0.6;
    }
    else
    {
      // Fallback: no height, keep defaults
      PrairieDogFactory.loweredOffset = 0;
      PrairieDogFactory.raisedOffset = 0;
    }

    // Create InstancedMesh (will be resized when we know the count)
    PrairieDogFactory.instancedMesh = new THREE.InstancedMesh(
      PrairieDogFactory.sharedGeometry,
      PrairieDogFactory.sharedMaterial,
      config.count
    );
    PrairieDogFactory.instancedMesh.castShadow = true;
    PrairieDogFactory.instancedMesh.receiveShadow = true;
    PrairieDogFactory.instancedMesh.frustumCulled = false;
    // Set render order so prairie dog renders before mound (behind it)
    PrairieDogFactory.instancedMesh.renderOrder = -1;
    scene.add(PrairieDogFactory.instancedMesh);
  }

  /**
   * Create a new prairie dog at specified position
   * @param {THREE.Vector3} position - Base position on ground (meters)
   * @returns {PrairieDog} The created prairie dog instance
   */
  static create(position)
  {
    if (!PrairieDogFactory.instancedMesh)
    {
      throw new Error('PrairieDogFactory: Must call init() before create()');
    }

    const instanceIndex = PrairieDogFactory.prairieDogs.length;

    // Use the provided ground-level position as the hole location.
    // All vertical motion is handled via currentHeight (raised/lowered offsets).
    const prairieDog = new PrairieDog(position.clone(), instanceIndex);

    // Start prairie dogs in lowered position (constructor already sets this)

    PrairieDogFactory.prairieDogs.push(prairieDog);

    PrairieDogFactory.updateInstanceMatrix(prairieDog);

    return prairieDog;
  }

  /**
   * Update instance matrix for a single prairie dog
   * @param {PrairieDog} prairieDog - Prairie dog instance
   * @private
   */
  static updateInstanceMatrix(prairieDog)
  {
    const worldPos = prairieDog.getWorldPosition();
    // Center the prairie dog horizontally in the mound
    PrairieDogFactory.instancePosition.set(
      worldPos.x + PrairieDogFactory.modelCenterOffsetX,
      worldPos.y,
      worldPos.z + PrairieDogFactory.modelCenterOffsetZ
    );

    // Use base rotation (90 degrees around X axis to stand up)
    PrairieDogFactory.instanceRotation.copy(PrairieDogFactory.baseRotation);

    // Apply computed scale (calculated to achieve target height)
    PrairieDogFactory.instanceScale.set(PrairieDogFactory.computedScale, PrairieDogFactory.computedScale, PrairieDogFactory.computedScale);

    PrairieDogFactory.instanceMatrix.compose(
      PrairieDogFactory.instancePosition,
      PrairieDogFactory.instanceRotation,
      PrairieDogFactory.instanceScale
    );

    PrairieDogFactory.instancedMesh.setMatrixAt(prairieDog.instanceIndex, PrairieDogFactory.instanceMatrix);
  }

  /**
   * Build every mound as one mesh, in the same dirt as the berms. Each is a heap of dug-out soil
   * around a dark hole, thrown mostly to one side. Call again if the prairie dogs are moved.
   * @param {Landscape} landscape - Ground to sit on, and the dirt material
   */
  static buildMounds(landscape)
  {
    PrairieDogFactory.disposeMounds();
    const dogs = PrairieDogFactory.prairieDogs,
      perMound = MOUND_RINGS.length * MOUND_SEGMENTS;
    const height = PrairieDogFactory.config.moundHeight,
      hole = PrairieDogFactory.holeRadius;
    const position = new Float32Array(dogs.length * perMound * 3),
      cover = new Float32Array(dogs.length * perMound * 2), // Grass cover and soil tone, read by the ground material
      shade = new Float32Array(dogs.length * perMound); // Baked light, 1 = open
    const index = [];
    let v = 0;
    dogs.forEach((dog, d) =>
    {
      const
      {
        x: cx,
        z: cz
      } = dog.basePosition;
      const seed = d * 17.3,
        thrown = noise2(seed, 4.7) * Math.PI * 2, // The way the dirt was kicked out
        tall = height * (1 + 0.25 * noise2(seed, 9.1));
      MOUND_RINGS.forEach((ring, k) =>
      {
        for (let s = 0; s < MOUND_SEGMENTS; s++, v++)
        {
          const a = s / MOUND_SEGMENTS * Math.PI * 2,
            ca = Math.cos(a),
            sa = Math.sin(a);
          // The hole stays round, the heap around it does not
          const loose = smoothstep(1, 2.3, ring),
            side = Math.cos(a - thrown);
          const radius = ring * hole * (1 + loose * (0.22 * side + 0.20 * noise2(ca * 1.6 + seed, sa * 1.6)));
          const x = cx + ca * radius,
            z = cz + sa * radius;
          const out = Math.max(0, (ring - 1.6) / 3.4);
          const rise = ring < 1.6 ?
            0.015 + (tall - 0.015) * smoothstep(0.75, 1.6, ring) :
            tall * (1 - out) ** 1.7 * (1 + 0.22 * side * loose);
          const lump = noise2(x * 9, z * 9 + seed) * 0.6 + noise2(x * 23, z * 23) * 0.4;
          const y = landscape.getHeightAt(x, z) + rise + lump * 0.16 * tall * smoothstep(1, 1.6, ring) * (1 - out) - (k === MOUND_RINGS.length - 1 ? 0.03 : 0);
          position.set([x, y, z], v * 3);
          // Damp soil at the mouth of the hole, paler where the heap has dried
          cover.set([0.35 * out, 0.85 - 0.6 * smoothstep(1, 2.3, ring) + 0.15 * lump], v * 2);
          shade[v] = (0.05 + 0.95 * smoothstep(0.7, 1.6, ring)) * (0.92 + 0.10 * lump);
          if (k === 0) continue;
          const next = s === MOUND_SEGMENTS - 1 ? 1 - MOUND_SEGMENTS : 1;
          const inner = v - MOUND_SEGMENTS;
          index.push(inner, inner + next, v, inner + next, v + next, v);
        }
      });
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(position, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(cover, 2));
    geometry.setAttribute('shade', new THREE.BufferAttribute(shade, 1));
    geometry.setIndex(index);
    geometry.computeVertexNormals();
    PrairieDogFactory.moundMesh = new THREE.Mesh(geometry, landscape.bermMaterial);
    PrairieDogFactory.moundMesh.frustumCulled = false;
    PrairieDogFactory.scene.add(PrairieDogFactory.moundMesh);
  }

  static disposeMounds()
  {
    if (!PrairieDogFactory.moundMesh) return;
    PrairieDogFactory.scene.remove(PrairieDogFactory.moundMesh);
    PrairieDogFactory.moundMesh.geometry.dispose(); // The material belongs to the landscape
    PrairieDogFactory.moundMesh = null;
  }

  /**
   * Update all prairie dogs (animations and instance matrices)
   * @param {number} dt - Time step in seconds
   */
  static updateAll(dt)
  {
    if (!PrairieDogFactory.instancedMesh || !PrairieDogFactory.config)
    {
      return;
    }

    const defaultAnimationSpeed = PrairieDogFactory.config.animationSpeed;
    let needsUpdate = false;

    for (const prairieDog of PrairieDogFactory.prairieDogs)
    {
      // Handle respawn timer for dead prairie dogs (only when fully lowered)
      if (prairieDog.isDead && prairieDog.animationState === 'idle')
      {
        prairieDog.respawnTimer += dt;
        if (prairieDog.respawnTimer >= prairieDog.respawnDelay)
        {
          // Respawn: reset state and raise
          prairieDog.isDead = false;
          prairieDog.respawnTimer = 0;
          prairieDog.stateTimer = 0;
          prairieDog.nextStateChange = 5 + Math.random() * 30; // Raised: 5-35 seconds
          prairieDog.raise();

          // Re-enable the collider
          if (prairieDog.objectId >= 0 && PrairieDogFactory.impactDetector)
          {
            PrairieDogFactory.impactDetector.setColliderEnabled(prairieDog.objectId, true);
          }
          needsUpdate = true;
        }
        continue; // Skip random up/down while dead and idle
      }

      // Update animation
      if (prairieDog.animationState === 'raising' || prairieDog.animationState === 'lowering')
      {
        // Use custom hit animation speed if set, otherwise use default
        const animationSpeed = prairieDog.hitAnimationSpeed !== null ? prairieDog.hitAnimationSpeed : defaultAnimationSpeed;
        const direction = Math.sign(prairieDog.targetHeight - prairieDog.currentHeight);
        const moveDistance = animationSpeed * dt * direction;
        const newHeight = prairieDog.currentHeight + moveDistance;

        // Check if we've reached target
        if (direction > 0 && newHeight >= prairieDog.targetHeight)
        {
          prairieDog.currentHeight = prairieDog.targetHeight;

          // If we just finished shooting up from a hit, immediately start lowering quickly
          if (prairieDog.hitAnimationSpeed !== null)
          {
            prairieDog.targetHeight = PrairieDogFactory.loweredOffset;
            prairieDog.animationState = 'lowering';
            prairieDog.hitAnimationSpeed = defaultAnimationSpeed * 5; // Very fast lower
          }
          else
          {
            prairieDog.animationState = 'idle';
            prairieDog.stateTimer = 0;
            // Just finished raising - set short timer (30% of time raised)
            prairieDog.nextStateChange = 5 + Math.random() * 30; // 5-35 seconds
          }
        }
        else if (direction < 0 && newHeight <= prairieDog.targetHeight)
        {
          prairieDog.currentHeight = prairieDog.targetHeight;
          prairieDog.animationState = 'idle';
          prairieDog.hitAnimationSpeed = null; // Reset custom speed
          prairieDog.stateTimer = 0;
          // Just finished lowering - set long timer (70% of time lowered)
          prairieDog.nextStateChange = 15 + Math.random() * 60; // 15-75 seconds
        }
        else
        {
          prairieDog.currentHeight = newHeight;
        }

        // Update instance matrices
        PrairieDogFactory.updateInstanceMatrix(prairieDog);
        needsUpdate = true;
      }
      // Handle random up/down when idle
      else if (prairieDog.animationState === 'idle')
      {
        prairieDog.stateTimer += dt;
        if (prairieDog.stateTimer >= prairieDog.nextStateChange)
        {
          // Toggle state
          if (prairieDog.isRaised())
          {
            prairieDog.lower();
            // Disable collider when lowering
            if (prairieDog.objectId >= 0 && PrairieDogFactory.impactDetector)
            {
              PrairieDogFactory.impactDetector.setColliderEnabled(prairieDog.objectId, false);
            }
            // Going down - set long timer (70% of time lowered)
            prairieDog.stateTimer = 0;
            prairieDog.nextStateChange = 15 + Math.random() * 60; // 15-75 seconds
          }
          else
          {
            prairieDog.raise();
            // Enable collider when raising
            if (prairieDog.objectId >= 0 && PrairieDogFactory.impactDetector)
            {
              PrairieDogFactory.impactDetector.setColliderEnabled(prairieDog.objectId, true);
            }
            // Going up - set short timer (30% of time raised)
            prairieDog.stateTimer = 0;
            prairieDog.nextStateChange = 5 + Math.random() * 30; // 5-35 seconds
          }
          needsUpdate = true;
        }
      }
    }

    if (needsUpdate)
    {
      PrairieDogFactory.instancedMesh.instanceMatrix.needsUpdate = true;
    }
  }

  /**
   * Raise a prairie dog by index
   * @param {number} index - Index of prairie dog
   */
  static raise(index)
  {
    if (index >= 0 && index < PrairieDogFactory.prairieDogs.length)
    {
      const prairieDog = PrairieDogFactory.prairieDogs[index];
      // Use factory-computed raised offset so ~2/3 of the body is above ground
      prairieDog.raise();
    }
  }

  /**
   * Lower a prairie dog by index
   * @param {number} index - Index of prairie dog
   */
  static lower(index)
  {
    if (index >= 0 && index < PrairieDogFactory.prairieDogs.length)
    {
      PrairieDogFactory.prairieDogs[index].lower();
    }
  }

  /**
   * Handle hit on a prairie dog by index (shoots up then lowers quickly)
   * @param {number} index - Index of prairie dog
   */
  static hit(index)
  {
    if (index >= 0 && index < PrairieDogFactory.prairieDogs.length)
    {
      PrairieDogFactory.prairieDogs[index].hit();
    }
  }

  /**
   * Get all prairie dogs
   * @returns {PrairieDog[]} Array of all prairie dogs
   */
  static getAll()
  {
    return PrairieDogFactory.prairieDogs;
  }

  /**
   * Get prairie dog by index
   * @param {number} index - Index of prairie dog
   * @returns {PrairieDog|null} Prairie dog instance or null if invalid index
   */
  static getAt(index)
  {
    if (index >= 0 && index < PrairieDogFactory.prairieDogs.length)
    {
      return PrairieDogFactory.prairieDogs[index];
    }
    return null;
  }

  /**
   * Get shared geometry (for impact detection)
   * @returns {THREE.BufferGeometry|null} Shared geometry
   */
  static getGeometry()
  {
    return PrairieDogFactory.sharedGeometry;
  }

  /**
   * Clean up all resources
   */
  static dispose()
  {
    // Clean up prairie dog mesh
    if (PrairieDogFactory.instancedMesh && PrairieDogFactory.scene)
    {
      PrairieDogFactory.scene.remove(PrairieDogFactory.instancedMesh);
      PrairieDogFactory.instancedMesh.geometry.dispose();
      if (PrairieDogFactory.instancedMesh.material)
      {
        PrairieDogFactory.instancedMesh.material.dispose();
      }
      PrairieDogFactory.instancedMesh = null;
    }

    PrairieDogFactory.disposeMounds();

    // Reset all static state
    PrairieDogFactory.sharedGeometry = null;
    PrairieDogFactory.sharedMaterial = null;
    PrairieDogFactory.prairieDogs = [];
    PrairieDogFactory.scene = null;
    PrairieDogFactory.config = null;
    PrairieDogFactory.impactDetector = null;
    PrairieDogFactory.worldBounds = null;
    PrairieDogFactory.modelHeight = 0;
    PrairieDogFactory.raisedOffset = 0;
    PrairieDogFactory.loweredOffset = 0;
    PrairieDogFactory.computedScale = 1;
  }
}