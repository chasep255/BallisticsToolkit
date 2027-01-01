/**
 * Shot - Manages bullet trajectory simulation and rendering for steel-sim
 * Uses incremental timeStep-based simulation for collision detection with moving targets
 */

import
{
  Config
}
from './config.js';
import
{
  Trace
}
from './Trace.js';
import
{
  wakeOf
}
from './Impact.js';

// Spacing of the points that make up a bullet's trace
const TRACE_STEP_S = 0.008;

export class Shot
{
  constructor(config)
  {
    // Required config
    this.initialPosition = config.initialPosition; // btk.Vector3D (meters)
    this.initialVelocity = config.initialVelocity; // btk.Vector3D (m/s)
    this.bulletParams = config.bulletParams; // {mass, diameter, length, bc, dragFunction}
    this.atmosphere = config.atmosphere; // BTK Atmosphere
    this.windGenerator = config.windGenerator; // BTK WindGenerator
    this.scene = config.scene; // Three.js scene

    // Get BTK module
    const btk = window.btk;
    if (!btk) throw new Error('BTK module not loaded');
    this.btk = btk;

    // Ballistic state
    this.ballisticSimulator = null;
    this.bullet = null;

    // Shot state
    this.alive = true;
    this.lastCheckedCollisionTime = 0.0; // Track last collision check time
    this.createdAtMs = performance.now(); // Wall-clock time at shot creation (for purge timeout)

    // Where along the flight the trace has been drawn to, and where the flight ended (seconds)
    this.traceTime = 0;
    this.endTime = Infinity;

    // A bullet that went through or glanced off something flies on as a new shot
    this.began = 0; // Seconds after the trigger
    this.cleanBc = this.bulletParams.bc; // Before it hit anything
    this.spin = this.bulletParams.spinRate || 0; // rad/s from the rifling, kept when it tumbles
    this.told = false; // The HUD already has its result
    this.record = null; // ShotRecord it writes its path to
    this.leaving = null; // Collider of the plate it came through, which it cannot hit again
    this.hush = null; // 'all' or 'soft': later hits that would sound like an echo of the first

    this.speedOfSound = this.atmosphere.getSpeedOfSound();
    this.subsonic = null; // {time, x, y, z} where it dropped below the speed of sound

    // Initialize
    this.initialize();
  }

  /**
   * Initialize ballistics simulator (no pre-simulation)
   */
  initialize()
  {
    const btk = this.btk;

    // Create bullet from parameters
    this.bullet = new btk.Bullet(
      this.bulletParams.mass, // Already in kg
      this.bulletParams.diameter, // Already in meters
      this.bulletParams.length, // Already in meters
      this.bulletParams.bc,
      this.bulletParams.dragFunction === 'G1' ? btk.DragFunction.G1 : btk.DragFunction.G7
    );

    // Create bullet with initial position and velocity
    const spinRate = this.bulletParams.spinRate || 0.0;
    const initialBullet = new btk.Bullet(
      this.bullet,
      this.initialPosition,
      this.initialVelocity,
      spinRate
    );

    // Create ballistic simulator
    this.ballisticSimulator = new btk.BallisticsSimulator();
    this.ballisticSimulator.setInitialBullet(initialBullet);
    this.ballisticSimulator.setAtmosphere(this.atmosphere);

    // Dispose initial bullet - simulator has copied the data
    initialBullet.delete();
  }

  /**
   * Advance bullet simulation by a small timestep
   * @param {number} dt - Time step in seconds (typically Config.INTEGRATION_STEP_S)
   */
  advanceSubstep(dt)
  {
    if (!this.alive || !this.ballisticSimulator) return;

    // Simulate forward by dt with wind generator
    // Parameters: max_distance (m), timestep (s), max_time (s), wind_generator
    this.ballisticSimulator.simulateWithWind(
      Config.LANDSCAPE_CONFIG.maxBulletRange,
      Config.BULLET_SUBSTEP_S,
      dt,
      this.windGenerator
    );

    // Purge bullets that have been alive too long in real-time (e.g. shot
    // way above the horizon and never coming down). We use wall-clock rather
    // than trajectory.getTotalTime() because the BTK simulator early-exits
    // once the bullet passes max_distance, after which trajectory time only
    // advances by one integration step per frame, effectively never reaching
    // a flight-time threshold.
    if (performance.now() - this.createdAtMs >= Config.MAX_BULLET_FLIGHT_TIME_S * 1000)
    {
      this.alive = false;
    }
  }

  /**
   * Lay down the trace for the part of the flight since last time
   */
  updateTrace()
  {
    const trajectory = this.getTrajectory();
    if (!trajectory) return;
    const now = trajectory.getTotalTime();
    const end = Math.min(now, this.endTime);
    while (this.traceTime < end)
    {
      this.traceTime = Math.min(end, this.traceTime + TRACE_STEP_S);
      const point = trajectory.atTime(this.traceTime);
      if (!point) break;
      const state = point.getState();
      const position = state.getPosition(),
        velocity = state.getVelocity();
      const speed = velocity.magnitude();
      const mach = speed / this.speedOfSound;
      this.record?.addPoint(this, this.traceTime, position, speed);
      if (mach < 1 && !this.subsonic)
      {
        this.subsonic = {
          time: this.traceTime,
          x: position.x,
          y: position.y,
          z: position.z
        };
      }
      Trace.add(this, position.x, position.y, position.z, this.windGenerator, now - this.traceTime, wakeOf(this.bulletParams, mach));
      velocity.delete();
      position.delete();
      state.delete();
      point.delete();
    }
  }

  /**
   * Check if shot is still alive (not dead from collision)
   */
  isAlive()
  {
    return this.alive;
  }

  /**
   * Mark shot as dead (hit something)
   * @param {number} time - Time of flight at the impact, seconds
   */
  markDead(time = Infinity)
  {
    this.alive = false;
    this.endTime = time;
  }

  /**
   * Get current bullet state from simulator
   */
  getCurrentBullet()
  {
    if (!this.ballisticSimulator) return null;
    return this.ballisticSimulator.getCurrentBullet();
  }

  /**
   * Get BTK Trajectory object (for collision checks)
   */
  getTrajectory()
  {
    if (!this.ballisticSimulator) return null;
    return this.ballisticSimulator.getTrajectory();
  }

  /**
   * Get and update the last checked collision time
   * Returns the time range [lastChecked, currentTime] and updates lastChecked
   */
  getCollisionCheckTimeRange()
  {
    if (!this.ballisticSimulator) return null;

    const trajectory = this.ballisticSimulator.getTrajectory();
    if (!trajectory) return null;

    const currentTime = trajectory.getTotalTime();
    const lastChecked = this.lastCheckedCollisionTime;

    // Update for next check
    this.lastCheckedCollisionTime = currentTime;

    return {
      t0: lastChecked,
      t1: currentTime
    };
  }

  /**
   * Dispose shot and clean up resources
   */
  dispose()
  {
    // Mark as dead
    this.alive = false;

    // Dispose BTK objects
    // Note: Trajectory is owned by ballisticSimulator, don't delete it separately
    if (this.bullet)
    {
      this.bullet.delete();
      this.bullet = null;
    }
    if (this.ballisticSimulator)
    {
      this.ballisticSimulator.delete();
      this.ballisticSimulator = null;
    }

    // Clean up initial vectors (they may have been deleted already)
    if (this.initialPosition && this.initialPosition.delete)
    {
      this.initialPosition.delete();
    }
    if (this.initialVelocity && this.initialVelocity.delete)
    {
      this.initialVelocity.delete();
    }
  }
}

// ===== SHOT FACTORY =====

/**
 * Factory class for managing active shots
 * Similar pattern to DustCloudFactory and SteelTargetFactory
 */
export class ShotFactory
{
  /**
   * Static collection of all active shots
   * @type {Shot[]}
   */
  static shots = [];

  /**
   * Create a new shot and add it to active shots
   * @param {Object} config - Configuration for the shot
   * @returns {Shot} The created shot instance
   */
  static create(config)
  {
    const shot = new Shot(config);
    ShotFactory.shots.push(shot);
    return shot;
  }

  /**
   * Update all active shots (physics stepping)
   * @param {number} dt - Time step in seconds
   */
  static updateAll(dt)
  {
    for (const shot of ShotFactory.shots)
    {
      shot.advanceSubstep(dt);
    }
  }

  /**
   * Remove and dispose dead shots (should be called after collision detection)
   */
  static cleanupDeadShots()
  {
    const deadShots = ShotFactory.shots.filter(s => !s.isAlive());
    for (const shot of deadShots)
    {
      shot.dispose();
    }
    ShotFactory.shots = ShotFactory.shots.filter(s => s.isAlive());
  }

  /**
   * Extend every bullet's trace (call before cleanupDeadShots so the last stretch shows)
   */
  static updateTraces()
  {
    for (const shot of ShotFactory.shots)
    {
      shot.updateTrace();
    }
  }

  /**
   * Get all active shots
   * @returns {Shot[]} Array of all active shots
   */
  static getShots()
  {
    return ShotFactory.shots;
  }

  /**
   * Delete all shots
   */
  static deleteAll()
  {
    for (const shot of ShotFactory.shots)
    {
      shot.dispose();
    }
    ShotFactory.shots = [];
  }
}
