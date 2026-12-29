import './style.css';
import { BATTLES, FAN_IDS, FANS, FX_CONFIG, PHYSICS_CONFIG, ULTIMATE_CONFIG } from './config';
import { GameController } from './game';
import type { BattleFxEvent, FanId, GameState, LoftPreset, WindVec } from './types';

const appEl = document.getElementById('app');
if (!appEl) {
  throw new Error('#app element not found');
}
const rootEl: HTMLElement = appEl;

const controller = new GameController();

let canvas: HTMLCanvasElement | null = null;
let rafId: number | null = null;
let lastScreen: 'LOADOUT' | 'BATTLE' | null = null;
let activeLoadoutSlot = 0;
let lastFxId = 0;
let fxTimer: number | null = null;
let dmgTimer: number | null = null;
let skillTimer: number | null = null;
let ultTimer: number | null = null;
let lastPlayerHp = -1;
let lastEnemyHp = -1;

// モンスト風ひっぱり操作状態
let isPulling = false;
let pullStartX = 0;
let pullStartY = 0;
let pullCurX = 0;
let pullCurY = 0;
let pullDist = 0;

function pct(current: number, max: number): number {
  if (max <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((current / max) * 100)));
}

function escapeHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function formatWindShort(wind: WindVec): string {
  const xPart = Math.abs(wind.x) < 0.05 ? '' : wind.x < 0 ? `←${Math.abs(wind.x).toFixed(1)}` : `→${wind.x.toFixed(1)}`;
  const zPart = Math.abs(wind.z) < 0.05 ? '' : wind.z > 0 ? `↓${wind.z.toFixed(1)}` : `↑${Math.abs(wind.z).toFixed(1)}`;
  const combined = [xPart, zPart].filter(Boolean).join(' ');
  return combined || '無風';
}

function fanMiniIcon(fanId: FanId): string {
  const f = FANS[fanId];
  return `<span class="fan-mini-icon" style="--fan-c:${f.color};--fan-a:${f.accentColor}"></span>`;
}

function renderLoadout(): void {
  controller.physics.detachCanvas();
  canvas = null;

  const loadout = controller.getSelectedLoadout();
  const slotsHtml = loadout
    .map((fanId, idx) => {
      const f = FANS[fanId];
      const active = idx === activeLoadoutSlot;
      return `
        <button
          type="button"
          class="lo-slot ${active ? 'active' : ''}"
          data-action="select-slot"
          data-slot="${idx}"
          style="--fan-c:${f.color};--fan-a:${f.accentColor}"
        >
          <span class="lo-slot-num">${idx + 1}</span>
          ${fanMiniIcon(fanId)}
          <span class="lo-slot-name">${escapeHtml(f.shortLabel)}</span>
          <span class="lo-slot-skill">${escapeHtml(f.skill.name)}</span>
        </button>
      `;
    })
    .join('');

  const pickHtml = FAN_IDS.map((id) => {
    const f = FANS[id];
    const isEquippedInActive = loadout[activeLoadoutSlot] === id;
    return `
      <button
        type="button"
        class="lo-fan-card ${isEquippedInActive ? 'equipped' : ''}"
        data-action="pick-fan"
        data-fan="${id}"
        style="--fan-c:${f.color};--fan-a:${f.accentColor}"
      >
        <div class="lo-fan-top">
          ${fanMiniIcon(id)}
          <strong>${escapeHtml(f.name)}</strong>
        </div>
        <div class="lo-fan-trait">${escapeHtml(f.shortTrait)} / ${escapeHtml(f.traitSummary)}</div>
        <div class="lo-fan-skill">
          <span class="lo-ct">CT${f.skill.cooldownTurns}</span>
          <strong>${escapeHtml(f.skill.name)}</strong>
          <span>${escapeHtml(f.skill.desc)}</span>
        </div>
        <div class="lo-fan-ult">
          <span class="lo-ult-tag">奥義</span>
          <strong>${escapeHtml(f.ultimate.name)}</strong>
        </div>
      </button>
    `;
  }).join('');

  rootEl.innerHTML = `
    <div class="phone-frame loadout-frame">
      <div class="lo-header">
        <div class="lo-badge">コラボイベント風プロトタイプ・重複OK</div>
        <h1 class="lo-title">鬼狩り投扇興クエスト</h1>
      </div>

      <div class="lo-deck-box">
        <div class="lo-section-label">パーティ編成・3本（タップで枠を選択）</div>
        <div class="lo-slots">${slotsHtml}</div>
      </div>

      <div class="lo-pick-box">
        <div class="lo-section-label">${activeLoadoutSlot + 1}枠目にセットする装備</div>
        <div class="lo-fan-grid">${pickHtml}</div>
      </div>

      <div class="lo-footer">
        <button type="button" class="start-btn" data-action="start-quest">バトル開始！</button>
      </div>
    </div>
  `;
}

function buildBattleShell(): void {
  rootEl.innerHTML = `
    <div id="phone-frame" class="phone-frame battle-frame">
      <div id="stage-wrap" class="stage-wrap">
        <canvas id="board-canvas"></canvas>

        <!-- 上部オーバーレイHUD（極小・透過） -->
        <div class="hud-top">
          <div class="hud-top-row">
            <div class="hud-pills">
              <span id="battle-pill" class="hud-pill battle-pill"></span>
              <span id="wind-pill" class="hud-pill wind-pill"></span>
            </div>
            <div class="hud-mini-actions">
              <button id="speed-btn" type="button" class="hud-icon-btn" data-action="toggle-speed">x1</button>
              <button id="cam-btn" type="button" class="hud-icon-btn" data-action="toggle-cam">正面</button>
              <button type="button" class="hud-icon-btn" data-action="back-loadout">編成</button>
            </div>
          </div>

          <div class="enemy-hud">
            <div class="enemy-hud-line">
              <strong id="enemy-name" class="enemy-name"></strong>
              <span id="enemy-dmg-hint" class="enemy-dmg-hint"></span>
              <span id="enemy-hp-num" class="enemy-hp-num"></span>
            </div>
            <div class="hp-bar-outer enemy-bar-outer">
              <div id="enemy-hp-trail" class="hp-bar-trail"></div>
              <div id="enemy-hp-fill" class="hp-bar-fill enemy-fill"></div>
            </div>
            <div id="mob-chips" class="mob-chips"></div>
          </div>
        </div>

        <!-- 敵ターンコンパクト通知（中央を塞がない） -->
        <div id="enemy-turn-chip" class="enemy-turn-chip hidden">
          <span id="enemy-turn-text"></span>
          <div id="enemy-windup-bar" class="enemy-windup-bar"><div id="enemy-windup-fill"></div></div>
        </div>

        <!-- モンスト式ひっぱりインジケータ -->
        <svg id="pull-svg" class="pull-svg hidden" viewBox="0 0 100 100" preserveAspectRatio="none"></svg>
        <div id="pull-power-pill" class="pull-power-pill hidden"></div>

        <!-- 派手な演出レイヤー -->
        <div id="damage-flash" class="damage-flash"></div>
        <div id="yaku-stamp" class="yaku-stamp hidden">
          <div class="yaku-rays"></div>
          <div id="yaku-stamp-name" class="yaku-stamp-name"></div>
          <div id="yaku-stamp-sub" class="yaku-stamp-sub"></div>
          <div id="yaku-stamp-basis" class="yaku-stamp-basis"></div>
        </div>
        <div id="floating-dmg" class="floating-dmg hidden"></div>
        <div id="skill-cutin" class="skill-cutin hidden">
          <div id="skill-cutin-title" class="skill-cutin-title"></div>
          <div id="skill-cutin-sub" class="skill-cutin-sub"></div>
        </div>
        <div id="ultimate-cutin" class="ultimate-cutin hidden">
          <div class="ult-speedlines"></div>
          <div class="ult-band">
            <div id="ult-cutin-kicker" class="ult-cutin-kicker"></div>
            <div id="ult-cutin-title" class="ult-cutin-title"></div>
            <div id="ult-cutin-desc" class="ult-cutin-desc"></div>
          </div>
        </div>

        <!-- ステージ下部クイックコントロール -->
        <div class="stage-bottom">
          <div id="last-result-pill" class="last-result-pill hidden"></div>
          <div class="stage-bottom-right">
            <div class="loft-group">
              <button type="button" class="loft-btn" data-action="loft" data-loft="low">低</button>
              <button type="button" class="loft-btn" data-action="loft" data-loft="mid">中</button>
              <button type="button" class="loft-btn" data-action="loft" data-loft="high">高</button>
            </div>
            <button id="quick-throw-btn" type="button" class="quick-throw-btn" data-action="throw">投げる</button>
          </div>
        </div>
      </div>

      <!-- 下部3本パーティドック（モンスト・パズドラ風） -->
      <div class="party-dock">
        <div class="player-hp-row">
          <span class="hp-label">HP</span>
          <div class="hp-bar-outer player-bar-outer">
            <div id="player-hp-trail" class="hp-bar-trail"></div>
            <div id="player-hp-fill" class="hp-bar-fill player-fill"></div>
          </div>
          <strong id="player-hp-num" class="player-hp-num"></strong>
        </div>
        <div id="ultimate-row" class="ultimate-row"></div>
        <div id="player-buffs" class="player-buffs"></div>
        <div id="deck-dock" class="deck-dock"></div>
      </div>

      <!-- 勝敗オーバーレイ -->
      <div id="end-overlay" class="end-overlay hidden">
        <div class="end-card">
          <div id="end-kicker" class="end-kicker"></div>
          <h2 id="end-title"></h2>
          <p id="end-summary"></p>
          <div class="end-actions">
            <button type="button" class="start-btn" data-action="retry">リトライ</button>
            <button type="button" class="sub-btn" data-action="back-loadout">編成へ</button>
          </div>
        </div>
      </div>
    </div>
  `;

  lastPlayerHp = -1;
  lastEnemyHp = -1;
  canvas = document.getElementById('board-canvas') as HTMLCanvasElement | null;
  if (canvas) {
    controller.physics.attachCanvas(canvas);
  }
  bindPullEvents();
}

function bindPullEvents(): void {
  if (!canvas) return;
  const cv = canvas;
  const svgEl = document.getElementById('pull-svg');
  const pillEl = document.getElementById('pull-power-pill');

  const updatePullOverlay = (): void => {
    if (!svgEl || !pillEl) return;
    if (!isPulling) {
      svgEl.classList.add('hidden');
      pillEl.classList.add('hidden');
      return;
    }
    const rect = cv.getBoundingClientRect();
    const x1 = ((pullStartX - rect.left) / rect.width) * 100;
    const y1 = ((pullStartY - rect.top) / rect.height) * 100;
    const x2 = ((pullCurX - rect.left) / rect.width) * 100;
    const y2 = ((pullCurY - rect.top) / rect.height) * 100;
    const ratio = Math.min(1, pullDist / PHYSICS_CONFIG.visual.pullMaxPx);
    const strokeColor = ratio > 0.78 ? '#ef4444' : ratio > 0.45 ? '#f59e0b' : '#fde68a';

    svgEl.classList.remove('hidden');
    svgEl.innerHTML = `
      <circle cx="${x1}" cy="${y1}" r="3.4" fill="rgba(253,230,138,0.22)" stroke="${strokeColor}" stroke-width="0.7" />
      <line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${strokeColor}" stroke-width="1.3" stroke-linecap="round" />
      <circle cx="${x2}" cy="${y2}" r="2.2" fill="${strokeColor}" />
    `;
    const aim = controller.getState().aim;
    pillEl.classList.remove('hidden');
    pillEl.textContent = `${Math.round(aim.power)}%`;
    pillEl.style.left = `${Math.max(12, Math.min(88, x2))}%`;
    pillEl.style.top = `${Math.max(18, Math.min(88, y2 - 8))}%`;
    pillEl.style.borderColor = strokeColor;
  };

  cv.addEventListener('pointerdown', (e) => {
    if (controller.getState().phase !== 'PLAYER_AIM') return;
    isPulling = true;
    pullStartX = e.clientX;
    pullStartY = e.clientY;
    pullCurX = e.clientX;
    pullCurY = e.clientY;
    pullDist = 0;
    cv.setPointerCapture(e.pointerId);
    updatePullOverlay();
  });

  cv.addEventListener('pointermove', (e) => {
    if (!isPulling) return;
    const s = controller.getState();
    pullCurX = e.clientX;
    pullCurY = e.clientY;
    const dx = pullStartX - pullCurX; // スリングショット：左に引くと右へ飛ぶ
    const dy = pullCurY - pullStartY; // 下に引くと強さUP
    pullDist = Math.hypot(dx, dy);

    const pullDown = Math.max(0, dy);
    const powerRatio = Math.min(1, pullDown / PHYSICS_CONFIG.visual.pullMaxPx);
    const power = Math.round(
      PHYSICS_CONFIG.minPower + powerRatio * (PHYSICS_CONFIG.maxPower - PHYSICS_CONFIG.minPower),
    );
    const yaw = Math.round(dx * PHYSICS_CONFIG.visual.pullYawScaleDegPerPx);
    controller.setAim(yaw, s.aim.pitchDeg, power);
    updatePullOverlay();
  });

  const endPull = (e: PointerEvent): void => {
    if (!isPulling) return;
    isPulling = false;
    if (cv.hasPointerCapture(e.pointerId)) {
      cv.releasePointerCapture(e.pointerId);
    }
    const pulledDown = pullCurY - pullStartY;
    updatePullOverlay();
    if (pullDist >= PHYSICS_CONFIG.visual.pullMinCancelPx && pulledDown >= 6) {
      controller.throwFan();
    }
  };

  cv.addEventListener('pointerup', endPull);
  cv.addEventListener('pointercancel', () => {
    isPulling = false;
    updatePullOverlay();
  });
}

function triggerUiFx(ev: BattleFxEvent): void {
  const frame = document.getElementById('phone-frame');
  const yakuStamp = document.getElementById('yaku-stamp');
  const floating = document.getElementById('floating-dmg');
  const cutin = document.getElementById('skill-cutin');
  const flash = document.getElementById('damage-flash');

  if (ev.kind === 'yaku_hit' || ev.kind === 'yaku_miss') {
    if (yakuStamp) {
      yakuStamp.className = `yaku-stamp tier-${ev.tier ?? 'low'}`;
      const nameEl = document.getElementById('yaku-stamp-name');
      const subEl = document.getElementById('yaku-stamp-sub');
      const basisEl = document.getElementById('yaku-stamp-basis');
      if (nameEl) nameEl.textContent = ev.title;
      if (subEl) subEl.textContent = ev.subText;
      if (basisEl) basisEl.textContent = ev.basisText ?? '';
      if (fxTimer !== null) window.clearTimeout(fxTimer);
      fxTimer = window.setTimeout(() => {
        yakuStamp.classList.add('hidden');
      }, FX_CONFIG.yakuBannerMs);
    }

    if (ev.kind === 'yaku_hit' && floating && (ev.amount ?? 0) > 0) {
      floating.className = `floating-dmg pos-enemy tier-${ev.tier ?? 'low'}`;
      floating.textContent = ev.tier === 'super' ? `${ev.amount}!!` : `${ev.amount}!`;
      if (dmgTimer !== null) window.clearTimeout(dmgTimer);
      dmgTimer = window.setTimeout(() => floating.classList.add('hidden'), FX_CONFIG.floatingDmgMs);

      if (frame) {
        frame.classList.remove('fx-shake');
        void frame.offsetWidth;
        frame.classList.add('fx-shake');
      }
    }
  } else if (ev.kind === 'enemy_hit') {
    if (floating) {
      floating.className = `floating-dmg pos-player ${ev.isGuarded ? 'guarded' : 'enemy-dmg'}`;
      floating.textContent = ev.isGuarded ? `GUARD -${ev.amount}` : `-${ev.amount}`;
      if (dmgTimer !== null) window.clearTimeout(dmgTimer);
      dmgTimer = window.setTimeout(() => floating.classList.add('hidden'), FX_CONFIG.floatingDmgMs);
    }
    if (flash && !ev.isGuarded) {
      flash.classList.remove('active');
      void flash.offsetWidth;
      flash.classList.add('active');
    }
    if (frame && !ev.isGuarded) {
      frame.classList.remove('fx-shake');
      void frame.offsetWidth;
      frame.classList.add('fx-shake');
    }
  } else if (ev.kind === 'skill') {
    if (cutin) {
      cutin.className = 'skill-cutin';
      cutin.style.setProperty('--cutin-c', ev.accentColor ?? '#16a34a');
      const tEl = document.getElementById('skill-cutin-title');
      const sEl = document.getElementById('skill-cutin-sub');
      if (tEl) tEl.textContent = ev.title;
      if (sEl) sEl.textContent = ev.subText;
      if (skillTimer !== null) window.clearTimeout(skillTimer);
      skillTimer = window.setTimeout(() => cutin.classList.add('hidden'), FX_CONFIG.skillCutInMs);
    }
    if (floating && ev.amount && ev.amount > 0) {
      floating.className = 'floating-dmg pos-player heal-dmg';
      floating.textContent = `+${ev.amount}`;
      if (dmgTimer !== null) window.clearTimeout(dmgTimer);
      dmgTimer = window.setTimeout(() => floating.classList.add('hidden'), FX_CONFIG.floatingDmgMs);
    }
  } else if (ev.kind === 'ultimate') {
    const ultCutin = document.getElementById('ultimate-cutin');
    if (ultCutin) {
      ultCutin.className = `ultimate-cutin el-${ev.element ?? 'flame'}`;
      const kEl = document.getElementById('ult-cutin-kicker');
      const tEl = document.getElementById('ult-cutin-title');
      const dEl = document.getElementById('ult-cutin-desc');
      if (kEl) kEl.textContent = ev.subText;
      if (tEl) tEl.textContent = ev.title;
      if (dEl) dEl.textContent = ev.basisText ?? '';
      if (ultTimer !== null) window.clearTimeout(ultTimer);
      ultTimer = window.setTimeout(() => ultCutin.classList.add('hidden'), ULTIMATE_CONFIG.cutInDurationMs);
    }
    if (frame) {
      frame.classList.remove('fx-shake');
      void frame.offsetWidth;
      frame.classList.add('fx-shake');
    }
    if (floating && ev.amount && ev.amount > 0 && (ev.element === 'stone' || ev.element === 'thunder')) {
      floating.className = 'floating-dmg pos-enemy tier-super';
      floating.textContent = `${ev.amount}!`;
      if (dmgTimer !== null) window.clearTimeout(dmgTimer);
      dmgTimer = window.setTimeout(() => floating.classList.add('hidden'), FX_CONFIG.floatingDmgMs);
    }
  }
}

function updateHpBar(fillId: string, trailId: string, cur: number, max: number, prev: number): void {
  const fill = document.getElementById(fillId);
  const trail = document.getElementById(trailId);
  const w = `${pct(cur, max)}%`;
  if (fill) fill.style.width = w;
  if (trail) {
    if (prev >= 0 && cur < prev) {
      trail.style.width = `${pct(prev, max)}%`;
      window.setTimeout(() => {
        const el = document.getElementById(trailId);
        if (el) el.style.width = w;
      }, FX_CONFIG.hpTrailDelayMs);
    } else {
      trail.style.width = w;
    }
  }
}

function updateBattleDOM(state: GameState): void {
  const battle = controller.getCurrentBattle();
  const rep = battle.representative;
  const isAiming = state.phase === 'PLAYER_AIM';
  const mobScoreBonus = battle.mobs.reduce((s, m) => s + m.scoreBonus, 0);

  const setText = (id: string, text: string): void => {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
  };

  setText('battle-pill', `B${battle.id}/${BATTLES.length} T${state.turnNumber}`);
  const windPill = document.getElementById('wind-pill');
  if (windPill) {
    if (state.buffs.calmWindActive) {
      windPill.textContent = '無風';
      windPill.classList.add('calm');
    } else {
      windPill.textContent = `風 ${formatWindShort(state.effectiveWind)}`;
      windPill.classList.remove('calm');
    }
  }

  setText('speed-btn', `x${state.simSpeed}`);
  setText('cam-btn', state.cameraMode === 'front' ? '正面' : '斜め');

  setText('enemy-name', rep.name);
  const minD = Math.max(0, rep.baseScore - rep.scoreVariance + mobScoreBonus);
  const maxD = rep.baseScore + rep.scoreVariance + mobScoreBonus;
  setText('enemy-dmg-hint', `⚔${minD}-${maxD}`);
  setText('enemy-hp-num', `${state.enemyHp}/${state.enemyMaxHp}`);
  updateHpBar('enemy-hp-fill', 'enemy-hp-trail', state.enemyHp, state.enemyMaxHp, lastEnemyHp);
  lastEnemyHp = state.enemyHp;

  const mobChips = document.getElementById('mob-chips');
  if (mobChips) {
    const dead = state.enemyHp <= 0;
    mobChips.innerHTML = battle.mobs
      .map(
        (m) =>
          `<span class="mob-chip ${dead ? 'dead' : ''}">${escapeHtml(m.name)} <b>${escapeHtml(m.shortEffect)}</b></span>`,
      )
      .join('');
  }

  // 敵ターンのスリム通知
  const enemyChip = document.getElementById('enemy-turn-chip');
  const windupBar = document.getElementById('enemy-windup-bar');
  if (enemyChip) {
    if (state.phase === 'ENEMY_WINDUP') {
      enemyChip.classList.remove('hidden');
      windupBar?.classList.remove('hidden');
      setText('enemy-turn-text', `${rep.name} の攻撃準備…`);
    } else if (state.phase === 'ENEMY_THROWING') {
      enemyChip.classList.remove('hidden');
      windupBar?.classList.add('hidden');
      setText('enemy-turn-text', `${rep.name} の一撃！`);
    } else {
      enemyChip.classList.add('hidden');
    }
  }

  // 直近結果コンパクトピル
  const lastPill = document.getElementById('last-result-pill');
  if (lastPill) {
    if (state.lastPlayerResult) {
      const r = state.lastPlayerResult;
      lastPill.classList.remove('hidden');
      lastPill.innerHTML = `<strong>${escapeHtml(r.yaku.yakuName)}</strong> ${r.finalDamage}dmg <span class="tiny-basis">${escapeHtml(r.yaku.basisText.split('|')[0]?.trim() ?? '')}</span>`;
    } else {
      lastPill.classList.add('hidden');
    }
  }

  // 弾道プリセット選択状態
  const loftButtons = rootEl.querySelectorAll<HTMLButtonElement>('button[data-action="loft"]');
  loftButtons.forEach((btn) => {
    const p = btn.dataset.loft as LoftPreset;
    btn.classList.toggle('active', p === state.loftPreset);
    btn.disabled = !isAiming;
  });

  const throwBtn = document.getElementById('quick-throw-btn') as HTMLButtonElement | null;
  if (throwBtn) throwBtn.disabled = !isAiming;

  // 味方HP・呼吸ゲージ（必殺技）・バフ
  setText('player-hp-num', `${state.playerHp}/${state.playerMaxHp}`);
  updateHpBar('player-hp-fill', 'player-hp-trail', state.playerHp, state.playerMaxHp, lastPlayerHp);
  lastPlayerHp = state.playerHp;

  const ultRow = document.getElementById('ultimate-row');
  if (ultRow) {
    const curFan = FANS[controller.getCurrentDeckSlot().fanId];
    const ultPct = pct(state.ultimateGauge, state.ultimateMaxGauge);
    if (state.buffs.ultimateActive) {
      ultRow.innerHTML = `<div class="ult-active-pill">🔥 奥義発動中：${escapeHtml(state.buffs.ultimateName)}（投擲！）</div>`;
    } else if (controller.canActivateUltimate()) {
      ultRow.innerHTML = `<button type="button" class="ult-fire-btn" data-action="use-ultimate">🔥 奥義発動！ ${escapeHtml(curFan.ultimate.name)}</button>`;
    } else {
      ultRow.innerHTML = `
        <div class="ult-gauge-wrap">
          <span class="ult-gauge-label">呼吸 ${ultPct}%</span>
          <div class="ult-bar-outer"><div class="ult-bar-fill ${ultPct >= 100 ? 'full' : ''}" style="width:${ultPct}%"></div></div>
          <span class="ult-next-name">奥義: ${escapeHtml(curFan.ultimate.name)}</span>
        </div>
      `;
    }
  }

  const buffsEl = document.getElementById('player-buffs');
  if (buffsEl) {
    const pills: string[] = [];
    if (state.buffs.defenseReduction > 0) {
      pills.push(`<span class="b-pill def">防御-${Math.round(state.buffs.defenseReduction * 100)}%</span>`);
    }
    if (state.buffs.throwDamageMultiplier > 1) {
      pills.push(`<span class="b-pill dmg">威力×${state.buffs.throwDamageMultiplier.toFixed(1)}</span>`);
    }
    if (state.buffs.calmWindActive) {
      pills.push(`<span class="b-pill wind">無風+${state.buffs.flatHitBonus}</span>`);
    }
    buffsEl.innerHTML = pills.join('');
  }

  // 下部3本ドック
  const dockEl = document.getElementById('deck-dock');
  if (dockEl) {
    dockEl.innerHTML = state.deck
      .map((slot) => {
        const f = FANS[slot.fanId];
        const isCurrent = slot.slotIndex === state.currentDeckIndex;
        const canUse = controller.canActivateSkill(slot.slotIndex);
        let btnText = '';
        if (!isCurrent) btnText = slot.remainingCooldown > 0 ? `${slot.remainingCooldown}T` : '待機';
        else if (state.skillUsedThisTurn) btnText = '済';
        else if (slot.remainingCooldown > 0) btnText = `あと${slot.remainingCooldown}T`;
        else if (!isAiming) btnText = '待';
        else btnText = `⚡${f.skill.name}`;

        return `
          <div class="dock-card ${isCurrent ? 'current' : ''} ${canUse ? 'skill-ok' : ''}" style="--fan-c:${f.color};--fan-a:${f.accentColor}">
            <div class="dock-top">
              <span class="dock-order">${isCurrent ? 'NOW' : slot.slotIndex + 1}</span>
              ${fanMiniIcon(slot.fanId)}
              <span class="dock-trait">${escapeHtml(f.shortTrait)}</span>
            </div>
            <div class="dock-name">${escapeHtml(f.name)}</div>
            <button
              type="button"
              class="dock-skill-btn ${canUse ? 'ready' : ''}"
              data-action="use-skill"
              data-slot="${slot.slotIndex}"
              ${canUse ? '' : 'disabled'}
            >${escapeHtml(btnText)}</button>
          </div>
        `;
      })
      .join('');
  }

  // 演出イベント発火（重複発火防止）
  if (state.fxEvent && state.fxEvent.id !== lastFxId) {
    lastFxId = state.fxEvent.id;
    triggerUiFx(state.fxEvent);
  }

  // 勝敗オーバーレイ
  const overlay = document.getElementById('end-overlay');
  if (overlay) {
    if (state.phase === 'VICTORY' || state.phase === 'DEFEAT') {
      overlay.classList.remove('hidden');
      setText('end-kicker', state.phase === 'VICTORY' ? 'QUEST CLEAR' : 'GAME OVER');
      setText('end-title', state.phase === 'VICTORY' ? 'STAGE 勝利！' : '敗北…');
      setText(
        'end-summary',
        state.phase === 'VICTORY'
          ? `全${BATTLES.length}ステージ制覇！（残りHP ${state.playerHp}・${state.turnNumber}T）`
          : `${rep.name} に敗北（${state.turnNumber}T）`,
      );
    } else {
      overlay.classList.add('hidden');
    }
  }
}

function handleStateChange(state: GameState): void {
  if (state.screen === 'LOADOUT') {
    lastScreen = 'LOADOUT';
    renderLoadout();
    return;
  }

  if (lastScreen !== 'BATTLE') {
    lastScreen = 'BATTLE';
    lastFxId = state.fxEvent?.id ?? 0;
    buildBattleShell();
  }
  updateBattleDOM(state);
}

rootEl.addEventListener('click', (e) => {
  const target = (e.target as HTMLElement | null)?.closest('button[data-action]') as HTMLButtonElement | null;
  if (!target || target.disabled) return;

  const action = target.dataset.action;
  switch (action) {
    case 'select-slot': {
      const slot = Number(target.dataset.slot);
      if (!Number.isNaN(slot)) {
        activeLoadoutSlot = slot;
        renderLoadout();
      }
      break;
    }
    case 'pick-fan': {
      const fanId = target.dataset.fan as FanId | undefined;
      if (fanId) {
        controller.setDeckSlot(activeLoadoutSlot, fanId);
        renderLoadout();
      }
      break;
    }
    case 'start-quest':
      controller.startQuest();
      break;
    case 'back-loadout':
      controller.returnToLoadout();
      break;
    case 'retry':
      controller.retryQuest();
      break;
    case 'throw':
      controller.throwFan();
      break;
    case 'loft': {
      const loft = target.dataset.loft as LoftPreset | undefined;
      if (loft) controller.setLoftPreset(loft);
      break;
    }
    case 'toggle-cam':
      controller.toggleCameraMode();
      break;
    case 'toggle-speed':
      controller.toggleSimSpeed();
      break;
    case 'use-skill': {
      const slot = Number(target.dataset.slot);
      if (!Number.isNaN(slot)) controller.activateSkill(slot);
      break;
    }
    case 'use-ultimate':
      controller.activateUltimate();
      break;
  }
});

window.addEventListener('keydown', (e) => {
  if (e.code !== 'Space') return;
  const s = controller.getState();
  if (s.screen === 'BATTLE' && s.phase === 'PLAYER_AIM') {
    e.preventDefault();
    controller.throwFan();
  }
});

function renderLoop(nowMs: number): void {
  controller.tickFrame(nowMs);
  const s = controller.getState();
  if (s.screen === 'BATTLE') {
    controller.physics.render({
      aim: s.aim,
      fanId: controller.getCurrentDeckSlot().fanId,
      effectiveWind: s.effectiveWind,
      calmWindActive: s.buffs.calmWindActive,
      showAimArrow: s.phase === 'PLAYER_AIM',
      isSimulating: s.phase === 'PLAYER_SIMULATING',
      isResultPhase: s.phase === 'PLAYER_RESULT' || s.phase === 'BATTLE_CLEAR' || s.phase === 'VICTORY',
      isEnemyWindup: s.phase === 'ENEMY_WINDUP',
      isEnemyThrowing: s.phase === 'ENEMY_THROWING',
      isEnemyResult: s.phase === 'ENEMY_RESULT',
      enemyWindupProgress: s.enemyWindupProgress,
      cameraMode: s.cameraMode,
      ultimateElement: s.buffs.ultimateElement,
    });
    if (s.phase === 'ENEMY_WINDUP') {
      const f = document.getElementById('enemy-windup-fill');
      if (f) f.style.width = `${Math.round(s.enemyWindupProgress * 100)}%`;
    }
  }
  rafId = window.requestAnimationFrame(renderLoop);
}

controller.subscribe(handleStateChange);
rafId = window.requestAnimationFrame(renderLoop);

window.addEventListener('beforeunload', () => {
  if (rafId !== null) window.cancelAnimationFrame(rafId);
  if (fxTimer !== null) window.clearTimeout(fxTimer);
  if (dmgTimer !== null) window.clearTimeout(dmgTimer);
  if (skillTimer !== null) window.clearTimeout(skillTimer);
  if (ultTimer !== null) window.clearTimeout(ultTimer);
  controller.destroy();
});
