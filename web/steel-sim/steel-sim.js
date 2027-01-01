import BallisticsToolkit from '../ballistics_toolkit_wasm.js';
import { clippedNormalVariation } from '../random.js';
import * as THREE from 'three';
import
{
  SteelTargetFactory
}
from './SteelTarget.js';
import
{
  DustCloudFactory
}
from './DustCloud.js';
import
{
  Landscape
}
from './Landscape.js';
import
{
  LoadingBar
}
from './LoadingBar.js';
import
{
  ReactiveTargetFactory
}
from './ReactiveTargets.js';
import
{
  ShardFactory,
  SlugFactory
}
from './LooseSteel.js';
import
{
  Terrain,
  bermRise,
  bermShape
}
from './Terrain.js';
import
{
  TargetRackFactory
}
from './TargetRack.js';
import
{
  CompositionRenderer
}
from './CompositionRenderer.js';
import
{
  Scope
}
from './Scope.js';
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
  RangeSignFactory
}
from './RangeSign.js';
import
{
  BermFactory
}
from './Berm.js';
import
{
  PrairieDogFactory
}
from './PrairieDog.js';
import
{
  BoarFactory
}
from './Boar.js';
import
{
  ZombieFactory
}
from './Zombie.js';
import
{
  ChunkFactory
}
from './Chunks.js';
import
{
  HUD
}
from './HUD.js';
import
{
  pageLayout
}
from './Layout.js';
import
{
  RenderStats
}
from './RenderStats.js';
import
{
  ImpactDetector
}
from './ImpactDetector.js';
import
{
  Config,
  initConfig,
  DEFAULT_PARAMS,
  LOAD_PRESETS
}
from './config.js';
import
{
  TimeManager
}
from './Time.js';
import
{
  ShotFactory
}
from './Shot.js';
import
{
  ShotRecord,
  nameOf
}
from './ShotRecord.js';
import
{
  ShotAnalysis
}
from './ShotAnalysis.js';
import
{
  WindField
}
from './WindArrows.js';
import
{
  SceneFreeze
}
from './SceneFreeze.js';
import
{
  Trace
}
from './Trace.js';
import
{
  tugCloth
}
from './WindMarkers.js';
import
{
  STUFF,
  bounceOff,
  glance,
  pierce,
  punchOf,
  roundNormal,
  reportOf,
  splatters,
  strikeOf,
  throughPlate,
  upsetBc
}
from './Impact.js';
import
{
  QualityManager
}
from './Quality.js';
import { createSettingsCookies } from '../settings-cookies.js';

const SettingsCookies = createSettingsCookies('steel_sim_');
import
{
  AudioManager
}
from './AudioManager.js';
import
{
  TextureManager
}
from './TextureManager.js';
import
{
  ModelManager
}
from './ModelManager.js';
import
{
  BallisticsTable
}
from './BallisticsTable.js';
import
{
  ImpactMarkFactory
}
from './ImpactMark.js';

// ===== COORDINATE SYSTEM =====
// BTK and Three.js use the SAME coordinate system:
// X=crossrange (positive = right), Y=up, Z=-downrange (negative = downrange)
// All internal values are in SI units (meters, m/s, kg, radians)

// ===== PLATFORM DETECTION =====
// Detect iOS (iPad, iPhone, iPod, or iPadOS on Mac)
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

// ===== SHARED RESOURCE MANAGERS =====
// Load resources on page load and reuse across restarts
let sharedTextureManager = null;
let sharedModelManager = null;
let sharedAudioManager = null;
let resourcesReady = false;
let resourceLoadingPromise = null;
let loadingBar = null;

/**
 * Initialize shared resource managers (load on page load)
 * @returns {Promise<void>}
 */
async function initializeResources()
{
  // If already loading, return the existing promise
  if (resourceLoadingPromise)
  {
    return resourceLoadingPromise;
  }

  // If already loaded, return immediately
  if (resourcesReady)
  {
    return Promise.resolve();
  }

  resourceLoadingPromise = (async () =>
  {
    console.log('[SteelSim] Loading resources...');

    // Create managers
    sharedTextureManager = new TextureManager();
    sharedModelManager = new ModelManager();
    sharedAudioManager = new AudioManager();

    // Load all resources in parallel
    const downloads = Promise.all([
      sharedTextureManager.loadAll(null), // No renderer yet, anisotropy updated later
      sharedModelManager.loadAll(), // Models including prairie dog
      sharedAudioManager.loadAll() // Audio files
    ]);
    // Shares go by download size
    const progress = () => 0.15 * sharedTextureManager.loadingProgress + 0.5 * sharedModelManager.loadingProgress + 0.35 * sharedAudioManager.loadingProgress;
    const watch = setInterval(() => loadingBar?.set(progress()), 100);
    try
    {
      // Work out the land and paint the bullet marks while the files come in
      await loadingBar?.step(progress());
      initConfig();
      Landscape.prepare();
      await loadingBar?.step(progress());
      ImpactMarkFactory.prepare();
      await downloads;
    }
    finally
    {
      clearInterval(watch);
    }

    resourcesReady = true;
    console.log('[SteelSim] All resources loaded');
  })();

  return resourceLoadingPromise;
}

// ===== STEEL SIMULATOR CLASS =====

// Settings that decide how the bullet flies and where the rifle is zeroed
const FLIGHT_KEYS = ['mv_mps', 'bc', 'dragFunction', 'diameter_m', 'weight_kg', 'length_m', 'twist_mPerTurn', 'zeroDistance_m', 'scopeHeight_m'];
const HOG_HIDE = new THREE.Color(0.03, 0.022, 0.018),
  DOG_HIDE = new THREE.Color(0.30, 0.19, 0.10);

const SETTING_KEYS = [...FLIGHT_KEYS, 'mvSd_mps', 'rifleAccuracy_rad', 'windPreset', 'windMarker', 'scopeType', 'recoilPreset', 'graphics',
  'hogsEnabled', 'prairieDogsEnabled', 'zombiesEnabled', 'opticalEffectsEnabled', 'rangeFinderEnabled', 'bdcEnabled', 'flyWithBulletEnabled'
];

class SteelSimulator
{
  constructor(canvas, params = {})
  {
    this.canvas = canvas;

    // Every setting from getGameParams(), in SI units. No defaults here.
    for (const key of SETTING_KEYS)
    {
      if (params[key] === undefined) throw new Error(`Missing setting ${key}. Use getGameParams() to read them from the menu.`);
      this[key] = params[key];
    }

    // Downrange wind markers: classic flags or more-3D wind socks
    this.markerFactory = this.windMarker === 'socks' ? WindSockFactory : WindFlagFactory;
    this.markerColliders = [];

    this.flyCamShot = null;
    this.flyCamHoldUntilMs = null; // After impact, hold cam for a moment before exiting

    // A closer look at the last shot
    this.analysis = null;
    this.analyzeButton = null;
    this.lastShot = null; // ShotRecord
    this.impactFreeze = null; // The range just after it struck
    this.presentFreeze = null; // The range to come back to
    this.lockAgain = false; // Aiming when it was opened
    this.analysisWanted = false;

    // State
    this.isRunning = false;
    this.animationId = null;
    this.btk = null;

    // Scene and rendering
    this.scene = null;
    this.camera = null;
    this.compositionRenderer = null;
    this.scope = null; // Rifle scope
    this.raycaster = null;
    this.scopeLayer = null;
    this.landscape = null;

    // Scope and shooting
    this.scopeMode = false;
    this.rifleZero = null;

    // Touch state for mobile pinch zoom and pan
    this.touchState = {
      active: false,
      lastPinchDistance: 0,
      lastTouchPos:
      {
        x: 0,
        y: 0
      },
      lastThreeFingerPos:
      {
        x: 0,
        y: 0
      }, // For three-finger dial adjustment
      touchStartTime: 0,
      touchMoved: false,
      aiming: false, // This touch aims and fires: it began anywhere but on the dial
      onScope: false, // This touch began on the scope
      canFire: false, // A tap here fires. Not right beside the dial, where it is more likely a missed button
      activeDialAction: null, // For dial button hold-to-repeat
      focusTriggered: false // Track if long-press focus has been triggered for this touch
    };

    // Dial repeat state
    this.dialRepeatTimeout = null;
    this.dialRepeatInterval = null;

    // HUD
    this.hud = null;

    // Physics and effects
    this.windGenerator = null;
    this.timeManager = null;

    // Audio
    this.audioManager = null;

    // Textures and models (shared, loaded on page load)
    this.textureManager = null;
    this.modelManager = null;

    // Event handler references for cleanup
    this.boundHandlers = {};

    // Render statistics collector (handles both render stats and FPS tracking)
    this.renderStats = new RenderStats();
  }

  // ===== LIFECYCLE METHODS =====

  async start()
  {
    try
    {
      // Load BTK module (reuse if already loaded)
      if (!this.btk)
      {
        this.btk = await BallisticsToolkit();
        window.btk = this.btk;
      }

      // Initialize config with SI unit values
      initConfig();

      // Initialize time manager
      this.timeManager = new TimeManager();
      this.timeManager.start();

      // Reuse shared resource managers (or create if first time)
      if (!sharedTextureManager || !sharedModelManager || !sharedAudioManager)
      {
        await initializeResources();
      }
      this.textureManager = sharedTextureManager;
      this.modelManager = sharedModelManager;
      this.audioManager = sharedAudioManager;

      // Start background noise loop (this unlocks audio context for immediate playback)
      await this.audioManager.startLoop('background_noise', 1.0);

      // Setup ballistics (computes rifle zero)
      await loadingBar.step(0.02, 'Zeroing the rifle');
      this.setupBallistics();

      // Setup scene (will load textures after renderer is available)
      await this.setupScene();

      // Update HUD with correct scope type after scope is created
      this.updateHudDial();

      // Start animation loop
      this.isRunning = true;
      this.animate();
    }
    catch (e)
    {
      console.error('Failed to initialize:', e);
      showError('Failed to load steel simulator. Please refresh the page.');
      throw e;
    }
  }

  destroy()
  {
    // Stop animation
    this.stop();

    // Stop any active dial repeat
    this.stopDialRepeat();

    this.lockAgain = false;
    this.analysis?.close(); // Puts the range back first
    this.analysis?.dispose();
    this.analyzeButton?.remove();

    // Drop fly-cam reference; the underlying shot is owned by ShotFactory and
    // will be disposed by ShotFactory.deleteAll() below.
    this.flyCamShot = null;
    this.flyCamHoldUntilMs = null;

    // Remove event listeners
    if (this.boundHandlers.onMouseWheel)
    {
      document.removeEventListener('wheel', this.boundHandlers.onMouseWheel);
    }
    if (this.boundHandlers.onMouseMove)
    {
      this.canvas.removeEventListener('mousemove', this.boundHandlers.onMouseMove);
    }
    if (this.boundHandlers.onMouseDown)
    {
      this.canvas.removeEventListener('mousedown', this.boundHandlers.onMouseDown);
    }
    if (this.boundHandlers.onContextMenu)
    {
      this.canvas.removeEventListener('contextmenu', this.boundHandlers.onContextMenu);
    }
    if (this.boundHandlers.onMouseUp)
    {
      window.removeEventListener('mouseup', this.boundHandlers.onMouseUp);
    }
    if (this.boundHandlers.onKeyDown)
    {
      window.removeEventListener('keydown', this.boundHandlers.onKeyDown);
    }
    if (this.boundHandlers.onKeyUp)
    {
      window.removeEventListener('keyup', this.boundHandlers.onKeyUp);
    }
    if (this.boundHandlers.onPointerLockChange)
    {
      document.removeEventListener('pointerlockchange', this.boundHandlers.onPointerLockChange);
    }
    if (this.boundHandlers.onWindowResize)
    {
      window.removeEventListener('resize', this.boundHandlers.onWindowResize);
    }
    if (this.boundHandlers.onFullscreenChange)
    {
      document.removeEventListener('fullscreenchange', this.boundHandlers.onFullscreenChange);
    }

    // Remove touch event listeners
    if (this.boundHandlers.onTouchStart)
    {
      this.canvas.removeEventListener('touchstart', this.boundHandlers.onTouchStart);
    }
    if (this.boundHandlers.onTouchMove)
    {
      this.canvas.removeEventListener('touchmove', this.boundHandlers.onTouchMove);
    }
    if (this.boundHandlers.onTouchEnd)
    {
      this.canvas.removeEventListener('touchend', this.boundHandlers.onTouchEnd);
    }

    // Clean up factories
    ShotFactory.deleteAll();
    ShardFactory.deleteAll();
    ChunkFactory.deleteAll();
    SlugFactory.deleteAll(); // First: they are drawn with the plates' materials
    SteelTargetFactory.deleteAll();
    ReactiveTargetFactory.deleteAll();
    TargetRackFactory.deleteAll();
    DustCloudFactory.dispose(); // Full dispose to allow re-initialization
    Trace.clear();
    WindFlagFactory.deleteAll(); // clear both marker types regardless of selection
    WindSockFactory.deleteAll();
    RangeSignFactory.deleteAll();
    BermFactory.deleteAll();
    ImpactMarkFactory.dispose();
    PrairieDogFactory.dispose();
    BoarFactory.dispose();
    ZombieFactory.dispose();

    // Clean up BTK objects
    this.disposeRifleZero();
    if (this.windGenerator)
    {
      this.windGenerator.delete();
      this.windGenerator = null;
    }
    if (this.impactDetector)
    {
      this.impactDetector.dispose();
      this.impactDetector = null;
    }

    // Clean up Three.js objects
    if (this.landscape)
    {
      this.landscape.dispose();
      this.landscape = null;
    }

    // Clear references to shared managers (but don't dispose them)
    // They persist across restarts for faster reload
    this.textureManager = null;
    this.modelManager = null;
    this.audioManager?.stopCracks();
    this.audioManager = null; // Audio manager is shared, don't dispose
    if (this.hud)
    {
      this.hud.dispose();
      this.hud = null;
    }
    if (this.scope)
    {
      this.scope.dispose();
      this.scope = null;
    }

    // Dispose CompositionRenderer (handles render targets, composition scene)
    if (this.compositionRenderer)
    {
      this.compositionRenderer.dispose();
      this.compositionRenderer = null;
    }

    // Clear remaining references
    this.scene = null;
    this.camera = null;
    this.timeManager = null;
  }

  stop()
  {
    this.isRunning = false;
    if (this.animationId !== null)
    {
      cancelAnimationFrame(this.animationId);
      this.animationId = null;
    }
  }


  // ===== BALLISTICS SETUP =====

  disposeRifleZero()
  {
    if (!this.rifleZero) return;
    for (const key of ['bullet', 'atmosphere', 'zeroedVelocity', 'zeroedBullet']) this.rifleZero[key]?.delete();
    this.rifleZero = null;
  }

  setupBallistics()
  {
    const btk = this.btk;
    if (!btk) throw new Error('BTK module not loaded');

    // Bullet parameters are already in SI units
    const bulletMass_kg = this.weight_kg;
    const bulletDiameter_m = this.diameter_m;
    const bulletLength_m = this.length_m;
    const muzzleVel_mps = this.mv_mps;

    // Create base bullet
    const baseBullet = new btk.Bullet(
      bulletMass_kg,
      bulletDiameter_m,
      bulletLength_m,
      this.bc,
      this.dragFunction === 'G1' ? btk.DragFunction.G1 : btk.DragFunction.G7
    );

    // Create atmosphere (standard conditions)
    const atmosphere = new btk.Atmosphere();

    // Zero range and scope height are already in SI units
    const zeroRange_m = this.zeroDistance_m;
    const scopeHeight_m = this.scopeHeight_m;

    // Target position in LOCAL coordinates (origin at bore)
    // Target is at scope height above bore, at zero range downrange
    const targetPos = new btk.Vector3D(0, scopeHeight_m, -zeroRange_m);

    // Use BTK's computeZero to find the launch angle that makes the bullet
    // pass 2" above the bore at 100 yards with NO wind.
    const simulator = new btk.BallisticsSimulator();
    simulator.setInitialBullet(baseBullet);
    simulator.setAtmosphere(atmosphere);

    // Zero with no wind
    const zeroWind = new btk.Vector3D(0, 0, 0);
    simulator.setWind(zeroWind);
    zeroWind.delete();

    // Calculate spin rate from twist rate (already in SI units: m/turn)
    const spinRate = btk.Bullet.computeSpinRateFromTwist(muzzleVel_mps, this.twist_mPerTurn);

    // Compute zero
    const zeroedBullet = simulator.computeZero(
      muzzleVel_mps,
      targetPos,
      0.001, // dt (1ms)
      1000, // max_iterations (increased for spin effects)
      1e-6, // tolerance (m): 1mm left ~0.038 MOA of residual at a 100yd zero
      spinRate // spin_rate
    );

    // Log the zeroed bullet velocity to show elevation and windage
    const zeroVelBtk = zeroedBullet.getVelocity();
    const zeroVelMag = Math.sqrt(zeroVelBtk.x * zeroVelBtk.x + zeroVelBtk.y * zeroVelBtk.y + zeroVelBtk.z * zeroVelBtk.z);

    // Calculate angles from velocity components (X=right, Y=up, Z=towards-camera where negative Z=downrange)
    const elevationRad = Math.asin(zeroVelBtk.y / zeroVelMag);
    const windageRad = Math.atan2(zeroVelBtk.x, -zeroVelBtk.z);
    const elevationMoa = btk.Conversions.radiansToMoa(elevationRad);
    const windageMoa = btk.Conversions.radiansToMoa(windageRad);

    console.log(`[Zero] ${btk.Conversions.metersToYards(this.zeroDistance_m).toFixed(0)}yd @ ${btk.Conversions.mpsToFps(this.mv_mps).toFixed(0)}fps: ${elevationMoa.toFixed(2)} MOA elevation, ${windageMoa.toFixed(3)} MOA windage`);

    // Store the zeroed configuration
    this.rifleZero = {
      bullet: baseBullet,
      zeroedVelocity: zeroVelBtk,
      zeroedBullet: zeroedBullet, // Store full bullet to get spin rate
      atmosphere: atmosphere,
      scopeHeight_m: scopeHeight_m,
      spinRate: spinRate,
      bulletParams:
      {
        mass: bulletMass_kg,
        diameter: bulletDiameter_m,
        length: bulletLength_m,
        bc: this.bc,
        dragFunction: this.dragFunction
      }
    };

    // Cleanup
    targetPos.delete();
    simulator.delete();

    // Build ballistics table (drop table) for estimating impact points
    this.ballisticsTable = new BallisticsTable();
    this.ballisticsTable.build(this.rifleZero,
    {
      maxRange_m: Config.LANDSCAPE_CONFIG.groundLength * 1.25,
      rangeStep_m: btk.Conversions.yardsToMeters(25) // 25 yard steps
    });
  }

  /**
   * Estimate where the shooter is looking based on total scope angle (dial + holdover).
   * @returns {Object} {x, y, z, range} in meters, or null if no valid estimate
   */
  estimateBulletImpactPoint()
  {
    if (!this.ballisticsTable || !this.scope) return null;

    const totalAngle = this.scope.getTotalAngleMRAD();
    return this.ballisticsTable.estimateImpactPoint(
      totalAngle.elevation,
      totalAngle.windage,
      Config.SHOOTER_HEIGHT
    );
  }

  // ===== SCENE SETUP =====

  /**
   * Have the graphics card start on the shaders of everything in the scene so far, all at once.
   * Left to the first frame, they would be made one by one with the page frozen.
   */
  requestShaders()
  {
    const renderer = this.compositionRenderer.renderer;
    // Shaders depend on what they draw to, and the scope draws to a texture
    const target = new THREE.WebGLRenderTarget(1, 1,
    {
      type: THREE.HalfFloatType
    });
    renderer.setRenderTarget(target);
    renderer.compile(this.scene, new THREE.PerspectiveCamera());
    renderer.setRenderTarget(null);
    target.dispose();
  }

  /** Request the last shaders and wait until all are ready */
  async prepareShaders(from, to)
  {
    const renderer = this.compositionRenderer.renderer;
    this.requestShaders();
    renderer.compile(this.compositionRenderer.compositionScene, this.compositionRenderer.compositionCamera);

    const programs = [...renderer.info.programs];
    const middle = from + (to - from) * 0.75;
    const giveUpAt = performance.now() + 30000; // The first frame then waits for the rest itself
    while (performance.now() < giveUpAt)
    {
      const ready = programs.filter(program => program.isReady()).length;
      if (ready === programs.length) break;
      await loadingBar.step(from + (middle - from) * ready / programs.length);
    }
    // Even finished shaders take a while the first time they are touched. Do that here too, in short stretches.
    let pauseAt = 0;
    for (let i = 0; i < programs.length; i++)
    {
      if (performance.now() > pauseAt)
      {
        await loadingBar.step(middle + (to - middle) * i / programs.length);
        pauseAt = performance.now() + 40;
      }
      programs[i].getUniforms();
    }
  }

  async setupScene()
  {
    // Check for debug mode once at the start
    const urlParams = new URLSearchParams(window.location.search);
    const debugMode = this.debugMode = urlParams.get('debug') === '1';

    await loadingBar.step(0.05, 'Checking the graphics card');

    // Create scene
    this.scene = new THREE.Scene();

    // How much work the graphics do. Changes nothing about the shooting.
    this.quality = new QualityManager(this.graphics, (level) => this.applyQuality(level));

    // Setup composition renderer
    this.compositionRenderer = new CompositionRenderer(
    {
      canvas: this.canvas,
      pixelRatioLimit: this.quality.level.pixelRatio,
      renderStats: this.renderStats // Pass render stats collector
    });

    // Load textures now that renderer is available
    await this.textureManager.loadAll(this.compositionRenderer.renderer);


    // Create HUD overlay
    this.hud = new HUD(
    {
      compositionScene: this.compositionRenderer.compositionScene
    });
    await loadingBar.step(0.12, 'Laying out the land');
    // Create the range: ground, sky, light, plants
    this.landscape = new Landscape(this.scene,
    {
      renderer: this.compositionRenderer.renderer,
      quality: this.quality.level,
      textureManager: this.textureManager,
      modelManager: this.modelManager
    });

    const land = [...this.scene.children]; // Stays as it is when the range is frozen
    const getLand = () => [...new Set([...land, ...this.landscape.vegetation.treeMeshes])];
    this.impactFreeze = new SceneFreeze(this.scene, getLand);
    this.presentFreeze = new SceneFreeze(this.scene, getLand);

    this.requestShaders(); // These take the longest, and can go on while the rest gets built

    // Dust and splash use the landscape's noise texture
    DustCloudFactory.initialize(this.scene, this.landscape.uniforms, (x, z) => this.landscape.getHeightAt(x, z));
    this.createFlyCamBullet();

    await loadingBar.step(0.34, 'Putting up wind flags');
    // Initialize impact mark factory for bullet holes
    ImpactMarkFactory.init(this.scene);

    // Initialize wind generator
    this.setupWindGenerator();

    // Create wind flags at configured positions
    this.createWindFlags();

    this.prepareCrack();

    this.createAnalysis();

    // The scope's place on the page
    this.scopeLayer = this.compositionRenderer.createLayer();
    this.placeEverything();

    this.scope = new Scope(
    {
      scene: this.scene,
      landscape: this.landscape,
      quality: this.quality.level,
      layer: this.scopeLayer,
      renderStats: this.renderStats, // Pass render stats collector
      audioManager: this.audioManager, // Pass audio manager for scope click sounds
      // Scope optical spec (4–40x, 25 ft @ 100 yd at 4x)
      minZoomX: 4.0,
      maxZoomX: 40.0,
      lowFovFeet: 25,
      opticalEffectsEnabled: this.opticalEffectsEnabled,
      rangeFinderEnabled: this.rangeFinderEnabled,
      bdcEnabled: this.bdcEnabled,
      windGenerator: this.windGenerator,
      scopeType: this.scopeType,
      recoilPreset: this.recoilPreset,
      ballisticsTable: this.ballisticsTable, // For drop indicator
      cameraPosition:
      {
        x: 0,
        y: Config.SHOOTER_HEIGHT,
        z: 0
      },
      initialLookAt:
      {
        x: 0,
        y: Config.SHOOTER_HEIGHT, // Look at horizon (same height as camera)
        z: -Config.LANDSCAPE_CONFIG.groundLength
      }
    });
    this.camera = this.scope.getCamera(); // For raycasting

    // Create target racks (each rack builds its targets immediately)
    await loadingBar.step(0.38, 'Hanging the steel');
    this.createTargetRacks();
    await loadingBar.step(0.48);

    // Draw all rack frames as one mesh
    TargetRackFactory.initializeFrames(this.scene, this.landscape.uniforms);

    // Initialize merged geometry for all steel targets (1 draw call)
    SteelTargetFactory.initializeMergedMesh(this.scene, this.landscape.uniforms);

    // Initialize instanced chain mesh for all targets
    SteelTargetFactory.setLinkSides(this.quality.level.linkSides);
    SteelTargetFactory.initializeChainInstancing(this.scene);

    // Wheels, hinges and the plates on them
    ReactiveTargetFactory.initialize(this.scene, this.landscape.uniforms);

    // Steel that comes off lands on the ground or a berm
    this.berms = Config.TARGET_RACKS_CONFIG.map(bermShape).filter(Boolean);
    ShardFactory.init(this.scene, (x, z) => this.surfaceAt(x, z));
    SlugFactory.init(this.scene, (x, z) => this.surfaceAt(x, z));
    ChunkFactory.init(this.scene, (x, z) => this.surfaceAt(x, z));
    PrairieDogFactory.surface = (x, z) => this.surfaceAt(x, z);

    // Each rack casts its own shadow
    TargetRackFactory.getAll().forEach(rack => this.landscape.shadows.addRack(rack));
    this.landscape.shadows.setEnabled(this.quality.level.shadows);

    // Create impact detector and register steel targets
    await loadingBar.step(0.52);
    this.setupImpactDetector();

    // Things to hunt. They need the impact detector.
    if (this.prairieDogsEnabled) this.createPrairieDogs();
    if (this.hogsEnabled) this.createHogs();
    if (this.zombiesEnabled) this.createZombies();

    // Create debug cubes at 1000 yards for reticle scale verification (always in debug mode, regardless of hunting)
    if (debugMode)
    {
      const btk = window.btk;
      const range1000yd = btk.Conversions.yardsToMeters(1000);
      const cubeZ = -range1000yd; // 1000 yards downrange

      // 8 MRAD square at 1000 yards
      // angle = 8 mrad = 8 / 1000 rad, size = angle * distance
      const cube8MradSize = range1000yd * (8.0 / 1000.0);
      const cube8MradGeom = new THREE.PlaneGeometry(cube8MradSize, cube8MradSize);
      const cube4YardMat = new THREE.MeshBasicMaterial(
      {
        color: 0x00ff00, // Bright green
        wireframe: false, // Solid for visibility
        transparent: true,
        opacity: 0.5,
        side: THREE.DoubleSide
      });
      const cube8Mrad = new THREE.Mesh(cube8MradGeom, cube4YardMat);
      cube8Mrad.position.set(0, Config.SHOOTER_HEIGHT, cubeZ); // Dead center, at shooter height
      cube8Mrad.renderOrder = 1000; // Render on top
      this.scene.add(cube8Mrad);
      this.debugCube4Yard = cube8Mrad;

      // 10 MOA square at 1000 yards
      // angle = moaToRadians(10), size = angle * distance
      const angle10MoaRad = btk.Conversions.moaToRadians(10.0);
      const cube10MoaSize = angle10MoaRad * range1000yd;
      const cube4MOAGeom = new THREE.PlaneGeometry(cube10MoaSize, cube10MoaSize);
      const cube4MOAMat = new THREE.MeshBasicMaterial(
      {
        color: 0xff00ff, // Bright magenta
        wireframe: false, // Solid for visibility
        transparent: true,
        opacity: 0.5,
        side: THREE.DoubleSide
      });
      const cube4MOA = new THREE.Mesh(cube4MOAGeom, cube4MOAMat);
      cube4MOA.position.set(0, Config.SHOOTER_HEIGHT, cubeZ); // Dead center, at shooter height
      cube4MOA.renderOrder = 1000; // Render on top
      this.scene.add(cube4MOA);
      this.debugCube4MOA = cube4MOA;

      console.log(`[Debug] Created 8 mrad square (${cube8MradSize.toFixed(3)}m) at 1000 yards, position (${cube8Mrad.position.x.toFixed(1)}, ${cube8Mrad.position.y.toFixed(1)}, ${cubeZ.toFixed(1)})`);
      console.log(`[Debug] Created 10 MOA square (${cube10MoaSize.toFixed(3)}m) at 1000 yards, position (${cube4MOA.position.x.toFixed(1)}, ${cube4MOA.position.y.toFixed(1)}, ${cubeZ.toFixed(1)})`);
    }

    // Setup raycaster for scope-based shooting
    this.raycaster = new THREE.Raycaster();

    await loadingBar.step(0.56, 'Preparing the graphics');
    await this.prepareShaders(0.56, 0.95);
    await loadingBar.step(0.96, 'Almost ready');

    // Setup event listeners
    this.setupEventListeners();

    // Ensure renderer uses the final CSS size on first layout
    this.onWindowResize();

    // Set all materials to wireframe for debugging if debug=1 is in URL
    // Do this at the end so it includes all objects (targets, berms, etc.)
    if (debugMode)
    {
      console.log('[SteelSim] Debug mode enabled - wireframe rendering active');
      this.scene.traverse((object) =>
      {
        if (object.isMesh)
        {
          if (Array.isArray(object.material))
          {
            object.material.forEach(mat =>
            {
              mat.wireframe = true;
              mat.transparent = true;
              mat.opacity = 0.8;
            });
          }
          else if (object.material)
          {
            object.material.wireframe = true;
            object.material.transparent = true;
            object.material.opacity = 0.8;
          }
        }
      });
    }

    const vertexCount = this.countSceneVertices(this.scene);
    console.log(`[Debug] Total scene vertices: ${vertexCount.toLocaleString()}`);
  }

  /**
   * Count total vertices in a Three.js scene by traversing all meshes
   * @param {THREE.Scene} scene - The scene to count vertices in
   * @returns {number} Total vertex count
   */
  countSceneVertices(scene)
  {
    let totalVertices = 0;

    scene.traverse((object) =>
    {
      if (object.isMesh && object.geometry)
      {
        const geometry = object.geometry;
        const positionAttribute = geometry.getAttribute('position');
        if (positionAttribute)
        {
          // Count unique vertices (position attribute length / 3)
          totalVertices += positionAttribute.count;
        }
      }
    });

    return totalVertices;
  }

  /** Lay out the scope, readouts and dial for the shape of the page. See Layout.js. */
  placeEverything()
  {
    const layout = pageLayout(this.compositionRenderer.getAspect());
    this.scopeLayer.place(layout.scope.x, layout.scope.y, layout.scope.diameter);
    this.hud.place(layout, this.compositionRenderer.canvasHeight);
    this.analyzeButton.style.left = `${(layout.button.x / this.compositionRenderer.getAspect() + 1) * 50}%`;
    this.analyzeButton.style.top = `${(1 - layout.button.y) * 50}%`;
  }

  setupWindGenerator()
  {
    const btk = this.btk;
    // All config values are in meters (SI units)
    const halfWidth = Config.LANDSCAPE_CONFIG.groundWidth / 2;

    // Calculate wind box corners in BTK coordinates (meters) - same coordinate system as Three.js
    const minCorner = new btk.Vector3D(
      -Config.WIND_CONFIG.boxPadding, // X = crossrange (left edge)
      0, // Y = up (ground level)
      Config.WIND_CONFIG.boxPadding // Z = -downrange (near edge, positive = towards camera)
    );
    const maxCorner = new btk.Vector3D(
      halfWidth + Config.WIND_CONFIG.boxPadding, // X = crossrange (right edge)
      Config.WIND_CONFIG.boxHeight, // Y = up (top of box)
      -(Config.LANDSCAPE_CONFIG.groundLength + Config.WIND_CONFIG.boxPadding) // Z = -downrange (far edge, negative = downrange)
    );

    // Get available wind presets and use configured default (or first available)
    if (!btk.WindPresets)
    {
      minCorner.delete();
      maxCorner.delete();
      throw new Error('WindPresets not available in BTK module');
    }

    const presetList = btk.WindPresets.listPresets();
    const presetNames = [];
    for (let i = 0; i < presetList.size(); i++)
    {
      presetNames.push(presetList.get(i));
    }
    if (presetNames.length === 0)
    {
      minCorner.delete();
      maxCorner.delete();
      throw new Error('No wind presets available');
    }

    const windPresetName = presetNames.includes(this.windPreset) ? this.windPreset : presetNames[0];
    this.windGenerator = btk.WindPresets.getPreset(windPresetName, minCorner, maxCorner);

    // Clean up temporary vectors
    minCorner.delete();
    maxCorner.delete();
  }

  setupEventListeners()
  {
    // Bind event handlers to this context
    this.boundHandlers.onMouseWheel = (e) => this.onMouseWheel(e);
    this.boundHandlers.onMouseMove = (e) => this.onMouseMove(e);
    this.boundHandlers.onMouseDown = (e) => this.onMouseDown(e);
    this.boundHandlers.onMouseUp = (e) => this.onMouseUp(e);
    this.boundHandlers.onContextMenu = (e) => this.onContextMenu(e);
    this.boundHandlers.onKeyDown = (e) => this.onKeyDown(e);
    this.boundHandlers.onKeyUp = (e) => this.onKeyUp(e);
    this.boundHandlers.onPointerLockChange = () => this.onPointerLockChange();
    this.boundHandlers.onWindowResize = () => this.onWindowResize();

    // Add event listeners
    document.addEventListener('wheel', this.boundHandlers.onMouseWheel,
    {
      passive: false
    });
    this.canvas.addEventListener('mousemove', this.boundHandlers.onMouseMove);
    this.canvas.addEventListener('mousedown', this.boundHandlers.onMouseDown);
    this.canvas.addEventListener('contextmenu', this.boundHandlers.onContextMenu);
    window.addEventListener('mouseup', this.boundHandlers.onMouseUp);
    window.addEventListener('keydown', this.boundHandlers.onKeyDown);
    window.addEventListener('keyup', this.boundHandlers.onKeyUp);
    document.addEventListener('pointerlockchange', this.boundHandlers.onPointerLockChange);
    window.addEventListener('resize', this.boundHandlers.onWindowResize);

    // Fullscreen change needs delayed resize to let layout update
    this.boundHandlers.onFullscreenChange = () =>
    {
      // Wait for layout to update before resizing
      requestAnimationFrame(() =>
      {
        requestAnimationFrame(() =>
        {
          this.onWindowResize();
        });
      });
    };
    document.addEventListener('fullscreenchange', this.boundHandlers.onFullscreenChange);

    // Touch event listeners for mobile
    this.boundHandlers.onTouchStart = (e) => this.onTouchStart(e);
    this.boundHandlers.onTouchMove = (e) => this.onTouchMove(e);
    this.boundHandlers.onTouchEnd = (e) => this.onTouchEnd(e);
    this.canvas.addEventListener('touchstart', this.boundHandlers.onTouchStart,
    {
      passive: false
    });
    this.canvas.addEventListener('touchmove', this.boundHandlers.onTouchMove,
    {
      passive: false
    });
    this.canvas.addEventListener('touchend', this.boundHandlers.onTouchEnd,
    {
      passive: false
    });
  }

  onWindowResize()
  {
    if (!this.canvas || !this.compositionRenderer) return;

    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;

    this.compositionRenderer.handleResize(width, height);
    this.placeEverything();
    this.analysis?.resize();
  }

  // ===== TARGET RACK CREATION =====

  addTargetRack(config)
  {
    const
    {
      x,
      z,
      rackWidth,
      rackHeight,
      targets
    } = config;
    if (!this.landscape) throw new Error('Landscape must be initialized');

    const groundHeight = this.landscape.getHeightAt(x, z);
    const halfWidth = rackWidth / 2;

    const options = {
      bottomLeft:
      {
        x: x - halfWidth,
        y: groundHeight,
        z
      },
      topRight:
      {
        x: x + halfWidth,
        y: groundHeight + rackHeight,
        z
      },
      scene: this.scene,
      landscape: this.landscape
    };
    if (config.reactive) return ReactiveTargetFactory.create(config, options);

    const rack = TargetRackFactory.create(options);

    targets.forEach(target => rack.addTarget(target));
    rack.buildTargets();
    return rack;
  }

  createTargetRacks()
  {
    if (!this.landscape) return;

    const btk = this.btk;

    // Create target racks from configuration
    for (const rackConfig of Config.TARGET_RACKS_CONFIG)
    {
      this.addTargetRack(rackConfig);

      // Create range sign next to each rack
      const distanceYards = Math.round(btk.Conversions.metersToYards(-rackConfig.z));
      const groundHeight = this.landscape.getHeightAt(rackConfig.x, rackConfig.z);

      // Position sign to the right of the rack, slightly behind it
      const signOffset = rackConfig.rackWidth / 2 + 0.5; // 0.5m to the right of rack edge
      const signPosition = new THREE.Vector3(
        rackConfig.x + signOffset,
        groundHeight,
        rackConfig.z + 0.3 // Slightly behind rack (towards shooter)
      );

      RangeSignFactory.create(
      {
        position: signPosition,
        text: `${distanceYards}`
      });

      // Create berm behind rack if enabled (default true)
      const shape = bermShape(rackConfig);
      if (shape)
      {
        BermFactory.create(
        {
          shape,
          scene: this.scene,
          landscape: this.landscape
        });
      }
    }
  }

  createWindFlags()
  {
    if (!this.landscape) return;

    // Positions from configuration, moved where a hill or berm would hide the marker
    const positions = [];
    for (const flagConfig of Config.WIND_FLAGS)
    {
      const spot = this.landscape.terrain.openSpot(flagConfig.x, flagConfig.z, positions);
      positions.push(
      {
        x: spot.x,
        y: this.landscape.getHeightAt(spot.x, spot.z),
        z: spot.z
      });
    }

    // Create all instanced markers (flags or socks) at once
    this.markerFactory.createFlagsAtPositions(this.scene, positions, this.landscape.uniforms);
  }

  setupImpactDetector()
  {
    // Create impact detector with world bounds
    const halfWidth = Config.LANDSCAPE_CONFIG.groundWidth / 2;
    const groundLength = Config.LANDSCAPE_CONFIG.groundLength;

    this.impactDetector = new ImpactDetector(
    {
      binSize: 10.0, // 10 meter bins
      minX: -halfWidth,
      maxX: halfWidth,
      minZ: -groundLength,
      maxZ: 50.0 // A bit in front of shooter
    });

    // Register all steel targets from factory
    const STEEL_RADIUS = 5.0; // 5m radius for binning (covers swing arc)

    const targets = [...SteelTargetFactory.getAll(), ...ReactiveTargetFactory.getPlates()];
    for (const target of targets)
    {
      target.collider = this.impactDetector.addSteelTarget(
        target.steelTarget,
        STEEL_RADIUS,
        {
          target: target,
          soundName: 'steel',
          onImpact: (impactPosition, normal, velocity, strike) =>
          {
            const pos = new THREE.Vector3(impactPosition.x, impactPosition.y, impactPosition.z);
            DustCloudFactory.create(
            {
              position: pos,
              color: Config.METAL_DUST_CONFIG.color,
              kind: Config.METAL_DUST_CONFIG.kind,
              size: Config.METAL_DUST_CONFIG.size * strike.size,
              amount: strike.size * (strike.flattens ? 0.25 : 1), // Only paint and a little lead
              // The side the bullet came from
              normal: new THREE.Vector3(normal.x, normal.y, normal.z).multiplyScalar(normal.x * velocity.x + normal.y * velocity.y + normal.z * velocity.z > 0 ? -1 : 1),
              paint: target.paint
            });
            // No impact mark on steel targets
          }
        }
      );
    }

    // And the chains they hang from
    SteelTargetFactory.registerChains(this.impactDetector, (impactPosition, normal, velocity, strike) => DustCloudFactory.create(
    {
      ...Config.METAL_FRAME_DUST_CONFIG,
      position: new THREE.Vector3(impactPosition.x, impactPosition.y, impactPosition.z),
      size: Config.METAL_FRAME_DUST_CONFIG.size * strike.size,
      amount: strike.size,
      normal: velocity.clone().negate()
    }));

    // Merge all berms into a single mesh and register for impact detection
    BermFactory.setRockShare(this.quality.level.rocks);
    BermFactory.mergeBerms(this.scene, this.impactDetector);

    // Merge all range signs into single meshes with texture atlas and register for impact detection
    RangeSignFactory.mergeSigns(this.scene, this.landscape.uniforms, this.impactDetector);

    // Register target rack frames (beam and posts)
    const racks = TargetRackFactory.getAll();
    for (const rack of racks)
    {
      rack.registerWithImpactDetector(this.impactDetector);
    }

    // Register wind marker poles
    this.markerColliders = this.markerFactory.registerWithImpactDetector(this.impactDetector);

    const signs = RangeSignFactory.getAll();
    const flags = this.markerFactory.getAll();
    console.log(`[SteelSim] ImpactDetector initialized with ${targets.length} steel targets, ${racks.length} racks, ${signs.length} signs, ${flags.length} flags`);
    console.log('[SteelSim] ImpactDetector stats:', this.impactDetector.getStats());
  }

  // ===== THINGS TO HUNT =====

  createPrairieDogs()
  {
    PrairieDogFactory.setFur(this.quality.level.fur);
    this.landscape.createPrairieDogs();

    PrairieDogFactory.impactDetector = this.impactDetector; // To switch them on and off as they come and go
    for (const prairieDog of PrairieDogFactory.getAll())
    {
      // The index says which one was hit
      prairieDog.objectId = this.impactDetector.addMeshFromGeometry(PrairieDogFactory.hitShell(prairieDog),
      {
        type: 'prairieDog',
        index: prairieDog.instanceIndex
      });
      if (!prairieDog.isRaised() && prairieDog.objectId >= 0) this.impactDetector.setColliderEnabled(prairieDog.objectId, false);
    }
  }

  createHogs()
  {
    const boarModel = this.modelManager.getModel('wild_boar');
    if (!boarModel) return;
    BoarFactory.groundAt = (x, z) => this.landscape.getHeightAt(x, z);
    BoarFactory.setFur(this.quality.level.fur);
    BoarFactory.init(this.scene, Config.BOAR_CONFIG, boarModel, this.impactDetector, this.landscape.uniforms);

    // Create boars that spawn at random locations and do random walk
    const boarCount = Config.BOAR_CONFIG.count || 3;
    for (let i = 0; i < boarCount; i++)
    {
      const boar = BoarFactory.create(); // No path provided = random spawn and random walk
      if (!boar)
      {
        console.warn(`[SteelSimulator] Failed to create boar ${i + 1}/${boarCount}`);
      }
    }

    // Create debug boar at 75 yards, offset to the left (static, rotatable) - only in debug mode
    if (this.debugMode)
    {
      const btk = window.btk;
      const debugZ = -btk.Conversions.yardsToMeters(75); // 75 yards downrange
      const debugX = -10; // 10 meters to the left
      const debugPath = [
        {
          x: debugX,
          z: debugZ
        },
        {
          x: debugX,
          z: debugZ
        } // Same point so it doesn't move
      ];
      this.debugBoar = BoarFactory.create(debugPath);
      if (this.debugBoar)
      {
        this.debugBoar.isDebugBoar = true; // Mark as debug boar
        this.debugBoar.speed = 0; // Make it static
        this.debugBoar.randomWalk = false; // Disable random walk
      }
    }
  }

  /** Zombies come up downrange and walk at the shooter */
  createZombies()
  {
    const zombieModel = this.modelManager.getModel('zombie');
    if (!zombieModel) return;
    ZombieFactory.groundAt = (x, z) => this.landscape.getHeightAt(x, z);
    ZombieFactory.setDetail(this.quality.level.fur);
    ZombieFactory.init(this.scene, zombieModel, this.impactDetector, this.landscape.uniforms);
  }

  // ===== SETTINGS WHILE RUNNING =====

  /**
   * Change settings on the go. Only touches what differs from now.
   * @param {Object} params - From getGameParams(), or some of it
   */
  applySettings(params)
  {
    const changed = new Set(SETTING_KEYS.filter(key => params[key] !== undefined && params[key] !== this[key]));
    if (changed.size > 0)
    {
      this.lockAgain = false; // The mouse is busy in the menu
      this.analysis?.close(); // What is changed has to be the range as it is now
    }
    for (const key of changed) this[key] = params[key];

    if (changed.has('graphics')) this.quality.choose(this.graphics);
    if (changed.has('windPreset')) this.changeWind();
    if (changed.has('windMarker')) this.changeWindMarkers();
    if (changed.has('prairieDogsEnabled'))
    {
      if (this.prairieDogsEnabled) this.createPrairieDogs();
      else this.landscape.removePrairieDogs();
    }
    if (changed.has('hogsEnabled'))
    {
      if (this.hogsEnabled) this.createHogs();
      else
      {
        BoarFactory.dispose();
        this.debugBoar = null;
      }
    }
    if (changed.has('zombiesEnabled'))
    {
      if (this.zombiesEnabled) this.createZombies();
      else ZombieFactory.dispose();
    }
    if (changed.has('opticalEffectsEnabled')) this.scope.setOpticalEffectsEnabled(this.opticalEffectsEnabled);
    if (changed.has('rangeFinderEnabled')) this.scope.setRangeFinderEnabled(this.rangeFinderEnabled);
    if (changed.has('bdcEnabled')) this.scope.setBdcEnabled(this.bdcEnabled);
    if (changed.has('recoilPreset')) this.scope.setRecoilPreset(this.recoilPreset);
    if (changed.has('flyWithBulletEnabled') && !this.flyWithBulletEnabled && this.flyCamShot) this.endFlyCam();
    if (changed.has('scopeType'))
    {
      this.scope.setScopeType(this.scopeType);
      this.updateHudDial();
    }
    if (FLIGHT_KEYS.some(key => changed.has(key)))
    {
      // Bullets already in the air fly on with their own numbers
      this.disposeRifleZero();
      this.setupBallistics();
      this.scope.setBallisticsTable(this.ballisticsTable);
      this.prepareCrack();
    }
  }

  changeWind()
  {
    const old = this.windGenerator;
    this.setupWindGenerator();
    this.windGenerator.advanceTime(this.timeManager.getElapsedTime());
    this.scope.setWindGenerator(this.windGenerator);
    for (const shot of ShotFactory.getShots()) shot.windGenerator = this.windGenerator;
    old.delete();
  }

  changeWindMarkers()
  {
    for (const handle of this.markerColliders) this.impactDetector.removeCollider(handle);
    this.markerFactory.deleteAll();
    this.markerFactory = this.windMarker === 'socks' ? WindSockFactory : WindFlagFactory;
    this.createWindFlags();
    this.markerColliders = this.markerFactory.registerWithImpactDetector(this.impactDetector);
  }

  // ===== EVENT HANDLERS =====

  onMouseWheel(event)
  {
    const locked = document.pointerLockElement === this.canvas;

    // Only intercept wheel when the scope has pointer lock (scope mode)
    if (!locked || !this.scopeMode)
    {
      return; // allow normal page scrolling
    }

    event.preventDefault();

    if (event.deltaY < 0)
    {
      this.scope.zoomIn();
    }
    else
    {
      this.scope.zoomOut();
    }
  }

  onMouseMove(event)
  {
    if (this.scopeMode && document.pointerLockElement === this.canvas)
    {
      // Pan the scope based on relative mouse movement:
      // 1) pixels → normalized composition delta
      // 2) normalized delta → yaw/pitch via Scope
      const deltaX = event.movementX || 0;
      const deltaY = event.movementY || 0;
      if (deltaX !== 0 || deltaY !== 0)
      {
        const normDelta = this.compositionRenderer.movementToNormalized(deltaX, deltaY);
        const
        {
          deltaYaw,
          deltaPitch
        } = this.scope.normalizedDeltaToAngles(normDelta.x, normDelta.y);
        this.scope.panBy(deltaYaw, deltaPitch);
      }
    }
  }

  onMouseDown(event)
  {
    const norm = this.compositionRenderer.screenToNormalized(event.clientX, event.clientY);
    const locked = document.pointerLockElement === this.canvas;

    if (event.button === 0) // Left click
    {
      // Check if clicking a dial button first
      const dialAction = this.hud.getDialButtonHit(norm.x, norm.y);
      if (dialAction)
      {
        this.handleDialAction(dialAction);
        this.startDialRepeat(dialAction);
        return;
      }

      if (locked)
      {
        this.fireFromScope();
      }
      else if (this.scope.isPointInside(norm.x, norm.y))
      {
        // Enter scope mode. The pointerlockchange handler takes it from here.
        this.canvas.requestPointerLock();
      }
    }
    else if (event.button === 2) // Right click
    {
      // Focus on right-click (same logic as firing, but focus instead)
      if (locked)
      {
        this.setFocalDistanceFromRaycast(this.scope);
      }
      event.preventDefault(); // Prevent context menu
    }
  }

  onContextMenu(event)
  {
    // Prevent context menu when right-clicking on the scope
    const norm = this.compositionRenderer.screenToNormalized(event.clientX, event.clientY);
    if (this.scope && this.scope.isPointInside(norm.x, norm.y))
    {
      event.preventDefault();
    }
  }

  handleDialAction(action)
  {
    if (!this.scope) return;
    this.hud?.showPress(action);
    switch (action)
    {
      case 'dialUp':
        this.scope.dialUp(1);
        break;
      case 'dialDown':
        this.scope.dialDown(1);
        break;
      case 'dialLeft':
        this.scope.dialLeft(1);
        break;
      case 'dialRight':
        this.scope.dialRight(1);
        break;
      case 'dialReset':
        this.scope.resetDial();
        break;
    }
    // Update HUD after dial change
    this.updateHudDial();
  }

  updateHudDial()
  {
    if (this.hud && this.scope)
    {
      const dialPos = this.scope.getDialPositionMRAD();
      this.hud.updateDial(dialPos.elevation, dialPos.windage, this.scope.scopeType);
    }
  }

  startDialRepeat(action)
  {
    // Don't repeat the reset action
    if (action === 'dialReset') return;

    // Initial delay before repeat starts (250ms), then repeat every 55ms
    this.dialRepeatTimeout = setTimeout(() =>
    {
      this.dialRepeatInterval = setInterval(() =>
      {
        this.handleDialAction(action);
      }, 55);
    }, 250);
  }

  stopDialRepeat()
  {
    if (this.dialRepeatTimeout)
    {
      clearTimeout(this.dialRepeatTimeout);
      this.dialRepeatTimeout = null;
    }
    if (this.dialRepeatInterval)
    {
      clearInterval(this.dialRepeatInterval);
      this.dialRepeatInterval = null;
    }
  }

  onMouseUp(event)
  {
    // Stop dial repeat on any mouse up
    this.stopDialRepeat();
  }

  onPointerLockChange()
  {
    const locked = document.pointerLockElement === this.canvas;
    this.scopeMode = locked;
    this.canvas.style.cursor = locked ? 'none' : 'default';

    this.scopeLayer?.setActive(locked); // Light the eyepiece while aiming
  }

  onKeyDown(event)
  {
    if (this.analysis?.isOpen)
    {
      this.analysis.onKey(event);
      return;
    }

    // A: look at the last shot
    if ((event.key === 'a' || event.key === 'A') && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey && !event.target.closest?.('input, select, textarea'))
    {
      this.askForAnalysis();
      return;
    }

    // Keep Tab from moving to the page's settings while aiming
    if (event.key === 'Tab' && this.scopeMode)
    {
      event.preventDefault();
      return;
    }

    // Exit scope mode with Escape
    if (event.key === 'Escape')
    {
      if (this.scopeMode)
      {
        document.exitPointerLock();
      }
      return;
    }

    // Debug boar rotation with < and > keys (comma and period)
    if (this.debugBoar && (event.key === ',' || event.key === '.' || event.key === '<' || event.key === '>'))
    {
      const rotationSpeed = 0.1; // radians per keypress
      if (event.key === ',' || event.key === '<')
      {
        // Rotate left (counter-clockwise)
        this.debugBoar.facingAngle -= rotationSpeed;
      }
      else if (event.key === '.' || event.key === '>')
      {
        // Rotate right (clockwise)
        this.debugBoar.facingAngle += rotationSpeed;
      }

      // Normalize angle
      while (this.debugBoar.facingAngle > Math.PI) this.debugBoar.facingAngle -= Math.PI * 2;
      while (this.debugBoar.facingAngle < -Math.PI) this.debugBoar.facingAngle += Math.PI * 2;

      // Update visual rotation
      this.debugBoar.boarGroup.rotation.y = this.debugBoar.facingAngle;
      this.debugBoar.updateColliderTransform();
      event.preventDefault();
      return;
    }

    // Scope controls (only when in scope mode)
    if (this.scopeMode)
    {
      // Zoom controls: +/- or =/- keys 
      if (event.key === '=' || event.key === '+')
      {
        event.preventDefault();
        this.scope.zoomIn();
        return;
      }
      if (event.key === '-' || event.key === '_')
      {
        event.preventDefault();
        this.scope.zoomOut();
        return;
      }

      // R key: Reset scope dial to zero
      if (event.key === 'r' || event.key === 'R')
      {
        event.preventDefault();
        this.scope.resetDial();
        this.updateHudDial();
        return;
      }

      // Arrow keys: Dial adjustments
      // Arrow alone: minor click - small adjustment
      // Shift + Arrow: major click - large adjustment
      const isMajor = event.shiftKey;

      if (event.key === 'ArrowUp')
      {
        event.preventDefault();
        this.scope.dialUp(1, isMajor);
        this.updateHudDial();
        return;
      }
      if (event.key === 'ArrowDown')
      {
        event.preventDefault();
        this.scope.dialDown(1, isMajor);
        this.updateHudDial();
        return;
      }
      if (event.key === 'ArrowLeft')
      {
        event.preventDefault();
        this.scope.dialLeft(1, isMajor);
        this.updateHudDial();
        return;
      }
      if (event.key === 'ArrowRight')
      {
        event.preventDefault();
        this.scope.dialRight(1, isMajor);
        this.updateHudDial();
        return;
      }

    }

    // F key: focus where the scope is pointed (works outside scope mode too)
    if (event.key === 'f' || event.key === 'F')
    {
      event.preventDefault();
      this.setFocalDistanceFromRaycast(this.scope);
      return;
    }
  }

  setFocalDistanceFromRaycast(scope, normX = null, normY = null)
  {
    if (!scope || !this.scene) return;

    // Get the scope's camera
    const camera = scope.getCamera();
    if (!camera) return;

    // Convert normalized composition coordinates to NDC coordinates for the scope camera
    let ndcX = 0;
    let ndcY = 0;

    if (normX !== null && normY !== null && scope.layer)
    {
      // Get scope layer position and size in normalized composition space
      const layerPos = scope.layer.getPosition();
      // Position within the scope, where its picture has a radius of 1
      const radius = scope.layer.diameter / 2 * Scope.SCOPE_MASK_RADIUS;
      const relativeX = (normX - layerPos.x) / radius;
      const relativeY = (normY - layerPos.y) / radius;

      // Clamp to scope circle
      const scopeRadius = 1;
      const distFromCenter = Math.sqrt(relativeX * relativeX + relativeY * relativeY);
      if (distFromCenter > scopeRadius)
      {
        // Clamp to circle edge
        const scale = scopeRadius / distFromCenter;
        ndcX = relativeX * scale;
        ndcY = relativeY * scale;
      }
      else
      {
        ndcX = relativeX;
        ndcY = relativeY;
      }
    }

    // Raycast from camera through the specified point (or center if not provided)
    this.raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), camera);

    // Intersect with all objects in the scene (recursive = true to check all children)
    const intersects = this.raycaster.intersectObjects(this.scene.children, true);

    if (intersects.length > 0)
    {
      const hit = intersects[0];
      const distanceMeters = hit.distance;

      // Update the scope's focal distance
      scope.setFocalDistance(distanceMeters);

      const distanceYards = btk.Conversions.metersToYards(distanceMeters);
      console.log(`[SteelSim] rifle scope focal distance set to ${distanceYards.toFixed(1)} yards (${distanceMeters.toFixed(2)}m) at ${hit.point.x.toFixed(2)}, ${hit.point.y.toFixed(2)}, ${hit.point.z.toFixed(2)}`);
    }
    else
    {
      console.log(`[SteelSim] No intersection found for rifle scope focal distance`);
    }
  }

  onKeyUp(event)
  {
    // WASD controls removed - no key releases to handle
  }

  // ===== TOUCH HANDLERS (Mobile) =====

  /**
   * Calculate distance between two touch points
   */
  getPinchDistance(touch1, touch2)
  {
    const dx = touch1.clientX - touch2.clientX;
    const dy = touch1.clientY - touch2.clientY;
    return Math.sqrt(dx * dx + dy * dy);
  }

  onTouchStart(event)
  {
    const touches = event.touches;
    if (touches.length === 0) return;

    // Get first touch position in normalized coordinates
    const touch = touches[0];
    const norm = this.compositionRenderer.screenToNormalized(touch.clientX, touch.clientY);

    // Check if touching a dial button first
    const dialAction = this.hud.getDialButtonHit(norm.x, norm.y);
    if (dialAction)
    {
      event.preventDefault(); // Prevent default for dial buttons
      this.handleDialAction(dialAction);
      this.startDialRepeat(dialAction);
      this.touchState.activeDialAction = dialAction;
      return;
    }

    // Detect scope immediately for long-press detection (even if finger is held still)
    // Also detect in onTouchMove for iOS delay handling, but we need it here too
    const onScope = !!this.scope && this.scope.isPointInside(norm.x, norm.y);

    // Store start position and time for all touches (for dial buttons too)
    this.touchState.active = true;
    this.touchState.aiming = !!this.scope; // The empty space around the scope works too, so a thumb need not cover the view
    this.touchState.onScope = onScope; // Set immediately for long-press detection
    this.touchState.canFire = onScope || (!!this.scope && !this.hud.isOnPanel(norm.x, norm.y));
    this.touchState.activeDialAction = null;

    // Prevent scrolling and the iOS long-press context menu while aiming
    if (this.touchState.aiming)
    {
      event.preventDefault();
    }
    this.touchState.touchStartTime = performance.now();
    this.touchState.touchMoved = false;
    this.touchState.focusTriggered = false; // Reset focus trigger flag
    this.touchState.touchStartPos = {
      x: touch.clientX,
      y: touch.clientY
    };
    this.touchState.lastTouchPos = {
      x: touch.clientX,
      y: touch.clientY
    };

    // Track pinch distance if two fingers
    if (touches.length >= 2)
    {
      this.touchState.lastPinchDistance = this.getPinchDistance(touches[0], touches[1]);
    }
  }

  onTouchMove(event)
  {
    if (!this.touchState.active) return;

    // If not aiming or on the dial, allow browser default behavior
    if (!this.touchState.aiming && this.touchState.activeDialAction === null)
    {
      return;
    }

    // Prevent default for scope/dial interactions
    event.preventDefault();

    const touches = event.touches;
    if (touches.length === 0) return;

    if (!this.touchState.aiming) return;
    const scopeObj = this.scope;

    if (touches.length >= 2)
    {
      // Pinch zoom - proportional to finger spread
      const newPinchDistance = this.getPinchDistance(touches[0], touches[1]);

      if (this.touchState.lastPinchDistance > 0)
      {
        // Calculate zoom ratio from pinch ratio
        const pinchRatio = newPinchDistance / this.touchState.lastPinchDistance;
        const currentZoom = scopeObj.getZoomX();
        const newZoom = currentZoom * pinchRatio;
        scopeObj.setZoomX(newZoom); // setZoomX clamps to min/max
      }

      this.touchState.lastPinchDistance = newPinchDistance;
      this.touchState.touchMoved = true;
    }
    else if (touches.length === 1)
    {
      // Single finger - pan immediately (no distance threshold)
      const touch = touches[0];

      // Pan the view
      const deltaX = touch.clientX - this.touchState.lastTouchPos.x;
      const deltaY = touch.clientY - this.touchState.lastTouchPos.y;

      const normDelta = this.compositionRenderer.movementToNormalized(-deltaX, -deltaY);
      const
      {
        deltaYaw,
        deltaPitch
      } = scopeObj.normalizedDeltaToAngles(normDelta.x, normDelta.y);
      scopeObj.panBy(deltaYaw, deltaPitch);

      this.touchState.touchMoved = true;

      this.touchState.lastTouchPos = {
        x: touch.clientX,
        y: touch.clientY
      };
    }
  }

  onTouchEnd(event)
  {
    // Only prevent default if we were interacting with something
    if (this.touchState.aiming || this.touchState.activeDialAction !== null)
    {
      event.preventDefault();
    }

    // Always stop dial repeat on touch end
    this.stopDialRepeat();

    // If dial button was being held, we're done
    if (this.touchState.activeDialAction)
    {
      this.touchState.activeDialAction = null;
      return;
    }

    if (!this.touchState.active) return;

    // Check for a tap to fire (under duration AND minimal movement)
    // Note: Long-press focus is handled in onTouchMove, not here
    const elapsed = performance.now() - this.touchState.touchStartTime;
    const TAP_MAX_DURATION = 200; // milliseconds
    const TAP_MAX_DISTANCE = 5; // pixels - maximum movement allowed for a tap

    // Calculate distance moved from start position
    const touch = event.changedTouches[0];
    if (touch)
    {
      const deltaXFromStart = touch.clientX - this.touchState.touchStartPos.x;
      const deltaYFromStart = touch.clientY - this.touchState.touchStartPos.y;
      const distanceFromStart = Math.sqrt(deltaXFromStart * deltaXFromStart + deltaYFromStart * deltaYFromStart);

      // Only fire if it was a quick tap (not a long-press that already triggered focus)
      if (elapsed < TAP_MAX_DURATION && distanceFromStart <= TAP_MAX_DISTANCE && !this.touchState.focusTriggered)
      {
        if (this.touchState.canFire)
        {
          // Quick tap with minimal movement - fire!
          this.fireFromScope();
        }
      }
    }

    // Reset touch state
    this.touchState.active = false;
    this.touchState.aiming = false;
    this.touchState.onScope = false;
    this.touchState.canFire = false;
    this.touchState.touchMoved = false;
    this.touchState.focusTriggered = false;
    this.touchState.lastPinchDistance = 0; // Reset pinch distance
  }

  // ===== TOUCH GESTURES =====

  /**
   * Check for long-press focus gesture (handles both still and moving touches)
   * This runs every frame, so it works even if onTouchMove doesn't fire (perfectly still finger)
   * Don't trigger during pinch zoom (two fingers) or if touch has moved significantly
   */
  checkLongPressFocus()
  {
    if (!this.touchState.active || this.touchState.focusTriggered || this.touchState.activeDialAction)
    {
      return;
    }

    // Skip if pinch zoom is active (two fingers detected via lastPinchDistance)
    if (this.touchState.lastPinchDistance > 0)
    {
      return; // Don't trigger focus during pinch zoom
    }

    const elapsed = performance.now() - this.touchState.touchStartTime;
    const FOCUS_MIN_HOLD_MS = 450; // milliseconds - minimum hold time for focus gesture
    const FOCUS_MAX_MOVE_PX = 5; // pixels - maximum movement allowed for focus

    // Check movement distance first - if moved too far, cancel long-press entirely
    let distanceFromStart = 0;
    let touchX = this.touchState.touchStartPos.x;
    let touchY = this.touchState.touchStartPos.y;

    if (this.touchState.touchMoved && this.touchState.lastTouchPos)
    {
      const deltaX = this.touchState.lastTouchPos.x - this.touchState.touchStartPos.x;
      const deltaY = this.touchState.lastTouchPos.y - this.touchState.touchStartPos.y;
      distanceFromStart = Math.sqrt(deltaX * deltaX + deltaY * deltaY);
      touchX = this.touchState.lastTouchPos.x;
      touchY = this.touchState.lastTouchPos.y;

      // If moved beyond threshold, cancel long-press (prevent triggering even if they come back)
      if (distanceFromStart > FOCUS_MAX_MOVE_PX)
      {
        this.touchState.focusTriggered = true; // Cancel long-press
        return;
      }
    }

    if (elapsed < FOCUS_MIN_HOLD_MS)
    {
      return;
    }

    // Only when touching the scope, and only if focus has any effect
    if (!this.touchState.onScope || !this.scope?.opticalEffectsEnabled)
    {
      return;
    }

    // At this point, elapsed time is sufficient and movement is within threshold
    const norm = this.compositionRenderer.screenToNormalized(touchX, touchY);
    this.setFocalDistanceFromRaycast(this.scope, norm.x, norm.y);
    this.touchState.focusTriggered = true; // Prevent multiple triggers

    // Vibrate on long-press focus detection
    if (navigator.vibrate)
    {
      navigator.vibrate(50); // 50ms vibration for tactile feedback
    }
  }

  // ===== SHOOTING =====

  fireFromScope()
  {
    if (!this.rifleZero)
    {
      console.warn('[fireFromScope] Rifle not zeroed yet');
      return;
    }

    // Block firing while fly-with-bullet camera mode is still active for the previous shot.
    if (this.flyCamShot || this.analysis?.isOpen)
    {
      return;
    }

    // Play shot sound immediately
    if (this.audioManager)
    {
      this.audioManager.playShot(reportOf(this.rifleZero.bulletParams, this.mv_mps));
    }
    const crack = this.audioManager?.playCrack() ?? null;

    // Vibrate on fire (fast double pulse)
    if (navigator.vibrate)
    {
      navigator.vibrate([10, 20]); // Fast double pulse: 10ms on, 20ms off, 10ms on
    }

    const btk = this.btk;
    const borePos = new btk.Vector3D(
      0,
      Config.SHOOTER_HEIGHT - this.rifleZero.scopeHeight_m,
      0
    );

    // Normal MV variation in m/s, clipped at three sigma like target/hit-sim.
    const mvVariationMps = clippedNormalVariation(this.mvSd_mps);
    const actualMVMps = this.mv_mps + mvVariationMps;

    // Get scope dial position (in MRAD)
    const scopeAngle = this.scope.getTotalAngleMRAD();
    const scopeElevationRad = scopeAngle.elevation * 0.001; // MRAD to radians
    const scopeWindageRad = scopeAngle.windage * 0.001; // MRAD to radians

    // Rifle accuracy as uniform distribution within a circle (diameter)
    // Generate random point within unit circle using rejection sampling
    let accuracyX, accuracyY;
    do {
      accuracyX = (Math.random() - 0.5) * 2.0; // -1 to 1
      accuracyY = (Math.random() - 0.5) * 2.0; // -1 to 1
    }
    while (accuracyX * accuracyX + accuracyY * accuracyY > 1.0);

    // Rifle accuracy already in radians
    const accuracyRadius = this.rifleAccuracy_rad / 2.0; // Convert diameter to radius
    const accuracyErrorH = accuracyX * accuracyRadius; // radians (horizontal/yaw)
    const accuracyErrorV = accuracyY * accuracyRadius; // radians (vertical/pitch)

    const totalYawAdjustment = -scopeWindageRad + accuracyErrorH;
    const totalPitchAdjustment = -scopeElevationRad + accuracyErrorV;

    const cosYaw = Math.cos(totalYawAdjustment);
    const sinYaw = Math.sin(totalYawAdjustment);
    const cosPitch = Math.cos(totalPitchAdjustment);
    const sinPitch = Math.sin(totalPitchAdjustment);

    // Rotate unit direction: yaw around Y, then pitch around X
    const unitDir = this.rifleZero.zeroedVelocity.normalized();
    const rx = unitDir.x * cosYaw - unitDir.z * sinYaw;
    const rz = unitDir.x * sinYaw + unitDir.z * cosYaw;
    const ry = unitDir.y;
    const ux = rx;
    const uy = ry * cosPitch + rz * sinPitch;
    const uz = -ry * sinPitch + rz * cosPitch;
    unitDir.delete();

    // Scale by actual MV (already in m/s) and create BTK velocity vector
    const initialVelocity = new btk.Vector3D(
      ux * actualMVMps,
      uy * actualMVMps,
      uz * actualMVMps
    );

    // Recompute spin rate based on actual MV (spin rate varies with MV, already in SI units)
    const spinRate = btk.Bullet.computeSpinRateFromTwist(actualMVMps, this.twist_mPerTurn);

    // Create shot from bore position (2" below scope)
    const shot = ShotFactory.create(
    {
      initialPosition: borePos,
      initialVelocity: initialVelocity,
      bulletParams:
      {
        ...this.rifleZero.bulletParams,
        spinRate: spinRate
      },
      atmosphere: this.rifleZero.atmosphere,
      windGenerator: this.windGenerator,
      scene: this.scene
    });
    shot.crack = crack;
    this.keepRecord(shot);

    // Trigger recoil *after* the shot is created so the ballistics for this shot
    // use the pre-recoil aim (recoil affects subsequent shots unless corrected).
    if (this.scope)
    {
      this.scope.triggerRecoil();
    }

    // If fly-with-bullet is enabled, take over the rifle scope camera until impact.
    // Skipped if a previous fly-cam shot is still in flight.
    if (this.flyWithBulletEnabled && !this.flyCamShot && this.scope)
    {
      this.flyCamShot = shot;
      this.scope.enterFlyCam();
    }
  }

  // ===== LAST SHOT =====

  createAnalysis()
  {
    const holder = this.canvas.parentElement;
    this.analysis = new ShotAnalysis(
    {
      holder,
      renderer: this.compositionRenderer.renderer,
      scene: this.scene,
      landscape: this.landscape,
      surfaceAt: (x, z) => Terrain.covers(x, z) ? this.surfaceAt(x, z) : this.landscape.terrain.surroundingHeight(x, z),
      onView: (camera) =>
      {
        BoarFactory.showDetail(camera.position);
        ZombieFactory.showDetail(camera.position);
      },
      onClose: () => this.endAnalysis()
    });
    const button = this.analyzeButton = document.createElement('button');
    button.type = 'button';
    button.className = 'analyze-button';
    button.title = 'See the path of the last shot and the moment it struck (A)';
    button.hidden = true; // Until there is a shot
    button.addEventListener('click', () =>
    {
      button.blur(); // The space bar would press it again
      this.askForAnalysis();
    });
    holder.appendChild(button);
  }

  /** Start writing down what this shot does */
  keepRecord(shot)
  {
    this.scope.updateCameraLookAt();
    const camera = this.scope.getCamera();
    this.lastShot = new ShotRecord(
    {
      from: camera.position.clone(),
      way: new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion)
    });
    this.lastShot.join(shot);
    this.frozenEvent = null; // What the frozen range shows
    this.freezeAt = null;
    this.frozenWind = null;
    this.analysisWanted = false;
    this.analyzeButton.textContent = 'Analyze shot';
    this.analyzeButton.hidden = false;
  }

  /** Write down what a bullet struck */
  noteStrike(shot, time, at, speed, { name, hit = false, brushed = false, then = 'stopped' })
  {
    shot.record?.strike(shot,
    {
      t: shot.began + time,
      x: at.x,
      y: at.y,
      z: at.z,
      v: speed,
      name,
      hit,
      brushed,
      then
    });
  }

  /** Remember how everything stands that moves and that a bullet is flying past in this frame */
  notePassing(shot, trajectory, { t0, t1 })
  {
    if (!shot.record || t1 <= t0) return;
    const [from, to] = [t0, t1].map(time =>
    {
      const point = trajectory.atTime(time);
      if (!point) return NaN;
      const state = point.getState(),
        position = state.getPosition(),
        z = position.z;
      position.delete();
      state.delete();
      point.delete();
      return z;
    });
    const past = z => z <= Math.max(from, to) && z >= Math.min(from, to);
    const body = (creature, group) => past(group.position.z) && shot.record.pass(creature,
    {
      group
    });
    const steel = (target, z) => past(z) && shot.record.pass(target,
    {
      instances: target.getInstances()
    });
    for (const boar of BoarFactory.boars) body(boar, boar.boarGroup);
    for (const zombie of ZombieFactory.zombies) body(zombie, zombie.group);
    for (const target of SteelTargetFactory.movingTargets) steel(target, target.chains[0].top.z);
    for (const target of ReactiveTargetFactory.targets)
      if (target.awake) steel(target, target.bottomLeft.z);
  }

  /** Freeze the range a moment after the last shot strikes, and open the analysis if it was asked for */
  watchLastShot()
  {
    const FREEZE_AFTER_S = 0.1; // Long enough for dust and pieces to show
    const record = this.lastShot;
    if (!record) return;
    const now = this.timeManager.getElapsedTime();
    if (record.main && record.main !== this.frozenEvent)
    {
      this.frozenEvent = record.main;
      this.freezeAt = now + FREEZE_AFTER_S;
    }
    this.frozenWind?.fill(12);
    if (this.freezeAt !== null && now >= this.freezeAt)
    {
      this.freezeAt = null;
      this.impactFreeze.capture(this.getMovingUniforms());
      this.frozenWind = this.getWindField();
    }
    // A bullet that bounced off or went through gets to land too, unless it was asked for twice
    if (this.analysisWanted && this.freezeAt === null && (record.isDone(Config.LANDSCAPE_CONFIG.maxBulletRange) || (this.analysisHurry && record.main))) this.beginAnalysis();
    else if (this.analysisWanted && record.main && this.freezeAt === null) this.analyzeButton.textContent = 'Still flying. Open now';
  }

  getMovingUniforms()
  {
    return [this.landscape.uniforms.uTime, ...ZombieFactory.zombies.flatMap(zombie => Object.values(zombie.look))];
  }

  /** For the wind everywhere on the range, from now on */
  getWindField()
  {
    return new WindField(this.windGenerator, this.btk.Conversions.yardsToMeters(1850)); // A little past the last rack
  }

  /** Opens right away, or once the bullet has landed. Asking again after the first impact does not wait for the rest. */
  askForAnalysis()
  {
    if (!this.isRunning || !this.lastShot || this.analysis.isOpen) return;
    this.analysisHurry = this.analysisWanted && Boolean(this.lastShot.main);
    if (this.analysisWanted) return;
    this.analysisWanted = true;
    this.analyzeButton.textContent = 'Waiting for impact';
  }

  beginAnalysis()
  {
    this.analysisWanted = false;
    this.stopDialRepeat();
    this.endFlyCam();
    this.analysisFrom = performance.now();
    this.lockAgain = document.pointerLockElement === this.canvas;
    if (this.lockAgain) document.exitPointerLock();
    this.timeManager.pause();
    this.analyzeButton.hidden = true;

    this.presentFreeze.capture(this.getMovingUniforms());
    if (this.frozenEvent) this.impactFreeze.apply();
    this.lastShot.placePassed();
    if (this.prairieDogsEnabled) PrairieDogFactory.showDetail();
    this.landscape.shadows.redraw();
    this.analysis.open(this.lastShot,
    {
      measured: this.lastShot.measure(this.btk, this.rifleZero.atmosphere, Config.BULLET_SUBSTEP_S),
      windField: (this.frozenWind ?? this.getWindField()).fill(),
      moa: this.scopeType === 'moa',
      samples: this.quality.level.samples
    });
  }

  /** Everything goes on from where it was */
  endAnalysis()
  {
    this.presentFreeze.apply();
    this.presentFreeze.clear();
    this.landscape.shadows.redraw();
    this.analyzeButton.textContent = 'Analyze shot';
    this.analyzeButton.hidden = false;
    const away = performance.now() - this.analysisFrom;
    for (const shot of ShotFactory.getShots()) shot.createdAtMs += away;
    this.lastFrameTime = undefined;
    this.lastHudUpdateTime = null; // The time away does not count as slow frames
    this.lastHudFrameCount = this.renderStats?.getTotalFrameCount() ?? 0;
    this.timeManager.resume();
    // The browser may say no, and then a click on the scope does it
    if (this.lockAgain) this.canvas.requestPointerLock()?.catch?.(() =>
    {});
  }

  /** Bullet to look at in fly-with-bullet mode, drawn larger than life so it can be seen */
  createFlyCamBullet()
  {
    // Outline of a boat tail match bullet, unit length, base at y = 0
    const outline = [[0, 0], [0.095, 0], [0.122, 0.14], [0.122, 0.48], [0.108, 0.64], [0.075, 0.80], [0.035, 0.94], [0.012, 1], [0, 1]];
    const geometry = new THREE.LatheGeometry(outline.map(p => new THREE.Vector2(p[0], p[1] - 0.5)), 20);
    this.flyCamBullet = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial(
    {
      color: 0xb8723a,
      roughness: 0.28,
      metalness: 1.0
    }));
    this.flyCamBullet.visible = false;
    this.flyCamBullet.raycast = () =>
    {};
    this.scene.add(this.flyCamBullet);
  }

  /** Change the graphics level while running */
  applyQuality(level)
  {
    if (!this.landscape || !this.scope) return;
    this.landscape.setQuality(level);
    BermFactory.setRockShare(level.rocks);
    PrairieDogFactory.setFur(level.fur);
    BoarFactory.setFur(level.fur);
    ZombieFactory.setDetail(level.fur);
    SteelTargetFactory.setLinkSides(level.linkSides);
    this.compositionRenderer.setPixelRatioLimit(level.pixelRatio);
    this.scope.setQuality(level);
  }

  /**
   * Drive the fly-cam each frame: place the rifle scope camera ~4 m behind
   * the bullet, looking along its velocity vector. After impact, hold the
   * last camera pose for FLY_CAM_HOLD_MS so the player can see the result,
   * then exit cleanly.
   */
  updateFlyCam()
  {
    if (!this.flyCamShot) return;

    const FLY_CAM_HOLD_MS = 1000;
    const TRAIL_M = 10.0;
    const FLY_CAM_BULLET_SCALE = 5.0;

    // Post-impact hold: keep the last setFlyCamPose() in place (flyCamActive
    // is still true, so render() skips updateCameraLookAt and the pose persists).
    if (this.flyCamHoldUntilMs !== null)
    {
      if (performance.now() >= this.flyCamHoldUntilMs)
      {
        this.endFlyCam();
      }
      return;
    }

    // Bullet died this frame (impact, ground, or otherwise). Start hold timer.
    if (!this.flyCamShot.alive)
    {
      this.flyCamBullet.visible = false;
      this.flyCamHoldUntilMs = performance.now() + FLY_CAM_HOLD_MS;
      return;
    }

    const currentBullet = this.flyCamShot.getCurrentBullet();
    if (!currentBullet)
    {
      this.flyCamHoldUntilMs = performance.now() + FLY_CAM_HOLD_MS;
      return;
    }

    const posBtk = currentBullet.getPosition();
    const velBtk = currentBullet.getVelocity();

    const speed = Math.sqrt(velBtk.x * velBtk.x + velBtk.y * velBtk.y + velBtk.z * velBtk.z);
    if (speed > 0)
    {
      const ux = velBtk.x / speed;
      const uy = velBtk.y / speed;
      const uz = velBtk.z / speed;

      const camPos = {
        x: posBtk.x - ux * TRAIL_M,
        y: posBtk.y - uy * TRAIL_M,
        z: posBtk.z - uz * TRAIL_M
      };
      const lookAt = {
        x: posBtk.x + ux,
        y: posBtk.y + uy,
        z: posBtk.z + uz
      };

      // Stay above the ground when the bullet skims a rise
      camPos.y = Math.max(camPos.y, this.landscape.getHeightAt(camPos.x, camPos.z) + 0.4);

      if (this.scope) this.scope.setFlyCamPose(camPos, lookAt);

      this.flyCamBullet.position.set(posBtk.x, posBtk.y, posBtk.z);
      this.flyCamBullet.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(ux, uy, uz));
      this.flyCamBullet.scale.setScalar(this.flyCamShot.bulletParams.length * FLY_CAM_BULLET_SCALE);
      this.flyCamBullet.visible = true;
    }

    posBtk.delete();
    velBtk.delete();
    currentBullet.delete();
  }

  /**
   * Tear down fly-cam state: restore the rifle scope and clear references.
   */
  endFlyCam()
  {
    if (this.scope) this.scope.exitFlyCam();
    this.flyCamShot = null;
    this.flyCamHoldUntilMs = null;
    if (this.flyCamBullet) this.flyCamBullet.visible = false;
  }

  // ===== DUST CLOUD EFFECTS =====

  /** Dirt thrown up where a bullet meets the ground */
  createGroundImpact(position, direction, strike)
  {
    const normal = this.landscape.terrain.normalAt(position.x, position.z);
    DustCloudFactory.create(
    {
      position,
      ...Config.GROUND_DUST_CONFIG,
      size: Config.GROUND_DUST_CONFIG.size * strike.size,
      amount: strike.size,
      normal
    });
    ImpactMarkFactory.create(
    {
      kind: 'ground',
      position,
      normal,
      up: direction,
      size: strike.size
    });
  }

  // ===== SONIC CRACK =====

  /** Let the last of a bullet's crack arrive, along with the sound of what it hit */
  endCrack(shot, time, position)
  {
    const distance = Math.hypot(position.x, position.y - Config.SHOOTER_HEIGHT, position.z);
    if (shot.crack) this.audioManager?.endCrack(shot.crack, shot.began + time + distance / this.rifleZero.atmosphere.getSpeedOfSound());
  }

  /**
   * A bullet that has slowed below the speed of sound makes no more crack. What it made until then is
   * still on its way back, so the sound goes on for as long as that takes, then its echoes die off.
   */
  endSubsonicCracks()
  {
    for (const shot of ShotFactory.getShots())
    {
      if (!shot.subsonic || !shot.crack) continue;
      const
      {
        time,
        x,
        y,
        z
      } = shot.subsonic;
      const heard = shot.began + time + Math.hypot(x, y - Config.SHOOTER_HEIGHT, z) / shot.speedOfSound;
      // A short supersonic stretch stirs up few echoes
      this.audioManager?.endCrack(shot.crack, heard, Math.min(1.1, 0.25 + 0.6 * (shot.began + time)));
    }
  }

  /** Fly one bullet the length of the range and have its crack worked out in the background */
  prepareCrack()
  {
    const c = this.rifleZero.atmosphere.getSpeedOfSound();
    const terrain = this.landscape.terrain;

    // Aimed to reach the far racks. Shots that stop sooner end their crack early.
    const speed = this.rifleZero.zeroedVelocity.magnitude();
    const climb = 0.016;
    const start = new btk.Vector3D(0, Config.SHOOTER_HEIGHT, 0);
    const velocity = new btk.Vector3D(0, speed * Math.sin(climb), -speed * Math.cos(climb));
    const bullet = new btk.Bullet(this.rifleZero.bullet, start, velocity, 0);
    const simulator = new btk.BallisticsSimulator();
    simulator.setInitialBullet(bullet);
    simulator.setAtmosphere(this.rifleZero.atmosphere);
    simulator.simulate(Config.LANDSCAPE_CONFIG.maxBulletRange, 0.004, 4);
    const trajectory = simulator.getTrajectory();
    const path = [];
    for (let t = 0; t < trajectory.getTotalTime(); t += 0.01)
    {
      const point = trajectory.atTime(t);
      if (!point) break;
      const state = point.getState(),
        p = state.getPosition(),
        v = state.getVelocity();
      const mach = v.magnitude() / c;
      path.push(p.x, Math.max(p.y, terrain.heightAt(p.x, p.z) + 1.5), p.z, mach * c, t);
      for (const item of [p, v, state, point]) item.delete();
      if (mach < 1) break;
    }
    for (const item of [start, velocity, bullet, simulator]) item.delete();

    // The land on an even grid, which is all the worker needs to know about it
    const step = 8,
      columns = 151,
      rows = 300,
      x = -step * (columns - 1) / 2,
      z = 40;
    const heights = new Float32Array(columns * rows);
    for (let r = 0; r < rows; r++)
      for (let k = 0; k < columns; k++) heights[r * columns + k] = terrain.heightAt(x + k * step, z - r * step);
    this.audioManager.prepareCrack(
    {
      bullet:
      {
        diameter: this.diameter_m,
        length: this.length_m
      },
      path: new Float32Array(path),
      land:
      {
        heights,
        columns,
        rows,
        x,
        z,
        step
      },
      ear: [0, Config.SHOOTER_HEIGHT, 0],
      c
    });
  }

  // ===== COLLISION DETECTION =====

  /**
   * First moment a trajectory goes into the ground between two times
   * @returns {number|null} Time of flight in seconds, or null if it stays above ground
   */
  findGroundImpactTime(trajectory, t0, t1)
  {
    const GROUND_STEP_S = 0.002; // A couple of meters of flight
    const clearance = (t) =>
    {
      const point = trajectory.atTime(t);
      if (!point) return null;
      const state = point.getState();
      const position = state.getPosition();
      const above = position.y - this.landscape.getHeightAt(position.x, position.z);
      position.delete();
      state.delete();
      point.delete();
      return above;
    };
    let lo = Math.max(0, t0);
    for (let t = lo; lo < t1;)
    {
      t = Math.min(t1, lo + GROUND_STEP_S);
      const above = clearance(t);
      if (above !== null && above <= 0)
      {
        let hi = t;
        for (let i = 0; i < 14; i++)
        {
          const mid = (lo + hi) / 2;
          const c = clearance(mid);
          if (c !== null && c <= 0) hi = mid;
          else lo = mid;
        }
        return hi;
      }
      lo = t;
    }
    return null;
  }

  checkBulletTargetCollisions()
  {
    for (const shot of [...ShotFactory.getShots()]) // What goes through a body joins the list
    {
      // Get the time range since last check
      const timeRange = shot.getCollisionCheckTimeRange();
      if (!timeRange) continue;

      const trajectory = shot.getTrajectory();
      if (!trajectory) continue;

      this.notePassing(shot, trajectory, timeRange);

      // Only check the new time range since last frame
      shot.groundTime = this.findGroundImpactTime(trajectory, timeRange.t0, timeRange.t1);
      // A plate knocked back hard would overtake the bullet that just came out behind it
      if (shot.leaving !== null) this.impactDetector.setColliderEnabled(shot.leaving, false);
      const impact = this.impactDetector.findFirstImpact(trajectory, timeRange.t0 - 0.001, timeRange.t1 + 0.001);
      if (shot.leaving !== null) this.impactDetector.setColliderEnabled(shot.leaving, true);

      const first = Math.min(shot.groundTime ?? Infinity, impact?.time ?? Infinity);
      const cloth = this.findClothImpact(trajectory, timeRange.t0, Math.min(timeRange.t1, first));
      if (cloth)
      {
        this.passCloth(shot, cloth.time, cloth, cloth.velocity);
        continue;
      }

      // If we hit something before the ground got in the way, handle it
      if (impact && impact.userData && (shot.groundTime === null || impact.time <= shot.groundTime))
      {
        const userData = impact.userData;

        // Get the bullet state at impact time
        const impactPoint = trajectory.atTime(impact.time);
        if (!impactPoint) continue;

        const impactBullet = impactPoint.getState();
        const impactPosition = impactBullet.getPosition();
        const at = new THREE.Vector3(impactPosition.x, impactPosition.y, impactPosition.z);
        const impactVelocity = impactBullet.getVelocity();
        const velocity = new THREE.Vector3(impactVelocity.x, impactVelocity.y, impactVelocity.z);
        impactVelocity.delete();
        const strike = strikeOf(shot.bulletParams, velocity.length());
        let absorbed = Infinity; // J the bullet leaves in what it hit
        let through = null, // What comes out behind a plate
          snapped = false; // A chain was cut

        const normalVec = new THREE.Vector3(impact.normal.x, impact.normal.y, impact.normal.z);

        // If userData has a target, apply impact
        if (userData.target)
        {
          shot.record?.struck.add(userData.target.owner ?? userData.target); // All of a star turns when one plate is hit
          strike.way = velocity.clone().normalize();
          strike.punch = punchOf(strike, userData.target.thickness, Math.abs(strike.way.dot(normalVec)));
          if (strike.punch > 1) through = throughPlate(shot.bulletParams, velocity, strike.punch);
          strike.push = strike.momentum - shot.bulletParams.mass * (through?.velocity.length() ?? 0);
          strike.flattens = !splatters(velocity, normalVec);
          if (strike.flattens && strike.punch <= 1)
          {
            const back = bounceOff(velocity, normalVec);
            SlugFactory.create(at.clone().addScaledVector(back, 0.03 / (back.length() || 1)), back, shot.bulletParams.diameter);
          }
          if (through)
          {
            // The plate only gets the speed that the bullet lost
            const lost = velocity.clone().sub(through.velocity);
            const change = new this.btk.Vector3D(lost.x, lost.y, lost.z);
            const rest = new this.btk.Bullet(impactBullet, impactPosition, change, 0);
            userData.target.hit(rest, strike);
            rest.delete();
            change.delete();
          }
          else userData.target.hit(impactBullet, strike);

          this.hud?.updateImpactStatus(
          {
            type: 'hit'
          });
        }
        else if (['boar', 'zombie', 'prairieDog'].includes(userData.type))
        {
          absorbed = this.hitCreature(userData, at, velocity, strike);
          if (absorbed > 0) shot.record?.struck.add(userData.type === 'zombie' ? ZombieFactory.getByObjectId(userData.zombieObjectId) : BoarFactory.getByObjectId(userData.boarObjectId));
          if (absorbed > 0)
          {
            this.hud?.updateImpactStatus(
            {
              type: 'hit'
            });
          }
        }
        else if (userData.type === 'chain')
        {
          shot.record?.struck.add(userData.plate);
          snapped = userData.plate.hitChain(userData.chain, strike, at);
        }

        // Create dust effect and impact mark via callback
        if (userData.onImpact)
        {
          userData.onImpact(impactPosition, normalVec, velocity, strike, userData.mesh);
        }

        const riding = this.flyCamShot === shot;
        const rest = userData.stuff ? this.carryOn(shot, impact.time, at, velocity, userData.bar ? roundNormal(at, userData.bar) : normalVec, userData.stuff, userData.deep) : null;

        if (through)
        {
          shot.told = true; // It was a hit, whatever comes next
          const next = this.goOn(shot, impact.time, at.clone().addScaledVector(strike.way, userData.target.thickness + 0.03), through);
          next.hush ??= 'soft';
          next.leaving = userData.target.collider;
          this.follow(shot, next);
        }

        this.noteStrike(shot, impact.time, at, velocity.length(),
        {
          name: nameOf(userData),
          hit: Boolean(userData.target) || (absorbed < Infinity && absorbed > 0),
          then: through ? 'through' : rest ? (rest.glanced ? 'bounced' : 'through') : 'stopped'
        });

        const inBody = absorbed < Infinity;
        // What a bullet hits after a body makes no sound, or it would seem to come from the body
        const heard = !shot.hush || (shot.hush === 'soft' && ['steel', 'chain', 'tube'].includes(userData.soundName));
        if ((inBody || (userData.soundName && heard)) && this.audioManager)
        {
          // Riding along, the camera is where the bullet is, so nothing is late or faint
          const distance = riding ? 0 : at.distanceTo(new THREE.Vector3(0, Config.SHOOTER_HEIGHT, 0));
          const c = this.rifleZero.atmosphere.getSpeedOfSound();
          this.audioManager.playHit(
          {
            kind: inBody ? 'body' : snapped ? 'snap' : userData.soundName,
            size: userData.target?.width,
            broken: userData.target?.broken,
            distance,
            strike,
            delay: distance / c
          });
          if (rest?.glanced && userData.stuff === STUFF.steel)
          {
            const speed = rest.velocity.length();
            this.audioManager.playGrowl(
            {
              speed,
              size: shot.bulletParams.diameter,
              distance,
              away: rest.velocity.dot(at.clone().setY(at.y - Config.SHOOTER_HEIGHT).normalize()) / speed,
              delay: distance / c,
              c
            });
          }
        }

        // Stopped by something that is not a target
        if ((userData.stuff || userData.type === 'chain') && !rest && !shot.told)
        {
          this.hud?.updateImpactStatus(
          {
            type: 'miss'
          });
        }
        shot.markDead(impact.time);
        this.endCrack(shot, impact.time, impactPosition);
        if (inBody)
        {
          shot.told = true;
          if (absorbed > 0) this.flyOn(shot, impact.time, at, velocity, strike.energy - absorbed);
        }

        // Cleanup
        impactPosition.delete();
        impactBullet.delete();
        impactPoint.delete();
      }
    }
  }

  /**
   * A bullet strikes something alive, or nearly
   * @returns {number} Energy it leaves there, J
   */
  hitCreature(userData, at, velocity, strike)
  {
    if (userData.type === 'zombie') return ZombieFactory.getByObjectId(userData.zombieObjectId)?.hit(userData.bone, at, velocity, strike) ?? 0;

    let absorbed = 0;
    if (userData.type === 'boar')
    {
      const boar = BoarFactory.getByObjectId(userData.boarObjectId);
      if (!boar || boar.isDead) return 0;
      absorbed = boar.isDebugBoar ? Infinity : boar.hit(userData.bone, at, velocity, strike);
    }
    else
    {
      const prairieDog = PrairieDogFactory.getAt(userData.index);
      if (!prairieDog?.isRaised()) return 0;
      PrairieDogFactory.hit(userData.index, strike, velocity.clone().normalize());
      // So it won't block later shots
      if (prairieDog.objectId >= 0) this.impactDetector.setColliderEnabled(prairieDog.objectId, false);
      absorbed = 50 + 0.1 * strike.energy;
    }
    const mist = userData.type === 'boar' ? Config.HOG_MIST_CONFIG : Config.HIT_MIST_CONFIG;
    DustCloudFactory.create(
    {
      position: at,
      ...mist,
      size: mist.size * strike.size,
      amount: strike.size,
      normal: velocity
    });
    if (strike.energy > 300)
    {
      // More of a mess the harder it is hit
      const hog = userData.type === 'boar';
      DustCloudFactory.create(
      {
        position: at,
        color: Config.HIT_MIST_CONFIG.color,
        kind: 'gore',
        size: Math.min(2.6, (hog ? 1.3 : 0.6) * strike.size),
        amount: strike.size,
        normal: velocity
      });
      ChunkFactory.burst(at, velocity.clone().normalize(),
      {
        count: Math.round((hog ? 6 : 3) * strike.size ** 2),
        size: (hog ? 0.045 : 0.016) * Math.min(1.5, 0.6 + 0.4 * strike.size),
        speed: 2.5 + 2.5 * strike.size,
        coat: hog ? HOG_HIDE : DOG_HIDE
      });
    }
    return absorbed;
  }

  /**
   * What is left of a bullet comes out the far side of a body, turned a little and tumbling.
   * It stirs up dirt or swings steel behind it, but only the body counts.
   */
  flyOn(shot, time, at, velocity, energy)
  {
    energy *= 0.5; // It opens up, and the rest of the body takes its share
    if (!(energy > 1500)) return; // Most stay in. Only the big ones come out.
    const way = velocity.clone().normalize();
    const from = at.clone().addScaledVector(way, 0.7); // Clear of the body
    for (const axis of ['x', 'y']) way[axis] += (Math.random() - 0.5) * 0.05;
    const speed = Math.sqrt(2 * energy / shot.bulletParams.mass);
    this.goOn(shot, time, from,
    {
      velocity: way.normalize().multiplyScalar(speed),
      bc: upsetBc(shot.bulletParams, 0.2 + 0.3 * Math.random())
    }).hush = 'all';
  }

  /**
   * A bullet that hit something flies on from there
   * @param {Shot} shot - The flight so far
   * @param {number} time - When it ended, seconds into it
   * @param {THREE.Vector3} from - Where the next one starts
   * @param {Object} rest - {velocity, bc (share of it left), straight} from glance() or pierce()
   * @returns {Shot}
   */
  goOn(shot, time, from, { velocity, bc, straight = false })
  {
    const btk = this.btk;
    const next = ShotFactory.create(
    {
      initialPosition: new btk.Vector3D(from.x, Math.max(from.y, this.landscape.getHeightAt(from.x, from.z) + 0.02), from.z),
      initialVelocity: new btk.Vector3D(velocity.x, velocity.y, velocity.z),
      bulletParams:
      {
        ...shot.bulletParams,
        // One already tumbling does not get much worse
        bc: straight ? shot.bulletParams.bc * bc : Math.min(shot.bulletParams.bc, shot.cleanBc * bc),
        spinRate: straight ? shot.bulletParams.spinRate : 0
      },
      atmosphere: this.rifleZero.atmosphere,
      windGenerator: this.windGenerator,
      scene: this.scene
    });
    next.began = shot.began + time;
    next.spin = shot.spin;
    next.cleanBc = shot.cleanBc;
    next.told = shot.told;
    next.hush = shot.hush;
    shot.record?.join(next);
    const late = shot.getTrajectory().getTotalTime() - time;
    if (late > 1e-4) next.advanceSubstep(late);
    return next;
  }

  /** Hand the sonic crack and the bullet camera over to the rest of a flight */
  follow(shot, next)
  {
    next.crack = shot.crack;
    shot.crack = null;
    if (this.flyCamShot === shot) this.flyCamShot = next;
  }

  /** Height of the ground, berms and all */
  surfaceAt(x, z)
  {
    const berm = this.berms.find(b => x > b.minX && x < b.maxX && z < b.near && z > b.far);
    return this.landscape.getHeightAt(x, z) + (berm ? Math.max(0, bermRise(berm, x, z)) : 0);
  }

  /**
   * A bullet hits something that is not a target: it may glance off or go through
   * @param {Shot} shot
   * @param {number} time - Seconds into the flight
   * @param {THREE.Vector3} at
   * @param {THREE.Vector3} velocity - m/s
   * @param {THREE.Vector3} normal
   * @param {Object} stuff - One of STUFF
   * @param {number} [deep] - How thick it is, meters. Earth is measured.
   * @returns {Object|null} {velocity, glanced} if it flies on
   */
  carryOn(shot, time, at, velocity, normal, stuff, deep)
  {
    const bullet = shot.bulletParams,
      earth = stuff === STUFF.soil;
    const way = velocity.clone().normalize(),
      square = Math.max(0.15, -way.dot(normal));
    // One that is already tumbling digs in
    let rest = earth && shot.hush ? null : glance(bullet, velocity, normal, stuff);
    if (!rest && stuff.wall && !splatters(velocity, normal) && !pierce(bullet, velocity, normal, stuff, square)) rest = glance(bullet, velocity, normal, stuff, true);
    const from = at.clone(),
      glanced = rest !== null;
    if (glanced)
    {
      from.addScaledVector(normal, 0.03);
      if (earth) shot.told = true; // It was a miss, whatever comes next
    }
    else if (earth)
    {
      // Only a crest is thin enough. Within a dozen calibers of the open air, dirt is blown up and away
      // and holds a bullet back less.
      const STEP = 0.04,
        STEPS = 40;
      let last = 0,
        inside = 0;
      for (let i = 1; i <= STEPS; i++)
      {
        from.copy(at).addScaledVector(way, i * STEP);
        const under = this.surfaceAt(from.x, from.z) - from.y;
        if (under <= 0) continue;
        last = i;
        inside += Math.min(1, under / (12 * bullet.diameter));
      }
      if (last === STEPS) return null;
      rest = pierce(bullet, velocity, normal, stuff, Math.max(0.5, inside) * STEP);
      if (!rest) return null;
      from.copy(at).addScaledVector(way, (last + 1) * STEP);
      DustCloudFactory.create(
      {
        ...Config.BERM_DUST_CONFIG,
        position: from.clone(),
        size: Config.BERM_DUST_CONFIG.size * strikeOf(bullet, rest.velocity.length()).size,
        normal: way
      });
      from.addScaledVector(way, 0.08);
    }
    else
    {
      rest = pierce(bullet, velocity, normal, stuff, stuff.wall ? square : Math.min(deep / square, 4 * deep));
      if (!rest) return null;
      from.addScaledVector(way, (stuff.wall ? deep : Math.min(deep / square, 4 * deep)) + 0.01);
    }
    const next = this.goOn(shot, time, from, rest);
    if (earth) next.hush ??= 'soft'; // Dirt on dirt would sound like an echo
    this.follow(shot, next);
    return {
      velocity: rest.velocity,
      glanced
    };
  }

  /** The first cloth on a stretch of flight, with the time and velocity there */
  findClothImpact(trajectory, t0, t1)
  {
    if (!(t1 > t0)) return null;
    const read = (t) =>
    {
      const point = trajectory.atTime(t);
      if (!point) return null;
      const state = point.getState(),
        p = state.getPosition(),
        v = state.getVelocity();
      const found = {
        position: new THREE.Vector3(p.x, p.y, p.z),
        velocity: new THREE.Vector3(v.x, v.y, v.z)
      };
      for (const item of [p, v, state, point]) item.delete();
      return found;
    };
    const from = read(t0),
      to = read(t1);
    if (!from || !to) return null;
    const cloth = this.markerFactory?.findCloth(from.position, to.position);
    return cloth ?
    {
      ...cloth,
      time: t0 + (t1 - t0) * cloth.share,
      velocity: from.velocity.lerp(to.velocity, cloth.share)
    } : null;
  }

  /** Flags and socks: nothing to see or hear from the bench but a twitch, and the bullet is a touch off its line */
  passCloth(shot, time, cloth, velocity)
  {
    tugCloth(cloth, velocity.clone().normalize());
    this.noteStrike(shot, time, cloth.point, velocity.length(),
    {
      name: 'Flag',
      brushed: true,
      then: 'through'
    });
    this.carryOn(shot, time, cloth.point, velocity, cloth.normal, STUFF.cloth, 0.0003);
    shot.markDead(time);
  }

  /** Finish the shots that reached the ground (times found in checkBulletTargetCollisions) */
  checkBulletGroundCollisions()
  {
    for (const shot of ShotFactory.getShots())
    {
      // Skip shots that already hit something on the way
      if (!shot.alive || shot.groundTime === null || shot.groundTime === undefined) continue;

      const point = shot.getTrajectory().atTime(shot.groundTime);
      if (!point) continue;
      const state = point.getState();
      const position = state.getPosition();
      const velocity = state.getVelocity();
      const strike = strikeOf(shot.bulletParams, velocity.magnitude());
      this.createGroundImpact(new THREE.Vector3(position.x, this.landscape.getHeightAt(position.x, position.z), position.z), new THREE.Vector3(velocity.x, velocity.y, velocity.z), strike);
      const distance = Math.hypot(position.x, position.y - Config.SHOOTER_HEIGHT, position.z);
      const riding = this.flyCamShot === shot;
      if (!shot.hush) this.audioManager?.playHit(
      {
        kind: 'ground',
        distance: riding ? 0 : distance,
        strike,
        delay: riding ? 0 : distance / this.rifleZero.atmosphere.getSpeedOfSound()
      });
      const landed = new THREE.Vector3(position.x, position.y, position.z);
      const wasTold = shot.told;
      const rest = this.carryOn(shot, shot.groundTime, landed, new THREE.Vector3(velocity.x, velocity.y, velocity.z), this.landscape.terrain.normalAt(position.x, position.z), STUFF.soil);
      this.noteStrike(shot, shot.groundTime, landed, velocity.magnitude(),
      {
        name: 'Ground',
        then: rest ? (rest.glanced ? 'bounced' : 'through') : 'stopped'
      });
      this.endCrack(shot, shot.groundTime, position);
      velocity.delete();
      position.delete();
      state.delete();
      point.delete();

      // Ground hit = miss, unless it went through an animal first
      if (this.hud && !wasTold)
      {
        this.hud.updateImpactStatus(
        {
          type: 'miss'
        });
      }

      // Mark shot as dead (will be disposed by ShotFactory.cleanupDeadShots)
      shot.markDead(shot.groundTime);
    }
  }

  // ===== MAIN ANIMATION LOOP =====

  animate()
  {
    if (!this.isRunning) return;

    if (this.analysis?.isOpen)
    {
      // The range stands still
      this.animationId = requestAnimationFrame(() => this.animate());
      this.analysis.render();
      return;
    }

    const frameStartTime = performance.now();

    // Mark frame start in render stats
    if (this.renderStats)
    {
      this.renderStats.frameStart();
    }

    this.animationId = requestAnimationFrame(() => this.animate());

    // Let auto quality watch the real frame rate
    this.quality.frame((frameStartTime - (this.lastFrameTime ?? frameStartTime)) / 1000);
    this.lastFrameTime = frameStartTime;

    // Update time manager
    this.timeManager.update();
    const dt = this.timeManager.getDeltaTime();

    this.windGenerator.advanceTime(this.timeManager.getElapsedTime());

    //Update the shot
    ShotFactory.updateAll(dt);
    this.checkBulletTargetCollisions();
    this.checkBulletGroundCollisions();

    // Fly-cam needs to read bullet pose BEFORE cleanupDeadShots disposes the shot.
    // markDead() set shot.alive=false on impact; updateFlyCam() handles exit cleanly.
    this.updateFlyCam();

    Trace.update(dt);
    ShotFactory.updateTraces();
    this.endSubsonicCracks();
    ShotFactory.cleanupDeadShots();

    SteelTargetFactory.stepPhysics(dt);
    SteelTargetFactory.updateDisplay();
    ReactiveTargetFactory.update(dt);
    ShardFactory.update(dt);
    SlugFactory.update(dt);
    ChunkFactory.update(dt);

    DustCloudFactory.updateAll(dt, this.windGenerator);
    this.markerFactory.updateAll(this.windGenerator, dt, this.scope.getCamera());

    // Update hunting targets only if enabled
    if (this.prairieDogsEnabled)
    {
      PrairieDogFactory.updateAll(dt);
    }
    if (this.hogsEnabled)
    {
      BoarFactory.updateAll(dt);
    }
    if (this.zombiesEnabled)
    {
      ZombieFactory.updateAll(dt);
    }

    this.watchLastShot();
    if (this.analysis.isOpen) return; // Draws from the next frame on

    // Check for long-press focus gesture
    this.checkLongPressFocus();

    // Wind through the grass, drifting clouds, shadows of moving plates
    this.landscape.update(this.timeManager.getElapsedTime(), this.windGenerator);

    // WASD controls removed - scopes are controlled via mouse/pointer lock

    this.scope.render(dt);

    // Composite everything to screen
    this.compositionRenderer.render();

    // Mark frame complete in render stats
    if (this.renderStats)
    {
      this.renderStats.frameComplete();

      // Update HUD FPS every second
      const now = performance.now();
      if (!this.lastHudUpdateTime) this.lastHudUpdateTime = now;
      if (now - this.lastHudUpdateTime >= 1000 && this.hud)
      {
        const elapsedSeconds = (now - this.lastHudUpdateTime) / 1000.0;
        const framesSinceLastUpdate = this.renderStats.getTotalFrameCount() - (this.lastHudFrameCount || 0);
        const fps = framesSinceLastUpdate / elapsedSeconds;
        this.hud.updateFrameRate(fps);
        this.lastHudUpdateTime = now;
        this.lastHudFrameCount = this.renderStats.getTotalFrameCount();
      }

      // Log render statistics every 300 frames
      if (this.renderStats.getFrameCount() >= 300)
      {
        this.renderStats.logStats();
        this.renderStats.reset();
      }
    }
  }
}

// ===== TOP-LEVEL FUNCTIONS =====

let steelSimulator = null;

function showError(message)
{
  const errorDiv = document.getElementById('error');
  if (errorDiv)
  {
    errorDiv.textContent = message;
    errorDiv.style.display = 'block';
  }
}

/** What the Ballistics half of the menu says, in SI units */
function getBallisticsParams()
{
  const
  {
    Conversions
  } = window.btk;
  const number = id => parseFloat(document.getElementById(id).value);
  const bc = number('bc');
  if (!Number.isFinite(bc) || bc <= 0) throw new Error('BC must be greater than zero');
  return {
    mv_mps: Conversions.fpsToMps(number('mv')),
    bc,
    dragFunction: document.getElementById('dragFunction').value,
    diameter_m: Conversions.inchesToMeters(number('diameter')),
    weight_kg: Conversions.grainsToKg(number('weight')),
    length_m: Conversions.inchesToMeters(number('length')),
    twist_mPerTurn: Conversions.inchesToMeters(number('twist') || 0),
    mvSd_mps: Conversions.fpsToMps(number('mvSd') || 0),
    rifleAccuracy_rad: Conversions.moaToRadians(number('rifleAccuracy') || 0),
    zeroDistance_m: Conversions.yardsToMeters(number('zeroDistance')),
    scopeHeight_m: Conversions.inchesToMeters(number('scopeHeight'))
  };
}

/** What the Gameplay half of the menu says */
function getGameplayParams()
{
  const value = id => document.getElementById(id).value;
  const checked = id => document.getElementById(id).checked;
  return {
    windPreset: value('windPreset'),
    windMarker: value('windMarker'),
    scopeType: value('scopeType'),
    recoilPreset: value('recoilPreset'),
    graphics: value('quality'),
    hogsEnabled: checked('hogs'),
    prairieDogsEnabled: checked('prairieDogs'),
    zombiesEnabled: checked('zombies'),
    opticalEffectsEnabled: checked('opticalEffects'),
    rangeFinderEnabled: checked('rangeFinder'),
    bdcEnabled: checked('bdc'),
    flyWithBulletEnabled: checked('flyWithBullet')
  };
}

function getGameParams()
{
  // Require BTK to be loaded
  if (!window.btk?.Conversions) throw new Error('BTK module must be loaded before calling getGameParams()');
  return {
    ...getGameplayParams(),
    ...getBallisticsParams()
  };
}

/** Hand the menu to the running simulator, which changes what is different */
function applySettings()
{
  if (!steelSimulator?.isRunning || gameStartInProgress) return; // A start calls this again when it is done
  // A number that is missing or out of its limits keeps the last good load
  const good = [...document.querySelectorAll('.settings-group input[type="number"]')].every(
    input => !Number.isNaN(input.valueAsNumber) && !input.validity.rangeUnderflow && !input.validity.rangeOverflow);
  steelSimulator.applySettings(good ? getGameParams() : getGameplayParams());
}

function populateWindPresetDropdown()
{
  const windSelect = document.getElementById('windPreset');
  if (!windSelect)
  {
    throw new Error('windPreset element not found');
  }

  // Require BTK to be loaded
  const btk = window.btk;
  if (!btk || !btk.WindPresets)
  {
    throw new Error('BTK module and WindPresets must be loaded before calling populateWindPresetDropdown()');
  }

  // Save the current cookie value before clearing dropdown
  const savedValue = SettingsCookies.get('steel_sim_windPreset') || windSelect.value;

  const presetList = btk.WindPresets.listPresets();
  windSelect.innerHTML = '';
  const presetNames = [];
  for (let i = 0; i < presetList.size(); i++)
  {
    const presetName = presetList.get(i);
    presetNames.push(presetName);
    const option = document.createElement('option');
    option.value = presetName;
    option.textContent = presetName;
    windSelect.appendChild(option);
  }

  // Restore saved value if it exists and is valid, otherwise use default
  if (presetNames.includes(savedValue))
  {
    windSelect.value = savedValue;
  }
  else if (presetNames.includes('Moderate'))
  {
    windSelect.value = 'Moderate';
  }
  else if (presetNames.length > 0)
  {
    windSelect.value = presetNames[0];
  }
}

// Serializes startGame/restartGame: a second click while a start is in flight
// would otherwise destroy the simulator mid-await and leave a zombie instance.
let gameStartInProgress = false;

async function startGame()
{
  if (gameStartInProgress) return;
  gameStartInProgress = true;
  loadingBar.show('Starting');
  try
  {
    // BTK should already be loaded from DOMContentLoaded, but check just in case
    if (!window.btk)
    {
      window.btk = await BallisticsToolkit();
    }

    // Explicitly save current UI values to cookies (in case auto-save didn't fire)
    SettingsCookies.saveAll();

    // Clean up previous game if exists
    if (steelSimulator)
    {
      steelSimulator.destroy();
    }

    // Get current parameters (requires BTK to be loaded)
    const params = getGameParams();

    // Create new simulator instance
    const canvas = document.getElementById('steelCanvas');
    steelSimulator = new SteelSimulator(canvas, params);
    loadingBar.reveal(); // Below the settings on a phone
    await steelSimulator.start();

    // Update UI
    document.getElementById('startBtn').style.display = 'none';
    document.getElementById('restartBtn').style.display = 'inline-block';

    // Enable fullscreen button now that sim is running
    const fullscreenBtn = document.getElementById('fullscreenBtn');
    if (fullscreenBtn && fullscreenBtn.disabled)
    {
      fullscreenBtn.disabled = false;
      fullscreenBtn.style.opacity = '1';
      fullscreenBtn.style.cursor = 'pointer';
    }
  }
  catch (error)
  {
    console.error('Failed to start game:', error);
    showError('Failed to start simulator. Please check the console for details.');
  }
  finally
  {
    loadingBar.hide();
    gameStartInProgress = false;
    applySettings(); // Anything changed while it loaded
  }
}

async function restartGame()
{
  if (gameStartInProgress) return;
  gameStartInProgress = true;
  loadingBar.show('Starting');
  try
  {
    // Explicitly save current UI values to cookies (in case auto-save didn't fire)
    SettingsCookies.saveAll();

    // Get current parameters
    const params = getGameParams();

    // Clean up previous game if exists
    if (steelSimulator)
    {
      steelSimulator.destroy();
    }

    // Create new simulator instance with updated parameters
    const canvas = document.getElementById('steelCanvas');
    steelSimulator = new SteelSimulator(canvas, params);
    await steelSimulator.start();
  }
  catch (error)
  {
    console.error('Failed to restart game:', error);
    showError('Failed to restart simulator. Please check the console for details.');
  }
  finally
  {
    loadingBar.hide();
    gameStartInProgress = false;
    applySettings(); // Anything changed while it loaded
  }
}

// What a load preset fills in, and what has to match for the menu to name it. The zero is yours to move.
const LOAD_FIELDS = ['mv', 'bc', 'dragFunction', 'diameter', 'weight', 'length', 'twist'];

/** Name the load the numbers in the menu belong to, or Custom */
function showLoadPreset()
{
  const same = (load, key) => key === 'dragFunction' ?
    document.getElementById(key).value === load[key] :
    Math.abs(parseFloat(document.getElementById(key).value) - load[key]) < 1e-6;
  const index = LOAD_PRESETS.flatMap(group => group.loads).findIndex(load => LOAD_FIELDS.every(key => same(load, key)));
  document.getElementById('loadPreset').value = index < 0 ? 'custom' : String(index);
}

function setupLoadPresets()
{
  const select = document.getElementById('loadPreset');
  const all = LOAD_PRESETS.flatMap(group => group.loads);
  select.add(new Option('Custom', 'custom'));
  for (const
    {
      cartridge,
      loads
    }
    of LOAD_PRESETS)
  {
    const group = document.createElement('optgroup');
    group.label = cartridge;
    for (const load of loads) group.append(new Option(`${cartridge}, ${load.name}`, String(all.indexOf(load))));
    select.append(group);
  }
  select.addEventListener('change', () =>
  {
    const load = all[select.value];
    if (!load) return; // Custom keeps the numbers as they are
    for (const key of [...LOAD_FIELDS, 'zeroDistance']) document.getElementById(key).value = load[key];
    document.getElementById('recoilPreset').value = LOAD_PRESETS.find(group => group.loads.includes(load)).recoil;
    SettingsCookies.saveAll();
    applySettings();
  });
  for (const key of LOAD_FIELDS) document.getElementById(key).addEventListener('input', showLoadPreset);
  showLoadPreset();
}

function setupUI()
{
  const helpBtn = document.getElementById('helpBtn');
  const helpModal = document.getElementById('helpModal');
  const helpClose = document.querySelector('.help-close');
  const startBtn = document.getElementById('startBtn');
  const restartBtn = document.getElementById('restartBtn');

  setupLoadPresets();
  if (startBtn)
  {
    startBtn.addEventListener('click', startGame);
  }
  if (restartBtn)
  {
    restartBtn.addEventListener('click', restartGame);
    restartBtn.style.display = 'none'; // Initially hidden
  }
  if (helpBtn)
  {
    helpBtn.addEventListener('click', () => helpModal.style.display = 'block');
  }

  // Reset to defaults button
  const resetDefaultsBtn = document.getElementById('resetDefaults');
  if (resetDefaultsBtn)
  {
    resetDefaultsBtn.addEventListener('click', (e) =>
    {
      e.preventDefault();
      setDefaultValues();
      showLoadPreset();
      SettingsCookies.saveAll(); // Explicitly save defaults to cookies
      applySettings();
      console.log('[UI] Reset all parameters to defaults and saved to cookies');
    });
  }

  // Every setting applies to the running sim. Numbers wait for the typing to stop.
  let applyTimer = 0;
  for (const group of document.querySelectorAll('.settings-group'))
  {
    group.addEventListener('input', (event) =>
    {
      clearTimeout(applyTimer);
      if (event.target.type === 'number') applyTimer = setTimeout(applySettings, 400);
      else applySettings();
    });
  }

  if (helpClose)
  {
    helpClose.addEventListener('click', () => helpModal.style.display = 'none');
  }

  if (helpModal)
  {
    helpModal.addEventListener('click', (e) =>
    {
      if (e.target === helpModal) helpModal.style.display = 'none';
    });
  }

  // Fullscreen button (hide on iOS since fullscreen doesn't work well)
  const fullscreenBtn = document.getElementById('fullscreenBtn');
  if (fullscreenBtn)
  {
    if (isIOS)
    {
      // Hide fullscreen button on iOS
      fullscreenBtn.style.display = 'none';
    }
    else
    {
      // Initially disabled until sim starts
      fullscreenBtn.disabled = true;
      fullscreenBtn.style.opacity = '0.5';
      fullscreenBtn.style.cursor = 'not-allowed';
      fullscreenBtn.addEventListener('click', toggleFullscreen);

      // Update button text when fullscreen changes
      document.addEventListener('fullscreenchange', () =>
      {
        if (document.fullscreenElement)
        {
          fullscreenBtn.textContent = '⛶ Exit Fullscreen';
        }
        else
        {
          fullscreenBtn.textContent = '⛶ Fullscreen';
        }
      });
    }
  }

}

/**
 * Toggle fullscreen mode for the canvas container
 */
async function toggleFullscreen()
{
  const canvasContainer = document.querySelector('.canvas-container');

  if (!document.fullscreenElement)
  {
    // Enter fullscreen
    try
    {
      if (canvasContainer.requestFullscreen)
      {
        await canvasContainer.requestFullscreen();
      }
      else if (canvasContainer.webkitRequestFullscreen)
      {
        await canvasContainer.webkitRequestFullscreen(); // Safari
      }
      else if (canvasContainer.msRequestFullscreen)
      {
        await canvasContainer.msRequestFullscreen(); // IE/Edge
      }
    }
    catch (err)
    {
      console.error('Fullscreen error:', err);
    }
  }
  else
  {
    // Exit fullscreen
    if (document.exitFullscreen)
    {
      document.exitFullscreen();
    }
    else if (document.webkitExitFullscreen)
    {
      document.webkitExitFullscreen(); // Safari
    }
    else if (document.msExitFullscreen)
    {
      document.msExitFullscreen(); // IE/Edge
    }
  }
}

// ===== START =====

/**
 * Set default values for all HTML inputs
 * Called early, before BTK loads or cookies are loaded
 * Also used by "Reset to Defaults" button
 */
function setDefaultValues()
{
  for (const [key, value] of Object.entries(DEFAULT_PARAMS))
  {
    const element = document.getElementById(key);
    if (element)
    {
      if (element.type === 'checkbox')
      {
        element.checked = value;
      }
      else
      {
        element.value = value;
      }
    }
  }
}

document.addEventListener('DOMContentLoaded', async () =>
{
  try
  {
    // Set default values immediately (before BTK loads)
    setDefaultValues();

    // Get start button and show loading state
    const startBtn = document.getElementById('startBtn');
    if (startBtn)
    {
      startBtn.disabled = true;
      startBtn.textContent = 'Loading...';
    }
    loadingBar = new LoadingBar();
    loadingBar.show('Downloading the range');

    // Load BTK module first
    if (!window.btk)
    {
      window.btk = await BallisticsToolkit();
    }

    // Populate wind preset dropdown now that BTK is loaded
    populateWindPresetDropdown();

    // Load saved settings from cookies (after wind presets are populated, before resources load)
    // This will overwrite defaults with saved values
    SettingsCookies.loadAll();
    SettingsCookies.attachAutoSave();

    // Initialize shared resource managers (load textures and models on page load)
    await initializeResources();

    // Setup UI
    setupUI();

    // Enable start button now that resources are loaded
    loadingBar.hide();
    if (startBtn)
    {
      startBtn.disabled = false;
      startBtn.textContent = 'Start';
    }
  }
  catch (error)
  {
    console.error('Failed to initialize:', error);
    loadingBar?.hide();
    showError('Failed to initialize. Please check the console for details.');
  }
});
