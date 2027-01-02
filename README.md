# Ballistics Toolkit

Client-side web-based ballistics calculator and simulation suite for long-range shooting. Built with WebAssembly and Three.js, it provides trajectory calculations with atmospheric and wind compensation, spin effects, load comparison, Performance Matrix analysis, Monte Carlo target simulation, hit simulation, interactive steel target simulator, an interactive F-Class match simulator with wind visualization, and a printable target generator.

**Website:** https://www.ballisticstoolkit.com/  
**Contact:** admin@ballisticstoolkit.com

## Features

### 📊 Ballistic Calculator
- **G1/G7 Drag Models** - Industry standard drag functions with ballistic coefficients
- **Environmental Compensation** - Temperature, humidity, and altitude (atmospheric pressure calculated automatically)
- **Spin Effects** - Spin drift and crosswind jump modeling with bullet spin rate calculation
- **Client-Side Performance** - WebAssembly for fast calculations, no server needed

### ⚖️ Load Comparison
- **Side-by-Side Comparison** - Compare two loads with drop, velocity, energy, wind drift, and flight time
- **100-Yard Intervals** - Data at every 100 yards out to your specified max range
- **Percentage Advantage** - See how much better or worse Bullet 2 is compared to Bullet 1
- **Flexible Units** - Display drop and drift in MOA, MRAD, or inches
- **10 mph Crosswind** - Standard crosswind for consistent drift comparison

### 🎛️ Performance Matrix
- **BC/MV Grid Comparison** - Compare wind drift, drop, velocity, energy, and MV sensitivity across different ballistic coefficients and muzzle velocities
- **Five Analysis Tables** - Wind drift (10 mph crosswind), drop, final velocity, final energy, and MV sensitivity (±0.5% velocity variation)
- **Color-Coded Results** - Green shows best performance, red shows worst, with smooth interpolation between
- **Customizable Ranges** - Define BC range (start/end/increment) and MV range
- **Flexible Settings** - G1/G7 drag models, MOA/MRAD/inches units, ft-lbs/Joules energy, full atmosphere controls
- **Load Development** - Identify optimal BC/MV combinations and evaluate sensitivity to velocity variations

### 🎯 Target Simulator
- **Monte Carlo Simulation** - Statistical analysis of shooting precision
- **Target Library** - 17 standard competitive targets plus a fictional 1-mile F-Class target
- **Realistic Variability** - Muzzle velocity, wind, and rifle accuracy modeling
- **Spin Effects** - Spin drift and crosswind jump included in analysis
- **Interactive Visualization** - Zoom, pan, and detailed shot impact display
- **Match Scoring** - Competitive scoring with X-counts, line breaking, and match statistics

### 🎲 Hit Simulator
- **Monte Carlo Simulation** - Run up to 50,000 shots against custom target shapes
- **Custom Target Shapes** - Circle (by diameter) or rectangle (by width/height) in inches
- **Dispersion Statistics** - Hit probability, horizontal/vertical spread, extreme spread, mean radius, radial standard deviation, and CEP
- **Full Ballistics** - Same G1/G7 drag models, atmosphere, spin effects, and wind variability as the other tools
- **Persistent Settings** - Cookie-based save/restore of all parameters

### 🌬️ Wind Generator
- **Real-time Wind Visualization** - Interactive 2D wind field visualization showing wind speed and direction across the range
- **Procedural Wind Patterns** - Multi-octave curl noise generates swirling wind patterns that evolve over time
- **Wind Presets** - Zero, Dead, Calm, Moderate, Strong, Extra Strong, Switchy, Turbulent, Gusty, Shear
- **Adjustable Time Speed** - Speed up or slow down simulation time to observe wind patterns

### 🎮 F-Class Simulator
- **Two Match Modes** - String Fire (configurable matches, shots per match, and minutes per match; defaults 3 × 20 shots × 20 min aggregate) and Pair Fire (two players alternating on one rifle/target)
- **Pair Fire** - Per-turn timer (or unlimited), per-player sighters and configurable record shots, per-shooter scope persistence, dual HUD with active-shooter highlight, and X-count → sudden-death tiebreak
- **AI Opponent (Pair Fire)** - Set Player 2 to an AI to duel the computer on the shared target. Each level differs in how it reads and manages the wind. It reads the flags as a lagged average (so it trails switches), holds for both wind drift and crosswind jump, and then chases: after each shot it folds a fraction of where the shot landed into a correction for the next, the way you work off the spotter, which over-corrects when the condition has already moved. Easy takes a flat average and over-chases, so it swings around chasing the wind; Medium and Hard both weight the near flags by time-of-flight, with Medium reading less accurately and chasing harder while Hard makes small measured corrections, though a fast switch or a blown read still catches it now and then. All levels fire through the same rifle dispersion you do (no extra wobble) and take a uniform 1–3 second pause before each shot, shortened when a turn clock is running low; you keep your sight picture and watch its shot land
- **Dual Scopes** - Spotting scope for wind reading, rifle scope for aiming
- **Wind Reading** - Heat mirage effect responds to wind speed and direction; reactive 3D wind markers (selectable wind flags or wind socks) at multiple distances
- **Advanced Wind Simulation** - Multi‑octave curl noise with advection and multiple presets (see Wind Generator)
- **Spin Effects** - Spin drift and crosswind jump included in trajectory calculations and trace visualizations
- **Match-Style Scoring** - Authentic target animation, detailed scorecard with per-section impact (grouping) diagrams
- **Shot Analysis** - Stop the match and look at any shot on the range itself from any side: its path from the shooter on the firing line to the target, the wind and flags as they were when it was fired, and how much of the miss came from the aim, from the rifle and load, and from the wind
- **Remote Play (Beta)** - Host a match and stream the live view (and audio) to another person who plays it remotely. The host shares a single invite link; connections are brokered by the free PeerJS service and the audio/video is peer-to-peer (no account). In Pair Fire the host plays Player 1 and the remote player plays Player 2, with turn-gated controls
- **Immersive Environment** - Mown lanes between woods, with grass, trees, clouds and cloth flags all moved by the same wind field the bullet flies through, dynamic audio, comprehensive HUD
- **Debug Mode** - Add `?debug=1` to URL for rapid testing (1-min matches, 2 shots)

### 🔩 Steel Target Simulator
- **Interactive Steel Range** - Shooting simulator with reactive steel targets and full ballistics. Multiple target racks from 50 to 1760 yards (1 mile) with plates from 1″ chips to large 6‑ft gongs.
- **Cartridge Presets** - Popular loads for .22 LR, .223, 6mm BR, 6 Dasher, 6mm and 6.5 Creedmoor, .284 Win, 7-6.5 PRCW, .308, .300 PRC, .375 CheyTac, and .50 BMG, subsonic ones for .300 Blackout, .338 ARC, and 8.6 Blackout, plus a 20 mm Vulcan for fun, with every number open to change. Each picks a recoil to match. Every setting applies while you shoot, no restart needed.
- **Hunting Mode** - Enable boars, prairie dogs, and zombies via separate checkboxes. Prairie dogs scattered 100-1000 yards, pop up/down randomly. Boars spawn 150-1200 yards, walk randomly, and are hit where the bullet meets the moving body, head, or legs. Zombies (cartoon gore with green blood) climb out of the ground 150-800 yards away and shamble toward you. Damage follows the energy the bullet has left and where it lands: a .22 takes a few hits, a rifle knocks off what it strikes, and a .50 BMG usually blows a hog or zombie apart and sends a prairie dog flying. Hogs and zombies that survive a hit break into a run and change direction.
- **Physics-Based Ballistics** - Modified point-mass trajectory simulation with G1/G7 drag models, wind presets, and Litz-based spin drift + crosswind jump. Muzzle velocity variation (MV σ) and rifle accuracy (MOA) model shot-to-shot spreads.
- **Reactive Targets** - Texas stars whose plates drop off and leave the wheel spinning out of balance, a dueling tree, a falling plate rack, and a spinner. A .22 LR only rattles them, and a .50 BMG can slam a falling plate down so hard it bounces back up. The most powerful rounds can also rip targets off their chains or hinges, punch holes through them, or break small ones into pieces, and a hit on a chain can cut it. Everything comes back after 20 seconds.
- **Target Physics** - Steel targets hang from virtual chains with momentum transfer, damping, and rotation. Center hits drive linear swing; edge hits kick targets into rotation, and the two chains wind round each other instead of passing through. Impacts leave visible mark splatter and spawn metal dust. Dust, splatter, marks, trace, and sound, muzzle blast included, all scale with the bullet, for custom loads as well as presets. Fast bullets splash on steel and slow ones flatten and bounce off. Bullets sometimes skip off the ground at shallow angles, glance off or go through steel tube, break through the crest of a berm, and are turned a little by the signs and flags they pass through.
- **Impact Detection** - Spatial binning system for efficient collision detection. Accurate hit/miss detection with visual feedback (HUD shows impact status).
- **Wind & Environment** - Hilly 3D range with varied berms, and grass and trees that bend in the wind. Selectable wind markers (cloth-simulated wind socks or flags) along the range driven by the same curl‑noise wind field used for the f-class sim. Brown ground dust when you miss. Hits on steel spray lead along the plate, knock off paint, and kick up dirt under the target.
- **Scope & HUD** - One large rifle scope with pointer lock: click it to enter, move mouse to aim, wheel or `+`/`-` to zoom (4×–40×), click to fire, `Esc` to exit. A red ring lights around the eyepiece while aiming. The page rearranges for phones held upright. MRAD or MOA scope type selection with matching reticle ticks and dial units. A readout card shows the dial settings and hits, next to an on-screen turret dial.
- **Shot Analysis** - Press `A` or **Analyze shot** after a shot to freeze the range at the moment of impact, look around it from any side, and follow the bullet along its path, with arrows for the wind over the whole range and the shooter prone behind the rifle. Shows speed, energy, time of flight, drop, wind drift, and how far from the crosshair it struck.
- **Mirage/Optical Effects** - Optional heat mirage simulation that moves with the wind, letting you read wind speed and direction through the shimmer. A visible bullet trace shows the flight path. Includes depth-of-field blur based on focus distance, and slight bending and color fringing toward the edge of the scope. Refocus with `F` key or right-click (desktop) or long-press (mobile).
- **Graphics Levels** - Auto, High, Medium, or Low. Auto steps down by itself on slower machines; ballistics never change.
- **Audio Feedback** - Shot sounds play immediately; the bullet's sonic crack rolls away downrange, and hits on steel, dirt, wood, or animals each have their own sound and arrive late, quieter, and duller with distance. Bigger plates sound deeper and longer, the crack follows the bullet's size and speed, and ricochets off steel whine.

### 🖨️ Target Generator
- **Competition Presets** - 17 standard competition target configurations (SR, MR, LR, F-Class, and IBS Benchrest) with correct ring diameters, plus a fictional 1-mile F-Class target
- **Ring Editor** - Customize ring labels, diameters, fill colors, and line colors; add or remove rings for fully custom targets
- **Tiling Layouts** - Configurable columns × rows layouts (up to 20 × 20) with automatic centering and clipping
- **1:1 Scale** - Rings are generated at their actual physical dimensions and print true-to-size at 100% (Actual Size); uses browser print with 300 DPI rendering. Verify with a ruler before use
- **Print Options** - Paper size (Letter, Legal, Tabloid, A4, A3, custom), orientation, margins, ring labels, target info, label colors, ring line thickness

## Quick Start

Twist inputs use inches per turn: positive for right-hand rifling (e.g., 8), negative for left-hand rifling (e.g., -8).

### Ballistic Calculator
Visit the [Ballistic Calculator](https://www.ballisticstoolkit.com/ballistic-calc/ballistic-calc.html) and enter your:

1. **Bullet specs** - Weight (grains), diameter (inches), length (inches), BC, drag function, twist rate (inches per turn)
2. **Conditions** - Temperature, humidity, altitude (pressure derived)  
3. **Wind** - Speed and direction using 12-hour clock (wind coming from the clock direction, target at 12). 12=headwind, 6=tailwind, 3=from right, 9=from left
4. **Shot data** - Muzzle velocity, zero range, scope height

Results display drop and drift corrections (including spin drift) in your choice of milliradians or MOA.

### Load Comparison
Visit the [Load Comparison](https://www.ballisticstoolkit.com/load-comp/load-comp.html) to compare two loads:

1. **Bullet 1** - Weight, BC, drag model (G1/G7), muzzle velocity
2. **Bullet 2** - Weight, BC, drag model (G1/G7), muzzle velocity
3. **Settings** - Max range, display units (MOA/MRAD/inches)

Results show drop, velocity, energy, wind drift, and flight time for each bullet at 100-yard intervals, with percentage advantage highlighting which load performs better.

### Performance Matrix
Visit the [Performance Matrix](https://www.ballisticstoolkit.com/perf-matrix/perf-matrix.html) to analyze BC/MV performance:

1. **Simulation Settings** - Range, drag model (G1/G7), display units (MOA/MRAD/inches)
2. **Atmosphere** - Temperature, altitude, humidity
3. **BC Range** - Start, end, and increment for ballistic coefficients
4. **MV Range** - Start (100-6000 fps), end, and increment for muzzle velocities

Results display five color-coded grids: wind drift (10 mph crosswind), drop, final velocity, final energy, and MV sensitivity (drop difference at ±0.5% velocity). Green indicates best performance, red indicates worst. Use this to identify optimal BC/MV combinations and evaluate how sensitive a load is to velocity variations.

### Target Simulator
Navigate to the [Target Simulator](https://www.ballisticstoolkit.com/target-sim/target-sim.html) for match simulation:

1. **Bullet Parameters** - Weight (grains), length (inches), diameter (inches), BC, muzzle velocity, twist rate (inches per turn), drag function
2. **Match Setup** - Target selection, range, shots per match, number of matches
3. **Variability** - MV standard deviation, BC standard deviation (% of BC), wind variability, rifle accuracy
4. **Environment** - Altitude, temperature, humidity (pressure derived)

Watch realistic shot impacts on competitive targets with detailed logging and statistical analysis. Trajectories include spin drift and crosswind jump effects.

### Hit Simulator
Visit the [Hit Simulator](https://www.ballisticstoolkit.com/hit-sim/hit-sim.html) for dispersion analysis:

1. **Bullet Parameters** - BC, drag function (G1/G7), muzzle velocity, weight, diameter, length, twist rate
2. **Target Shape** - Circle (diameter in inches) or rectangle (width/height in inches)
3. **Range & Variability** - Target range, MV σ, BC σ (% of BC), wind σ (cross/head-tail/vertical), rifle accuracy (MOA). Target/hit-sim, F-Class, and steel-sim all draw MV variation from a normal distribution clipped at ±3σ; the setting specifies σ before clipping.
4. **Environment** - Altitude, temperature, humidity

Run the Monte Carlo simulation and view hit probability, group spreads, extreme spread, mean radius, CEP, and radial standard deviation with a visual impact plot.

### F-Class Simulator
Visit the [F-Class Simulator](https://www.ballisticstoolkit.com/fclass-sim/fclass-sim.html) for an interactive match experience:

1. **Match Setup** - Select distance (300–1000 yds, plus 1200 yds and a fictional 1 mile) and wind preset
2. **Bullet Parameters** - BC (G7 recommended), muzzle velocity, diameter (inches), weight (grains), length (inches), twist rate (inches per turn), rifle accuracy
3. **Controls** - Spotting scope: WASD/EQ keys; rifle scope: arrow keys/±; shoot with spacebar
4. **Match Mode** - String Fire or Pair Fire (set in the parameter bar)
5. **String Fire Format** - Configurable matches / shots / minutes (default three 20-minute matches, 20 shots each, scored as an aggregate); Match 1: unlimited sighters until "Go For Record"; later matches: 2 sighters each
6. **Pair Fire Format** - Two players alternate on one rifle/target; each gets 2 sighters then configurable record shots (default 10) under a per-turn timer (or unlimited); ties broken by X-count then sudden death
7. **Remote Play (Beta)** - Check **Host Remote Play** before starting to stream the match to another player. It generates one invite link, send it to them and they open it to start playing (no codes to copy back). The same link reconnects them if they drop. The viewer mirrors the host (live view + audio, scorecard, controls); in Pair Fire the host plays Player 1 and the remote player Player 2, with controls limited to whoever's turn it is. Best on ordinary home/office networks, may fail over cellular or VPN

Experience authentic F-Class matches with wind reading (heat mirage and reactive flags), realistic wind simulation, and detailed scoring. Spin drift and crosswind jump are automatically included in trajectory calculations. Use mirage and flags together: mirage leans with crosswind and increases with zoom.

### Steel Target Simulator
Visit the [Steel Target Simulator](https://www.ballisticstoolkit.com/steel-sim/steel-sim.html) for interactive steel shooting:

1. **Bullet Setup** - BC, muzzle velocity, diameter, weight, twist rate, MV variation, rifle accuracy
2. **Environment** - Wind preset selection, optional mirage effects
3. **Controls** - Click scope to enter, mouse to aim, click to fire, A to analyze the last shot, Esc to exit
4. **Targets** - Steel plates from 50 to 1760 yards, including Texas stars and other reactive targets
5. **Graphics** - Leave on Auto, or pick High, Medium, or Low

Shoot reactive steel targets with physics-based ballistics, bullet marks that stay on plates, dirt, frames, and signs, dust effects, and audio feedback. Optional hunting mode adds prairie dogs, boars, and zombies.

### 🖨️ Target Generator
Visit the [Target Generator](https://www.ballisticstoolkit.com/target-gen/target-gen.html) to create printable targets:

1. **Target Selection** - 17 standard competition target presets (SR, MR, LR, F-Class, and IBS Benchrest), a fictional 1-mile F-Class target, or fully custom ring definitions
2. **Ring Editor** - Edit ring diameters, fill colors, and line colors; add or remove rings
3. **Print Settings** - Paper size (Letter, Legal, Tabloid, A4, A3, custom), orientation, margins, configurable columns × rows tiling layouts
4. **Display Options** - Ring labels, target info text, label/info colors, ring line thickness, custom target label

Generate targets at 1:1 physical scale using browser print (print at 100% / Actual Size to preserve true dimensions; verify with a ruler). Targets larger than the paper are clipped at the page edge. Tiled layouts place multiple targets per page for smaller targets.

## Building from Source

Requires Emscripten SDK, CMake ≥ 3.16, and Python 3 (Web Server).

```bash
# Install Emscripten
git clone https://github.com/emscripten-core/emsdk.git
cd emsdk
./emsdk install latest
./emsdk activate latest
source ./emsdk_env.sh

# Build (from repository root)
./build_web.sh

# Serve locally for testing
./build_web.sh -s
```

The `-s` flag starts a local server at http://localhost:8001

## Technical Details

- **Engine**: Trajectory simulation with 2nd‑order Runge‑Kutta (RK2) midpoint method
- **Language**: C++17 compiled to WebAssembly with Emscripten
- **Frontend**: Vanilla JavaScript with modern CSS
- **Performance**: Optimized C++ core with WebGL graphics
- **Spin Aerodynamics**: Modified point-mass trajectory with spin drift and crosswind jump from Bryan Litz's empirical (fitted) formulas, driven by the corrected Miller gyroscopic stability factor (SG). Spin drift is applied continuously along the trajectory; the crosswind jump generalizes Litz's muzzle figure to wind changes met downrange, an engineering approximation rather than an experimentally validated model. SG and spin rate come from twist, muzzle velocity, and air density
- **Wind Module**: 2D curl‑noise wind field with presets; procedural, evolving patterns
- **Match Scoring**: Competitive scoring system with statistics
- **Deployment**: GitHub Actions auto‑deploys to GitHub Pages
- **Architecture**: Client‑side only, no server required

## Contributing

Pull requests are welcome. For guidelines, see [CONTRIBUTING.md](CONTRIBUTING.md).

## Disclaimer

These tools are for educational and entertainment purposes. The calculators and simulators use physics-based models with approximations and may not accurately predict real-world results. Do not rely on these tools for any purpose where incorrect data could be hazardous. See the [Terms of Service](https://www.ballisticstoolkit.com/terms.html) for full details.

## License

This project is licensed under the MIT License. See the [LICENSE](LICENSE) file for details.
