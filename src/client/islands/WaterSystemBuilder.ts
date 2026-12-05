import * as THREE from 'three';
import type { Vec3, WaterBody, WaterCourse } from '../../shared/island-design/blueprint-types';
import { damp, smoothstep } from '../utils/math';
import type { ArchetypeEnvironment, IslandKit } from './IslandKit';
import { pipeRun } from './props';
import { FallWriter, SurfaceWriter, WaterfallMaterial, WaterSurfaceMaterial } from './WaterShaders';

export type WaterStyle = {
  /** Edging of natural bodies and stream banks: cut stone or boulders. */
  readonly banks: 'stone' | 'rock';
  readonly pipeMaterial?: 'steel' | 'steelDark';
};

const FALL_SLOPE = 0.55;

function toVector(p: Vec3): THREE.Vector3 {
  return new THREE.Vector3(p.x, p.y, p.z);
}

/** Splits a course into gently flowing runs and steep falls (each run shares its joint point). */
function splitCourse(course: WaterCourse): { runs: THREE.Vector3[][]; falls: THREE.Vector3[][] } {
  const runs: THREE.Vector3[][] = [];
  const falls: THREE.Vector3[][] = [];
  let current: THREE.Vector3[] = [];
  let steep: boolean | null = null;
  for (let i = 0; i < course.points.length - 1; i += 1) {
    const a = course.points[i];
    const b = course.points[i + 1];
    if (!a || !b) continue;
    const run = Math.hypot(b.x - a.x, b.z - a.z);
    const isSteep = (a.y - b.y) / Math.max(run, 1e-3) > FALL_SLOPE;
    if (steep !== isSteep) {
      if (current.length > 1) (steep ? falls : runs).push(current);
      current = [toVector(a)];
      steep = isSteep;
    }
    current.push(toVector(b));
  }
  if (current.length > 1) (steep ? falls : runs).push(current);
  return { runs, falls };
}

/** Ring of edging around a still body; gaps where courses leave it. */
function edgeBody(kit: IslandKit, body: WaterBody, gaps: readonly number[], style: WaterStyle, walled: boolean): void {
  const count = Math.max(12, Math.round(body.radius * 34));
  for (let i = 0; i < count; i += 1) {
    const a = (i / count) * Math.PI * 2;
    if (gaps.some((g) => Math.abs(Math.atan2(Math.sin(a - g), Math.cos(a - g))) < 0.22)) continue;
    const r = body.radius + 0.035;
    const x = body.x + Math.cos(a) * r;
    const z = body.z + Math.sin(a) * r;
    const g = body.inCliff ? body.level - 0.1 : kit.ground(x, z);
    if (walled) {
      const top = body.level + 0.06;
      const bottom = Math.min(g, body.level) - 0.08;
      kit.part('stone', 'boxBase', x, bottom, z, 0.075, top - bottom, (Math.PI * 2 * r) / count + 0.012, -a);
      if (i % 2 === 0) kit.part('curb', 'boxBase', x, top, z, 0.09, 0.015, (Math.PI * 2 * r) / count * 1.6, -a);
    } else if (style.banks === 'rock') {
      const s = kit.rng.range(0.05, 0.1);
      kit.part('rock', 'boulder', x, Math.max(g, body.level) - s * 0.25, z, s * 1.3, s * 0.8, s, kit.rng.range(0, 6));
      if (kit.rng.chance(0.35)) kit.part('moss', 'blob', x, Math.max(g, body.level) + s * 0.25, z, s * 0.9, s * 0.3, s * 0.8);
    } else {
      kit.part('stone', 'boxBase', x, Math.min(g, body.level) - 0.05, z, 0.07, Math.max(g, body.level) - Math.min(g, body.level) + 0.08, (Math.PI * 2 * r) / count + 0.01, -a);
    }
  }
}

/** Rock shelf that holds a basin carved into the cliff face. */
function cliffBasin(kit: IslandKit, body: WaterBody): void {
  const a = Math.atan2(body.z, body.x);
  const floor = body.level - 0.16;
  // Shelf: a broad rock bowl tucked under the rim, fading into the cliff.
  kit.part('rock', 'cyl12', body.x, floor - 0.12, body.z, body.radius * 2.3, 0.2, body.radius * 2.3);
  kit.part('rock', 'cone8', body.x, floor - 0.12, body.z, body.radius * 2.2, 0.55, body.radius * 2.2, a, Math.PI);
  for (let i = 0; i < 7; i += 1) {
    const t = a + Math.PI / 2 + (i / 6) * Math.PI;
    const r = body.radius * 1.08;
    const s = kit.rng.range(0.09, 0.15);
    kit.part('rock', 'boulder', body.x + Math.cos(t) * r, body.level - 0.02, body.z + Math.sin(t) * r, s * 1.4, s, s * 1.2, kit.rng.range(0, 6));
    kit.part('moss', 'blob', body.x + Math.cos(t) * r, body.level + s * 0.45, body.z + Math.sin(t) * r, s * 1.1, s * 0.3, s);
  }
}

/** Fountain: stepped basin, centre column and a small bowl (Haven square). */
function fountain(kit: IslandKit, body: WaterBody, surface: SurfaceWriter, falls: FallWriter): void {
  const g = kit.ground(body.x, body.z);
  kit.part('stone', 'cyl16', body.x, g - 0.04, body.z, body.radius * 2 + 0.1, body.level - g + 0.07, body.radius * 2 + 0.1);
  kit.part('curb', 'cyl16', body.x, body.level + 0.02, body.z, body.radius * 2 + 0.14, 0.02, body.radius * 2 + 0.14);
  surface.disc(body.x, body.level + 0.025, body.z, body.radius, 24);
  kit.part('stone', 'cyl8', body.x, body.level, body.z, 0.06, 0.22, 0.06);
  kit.part('stone', 'cone8', body.x, body.level + 0.24, body.z, 0.2, 0.06, 0.2, 0, Math.PI);
  kit.part('stone', 'sphere', body.x, body.level + 0.3, body.z, 0.05, 0.05, 0.05);
  // Four little spouts falling from the bowl into the basin.
  for (let i = 0; i < 4; i += 1) {
    const a = (i / 4) * Math.PI * 2 + Math.PI / 4;
    const lip = new THREE.Vector3(body.x + Math.cos(a) * 0.09, body.level + 0.235, body.z + Math.sin(a) * 0.09);
    const pts = [0, 0.33, 0.66, 1].map((t) => new THREE.Vector3(lip.x + Math.cos(a) * 0.05 * Math.sqrt(t), lip.y - (lip.y - body.level - 0.03) * t * t, lip.z + Math.sin(a) * 0.05 * Math.sqrt(t)));
    falls.sheet(pts, 0.035, 0.3);
  }
}

/**
 * Builds every water body, course and pipe of a blueprint: one surface mesh,
 * one falls mesh, foam that pulses with flow, banks, walls and pipework.
 */
export function buildWaterSystem(kit: IslandKit, env: ArchetypeEnvironment, style: WaterStyle): void {
  const { water } = kit.blueprint;
  if (water.bodies.length === 0 && water.pipes.length === 0) return;
  const surface = new SurfaceWriter();
  const falls = new FallWriter();
  const foamPoints: THREE.Vector3[] = [];

  for (const body of water.bodies) {
    const gaps = water.courses
      .filter((c) => c.from === body.id)
      .map((c) => {
        const p = c.points[0];
        return p ? Math.atan2(p.z - body.z, p.x - body.x) : 0;
      });
    const landings = water.courses
      .filter((c) => c.to === body.id)
      .map((c) => {
        const p = c.points[c.points.length - 1];
        return p ? Math.atan2(p.z - body.z, p.x - body.x) : 0;
      });
    if (body.kind === 'fountain') {
      fountain(kit, body, surface, falls);
      continue;
    }
    if (body.inCliff) cliffBasin(kit, body);
    const walled = body.kind === 'reservoir' || body.kind === 'basin' || body.kind === 'canal' || (style.banks === 'stone' && body.kind === 'pool');
    edgeBody(kit, body, body.inCliff ? [...gaps, ...landings] : gaps, style, walled);
    surface.disc(body.x, body.level, body.z, body.radius);
    if (body.kind === 'reservoir') {
      // Raised floor so the walled tank reads as full rather than a hole.
      kit.part('stone', 'cyl16', body.x, kit.ground(body.x, body.z) - 0.02, body.z, body.radius * 2, body.level - kit.ground(body.x, body.z) - 0.01, body.radius * 2);
    }
  }

  for (const course of water.courses) {
    const { runs, falls: drops } = splitCourse(course);
    for (const run of runs) {
      surface.strip(run, course.width, 1);
      // Banks along gently flowing water.
      for (let i = 0; i < run.length - 1; i += 1) {
        const a = run[i];
        const b = run[i + 1];
        if (!a || !b) continue;
        const dir = new THREE.Vector3().subVectors(b, a).setY(0);
        const len = dir.length();
        if (len < 1e-3) continue;
        dir.normalize();
        const side = new THREE.Vector3(-dir.z, 0, dir.x);
        const yaw = Math.atan2(dir.x, dir.z);
        const steps = Math.max(1, Math.round(len / 0.1));
        for (let k = 0; k < steps; k += 1) {
          const p = a.clone().lerp(b, (k + 0.5) / steps);
          for (const s of [-1, 1]) {
            const q = p.clone().addScaledVector(side, s * (course.width / 2 + 0.03));
            const g = kit.ground(q.x, q.z);
            if (style.banks === 'rock') {
              const sz = kit.rng.range(0.04, 0.075);
              kit.part('rock', 'boulder', q.x, Math.max(g, p.y) - sz * 0.2, q.z, sz * 1.3, sz * 0.8, sz, kit.rng.range(0, 6));
            } else {
              const bottom = Math.min(g, p.y) - 0.08;
              kit.part('stone', 'boxBase', q.x, bottom, q.z, 0.05, p.y + 0.035 - bottom, len / steps + 0.01, yaw);
            }
          }
          // Channel bed below the water so raised runs never look hollow.
          const g = kit.ground(p.x, p.z);
          if (p.y - g > 0.015) kit.part('stone', 'boxBase', p.x, g - 0.04, p.z, course.width, p.y - g + 0.03, len / steps + 0.01, yaw);
        }
      }
    }
    for (const drop of drops) {
      falls.sheet(drop, course.width * 0.9, 0.35);
      const last = drop[drop.length - 1];
      const first = drop[0];
      if (last) foamPoints.push(last);
      if (first) foamPoints.push(first);
      // Rock lip and wet rock behind each fall.
      if (first) {
        kit.part('rock', 'boulder', first.x, first.y - 0.06, first.z, course.width * 0.9, 0.08, 0.1, kit.rng.range(0, 6));
      }
    }
  }

  for (const pipe of water.pipes) {
    pipeRun(kit, style.pipeMaterial ?? 'steel', pipe.points.map(toVector), pipe.radius, true);
    const end = pipe.points[pipe.points.length - 1];
    const start = pipe.points[0];
    for (const p of [start, end]) if (p) kit.part('steelDark', 'cyl12', p.x, p.y - pipe.radius * 1.6, p.z, pipe.radius * 3.4, pipe.radius * 3.2, pipe.radius * 3.4);
  }

  const surfaceMaterial = new WaterSurfaceMaterial();
  env.disposables.push(surfaceMaterial);
  kit.effects.water.push(surfaceMaterial);
  kit.animate({ update: (_dt, _t, level) => surfaceMaterial.apply(level) });
  if (!surface.empty) {
    const geometry = surface.build();
    env.disposables.push(geometry);
    const mesh = new THREE.Mesh(geometry, surfaceMaterial.material);
    mesh.renderOrder = 1;
    mesh.receiveShadow = true;
    mesh.name = 'water-surface';
    kit.object(mesh);
  }
  if (!falls.empty) {
    const fallMaterial = new WaterfallMaterial();
    const geometry = falls.build();
    env.disposables.push(fallMaterial, geometry);
    const mesh = new THREE.Mesh(geometry, fallMaterial.material);
    mesh.renderOrder = 2;
    mesh.name = 'water-falls';
    kit.object(mesh);
    kit.effects.water.push(fallMaterial);
    kit.effects.waterfalls.push(mesh);
    kit.animate({ update: (_dt, _t, level) => fallMaterial.apply(level) });
  }
  if (foamPoints.length > 0) foam(kit, env, foamPoints);
}

/** Bubbling foam clusters at every lip and landing; they churn faster with flow. */
function foam(kit: IslandKit, env: ArchetypeEnvironment, points: readonly THREE.Vector3[]): void {
  const per = 4;
  const mesh = new THREE.InstancedMesh(kit.geometries.get('ico0'), kit.materials.get('white'), points.length * per);
  mesh.frustumCulled = false;
  mesh.name = 'water-foam';
  kit.object(mesh);
  env.disposables.push({ dispose: () => mesh.dispose() });
  const seeds = points.flatMap(() => Array.from({ length: per }, () => ({ a: kit.rng.range(0, Math.PI * 2), r: kit.rng.range(0.02, 0.06), phase: kit.rng.range(0, 6), s: kit.rng.range(0.035, 0.06) })));
  const matrix = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const pos = new THREE.Vector3();
  const scale = new THREE.Vector3();
  let activity = 0;
  kit.animate({
    update(dt, time, level) {
      activity = damp(activity, smoothstep(0.2, 2.6, level), 2, dt);
      points.forEach((p, i) => {
        for (let k = 0; k < per; k += 1) {
          const sd = seeds[i * per + k];
          if (!sd) continue;
          const wobble = Math.sin(time * (2 + activity * 4) + sd.phase);
          pos.set(p.x + Math.cos(sd.a + time * 0.6 * activity) * sd.r, p.y + 0.01 + wobble * 0.006, p.z + Math.sin(sd.a + time * 0.6 * activity) * sd.r);
          const s = Math.max(1e-4, sd.s * (0.3 + 0.7 * activity) * (0.85 + 0.15 * wobble));
          scale.set(s, s * 0.55, s);
          mesh.setMatrixAt(i * per + k, matrix.compose(pos, quat, scale));
        }
      });
      mesh.instanceMatrix.needsUpdate = true;
    },
  });
}
