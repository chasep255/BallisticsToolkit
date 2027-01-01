/**
 * Scope - FFP (First Focal Plane) scope with optional geometry-based reticle
 * 
 * Renders the 3D scene through a scope view. Can optionally include:
 * - MRAD reticle that scales with zoom (FFP)
 * - Dial adjustments for elevation/windage
 * 
 */

import * as THREE from 'three';
import
{
  Reticle
}
from './Reticle.js';
import
{
  Config
}
from './config.js';
import
{
  RenderStats
}
from './RenderStats.js';
import
{
  createOpticsMaterial,
  ScopeOptics
}
from './ScopeOptics.js';

// Reticle mapping constant.
// Derivation:
//  - For a given vertical FOV (in radians) = theta, the top/bottom of the scope
//    are at ±theta/2 from the optical axis.
//  - Our reticle internal space uses y = ±0.5 at the top/bottom of the circle,
//    so angleRad = y * theta.
//  - 1 mrad = 0.001 rad, so:
//        mradPerUnit = theta / 0.001 = 1000 * theta
//  - Converting FOV from degrees to radians (theta = fovDeg * π/180) gives:
//        mradPerUnit = fovDeg * (1000 * π / 180)
// This ensures that 1.0 mrad on the reticle corresponds to a true 1.0 mrad
// angular change in the camera, so dialing and holding are consistent.
const MRAD_PER_UNIT_SLOPE = 1000.0 * (Math.PI / 180.0);

// Scope FOV specs are always quoted "width in feet at 100 yards".
function fovDegFromFeetAtSpecDistance(widthFeet)
{
  // Convert scope spec to meters (SI units)
  const widthMeters = btk.Conversions.feetToMeters(widthFeet);
  const specDistanceMeters = btk.Conversions.yardsToMeters(100);

  // Calculate FOV angle in radians, then convert to degrees
  const halfAngle = Math.atan((widthMeters / 2) / specDistanceMeters);
  return THREE.MathUtils.radToDeg(2 * halfAngle);
}

export class Scope
{
  // Scope geometry constants (1 = the inside edge of the eyepiece)
  static SCOPE_MASK_RADIUS = 0.98; // Edge of the visible picture and of the reticle
  static GLASS_RADIUS = 0.99; // The glass itself, a little larger so it runs under the eyepiece

  constructor(config)
  {
    this.scene = config.scene;
    this.layer = config.layer; // Where this scope sits on the page
    this.renderer = this.layer.getRenderer();
    this.quality = config.quality;
    // Scope specifications - these define what scope this instance is.
    if (config.minZoomX === undefined) throw new Error('Scope config requires minZoomX');
    if (config.maxZoomX === undefined) throw new Error('Scope config requires maxZoomX');
    if (config.lowFovFeet === undefined) throw new Error('Scope config requires lowFovFeet');

    this.minZoomX = config.minZoomX;
    this.maxZoomX = config.maxZoomX;
    this.lowFovFeet = config.lowFovFeet;

    // Derive high FOV feet from low FOV feet using linear magnification relationship:
    //   FOV_width ∝ 1 / magnification
    // => highFovFeet = (lowFovFeet * minZoomX) / maxZoomX
    this.highFovFeet = (this.lowFovFeet * this.minZoomX) / this.maxZoomX;

    // Calculate FOV values from feet specifications
    this.lowFovDeg = fovDegFromFeetAtSpecDistance(this.lowFovFeet);
    this.highFovDeg = fovDegFromFeetAtSpecDistance(this.highFovFeet);

    // Fit FOV(X) = a / X + b through the two spec endpoints
    this.fovA = (this.lowFovDeg - this.highFovDeg) /
      (1 / this.minZoomX - 1 / this.maxZoomX);
    this.fovB = this.lowFovDeg - this.fovA / this.minZoomX;

    // Get render target dimensions
    const renderSize = this.getRenderSize();

    // Zoom/FOV settings based on real scope spec
    this.currentZoomX = this.minZoomX; // Start fully zoomed out

    this.currentFOV = this.getFovForZoomX(this.currentZoomX);
    this.minFOVDeg = this.getFovForZoomX(this.minZoomX);
    this.maxFOVDeg = this.getFovForZoomX(this.maxZoomX);
    this.initialFOV = this.currentFOV;

    // Camera aim (yaw/pitch in radians)
    this.yaw = 0;
    this.pitch = 0;
    const maxPanDeg = (config.maxPanDeg !== undefined) ? config.maxPanDeg : (Config.SCOPE_MAX_PAN_DEG || 20);
    this.maxPanAngleRad = THREE.MathUtils.degToRad(maxPanDeg); // Limit scope horizontal movement

    // Separate limits for pitch up and down
    const maxPitchUpDeg = (config.maxPitchUpDeg !== undefined) ? config.maxPitchUpDeg : (Config.SCOPE_MAX_PITCH_UP_DEG || 10);
    const maxPitchDownDeg = (config.maxPitchDownDeg !== undefined) ? config.maxPitchDownDeg : (Config.SCOPE_MAX_PITCH_DOWN_DEG || 10);
    this.maxPitchUpRad = THREE.MathUtils.degToRad(maxPitchUpDeg);
    this.maxPitchDownRad = THREE.MathUtils.degToRad(maxPitchDownDeg);

    // Feature flags

    // Scope dial adjustments (integer clicks to avoid floating-point errors)
    this.elevationClicks = 0; // Positive = dial up (bullet impacts high)

    // Render statistics collector (optional, passed from parent)
    this.renderStats = config.renderStats || null;
    this.windageClicks = 0; // Positive = dial right (bullet impacts right)

    this.maxDialMRAD = config.maxDialMRAD || 30.0;
    this.setUnits(config.scopeType || 'mrad');

    // Audio manager for scope click sounds (optional)
    this.audioManager = config.audioManager || null;

    // BTK wind generator (optional)
    this.windGenerator = config.windGenerator || null;

    // Ballistics table for drop indicator (optional, rifle scope only)
    this.ballisticsTable = config.ballisticsTable || null;

    // Separate smart scope features
    this.rangeFinderEnabled = config.rangeFinderEnabled !== undefined ? config.rangeFinderEnabled : true;
    this.bdcEnabled = config.bdcEnabled !== undefined ? config.bdcEnabled : true;

    // Depth of the scene render, for focus blur and mirage
    this.depthTexture = null;

    // Focal distance for depth-of-field blur (in meters)
    this.focalDistance = config.focalDistance || btk.Conversions.yardsToMeters(100); // Default ~91.44m (100 yards)

    // Optical effects (focus blur and mirage) enabled flag
    this.opticalEffectsEnabled = config.opticalEffectsEnabled !== undefined ? config.opticalEffectsEnabled : true;

    // The world this scope looks at, and how much work to spend drawing it
    this.landscape = config.landscape;

    // Fly-with-bullet camera state - when true, camera is positioned externally
    // and normal yaw/pitch/recoil application is bypassed in render()
    this.flyCamActive = false;
    this.preFlyCamState = null; // Saved overlay/near/optical state to restore on exit

    // Recoil effect state
    this.recoilPreset = config.recoilPreset || 'None';
    // Recoil applies to the *aim* (yaw/pitch), so the reticle stays truthful.
    // Each shot: kick instantly to boostDeg, then smoothly settle to settleDeg.
    this.recoilTransitionT = Infinity; // Time since recoil trigger (Infinity = inactive)
    this.recoilTransitionAppliedYawRad = 0; // Current applied recoil offset for this shot (radians)
    this.recoilTransitionAppliedPitchRad = 0; // Current applied recoil offset for this shot (radians)
    this.recoilTransitionBoostYawRad = 0; // Initial boost offset (radians)
    this.recoilTransitionBoostPitchRad = 0; // Initial boost offset (radians)
    this.recoilTransitionSettleYawRad = 0; // Final settle offset (radians)
    this.recoilTransitionSettlePitchRad = 0; // Final settle offset (radians)

    // Shooter position
    this.cameraPosition = config.cameraPosition ||
    {
      x: 0,
      y: 1,
      z: 0
    };
    this.lookAtBase = config.initialLookAt ||
    {
      x: 0,
      y: 0,
      z: -1000
    };

    // Create resources
    this.createInternalRenderTarget(renderSize, renderSize);
    this.createCamera();
    this.createEyepieceView();
  }

  // ===== RECOIL EFFECT METHODS =====

  /**
   * Recoil preset configuration constants
   * Format: {boostDeg, settleDeg}
   * - boostDeg: instant kick amount in degrees (per shot)
   * - settleDeg: remaining offset in degrees after the settle (user must correct)
   */
  static RECOIL_BOOST_TO_SETTLE_TIME_S = 0.22;
  static RECOIL_PRESETS = {
    None: null, // Disabled
    Light: {boostDeg: 0.1, settleDeg: 0.025},
    Medium: {boostDeg: 0.30, settleDeg: 0.175},
    Heavy: {boostDeg: 0.45, settleDeg: 0.275}
  };

  /**
   * Set recoil preset
   * @param {string} preset - 'None', 'Light', 'Medium', or 'Heavy'
   */
  setRecoilPreset(preset)
  {
    if (!Scope.RECOIL_PRESETS.hasOwnProperty(preset))
    {
      console.warn(`[Scope] Unknown recoil preset: "${preset}", defaulting to 'None'`);
      preset = 'None';
    }
    this.recoilPreset = preset;
    // Stop any active transition immediately (preserve current aim)
    this.cancelRecoilTransition();
  }

  cancelRecoilTransition()
  {
    if (this.recoilTransitionT === Infinity)
    {
      return;
    }

    // Finish the transition immediately (settle to final X degrees).
    const deltaYaw = this.recoilTransitionSettleYawRad - this.recoilTransitionAppliedYawRad;
    const deltaPitch = this.recoilTransitionSettlePitchRad - this.recoilTransitionAppliedPitchRad;

    this.yaw = THREE.MathUtils.clamp(
      this.yaw + deltaYaw,
      -this.maxPanAngleRad,
      this.maxPanAngleRad
    );
    this.pitch = THREE.MathUtils.clamp(
      this.pitch + deltaPitch,
      -this.maxPitchDownRad,
      this.maxPitchUpRad
    );

    this.recoilTransitionT = Infinity;
    this.recoilTransitionAppliedYawRad = 0;
    this.recoilTransitionAppliedPitchRad = 0;
    this.recoilTransitionBoostYawRad = 0;
    this.recoilTransitionBoostPitchRad = 0;
    this.recoilTransitionSettleYawRad = 0;
    this.recoilTransitionSettlePitchRad = 0;
  }

  /**
   * Trigger recoil effect (called on shot fire)
   */
  triggerRecoil()
  {
    if (this.recoilPreset === 'None' || !Scope.RECOIL_PRESETS[this.recoilPreset])
    {
      return; // Disabled
    }

    const preset = Scope.RECOIL_PRESETS[this.recoilPreset];
    // Ensure any previous transition is completed before applying a new shot recoil.
    this.cancelRecoilTransition();

    // Random kick direction within 15° cone around "up"
    // Sample theta ∈ [0, 15°] and phi ∈ [0, 2π)
    const maxThetaDeg = 15.0;
    const thetaRad = THREE.MathUtils.degToRad(Math.random() * maxThetaDeg);
    const phiRad = Math.random() * Math.PI * 2.0;

    // Convert to yaw/pitch components (pitch always positive = upward)
    // yawDir = sin(theta) * cos(phi)  [horizontal component]
    // pitchDir = cos(theta)  [vertical component, always positive]
    const yawDir = Math.sin(thetaRad) * Math.cos(phiRad);
    const pitchDir = Math.cos(thetaRad);

    const boostRad = THREE.MathUtils.degToRad(preset.boostDeg);
    const settleRad = THREE.MathUtils.degToRad(preset.settleDeg);

    const boostYawRad = yawDir * boostRad;
    const boostPitchRad = pitchDir * boostRad;
    const settleYawRad = yawDir * settleRad;
    const settlePitchRad = pitchDir * settleRad;

    // Apply the boost immediately to the *aim* (so reticle stays truthful).
    // Called after the shot is created, so ballistics for that shot are unaffected.
    this.yaw = THREE.MathUtils.clamp(
      this.yaw + boostYawRad,
      -this.maxPanAngleRad,
      this.maxPanAngleRad
    );
    this.pitch = THREE.MathUtils.clamp(
      this.pitch + boostPitchRad,
      -this.maxPitchDownRad,
      this.maxPitchUpRad
    );

    // Start boost -> settle transition (N degrees -> X degrees).
    this.recoilTransitionT = 0.0;
    this.recoilTransitionAppliedYawRad = boostYawRad;
    this.recoilTransitionAppliedPitchRad = boostPitchRad;
    this.recoilTransitionBoostYawRad = boostYawRad;
    this.recoilTransitionBoostPitchRad = boostPitchRad;
    this.recoilTransitionSettleYawRad = settleYawRad;
    this.recoilTransitionSettlePitchRad = settlePitchRad;
  }

  applyRecoilTransition(dt)
  {
    if (this.recoilTransitionT === Infinity)
    {
      return;
    }

    this.recoilTransitionT += dt;

    const s = THREE.MathUtils.clamp(
      this.recoilTransitionT / Scope.RECOIL_BOOST_TO_SETTLE_TIME_S,
      0,
      1
    );

    // Smooth sine ease (0 -> 1)
    const eased = 0.5 - 0.5 * Math.cos(Math.PI * s);

    const desiredYaw =
      this.recoilTransitionBoostYawRad +
      (this.recoilTransitionSettleYawRad - this.recoilTransitionBoostYawRad) * eased;
    const desiredPitch =
      this.recoilTransitionBoostPitchRad +
      (this.recoilTransitionSettlePitchRad - this.recoilTransitionBoostPitchRad) * eased;

    const deltaYaw = desiredYaw - this.recoilTransitionAppliedYawRad;
    const deltaPitch = desiredPitch - this.recoilTransitionAppliedPitchRad;

    this.yaw = THREE.MathUtils.clamp(
      this.yaw + deltaYaw,
      -this.maxPanAngleRad,
      this.maxPanAngleRad
    );
    this.pitch = THREE.MathUtils.clamp(
      this.pitch + deltaPitch,
      -this.maxPitchDownRad,
      this.maxPitchUpRad
    );

    this.recoilTransitionAppliedYawRad = desiredYaw;
    this.recoilTransitionAppliedPitchRad = desiredPitch;

    if (s >= 1.0)
    {
      // Transition complete; stop updating and clear per-shot bookkeeping.
      this.recoilTransitionT = Infinity;
      this.recoilTransitionAppliedYawRad = 0;
      this.recoilTransitionAppliedPitchRad = 0;
      this.recoilTransitionBoostYawRad = 0;
      this.recoilTransitionBoostPitchRad = 0;
      this.recoilTransitionSettleYawRad = 0;
      this.recoilTransitionSettlePitchRad = 0;
    }
  }

  // No static helpers here; Scope owns its own geometry/materials.

  /** Pixels across the 3D picture */
  getRenderSize()
  {
    return Math.max(16, Math.round(this.layer.getPixels() * this.quality.supersample));
  }

  createInternalRenderTarget(width, height)
  {
    // Internal render target for the 3D scene. Half float keeps the light linear and
    // unclipped until the optics pass sets the exposure.
    this.sceneRenderTarget = new THREE.WebGLRenderTarget(width, height,
    {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.HalfFloatType,
      depthTexture: new THREE.DepthTexture(width, height),
      samples: this.quality.samples // MSAA
    });
    this.depthTexture = this.sceneRenderTarget.depthTexture;
  }

  /** Change how much work goes into this scope's picture */
  setQuality(quality)
  {
    this.quality = quality;
    if (this.sceneRenderTarget.samples !== quality.samples)
    {
      this.sceneRenderTarget.samples = quality.samples;
      this.sceneRenderTarget.dispose(); // Three.js reallocates it on the next render
    }
    this.optics.setQuality(quality);
  }

  createCamera()
  {
    this.camera = new THREE.PerspectiveCamera(
      this.currentFOV,
      1, // Round picture
      Config.CAMERA_NEAR_PLANE,
      Config.CAMERA_FAR_PLANE
    );
    this.camera.position.set(
      this.cameraPosition.x,
      this.cameraPosition.y,
      this.cameraPosition.z
    );
    this.updateCameraLookAt();
  }

  updateCameraLookAt()
  {
    // Apply yaw and pitch to base look-at direction
    const direction = new THREE.Vector3(
      this.lookAtBase.x - this.cameraPosition.x,
      this.lookAtBase.y - this.cameraPosition.y,
      this.lookAtBase.z - this.cameraPosition.z
    ).normalize();

    // Apply yaw (horizontal rotation)
    const yawQuat = new THREE.Quaternion();
    yawQuat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.yaw);
    direction.applyQuaternion(yawQuat);

    // Apply pitch (vertical rotation)
    const right = new THREE.Vector3(1, 0, 0);
    right.applyQuaternion(yawQuat);
    const pitchQuat = new THREE.Quaternion();
    pitchQuat.setFromAxisAngle(right, this.pitch);
    direction.applyQuaternion(pitchQuat);

    // Set look-at
    const lookAt = new THREE.Vector3(
      this.cameraPosition.x + direction.x * 1000,
      this.cameraPosition.y + direction.y * 1000,
      this.cameraPosition.z + direction.z * 1000
    );
    this.camera.lookAt(lookAt);
  }

  /** The glass, reticle and readouts, added to this scope's place on the page */
  createEyepieceView()
  {
    this.parts = []; // Everything added here, for clean-up

    // The glass: shows the 3D picture through the air. The picture spans exactly the circle the
    // reticle is measured in, and the glass runs a little under the eyepiece.
    const glass = new THREE.CircleGeometry(Scope.GLASS_RADIUS, 96);
    const at = glass.attributes.position,
      uv = glass.attributes.uv;
    for (let i = 0; i < at.count; i++)
    {
      uv.setXY(i, at.getX(i) / Scope.SCOPE_MASK_RADIUS / 2 + 0.5, at.getY(i) / Scope.SCOPE_MASK_RADIUS / 2 + 0.5);
    }
    const material = createOpticsMaterial(this.sceneRenderTarget.texture, this.depthTexture, this.landscape.uniforms.uNoise.value);
    // Also marks the inside of this eyepiece, to clip the reticle and readouts
    material.stencilWrite = true;
    material.stencilRef = this.layer.stencil;
    material.stencilFunc = THREE.AlwaysStencilFunc;
    material.stencilZPass = THREE.ReplaceStencilOp;
    this.optics = new ScopeOptics(material, this.landscape, this.windGenerator);
    this.optics.setQuality(this.quality);
    this.addPart(new THREE.Mesh(glass, material), 0);

    this.createReticle();

    // Create focal distance text display
    // Always create; visibility honors rangeFinderEnabled flag
    this.createFocalDistanceText();
    if (this.focalDistanceMesh)
    {
      this.focalDistanceMesh.visible = this.rangeFinderEnabled;
    }
  }

  /** Reticle, built in mrad at the widest zoom and scaled from there (first focal plane) */
  createReticle()
  {
    const major = this.MAJOR_TICK_MRAD;
    this.reticle = new Reticle(
    {
      toHud: mrad => this.mradToHudY(mrad, this.initialFOV),
      major,
      minor: this.MINOR_TICK_MRAD,
      majorLabel: this.scopeType === 'moa' ? 4 : 1,
      stencil: this.layer.stencil
    });
    this.reticleGroup = this.reticle.group;
    this.reticleGroup.visible = !this.flyCamActive;
    this.addPart(this.reticleGroup, 1);
    // Red circle showing predicted bullet drop. Always created when a ballistics
    // table is available; visibility honors the bdcEnabled flag
    this.createDropIndicator();
    if (this.dropIndicatorMesh)
    {
      this.dropIndicatorMesh.visible = this.bdcEnabled && !this.flyCamActive;
    }
    this.updateReticleScale();
  }

  /** Add something to the eyepiece view, `order` steps above the glass */
  addPart(object, order)
  {
    object.traverse(o =>
    {
      o.renderOrder = this.layer.order + order;
      o.frustumCulled = false;
    });
    this.layer.group.add(object);
    this.parts.push(object);
  }

  /**
   * Convert MRAD to HUD-space Y coordinate using exact camera angular projection.
   * This matches the camera's perspective projection exactly, eliminating scaling errors.
   * 
   * Formula: angleRad = mrad * 0.001
   *          y_ndc = tan(angleRad) / tan(fovRad / 2)  (perspective projection)
   *          y_hud = y_ndc * SCOPE_MASK_RADIUS
   * 
   * The HUD space is orthographic with bounds [-1, 1] for Y.
   * The scope circle has radius SCOPE_MASK_RADIUS in this space.
   * 
   * For small angles, tan(θ) ≈ θ, so this simplifies to:
   *          y_ndc ≈ angleRad / (fovRad / 2)
   * 
   * @param {number} mrad - Angle in milliradians
   * @param {number} fovDeg - Optional FOV in degrees (defaults to current FOV)
   * @returns {number} Y coordinate in HUD space
   */
  mradToHudY(mrad, fovDeg = null)
  {
    const angleRad = mrad * 0.001; // mrad → rad
    const fovRad = fovDeg !== null ?
      THREE.MathUtils.degToRad(fovDeg) :
      this.getFovRad(); // Use specified FOV or current FOV

    // Use exact perspective projection: tan(angle) / tan(fov/2)
    // For small angles, tan(θ) ≈ θ, but we use exact formula for precision
    const y_ndc = Math.tan(angleRad) / Math.tan(fovRad / 2);

    // Convert NDC [-1, 1] to HUD space using scope mask radius
    // HUD space is orthographic with scope circle radius = SCOPE_MASK_RADIUS
    return y_ndc * Scope.SCOPE_MASK_RADIUS;
  }

  /**
   * Convert MRAD to HUD-space X coordinate using exact camera angular projection.
   * Same as mradToHudY but for horizontal axis.
   * 
   * @param {number} mrad - Angle in milliradians
   * @param {number} fovDeg - Optional FOV in degrees (defaults to current FOV)
   * @returns {number} X coordinate in HUD space
   */
  mradToHudX(mrad, fovDeg = null)
  {
    // Scope is circular (1:1 aspect), so horizontal and vertical use same math
    return this.mradToHudY(mrad, fovDeg);
  }

  /**
   * Convert a normalized composition delta into yaw/pitch radians.
   * This keeps the mapping between screen-space movement and scope
   * rotation independent of canvas resolution.
   */
  normalizedDeltaToAngles(deltaNormX, deltaNormY)
  {
    // Single sensitivity so horizontal and vertical feel identical.
    const sensitivity = this.getFovRad() / 2;
    const deltaYaw = -deltaNormX * sensitivity;
    const deltaPitch = -deltaNormY * sensitivity;
    return {
      deltaYaw,
      deltaPitch
    };
  }

  /**
   * Get camera FOV (degrees) for a given zoom X using the fitted model.
   */
  getFovForZoomX(zoomX)
  {
    return this.fovA / zoomX + this.fovB;
  }

  /**
   * Set zoom level in X (e.g. 4–40X) and update camera + reticle scaling.
   */
  setZoomX(zoomX)
  {
    const clamped = THREE.MathUtils.clamp(zoomX, this.minZoomX, this.maxZoomX);
    this.currentZoomX = clamped;
    this.currentFOV = this.getFovForZoomX(this.currentZoomX);

    this.camera.fov = this.currentFOV;
    this.camera.updateProjectionMatrix();
    if (this.reticleGroup)
    {
      this.updateReticleScale();
    }
  }

  getZoomX()
  {
    return this.currentZoomX;
  }

  getFovDeg()
  {
    return this.currentFOV;
  }

  getFovRad()
  {
    return THREE.MathUtils.degToRad(this.currentFOV);
  }

  /**
   * Test if a normalized composition-space point is inside the scope circle.
   */
  isPointInside(normX, normY)
  {
    const pos = this.layer.getPosition();
    const dx = normX - pos.x;
    const dy = normY - pos.y;
    const radius = this.layer.diameter / 2 * Scope.SCOPE_MASK_RADIUS;
    return dx * dx + dy * dy <= radius * radius;
  }

  /**
   * Scale the reticle with the zoom, so each mark keeps its true angle (first focal plane).
   * The drop indicator is part of the group and scales with it.
   */
  updateReticleScale()
  {
    if (!this.reticle) return;
    const scale = Math.tan(THREE.MathUtils.degToRad(this.initialFOV) / 2) / Math.tan(this.getFovRad() / 2);
    this.reticle.update(scale, this.layer.getPixels() / 2);
  }

  /**
   * Create the drop indicator - an open red circle on the vertical crosshair
   * showing where the bullet will drop at the current focal distance.
   * Only created if ballisticsTable is available.
   * Drawn on a small canvas.
   */
  createDropIndicator()
  {
    if (!this.reticleGroup || !this.ballisticsTable) return;

    // Create canvas for circle rendering
    const canvas = document.createElement('canvas');
    const size = 128; // Canvas size for circle
    canvas.width = size;
    canvas.height = size;
    this.dropIndicatorCanvas = canvas;

    const ctx = canvas.getContext('2d');
    this.dropIndicatorCtx = ctx;

    // Create texture from canvas
    const texture = new THREE.CanvasTexture(canvas);
    texture.needsUpdate = true;
    texture.colorSpace = THREE.SRGBColorSpace;
    this.dropIndicatorTexture = texture;

    // Create plane geometry material
    const planeMaterial = new THREE.MeshBasicMaterial(
    {
      map: texture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      stencilWrite: true,
      stencilRef: this.layer.stencil,
      stencilFunc: THREE.EqualStencilFunc,
      stencilZPass: THREE.KeepStencilOp
    });
    this.dropIndicatorMaterial = planeMaterial;

    // Create plane geometry for circle (0.32 mrad across, open so the target shows through)
    // Calculate at initialFOV so it scales correctly with reticleGroup (FFP behavior)
    const radiusMrad = 0.16;
    const radiusHud = this.mradToHudY(radiusMrad, this.initialFOV);
    const planeSize = radiusHud * 2; // Diameter

    const planeGeom = new THREE.PlaneGeometry(planeSize, planeSize);
    const planeMesh = new THREE.Mesh(planeGeom, planeMaterial);
    planeMesh.renderOrder = this.layer.order + 2;
    planeMesh.frustumCulled = false;

    this.dropIndicatorMesh = planeMesh;
    // Add to reticleGroup so it scales consistently with the rest of the reticle (FFP)
    this.reticleGroup.add(planeMesh);

    // Initial update
    this.updateDropIndicator();
  }

  /**
   * Update the drop indicator position and redraw the circle.
   * Positions the red circle on the vertical crosshair at the predicted drop.
   * Calculates position at initialFOV so it scales correctly with reticleGroup (FFP).
   */
  updateDropIndicator()
  {
    if (!this.dropIndicatorMesh || !this.ballisticsTable || !this.dropIndicatorCanvas || !this.dropIndicatorCtx || !this.dropIndicatorTexture) return;

    const ctx = this.dropIndicatorCtx;
    const canvas = this.dropIndicatorCanvas;

    // Clear canvas with transparent background
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Get dialed elevation angle (not holdover) in mrad
    const dialedElevation_mrad = this.elevationClicks * this.MINOR_CLICK_MRAD;

    // Get drop in mrad for current focal distance at zero elevation
    // The drop table gives drop relative to line of sight at zero elevation
    const dropAtZero_mrad = this.ballisticsTable.getDropForRange(this.focalDistance);

    // When elevation is dialed, the reticle is pointing at a different angle.
    // The drop table assumes zero elevation, so we need to account for the dial offset.
    // If dialed up (positive elevation), the reticle moved up, so drop relative to reticle increases.
    // Formula: drop_relative_to_reticle = drop_at_zero - dialed_elevation
    const dropRelativeToReticle_mrad = dropAtZero_mrad + dialedElevation_mrad;

    // Convert to HUD space at initialFOV (like reticle lines)
    // This ensures the drop indicator scales correctly with reticleGroup (FFP behavior)
    // Drop is negative (bullet drops below line of sight), so indicator goes below crosshair
    const dropHud = this.mradToHudY(dropRelativeToReticle_mrad, this.initialFOV);

    // Position on vertical crosshair (x=0, y=drop)
    // Position is in reticleGroup space, so it will be scaled by reticleGroup.scale
    this.dropIndicatorMesh.position.set(0, dropHud, 0.01);

    // Bright ring with a dark edge, so it reads over grass and paint alike
    ctx.beginPath();
    ctx.arc(canvas.width / 2, canvas.height / 2, canvas.width * 0.36, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(40, 0, 0, 0.8)';
    ctx.lineWidth = 30;
    ctx.stroke();
    ctx.strokeStyle = '#ff2a1c';
    ctx.lineWidth = 20;
    ctx.stroke();

    // Update texture
    this.dropIndicatorTexture.needsUpdate = true;
  }

  zoomIn(factor = 1.1)
  {
    this.setZoomX(this.currentZoomX * factor);
  }

  zoomOut(factor = 1.1)
  {
    this.setZoomX(this.currentZoomX / factor);
  }

  /**
   * Pan scope by explicit yaw/pitch deltas (in radians).
   */
  panBy(deltaYawRad, deltaPitchRad)
  {
    this.yaw = THREE.MathUtils.clamp(this.yaw + deltaYawRad, -this.maxPanAngleRad, this.maxPanAngleRad);
    this.pitch = THREE.MathUtils.clamp(this.pitch + deltaPitchRad, -this.maxPitchDownRad, this.maxPitchUpRad);
    this.updateCameraLookAt();
  }

  // Keyboard control helpers 
  up(deltaRad)
  {
    this.panBy(0, deltaRad);
  }

  down(deltaRad)
  {
    this.panBy(0, -deltaRad);
  }

  left(deltaRad)
  {
    this.panBy(deltaRad, 0);
  }

  right(deltaRad)
  {
    this.panBy(-deltaRad, 0);
  }

  /**
   * Update camera based on key states (called from animation loop)
   * Pan speed scales with FOV (slower when zoomed in)
   */
  updateFromKeys(keyStates, dt)
  {
    const currentFOV = this.getFovDeg();
    const maxFOV = this.getFovForZoomX(this.minZoomX);
    const fovScale = currentFOV / maxFOV; // 1.0 at max zoom out, < 1.0 when zoomed in
    const panSpeed = this.panSpeedBase * fovScale * dt; // Scale with FOV and delta time

    if (keyStates.w) this.up(panSpeed);
    if (keyStates.s) this.down(panSpeed);
    if (keyStates.a) this.left(panSpeed);
    if (keyStates.d) this.right(panSpeed);
  }

  getCamera()
  {
    return this.camera;
  }

  // ===== SCOPE DIAL METHODS =====

  /**
   * Dial scope up (increase elevation - bullet impacts higher)
   * @param {number} clicks - Number of clicks to dial (default 1)
   */
  dialUp(clicks = 1, isMajor = false)
  {
    const clickValue = isMajor ? this.MAJOR_CLICK_MRAD : this.MINOR_CLICK_MRAD;
    const clicksToAdd = Math.round((clicks * clickValue) / this.MINOR_CLICK_MRAD);
    const oldClicks = this.elevationClicks;
    const newClicks = oldClicks + clicksToAdd;
    if (Math.abs(newClicks) <= this.maxDialClicks)
    {
      this.elevationClicks = newClicks;
      // Play click sound if dial actually changed
      if (oldClicks !== newClicks && this.audioManager)
      {
        this.audioManager.playSound('scope_click');
      }
      // Update drop indicator to account for dial change
      if (this.bdcEnabled)
      {
        this.updateDropIndicator();
      }
    }
  }

  /**
   * Dial scope down (decrease elevation - bullet impacts lower)
   * @param {number} clicks - Number of clicks to dial (default 1)
   */
  dialDown(clicks = 1, isMajor = false)
  {
    const clickValue = isMajor ? this.MAJOR_CLICK_MRAD : this.MINOR_CLICK_MRAD;
    const clicksToSubtract = Math.round((clicks * clickValue) / this.MINOR_CLICK_MRAD);
    const oldClicks = this.elevationClicks;
    const newClicks = oldClicks - clicksToSubtract;
    if (Math.abs(newClicks) <= this.maxDialClicks)
    {
      this.elevationClicks = newClicks;
      // Play click sound if dial actually changed
      if (oldClicks !== newClicks && this.audioManager)
      {
        this.audioManager.playSound('scope_click');
      }
      // Update drop indicator to account for dial change
      if (this.bdcEnabled)
      {
        this.updateDropIndicator();
      }
    }
  }

  /**
   * Dial scope left (decrease windage - bullet impacts left)
   * @param {number} clicks - Number of clicks to dial (default 1)
   */
  dialLeft(clicks = 1, isMajor = false)
  {
    const clickValue = isMajor ? this.MAJOR_CLICK_MRAD : this.MINOR_CLICK_MRAD;
    const clicksToAdd = Math.round((clicks * clickValue) / this.MINOR_CLICK_MRAD);
    const oldClicks = this.windageClicks;
    const newClicks = oldClicks + clicksToAdd;
    if (Math.abs(newClicks) <= this.maxDialClicks)
    {
      this.windageClicks = newClicks;
      // Play click sound if dial actually changed
      if (oldClicks !== newClicks && this.audioManager)
      {
        this.audioManager.playSound('scope_click');
      }
    }
  }

  /**
   * Dial scope right (increase windage - bullet impacts right)
   * @param {number} clicks - Number of clicks to dial (default 1)
   */
  dialRight(clicks = 1, isMajor = false)
  {
    const clickValue = isMajor ? this.MAJOR_CLICK_MRAD : this.MINOR_CLICK_MRAD;
    const clicksToSubtract = Math.round((clicks * clickValue) / this.MINOR_CLICK_MRAD);
    const oldClicks = this.windageClicks;
    const newClicks = oldClicks - clicksToSubtract;
    if (Math.abs(newClicks) <= this.maxDialClicks)
    {
      this.windageClicks = newClicks;
      // Play click sound if dial actually changed
      if (oldClicks !== newClicks && this.audioManager)
      {
        this.audioManager.playSound('scope_click');
      }
    }
  }

  /**
   * Convert MRAD to display units (MRAD or MOA)
   * @param {number} mrad Value in MRAD
   * @returns {number} Value in display units
   */
  mradToDisplayUnits(mrad)
  {
    if (this.scopeType === 'moa')
    {
      return btk.Conversions.mradToMoa(mrad); // Convert to MOA
    }
    return mrad; // Keep as MRAD
  }

  /**
   * Get display units label
   * @returns {string} 'MOA' or 'MRAD'
   */
  getDisplayUnitsLabel()
  {
    return this.scopeType === 'moa' ? 'MOA' : 'MRAD';
  }

  /**
   * Reset dial to zero
   */
  resetDial()
  {
    const hadElevation = this.elevationClicks !== 0;
    const hadWindage = this.windageClicks !== 0;
    this.elevationClicks = 0;
    this.windageClicks = 0;
    // Play click sound if dial was actually reset (was non-zero)
    if ((hadElevation || hadWindage) && this.audioManager)
    {
      this.audioManager.playSound('scope_click');
    }
    // Update drop indicator to account for dial reset
    if (this.bdcEnabled)
    {
      this.updateDropIndicator();
    }
  }

  /**
   * Get current dial position in MRAD
   * @returns {Object} {elevation: number, windage: number} in MRAD
   */
  getDialPositionMRAD()
  {
    return {
      elevation: this.elevationClicks * this.MINOR_CLICK_MRAD,
      windage: this.windageClicks * this.MINOR_CLICK_MRAD
    };
  }

  /**
   * Get current hold position in MRAD
   * @returns {Object} {elevation: number, windage: number} in MRAD
   */
  getHoldPositionMRAD()
  {
    return {
      elevation: this.pitch * 1000,
      windage: this.yaw * 1000
    };
  }

  /**
   * Get current total angle in MRAD
   * @returns {Object} {elevation: number, windage: number} in MRAD
   */
  getTotalAngleMRAD()
  {
    const dialElevation = this.elevationClicks * this.MINOR_CLICK_MRAD;
    const dialWindage = this.windageClicks * this.MINOR_CLICK_MRAD;
    return {
      elevation: dialElevation + this.pitch * 1000,
      windage: dialWindage + this.yaw * 1000
    };
  }


  // ===== LIVE TOGGLE SETTERS =====

  /**
   * Set what one click and one reticle mark are worth.
   * @param {string} scopeType - 'mrad' or 'moa'
   */
  setUnits(scopeType)
  {
    this.scopeType = scopeType;

    // Dial click increments (stored internally in MRAD)
    if (this.scopeType === 'moa')
    {
      this.MINOR_CLICK_MRAD = btk.Conversions.moaToMrad(0.25); // 0.25 MOA
      this.MAJOR_CLICK_MRAD = btk.Conversions.moaToMrad(1.0); // 1.0 MOA (shift key)
    }
    else
    {
      this.MINOR_CLICK_MRAD = 0.1; // 0.1 MRAD
      this.MAJOR_CLICK_MRAD = 1.0; // 1.0 MRAD
    }

    // Reticle tick spacing (stored internally in MRAD)
    if (this.scopeType === 'moa')
    {
      this.MINOR_TICK_MRAD = btk.Conversions.moaToMrad(2.0);
      this.MAJOR_TICK_MRAD = btk.Conversions.moaToMrad(4.0);
    }
    else
    {
      this.MINOR_TICK_MRAD = 0.5; // 0.5 MRAD
      this.MAJOR_TICK_MRAD = 1.0; // 1.0 MRAD
    }

    this.maxDialClicks = Math.floor(this.maxDialMRAD / this.MINOR_CLICK_MRAD);
  }

  /**
   * Swap the reticle and dials at runtime. What is dialed stays, to the nearest click.
   * @param {string} scopeType - 'mrad' or 'moa'
   */
  setScopeType(scopeType)
  {
    const dialed = this.getDialPositionMRAD();
    this.setUnits(scopeType);
    const clicks = mrad => THREE.MathUtils.clamp(Math.round(mrad / this.MINOR_CLICK_MRAD), -this.maxDialClicks, this.maxDialClicks);
    this.elevationClicks = clicks(dialed.elevation);
    this.windageClicks = clicks(dialed.windage);

    const old = this.reticle,
      oldTexture = this.dropIndicatorTexture;
    this.createReticle(); // Before the old one goes, so they share shaders
    this.parts.splice(this.parts.indexOf(old.group), 1);
    this.disposePart(old.group);
    old.dispose();
    oldTexture?.dispose();
  }

  /** @param {Object} windGenerator - BTK WindGenerator */
  setWindGenerator(windGenerator)
  {
    this.windGenerator = windGenerator;
    this.optics.windGenerator = windGenerator;
  }

  /** @param {BallisticsTable} ballisticsTable - For the drop indicator */
  setBallisticsTable(ballisticsTable)
  {
    this.ballisticsTable = ballisticsTable;
    this.updateDropIndicator();
  }

  /**
   * Enable/disable optical effects (mirage and focus blur) at runtime.
   */
  setOpticalEffectsEnabled(enabled)
  {
    if (this.flyCamActive) this.preFlyCamState.opticalEffectsEnabled = enabled; // Applied after the flight
    else this.opticalEffectsEnabled = enabled;
  }

  /**
   * Enable/disable range finder readout at runtime.
   */
  setRangeFinderEnabled(enabled)
  {
    this.rangeFinderEnabled = enabled;
    if (this.focalDistanceMesh && !this.flyCamActive)
    {
      this.focalDistanceMesh.visible = enabled;
    }
  }

  /**
   * Enable/disable BDC drop indicator at runtime.
   * Only meaningful for the rifle scope (which has a ballistics table).
   */
  setBdcEnabled(enabled)
  {
    this.bdcEnabled = enabled;
    if (this.dropIndicatorMesh && !this.flyCamActive)
    {
      this.dropIndicatorMesh.visible = enabled;
      if (enabled)
      {
        this.updateDropIndicator();
      }
    }
  }

  // ===== FLY WITH BULLET =====

  /**
   * Enter fly-cam mode: hide reticle and overlays, suppress recoil, drop the
   * camera near plane so the bullet stays visible up close, and temporarily
   * disable optical effects (focus means nothing when riding behind a bullet).
   */
  enterFlyCam()
  {
    if (this.flyCamActive) return;
    this.flyCamActive = true;

    this.preFlyCamState = {
      reticleVisible: this.reticleGroup ? this.reticleGroup.visible : true,
      cameraNear: this.camera ? this.camera.near : Config.CAMERA_NEAR_PLANE,
      opticalEffectsEnabled: this.opticalEffectsEnabled
    };

    if (this.reticleGroup) this.reticleGroup.visible = false;
    if (this.focalDistanceMesh) this.focalDistanceMesh.visible = false;
    if (this.dropIndicatorMesh) this.dropIndicatorMesh.visible = false;

    if (this.camera)
    {
      this.camera.near = 0.4; // meters, so the bullet ahead of the camera renders
      this.camera.fov = 10; // Wide-ish chase view; reticle is hidden so zoom/FFP scaling does not matter
      this.camera.updateProjectionMatrix();
    }
    this.opticalEffectsEnabled = false;

    this.cancelRecoilTransition();
  }

  /**
   * Exit fly-cam mode: restore overlay visibility, near plane, optical
   * effects flag, and the camera pose (position + up + look-at) based on the
   * scope's logical yaw/pitch/cameraPosition. setFlyCamPose() overwrote all
   * three of those camera fields; updateCameraLookAt() alone only sets the
   * look-at direction, so we must reset position and up here too.
   */
  exitFlyCam()
  {
    if (!this.flyCamActive) return;
    this.flyCamActive = false;

    const saved = this.preFlyCamState;

    if (this.reticleGroup)
    {
      this.reticleGroup.visible = saved ? saved.reticleVisible : true;
    }
    if (this.focalDistanceMesh)
    {
      this.focalDistanceMesh.visible = this.rangeFinderEnabled;
    }
    if (this.dropIndicatorMesh)
    {
      this.dropIndicatorMesh.visible = this.bdcEnabled;
    }

    if (this.camera)
    {
      if (saved)
      {
        this.camera.near = saved.cameraNear;
      }
      this.camera.fov = this.currentFOV; // The zoom may have changed on the way
      this.camera.position.set(
        this.cameraPosition.x,
        this.cameraPosition.y,
        this.cameraPosition.z
      );
      this.camera.up.set(0, 1, 0);
      this.camera.updateProjectionMatrix();
      this.updateCameraLookAt();
    }
    if (saved)
    {
      this.opticalEffectsEnabled = saved.opticalEffectsEnabled;
    }
    this.preFlyCamState = null;
  }

  /**
   * Position the scope camera externally (used by fly-cam mode).
   * @param {{x:number,y:number,z:number}} camPos - Camera position in meters
   * @param {{x:number,y:number,z:number}} lookAt - World-space point to look at (meters)
   */
  setFlyCamPose(camPos, lookAt)
  {
    if (!this.camera) return;
    this.camera.position.set(camPos.x, camPos.y, camPos.z);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(lookAt.x, lookAt.y, lookAt.z);
  }

  /**
   * Draw this scope's 3D picture. The glass and reticle go straight onto the page later.
   * @param {number} dt - Seconds since the last frame
   */
  render(dt = 0)
  {
    // Apply recoil boost -> settle transition (aim is updated directly).
    // Skipped during fly-cam so the external camera placement stays put.
    if (!this.flyCamActive)
    {
      this.applyRecoilTransition(dt);
    }

    // Follow changes in size
    const size = this.getRenderSize();
    if (this.sceneRenderTarget.width !== size)
    {
      this.sceneRenderTarget.setSize(size, size);
      this.updateReticleScale(); // Line widths depend on the pixel count
    }

    // Update camera look-at (applies recoil offsets if active).
    // Skipped during fly-cam: camera pose is set externally each frame.
    if (!this.flyCamActive)
    {
      this.updateCameraLookAt();
    }

    this.camera.updateMatrixWorld();

    // Only the grass this scope can see gets drawn
    this.landscape.vegetation.prepareView(this.camera, THREE.MathUtils.degToRad(this.camera.fov));

    this.renderer.setRenderTarget(this.sceneRenderTarget);
    this.renderer.clear();
    if (this.renderStats)
    {
      this.renderStats.render(this.renderer, this.scene, this.camera, 'Scope');
    }
    else
    {
      this.renderer.render(this.scene, this.camera);
    }
    this.renderer.setRenderTarget(null);
    // Without this, NVIDIA drivers on EGL now and then skip drawing the picture onto the page
    this.renderer.getContext().flush();

    // Set up mirage, focus blur, trace and exposure for this view
    this.optics.update(this.camera,
    {
      focus: this.focalDistance,
      effects: this.opticalEffectsEnabled,
      chase: this.flyCamActive,
      pixels: size
    }, dt);
  }

  /**
   * Create focal distance text display in bottom right of reticle
   */
  createFocalDistanceText()
  {
    // Create canvas for text rendering (larger for digital display)
    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    this.focalDistanceCanvas = canvas;

    const ctx = canvas.getContext('2d');
    this.focalDistanceCtx = ctx;

    // Create texture from canvas
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    this.focalDistanceTexture = texture;

    // Create plane geometry material (more reliable than sprite in orthographic view)
    const planeMaterial = new THREE.MeshBasicMaterial(
    {
      map: texture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      stencilWrite: true,
      stencilRef: this.layer.stencil,
      stencilFunc: THREE.EqualStencilFunc,
      stencilZPass: THREE.KeepStencilOp
    });

    // Create plane geometry for text
    // Size matches canvas aspect ratio (640x160 = 4:1)
    const planeGeometry = new THREE.PlaneGeometry(0.6, 0.15);
    const textMesh = new THREE.Mesh(planeGeometry, planeMaterial);
    // Position in bottom right of reticle (reticle space is -1 to 1, unit circle radius = 1.0)
    // Position at (0.5, -0.5) to ensure it's well within the circle: sqrt(0.5^2 + 0.5^2) ≈ 0.71 < 1.0
    textMesh.position.set(0.5, -0.5, 0);
    this.addPart(textMesh, 3);
    this.focalDistanceMesh = textMesh;

    // Initial update
    this.updateFocalDistanceText();
  }

  /**
   * Update the focal distance text display
   */
  updateFocalDistanceText()
  {
    if (!this.focalDistanceCanvas || !this.focalDistanceCtx || !this.focalDistanceTexture)
    {
      return;
    }

    const ctx = this.focalDistanceCtx;
    const canvas = this.focalDistanceCanvas;

    // Clear canvas with transparent background
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Convert focal distance from meters to yards
    const focalYards = btk.Conversions.metersToYards(this.focalDistance);

    const text = `${Math.round(focalYards)} yd`;

    // Red illuminated readout with a dark halo, so it reads over grass and sky alike
    ctx.font = '600 72px system-ui, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.shadowBlur = 14;
    ctx.shadowColor = 'rgba(0, 0, 0, 0.9)';
    ctx.fillStyle = '#ff3b2f';
    for (let pass = 0; pass < 2; pass++) ctx.fillText(text, canvas.width - 24, canvas.height / 2);
    ctx.shadowBlur = 0;

    // Update texture
    this.focalDistanceTexture.needsUpdate = true;
  }

  /**
   * Set the focal distance (in meters)
   * @param {number} meters - Focal distance in meters
   */
  setFocalDistance(meters)
  {
    this.focalDistance = meters;
    // The optics pass picks this up on the next frame
    // Update the text display
    this.updateFocalDistanceText();
    // Update drop indicator position
    this.updateDropIndicator();
  }

  disposePart(part)
  {
    this.layer.group.remove(part);
    part.traverse((object) =>
    {
      if (object.geometry) object.geometry.dispose();
      if (object.material) object.material.dispose();
    });
  }

  dispose()
  {
    this.sceneRenderTarget.dispose();
    this.depthTexture.dispose();
    this.reticle.dispose();

    for (const part of this.parts)
    {
      this.disposePart(part);
    }
    this.focalDistanceTexture?.dispose();
    this.dropIndicatorTexture?.dispose();
    // Note: renderer is owned by CompositionRenderer, don't dispose it here
  }
}