import * as THREE from 'three';
import
{
  Config
}
from './config.js';
import
{
  PrairieDogFactory
}
from './PrairieDog.js';
import
{
  Terrain,
  noise2
}
from './Terrain.js';
import
{
  Environment,
  createGroundMaterial,
  LIGHT_GLSL,
  HAZE_GLSL,
  SUN_DIRECTION
}
from './Environment.js';
import
{
  Vegetation,
  placeTrees
}
from './Vegetation.js';
import
{
  RackShadows
}
from './RackShadows.js';

/**
 * Landscape - everything the range is made of apart from the targets: the ground,
 * sky, distant mountains, grass and trees.
 */
export class Landscape
{
  static land = null; // The shape of the land, the same every time and slow to work out

  /** Shape the land ahead of time. Needs the config, but no renderer. */
  static prepare()
  {
    if (this.land) return;
    const terrain = new Terrain(Config.TARGET_RACKS_CONFIG);
    const trees = placeTrees(terrain);
    this.land = {
      terrain,
      trees,
      heightTexture: terrain.createHeightTexture(),
      groundTexture: terrain.createGroundTexture(SUN_DIRECTION, trees)
    };
  }

  /**
   * @param {THREE.Scene} scene
   * @param {Object} options
   * @param {THREE.WebGLRenderer} options.renderer
   * @param {Object} options.textureManager
   * @param {Object} options.modelManager
   * @param {Object} options.quality - A level from Quality.js
   */
  constructor(scene, options)
  {
    const
    {
      renderer,
      textureManager,
      modelManager,
      quality
    } = options;
    this.scene = scene;
    this.modelManager = modelManager;
    this.groundWidth = Config.LANDSCAPE_CONFIG.groundWidth;
    this.groundLength = Config.LANDSCAPE_CONFIG.groundLength;

    Landscape.prepare();
    const
    {
      terrain,
      trees,
      heightTexture,
      groundTexture
    } = Landscape.land;
    this.terrain = terrain;
    terrain.wearSpots(groundTexture, [], 0); // The ground is kept between games, the prairie dogs are not
    this.environment = new Environment(scene, renderer, textureManager, quality);
    this.shadows = new RackShadows(renderer, scene);

    this.heightTexture = heightTexture;
    this.groundTexture = groundTexture;
    this.uniforms = {
      ...this.environment.uniforms,
      ...this.shadows.uniforms,
      uHeight:
      {
        value: this.heightTexture
      },
      uGround:
      {
        value: this.groundTexture
      }
    };

    this.groundMaterial = createGroundMaterial(this.uniforms, textureManager);
    this.bermMaterial = createGroundMaterial(this.uniforms, textureManager,
    {
      berm: true
    });
    this.terrainStep = quality.terrainStep;
    this.groundMesh = this.terrain.createMesh(this.groundMaterial, this.terrainStep);
    scene.add(this.groundMesh);

    this.createMountains();
    this.vegetation = new Vegetation(scene, this.terrain, this.uniforms, textureManager, trees, quality);
  }

  /** Ground height in meters. Defined everywhere: past the map edge the edge height carries on. */
  getHeightAt(x, z)
  {
    return this.terrain.heightAt(x, z);
  }

  /** The land past the edges of the map, for a camera that leaves the bench. Made when first asked for. */
  getSurroundings()
  {
    this.surroundings ??= this.terrain.createSurroundings(this.groundMaterial);
    return this.surroundings;
  }

  /** Per-frame work: wind in the grass, clouds, moving shadows */
  update(time, windGenerator)
  {
    this.environment.update(time, windGenerator);
    this.shadows.update();
  }

  setQuality(quality)
  {
    this.environment.setQuality(quality);
    this.vegetation.setQuality(quality);
    this.shadows.setEnabled(quality.shadows);
    if (quality.terrainStep !== this.terrainStep)
    {
      this.terrainStep = quality.terrainStep;
      this.groundMesh.geometry.setIndex(Terrain.meshIndex(this.terrainStep));
    }
  }

  /** Mountain ranges beyond the end of the property */
  createMountains()
  {
    const cols = 220,
      rows = 64;
    const near = 2380,
      far = 11500;
    const positions = new Float32Array(cols * rows * 3);
    for (let r = 0; r < rows; r++)
    {
      const t = r / (rows - 1);
      const d = near * (far / near) ** t;
      for (let c = 0; c < cols; c++)
      {
        const x = (c / (cols - 1) * 2 - 1) * d * 0.36;
        // Foothills first, then the main range, both with sharp crests
        const hills = THREE.MathUtils.smoothstep(d, 2700, 4600) * (1 - Math.abs(noise2(x / 900 + 3, d / 1150))) ** 2 * 78;
        const fold = Math.abs(noise2(x / 2300 + 7.2, d / 2600));
        const spurs = Math.abs(noise2(x / 760, d / 900 + 5)) * 0.42 + Math.abs(noise2(x / 270, d / 310)) * 0.17;
        const range = THREE.MathUtils.smoothstep(d, 4300, 9200) * Math.max(0, 1.12 - fold * 1.1 - spurs) ** 1.5 * (330 + 90 * noise2(x / 3100, 4));
        const i = (r * cols + c) * 3;
        const start = this.terrain.heightAt(x, -near);
        positions[i] = x;
        positions[i + 1] = start * (1 - THREE.MathUtils.smoothstep(d, near, 3400)) + 22 * THREE.MathUtils.smoothstep(d, near, 3400) + hills + range - (r === 0 ? 2 : 0);
        positions[i + 2] = -d;
      }
    }
    const index = [];
    for (let r = 0; r < rows - 1; r++)
    {
      for (let c = 0; c < cols - 1; c++)
      {
        const a = r * cols + c;
        index.push(a, a + 1, a + cols, a + 1, a + cols + 1, a + cols);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setIndex(index);
    geometry.computeVertexNormals();
    this.mountainMaterial = new THREE.ShaderMaterial(
    {
      uniforms: this.uniforms,
      vertexShader: `
        varying vec3 vWorld, vN;
        varying float vDepth;
        void main() {
          vWorld = position;
          vN = normal;
          vec4 v = viewMatrix * vec4(position, 1.0);
          vDepth = -v.z;
          gl_Position = projectionMatrix * v;
        }
      `,
      fragmentShader: `
        precision highp float;
        varying vec3 vWorld, vN;
        varying float vDepth;
        uniform sampler2D uNoise;
        ${LIGHT_GLSL}
        ${HAZE_GLSL}
        void main() {
          vec3 a = texture2D(uNoise, vWorld.xz / 1500.0).rgb, b = texture2D(uNoise, vWorld.xz / 330.0 + 0.2).rgb;
          vec3 fine = texture2D(uNoise, (vWorld.xz + vWorld.y * 0.7) / 85.0).rgb;
          vec3 n = normalize(vN + vec3(b.r - 0.5, 0.0, b.g - 0.5) * 1.1 + vec3(fine.r - 0.5, 0.0, fine.g - 0.5) * 0.7);
          float slope = normalize(vN).y;
          vec3 col = mix(vec3(0.30, 0.255, 0.13), vec3(0.23, 0.22, 0.115), b.b);
          float forest = smoothstep(0.42, 0.56, a.r * 0.6 + b.r * 0.4 + 0.03) * smoothstep(270.0, 190.0, vWorld.y + b.g * 60.0);
          col = mix(col, vec3(0.05, 0.075, 0.04) * (0.7 + fine.b * 0.8), forest * 0.88);
          float rock = max(smoothstep(0.84, 0.66, slope + (b.b - 0.5) * 0.25), smoothstep(190.0, 270.0, vWorld.y + a.g * 70.0) * 0.85);
          col = mix(col, vec3(0.31, 0.285, 0.26) * (0.65 + 0.7 * fine.r), rock);
          float snow = smoothstep(250.0, 320.0, vWorld.y + (b.r - 0.5) * 120.0 + (fine.g - 0.5) * 50.0) * smoothstep(0.52, 0.74, slope);
          col = mix(col, vec3(0.86, 0.90, 0.96), snow);
          vec3 light = SUN * max(dot(n, SUN_DIR), 0.0) + skyLight(n.y);
          gl_FragColor = vec4(throughHaze(col * light, vDepth), 1.0);
        }
      `
    });
    this.mountainMesh = new THREE.Mesh(geometry, this.mountainMaterial);
    this.mountainMesh.frustumCulled = false;
    this.mountainMesh.raycast = () =>
    {};
    this.mountainMesh.name = 'Mountains';
    this.scene.add(this.mountainMesh);
  }

  /**
   * Create prairie dog hunting targets
   * Scattered randomly across the ground
   */
  createPrairieDogs()
  {
    const config = Config.PRAIRIE_DOG_CONFIG;

    // Get pre-loaded model from ModelManager (guaranteed to be loaded)
    const preloadedModel = this.modelManager.getModel('prairie_dog');

    // Initialize factory with pre-loaded model
    PrairieDogFactory.init(this.scene, config, preloadedModel, this.uniforms);

    // Create prairie dogs at random positions between 100-1000 yards
    for (let i = 0; i < config.count; i++)
    {
      let x, z;
      let tries = 0;
      do {
        x = (Math.random() - 0.5) * config.scatterWidth;
        z = -(config.minRange + Math.random() * (config.maxRange - config.minRange));
      }
      // Not under a target rack, and not in or against a berm
      while (++tries < 100 && this.terrain.pads.some(p => Math.hypot(x - p.x, z - p.z) < p.flat + 1.5 ||
          (p.berm && x > p.berm.minX - 1.5 && x < p.berm.maxX + 1.5 && z > p.berm.far - 1.5 && z < p.berm.near + 1.5)));

      PrairieDogFactory.create(new THREE.Vector3(x, this.getHeightAt(x, z), z));
    }
    this.settlePrairieDogs();
  }

  /** Take the prairie dogs away, and let the grass grow back */
  removePrairieDogs()
  {
    PrairieDogFactory.dispose();
    this.terrain.wearSpots(this.groundTexture, [], 2.2);
  }

  /** Pile up the mounds where the prairie dogs are, and wear the grass away around them */
  settlePrairieDogs()
  {
    PrairieDogFactory.buildMounds(this);
    this.terrain.wearSpots(this.groundTexture, PrairieDogFactory.getAll().map(d => d.basePosition), 2.2);
  }

  /**
   * Clean up and dispose of all resources
   */
  dispose()
  {
    this.scene.remove(this.groundMesh, this.mountainMesh);
    this.groundMesh.geometry.dispose();
    this.mountainMesh.geometry.dispose();
    this.surroundings?.geometry.dispose();
    this.groundMaterial.dispose();
    this.bermMaterial.dispose();
    this.mountainMaterial.dispose();
    this.heightTexture.dispose();
    this.groundTexture.dispose();
    this.vegetation.dispose();
    this.shadows.dispose();
    this.environment.dispose();
  }
}
