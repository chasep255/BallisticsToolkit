// ballistics.js - Ballistics engine and bullet rendering for FClass simulator

import * as THREE from 'three';
import ResourceManager from '../resources/manager.js';
import
{
  getBTK,
  btkToThreeJsPosition,
  sampleWindAtThreeJsPosition
}
from '../core/btk.js';
import
{
  ShotSolver
}
from '../core/shot-solver.js';
import { BulletTrace } from './trace.js';

const LOG_PREFIX_SHOT = '[Shot]';
const TRACE_STEP_S = 0.008; // Spacing of the points that make up a bullet's trace

export class BallisticsEngine
{
  constructor(config)
  {
    // Required config
    this.scene = config.scene;
    this.targets = config.targets;
    this.windGenerator = config.windGenerator;

    // Ballistic parameters
    this.distance = config.distance;
    this.muzzleHeight = config.muzzleHeight ?? 0; // yards, in the world
    this.showBulletTrace = config.showBulletTrace ?? true;

    // Headless solver owns the WASM objects and the shot math
    this.solver = null;
    this.btkTarget = null;
    this.bulletDiameter = 0;
    this.muzzleEnergy = 0;

    // Rifle scope aim
    this.rifleScopeYaw = 0;
    this.rifleScopePitch = 0;

    // Bullet animation
    this.bulletAnim = null;
    this.bulletMesh = null;
    this.bulletGeometry = null;
    this.bulletMaterial = null;
    this.trace = null; // The bullet's wake, drawn by the scopes
    this.pendingShotData = null;

    // Callbacks
    this.onShotComplete = config.onShotComplete || null;
  }

  /**
   * Setup with zeroing
   */
  async setup(bulletParams)
  {
    // Get BTK target from target system
    this.btkTarget = this.targets.getBtkTarget();
    this.bulletDiameter = bulletParams.diameterInches;
    this.muzzleEnergy = bulletParams.weightGrains * bulletParams.mvFps ** 2 / 450437; // ft-lb

    // Get target center from target system (Three.js coords in yards). The
    // player's muzzle is at x = 0, z = 0 and the solver wants the center
    // relative to it.
    const targetCenter = this.targets.getUserTargetCenter();
    if (!targetCenter)
    {
      throw new Error('Cannot compute zero: user target not available');
    }

    this.solver = new ShotSolver(
    {
      windGenerator: this.windGenerator,
      distanceYards: this.distance,
      muzzleHeight: this.muzzleHeight,
      btkTarget: this.btkTarget,
      verbose: true
    });
    this.solver.setup(bulletParams, { x: targetCenter.x, y: targetCenter.y - this.muzzleHeight, z: targetCenter.z });
    this.trace = new BulletTrace(this.windGenerator, this.bulletDiameter, this.solver.speedOfSound);
  }

  // ===== SHOT FIRING =====

  /**
   * Fire a shot and compute impact.
   *
   * @param {Object|null} aimOverride - optional {yaw, pitch} in radians; used
   *   by AI shooters so the shot ignores the player's scope state.
   */
  fireShot(aimOverride = null)
  {
    if (!this.solver || !this.targets || !this.targets.userTarget)
    {
      console.error('Ballistic simulator or targets not initialized');
      return null;
    }

    // Play shot sound immediately via ResourceManager
    ResourceManager.audio.playShot(this.muzzleEnergy);

    // Sample wind at shooter position for logging
    const wind = sampleWindAtThreeJsPosition(this.windGenerator, 0, 0, 0);
    const windSpeedMph = Math.sqrt(wind.x ** 2 + wind.y ** 2 + wind.z ** 2);
    const windDirDeg = Math.atan2(wind.x, -wind.z) * 180 / Math.PI; // Angle from downrange
    console.log(`${LOG_PREFIX_SHOT} Wind at shooter: ${windSpeedMph.toFixed(1)}mph @ ${windDirDeg.toFixed(0)}°`);

    this.pendingShotData = this.solver.solveShot(
    {
      yawRad: aimOverride ? aimOverride.yaw : this.rifleScopeYaw,
      pitchRad: aimOverride ? aimOverride.pitch : this.rifleScopePitch
    });

    return this.pendingShotData;
  }

  /**
   * Set rifle scope aim (yaw and pitch in radians)
   */
  setRifleScopeAim(yaw, pitch)
  {
    this.rifleScopeYaw = yaw;
    this.rifleScopePitch = pitch;
  }


  /**
   * Get bullet diameter in inches
   */
  getBulletDiameter()
  {
    return this.bulletDiameter;
  }

  /**
   * Get last trajectory (owned by the solver's WASM simulator)
   */
  getLastTrajectory()
  {
    return this.solver ? this.solver.getLastTrajectory() : null;
  }

  /** Turn the bullet trace on or off, also for a bullet in the air */
  setShowBulletTrace(enabled)
  {
    this.showBulletTrace = enabled === true;
    if (!this.showBulletTrace) this.trace?.clear();
  }

  // ===== BULLET ANIMATION =====

  startBulletAnimation()
  {
    if (!this.getLastTrajectory())
    {
      return;
    }

    if (!this.bulletMaterial)
    {
      // Copper color: #B87333 (RGB: 184, 115, 51)
      this.bulletMaterial = new THREE.MeshBasicMaterial(
      {
        color: new THREE.Color(0.722, 0.451, 0.200), // Copper color
        toneMapped: false
      });
    }

    // Get BTK module
    const btk = getBTK();
    if (!btk) throw new Error('BTK module not loaded');

    if (!this.bulletGeometry)
    {
      // Use actual bullet diameter from UI parameters
      const radiusYards = btk.Conversions.inchesToYards(this.bulletDiameter) / 2.0;
      this.bulletGeometry = new THREE.SphereGeometry(radiusYards, 16, 16);
    }

    if (!this.bulletMesh)
    {
      this.bulletMesh = new THREE.Mesh(this.bulletGeometry, this.bulletMaterial);
      this.scene.add(this.bulletMesh);
    }

    this.bulletMesh.visible = true;
    this.trace.clear();

    // Animation state
    const totalTimeS = this.getLastTrajectory().getTotalTime();
    this.bulletAnim = {
      totalTimeS,
      startTimeS: null, // Will be set on first update
      traceTimeS: 0 // How far along the flight the trace has been laid down
    };

    // Initialize position at t=0
    const optPoint0 = this.getLastTrajectory().atTime(0);
    if (optPoint0 !== undefined)
    {
      const state0 = optPoint0.getState();
      const posBtk = state0.getPosition();
      const pos = btkToThreeJsPosition(posBtk); // Convert meters to yards
      this.bulletMesh.position.set(pos.x, pos.y, pos.z);
      posBtk.delete();
      state0.delete();
      optPoint0.delete();
    }

  }

  /** Lay down the trace for the part of the flight up to t seconds */
  extendTrace(t)
  {
    const btk = getBTK();
    const trajectory = this.getLastTrajectory();
    const anim = this.bulletAnim;
    while (anim.traceTimeS < t)
    {
      anim.traceTimeS = Math.min(t, anim.traceTimeS + TRACE_STEP_S);
      const point = trajectory.atTime(anim.traceTimeS);
      if (point === undefined) break;
      const state = point.getState();
      const position = state.getPosition();
      const velocity = state.getVelocity();
      this.trace.add(btkToThreeJsPosition(position), btk.Conversions.mpsToFps(velocity.magnitude()), t - anim.traceTimeS);
      velocity.delete();
      position.delete();
      state.delete();
      point.delete();
    }
  }

  updateBulletAnimation()
  {
    this.trace?.update(ResourceManager.time.getDeltaTime()); // Hangs in the air a moment after the hit
    if (!this.bulletAnim || !this.bulletMesh || !this.getLastTrajectory()) return false;

    const gameTime = ResourceManager.time.getElapsedTime();

    // Initialize start time on first update
    if (this.bulletAnim.startTimeS === null)
    {
      this.bulletAnim.startTimeS = gameTime;
    }

    // Compute elapsed time using game time (pauses when tab is hidden)
    const elapsedRealS = gameTime - this.bulletAnim.startTimeS;
    let t = elapsedRealS;
    if (t >= this.bulletAnim.totalTimeS)
    {
      // Clamp to end
      t = this.bulletAnim.totalTimeS;
    }

    const optPoint = this.getLastTrajectory().atTime(t);
    if (optPoint !== undefined)
    {
      const stateAnim = optPoint.getState();
      const posBtk = stateAnim.getPosition();
      const pos = btkToThreeJsPosition(posBtk); // Convert meters to yards
      this.bulletMesh.position.set(pos.x, pos.y, pos.z);
      posBtk.delete();
      stateAnim.delete();
      optPoint.delete();
    }

    if (this.showBulletTrace) this.extendTrace(t);
    else this.bulletAnim.traceTimeS = t;

    // Check if animation is complete
    if (t >= this.bulletAnim.totalTimeS)
    {
      this.bulletMesh.visible = false;

      // Process shot completion
      if (this.pendingShotData && this.onShotComplete)
      {
        const data = this.pendingShotData;

        // Score the hit using BTK target scoring
        const { score, isX } = this.solver.scoreImpact(data.relativeX, data.relativeY);

        // Call completion callback with shot data
        this.onShotComplete(
        {
          relativeX: data.relativeX,
          relativeY: data.relativeY,
          score: score,
          isX: isX,
          mvFps: data.mvFps,
          impactVelocityFps: data.impactVelocityFps
        });

        this.pendingShotData = null;
      }

      // End animation
      this.bulletAnim = null;
      return true; // Animation complete
    }

    return false; // Animation still running
  }

  /** Hide a bullet in flight, and bring it back */
  showBullet(shown)
  {
    if (this.bulletMesh) this.bulletMesh.visible = shown && this.isBulletAnimating();
  }

  /**
   * Check if bullet animation is in progress
   */
  isBulletAnimating()
  {
    return this.bulletAnim !== null;
  }

  /**
   * Dispose of all resources
   */
  dispose()
  {
    // Remove and dispose bullet mesh
    if (this.bulletMesh)
    {
      this.scene.remove(this.bulletMesh);
      this.bulletMesh = null;
    }

    // Dispose geometries
    if (this.bulletGeometry)
    {
      this.bulletGeometry.dispose();
      this.bulletGeometry = null;
    }

    // Dispose materials
    if (this.bulletMaterial)
    {
      this.bulletMaterial.dispose();
      this.bulletMaterial = null;
    }

    // Dispose the solver (owns the WASM objects)
    if (this.solver)
    {
      this.solver.dispose();
      this.solver = null;
    }

    // Clear references
    this.btkTarget = null;
    this.bulletAnim = null;
    this.trace = null;
    this.pendingShotData = null;
  }
}