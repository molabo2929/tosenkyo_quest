import type { BattleConfig, FanConfig, FanId, YakuDefinition, YakuId } from './types';

// プレイヤー基本値
export const PLAYER_CONFIG = {
  maxHp: 60,
  damageMultiplier: 1.0,
} as const;

// 必殺技（奥義）ゲージ・演出定数
export const ULTIMATE_CONFIG = {
  maxGauge: 100,
  chargePerThrow: 22,
  chargePerScorePoint: 1.25,
  chargeOnEnemyHit: 14,
  cutInDurationMs: 950,
  finisherSparkCount: 64,
  finisherShake: 0.95,
} as const;

// 各種待機時間・タイムアウト（ミリ秒）
export const DURATIONS_MS = {
  settleHoldMs: 420,
  maxSimDurationMs: 6500,
  playerResultHoldMs: 1450,
  enemyWindupMs: 460,
  enemyThrowMs: 1250,
  enemyResultHoldMs: 1100,
  battleClearHoldMs: 1650,
} as const;

// 演出強度・しきい値・表示時間（スマホ向け爽快演出定数）
export const FX_CONFIG = {
  shakeIntensity: {
    collision: 0.08,
    low: 0.16,
    mid: 0.34,
    high: 0.56,
    super: 0.82,
    enemyHit: 0.44,
    ko: 0.88,
  },
  shakeDecayPerSec: 4.8,
  collisionMinSpeed: 4.5,
  collisionSparkCount: 12,
  hitSparkCount: 28,
  koSparkCount: 48,
  skillSparkCount: 22,
  poolParticleCount: 72,
  beamDurationMs: 260,
  yakuTierThresholds: {
    mid: 14,
    high: 25,
    super: 35,
  },
  yakuBannerMs: 1300,
  skillCutInMs: 680,
  floatingDmgMs: 950,
  hpTrailDelayMs: 240,
} as const;

// 3D座敷・物理シミュレーション定数（座標系: 1 unit = 10cm, +Y 上, -Z 奥/枕方向, +X 右）
export const PHYSICS_CONFIG = {
  width: 540,
  height: 720,

  gravity: 28,
  baseFrameRate: 60,
  fixedSubsteps: 4,
  solverIterations: 14,
  solverTolerance: 0.0005,

  // 床・見えざる座敷壁
  floorFriction: 0.82,
  floorRestitution: 0.14,
  wallHalfWidth: 7.2,
  wallBackZ: -5.4,
  wallFrontZ: 10.6,
  wallFriction: 0.45,
  wallRestitution: 0.2,

  // 投擲原点・狙い範囲
  throwOrigin: { x: 0, y: 2.15, z: 8.2 },
  minYawDeg: -22,
  maxYawDeg: 22,
  defaultYawDeg: 0,
  minPitchDeg: 6,
  maxPitchDeg: 46,
  defaultPitchDeg: 19,
  loftPresets: {
    low: 13,
    mid: 19,
    high: 27,
  },
  minPower: 20,
  maxPower: 100,
  defaultPower: 64,
  minLaunchSpeed: 10.5,
  maxLaunchSpeed: 23.5,

  // 空気抵抗・2軸風（+X右風, +Z向かい風）
  windAccelPerUnit: 3.4,
  windVelPerUnit: 2.2,
  groundedWindFactor: 0.08,
  choWindFactor: 0.08,
  maxAeroAccel: 90,
  choWindActiveDist: 0.2,
  ogiGroundedEps: 0.08,

  // 静止判定
  settleLinearSpeed: 0.16,
  settleAngularSpeed: 0.38,

  // 枕（静的剛体、底面が y=0、中央 (0, 0, 0)）
  makura: {
    width: 1.05,
    height: 1.8,
    depth: 1.05,
    friction: 0.85,
    restitution: 0.12,
  },

  // 蝶（底面加重の複合3D剛体、重心 body.position を底部近くに配置）
  cho: {
    baseRadiusTop: 0.24,
    baseRadiusBottom: 0.28,
    baseHeight: 0.24,
    baseOffsetY: 0,
    finWidth: 0.44,
    finHeight: 0.48,
    finDepth: 0.1,
    finOffsetY: 0.36,
    mass: 0.55,
    friction: 0.7,
    restitution: 0.16,
    airDrag: 0.03,
    angularDamping: 0.48,
  },

  // 扇（3ボックス複合の開いた扇形フラット剛体、総長約2.05 / 最大幅2.35）
  ogi: {
    frontBox: { w: 2.35, h: 0.14, d: 1.05, offsetZ: -0.45 },
    midBox: { w: 1.45, h: 0.14, d: 0.65, offsetZ: 0.25 },
    handleBox: { w: 0.55, h: 0.14, d: 0.5, offsetZ: 0.75 },
    visualSpanRad: Math.PI * 0.56,
    visualOuterRadius: 1.72,
    visualInnerRadius: 0.48,
    visualPivotZ: 0.92,
    ribCount: 9,
  },

  // 敵キャラの3Dステージ配置（枕の奥・金屏風の前）
  enemyStage: {
    repPos: { x: 0, y: 0, z: -4.2 },
    mobOffsets: [
      { x: -2.05, z: -3.75 },
      { x: 2.05, z: -3.75 },
    ],
  },

  // 敵代表の投擲演出パラメータ（代表の手元から物理で手前へ投げる、点数抽選とは独立）
  enemyThrow: {
    origin: { x: 0.35, y: 2.55, z: -3.55 },
    pitchDeg: 20,
    minSpeed: 9.2,
    maxSpeed: 14.2,
    yawJitterDeg: 3.5,
    spinY: -1.8,
    fanColor: '#991b1b',
    fanAccentColor: '#fca5a5',
  },

  // カメラ設定（スマホ縦画面ポートレート基準：奥の敵全員・枕・蝶・自扇が1画面に収まる）
  camera: {
    fov: 46,
    near: 0.2,
    far: 80,
    aimPos: { x: 0, y: 5.15, z: 14.1 },
    aimLookAt: { x: 0, y: 1.75, z: -0.95 },
    settlePos: { x: 0, y: 4.55, z: 8.6 },
    settleLookAt: { x: 0, y: 1.45, z: -0.9 },
    enemyPos: { x: 0, y: 4.95, z: 12.1 },
    enemyLookAt: { x: 0, y: 1.85, z: -1.45 },
    anglePos: { x: 6.4, y: 4.9, z: 8.2 },
    angleLookAt: { x: 0, y: 1.45, z: -0.5 },
    lerpAim: 0.12,
    lerpSettle: 0.08,
  },

  // 3D座敷ビジュアル演出定数
  visual: {
    roomFloorWidth: 26,
    roomFloorDepth: 28,
    screenZ: -6.2,
    screenWidth: 16.5,
    screenHeight: 7.2,
    sideWallX: 8.6,
    sideWallDepth: 22,
    sideWallHeight: 7.8,
    guideDotCount: 16,
    guideStepSec: 0.044,
    trailPointCount: 22,
    windLineCount: 26,
    dragYawPerPx: 0.14,
    dragPowerPerPx: 0.34,
    pullMaxPx: 170,
    pullMinCancelPx: 18,
    pullYawScaleDegPerPx: 0.16,
    minDragCancelPx: 10,
    wheelPitchStepDeg: 1,
    logMaxEntries: 12,
  },
} as const;

// 仮の扇4種（物理性能＋和柄＋スキル）
export const FAN_IDS: FanId[] = ['standard', 'heavy', 'light', 'grip'];

export const FANS: Record<FanId, FanConfig> = {
  standard: {
    id: 'standard',
    name: '水波の扇',
    shortLabel: '水波',
    shortTrait: '均衡',
    traitSummary: 'バランス型 / 風耐性35%',
    color: '#10b981',
    accentColor: '#38bdf8',
    patternStyle: 'seigaiha',
    mass: 1.0,
    powerScale: 1.0,
    windResistance: 0.35,
    dragParallel: 0.045,
    dragNormal: 0.34,
    liftStability: 0.16,
    angularDamping: 0.36,
    friction: 0.48,
    restitution: 0.18,
    initialSpinY: 2.2,
    initialPitchBiasDeg: -2,
    skill: {
      name: '凪',
      desc: 'この1投の風を0にし、命中時ダメージ+5',
      type: 'calm_wind_bonus',
      cooldownTurns: 2,
      initialCooldown: 1,
      value: 5,
    },
    ultimate: {
      name: '水の型・蒼龍大波',
      subtitle: '全集中・水之型',
      desc: '無風化＋この1投2.0倍＋追撃12',
      element: 'water',
      primaryColor: '#0284c7',
      accentColor: '#7dd3fc',
      damageMultiplier: 2.0,
      instantDamage: 0,
      followupDamage: 12,
      healAmount: 0,
      defenseReduction: 0,
      forceCalmWind: true,
    },
  },
  heavy: {
    id: 'heavy',
    name: '岩鉄の重扇',
    shortLabel: '岩鉄',
    shortTrait: '風耐性82%',
    traitSummary: '重質量・飛距離0.92 / 高風耐性82%',
    color: '#14532d',
    accentColor: '#facc15',
    patternStyle: 'gold_leaf',
    mass: 2.2,
    powerScale: 0.92,
    windResistance: 0.82,
    dragParallel: 0.025,
    dragNormal: 0.18,
    liftStability: 0.1,
    angularDamping: 0.42,
    friction: 0.55,
    restitution: 0.14,
    initialSpinY: 1.2,
    initialPitchBiasDeg: -1,
    skill: {
      name: '金剛の構え',
      desc: '次の敵代表ダメージを50%軽減',
      type: 'defense',
      cooldownTurns: 3,
      initialCooldown: 2,
      value: 0.5,
    },
    ultimate: {
      name: '岩の型・不動金剛陣',
      subtitle: '全集中・岩之型',
      desc: '無風＋次被弾90%軽減＋先制14＋1.8倍',
      element: 'stone',
      primaryColor: '#15803d',
      accentColor: '#facc15',
      damageMultiplier: 1.8,
      instantDamage: 14,
      followupDamage: 0,
      healAmount: 0,
      defenseReduction: 0.9,
      forceCalmWind: true,
    },
  },
  light: {
    id: 'light',
    name: '雷閃の軽扇',
    shortLabel: '雷閃',
    shortTrait: '飛距離大',
    traitSummary: '軽量・飛距離1.18 / 風耐性8%（流されやすい）',
    color: '#eab308',
    accentColor: '#fef08a',
    patternStyle: 'wakakusa',
    mass: 0.65,
    powerScale: 1.18,
    windResistance: 0.08,
    dragParallel: 0.06,
    dragNormal: 0.56,
    liftStability: 0.25,
    angularDamping: 0.28,
    friction: 0.34,
    restitution: 0.24,
    initialSpinY: 3.4,
    initialPitchBiasDeg: -3,
    skill: {
      name: '呼吸回復',
      desc: '味方HPを15回復',
      type: 'heal',
      cooldownTurns: 3,
      initialCooldown: 2,
      value: 15,
    },
    ultimate: {
      name: '雷の型・雷光一閃',
      subtitle: '全集中・雷之型',
      desc: 'HP+25回復＋先制15＋この1投1.8倍',
      element: 'thunder',
      primaryColor: '#eab308',
      accentColor: '#fef08a',
      damageMultiplier: 1.8,
      instantDamage: 15,
      followupDamage: 0,
      healAmount: 25,
      defenseReduction: 0,
      forceCalmWind: false,
    },
  },
  grip: {
    id: 'grip',
    name: '烈火の扇',
    shortLabel: '烈火',
    shortTrait: '滑らない',
    traitSummary: '高摩擦・低反発（滑りにくい） / 風耐性42%',
    color: '#dc2626',
    accentColor: '#fde047',
    patternStyle: 'urushi',
    mass: 1.15,
    powerScale: 0.98,
    windResistance: 0.42,
    dragParallel: 0.045,
    dragNormal: 0.32,
    liftStability: 0.15,
    angularDamping: 0.48,
    friction: 1.15,
    restitution: 0.06,
    initialSpinY: 1.6,
    initialPitchBiasDeg: -2,
    skill: {
      name: '炎気解放',
      desc: 'この1投のダメージを1.6倍にする',
      type: 'damage_buff',
      cooldownTurns: 3,
      initialCooldown: 2,
      value: 1.6,
    },
    ultimate: {
      name: '炎の型・紅蓮炎獄',
      subtitle: '全集中・炎之型',
      desc: 'この1投2.5倍＋追撃12',
      element: 'flame',
      primaryColor: '#dc2626',
      accentColor: '#fde047',
      damageMultiplier: 2.5,
      instantDamage: 0,
      followupDamage: 12,
      healAmount: 0,
      defenseReduction: 0,
      forceCalmWind: false,
    },
  },
};

// デフォルト3本編成（重複許可）
export const DEFAULT_DECK: [FanId, FanId, FanId] = ['standard', 'heavy', 'grip'];

// バトル構成（計2バトル：横風 windX ＋ 向かい風/追い風 windZ）
export const BATTLES: BattleConfig[] = [
  {
    id: 1,
    name: 'コラボ第1戦・藤の夜森',
    windXBase: -0.3,
    windXVariance: 0.9,
    windZBase: 0.2,
    windZVariance: 0.6,
    representative: {
      name: '傀儡の鬼',
      visualKind: 'noble',
      maxHp: 45,
      baseScore: 8,
      scoreVariance: 3,
    },
    mobs: [
      {
        id: 'wind_oni',
        name: '疾風の鬼童',
        shortEffect: '風+',
        visualKind: 'wind_boy',
        roleDesc: '横風と向かい風を強化（横-1.6 / 縦+0.5）',
        windXBonus: -1.6,
        windZBonus: 0.5,
        scoreBonus: 0,
      },
    ],
  },
  {
    id: 2,
    name: 'コラボ決戦・月蝕の楼閣（BOSS）',
    windXBase: 0.4,
    windXVariance: 1.1,
    windZBase: 0.4,
    windZVariance: 0.8,
    representative: {
      name: '上弦・月蝕の鬼',
      visualKind: 'boss',
      maxHp: 75,
      baseScore: 12,
      scoreVariance: 5,
    },
    mobs: [
      {
        id: 'gale_oni',
        name: '烈風の鬼女',
        shortEffect: '強風',
        visualKind: 'tengu',
        roleDesc: '強横風と向かい風（横+3.4 / 縦+1.2）',
        windXBonus: 3.4,
        windZBonus: 1.2,
        scoreBonus: 0,
      },
      {
        id: 'drum_oni',
        name: '血鼓の鬼',
        shortEffect: '敵+4',
        visualKind: 'drummer',
        roleDesc: '代表の投擲点数 +4',
        windXBonus: 0,
        windZBonus: 0,
        scoreBonus: 4,
      },
    ],
  },
];

// 銘（役）判定の3D閾値（単位: dm / 度）
export const YAKU_THRESHOLDS = {
  contactEps: 0.08,
  onTopTol: 0.14,
  edgeTol: 0.32,
  offFloorClearance: 0.08,
  yumeOffFloorClearance: 0.14,
  choUprightMaxDeg: 22,
  yumeChoUprightMaxDeg: 14,
  choTippedMinDeg: 30,
  ogiLeanMinDeg: 18,
  yumeOgiMinSlopeDeg: 8,
  yumeOgiMaxSlopeDeg: 72,
  closeDist: 1.2,
} as const;

// 銘（役）の点数表
export const YAKU_TABLE: Record<YakuId, YakuDefinition> = {
  yume_no_ukihashi: {
    name: '夢浮橋',
    score: 100,
    desc: '蝶が畳で厳密に直立し、扇が畳から浮いて枕と蝶の両方に斜め接触',
  },
  yomogiu: {
    name: '蓬生',
    score: 50,
    desc: '蝶が畳で直立し、扇が枕の上に乗る',
  },
  hanachirusato: {
    name: '花散里',
    score: 35,
    desc: '蝶が落下して倒れ、扇が枕の上に乗る',
  },
  hashihime: {
    name: '橋姫',
    score: 28,
    desc: '蝶が落下し、扇が枕と蝶の両方に接触',
  },
  nowaki: {
    name: '野分',
    score: 25,
    desc: '蝶が畳で直立し、扇が枕に立てかかる',
  },
  momiji_no_ga: {
    name: '紅葉賀',
    score: 22,
    desc: '蝶が落下し、畳で直立',
  },
  suma: {
    name: '須磨',
    score: 18,
    desc: '蝶が落下して倒れ、扇が枕に立てかかる',
  },
  matsukaze: {
    name: '松風',
    score: 16,
    desc: '蝶が落下して倒れ、扇が蝶に接触',
  },
  hana_no_en: {
    name: '花宴',
    score: 14,
    desc: '蝶が枕上に残り、扇も枕上に乗る',
  },
  kiritsubo: {
    name: '桐壺',
    score: 12,
    desc: '蝶が枕上で傾く、または落下後に扇と蝶が近接',
  },
  hahakigi: {
    name: '帚木',
    score: 8,
    desc: '蝶が落下して倒れる',
  },
  yugao: {
    name: '夕顔',
    score: 4,
    desc: '蝶が枕上に残り、扇が枕に接触・立てかかる',
  },
  mumei: {
    name: '無銘',
    score: 0,
    desc: 'いずれの銘にも該当せず',
  },
};
