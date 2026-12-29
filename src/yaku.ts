import * as CANNON from 'cannon-es';
import { YAKU_TABLE, YAKU_THRESHOLDS } from './config';
import type { PhysicsMetrics, YakuEvaluation, YakuId } from './types';

interface Bounds3D {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
}

const RAD_TO_DEG = 180 / Math.PI;
const RIGHT_ANGLE_DEG = 90;
const WORLD_UP = new CANNON.Vec3(0, 1, 0);
const CYL_SAMPLE_SEGMENTS = 12;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function shapeLocalSamplePoints(shape: CANNON.Shape): CANNON.Vec3[] {
  const pts: CANNON.Vec3[] = [];
  if (shape instanceof CANNON.Box) {
    const { x: hx, y: hy, z: hz } = shape.halfExtents;
    // 8頂点 + 12辺中点 + 6面中心 = 26点
    for (const sx of [-1, 0, 1]) {
      for (const sy of [-1, 0, 1]) {
        for (const sz of [-1, 0, 1]) {
          if (sx === 0 && sy === 0 && sz === 0) continue;
          pts.push(new CANNON.Vec3(sx * hx, sy * hy, sz * hz));
        }
      }
    }
    return pts;
  }

  if (shape instanceof CANNON.Cylinder) {
    const halfH = shape.height * 0.5;
    pts.push(new CANNON.Vec3(0, -halfH, 0));
    pts.push(new CANNON.Vec3(0, halfH, 0));
    for (let i = 0; i < CYL_SAMPLE_SEGMENTS; i++) {
      const th = (i / CYL_SAMPLE_SEGMENTS) * Math.PI * 2;
      const c = Math.cos(th);
      const s = Math.sin(th);
      pts.push(new CANNON.Vec3(-shape.radiusBottom * s, -halfH, shape.radiusBottom * c));
      pts.push(new CANNON.Vec3(-shape.radiusTop * s, halfH, shape.radiusTop * c));
    }
    return pts;
  }

  pts.push(new CANNON.Vec3(0, 0, 0));
  return pts;
}

function getWorldSamplePoints(body: CANNON.Body): CANNON.Vec3[] {
  const worldPts: CANNON.Vec3[] = [];
  const tempLocal = new CANNON.Vec3();
  const tempRot = new CANNON.Vec3();

  for (let i = 0; i < body.shapes.length; i++) {
    const shape = body.shapes[i];
    const offset = body.shapeOffsets[i];
    const orientation = body.shapeOrientations[i];
    const locals = shapeLocalSamplePoints(shape);
    for (const lp of locals) {
      orientation.vmult(lp, tempLocal);
      tempLocal.vadd(offset, tempLocal);
      body.quaternion.vmult(tempLocal, tempRot);
      worldPts.push(tempRot.vadd(body.position));
    }
  }
  return worldPts;
}

function getWorldBoundsFromPoints(pts: CANNON.Vec3[]): Bounds3D {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;

  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
  }
  return { minX, maxX, minY, maxY, minZ, maxZ };
}

function pointToShapeDistance(worldPt: CANNON.Vec3, body: CANNON.Body, shapeIndex: number): number {
  const shape = body.shapes[shapeIndex];
  const offset = body.shapeOffsets[shapeIndex];
  const orientation = body.shapeOrientations[shapeIndex];

  const invBody = body.quaternion.conjugate();
  const rel = worldPt.vsub(body.position);
  const bodyLocal = invBody.vmult(rel).vsub(offset);
  const shapeLocal = orientation.conjugate().vmult(bodyLocal);

  if (shape instanceof CANNON.Box) {
    const { x: hx, y: hy, z: hz } = shape.halfExtents;
    const dx = Math.max(Math.abs(shapeLocal.x) - hx, 0);
    const dy = Math.max(Math.abs(shapeLocal.y) - hy, 0);
    const dz = Math.max(Math.abs(shapeLocal.z) - hz, 0);
    return Math.hypot(dx, dy, dz);
  }

  if (shape instanceof CANNON.Cylinder) {
    const halfH = shape.height * 0.5;
    const t = clamp((shapeLocal.y + halfH) / Math.max(shape.height, 0.0001), 0, 1);
    const rAtY = shape.radiusBottom + (shape.radiusTop - shape.radiusBottom) * t;
    const radial = Math.hypot(shapeLocal.x, shapeLocal.z);
    const dr = Math.max(radial - rAtY, 0);
    const dy = Math.max(Math.abs(shapeLocal.y) - halfH, 0);
    return Math.hypot(dr, dy);
  }

  return Math.max(0, shapeLocal.length());
}

function areBodiesInContact(world: CANNON.World, a: CANNON.Body, b: CANNON.Body): boolean {
  for (const c of world.contacts) {
    if ((c.bi === a && c.bj === b) || (c.bi === b && c.bj === a)) {
      return true;
    }
  }
  return false;
}

function minDistanceBetweenBodies(
  world: CANNON.World,
  bodyA: CANNON.Body,
  ptsA: CANNON.Vec3[],
  bodyB: CANNON.Body,
  ptsB: CANNON.Vec3[],
): number {
  if (areBodiesInContact(world, bodyA, bodyB)) {
    return 0;
  }

  let minDist = Infinity;
  for (const p of ptsA) {
    for (let j = 0; j < bodyB.shapes.length; j++) {
      const d = pointToShapeDistance(p, bodyB, j);
      if (d < minDist) minDist = d;
    }
  }
  for (const p of ptsB) {
    for (let i = 0; i < bodyA.shapes.length; i++) {
      const d = pointToShapeDistance(p, bodyA, i);
      if (d < minDist) minDist = d;
    }
  }
  return minDist;
}

export function getChoTiltDeg(cho: CANNON.Body): number {
  const localUp = cho.quaternion.vmult(WORLD_UP);
  const dot = clamp(localUp.dot(WORLD_UP), -1, 1);
  return Math.acos(dot) * RAD_TO_DEG;
}

export function getOgiSlopeDeg(ogi: CANNON.Body): number {
  const localNormal = ogi.quaternion.vmult(WORLD_UP);
  const absDot = clamp(Math.abs(localNormal.dot(WORLD_UP)), 0, 1);
  return Math.acos(absDot) * RAD_TO_DEG;
}

function selectYakuId(m: PhysicsMetrics): YakuId {
  // 夢浮橋：蝶が畳で厳密直立 ＋ 扇が畳から十分浮き、枕・蝶の両方に斜め接触
  if (
    m.choFellOff &&
    m.choYumeUpright &&
    m.ogiYumeOffFloor &&
    m.ogiTouchingMakura &&
    m.ogiTouchingCho &&
    m.ogiSlopeDeg >= YAKU_THRESHOLDS.yumeOgiMinSlopeDeg &&
    m.ogiSlopeDeg <= YAKU_THRESHOLDS.yumeOgiMaxSlopeDeg
  ) {
    return 'yume_no_ukihashi';
  }
  if (m.choFellOff && m.choUpright && m.ogiOnMakuraTop) {
    return 'yomogiu';
  }
  if (m.choFellOff && !m.choUpright && m.ogiOnMakuraTop) {
    return 'hanachirusato';
  }
  if (m.choFellOff && m.ogiTouchingMakura && m.ogiTouchingCho) {
    return 'hashihime';
  }
  if (m.choFellOff && m.choUpright && m.ogiLeaningOnMakura) {
    return 'nowaki';
  }
  if (m.choFellOff && m.choUpright) {
    return 'momiji_no_ga';
  }
  if (m.choFellOff && !m.choUpright && m.ogiLeaningOnMakura) {
    return 'suma';
  }
  if (m.choFellOff && !m.choUpright && m.ogiTouchingCho) {
    return 'matsukaze';
  }
  if (m.choOnMakuraTop && m.ogiOnMakuraTop) {
    return 'hana_no_en';
  }
  if (
    (m.choOnMakuraTop && m.choTiltDeg > YAKU_THRESHOLDS.choTippedMinDeg) ||
    (m.choFellOff && !m.choUpright && m.ogiDistToCho <= YAKU_THRESHOLDS.closeDist)
  ) {
    return 'kiritsubo';
  }
  if (m.choFellOff && !m.choUpright) {
    return 'hahakigi';
  }
  if (m.choOnMakuraTop && (m.ogiLeaningOnMakura || m.ogiTouchingMakura)) {
    return 'yugao';
  }
  return 'mumei';
}

function buildBasisText(m: PhysicsMetrics): string {
  const choPos = m.choOnMakuraTop ? '台上' : m.choTouchingFloor ? '床' : '落下後';
  const choPosture = m.choYumeUpright
    ? '厳密直立'
    : m.choUpright
      ? '直立'
      : '横倒/傾';
  const ogiPos = m.ogiOnMakuraTop
    ? '台上'
    : m.ogiLeaningOnMakura
      ? '台立掛'
      : m.ogiOffFloor
        ? '浮き'
        : '床';
  const base =
    `的:${choPos}/${choPosture}(${m.choTiltDeg.toFixed(0)}°) | ` +
    `扇:${ogiPos}(${Math.min(RIGHT_ANGLE_DEG, m.ogiSlopeDeg).toFixed(0)}°) ` +
    `床接:${m.ogiTouchingFloor ? '有' : '無'} ` +
    `台接:${m.ogiTouchingMakura ? '有' : '無'} ` +
    `的接:${m.ogiTouchingCho ? '有' : '無'} ` +
    `的距離:${m.ogiDistToCho.toFixed(2)}dm`;
  return m.timedOut ? `${base} [静止待機上限]` : base;
}

export function evaluateYaku(
  world: CANNON.World,
  makura: CANNON.Body,
  cho: CANNON.Body,
  ogi: CANNON.Body,
  timedOut: boolean,
): YakuEvaluation {
  const makuraPts = getWorldSamplePoints(makura);
  const choPts = getWorldSamplePoints(cho);
  const ogiPts = getWorldSamplePoints(ogi);

  const makuraBounds = getWorldBoundsFromPoints(makuraPts);
  const choBounds = getWorldBoundsFromPoints(choPts);
  const ogiBounds = getWorldBoundsFromPoints(ogiPts);

  const choTiltDeg = getChoTiltDeg(cho);
  const ogiSlopeDeg = getOgiSlopeDeg(ogi);

  const ogiDistToCho = minDistanceBetweenBodies(world, ogi, ogiPts, cho, choPts);
  const ogiDistToMakura = minDistanceBetweenBodies(world, ogi, ogiPts, makura, makuraPts);
  const choDistFromMakura = minDistanceBetweenBodies(world, cho, choPts, makura, makuraPts);

  const choTouchingFloor = choBounds.minY <= YAKU_THRESHOLDS.contactEps;
  const choOnMakuraTop =
    choBounds.minY >= makuraBounds.maxY - YAKU_THRESHOLDS.onTopTol &&
    choBounds.minY <= makuraBounds.maxY + YAKU_THRESHOLDS.onTopTol &&
    cho.position.x >= makuraBounds.minX - YAKU_THRESHOLDS.edgeTol &&
    cho.position.x <= makuraBounds.maxX + YAKU_THRESHOLDS.edgeTol &&
    cho.position.z >= makuraBounds.minZ - YAKU_THRESHOLDS.edgeTol &&
    cho.position.z <= makuraBounds.maxZ + YAKU_THRESHOLDS.edgeTol;

  const choFellOff = !choOnMakuraTop && choBounds.minY < makuraBounds.maxY - YAKU_THRESHOLDS.onTopTol;
  const choUpright = choTiltDeg <= YAKU_THRESHOLDS.choUprightMaxDeg;
  const choYumeUpright = choTiltDeg <= YAKU_THRESHOLDS.yumeChoUprightMaxDeg;

  const ogiMinY = ogiBounds.minY;
  const ogiTouchingFloor = ogiMinY <= YAKU_THRESHOLDS.contactEps;
  const ogiOffFloor = ogiMinY > YAKU_THRESHOLDS.offFloorClearance;
  const ogiYumeOffFloor = ogiMinY > YAKU_THRESHOLDS.yumeOffFloorClearance;
  const ogiTouchingMakura = ogiDistToMakura <= YAKU_THRESHOLDS.contactEps;
  const ogiTouchingCho = ogiDistToCho <= YAKU_THRESHOLDS.contactEps;

  const ogiOverlapsMakuraXZ =
    ogiBounds.maxX >= makuraBounds.minX - YAKU_THRESHOLDS.edgeTol &&
    ogiBounds.minX <= makuraBounds.maxX + YAKU_THRESHOLDS.edgeTol &&
    ogiBounds.maxZ >= makuraBounds.minZ - YAKU_THRESHOLDS.edgeTol &&
    ogiBounds.minZ <= makuraBounds.maxZ + YAKU_THRESHOLDS.edgeTol;

  const ogiOnMakuraTop =
    ogiTouchingMakura &&
    ogiMinY >= makuraBounds.maxY - YAKU_THRESHOLDS.onTopTol &&
    ogiBounds.maxY > makuraBounds.maxY &&
    ogiOverlapsMakuraXZ;

  const ogiLeaningOnMakura =
    ogiTouchingMakura &&
    ogiTouchingFloor &&
    ogiSlopeDeg >= YAKU_THRESHOLDS.ogiLeanMinDeg &&
    !ogiOnMakuraTop;

  const metrics: PhysicsMetrics = {
    choTiltDeg,
    choTouchingFloor,
    choOnMakuraTop,
    choFellOff,
    choUpright,
    choYumeUpright,
    choDistFromMakura: choDistFromMakura,
    ogiSlopeDeg,
    ogiMinY,
    ogiTouchingFloor,
    ogiOffFloor,
    ogiYumeOffFloor,
    ogiTouchingMakura,
    ogiTouchingCho,
    ogiOnMakuraTop,
    ogiLeaningOnMakura,
    ogiDistToCho,
    ogiDistToMakura,
    timedOut,
  };

  const yakuId = selectYakuId(metrics);
  const def = YAKU_TABLE[yakuId];

  return {
    yakuId,
    yakuName: def.name,
    baseScore: def.score,
    metrics,
    basisText: buildBasisText(metrics),
  };
}
