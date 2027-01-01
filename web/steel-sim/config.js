/**
 * Configuration module for Steel Target Simulator
 * Centralized constants used throughout the application
 * 
 * All values are in SI units (meters, m/s, kg, radians) internally
 * Call initConfig() after BTK loads to populate these values
 */

// Export config object that will be populated after BTK loads
export const Config = {};

// Default parameter values for UI inputs
export const DEFAULT_PARAMS = {
  mv: '2750',
  bc: '0.311',
  dragFunction: 'G7',
  diameter: '0.264',
  weight: '140',
  length: '1.4',
  twist: '8.0',
  mvSd: '7.0',
  rifleAccuracy: '0.25',
  windPreset: 'Moderate',
  zeroDistance: '100',
  scopeHeight: '2.0',
  scopeType: 'mrad',
  recoilPreset: 'Light',
  windMarker: 'socks',
  quality: 'auto',
  opticalEffects: true,
  rangeFinder: true,
  bdc: true,
  flyWithBullet: false,
  hogs: true,
  prairieDogs: true,
  zombies: true
};

// Popular loads, in the units of the menu. Velocities and BCs are the makers' where they publish
// them. The 6mm BR, 6 Dasher, .284, 7-6.5 PRCW and .375 are typical handloads. Bullet lengths of the .22,
// 108 gr 6mm, .300 Blackout, .338 ARC, 8.6 Blackout and .50 are approximate.
// So are the BC, length and twist of the 20 mm, whose weight and velocity are the makers'.
export const LOAD_PRESETS = [
  {
    cartridge: '.22 LR',
    recoil: 'None',
    loads: [
    {
      name: '40 gr Standard Velocity',
      mv: 1070, bc: 0.120, dragFunction: 'G1', diameter: 0.225, weight: 40, length: 0.46, twist: 16, zeroDistance: 50
    },
    {
      name: '40 gr High Velocity',
      mv: 1235, bc: 0.130, dragFunction: 'G1', diameter: 0.225, weight: 40, length: 0.46, twist: 16, zeroDistance: 50
    }]
  },
  {
    cartridge: '.223 Rem',
    recoil: 'Light',
    loads: [
    {
      name: '55 gr FMJ',
      mv: 3240, bc: 0.269, dragFunction: 'G1', diameter: 0.224, weight: 55, length: 0.735, twist: 8, zeroDistance: 100
    },
    {
      name: '77 gr Match',
      mv: 2720, bc: 0.188, dragFunction: 'G7', diameter: 0.224, weight: 77, length: 0.982, twist: 8, zeroDistance: 100
    }]
  },
  {
    cartridge: '6mm BR',
    recoil: 'Light',
    loads: [
    {
      name: '105 gr Hybrid, handload',
      mv: 2850, bc: 0.275, dragFunction: 'G7', diameter: 0.243, weight: 105, length: 1.256, twist: 8, zeroDistance: 100
    }]
  },
  {
    cartridge: '6 Dasher',
    recoil: 'Light',
    loads: [
    {
      name: '105 gr Hybrid, handload',
      mv: 2960, bc: 0.275, dragFunction: 'G7', diameter: 0.243, weight: 105, length: 1.256, twist: 7.5, zeroDistance: 100
    }]
  },
  {
    cartridge: '6mm Creedmoor',
    recoil: 'Light',
    loads: [
    {
      name: '108 gr ELD Match',
      mv: 2960, bc: 0.270, dragFunction: 'G7', diameter: 0.243, weight: 108, length: 1.25, twist: 7.5, zeroDistance: 100
    }]
  },
  {
    cartridge: '6.5 Creedmoor',
    recoil: 'Light',
    loads: [
    {
      name: '140 gr Match',
      mv: 2750, bc: 0.311, dragFunction: 'G7', diameter: 0.264, weight: 140, length: 1.4, twist: 8, zeroDistance: 100
    }]
  },
  {
    cartridge: '.284 Win',
    recoil: 'Light',
    loads: [
    {
      name: '180 gr Hybrid, F-Class',
      mv: 2800, bc: 0.349, dragFunction: 'G7', diameter: 0.284, weight: 180, length: 1.527, twist: 9, zeroDistance: 100
    }]
  },
  {
    cartridge: '7-6.5 PRCW',
    recoil: 'Light',
    loads: [
    {
      name: '184 gr Hybrid, F-Open',
      mv: 2900, bc: 0.356, dragFunction: 'G7', diameter: 0.284, weight: 184, length: 1.575, twist: 8.5, zeroDistance: 100
    }]
  },
  {
    cartridge: '.300 Blackout',
    recoil: 'Light',
    loads: [
    {
      name: '190 gr Sub-X, subsonic',
      mv: 1050, bc: 0.437, dragFunction: 'G1', diameter: 0.308, weight: 190, length: 1.4, twist: 8, zeroDistance: 50
    },
    {
      name: '220 gr Match, subsonic',
      mv: 1000, bc: 0.629, dragFunction: 'G1', diameter: 0.308, weight: 220, length: 1.48, twist: 8, zeroDistance: 50
    }]
  },
  {
    cartridge: '.308 Win',
    recoil: 'Medium',
    loads: [
    {
      name: '168 gr Match',
      mv: 2650, bc: 0.224, dragFunction: 'G7', diameter: 0.308, weight: 168, length: 1.22, twist: 10, zeroDistance: 100
    },
    {
      name: '175 gr Match',
      mv: 2600, bc: 0.250, dragFunction: 'G7', diameter: 0.308, weight: 175, length: 1.242, twist: 10, zeroDistance: 100
    }]
  },
  {
    cartridge: '.300 PRC',
    recoil: 'Medium',
    loads: [
    {
      name: '225 gr ELD Match',
      mv: 2810, bc: 0.391, dragFunction: 'G7', diameter: 0.308, weight: 225, length: 1.65, twist: 8.5, zeroDistance: 100
    }]
  },
  {
    cartridge: '.338 ARC',
    recoil: 'Light',
    loads: [
    {
      name: '307 gr Sub-X, subsonic',
      mv: 1050, bc: 0.375, dragFunction: 'G1', diameter: 0.338, weight: 307, length: 1.6, twist: 8, zeroDistance: 50
    }]
  },
  {
    cartridge: '8.6 Blackout',
    recoil: 'Light',
    loads: [
    {
      name: '300 gr Match, subsonic',
      mv: 1025, bc: 0.750, dragFunction: 'G1', diameter: 0.338, weight: 300, length: 1.7, twist: 3, zeroDistance: 50
    }]
  },
  {
    cartridge: '.375 CheyTac',
    recoil: 'Heavy',
    loads: [
    {
      name: '379 gr Solid',
      mv: 2900, bc: 0.479, dragFunction: 'G7', diameter: 0.375, weight: 379, length: 2.236, twist: 8, zeroDistance: 100
    },
    {
      name: '407 gr Solid',
      mv: 2800, bc: 0.507, dragFunction: 'G7', diameter: 0.375, weight: 407, length: 2.347, twist: 8, zeroDistance: 100
    }]
  },
  {
    cartridge: '.50 BMG',
    recoil: 'Heavy',
    loads: [
    {
      name: '750 gr Match',
      mv: 2820, bc: 0.524, dragFunction: 'G7', diameter: 0.510, weight: 750, length: 2.45, twist: 15, zeroDistance: 100
    }]
  },
  {
    cartridge: '20 mm Vulcan',
    recoil: 'Heavy',
    loads: [
    {
      name: '1523 gr M55A2, for fun',
      mv: 3410, bc: 0.250, dragFunction: 'G7', diameter: 0.787, weight: 1523, length: 2.95, twist: 20, zeroDistance: 100
    }]
  }
];

/**
 * Initialize config with SI unit values after BTK loads
 * Uses window.btk.Conversions for unit conversion
 */
export function initConfig()
{
  const btk = window.btk;

  // ===== PHYSICS INTEGRATION CONSTANTS =====
  Config.INTEGRATION_STEP_S = 0.5; // 50ms physics step
  Config.BULLET_SUBSTEP_S = 0.001; // 1ms BTK integration
  Config.TIME_MANAGER_MAX_DT_S = 0.2; // 500ms max frame time
  Config.TIME_MANAGER_MIN_DT_S = 0; // No minimum (clamp to 0)
  Config.MAX_BULLET_FLIGHT_TIME_S = 10.0; // Purge bullets alive longer than this in real time (e.g. shot way above horizon)

  // ===== FPS TRACKING =====
  Config.FPS_LOG_INTERVAL_S = 1.0; // Log FPS every second

  // ===== CAMERA & SCENE CONSTANTS =====
  Config.SHOOTER_HEIGHT = btk.Conversions.yardsToMeters(3);
  Config.CAMERA_FOV = 35; // degrees (Three.js uses degrees)
  Config.CAMERA_NEAR_PLANE = btk.Conversions.yardsToMeters(30); // 30 yards near plane
  Config.CAMERA_FAR_PLANE = 14000; // meters, past the mountains
  Config.SCOPE_MAX_PAN_DEG = 10; // Limit scope horizontal movement to ±10°
  Config.SCOPE_MAX_PITCH_UP_DEG = 10; // Maximum look up angle (degrees)
  Config.SCOPE_MAX_PITCH_DOWN_DEG = 3; // Maximum look down angle (degrees)

  // ===== TARGET CONSTANTS =====
  Config.TARGET_CONFIG = {
    defaultBeamHeight: btk.Conversions.yardsToMeters(2.5), // 2.5 yards - default overhead beam height
    chainRadius: btk.Conversions.inchesToMeters(0.25), // 1/2" diameter chains
    beamRadius: btk.Conversions.inchesToMeters(1.0), // 2" diameter beams
    postRadius: btk.Conversions.inchesToMeters(1.0) // 2" diameter posts
  };
  // ===== IMPACT EFFECTS =====
  // kind picks the look (see DustCloud.js), size scales it: 1 = a rifle bullet into dry ground
  Config.GROUND_DUST_CONFIG = {
    color:
    {
      r: 168,
      g: 146,
      b: 112
    }, // Dry topsoil
    kind: 'dirt',
    size: 1.0
  };

  Config.BERM_DUST_CONFIG = {
    color:
    {
      r: 182,
      g: 156,
      b: 118
    }, // Pushed-up dirt
    kind: 'dirt',
    size: 0.75
  };

  Config.WOOD_DUST_CONFIG = {
    color:
    {
      r: 170,
      g: 128,
      b: 78
    }, // Splinters
    kind: 'chips',
    size: 1.0
  };

  Config.SIGN_BOARD_DUST_CONFIG = {
    color:
    {
      r: 205,
      g: 205,
      b: 205
    }, // White paint and board
    kind: 'chips',
    size: 1.0
  };

  Config.METAL_FRAME_DUST_CONFIG = {
    color:
    {
      r: 125,
      g: 125,
      b: 128
    }, // Lead smear
    kind: 'splash',
    size: 0.6
  };

  Config.METAL_DUST_CONFIG = {
    color:
    {
      r: 150,
      g: 150,
      b: 154
    }, // Lead splash
    kind: 'splash',
    size: 1.0
  };

  // A hog's coat takes up most of it
  Config.HOG_MIST_CONFIG = {
    color:
    {
      r: 92,
      g: 14,
      b: 12
    },
    kind: 'mist',
    size: 0.55
  };

  Config.HIT_MIST_CONFIG = {
    color:
    {
      r: 150,
      g: 20,
      b: 16
    }, // Animal hit
    kind: 'mist',
    size: 1.0
  };

  // ===== LANDSCAPE CONFIGURATION =====
  Config.LANDSCAPE_CONFIG = {
    groundWidth: btk.Conversions.yardsToMeters(70), // 70 yards, the shooting lanes
    groundLength: btk.Conversions.yardsToMeters(1800), // 1800 yards
    maxBulletRange: btk.Conversions.yardsToMeters(2500) // 2500 yards, where bullets stop being tracked
  };

  // ===== PRAIRIE DOG CONFIGURATION =====
  Config.PRAIRIE_DOG_CONFIG = {
    count: 50, // Medium number (20-50 range)
    scatterWidth: Config.LANDSCAPE_CONFIG.groundWidth * 0.75, // 80% of ground width
    minRange: btk.Conversions.yardsToMeters(100), // Minimum range (100 yards)
    maxRange: btk.Conversions.yardsToMeters(1000), // Maximum range (1000 yards)
    animationSpeed: 0.5, // Raise/lower speed (m/s)
    targetHeight: btk.Conversions.inchesToMeters(16), // Standing height of an average one
    moundHeight: btk.Conversions.inchesToMeters(6) // Dirt piled around the hole
  };

  // ===== WILD BOAR CONFIGURATION =====
  Config.BOAR_CONFIG = {
    count: 5, // Number of active boars to maintain
    walkingSpeed: 0.8, // m/s, the speed the walk in tools/make_hog.py is made for
    runningSpeed: 3.4, // m/s, the same for the run
    turnSpeed: Math.PI / 2, // Turn rate in radians per second (90°/s)
    waypointReachThreshold: 0.5, // Distance to consider waypoint reached (meters)
    loopPath: true, // Whether to loop path or stop at end
    minRange: btk.Conversions.yardsToMeters(150), // Minimum spawn range (150 yards)
    maxRange: btk.Conversions.yardsToMeters(1200), // Maximum spawn range (1200 yards)
    bodyEnergy: 750, // J behind the shoulder that puts an average one down
    headEnergy: 90, // J that is enough in the head
    partEnergy: 700 // J that takes off a leg, or the head
  };

  // ===== ZOMBIE CONFIGURATION =====
  Config.ZOMBIE_CONFIG = {
    count: 6, // How many are on the range at a time
    walkingSpeed: 0.65, // m/s, the speed the clip in tools/make_zombie.py is made for
    runningSpeed: 2.3, // m/s, the same for the run
    turnSpeed: 0.9, // rad/s
    bodyEnergy: 330, // J into the body that puts an average one down. A .22 brings 100 to 150, a 6.5 over 1500
    headEnergy: 60, // J that is enough in the head
    headOffEnergy: 600, // J that takes the head off
    limbEnergy: 350, // J, added up, that takes an arm or leg off
    armLoss: 0.3, // How much of its life goes with an arm
    minRange: btk.Conversions.yardsToMeters(150), // Where they come up
    maxRange: btk.Conversions.yardsToMeters(800),
    endRange: btk.Conversions.yardsToMeters(50), // Closer than this they fade and start over
    spread: btk.Conversions.yardsToMeters(18), // To each side of the middle of the range
    riseSeconds: 3,
    lieSeconds: 5, // Before a dead one fades
    limbSeconds: 10 // Before a loose piece is gone
  };

  // ===== WIND GENERATOR CONFIGURATION =====
  Config.WIND_CONFIG = {
    boxPadding: btk.Conversions.yardsToMeters(50), // 50 yards
    boxHeight: btk.Conversions.yardsToMeters(100) // 100 yards
  };

  // ===== WIND FLAG CONFIGURATION =====
  Config.WIND_FLAG_CONFIG = {
    // Default flag dimensions (large flags)
    poleHeight: btk.Conversions.yardsToMeters(3.0), // 3 yards - pole height
    poleThickness: btk.Conversions.inchesToMeters(2.0), // 2 inch - pole thickness
    flagBaseWidth: btk.Conversions.inchesToMeters(18), // 18 inches
    flagTipWidth: btk.Conversions.inchesToMeters(6), // 6 inches
    flagLength: btk.Conversions.yardsToMeters(2.0), // 2 yards
    flagMinAngle: 1.0, // degrees
    flagMaxAngle: 90.0, // degrees
    // Concave response (low-end sensitive): frac = clamp(v/flatSpeed,0,1)^exp.
    // exp < 1 makes light winds move the flag most; horizontal at flatSpeed mph.
    flagAngleFlatSpeed: 20.0, // mph at which the flag reads horizontal
    flagAngleResponseExp: 0.7 // <1 = concave
  };

  // ===== WIND SOCK CONFIGURATION =====
  // Alternative downrange wind marker: a tapered open-ended tube that hangs from
  // the pole on two strings. More 3D structure than a flag (easier head/tail
  // read). Shares the flag pole and the same angle response.
  Config.WIND_SOCK_CONFIG = {
    poleHeight: btk.Conversions.yardsToMeters(3.0), // matches the flag pole
    poleThickness: btk.Conversions.inchesToMeters(2.0),
    sockLength: btk.Conversions.yardsToMeters(1.1),
    sockMouthRadius: btk.Conversions.yardsToMeters(0.19), // wide intake end
    sockTailRadius: btk.Conversions.yardsToMeters(0.085), // narrow trailing end
    stringLength: btk.Conversions.yardsToMeters(0.14), // pole-top swivel -> mouth
    radialSegments: 20,
    lengthSegments: 16,
    sockMinAngle: 2.0, // degrees from vertical (slight droop when calm)
    sockMaxAngle: 90.0, // degrees from vertical (horizontal in strong wind)
    sockAngleFlatSpeed: 20.0, // mph at which the sock reads horizontal
    sockAngleResponseExp: 0.7 // <1 = concave (low-end sensitive)
  };

  // ===== WIND FLAG PLACEMENTS =====
  // Individual flags placed at specific positions (all in meters)
  Config.WIND_FLAGS = [
    {
      x: btk.Conversions.yardsToMeters(-8.7),
      z: btk.Conversions.yardsToMeters(-150),
      config:
      {}
    },
    {
      x: btk.Conversions.yardsToMeters(10),
      z: btk.Conversions.yardsToMeters(-200),
      config:
      {}
    },
    // 300 yards
    {
      x: btk.Conversions.yardsToMeters(-5),
      z: btk.Conversions.yardsToMeters(-300),
      config:
      {}
    },
    {
      x: btk.Conversions.yardsToMeters(8),
      z: btk.Conversions.yardsToMeters(-600),
      config:
      {}
    },
    {
      x: btk.Conversions.yardsToMeters(22),
      z: btk.Conversions.yardsToMeters(-600),
      config:
      {}
    },
    {
      x: btk.Conversions.yardsToMeters(-10),
      z: btk.Conversions.yardsToMeters(-750),
      config:
      {}
    },
    // 900 yards
    {
      x: btk.Conversions.yardsToMeters(-17),
      z: btk.Conversions.yardsToMeters(-900),
      config:
      {}
    },
    {
      x: btk.Conversions.yardsToMeters(3),
      z: btk.Conversions.yardsToMeters(-900),
      config:
      {}
    },
    {
      x: btk.Conversions.yardsToMeters(15),
      z: btk.Conversions.yardsToMeters(-1200),
      config:
      {}
    },
    // 1500 yards
    {
      x: btk.Conversions.yardsToMeters(-15),
      z: btk.Conversions.yardsToMeters(-1500),
      config:
      {}
    },
    // 1760 yards (1 mile)
    {
      x: btk.Conversions.yardsToMeters(-7),
      z: btk.Conversions.yardsToMeters(-1760),
      config:
      {}
    }
  ];

  // ===== RANGE SIGN CONFIGURATION =====
  Config.RANGE_SIGN_CONFIG = {
    postHeight: btk.Conversions.yardsToMeters(1.0), // 1 yard
    postWidth: btk.Conversions.inchesToMeters(3.5), // A 4x4
    signWidth: btk.Conversions.inchesToMeters(24), // 24 inches
    signHeight: btk.Conversions.inchesToMeters(12), // 12 inches
    signThickness: btk.Conversions.inchesToMeters(0.75), // Plywood
    canvasWidth: 768, // Pixels painted per sign
    canvasHeight: 384
  };

  // ===== TARGET RACK CONFIGURATIONS =====
  // All positions in meters, all dimensions in meters
  Config.TARGET_RACKS_CONFIG = [

    // 50 yards - small, thin plates for a .22
    {
      x: btk.Conversions.yardsToMeters(-3.5),
      z: btk.Conversions.yardsToMeters(-50),
      berm: 'fresh',
      rackWidth: btk.Conversions.yardsToMeters(1.3),
      rackHeight: btk.Conversions.yardsToMeters(1),
      targets: [4, 3, 2, 1.5, 1].map(inches => (
      {
        width: btk.Conversions.inchesToMeters(inches),
        height: btk.Conversions.inchesToMeters(inches),
        thickness: btk.Conversions.inchesToMeters(0.25),
        isOval: true
      }))
    },

    {
      x: 0,
      z: btk.Conversions.yardsToMeters(-100), // -100 yards (zero distance)
      berm: 'fresh',
      useCustomY: true, // Use custom Y instead of ground height
      rackWidth: btk.Conversions.yardsToMeters(1.5), // 1.5 yards
      rackHeight: btk.Conversions.yardsToMeters(1), // 1 yard
      targets: [
      {
        width: btk.Conversions.inchesToMeters(6),
        height: btk.Conversions.inchesToMeters(6),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(5),
        height: btk.Conversions.inchesToMeters(5),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(4),
        height: btk.Conversions.inchesToMeters(4),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(3),
        height: btk.Conversions.inchesToMeters(3),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(2),
        height: btk.Conversions.inchesToMeters(2),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      }]
    },

    {
      x: -5,
      z: btk.Conversions.yardsToMeters(-200), // -200 yards
      berm: 'leaning',
      rackWidth: btk.Conversions.yardsToMeters(1.5), // 1.5 yards
      rackHeight: btk.Conversions.yardsToMeters(1), // 1 yard
      targets: [
      {
        width: btk.Conversions.inchesToMeters(6),
        height: btk.Conversions.inchesToMeters(6),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(5),
        height: btk.Conversions.inchesToMeters(5),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(4),
        height: btk.Conversions.inchesToMeters(4),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(3),
        height: btk.Conversions.inchesToMeters(3),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(2),
        height: btk.Conversions.inchesToMeters(2),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      }]
    },
    {
      x: btk.Conversions.yardsToMeters(7),
      z: btk.Conversions.yardsToMeters(-250),
      berm: 'bay',
      rackWidth: btk.Conversions.yardsToMeters(1.5),
      rackHeight: btk.Conversions.yardsToMeters(1),
      targets: [
      {
        width: btk.Conversions.inchesToMeters(6),
        height: btk.Conversions.inchesToMeters(6),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      },
      {
        width: btk.Conversions.inchesToMeters(5),
        height: btk.Conversions.inchesToMeters(5),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      },
      {
        width: btk.Conversions.inchesToMeters(4),
        height: btk.Conversions.inchesToMeters(4),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      },
      {
        width: btk.Conversions.inchesToMeters(3),
        height: btk.Conversions.inchesToMeters(3),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      }]
    },
    {
      x: btk.Conversions.yardsToMeters(-2),
      z: btk.Conversions.yardsToMeters(-300),
      berm: 'long',
      rackWidth: btk.Conversions.yardsToMeters(1.5),
      rackHeight: btk.Conversions.yardsToMeters(1),
      targets: [
      {
        width: btk.Conversions.inchesToMeters(6),
        height: btk.Conversions.inchesToMeters(6),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(4),
        height: btk.Conversions.inchesToMeters(4),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(3),
        height: btk.Conversions.inchesToMeters(3),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(2),
        height: btk.Conversions.inchesToMeters(2),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      }]
    },
    {
      x: btk.Conversions.yardsToMeters(15),
      z: btk.Conversions.yardsToMeters(-400),
      berm: 'dumped',
      rackWidth: btk.Conversions.yardsToMeters(2),
      rackHeight: btk.Conversions.yardsToMeters(1),
      targets: [
      {
        width: btk.Conversions.inchesToMeters(8),
        height: btk.Conversions.inchesToMeters(8),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      },
      {
        width: btk.Conversions.inchesToMeters(6),
        height: btk.Conversions.inchesToMeters(6),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      },
      {
        width: btk.Conversions.inchesToMeters(4),
        height: btk.Conversions.inchesToMeters(4),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      },
      {
        width: btk.Conversions.inchesToMeters(3),
        height: btk.Conversions.inchesToMeters(3),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      }]
    },
    {
      x: btk.Conversions.yardsToMeters(5), // 5 yards
      z: btk.Conversions.yardsToMeters(-500), // -500 yards
      berm: 'twin',
      rackWidth: btk.Conversions.yardsToMeters(3),
      rackHeight: btk.Conversions.yardsToMeters(1),
      targets: [
      {
        width: btk.Conversions.inchesToMeters(12),
        height: btk.Conversions.inchesToMeters(12),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(10),
        height: btk.Conversions.inchesToMeters(10),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(8),
        height: btk.Conversions.inchesToMeters(8),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(6),
        height: btk.Conversions.inchesToMeters(6),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(4),
        height: btk.Conversions.inchesToMeters(4),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(2),
        height: btk.Conversions.inchesToMeters(2),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      }]
    },
    {
      x: btk.Conversions.yardsToMeters(-5), // -5 yards
      z: btk.Conversions.yardsToMeters(-1000), // -1000 yards
      berm: 'tall',
      rackWidth: btk.Conversions.yardsToMeters(3),
      rackHeight: btk.Conversions.yardsToMeters(1.0),
      targets: [
      {
        width: btk.Conversions.inchesToMeters(20),
        height: btk.Conversions.inchesToMeters(20),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      },
      {
        width: btk.Conversions.inchesToMeters(15),
        height: btk.Conversions.inchesToMeters(15),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      },
      {
        width: btk.Conversions.inchesToMeters(10),
        height: btk.Conversions.inchesToMeters(10),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      }]
    },
    {
      x: btk.Conversions.yardsToMeters(10), // 10 yards
      z: btk.Conversions.yardsToMeters(-1000), // -1000 yards
      rackWidth: btk.Conversions.yardsToMeters(3),
      rackHeight: btk.Conversions.yardsToMeters(3),
      hasBerm: false, // Large single square target - no berm
      targets: [
      {
        width: btk.Conversions.inchesToMeters(12 * 6),
        height: btk.Conversions.inchesToMeters(12 * 6),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      }]
    },
    // 600 yards - 2 MOA (~12"), 1.5 MOA (~9"), 1 MOA (~6"), 0.5 MOA (~3")
    {
      x: btk.Conversions.yardsToMeters(-20),
      z: btk.Conversions.yardsToMeters(-600),
      berm: 'corner',
      rackWidth: btk.Conversions.yardsToMeters(2.5),
      rackHeight: btk.Conversions.yardsToMeters(1),
      targets: [
      {
        width: btk.Conversions.inchesToMeters(12),
        height: btk.Conversions.inchesToMeters(12),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(9),
        height: btk.Conversions.inchesToMeters(9),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(6),
        height: btk.Conversions.inchesToMeters(6),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(3),
        height: btk.Conversions.inchesToMeters(3),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      }]
    },
    // 700 yards - 2 MOA (~15"), 1.5 MOA (~11"), 1 MOA (~7"), 0.5 MOA (~4")
    {
      x: btk.Conversions.yardsToMeters(20),
      z: btk.Conversions.yardsToMeters(-700),
      berm: 'long',
      rackWidth: btk.Conversions.yardsToMeters(2.5),
      rackHeight: btk.Conversions.yardsToMeters(1),
      targets: [
      {
        width: btk.Conversions.inchesToMeters(15),
        height: btk.Conversions.inchesToMeters(15),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      },
      {
        width: btk.Conversions.inchesToMeters(11),
        height: btk.Conversions.inchesToMeters(11),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      },
      {
        width: btk.Conversions.inchesToMeters(7),
        height: btk.Conversions.inchesToMeters(7),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      },
      {
        width: btk.Conversions.inchesToMeters(4),
        height: btk.Conversions.inchesToMeters(4),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      }]
    },
    // 750 yards - 2 MOA (~15"), 1.5 MOA (~12"), 1 MOA (~8"), 0.5 MOA (~4")
    {
      x: btk.Conversions.yardsToMeters(-17),
      z: btk.Conversions.yardsToMeters(-750),
      berm: 'bay',
      rackWidth: btk.Conversions.yardsToMeters(2.5),
      rackHeight: btk.Conversions.yardsToMeters(1),
      targets: [
      {
        width: btk.Conversions.inchesToMeters(15),
        height: btk.Conversions.inchesToMeters(15),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(12),
        height: btk.Conversions.inchesToMeters(12),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(8),
        height: btk.Conversions.inchesToMeters(8),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(4),
        height: btk.Conversions.inchesToMeters(4),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      }]
    },
    // 800 yards - 2 MOA (~17"), 1.5 MOA (~13"), 1 MOA (~8"), 0.5 MOA (~4")
    {
      x: btk.Conversions.yardsToMeters(15),
      z: btk.Conversions.yardsToMeters(-800),
      berm: 'twin',
      rackWidth: btk.Conversions.yardsToMeters(2.5),
      rackHeight: btk.Conversions.yardsToMeters(1),
      targets: [
      {
        width: btk.Conversions.inchesToMeters(17),
        height: btk.Conversions.inchesToMeters(17),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      },
      {
        width: btk.Conversions.inchesToMeters(13),
        height: btk.Conversions.inchesToMeters(13),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      },
      {
        width: btk.Conversions.inchesToMeters(8),
        height: btk.Conversions.inchesToMeters(8),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      },
      {
        width: btk.Conversions.inchesToMeters(4),
        height: btk.Conversions.inchesToMeters(4),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      }]
    },
    // 900 yards - 2 MOA (~19"), 1.5 MOA (~14"), 1 MOA (~9"), 0.5 MOA (~5")
    {
      x: btk.Conversions.yardsToMeters(-25),
      z: btk.Conversions.yardsToMeters(-900),
      berm: 'leaning',
      rackWidth: btk.Conversions.yardsToMeters(3),
      rackHeight: btk.Conversions.yardsToMeters(1),
      targets: [
      {
        width: btk.Conversions.inchesToMeters(19),
        height: btk.Conversions.inchesToMeters(19),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(14),
        height: btk.Conversions.inchesToMeters(14),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(9),
        height: btk.Conversions.inchesToMeters(9),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      },
      {
        width: btk.Conversions.inchesToMeters(5),
        height: btk.Conversions.inchesToMeters(5),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      }]
    },
    // 1200 yards - 2 MOA (~25"), 1.5 MOA (~19"), 1 MOA (~12"), 0.5 MOA (~6")
    {
      x: btk.Conversions.yardsToMeters(0),
      z: btk.Conversions.yardsToMeters(-1200),
      berm: 'corner',
      rackWidth: btk.Conversions.yardsToMeters(3.5),
      rackHeight: btk.Conversions.yardsToMeters(1.5),
      targets: [
      {
        width: btk.Conversions.inchesToMeters(25),
        height: btk.Conversions.inchesToMeters(25),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      },
      {
        width: btk.Conversions.inchesToMeters(19),
        height: btk.Conversions.inchesToMeters(19),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      },
      {
        width: btk.Conversions.inchesToMeters(12),
        height: btk.Conversions.inchesToMeters(12),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      },
      {
        width: btk.Conversions.inchesToMeters(6),
        height: btk.Conversions.inchesToMeters(6),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      }]
    },
    {
      x: btk.Conversions.yardsToMeters(-10), // -10 yards
      z: btk.Conversions.yardsToMeters(-1760), // -1760 yards
      berm: 'tall',
      rackWidth: btk.Conversions.yardsToMeters(3),
      rackHeight: btk.Conversions.yardsToMeters(2),
      targets: [
      {
        width: btk.Conversions.inchesToMeters(40),
        height: btk.Conversions.inchesToMeters(40),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      },
      {
        width: btk.Conversions.inchesToMeters(20),
        height: btk.Conversions.inchesToMeters(20),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: true
      }]
    },
    {
      x: btk.Conversions.yardsToMeters(30), // 30 yards
      z: btk.Conversions.yardsToMeters(-1760), // -1760 yards
      rackWidth: btk.Conversions.yardsToMeters(3),
      rackHeight: btk.Conversions.yardsToMeters(3),
      hasBerm: false, // Large single square target - no berm
      targets: [
      {
        width: btk.Conversions.inchesToMeters(12 * 6),
        height: btk.Conversions.inchesToMeters(12 * 6),
        thickness: btk.Conversions.inchesToMeters(0.5),
        isOval: false
      }]
    },

    // Reactive targets (see ReactiveTargets.js). reactive lengths are in meters
    {
      x: btk.Conversions.yardsToMeters(11.5),
      z: btk.Conversions.yardsToMeters(-150),
      berm: 'bay',
      rackWidth: 1.3, // meters
      rackHeight: 2.0,
      targets: [],
      reactive:
      {
        kind: 'star',
        plate: btk.Conversions.inchesToMeters(8),
        thickness: btk.Conversions.inchesToMeters(0.375),
        reach: 0.52,
        hubHeight: 1.25
      }
    },
    {
      x: btk.Conversions.yardsToMeters(-14),
      z: btk.Conversions.yardsToMeters(-150),
      berm: 'leaning',
      rackWidth: 0.75, // meters
      rackHeight: 1.75,
      targets: [],
      reactive:
      {
        kind: 'tree',
        plate: btk.Conversions.inchesToMeters(6),
        thickness: btk.Conversions.inchesToMeters(0.5),
        reach: 0.25,
        firstHeight: 0.55,
        spacing: 0.20
      }
    },
    {
      x: btk.Conversions.yardsToMeters(-13),
      z: btk.Conversions.yardsToMeters(-300),
      berm: 'corner',
      rackWidth: 1.9, // meters
      rackHeight: 0.95,
      targets: [],
      reactive:
      {
        kind: 'plates',
        plate: btk.Conversions.inchesToMeters(8),
        thickness: btk.Conversions.inchesToMeters(0.5),
        railHeight: 0.62
      }
    },
    {
      x: btk.Conversions.yardsToMeters(-26),
      z: btk.Conversions.yardsToMeters(-400),
      berm: 'tall',
      rackWidth: 0.6, // meters
      rackHeight: 1.7,
      targets: [],
      reactive:
      {
        kind: 'spinner',
        plate: btk.Conversions.inchesToMeters(10),
        smallPlate: btk.Conversions.inchesToMeters(6),
        thickness: btk.Conversions.inchesToMeters(0.5),
        reach: 0.38,
        hubHeight: 1.15
      }
    },
    {
      x: btk.Conversions.yardsToMeters(16),
      z: btk.Conversions.yardsToMeters(-300),
      berm: 'dumped',
      rackWidth: 1.9, // meters
      rackHeight: 2.6,
      targets: [],
      reactive:
      {
        kind: 'star',
        plate: btk.Conversions.inchesToMeters(12),
        thickness: btk.Conversions.inchesToMeters(0.375),
        reach: 0.75,
        hubHeight: 1.65
      }
    }
  ];
}