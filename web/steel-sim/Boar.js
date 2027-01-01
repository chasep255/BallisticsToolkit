import * as THREE from 'three';
import * as SkeletonUtils from 'three/addons/utils/SkeletonUtils.js';
import
{
  WindFlagFactory
}
from './WindFlag.js';
import
{
  WindSockFactory
}
from './WindSock.js';
import
{
  keepOut,
  rackBoxes
}
from './Obstacles.js';
import
{
  Config
}
from './config.js';
import
{
  weather
}
from './Environment.js';
import
{
  ChunkFactory,
  cutPart,
  ownersOf
}
from './Chunks.js';
import
{
  DustCloudFactory
}
from './DustCloud.js';

const LOG_PREFIX = '[Boar]';
const FUR_RANGE = 450; // m, hogs past this are drawn without their bristles
const DETAIL_VIEW = 90; // m from the free camera of the shot analysis
const HALF_WIDTH = 0.14; // m, how high the middle of one lying on its side is off the ground
const BACK_HEIGHT = 0.8; // m
const GRAVITY = 9.81;
// Coats, as shares of the color in the model. Most are dark, a few are reddish.
const COATS = [
  [0.72, 0.74, 0.80],
  [1, 1, 1],
  [1.25, 1.12, 1],
  [1.9, 1.32, 0.95]
];

const HIDE = new THREE.Color(0.03, 0.022, 0.018);

// What it comes apart into, and the bone each part hangs on
const LEGS = ['frontL', 'frontR', 'backL', 'backR'];
const PARTS = {
  head: 'head',
  chest: 'body',
  rump: 'body',
  ...Object.fromEntries(LEGS.map(leg => [leg, `${leg}Upper`]))
};

const _matrix = new THREE.Matrix4(),
  _position = new THREE.Vector3(),
  _quaternion = new THREE.Quaternion(),
  _scale = new THREE.Vector3();

/**
 * Boar - Individual wild boar instance with walking animation
 * Follows a path defined by waypoints
 */
export class Boar
{
  /**
   * Create a new boar instance
   * @param {THREE.Scene} scene - Three.js scene
   * @param {Object} model - Cached model from ModelManager {scene, animations}
   * @param {Array<{x: number, y?: number, z: number}>} path - Array of waypoint positions in meters
   * @param {Object} config - Configuration from Config.BOAR_CONFIG
   * @param {Object} impactDetector - Impact detector for collision registration
   * @param {number} objectId - Unique object ID for collision detection
   */
  constructor(scene, model, path, config, impactDetector, objectId)
  {
    if (!path || path.length < 2)
    {
      throw new Error(`${LOG_PREFIX} Path must have at least 2 waypoints`);
    }

    this.scene = scene;
    this.path = path;
    this.config = config;
    this.impactDetector = impactDetector;
    this.objectId = objectId;

    // Random speed multiplier between 0.5x and 2.0x
    this.speedMultiplier = 0.5 + Math.random() * 1.5; // 0.5 to 2.0
    const baseSpeed = config.walkingSpeed || 0.8; // m/s
    this.speed = baseSpeed * this.speedMultiplier;

    this.waypointReachThreshold = config.waypointReachThreshold || 0.5; // meters
    this.loopPath = config.loopPath !== undefined ? config.loopPath : true;
    this.turnSpeed = config.turnSpeed || Math.PI; // radians per second (default: 180°/s)

    // Store timeout reference for cleanup
    this.respawnTimeout = null;

    // Clone the model scene for this boar instance (SkeletonUtils required for skinned meshes)
    this.boarGroup = SkeletonUtils.clone(model.scene);

    this.size = 0.84 + 0.28 * Math.random(); // Grown sows to big boars
    this.boarGroup.scale.setScalar(this.size);

    this.material = BoarFactory.createMaterial();
    const coat = COATS[Math.floor(Math.random() * COATS.length)],
      pale = 0.85 + 0.3 * Math.random();
    this.material.color.setRGB(coat[0] * pale, coat[1] * pale, coat[2] * pale);
    // The shells for bullets are only needed as shapes, not in the scene
    for (const shell of BoarFactory.shells) this.boarGroup.getObjectByName(shell.node).removeFromParent();
    for (const name of ['near', 'far'])
    {
      const mesh = this[name] = this.boarGroup.getObjectByName(name);
      mesh.material = this.material;
      mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.4, 0.2), 1.1); // Room for any step, so it is never measured
    }

    // Set initial position from first waypoint
    const firstWaypoint = path[0];
    this.boarGroup.rotation.order = 'YXZ'; // Heading, then slope, then the death roll
    this.boarGroup.position.set(firstWaypoint.x, BoarFactory.groundAt(firstWaypoint.x, firstWaypoint.z), firstWaypoint.z);

    // Add to scene
    this.scene.add(this.boarGroup);

    // One shell for each bone, so bullets meet the hog in the shape it has at that moment
    this.colliders = [];
    if (this.impactDetector)
    {
      const debugMode = new URLSearchParams(window.location.search).get('debug') === '1';
      const skeleton = this.near.skeleton;
      for (const shell of BoarFactory.shells)
      {
        const k = skeleton.bones.findIndex(bone => bone.name === shell.bone);
        const geometry = shell.geometry.clone().scale(this.size, this.size, this.size);
        const collider = {
          bone: skeleton.bones[k],
          inverse: skeleton.boneInverses[k],
          handle: this.impactDetector.addMeshFromGeometry(geometry,
          {
            type: 'boar',
            boarObjectId: this.objectId,
            bone: shell.bone
          })
        };
        if (debugMode)
        {
          collider.outline = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial(
          {
            wireframe: true,
            color: 0x00ff00,
            depthTest: false
          }));
          collider.outline.renderOrder = 999;
          this.scene.add(collider.outline);
        }
        else geometry.dispose();
        this.colliders.push(collider);
      }
    }

    this.bones = Object.fromEntries(this.near.skeleton.bones.map(bone => [bone.name, bone]));
    this.recover();

    // Set up animation mixer if model has animations
    this.mixer = null;
    this.action = null;
    if (model.animations && model.animations.length > 0)
    {
      this.mixer = new THREE.AnimationMixer(this.boarGroup);

      this.actions = {};
      for (const name of ['walk', 'run', 'down']) this.actions[name] = this.mixer.clipAction(THREE.AnimationClip.findByName(model.animations, name));
      this.startWalking();
    }

    // Path following state
    this.currentWaypointIndex = 0;
    this.targetWaypoint = path[1] || path[0];
    this.position = new THREE.Vector3(firstWaypoint.x, 0, firstWaypoint.z);

    // Helper vectors for calculations
    this.direction = new THREE.Vector3();
    this.facingAngle = 0; // Current facing direction (radians)

    // State tracking
    this.state = 'alive'; // 'alive', 'dead', 'respawning'

    // Death state
    this.isDead = false;
    this.deathProgress = 0; // 0 to 1, controls roll animation
    this.deathDuration = 0.5; // seconds to complete death roll, set by die()
    this.deathRotationStart = 0; // Y rotation when death started
    this.deathRollDirection = 1; // Will be set randomly when die() is called
    this.fadeOutProgress = 0; // 0 to 1, controls fade-out after death
    this.fadeOutDuration = 2.0; // seconds to fade out completely (reduced from 10s)

    // Respawn state
    this.fadeInProgress = 0; // 0 to 1, controls fade-in after respawn
    this.fadeInDuration = 1.0; // seconds to fade in completely

    // Random walk flag
    this.randomWalk = config.randomWalk !== undefined ? config.randomWalk : true;
  }

  /** Unhurt, as a new one is */
  recover()
  {
    this.health = 0.8 + 0.35 * Math.random();
    this.bolting = 0; // Seconds left of running from a hit
    this.collapseIn = null; // Seconds until a bad wound brings it down
    this.slide = new THREE.Vector3(); // m/s, carried along by the bullet
    this.lift = 0; // m/s, thrown up by it
    this.turns = 0; // Times it goes over in the air
    this.boarGroup.visible = true;
    this.bleeding = []; // Stumps
    for (const name in PARTS) this.bones[PARTS[name]].scale.setScalar(1);
  }

  /**
   * A bullet strikes. A good hit drops it, a poor one sends it running, and it may not get far.
   * @param {string} bone - Which part it hit
   * @param {THREE.Vector3} point - Where, in the world
   * @param {THREE.Vector3} velocity - Of the bullet, m/s
   * @param {Object} strike - From strikeOf()
   * @returns {number} Energy the bullet leaves in it, J
   */
  hit(bone, point, velocity, strike)
  {
    if (this.isDead) return 0;
    const direction = velocity.clone().normalize();
    const energy = strike.energy;
    if (bone === 'head') this.health -= energy > this.config.headEnergy ? 9 : 0.5;
    else
    {
      // Heart and lungs are in the front half, behind the shoulders. Farther back is slower, and a leg slower still.
      const body = bone === 'body',
        shoulder = /^front.Upper$/.test(bone),
        ham = /^back.Upper$/.test(bone);
      const vital = shoulder || (body && this.boarGroup.worldToLocal(point.clone()).z > 0);
      this.health -= (energy / this.config.bodyEnergy) ** 0.8 * (vital ? 1 : body ? 0.6 : ham ? 0.45 : 0.25);
    }
    // As with the zombies: now and then a rifle blows it apart, and a big one nearly always does
    const limb = bone === 'head' || bone.startsWith('ear') ? 'head' : LEGS.find(leg => bone.startsWith(leg));
    const chance = energy < 800 ? 0 : THREE.MathUtils.clamp(0.12 + (energy - 2000) / 11000, 0.05, 0.95);
    const apart = Math.random() < chance * (limb === 'head' ? 0.6 : limb ? 0.3 : 1);
    if (!apart)
    {
      if (limb && energy > this.config.partEnergy) this.tear(limb, point, direction, strike);
      else if (!limb && energy > 1200 && Math.random() < Math.min(0.8, 0.15 + energy / 9000))
      {
        // A leg goes with it, from the end that was hit
        const front = this.boarGroup.worldToLocal(point.clone()).z > 0;
        this.tear((front ? 'front' : 'back') + (Math.random() < 0.5 ? 'L' : 'R'), point, direction, strike);
      }
    }
    if (apart) this.health = 0;
    if (this.health <= 0)
    {
      this.die(direction, strike);
      if (apart) this.blowApart(point, direction, strike);
    }
    else
    {
      this.bolt();
      if (this.health < 0.5) this.collapseIn ??= 2 + 5 * Math.random();
      this.setPace();
    }
    return 900 + 0.4 * energy;
  }

  /** A leg or the head comes off, and the stump bleeds for a while. It does not live through that. */
  tear(limb, point, direction, strike)
  {
    this.throwPart(limb, point, direction, strike);
    this.bones[PARTS[limb]].scale.setScalar(1e-4);
    this.bleeding.push(
    {
      bone: this.bones[PARTS[limb]],
      left: limb === 'head' ? 3 : 2.2,
      wait: 0
    });
    this.health = 0;
  }

  /** Blood pumps out of the stumps */
  bleed(dt)
  {
    if (!this.bleeding.length) return;
    const middle = this.boarGroup.localToWorld(_scale.set(0, 0.5, 0));
    for (const stump of this.bleeding)
    {
      stump.left -= dt;
      stump.wait -= dt;
      if (stump.wait > 0) continue;
      stump.wait = 0.03;
      const beat = 0.35 + 0.65 * Math.max(0, Math.sin(stump.left * 14));
      _position.setFromMatrixPosition(stump.bone.matrixWorld);
      const out = _position.clone().sub(middle).normalize().multiplyScalar(6 * beat * Math.min(1, stump.left));
      for (let i = 0; i < 2; i++)
      {
        const drop = out.clone();
        for (const axis of ['x', 'y', 'z']) drop[axis] += 1.6 * (Math.random() - 0.5);
        ChunkFactory.drip(_position, drop, 0.03);
      }
    }
    this.bleeding = this.bleeding.filter(stump => stump.left > 0);
  }

  /** One part of it flies off from where it is now */
  throwPart(name, point, direction, strike)
  {
    const bone = PARTS[name];
    this.boarGroup.updateMatrixWorld(true);
    const skeleton = this.near.skeleton,
      k = skeleton.bones.indexOf(this.bones[bone]);
    _matrix.multiplyMatrices(this.bones[bone].matrixWorld, skeleton.boneInverses[k]);
    const part = BoarFactory.parts[name];
    const out = part.center.clone().applyMatrix4(_matrix).sub(point).normalize();
    const force = 0.4 + 0.6 * strike.size;
    const velocity = direction.clone().multiplyScalar((0.8 + 2 * Math.random()) * force).addScaledVector(out, (1.2 + 2.6 * Math.random()) * force);
    velocity.y += (1 + 2.6 * Math.random()) * force;
    const material = BoarFactory.createMaterial();
    material.color.copy(this.material.color);
    ChunkFactory.throwPart(part, _matrix, material, velocity);
  }

  /** All of it at once */
  blowApart(point, direction, strike)
  {
    for (const name in PARTS) this.throwPart(name, point, direction, strike);
    for (const [at, size] of [[point, 2.2], [new THREE.Vector3(0, 0.5, 0.3), 1.7], [new THREE.Vector3(0, 0.5, -0.3), 1.7]])
    {
      DustCloudFactory.create(
      {
        position: at === point ? point : this.boarGroup.localToWorld(at),
        color: Config.HIT_MIST_CONFIG.color,
        kind: 'gore',
        size: Math.min(3.2, size * strike.size),
        amount: strike.size,
        normal: direction
      });
    }
    ChunkFactory.burst(this.boarGroup.localToWorld(new THREE.Vector3(0, 0.5, 0)), direction,
    {
      count: Math.round(14 + 8 * strike.size),
      size: 0.06,
      speed: 3 + 2.5 * strike.size,
      coat: HIDE
    });
    this.lift = this.turns = 0;
    this.boarGroup.visible = false;
  }

  /** Hurt and angry: off at a run on a new line, well away from the one it was on */
  bolt()
  {
    this.bolting = 8 + 6 * Math.random();
    const side = Math.random() < 0.5 ? -1 : 1;
    const path = BoarFactory.generateRandomPath(
    {
      startPos:
      {
        x: this.position.x,
        z: this.position.z
      },
      minLength: 25,
      maxLength: 60,
      // generateRandomPath counts angles from +x toward +z
      toward: Math.PI / 2 - this.facingAngle + side * (0.9 + 0.9 * Math.random()),
      spread: 0.6
    });
    if (!path) return;
    this.path = path;
    this.currentWaypointIndex = 1;
    this.targetWaypoint = path[1];
  }

  /** How fast it goes now, m/s */
  pace()
  {
    return this.bolting > 0 ? this.config.runningSpeed * this.size * 0.9 : this.speed;
  }

  /** Walk or run, with the legs in step with the ground. Each clip is made for a hog of size 1 at its own speed. */
  setPace()
  {
    if (!this.mixer) return;
    const running = this.bolting > 0;
    const made = running ? this.config.runningSpeed : this.config.walkingSpeed;
    this.play(running ? 'run' : 'walk', 0.25).setEffectiveTimeScale(this.pace() / (made * this.size));
  }

  /** Go over to another clip */
  play(name, seconds)
  {
    const next = this.actions[name];
    if (next !== this.action)
    {
      next.reset().play();
      next.crossFadeFrom(this.action, seconds, false);
      this.action = next;
    }
    return next;
  }

  /** Start over at a walk */
  startWalking()
  {
    this.mixer.stopAllAction();
    this.action = this.actions.walk;
    this.action.reset();
    this.action.time = Math.random() * this.action.getClip().duration; // Out of step with the others
    this.setPace();
    this.action.play();
  }

  /** Move the shells for bullets to where the bones are now */
  updateColliderTransform()
  {
    if (this.colliders.length === 0) return;
    this.boarGroup.updateMatrixWorld(true);
    for (const collider of this.colliders)
    {
      _matrix.multiplyMatrices(collider.bone.matrixWorld, collider.inverse).decompose(_position, _quaternion, _scale);
      this.impactDetector.moveCollider(collider.handle, _position.x, _position.y, _position.z, _quaternion.x, _quaternion.y, _quaternion.z, _quaternion.w);
      if (collider.outline)
      {
        collider.outline.position.copy(_position);
        collider.outline.quaternion.copy(_quaternion);
      }
    }
  }

  /** @param {boolean} on - Let bullets hit this one */
  setHittable(on)
  {
    for (const collider of this.colliders) this.impactDetector.setColliderEnabled(collider.handle, on);
  }

  /**
   * Kill the boar - stop walking and play death animation
   * @param {THREE.Vector3} [direction] - Way the bullet was going, if one dropped it on the spot
   * @param {Object} [strike] - From strikeOf()
   */
  die(direction = null, strike = null)
  {
    if (this.isDead) return;
    this.setHittable(false); // Later shots go over it

    this.isDead = true;
    this.state = 'dead';
    this.deathProgress = 0;
    this.deathRotationStart = this.boarGroup.rotation.y;
    this.deathRollDirection = Math.random() > 0.5 ? 1 : -1; // Random left or right roll
    this.deathDuration = 0.7;
    if (strike)
    {
      // A heavy bullet drops it faster and takes it along a little
      this.deathDuration = Math.min(0.75, Math.max(0.4, 0.6 / strike.size));
      this.slide.set(direction.x, 0, direction.z).multiplyScalar(strike.momentum / 40); // Some 80 kg, and a little for show
      if (strike.size > 1.15)
      {
        // And a lot for show: the big ones throw it, and the biggest send it over and over
        this.lift = 4.6 * (strike.size - 1) * (0.85 + 0.3 * Math.random());
        this.slide.multiplyScalar(2.2);
        this.deathDuration = Math.max(this.deathDuration, 2 * this.lift / GRAVITY);
        this.turns = this.lift > 6 ? 2 : this.lift > 3 ? 1 : 0;
      }
    }

    // Legs go loose
    if (this.mixer) this.play('down', this.deathDuration * 0.8);
  }

  /**
   * Respawn the boar at a new random location
   */
  respawn()
  {
    // Clear any pending respawn timeout
    if (this.respawnTimeout !== null)
    {
      clearTimeout(this.respawnTimeout);
      this.respawnTimeout = null;
    }

    // Generate new random path starting from random location
    const newPath = BoarFactory.generateRandomPath(
    {
      maxLength: 100,
      maxRetries: 100
    });
    if (!newPath)
    {
      console.warn(`${LOG_PREFIX} Failed to generate respawn path, retrying...`);
      // Retry after a short delay
      this.respawnTimeout = setTimeout(() =>
      {
        this.respawnTimeout = null;
        this.respawn();
      }, 100);
      return;
    }

    // Generate new random speed multiplier for this respawn
    this.speedMultiplier = 0.5 + Math.random() * 1.5; // 0.5 to 2.0
    const baseSpeed = this.config.walkingSpeed || 0.8; // m/s
    this.speed = baseSpeed * this.speedMultiplier;

    // Reset state
    this.state = 'respawning';
    this.isDead = false;
    this.deathProgress = 0;
    this.fadeOutProgress = 0;
    this.fadeInProgress = 0;

    // Set new path
    this.path = newPath;
    this.currentWaypointIndex = 0;

    // Set position to start of new path
    const startPos = newPath[0];
    this.position.set(startPos.x, 0, startPos.z);
    this.targetWaypoint = newPath[1] || newPath[0];

    // Reset rotation
    this.facingAngle = 0;
    this.boarGroup.rotation.z = 0;
    this.boarGroup.rotation.y = 0;

    // Update visual position
    this.boarGroup.position.set(startPos.x, BoarFactory.groundAt(startPos.x, startPos.z), startPos.z);

    // Reset opacity to 0 (will fade in)
    this.material.opacity = 0;

    this.recover();
    this.setHittable(true);
    if (this.action) this.startWalking();

    // Update collider transform
    this.updateColliderTransform();
  }

  /**
   * Update boar animation and position
   * @param {number} dt - Delta time in seconds
   */
  update(dt)
  {
    // Update animation mixer
    if (this.mixer)
    {
      this.mixer.update(dt);
    }

    // Handle respawn fade-in animation
    if (this.state === 'respawning')
    {
      if (this.fadeInProgress < 1)
      {
        this.fadeInProgress += dt / this.fadeInDuration;
        if (this.fadeInProgress > 1) this.fadeInProgress = 1;

        this.material.opacity = this.fadeInProgress;

        // Update collider transform during fade-in so boar can be hit while respawning
        this.updateColliderTransform();

        // Transition to alive state when fully faded in
        if (this.fadeInProgress >= 1)
        {
          this.state = 'alive';
        }
      }
    }

    // Handle death animation
    if (this.isDead)
    {
      this.bleed(dt);
      // Death roll animation
      if (this.deathProgress < 1)
      {
        this.deathProgress += dt / this.deathDuration;
        if (this.deathProgress > 1) this.deathProgress = 1;

        // Topples slowly at first, then faster. In the air it turns evenly.
        const flying = this.lift > 0;
        const t = flying ? this.deathProgress : Math.pow(this.deathProgress, 1.8);
        const roll = t * (Math.PI / 2 + 2 * Math.PI * this.turns);

        // Roll onto side (rotate around Z axis by 90 degrees, random direction)
        this.boarGroup.rotation.z = roll * this.deathRollDirection;

        const at = this.boarGroup.position;
        at.addScaledVector(this.slide, dt * (flying ? 1 : 1 - t));
        keepOut(at, BoarFactory.boxes);

        // The roll is about the feet, so lift it until no part of it is in the ground
        const room = HALF_WIDTH * Math.abs(Math.sin(roll)) + BACK_HEIGHT * Math.max(0, -Math.cos(roll));
        const air = this.deathProgress * this.deathDuration;
        at.y = BoarFactory.groundAt(at.x, at.z) + room * this.size + Math.max(0, this.lift * air - GRAVITY / 2 * air * air);
        if (flying && this.deathProgress < 1 && Math.random() < 20 * dt) ChunkFactory.drip(at, _position.copy(this.slide), 0.03);
        if (this.lift > 2.5 && this.deathProgress >= 1)
        {
          DustCloudFactory.create(
          {
            position: at.clone(),
            color: Config.GROUND_DUST_CONFIG.color,
            kind: 'dirt',
            size: Math.min(1.6, this.lift / 4)
          });
        }

        // Update collider during death animation
        this.updateColliderTransform();
      }
      // Fade-out animation (starts after death roll completes)
      else if (this.fadeOutProgress < 1)
      {
        this.fadeOutProgress += dt / this.fadeOutDuration;
        if (this.fadeOutProgress > 1) this.fadeOutProgress = 1;

        this.material.opacity = 1 - this.fadeOutProgress;

        // Respawn when fully faded out
        if (this.fadeOutProgress >= 1)
        {
          this.respawn();
        }
      }
      return; // Don't process movement when dead
    }

    if (this.bolting > 0)
    {
      this.bolting -= dt;
      if (this.bolting <= 0)
      {
        this.setPace();
      }
    }
    if (this.collapseIn !== null && (this.collapseIn -= dt) <= 0)
    {
      this.die();
      return;
    }

    // Skip movement for debug boars (they're static)
    if (this.isDebugBoar)
    {
      // Still update collider transform in case it was rotated
      this.updateColliderTransform();
      return;
    }

    // Calculate direction to target waypoint
    this.direction.set(
      this.targetWaypoint.x - this.position.x,
      0,
      this.targetWaypoint.z - this.position.z
    );

    const distanceToWaypoint = this.direction.length();

    // Check if we've reached the current waypoint
    if (distanceToWaypoint <= this.waypointReachThreshold)
    {
      this.currentWaypointIndex++;

      if (this.currentWaypointIndex >= this.path.length)
      {
        // If random walk is enabled, generate new path from current position
        if (this.randomWalk)
        {
          const newPath = BoarFactory.generateRandomPath(
          {
            startPos:
            {
              x: this.position.x,
              z: this.position.z
            },
            maxLength: 100,
            maxRetries: 100
          });

          if (newPath)
          {
            // Use the new path, but skip the first waypoint since we're already there
            this.path = newPath;
            this.currentWaypointIndex = 1;
            this.targetWaypoint = newPath[1] || newPath[0];
          }
          else
          {
            // If path generation failed, just loop the current path
            this.currentWaypointIndex = 0;
            this.targetWaypoint = this.path[0];
          }
        }
        else if (this.loopPath)
        {
          this.currentWaypointIndex = 0;
          this.targetWaypoint = this.path[0];
        }
        else
        {
          return;
        }
      }
      else
      {
        this.targetWaypoint = this.path[this.currentWaypointIndex];
      }

      this.direction.set(
        this.targetWaypoint.x - this.position.x,
        0,
        this.targetWaypoint.z - this.position.z
      );
    }

    // Normalize direction and move towards waypoint
    if (this.direction.length() > 0)
    {
      this.direction.normalize();

      // Calculate target angle
      const targetAngle = Math.atan2(this.direction.x, this.direction.z);

      // Gradually turn towards target angle
      let angleDiff = targetAngle - this.facingAngle;

      // Normalize angle difference to [-PI, PI]
      while (angleDiff > Math.PI) angleDiff -= Math.PI * 2;
      while (angleDiff < -Math.PI) angleDiff += Math.PI * 2;

      // Limit turn rate
      const maxTurn = this.turnSpeed * (this.bolting > 0 ? 2 : 1) * dt;
      if (Math.abs(angleDiff) <= maxTurn)
      {
        this.facingAngle = targetAngle;
      }
      else
      {
        this.facingAngle += Math.sign(angleDiff) * maxTurn;
      }

      // Normalize facing angle to [-PI, PI]
      while (this.facingAngle > Math.PI) this.facingAngle -= Math.PI * 2;
      while (this.facingAngle < -Math.PI) this.facingAngle += Math.PI * 2;

      // Move in facing direction (not target direction)
      const moveDir = new THREE.Vector3(
        Math.sin(this.facingAngle),
        0,
        Math.cos(this.facingAngle)
      );
      const moveDistance = this.pace() * dt;
      this.position.addScaledVector(moveDir, moveDistance);
      keepOut(this.position, BoarFactory.boxes); // At a run it cannot always turn in time

      // Update boar group position and rotation
      this.boarGroup.position.set(this.position.x, BoarFactory.groundAt(this.position.x, this.position.z), this.position.z);
      this.boarGroup.rotation.y = this.facingAngle;
      // Nose up or down with the slope (the model faces +Z)
      const fx = Math.sin(this.facingAngle) * 0.5,
        fz = Math.cos(this.facingAngle) * 0.5;
      this.boarGroup.rotation.x = -Math.atan(BoarFactory.groundAt(this.position.x + fx, this.position.z + fz) - BoarFactory.groundAt(this.position.x - fx, this.position.z - fz));
    }

    // Update collider transform to match new position/rotation
    this.updateColliderTransform();
  }

  /**
   * Get current world position
   * @returns {THREE.Vector3} Current position
   */
  getPosition()
  {
    return this.position.clone();
  }

  /**
   * Dispose of boar resources
   */
  dispose()
  {
    // Clear any pending respawn timeout to prevent memory leak
    if (this.respawnTimeout !== null)
    {
      clearTimeout(this.respawnTimeout);
      this.respawnTimeout = null;
    }

    for (const collider of this.colliders)
    {
      this.impactDetector.removeCollider(collider.handle);
      if (!collider.outline) continue;
      collider.outline.removeFromParent();
      collider.outline.geometry.dispose();
      collider.outline.material.dispose();
    }
    this.colliders = [];

    if (this.mixer)
    {
      this.mixer.stopAllAction();
      this.mixer.uncacheRoot(this.boarGroup);
    }

    // The shapes are shared with the other hogs and belong to the model
    this.boarGroup.removeFromParent();
    this.near.skeleton.dispose();
    this.far.skeleton.dispose();
    this.material.dispose();
  }
}

/**
 * Factory class for managing wild boar instances
 */
export class BoarFactory
{
  /** Ground height in meters at x, z. Set by the simulator. */
  static groundAt = () => 0;

  /** @type {Boar[]} */
  static boars = [];

  /** Racks and berms to keep off, see rackBoxes() */
  static boxes = [];

  /** @type {THREE.Scene|null} */
  static scene = null;

  /** @type {Object|null} */
  static model = null;

  /** @type {Object|null} */
  static config = null;

  /** @type {Object|null} */
  static impactDetector = null;

  /** @type {Object|null} Landscape uniforms, for the sun and clouds */
  static uniforms = null;

  /**
   * Parts that fly off, cut from the model: name -> {geometry, center, low}
   * @type {Object}
   */
  static parts = {};
  static spare = null;

  /** @type {Array<{node: string, bone: string, geometry: THREE.BufferGeometry}>} What bullets hit, one piece per bone */
  static shells = [];

  /** Draw bristles on the closer ones. Off at low quality. */
  static fur = true;

  /** @type {number} */
  static nextObjectId = 1000; // Start at 1000 to avoid collisions with other object types

  /**
   * Initialize factory with pre-loaded model
   * @param {THREE.Scene} scene - Three.js scene
   * @param {Object} config - Configuration from Config.BOAR_CONFIG
   * @param {Object} preloadedModel - Pre-loaded model from ModelManager {scene, animations}, made by tools/make_hog.py
   * @param {Object} impactDetector - Impact detector for collision registration
   * @param {Object} uniforms - Landscape uniforms, for the sun and clouds
   */
  static init(scene, config, preloadedModel, impactDetector, uniforms)
  {
    if (BoarFactory.model)
    {
      return;
    }

    BoarFactory.scene = scene;
    BoarFactory.boxes = rackBoxes(0.7);
    BoarFactory.config = config;
    BoarFactory.model = preloadedModel;
    BoarFactory.impactDetector = impactDetector;
    BoarFactory.uniforms = uniforms;
    BoarFactory.shells = preloadedModel.scene.children.filter(node => node.name.startsWith('hit_')).map(node => (
    {
      node: node.name,
      bone: node.name.slice(4),
      geometry: node.geometry
    }));

    const skin = preloadedModel.scene.getObjectByName('near'),
      owners = ownersOf(skin),
      names = skin.skeleton.bones.map(bone => bone.name),
      z = skin.geometry.attributes.position;
    const partOf = (i) =>
    {
      const name = names[owners[i]];
      if (/^(head|ear)/.test(name)) return 'head';
      return LEGS.find(leg => name.startsWith(leg)) ?? (name === 'body' && z.getZ(i) >= 0.02 ? 'chest' : 'rump');
    };
    BoarFactory.parts = Object.fromEntries(Object.keys(PARTS).map(part => [part, cutPart(skin.geometry, partOf, part)]));
    // Never seen, but it has the shader for loose parts made along with the others
    BoarFactory.spare = new THREE.Mesh(BoarFactory.parts.head.geometry, BoarFactory.createMaterial());
    BoarFactory.spare.visible = false;
    scene.add(BoarFactory.spare);

    console.log(`${LOG_PREFIX} Factory initialized`);
  }

  /** Coarse dull bristles, with glossy eyes and a damp nose. Each hog has its own, for its color and fading. */
  static createMaterial()
  {
    return weather(new THREE.MeshStandardMaterial(
    {
      vertexColors: true,
      side: THREE.DoubleSide, // Bristles are seen from both sides
      metalness: 0
    }), BoarFactory.uniforms,
    {
      key: 'hog',
      surface: `
        // Fades by leaving out pixels, so it never shows its insides
        if (opacity < 1.0 && fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) >= opacity) discard;
        // Alpha is 1 on hair and 0 on the bare parts, which keep their own color
        float hair = smoothstep(0.3, 0.7, vColor.a);
        diffuseColor.rgb = mix(vColor.rgb, diffuseColor.rgb, hair);
        float strand = texture2D(uNoise, vec2((vHog.x + vHog.y) * 5.0, vHog.z * 0.9)).r;
        diffuseColor.rgb *= mix(1.0, 0.60 + 0.80 * strand, hair);
        // Light gets through the hair around the outline
        float edge = 1.0 - abs(dot(normalize(vNormal), normalize(vViewPosition)));
        diffuseColor.rgb *= 1.0 + 0.5 * hair * edge * edge * edge;
        rough = mix(0.34, 0.78, hair);`,
      extend: (shader) =>
      {
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vHog;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nvHog = position;');
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying vec3 vHog;')
          // Hair takes the light of the body under it, whichever way a lock is turned
          .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(vNormal);');
      }
    });
  }

  /** @param {boolean} on - Draw bristles on the closer ones */
  static setFur(on)
  {
    BoarFactory.fur = on;
  }

  /**
   * Create a new boar instance with a path
   * @param {Array<{x: number, y?: number, z: number}>|null} path - Optional array of waypoint positions in meters. If null, generates random path.
   * @returns {Boar} Created boar instance
   */
  static create(path = null)
  {
    if (!BoarFactory.model)
    {
      throw new Error(`${LOG_PREFIX} Factory not initialized. Call init() first.`);
    }

    // Generate random path if none provided
    if (!path)
    {
      path = BoarFactory.generateRandomPath(
      {
        maxLength: 100,
        maxRetries: 200
      });
      if (!path)
      {
        console.warn(`${LOG_PREFIX} Failed to generate initial random path, skipping boar creation`);
        return null;
      }
    }

    const objectId = BoarFactory.nextObjectId++;
    const boar = new Boar(
      BoarFactory.scene,
      BoarFactory.model,
      path,
      BoarFactory.config,
      BoarFactory.impactDetector,
      objectId
    );
    BoarFactory.boars.push(boar);

    // Start with fade-in animation
    boar.state = 'respawning';
    boar.fadeInProgress = 0;
    boar.material.opacity = 0;

    return boar;
  }

  /** For a camera that leaves the bench: the full shape on the ones near it, however far downrange */
  static showDetail(eye)
  {
    for (const boar of BoarFactory.boars)
    {
      boar.near.visible = boar.boarGroup.position.distanceTo(eye) < DETAIL_VIEW;
      boar.far.visible = !boar.near.visible;
    }
  }

  /**
   * Update all boars
   * @param {number} dt - Delta time in seconds
   */
  static updateAll(dt)
  {
    // Update all boars
    for (const boar of BoarFactory.boars)
    {
      boar.update(dt);
      boar.near.visible = BoarFactory.fur && boar.boarGroup.position.z > -FUR_RANGE;
      boar.far.visible = !boar.near.visible;
    }
  }

  /**
   * Get all boars
   * @returns {Boar[]} Array of all boar instances
   */
  static getAll()
  {
    return BoarFactory.boars;
  }

  /**
   * Get boar by objectId
   * @param {number} objectId - Boar object ID
   * @returns {Boar|null} Boar instance or null if not found
   */
  static getByObjectId(objectId)
  {
    return BoarFactory.boars.find(boar => boar.objectId === objectId) || null;
  }

  /**
   * Generate a random path that avoids obstacles (flag poles, target racks and berms)
   * @param {Object} options - Configuration options
   * @param {{x: number, z: number}} options.startPos - Optional starting position. If not provided, generates random within bounds
   * @param {number} options.maxLength - Maximum ray length in meters (default: 100)
   * @param {number} options.maxRetries - Maximum retry attempts (default: 100)
   * @returns {Array<{x: number, z: number}>|null} Path with start and end waypoints, or null if no valid path found
   */
  static generateRandomPath(options = {})
  {
    const
    {
      startPos = null,
        minLength = 10,
        maxLength = 100,
        maxRetries = 100,
        toward = null, // Angle to head at, if it matters
        spread = Math.PI // How far off that it may be. Grows while nothing is clear.
    } = options;

    // Get landscape bounds
    const landscapeConfig = Config.LANDSCAPE_CONFIG;
    const boarConfig = Config.BOAR_CONFIG;
    const halfWidth = landscapeConfig.groundWidth / 2;
    const minX = -halfWidth;
    const maxX = halfWidth;

    // Use boar spawn range instead of full landscape length
    // Negative Z = downrange, so minRange becomes more negative (farther)
    const minZ = -boarConfig.maxRange; // Farthest spawn point (1000 yards)
    const maxZ = -boarConfig.minRange; // Closest spawn point (100 yards)

    // Padding values (meters) - keep small to allow paths through tight spaces
    const polePadding = 0.5; // Padding around flag poles

    // Get obstacles - marker poles (only the active factory is populated)
    const flags = [...WindFlagFactory.getAll(), ...WindSockFactory.getAll()];

    // Helper function to check if ray intersects a circle (pole)
    const rayIntersectsCircle = (startX, startZ, endX, endZ, centerX, centerZ, radius) =>
    {
      // Vector from start to end
      const dx = endX - startX;
      const dz = endZ - startZ;
      const length = Math.sqrt(dx * dx + dz * dz);
      if (length === 0) return false;

      // Normalized direction
      const dirX = dx / length;
      const dirZ = dz / length;

      // Vector from start to circle center
      const toCenterX = centerX - startX;
      const toCenterZ = centerZ - startZ;

      // Project toCenter onto direction vector
      const projection = toCenterX * dirX + toCenterZ * dirZ;

      // Closest point on ray to circle center
      const closestX = startX + dirX * Math.max(0, Math.min(length, projection));
      const closestZ = startZ + dirZ * Math.max(0, Math.min(length, projection));

      // Distance from closest point to circle center
      const distX = closestX - centerX;
      const distZ = closestZ - centerZ;
      const dist = Math.sqrt(distX * distX + distZ * distZ);

      return dist < radius;
    };

    // Helper function to check if ray intersects a rectangle (target rack)
    const rayIntersectsRect = (startX, startZ, endX, endZ, rectMinX, rectMinZ, rectMaxX, rectMaxZ) =>
    {
      // Check if ray segment intersects expanded rectangle
      // Using Liang-Barsky line clipping algorithm
      let t0 = 0;
      let t1 = 1;
      const dx = endX - startX;
      const dz = endZ - startZ;

      const p = [-dx, dx, -dz, dz];
      const q = [startX - rectMinX, rectMaxX - startX, startZ - rectMinZ, rectMaxZ - startZ];

      for (let i = 0; i < 4; i++)
      {
        if (Math.abs(p[i]) < 1e-10)
        {
          // Ray is parallel to this edge
          if (q[i] < 0) return false; // Ray is outside rectangle
        }
        else
        {
          const r = q[i] / p[i];
          if (p[i] < 0)
          {
            if (r > t1) return false;
            if (r > t0) t0 = r;
          }
          else
          {
            if (r < t0) return false;
            if (r < t1) t1 = r;
          }
        }
      }

      // Ray intersects if t0 < t1 and intersection is within segment [0, 1]
      return t0 < t1 && t1 >= 0 && t0 <= 1;
    };

    // Helper function to check if point is within bounds
    const isInBounds = (x, z) =>
    {
      return x >= minX && x <= maxX && z >= minZ && z <= maxZ;
    };

    // Helper function to check if ray is valid (no obstacles, stays in bounds)
    const isValidRay = (startX, startZ, endX, endZ) =>
    {
      // Check bounds
      if (!isInBounds(startX, startZ) || !isInBounds(endX, endZ))
      {
        return false;
      }

      // Check flag poles
      for (const flag of flags)
      {
        const pos = flag.position; // JS WindFlag stores position directly
        const poleRadius = Config.WIND_FLAG_CONFIG.poleThickness / 2 + polePadding;
        if (rayIntersectsCircle(startX, startZ, endX, endZ, pos.x, pos.z, poleRadius))
        {
          return false;
        }
      }

      // Check target racks and the berms behind them
      for (const box of BoarFactory.boxes)
      {
        if (rayIntersectsRect(startX, startZ, endX, endZ, box.x0, box.z0, box.x1, box.z1))
        {
          return false;
        }
      }

      return true;
    };

    // Try to generate valid path
    for (let attempt = 0; attempt < maxRetries; attempt++)
    {
      // Generate start position (use provided or random)
      let startX, startZ;
      if (startPos)
      {
        // A wide turn can carry it a little over the line
        startX = Math.min(maxX, Math.max(minX, startPos.x));
        startZ = Math.min(maxZ, Math.max(minZ, startPos.z));
      }
      else
      {
        // Generate random start position within bounds each attempt
        startX = minX + Math.random() * (maxX - minX);
        startZ = minZ + Math.random() * (maxZ - minZ);
      }

      // Random angle, all round or about the one asked for
      const angle = toward === null ? Math.random() * Math.PI * 2 : toward + (Math.random() * 2 - 1) * Math.min(Math.PI, spread + attempt * 0.05);
      // Random length - minimum 10m to ensure some movement
      const length = minLength + Math.random() * (maxLength - minLength);

      // Calculate end point
      const endX = startX + Math.cos(angle) * length;
      const endZ = startZ + Math.sin(angle) * length;

      // Check if ray is valid
      if (isValidRay(startX, startZ, endX, endZ))
      {
        return [
        {
          x: startX,
          z: startZ
        },
        {
          x: endX,
          z: endZ
        }];
      }
    }

    console.warn(`${LOG_PREFIX} Failed to generate valid path after ${maxRetries} attempts`);
    return null;
  }

  /**
   * Dispose of all boars and reset factory
   */
  static dispose()
  {
    for (const boar of BoarFactory.boars)
    {
      boar.dispose();
    }
    BoarFactory.boars = [];
    BoarFactory.spare?.removeFromParent();
    BoarFactory.spare?.material.dispose();
    BoarFactory.spare = null;
    Object.values(BoarFactory.parts).forEach(part => part.geometry.dispose());
    BoarFactory.parts = {};
    BoarFactory.model = null;
    BoarFactory.shells = [];
    BoarFactory.uniforms = null;
    BoarFactory.scene = null;
    BoarFactory.config = null;
    BoarFactory.impactDetector = null;
  }
}