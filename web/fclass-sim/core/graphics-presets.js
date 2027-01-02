// graphics-presets.js - Graphics quality presets for F-Class simulator

export const GraphicsPresets = {
  /**
   * Get graphics preset configuration by name
   * @param {string} name - Preset name: 'High', 'Medium', or 'Low'
   * @returns {Object} Graphics configuration object
   */
  getPreset(name)
  {
    const preset = GraphicsPresets[String(name).toUpperCase()];
    if (preset && typeof preset === 'object') return preset;
    console.warn(`Unknown graphics preset: ${name}, defaulting to Medium`);
    return GraphicsPresets.MEDIUM;
  },

  HIGH:
  {
    msaaSamples: 4,
    pixelRatio: 2, // Most screen pixels drawn per CSS pixel, each way
    scopeScale: 2, // Pixels drawn per CSS pixel in the scopes, so small rings stay sharp
    fineSky: true, // Clouds shaded from the side the sun is on
    fineCloth: true, // Flags and socks with a smooth surface
    groundStep: 1, // Draw every so many rows and columns of the ground
    treeDetail: 1, // Share of branches
    grass: 1, // Density, 0 for none
    brush: 1
  },

  MEDIUM:
  {
    msaaSamples: 4,
    pixelRatio: 1.5,
    scopeScale: 1.5,
    fineSky: false,
    fineCloth: true,
    groundStep: 1,
    treeDetail: 0.7,
    grass: 0.5,
    brush: 0.6
  },

  LOW:
  {
    msaaSamples: 0,
    pixelRatio: 1,
    scopeScale: 1,
    fineSky: false,
    fineCloth: false,
    groundStep: 2,
    treeDetail: 0.35,
    grass: 0,
    brush: 0
  }
};
