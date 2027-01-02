/**
 * Scope - Self-contained scope class that handles rendering, movement, and zoom
 * Each scope owns its render target, camera, and composition meshes
 */

import * as THREE from 'three';
import
{
  MirageEffect
}
from './mirage.js';
import
{
  sampleWindAtThreeJsPosition
}
from '../core/btk.js';
import
{
  VirtualCoordinates as VC
}
from '../core/virtual-coords.js';
import { finishPicture } from './light.js';
import { WakePass } from './trace.js';

/**
 * Reticle color choices. Values are raw framebuffer RGB (0..1): the reticle is
 * drawn by a ShaderMaterial that writes gl_FragColor directly, with no tone
 * mapping or color-space conversion on the way out, so these are literally what
 * lands on screen. DullRed is the long-standing default.
 */
export const RETICLE_COLORS = {
  Grey: [0.7, 0.7, 0.7],
  DullRed: [0.8, 0.0, 0.0],
  BrightRed: [1.0, 0.0, 0.0],
  BrightGreen: [0.0, 1.0, 0.0],
  BrightYellow: [1.0, 1.0, 0.0]
};

export const DEFAULT_RETICLE_COLOR = 'DullRed';

const isReticleColor = (name) => Object.prototype.hasOwnProperty.call(RETICLE_COLORS, name);

const reticleRGB = (name) => (isReticleColor(name) ? RETICLE_COLORS[name] : RETICLE_COLORS[DEFAULT_RETICLE_COLOR]);

/** The reticle color as a CSS color, for the canvas-drawn dial readout. */
const reticleCSS = (name) => `rgb(${reticleRGB(name).map((c) => Math.round(c * 255)).join(', ')})`;

export class Scope
{
  constructor(config)
  {
    // Store configuration
    this.scene = config.scene;
    this.renderer = config.renderer;
    this.compositionScene = config.compositionScene;
    this.canvasWidth = config.canvasWidth;
    this.canvasHeight = config.canvasHeight;
    this.rangeDistance = config.rangeDistance;
    this.reticle = config.reticle || false;
    this.focalPlane = config.focalPlane || 'SFP'; // 'FFP' or 'SFP'
    this.reticleColor = isReticleColor(config.reticleColor) ? config.reticleColor : DEFAULT_RETICLE_COLOR;
    this.maxDialMOA = config.maxDialMOA || 10; // Maximum dial adjustment in MOA (±10 MOA default)
    this.quality = config.quality; // A preset from graphics-presets.js
    this.environment = config.environment;

    // FOV limits
    this.minFOV = config.minFOV;
    this.maxFOV = config.maxFOV;
    this.currentFOV = config.initialFOV;
    this.initialFOV = config.initialFOV; // Store for SFP MOA calibration

    // State
    this.yaw = 0;
    this.pitch = 0;
    this.lookAtBase = config.initialLookAt ||
    {
      x: 0,
      y: config.cameraPosition.y,
      z: -config.rangeDistance
    };

    // Zero offset tracking (dial adjustments in MOA)
    this.zeroOffsetYaw = 0; // Horizontal dial (L/R)
    this.zeroOffsetPitch = 0; // Vertical dial (U/D)

    // Recoil effect state. Recoil kicks the aim (yaw/pitch) on fire and settles
    // to a residual offset the shooter must correct, same model as Steel Sim.
    this.recoilPreset = config.recoilPreset || 'None';
    this.recoilT = Infinity; // time since trigger (Infinity = inactive)
    this.recoilAppliedYaw = 0;   // recoil offset currently applied this shot (rad)
    this.recoilAppliedPitch = 0;
    this.recoilBoostYaw = 0;     // initial kick offset (rad)
    this.recoilBoostPitch = 0;
    this.recoilSettleYaw = 0;    // residual offset after settle (rad)
    this.recoilSettlePitch = 0;

    // Render statistics tracking (optional)
    this.renderStats = config.renderStats || null;

    // Calculate scope size and position in virtual coordinates
    // Scope size is based on available virtual space minus margins
    const availableWidth = VC.WIDTH - (VC.MARGIN_SMALL * 2);
    const availableHeight = VC.HEIGHT - (VC.MARGIN_SMALL * 2);
    const maxScopeSize = Math.min(availableWidth, availableHeight);
    this.scopeSizeVirtual = maxScopeSize * config.sizeFraction; // Size in virtual units

    // Calculate render target size in pixels based on canvas dimensions
    // Use canvas height to determine pixel density
    const pixelsPerVirtualUnit = this.canvasHeight / VC.HEIGHT;
    const renderSize = Math.floor(this.scopeSizeVirtual * pixelsPerVirtualUnit * this.quality.scopeScale);

    // Position in virtual coordinates based on config
    if (config.position === 'bottom-left')
    {
      this.scopeX = VC.fromLeft(VC.MARGIN_SMALL + this.scopeSizeVirtual / 2);
      this.scopeY = VC.fromBottom(VC.MARGIN_SMALL + this.scopeSizeVirtual / 2);
    }
    else if (config.position === 'bottom-right')
    {
      this.scopeX = VC.fromRight(VC.MARGIN_SMALL + this.scopeSizeVirtual / 2);
      this.scopeY = VC.fromBottom(VC.MARGIN_SMALL + this.scopeSizeVirtual / 2);
    }

    // Create Three.js resources
    this.createRenderTarget(renderSize);
    this.createCamera(config.cameraPosition);
    this.createViewMesh();
    this.createCrosshair();

    // Create scope dial display (only for rifle scope with reticle)
    if (this.reticle)
    {
      this.createScopeDialDisplay();
    }

    // Mirage strength multiplier (0 = disabled). When disabled, render() skips
    // the mirage pass entirely and shows the scene as it is.
    this.mirageIntensity = config.mirageIntensity ?? 1.0;
    this.mirageEnabled = this.mirageIntensity > 0;
    this.mirageEffect = new MirageEffect(this.renderer, this.mirageIntensity);
    this.wakePass = new WakePass(this.renderer);
  }

  /**
   * Create WebGL render targets for this scope: the scene as it is, as seen through mirage, and with
   * a bullet's wake in front.
   * Half float keeps the light linear and unclipped until finishPicture() sets the exposure.
   */
  createRenderTarget(size)
  {
    const options = {
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      format: THREE.RGBAFormat,
      type: THREE.HalfFloatType
    };
    this.sceneTarget = new THREE.WebGLRenderTarget(size, size,
    {
      ...options,
      samples: this.quality.msaaSamples
    });
    this.mirageTarget = new THREE.WebGLRenderTarget(size, size,
    {
      ...options,
      depthBuffer: false
    });
    this.wakeTarget = new THREE.WebGLRenderTarget(size, size,
    {
      ...options,
      depthBuffer: false
    });
  }

  /**
   * Create perspective camera for this scope
   */
  createCamera(cameraPosition)
  {
    this.camera = new THREE.PerspectiveCamera(this.currentFOV, 1.0, 1, 12000);
    this.camera.position.set(cameraPosition.x, cameraPosition.y, cameraPosition.z);
    this.camera.up.set(0, 1, 0);
    this.updateCamera();
  }

  /**
   * Create circular mask texture for scope overlay
   */
  createCircularMaskTexture(size)
  {
    const maskCanvas = document.createElement('canvas');
    maskCanvas.width = size;
    maskCanvas.height = size;
    const maskCtx = maskCanvas.getContext('2d');

    const cx = size / 2;
    const cy = size / 2;
    const r = size / 2 - 5;

    maskCtx.fillStyle = 'black';
    maskCtx.fillRect(0, 0, size, size);

    maskCtx.fillStyle = 'white';
    maskCtx.beginPath();
    maskCtx.arc(cx, cy, r, 0, Math.PI * 2);
    maskCtx.fill();

    return new THREE.CanvasTexture(maskCanvas);
  }

  /**
   * Create view mesh for composition scene
   */
  createViewMesh()
  {
    // Use virtual size and position
    const size = this.scopeSizeVirtual;
    const x = this.scopeX;
    const y = this.scopeY;

    // Create circular mask texture (still uses pixel size for texture resolution)
    const pixelsPerVirtualUnit = this.canvasHeight / VC.HEIGHT;
    const maskSizePixels = Math.floor(size * pixelsPerVirtualUnit);
    this.maskTexture = this.createCircularMaskTexture(maskSizePixels);

    // Create scope view mesh using virtual coordinates
    const geometry = new THREE.PlaneGeometry(size, size);
    const material = finishPicture(new THREE.MeshBasicMaterial(
    {
      map: this.sceneTarget.texture,
      alphaMap: this.maskTexture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false
    }), true);

    this.viewMesh = new THREE.Mesh(geometry, material);
    // Position already in virtual coordinates (centered on scope)
    this.viewMesh.position.set(x, y, 1);
    this.viewMesh.renderOrder = 1;
    this.viewMesh.frustumCulled = false;

    this.compositionScene.add(this.viewMesh);
  }

  /**
   * Create crosshair overlay with shader-based rendering
   */
  createCrosshair()
  {
    // Use virtual size and position
    const scopeSize = this.scopeSizeVirtual;
    const x = this.scopeX;
    const y = this.scopeY;

    const geometry = new THREE.PlaneGeometry(scopeSize, scopeSize);

    // Shader-based rendering for both scopes (with or without reticle)
    const material = new THREE.ShaderMaterial(
    {
      uniforms:
      {
        fov:
        {
          value: this.currentFOV
        },
        reticleFOV:
        {
          value: this.focalPlane === 'FFP' ? this.currentFOV : this.initialFOV
        }, // FFP uses current, SFP uses initial
        scopeRadius:
        {
          value: 0.492
        }, // (512 - 8) / 1024
        hasReticle:
        {
          value: this.reticle ? 1.0 : 0.0
        },
        reticleColor:
        {
          value: new THREE.Vector3(...reticleRGB(this.reticleColor))
        }
      },
      vertexShader: `
        varying vec2 vUv;
        
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float fov;
        uniform float reticleFOV; // For reticle scaling: current FOV for FFP, initial FOV for SFP
        uniform float scopeRadius;
        uniform float hasReticle;
        uniform vec3 reticleColor; // player's choice, see RETICLE_COLORS

        varying vec2 vUv;

        const vec3 borderColor = vec3(0.0, 0.0, 0.0);
        
        void main() {
          // Convert UV to centered coordinates (-0.5 to 0.5)
          vec2 centered = vUv - 0.5;
          float dist = length(centered);
          
          // Antialiasing width (about 1.5 pixels in normalized coords)
          float aaWidth = 0.0015;
          
          // Discard pixels outside the scope circle with smooth edge
          if (dist > scopeRadius + aaWidth) {
            discard;
          }
          
          // Calculate MOA per normalized unit using reticleFOV
          // FFP: reticleFOV = current FOV (reticle scales with zoom)
          // SFP: reticleFOV = initial FOV (reticle stays fixed, calibrated to initial zoom)
          float moaPerUnit = reticleFOV * 60.0;
          
          // Line thickness in MOA (constant angular size for FFP, fixed pixels for SFP)
          float mainLineThicknessMOA = 0.05; // 0.05 MOA line thickness
          float tickThicknessMOA = 0.03; // 0.03 MOA tick thickness
          
          // Convert MOA thickness to normalized coordinates
          // FFP: scales with zoom (thinner when zoomed out, thicker when zoomed in)
          // SFP: stays fixed pixel size (moaPerUnit constant at initial value)
          float mainLineThickness = mainLineThicknessMOA / moaPerUnit;
          float tickThickness = tickThicknessMOA / moaPerUnit;
          
          // Tick mark lengths in MOA (constant angular size)
          float majorTickLengthMOA = 0.75; // 0.75 MOA
          float minorTickLengthMOA = 0.375; // 0.375 MOA
          
          // Convert MOA to normalized coords using reticleFOV
          // FFP: scales with zoom (moaPerUnit changes)
          // SFP: stays fixed (moaPerUnit constant at initial value)
          float majorTickLength = majorTickLengthMOA / moaPerUnit;
          float minorTickLength = minorTickLengthMOA / moaPerUnit;
          
          // Calculate border dimensions first (needed for clipping)
          float borderWidth = 0.008; // ~8 pixels at 1024 resolution
          float borderInner = scopeRadius - borderWidth;
          
          // === RETICLE DRAWING (only if hasReticle == 1.0) ===
          vec4 finalColor = vec4(0.0, 0.0, 0.0, 0.0);
          
          if (hasReticle > 0.5) {
            // Main crosshair lines with antialiasing
            float distToHorizontal = abs(centered.y);
            float distToVertical = abs(centered.x);
            
            float horizontalAlpha = smoothstep(mainLineThickness + aaWidth, mainLineThickness - aaWidth, distToHorizontal);
            float verticalAlpha = smoothstep(mainLineThickness + aaWidth, mainLineThickness - aaWidth, distToVertical);
            float crosshairAlpha = max(horizontalAlpha, verticalAlpha);
            
            // Clip crosshair at inner edge of black border
            if (dist > borderInner) {
              crosshairAlpha = 0.0;
            }
            
            if (crosshairAlpha > 0.01) {
              finalColor = vec4(reticleColor, crosshairAlpha);
            }
          }
          
          // Draw tick marks with antialiasing at 1 MOA intervals (if no crosshair drawn yet)
          if (finalColor.a < 0.01 && hasReticle > 0.5) {
            // Check for tick marks on horizontal line (vertical ticks)
            // Detection area must be larger than the longest tick
            float tickDetectionArea = max(majorTickLength * 1.2, 0.01);
            if (abs(centered.y) < tickDetectionArea) {
              float moaPos = centered.x * moaPerUnit;
              float nearestMoa = floor(moaPos + 0.5);
              float distToTick = abs(moaPos - nearestMoa);
              float distToTickNorm = distToTick / moaPerUnit;
              
              float tickAlpha = smoothstep(tickThickness + aaWidth, tickThickness - aaWidth, distToTickNorm);
              
              if (tickAlpha > 0.01 && abs(nearestMoa) > 0.5) {
                // Major tick every 2 MOA, minor tick every 1 MOA
                bool isMajorTick = mod(abs(nearestMoa), 2.0) < 0.1;
                float tickLength = isMajorTick ? majorTickLength : minorTickLength;
                
                // Use proportional antialiasing width (10% of tick length)
                float tickAA = tickLength * 0.1;
                
                // Tick is visible from center (0) to tickLength, with smooth fade at the end
                float lengthAlpha = 1.0 - smoothstep(tickLength - tickAA, tickLength + tickAA, abs(centered.y));
                
                float tickFinalAlpha = tickAlpha * lengthAlpha;
                
                if (tickFinalAlpha > 0.01) {
                  finalColor = vec4(reticleColor, tickFinalAlpha);
                }
              }
            }
            
            // Check for tick marks on vertical line (horizontal ticks)
            if (finalColor.a < 0.01 && abs(centered.x) < tickDetectionArea) {
              float moaPos = centered.y * moaPerUnit;
              float nearestMoa = floor(moaPos + 0.5);
              float distToTick = abs(moaPos - nearestMoa);
              float distToTickNorm = distToTick / moaPerUnit;
              
              float tickAlpha = smoothstep(tickThickness + aaWidth, tickThickness - aaWidth, distToTickNorm);
              
              if (tickAlpha > 0.01 && abs(nearestMoa) > 0.5) {
                // Major tick every 2 MOA, minor tick every 1 MOA
                bool isMajorTick = mod(abs(nearestMoa), 2.0) < 0.1;
                float tickLength = isMajorTick ? majorTickLength : minorTickLength;
                
                // Use proportional antialiasing width (10% of tick length)
                float tickAA = tickLength * 0.1;
                
                // Tick is visible from center (0) to tickLength, with smooth fade at the end
                float lengthAlpha = 1.0 - smoothstep(tickLength - tickAA, tickLength + tickAA, abs(centered.x));
                
                float tickFinalAlpha = tickAlpha * lengthAlpha;
                
                if (tickFinalAlpha > 0.01) {
                  finalColor = vec4(reticleColor, tickFinalAlpha);
                }
              }
            }
          }
          
          // Draw black circular border with smooth antialiasing (drawn last, on top)
          // borderWidth and borderInner already calculated above
          
          // Smooth transition at outer edge
          float outerAlpha = smoothstep(scopeRadius + aaWidth, scopeRadius - aaWidth, dist);
          
          // Smooth transition at inner edge
          float innerAlpha = smoothstep(borderInner - aaWidth, borderInner + aaWidth, dist);
          
          // Border is visible between inner and outer radius
          float borderAlpha = innerAlpha * outerAlpha;
          
          if (borderAlpha > 0.01) {
            // Border covers everything (blend on top)
            finalColor = mix(finalColor, vec4(borderColor, 1.0), borderAlpha);
          }
          
          // Output final color
          gl_FragColor = finalColor;
        }
      `,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false
    });

    this.crosshairMesh = new THREE.Mesh(geometry, material);
    // Position already in virtual coordinates (centered on scope)
    this.crosshairMesh.position.set(x, y, 2);
    this.crosshairMesh.renderOrder = 2;
    this.crosshairMesh.frustumCulled = false;

    this.compositionScene.add(this.crosshairMesh);
  }

  /**
   * Create scope dial display (positioned in lower right corner outside scope circle)
   */
  createScopeDialDisplay()
  {
    // Use virtual size and position
    const scopeSize = this.scopeSizeVirtual;
    const x = this.scopeX;
    const y = this.scopeY;

    // Create canvas for text rendering
    const canvas = document.createElement('canvas');
    canvas.width = 320;
    canvas.height = 128;
    this.scopeDialCanvas = canvas;

    // Create texture from canvas
    const texture = new THREE.CanvasTexture(canvas);
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    this.scopeDialTexture = texture;

    // Create mesh for dial display using virtual coordinates
    // Position in lower right corner of viewport
    const displayWidth = 25; // Virtual units (increased from 20)
    const displayHeight = 10; // Virtual units (increased from 8)
    const geometry = new THREE.PlaneGeometry(displayWidth, displayHeight);
    const material = new THREE.MeshBasicMaterial(
    {
      map: texture,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false
    });

    this.scopeDialMesh = new THREE.Mesh(geometry, material);
    // Position in absolute lower right corner of the viewport using virtual coords
    const offsetX = VC.fromRight(displayWidth / 2 + VC.MARGIN_SMALL);
    const offsetY = VC.fromBottom(displayHeight / 2 + VC.MARGIN_SMALL);
    this.scopeDialMesh.position.set(offsetX, offsetY, 2);
    this.scopeDialMesh.renderOrder = 3; // Render after crosshair (2)
    this.scopeDialMesh.frustumCulled = false;

    this.compositionScene.add(this.scopeDialMesh);

    // Initialize with 0-0
    this.updateScopeDialDisplay();
  }

  /**
   * Update scope dial display with current zero offset
   */
  updateScopeDialDisplay()
  {
    if (!this.scopeDialCanvas) return;

    const ctx = this.scopeDialCanvas.getContext('2d');
    const canvas = this.scopeDialCanvas;

    // Get dial position
    const dialPos = this.getDialPosition();
    const vertical = dialPos.vertical;
    const horizontal = dialPos.horizontal;

    // Clear canvas (transparent background, no box)
    ctx.clearRect(0, 0, canvas.width, canvas.height);

    // Format elevation and windage - always show both with 3 decimals and direction
    // Note: negative pitch = dial up (U), positive pitch = dial down (D)
    // Note: negative yaw = dial right (R), positive yaw = dial left (L)
    // For zero, arbitrarily show as "up" and "right" (U/R)
    const vStr = `${Math.abs(vertical).toFixed(3)}${vertical <= 0 ? 'U' : 'D'}`;
    const hStr = `${Math.abs(horizontal).toFixed(3)}${horizontal <= 0 ? 'R' : 'L'}`;

    // Draw text in the reticle color - elevation on top, windage below
    ctx.font = 'bold 36px monospace';
    ctx.fillStyle = reticleCSS(this.reticleColor);
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    // Draw elevation on top, windage below (right-aligned with padding)
    const textX = canvas.width - 10; // 10px padding from right edge
    ctx.fillText(vStr, textX, canvas.height / 2 - 28);
    ctx.fillText(hStr, textX, canvas.height / 2 + 28);

    // Update texture
    if (this.scopeDialTexture)
    {
      this.scopeDialTexture.needsUpdate = true;
    }
  }

  /**
   * Update camera FOV and look-at based on current state
   */
  updateCamera()
  {
    this.camera.fov = this.currentFOV;

    // Update reticle shader uniforms
    if (this.crosshairMesh?.material?.uniforms)
    {
      const uniforms = this.crosshairMesh.material.uniforms;
      uniforms.fov.value = this.currentFOV;
      uniforms.reticleFOV.value = this.focalPlane === 'FFP' ? this.currentFOV : this.initialFOV;
    }

    // Calculate look-at target with yaw/pitch offsets + zero offset
    const totalYaw = this.yaw + this.zeroOffsetYaw;
    const totalPitch = this.pitch + this.zeroOffsetPitch;
    const lookX = this.lookAtBase.x + this.rangeDistance * Math.tan(totalYaw);
    const lookY = this.lookAtBase.y + this.rangeDistance * Math.tan(totalPitch);
    const lookZ = this.lookAtBase.z;

    this.camera.lookAt(lookX, lookY, lookZ);

    // Nothing in the picture is nearer than the grass at its lower edge. Starting there leaves
    // the depth buffer enough precision at the targets.
    const down = THREE.MathUtils.degToRad(this.currentFOV) * 0.75 - Math.atan2(lookY - this.camera.position.y, this.camera.position.z - lookZ);
    this.camera.near = THREE.MathUtils.clamp(0.7 / Math.max(down, 0.01), 0.5, 40);
    this.camera.updateProjectionMatrix();
  }

  /**
   * Move scope left by MOA increment
   */
  left(moaIncrement)
  {
    const radians = moaIncrement * (Math.PI / 180) / 60;
    this.yaw -= radians;
  }

  /**
   * Move scope right by MOA increment
   */
  right(moaIncrement)
  {
    const radians = moaIncrement * (Math.PI / 180) / 60;
    this.yaw += radians;
  }

  /**
   * Move scope up by MOA increment
   */
  up(moaIncrement)
  {
    const radians = moaIncrement * (Math.PI / 180) / 60;
    this.pitch += radians;
  }

  /**
   * Move scope down by MOA increment
   */
  down(moaIncrement)
  {
    const radians = moaIncrement * (Math.PI / 180) / 60;
    this.pitch -= radians;
  }

  // ===== RECOIL =====
  // On fire, the aim rises by boostDeg over RISE_TIME, then eases back to a
  // residual settleDeg the shooter must dial/hold out. The rise (rather than an
  // instant snap) means the shot reads first and the muzzle climbs after it,
  // like a real rifle. Applied to the aim (yaw/pitch), not the reticle, and only
  // after the shot is fired so its ballistics are unaffected.
  static RECOIL_RISE_TIME_S = 0.07;   // shot → peak kick
  static RECOIL_SETTLE_TIME_S = 0.22; // peak → residual
  static RECOIL_PRESETS = {
    None: null,
    Light: { boostDeg: 0.025, settleDeg: 0.005 },
    Medium: { boostDeg: 0.05, settleDeg: 0.012 },
    Heavy: { boostDeg: 0.09, settleDeg: 0.022 }
  };

  /**
   * Set the reticle color (a RETICLE_COLORS key). Live-safe: it repaints the
   * shader uniform and the dial readout, which is drawn in the same color.
   */
  setReticleColor(name)
  {
    this.reticleColor = isReticleColor(name) ? name : DEFAULT_RETICLE_COLOR;

    const uniforms = this.crosshairMesh?.material?.uniforms;
    if (uniforms?.reticleColor)
    {
      uniforms.reticleColor.value.set(...reticleRGB(this.reticleColor));
    }
    this.updateScopeDialDisplay();
  }

  /**
   * Set recoil preset ('None' | 'Light' | 'Medium' | 'Heavy'). Live-safe.
   */
  setRecoilPreset(preset)
  {
    if (!Object.prototype.hasOwnProperty.call(Scope.RECOIL_PRESETS, preset))
    {
      preset = 'None';
    }
    this.recoilPreset = preset;
    this.finishRecoil(); // settle any active transition immediately
  }

  /**
   * Trigger recoil, call right after firing so the shot's ballistics use the
   * pre-kick aim. Kicks the aim in a random cone around "up". The kick rises
   * from zero (see applyRecoilTransition) rather than snapping.
   */
  triggerRecoil()
  {
    const preset = Scope.RECOIL_PRESETS[this.recoilPreset];
    if (!preset) return; // None / disabled

    this.finishRecoil();

    // Direction: within a 15° cone around straight up.
    const thetaRad = (Math.random() * 15.0) * (Math.PI / 180);
    const phiRad = Math.random() * Math.PI * 2.0;
    const yawDir = Math.sin(thetaRad) * Math.cos(phiRad);
    const pitchDir = Math.cos(thetaRad); // always upward

    const boostRad = preset.boostDeg * (Math.PI / 180);
    const settleRad = preset.settleDeg * (Math.PI / 180);

    this.recoilBoostYaw = yawDir * boostRad;
    this.recoilBoostPitch = pitchDir * boostRad;
    this.recoilSettleYaw = yawDir * settleRad;
    this.recoilSettlePitch = pitchDir * settleRad;

    // Start from zero offset and rise, no instant kick.
    this.recoilAppliedYaw = 0;
    this.recoilAppliedPitch = 0;
    this.recoilT = 0.0;
  }

  /**
   * Advance the recoil rise→settle transition. Call once per frame with dt (s).
   */
  applyRecoilTransition(dt)
  {
    if (this.recoilT === Infinity) return;

    this.recoilT += dt;

    const riseTime = Scope.RECOIL_RISE_TIME_S;
    let desiredYaw, desiredPitch;

    if (this.recoilT < riseTime)
    {
      // Rise phase: 0 → boost
      const frac = this.recoilT / riseTime;
      const eased = 0.5 - 0.5 * Math.cos(Math.PI * frac);
      desiredYaw = this.recoilBoostYaw * eased;
      desiredPitch = this.recoilBoostPitch * eased;
    }
    else
    {
      // Settle phase: boost → residual
      const frac = Math.min(1, (this.recoilT - riseTime) / Scope.RECOIL_SETTLE_TIME_S);
      const eased = 0.5 - 0.5 * Math.cos(Math.PI * frac);
      desiredYaw = this.recoilBoostYaw + (this.recoilSettleYaw - this.recoilBoostYaw) * eased;
      desiredPitch = this.recoilBoostPitch + (this.recoilSettlePitch - this.recoilBoostPitch) * eased;
      if (frac >= 1)
      {
        this.finishRecoil();
        return;
      }
    }

    this.yaw += desiredYaw - this.recoilAppliedYaw;
    this.pitch += desiredPitch - this.recoilAppliedPitch;
    this.recoilAppliedYaw = desiredYaw;
    this.recoilAppliedPitch = desiredPitch;
  }

  /**
   * Snap the current transition to its settle point and go inactive, leaving the
   * residual offset baked into yaw/pitch.
   */
  finishRecoil()
  {
    if (this.recoilT === Infinity) return;
    this.yaw += this.recoilSettleYaw - this.recoilAppliedYaw;
    this.pitch += this.recoilSettlePitch - this.recoilAppliedPitch;
    this.clearRecoil();
  }

  /**
   * Drop any active recoil transition without touching yaw/pitch. Use when the
   * aim is being set absolutely (reset, pair-fire state swap) so a lingering
   * transition can't corrupt the new aim on the next frame.
   */
  clearRecoil()
  {
    this.recoilT = Infinity;
    this.recoilAppliedYaw = 0;
    this.recoilAppliedPitch = 0;
    this.recoilBoostYaw = 0;
    this.recoilBoostPitch = 0;
    this.recoilSettleYaw = 0;
    this.recoilSettlePitch = 0;
  }

  /**
   * Zoom in (divide FOV by factor)
   */
  zoomIn(factor)
  {
    this.currentFOV = Math.max(this.minFOV, this.currentFOV / factor);
  }

  /**
   * Zoom out (multiply FOV by factor)
   */
  zoomOut(factor)
  {
    this.currentFOV = Math.min(this.maxFOV, this.currentFOV * factor);
  }

  /**
   * Set base look-at position (yaw/pitch offsets applied relative to this)
   */
  lookAt(x, y, z)
  {
    this.lookAtBase = {
      x,
      y,
      z
    };
  }

  /**
   * Dial scope up (increase zero offset - bullet impacts higher)
   */
  dialUp(moaIncrement)
  {
    const radians = moaIncrement * (Math.PI / 180) / 60;
    const newPitch = this.zeroOffsetPitch - radians;
    const maxRadians = this.maxDialMOA * (Math.PI / 180) / 60;

    // Clamp to ±maxDialMOA
    if (Math.abs(newPitch) <= maxRadians)
    {
      this.zeroOffsetPitch = newPitch;
      this.updateScopeDialDisplay();
    }
  }

  /**
   * Dial scope down (decrease zero offset - bullet impacts lower)
   */
  dialDown(moaIncrement)
  {
    const radians = moaIncrement * (Math.PI / 180) / 60;
    const newPitch = this.zeroOffsetPitch + radians;
    const maxRadians = this.maxDialMOA * (Math.PI / 180) / 60;

    // Clamp to ±maxDialMOA
    if (Math.abs(newPitch) <= maxRadians)
    {
      this.zeroOffsetPitch = newPitch;
      this.updateScopeDialDisplay();
    }
  }

  /**
   * Dial scope left (decrease zero offset - bullet impacts left)
   */
  dialLeft(moaIncrement)
  {
    const radians = moaIncrement * (Math.PI / 180) / 60;
    const newYaw = this.zeroOffsetYaw + radians;
    const maxRadians = this.maxDialMOA * (Math.PI / 180) / 60;

    // Clamp to ±maxDialMOA
    if (Math.abs(newYaw) <= maxRadians)
    {
      this.zeroOffsetYaw = newYaw;
      this.updateScopeDialDisplay();
    }
  }

  /**
   * Dial scope right (increase zero offset - bullet impacts right)
   */
  dialRight(moaIncrement)
  {
    const radians = moaIncrement * (Math.PI / 180) / 60;
    const newYaw = this.zeroOffsetYaw - radians;
    const maxRadians = this.maxDialMOA * (Math.PI / 180) / 60;

    // Clamp to ±maxDialMOA
    if (Math.abs(newYaw) <= maxRadians)
    {
      this.zeroOffsetYaw = newYaw;
      this.updateScopeDialDisplay();
    }
  }

  /**
   * Reset scope to initial state (zero dial, zoom, and center on target)
   */
  resetScope()
  {
    this.clearRecoil();
    this.zeroOffsetYaw = 0;
    this.zeroOffsetPitch = 0;
    this.yaw = 0;
    this.pitch = 0;
    this.currentFOV = this.initialFOV;
    this.updateCamera();
    this.updateScopeDialDisplay();
  }

  /**
   * Get current dial position in MOA
   */
  getDialPosition()
  {
    const yawMOA = this.zeroOffsetYaw * (180 / Math.PI) * 60;
    const pitchMOA = this.zeroOffsetPitch * (180 / Math.PI) * 60;
    return {
      horizontal: yawMOA,
      vertical: pitchMOA
    };
  }

  /**
   * Calculate where the scope's center ray intersects the range bounding box
   * @returns {Object} Intersection point {x, y, z, distance}
   */
  calculateRangeIntersection()
  {
    // Range bounding box dimensions (in yards)
    const rangeWidth = 50; // Assume 50 yards wide (adjust as needed)
    const rangeHeight = 20; // Assume 20 yards tall (adjust as needed)

    // Camera position (shooter position)
    const camPos = this.camera.position;

    // Calculate look direction from camera (center of view)
    const lookDir = new THREE.Vector3(0, 0, -1);
    lookDir.applyQuaternion(this.camera.quaternion);
    lookDir.normalize();

    // Ray from camera in look direction
    // We need to find where this ray intersects the range box

    // Range box bounds:
    // X: -rangeWidth/2 to +rangeWidth/2
    // Y: 0 (ground) to rangeHeight
    // Z: 0 (shooter) to -rangeDistance (target)

    // Test intersection with each plane and find the closest valid one
    let closestT = Infinity;
    let intersection = {
      x: 0,
      y: 0,
      z: -this.rangeDistance,
      distance: this.rangeDistance
    };

    // Test ground plane (Y = 0)
    if (lookDir.y !== 0)
    {
      const t = (0 - camPos.y) / lookDir.y;
      if (t > 0)
      {
        const x = camPos.x + lookDir.x * t;
        const z = camPos.z + lookDir.z * t;
        if (x >= -rangeWidth / 2 && x <= rangeWidth / 2 && z >= -this.rangeDistance && z <= 0)
        {
          if (t < closestT)
          {
            closestT = t;
            intersection = {
              x,
              y: 0,
              z,
              distance: -z
            };
          }
        }
      }
    }

    // Test back plane (Z = -rangeDistance, the target area)
    if (lookDir.z !== 0)
    {
      const t = (-this.rangeDistance - camPos.z) / lookDir.z;
      if (t > 0)
      {
        const x = camPos.x + lookDir.x * t;
        const y = camPos.y + lookDir.y * t;
        if (x >= -rangeWidth / 2 && x <= rangeWidth / 2 && y >= 0 && y <= rangeHeight)
        {
          if (t < closestT)
          {
            closestT = t;
            intersection = {
              x,
              y,
              z: -this.rangeDistance,
              distance: this.rangeDistance
            };
          }
        }
      }
    }

    // Test left plane (X = -rangeWidth/2)
    if (lookDir.x !== 0)
    {
      const t = (-rangeWidth / 2 - camPos.x) / lookDir.x;
      if (t > 0)
      {
        const y = camPos.y + lookDir.y * t;
        const z = camPos.z + lookDir.z * t;
        if (y >= 0 && y <= rangeHeight && z >= -this.rangeDistance && z <= 0)
        {
          if (t < closestT)
          {
            closestT = t;
            intersection = {
              x: -rangeWidth / 2,
              y,
              z,
              distance: -z
            };
          }
        }
      }
    }

    // Test right plane (X = +rangeWidth/2)
    if (lookDir.x !== 0)
    {
      const t = (rangeWidth / 2 - camPos.x) / lookDir.x;
      if (t > 0)
      {
        const y = camPos.y + lookDir.y * t;
        const z = camPos.z + lookDir.z * t;
        if (y >= 0 && y <= rangeHeight && z >= -this.rangeDistance && z <= 0)
        {
          if (t < closestT)
          {
            closestT = t;
            intersection = {
              x: rangeWidth / 2,
              y,
              z,
              distance: -z
            };
          }
        }
      }
    }

    return intersection;
  }

  /**
   * Render scope to its render target with mirage effect
   * @param {Object} windGenerator - Wind generator for mirage effect
   * @param {BulletTrace|null} trace - The wake of a bullet in the air
   */
  render(windGenerator, trace = null)
  {
    this.updateCamera();

    // Compute current wind data for the HUD whenever a wind field exists,
    // independent of whether the mirage effect is drawn.
    let intersection = null;
    if (windGenerator)
    {
      // Where the scope's center ray meets the range box (used for wind sample
      // and mirage anchoring).
      intersection = this.calculateRangeIntersection();
      const wind = sampleWindAtThreeJsPosition(windGenerator, intersection.x, intersection.y, intersection.z);
      const windSpeed = Math.sqrt(wind.x * wind.x + wind.z * wind.z);
      const windAngle = Math.atan2(wind.x, -wind.z) * 180 / Math.PI;
      this.currentWind = {
        speed: windSpeed,
        angle: windAngle,
        distance: intersection.distance
      };
    }
    else
    {
      this.currentWind = null;
    }

    const scopeName = this.reticle ? 'rifle' : 'spotting';
    const useMirage = this.mirageEnabled && windGenerator;

    this.environment.prepareView(scopeName, this.camera);
    this.renderer.setRenderTarget(this.sceneTarget);
    this.renderer.clear();
    if (this.renderStats)
    {
      this.renderStats.render(this.renderer, this.scene, this.camera, `Scope.${scopeName}`);
    }
    else
    {
      this.renderer.render(this.scene, this.camera);
    }

    if (useMirage)
    {
      // Pass the center-ray elevation so the shimmer fades out as the sight
      // tilts up off the deck (no mirage in the open sky above the hills).
      const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
      const viewPitch = Math.asin(Math.max(-1, Math.min(1, fwd.y)));
      this.mirageEffect.update(this.currentFOV, windGenerator, intersection, viewPitch);
      this.mirageEffect.apply(this.sceneTarget.texture, this.mirageTarget);
    }
    let picture = (useMirage ? this.mirageTarget : this.sceneTarget).texture;
    if (trace && !trace.isEmpty)
    {
      this.wakePass.apply(trace, this.camera, picture, this.wakeTarget);
      picture = this.wakeTarget.texture;
    }
    this.viewMesh.material.map = picture;

    this.renderer.setRenderTarget(null);
  }

  /**
   * Get current aim (yaw, pitch in radians)
   */
  getAim()
  {
    return {
      yaw: this.yaw,
      pitch: this.pitch
    };
  }

  /**
   * Get current FOV in degrees
   */
  getFOV()
  {
    return this.currentFOV;
  }

  /**
   * Snapshot the shooter-specific scope state (aim, dial, zoom).
   * Used to swap state between players in pair-fire mode.
   */
  getScopeState()
  {
    return {
      yaw: this.yaw,
      pitch: this.pitch,
      zeroOffsetYaw: this.zeroOffsetYaw,
      zeroOffsetPitch: this.zeroOffsetPitch,
      currentFOV: this.currentFOV
    };
  }

  /**
   * Restore a previously captured scope state.
   */
  setScopeState(state)
  {
    this.clearRecoil();
    this.yaw = state.yaw;
    this.pitch = state.pitch;
    this.zeroOffsetYaw = state.zeroOffsetYaw;
    this.zeroOffsetPitch = state.zeroOffsetPitch;
    this.currentFOV = state.currentFOV;
    this.updateCamera();
    this.updateScopeDialDisplay();
  }

  /**
   * Set mirage strength (0 = disabled, skips the pass; >0 = strength multiplier).
   * Takes effect on the next render, supports live changes from the UI.
   */
  setMirageIntensity(scale)
  {
    this.mirageIntensity = scale;
    this.mirageEnabled = scale > 0;
    if (this.mirageEffect)
    {
      this.mirageEffect.setIntensityScale(scale);
    }
  }

  /**
   * Get current wind data (speed, angle, distance)
   */
  getWindData()
  {
    return this.currentWind;
  }

  /**
   * Get smoothed wind speed from mirage effect
   */
  getSmoothedWindSpeed()
  {
    return this.mirageEffect ? this.mirageEffect.getSmoothedWindSpeed() : 0;
  }

  /**
   * Get smoothed wind vector (cross, head) in mph from mirage effect
   */
  getSmoothedWindVector()
  {
    return this.mirageEffect && this.mirageEffect.getSmoothedWindVector ?
      this.mirageEffect.getSmoothedWindVector() :
      {
        x: 0,
        y: 0
      };
  }

  /**
   * Dispose all resources
   */
  dispose()
  {
    // Remove and dispose scope dial display
    if (this.scopeDialMesh)
    {
      if (this.scopeDialMesh.parent)
      {
        this.scopeDialMesh.parent.remove(this.scopeDialMesh);
      }
      if (this.scopeDialMesh.geometry)
      {
        this.scopeDialMesh.geometry.dispose();
      }
      if (this.scopeDialMesh.material)
      {
        this.scopeDialMesh.material.dispose();
      }
      this.scopeDialMesh = null;
    }

    if (this.scopeDialTexture)
    {
      this.scopeDialTexture.dispose();
      this.scopeDialTexture = null;
    }

    this.scopeDialCanvas = null;

    // Remove and dispose view mesh
    if (this.viewMesh)
    {
      if (this.viewMesh.parent)
      {
        this.viewMesh.parent.remove(this.viewMesh);
      }
      if (this.viewMesh.geometry)
      {
        this.viewMesh.geometry.dispose();
      }
      if (this.viewMesh.material)
      {
        // Don't dispose material.map (render target texture) - it's disposed separately
        this.viewMesh.material.map = null;
        this.viewMesh.material.alphaMap = null;
        this.viewMesh.material.dispose();
      }
      this.viewMesh = null;
    }

    // Remove and dispose crosshair mesh
    if (this.crosshairMesh)
    {
      if (this.crosshairMesh.parent)
      {
        this.crosshairMesh.parent.remove(this.crosshairMesh);
      }
      if (this.crosshairMesh.geometry)
      {
        this.crosshairMesh.geometry.dispose();
      }
      if (this.crosshairMesh.material)
      {
        this.crosshairMesh.material.dispose();
      }
      this.crosshairMesh = null;
    }

    // Dispose textures
    if (this.maskTexture)
    {
      this.maskTexture.dispose();
      this.maskTexture = null;
    }

    // Dispose render targets (this also disposes the textures)
    this.sceneTarget?.dispose();
    this.sceneTarget = null;
    this.mirageTarget?.dispose();
    this.mirageTarget = null;
    this.wakeTarget?.dispose();
    this.wakeTarget = null;
    this.wakePass?.dispose();
    this.wakePass = null;

    // Dispose mirage effect
    if (this.mirageEffect)
    {
      this.mirageEffect.dispose();
      this.mirageEffect = null;
    }

    // Null out camera reference (not owned by us, don't dispose)
    this.camera = null;
  }
}