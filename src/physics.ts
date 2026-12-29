import * as CANNON from 'cannon-es';
import * as THREE from 'three';
import { DURATIONS_MS, FAN_IDS, FANS, FX_CONFIG, PHYSICS_CONFIG } from './config';
import type {
  AimState,
  BattleConfig,
  CameraMode,
  FanId,
  FanPatternStyle,
  MobVisualKind,
  RepVisualKind,
  SkillType,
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

const INK = '#23171b';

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
  ctx.fillStyle = '#dbe4f0';
  ctx.fillRect(0, 0, 512, 512);

  // チェッカー調の明るい石畳ブロック
  const tile = 128;
  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 4; col++) {
      const alt = (row + col) % 2 === 0;
      ctx.fillStyle = alt ? '#e2e8f0' : '#cbd5e1';
      ctx.fillRect(col * tile, row * tile, tile, tile);
      // 上端ハイライト（2Dセル調）
      ctx.fillStyle = alt ? 'rgba(255,255,255,0.55)' : 'rgba(255,255,255,0.32)';
      ctx.fillRect(col * tile + 4, row * tile + 4, tile - 8, 12);
      // 目地
      ctx.strokeStyle = '#64748b';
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
  // 柔らかい青光ベース
  const rad = ctx.createRadialGradient(cx, cy, 40, cx, cy, 240);
  rad.addColorStop(0, 'rgba(56, 189, 248, 0.72)');
  rad.addColorStop(0.65, 'rgba(37, 99, 235, 0.42)');
  rad.addColorStop(1, 'rgba(37, 99, 235, 0)');
  ctx.fillStyle = rad;
  ctx.beginPath();
  ctx.arc(cx, cy, 240, 0, Math.PI * 2);
  ctx.fill();

  // 金とシアンの魔法陣リング
  ctx.strokeStyle = '#fde047';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.arc(cx, cy, 210, 0, Math.PI * 2);
  ctx.stroke();

  ctx.strokeStyle = '#7dd3fc';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(cx, cy, 180, 0, Math.PI * 2);
  ctx.stroke();

  // 六芒星幾何ライン
  ctx.strokeStyle = '#fef08a';
  ctx.lineWidth = 6;
  for (let offset = 0; offset < 2; offset++) {
    ctx.beginPath();
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2 + (offset * Math.PI) / 3 - Math.PI / 2;
      const x = cx + Math.cos(a) * 176;
      const y = cy + Math.sin(a) * 176;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.stroke();
  }

  // 外周のルーン点
  ctx.fillStyle = '#ffffff';
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * Math.PI * 2;
    ctx.beginPath();
    ctx.arc(cx + Math.cos(a) * 195, cy + Math.sin(a) * 195, 7, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function drawAnimeCloud(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  fill: string,
): void {
  ctx.save();
  ctx.fillStyle = fill;
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.roundRect(x - w / 2, y - h / 2, w, h, h / 2);
  ctx.fill();
  ctx.stroke();
  ctx.beginPath();
  ctx.roundRect(x - w * 0.28, y - h * 0.85, w * 0.56, h * 0.72, h * 0.36);
  ctx.fill();
  ctx.stroke();
  ctx.fillRect(x - w * 0.27, y - h * 0.55, w * 0.54, h * 0.45);
  ctx.restore();
}

function createFantasySkyBackdropTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(1024, 512);
  // 爽やかなファンタジー昼空グラデーション
  const sky = ctx.createLinearGradient(0, 0, 0, 420);
  sky.addColorStop(0, '#0284c7');
  sky.addColorStop(0.5, '#38bdf8');
  sky.addColorStop(1, '#e0f2fe');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 1024, 512);

  // 白いアニメ雲
  drawAnimeCloud(ctx, 180, 115, 220, 48, '#ffffff');
  drawAnimeCloud(ctx, 830, 100, 240, 52, '#ffffff');
  drawAnimeCloud(ctx, 512, 82, 190, 40, '#f0f9ff');

  // 遠景の青い山並み
  ctx.fillStyle = '#60a5fa';
  ctx.beginPath();
  ctx.moveTo(0, 380);
  ctx.quadraticCurveTo(180, 210, 360, 340);
  ctx.quadraticCurveTo(512, 230, 680, 340);
  ctx.quadraticCurveTo(860, 200, 1024, 350);
  ctx.lineTo(1024, 512);
  ctx.lineTo(0, 512);
  ctx.closePath();
  ctx.fill();

  // 中央遠景のファンタジー城シルエット
  ctx.fillStyle = '#bfdbfe';
  ctx.strokeStyle = '#1e3a8a';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.roundRect(430, 205, 164, 175, 6);
  ctx.fill();
  ctx.stroke();
  for (const [tx, tw, th] of [
    [400, 46, 155],
    [488, 48, 220],
    [578, 46, 155],
  ]) {
    ctx.fillStyle = '#dbeafe';
    ctx.fillRect(tx, 380 - th, tw, th);
    ctx.strokeRect(tx, 380 - th, tw, th);
    ctx.fillStyle = '#2563eb';
    ctx.beginPath();
    ctx.moveTo(tx - 10, 380 - th);
    ctx.lineTo(tx + tw / 2, 380 - th - 54);
    ctx.lineTo(tx + tw + 10, 380 - th);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  // 浮島2つ（モンスト/パズドラ風ワールド感）
  for (const [ix, iy] of [
    [225, 225],
    [800, 205],
  ]) {
    ctx.fillStyle = '#4ade80';
    ctx.strokeStyle = INK;
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.ellipse(ix, iy, 68, 20, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#94a3b8';
    ctx.beginPath();
    ctx.moveTo(ix - 54, iy + 8);
    ctx.lineTo(ix, iy + 62);
    ctx.lineTo(ix + 54, iy + 8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  // 手前のコロシアム石欄干
  ctx.fillStyle = '#e2e8f0';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 8;
  ctx.fillRect(0, 372, 1024, 140);
  ctx.strokeRect(0, 372, 1024, 140);
  ctx.fillStyle = '#94a3b8';
  for (let x = 40; x < 1024; x += 128) {
    ctx.fillRect(x, 386, 80, 126);
    ctx.strokeRect(x, 386, 80, 126);
  }
  // 欄干の青い紋章バナー
  for (const bx of [190, 834]) {
    ctx.fillStyle = '#2563eb';
    ctx.strokeStyle = '#fde047';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(bx - 36, 376);
    ctx.lineTo(bx + 36, 376);
    ctx.lineTo(bx + 36, 466);
    ctx.lineTo(bx, 496);
    ctx.lineTo(bx - 36, 466);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createColosseumWallTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256, 512);
  const sky = ctx.createLinearGradient(0, 0, 0, 320);
  sky.addColorStop(0, '#38bdf8');
  sky.addColorStop(1, '#e0f2fe');
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, 256, 320);

  // 石造りの手すり・壁
  ctx.fillStyle = '#cbd5e1';
  ctx.fillRect(0, 310, 256, 202);
  ctx.fillStyle = '#94a3b8';
  ctx.fillRect(0, 420, 256, 92);

  // アーチ支柱
  ctx.fillStyle = '#e2e8f0';
  ctx.strokeStyle = INK;
  ctx.lineWidth = 8;
  ctx.fillRect(0, 0, 34, 512);
  ctx.strokeRect(0, 0, 34, 512);
  ctx.fillRect(222, 0, 34, 512);
  ctx.strokeRect(222, 0, 34, 512);

  // 上部アーチ
  ctx.fillStyle = '#cbd5e1';
  ctx.fillRect(0, 0, 256, 52);
  ctx.strokeRect(0, 0, 256, 52);

  // バナー
  ctx.fillStyle = '#ef4444';
  ctx.strokeStyle = '#fde047';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(88, 56);
  ctx.lineTo(168, 56);
  ctx.lineTo(168, 224);
  ctx.lineTo(128, 260);
  ctx.lineTo(88, 224);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createPedestalSideTexture(): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256, 256);
  const g = ctx.createLinearGradient(0, 0, 0, 256);
  g.addColorStop(0, '#94a3b8');
  g.addColorStop(1, '#475569');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 256, 256);

  // 石ブロック線
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.moveTo(0, 86);
  ctx.lineTo(256, 86);
  ctx.moveTo(0, 172);
  ctx.lineTo(256, 172);
  ctx.stroke();

  // 太い黒枠＋金枠
  ctx.strokeStyle = INK;
  ctx.lineWidth = 14;
  ctx.strokeRect(7, 7, 242, 242);
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 5;
  ctx.strokeRect(24, 24, 208, 208);

  // 発光する中央のクリスタル紋章（文字なし・完全ファンタジー）
  ctx.fillStyle = '#0ea5e9';
  ctx.strokeStyle = '#e0f2fe';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.moveTo(128, 60);
  ctx.lineTo(180, 128);
  ctx.lineTo(128, 196);
  ctx.lineTo(76, 128);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = '#fef08a';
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
  ctx.fillStyle = '#1d4ed8';
  ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = '#facc15';
  ctx.lineWidth = 8;
  ctx.strokeRect(10, 10, 108, 108);
  ctx.strokeStyle = INK;
  ctx.lineWidth = 6;
  ctx.strokeRect(3, 3, 122, 122);
  ctx.fillStyle = '#38bdf8';
  ctx.beginPath();
  ctx.arc(64, 64, 26, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createFanPaperTexture(style: FanPatternStyle, baseColor: string, accentColor: string): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 256);
  ctx.fillStyle = baseColor;
  ctx.fillRect(0, 0, 512, 256);

  if (style === 'seigaiha') {
    // アクア・ウォータークリスタルウェーブ
    const g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, '#7dd3fc');
    g.addColorStop(0.55, '#2563eb');
    g.addColorStop(1, '#1e40af');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 512, 256);

    ctx.strokeStyle = '#e0f2fe';
    ctx.lineWidth = 6;
    for (let x = 64; x <= 448; x += 96) {
      ctx.beginPath();
      ctx.arc(x, 150, 56, Math.PI, 0);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,0.28)';
      ctx.beginPath();
      ctx.moveTo(x, 46);
      ctx.lineTo(x + 26, 98);
      ctx.lineTo(x, 150);
      ctx.lineTo(x - 26, 98);
      ctx.closePath();
      ctx.fill();
    }
  } else if (style === 'gold_leaf') {
    // ナイトシールド／ドラゴンオーブ
    ctx.fillStyle = accentColor;
    ctx.beginPath();
    ctx.roundRect(24, 18, 464, 48, 22);
    ctx.fill();
    ctx.strokeStyle = INK;
    ctx.lineWidth = 6;
    ctx.stroke();

    for (const [sx, sy, sr] of [
      [110, 155, 32],
      [256, 165, 46],
      [402, 155, 32],
    ]) {
      ctx.fillStyle = accentColor;
      ctx.beginPath();
      ctx.arc(sx, sy, sr, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
  } else if (style === 'wakakusa') {
    // エメラルド若草 × 白い風スワール
    const g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, '#6ee7b7');
    g.addColorStop(0.5, '#10b981');
    g.addColorStop(1, '#047857');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 512, 256);

    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    for (let i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.moveTo(24 + i * 28, 70 + i * 52);
      ctx.quadraticCurveTo(256, 12 + i * 56, 488 - i * 28, 74 + i * 52);
      ctx.stroke();
    }
  } else {
    // 鮮やかな朱橙 × 金ダイヤ
    const g = ctx.createLinearGradient(0, 0, 0, 256);
    g.addColorStop(0, '#fb923c');
    g.addColorStop(0.55, '#ea580c');
    g.addColorStop(1, '#c2410c');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 512, 256);

    ctx.fillStyle = accentColor;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 4;
    for (let x = 64; x <= 448; x += 96) {
      for (const y of [86, 178]) {
        ctx.beginPath();
        ctx.moveTo(x, y - 34);
        ctx.lineTo(x + 34, y);
        ctx.lineTo(x, y + 34);
        ctx.lineTo(x - 34, y);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      }
    }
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
    ctx.strokeStyle = 'rgba(35,23,27,0.34)';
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

  // 台座（サファイアブルー＋ゴールドリング＋太め黒輪郭）
  const baseMat = new THREE.MeshToonMaterial({ color: 0x2563eb, gradientMap: toonMap });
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

  // クリスタルウィング型の的プレート
  const shape = new THREE.Shape();
  shape.moveTo(0, -0.24);
  shape.lineTo(0.28, 0.06);
  shape.lineTo(0.14, 0.28);
  shape.lineTo(0, 0.16);
  shape.lineTo(-0.14, 0.28);
  shape.lineTo(-0.28, 0.06);
  shape.closePath();

  const finGeo = new THREE.ExtrudeGeometry(shape, {
    depth: c.finDepth * 0.72,
    bevelEnabled: true,
    bevelThickness: 0.018,
    bevelSize: 0.015,
    bevelSegments: 2,
  });
  finGeo.center();

  const finMat = new THREE.MeshToonMaterial({ color: 0xfacc15, gradientMap: toonMap });
  const fin = new THREE.Mesh(finGeo, finMat);
  fin.position.y = c.finOffsetY;
  fin.castShadow = true;
  fin.receiveShadow = true;
  addToonOutline(fin, 1.12, 1.12, 1.28);
  group.add(fin);

  const accentGeo = new THREE.OctahedronGeometry(0.11, 0);
  const accentMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
  const gem = new THREE.Mesh(accentGeo, accentMat);
  gem.position.set(0, c.finOffsetY + 0.02, 0);
  gem.scale.set(0.95, 1.2, 0.65);
  group.add(gem);

  return group;
}

interface EnemyActor {
  root: THREE.Group;
  rightArm: THREE.Group;
  propGroup?: THREE.Group;
  basePos: THREE.Vector3;
  phaseOffset: number;
  kind: RepVisualKind | MobVisualKind;
  materials: THREE.MeshToonMaterial[];
  auraRing?: THREE.Mesh;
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
  const [c, ctx] = makeCanvas(512, 512);
  ctx.clearRect(0, 0, 512, 512);

  if (kind === 'noble') {
    // キングスライム（王道ファンタジーのぷるんとした青い王者スライム）
    const bodyGrad = ctx.createLinearGradient(0, 140, 0, 468);
    bodyGrad.addColorStop(0, '#60a5fa');
    bodyGrad.addColorStop(0.65, '#2563eb');
    bodyGrad.addColorStop(1, '#1d4ed8');
    ctx.beginPath();
    ctx.moveTo(82, 392);
    ctx.bezierCurveTo(64, 240, 154, 152, 256, 152);
    ctx.bezierCurveTo(358, 152, 448, 240, 430, 392);
    ctx.quadraticCurveTo(256, 466, 82, 392);
    ctx.closePath();
    ctx.fillStyle = bodyGrad;
    ctx.strokeStyle = INK;
    ctx.lineWidth = 14;
    ctx.lineJoin = 'round';
    ctx.fill();
    ctx.stroke();

    // ぷるんハイライト
    ctx.fillStyle = 'rgba(255,255,255,0.65)';
    ctx.beginPath();
    ctx.ellipse(174, 232, 38, 20, -0.55, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(146, 272, 12, 0, Math.PI * 2);
    ctx.fill();

    // 王冠
    ctx.beginPath();
    ctx.moveTo(166, 166);
    ctx.lineTo(154, 72);
    ctx.lineTo(212, 118);
    ctx.lineTo(256, 52);
    ctx.lineTo(300, 118);
    ctx.lineTo(358, 72);
    ctx.lineTo(346, 166);
    ctx.closePath();
    strokeAndFill(ctx, '#facc15', 12);
    ctx.beginPath();
    ctx.arc(256, 128, 16, 0, Math.PI * 2);
    strokeAndFill(ctx, '#ef4444', 6);
    ctx.beginPath();
    ctx.arc(204, 138, 10, 0, Math.PI * 2);
    strokeAndFill(ctx, '#38bdf8', 5);
    ctx.beginPath();
    ctx.arc(308, 138, 10, 0, Math.PI * 2);
    strokeAndFill(ctx, '#38bdf8', 5);

    // 凛々しいアニメ顔
    drawAnimeEye(ctx, 206, 290, 26, 28, '#1e3a8a', false);
    drawAnimeEye(ctx, 306, 290, 26, 28, '#1e3a8a', false);
    ctx.fillStyle = 'rgba(244, 114, 182, 0.35)';
    ctx.beginPath();
    ctx.ellipse(164, 336, 20, 10, 0, 0, Math.PI * 2);
    ctx.ellipse(348, 336, 20, 10, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(256, 334, 34, 0.08 * Math.PI, 0.92 * Math.PI);
    ctx.closePath();
    strokeAndFill(ctx, '#e11d48', 8);
  } else if (kind === 'boss') {
    // ダークドラゴン（王道ボス：翼・角・鱗・燃える瞳）
    // 翼（左右）
    ctx.beginPath();
    ctx.moveTo(192, 236);
    ctx.lineTo(26, 110);
    ctx.lineTo(74, 214);
    ctx.lineTo(38, 290);
    ctx.lineTo(138, 316);
    ctx.closePath();
    strokeAndFill(ctx, '#6d28d9', 12);
    ctx.beginPath();
    ctx.moveTo(320, 236);
    ctx.lineTo(486, 110);
    ctx.lineTo(438, 214);
    ctx.lineTo(474, 290);
    ctx.lineTo(374, 316);
    ctx.closePath();
    strokeAndFill(ctx, '#6d28d9', 12);

    // 胴体
    ctx.beginPath();
    ctx.moveTo(148, 456);
    ctx.quadraticCurveTo(132, 300, 196, 236);
    ctx.lineTo(316, 236);
    ctx.quadraticCurveTo(380, 300, 364, 456);
    ctx.closePath();
    strokeAndFill(ctx, '#4c1d95', 13);

    // お腹の装甲（金クリーム）
    ctx.beginPath();
    ctx.ellipse(256, 356, 66, 92, 0, 0, Math.PI * 2);
    strokeAndFill(ctx, '#fde68a', 9);
    ctx.strokeStyle = '#d97706';
    ctx.lineWidth = 6;
    for (const y of [310, 352, 394]) {
      ctx.beginPath();
      ctx.moveTo(206, y);
      ctx.quadraticCurveTo(256, y + 14, 306, y);
      ctx.stroke();
    }

    // 頭
    ctx.beginPath();
    ctx.ellipse(256, 188, 92, 80, 0, 0, Math.PI * 2);
    strokeAndFill(ctx, '#5b21b6', 13);

    // ツノ（黄金）
    ctx.beginPath();
    ctx.moveTo(188, 134);
    ctx.quadraticCurveTo(132, 62, 166, 26);
    ctx.quadraticCurveTo(212, 68, 224, 120);
    ctx.closePath();
    strokeAndFill(ctx, '#facc15', 10);
    ctx.beginPath();
    ctx.moveTo(324, 134);
    ctx.quadraticCurveTo(380, 62, 346, 26);
    ctx.quadraticCurveTo(300, 68, 288, 120);
    ctx.closePath();
    strokeAndFill(ctx, '#facc15', 10);

    // 燃える瞳・キバ
    drawAnimeEye(ctx, 214, 180, 24, 18, '#f43f5e', true);
    drawAnimeEye(ctx, 298, 180, 24, 18, '#f43f5e', true);
    ctx.beginPath();
    ctx.moveTo(192, 226);
    ctx.quadraticCurveTo(256, 204, 320, 226);
    ctx.quadraticCurveTo(256, 266, 192, 226);
    strokeAndFill(ctx, '#881337', 8);
    // キバ
    for (const tx of [214, 298]) {
      ctx.beginPath();
      ctx.moveTo(tx - 12, 222);
      ctx.lineTo(tx, 246);
      ctx.lineTo(tx + 12, 222);
      ctx.closePath();
      strokeAndFill(ctx, '#ffffff', 5);
    }
  } else if (kind === 'wind_boy') {
    // ウィンドゴブリン
    // とがった耳
    ctx.beginPath();
    ctx.moveTo(176, 188);
    ctx.lineTo(84, 142);
    ctx.lineTo(164, 226);
    ctx.closePath();
    strokeAndFill(ctx, '#4ade80', 11);
    ctx.beginPath();
    ctx.moveTo(336, 188);
    ctx.lineTo(428, 142);
    ctx.lineTo(348, 226);
    ctx.closePath();
    strokeAndFill(ctx, '#4ade80', 11);
    // 胴体（冒険者ベスト）
    ctx.beginPath();
    ctx.roundRect(156, 276, 200, 192, 42);
    strokeAndFill(ctx, '#0284c7', 12);
    ctx.beginPath();
    ctx.roundRect(154, 376, 204, 38, 12);
    strokeAndFill(ctx, '#92400e', 10);
    // 頭
    ctx.beginPath();
    ctx.arc(256, 194, 92, 0, Math.PI * 2);
    strokeAndFill(ctx, '#4ade80', 12);
    // バンダナ
    ctx.beginPath();
    ctx.roundRect(166, 122, 180, 32, 14);
    strokeAndFill(ctx, '#fde047', 9);
    // ニヤリ表情
    drawAnimeEye(ctx, 218, 196, 21, 20, '#f59e0b', true);
    drawAnimeEye(ctx, 294, 196, 21, 20, '#f59e0b', true);
    ctx.beginPath();
    ctx.arc(256, 232, 26, 0.08 * Math.PI, 0.92 * Math.PI);
    ctx.closePath();
    strokeAndFill(ctx, '#dc2626', 7);
  } else if (kind === 'tengu') {
    // ストームインプ（小悪魔・嵐属性）
    // 翼
    ctx.beginPath();
    ctx.moveTo(164, 286);
    ctx.lineTo(54, 196);
    ctx.lineTo(94, 296);
    ctx.lineTo(154, 340);
    ctx.closePath();
    strokeAndFill(ctx, '#312e81', 11);
    ctx.beginPath();
    ctx.moveTo(348, 286);
    ctx.lineTo(458, 196);
    ctx.lineTo(418, 296);
    ctx.lineTo(358, 340);
    ctx.closePath();
    strokeAndFill(ctx, '#312e81', 11);
    // 胴体
    ctx.beginPath();
    ctx.roundRect(160, 272, 192, 196, 46);
    strokeAndFill(ctx, '#4338ca', 12);
    // 頭
    ctx.beginPath();
    ctx.arc(256, 190, 92, 0, Math.PI * 2);
    strokeAndFill(ctx, '#6366f1', 12);
    // 小さなツノ
    for (const [hx, dx] of [
      [196, -24],
      [316, 24],
    ]) {
      ctx.beginPath();
      ctx.moveTo(hx - 18, 128);
      ctx.lineTo(hx + dx, 62);
      ctx.lineTo(hx + 22, 118);
      ctx.closePath();
      strokeAndFill(ctx, '#facc15', 9);
    }
    drawAnimeEye(ctx, 218, 192, 22, 20, '#fde047', true);
    drawAnimeEye(ctx, 294, 192, 22, 20, '#fde047', true);
    ctx.beginPath();
    ctx.arc(256, 232, 24, 0.1 * Math.PI, 0.9 * Math.PI);
    ctx.closePath();
    strokeAndFill(ctx, '#f43f5e', 7);
  } else {
    // ルーンメイジ（赤金とんがり帽子の支援魔導士）
    // ローブ
    ctx.beginPath();
    ctx.moveTo(140, 466);
    ctx.quadraticCurveTo(156, 290, 204, 260);
    ctx.lineTo(308, 260);
    ctx.quadraticCurveTo(356, 290, 372, 466);
    ctx.closePath();
    strokeAndFill(ctx, '#dc2626', 12);
    ctx.beginPath();
    ctx.roundRect(166, 368, 180, 36, 12);
    strokeAndFill(ctx, '#facc15', 9);
    // 頭
    ctx.beginPath();
    ctx.arc(256, 206, 84, 0, Math.PI * 2);
    strokeAndFill(ctx, '#fde2c4', 12);
    // とんがり魔法帽子
    ctx.beginPath();
    ctx.ellipse(256, 146, 134, 28, 0, 0, Math.PI * 2);
    strokeAndFill(ctx, '#b91c1c', 12);
    ctx.beginPath();
    ctx.moveTo(180, 144);
    ctx.quadraticCurveTo(222, 22, 314, 48);
    ctx.quadraticCurveTo(298, 108, 332, 144);
    ctx.closePath();
    strokeAndFill(ctx, '#dc2626', 12);
    // 帽子スター
    ctx.beginPath();
    ctx.arc(256, 108, 16, 0, Math.PI * 2);
    strokeAndFill(ctx, '#fde047', 6);
    // ニコニコ目
    drawAnimeEye(ctx, 222, 210, 18, 20, '#f59e0b');
    drawAnimeEye(ctx, 290, 210, 18, 20, '#f59e0b');
    ctx.fillStyle = 'rgba(244, 114, 182, 0.42)';
    ctx.beginPath();
    ctx.arc(194, 232, 14, 0, Math.PI * 2);
    ctx.arc(318, 232, 14, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(256, 240, 20, 0, Math.PI);
    ctx.closePath();
    strokeAndFill(ctx, '#e11d48', 6);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createPropTexture(kind: RepVisualKind | MobVisualKind): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256, 256);
  ctx.clearRect(0, 0, 256, 256);

  if (kind === 'wind_boy') {
    // 大きな風の葉ワンド
    ctx.beginPath();
    ctx.roundRect(114, 138, 26, 98, 10);
    strokeAndFill(ctx, '#78350f', 9);
    ctx.beginPath();
    ctx.moveTo(128, 16);
    ctx.bezierCurveTo(212, 42, 218, 142, 128, 164);
    ctx.bezierCurveTo(38, 142, 44, 42, 128, 16);
    strokeAndFill(ctx, '#22c55e', 11);
    ctx.strokeStyle = '#dcfce7';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.moveTo(128, 34);
    ctx.lineTo(128, 152);
    ctx.stroke();
  } else if (kind === 'tengu') {
    // 嵐の魔法杖
    ctx.beginPath();
    ctx.roundRect(114, 92, 26, 148, 10);
    strokeAndFill(ctx, '#1e1b4b', 9);
    ctx.beginPath();
    ctx.arc(128, 86, 56, 0, Math.PI * 2);
    strokeAndFill(ctx, '#38bdf8', 11);
    ctx.beginPath();
    ctx.arc(128, 86, 24, 0, Math.PI * 2);
    strokeAndFill(ctx, '#fde047', 7);
  } else if (kind === 'drummer') {
    // 光るルーン星杖
    ctx.beginPath();
    ctx.roundRect(114, 102, 26, 138, 10);
    strokeAndFill(ctx, '#92400e', 9);
    ctx.beginPath();
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
      const r = i % 2 === 0 ? 64 : 28;
      const x = 128 + Math.cos(a) * r;
      const y = 84 + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    strokeAndFill(ctx, '#facc15', 10);
  } else if (kind === 'noble') {
    // キングスライムの青いぷるんハンド
    ctx.beginPath();
    ctx.ellipse(134, 128, 62, 52, 0, 0, Math.PI * 2);
    strokeAndFill(ctx, '#3b82f6', 11);
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    ctx.beginPath();
    ctx.ellipse(116, 108, 22, 12, -0.4, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // ダークドラゴンの爪腕
    ctx.beginPath();
    ctx.roundRect(56, 106, 128, 86, 26);
    strokeAndFill(ctx, '#6d28d9', 11);
    ctx.beginPath();
    ctx.moveTo(166, 98);
    ctx.lineTo(222, 66);
    ctx.lineTo(192, 132);
    ctx.lineTo(232, 146);
    ctx.lineTo(174, 174);
    ctx.closePath();
    strokeAndFill(ctx, '#facc15', 9);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildCharacterShadow(radiusX: number, radiusZ: number): THREE.Mesh {
  const geo = new THREE.CircleGeometry(1, 24);
  const mat = new THREE.MeshBasicMaterial({
    color: 0x1a2e18,
    transparent: true,
    opacity: 0.32,
  });
  const s = new THREE.Mesh(geo, mat);
  s.rotation.x = -Math.PI / 2;
  s.scale.set(radiusX, radiusZ, 1);
  s.position.y = 0.03;
  return s;
}

function buildRepresentativeActor(kind: RepVisualKind, pos: { x: number; y: number; z: number }): EnemyActor {
  const root = new THREE.Group();
  const isBoss = kind === 'boss';
  const materials: THREE.MeshToonMaterial[] = [];

  root.add(buildCharacterShadow(isBoss ? 1.55 : 1.32, isBoss ? 0.72 : 0.62));

  let auraRing: THREE.Mesh | undefined;
  if (isBoss) {
    const [ac, actx] = makeCanvas(256, 256);
    actx.strokeStyle = '#fde047';
    actx.lineWidth = 10;
    actx.beginPath();
    actx.arc(128, 128, 92, 0, Math.PI * 2);
    actx.stroke();
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      actx.fillStyle = i % 2 === 0 ? '#fde047' : '#fb923c';
      actx.beginPath();
      actx.moveTo(128 + Math.cos(a) * 90, 128 + Math.sin(a) * 90);
      actx.lineTo(128 + Math.cos(a - 0.14) * 124, 128 + Math.sin(a - 0.14) * 124);
      actx.lineTo(128 + Math.cos(a + 0.14) * 124, 128 + Math.sin(a + 0.14) * 124);
      actx.closePath();
      actx.fill();
    }
    const auraTex = new THREE.CanvasTexture(ac);
    auraTex.colorSpace = THREE.SRGBColorSpace;
    const auraMat = new THREE.MeshBasicMaterial({ map: auraTex, transparent: true, opacity: 0.85, side: THREE.DoubleSide });
    auraRing = new THREE.Mesh(new THREE.PlaneGeometry(4.1, 4.1), auraMat);
    auraRing.position.set(0, 2.0, -0.25);
    root.add(auraRing);
  }

  const size = isBoss ? 3.55 : 3.05;
  const bodyTex = createCharacterBodyTexture(kind);
  const bodyMat = new THREE.MeshToonMaterial({
    map: bodyTex,
    transparent: true,
    alphaTest: 0.1,
    side: THREE.DoubleSide,
  });
  materials.push(bodyMat);
  const bodyPlane = new THREE.Mesh(new THREE.PlaneGeometry(size, size), bodyMat);
  bodyPlane.position.y = size * 0.48;
  root.add(bodyPlane);

  const rightArm = new THREE.Group();
  rightArm.position.set(isBoss ? 1.0 : 0.82, isBoss ? 1.72 : 1.48, 0.12);
  const armTex = createPropTexture(kind);
  const armMat = new THREE.MeshToonMaterial({
    map: armTex,
    transparent: true,
    alphaTest: 0.1,
    side: THREE.DoubleSide,
  });
  materials.push(armMat);
  const armPlane = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 1.4), armMat);
  armPlane.position.set(0.22, 0.08, 0);
  rightArm.add(armPlane);
  root.add(rightArm);

  root.position.set(pos.x, pos.y, pos.z);
  return {
    root,
    rightArm,
    basePos: new THREE.Vector3(pos.x, pos.y, pos.z),
    phaseOffset: 0,
    kind,
    materials,
    auraRing,
  };
}

function buildMobActor(kind: MobVisualKind, pos: { x: number; y: number; z: number }, index: number): EnemyActor {
  const root = new THREE.Group();
  const materials: THREE.MeshToonMaterial[] = [];

  root.add(buildCharacterShadow(0.95, 0.48));

  const size = 2.25;
  const bodyTex = createCharacterBodyTexture(kind);
  const bodyMat = new THREE.MeshToonMaterial({
    map: bodyTex,
    transparent: true,
    alphaTest: 0.1,
    side: THREE.DoubleSide,
  });
  materials.push(bodyMat);
  const bodyPlane = new THREE.Mesh(new THREE.PlaneGeometry(size, size), bodyMat);
  bodyPlane.position.y = size * 0.48;
  root.add(bodyPlane);

  const rightArm = new THREE.Group();
  const propGroup = new THREE.Group();
  const propTex = createPropTexture(kind);
  const propMat = new THREE.MeshToonMaterial({
    map: propTex,
    transparent: true,
    alphaTest: 0.1,
    side: THREE.DoubleSide,
  });
  materials.push(propMat);
  const propPlane = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 1.3), propMat);
  if (kind === 'drummer') {
    rightArm.position.set(0, 0.72, 0.16);
    propPlane.position.set(0, 0, 0);
  } else {
    rightArm.position.set(pos.x < 0 ? 0.65 : -0.65, 1.05, 0.14);
    propPlane.position.set(0, 0.36, 0);
  }
  propGroup.add(propPlane);
  rightArm.add(propGroup);
  root.add(rightArm);

  root.position.set(pos.x, pos.y, pos.z);
  return {
    root,
    rightArm,
    propGroup,
    basePos: new THREE.Vector3(pos.x, pos.y, pos.z),
    phaseOffset: index * 1.9 + 0.6,
    kind,
    materials,
  };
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
    scene.background = new THREE.Color(0x7dd3fc);
    scene.fog = new THREE.Fog(0x7dd3fc, 22, 48);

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

    // 明るくパキッとしたトゥーン昼間ライティング
    const toonMap = createToonGradientMap();
    this.disposables.push(toonMap);

    const hemi = new THREE.HemisphereLight(0xffffff, 0x93c5fd, 1.38);
    scene.add(hemi);

    const key = new THREE.DirectionalLight(0xffffff, 1.25);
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

    // 投擲ラインの目印（シアン発光）
    const lineGeo = new THREE.BoxGeometry(6.8, 0.02, 0.16);
    const lineMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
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

    // 敵代表専用の扇メッシュ（鮮やかロイヤルパープル×金星雲）
    const eCfg = PHYSICS_CONFIG.enemyThrow;
    const enemyTex = createFanPaperTexture('gold_leaf', eCfg.fanColor, eCfg.fanAccentColor);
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
    const pillarMat = new THREE.MeshToonMaterial({ color: 0xe2e8f0, gradientMap: toonMap });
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

  private updateTrailDots(show: boolean): void {
    for (let i = 0; i < this.trailDots.length; i++) {
      const dot = this.trailDots[i];
      if (!show || i >= this.trailHistory.length) {
        dot.visible = false;
      } else {
        dot.visible = true;
        dot.position.copy(this.trailHistory[i]);
        dot.scale.setScalar(0.5 + (i / this.trailHistory.length) * 0.7);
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

    // 敵代表アニメーション（待機揺れ・構え振りかぶり・投擲振り抜き・被弾のけぞり・KO吹き飛び）
    if (this.repActor) {
      const r = this.repActor;
      const idleBob = Math.sin(this.animClockSec * 2.6) * 0.045;
      const breathe = 1 + Math.sin(this.animClockSec * 2.6) * 0.025;
      if (r.auraRing) {
        r.auraRing.rotation.z += dtSec * 0.65;
        const pulse = 1 + Math.sin(this.animClockSec * 3.2) * 0.06;
        r.auraRing.scale.setScalar(pulse);
      }

      if (this.enemyKoActive) {
        this.enemyKoTimer += dtSec;
        const t = Math.min(1, this.enemyKoTimer / 0.8);
        r.root.position.set(r.basePos.x, r.basePos.y + Math.sin(t * Math.PI) * 1.8, r.basePos.z - t * 2.4);
        r.root.rotation.set(0, 0, t * 4.5);
        r.root.scale.setScalar(Math.max(0.01, 1 - t));
      } else {
        let recoilZ = 0;
        let recoilRotZ = 0;
        if (this.enemyRecoilTimer > 0) {
          this.enemyRecoilTimer = Math.max(0, this.enemyRecoilTimer - dtSec);
          const rt = this.enemyRecoilTimer / 0.42;
          recoilZ = -Math.sin(rt * Math.PI) * 0.45;
          recoilRotZ = Math.sin(rt * Math.PI * 3) * 0.16 * rt;
        }
        r.root.position.set(r.basePos.x, r.basePos.y + idleBob, r.basePos.z + recoilZ);
        r.root.rotation.set(0, 0, recoilRotZ);
        r.root.scale.set(1 / breathe, breathe, 1);

        if (state.isEnemyWindup) {
          const p = clamp(state.enemyWindupProgress, 0, 1);
          r.rightArm.rotation.set(0, 0, 0.25 + p * 0.78);
        } else if (state.isEnemyThrowing) {
          r.rightArm.rotation.set(0, 0, -0.72);
        } else {
          r.rightArm.rotation.set(0, 0, Math.sin(this.animClockSec * 2.2) * 0.12);
        }
      }

      // 被弾白赤フラッシュ
      if (this.enemyHitFlashTimer > 0) {
        this.enemyHitFlashTimer = Math.max(0, this.enemyHitFlashTimer - dtSec);
        const flashOn = Math.floor(this.enemyHitFlashTimer * 24) % 2 === 0;
        for (const m of r.materials) {
          m.emissive.setHex(flashOn ? 0xffffff : 0xef4444);
          m.emissiveIntensity = flashOn ? 0.85 : 0.45;
        }
      } else {
        for (const m of r.materials) {
          m.emissive.setHex(0x000000);
          m.emissiveIntensity = 0;
        }
      }
    }

    // 雑魚アニメーション（団扇パタパタ / 小鼓ポンポン / 代表KO時に一斉撤退）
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
        const speed = m.kind === 'tengu' ? 8.5 : m.kind === 'wind_boy' ? 6.0 : 5.2;
        const wave = Math.sin(this.animClockSec * speed + m.phaseOffset);
        const bounce = 1 + Math.abs(wave) * 0.04;
        m.root.position.set(m.basePos.x, m.basePos.y + Math.abs(wave) * 0.09, m.basePos.z);
        m.root.rotation.set(0, 0, wave * 0.045);
        m.root.scale.set(1 / bounce, bounce, 1);
        if (m.kind === 'drummer') {
          m.rightArm.position.y = 0.72 + Math.abs(wave) * 0.14;
          m.rightArm.rotation.set(0, 0, wave * 0.18);
        } else {
          m.rightArm.rotation.set(0, 0, wave * 0.42);
        }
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
    this.updateTrailDots(state.isSimulating || state.isResultPhase || state.isEnemyThrowing || state.isEnemyResult);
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
