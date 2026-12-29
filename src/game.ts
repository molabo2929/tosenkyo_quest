import {
  BATTLES,
  DEFAULT_DECK,
  DURATIONS_MS,
  FANS,
  FX_CONFIG,
  PHYSICS_CONFIG,
  PLAYER_CONFIG,
  ULTIMATE_CONFIG,
} from './config';
import { TosenkyoPhysics } from './physics';
import type {
  ActiveBuffs,
  BattleConfig,
  BattleFxEvent,
  DeckSlotState,
  EnemyTurnResult,
  FanId,
  GameState,
  LoftPreset,
  PlayerTurnResult,
  WindVec,
  YakuEvaluation,
  YakuTier,
} from './types';

type StateListener = (state: GameState) => void;

const DECK_SIZE = 3;
const ROUND_WIND_DECIMALS = 10;
const HALF_PERCENT = 100;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function round1(v: number): number {
  return Math.round(v * ROUND_WIND_DECIMALS) / ROUND_WIND_DECIMALS;
}

function createInitialDeck(fanIds: [FanId, FanId, FanId]): [DeckSlotState, DeckSlotState, DeckSlotState] {
  return [
    { slotIndex: 0, fanId: fanIds[0], remainingCooldown: FANS[fanIds[0]].skill.initialCooldown },
    { slotIndex: 1, fanId: fanIds[1], remainingCooldown: FANS[fanIds[1]].skill.initialCooldown },
    { slotIndex: 2, fanId: fanIds[2], remainingCooldown: FANS[fanIds[2]].skill.initialCooldown },
  ];
}

function createEmptyBuffs(): ActiveBuffs {
  return {
    defenseReduction: 0,
    throwDamageMultiplier: 1,
    calmWindActive: false,
    flatHitBonus: 0,
    ultimateActive: false,
    ultimateName: '',
    ultimateElement: null,
    ultimateFollowupDamage: 0,
  };
}

function getYakuTier(score: number): YakuTier {
  if (score <= 0) return 'miss';
  if (score >= FX_CONFIG.yakuTierThresholds.super) return 'super';
  if (score >= FX_CONFIG.yakuTierThresholds.high) return 'high';
  if (score >= FX_CONFIG.yakuTierThresholds.mid) return 'mid';
  return 'low';
}

function rText(base: number, roll: number, mob: number): string {
  return `${base}${roll >= 0 ? '+' : ''}${roll}${mob > 0 ? `+雑魚${mob}` : ''}`;
}

export class GameController {
  readonly physics: TosenkyoPhysics;
  private state: GameState;
  private selectedLoadout: [FanId, FanId, FanId] = [...DEFAULT_DECK];
  private listeners = new Set<StateListener>();
  private timerId: number | null = null;
  private enemyWindupStartMs = 0;
  private fxSeq = 0;

  constructor(physics?: TosenkyoPhysics) {
    this.physics = physics ?? new TosenkyoPhysics();
    this.state = this.createInitialState('LOADOUT');
  }

  private createInitialState(screen: 'LOADOUT' | 'BATTLE'): GameState {
    const firstBattle = BATTLES[0];
    const mobWind = this.sumMobWindBonus(firstBattle);
    return {
      screen,
      phase: 'PLAYER_AIM',
      battleIndex: 0,
      turnNumber: 1,
      playerHp: PLAYER_CONFIG.maxHp,
      playerMaxHp: PLAYER_CONFIG.maxHp,
      enemyHp: firstBattle.representative.maxHp,
      enemyMaxHp: firstBattle.representative.maxHp,
      ultimateGauge: 0,
      ultimateMaxGauge: ULTIMATE_CONFIG.maxGauge,
      deck: createInitialDeck(this.selectedLoadout),
      currentDeckIndex: 0,
      skillUsedThisTurn: false,
      usedSlotIndexThisTurn: null,
      buffs: createEmptyBuffs(),
      baseWind: { x: firstBattle.windXBase, z: firstBattle.windZBase },
      mobWindBonus: mobWind,
      effectiveWind: {
        x: round1(firstBattle.windXBase + mobWind.x),
        z: round1(firstBattle.windZBase + mobWind.z),
      },
      aim: {
        yawDeg: PHYSICS_CONFIG.defaultYawDeg,
        pitchDeg: PHYSICS_CONFIG.defaultPitchDeg,
        power: PHYSICS_CONFIG.defaultPower,
      },
      lastAim: null,
      loftPreset: 'mid',
      cameraMode: 'front',
      simSpeed: 1,
      enemyWindupProgress: 0,
      fxEvent: null,
      lastPlayerResult: null,
      lastEnemyResult: null,
      statusBanner: '',
      logs: [],
    };
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => this.listeners.delete(listener);
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  getState(): GameState {
    return this.state;
  }

  getSelectedLoadout(): [FanId, FanId, FanId] {
    return [...this.selectedLoadout];
  }

  getCurrentBattle(): BattleConfig {
    return BATTLES[this.state.battleIndex];
  }

  getCurrentDeckSlot(): DeckSlotState {
    return this.state.deck[this.state.currentDeckIndex];
  }

  canActivateSkill(slotIndex: number): boolean {
    if (this.state.screen !== 'BATTLE') return false;
    if (this.state.phase !== 'PLAYER_AIM') return false;
    if (slotIndex !== this.state.currentDeckIndex) return false;
    if (this.state.skillUsedThisTurn) return false;
    return this.state.deck[slotIndex].remainingCooldown === 0;
  }

  canActivateUltimate(): boolean {
    if (this.state.screen !== 'BATTLE') return false;
    if (this.state.phase !== 'PLAYER_AIM') return false;
    if (this.state.buffs.ultimateActive) return false;
    return this.state.ultimateGauge >= this.state.ultimateMaxGauge;
  }

  private clearTimer(): void {
    if (this.timerId !== null) {
      window.clearTimeout(this.timerId);
      this.timerId = null;
    }
  }

  private schedule(ms: number, fn: () => void): void {
    this.clearTimer();
    this.timerId = window.setTimeout(() => {
      this.timerId = null;
      fn();
    }, ms);
  }

  private pushLog(entry: string): void {
    this.state.logs = [entry, ...this.state.logs].slice(0, PHYSICS_CONFIG.visual.logMaxEntries);
  }

  private sumMobWindBonus(battle: BattleConfig): WindVec {
    return {
      x: round1(battle.mobs.reduce((sum, mob) => sum + mob.windXBonus, 0)),
      z: round1(battle.mobs.reduce((sum, mob) => sum + mob.windZBonus, 0)),
    };
  }

  private sumMobScoreBonus(battle: BattleConfig): number {
    return battle.mobs.reduce((sum, mob) => sum + mob.scoreBonus, 0);
  }

  private rollWindForBattle(battle: BattleConfig): {
    baseWind: WindVec;
    mobWindBonus: WindVec;
    effectiveWind: WindVec;
  } {
    const baseWind: WindVec = {
      x: round1(battle.windXBase + (Math.random() * 2 - 1) * battle.windXVariance),
      z: round1(battle.windZBase + (Math.random() * 2 - 1) * battle.windZVariance),
    };
    const mobWindBonus = this.sumMobWindBonus(battle);
    const effectiveWind: WindVec = {
      x: round1(baseWind.x + mobWindBonus.x),
      z: round1(baseWind.z + mobWindBonus.z),
    };
    return { baseWind, mobWindBonus, effectiveWind };
  }

  setDeckSlot(slotIndex: number, fanId: FanId): void {
    if (slotIndex < 0 || slotIndex >= DECK_SIZE) return;
    this.selectedLoadout[slotIndex] = fanId;
    if (this.state.screen === 'LOADOUT') {
      this.state.deck = createInitialDeck(this.selectedLoadout);
      this.emit();
    }
  }

  returnToLoadout(): void {
    this.clearTimer();
    this.state = this.createInitialState('LOADOUT');
    this.physics.resetBoard(this.state.effectiveWind);
    this.emit();
  }

  private nextFxEvent(ev: Omit<BattleFxEvent, 'id'>): void {
    this.fxSeq += 1;
    this.state.fxEvent = { id: this.fxSeq, ...ev };
  }

  startQuest(): void {
    this.clearTimer();
    this.state = this.createInitialState('BATTLE');
    this.physics.setBattleActors(this.getCurrentBattle());
    this.pushLog('クエスト開始：Battle 1');
    this.beginPlayerTurn();
  }

  retryQuest(): void {
    this.startQuest();
  }

  setAim(yawDeg: number, pitchDeg: number, power: number): void {
    if (this.state.screen !== 'BATTLE' || this.state.phase !== 'PLAYER_AIM') return;
    this.state.aim = {
      yawDeg: clamp(yawDeg, PHYSICS_CONFIG.minYawDeg, PHYSICS_CONFIG.maxYawDeg),
      pitchDeg: clamp(pitchDeg, PHYSICS_CONFIG.minPitchDeg, PHYSICS_CONFIG.maxPitchDeg),
      power: clamp(power, PHYSICS_CONFIG.minPower, PHYSICS_CONFIG.maxPower),
    };
    this.emit();
  }

  setLoftPreset(preset: LoftPreset): void {
    if (this.state.screen !== 'BATTLE' || this.state.phase !== 'PLAYER_AIM') return;
    this.state.loftPreset = preset;
    this.state.aim = {
      ...this.state.aim,
      pitchDeg: PHYSICS_CONFIG.loftPresets[preset],
    };
    this.emit();
  }

  toggleSimSpeed(): void {
    this.state.simSpeed = this.state.simSpeed === 1 ? 2 : 1;
    this.emit();
  }

  toggleCameraMode(): void {
    this.state.cameraMode = this.state.cameraMode === 'front' ? 'angle' : 'front';
    this.emit();
  }

  private beginPlayerTurn(): void {
    const battle = this.getCurrentBattle();
    const { baseWind, mobWindBonus, effectiveWind } = this.rollWindForBattle(battle);
    this.state.baseWind = baseWind;
    this.state.mobWindBonus = mobWindBonus;
    this.state.effectiveWind = effectiveWind;
    this.state.skillUsedThisTurn = false;
    this.state.usedSlotIndexThisTurn = null;
    this.state.buffs.throwDamageMultiplier = 1;
    this.state.buffs.calmWindActive = false;
    this.state.buffs.flatHitBonus = 0;
    this.state.enemyWindupProgress = 0;
    this.state.phase = 'PLAYER_AIM';
    const currentFan = FANS[this.getCurrentDeckSlot().fanId];
    this.state.statusBanner = `あなたの手番（${this.state.currentDeckIndex + 1}投目：${currentFan.name}）`;
    this.physics.resetBoard(effectiveWind);
    this.emit();
  }

  activateSkill(slotIndex: number): boolean {
    if (!this.canActivateSkill(slotIndex)) return false;

    const slot = this.state.deck[slotIndex];
    const fan = FANS[slot.fanId];
    const skill = fan.skill;

    this.state.skillUsedThisTurn = true;
    this.state.usedSlotIndexThisTurn = slotIndex;
    slot.remainingCooldown = skill.cooldownTurns;

    switch (skill.type) {
      case 'calm_wind_bonus':
        this.state.buffs.calmWindActive = true;
        this.state.buffs.flatHitBonus += skill.value;
        this.state.effectiveWind = { x: 0, z: 0 };
        this.pushLog(`[スキル] ${fan.name}「${skill.name}」：風0＆命中時+${skill.value}`);
        this.state.statusBanner = `スキル発動：${skill.name}`;
        this.nextFxEvent({
          kind: 'skill',
          title: skill.name,
          subText: `無風化・命中+${skill.value}`,
          accentColor: '#0ea5e9',
        });
        break;
      case 'defense':
        this.state.buffs.defenseReduction = Math.max(this.state.buffs.defenseReduction, skill.value);
        this.pushLog(`[スキル] ${fan.name}「${skill.name}」：次の敵攻撃-${Math.round(skill.value * HALF_PERCENT)}%`);
        this.state.statusBanner = `スキル発動：${skill.name}`;
        this.nextFxEvent({
          kind: 'skill',
          title: skill.name,
          subText: `次ダメージ -${Math.round(skill.value * HALF_PERCENT)}%`,
          accentColor: '#2563eb',
        });
        break;
      case 'heal': {
        const before = this.state.playerHp;
        this.state.playerHp = Math.min(this.state.playerMaxHp, this.state.playerHp + skill.value);
        const healed = this.state.playerHp - before;
        this.pushLog(`[スキル] ${fan.name}「${skill.name}」：HP +${healed} 回復`);
        this.state.statusBanner = `スキル発動：${skill.name}`;
        this.nextFxEvent({
          kind: 'skill',
          title: skill.name,
          subText: `HP +${healed} 回復`,
          amount: healed,
          accentColor: '#16a34a',
        });
        break;
      }
      case 'damage_buff':
        this.state.buffs.throwDamageMultiplier *= skill.value;
        this.pushLog(`[スキル] ${fan.name}「${skill.name}」：この1投 ×${skill.value.toFixed(1)}`);
        this.state.statusBanner = `スキル発動：${skill.name}`;
        this.nextFxEvent({
          kind: 'skill',
          title: skill.name,
          subText: `威力 ×${skill.value.toFixed(1)}`,
          accentColor: '#ea580c',
        });
        break;
    }

    this.physics.triggerSkillFx(skill.type);
    this.emit();
    return true;
  }

  activateUltimate(): boolean {
    if (!this.canActivateUltimate()) return false;

    const slot = this.getCurrentDeckSlot();
    const fan = FANS[slot.fanId];
    const ult = fan.ultimate;

    this.state.ultimateGauge = 0;
    this.state.buffs.ultimateActive = true;
    this.state.buffs.ultimateName = ult.name;
    this.state.buffs.ultimateElement = ult.element;
    this.state.buffs.ultimateFollowupDamage += ult.followupDamage;

    if (ult.forceCalmWind) {
      this.state.buffs.calmWindActive = true;
      this.state.effectiveWind = { x: 0, z: 0 };
    }
    if (ult.healAmount > 0) {
      this.state.playerHp = Math.min(this.state.playerMaxHp, this.state.playerHp + ult.healAmount);
    }
    if (ult.defenseReduction > 0) {
      this.state.buffs.defenseReduction = Math.max(this.state.buffs.defenseReduction, ult.defenseReduction);
    }
    if (ult.damageMultiplier > 1) {
      this.state.buffs.throwDamageMultiplier *= ult.damageMultiplier;
    }
    if (ult.instantDamage > 0) {
      this.state.enemyHp = Math.max(0, this.state.enemyHp - ult.instantDamage);
    }

    this.pushLog(`[奥義] ${fan.name}「${ult.name}」：${ult.desc}`);
    this.nextFxEvent({
      kind: 'ultimate',
      title: ult.name,
      subText: ult.subtitle,
      basisText: ult.desc,
      element: ult.element,
      amount: ult.instantDamage || ult.healAmount || undefined,
      accentColor: ult.primaryColor,
    });
    this.physics.triggerUltimateFx(ult.element, ult.instantDamage > 0);

    // 先制ダメージで代表を撃破した場合は投擲フェーズをスキップして安全に遷移
    if (this.state.enemyHp <= 0) {
      for (let i = 0; i < this.state.deck.length; i++) {
        if (i !== this.state.usedSlotIndexThisTurn && this.state.deck[i].remainingCooldown > 0) {
          this.state.deck[i].remainingCooldown -= 1;
        }
      }
      this.state.currentDeckIndex = (this.state.currentDeckIndex + 1) % DECK_SIZE;
      this.state.buffs.ultimateActive = false;
      this.state.buffs.ultimateElement = null;
      this.state.buffs.ultimateName = '';
      this.state.buffs.ultimateFollowupDamage = 0;
      this.state.buffs.throwDamageMultiplier = 1;
      this.state.buffs.calmWindActive = false;
      this.state.buffs.flatHitBonus = 0;
      this.state.phase = 'PLAYER_RESULT';
      this.state.statusBanner = `${ult.name} → 撃破！`;
      this.physics.triggerEnemyHit('super', true);
      this.emit();

      const holdMs = Math.max(DURATIONS_MS.playerResultHoldMs, ULTIMATE_CONFIG.cutInDurationMs + 350);
      this.schedule(Math.round(holdMs / this.state.simSpeed), () => this.afterPlayerResult());
      return true;
    }

    this.state.statusBanner = `奥義発動中：${ult.name}（投擲！）`;
    this.emit();
    return true;
  }

  throwFan(): boolean {
    if (this.state.screen !== 'BATTLE' || this.state.phase !== 'PLAYER_AIM') return false;

    const slot = this.getCurrentDeckSlot();
    const { yawDeg, pitchDeg, power } = this.state.aim;
    this.state.lastAim = { yawDeg, pitchDeg, power };
    this.state.phase = 'PLAYER_SIMULATING';
    this.state.statusBanner = `${FANS[slot.fanId].name} を投擲中...`;
    this.physics.launch(slot.fanId, this.state.aim, this.state.effectiveWind);
    this.emit();
    return true;
  }

  tickFrame(nowMs: number): void {
    if (this.state.screen !== 'BATTLE') return;

    if (this.state.phase === 'PLAYER_SIMULATING') {
      const settled = this.physics.stepFrame(this.state.simSpeed);
      if (settled) {
        this.onPlayerSettled(settled);
      }
    } else if (this.state.phase === 'ENEMY_WINDUP') {
      const elapsed = nowMs - this.enemyWindupStartMs;
      this.state.enemyWindupProgress = clamp(elapsed / DURATIONS_MS.enemyWindupMs, 0, 1);
    } else if (this.state.phase === 'ENEMY_THROWING') {
      const done = this.physics.stepEnemyFrame(this.state.simSpeed);
      if (done) {
        this.resolveEnemyTurn();
      }
    }
  }

  private onPlayerSettled(yaku: YakuEvaluation): void {
    const slotIndex = this.state.currentDeckIndex;
    const fanId = this.state.deck[slotIndex].fanId;
    const wasUlt = this.state.buffs.ultimateActive;
    const ultElem = this.state.buffs.ultimateElement;
    const ultName = this.state.buffs.ultimateName;
    const followup = this.state.buffs.ultimateFollowupDamage;
    const rawScore = yaku.baseScore;
    const flatBonus = rawScore > 0 ? this.state.buffs.flatHitBonus : 0;
    const dmgMult = PLAYER_CONFIG.damageMultiplier * this.state.buffs.throwDamageMultiplier;
    const finalDamage = Math.round((rawScore + flatBonus) * dmgMult) + followup;

    const skillParts: string[] = [];
    if (wasUlt && ultName) skillParts.push(`奥義`);
    if (this.state.buffs.calmWindActive) skillParts.push(flatBonus > 0 ? `無風+${flatBonus}` : '無風');
    if (this.state.buffs.throwDamageMultiplier > 1) skillParts.push(`×${this.state.buffs.throwDamageMultiplier.toFixed(1)}`);
    if (followup > 0) skillParts.push(`追撃+${followup}`);

    const result: PlayerTurnResult = {
      turnNumber: this.state.turnNumber,
      battleId: this.getCurrentBattle().id,
      fanId,
      yaku,
      rawScore,
      flatBonus,
      damageMultiplier: dmgMult,
      finalDamage,
      skillNote: skillParts.join(' / '),
    };

    this.state.enemyHp = Math.max(0, this.state.enemyHp - finalDamage);
    this.state.lastPlayerResult = result;
    this.pushLog(
      `T${this.state.turnNumber} 自(${FANS[fanId].shortLabel}): ${yaku.yakuName} ${rawScore}点 → 代表へ${finalDamage}dmg${wasUlt ? `（${ultName}）` : ''}`,
    );

    if (!wasUlt) {
      const gained =
        ULTIMATE_CONFIG.chargePerThrow + Math.round(rawScore * ULTIMATE_CONFIG.chargePerScorePoint);
      this.state.ultimateGauge = Math.min(this.state.ultimateMaxGauge, this.state.ultimateGauge + gained);
    }

    // 使用したスロット以外のクールダウンを1減少させ、次の扇へ進める
    for (let i = 0; i < this.state.deck.length; i++) {
      if (i !== this.state.usedSlotIndexThisTurn && this.state.deck[i].remainingCooldown > 0) {
        this.state.deck[i].remainingCooldown -= 1;
      }
    }
    this.state.currentDeckIndex = (this.state.currentDeckIndex + 1) % DECK_SIZE;
    this.state.buffs.throwDamageMultiplier = 1;
    this.state.buffs.calmWindActive = false;
    this.state.buffs.flatHitBonus = 0;
    this.state.buffs.ultimateActive = false;
    this.state.buffs.ultimateElement = null;
    this.state.buffs.ultimateName = '';
    this.state.buffs.ultimateFollowupDamage = 0;

    const isKo = this.state.enemyHp <= 0;
    const tier = getYakuTier(rawScore);

    this.state.phase = 'PLAYER_RESULT';
    this.state.statusBanner = `${yaku.yakuName} → ${finalDamage} DMG`;
    this.nextFxEvent({
      kind: finalDamage > 0 ? 'yaku_hit' : 'yaku_miss',
      title: yaku.yakuName,
      subText: isKo
        ? `撃破！ ${rawScore}点${skillParts.length ? `（${skillParts.join(' ')}）` : ''}`
        : finalDamage > 0
          ? `${rawScore}点${skillParts.length ? `（${skillParts.join(' ')}）` : ''} → ${finalDamage}ダメージ`
          : '当たらず… 次を狙おう',
      basisText: yaku.basisText,
      amount: finalDamage,
      tier: wasUlt && tier === 'miss' ? 'mid' : wasUlt ? 'super' : tier,
    });
    if (wasUlt && ultElem) {
      this.physics.triggerUltimateFx(ultElem, true);
      if (isKo) this.physics.triggerEnemyHit('super', true);
    } else if (finalDamage > 0) {
      this.physics.triggerEnemyHit(tier, isKo);
    }
    this.emit();

    const waitMs = Math.round(DURATIONS_MS.playerResultHoldMs / this.state.simSpeed);
    this.schedule(waitMs, () => this.afterPlayerResult());
  }

  private afterPlayerResult(): void {
    if (this.state.enemyHp <= 0) {
      const battle = this.getCurrentBattle();
      const isLastBattle = this.state.battleIndex >= BATTLES.length - 1;
      if (isLastBattle) {
        this.state.phase = 'VICTORY';
        this.state.statusBanner = '全バトルクリア！';
        this.pushLog(`${battle.representative.name} 撃破：クエストクリア！`);
        this.emit();
        return;
      }

      this.state.phase = 'BATTLE_CLEAR';
      this.state.statusBanner = `${battle.representative.name} 撃破！ 雑魚も撤退（HP・CD・投げ順を引き継いで次戦へ）`;
      this.pushLog(`Battle ${battle.id} クリア！ 引き継ぎで Battle ${battle.id + 1} へ`);
      this.emit();

      const clearWait = Math.round(DURATIONS_MS.battleClearHoldMs / this.state.simSpeed);
      this.schedule(clearWait, () => this.advanceToNextBattle());
      return;
    }

    this.startEnemyTurn();
  }

  private advanceToNextBattle(): void {
    // 味方HP・スキル残りターン・投げ順・未使用防御バフはそのまま引き継ぐ
    this.state.battleIndex += 1;
    const nextBattle = this.getCurrentBattle();
    this.state.enemyHp = nextBattle.representative.maxHp;
    this.state.enemyMaxHp = nextBattle.representative.maxHp;
    this.state.turnNumber += 1;
    this.state.lastAim = null;
    this.physics.setBattleActors(nextBattle);
    this.pushLog(`${nextBattle.name} 開始`);
    this.beginPlayerTurn();
  }

  private startEnemyTurn(): void {
    const battle = this.getCurrentBattle();
    this.physics.prepareEnemyThrow(this.state.effectiveWind);
    this.state.phase = 'ENEMY_WINDUP';
    this.enemyWindupStartMs = performance.now();
    this.state.enemyWindupProgress = 0;
    this.state.statusBanner = `${battle.representative.name} が扇を構えている...`;
    this.emit();

    const windupMs = Math.round(DURATIONS_MS.enemyWindupMs / this.state.simSpeed);
    this.schedule(windupMs, () => this.launchEnemyThrow());
  }

  private launchEnemyThrow(): void {
    const battle = this.getCurrentBattle();
    this.state.phase = 'ENEMY_THROWING';
    this.state.enemyWindupProgress = 1;
    this.state.statusBanner = `${battle.representative.name} が扇を投擲！`;
    this.physics.launchEnemyDecorative(Math.random());
    this.emit();
  }

  private resolveEnemyTurn(): void {
    const battle = this.getCurrentBattle();
    const rep = battle.representative;
    const varianceRoll = Math.floor(Math.random() * (rep.scoreVariance * 2 + 1)) - rep.scoreVariance;
    const mobBonus = this.sumMobScoreBonus(battle);
    const rawDamage = Math.max(0, rep.baseScore + varianceRoll + mobBonus);
    const reductionRate = this.state.buffs.defenseReduction;
    const defendedDamage = Math.max(0, Math.round(rawDamage * (1 - reductionRate)));

    this.state.buffs.defenseReduction = 0;
    this.state.playerHp = Math.max(0, this.state.playerHp - defendedDamage);
    if (defendedDamage > 0) {
      this.state.ultimateGauge = Math.min(
        this.state.ultimateMaxGauge,
        this.state.ultimateGauge + ULTIMATE_CONFIG.chargeOnEnemyHit,
      );
    }
    this.state.enemyWindupProgress = 1;

    const result: EnemyTurnResult = {
      turnNumber: this.state.turnNumber,
      battleId: battle.id,
      repName: rep.name,
      baseScore: rep.baseScore,
      varianceRoll,
      mobBonus,
      rawDamage,
      defendedDamage,
      reductionRate,
    };
    this.state.lastEnemyResult = result;
    this.pushLog(
      `T${this.state.turnNumber} 敵(${rep.name}): ${rawDamage}点${reductionRate > 0 ? `(防御軽減→${defendedDamage})` : ''}`,
    );

    this.state.phase = 'ENEMY_RESULT';
    this.state.statusBanner = `${rep.name}の攻撃 -${defendedDamage}`;
    this.nextFxEvent({
      kind: 'enemy_hit',
      title: reductionRate > 0 ? 'GUARD!' : `${rep.name}`,
      subText: `固定${rText(rep.baseScore, varianceRoll, mobBonus)}${reductionRate > 0 ? ` → 防御-${Math.round(reductionRate * HALF_PERCENT)}%` : ''}`,
      amount: defendedDamage,
      isGuarded: reductionRate > 0,
    });
    this.physics.addCameraShake(
      reductionRate > 0 ? FX_CONFIG.shakeIntensity.low : FX_CONFIG.shakeIntensity.enemyHit,
    );
    this.emit();

    const waitMs = Math.round(DURATIONS_MS.enemyResultHoldMs / this.state.simSpeed);
    this.schedule(waitMs, () => {
      if (this.state.playerHp <= 0) {
        this.state.phase = 'DEFEAT';
        this.state.statusBanner = '敗北……';
        this.pushLog('味方HPが0になり敗北');
        this.emit();
        return;
      }
      this.state.turnNumber += 1;
      this.beginPlayerTurn();
    });
  }

  destroy(): void {
    this.clearTimer();
    this.physics.detachCanvas();
    this.listeners.clear();
  }
}
