/**
 * CrackWorker - the bullet's sonic crack, as heard from behind the rifle.
 *
 * A supersonic bullet drags a cone of shock behind it. The shooter is never inside that
 * cone, so there is no single crack for them: they hear the shock after it has struck the
 * ground and hillsides all along the flight and scattered back. The far end of the flight
 * has the longest way home, so the sound rolls away downrange and goes on after the bullet
 * has landed. This follows those paths over the real terrain. Runs in a worker, since it
 * takes a good part of a second.
 *
 * In:  {path: Float32Array of x, y, z, speed, time per point, bullet: {diameter, length}, land, ear: [x, y, z], c, rate, seed}
 *      land: {heights: Float32Array, columns, rows, x, z, step}, rows running downrange (-z)
 * Out: {left, right: Float32Array}, starting at the moment of the shot. Empty if subsonic.
 * SI units throughout.
 */

const LONGEST = 8; // s
const RAYS_PER_M = 5;
const REACH = 900; // m from the bullet to the ground it strikes
const GAIN = 140; // Sets the crack against the rifle recording
const BANDS = 8;

// Whitham's far field: an N-wave's pressure goes with (M^2 - 1)^(1/8) d / l^(1/4) / r^(3/4), and it
// lasts 1.82 M d r^(1/4) / (c (M^2 - 1)^(3/8) l^(1/4)). GAIN and WAVE_S are set for this bullet.
const USUAL = {
  diameter: 0.0067, // m
  length: 0.0356 // m
};
const WAVE_S = 0.00011; // s, at Mach 2.3 and a meter away

let land = null;

function height(x, z)
{
  const u = Math.min(Math.max((x - land.x) / land.step, 0), land.columns - 1.001),
    v = Math.min(Math.max((land.z - z) / land.step, 0), land.rows - 1.001);
  const c = Math.floor(u),
    r = Math.floor(v),
    a = u - c,
    b = v - r,
    i = r * land.columns + c,
    h = land.heights;
  return (h[i] * (1 - a) + h[i + 1] * a) * (1 - b) + (h[i + land.columns] * (1 - a) + h[i + land.columns + 1] * a) * b;
}

/** Distance to the ground along a ray, or 0 if there is none within reach */
function raycast(x, y, z, dx, dy, dz)
{
  let t = 0.5;
  while (t < REACH)
  {
    const gap = y + dy * t - height(x + dx * t, z + dz * t);
    if (gap < 0.05) return t;
    t += Math.max(0.5, gap * 0.6);
  }
  return 0;
}

/** Highest frequency air leaves after so many meters, Hz */
function cutoff(meters)
{
  return Math.min(Math.max(24700 / Math.pow(meters + 10, 0.37) - 500, 900), 9000);
}

/** Two pole low pass, in place */
function soften(x, hz, rate)
{
  const w = 2 * Math.PI * hz / rate,
    k = Math.sin(w) / Math.SQRT2,
    cw = Math.cos(w),
    a0 = 1 + k;
  const b0 = (1 - cw) * 0.5 / a0,
    b1 = (1 - cw) / a0,
    a1 = -2 * cw / a0,
    a2 = (1 - k) / a0;
  let x1 = 0,
    x2 = 0,
    y1 = 0,
    y2 = 0;
  for (let i = 0; i < x.length; i++)
  {
    const y = b0 * x[i] + b1 * x1 + b0 * x2 - a1 * y1 - a2 * y2;
    x2 = x1;
    x1 = x[i];
    y2 = y1;
    y1 = Math.abs(y) < 1e-12 ? 0 : y;
    x[i] = y;
  }
}

function render({ path, bullet, ear, c, rate, seed })
{
  // Small seeded generator, so a take can be repeated
  let state = seed >>> 0;
  const uni = () =>
  {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const bell = () => Math.sqrt(-2 * Math.log(uni() + 1e-12)) * Math.cos(2 * Math.PI * uni());

  const total = Math.floor(LONGEST * rate);
  const girth = bullet.diameter / USUAL.diameter / Math.pow(bullet.length / USUAL.length, 0.25);
  const lanes = new Array(BANDS * 2);
  let last = 0;

  for (let i = 0; i + 9 < path.length; i += 5)
  {
    const mach = path[i + 3] / c;
    if (mach < 1.01) break;
    let dx = path[i + 5] - path[i],
      dy = path[i + 6] - path[i + 1],
      dz = path[i + 7] - path[i + 2];
    const length = Math.hypot(dx, dy, dz);
    if (length < 1e-4) continue;
    dx /= length;
    dy /= length;
    dz /= length;
    // Two directions square to the flight: sideways and up
    const flat = Math.max(1e-4, Math.hypot(dx, dz));
    const sx = -dz / flat,
      sz = dx / flat;
    const ux = -dy * sz,
      uy = sz * dx - sx * dz,
      uz = dy * sx;
    const along = 1 / mach,
      out = Math.sqrt(1 - along * along); // The shock leaves square to the cone
    const over = mach * mach - 1;
    const strength = girth * Math.pow(over, 0.125);
    const lasts = WAVE_S * 1.6 * girth * (mach / Math.pow(over, 0.375)) / 1.332; // 1.6: sharper than this is lost at this sample rate

    const rays = Math.floor(length * RAYS_PER_M + uni());
    for (let n = 0; n < rays; n++)
    {
      const k = uni(),
        phi = uni() * 2 * Math.PI;
      const cs = Math.cos(phi) * out,
        cu = Math.sin(phi) * out;
      const rx = dx * along + sx * cs + ux * cu,
        ry = dy * along + uy * cu,
        rz = dz * along + sz * cs + uz * cu;
      if (ry > 0.12) continue; // Gone into the sky
      const ox = path[i] + (path[i + 5] - path[i]) * k,
        oy = path[i + 1] + (path[i + 6] - path[i + 1]) * k,
        oz = path[i + 2] + (path[i + 7] - path[i + 2]) * k;
      const r = raycast(ox, oy, oz, rx, ry, rz);
      if (r <= 0) continue;
      const gx = ox + rx * r,
        gz = oz + rz * r,
        gy = height(gx, gz) + 0.3;
      let ex = ear[0] - gx,
        ey = ear[1] - gy,
        ez = ear[2] - gz;
      const back = Math.max(0.5, Math.hypot(ex, ey, ez));
      ex /= back;
      ey /= back;
      ez /= back;

      const when = path[i + 4] + (path[i + 9] - path[i + 4]) * k + (r + back) / c;
      // Ground facing you throws more back than ground seen edge on
      const hx = height(gx - 1, gz) - height(gx + 1, gz),
        hz = height(gx, gz - 1) - height(gx, gz + 1);
      const facing = Math.max(0, (hx * ex + 2 * ey + hz * ez) / Math.sqrt(hx * hx + 4 + hz * hz));
      let loud = GAIN * strength * Math.pow(r + 1, -0.25) * (0.25 + 0.75 * facing) / (back + 25);
      let air = r + back;
      for (let m = 1; m < 8; m++)
      {
        const s = back * m / 8;
        if (height(gx + ex * s, gz + ez * s) > gy + ey * s + 0.5)
        {
          loud *= 0.2; // Behind a rise: only what bends over the top
          air *= 2;
          break;
        }
      }

      // Lanes hold sound that has crossed 8, 16, 32... meters of air
      const lane = Math.floor(Math.min(Math.max(Math.log2(Math.max(air, 8) / 8), 0), BANDS - 1.001) + uni());
      const width = Math.max(4, lasts * Math.pow(r + 1, 0.25) * rate); // N-wave, longer as it spreads
      const w = Math.floor(width);
      // By the time it lands a ray stands for a whole patch of ground, whose near and far
      // edges answer at different times. Some of it bounces about before coming home, and some
      // goes from hill to hill for seconds.
      const parts = Math.min(Math.max(Math.floor(r / 6), 24), 60);
      const spread = 0.004 + 0.16 * r / c;
      loud /= Math.sqrt(parts);
      for (let part = 0; part < parts; part++)
      {
        let t = when + spread * (uni() - 0.3),
          g0 = loud * bell(),
          b = lane;
        const way = uni();
        if (way < 0.3)
        {
          t -= 0.32 * Math.min(1, (r + back) / 250) * Math.log(Math.max(1e-4, uni()));
          g0 *= 0.6;
          b = Math.min(BANDS - 1, b + 2);
        }
        else if (way < 0.6)
        {
          t -= 1.5 * Math.min(1, (r + back) / 300) * Math.log(Math.max(1e-3, uni()));
          g0 *= 1.9;
          b = Math.min(BANDS - 1, b + 3);
        }
        for (let ch = 0; ch < 2; ch++)
        {
          // The shooter faces -z, so sound from +x reaches the right ear first
          const side = (ch ? 1 : -1) * -ex;
          const at = (t - side * 0.0003) * rate;
          if (at < 0 || at + width + 2 >= total) continue;
          const samples = lanes[b * 2 + ch] ??= new Float32Array(total);
          const g = g0 * Math.sqrt(0.5 * (1 + 0.8 * side));
          const first = Math.floor(at);
          for (let s = 0; s < w; s++) samples[first + s] += g * (1 - 2 * s / (w - 1));
          if (first + w > last) last = first + w;
        }
      }
    }
  }

  const n = last ? Math.min(total, last + Math.floor(0.05 * rate)) : 0;
  const mix = [new Float32Array(n), new Float32Array(n)];
  lanes.forEach((samples, index) =>
  {
    const lane = samples.subarray(0, n);
    soften(lane, cutoff(8 * 2 ** (index >> 1)), rate);
    const side = mix[index & 1];
    for (let s = 0; s < n; s++) side[s] += lane[s];
  });
  for (const side of mix)
  {
    for (let s = 0; s < n; s++) side[s] = Math.tanh(side[s]) * Math.min(1, (n - s) / (0.05 * rate));
  }
  return {
    left: mix[0],
    right: mix[1]
  };
}

self.onmessage = ({ data }) =>
{
  land = data.land ?? land;
  const sound = render(data);
  self.postMessage(sound, [sound.left.buffer, sound.right.buffer]);
};
