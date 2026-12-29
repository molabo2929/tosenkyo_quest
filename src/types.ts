export type FanId = 'standard' | 'heavy' | 'light' | 'grip';

export type FanPatternStyle = 'seigaiha' | 'gold_leaf' | 'wakakusa' | 'urushi';

export type SkillType = 'calm_wind_bonus' | 'defense' | 'heal' | 'damage_buff';

export type UltimateElement = 'water' | 'stone' | 'thunder' | 'flame';

export type YakuTier = 'miss' | 'low' | 'mid' | 'high' | 'super';

export type LoftPreset = 'low' | 'mid' | 'high';

export type MobVisualKind = 'wind_boy' | 'tengu' | 'drummer';

export type RepVisualKind = 'noble' | 'boss';

export interface FanSkillConfig {
  name: string;
  desc: string;
  type: SkillType;
  cooldownTurns: number;
  initialCooldown: number;
  value: number;
}

export interface FanUltimateConfig {
  name: string;
  subtitle: string;
  desc: string;
  element: UltimateElement;
  primaryColor: string;
  accentColor: string;
  damageMultiplier: number;
  instantDamage: number;
  followupDamage: number;
  healAmount: number;
  defenseReduction: number;
  forceCalmWind: boolean;
}

export interface FanConfig {
  id: FanId;
  name: string;
  shortLabel: string;
  shortTrait: string;
  traitSummary: string;
  color: string;
  accentColor: string;
  patternStyle: FanPatternStyle;
  mass: number;
  powerScale: number;
  windResistance: number;
  dragParallel: number;
  dragNormal: number;
  liftStability: number;
  angularDamping: number;
  friction: number;
  restitution: number;
  initialSpinY: number;
  initialPitchBiasDeg: number;
  skill: FanSkillConfig;
  ultimate: FanUltimateConfig;
}

export interface WindVec {
  x: number; // +X: 右向き風, -X: 左向き風
  z: number; // +Z: 向かい風（手前向き）, -Z: 追い風（奥向き）
}

export interface MobConfig {
  id: string;
  name: string;
  shortEffect: string;
  visualKind: MobVisualKind;
  roleDesc: string;
  windXBonus: number;
  windZBonus: number;
  scoreBonus: number;
}

export interface RepresentativeConfig {
  name: string;
  visualKind: RepVisualKind;
  maxHp: number;
  baseScore: number;
  scoreVariance: number;
}

export interface BattleConfig {
  id: number;
  name: string;
  windXBase: number;
  windXVariance: number;
  windZBase: number;
  windZVariance: number;
  representative: RepresentativeConfig;
  mobs: MobConfig[];
}

export type YakuId =
  | 'yume_no_ukihashi'
  | 'yomogiu'
  | 'hanachirusato'
  | 'hashihime'
  | 'nowaki'
  | 'momiji_no_ga'
  | 'suma'
  | 'matsukaze'
  | 'hana_no_en'
  | 'kiritsubo'
  | 'hahakigi'
  | 'yugao'
  | 'mumei';

export interface YakuDefinition {
  name: string;
  score: number;
  desc: string;
}

export interface PhysicsMetrics {
  choTiltDeg: number;
  choTouchingFloor: boolean;
  choOnMakuraTop: boolean;
  choFellOff: boolean;
  choUpright: boolean;
  choYumeUpright: boolean;
  choDistFromMakura: number;
  ogiSlopeDeg: number;
  ogiMinY: number;
  ogiTouchingFloor: boolean;
  ogiOffFloor: boolean;
  ogiYumeOffFloor: boolean;
  ogiTouchingMakura: boolean;
  ogiTouchingCho: boolean;
  ogiOnMakuraTop: boolean;
  ogiLeaningOnMakura: boolean;
  ogiDistToCho: number;
  ogiDistToMakura: number;
  timedOut: boolean;
}

export interface YakuEvaluation {
  yakuId: YakuId;
  yakuName: string;
  baseScore: number;
  metrics: PhysicsMetrics;
  basisText: string;
}

export interface DeckSlotState {
  slotIndex: number;
  fanId: FanId;
  remainingCooldown: number;
}

export interface AimState {
  yawDeg: number; // 左右狙い（負: 左, 正: 右）
  pitchDeg: number; // 仰角
  power: number; // 強さ
}

export type CameraMode = 'front' | 'angle';

export interface PlayerTurnResult {
  turnNumber: number;
  battleId: number;
  fanId: FanId;
  yaku: YakuEvaluation;
  rawScore: number;
  flatBonus: number;
  damageMultiplier: number;
  finalDamage: number;
  skillNote: string;
}

export interface EnemyTurnResult {
  turnNumber: number;
  battleId: number;
  repName: string;
  baseScore: number;
  varianceRoll: number;
  mobBonus: number;
  rawDamage: number;
  defendedDamage: number;
  reductionRate: number;
}

export type ScreenMode = 'LOADOUT' | 'BATTLE';

export type BattlePhase =
  | 'PLAYER_AIM'
  | 'PLAYER_SIMULATING'
  | 'PLAYER_RESULT'
  | 'ENEMY_WINDUP'
  | 'ENEMY_THROWING'
  | 'ENEMY_RESULT'
  | 'BATTLE_CLEAR'
  | 'VICTORY'
  | 'DEFEAT';

export interface ActiveBuffs {
  defenseReduction: number;
  throwDamageMultiplier: number;
  calmWindActive: boolean;
  flatHitBonus: number;
  ultimateActive: boolean;
  ultimateName: string;
  ultimateElement: UltimateElement | null;
  ultimateFollowupDamage: number;
}

export interface BattleFxEvent {
  id: number;
  kind: 'yaku_hit' | 'yaku_miss' | 'enemy_hit' | 'skill' | 'ultimate' | 'ko';
  title: string;
  subText: string;
  basisText?: string;
  amount?: number;
  tier?: YakuTier;
  element?: UltimateElement;
  accentColor?: string;
  isGuarded?: boolean;
}

export interface GameState {
  screen: ScreenMode;
  phase: BattlePhase;
  battleIndex: number;
  turnNumber: number;
  playerHp: number;
  playerMaxHp: number;
  enemyHp: number;
  enemyMaxHp: number;
  ultimateGauge: number;
  ultimateMaxGauge: number;
  deck: [DeckSlotState, DeckSlotState, DeckSlotState];
  currentDeckIndex: number;
  skillUsedThisTurn: boolean;
  usedSlotIndexThisTurn: number | null;
  buffs: ActiveBuffs;
  baseWind: WindVec;
  mobWindBonus: WindVec;
  effectiveWind: WindVec;
  aim: AimState;
  lastAim: AimState | null;
  loftPreset: LoftPreset;
  cameraMode: CameraMode;
  simSpeed: 1 | 2;
  enemyWindupProgress: number;
  fxEvent: BattleFxEvent | null;
  lastPlayerResult: PlayerTurnResult | null;
  lastEnemyResult: EnemyTurnResult | null;
  statusBanner: string;
  logs: string[];
}
