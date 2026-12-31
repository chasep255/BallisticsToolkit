import * as THREE from 'three';

/**
 * Reticle - the etched pattern in a scope, drawn as real geometry so it stays sharp at any zoom.
 *
 * A floating center dot in an open crosshair, hash marks on the unit's own spacing,
 * numbers, a wind tree below the center for holdovers, and heavy outer posts that guide the
 * eye at low power.
 *
 * Everything is placed in mrad and scales with the zoom (first focal plane). Lines never get
 * thinner on screen than about a pixel, and detail too fine to read fades out.
 */

const MIN_LINE_PX = 1.35;
const DIGIT_ASPECT = 0.62; // Width over height of one digit cell
const DIGIT_PX = 128;

const MARK_VERTEX = `
  uniform float uMin; // Thinnest line, in this group's units
  varying float vFade;
  void main() {
    vec2 size = vec2(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz));
    vec2 drawn = max(size, vec2(uMin));
    vFade = mix(0.6, 1.0, min(size.y / uMin, 1.0));
    vec3 at = instanceMatrix[3].xyz + instanceMatrix[0].xyz / size.x * position.x * drawn.x + instanceMatrix[1].xyz / size.y * position.y * drawn.y;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(at, 1.0);
  }
`;
const MARK_FRAGMENT = `
  uniform float uOpacity;
  varying float vFade;
  void main() { gl_FragColor = vec4(vec3(0.05), uOpacity * vFade); }
`;

export class Reticle
{
  /**
   * @param {Object} options
   * @param {function(number): number} options.toHud - mrad to this group's units
   * @param {number} options.major - Spacing of the numbered marks, mrad
   * @param {number} options.minor - Spacing of the small marks, mrad
   * @param {number} options.majorLabel - What one numbered step reads, in the scope's own unit
   * @param {number} options.stencil - Marks the inside of this scope's eyepiece
   */
  constructor(options)
  {
    this.toHud = options.toHud;
    this.stencil = options.stencil;
    this.group = new THREE.Group();
    this.layers = []; // {material, spacing}: fades out when spacing gets too small on screen
    this.build(options);
  }

  build(
  {
    major,
    minor,
    majorLabel
  })
  {
    const line = 0.032,
      fine = 0.024,
      gap = 0.16,
      height = 0.30; // Digit height
    const steps = Math.floor(10 / major + 1e-6); // Numbered marks each way
    const down = Math.floor(15 / major + 1e-6); // More room below, for holdover
    const per = Math.round(major / minor);
    const across = steps * major,
      below = down * major;

    // Crosshair with an open center
    const lines = [
      [-across, 0, -gap, 0, line],
      [gap, 0, across, 0, line],
      [0, gap, 0, across, line],
      [0, -below, 0, -gap, line]
    ];
    const hashes = [];
    for (let i = 1; i <= down * per; i++)
    {
      const at = i * minor;
      const whole = i % per === 0;
      const half = whole ? 0.24 : 0.12;
      const list = whole ? lines : hashes;
      if (i <= steps * per)
      {
        list.push([at, -half, at, half, line], [-at, -half, -at, half, line], [-half, at, half, at, line]);
      }
      list.push([-half, -at, half, -at, line]);
    }
    this.addMarks(lines, [
      [0, 0, 0.055]
    ], 0);
    this.addMarks(hashes, [], minor);

    // Wind tree: a dot at every small mark, a short stroke at every whole one
    const ticks = [],
      dots = [],
      digits = [];
    for (let row = 1; row <= steps; row++)
    {
      const y = -row * major;
      const reach = Math.min(steps, 2 + Math.floor(row / 2));
      for (let i = 1; i <= reach * per; i++)
      {
        for (const side of [-1, 1])
        {
          const x = side * i * minor;
          if (i % per === 0) ticks.push([x, y - 0.09, x, y + 0.09, fine]);
          else dots.push([x, y, 0.045]);
        }
      }
      for (const side of [-1, 1]) digits.push([side * (reach * major + 0.42), y, height * 0.9, row * majorLabel]);
    }
    this.addMarks(ticks, dots, minor * 1.4);

    for (let i = 2; i <= steps; i += 2)
    {
      for (const side of [-1, 1]) digits.push([side * i * major, 0.46, height, i * majorLabel]);
      digits.push([0.50, i * major, height, i * majorLabel]);
    }
    for (let i = steps + 1; i <= down; i++) digits.push([0.54, -i * major, height, i * majorLabel]);
    this.addDigits(digits, height);

    // Outer posts
    this.addMarks([
      [-90, 0, -across - 1, 0, 0.30],
      [across + 1, 0, 90, 0, 0.30],
      [0, -90, 0, -below - 1, 0.30]
    ], [], 0);
  }

  /** @private Shared settings: drawn over the picture, inside the eyepiece only */
  material(vertexShader, fragmentShader, uniforms, spacing)
  {
    const material = new THREE.ShaderMaterial(
    {
      vertexShader,
      fragmentShader,
      uniforms:
      {
        uOpacity:
        {
          value: 1
        },
        ...uniforms
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      stencilWrite: true,
      stencilRef: this.stencil,
      stencilFunc: THREE.EqualStencilFunc,
      stencilZPass: THREE.KeepStencilOp
    });
    this.layers.push(
    {
      material,
      spacing
    });
    return material;
  }

  /**
   * @param {number[][]} lines - [x1, y1, x2, y2, thickness] in mrad
   * @param {number[][]} dots - [x, y, diameter] in mrad
   * @param {number} spacing - Distance between neighbors in mrad, 0 to always show
   */
  addMarks(lines, dots, spacing)
  {
    const material = this.material(MARK_VERTEX, MARK_FRAGMENT,
    {
      uMin:
      {
        value: 0
      }
    }, spacing);
    const matrix = new THREE.Matrix4(),
      turn = new THREE.Quaternion(),
      z = new THREE.Vector3(0, 0, 1);
    const add = (geometry, parts) =>
    {
      if (parts.length === 0) return;
      const mesh = new THREE.InstancedMesh(geometry, material, parts.length);
      parts.forEach((part, i) =>
      {
        turn.setFromAxisAngle(z, part.angle);
        mesh.setMatrixAt(i, matrix.compose(new THREE.Vector3(part.x, part.y, 0), turn, new THREE.Vector3(part.length, part.width, 1)));
      });
      mesh.frustumCulled = false;
      this.group.add(mesh);
    };
    add(new THREE.PlaneGeometry(1, 1), lines.map((l) =>
    {
      const [x1, y1, x2, y2, width] = l.map(this.toHud);
      return {
        x: (x1 + x2) / 2,
        y: (y1 + y2) / 2,
        length: Math.hypot(x2 - x1, y2 - y1),
        width,
        angle: Math.atan2(y2 - y1, x2 - x1)
      };
    }));
    add(new THREE.CircleGeometry(0.5, 24), dots.map((d) =>
    {
      const [x, y, width] = d.map(this.toHud);
      return {
        x,
        y,
        length: width,
        width,
        angle: 0
      };
    }));
  }

  /** @param {number[][]} labels - [x, y, height, number], centered, in mrad */
  addDigits(labels, height)
  {
    const cell = Math.round(DIGIT_PX * DIGIT_ASPECT);
    const canvas = document.createElement('canvas');
    canvas.width = cell * 10;
    canvas.height = DIGIT_PX;
    const ctx = canvas.getContext('2d');
    ctx.font = `600 ${DIGIT_PX * 0.98}px system-ui, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    for (let i = 0; i < 10; i++) ctx.fillText(String(i), (i + 0.5) * cell, DIGIT_PX * 0.55, cell);
    this.texture = new THREE.CanvasTexture(canvas);
    this.texture.anisotropy = 4;

    const positions = [],
      uvs = [];
    for (const [x, y, size, value] of labels)
    {
      const text = String(value);
      const w = size * DIGIT_ASPECT;
      for (let i = 0; i < text.length; i++)
      {
        const left = x + (i - text.length / 2) * w;
        const u = Number(text[i]) / 10;
        for (const [a, b] of [
            [0, 0],
            [1, 0],
            [1, 1],
            [0, 0],
            [1, 1],
            [0, 1]
          ])
        {
          positions.push(this.toHud(left + a * w), this.toHud(y + (b - 0.5) * size), 0);
          uvs.push(u + a / 10, b);
        }
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    const mesh = new THREE.Mesh(geometry, this.material(`
      varying vec2 vUv;
      void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
    `, `
      uniform sampler2D uDigits;
      uniform float uOpacity;
      varying vec2 vUv;
      void main() { gl_FragColor = vec4(vec3(0.05), texture2D(uDigits, vUv).a * uOpacity); }
    `,
    {
      uDigits:
      {
        value: this.texture
      }
    }, height * 0.55));
    mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  /**
   * Fit the pattern to the zoom
   * @param {number} scale - Size relative to the zoom it was built at
   * @param {number} pixelsPerUnit - Screen pixels in one unit of eyepiece space
   */
  update(scale, pixelsPerUnit)
  {
    this.group.scale.set(scale, scale, 1);
    const pixelsPerLocal = pixelsPerUnit * scale;
    for (const
      {
        material,
        spacing
      }
      of this.layers)
    {
      if (material.uniforms.uMin) material.uniforms.uMin.value = MIN_LINE_PX / pixelsPerLocal;
      const gap = this.toHud(spacing) * pixelsPerLocal;
      material.uniforms.uOpacity.value = spacing === 0 ? 1 : THREE.MathUtils.smoothstep(gap, 5, 8);
    }
  }

  dispose()
  {
    this.texture?.dispose(); // Meshes go with the scene they are in
  }
}
