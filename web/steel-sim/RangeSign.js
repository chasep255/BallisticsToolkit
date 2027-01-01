import * as THREE from 'three';
import
{
  mergeGeometries
}
from 'three/addons/utils/BufferGeometryUtils.js';
import
{
  Config
}
from './config.js';
import
{
  DustCloudFactory
}
from './DustCloud.js';
import
{
  weather
}
from './Environment.js';
import
{
  STUFF
}
from './Impact.js';
import
{
  ImpactMarkFactory
}
from './ImpactMark.js';
import
{
  SHADOW_LAYER
}
from './RackShadows.js';
import
{
  hash2
}
from './Terrain.js';

/**
 * RangeSign - painted plywood on a wooden post, showing the distance to a rack in yards.
 *
 * Every sign is built a little differently: none stands quite straight, and the paint has
 * chipped, run and caught mud in its own way. All of them are drawn as two meshes.
 */

const BURIED = 0.35; // Post below the ground, so it still reaches it on a slope, m
const BOARD_DROP = 0.035; // Top of the board below the top of the post, m
const BOLT_RADIUS = 0.011;
const BOLT_INSET = 0.028; // From the edge of the board, m

// Numbers drawn as strokes, like road signs, so they look the same on every device.
// Each is 0.6 wide and 1 tall with y down; strokes are STROKE wide.
const STROKE = 0.165;
const L = STROKE / 2,
  R = 0.6 - L,
  MID = 0.3,
  BOW = MID - L;
const DIGITS = {
  0: c =>
  {
    c.ellipse(MID, 0.30, BOW, 0.30 - L, 0, Math.PI, 2 * Math.PI);
    c.ellipse(MID, 0.70, BOW, 0.30 - L, 0, 0, Math.PI);
    c.closePath();
  },
  1: c =>
  {
    c.moveTo(0.10, 0.27);
    c.lineTo(0.35, L);
    c.lineTo(0.35, 1);
  },
  2: c =>
  {
    c.ellipse(MID, 0.30, BOW, 0.30 - L, 0, Math.PI, 2.12 * Math.PI);
    c.lineTo(L + 0.02, 1 - L);
    c.lineTo(0.6, 1 - L);
  },
  3: c =>
  {
    c.ellipse(MID, 0.28, BOW * 0.95, 0.28 - L, 0, 1.08 * Math.PI, 2.5 * Math.PI);
    c.ellipse(MID, 0.70, BOW, 0.30 - L, 0, 1.5 * Math.PI, 2.92 * Math.PI);
  },
  4: c =>
  {
    c.moveTo(0.43, 1);
    c.lineTo(0.43, L);
    c.lineTo(0.06, 0.72);
    c.lineTo(0.6, 0.72);
  },
  5: c =>
  {
    c.moveTo(0.55, L);
    c.lineTo(0.14, L);
    c.lineTo(0.12, 0.47);
    c.ellipse(MID - 0.01, 0.67, BOW, 0.33 - L, 0, 1.22 * Math.PI, 2.74 * Math.PI);
  },
  6: c =>
  {
    c.ellipse(MID, 0.30, BOW, 0.30 - L, 0, 1.90 * Math.PI, Math.PI, true);
    c.lineTo(L, 0.69);
    c.ellipse(MID, 0.69, BOW, 0.31 - L, 0, Math.PI, 3 * Math.PI);
  },
  7: c =>
  {
    c.moveTo(0.02, L);
    c.lineTo(R, L);
    c.lineTo(0.22, 1);
  },
  8: c =>
  {
    c.ellipse(MID, 0.28, BOW * 0.92, 0.28 - L, 0, 0.5 * Math.PI, 2.5 * Math.PI);
    c.ellipse(MID, 0.70, BOW, 0.30 - L, 0, 1.5 * Math.PI, 3.5 * Math.PI);
  },
  9: c =>
  {
    c.ellipse(MID, 0.70, BOW, 0.30 - L, 0, 0.90 * Math.PI, 0, true);
    c.lineTo(R, 0.31);
    c.ellipse(MID, 0.31, BOW, 0.31 - L, 0, 0, 2 * Math.PI);
  }
};

/** One sign: where it stands and the parts it is made of, in world meters */
export class RangeSign
{
  /**
   * @param {Object} options
   * @param {THREE.Vector3} options.position - Foot of the post
   * @param {string} options.text - Number on the sign
   * @param {number} seed - Makes this sign lean and wear in its own way
   */
  constructor(options, seed)
  {
    const
    {
      postHeight,
      postWidth,
      signWidth,
      signHeight,
      signThickness
    } = Config.RANGE_SIGN_CONFIG;
    this.text = options.text;
    this.seed = seed;
    const vary = (k, size) => (hash2(seed, k) - 0.5) * 2 * size;
    const stand = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(vary(1, 0.022), vary(2, 0.07), vary(3, 0.022))).setPosition(options.position);

    // The top of the post is sawn at a slant to shed the rain
    const post = new THREE.BoxGeometry(postWidth, postHeight + BURIED, postWidth, 1, 6, 1).translate(0, (postHeight - BURIED) / 2, 0);
    const at = post.attributes.position,
      shade = new Float32Array(at.count * 3);
    for (let i = 0; i < at.count; i++)
    {
      const y = at.getY(i);
      if (y > postHeight - 1e-4) at.setY(i, y + at.getZ(i) * 0.25);
      // Damp and splashed with mud near the ground
      shade.fill(0.55 + 0.45 * THREE.MathUtils.smoothstep(y, 0, postHeight * 0.45), i * 3, i * 3 + 3);
    }
    post.setAttribute('color', new THREE.BufferAttribute(shade, 3));
    post.deleteAttribute('uv');
    post.computeVertexNormals();
    this.post = post.toNonIndexed().applyMatrix4(stand);
    post.dispose();

    const face = postWidth / 2 + signThickness;
    const boardY = postHeight - BOARD_DROP - signHeight / 2;
    const hang = stand.clone().multiply(new THREE.Matrix4().makeRotationZ(vary(4, 0.014)).setPosition(vary(5, 0.008), boardY, 0));
    this.board = new THREE.BoxGeometry(signWidth, signHeight, signThickness).translate(0, 0, face - signThickness / 2).applyMatrix4(hang);
    this.bolts = [-1, 1].map(side =>
    {
      const washer = new THREE.CylinderGeometry(BOLT_RADIUS * 1.7, BOLT_RADIUS * 1.7, 0.003, 14).translate(0, 0.0015, 0);
      const head = new THREE.CylinderGeometry(BOLT_RADIUS * 0.8, BOLT_RADIUS, 0.007, 6).translate(0, 0.0065, 0);
      const bolt = mergeGeometries([washer, head]);
      washer.dispose();
      head.dispose();
      return bolt.rotateX(Math.PI / 2).translate(0, side * (signHeight / 2 - BOLT_INSET), face).applyMatrix4(hang);
    });
  }

  dispose()
  {
    for (const geometry of [this.post, this.board, ...this.bolts]) geometry.dispose();
  }
}

/**
 * Factory for managing range signs
 */
export class RangeSignFactory
{
  static signs = [];
  static postMesh = null;
  static boardMesh = null;
  static scene = null;

  /**
   * @param {Object} options - Same as RangeSign constructor
   * @returns {RangeSign}
   */
  static create(options)
  {
    const sign = new RangeSign(options, this.signs.length + 1);
    this.signs.push(sign);
    return sign;
  }

  /**
   * Build the meshes for all signs and let bullets hit them
   * @param {THREE.Scene} scene
   * @param {Object} uniforms - Landscape uniforms, for weathering and shadows
   * @param {Object} impactDetector
   */
  static mergeSigns(scene, uniforms, impactDetector = null)
  {
    if (this.signs.length === 0) return;
    this.scene = scene;

    const posts = this.signs.map(sign => sign.post);
    this.postMesh = new THREE.Mesh(mergeGeometries(posts), weather(new THREE.MeshStandardMaterial(
    {
      vertexColors: true,
      roughness: 0.95,
      metalness: 0
    }), uniforms,
    {
      key: 'signPost',
      surface: `
        // Old bare wood: gray where the sun gets it, grain and drying cracks running up the post
        float across = vWeather.x + vWeather.z;
        float grain = texture2D(uNoise, vec2(across * 5.3, vWeather.y * 0.21)).r;
        float fine = texture2D(uNoise, vec2(across * 17.0, vWeather.y * 0.55 + 0.4)).g;
        float crack = smoothstep(0.66, 0.74, texture2D(uNoise, vec2(across * 9.0 + 0.2, vWeather.y * 0.16)).b);
        vec3 wood = mix(vec3(0.15, 0.108, 0.072), vec3(0.34, 0.285, 0.225), smoothstep(0.3, 0.7, grain * 0.6 + fine * 0.4));
        diffuseColor.rgb *= wood * (1.0 - 0.65 * crack);`
    }));

    const atlas = this.paintBoards();
    const boards = [];
    this.signs.forEach((sign, i) =>
    {
      const board = sign.board.clone(),
        uv = board.attributes.uv;
      // The front face is vertices 16 to 19. The edges and the back show bare plywood.
      for (let k = 0; k < uv.count; k++)
      {
        const cell = k >= 16 && k < 20 ? atlas.face(i) : k < 16 ? atlas.ply : atlas.back;
        uv.setXY(k, cell.x + uv.getX(k) * cell.w, cell.y + uv.getY(k) * cell.h);
      }
      boards.push(board);
      for (const bolt of sign.bolts)
      {
        const metal = bolt.clone();
        for (let k = 0; k < metal.attributes.uv.count; k++) metal.attributes.uv.setXY(k, atlas.metal.x, atlas.metal.y);
        boards.push(metal);
      }
    });
    this.boardMesh = new THREE.Mesh(mergeGeometries(boards), weather(new THREE.MeshStandardMaterial(
    {
      map: atlas.texture,
      roughness: 0.72,
      metalness: 0
    }), uniforms,
    {
      key: 'signBoard',
      surface: `
        // Chalky old paint, blotched by dust
        float dust = texture2D(uNoise, vWeather.xy * 0.9 + vWeather.z).r * 0.6 + texture2D(uNoise, vWeather.xy * 4.1).g * 0.4;
        diffuseColor.rgb *= mix(vec3(0.84, 0.80, 0.72), vec3(1.0), smoothstep(0.34, 0.62, dust));
        rough = 0.62 + 0.3 * dust;`
    }));
    boards.forEach(geometry => geometry.dispose());

    for (const mesh of [this.postMesh, this.boardMesh])
    {
      mesh.frustumCulled = false;
      mesh.layers.enable(SHADOW_LAYER);
      scene.add(mesh);
    }

    // Each part on its own for bullets, which keeps their boxes tight
    if (!impactDetector) return;
    for (const sign of this.signs)
    {
      this.registerPart(impactDetector, sign.post, 'SignPost', 'wood', Config.WOOD_DUST_CONFIG);
      this.registerPart(impactDetector, sign.board, 'SignBoard', 'board', Config.SIGN_BOARD_DUST_CONFIG);
    }
  }

  static registerPart(impactDetector, geometry, name, mark, dust)
  {
    impactDetector.addMeshFromGeometry(geometry.clone(),
    {
      name,
      soundName: mark,
      stuff: STUFF.wood,
      deep: mark === 'wood' ? Config.RANGE_SIGN_CONFIG.postWidth : Config.RANGE_SIGN_CONFIG.signThickness,
      onImpact: (impactPosition, normal, velocity, strike) =>
      {
        const position = new THREE.Vector3(impactPosition.x, impactPosition.y, impactPosition.z);
        DustCloudFactory.create(
        {
          position,
          color: dust.color,
          kind: dust.kind,
          size: dust.size * strike.size,
          amount: strike.size,
          normal
        });
        ImpactMarkFactory.create(
        {
          kind: mark,
          position,
          normal,
          size: strike.hole
        });
      }
    });
  }

  /**
   * Paint the front of every sign into one texture, with a strip of bare plywood and metal below.
   * @returns {Object} The texture, and where each surface is in it
   */
  static paintBoards()
  {
    const
    {
      canvasWidth: w,
      canvasHeight: h
    } = Config.RANGE_SIGN_CONFIG;
    const strip = 64;
    const cols = Math.ceil(Math.sqrt(this.signs.length)),
      rows = Math.ceil(this.signs.length / cols);
    const canvas = document.createElement('canvas');
    canvas.width = cols * w;
    canvas.height = rows * h + strip;
    const ctx = canvas.getContext('2d');

    this.signs.forEach((sign, i) =>
    {
      ctx.save();
      ctx.translate(i % cols * w, Math.floor(i / cols) * h);
      ctx.beginPath();
      ctx.rect(0, 0, w, h);
      ctx.clip();
      this.paintFace(ctx, w, h, sign);
      ctx.restore();
    });

    // Plywood layers for the edges, the plain sheet for the back, and zinc for the bolts
    const y = rows * h,
      third = canvas.width / 3;
    for (let k = 0; k < 7; k++)
    {
      ctx.fillStyle = k % 2 ? '#6d543a' : '#a08460';
      ctx.fillRect(0, y + k * strip / 7, third, strip / 7 + 1);
    }
    ctx.fillStyle = '#8b7459';
    ctx.fillRect(third, y, third, strip);
    ctx.fillStyle = '#77746e';
    ctx.fillRect(2 * third, y, third, strip);

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 8;
    const cell = (x, top, cw, ch) => (
    {
      x: x / canvas.width,
      y: 1 - (top + ch) / canvas.height,
      w: cw / canvas.width,
      h: ch / canvas.height
    });
    return {
      texture,
      face: i => cell(i % cols * w, Math.floor(i / cols) * h, w, h),
      ply: cell(8, y + 6, third - 16, strip - 10),
      back: cell(third + 8, y + 6, third - 16, strip - 10),
      metal: cell(2.5 * third, y + strip / 2, 0, 0)
    };
  }

  /** White paint, the number, and what the weather has done to both */
  static paintFace(ctx, w, h, sign)
  {
    let n = 10;
    const random = (lo = 0, hi = 1) => lo + (hi - lo) * hash2(sign.seed * 31, n++);
    ctx.fillStyle = '#d9d5c8';
    ctx.fillRect(0, 0, w, h);

    // Brush marks along the board
    for (let k = 0; k < 90; k++)
    {
      ctx.fillStyle = random() < 0.5 ? 'rgba(255,253,244,0.10)' : 'rgba(120,108,86,0.05)';
      ctx.fillRect(random(-0.2, 0.9) * w, random() * h, random(0.15, 0.7) * w, random(1, 5));
    }

    // The number, centered
    const tall = h * 0.60,
      step = 0.74,
      wide = (sign.text.length - 1) * step + 0.6;
    ctx.save();
    ctx.translate(w / 2 - wide * tall / 2, h / 2 - tall / 2);
    ctx.scale(tall, tall);
    ctx.lineWidth = STROKE;
    ctx.lineJoin = 'miter';
    ctx.strokeStyle = '#1d1c1a';
    for (const digit of sign.text)
    {
      ctx.beginPath();
      DIGITS[digit]?.(ctx);
      ctx.stroke();
      ctx.translate(step, 0);
    }
    ctx.restore();

    // Specks where paint has flaked off the grain: white shows through the black, wood through both
    for (let k = 0; k < 260; k++)
    {
      ctx.fillStyle = random() < 0.7 ? 'rgba(206,200,186,0.55)' : 'rgba(126,104,78,0.5)';
      ctx.fillRect(random() * w, random() * h, random(2, 16), random(0.8, 2.4));
    }

    // Chips along the edges, most of them at the corners
    for (let k = 0; k < 46; k++)
    {
      const along = random() < 0.5 ? random() ** 2.5 / 2 : 1 - random() ** 2.5 / 2,
        side = Math.floor(random(0, 4));
      const x = side < 2 ? along * w : side === 2 ? 0 : w,
        y = side < 2 ? side * h : along * h;
      const size = random(2, 11);
      ctx.fillStyle = random() < 0.6 ? '#86694b' : '#5f4a35';
      ctx.beginPath();
      for (let a = 0; a < 7; a++)
      {
        const r = size * random(0.5, 1.2),
          t = a / 7 * Math.PI * 2;
        ctx.lineTo(x + Math.cos(t) * r * (side < 2 ? 1.9 : 0.8), y + Math.sin(t) * r * (side < 2 ? 0.8 : 1.6));
      }
      ctx.fill();
    }

    // Rust running down from the bolts
    const inset = BOLT_INSET / Config.RANGE_SIGN_CONFIG.signHeight * h;
    for (const top of [inset, h - inset])
    {
      for (let k = 0; k < 7; k++)
      {
        const x = w / 2 + random(-9, 9),
          length = random(0.06, 0.34) * h;
        const run = ctx.createLinearGradient(0, top, 0, top + length);
        run.addColorStop(0, 'rgba(112,58,24,0.42)');
        run.addColorStop(1, 'rgba(112,58,24,0)');
        ctx.fillStyle = run;
        ctx.fillRect(x, top, random(1.5, 5), length);
      }
    }

    // Mud splashed up by the rain, and grime washed down from the top edge
    const mud = ctx.createLinearGradient(0, h, 0, h * 0.45);
    mud.addColorStop(0, 'rgba(122,98,68,0.42)');
    mud.addColorStop(1, 'rgba(122,98,68,0)');
    ctx.fillStyle = mud;
    ctx.fillRect(0, 0, w, h);
    for (let k = 0; k < 130; k++)
    {
      const y = h * (1 - random() ** 2 * 0.6);
      ctx.fillStyle = `rgba(98,76,50,${random(0.15, 0.5).toFixed(2)})`;
      ctx.beginPath();
      ctx.arc(random() * w, y, random(0.8, 3.4), 0, Math.PI * 2);
      ctx.fill();
    }
    for (let k = 0; k < 16; k++)
    {
      const length = random(0.1, 0.6) * h;
      const run = ctx.createLinearGradient(0, 0, 0, length);
      run.addColorStop(0, 'rgba(92,84,68,0.22)');
      run.addColorStop(1, 'rgba(92,84,68,0)');
      ctx.fillStyle = run;
      ctx.fillRect(random() * w, 0, random(2, 14), length);
    }
  }

  /** Delete all range signs */
  static deleteAll()
  {
    this.signs.forEach(sign => sign.dispose());
    this.signs = [];
    for (const mesh of [this.postMesh, this.boardMesh])
    {
      if (!mesh) continue;
      this.scene.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.map?.dispose();
      mesh.material.dispose();
    }
    this.postMesh = null;
    this.boardMesh = null;
    this.scene = null;
  }

  /** @returns {RangeSign[]} */
  static getAll()
  {
    return this.signs;
  }
}
