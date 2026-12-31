/**
 * CompositionRenderer - puts the scope and the readouts on the page.
 *
 * Everything on screen is drawn in one pass: the backdrop, then the scope's glass, reticle
 * and eyepiece, then the HUD. The scope only needs one offscreen picture, the 3D scene itself.
 *
 * Coordinates: Y runs -1 (bottom) to +1 (top), X runs -aspect to +aspect, so a circle is a circle.
 */

import * as THREE from 'three';

/**
 * RoundLayer - a place on the page for one scope. Whatever is added to its group sees the
 * eyepiece as a circle of radius 1.
 */
export class RoundLayer
{
  /**
   * @param {CompositionRenderer} composition
   * @param {number} order - First render order. Leave 10 between layers.
   * @param {number} stencil - Stencil value that marks the inside of this eyepiece
   */
  constructor(composition, order, stencil)
  {
    this.composition = composition;
    this.order = order;
    this.stencil = stencil;
    this.diameter = 1;
    this.group = new THREE.Group();
    this.eyepiece = createEyepiece();
    this.eyepiece.renderOrder = order + 9;
    this.group.add(this.eyepiece);
    composition.compositionScene.add(this.group);
  }

  getRenderer()
  {
    return this.composition.renderer;
  }

  getPosition()
  {
    return {
      x: this.group.position.x,
      y: this.group.position.y
    };
  }

  /** Size on the page in CSS pixels */
  getPixels()
  {
    return Math.max(16, Math.round(this.diameter / 2 * this.composition.canvasHeight));
  }

  place(x, y, diameter)
  {
    this.diameter = diameter;
    this.group.position.set(x, y, 0);
    this.group.scale.set(diameter / 2, diameter / 2, 1);
    this.eyepiece.material.uniforms.uPixel.value = 2 / this.getPixels();
  }

  /** Light the ring of the scope being used */
  setActive(active)
  {
    this.eyepiece.material.uniforms.uActive.value = active ? 1 : 0;
  }

  dispose()
  {
    this.composition.compositionScene?.remove(this.group);
    this.eyepiece.geometry.dispose();
    this.eyepiece.material.dispose();
  }
}

/** Eyepiece: a rubber edge, a turned metal lip and a knurled focus ring, lit from above */
function createEyepiece()
{
  const mesh = new THREE.Mesh(new THREE.RingGeometry(0.972, 1.20, 96), new THREE.ShaderMaterial(
  {
    uniforms:
    {
      uPixel:
      {
        value: 0.003
      },
      uActive:
      {
        value: 0
      }
    },
    vertexShader: 'varying vec2 vAt; void main() { vAt = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `
      varying vec2 vAt;
      uniform float uPixel, uActive;
      float band(float r, float a, float b) { return smoothstep(a - uPixel, a + uPixel, r) * (1.0 - smoothstep(b - uPixel, b + uPixel, r)); }
      void main() {
        float r = length(vAt);
        vec2 n = vAt / r;
        float up = n.y * 0.5 + 0.5;
        float side = 0.5 + 0.5 * dot(n, normalize(vec2(-0.6, 0.8)));

        // Rubber edge against the glass
        vec3 col = vec3(0.020, 0.021, 0.023);
        // Turned lip: a bright line on the side facing the light, and one opposite where it curls under
        float lip = band(r, 1.004, 1.020);
        col = mix(col, vec3(0.09) + vec3(0.42, 0.44, 0.47) * pow(side, 3.0) + 0.10 * pow(1.0 - side, 4.0), lip);
        // Knurled ring. The teeth fade to their average where they get finer than a pixel
        float ring = band(r, 1.024, 1.052);
        float teeth = 180.0;
        float tooth = 0.5 + 0.5 * sin(atan(n.y, n.x) * teeth);
        float seen = 1.0 - smoothstep(0.012, 0.03, uPixel);
        tooth = mix(0.5, tooth, seen);
        vec3 metal = mix(vec3(0.045, 0.048, 0.052), vec3(0.165, 0.172, 0.185), up) * (0.55 + 0.9 * tooth);
        col = mix(col, metal, ring);
        // The scope in use has a thin red line lit around the lip
        col = mix(col, vec3(0.86, 0.17, 0.12), uActive * band(r, 1.020, 1.0275));

        float body = 1.0 - smoothstep(1.055 - uPixel, 1.055 + uPixel, r);
        float shade = 0.62 * exp(-max(r - 1.055, 0.0) * 24.0) * smoothstep(1.20, 1.10, r);
        shade = max(shade, 0.0);
        float glow = uActive * 0.22 * exp(-max(r - 1.055, 0.0) * 30.0);
        vec3 around = vec3(0.55, 0.10, 0.07) * glow / max(shade + glow, 1e-3);
        gl_FragColor = vec4(mix(around, col, body), max(body, min(shade + glow, 0.8) * (1.0 - body)));
      }
    `,
    transparent: true,
    depthTest: false,
    depthWrite: false,
    toneMapped: false
  }));
  mesh.frustumCulled = false;
  return mesh;
}

/** Backdrop: dark, with the faint contour lines of a range map */
function createBackdrop()
{
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial(
  {
    uniforms:
    {
      uAspect:
      {
        value: 1
      }
    },
    vertexShader: 'uniform float uAspect; varying vec2 vAt; void main() { vAt = position.xy * vec2(uAspect, 1.0); gl_Position = vec4(position.xy, 0.0, 1.0); }',
    fragmentShader: `
      varying vec2 vAt;
      void main() {
        vec2 p = vAt * 1.5 + vec2(3.1, 1.7);
        float land = sin(p.x * 1.10 + 0.8 * sin(p.y * 0.90)) + sin(p.y * 1.30 + 0.9 * sin(p.x * 0.70 + 1.3)) + 0.45 * sin(p.x * 2.3 - p.y * 1.7) + 0.25 * sin(p.x * 3.9 + p.y * 3.1);
        float level = land * 5.0;
        float width = max(fwidth(level), 1e-4);
        float off = abs(fract(level - 0.5) - 0.5) / width;
        float heavy = step(abs(fract(floor(level + 0.5) / 5.0)), 0.1);
        float line = (1.0 - smoothstep(0.4, 1.4, off)) * mix(0.020, 0.040, heavy);
        float glow = exp(-dot(vAt, vAt) * 0.55);
        vec3 col = mix(vec3(0.045, 0.051, 0.055), vec3(0.098, 0.108, 0.112), glow);
        col += line * vec3(0.95, 1.0, 0.92);
        float grain = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
        gl_FragColor = vec4(col + grain / 255.0, 1.0);
      }
    `,
    depthTest: false,
    depthWrite: false,
    toneMapped: false
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = -10;
  return mesh;
}

export class CompositionRenderer
{
  constructor(config)
  {
    this.canvas = config.canvas;
    this.layers = [];
    this.pixelRatioLimit = config.pixelRatioLimit ?? 2;

    this.renderer = new THREE.WebGLRenderer(
    {
      canvas: this.canvas,
      antialias: true,
      stencil: true,
      powerPreference: 'high-performance'
    });
    this.renderer.setClearColor(0x0f1113, 1.0);

    this.compositionScene = new THREE.Scene();
    this.compositionCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 10);
    this.compositionCamera.position.z = 5;

    this.backdrop = createBackdrop();
    this.compositionScene.add(this.backdrop);

    // Render statistics collector (optional, passed from parent)
    this.renderStats = config.renderStats || null;

    // Match the CSS size, but let CSS control the displayed size
    this.handleResize(this.canvas.clientWidth || this.canvas.width || 800, this.canvas.clientHeight || this.canvas.height || 600);
  }

  /**
   * Aspect ratio (width / height) of the page. X spans -aspect to +aspect.
   */
  getAspect()
  {
    return this.aspect;
  }

  /** Convert screen/client coordinates to page coordinates */
  screenToNormalized(clientX, clientY)
  {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: ((clientX - rect.left) / this.canvasWidth) * (2 * this.aspect) - this.aspect,
      y: 1 - ((clientY - rect.top) / this.canvasHeight) * 2
    };
  }

  /**
   * Convert mouse movement in pixels to page units.
   * This is suitable for pointer-lock style relative input.
   */
  movementToNormalized(deltaPixelsX, deltaPixelsY)
  {
    return {
      x: deltaPixelsX * this.pixelToNormScale,
      y: deltaPixelsY * this.pixelToNormScale
    };
  }

  /** Make room for a scope. Place it with layer.place(). */
  createLayer()
  {
    const layer = new RoundLayer(this, 10 + this.layers.length * 10, this.layers.length + 1);
    this.layers.push(layer);
    return layer;
  }

  /** Render the page to screen */
  render()
  {
    this.renderer.setRenderTarget(null);
    this.renderer.setClearColor(0x0f1113, 1.0);
    this.renderer.clear();

    if (this.renderStats)
    {
      this.renderStats.render(this.renderer, this.compositionScene, this.compositionCamera, 'CompositionRenderer.final');
    }
    else
    {
      this.renderer.render(this.compositionScene, this.compositionCamera);
    }
  }

  /** Most screen pixels to draw per CSS pixel, each way */
  setPixelRatioLimit(limit)
  {
    if (limit === this.pixelRatioLimit) return;
    this.pixelRatioLimit = limit;
    this.handleResize(this.canvasWidth, this.canvasHeight);
  }

  /**
   * Handle window resize
   * @param {number} width - New canvas width
   * @param {number} height - New canvas height
   */
  handleResize(width, height)
  {
    if (width < 1 || height < 1) return;
    this.canvasWidth = width;
    this.canvasHeight = height;
    this.aspect = width / height;
    // Single pixels to page scale so horizontal and vertical feel identical
    this.pixelToNormScale = 2 / height;

    // Internal render size only; CSS controls element size
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.pixelRatioLimit));
    this.renderer.setSize(width, height, false);
    this.backdrop.material.uniforms.uAspect.value = this.aspect;

    this.compositionCamera.left = -this.aspect;
    this.compositionCamera.right = this.aspect;
    this.compositionCamera.updateProjectionMatrix();
  }

  /**
   * Dispose of resources
   */
  dispose()
  {
    this.layers.forEach(layer => layer.dispose());
    this.layers = [];
    this.backdrop.geometry.dispose();
    this.backdrop.material.dispose();

    // compositionScene contents (HUD, scope glass) are disposed by their owners
    if (this.compositionScene)
    {
      this.compositionScene.clear();
      this.compositionScene = null;
    }

    if (this.renderer)
    {
      this.renderer.dispose();
      this.renderer = null;
    }
  }
}
