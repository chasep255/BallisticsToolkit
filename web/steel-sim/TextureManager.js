/**
 * TextureManager - Manages texture loading and caching for Steel Simulator
 * Handles Three.js texture loading with proper wrapping and anisotropy
 */

import * as THREE from 'three';

const LOG_PREFIX = '[TextureManager]';

// Texture manifest - all textures to load
const TEXTURE_MANIFEST = {
  // Ground
  range_grass_color:
  {
    path: '../textures/range/grass_color.webp',
    colorSpace: THREE.SRGBColorSpace,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping
  },
  range_grass_normal:
  {
    path: '../textures/range/grass_normal.webp',
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping
  },
  range_dirt_color:
  {
    path: '../textures/range/dirt_color.webp',
    colorSpace: THREE.SRGBColorSpace,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping
  },
  range_dirt_normal:
  {
    path: '../textures/range/dirt_normal.webp',
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping
  },
  range_rock_color:
  {
    path: '../textures/range/rock_color.webp',
    colorSpace: THREE.SRGBColorSpace,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping
  },
  range_noise:
  {
    path: '../textures/range/noise.webp',
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping
  },

  // Plant cutouts
  range_pine:
  {
    path: '../textures/range/pine.webp',
    colorSpace: THREE.SRGBColorSpace,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping
  },
  range_leaves:
  {
    path: '../textures/range/leaves.webp',
    colorSpace: THREE.SRGBColorSpace,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping
  },
  range_tuft:
  {
    path: '../textures/range/tuft.webp',
    colorSpace: THREE.SRGBColorSpace,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping
  },
  range_sage:
  {
    path: '../textures/range/sage.webp',
    colorSpace: THREE.SRGBColorSpace,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping
  },

  // Bark textures
  bark_color:
  {
    path: '../textures/bark/Bark012_1K-JPG_Color.jpg',
    colorSpace: THREE.SRGBColorSpace,
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping
  },
  bark_normal:
  {
    path: '../textures/bark/Bark012_1K-JPG_NormalGL.jpg',
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping
  },
  bark_roughness:
  {
    path: '../textures/bark/Bark012_1K-JPG_Roughness.jpg',
    wrapS: THREE.RepeatWrapping,
    wrapT: THREE.RepeatWrapping
  }
};

export class TextureManager
{
  constructor()
  {
    this.textures = new Map();
    this.loader = new THREE.TextureLoader();
    this.loadingProgress = 0;

    console.log(`${LOG_PREFIX} Initialized`);
  }

  /**
   * Load all textures from manifest
   * @param {THREE.WebGLRenderer} renderer - Renderer for texture anisotropy (optional)
   */
  async loadAll(renderer)
  {
    const entries = Object.entries(TEXTURE_MANIFEST);
    const total = entries.length;

    // Check if all textures are already loaded
    const alreadyLoaded = entries.every(([id]) => this.textures.has(id));
    if (alreadyLoaded && total > 0)
    {
      // Textures already loaded, just update anisotropy if renderer provided
      if (renderer)
      {
        this.updateAnisotropy(renderer);
      }
      return;
    }

    console.log(`${LOG_PREFIX} Loading ${total} textures...`);

    let loaded = 0;

    const loadPromises = entries.map(([id, config]) =>
    {
      // Skip if already loaded
      if (this.textures.has(id))
      {
        loaded++;
        return Promise.resolve();
      }

      return new Promise((resolve) =>
      {
        this.loader.load(
          config.path,
          (texture) =>
          {
            // Apply texture settings
            if (config.wrapS) texture.wrapS = config.wrapS;
            if (config.wrapT) texture.wrapT = config.wrapT;
            if (config.colorSpace) texture.colorSpace = config.colorSpace;

            // Set anisotropy if renderer available
            if (renderer)
            {
              texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
            }

            this.textures.set(id, texture);
            loaded++;
            this.loadingProgress = loaded / total;

            console.log(`${LOG_PREFIX} Loaded ${id} (${texture.image.width}x${texture.image.height}) [${loaded}/${total}]`);
            resolve();
          },
          undefined,
          (error) =>
          {
            console.error(`${LOG_PREFIX} Failed to load ${id}:`, error);
            loaded++;
            this.loadingProgress = loaded / total;
            resolve();
          }
        );
      });
    });

    await Promise.all(loadPromises);
    console.log(`${LOG_PREFIX} All textures loaded successfully`);
  }

  /**
   * Update texture anisotropy after renderer is available
   * @param {THREE.WebGLRenderer} renderer - Renderer for texture anisotropy
   */
  updateAnisotropy(renderer)
  {
    const maxAnisotropy = renderer.capabilities.getMaxAnisotropy();
    for (const texture of this.textures.values())
    {
      texture.anisotropy = maxAnisotropy;
    }
    console.log(`${LOG_PREFIX} Updated anisotropy to ${maxAnisotropy} for all textures`);
  }

  /**
   * Get a texture by ID
   * @param {string} id - Texture ID from manifest
   * @returns {THREE.Texture|null}
   */
  getTexture(id)
  {
    const texture = this.textures.get(id);
    if (!texture)
    {
      console.warn(`${LOG_PREFIX} Texture not found: ${id}`);
      return null;
    }
    return texture;
  }

  /**
   * Dispose all textures
   */
  dispose()
  {
    console.log(`${LOG_PREFIX} Disposing ${this.textures.size} textures`);
    for (const texture of this.textures.values())
    {
      texture.dispose();
    }
    this.textures.clear();
  }
}