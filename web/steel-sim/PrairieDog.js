import * as THREE from 'three';
import
{
  weather
}
from './Environment.js';
import
{
  noise2
}
from './Terrain.js';

const FUR_RANGE = 450; // m, prairie dogs past this are drawn from the plain model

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
    this.heading = Math.random() * Math.PI * 2; // Way it faces, 0 = toward the shooter
    this.size = 0.86 + 0.26 * Math.random(); // Young ones are smaller
    const pale = 0.85 + 0.35 * Math.random();
    this.tint = new THREE.Color(pale * (0.97 + 0.08 * Math.random()), pale, pale * (0.88 + 0.16 * Math.random())); // No two coats are quite alike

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
    this.targetHeight = PrairieDogFactory.raisedOffset;
    this.animationState = 'raising';
  }

  /**
   * Lower the prairie dog
   */
  lower()
  {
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
   * Prairie dogs close enough to show their fur, and the rest. Only the ones above ground are in them.
   * @type {THREE.InstancedMesh|null}
   */
  static nearMesh = null;
  static farMesh = null;

  /**
   * Draw the fur at all. Off at low quality.
   */
  static fur = true;

  /**
   * Every mound, in one mesh
   * @type {THREE.Mesh|null}
   */
  static moundMesh = null;

  /**
   * Coarse shell that bullets hit
   * @type {THREE.BufferGeometry|null}
   */
  static hitGeometry = null;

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
   * Heights of the feet over the ground, when up and when down in the burrow (m)
   * @type {number}
   */
  static raisedOffset = 0;
  static loweredOffset = 0;

  /**
   * Scale that makes the model the height set in the config
   * @type {number}
   */
  static scale = 1;

  /**
   * Radius of the burrow, from the width of the body
   * @type {number}
   */
  static holeRadius = 0.1;

  /**
   * Initialize factory with pre-loaded model
   * @param {THREE.Scene} scene - Three.js scene
   * @param {Object} config - Configuration from Config.PRAIRIE_DOG_CONFIG
   * @param {Object} model - Pre-loaded model from ModelManager, made by tools/make_prairie_dog.py
   * @param {Object} uniforms - Landscape uniforms, for the sun and clouds
   */
  static init(scene, config, model, uniforms)
  {
    if (PrairieDogFactory.nearMesh) return; // Already initialized

    PrairieDogFactory.scene = scene;
    PrairieDogFactory.config = config;

    // The model stands on y = 0, looks toward +z, and is centered on its body
    const shape = (name) => model.scene.getObjectByName(name).geometry.clone();
    PrairieDogFactory.hitGeometry = shape('hit');
    PrairieDogFactory.hitGeometry.computeBoundingBox();
    const box = PrairieDogFactory.hitGeometry.boundingBox;
    PrairieDogFactory.scale = config.targetHeight / box.max.y;
    PrairieDogFactory.holeRadius = box.max.x * PrairieDogFactory.scale + 0.02;

    // Down: the top of the biggest one just under the ground. Up: standing in the mouth of the hole.
    PrairieDogFactory.loweredOffset = -config.targetHeight * 1.12 - 0.02;
    PrairieDogFactory.raisedOffset = config.moundHeight * 0.6;

    const material = PrairieDogFactory.createMaterial(uniforms);
    const place = (name) =>
    {
      const mesh = new THREE.InstancedMesh(shape(name), material, config.count);
      mesh.name = `Prairie dogs ${name}`;
      mesh.setColorAt(0, new THREE.Color(1, 1, 1)); // Makes room for the tints
      mesh.count = 0;
      mesh.frustumCulled = false;
      scene.add(mesh);
      return mesh;
    };
    PrairieDogFactory.nearMesh = place('near');
    PrairieDogFactory.farMesh = place('far');
  }

  /** Dull fur with glossy eyes, nose and claws. They breathe, and look around. */
  static createMaterial(uniforms)
  {
    return weather(new THREE.MeshStandardMaterial(
    {
      vertexColors: true,
      side: THREE.DoubleSide, // Locks of fur are seen from both sides
      metalness: 0
    }), uniforms,
    {
      key: 'prairie-dog',
      surface: `
        // Alpha is 1 on fur and 0 on the bare parts
        float fur = smoothstep(0.3, 0.7, vColor.a);
        float strand = texture2D(uNoise, vec2((vDog.x + vDog.z) * 9.0, vDog.y * 1.6)).r;
        diffuseColor.rgb *= mix(1.0, 0.72 + 0.56 * strand, fur);
        // Light gets through the hair around the outline
        float edge = 1.0 - abs(dot(normalize(vNormal), normalize(vViewPosition)));
        diffuseColor.rgb *= 1.0 + 0.55 * fur * edge * edge * edge;
        rough = mix(0.16, 0.95, fur);`,
      extend: (shader) =>
      {
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', `#include <common>
            varying vec3 vDog;
            uniform float uTime;
            float dogChance(float n) { return fract(sin(n * 12.9898) * 43758.5453); }
            // They hold still, then snap the head round to look somewhere else
            float dogLook(float seed)
            {
              float t = uTime * 0.28 + seed * 31.0, i = floor(t);
              return mix(dogChance(i - 1.0 + seed), dogChance(i + seed), smoothstep(0.0, 0.09, t - i)) * 2.0 - 1.0;
            }`)
          .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
            float dogSeed = dogChance(floor(instanceMatrix[3].x * 10.0) * 0.013 + floor(instanceMatrix[3].z * 10.0) * 0.0071);
            float dogTurn = dogLook(dogSeed) * 0.75 * smoothstep(0.255, 0.335, position.y);
            mat2 dogSpin = mat2(cos(dogTurn), -sin(dogTurn), sin(dogTurn), cos(dogTurn));
            objectNormal.xz = dogSpin * objectNormal.xz;`)
          .replace('#include <begin_vertex>', `#include <begin_vertex>
            vDog = position;
            transformed.xz = dogSpin * transformed.xz;
            float dogBreath = sin(uTime * 7.0 + dogSeed * 40.0) * 0.012;
            transformed.xz *= 1.0 + dogBreath * smoothstep(0.06, 0.14, position.y) * (1.0 - smoothstep(0.20, 0.27, position.y));`);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vDog;')
          // Fur takes the light of the body under it, whichever way a lock is turned
          .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(vNormal);');
      }
    });
  }

  /** @param {boolean} on - Draw the fur on the closer ones */
  static setFur(on)
  {
    PrairieDogFactory.fur = on;
    if (PrairieDogFactory.nearMesh) PrairieDogFactory.refresh();
  }

  /**
   * Create a new prairie dog at specified position
   * @param {THREE.Vector3} position - Base position on ground (meters)
   * @returns {PrairieDog} The created prairie dog instance
   */
  static create(position)
  {
    if (!PrairieDogFactory.nearMesh)
    {
      throw new Error('PrairieDogFactory: Must call init() before create()');
    }

    const instanceIndex = PrairieDogFactory.prairieDogs.length;

    // Use the provided ground-level position as the hole location.
    // All vertical motion is handled via currentHeight (raised/lowered offsets).
    const prairieDog = new PrairieDog(position.clone(), instanceIndex);

    PrairieDogFactory.prairieDogs.push(prairieDog);

    return prairieDog;
  }

  /**
   * Where a prairie dog is, which way it faces, and how big it is
   * @param {PrairieDog} prairieDog
   * @param {number} height - Of the feet over the ground (m)
   * @param {THREE.Matrix4} out
   * @returns {THREE.Matrix4} out
   */
  static pose(prairieDog, height, out)
  {
    const
    {
      x,
      y,
      z
    } = prairieDog.basePosition;
    const scale = PrairieDogFactory.scale * prairieDog.size;
    return out.makeRotationY(prairieDog.heading).scale(new THREE.Vector3(scale, scale, scale)).setPosition(x, y + height, z);
  }

  /** Put every prairie dog that is above ground into the meshes */
  static refresh()
  {
    const near = PrairieDogFactory.nearMesh,
      far = PrairieDogFactory.farMesh,
      matrix = new THREE.Matrix4();
    near.count = far.count = 0;
    for (const dog of PrairieDogFactory.prairieDogs)
    {
      if (dog.currentHeight <= PrairieDogFactory.loweredOffset) continue;
      const mesh = PrairieDogFactory.fur && dog.basePosition.z > -FUR_RANGE ? near : far;
      mesh.setMatrixAt(mesh.count, PrairieDogFactory.pose(dog, dog.currentHeight, matrix));
      mesh.setColorAt(mesh.count++, dog.tint);
    }
    for (const mesh of [near, far])
    {
      mesh.visible = mesh.count > 0;
      mesh.instanceMatrix.needsUpdate = mesh.instanceColor.needsUpdate = true;
    }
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
    PrairieDogFactory.refresh();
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
    if (!PrairieDogFactory.nearMesh)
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

    if (needsUpdate) PrairieDogFactory.refresh();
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
   * The shell bullets hit, where a prairie dog stands when it is up
   * @param {PrairieDog} prairieDog
   * @returns {THREE.BufferGeometry} A new geometry, in world space
   */
  static hitShell(prairieDog)
  {
    return PrairieDogFactory.hitGeometry.clone().applyMatrix4(PrairieDogFactory.pose(prairieDog, PrairieDogFactory.raisedOffset, new THREE.Matrix4()));
  }

  /**
   * Clean up all resources
   */
  static dispose()
  {
    for (const mesh of [PrairieDogFactory.nearMesh, PrairieDogFactory.farMesh])
    {
      if (!mesh) continue;
      mesh.removeFromParent();
      mesh.geometry.dispose();
      mesh.material.dispose();
      mesh.dispose();
    }
    PrairieDogFactory.nearMesh = PrairieDogFactory.farMesh = null;
    if (PrairieDogFactory.hitGeometry) PrairieDogFactory.hitGeometry.dispose();
    PrairieDogFactory.hitGeometry = null;

    PrairieDogFactory.disposeMounds();

    for (const prairieDog of PrairieDogFactory.prairieDogs)
    {
      if (prairieDog.objectId >= 0) PrairieDogFactory.impactDetector?.removeCollider(prairieDog.objectId);
    }
    PrairieDogFactory.prairieDogs = [];
    PrairieDogFactory.scene = null;
    PrairieDogFactory.config = null;
    PrairieDogFactory.impactDetector = null;
  }
}
