# Online ballistic calculator sanity check

Checked on 2026-09-09 against [ShootersCalculator](https://shooterscalculator.com/ballistic-trajectory-chart.php), using its live form and generated tables. Local build: `f001f9e` plus the signed-twist GUI changes; the physics core was unchanged.

The results are close for these ordinary inputs. At 1,000 yards, drop magnitude differs by 0.95–1.81%, crosswind drift by 1.81–4.58%, and velocity by 0.91–2.40%. This meets the requested broad sanity check. There is a small, consistent tendency for BTK to predict more drop and drift and less retained velocity. The comparison does not establish which solver is more accurate.

Follow-up verification on 2026-09-09: after fixing the simulator's final time step and GUI validation/error handling, all 44 local rows reproduced the captured drop, drift, velocity, energy, and flight-time values exactly. The original reference tables below remain applicable.

## Matched setup

- Zero: 100 yd; sight height: 2 in; level shooting; sea level; rows every 100 yd through 1,000 yd.
- G7 case: 140 gr, BC 0.311, 2,750 fps; BTK diameter 0.264 in and length 1.4 in.
- G1 case: 175 gr, BC 0.505, 2,600 fps; BTK diameter 0.308 in and length 1.24 in.
- Baseline atmosphere: 59°F, 50% RH. Warm case: 85°F, 80% RH.
- Atmosphere correction enabled online, pressure 29.92 inHg. BTK derives 101,325 Pa at sea level; the pressure rounding difference is about 4 Pa.
- Spin disabled in BTK to match the reference controls. Calm wind and 10 mph full crosswind were checked. The sign conventions differ, so drift is compared by magnitude.
- Local values come from the actual calculator JavaScript running against the rebuilt WASM with DOM input stubs; reference values come from its rendered browser table.

## At 1,000 yards

Each pair below is **BTK / online reference**. Drop and drift are magnitudes in inches.

| Case | Drop (in) | Drift (in) | Velocity (fps) | Flight time (s) |
|---|---:|---:|---:|---:|
| G7, calm, 59°F / 50% RH | 312.00 / 308.55 | 0.00 / 0.00 | 1466.5 / 1490 | 1.495 / 1.48 |
| G7, 10 mph, 59°F / 50% RH | 312.00 / 308.55 | 71.05 / 69.16 | 1466.6 / 1490 | 1.495 / 1.48 |
| G1, 10 mph, 59°F / 50% RH | 406.65 / 402.83 | 100.53 / 98.74 | 1206.9 / 1218 | 1.725 / 1.72 |
| G7, 10 mph, 85°F / 80% RH | 304.15 / 298.75 | 66.88 / 63.95 | 1513.7 / 1551 | 1.471 / 1.45 |

Reference rounds time to 0.01 s and velocity to whole fps, so small differences near the muzzle cannot be interpreted precisely. Percentages near a zero drop or zero drift are not useful.

## Full range comparison

Each pair is **BTK / online reference**. No physics constants were adjusted to fit these results.

### G7, calm, 59°F / 50% RH

[Reproduce online inputs](https://shooterscalculator.com/ballistic-trajectory-chart.php?pl=&presets=&df=G7&bc=0.311&bw=140&vi=2750&zr=100&sh=2&sa=0&ws=0&wa=90&cfa=on&alt=0&tmp=59&bar=29.92&hum=50&ssb=on&cr=1000&ss=100&chartColumns=Range~yd%60Elevation~in%60Elevation~MOA~FBFFF5%60Elevation~MIL%60Windage~in%60Windage~MOA~FBFFF5%60Windage~MIL%60Time~s%60Energy~ft.lbf%60Vel%5Bx%2By%5D~ft%2Fs&lbl=&submitst=+Create+Graph+)

| Range (yd) | Drop (in) | Drift (in) | Velocity (fps) | Time (s) |
|---:|---:|---:|---:|---:|
| 100 | 0.00 / 0.00 | 0.00 / 0.00 | 2602.2 / 2605 | 0.112 / 0.11 |
| 200 | 3.14 / 3.14 | 0.00 / 0.00 | 2458.7 / 2465 | 0.231 / 0.23 |
| 300 | 12.03 / 12.00 | 0.00 / 0.00 | 2319.8 / 2329 | 0.356 / 0.36 |
| 400 | 27.39 / 27.29 | 0.00 / 0.00 | 2185.6 / 2197 | 0.490 / 0.49 |
| 500 | 50.04 / 49.78 | 0.00 / 0.00 | 2056.1 / 2069 | 0.631 / 0.63 |
| 600 | 80.92 / 80.41 | 0.00 / 0.00 | 1931.0 / 1945 | 0.782 / 0.78 |
| 700 | 121.13 / 120.24 | 0.00 / 0.00 | 1809.6 / 1825 | 0.942 / 0.94 |
| 800 | 171.98 / 170.52 | 0.00 / 0.00 | 1691.9 / 1710 | 1.114 / 1.11 |
| 900 | 234.99 / 232.71 | 0.00 / 0.00 | 1577.5 / 1598 | 1.297 / 1.29 |
| 1000 | 312.00 / 308.55 | 0.00 / 0.00 | 1466.5 / 1490 | 1.495 / 1.48 |

### G7, 10 mph, 59°F / 50% RH

[Reproduce online inputs](https://shooterscalculator.com/ballistic-trajectory-chart.php?pl=&presets=&df=G7&bc=0.311&bw=140&vi=2750&zr=100&sh=2&sa=0&ws=10&wa=90&cfa=on&alt=0&tmp=59&bar=29.92&hum=50&ssb=on&cr=1000&ss=100&chartColumns=Range~yd%60Elevation~in%60Elevation~MOA~FBFFF5%60Elevation~MIL%60Windage~in%60Windage~MOA~FBFFF5%60Windage~MIL%60Time~s%60Energy~ft.lbf%60Vel%5Bx%2By%5D~ft%2Fs&lbl=&submitst=+Create+Graph+)

| Range (yd) | Drop (in) | Drift (in) | Velocity (fps) | Time (s) |
|---:|---:|---:|---:|---:|
| 100 | 0.00 / 0.00 | 0.54 / 0.56 | 2602.2 / 2605 | 0.112 / 0.11 |
| 200 | 3.14 / 3.14 | 2.21 / 2.20 | 2458.7 / 2465 | 0.231 / 0.23 |
| 300 | 12.03 / 12.00 | 5.12 / 5.03 | 2319.8 / 2329 | 0.356 / 0.36 |
| 400 | 27.39 / 27.29 | 9.37 / 9.17 | 2185.6 / 2197 | 0.490 / 0.49 |
| 500 | 50.04 / 49.78 | 15.08 / 14.74 | 2056.1 / 2069 | 0.631 / 0.63 |
| 600 | 80.92 / 80.41 | 22.38 / 21.86 | 1931.0 / 1945 | 0.782 / 0.78 |
| 700 | 121.13 / 120.24 | 31.43 / 30.68 | 1809.6 / 1825 | 0.942 / 0.94 |
| 800 | 171.98 / 170.52 | 42.40 / 41.38 | 1691.9 / 1710 | 1.114 / 1.11 |
| 900 | 234.99 / 232.71 | 55.53 / 54.13 | 1577.5 / 1598 | 1.297 / 1.29 |
| 1000 | 312.00 / 308.55 | 71.05 / 69.16 | 1466.6 / 1490 | 1.495 / 1.48 |

### G1, 10 mph, 59°F / 50% RH

[Reproduce online inputs](https://shooterscalculator.com/ballistic-trajectory-chart.php?pl=&presets=&df=G1&bc=0.505&bw=175&vi=2600&zr=100&sh=2&sa=0&ws=10&wa=90&cfa=on&alt=0&tmp=59&bar=29.92&hum=50&ssb=on&cr=1000&ss=100&chartColumns=Range~yd%60Elevation~in%60Elevation~MOA~FBFFF5%60Elevation~MIL%60Windage~in%60Windage~MOA~FBFFF5%60Windage~MIL%60Time~s%60Energy~ft.lbf%60Vel%5Bx%2By%5D~ft%2Fs&lbl=&submitst=+Create+Graph+)

| Range (yd) | Drop (in) | Drift (in) | Velocity (fps) | Time (s) |
|---:|---:|---:|---:|---:|
| 100 | 0.00 / 0.00 | 0.72 / 0.75 | 2425.2 / 2427 | 0.119 / 0.12 |
| 200 | 3.92 / 3.93 | 2.98 / 2.98 | 2257.2 / 2262 | 0.248 / 0.25 |
| 300 | 14.67 / 14.66 | 6.95 / 6.89 | 2095.8 / 2102 | 0.386 / 0.39 |
| 400 | 33.36 / 33.28 | 12.82 / 12.66 | 1941.3 / 1950 | 0.534 / 0.53 |
| 500 | 61.28 / 61.06 | 20.81 / 20.51 | 1794.1 / 1804 | 0.695 / 0.69 |
| 600 | 100.03 / 99.55 | 31.15 / 30.66 | 1655.1 / 1667 | 0.869 / 0.87 |
| 700 | 151.50 / 150.58 | 44.08 / 43.35 | 1525.4 / 1538 | 1.058 / 1.05 |
| 800 | 217.94 / 216.34 | 59.84 / 58.80 | 1406.3 / 1419 | 1.263 / 1.26 |
| 900 | 301.98 / 299.39 | 78.63 / 77.21 | 1299.5 / 1312 | 1.485 / 1.48 |
| 1000 | 406.65 / 402.83 | 100.53 / 98.74 | 1206.9 / 1218 | 1.725 / 1.72 |

### G7, 10 mph, 85°F / 80% RH

[Reproduce online inputs](https://shooterscalculator.com/ballistic-trajectory-chart.php?pl=&presets=&df=G7&bc=0.311&bw=140&vi=2750&zr=100&sh=2&sa=0&ws=10&wa=90&cfa=on&alt=0&tmp=85&bar=29.92&hum=80&ssb=on&cr=1000&ss=100&chartColumns=Range~yd%60Elevation~in%60Elevation~MOA~FBFFF5%60Elevation~MIL%60Windage~in%60Windage~MOA~FBFFF5%60Windage~MIL%60Time~s%60Energy~ft.lbf%60Vel%5Bx%2By%5D~ft%2Fs&lbl=&submitst=+Create+Graph+)

| Range (yd) | Drop (in) | Drift (in) | Velocity (fps) | Time (s) |
|---:|---:|---:|---:|---:|
| 100 | 0.00 / 0.00 | 0.51 / 0.53 | 2608.5 / 2614 | 0.112 / 0.11 |
| 200 | 3.11 / 3.10 | 2.11 / 2.07 | 2471.1 / 2481 | 0.230 / 0.23 |
| 300 | 11.92 / 11.85 | 4.88 / 4.72 | 2337.9 / 2352 | 0.355 / 0.35 |
| 400 | 27.10 / 26.90 | 8.91 / 8.60 | 2209.1 / 2227 | 0.487 / 0.49 |
| 500 | 49.40 / 48.96 | 14.32 / 13.78 | 2084.5 / 2105 | 0.627 / 0.62 |
| 600 | 79.72 / 78.88 | 21.22 / 20.40 | 1963.8 / 1987 | 0.775 / 0.77 |
| 700 | 119.06 / 117.62 | 29.75 / 28.58 | 1846.5 / 1873 | 0.933 / 0.93 |
| 800 | 168.61 / 166.28 | 40.07 / 38.45 | 1732.5 / 1762 | 1.100 / 1.09 |
| 900 | 229.76 / 226.16 | 52.37 / 50.18 | 1621.5 / 1655 | 1.279 / 1.27 |
| 1000 | 304.15 / 298.75 | 66.88 / 63.95 | 1513.7 / 1551 | 1.471 / 1.45 |

## Scope of the check

This checks two drag families, two atmospheres, zeroing, wind response, retained velocity, and flight time through 1,000 yards. It does not validate spin drift, aerodynamic jump, the spatial wind generator, extreme inputs, or the match/steel simulators. Differences in numerical methods or atmosphere/drag approximations may contribute to the modest differences; this exercise did not isolate their cause.

Complete inputs and captured results, including energy, are saved in [ballistic-sanity-check.json](ballistic-sanity-check.json). To repeat, rebuild the WASM, enter the inputs above in Ballistic Calculator with spin disabled, and use the case links for the reference.
