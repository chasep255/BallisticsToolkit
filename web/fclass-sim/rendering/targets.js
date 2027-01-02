// targets.js - Target rendering and state for FClass simulator

import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import ResourceManager from '../resources/manager.js';
import
{
  getBTK
}
from '../core/btk.js';
import * as Range from '../core/range-constants.js';
import { outdoors } from './light.js';

const LOG_PREFIX_SCORING = '[Scoring]';
const LOG_PREFIX_TARGET = '[Target]';

const YARDS_PER_INCH = 1 / 36;
const SCORING_DISC_INCHES = 6;
// Share of a marker's picture that the disc itself covers. The rest is room for its shadow.
const DISC_SHARE = 0.8;
const DISC_COLORS = { white: '#f4f2ea', black: '#131313', orange: '#ff3600' };

export class TargetRenderer
{
  // Default target configuration
  static TARGET_SIZE = Range.TARGET_SIZE; // yards - size of target frames
  static TARGET_GAP_ABOVE_PITS = Range.TARGET_GAP_ABOVE_PITS; // Gap between target bottom and pit top when raised
  static NUMBER_BOARD_OFFSET = 11.5; // yards in front of the targets, part way up the berm
  static TARGET_MAX_HEIGHT = 0; // No additional height when raised
  static TARGET_HALF_MAST = -(TargetRenderer.TARGET_SIZE + TargetRenderer.TARGET_GAP_ABOVE_PITS) / 2;
  static TARGET_MIN_HEIGHT = -(TargetRenderer.TARGET_SIZE + TargetRenderer.TARGET_GAP_ABOVE_PITS);
  static TARGET_ANIMATION_SPEED = 0.75; // yards per second (fallback; overridden per-target in createTargets)
  static TARGET_RAISE_LOWER_SECONDS = 2.8; // constant raise/lower duration regardless of frame size

  constructor(config)
  {
    // Required config
    this.scene = config.scene;
    this.rangeDistance = config.rangeDistance;
    this.rangeWidth = config.rangeWidth;
    this.pitsHeight = config.pitsHeight;
    this.pitsDepth = config.pitsDepth;
    this.pitsOffset = config.pitsOffset;
    this.targetType = config.targetType; // Target type (e.g., "MR-1")
    this.uniforms = config.uniforms; // From EnvironmentRenderer, for cloud shade

    // Target configuration with defaults
    this.cfg = {
      targetSize: config.targetSize ?? TargetRenderer.TARGET_SIZE,
      targetGapAbovePits: config.targetGapAbovePits ?? TargetRenderer.TARGET_GAP_ABOVE_PITS,
      targetMaxHeight: config.targetMaxHeight ?? TargetRenderer.TARGET_MAX_HEIGHT,
      targetHalfMast: config.targetHalfMast ?? TargetRenderer.TARGET_HALF_MAST,
      targetMinHeight: config.targetMinHeight ?? TargetRenderer.TARGET_MIN_HEIGHT,
      targetAnimationSpeed: config.targetAnimationSpeed ?? TargetRenderer.TARGET_ANIMATION_SPEED
    };

    // Calculate target center height
    this.targetCenterHeight = this.pitsHeight + this.cfg.targetGapAbovePits + this.cfg.targetSize / 2;

    this.targetFrames = [];
    this.targetAnimationStates = [];
    this.userTarget = null;
    this.userTargetIndex = -1;
    this.lastShotMarker = null;
    this.btkTarget = null; // Will be created when createTargets is called

    // Instanced rendering
    this.targetInstancedMesh = null;
    this.postInstancedMesh = null; // Wooden carrier posts, 2 per frame
    this.postLength = 0;
    this.postOffsetX = 0;
    this.numberBoards = null; // One mesh for all of them

    // Match-style animation state machine
    this.animationState = 'IDLE'; // IDLE, LOWERING, IN_PITS, RAISING
    this.pitLingerTimer = 0;
    this.pitLingerDuration = 1.0; // seconds
    this.pendingNewSpotterData = null; // Store new shot data for when target raises
    this.spotterRelativeX = 0; // Spotter position relative to target center
    this.spotterRelativeY = 0;
    this.onAnimationComplete = null; // Callback when target finishes raising

    // F-Class scoring disc system
    this.scoringDiscs = []; // Array of scoring disc meshes
    this.discGeometry = null; // Shared by the spotter and the scoring discs
    this.discMaterials = {}; // By color

    // Shared resources
    this.targetTexture = null;
    this.targetGeometry = null;
    this.pits = null;
  }

  dispose()
  {
    // Remove instanced mesh
    if (this.targetInstancedMesh)
    {
      this.scene.remove(this.targetInstancedMesh);
      this.targetInstancedMesh.geometry.dispose();
      this.targetInstancedMesh.material.dispose();
      this.targetInstancedMesh = null;
    }

    // Remove carrier post instanced mesh
    if (this.postInstancedMesh)
    {
      this.scene.remove(this.postInstancedMesh);
      this.postInstancedMesh.geometry.dispose();
      this.postInstancedMesh.material.dispose();
      this.postInstancedMesh = null;
    }

    // Remove number boards
    if (this.numberBoards)
    {
      this.scene.remove(this.numberBoards);
      this.numberBoards.geometry.dispose();
      this.numberBoards.material.map.dispose();
      this.numberBoards.material.dispose();
      this.numberBoards = null;
    }

    // Remove pits
    if (this.pits)
    {
      this.scene.remove(this.pits);
      this.pits.geometry.dispose();
      if (this.pits.material)
      {
        if (this.pits.material.map) this.pits.material.map.dispose();
        if (this.pits.material.normalMap) this.pits.material.normalMap.dispose();
        if (this.pits.material.roughnessMap) this.pits.material.roughnessMap.dispose();
        this.pits.material.dispose();
      }
    }

    this.clearLastShotMarker();

    // Dispose shared geometry
    if (this.targetGeometry)
    {
      this.targetGeometry.dispose();
    }

    // Dispose target texture
    if (this.targetTexture)
    {
      this.targetTexture.dispose();
    }

    // Dispose BTK target
    if (this.btkTarget)
    {
      this.btkTarget.delete();
      this.btkTarget = null;
    }

    // Dispose scoring discs
    this.clearScoringDiscs();
    this.discGeometry?.dispose();
    this.discGeometry = null;
    for (const material of Object.values(this.discMaterials))
    {
      material.map.dispose();
      material.dispose();
    }
    this.discMaterials = {};

    this.targetFrames = [];
    this.targetAnimationStates = [];
    this.userTarget = null;
    this.lastShotMarker = null;
    this.targetTexture = null;
    this.targetGeometry = null;
    this.pits = null;
  }

  createTargetTexture()
  {
    // Sharp enough for the smallest rings at the highest magnification
    const size = 2048;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    canvas.width = size;
    canvas.height = size;

    const centerX = size / 2;
    const centerY = size / 2;
    const lineWidth = size / 512;

    // The canvas spans the whole frame; the paper face is centered within it.
    // The frame is sized relative to the face (see createTargets), so the
    // pixels-per-yard scale depends on the frame, not a fixed 2-yard quad.
    const pixelsPerYard = size / this.cfg.targetSize;

    // Access BTK module
    const btk = getBTK();
    if (!btk)
    {
      throw new Error('BTK module not available');
    }

    // Fill entire canvas with the frame backer (cardboard) color
    context.fillStyle = '#a58c6b'; // Cardboard
    context.fillRect(0, 0, size, size);
    // Faint corrugation, and darker battens round the edge
    context.fillStyle = 'rgba(70, 45, 15, 0.05)';
    for (let x = 0; x < size; x += 16) context.fillRect(x, 0, 7, size);
    context.strokeStyle = 'rgba(60, 38, 14, 0.45)';
    context.lineWidth = size * 0.03;
    context.strokeRect(0, 0, size, size);

    // Draw the target paper centered on the frame. The face size comes from the
    // target definition (e.g. 35" MR-63 paper at 300 yd, full 72" LR face at 1000).
    const faceSizeYards = btk.Conversions.metersToYards(this.btkTarget.getFaceSize());
    const facePixels = Math.min(faceSizeYards * pixelsPerYard, size);
    context.fillStyle = '#F1DD9E'; // Light buff/tan
    context.fillRect(centerX - facePixels / 2, centerY - facePixels / 2, facePixels, facePixels);

    // Draw concentric scoring rings from outer (5) to inner (10). Rings at or
    // inside the aiming black ring are filled black, the rest stay buff
    // (e.g. MR-1FC: 36" black through the 6 ring, 48" 5 ring in white).
    const aimingBlackRing = this.btkTarget.getAimingBlackRing();
    const ringRadii = {}; // ring number -> radius in pixels, for number placement
    for (let ring = 5; ring <= 10; ring++)
    {
      const inBlack = aimingBlackRing > 0 && ring >= aimingBlackRing;
      const ringDiameterMeters = this.btkTarget.getRingInnerDiameter(ring);
      const ringDiameterYards = btk.Conversions.metersToYards(ringDiameterMeters);
      const radiusPixels = (ringDiameterYards / 2) * pixelsPerYard;
      ringRadii[ring] = radiusPixels;

      // A ring as wide as the paper is the rest of the face (e.g. the LR
      // target's "5 area" is the full 72"x72" square) - nothing to draw.
      if (!inBlack && ringDiameterYards >= faceSizeYards)
      {
        continue;
      }

      // Draw filled circle
      context.beginPath();
      context.arc(centerX, centerY, radiusPixels, 0, 2 * Math.PI);
      context.fillStyle = inBlack ? 'black' : '#F1DD9E';
      context.fill();

      // Draw boundary line
      context.strokeStyle = inBlack ? 'white' : 'black';
      context.lineWidth = 2;
      context.stroke();
    }

    // Draw X-ring
    const xRingDiameterMeters = this.btkTarget.getXRingDiameter();
    const xRingDiameterYards = btk.Conversions.metersToYards(xRingDiameterMeters);
    const xRingRadius = (xRingDiameterYards / 2) * pixelsPerYard;

    context.beginPath();
    context.arc(centerX, centerY, xRingRadius, 0, 2 * Math.PI);
    context.fillStyle = 'black';
    context.fill();
    context.strokeStyle = 'white';
    context.lineWidth = 2;
    context.stroke();

    // Ring numbers along the horizontal axis, mirrored left and right, with an
    // "X" at center. Each digit sits in the middle of the band it labels;
    // digits in the black are white, those on the buff are dark. Each label is
    // shrunk to fit its band width so two-digit "10" doesn't spill over.
    const baseFont = Math.max(size / 146, Math.min(size / 57, facePixels * 0.02));
    context.textAlign = 'center';
    context.textBaseline = 'middle';
    for (let v = 6; v <= 10; v++)
    {
      const outer = ringRadii[v];
      const inner = (v === 10) ? xRingRadius : ringRadii[v + 1];
      const labelRadius = (outer + inner) / 2;
      const label = String(v);
      // Fit the label inside ~70% of the band's radial width (≈0.6*font per
      // character) so it stays clear of the ring lines on both sides.
      const fitFont = (outer - inner) * 0.7 / (label.length * 0.6);
      const fontPx = Math.max(size / 171, Math.min(baseFont, fitFont));
      context.font = `bold ${fontPx}px Arial`;
      const inBlack = aimingBlackRing > 0 && v >= aimingBlackRing;
      context.fillStyle = inBlack ? '#ffffff' : '#1a1a1a';
      context.fillText(label, centerX - labelRadius, centerY);
      context.fillText(label, centerX + labelRadius, centerY);
    }
    // Center X, sized to sit inside the X-ring (always within the black)
    const xFont = Math.max(size / 171, Math.min(baseFont, (xRingRadius * 2) / 0.7));
    context.font = `bold ${xFont}px Arial`;
    context.fillStyle = '#ffffff';
    context.fillText('X', centerX, centerY);

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 8;
    return texture;
  }

  /**
   * Number boards on the berm below the targets, black on white and white on black by turns.
   * They stand still, so a target's number shows while it is down in the pits.
   */
  createNumberBoards()
  {
    const cells = 8, // Across the texture
      cell = 128; // pixels
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = cells * cell;
    const context = canvas.getContext('2d');
    context.fillStyle = '#6b5238'; // Legs use the last cell
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.font = 'bold 104px Arial';
    context.textAlign = 'center';
    context.textBaseline = 'middle';

    const spacing = this.targetFrames.length > 1 ? this.targetFrames[1].xPos - this.targetFrames[0].xPos : Infinity;
    const size = Math.min(1.2, spacing * 0.62);
    const bottom = this.pitsHeight - 0.08 - size;
    const parts = [];
    const add = (width, height, x, y, cellX, cellY, flat) =>
    {
      const box = new THREE.BoxGeometry(width, height, 0.06);
      const uv = box.attributes.uv;
      for (let i = 0; i < uv.count; i++)
      {
        // Only the face toward the shooter shows the number
        const front = !flat && i >= 16 && i < 20;
        const u = front ? uv.getX(i) : 0.03,
          v = front ? uv.getY(i) : 0.03;
        uv.setXY(i, (cellX + u) / cells, 1 - (cellY + 1 - v) / cells);
      }
      box.translate(x, y, 0);
      parts.push(box);
    };
    for (const { targetNumber, xPos } of this.targetFrames)
    {
      const index = targetNumber - 1;
      const cellX = index % cells,
        cellY = Math.floor(index / cells);
      context.fillStyle = index % 2 ? '#1c1c1c' : '#f0eee6';
      context.fillRect(cellX * cell, cellY * cell, cell, cell);
      context.fillStyle = index % 2 ? '#f0eee6' : '#141414';
      context.fillText(String(targetNumber), (cellX + 0.5) * cell, (cellY + 0.54) * cell, cell * 0.9);
      add(size, size, xPos, bottom + size / 2, cellX, cellY, false);
      for (const side of [-1, 1]) add(0.09, 1.2, xPos + side * size * 0.36, bottom - 0.5, cells - 1, cells - 1, true);
    }
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    this.numberBoards = new THREE.Mesh(mergeGeometries(parts), outdoors(new THREE.MeshStandardMaterial(
    {
      map: texture,
      roughness: 0.85
    }), this.uniforms, { key: 'plain' }));
    parts.forEach(part => part.dispose());
    this.numberBoards.position.z = -(this.rangeDistance - TargetRenderer.NUMBER_BOARD_OFFSET);
    this.scene.add(this.numberBoards);
  }

  createTargets()
  {
    // Access BTK module
    const btk = getBTK();
    if (!btk)
    {
      throw new Error('BTK module not available - cannot create targets');
    }

    // Create BTK target for dimensions
    this.btkTarget = btk.Targets.getTarget(String(this.targetType));

    // Size the frame relative to this target's paper face, so closer (smaller
    // paper) targets get proportionally smaller frames instead of a fixed
    // oversized one. The frame center sits a fixed gap above the pits, so the
    // whole carrier (frame + sign + posts) is sized and placed from here.
    this.faceSizeYards = btk.Conversions.metersToYards(this.btkTarget.getFaceSize());
    const frameSize = this.faceSizeYards * Range.FRAME_TO_FACE_RATIO;
    this.cfg.targetSize = frameSize;
    const fullTravel = frameSize + this.cfg.targetGapAbovePits;
    this.cfg.targetHalfMast = -fullTravel / 2;
    this.cfg.targetMinHeight = -fullTravel;
    this.targetCenterHeight = this.pitsHeight + this.cfg.targetGapAbovePits + frameSize / 2;
    // Drive the speed off the travel distance so the raise/lower takes a
    // constant time at every distance (otherwise the taller LR frame, which
    // travels farther, drops/raises noticeably slower than a 300yd frame).
    this.cfg.targetAnimationSpeed = fullTravel / TargetRenderer.TARGET_RAISE_LOWER_SECONDS;

    // Create shared target texture (uses cfg.targetSize / faceSizeYards above)
    this.targetTexture = this.createTargetTexture();

    // Create pits with concrete texture
    const pitsGeometry = new THREE.BoxGeometry(this.rangeWidth, this.pitsHeight, this.pitsDepth);

    // Get concrete textures from ResourceManager
    const concreteColor = ResourceManager.textures.getTexture('concrete_color');
    const concreteNormal = ResourceManager.textures.getTexture('concrete_normal');
    const concreteRoughness = ResourceManager.textures.getTexture('concrete_roughness');

    // Clone textures for independent repeat settings
    const concreteColorClone = concreteColor.clone();
    const concreteNormalClone = concreteNormal.clone();
    const concreteRoughnessClone = concreteRoughness.clone();

    // Configure texture repeat for pits
    [concreteColorClone, concreteNormalClone, concreteRoughnessClone].forEach(texture =>
    {
      texture.wrapS = THREE.RepeatWrapping;
      texture.wrapT = THREE.RepeatWrapping;
      texture.repeat.set(this.rangeWidth / 3, this.pitsDepth / 3); // Repeat every 3 yards
      texture.needsUpdate = true;
    });

    const pitsMaterial = outdoors(new THREE.MeshStandardMaterial(
    {
      map: concreteColorClone,
      normalMap: concreteNormalClone,
      roughnessMap: concreteRoughnessClone,
      roughness: 0.95,
      metalness: 0
    }), this.uniforms,
    {
      key: 'pits',
      surface: 'diffuseColor.rgb *= 0.55 + 0.5 * texture2D(uNoise, vec2(vPlace.x * 0.13, vPlace.y * 0.4)).r;'
    });

    this.pits = new THREE.Mesh(pitsGeometry, pitsMaterial);

    // Position pits in front of targets (closer to shooter)
    this.pits.position.set(0, this.pitsHeight / 2, -(this.rangeDistance - this.pitsOffset));
    this.scene.add(this.pits);

    // Pack as many frames across the pit width as fit. The gap scales with the
    // frame so the lane looks consistent at every distance; smaller (closer)
    // frames pack more targets in.
    const targetSize = this.cfg.targetSize;
    const targetSpacing = targetSize * 0.4; // yards between frames
    const totalTargetWidth = targetSize + targetSpacing;
    const maxTargets = Math.max(1, Math.floor((this.rangeWidth + targetSpacing) / totalTargetWidth));

    // Position targets centered on the range width
    const totalTargetsWidth = maxTargets * targetSize + (maxTargets - 1) * targetSpacing;
    const startX = -totalTargetsWidth / 2 + targetSize / 2;

    // Create shared target geometry
    this.targetGeometry = new THREE.BoxGeometry(targetSize, targetSize, 0.1);

    // Create instanced mesh for all target faces (they all share the same texture)
    const targetMaterial = outdoors(new THREE.MeshPhysicalMaterial(
    {
      map: this.targetTexture,
      color: 0xdedede,
      roughness: 1,
      specularIntensity: 0.2 // Flat paper, so that black stays black in the sun
    }), this.uniforms, { key: 'plain' });

    this.targetInstancedMesh = new THREE.InstancedMesh(this.targetGeometry, targetMaterial, maxTargets);
    this.scene.add(this.targetInstancedMesh);

    // Wooden carrier posts on each side of the frame, from just above it down
    // into the pits. Offsets are relative to the frame center; bottoms reach
    // ground level when the target is raised.
    const postWidth = 0.1; // yards (~3.5" lumber)
    this.postOffsetX = targetSize / 2 + postWidth / 2;
    const postTopOffset = targetSize / 2 + 0.06;
    const postBottomOffset = -this.targetCenterHeight; // ground level when raised
    this.postLength = postTopOffset - postBottomOffset;
    this.postCenterOffset = (postTopOffset + postBottomOffset) / 2;
    const postGeometry = new THREE.BoxGeometry(postWidth, this.postLength, 0.1);
    const postMaterial = outdoors(new THREE.MeshStandardMaterial(
    {
      color: 0x8a6a45, // Weathered lumber
      roughness: 0.9
    }), this.uniforms, { key: 'plain' });
    this.postInstancedMesh = new THREE.InstancedMesh(postGeometry, postMaterial, maxTargets * 2);
    this.scene.add(this.postInstancedMesh);

    // Set up target instances
    const matrix = new THREE.Matrix4();
    for (let i = 0; i < maxTargets; i++)
    {
      const xPos = startX + i * totalTargetWidth;
      const targetNumber = i + 1;

      // Set target instance matrix
      matrix.compose(
        new THREE.Vector3(xPos, this.targetCenterHeight, -this.rangeDistance),
        new THREE.Quaternion(),
        new THREE.Vector3(1, 1, 1)
      );
      this.targetInstancedMesh.setMatrixAt(i, matrix);

      // Store target frame data (no individual mesh, just instance data)
      this.targetFrames.push(
      {
        instanceId: i,
        xPos: xPos,
        baseHeight: this.targetCenterHeight,
        targetNumber: targetNumber,
        currentHeight: 0,
        targetHeightGoal: 0,
        animating: false
      });
      this.updatePostMatrices(this.targetFrames[i]);

      // Initialize animation state - start immediately with random timing
      this.targetAnimationStates.push(
      {
        isUp: true,
        timeInState: 0,
        nextDropTime: Math.random() * 60
      });
    }

    this.targetInstancedMesh.instanceMatrix.needsUpdate = true;
    this.postInstancedMesh.instanceMatrix.needsUpdate = true;
    this.createNumberBoards();

    // Set center target as user target
    let centerTargetIndex = 0;
    let minDistance = Infinity;
    for (let i = 0; i < this.targetFrames.length; i++)
    {
      const xPos = Math.abs(this.targetFrames[i].xPos);
      if (xPos < minDistance)
      {
        minDistance = xPos;
        centerTargetIndex = i;
      }
    }
    this.userTarget = this.targetFrames[centerTargetIndex];
    this.userTargetIndex = centerTargetIndex;

    this.initializeDiscResources();
  }

  /**
   * Position the two carrier posts of a frame at its current height
   */
  updatePostMatrices(targetFrame)
  {
    const matrix = new THREE.Matrix4();
    const centerY = targetFrame.baseHeight + targetFrame.currentHeight + this.postCenterOffset;
    matrix.makeTranslation(targetFrame.xPos - this.postOffsetX, centerY, -this.rangeDistance);
    this.postInstancedMesh.setMatrixAt(targetFrame.instanceId * 2, matrix);
    matrix.makeTranslation(targetFrame.xPos + this.postOffsetX, centerY, -this.rangeDistance);
    this.postInstancedMesh.setMatrixAt(targetFrame.instanceId * 2 + 1, matrix);
  }

  /**
   * Show the shooter's target all the way up and without its markers, wherever the crew has it.
   * Only while the clock stands still: the next updateAnimations() puts it back.
   */
  showRaised(raised)
  {
    const frame = this.userTarget;
    const height = raised ? this.cfg.targetMaxHeight : frame.currentHeight;
    this.targetInstancedMesh.setMatrixAt(frame.instanceId, new THREE.Matrix4().makeTranslation(frame.xPos, frame.baseHeight + height, -this.rangeDistance));
    this.updatePostMatrices({ ...frame, currentHeight: height });
    this.targetInstancedMesh.instanceMatrix.needsUpdate = true;
    this.postInstancedMesh.instanceMatrix.needsUpdate = true;
    for (const marker of [this.lastShotMarker, ...this.scoringDiscs])
      if (marker) marker.visible = !raised;
  }

  getTargetCenter(targetNumber)
  {
    if (targetNumber < 1 || targetNumber > this.targetFrames.length)
    {
      console.warn(`Invalid target number: ${targetNumber}`);
      return null;
    }

    const target = this.targetFrames[targetNumber - 1];
    const matrix = new THREE.Matrix4();
    this.targetInstancedMesh.getMatrixAt(target.instanceId, matrix);
    const position = new THREE.Vector3();
    position.setFromMatrixPosition(matrix);

    return {
      x: position.x,
      y: position.y,
      z: position.z
    };
  }

  getUserTargetCenter()
  {
    if (!this.userTarget)
    {
      console.warn('No user target set');
      return null;
    }

    const matrix = new THREE.Matrix4();
    this.targetInstancedMesh.getMatrixAt(this.userTarget.instanceId, matrix);
    const position = new THREE.Vector3();
    position.setFromMatrixPosition(matrix);

    return {
      x: position.x,
      y: position.y,
      z: position.z
    };
  }

  /**
   * Whether an impact (yards from target center) landed on the target board -
   * i.e. within the frame. A shot outside it missed the board entirely (a
   * zero), so there's no hole to mark with a spotter.
   */
  isOnBoard(relativeX, relativeY)
  {
    const half = this.cfg.targetSize / 2;
    return Math.abs(relativeX) <= half && Math.abs(relativeY) <= half;
  }

  getBtkTarget()
  {
    return this.btkTarget;
  }

  /**
   * Scoring-ring geometry for the current target, used to draw the scorecard
   * grouping diagram. Radii are in yards from target center.
   * @returns {{rings: Array<{ring:number, radiusYards:number}>, xRadiusYards:number, faceSizeYards:number}}
   */
  getScoringRings()
  {
    const btk = getBTK();
    const rings = [];
    for (let ring = 5; ring <= 10; ring++)
    {
      const diameterMeters = this.btkTarget.getRingInnerDiameter(ring);
      rings.push({ ring: ring, radiusYards: btk.Conversions.metersToYards(diameterMeters) / 2 });
    }
    const xRadiusYards = btk.Conversions.metersToYards(this.btkTarget.getXRingDiameter()) / 2;
    const faceSizeYards = btk.Conversions.metersToYards(this.btkTarget.getFaceSize());
    return { rings, xRadiusYards, faceSizeYards };
  }

  raiseTarget(targetNumber)
  {
    if (targetNumber < 1 || targetNumber > this.targetFrames.length)
    {
      console.warn(`Invalid target number: ${targetNumber}. Valid range: 1-${this.targetFrames.length}`);
      return;
    }

    const target = this.targetFrames[targetNumber - 1];
    target.targetHeightGoal = this.cfg.targetMaxHeight;
    target.animating = true;
  }

  lowerTarget(targetNumber)
  {
    if (targetNumber < 1 || targetNumber > this.targetFrames.length)
    {
      console.warn(`Invalid target number: ${targetNumber}`);
      return;
    }

    const target = this.targetFrames[targetNumber - 1];
    target.targetHeightGoal = this.cfg.targetMinHeight;
    target.animating = true;
  }

  halfMastTarget(targetNumber)
  {
    if (targetNumber < 1 || targetNumber > this.targetFrames.length)
    {
      console.warn(`Invalid target number: ${targetNumber}`);
      return;
    }

    const target = this.targetFrames[targetNumber - 1];
    target.targetHeightGoal = this.cfg.targetHalfMast;
    target.animating = true;
  }

  /**
   * Update target animations
   * @param {number} deltaTime - Time since last frame in seconds
   * @param {boolean} matchClockRunning - Whether the match clock is running
   */
  updateAnimations(deltaTime, matchClockRunning = true)
  {
    const matrix = new THREE.Matrix4();
    const position = new THREE.Vector3();
    const quaternion = new THREE.Quaternion();
    const scale = new THREE.Vector3(1, 1, 1);

    // Handle user target animation state machine
    if (this.userTarget)
    {
      const targetFrame = this.userTarget;

      // Update state machine
      switch (this.animationState)
      {
        case 'IDLE':
          // Target is up and ready, no animation needed
          break;

        case 'LOWERING':
          // Animate target down
          if (targetFrame.animating)
          {
            const direction = Math.sign(this.cfg.targetMinHeight - targetFrame.currentHeight);
            const moveDistance = this.cfg.targetAnimationSpeed * deltaTime * direction;
            const newHeight = targetFrame.currentHeight + moveDistance;

            // Check if we've reached the bottom
            if (newHeight <= this.cfg.targetMinHeight)
            {
              targetFrame.currentHeight = this.cfg.targetMinHeight;
              targetFrame.animating = false;

              // Clear old scoring discs from previous shot
              this.clearScoringDiscs();

              // Transition to IN_PITS state
              console.log(`${LOG_PREFIX_TARGET} Target in pits, lingering for ${this.pitLingerDuration}s`);
              this.animationState = 'IN_PITS';
              this.pitLingerTimer = 0;
            }
            else
            {
              targetFrame.currentHeight = newHeight;
            }
          }
          break;

        case 'IN_PITS':
          // Wait in the pits for the linger duration
          this.pitLingerTimer += deltaTime;

          if (this.pitLingerTimer >= this.pitLingerDuration)
          {
            // Time to raise the target
            console.log(`${LOG_PREFIX_TARGET} Raising target with new spotter`);
            this.animationState = 'RAISING';
            targetFrame.targetHeightGoal = this.cfg.targetMaxHeight;
            targetFrame.animating = true;

            // Clear old spotter and create new one if we have pending data
            if (this.pendingNewSpotterData)
            {
              // Remove old spotter
              this.clearLastShotMarker();

              // Store relative position for new spotter
              this.spotterRelativeX = this.pendingNewSpotterData.relativeX;
              this.spotterRelativeY = this.pendingNewSpotterData.relativeY;

              // Only place a spotter if the shot actually hit the target board;
              // a complete miss (off the frame) leaves no hole to mark, so the
              // marker would just float in the air.
              if (this.isOnBoard(this.spotterRelativeX, this.spotterRelativeY))
              {
                this.lastShotMarker = this.createDisc(
                  this.spotterColor(this.spotterRelativeX, this.spotterRelativeY),
                  this.spotterInches(this.pendingNewSpotterData.distance)
                );
                this.scene.add(this.lastShotMarker);
                // Position will be updated in updateSpotterPosition()
              }

              // Add scoring disc(s) for this shot (a miss shows the miss discs)
              this.addScoringDiscForScore(
                this.pendingNewSpotterData.score,
                this.pendingNewSpotterData.isX
              );

              this.pendingNewSpotterData = null;
            }
          }
          break;

        case 'RAISING':
          // Animate target up
          if (targetFrame.animating)
          {
            const direction = Math.sign(this.cfg.targetMaxHeight - targetFrame.currentHeight);
            const moveDistance = this.cfg.targetAnimationSpeed * deltaTime * direction;
            const newHeight = targetFrame.currentHeight + moveDistance;

            // Check if we've reached the top
            if (newHeight >= this.cfg.targetMaxHeight)
            {
              targetFrame.currentHeight = this.cfg.targetMaxHeight;
              targetFrame.animating = false;

              // Transition back to IDLE state
              console.log(`${LOG_PREFIX_TARGET} Target ready (IDLE)`);
              this.animationState = 'IDLE';

              // Call completion callback if set
              if (this.onAnimationComplete)
              {
                this.onAnimationComplete();
                this.onAnimationComplete = null;
              }
            }
            else
            {
              targetFrame.currentHeight = newHeight;
            }
          }
          break;
      }

      // Update user target instance matrix
      position.set(targetFrame.xPos, targetFrame.baseHeight + targetFrame.currentHeight, -this.rangeDistance);
      matrix.compose(position, quaternion, scale);
      this.targetInstancedMesh.setMatrixAt(targetFrame.instanceId, matrix);
      this.updatePostMatrices(targetFrame);


      // Update scoring disc positions to follow target
      for (const disc of this.scoringDiscs)
      {
        disc.position.x = position.x + disc.userData.relativeX;
        disc.position.y = position.y + disc.userData.relativeY;
      }

      // Update spotter position to follow target
      this.updateSpotterPosition();
    }

    // Handle other targets (non-user targets) - only if match clock is running
    if (matchClockRunning)
    {
      for (let i = 0; i < this.targetFrames.length; i++)
      {
        const targetFrame = this.targetFrames[i];
        const animationState = this.targetAnimationStates[i];

        // Skip user's target - handled above
        if (i === this.userTargetIndex)
        {
          continue;
        }

        // Update time in current state
        animationState.timeInState += deltaTime;

        // Handle state transitions
        if (animationState.isUp)
        {
          // Target is up - check if it's time to drop
          if (animationState.timeInState >= animationState.nextDropTime)
          {
            animationState.isUp = false;
            animationState.timeInState = 0;

            // Play background shot sound for other targets via ResourceManager
            ResourceManager.audio.playSound('bg_shot_random');
          }
        }
        else
        {
          // Target is down - stay down for 3 seconds then go back up
          if (animationState.timeInState >= 3.0)
          {
            animationState.isUp = true;
            animationState.timeInState = 0;
            animationState.nextDropTime = Math.random() * 60 + 30; // 30-90 seconds (avg 1/min)
          }
        }

        // Animate to target position
        const targetHeight = animationState.isUp ? 0 : this.cfg.targetMinHeight;

        if (targetFrame.animating)
        {
          const direction = Math.sign(targetHeight - targetFrame.currentHeight);
          const moveDistance = this.cfg.targetAnimationSpeed * deltaTime * direction;
          const newHeight = targetFrame.currentHeight + moveDistance;

          // Check if we've reached or passed the goal
          if ((direction > 0 && newHeight >= targetHeight) ||
            (direction < 0 && newHeight <= targetHeight))
          {
            targetFrame.currentHeight = targetHeight;
            targetFrame.animating = false;
          }
          else
          {
            targetFrame.currentHeight = newHeight;
          }
        }
        else if (Math.abs(targetFrame.currentHeight - targetHeight) > 0.01)
        {
          // Start animating if not at target position
          targetFrame.targetHeightGoal = targetHeight;
          targetFrame.animating = true;
        }

        // Update target instance matrix
        position.set(targetFrame.xPos, targetFrame.baseHeight + targetFrame.currentHeight, -this.rangeDistance);
        matrix.compose(position, quaternion, scale);
        this.targetInstancedMesh.setMatrixAt(targetFrame.instanceId, matrix);
        this.updatePostMatrices(targetFrame);

      }
    }

    // Mark instance matrices as needing update
    this.targetInstancedMesh.instanceMatrix.needsUpdate = true;
    this.postInstancedMesh.instanceMatrix.needsUpdate = true;
  }

  // ===== SHOT MARKERS =====

  /**
   * Clear the last shot marker
   */
  clearLastShotMarker()
  {
    if (this.lastShotMarker)
    {
      this.scene.remove(this.lastShotMarker); // Its geometry and material are shared
      this.lastShotMarker = null;
    }
  }

  /**
   * Mark shot with match-style animation (target lowers, lingers, raises with new spotter)
   */
  markShotWithAnimation(relativeX, relativeY, distance, score, isX, onComplete)
  {
    if (!this.userTarget)
    {
      console.warn('Cannot mark shot: no user target');
      return;
    }

    // Log scoring details
    const distanceFromCenter = Math.sqrt(relativeX ** 2 + relativeY ** 2);
    console.log(`${LOG_PREFIX_SCORING} Score: ${score}${isX ? 'X' : ''}, Distance from center: ${distanceFromCenter.toFixed(3)}yd`);

    // Store the new shot data to be applied when target raises
    this.pendingNewSpotterData = {
      relativeX: relativeX,
      relativeY: relativeY,
      distance: distance,
      score: score,
      isX: isX
    };

    // Store callback for when animation completes
    this.onAnimationComplete = onComplete;

    // Start the animation sequence by lowering the target
    console.log(`${LOG_PREFIX_TARGET} Lowering target for shot marking`);
    this.animationState = 'LOWERING';
    this.userTarget.targetHeightGoal = this.cfg.targetMinHeight;
    this.userTarget.animating = true;
  }

  /**
   * Check if target is ready for shooting (fully raised and idle)
   */
  isTargetReady()
  {
    return this.animationState === 'IDLE';
  }

  /**
   * Get current animation state
   */
  getAnimationState()
  {
    return this.animationState;
  }

  /**
   * Update spotter marker position to follow target
   */
  updateSpotterPosition()
  {
    if (!this.lastShotMarker || !this.userTarget) return;

    const targetCenter = this.getUserTargetCenter();
    if (!targetCenter) return;

    // Update spotter position based on target's current position
    this.lastShotMarker.position.set(
      targetCenter.x + this.spotterRelativeX,
      targetCenter.y + this.spotterRelativeY,
      targetCenter.z + 0.07 // Just off the face, pegged into the bullet hole
    );
  }

  // ===== SPOTTER AND SCORING DISCS =====

  /**
   * Spotter size. The rules allow up to 3 inches to 600 yards and 5 beyond. F-Class crews use
   * smaller ones, which leave the X ring in sight.
   */
  spotterInches(distance)
  {
    if (distance > 600) return 3;
    return distance > 400 ? 1.5 : 1;
  }

  /** White spotters mark hits in the aiming black, black ones hits anywhere else */
  spotterColor(relativeX, relativeY)
  {
    const ring = this.btkTarget.getAimingBlackRing();
    if (ring <= 0) return 'black';
    const radius = getBTK().Conversions.metersToYards(this.btkTarget.getRingInnerDiameter(ring)) / 2;
    return Math.hypot(relativeX, relativeY) < radius ? 'white' : 'black';
  }

  /**
   * Picture of a painted disc on its peg, with its shadow on the target behind. The sun is up and to the left.
   */
  createDiscTexture(color)
  {
    const size = 256,
      middle = size / 2,
      radius = middle * DISC_SHARE;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const context = canvas.getContext('2d');
    const circle = (x, y, r, fill) =>
    {
      context.fillStyle = fill;
      context.beginPath();
      context.arc(x, y, r, 0, 2 * Math.PI);
      context.fill();
    };
    context.filter = 'blur(4px)';
    circle(middle + 11, middle + 10, radius, 'rgba(0, 0, 0, 0.55)');
    context.filter = 'none';
    circle(middle, middle, radius, DISC_COLORS[color]);
    // The rim catches the sun on one side and turns away from it on the other
    const rim = context.createLinearGradient(middle - radius, middle - radius, middle + radius, middle + radius);
    rim.addColorStop(0.2, 'rgba(255, 255, 255, 0.35)');
    rim.addColorStop(0.5, 'rgba(0, 0, 0, 0)');
    rim.addColorStop(0.8, 'rgba(0, 0, 0, 0.4)');
    context.strokeStyle = rim;
    context.lineWidth = 7;
    context.beginPath();
    context.arc(middle, middle, radius - 3.5, 0, 2 * Math.PI);
    context.stroke();
    // End of the peg that holds it in the hole
    circle(middle + 3, middle + 3, size * 0.05, 'rgba(0, 0, 0, 0.45)');
    circle(middle, middle, size * 0.045, '#a98a5c');

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    return texture;
  }

  /**
   * Initialize what the discs share
   */
  initializeDiscResources()
  {
    this.discGeometry = new THREE.PlaneGeometry(1 / DISC_SHARE, 1 / DISC_SHARE); // Disc of one yard
    for (const color of Object.keys(DISC_COLORS))
    {
      const map = this.createDiscTexture(color);
      const material = new THREE.MeshStandardMaterial(
      {
        map,
        roughness: 0.8,
        transparent: true,
        depthWrite: false,
        polygonOffset: true, // A disc is very close to the target it hangs on
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -4
      });
      if (color === 'orange')
      {
        // Fluorescent paint turns some of the daylight's UV into orange
        material.emissive.set(0xffffff);
        material.emissiveMap = map;
        material.emissiveIntensity = 0.5;
      }
      this.discMaterials[color] = outdoors(material, this.uniforms, { key: 'plain' });
    }
  }

  /**
   * @param {string} color - From DISC_COLORS
   * @param {number} inches - Diameter
   */
  createDisc(color, inches)
  {
    const disc = new THREE.Mesh(this.discGeometry, this.discMaterials[color]);
    disc.scale.setScalar(inches * YARDS_PER_INCH);
    disc.renderOrder = color === 'orange' ? 2 : 3; // The spotter goes over a scoring disc
    return disc;
  }

  /**
   * F-Class scoring disc positions for a score, relative to target center.
   * Shared by the user-target and AI pit-service paths.
   * @returns {Array<{x:number, y:number}>}
   */
  discPositionsForScore(score, isX)
  {
    const frameHalfSize = this.cfg.targetSize / 2; // Discs sit at the frame corners/edges
    const gapYards = YARDS_PER_INCH; // 1 inch gap between disc and frame edge
    const discRadiusYards = SCORING_DISC_INCHES * YARDS_PER_INCH / 2;
    const edgePos = frameHalfSize - gapYards - discRadiusYards; // Position discs with 1" gap from edge

    if (score < 5)
    {
      // Miss: two discs in the bottom corners
      return [
      {
        x: -edgePos,
        y: -edgePos
      },
      {
        x: edgePos,
        y: -edgePos
      }];
    }
    if (score === 10 && isX)
    {
      // X-ring hit: 3 o'clock
      return [
      {
        x: edgePos,
        y: 0
      }];
    }
    const positions = {
      '10': [
      {
        x: edgePos,
        y: -edgePos
      }], // Bottom-right corner
      '9': [
      {
        x: 0,
        y: -edgePos
      }], // Bottom-center
      '8': [
      {
        x: -edgePos,
        y: -edgePos
      }], // Bottom-left corner
      '7': [
      {
        x: -edgePos,
        y: 0
      }], // 9 o'clock
      '6': [
      {
        x: edgePos,
        y: 0
      }], // 3 o'clock
      '5': [
      {
        x: edgePos,
        y: -edgePos
      }] // Bottom-right corner
    };
    return positions[score.toString()] || [];
  }

  /**
   * Add scoring disc(s) for a given score
   */
  addScoringDiscForScore(score, isX)
  {
    if (!this.userTarget) return;

    // Get user target center from instance
    const targetCenter = this.getUserTargetCenter();
    if (!targetCenter) return;

    const targetX = targetCenter.x;
    const targetY = targetCenter.y;

    const discZ = targetCenter.z + 0.06; // Just off the face, behind the spotter

    // Create and add disc(s)
    for (const pos of this.discPositionsForScore(score, isX))
    {
      const disc = this.createDisc('orange', SCORING_DISC_INCHES);
      disc.position.set(targetX + pos.x, targetY + pos.y, discZ);
      // Store relative position so we can update disc as target moves
      disc.userData.relativeX = pos.x;
      disc.userData.relativeY = pos.y;
      this.scene.add(disc);
      this.scoringDiscs.push(disc);
    }
  }

  /**
   * Clear all scoring discs
   */
  clearScoringDiscs()
  {
    for (const disc of this.scoringDiscs)
    {
      this.scene.remove(disc);
      // Don't dispose geometry/material as they're shared
    }
    this.scoringDiscs = [];
  }
}