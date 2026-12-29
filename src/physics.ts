import * as CANNON from 'cannon-es';
import * as THREE from 'three';
import { DURATIONS_MS, FAN_IDS, FANS, FX_CONFIG, PHYSICS_CONFIG, ULTIMATE_CONFIG } from './config';
import type {
  AimState,
  BattleConfig,
  CameraMode,
  FanId,
  FanPatternStyle,
  MobVisualKind,
  RepVisualKind,
  SkillType,
  UltimateElement,
  WindVec,
  YakuEvaluation,
  YakuTier,
} from './types';
import { evaluateYaku } from './yaku';

const DEG_TO_RAD = Math.PI / 180;
const MS_PER_SEC = 1000;
const BASE_FRAME_RATE = PHYSICS_CONFIG.baseFrameRate;
const FRAME_DT_SEC = 1 / BASE_FRAME_RATE;
const SUBSTEP_DT_SEC = FRAME_DT_SEC / PHYSICS_CONFIG.fixedSubsteps;
const SUBSTEP_DT_MS = SUBSTEP_DT_SEC * MS_PER_SEC;
const WORLD_UP = new CANNON.Vec3(0, 1, 0);

export interface BoardRenderState {
  aim: AimState;
  fanId: FanId;
  effectiveWind: WindVec;
  calmWindActive: boolean;
  showAimArrow: boolean;
  isSimulating: boolean;
  isResultPhase: boolean;
  isEnemyWindup: boolean;
  isEnemyThrowing: boolean;
  isEnemyResult: boolean;
  enemyWindupProgress: number;
  cameraMode: CameraMode;
  ultimateElement?: UltimateElement | null;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function getFanMinY(body: CANNON.Body): number {
  let minY = Infinity;
  const local = new CANNON.Vec3();
  const rotated = new CANNON.Vec3();
  for (let i = 0; i < body.shapes.length; i++) {
    const s = body.shapes[i];
    if (!(s instanceof CANNON.Box)) continue;
    const off = body.shapeOffsets[i];
    const ori = body.shapeOrientations[i];
    const { x: hx, y: hy, z: hz } = s.halfExtents;
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        for (const sz of [-1, 1]) {
          local.set(sx * hx, sy * hy, sz * hz);
          ori.vmult(local, local);
          local.vadd(off, local);
          body.quaternion.vmult(local, rotated);
          const wy = rotated.y + body.position.y;
          if (wy < minY) minY = wy;
        }
      }
    }
  }
  return minY;
}

// --- 2Dアニメ・トゥーン調 CanvasTexture & アウトライン生成 ---

const INK = '#1a1122';

function createToonGradientMap(): THREE.DataTexture {
  const data = new Uint8Array([
    138, 138, 138, 255,
    210, 210, 210, 255,
    255, 255, 255, 255,
  ]);
  const tex = new THREE.DataTexture(data, 3, 1, THREE.RGBAFormat);
  tex.minFilter = THREE.NearestFilter;
  tex.magFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

function addToonOutline(
  mesh: THREE.Mesh,
  sx: number,
  sy: number = sx,
  sz: number = sx,
  color = 0x23171b,
): THREE.Mesh {
  const outlineMat = new THREE.MeshBasicMaterial({ color, side: THREE.BackSide });
  const outline = new THREE.Mesh(mesh.geometry, outlineMat);
  outline.scale.set(sx, sy, sz);
  mesh.add(outline);
  return outline;
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

function createArenaStoneTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 512);
  ctx.fillStyle = '#2c344d';
  ctx.fillRect(0, 0, 512, 512);

  // 夜空に映える藍鼠色の石畳タイル
  const tile = 128;
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      const alt = (row + col) % 2 === 0;
      ctx.fillStyle = alt ? '#37415e' : '#2c344d';
      ctx.fillRect(col * tile, row * tile, tile, tile);
      // 上端ハイライト（月光の反射・2Dセル調）
      ctx.fillStyle = alt ? 'rgba(226,232,240,0.18)' : 'rgba(192,132,252,0.12)';
      ctx.fillRect(col * tile + 4, row * tile + 4, tile - 8, 12);
      // 目地
      ctx.strokeStyle = '#181e33';
      ctx.lineWidth = 6;
      ctx.strokeRect(col * tile + 2, row * tile + 2, tile - 4, tile - 4);
    }
  }

  // 外枠アクセント
  ctx.strokeStyle = '#475569';
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, 506, 506);

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(5, 5);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createMagicCircleTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 512);
  ctx.clearRect(0, 0, 512, 512);

  const cx = 256;
  const cy = 256;
  // 藤紫と金の除鬼陣ベース光
  const rad = ctx.createRadialGradient(cx, cy, 40, cx, cy, 240);
  rad.addColorStop(0, 'rgba(192, 132, 252, 0.72)');
  rad.addColorStop(0.55, 'rgba(126, 34, 206, 0.36)');
  rad.addColorStop(1, 'rgba(30, 27, 75, 0)');
  ctx.fillStyle = rad;
  ctx.beginPath();
  ctx.arc(cx, cy, 240, 0, Math.PI * 2);
  ctx.fill();

  // 金と藤紫の二重リング
  ctx.strokeStyle = '#fde047';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.arc(cx, cy, 212, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = '#c084fc';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.arc(cx, cy, 180, 0, Math.PI * 2);
  ctx.stroke();

  // 八芒星の結界幾何ライン
  ctx.strokeStyle = '#f5d0fe';
  ctx.lineWidth = 5;
  for (let offset = 0; offset < 2; offset++) {
    ctx.beginPath();
    for (let i = 0; i < 4; i++) {
      const a = (i / 4) * Math.PI * 2 + (offset * Math.PI) / 4;
      const x = cx + Math.cos(a) * 176;
      const y = cy + Math.sin(a) * 176;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.stroke();
  }

  // 外周の藤花弁オーブ
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    ctx.fillStyle = i % 2 === 0 ? '#fde047' : '#e879f9';
    ctx.beginPath();
    ctx.arc(cx + Math.cos(a) * 196, cy + Math.sin(a) * 196, i % 2 === 0 ? 8 : 6, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function drawWisteriaCluster(
  ctx: CanvasRenderingContext2D,
  x: number,
  topY: number,
  length: number,
  scale = 1,
): void {
  ctx.save();
  const rows = Math.max(4, Math.floor(length / (20 * scale)));
  // 房の茎
  ctx.strokeStyle = '#1e1b4b';
  ctx.lineWidth = 4 * scale;
  ctx.beginPath();
  ctx.moveTo(x, topY);
  ctx.lineTo(x, topY + length);
  ctx.stroke();
  for (let i = 0; i < rows; i++) {
    const t = i / rows;
    const py = topY + i * 20 * scale + 10 * scale;
    const spread = (1 - t * 0.72) * 26 * scale;
    const col = i < rows * 0.35 ? '#7e22ce' : i < rows * 0.7 ? '#a855f7' : '#e879f9';
    const hi = i < rows * 0.35 ? '#c084fc' : '#f5d0fe';
    for (const dx of [-spread * 0.65, 0, spread * 0.65]) {
      const r = (13 - t * 4.5) * scale;
      ctx.fillStyle = col;
      ctx.strokeStyle = INK;
      ctx.lineWidth = 2.5 * scale;
      ctx.beginPath();
      ctx.ellipse(x + dx, py, r * 0.9, r * 1.15, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = hi;
      ctx.beginPath();
      ctx.arc(x + dx - r * 0.25, py - r * 0.25, r * 0.32, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

function createFantasySkyBackdropTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(1024, 512);
  // 満月と藤の夜空グラデーション
  const sky = ctx.createLinearGradient(0, 0, 0, 440);
  sky.addColorStop(0, '#0a0e24');
  sky.addColorStop(0.48, '#1b1e3b');
  sky.addColorStop(1, '#312e81');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 1024, 512);

  // きらめく夜空の星
  for (let i = 0; i < 42; i++) {
    const sx = ((i * 197 + 53) % 980) + 22;
    const sy = ((i * 89 + 19) % 210) + 12;
    const sr = i % 5 === 0 ? 3.4 : 2.0;
    ctx.fillStyle = i % 3 === 0 ? '#fef08a' : '#e0f2fe';
    ctx.beginPath();
    ctx.arc(sx, sy, sr, 0, Math.PI * 2);
    ctx.fill();
  }

  // 巨大な黄金の満月（オーラ付き）
  const mx = 512;
  const my = 162;
  const moonHalo = ctx.createRadialGradient(mx, my, 48, mx, my, 195);
  moonHalo.addColorStop(0, 'rgba(254, 240, 138, 0.85)');
  moonHalo.addColorStop(0.45, 'rgba(250, 204, 21, 0.28)');
  moonHalo.addColorStop(1, 'rgba(192, 132, 252, 0)');
  ctx.fillStyle = moonHalo;
  ctx.beginPath();
  ctx.arc(mx, my, 195, 0, Math.PI * 2);
  ctx.fill();

  const moonCore = ctx.createRadialGradient(mx - 18, my - 18, 12, mx, my, 98);
  moonCore.addColorStop(0, '#fffef0');
  moonCore.addColorStop(0.7, '#fef08a');
  moonCore.addColorStop(1, '#facc15');
  ctx.fillStyle = moonCore;
  ctx.strokeStyle = '#fde68a';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(mx, my, 96, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  // たなびく夜雲
  ctx.fillStyle = 'rgba(49, 46, 129, 0.72)';
  for (const [cx, cy, cw, ch] of [
    [220, 145, 210, 26],
    [820, 128, 220, 28],
    [600, 215, 190, 22],
  ]) {
    ctx.beginPath();
    ctx.roundRect(cx - cw / 2, cy - ch / 2, cw, ch, ch / 2);
    ctx.fill();
  }

  // 遠景の暗い山並み
  ctx.fillStyle = '#1e1b4b';
  ctx.beginPath();
  ctx.moveTo(0, 390);
  ctx.quadraticCurveTo(170, 225, 355, 345);
  ctx.quadraticCurveTo(512, 250, 685, 345);
  ctx.quadraticCurveTo(860, 215, 1024, 350);
  ctx.lineTo(1024, 512);
  ctx.lineTo(0, 512);
  ctx.closePath();
  ctx.fill();

  // 遠景の楼閣シルエット（左右2棟＋中央の低い回廊）
  ctx.fillStyle = '#141129';
  ctx.strokeStyle = '#3b0764';
  ctx.lineWidth = 4;
  for (const [px, py, pw, ph] of [
    [138, 274, 88, 130],
    [800, 266, 94, 138],
  ]) {
    ctx.fillRect(px, py, pw, ph);
    // 三重の反り屋根シルエット
    for (let tier = 0; tier < 3; tier++) {
      const ry = py + tier * 36;
      const rw = pw + 48 - tier * 14;
      const rx = px + pw / 2;
      ctx.beginPath();
      ctx.moveTo(rx - rw / 2, ry + 12);
      ctx.quadraticCurveTo(rx, ry - 18, rx + rw / 2, ry + 12);
      ctx.lineTo(rx + rw * 0.36, ry + 20);
      ctx.lineTo(rx - rw * 0.36, ry + 20);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    // 障子窓の微かな琥珀光
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(px + pw / 2 - 12, py + 48, 24, 20);
    ctx.fillStyle = '#141129';
  }

  // 下部の石欄干・木回廊
  ctx.fillStyle = '#1f2340';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 8;
  ctx.fillRect(0, 384, 1024, 128);
  ctx.strokeRect(0, 384, 1024, 128);
  ctx.fillStyle = '#7f1d1d';
  ctx.fillRect(0, 384, 1024, 18);
  ctx.strokeRect(0, 384, 1024, 18);

  // 朱塗りの柱と金紋垂れ幕
  for (const bx of [190, 834]) {
    ctx.fillStyle = '#991b1b';
    ctx.strokeStyle = '#fde047';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(bx - 34, 396);
    ctx.lineTo(bx + 34, 396);
    ctx.lineTo(bx + 34, 474);
    ctx.lineTo(bx, 502);
    ctx.lineTo(bx - 34, 474);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  // 画面上部・両脇に垂れ下がる鮮やかな藤の花房（2Dベクター）
  const clusters: Array<[number, number, number, number]> = [
    [36, -6, 210, 1.05],
    [94, -8, 165, 0.9],
    [152, -4, 195, 0.95],
    [224, -10, 128, 0.78],
    [292, -12, 102, 0.72],
    [734, -12, 106, 0.72],
    [802, -10, 134, 0.8],
    [872, -4, 198, 0.96],
    [932, -8, 172, 0.92],
    [988, -6, 214, 1.05],
  ];
  for (const [fx, fy, flen, fscale] of clusters) {
    drawWisteriaCluster(ctx, fx, fy, flen, fscale);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createColosseumWallTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256, 512);
  // 夜空〜藍グラデ
  const sky = ctx.createLinearGradient(0, 0, 0, 340);
  sky.addColorStop(0, '#0f1229');
  sky.addColorStop(1, '#2a2654');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 256, 340);

  // 下部の石垣・腰壁
  ctx.fillStyle = '#2c344d';
  ctx.fillRect(0, 326, 256, 186);
  ctx.fillStyle = '#1e2438';
  ctx.fillRect(0, 424, 256, 88);

  // 濃い朱塗りの柱
  ctx.fillStyle = '#7f1d1d';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 8;
  ctx.fillRect(0, 0, 34, 512);
  ctx.strokeRect(0, 0, 34, 512);
  ctx.fillRect(222, 0, 34, 512);
  ctx.strokeRect(222, 0, 34, 512);

  // 上部の木梁
  ctx.fillStyle = '#451a03';
  ctx.fillRect(0, 0, 256, 48);
  ctx.strokeRect(0, 0, 256, 48);

  // 垂れ下がる藤の花房
  drawWisteriaCluster(ctx, 64, 42, 130, 0.72);
  drawWisteriaCluster(ctx, 194, 42, 118, 0.68);

  // 吊り灯籠（温かな琥珀の光）
  const lx = 128;
  const ly = 160;
  const glow = ctx.createRadialGradient(lx, ly, 12, lx, ly, 86);
  glow.addColorStop(0, 'rgba(253, 224, 71, 0.72)');
  glow.addColorStop(0.5, 'rgba(249, 115, 22, 0.25)');
  glow.addColorStop(1, 'rgba(249, 115, 22, 0)');
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(lx, ly, 86, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(lx, 48);
  ctx.lineTo(lx, 112);
  ctx.stroke();

  ctx.fillStyle = '#fef08a';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.roundRect(lx - 30, 118, 60, 86, 26);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = '#991b1b';
  ctx.fillRect(lx - 22, 110, 44, 14);
  ctx.strokeRect(lx - 22, 110, 44, 14);
  ctx.fillRect(lx - 20, 198, 40, 12);
  ctx.strokeRect(lx - 20, 198, 40, 12);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createPedestalSideTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256, 256);
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, '#334155');
  g.addColorStop(1, '#111827');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);

  // 黒鉄・石ブロック線
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(0, 86);
  ctx.lineTo(256, 86);
  ctx.moveTo(0, 172);
  ctx.lineTo(256, 172);
  ctx.stroke();

  // 太い黒枠＋黄金縁取り
  ctx.strokeStyle = INK;
  ctx.lineWidth = 14;
  ctx.strokeRect(7, 7, 242, 242);
  ctx.strokeStyle = '#facc15';
  ctx.lineWidth = 6;
  ctx.strokeRect(22, 22, 212, 212);

  // 発光する藤紫の菱形ルーン
  ctx.fillStyle = '#9333ea';
  ctx.strokeStyle = '#f5d0fe';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.moveTo(128, 56);
  ctx.lineTo(182, 128);
  ctx.lineTo(128, 200);
  ctx.lineTo(74, 128);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#fde047';
  ctx.beginPath();
  ctx.moveTo(128, 92);
  ctx.lineTo(154, 128);
  ctx.lineTo(128, 164);
  ctx.lineTo(102, 128);
  ctx.closePath();
  ctx.fill();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createPedestalTopTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(128, 128);
  ctx.fillStyle = '#7f1d1d';
  ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = '#facc15';
  ctx.lineWidth = 9;
  ctx.strokeRect(10, 10, 108, 108);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, 122, 122);
  ctx.fillStyle = '#e879f9';
  ctx.beginPath();
  ctx.arc(64, 64, 24, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createFanPaperTexture(
  style: FanPatternStyle,
  baseColor: string,
  accentColor: string,
  isEnemy = false,
): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 256);
  ctx.fillStyle = baseColor;
  ctx.fillRect(0, 0, 512, 256);

  if (isEnemy) {
    // 敵の血鬼術扇：深紅〜漆黒＋三日月血紋
    const g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, '#dc2626');
    g.addColorStop(0.5, '#7f1d1d');
    g.addColorStop(1, '#1c060c');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 512, 256);

    ctx.fillStyle = '#fca5a5';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(256, 136, 70, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#450a0a';
    ctx.beginPath();
    ctx.arc(286, 124, 58, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#f87171';
    ctx.lineWidth = 7;
    for (const dx of [-130, 130]) {
      ctx.beginPath();
      ctx.moveTo(256 + dx, 44);
      ctx.quadraticCurveTo(256 + dx * 1.4, 136, 256 + dx * 0.85, 224);
      ctx.stroke();
    }
  } else if (style === 'seigaiha') {
    // 水波の扇：緑×黒の市松模様＋蒼い波飛沫
    const cell = 64;
    for (let row = 0; row < 4; row++) {
      for (let col = 0; col < 8; col++) {
        ctx.fillStyle = (row + col) % 2 === 0 ? '#10b981' : '#111827';
        ctx.fillRect(col * cell, row * cell, cell, cell);
      }
    }
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    for (let x = 56; x <= 460; x += 128) {
      ctx.beginPath();
      ctx.moveTo(x - 52, 200);
      ctx.quadraticCurveTo(x, 60, x + 52, 168);
      ctx.stroke();
      ctx.strokeStyle = '#e0f2fe';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(x - 42, 184);
      ctx.quadraticCurveTo(x + 4, 86, x + 44, 160);
      ctx.stroke();
      ctx.strokeStyle = '#38bdf8';
      ctx.lineWidth = 10;
    }
  } else if (style === 'gold_leaf') {
    // 岩鉄の重扇：深緑×黄金の数珠・菱鉄模様
    const g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, '#166534');
    g.addColorStop(0.55, '#14532d');
    g.addColorStop(1, '#052e16');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 512, 256);

    ctx.strokeStyle = accentColor;
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(0, 128);
    ctx.lineTo(512, 128);
    ctx.stroke();
    for (const [bx, by, br] of [
      [88, 128, 30],
      [172, 128, 36],
      [256, 128, 44],
      [340, 128, 36],
      [424, 128, 30],
    ]) {
      ctx.fillStyle = accentColor;
      ctx.strokeStyle = INK;
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(bx, by, br, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#fef9c3';
      ctx.beginPath();
      ctx.arc(bx - br * 0.25, by - br * 0.25, br * 0.28, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (style === 'wakakusa') {
    // 雷閃の軽扇：山吹橙〜黄グラデ＋白の鱗三角＋稲妻ライン
    const g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, '#fef08a');
    g.addColorStop(0.55, '#f59e0b');
    g.addColorStop(1, '#d97706');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 512, 256);

    ctx.fillStyle = '#ffffff';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 3;
    for (let row = 0; row < 3; row++) {
      const y = 62 + row * 72;
      const offset = row % 2 === 0 ? 0 : 48;
      for (let x = offset - 24; x < 536; x += 96) {
        ctx.beginPath();
        ctx.moveTo(x + 28, y - 28);
        ctx.lineTo(x + 56, y + 20);
        ctx.lineTo(x, y + 20);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }
    ctx.strokeStyle = '#fef9c3';
    ctx.lineWidth = 9;
    ctx.beginPath();
    ctx.moveTo(64, 56);
    ctx.lineTo(148, 124);
    ctx.lineTo(116, 136);
    ctx.lineTo(220, 204);
    ctx.moveTo(310, 52);
    ctx.lineTo(392, 118);
    ctx.lineTo(360, 134);
    ctx.lineTo(462, 206);
    ctx.stroke();
  } else {
    // 烈火の扇：白→黄金→真紅の燃え上がる炎模様
    const g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, '#fefce8');
    g.addColorStop(0.32, '#fde047');
    g.addColorStop(0.68, '#f97316');
    g.addColorStop(1, '#dc2626');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 512, 256);

    ctx.fillStyle = '#dc2626';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(0, 256);
    for (let x = 0; x <= 512; x += 64) {
      ctx.quadraticCurveTo(x + 16, 70, x + 32, 148);
      ctx.quadraticCurveTo(x + 48, 42, x + 64, 256);
    }
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    ctx.moveTo(0, 256);
    for (let x = 0; x <= 512; x += 64) {
      ctx.quadraticCurveTo(x + 22, 138, x + 32, 194);
      ctx.quadraticCurveTo(x + 46, 128, x + 64, 256);
    }
    ctx.closePath();
    ctx.fill();
  }

  // 外縁の黒インク枠＋金トリム
  ctx.fillStyle = accentColor;
  ctx.fillRect(0, 0, 512, 20);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 12;
  ctx.strokeRect(6, 6, 500, 244);

  // くっきりプリーツ線
  const folds = PHYSICS_CONFIG.ogi.ribCount - 1;
  ctx.lineWidth = 4;
  for (let i = 1; i < folds; i++) {
    const x = (i / folds) * 512;
    ctx.strokeStyle = 'rgba(26,17,34,0.34)';
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, 256);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createFoldingFanMesh(
  paperTexture: THREE.CanvasTexture,
  accentColor: string,
  darkFrame: boolean,
  toonMap: THREE.DataTexture,
): THREE.Group {
  const group = new THREE.Group();
  const ogiCfg = PHYSICS_CONFIG.ogi;
  const span = ogiCfg.visualSpanRad;
  const halfSpan = span * 0.5;
  const rOut = ogiCfg.visualOuterRadius;
  const rIn = ogiCfg.visualInnerRadius;
  const pivotZ = ogiCfg.visualPivotZ;
  const segs = 24;

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segs; i++) {
    const u = i / segs;
    const angle = -halfSpan + u * span;
    const pleat = (i % 2 === 0 ? 1 : -1) * 0.022;
    const sinA = Math.sin(angle);
    const cosA = Math.cos(angle);

    positions.push(sinA * rIn, pleat * 0.4, pivotZ - cosA * rIn);
    uvs.push(u, 0);
    positions.push(sinA * rOut, pleat, pivotZ - cosA * rOut);
    uvs.push(u, 1);
  }

  for (let i = 0; i < segs; i++) {
    const a = i * 2;
    const b = a + 1;
    const c = a + 2;
    const d = a + 3;
    indices.push(a, b, c, c, b, d);
  }

  const paperGeo = new THREE.BufferGeometry();
  paperGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  paperGeo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  paperGeo.setIndex(indices);
  paperGeo.computeVertexNormals();

  const paperMat = new THREE.MeshToonMaterial({
    map: paperTexture,
    gradientMap: toonMap,
    side: THREE.DoubleSide,
  });
  const paperMesh = new THREE.Mesh(paperGeo, paperMat);
  paperMesh.castShadow = true;
  paperMesh.receiveShadow = true;
  group.add(paperMesh);

  // 竹骨（放射状・太め黒縁）
  const ribMat = new THREE.MeshToonMaterial({
    color: darkFrame ? 0x261d24 : 0x7c4520,
    gradientMap: toonMap,
  });
  const ribCount = ogiCfg.ribCount;
  for (let i = 0; i < ribCount; i++) {
    const u = i / (ribCount - 1);
    const angle = -halfSpan + u * span;
    const isOuter = i === 0 || i === ribCount - 1;
    const ribLen = rOut * (isOuter ? 1.03 : 0.96);
    const ribGeo = new THREE.BoxGeometry(isOuter ? 0.07 : 0.032, isOuter ? 0.075 : 0.04, ribLen);
    const rib = new THREE.Mesh(ribGeo, ribMat);
    rib.position.set(
      Math.sin(angle) * (ribLen * 0.5),
      isOuter ? 0 : -0.02,
      pivotZ - Math.cos(angle) * (ribLen * 0.5),
    );
    rib.rotation.y = -angle;
    rib.castShadow = true;
    if (isOuter) addToonOutline(rib, 1.35, 1.3, 1.02);
    group.add(rib);
  }

  // 外周黒インクのアーチ縁取り
  const rimPts: THREE.Vector3[] = [];
  for (let i = 0; i <= segs; i++) {
    const a = -halfSpan + (i / segs) * span;
    rimPts.push(new THREE.Vector3(Math.sin(a) * (rOut + 0.02), 0, pivotZ - Math.cos(a) * (rOut + 0.02)));
  }
  const rimGeo = new THREE.TubeGeometry(new THREE.CatmullRomCurve3(rimPts), 24, 0.042, 6, false);
  const rimMesh = new THREE.Mesh(rimGeo, new THREE.MeshBasicMaterial({ color: 0x23171b }));
  group.add(rimMesh);

  // 要（金色の留め具＋黒縁）
  const pivotMat = new THREE.MeshToonMaterial({ color: new THREE.Color(accentColor), gradientMap: toonMap });
  const pivot = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.1, 0.11, 14), pivotMat);
  pivot.position.set(0, 0, pivotZ);
  addToonOutline(pivot, 1.24, 1.15, 1.24);
  group.add(pivot);

  return group;
}

function createChoMesh(toonMap: THREE.DataTexture): THREE.Group {
  const group = new THREE.Group();
  const c = PHYSICS_CONFIG.cho;

  // 台座（藤紫＋黄金リング＋太め黒輪郭）
  const baseMat = new THREE.MeshToonMaterial({ color: 0x7e22ce, gradientMap: toonMap });
  const base = new THREE.Mesh(
    new THREE.CylinderGeometry(c.baseRadiusTop, c.baseRadiusBottom, c.baseHeight, 24),
    baseMat,
  );
  base.position.y = c.baseOffsetY;
  base.castShadow = true;
  base.receiveShadow = true;
  addToonOutline(base, 1.1, 1.1, 1.1);
  group.add(base);

  const bandMat = new THREE.MeshToonMaterial({ color: 0xfde047, gradientMap: toonMap });
  const band = new THREE.Mesh(
    new THREE.CylinderGeometry(c.baseRadiusTop + 0.016, c.baseRadiusBottom + 0.01, 0.068, 24),
    bandMat,
  );
  band.position.y = c.baseOffsetY - 0.01;
  group.add(band);

  // 蝶の翅型クリスタル的プレート（藤と蒼金のコラボ意匠）
  const shape = new THREE.Shape();
  shape.moveTo(0, -0.2);
  shape.quadraticCurveTo(0.28, -0.1, 0.28, 0.14);
  shape.quadraticCurveTo(0.16, 0.3, 0, 0.12);
  shape.quadraticCurveTo(-0.16, 0.3, -0.28, 0.14);
  shape.quadraticCurveTo(-0.28, -0.1, 0, -0.2);
  shape.closePath();

  const finGeo = new THREE.ExtrudeGeometry(shape, {
    depth: c.finDepth * 0.72,
    bevelEnabled: true,
    bevelThickness: 0.018,
    bevelSize: 0.015,
    bevelSegments: 2,
  });
  finGeo.center();

  const finMat = new THREE.MeshToonMaterial({ color: 0xe879f9, gradientMap: toonMap });
  const fin = new THREE.Mesh(finGeo, finMat);
  fin.position.y = c.finOffsetY;
  fin.castShadow = true;
  fin.receiveShadow = true;
  addToonOutline(fin, 1.12, 1.12, 1.28);
  group.add(fin);

  const accentGeo = new THREE.OctahedronGeometry(0.1, 0);
  const accentMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
  const gem = new THREE.Mesh(accentGeo, accentMat);
  gem.position.set(0, c.finOffsetY + 0.02, 0);
  gem.scale.set(0.85, 1.35, 0.65);
  group.add(gem);

  return group;
}

interface EnemyActor {
  root: THREE.Group;
  mesh: THREE.Mesh;
  basePositions: Float32Array;
  size: number;
  basePos: THREE.Vector3;
  phaseOffset: number;
  kind: RepVisualKind | MobVisualKind;
  material: THREE.MeshBasicMaterial;
  auraRing?: THREE.Mesh;
}

interface DeformParams {
  scaleX: number;
  scaleY: number;
  swayX: number;
  skewZ: number;
  waveAmp: number;
  wavePhase: number;
}

function deformSingleSprite(actor: EnemyActor, params: DeformParams): void {
  const posAttr = actor.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
  const arr = posAttr.array as Float32Array;
  const base = actor.basePositions;
  const invSize = 1 / actor.size;

  for (let i = 0; i < base.length; i += 3) {
    const bx = base[i];
    const by = base[i + 1];
    const bz = base[i + 2];
    const v = clamp(by * invSize, 0, 1); // 0=足元固定, 1=頭頂
    const v2 = v * v;
    const waveX = params.waveAmp > 0 ? Math.sin(params.wavePhase + v * 9.5) * params.waveAmp * v : 0;
    const waveY = params.waveAmp > 0 ? Math.cos(params.wavePhase * 1.15 + v * 7.5) * params.waveAmp * 0.4 * v : 0;
    arr[i] = bx * params.scaleX + params.swayX * v2 + waveX;
    arr[i + 1] = by * params.scaleY + waveY;
    arr[i + 2] = bz + params.skewZ * v2;
  }
  posAttr.needsUpdate = true;
}

interface BurstParticle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  life: number;
  maxLife: number;
  baseScale: number;
}

interface BeamRing {
  mesh: THREE.Mesh;
  startPos: THREE.Vector3;
  endPos: THREE.Vector3;
  elapsedMs: number;
  durationMs: number;
}

// --- 高精細2Dアニメ調ベクター立ち絵（非ピクセル・滑らかな主線＆セル塗り） ---

function strokeAndFill(ctx: CanvasRenderingContext2D, fill: string, lineWidth = 10): void {
  ctx.fillStyle = fill;
  ctx.strokeStyle = INK;
  ctx.lineWidth = lineWidth;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.fill();
  ctx.stroke();
}

function drawAnimeEye(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  rx: number,
  ry: number,
  irisColor: string,
  fierce = false,
): void {
  // 白目
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  ctx.strokeStyle = INK;
  ctx.lineWidth = 5;
  ctx.stroke();
  // 瞳
  ctx.beginPath();
  ctx.ellipse(x, y + 2, rx * 0.58, ry * 0.72, 0, 0, Math.PI * 2);
  ctx.fillStyle = irisColor;
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y + 2, rx * 0.3, 0, Math.PI * 2);
  ctx.fillStyle = '#181018';
  ctx.fill();
  // ハイライト
  ctx.beginPath();
  ctx.arc(x - rx * 0.22, y - ry * 0.22, rx * 0.22, 0, Math.PI * 2);
  ctx.fillStyle = '#ffffff';
  ctx.fill();
  // 上まつげライン
  ctx.strokeStyle = INK;
  ctx.lineWidth = fierce ? 9 : 7;
  ctx.beginPath();
  ctx.arc(x, y - 1, rx * 1.05, Math.PI * 1.1, Math.PI * 1.9);
  ctx.stroke();
}

function createCharacterBodyTexture(kind: RepVisualKind | MobVisualKind): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(640, 640);
  ctx.clearRect(0, 0, 640, 640);

  const drawSparkle = (sx: number, sy: number, r: number, color: string) => {
    ctx.save();
    ctx.translate(sx, sy);
    ctx.beginPath();
    ctx.moveTo(0, -r);
    ctx.quadraticCurveTo(0, 0, r, 0);
    ctx.quadraticCurveTo(0, 0, 0, r);
    ctx.quadraticCurveTo(0, 0, -r, 0);
    ctx.quadraticCurveTo(0, 0, 0, -r);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 4;
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  };

  if (kind === 'noble') {
    // 傀儡の鬼（青白の肌・赤い血鬼術糸・深紅羽織・鋭い瞳と牙を1枚絵に統合）
    // 背後の血鬼術の赤い糸網
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 5;
    for (const [x1, y1, x2, y2] of [
      [54, 150, 586, 480],
      [74, 490, 566, 130],
      [110, 84, 530, 560],
      [52, 320, 588, 290],
    ]) {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
    ctx.strokeStyle = '#fca5a5';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(320, 320, 210, 0, Math.PI * 2);
    ctx.stroke();

    // 裾の広がった黒〜深紅の鬼着物・羽織
    ctx.beginPath();
    ctx.moveTo(156, 304);
    ctx.lineTo(84, 584);
    ctx.lineTo(556, 584);
    ctx.lineTo(484, 304);
    ctx.closePath();
    strokeAndFill(ctx, '#1e1b2e', 14);

    // 羽織の深紅裏地と菱紋
    ctx.beginPath();
    ctx.moveTo(222, 314);
    ctx.lineTo(156, 584);
    ctx.lineTo(484, 584);
    ctx.lineTo(418, 314);
    ctx.closePath();
    strokeAndFill(ctx, '#7f1d1d', 10);
    ctx.strokeStyle = '#f87171';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(188, 520);
    ctx.lineTo(240, 486);
    ctx.lineTo(292, 520);
    ctx.lineTo(348, 486);
    ctx.lineTo(400, 520);
    ctx.lineTo(452, 486);
    ctx.stroke();

    // 帯
    ctx.beginPath();
    ctx.roundRect(210, 412, 220, 42, 10);
    strokeAndFill(ctx, '#dc2626', 10);
    ctx.beginPath();
    ctx.moveTo(260, 314);
    ctx.lineTo(320, 414);
    ctx.lineTo(380, 314);
    ctx.closePath();
    strokeAndFill(ctx, '#e2e8f0', 9);

    // 一体ポーズの袖＋白い両手（赤い糸を操る手つき）
    ctx.beginPath();
    ctx.ellipse(144, 410, 56, 36, -0.45, 0, Math.PI * 2);
    strokeAndFill(ctx, '#1e1b2e', 12);
    ctx.beginPath();
    ctx.arc(108, 392, 28, 0, Math.PI * 2);
    strokeAndFill(ctx, '#e2e8f0', 10);
    ctx.beginPath();
    ctx.ellipse(494, 372, 58, 36, 0.55, 0, Math.PI * 2);
    strokeAndFill(ctx, '#1e1b2e', 12);
    ctx.beginPath();
    ctx.arc(528, 344, 28, 0, Math.PI * 2);
    strokeAndFill(ctx, '#e2e8f0', 10);

    // 後ろ髪（蒼白〜薄灰のトゲ髪）
    ctx.beginPath();
    ctx.moveTo(192, 284);
    ctx.lineTo(154, 232);
    ctx.lineTo(186, 174);
    ctx.lineTo(222, 114);
    ctx.lineTo(320, 82);
    ctx.lineTo(418, 114);
    ctx.lineTo(454, 174);
    ctx.lineTo(486, 232);
    ctx.lineTo(448, 284);
    ctx.closePath();
    strokeAndFill(ctx, '#cbd5e1', 13);

    // 青白い鬼の顔
    ctx.beginPath();
    ctx.ellipse(320, 236, 108, 104, 0, 0, Math.PI * 2);
    strokeAndFill(ctx, '#f1f5f9', 14);

    // 額の赤い蜘蛛点紋様
    ctx.fillStyle = '#dc2626';
    ctx.beginPath();
    ctx.arc(320, 174, 12, 0, Math.PI * 2);
    ctx.arc(282, 192, 7, 0, Math.PI * 2);
    ctx.arc(358, 192, 7, 0, Math.PI * 2);
    ctx.fill();

    // 鋭い前髪
    ctx.beginPath();
    ctx.moveTo(206, 224);
    ctx.lineTo(240, 146);
    ctx.lineTo(276, 198);
    ctx.lineTo(320, 126);
    ctx.lineTo(366, 200);
    ctx.lineTo(400, 146);
    ctx.lineTo(434, 224);
    ctx.quadraticCurveTo(396, 122, 320, 92);
    ctx.quadraticCurveTo(244, 122, 206, 224);
    ctx.closePath();
    strokeAndFill(ctx, '#e2e8f0', 11);

    // 深紅の鋭い瞳（縦スリット風）
    drawAnimeEye(ctx, 270, 240, 26, 22, '#dc2626', true);
    drawAnimeEye(ctx, 370, 240, 26, 22, '#dc2626', true);
    ctx.fillStyle = '#fef08a';
    ctx.fillRect(267, 228, 6, 26);
    ctx.fillRect(367, 228, 6, 26);

    // 冷たい笑み＋牙
    ctx.beginPath();
    ctx.moveTo(282, 294);
    ctx.quadraticCurveTo(320, 316, 358, 294);
    ctx.strokeStyle = INK;
    ctx.lineWidth = 8;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(294, 299);
    ctx.lineTo(302, 314);
    ctx.lineTo(310, 302);
    ctx.moveTo(330, 302);
    ctx.lineTo(338, 314);
    ctx.lineTo(346, 299);
    ctx.closePath();
    strokeAndFill(ctx, '#ffffff', 4);
    drawSparkle(538, 180, 20, '#ef4444');
    drawSparkle(102, 210, 18, '#fca5a5');
  } else if (kind === 'boss') {
    // 上弦・月蝕の鬼（長髪・角・黒紅衣装・浮遊する血の三日月刃を1枚絵に統合）
    // 背後の血月刃アーク
    for (const [cx, cy, r, sa, ea] of [
      [118, 260, 108, Math.PI * 0.6, Math.PI * 1.65],
      [522, 260, 108, -Math.PI * 0.65, Math.PI * 0.4],
    ]) {
      ctx.save();
      ctx.strokeStyle = '#ef4444';
      ctx.lineWidth = 22;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(cx, cy, r, sa, ea);
      ctx.stroke();
      ctx.strokeStyle = '#fde047';
      ctx.lineWidth = 8;
      ctx.beginPath();
      ctx.arc(cx, cy, r, sa + 0.1, ea - 0.1);
      ctx.stroke();
      ctx.restore();
    }

    // 広がる長い銀紅の長髪シルエット
    ctx.beginPath();
    ctx.moveTo(182, 214);
    ctx.quadraticCurveTo(96, 360, 128, 558);
    ctx.lineTo(512, 558);
    ctx.quadraticCurveTo(544, 360, 458, 214);
    ctx.closePath();
    strokeAndFill(ctx, '#4c0519', 15);

    // 堂々とした黒紅の魔王着物
    ctx.beginPath();
    ctx.moveTo(168, 588);
    ctx.quadraticCurveTo(156, 360, 224, 272);
    ctx.lineTo(416, 272);
    ctx.quadraticCurveTo(484, 360, 472, 588);
    ctx.closePath();
    strokeAndFill(ctx, '#180c1c', 15);

    // 金の豪華な縁取りと深紅の帯
    ctx.beginPath();
    ctx.moveTo(246, 282);
    ctx.lineTo(320, 412);
    ctx.lineTo(394, 282);
    ctx.closePath();
    strokeAndFill(ctx, '#991b1b', 11);
    ctx.beginPath();
    ctx.roundRect(198, 412, 244, 54, 14);
    strokeAndFill(ctx, '#b91c1c', 11);
    ctx.strokeStyle = '#facc15';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.moveTo(208, 439);
    ctx.lineTo(432, 439);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(184, 560);
    ctx.quadraticCurveTo(320, 594, 456, 560);
    ctx.stroke();

    // 一体ポーズの袖＋鋭い爪手
    ctx.beginPath();
    ctx.moveTo(212, 306);
    ctx.quadraticCurveTo(112, 344, 126, 444);
    ctx.lineTo(188, 434);
    ctx.quadraticCurveTo(192, 376, 232, 352);
    ctx.closePath();
    strokeAndFill(ctx, '#450a0a', 13);
    ctx.beginPath();
    ctx.moveTo(428, 306);
    ctx.quadraticCurveTo(528, 282, 536, 386);
    ctx.lineTo(476, 392);
    ctx.quadraticCurveTo(466, 354, 410, 356);
    ctx.closePath();
    strokeAndFill(ctx, '#450a0a', 13);
    for (const [hx, hy] of [
      [130, 436],
      [532, 380],
    ]) {
      ctx.beginPath();
      ctx.arc(hx, hy, 28, 0, Math.PI * 2);
      strokeAndFill(ctx, '#e2e8f0', 10);
    }

    // 湾曲した漆黒＆黄金の鬼角
    for (const dir of [-1, 1]) {
      ctx.save();
      ctx.translate(320, 174);
      ctx.scale(dir, 1);
      ctx.beginPath();
      ctx.moveTo(72, -16);
      ctx.quadraticCurveTo(164, -108, 128, -164);
      ctx.quadraticCurveTo(64, -110, 42, -46);
      ctx.closePath();
      strokeAndFill(ctx, '#facc15', 13);
      ctx.restore();
    }

    // 蒼白の顔＋銀紅の逆立つ前髪
    ctx.beginPath();
    ctx.ellipse(320, 206, 114, 102, 0, 0, Math.PI * 2);
    strokeAndFill(ctx, '#f8fafc', 15);
    ctx.beginPath();
    ctx.moveTo(194, 210);
    ctx.lineTo(232, 104);
    ctx.lineTo(286, 168);
    ctx.lineTo(320, 76);
    ctx.lineTo(356, 168);
    ctx.lineTo(408, 104);
    ctx.lineTo(446, 210);
    ctx.quadraticCurveTo(404, 88, 320, 68);
    ctx.quadraticCurveTo(236, 88, 194, 210);
    ctx.closePath();
    strokeAndFill(ctx, '#e2e8f0', 12);

    // 赤と金の鬼眼＋額の月蝕紋
    ctx.fillStyle = '#dc2626';
    ctx.beginPath();
    ctx.arc(320, 148, 18, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#180c1c';
    ctx.beginPath();
    ctx.arc(328, 144, 14, 0, Math.PI * 2);
    ctx.fill();

    drawAnimeEye(ctx, 266, 206, 28, 22, '#ef4444', true);
    drawAnimeEye(ctx, 374, 206, 28, 22, '#ef4444', true);
    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    ctx.arc(266, 208, 9, 0, Math.PI * 2);
    ctx.arc(374, 208, 9, 0, Math.PI * 2);
    ctx.fill();

    // 不敵な咆哮口＋牙
    ctx.beginPath();
    ctx.moveTo(256, 258);
    ctx.quadraticCurveTo(320, 236, 384, 258);
    ctx.quadraticCurveTo(320, 300, 256, 258);
    strokeAndFill(ctx, '#450a0a', 9);
    for (const tx of [280, 360]) {
      ctx.beginPath();
      ctx.moveTo(tx - 12, 254);
      ctx.lineTo(tx, 282);
      ctx.lineTo(tx + 12, 254);
      ctx.closePath();
      strokeAndFill(ctx, '#ffffff', 5);
    }
    drawSparkle(114, 152, 24, '#f43f5e');
    drawSparkle(526, 148, 26, '#fde047');
  } else if (kind === 'wind_boy') {
    // 疾風の鬼童（青い鬼角・碧の旋風オーラ・鋭い笑顔を1枚絵に統合）
    ctx.strokeStyle = '#10b981';
    ctx.lineWidth = 14;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(320, 336, 226, Math.PI * 0.85, Math.PI * 1.48);
    ctx.stroke();
    ctx.strokeStyle = '#6ee7b7';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(320, 336, 200, Math.PI * 1.65, Math.PI * 2.18);
    ctx.stroke();

    for (const sx of [258, 382]) {
      ctx.beginPath();
      ctx.ellipse(sx, 566, 46, 28, 0, 0, Math.PI * 2);
      strokeAndFill(ctx, '#1e293b', 12);
    }
    // 藍〜青緑の鬼童衣
    ctx.beginPath();
    ctx.moveTo(192, 324);
    ctx.quadraticCurveTo(132, 444, 156, 544);
    ctx.lineTo(484, 544);
    ctx.quadraticCurveTo(508, 444, 448, 324);
    ctx.closePath();
    strokeAndFill(ctx, '#0f766e', 14);
    ctx.beginPath();
    ctx.roundRect(198, 440, 244, 44, 12);
    strokeAndFill(ctx, '#fde047', 10);

    // 拳＆構えポーズ（一体化）
    ctx.beginPath();
    ctx.arc(174, 408, 36, 0, Math.PI * 2);
    strokeAndFill(ctx, '#5eead4', 11);
    ctx.beginPath();
    ctx.arc(470, 374, 38, 0, Math.PI * 2);
    strokeAndFill(ctx, '#5eead4', 11);

    // 青い鬼角
    for (const [hx, dx] of [
      [252, -32],
      [388, 32],
    ]) {
      ctx.beginPath();
      ctx.moveTo(hx - 22, 152);
      ctx.lineTo(hx + dx, 66);
      ctx.lineTo(hx + 24, 144);
      ctx.closePath();
      strokeAndFill(ctx, '#38bdf8', 11);
    }

    // 頭＋トゲ髪
    ctx.beginPath();
    ctx.arc(320, 232, 114, 0, Math.PI * 2);
    strokeAndFill(ctx, '#99f6e4', 14);
    ctx.beginPath();
    ctx.moveTo(202, 210);
    ctx.lineTo(222, 124);
    ctx.lineTo(274, 168);
    ctx.lineTo(320, 96);
    ctx.lineTo(366, 168);
    ctx.lineTo(418, 124);
    ctx.lineTo(438, 210);
    ctx.quadraticCurveTo(320, 108, 202, 210);
    ctx.closePath();
    strokeAndFill(ctx, '#115e59', 12);

    drawAnimeEye(ctx, 272, 240, 26, 24, '#f59e0b', true);
    drawAnimeEye(ctx, 368, 240, 26, 24, '#f59e0b', true);
    ctx.beginPath();
    ctx.arc(320, 286, 36, 0.08 * Math.PI, 0.92 * Math.PI);
    ctx.closePath();
    strokeAndFill(ctx, '#dc2626', 8);
    drawSparkle(492, 198, 22, '#6ee7b7');
  } else if (kind === 'tengu') {
    // 烈風の鬼女（紫長髪・紅い風刃オーラ・鋭い金眼を1枚絵に統合）
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 14;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(320, 326, 226, Math.PI * 0.65, Math.PI * 1.25);
    ctx.stroke();
    ctx.strokeStyle = '#c084fc';
    ctx.lineWidth = 12;
    ctx.beginPath();
    ctx.arc(320, 326, 214, Math.PI * 1.75, Math.PI * 2.35);
    ctx.stroke();

    // 広がる紫長髪
    ctx.beginPath();
    ctx.moveTo(190, 216);
    ctx.quadraticCurveTo(106, 370, 142, 560);
    ctx.lineTo(498, 560);
    ctx.quadraticCurveTo(534, 370, 450, 216);
    ctx.closePath();
    strokeAndFill(ctx, '#3b0764', 14);

    // 濃紫の振袖着物
    ctx.beginPath();
    ctx.moveTo(192, 316);
    ctx.lineTo(148, 578);
    ctx.lineTo(492, 578);
    ctx.lineTo(448, 316);
    ctx.closePath();
    strokeAndFill(ctx, '#581c87', 14);
    ctx.beginPath();
    ctx.roundRect(216, 424, 208, 42, 12);
    strokeAndFill(ctx, '#dc2626', 10);

    // 顔
    ctx.beginPath();
    ctx.arc(320, 224, 108, 0, Math.PI * 2);
    strokeAndFill(ctx, '#f3e8ff', 14);
    // 前髪
    ctx.beginPath();
    ctx.moveTo(208, 210);
    ctx.lineTo(246, 120);
    ctx.lineTo(300, 174);
    ctx.lineTo(344, 118);
    ctx.lineTo(396, 174);
    ctx.lineTo(432, 210);
    ctx.quadraticCurveTo(320, 96, 208, 210);
    ctx.closePath();
    strokeAndFill(ctx, '#4c1d95', 12);

    // 頬の紅紋・金瞳
    ctx.strokeStyle = '#ef4444';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(228, 258);
    ctx.lineTo(256, 266);
    ctx.moveTo(412, 258);
    ctx.lineTo(384, 266);
    ctx.stroke();

    drawAnimeEye(ctx, 272, 224, 26, 22, '#facc15', true);
    drawAnimeEye(ctx, 368, 224, 26, 22, '#facc15', true);
    ctx.beginPath();
    ctx.arc(320, 274, 26, 0.1 * Math.PI, 0.9 * Math.PI);
    ctx.closePath();
    strokeAndFill(ctx, '#9f1239', 7);
    drawSparkle(492, 168, 24, '#f472b6');
  } else {
    // 血鼓の鬼（黄金衝撃波と赤い血鼓を胸前に抱えた1枚絵）
    // 背後へ広がる衝撃波リング
    ctx.strokeStyle = '#fde047';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.arc(320, 404, 216, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = '#f87171';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(320, 404, 176, 0, Math.PI * 2);
    ctx.stroke();

    // 袴＋胴体
    ctx.beginPath();
    ctx.moveTo(164, 586);
    ctx.lineTo(192, 314);
    ctx.lineTo(448, 314);
    ctx.lineTo(476, 586);
    ctx.closePath();
    strokeAndFill(ctx, '#7f1d1d', 14);
    ctx.beginPath();
    ctx.roundRect(198, 466, 244, 42, 12);
    strokeAndFill(ctx, '#facc15', 10);

    // 頭＋角＋金鉢巻
    for (const [hx, dx] of [
      [252, -30],
      [388, 30],
    ]) {
      ctx.beginPath();
      ctx.moveTo(hx - 20, 152);
      ctx.lineTo(hx + dx, 76);
      ctx.lineTo(hx + 22, 146);
      ctx.closePath();
      strokeAndFill(ctx, '#facc15', 11);
    }
    ctx.beginPath();
    ctx.arc(320, 232, 108, 0, Math.PI * 2);
    strokeAndFill(ctx, '#e2e8f0', 14);
    ctx.beginPath();
    ctx.roundRect(212, 152, 216, 30, 12);
    strokeAndFill(ctx, '#b91c1c', 9);

    drawAnimeEye(ctx, 272, 232, 24, 22, '#ef4444', true);
    drawAnimeEye(ctx, 368, 232, 24, 22, '#ef4444', true);
    ctx.beginPath();
    ctx.arc(320, 282, 30, 0.08 * Math.PI, 0.92 * Math.PI);
    ctx.closePath();
    strokeAndFill(ctx, '#450a0a', 8);

    // 胸前の大きな赤金の血鼓＋両手
    const drumG = ctx.createRadialGradient(320, 408, 12, 320, 412, 92);
    drumG.addColorStop(0, '#fef08a');
    drumG.addColorStop(0.55, '#dc2626');
    drumG.addColorStop(1, '#7f1d1d');
    ctx.beginPath();
    ctx.arc(320, 412, 86, 0, Math.PI * 2);
    ctx.fillStyle = drumG;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 12;
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = '#fde047';
    ctx.lineWidth = 9;
    ctx.beginPath();
    ctx.arc(320, 412, 60, 0, Math.PI * 2);
    ctx.stroke();

    for (const hx of [222, 418]) {
      ctx.beginPath();
      ctx.arc(hx, 412, 34, 0, Math.PI * 2);
      strokeAndFill(ctx, '#e2e8f0', 11);
    }
    drawSparkle(122, 240, 22, '#fde047');
    drawSparkle(524, 152, 22, '#f87171');
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildCharacterShadow(radiusX: number, radiusZ: number): THREE.Mesh {
  const geo = new THREE.CircleGeometry(1, 24);
  const mat = new THREE.MeshBasicMaterial({
    color: 0x0f172a,
    transparent: true,
    opacity: 0.28,
  });
  const s = new THREE.Mesh(geo, mat);
  s.rotation.x = -Math.PI / 2;
  s.scale.set(radiusX, radiusZ, 1);
  s.position.y = 0.03;
  return s;
}

function createSingleSpriteActor(
  kind: RepVisualKind | MobVisualKind,
  pos: { x: number; y: number; z: number },
  size: number,
  phaseOffset: number,
  isBoss: boolean,
): EnemyActor {
  const root = new THREE.Group();
  root.add(buildCharacterShadow(isBoss ? 1.65 : size * 0.44, isBoss ? 0.72 : size * 0.22));

  let auraRing: THREE.Mesh | undefined;
  if (isBoss) {
    const [ac, actx] = makeCanvas(256, 256);
    actx.strokeStyle = '#ef4444';
    actx.lineWidth = 10;
    actx.beginPath();
    actx.arc(128, 128, 92, 0, Math.PI * 2);
    actx.stroke();
    actx.strokeStyle = '#fde047';
    actx.lineWidth = 5;
    actx.beginPath();
    actx.arc(128, 128, 78, 0, Math.PI * 2);
    actx.stroke();
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      actx.fillStyle = i % 2 === 0 ? '#ef4444' : '#fde047';
      actx.beginPath();
      actx.moveTo(128 + Math.cos(a) * 90, 128 + Math.sin(a) * 90);
      actx.lineTo(128 + Math.cos(a - 0.14) * 124, 128 + Math.sin(a - 0.14) * 124);
      actx.lineTo(128 + Math.cos(a + 0.14) * 124, 128 + Math.sin(a + 0.14) * 124);
      actx.closePath();
      actx.fill();
    }
    const auraTex = new THREE.CanvasTexture(ac);
    auraTex.colorSpace = THREE.SRGBColorSpace;
    const auraMat = new THREE.MeshBasicMaterial({ map: auraTex, transparent: true, opacity: 0.9, side: THREE.DoubleSide });
    auraRing = new THREE.Mesh(new THREE.PlaneGeometry(4.6, 4.6), auraMat);
    auraRing.position.set(0, 2.05, -0.22);
    root.add(auraRing);
  }

  // 足元 y=0 を原点に固定した細分割プレーン（1枚絵全体が滑らかに歪む）
  const geo = new THREE.PlaneGeometry(size, size, 10, 10);
  geo.translate(0, size * 0.48, 0);
  const posAttr = geo.getAttribute('position') as THREE.BufferAttribute;
  const basePositions = new Float32Array(posAttr.array as Float32Array);

  const tex = createCharacterBodyTexture(kind);
  const material = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    alphaTest: 0.08,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(geo, material);
  root.add(mesh);
  root.position.set(pos.x, pos.y, pos.z);

  return {
    root,
    mesh,
    basePositions,
    size,
    basePos: new THREE.Vector3(pos.x, pos.y, pos.z),
    phaseOffset,
    kind,
    material,
    auraRing,
  };
}

function buildRepresentativeActor(kind: RepVisualKind, pos: { x: number; y: number; z: number }): EnemyActor {
  const isBoss = kind === 'boss';
  return createSingleSpriteActor(kind, pos, isBoss ? 3.85 : 3.25, 0, isBoss);
}

function buildMobActor(kind: MobVisualKind, pos: { x: number; y: number; z: number }, index: number): EnemyActor {
  return createSingleSpriteActor(kind, pos, 2.45, index * 1.9 + 0.6, false);
}

export class TosenkyoPhysics {
  private world: CANNON.World;
  private floorMat: CANNON.Material;
  private makuraMat: CANNON.Material;
  private choMat: CANNON.Material;
  private ogiMats: Record<FanId, CANNON.Material>;
  private makura: CANNON.Body;
  private cho: CANNON.Body;
  private choSpawnPos: CANNON.Vec3;
  private ogi: CANNON.Body | null = null;
  private activeFanId: FanId = 'standard';
  private activeThrower: 'player' | 'enemy' = 'player';
  private activeWind: WindVec = { x: 0, z: 0 };
  private launched = false;
  private settled = false;
  private elapsedMs = 0;
  private settleAccumMs = 0;
  private pendingBattleConfig: BattleConfig | null = null;

  // Three.js レンダラ状態（canvas 未接続でも物理単体で動作可能）
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene | null = null;
  private camera: THREE.PerspectiveCamera | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private choMesh: THREE.Group | null = null;
  private ogiMeshes: Partial<Record<FanId, THREE.Group>> = {};
  private enemyFanMesh: THREE.Group | null = null;
  private fanPaperTextures: Partial<Record<FanId, THREE.CanvasTexture>> = {};
  private enemyStageGroup: THREE.Group | null = null;
  private repActor: EnemyActor | null = null;
  private mobActors: EnemyActor[] = [];
  private enemyHitFlashTimer = 0;
  private enemyRecoilTimer = 0;
  private enemyKoActive = false;
  private enemyKoTimer = 0;
  private animClockSec = 0;
  private lastRenderMs = 0;
  private shakeIntensity = 0;
  private particlePool: BurstParticle[] = [];
  private activeBeams: BeamRing[] = [];
  private guideDots: THREE.Mesh[] = [];
  private trailDots: THREE.Mesh[] = [];
  private trailMat: THREE.MeshBasicMaterial | null = null;
  private trailHistory: THREE.Vector3[] = [];
  private windLinesGroup: THREE.Group | null = null;
  private windLineItems: Array<{ line: THREE.Line; x: number; y: number; z: number; speedMult: number }> = [];
  private disposables: Array<{ dispose: () => void }> = [];
  private currentCamPos = new THREE.Vector3();
  private currentCamLook = new THREE.Vector3();
  private trailSampleCounter = 0;

  constructor() {
    this.floorMat = new CANNON.Material('floor');
    this.makuraMat = new CANNON.Material('makura');
    this.choMat = new CANNON.Material('cho');
    this.ogiMats = {
      standard: new CANNON.Material('ogi_standard'),
      heavy: new CANNON.Material('ogi_heavy'),
      light: new CANNON.Material('ogi_light'),
      grip: new CANNON.Material('ogi_grip'),
    };

    this.world = this.createWorld();
    const { makura, cho, choSpawnPos } = this.populateWorld();
    this.makura = makura;
    this.cho = cho;
    this.choSpawnPos = choSpawnPos;
  }

  private createWorld(): CANNON.World {
    const world = new CANNON.World();
    world.gravity.set(0, -PHYSICS_CONFIG.gravity, 0);
    world.broadphase = new CANNON.NaiveBroadphase();
    world.allowSleep = false;

    const solver = world.solver as CANNON.GSSolver;
    solver.iterations = PHYSICS_CONFIG.solverIterations;
    solver.tolerance = PHYSICS_CONFIG.solverTolerance;

    world.defaultContactMaterial.friction = 0.5;
    world.defaultContactMaterial.restitution = 0.12;

    // 接触マテリアル明示登録
    world.addContactMaterial(
      new CANNON.ContactMaterial(this.choMat, this.makuraMat, {
        friction: PHYSICS_CONFIG.cho.friction,
        restitution: PHYSICS_CONFIG.cho.restitution,
      }),
    );
    world.addContactMaterial(
      new CANNON.ContactMaterial(this.choMat, this.floorMat, {
        friction: PHYSICS_CONFIG.floorFriction,
        restitution: PHYSICS_CONFIG.floorRestitution,
      }),
    );

    for (const id of FAN_IDS) {
      const fan = FANS[id];
      const mat = this.ogiMats[id];
      world.addContactMaterial(
        new CANNON.ContactMaterial(mat, this.floorMat, {
          friction: Math.min(1.4, fan.friction * PHYSICS_CONFIG.floorFriction),
          restitution: Math.min(fan.restitution, PHYSICS_CONFIG.floorRestitution + 0.08),
        }),
      );
      world.addContactMaterial(
        new CANNON.ContactMaterial(mat, this.makuraMat, {
          friction: Math.min(1.5, fan.friction * PHYSICS_CONFIG.makura.friction),
          restitution: (fan.restitution + PHYSICS_CONFIG.makura.restitution) * 0.5,
        }),
      );
      world.addContactMaterial(
        new CANNON.ContactMaterial(mat, this.choMat, {
          friction: (fan.friction + PHYSICS_CONFIG.cho.friction) * 0.5,
          restitution: (fan.restitution + PHYSICS_CONFIG.cho.restitution) * 0.5,
        }),
      );
    }

    return world;
  }

  private populateWorld(): { makura: CANNON.Body; cho: CANNON.Body; choSpawnPos: CANNON.Vec3 } {
    // 床（y = 0）
    const floorBody = new CANNON.Body({ mass: 0, material: this.floorMat });
    floorBody.addShape(new CANNON.Plane());
    floorBody.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
    this.world.addBody(floorBody);

    // 見えざる座敷壁（飛出し防止）
    const wallMat = new CANNON.Material('wall');
    const wallH = 10;
    const hw = PHYSICS_CONFIG.wallHalfWidth;
    const walls: Array<{ pos: [number, number, number]; size: [number, number, number] }> = [
      { pos: [-hw - 0.5, wallH / 2, 2], size: [1, wallH, 18] },
      { pos: [hw + 0.5, wallH / 2, 2], size: [1, wallH, 18] },
      { pos: [0, wallH / 2, PHYSICS_CONFIG.wallBackZ - 0.5], size: [hw * 2 + 2, wallH, 1] },
      { pos: [0, wallH / 2, PHYSICS_CONFIG.wallFrontZ + 0.5], size: [hw * 2 + 2, wallH, 1] },
    ];
    for (const w of walls) {
      const b = new CANNON.Body({ mass: 0, material: wallMat });
      b.addShape(new CANNON.Box(new CANNON.Vec3(w.size[0] / 2, w.size[1] / 2, w.size[2] / 2)));
      b.position.set(w.pos[0], w.pos[1], w.pos[2]);
      this.world.addBody(b);
    }
    this.world.addContactMaterial(
      new CANNON.ContactMaterial(wallMat, this.floorMat, { friction: 0.4, restitution: 0.2 }),
    );

    // 枕（静的剛体、中央 (0, height/2, 0)）
    const m = PHYSICS_CONFIG.makura;
    const makura = new CANNON.Body({ mass: 0, material: this.makuraMat });
    makura.addShape(new CANNON.Box(new CANNON.Vec3(m.width / 2, m.height / 2, m.depth / 2)));
    makura.position.set(0, m.height / 2, 0);
    this.world.addBody(makura);

    // 蝶（底面加重の複合3D剛体、重心は台座中央）
    const c = PHYSICS_CONFIG.cho;
    const cho = new CANNON.Body({
      mass: c.mass,
      material: this.choMat,
      angularDamping: c.angularDamping,
      linearDamping: 0,
    });
    const baseShape = new CANNON.Cylinder(c.baseRadiusTop, c.baseRadiusBottom, c.baseHeight, 12);
    const finShape = new CANNON.Box(new CANNON.Vec3(c.finWidth / 2, c.finHeight / 2, c.finDepth / 2));
    cho.addShape(baseShape, new CANNON.Vec3(0, c.baseOffsetY, 0));
    cho.addShape(finShape, new CANNON.Vec3(0, c.finOffsetY, 0));

    const choY = m.height + c.baseHeight / 2;
    cho.position.set(0, choY, 0);
    cho.quaternion.set(0, 0, 0, 1);
    this.world.addBody(cho);

    return { makura, cho, choSpawnPos: new CANNON.Vec3(0, choY, 0) };
  }

  resetBoard(effectiveWind: WindVec): void {
    this.world = this.createWorld();
    const { makura, cho, choSpawnPos } = this.populateWorld();
    this.makura = makura;
    this.cho = cho;
    this.choSpawnPos = choSpawnPos;
    this.ogi = null;
    this.activeThrower = 'player';
    this.activeWind = { ...effectiveWind };
    this.launched = false;
    this.settled = false;
    this.elapsedMs = 0;
    this.settleAccumMs = 0;
    this.trailHistory = [];
    this.trailSampleCounter = 0;

    if (this.trailDots.length > 0) {
      for (const dot of this.trailDots) dot.visible = false;
    }
    this.syncMeshesToPhysics(false, false, 0);
  }

  prepareEnemyThrow(effectiveWind: WindVec): void {
    this.resetBoard(effectiveWind);
    this.activeThrower = 'enemy';
  }

  private createOgiBody(fanId: FanId): CANNON.Body {
    const fan = FANS[fanId];
    const ogiCfg = PHYSICS_CONFIG.ogi;
    const ogi = new CANNON.Body({
      mass: fan.mass,
      material: this.ogiMats[fanId],
      angularDamping: fan.angularDamping,
      linearDamping: 0,
    });
    ogi.addShape(
      new CANNON.Box(new CANNON.Vec3(ogiCfg.frontBox.w / 2, ogiCfg.frontBox.h / 2, ogiCfg.frontBox.d / 2)),
      new CANNON.Vec3(0, 0, ogiCfg.frontBox.offsetZ),
    );
    ogi.addShape(
      new CANNON.Box(new CANNON.Vec3(ogiCfg.midBox.w / 2, ogiCfg.midBox.h / 2, ogiCfg.midBox.d / 2)),
      new CANNON.Vec3(0, 0, ogiCfg.midBox.offsetZ),
    );
    ogi.addShape(
      new CANNON.Box(new CANNON.Vec3(ogiCfg.handleBox.w / 2, ogiCfg.handleBox.h / 2, ogiCfg.handleBox.d / 2)),
      new CANNON.Vec3(0, 0, ogiCfg.handleBox.offsetZ),
    );
    return ogi;
  }

  launch(fanId: FanId, aim: AimState, effectiveWind: WindVec): void {
    if (this.ogi) {
      this.world.removeBody(this.ogi);
      this.ogi = null;
    }

    const fan = FANS[fanId];
    this.activeFanId = fanId;
    this.activeThrower = 'player';
    this.activeWind = { ...effectiveWind };

    const yawDeg = clamp(aim.yawDeg, PHYSICS_CONFIG.minYawDeg, PHYSICS_CONFIG.maxYawDeg);
    const pitchDeg = clamp(aim.pitchDeg, PHYSICS_CONFIG.minPitchDeg, PHYSICS_CONFIG.maxPitchDeg);
    const power = clamp(aim.power, PHYSICS_CONFIG.minPower, PHYSICS_CONFIG.maxPower);

    const powerRatio = (power - PHYSICS_CONFIG.minPower) / (PHYSICS_CONFIG.maxPower - PHYSICS_CONFIG.minPower);
    const speed =
      (PHYSICS_CONFIG.minLaunchSpeed +
        powerRatio * (PHYSICS_CONFIG.maxLaunchSpeed - PHYSICS_CONFIG.minLaunchSpeed)) *
      fan.powerScale;

    const yawRad = -yawDeg * DEG_TO_RAD; // +yaw = 右向き (+X)
    const pitchRad = pitchDeg * DEG_TO_RAD;

    const dirX = -Math.sin(yawRad) * Math.cos(pitchRad);
    const dirY = Math.sin(pitchRad);
    const dirZ = -Math.cos(yawRad) * Math.cos(pitchRad);

    const ogi = this.createOgiBody(fanId);
    const orig = PHYSICS_CONFIG.throwOrigin;
    ogi.position.set(orig.x, orig.y, orig.z);
    ogi.quaternion.setFromEuler((pitchDeg * 0.42 + fan.initialPitchBiasDeg) * DEG_TO_RAD, yawRad, 0, 'YXZ');
    ogi.velocity.set(dirX * speed, dirY * speed, dirZ * speed);
    ogi.angularVelocity.set(0, fan.initialSpinY, 0);

    ogi.addEventListener('collide', (ev: { contact: CANNON.ContactEquation }) => {
      const impact = Math.abs(ev.contact.getImpactVelocityAlongNormal());
      if (impact >= FX_CONFIG.collisionMinSpeed && this.ogi) {
        this.spawnBurst(
          new THREE.Vector3(this.ogi.position.x, Math.max(0.2, this.ogi.position.y), this.ogi.position.z),
          FX_CONFIG.collisionSparkCount,
          [0xfde68a, 0xffffff, 0xf59e0b],
          4.2,
        );
        this.addCameraShake(FX_CONFIG.shakeIntensity.collision);
      }
    });

    this.world.addBody(ogi);
    this.ogi = ogi;
    this.launched = true;
    this.settled = false;
    this.elapsedMs = 0;
    this.settleAccumMs = 0;
    this.trailHistory = [];
    this.trailSampleCounter = 0;
  }

  launchEnemyDecorative(strengthRatio: number): void {
    if (this.ogi) {
      this.world.removeBody(this.ogi);
      this.ogi = null;
    }

    const eCfg = PHYSICS_CONFIG.enemyThrow;
    this.activeFanId = 'standard';
    this.activeThrower = 'enemy';

    const ratio = clamp(strengthRatio, 0, 1);
    const speed = eCfg.minSpeed + ratio * (eCfg.maxSpeed - eCfg.minSpeed);
    const jitterDeg = (Math.random() * 2 - 1) * eCfg.yawJitterDeg;
    const yawRad = Math.PI + jitterDeg * DEG_TO_RAD; // 手前（+Z）方向へ向ける
    const pitchRad = eCfg.pitchDeg * DEG_TO_RAD;

    const dirX = -Math.sin(yawRad) * Math.cos(pitchRad);
    const dirY = Math.sin(pitchRad);
    const dirZ = -Math.cos(yawRad) * Math.cos(pitchRad);

    const ogi = this.createOgiBody('standard');
    ogi.position.set(eCfg.origin.x, eCfg.origin.y, eCfg.origin.z);
    ogi.quaternion.setFromEuler(eCfg.pitchDeg * 0.42 * DEG_TO_RAD, yawRad, 0, 'YXZ');
    ogi.velocity.set(dirX * speed, dirY * speed, dirZ * speed);
    ogi.angularVelocity.set(0, eCfg.spinY, 0);

    this.world.addBody(ogi);
    this.ogi = ogi;
    this.launched = true;
    this.settled = false;
    this.elapsedMs = 0;
    this.settleAccumMs = 0;
    this.trailHistory = [];
    this.trailSampleCounter = 0;
  }

  private applySubstepForces(): void {
    const wind = this.activeWind;

    // 蝶への空気抵抗＆落下後のみの微小風力（枕上で勝手に動かないよう保護）
    const cv = this.cho.velocity;
    const cSpeed = cv.length();
    const choDisp = this.cho.position.distanceTo(this.choSpawnPos);
    const choWindFactor = choDisp > PHYSICS_CONFIG.choWindActiveDist ? PHYSICS_CONFIG.choWindFactor : 0;
    this.cho.force.x +=
      this.cho.mass *
      clamp(
        -PHYSICS_CONFIG.cho.airDrag * cSpeed * cv.x + wind.x * PHYSICS_CONFIG.windAccelPerUnit * choWindFactor,
        -PHYSICS_CONFIG.maxAeroAccel,
        PHYSICS_CONFIG.maxAeroAccel,
      );
    this.cho.force.y +=
      this.cho.mass *
      clamp(-PHYSICS_CONFIG.cho.airDrag * cSpeed * cv.y, -PHYSICS_CONFIG.maxAeroAccel, PHYSICS_CONFIG.maxAeroAccel);
    this.cho.force.z +=
      this.cho.mass *
      clamp(
        -PHYSICS_CONFIG.cho.airDrag * cSpeed * cv.z + wind.z * PHYSICS_CONFIG.windAccelPerUnit * choWindFactor,
        -PHYSICS_CONFIG.maxAeroAccel,
        PHYSICS_CONFIG.maxAeroAccel,
      );

    // 扇への異方性平板空気抵抗（滑空＆揚力）＋ 2軸風力
    if (this.ogi) {
      const fan = FANS[this.activeFanId];
      const minY = getFanMinY(this.ogi);
      const isGrounded = minY <= PHYSICS_CONFIG.ogiGroundedEps;
      const windFactor = (1 - fan.windResistance) * (isGrounded ? PHYSICS_CONFIG.groundedWindFactor : 1);

      const relVx = this.ogi.velocity.x - wind.x * PHYSICS_CONFIG.windVelPerUnit * windFactor;
      const relVy = this.ogi.velocity.y;
      const relVz = this.ogi.velocity.z - wind.z * PHYSICS_CONFIG.windVelPerUnit * windFactor;
      const relSpeed = Math.hypot(relVx, relVy, relVz);

      const normal = this.ogi.quaternion.vmult(WORLD_UP);
      const vn = relVx * normal.x + relVy * normal.y + relVz * normal.z;
      const vpX = relVx - vn * normal.x;
      const vpY = relVy - vn * normal.y;
      const vpZ = relVz - vn * normal.z;

      const dragFactorN = fan.dragNormal * relSpeed;
      const dragFactorP = fan.dragParallel * relSpeed;

      let ax = -dragFactorP * vpX - dragFactorN * vn * normal.x + wind.x * PHYSICS_CONFIG.windAccelPerUnit * windFactor;
      let ay = -dragFactorP * vpY - dragFactorN * vn * normal.y;
      let az = -dragFactorP * vpZ - dragFactorN * vn * normal.z + wind.z * PHYSICS_CONFIG.windAccelPerUnit * windFactor;

      // 空中でのわずかな揚力（滑空感）
      if (!isGrounded) {
        const horizSpeed = Math.hypot(vpX, vpZ);
        ay += fan.liftStability * horizSpeed * Math.max(0, normal.y);
      }

      ax = clamp(ax, -PHYSICS_CONFIG.maxAeroAccel, PHYSICS_CONFIG.maxAeroAccel);
      ay = clamp(ay, -PHYSICS_CONFIG.maxAeroAccel, PHYSICS_CONFIG.maxAeroAccel);
      az = clamp(az, -PHYSICS_CONFIG.maxAeroAccel, PHYSICS_CONFIG.maxAeroAccel);

      this.ogi.force.x += this.ogi.mass * ax;
      this.ogi.force.y += this.ogi.mass * ay;
      this.ogi.force.z += this.ogi.mass * az;
    }
  }

  stepSubstep(): YakuEvaluation | null {
    if (this.settled) return null;

    this.applySubstepForces();
    this.world.step(SUBSTEP_DT_SEC);

    if (!this.launched || !this.ogi) return null;

    this.elapsedMs += SUBSTEP_DT_MS;

    const choLin = this.cho.velocity.length();
    const ogiLin = this.ogi.velocity.length();
    const choAng = this.cho.angularVelocity.length();
    const ogiAng = this.ogi.angularVelocity.length();

    const isStill =
      choLin < PHYSICS_CONFIG.settleLinearSpeed &&
      ogiLin < PHYSICS_CONFIG.settleLinearSpeed &&
      choAng < PHYSICS_CONFIG.settleAngularSpeed &&
      ogiAng < PHYSICS_CONFIG.settleAngularSpeed;

    if (isStill) {
      this.settleAccumMs += SUBSTEP_DT_MS;
    } else {
      this.settleAccumMs = 0;
    }

    const timedOut = this.elapsedMs >= DURATIONS_MS.maxSimDurationMs;
    if (this.settleAccumMs >= DURATIONS_MS.settleHoldMs || timedOut) {
      this.settled = true;
      return evaluateYaku(this.world, this.makura, this.cho, this.ogi, timedOut);
    }

    return null;
  }

  private recordTrailSample(): void {
    if (this.launched && this.ogi && !this.settled) {
      this.trailSampleCounter++;
      if (this.trailSampleCounter % 2 === 0) {
        this.trailHistory.push(new THREE.Vector3(this.ogi.position.x, this.ogi.position.y, this.ogi.position.z));
        if (this.trailHistory.length > PHYSICS_CONFIG.visual.trailPointCount) {
          this.trailHistory.shift();
        }
      }
    }
  }

  stepFrame(simSpeed: 1 | 2 = 1): YakuEvaluation | null {
    const steps = PHYSICS_CONFIG.fixedSubsteps * simSpeed;
    for (let i = 0; i < steps; i++) {
      const res = this.stepSubstep();
      if (res) return res;
    }
    this.recordTrailSample();
    return null;
  }

  stepEnemyFrame(simSpeed: 1 | 2 = 1): boolean {
    if (this.settled) return true;
    const steps = PHYSICS_CONFIG.fixedSubsteps * simSpeed;
    for (let i = 0; i < steps; i++) {
      if (this.settled) return true;
      this.applySubstepForces();
      this.world.step(SUBSTEP_DT_SEC);
      if (!this.launched || !this.ogi) return false;
      this.elapsedMs += SUBSTEP_DT_MS;

      const choLin = this.cho.velocity.length();
      const ogiLin = this.ogi.velocity.length();
      const choAng = this.cho.angularVelocity.length();
      const ogiAng = this.ogi.angularVelocity.length();
      const isStill =
        choLin < PHYSICS_CONFIG.settleLinearSpeed &&
        ogiLin < PHYSICS_CONFIG.settleLinearSpeed &&
        choAng < PHYSICS_CONFIG.settleAngularSpeed &&
        ogiAng < PHYSICS_CONFIG.settleAngularSpeed;

      this.settleAccumMs = isStill ? this.settleAccumMs + SUBSTEP_DT_MS : 0;
      if (this.settleAccumMs >= DURATIONS_MS.settleHoldMs || this.elapsedMs >= DURATIONS_MS.enemyThrowMs) {
        this.settled = true;
        return true;
      }
    }
    this.recordTrailSample();
    return false;
  }

  getChoPosition(): { x: number; y: number; z: number } {
    return { x: this.cho.position.x, y: this.cho.position.y, z: this.cho.position.z };
  }

  getOgiPosition(): { x: number; y: number; z: number } | null {
    return this.ogi ? { x: this.ogi.position.x, y: this.ogi.position.y, z: this.ogi.position.z } : null;
  }

  // --- Three.js 正面座敷シーン構築・描画 ---

  setBattleActors(battle: BattleConfig): void {
    this.pendingBattleConfig = battle;
    this.enemyKoActive = false;
    this.enemyKoTimer = 0;
    this.enemyHitFlashTimer = 0;
    this.enemyRecoilTimer = 0;
    if (this.scene && this.enemyStageGroup) {
      this.rebuildEnemyStageMeshes(battle);
    }
  }

  private rebuildEnemyStageMeshes(battle: BattleConfig): void {
    if (!this.enemyStageGroup) return;
    while (this.enemyStageGroup.children.length > 0) {
      this.enemyStageGroup.remove(this.enemyStageGroup.children[0]);
    }
    this.repActor = null;
    this.mobActors = [];

    const stage = PHYSICS_CONFIG.enemyStage;
    const rep = buildRepresentativeActor(battle.representative.visualKind, stage.repPos);
    this.enemyStageGroup.add(rep.root);
    this.repActor = rep;

    battle.mobs.forEach((mob, i) => {
      const off = stage.mobOffsets[i % stage.mobOffsets.length];
      const actor = buildMobActor(mob.visualKind, { x: off.x, y: 0, z: off.z }, i);
      this.enemyStageGroup?.add(actor.root);
      this.mobActors.push(actor);
    });
  }

  addCameraShake(intensity: number): void {
    this.shakeIntensity = Math.max(this.shakeIntensity, intensity);
  }

  private spawnBurst(origin: THREE.Vector3, count: number, colors: number[], speed: number): void {
    if (!this.scene || this.particlePool.length === 0) return;
    let spawned = 0;
    for (const p of this.particlePool) {
      if (p.life > 0) continue;
      p.life = 0.45 + Math.random() * 0.45;
      p.maxLife = p.life;
      p.mesh.visible = true;
      p.mesh.position.copy(origin);
      const ang = Math.random() * Math.PI * 2;
      const elev = (Math.random() * 0.8 + 0.15) * speed;
      const rad = (0.35 + Math.random() * 0.75) * speed;
      p.vel.set(Math.cos(ang) * rad, elev, Math.sin(ang) * rad);
      p.baseScale = 0.7 + Math.random() * 1.1;
      const mat = p.mesh.material as THREE.MeshBasicMaterial;
      mat.color.setHex(colors[spawned % colors.length]);
      mat.opacity = 1;
      spawned++;
      if (spawned >= count) break;
    }
  }

  triggerEnemyHit(tier: YakuTier, isKo: boolean): void {
    const repPos = PHYSICS_CONFIG.enemyStage.repPos;
    const hitPos = new THREE.Vector3(repPos.x, 1.9, repPos.z + 0.4);
    const startPos = this.ogi
      ? new THREE.Vector3(this.ogi.position.x, Math.max(0.5, this.ogi.position.y), this.ogi.position.z)
      : new THREE.Vector3(0, 1.8, 0);

    // 衝撃波リング飛翔
    if (this.scene) {
      const color =
        tier === 'super' ? 0xfacc15 : tier === 'high' ? 0xfb923c : tier === 'mid' ? 0x38bdf8 : 0xfef3c7;
      const ringGeo = new THREE.TorusGeometry(0.45, 0.08, 10, 24);
      const ringMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95 });
      const ring = new THREE.Mesh(ringGeo, ringMat);
      ring.position.copy(startPos);
      this.scene.add(ring);
      this.activeBeams.push({
        mesh: ring,
        startPos,
        endPos: hitPos,
        elapsedMs: 0,
        durationMs: FX_CONFIG.beamDurationMs,
      });
    }

    const shake = isKo
      ? FX_CONFIG.shakeIntensity.ko
      : tier === 'super'
        ? FX_CONFIG.shakeIntensity.super
        : tier === 'high'
          ? FX_CONFIG.shakeIntensity.high
          : tier === 'mid'
            ? FX_CONFIG.shakeIntensity.mid
            : FX_CONFIG.shakeIntensity.low;
    this.addCameraShake(shake);

    this.enemyHitFlashTimer = isKo ? 0.5 : 0.28;
    this.enemyRecoilTimer = isKo ? 0.65 : 0.42;

    const colors = isKo
      ? [0xfacc15, 0xfef08a, 0xef4444, 0xffffff]
      : tier === 'super'
        ? [0xfacc15, 0xf97316, 0xffffff]
        : [0xfde68a, 0xfb923c, 0xffffff];
    this.spawnBurst(hitPos, isKo ? FX_CONFIG.koSparkCount : FX_CONFIG.hitSparkCount, colors, isKo ? 8.5 : 6.2);

    if (isKo) {
      this.enemyKoActive = true;
      this.enemyKoTimer = 0;
    }
  }

  triggerSkillFx(skillType: SkillType): void {
    const orig = PHYSICS_CONFIG.throwOrigin;
    const p = new THREE.Vector3(orig.x, orig.y + 0.3, orig.z - 0.8);
    const colors =
      skillType === 'heal'
        ? [0x4ade80, 0xbbf7d0, 0xfef08a]
        : skillType === 'defense'
          ? [0x60a5fa, 0xbfdbfe, 0xffffff]
          : skillType === 'damage_buff'
            ? [0xf97316, 0xfacc15, 0xef4444]
            : [0x67e8f9, 0xfef3c7, 0xffffff];
    this.spawnBurst(p, FX_CONFIG.skillSparkCount, colors, 4.6);
    this.addCameraShake(FX_CONFIG.shakeIntensity.low);
  }

  triggerUltimateFx(element: UltimateElement, hitEnemy: boolean): void {
    const palette: Record<UltimateElement, { sparks: number[]; ringA: number; ringB: number }> = {
      water: { sparks: [0x38bdf8, 0x0284c7, 0x7dd3fc, 0xffffff], ringA: 0x38bdf8, ringB: 0xe0f2fe },
      stone: { sparks: [0x22c55e, 0xfacc15, 0x15803d, 0xffffff], ringA: 0xfacc15, ringB: 0x4ade80 },
      thunder: { sparks: [0xfacc15, 0xfef08a, 0x60a5fa, 0xffffff], ringA: 0xfef08a, ringB: 0x38bdf8 },
      flame: { sparks: [0xef4444, 0xf97316, 0xfde047, 0xffffff], ringA: 0xf97316, ringB: 0xfde047 },
    };
    const pal = palette[element];
    const orig = PHYSICS_CONFIG.throwOrigin;
    const repPos = PHYSICS_CONFIG.enemyStage.repPos;
    const hitPos = new THREE.Vector3(repPos.x, 1.9, repPos.z + 0.4);
    const startPos =
      hitEnemy && this.ogi
        ? new THREE.Vector3(this.ogi.position.x, Math.max(0.6, this.ogi.position.y), this.ogi.position.z)
        : new THREE.Vector3(orig.x, orig.y + 0.2, orig.z - 1.2);

    this.addCameraShake(ULTIMATE_CONFIG.finisherShake);
    this.spawnBurst(hitEnemy ? hitPos : startPos, ULTIMATE_CONFIG.finisherSparkCount, pal.sparks, hitEnemy ? 9.2 : 6.4);

    if (this.scene) {
      for (const [idx, color, radius] of [
        [0, pal.ringA, 0.72],
        [1, pal.ringB, 1.05],
      ] as const) {
        const ringGeo = new THREE.TorusGeometry(radius, 0.11, 10, 28);
        const ringMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.96 });
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.position.copy(startPos);
        this.scene.add(ring);
        this.activeBeams.push({
          mesh: ring,
          startPos,
          endPos: hitPos,
          elapsedMs: -idx * 70,
          durationMs: FX_CONFIG.beamDurationMs + 160,
        });
      }
    }

    if (hitEnemy) {
      this.enemyHitFlashTimer = Math.max(this.enemyHitFlashTimer, 0.36);
      this.enemyRecoilTimer = Math.max(this.enemyRecoilTimer, 0.48);
    }
  }

  attachCanvas(canvas: HTMLCanvasElement): void {
    this.detachCanvas();

    const initW = Math.max(240, canvas.clientWidth || PHYSICS_CONFIG.width);
    const initH = Math.max(320, canvas.clientHeight || PHYSICS_CONFIG.height);

    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(initW, initH, false);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = THREE.NoToneMapping;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x1b1e3b);
    scene.fog = new THREE.Fog(0x1b1e3b, 22, 48);

    const camCfg = PHYSICS_CONFIG.camera;
    const camera = new THREE.PerspectiveCamera(camCfg.fov, initW / initH, camCfg.near, camCfg.far);
    this.currentCamPos.set(camCfg.aimPos.x, camCfg.aimPos.y, camCfg.aimPos.z);
    this.currentCamLook.set(camCfg.aimLookAt.x, camCfg.aimLookAt.y, camCfg.aimLookAt.z);
    camera.position.copy(this.currentCamPos);
    camera.lookAt(this.currentCamLook);

    if (typeof ResizeObserver !== 'undefined') {
      const parent = canvas.parentElement ?? canvas;
      this.resizeObserver = new ResizeObserver(() => {
        if (!this.renderer || !this.camera) return;
        const w = Math.max(240, parent.clientWidth || PHYSICS_CONFIG.width);
        const h = Math.max(320, parent.clientHeight || PHYSICS_CONFIG.height);
        this.renderer.setSize(w, h, false);
        this.camera.aspect = w / h;
        this.camera.updateProjectionMatrix();
      });
      this.resizeObserver.observe(parent);
    }

    // 満月と藤の夜戦ライティング（キャラ・扇の発色を保つ高彩度トゥーン）
    const toonMap = createToonGradientMap();
    this.disposables.push(toonMap);

    const hemi = new THREE.HemisphereLight(0xdbeafe, 0x312e81, 1.32);
    scene.add(hemi);

    const key = new THREE.DirectionalLight(0xfef9c3, 1.2);
    key.position.set(4.8, 12.0, 7.2);
    key.castShadow = true;
    key.shadow.mapSize.set(2048, 2048);
    key.shadow.camera.near = 2;
    key.shadow.camera.far = 30;
    key.shadow.camera.left = -8;
    key.shadow.camera.right = 8;
    key.shadow.camera.top = 10;
    key.shadow.camera.bottom = -8;
    key.shadow.bias = -0.0005;
    scene.add(key);

    // 石畳アリーナ床
    const vis = PHYSICS_CONFIG.visual;
    const arenaTex = createArenaStoneTexture();
    this.disposables.push(arenaTex);
    const floorGeo = new THREE.PlaneGeometry(vis.roomFloorWidth, vis.roomFloorDepth);
    const floorMat = new THREE.MeshToonMaterial({ map: arenaTex, gradientMap: toonMap });
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.receiveShadow = true;
    scene.add(floorMesh);
    this.disposables.push(floorGeo, floorMat);

    // 台座の周囲に輝く魔法陣プレート
    const magicTex = createMagicCircleTexture();
    this.disposables.push(magicTex);
    const magicGeo = new THREE.PlaneGeometry(4.4, 4.4);
    const magicMat = new THREE.MeshBasicMaterial({ map: magicTex, transparent: true, depthWrite: false });
    const magicMesh = new THREE.Mesh(magicGeo, magicMat);
    magicMesh.rotation.x = -Math.PI / 2;
    magicMesh.position.set(0, 0.025, 0);
    scene.add(magicMesh);
    this.disposables.push(magicGeo, magicMat);

    // 投擲ラインの目印（藤紫発光）
    const lineGeo = new THREE.BoxGeometry(6.8, 0.02, 0.16);
    const lineMat = new THREE.MeshBasicMaterial({ color: 0xc084fc });
    const throwLine = new THREE.Mesh(lineGeo, lineMat);
    throwLine.position.set(0, 0.01, PHYSICS_CONFIG.throwOrigin.z);
    scene.add(throwLine);
    this.disposables.push(lineGeo, lineMat);

    // ファンタジー城＆浮島の青空背景
    this.buildFantasyBackdrop(scene);

    // 左右コロシアム柱＆バナー
    this.buildColosseumSides(scene, toonMap);

    // 古代ルーン石台座（枕）
    const m = PHYSICS_CONFIG.makura;
    const sideTex = createPedestalSideTexture();
    const topTex = createPedestalTopTexture();
    this.disposables.push(sideTex, topTex);
    const sideMat = new THREE.MeshToonMaterial({ map: sideTex, gradientMap: toonMap });
    const topMat = new THREE.MeshToonMaterial({ map: topTex, gradientMap: toonMap });
    const makuraGeo = new THREE.BoxGeometry(m.width, m.height, m.depth);
    const makuraMesh = new THREE.Mesh(makuraGeo, [sideMat, sideMat, topMat, sideMat, sideMat, sideMat]);
    makuraMesh.position.set(0, m.height / 2, 0);
    makuraMesh.castShadow = true;
    makuraMesh.receiveShadow = true;
    addToonOutline(makuraMesh, 1.075, 1.045, 1.075);
    scene.add(makuraMesh);
    this.disposables.push(makuraGeo, sideMat, topMat);

    // 蝶メッシュ（ポップ朱金トゥーン）
    const choMesh = createChoMesh(toonMap);
    scene.add(choMesh);
    this.choMesh = choMesh;

    // 4種の開いた扇子メッシュを事前生成
    this.fanPaperTextures = {};
    this.ogiMeshes = {};
    for (const id of FAN_IDS) {
      const f = FANS[id];
      const tex = createFanPaperTexture(f.patternStyle, f.color, f.accentColor);
      this.fanPaperTextures[id] = tex;
      this.disposables.push(tex);
      const mesh = createFoldingFanMesh(tex, f.accentColor, id === 'heavy', toonMap);
      mesh.visible = false;
      scene.add(mesh);
      this.ogiMeshes[id] = mesh;
    }

    // 敵代表専用の扇メッシュ（血鬼術・深紅黒三日月）
    const eCfg = PHYSICS_CONFIG.enemyThrow;
    const enemyTex = createFanPaperTexture('gold_leaf', eCfg.fanColor, eCfg.fanAccentColor, true);
    this.disposables.push(enemyTex);
    const enemyFanMesh = createFoldingFanMesh(enemyTex, eCfg.fanAccentColor, true, toonMap);
    enemyFanMesh.visible = false;
    scene.add(enemyFanMesh);
    this.enemyFanMesh = enemyFanMesh;

    // 敵キャラステージグループ
    const enemyStageGroup = new THREE.Group();
    scene.add(enemyStageGroup);
    this.enemyStageGroup = enemyStageGroup;
    if (this.pendingBattleConfig) {
      this.rebuildEnemyStageMeshes(this.pendingBattleConfig);
    }

    // 3D狙いガイドドット（くっきりした光球アーク）
    this.guideDots = [];
    const guideGeo = new THREE.SphereGeometry(0.11, 10, 10);
    this.disposables.push(guideGeo);
    for (let i = 0; i < vis.guideDotCount; i++) {
      const ratio = i / Math.max(1, vis.guideDotCount - 1);
      const color = ratio < 0.5 ? 0xfef3c7 : ratio < 0.85 ? 0xfbbf24 : 0xf97316;
      const gMat = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.9 - ratio * 0.3 });
      this.disposables.push(gMat);
      const dot = new THREE.Mesh(guideGeo, gMat);
      dot.visible = false;
      scene.add(dot);
      this.guideDots.push(dot);
    }

    // 3Dヒットパーティクルプール
    this.particlePool = [];
    const partGeo = new THREE.OctahedronGeometry(0.11, 0);
    this.disposables.push(partGeo);
    for (let i = 0; i < FX_CONFIG.poolParticleCount; i++) {
      const pMat = new THREE.MeshBasicMaterial({ color: 0xfde68a, transparent: true, opacity: 1 });
      this.disposables.push(pMat);
      const mesh = new THREE.Mesh(partGeo, pMat);
      mesh.visible = false;
      scene.add(mesh);
      this.particlePool.push({ mesh, vel: new THREE.Vector3(), life: 0, maxLife: 1, baseScale: 1 });
    }

    // 飛行軌跡ドット
    this.trailDots = [];
    const trailGeo = new THREE.SphereGeometry(0.055, 8, 8);
    const trailMat = new THREE.MeshBasicMaterial({ color: 0xfff8e1, transparent: true, opacity: 0.45 });
    this.trailMat = trailMat;
    this.disposables.push(trailGeo, trailMat);
    for (let i = 0; i < vis.trailPointCount; i++) {
      const dot = new THREE.Mesh(trailGeo, trailMat);
      dot.visible = false;
      scene.add(dot);
      this.trailDots.push(dot);
    }

    // 風の可視化ライン
    this.buildWindLines(scene);

    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.syncMeshesToPhysics(false, false, 0);
  }

  private buildFantasyBackdrop(scene: THREE.Scene): void {
    const vis = PHYSICS_CONFIG.visual;
    const bgTex = createFantasySkyBackdropTexture();
    this.disposables.push(bgTex);

    const bgGeo = new THREE.PlaneGeometry(vis.screenWidth + 6, vis.screenHeight + 3.2);
    const bgMat = new THREE.MeshBasicMaterial({ map: bgTex });
    const bgMesh = new THREE.Mesh(bgGeo, bgMat);
    bgMesh.position.set(0, (vis.screenHeight + 2.6) / 2 - 0.6, vis.screenZ - 0.4);
    scene.add(bgMesh);
    this.disposables.push(bgGeo, bgMat);
  }

  private buildColosseumSides(scene: THREE.Scene, toonMap: THREE.DataTexture): void {
    const vis = PHYSICS_CONFIG.visual;
    const wallTex = createColosseumWallTexture();
    wallTex.wrapS = THREE.RepeatWrapping;
    wallTex.repeat.set(3, 1);
    this.disposables.push(wallTex);

    const wallMat = new THREE.MeshBasicMaterial({ map: wallTex });
    const pillarMat = new THREE.MeshToonMaterial({ color: 0x7f1d1d, gradientMap: toonMap });
    this.disposables.push(wallMat, pillarMat);

    const wallGeo = new THREE.PlaneGeometry(vis.sideWallDepth, vis.sideWallHeight + 1.2);
    const left = new THREE.Mesh(wallGeo, wallMat);
    left.position.set(-vis.sideWallX, (vis.sideWallHeight + 1.0) / 2, 2);
    left.rotation.y = Math.PI / 2;
    const right = new THREE.Mesh(wallGeo, wallMat);
    right.position.set(vis.sideWallX, (vis.sideWallHeight + 1.0) / 2, 2);
    right.rotation.y = -Math.PI / 2;
    scene.add(left, right);
    this.disposables.push(wallGeo);

    const pillarGeo = new THREE.CylinderGeometry(0.32, 0.38, vis.sideWallHeight + 1.0, 12);
    this.disposables.push(pillarGeo);
    for (const sx of [-1, 1]) {
      for (const z of [-4.8, 1.5, 7.8]) {
        const p = new THREE.Mesh(pillarGeo, pillarMat);
        p.position.set(sx * (vis.sideWallX - 0.24), (vis.sideWallHeight + 1.0) / 2, z);
        addToonOutline(p, 1.14, 1.02, 1.14);
        scene.add(p);
      }
    }
  }

  private buildWindLines(scene: THREE.Scene): void {
    const group = new THREE.Group();
    this.windLineItems = [];
    const mat = new THREE.LineBasicMaterial({ color: 0x0ea5e9, transparent: true, opacity: 0.72 });
    this.disposables.push(mat);

    for (let i = 0; i < PHYSICS_CONFIG.visual.windLineCount; i++) {
      const geo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(0.7, 0, 0),
      ]);
      this.disposables.push(geo);
      const line = new THREE.Line(geo, mat);
      const x = ((i * 73) % 100) / 100 * 11 - 5.5;
      const y = 0.8 + ((i * 37) % 100) / 100 * 3.8;
      const z = -2.5 + ((i * 53) % 100) / 100 * 10;
      const speedMult = 0.85 + ((i * 19) % 50) / 100;
      line.position.set(x, y, z);
      group.add(line);
      this.windLineItems.push({ line, x, y, z, speedMult });
    }
    scene.add(group);
    this.windLinesGroup = group;
  }

  detachCanvas(): void {
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (this.renderer) {
      this.renderer.dispose();
      this.renderer = null;
    }
    for (const d of this.disposables) {
      d.dispose();
    }
    this.disposables = [];
    this.scene = null;
    this.camera = null;
    this.enemyStageGroup = null;
    this.repActor = null;
    this.mobActors = [];
    this.particlePool = [];
    this.activeBeams = [];
    this.choMesh = null;
    this.ogiMeshes = {};
    this.enemyFanMesh = null;
    this.fanPaperTextures = {};
    this.guideDots = [];
    this.trailDots = [];
    this.trailMat = null;
    this.windLinesGroup = null;
    this.windLineItems = [];
  }

  private syncMeshesToPhysics(
    isAiming: boolean,
    isEnemyWindup: boolean,
    enemyWindupProgress: number,
    aim?: AimState,
    fanId?: FanId,
  ): void {
    if (this.choMesh) {
      this.choMesh.position.set(this.cho.position.x, this.cho.position.y, this.cho.position.z);
      this.choMesh.quaternion.set(
        this.cho.quaternion.x,
        this.cho.quaternion.y,
        this.cho.quaternion.z,
        this.cho.quaternion.w,
      );
    }

    const isEnemyActive = this.activeThrower === 'enemy';

    for (const id of FAN_IDS) {
      const m = this.ogiMeshes[id];
      if (!m) continue;
      if (!isEnemyActive && this.ogi) {
        m.visible = id === this.activeFanId;
        if (m.visible) {
          m.position.set(this.ogi.position.x, this.ogi.position.y, this.ogi.position.z);
          m.quaternion.set(
            this.ogi.quaternion.x,
            this.ogi.quaternion.y,
            this.ogi.quaternion.z,
            this.ogi.quaternion.w,
          );
        }
      } else if (!isEnemyActive && isAiming && aim && fanId) {
        m.visible = id === fanId;
        if (m.visible) {
          const orig = PHYSICS_CONFIG.throwOrigin;
          const yawRad = -aim.yawDeg * DEG_TO_RAD;
          const pitchRad = (aim.pitchDeg * 0.42 + FANS[fanId].initialPitchBiasDeg) * DEG_TO_RAD;
          m.position.set(orig.x, orig.y, orig.z);
          m.rotation.set(pitchRad, yawRad, 0, 'YXZ');
        }
      } else {
        m.visible = false;
      }
    }

    if (this.enemyFanMesh) {
      if (isEnemyActive && this.ogi) {
        this.enemyFanMesh.visible = true;
        this.enemyFanMesh.position.set(this.ogi.position.x, this.ogi.position.y, this.ogi.position.z);
        this.enemyFanMesh.quaternion.set(
          this.ogi.quaternion.x,
          this.ogi.quaternion.y,
          this.ogi.quaternion.z,
          this.ogi.quaternion.w,
        );
      } else if (isEnemyWindup) {
        const eCfg = PHYSICS_CONFIG.enemyThrow;
        const pullback = Math.sin(clamp(enemyWindupProgress, 0, 1) * Math.PI * 0.5);
        this.enemyFanMesh.visible = true;
        this.enemyFanMesh.position.set(
          eCfg.origin.x,
          eCfg.origin.y + pullback * 0.25,
          eCfg.origin.z - pullback * 0.45,
        );
        this.enemyFanMesh.rotation.set(
          (eCfg.pitchDeg * 0.42 - pullback * 14) * DEG_TO_RAD,
          Math.PI,
          0,
          'YXZ',
        );
      } else {
        this.enemyFanMesh.visible = false;
      }
    }
  }

  private updateAimGuide(show: boolean, aim: AimState, fanId: FanId): void {
    if (!show) {
      for (const dot of this.guideDots) dot.visible = false;
      return;
    }

    const fan = FANS[fanId];
    const powerRatio = (aim.power - PHYSICS_CONFIG.minPower) / (PHYSICS_CONFIG.maxPower - PHYSICS_CONFIG.minPower);
    const speed =
      (PHYSICS_CONFIG.minLaunchSpeed +
        powerRatio * (PHYSICS_CONFIG.maxLaunchSpeed - PHYSICS_CONFIG.minLaunchSpeed)) *
      fan.powerScale;
    const yawRad = -aim.yawDeg * DEG_TO_RAD;
    const pitchRad = aim.pitchDeg * DEG_TO_RAD;
    const vx = -Math.sin(yawRad) * Math.cos(pitchRad) * speed;
    const vy = Math.sin(pitchRad) * speed;
    const vz = -Math.cos(yawRad) * Math.cos(pitchRad) * speed;

    const orig = PHYSICS_CONFIG.throwOrigin;
    const g = PHYSICS_CONFIG.gravity;
    for (let i = 0; i < this.guideDots.length; i++) {
      const t = (i + 1) * PHYSICS_CONFIG.visual.guideStepSec;
      const x = orig.x + vx * t;
      const y = orig.y + vy * t - 0.5 * g * t * t;
      const z = orig.z + vz * t;
      const dot = this.guideDots[i];
      if (y < 0.05) {
        dot.visible = false;
      } else {
        dot.visible = true;
        dot.position.set(x, y, z);
        const s = 1 - i / (this.guideDots.length * 1.4);
        dot.scale.setScalar(s);
      }
    }
  }

  private updateTrailDots(show: boolean, ultimateElement?: UltimateElement | null): void {
    const scaleBoost = ultimateElement ? 1.65 : 1;
    if (this.trailMat) {
      if (ultimateElement === 'water') {
        this.trailMat.color.setHex(0x38bdf8);
        this.trailMat.opacity = 0.85;
      } else if (ultimateElement === 'stone') {
        this.trailMat.color.setHex(0x4ade80);
        this.trailMat.opacity = 0.85;
      } else if (ultimateElement === 'thunder') {
        this.trailMat.color.setHex(0xfef08a);
        this.trailMat.opacity = 0.9;
      } else if (ultimateElement === 'flame') {
        this.trailMat.color.setHex(0xf97316);
        this.trailMat.opacity = 0.88;
      } else {
        this.trailMat.color.setHex(0xfff8e1);
        this.trailMat.opacity = 0.45;
      }
    }
    for (let i = 0; i < this.trailDots.length; i++) {
      const dot = this.trailDots[i];
      if (!show || i >= this.trailHistory.length) {
        dot.visible = false;
      } else {
        dot.visible = true;
        dot.position.copy(this.trailHistory[i]);
        dot.scale.setScalar((0.5 + (i / this.trailHistory.length) * 0.7) * scaleBoost);
      }
    }
  }

  private updateWindLines(wind: WindVec, calmActive: boolean): void {
    if (!this.windLinesGroup) return;
    const mag = Math.hypot(wind.x, wind.z);
    if (calmActive || mag < 0.15) {
      this.windLinesGroup.visible = false;
      return;
    }
    this.windLinesGroup.visible = true;

    const dirX = wind.x / mag;
    const dirZ = wind.z / mag;
    const lineLen = clamp(mag * 0.28, 0.35, 1.4);

    for (const item of this.windLineItems) {
      const step = (0.04 + mag * 0.035) * item.speedMult;
      item.x += dirX * step;
      item.z += dirZ * step;
      if (item.x > 6.5) item.x = -6.5;
      if (item.x < -6.5) item.x = 6.5;
      if (item.z > 8.5) item.z = -3.5;
      if (item.z < -3.5) item.z = 8.5;

      const attr = item.line.geometry.getAttribute('position') as THREE.BufferAttribute;
      attr.setXYZ(0, item.x, item.y, item.z);
      attr.setXYZ(1, item.x + dirX * lineLen, item.y, item.z + dirZ * lineLen);
      attr.needsUpdate = true;
    }
  }

  private updateEnemiesAndFx(dtSec: number, state: BoardRenderState): void {
    this.animClockSec += dtSec;

    // 敵代表：足元固定の1枚絵全体で細かい歪み（呼吸・構え沈み込み・投擲伸び・被弾波打ち・KO吹き飛び）
    if (this.repActor) {
      const r = this.repActor;
      if (r.auraRing) {
        r.auraRing.rotation.z += dtSec * 0.55;
        const pulse = 1 + Math.sin(this.animClockSec * 2.8) * 0.045;
        r.auraRing.scale.setScalar(pulse);
      }

      if (this.enemyKoActive) {
        this.enemyKoTimer += dtSec;
        const t = Math.min(1, this.enemyKoTimer / 0.8);
        r.root.position.set(r.basePos.x, r.basePos.y + Math.sin(t * Math.PI) * 1.8, r.basePos.z - t * 2.4);
        r.root.rotation.set(0, 0, t * 4.5);
        r.root.scale.setScalar(Math.max(0.01, 1 - t));
      } else {
        const breath = Math.sin(this.animClockSec * 2.1);
        let scaleX = 1 - breath * 0.015;
        let scaleY = 1 + breath * 0.024;
        let swayX = Math.sin(this.animClockSec * 1.35) * 0.045;
        let skewZ = 0;
        let waveAmp = 0;
        let wavePhase = this.animClockSec * 28;
        let recoilZ = 0;

        if (state.isEnemyWindup) {
          const p = clamp(state.enemyWindupProgress, 0, 1);
          scaleX += p * 0.07;
          scaleY -= p * 0.08;
          skewZ = -p * 0.28;
        } else if (state.isEnemyThrowing) {
          scaleX -= 0.04;
          scaleY += 0.07;
          skewZ = 0.34;
        }

        if (this.enemyRecoilTimer > 0) {
          this.enemyRecoilTimer = Math.max(0, this.enemyRecoilTimer - dtSec);
          const rt = this.enemyRecoilTimer / 0.42;
          recoilZ = -Math.sin(rt * Math.PI) * 0.42;
          waveAmp = 0.14 * rt;
          scaleX += Math.sin(rt * Math.PI * 2) * 0.06 * rt;
          scaleY -= Math.sin(rt * Math.PI * 2) * 0.05 * rt;
        }

        r.root.position.set(r.basePos.x, r.basePos.y, r.basePos.z + recoilZ);
        r.root.rotation.set(0, 0, 0);
        r.root.scale.setScalar(1);
        deformSingleSprite(r, { scaleX, scaleY, swayX, skewZ, waveAmp, wavePhase });
      }

      // 被弾カラーフラッシュ（MeshBasicMaterial の color 乗算）
      if (this.enemyHitFlashTimer > 0) {
        this.enemyHitFlashTimer = Math.max(0, this.enemyHitFlashTimer - dtSec);
        const flashOn = Math.floor(this.enemyHitFlashTimer * 24) % 2 === 0;
        r.material.color.setHex(flashOn ? 0xff7b7b : 0xffffff);
      } else {
        r.material.color.setHex(0xffffff);
      }
    }

    // 雑魚：足元固定の1枚絵全体で穏やかな呼吸としなりのみ（パーツ分割なし・飛び跳ねなし）
    for (const m of this.mobActors) {
      if (this.enemyKoActive) {
        const t = Math.min(1, this.enemyKoTimer / 0.65);
        const side = m.basePos.x >= 0 ? 1 : -1;
        m.root.position.set(
          m.basePos.x + side * t * 2.8,
          m.basePos.y + Math.sin(t * Math.PI) * 1.4,
          m.basePos.z - t * 1.2,
        );
        m.root.rotation.set(0, 0, side * t * 3.8);
        m.root.scale.setScalar(Math.max(0.01, 1 - t));
      } else {
        const breath = Math.sin(this.animClockSec * 2.4 + m.phaseOffset);
        const swayX = Math.sin(this.animClockSec * 1.6 + m.phaseOffset) * 0.04;
        m.root.position.copy(m.basePos);
        m.root.rotation.set(0, 0, 0);
        m.root.scale.setScalar(1);
        deformSingleSprite(m, {
          scaleX: 1 - breath * 0.014,
          scaleY: 1 + breath * 0.024,
          swayX,
          skewZ: 0,
          waveAmp: 0,
          wavePhase: 0,
        });
      }
    }

    // 3Dパーティクル更新
    for (const p of this.particlePool) {
      if (p.life <= 0) continue;
      p.life -= dtSec;
      if (p.life <= 0) {
        p.mesh.visible = false;
        continue;
      }
      p.vel.y -= 12 * dtSec;
      p.mesh.position.addScaledVector(p.vel, dtSec);
      p.mesh.rotation.x += 5 * dtSec;
      p.mesh.rotation.y += 4 * dtSec;
      const ratio = p.life / p.maxLife;
      p.mesh.scale.setScalar(p.baseScale * ratio);
      (p.mesh.material as THREE.MeshBasicMaterial).opacity = ratio;
    }

    // 攻撃衝撃波リング更新
    for (let i = this.activeBeams.length - 1; i >= 0; i--) {
      const b = this.activeBeams[i];
      b.elapsedMs += dtSec * MS_PER_SEC;
      const t = clamp(b.elapsedMs / b.durationMs, 0, 1);
      b.mesh.position.lerpVectors(b.startPos, b.endPos, t);
      b.mesh.scale.setScalar(0.8 + t * 2.1);
      b.mesh.rotation.x = t * Math.PI;
      (b.mesh.material as THREE.MeshBasicMaterial).opacity = 1 - t * 0.85;
      if (t >= 1) {
        this.scene?.remove(b.mesh);
        b.mesh.geometry.dispose();
        (b.mesh.material as THREE.Material).dispose();
        this.activeBeams.splice(i, 1);
      }
    }
  }

  render(state: BoardRenderState): void {
    if (!this.renderer || !this.scene || !this.camera) return;

    const nowMs = performance.now();
    const dtSec = this.lastRenderMs > 0 ? clamp((nowMs - this.lastRenderMs) / MS_PER_SEC, 0.001, 0.05) : 1 / 60;
    this.lastRenderMs = nowMs;

    this.syncMeshesToPhysics(
      state.showAimArrow,
      state.isEnemyWindup,
      state.enemyWindupProgress,
      state.aim,
      state.fanId,
    );
    this.updateAimGuide(state.showAimArrow, state.aim, state.fanId);
    this.updateTrailDots(
      state.isSimulating || state.isResultPhase || state.isEnemyThrowing || state.isEnemyResult,
      state.isEnemyThrowing || state.isEnemyResult ? null : state.ultimateElement,
    );
    this.updateWindLines(state.effectiveWind, state.calmWindActive);
    this.updateEnemiesAndFx(dtSec, state);

    // カメラワーク：スマホ縦画面基準（奥の代表＋雑魚・枕・蝶・自扇が1画面）
    const camCfg = PHYSICS_CONFIG.camera;
    let targetPos: { x: number; y: number; z: number } = camCfg.aimPos;
    let targetLook: { x: number; y: number; z: number } = camCfg.aimLookAt;
    let lerp: number = camCfg.lerpAim;

    if (state.cameraMode === 'angle') {
      targetPos = camCfg.anglePos;
      targetLook = camCfg.angleLookAt;
      lerp = camCfg.lerpSettle;
    } else if (state.isEnemyWindup || state.isEnemyThrowing || state.isEnemyResult) {
      targetPos = camCfg.enemyPos;
      targetLook = camCfg.enemyLookAt;
      lerp = camCfg.lerpSettle;
    } else if (state.isSimulating || state.isResultPhase) {
      targetPos = camCfg.settlePos;
      targetLook = camCfg.settleLookAt;
      lerp = camCfg.lerpSettle;
    }

    this.currentCamPos.lerp(new THREE.Vector3(targetPos.x, targetPos.y, targetPos.z), lerp);
    this.currentCamLook.lerp(new THREE.Vector3(targetLook.x, targetLook.y, targetLook.z), lerp);

    let sx = 0;
    let sy = 0;
    if (this.shakeIntensity > 0.005) {
      sx = (Math.random() * 2 - 1) * this.shakeIntensity;
      sy = (Math.random() * 2 - 1) * this.shakeIntensity;
      this.shakeIntensity *= Math.exp(-FX_CONFIG.shakeDecayPerSec * dtSec);
    } else {
      this.shakeIntensity = 0;
    }

    this.camera.position.set(this.currentCamPos.x + sx, this.currentCamPos.y + sy, this.currentCamPos.z);
    this.camera.lookAt(this.currentCamLook);

    this.renderer.render(this.scene, this.camera);
  }
}
