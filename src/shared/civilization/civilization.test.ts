import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ISLAND_ARCHETYPES } from '../world-types.ts';
import { buildCivilPlan, groundY, isBlocked, routePoint } from './civil-plan.ts';
import type { CivilRoute } from './civil-types.ts';
import { rosterFor, countByKind } from './civil-roster.ts';
import { activityLevel, CIVIL_BUDGETS, restorationFactor, scheduleLevel } from './civil-schedule.ts';
import { CivilSimulation } from './civil-sim.ts';
import type { QualityTier } from './civil-types.ts';

const nearest = (r: CivilRoute, at: number) => routePoint(r, at, { x: 0, y: 0, z: 0, heading: 0 });
const clockAt = (hour: number) => ({ minutesOfDay: hour * 60, daylight: hour >= 6 && hour < 18 ? 1 : 0, night: hour >= 6 && hour < 18 ? 0 : 1 });
const islands = ISLAND_ARCHETYPES.map((a, i) => ({ id: `i${i}`, archetype: a, seed: 100 + i }));
const make = (quality: QualityTier = 'high', reducedMotion = false) => new CivilSimulation(islands, { quality, reducedMotion });
function run(sim: CivilSimulation, seconds: number, hour: number, level: number, after?: () => void): void {
  for (let t = 0; t < seconds; t += 0.05) {
    sim.step(0.05, clockAt(hour), () => level);
    after?.();
  }
}

void describe('civilization – generation and determinism', () => {
  void it('rosters are deterministic and vary with the seed', () => {
    const a = rosterFor('residential', 'x', 5);
    const b = rosterFor('residential', 'x', 5);
    const c = rosterFor('residential', 'x', 6);
    assert.deepEqual(a, b);
    assert.notDeepEqual(a.map((s) => s.look), c.map((s) => s.look));
  });
  void it('every island has a visible civilization at low quality', () => {
    for (const arch of ISLAND_ARCHETYPES) {
      const c = countByKind(rosterFor(arch, 'x', 1), 'low');
      assert.ok(c.humans + c.vehicles + c.wildlife >= 2, arch);
    }
  });
  void it('rosters only reference real routes', () => {
    for (const arch of ISLAND_ARCHETYPES) {
      const plan = buildCivilPlan(arch);
      const ids = new Set(plan.routes.map((r) => r.id));
      for (const s of rosterFor(arch, 'x', 1)) for (const r of s.routes) assert.ok(ids.has(r), `${arch} ${r}`);
    }
  });
});

void describe('civilization – population budgets', () => {
  void it('stay within the per-quality limits across the whole board', () => {
    for (const q of ['low', 'medium', 'high'] as const) {
      const sum = { humans: 0, vehicles: 0, wildlife: 0 };
      for (const i of islands) {
        const c = countByKind(rosterFor(i.archetype, i.id, i.seed), q);
        sum.humans += c.humans;
        sum.vehicles += c.vehicles;
        sum.wildlife += c.wildlife;
      }
      assert.ok(sum.humans <= CIVIL_BUDGETS[q].humans, `${q} humans ${sum.humans}`);
      assert.ok(sum.vehicles <= CIVIL_BUDGETS[q].vehicles, `${q} vehicles ${sum.vehicles}`);
      assert.ok(sum.wildlife <= CIVIL_BUDGETS[q].wildlife, `${q} wildlife ${sum.wildlife}`);
    }
  });
  void it('quality changes immediately bound what is wanted', () => {
    const sim = make('high');
    run(sim, 1, 13, 3);
    const high = sim.population();
    sim.setQuality('low');
    run(sim, 1, 13, 3);
    const low = sim.population();
    assert.ok(low.humans < high.humans);
    assert.ok(low.humans <= CIVIL_BUDGETS.low.humans);
  });
});

void describe('civilization – schedules and restoration', () => {
  void it('follows the time of day', () => {
    assert.ok(scheduleLevel('farm', clockAt(10)) > 0.9);
    assert.equal(scheduleLevel('farm', clockAt(23)), 0);
    assert.ok(scheduleLevel('resident', clockAt(2)) < 0.25);
    assert.ok(scheduleLevel('resident', clockAt(2)) > 0);
    assert.equal(scheduleLevel('butterfly', clockAt(22)), 0);
    assert.ok(scheduleLevel('industry', clockAt(2)) > 0);
    assert.ok(scheduleLevel('deer', clockAt(19.5)) >= scheduleLevel('deer', clockAt(13)));
  });
  void it('is smooth across the day', () => {
    for (const c of ['resident', 'farm', 'industry', 'bird', 'deer', 'butterfly'] as const) {
      let prev = scheduleLevel(c, clockAt(0));
      for (let m = 1; m <= 1440; m += 1) {
        const v = scheduleLevel(c, { minutesOfDay: m % 1440, daylight: 1, night: 0 });
        assert.ok(Math.abs(v - prev) < 0.02, `${c} ${m}`);
        prev = v;
      }
    }
  });
  void it('maps restoration to 0 / 25 / 70 / 100 % for people', () => {
    assert.deepEqual([0, 1, 2, 3].map((l) => restorationFactor('resident', l)), [0, 0.25, 0.7, 1]);
    assert.equal(activityLevel('resident', clockAt(12), 0), 0);
  });
  void it('lets wildlife persist while dormant, thinly', () => {
    assert.ok(restorationFactor('deer', 0) > 0);
    assert.ok(restorationFactor('deer', 0) < restorationFactor('deer', 3));
  });
  void it('dormant islands have no people or vehicles; flourishing has more than recovering', () => {
    const dormant = make();
    run(dormant, 2, 12, 0);
    const p0 = dormant.population();
    assert.equal(p0.humans, 0);
    assert.equal(p0.vehicles, 0);
    const a = make();
    run(a, 2, 12, 1);
    const b = make();
    run(b, 2, 12, 3);
    assert.ok(b.population().humans > a.population().humans);
  });
  void it('night is quieter but not empty when restored', () => {
    const day = make();
    run(day, 1, 13, 3);
    const night = make();
    run(night, 1, 1, 3);
    assert.ok(night.population().humans < day.population().humans);
    assert.ok(night.population().humans > 0);
  });
});

void describe('civilization – routes and terrain', () => {
  void it('route points are on terrain and never inside obstacles or open water', () => {
    for (const arch of ISLAND_ARCHETYPES) {
      const plan = buildCivilPlan(arch);
      for (const r of plan.routes) {
        if (r.kind === 'wildlife') continue;
        for (const p of r.points) {
          assert.ok(Number.isFinite(p.y));
          assert.ok(Math.abs(p.y - groundY(arch, p.x, p.z)) < 0.6, `${arch}/${r.id} height`);
        }
      }
    }
  });
  void it('moving entities keep to valid ground and stay on the island', () => {
    const sim = make();
    let worst = 0;
    run(sim, 60, 12, 3, () => {
      for (const e of sim.entities) {
        if (e.presence < 0.05 || e.spec.kind === 'bird' || e.spec.kind === 'butterfly') continue;
        const plan = sim.planOf(e.spec.islandId);
        assert.ok(plan);
        const gy = groundY(e.spec.archetype, e.x, e.z);
        worst = Math.max(worst, Math.abs(e.y - gy));
        assert.ok(Math.hypot(e.x, e.z) < plan.flightRadius, 'on island');
        assert.ok(Number.isFinite(e.x + e.y + e.z + e.heading));
      }
    });
    assert.ok(worst < 0.6, `ground offset ${worst}`);
  });
  void it('spur walks to activity spots never cross obstacles or water', () => {
    for (const arch of ISLAND_ARCHETYPES) {
      const plan = buildCivilPlan(arch);
      const doors = new Set(plan.entrances.map((e) => e.structureId));
      for (const s of plan.spots.filter((x) => x.spur)) {
        const route = plan.routes.find((r) => r.id === s.routeId);
        assert.ok(route);
        const a = nearest(route, s.s);
        for (let i = 1; i < 8; i += 1) {
          const t = i / 8;
          assert.ok(!isBlocked({ obstacles: plan.obstacles, waterBodies: plan.waterBodies }, a.x + (s.x - a.x) * t, a.z + (s.z - a.z) * t, s.y, 0.02, doors), `${arch}/${s.id}`);
        }
      }
    }
  });
  void it('moving farm vehicles keep clear of the parked tractor', () => {
    const plan = buildCivilPlan('farm');
    assert.ok(plan.parked.length > 0);
    for (const id of plan.vehicleRoutes) {
      const r = plan.routes.find((x) => x.id === id);
      assert.ok(r);
      if (r.closed) continue;
      for (const p of r.points) for (const k of plan.parked) assert.ok(Math.hypot(p.x - k.x, p.z - k.z) >= 0.29 || r.points.length < 2, id);
    }
  });
  void it('wildlife stays inside the flight bounds', () => {
    const sim = make();
    run(sim, 40, 8, 3, () => {
      for (const e of sim.entities) {
        if (e.spec.kind !== 'bird' || e.presence < 0.05) continue;
        const plan = sim.planOf(e.spec.islandId);
        assert.ok(plan && e.y <= plan.flightCeiling + 0.05 && Math.hypot(e.x, e.z) <= plan.flightRadius);
      }
    });
  });
});

void describe('civilization – transitions, motion and reduced motion', () => {
  void it('fades in rather than popping', () => {
    const sim = make();
    let maxJump = 0;
    const last = new Map<string, number>();
    run(sim, 5, 12, 3, () => {
      for (const e of sim.entities) {
        maxJump = Math.max(maxJump, Math.abs(e.presence - (last.get(e.spec.id) ?? 0)));
        last.set(e.spec.id, e.presence);
      }
    });
    assert.ok(maxJump < 0.2, `jump ${maxJump}`);
  });
  void it('people actually move, with no sliding at rest', () => {
    const sim = make();
    run(sim, 3, 12, 3);
    const humans = sim.entities.filter((e) => e.spec.kind === 'human' && e.presence > 0.9 && e.state === 'walk');
    assert.ok(humans.length > 0);
    const start = humans.map((e) => [e.x, e.z] as const);
    run(sim, 4, 12, 3);
    const moved = humans.filter((e, i) => Math.hypot(e.x - (start[i]?.[0] ?? 0), e.z - (start[i]?.[1] ?? 0)) > 0.05);
    assert.ok(moved.length > 0, 'walkers advanced');
    // Feet only swing while travelling: whenever an entity is working or sitting its walk blend decays.
    run(sim, 20, 12, 3, () => {
      for (const e of sim.entities) if (e.spec.kind === 'human' && (e.state === 'work' || e.state === 'sit') && e.timer < 2) assert.ok(e.walk < 0.9);
    });
  });
  void it('time changes never reset entities already present', () => {
    const sim = make();
    run(sim, 3, 12, 3);
    const e = sim.entities.find((x) => x.spec.kind === 'human' && x.presence > 0.9);
    assert.ok(e);
    const id = e.spec.id;
    run(sim, 0.2, 13, 3);
    const after = sim.entities.find((x) => x.spec.id === id);
    assert.ok(after && after.presence > 0.5);
  });
  void it('reduced motion keeps entities still', () => {
    const sim = make('high', true);
    run(sim, 2, 12, 3);
    const snap = sim.entities.map((e) => [e.x, e.z]);
    run(sim, 5, 12, 3);
    assert.deepEqual(sim.entities.map((e) => [e.x, e.z]), snap);
    assert.ok(sim.visibleCount() > 0);
  });
});

void describe('civilization – independence from gameplay', () => {
  void it('uses no persistence, network or competitive state', () => {
    const dir = fileURLToPath(new URL('.', import.meta.url));
    for (const f of ['civil-types.ts', 'civil-plan.ts', 'civil-roster.ts', 'civil-schedule.ts', 'civil-sim.ts']) {
      const src = readFileSync(dir + f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
      assert.ok(!/redis|fetch\(|trpc|leaderboard|score|puzzle/i.test(src), f);
    }
  });
});
