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
import
{
  ChunkFactory
}
from './Chunks.js';

const FUR_RANGE = 450; // m, prairie dogs past this are drawn from the plain model

const WHOLE = [-9, 9]; // Nothing cut off
const MOUND_SEGMENTS = 26; // Points around a mound
const MOUND_RINGS = [0, 0.5, 0.8, 1, 1.15, 1.35, 1.6, 1.9, 2.3, 2.8, 3.4, 4.1, 5]; // In hole radii, the rim is at 1.6

const _up = new THREE.Vector3(),
  _flat = new THREE.Vector3(),
  _turn = new THREE.Quaternion(),
  _still = new THREE.Quaternion(),
  _shift = new THREE.Matrix4();

const smoothstep = (a, b, x) =>
{
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

const between = (lo, hi) => lo + (hi - lo) * Math.random();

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
    this.isDead = false; // True if prairie dog has been killed
    this.parts = []; // Flying or lying about after a hit: all of it, or the pieces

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
   * Knocked out of its hole. A .22 tips it over, a 6.5 throws it up a couple of feet, a .50 sends it
   * flying, and the more energy, the more likely it goes in pieces.
   * @param {Object} strike - From strikeOf()
   * @param {THREE.Vector3} way - The way the bullet was going
   * @returns {number} Pieces it is in
   */
  hit(strike, way)
  {
    this.isDead = true;
    const { top, scale } = PrairieDogFactory;
    const cuts = Math.random() * 6000 > strike.energy - 1200 ? [] :
      strike.energy > 9000 ? [between(0.25, 0.35) * top, between(0.55, 0.68) * top] : [between(0.35, 0.6) * top];
    const edges = [WHOLE[0], ...cuts, WHOLE[1]];
    const size = scale * this.size,
      heave = strike.size ** 1.1;
    for (let i = 0; i + 1 < edges.length; i++)
    {
      const middle = (Math.max(0, edges[i]) + Math.min(top, edges[i + 1])) / 2;
      const apart = cuts.length ? 1.4 * strike.size : 0;
      this.parts.push(
      {
        cut: [edges[i], edges[i + 1]],
        middle,
        position: this.getWorldPosition().add(new THREE.Vector3(0, middle * size, 0)),
        turn: new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.heading),
        velocity: new THREE.Vector3(between(-0.5, 0.5) * strike.size, 4 * heave * between(0.8, 1.15), 0)
          .addScaledVector(way, 2.4 * strike.size * between(0.7, 1.2))
          .add(new THREE.Vector3(between(-1, 1), between(-0.5, 0.8), between(-1, 1)).multiplyScalar(apart)),
        axis: new THREE.Vector3(way.z, 0, -way.x).add(new THREE.Vector3(between(-0.5, 0.5), between(-0.3, 0.3), between(-0.5, 0.5))).normalize(),
        spin: 2 + between(4, 9) * strike.size, // rad/s
        landed: false,
        still: false,
        drip: 0
      });
    }
    this.currentHeight = this.targetHeight = PrairieDogFactory.loweredOffset;
    this.animationState = 'idle';
    this.respawnTimer = 0;
    return this.parts.length;
  }

  /**
   * Let what is left of it fly, bounce, and come to rest on its side
   * @returns {boolean} Whether anything moved
   */
  tumble(dt)
  {
    let moved = false;
    for (const part of this.parts)
    {
      if (part.still) continue;
      moved = true;
      const { position, velocity, turn } = part;
      velocity.y -= 9.81 * dt;
      position.addScaledVector(velocity, dt);
      turn.premultiply(_turn.setFromAxisAngle(part.axis, part.spin * dt)).normalize();
      const floor = PrairieDogFactory.floorAt(this, position.x, position.z) + 0.05 * this.size;
      if (position.y < floor)
      {
        position.y = floor;
        velocity.set(velocity.x * 0.5, Math.abs(velocity.y) * 0.3, velocity.z * 0.5);
        part.spin *= 0.35;
        part.landed = true;
      }
      if (part.landed)
      {
        // Over onto its side
        _up.set(0, 1, 0).applyQuaternion(turn);
        _flat.set(_up.x, 0, _up.z);
        if (_flat.lengthSq() < 1e-4) _flat.set(1, 0, 0);
        turn.premultiply(_turn.setFromUnitVectors(_up, _flat.normalize()).slerp(_still, Math.exp(-9 * dt))).normalize();
        part.still = velocity.length() < 0.35 && position.y < floor + 0.01 && Math.abs(_up.y) < 0.08;
      }
      else if ((part.drip += dt) > 0.05)
      {
        part.drip = 0;
        ChunkFactory.drip(position, velocity, 0.012);
      }
    }
    return moved;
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
   * Height of the model
   * @type {number}
   */
  static top = 1;

  /**
   * (x, z) => height of whatever is there, meters
   * @type {Function}
   */
  static surface = () => 0;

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
    PrairieDogFactory.top = box.max.y;
    PrairieDogFactory.scale = config.targetHeight / box.max.y;
    PrairieDogFactory.holeRadius = box.max.x * PrairieDogFactory.scale + 0.02;

    // Down: the top of the biggest one just under the ground. Up: standing in the mouth of the hole.
    PrairieDogFactory.loweredOffset = -config.targetHeight * 1.12 - 0.02;
    PrairieDogFactory.raisedOffset = config.moundHeight * 0.6;

    const material = PrairieDogFactory.createMaterial(uniforms);
    const place = (name) =>
    {
      const room = 3 * config.count; // One can be in three pieces
      const mesh = new THREE.InstancedMesh(shape(name), material, room);
      mesh.geometry.setAttribute('dogCut', new THREE.InstancedBufferAttribute(new Float32Array(2 * room), 2));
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
        if (vDog.y < vCut.x || vDog.y > vCut.y) discard;
        // Alpha is 1 on fur and 0 on the bare parts
        float fur = smoothstep(0.3, 0.7, vColor.a);
        float strand = texture2D(uNoise, vec2((vDog.x + vDog.z) * 9.0, vDog.y * 1.6)).r;
        diffuseColor.rgb *= mix(1.0, 0.72 + 0.56 * strand, fur);
        // Light gets through the hair around the outline
        float edge = 1.0 - abs(dot(normalize(vNormal), normalize(vViewPosition)));
        diffuseColor.rgb *= 1.0 + 0.55 * fur * edge * edge * edge;
        rough = mix(0.16, 0.95, fur);
        // Red where it came apart
        float cutAt = min(vDog.y - vCut.x, vCut.y - vDog.y);
        float torn = max(1.0 - smoothstep(0.0, 0.035, cutAt), gl_FrontFacing ? 0.0 : 1.0 - smoothstep(0.03, 0.09, cutAt));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.22, 0.012, 0.010), torn);
        rough = mix(rough, 0.35, torn);`,
      extend: (shader) =>
      {
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', `#include <common>
            varying vec3 vDog;
            varying vec2 vCut;
            attribute vec2 dogCut;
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
            // Only while it stands
            float dogLives = smoothstep(0.9990, 0.9999, instanceMatrix[1].y / length(instanceMatrix[1].xyz));
            float dogTurn = dogLives * dogLook(dogSeed) * 0.75 * smoothstep(0.255, 0.335, position.y);
            mat2 dogSpin = mat2(cos(dogTurn), -sin(dogTurn), sin(dogTurn), cos(dogTurn));
            objectNormal.xz = dogSpin * objectNormal.xz;`)
          .replace('#include <begin_vertex>', `#include <begin_vertex>
            vDog = position;
            vCut = dogCut;
            transformed.xz = dogSpin * transformed.xz;
            float dogBreath = sin(uTime * 7.0 + dogSeed * 40.0) * 0.012 * dogLives;
            transformed.xz *= 1.0 + dogBreath * smoothstep(0.06, 0.14, position.y) * (1.0 - smoothstep(0.20, 0.27, position.y));`);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vDog;\nvarying vec2 vCut;')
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

  /** Height of the ground near a prairie dog, with the heap around its hole */
  static floorAt(prairieDog, x, z)
  {
    const out = Math.hypot(x - prairieDog.basePosition.x, z - prairieDog.basePosition.z) / PrairieDogFactory.holeRadius;
    return PrairieDogFactory.surface(x, z) + PrairieDogFactory.config.moundHeight * (1 - smoothstep(1.6, 4, out));
  }

  /** Put every prairie dog that is above ground into the meshes */
  static refresh()
  {
    const near = PrairieDogFactory.nearMesh,
      far = PrairieDogFactory.farMesh,
      matrix = new THREE.Matrix4();
    near.count = far.count = 0;
    const add = (dog, z, cut) =>
    {
      const mesh = PrairieDogFactory.fur && z > -FUR_RANGE ? near : far;
      mesh.setMatrixAt(mesh.count, matrix);
      mesh.geometry.attributes.dogCut.setXY(mesh.count, ...cut);
      mesh.setColorAt(mesh.count++, dog.tint);
    };
    for (const dog of PrairieDogFactory.prairieDogs)
    {
      for (const part of dog.parts)
      {
        const scale = PrairieDogFactory.scale * dog.size * Math.min(1, Math.max(0.01, dog.respawnDelay - dog.respawnTimer));
        matrix.compose(part.position, part.turn, _up.setScalar(scale)).multiply(_shift.makeTranslation(0, -part.middle, 0));
        add(dog, part.position.z, part.cut);
      }
      if (dog.currentHeight <= PrairieDogFactory.loweredOffset) continue;
      PrairieDogFactory.pose(dog, dog.currentHeight, matrix);
      add(dog, dog.basePosition.z, WHOLE);
    }
    for (const mesh of [near, far])
    {
      mesh.visible = mesh.count > 0;
      mesh.instanceMatrix.needsUpdate = mesh.instanceColor.needsUpdate = mesh.geometry.attributes.dogCut.needsUpdate = true;
    }
  }

  /** Move the ones drawn from the plain model over to the furry one, until the next refresh() */
  static showDetail()
  {
    const near = PrairieDogFactory.nearMesh,
      far = PrairieDogFactory.farMesh;
    if (!far || far.count === 0) return;
    const matrix = new THREE.Matrix4(),
      tint = new THREE.Color();
    for (let i = 0; i < far.count; i++)
    {
      far.getMatrixAt(i, matrix);
      near.setMatrixAt(near.count, matrix);
      far.getColorAt(i, tint);
      near.setColorAt(near.count, tint);
      const cut = far.geometry.attributes.dogCut;
      near.geometry.attributes.dogCut.setXY(near.count++, cut.getX(i), cut.getY(i));
    }
    far.count = 0;
    far.visible = false;
    near.visible = true;
    near.instanceMatrix.needsUpdate = near.instanceColor.needsUpdate = near.geometry.attributes.dogCut.needsUpdate = true;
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

    const animationSpeed = PrairieDogFactory.config.animationSpeed;
    let needsUpdate = false;

    for (const prairieDog of PrairieDogFactory.prairieDogs)
    {
      // Handle respawn timer for dead prairie dogs (only when fully lowered)
      if (prairieDog.isDead && prairieDog.animationState === 'idle')
      {
        prairieDog.respawnTimer += dt;
        if (prairieDog.tumble(dt) || (prairieDog.parts.length && prairieDog.respawnTimer > prairieDog.respawnDelay - 1)) needsUpdate = true;
        if (prairieDog.respawnTimer >= prairieDog.respawnDelay)
        {
          // Respawn: reset state and raise
          prairieDog.isDead = false;
          prairieDog.parts = [];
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
        const direction = Math.sign(prairieDog.targetHeight - prairieDog.currentHeight);
        const moveDistance = animationSpeed * dt * direction;
        const newHeight = prairieDog.currentHeight + moveDistance;

        // Check if we've reached target
        if (direction > 0 && newHeight >= prairieDog.targetHeight)
        {
          prairieDog.currentHeight = prairieDog.targetHeight;

          prairieDog.animationState = 'idle';
          prairieDog.stateTimer = 0;
          // Just finished raising - set short timer (30% of time raised)
          prairieDog.nextStateChange = 5 + Math.random() * 30; // 5-35 seconds
        }
        else if (direction < 0 && newHeight <= prairieDog.targetHeight)
        {
          prairieDog.currentHeight = prairieDog.targetHeight;
          prairieDog.animationState = 'idle';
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
   * @param {number} index - Index of prairie dog
   * @param {Object} strike - From strikeOf()
   * @param {THREE.Vector3} way - The way the bullet was going
   */
  static hit(index, strike, way)
  {
    PrairieDogFactory.prairieDogs[index]?.hit(strike, way);
    PrairieDogFactory.refresh();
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
