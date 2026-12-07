import { WEATHER_UNIFORMS } from '../weather/WeatherUniforms';
import { doorNear, toggleDoor, interiorsOf } from '../../shared/exploration/interiors';
import * as THREE from 'three';
import { CameraModeMachine, type CameraMode, type CameraModeChange } from '../../shared/cinematic/camera-modes';
import { boundedDt, clamp, createShot, easeInOutCubic, easeInOutSine, type MutableShot } from '../../shared/cinematic/camera-path';
import type { ElevatorPrompt, ExplorationHudModel, PresentationAudioEvent, PresentationDiagnostics, ProximitySnapshot } from '../../shared/cinematic/cinematic-hooks';
import { CELEBRATION_BUDGETS } from '../../shared/cinematic/cinematic-hooks';
import { VICTORY_TIMELINE, victoryBeatAt, type VictoryBeat, type VictoryPlan } from '../../shared/cinematic/victory';
import { FootstepTracker, isWetGround, surfaceAt, type FootSurface } from '../../shared/audio/footsteps';
import { CABIN_HALF, DECK_RADIUS, ROOF_THICKNESS, ROOM_HEIGHT, ROOM_RADIUS, WALKER_EYE, insideCabin, watchtowerOf, type WatchtowerView } from '../../shared/island-design/watchtower';
import { Elevator } from '../../shared/exploration/elevator';
import { ExploreInput, Walker } from '../../shared/exploration/explore-controls';
import { buildWalkWorld, groundHeight, isElevated, type WalkWorld } from '../../shared/exploration/island-walk';
import { bridgeHandoff, bridgeSurfaces, evacuationPoint, type BridgePlan } from '../../shared/bridges/bridge-plan';
import type { WalkSurface } from '../../shared/island-design/blueprint-types';
import { islandLandmarks, nearestLandmark, proximityLevels, type Landmark } from '../../shared/exploration/landmarks';
import { TourPlayer } from '../../shared/exploration/tour-player';
import { resolveTour, type ResolvedTour } from '../../shared/exploration/tours';
import { ARCHETYPE_DEFINITIONS, ISLAND_RADIUS } from '../../shared/world-layout';
import type { ResourceType } from '../../shared/resource-types';
import type { IslandArchetype } from '../../shared/world-types';
import type { CrowdSlot } from '../../shared/civilization/civil-collision';
import type { CivilizationSystem } from '../civilization/CivilizationSystem';
import type { IslandView } from '../islands/IslandView';
import type { ConnectionRenderer } from '../resources/ConnectionRenderer';
import type { FrameInfo, Updatable } from '../systems/AnimationSystem';
import type { WeatherSystem } from '../weather/WeatherSystem';
import type { CelebrationEffects } from './CelebrationEffects';
import type { EnvironmentRig } from './EnvironmentRig';
import type { WorldCamera } from './WorldCamera';

/**
 * Phase 7E / 7E.1: the single owner of the camera outside the orbit view.
 *
 * Orbit (overview, inspect) is driven by WorldCamera; the cinematic, guided
 * tours and free exploration are driven here. Only one controller writes the
 * camera at a time: entering a director mode hands the camera over
 * (`setDirected`), and leaving it blends back to the orbit rig's pose (which
 * was never touched, so the previous view returns exactly) before handing it
 * back. Every path is converted from island-local space through the live
 * island transform each frame, so tours follow islands wherever they sit.
 * Nothing here can change puzzle state, moves, saves or scores.
 */

export type DirectorDeps = {
  readonly camera: WorldCamera;
  readonly views: ReadonlyMap<string, IslandView>;
  readonly connections: ConnectionRenderer;
  readonly civilization: CivilizationSystem;
  readonly weather: WeatherSystem;
  readonly environment: EnvironmentRig;
  readonly effects: CelebrationEffects;
};

type Blend = { readonly from: MutableShot; readonly via: THREE.Vector3 | null; t: number; readonly duration: number };
type Exit = { readonly from: MutableShot; readonly via: THREE.Vector3 | null; t: number; readonly duration: number; readonly to: CameraMode; readonly island: string | null };

type CinematicRun = {
  readonly plan: VictoryPlan;
  time: number;
  readonly keys: { readonly time: number; readonly shot: MutableShot }[];
  beat: VictoryBeat;
  readonly blooms: { readonly id: string; readonly archetype: IslandArchetype | null; readonly delay: number; done: boolean }[];
  /** Phase 7F: pulses whose activation event fires when the pulse visibly starts (same frame clock). */
  readonly pulses: { readonly connectionId: string; readonly resource: ResourceType; readonly final: boolean; readonly delay: number; done: boolean }[];
  celebrated: boolean;
  readonly onDone: (skipped: boolean) => void;
};

type TourRun = { readonly islandId: string; readonly player: TourPlayer; jumps: number; announced: number };
/** The island is the one the walker is on now: it changes when they cross a bridge (Phase 7G.1.3). */
type ExploreRun = { islandId: string; readonly walker: Walker; landmarks: readonly Landmark[]; landmark: string | null; readonly steps: FootstepTracker; frozen: number; lift: Elevator | null; promptKey: string };

/** Near clip plane while the camera is at island scale (a person is 0.19 tall). */
const CLOSE_NEAR = 0.025;
const CINEMATIC_NEAR = 0.2;
const ENTER_SECONDS = 1.5;
const EXIT_SECONDS = 1.3;
const JUMP_SECONDS = 0.9;

function copyShot(from: MutableShot, to: MutableShot): MutableShot {
  to.eye.x = from.eye.x;
  to.eye.y = from.eye.y;
  to.eye.z = from.eye.z;
  to.look.x = from.look.x;
  to.look.y = from.look.y;
  to.look.z = from.look.z;
  to.fov = from.fov;
  return to;
}

export class CameraDirector implements Updatable {
  readonly modes = new CameraModeMachine();
  /** Shared by the keyboard, mouse and touch controls of free exploration. */
  readonly input = new ExploreInput();
  private readonly listeners = new Set<(event: PresentationAudioEvent) => void>();
  private readonly hudListeners = new Set<(model: ExplorationHudModel | null) => void>();
  private cinematic: CinematicRun | null = null;
  private tour: TourRun | null = null;
  private explore: ExploreRun | null = null;
  private blend: Blend | null = null;
  private exit: Exit | null = null;
  private readonly shot = createShot();
  private readonly target = createShot();
  private readonly scratch = new THREE.Vector3();
  private readonly scratch2 = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private readonly tours = new Map<string, ResolvedTour>();
  private readonly worlds = new Map<string, WalkWorld>();
  /** Phase 7G.1.3: the rope bridges that can be walked, and their ramps in each island's frame. */
  private bridgePlans: readonly BridgePlan[] = [];
  private bridgeRamps = new Map<string, WalkSurface[]>();
  private bridgeKey = '';
  private readonly landmarkCache = new Map<string, readonly Landmark[]>();
  private reduced = false;
  private hudModel: ExplorationHudModel | null = null;
  private hudKey = '';
  private proximityNow: ProximitySnapshot | null = null;
  private timing = { camera: 0, collision: 0, frames: 0 };

  constructor(private readonly deps: DirectorDeps) {
    this.modes.subscribe((change) => this.emit({ type: 'mode', from: change.from, to: change.to }));
  }

  // ---------------------------------------------------------------- hooks
  /** Phase 7F seam: presentation events (no audio is played in 7E). */
  onEvent(listener: (event: PresentationAudioEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Exploration / tour HUD model, or null when neither is active. */
  onHud(listener: (model: ExplorationHudModel | null) => void): () => void {
    this.hudListeners.add(listener);
    listener(this.hudModel);
    return () => this.hudListeners.delete(listener);
  }

  onModeChange(listener: (change: CameraModeChange) => void): () => void {
    return this.modes.subscribe(listener);
  }

  proximity(): ProximitySnapshot | null {
    return this.proximityNow;
  }

  diagnostics(): PresentationDiagnostics {
    const frames = Math.max(1, this.timing.frames);
    return {
      mode: this.modes.mode,
      cameraMs: this.timing.camera / frames,
      collisionMs: this.timing.collision / frames,
      particles: this.deps.effects.active,
      particleBudget: this.deps.effects.limit || CELEBRATION_BUDGETS.medium,
      pulses: this.deps.connections.activePulses(),
    };
  }

  private emit(event: PresentationAudioEvent): void {
    for (const listener of this.listeners) listener(event);
  }

  get mode(): CameraMode {
    return this.modes.mode;
  }

  /** True while the cinematic, a tour or exploration owns the camera (or is blending back). */
  get active(): boolean {
    return this.modes.owner === 'director' || this.exit !== null;
  }

  get playingCinematic(): boolean {
    return this.cinematic !== null;
  }

  /** Phase 7F: the island being toured or explored (null otherwise). */
  get visitIsland(): string | null {
    return this.tour?.islandId ?? this.explore?.islandId ?? null;
  }

  get tourPlayer(): TourPlayer | null {
    return this.tour?.player ?? null;
  }

  setReducedMotion(reduced: boolean): void {
    this.reduced = reduced;
    this.tour?.player.setReducedMotion(reduced);
    this.deps.effects.setReducedMotion(reduced);
  }

  /** Mirrors the orbit's selection (overview ↔ inspect) so the mode machine always reflects what drives the camera. */
  syncOrbitMode(selectedIsland: string | null): void {
    if (this.modes.owner !== 'orbit' || this.exit) return;
    if (selectedIsland) this.modes.request('inspect', selectedIsland, 'select');
    else this.modes.request('overview', null, 'deselect');
  }

  // ------------------------------------------------------- shared helpers
  private view(id: string): IslandView | undefined {
    return this.deps.views.get(id);
  }

  /** Island-local point → world, through the island's live transform. */
  private toWorld(view: IslandView, x: number, y: number, z: number, out: THREE.Vector3): THREE.Vector3 {
    return view.toWorld({ x, y, z }, out);
  }

  private localShotToWorld(view: IslandView, local: MutableShot, out: MutableShot): MutableShot {
    this.toWorld(view, local.eye.x, local.eye.y, local.eye.z, this.scratch);
    this.toWorld(view, local.look.x, local.look.y, local.look.z, this.scratch2);
    out.eye.x = this.scratch.x;
    out.eye.y = this.scratch.y;
    out.eye.z = this.scratch.z;
    out.look.x = this.scratch2.x;
    out.look.y = this.scratch2.y;
    out.look.z = this.scratch2.z;
    out.fov = local.fov;
    return out;
  }

  /** The framing the camera shows right now. */
  private captureCamera(out: MutableShot): MutableShot {
    const cam = this.deps.camera.camera;
    cam.getWorldDirection(this.scratch);
    out.eye.x = cam.position.x;
    out.eye.y = cam.position.y;
    out.eye.z = cam.position.z;
    const reach = 12;
    out.look.x = cam.position.x + this.scratch.x * reach;
    out.look.y = cam.position.y + this.scratch.y * reach;
    out.look.z = cam.position.z + this.scratch.z * reach;
    out.fov = cam.fov;
    return out;
  }

  /** The orbit rig's own framing (what the camera returns to). */
  private orbitShot(out: MutableShot): MutableShot {
    const camera = this.deps.camera;
    camera.poseShot(camera.getDesiredPose(), this.scratch, this.look);
    out.eye.x = this.scratch.x;
    out.eye.y = this.scratch.y;
    out.eye.z = this.scratch.z;
    out.look.x = this.look.x;
    out.look.y = this.look.y;
    out.look.z = this.look.z;
    out.fov = camera.baseFov;
    return out;
  }

  private take(near: number): void {
    this.deps.camera.setDirected(true);
    const cam = this.deps.camera.camera;
    cam.near = near;
    cam.updateProjectionMatrix();
  }

  /** Blend from where the camera is now (optionally through `via`) into the director's target. */
  private startBlend(duration: number, via: THREE.Vector3 | null = null): void {
    const from = copyShot(this.blend || this.exit ? this.shot : this.captureCamera(createShot()), createShot());
    this.exit = null;
    this.blend = this.reduced || duration <= 0 ? null : { from, via, t: 0, duration };
  }

  private apply(shot: MutableShot): void {
    const cam = this.deps.camera.camera;
    cam.position.set(shot.eye.x, shot.eye.y, shot.eye.z);
    cam.up.set(0, 1, 0);
    cam.lookAt(shot.look.x, shot.look.y, shot.look.z);
    if (Math.abs(cam.fov - shot.fov) > 0.01) {
      cam.fov = shot.fov;
      cam.updateProjectionMatrix();
    }
    cam.updateMatrixWorld();
  }

  private blendInto(from: MutableShot, to: MutableShot, via: THREE.Vector3 | null, t: number, out: MutableShot): MutableShot {
    const k = easeInOutCubic(clamp(t, 0, 1));
    if (via) {
      // Quadratic path through `via` (keeps the descent to street level clear of rooftops).
      const a = (1 - k) * (1 - k);
      const b = 2 * (1 - k) * k;
      const c = k * k;
      out.eye.x = a * from.eye.x + b * via.x + c * to.eye.x;
      out.eye.y = a * from.eye.y + b * via.y + c * to.eye.y;
      out.eye.z = a * from.eye.z + b * via.z + c * to.eye.z;
    } else {
      out.eye.x = from.eye.x + (to.eye.x - from.eye.x) * k;
      out.eye.y = from.eye.y + (to.eye.y - from.eye.y) * k;
      out.eye.z = from.eye.z + (to.eye.z - from.eye.z) * k;
    }
    out.look.x = from.look.x + (to.look.x - from.look.x) * k;
    out.look.y = from.look.y + (to.look.y - from.look.y) * k;
    out.look.z = from.look.z + (to.look.z - from.look.z) * k;
    out.fov = from.fov + (to.fov - from.fov) * k;
    return out;
  }

  /** A point high above and outside the island, on the side of a local position (entry/exit path). */
  private approachPoint(view: IslandView, x: number, z: number, out: THREE.Vector3, floor = 0): THREE.Vector3 {
    const len = Math.max(0.3, Math.hypot(x, z));
    const r = ISLAND_RADIUS * 1.25;
    // From a deck or a stair the way out stays above the walker's floor, so the camera never dips through the rail or the boards.
    return this.toWorld(view, (x / len) * r, Math.max(1.4, floor + 0.5), (z / len) * r, out);
  }

  // ------------------------------------------------------------ cinematic
  /**
   * Plays the restoration cinematic. Pulses, island blooms and the
   * celebration start immediately; with reduced motion the camera does not
   * move at all and `onDone` runs right away. The orbit rig is sent home so
   * the cinematic ends exactly on the framed overview.
   */
  playVictory(plan: VictoryPlan, onDone: (skipped: boolean) => void): boolean {
    this.interruptTourOrExplore();
    const pulses: CinematicRun['pulses'] = [];
    for (const pulse of plan.pulses) {
      if (this.deps.connections.pulse(pulse.connectionId, pulse.delay, pulse.final)) pulses.push({ connectionId: pulse.connectionId, resource: pulse.resource, final: pulse.final, delay: pulse.delay, done: false });
    }
    const blooms: CinematicRun['blooms'] = plan.islands.map((beat) => ({ id: beat.islandId, archetype: beat.archetype, delay: beat.delay, done: false }));
    if (plan.replay) for (const id of plan.celebrate) if (!blooms.some((b) => b.id === id)) blooms.push({ id, archetype: null, delay: 1.2 + blooms.length * 0.15, done: false });
    this.emit({ type: 'cinematic-start', replay: plan.replay });
    if (this.reduced) {
      // No forced camera movement: a static celebration, result immediately (the sound still follows the network).
      for (const pulse of pulses) this.emit({ type: 'resource-activation', connectionId: pulse.connectionId, resource: pulse.resource, final: pulse.final });
      for (const bloom of blooms) {
        this.view(bloom.id)?.playBloom();
        if (bloom.archetype) this.emit({ type: 'island-restored', islandId: bloom.id, archetype: bloom.archetype });
      }
      this.celebrate(plan, 0);
      this.emit({ type: 'cinematic-end', skipped: false });
      onDone(false);
      return false;
    }
    if (!this.modes.request('cinematic', null, plan.replay ? 'replay' : 'victory')) {
      this.emit({ type: 'cinematic-end', skipped: true });
      onDone(false);
      return false;
    }
    const start = this.captureCamera(createShot());
    // The orbit settles on the framed overview behind the scenes; the last key is that view.
    this.deps.camera.goHome(0);
    this.cinematic = { plan, time: 0, keys: this.victoryKeys(plan, start), beat: 'highlight', blooms, pulses, celebrated: false, onDone };
    this.blend = null;
    this.exit = null;
    this.take(CINEMATIC_NEAR);
    copyShot(start, this.shot);
    return true;
  }

  /** Skip: the celebration keeps fading on its own; the camera settles on the overview quickly. */
  skipCinematic(): void {
    const run = this.cinematic;
    if (!run) return;
    for (const bloom of run.blooms) if (!bloom.done) this.view(bloom.id)?.playBloom();
    if (!run.celebrated) this.celebrate(run.plan, 0);
    this.finishCinematic(true);
  }

  private finishCinematic(skipped: boolean): void {
    const run = this.cinematic;
    if (!run) return;
    this.cinematic = null;
    this.emit({ type: 'cinematic-end', skipped });
    this.beginExit(skipped ? 0.45 : 0.01, 'overview', null);
    run.onDone(skipped);
  }

  private celebrate(plan: VictoryPlan, delay: number): void {
    const parties: { id: string; x: number; z: number; delay: number }[] = [];
    let index = 0;
    for (const id of plan.celebrate) {
      const view = this.view(id);
      if (!view) continue;
      const focal = view.blueprint.cinematic.celebration[0] ?? view.blueprint.cinematic.focal;
      parties.push({ id, x: focal.x, z: focal.z, delay: delay + index * 0.12 });
      this.deps.effects.burst(this.toWorld(view, focal.x, focal.y + 0.2, focal.z, new THREE.Vector3()), 0.9 / Math.max(1, plan.celebrate.length), delay + index * 0.12);
      index += 1;
    }
    this.deps.civilization.celebrate(parties, 4.2);
    this.emit({ type: 'celebration', islands: plan.celebrate });
  }

  /** Camera keys of the 8-second choreography, in world space. */
  private victoryKeys(plan: VictoryPlan, start: MutableShot): { time: number; shot: MutableShot }[] {
    const home = this.orbitShot(createShot());
    const fov = this.deps.camera.baseFov;
    const homeDir = new THREE.Vector3(home.eye.x - home.look.x, 0, home.eye.z - home.look.z);
    const homeDist = Math.hypot(home.eye.x - home.look.x, home.eye.y - home.look.y, home.eye.z - home.look.z);
    if (homeDir.lengthSq() < 1e-6) homeDir.set(0, 0, 1);
    homeDir.normalize();
    const shotAt = (look: THREE.Vector3, yawOffset: number, pitch: number, dist: number, f = fov): MutableShot => {
      const dir = homeDir.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), yawOffset);
      const s = createShot();
      s.look.x = look.x;
      s.look.y = look.y;
      s.look.z = look.z;
      s.eye.x = look.x + dir.x * Math.cos(pitch) * dist;
      s.eye.y = look.y + Math.sin(pitch) * dist;
      s.eye.z = look.z + dir.z * Math.cos(pitch) * dist;
      s.fov = f;
      return s;
    };
    // 0‒1 s: the final connection.
    const finalId = plan.finalConnections[0] ?? plan.pulses[0]?.connectionId ?? null;
    const bridge = finalId ? this.deps.connections.linkMidpoint(finalId) : null;
    const focus = bridge ?? new THREE.Vector3(home.look.x, home.look.y, home.look.z);
    const k1 = shotAt(focus, 0.18, 0.62, Math.max(9, homeDist * 0.36));
    // 1‒3 s: follow the cascade outward to the whole board.
    const board = new THREE.Vector3(home.look.x, home.look.y, home.look.z);
    const k2 = shotAt(board.clone().lerp(focus, 0.35), 0.42, 0.66, homeDist * 0.7);
    // 3‒5 s: the celebration up close on the liveliest working island.
    const partyId = plan.celebrate.find((id) => this.view(id)?.blueprint.archetype === 'residential') ?? plan.celebrate[0] ?? null;
    const partyView = partyId ? this.view(partyId) : undefined;
    let k3 = k2;
    let k4 = k2;
    if (partyView) {
      const c = partyView.blueprint.cinematic;
      const p = c.celebration[0] ?? c.focal;
      const centre = this.toWorld(partyView, p.x, p.y + 0.15, p.z, new THREE.Vector3());
      k3 = shotAt(centre, 0.55, 0.38, 4.2, 44);
      k4 = shotAt(centre, 0.85, 0.34, 3.6, 44);
    }
    // 5‒7 s: pull back to reveal the restored world, then 7‒8 s settle on the framed overview.
    const k5 = shotAt(board, 0.32, 0.5, homeDist * 1.08);
    return [
      { time: 0, shot: copyShot(start, createShot()) },
      { time: VICTORY_TIMELINE.highlightEnd, shot: k1 },
      { time: VICTORY_TIMELINE.cascadeEnd - 0.4, shot: k2 },
      { time: VICTORY_TIMELINE.cascadeEnd + 0.5, shot: k3 },
      { time: VICTORY_TIMELINE.celebrateEnd, shot: k4 },
      { time: VICTORY_TIMELINE.revealEnd, shot: k5 },
      { time: VICTORY_TIMELINE.total, shot: home },
    ];
  }

  private updateCinematic(dt: number): void {
    const run = this.cinematic;
    if (!run) return;
    run.time += dt;
    for (const pulse of run.pulses) {
      if (!pulse.done && run.time >= pulse.delay) {
        pulse.done = true;
        this.emit({ type: 'resource-activation', connectionId: pulse.connectionId, resource: pulse.resource, final: pulse.final });
      }
    }
    for (const bloom of run.blooms) {
      if (!bloom.done && run.time >= bloom.delay) {
        bloom.done = true;
        this.view(bloom.id)?.playBloom();
        if (bloom.archetype) this.emit({ type: 'island-restored', islandId: bloom.id, archetype: bloom.archetype });
      }
    }
    if (!run.celebrated && run.time >= VICTORY_TIMELINE.cascadeEnd - 0.2) {
      run.celebrated = true;
      this.celebrate(run.plan, 0);
    }
    const beat = victoryBeatAt(run.time);
    if (beat !== run.beat) {
      run.beat = beat;
      this.emit({ type: 'cinematic-beat', beat });
    }
    // The final key is the orbit's live home view (the HUD may have re-framed meanwhile).
    const last = run.keys[run.keys.length - 1];
    if (last) this.orbitShot(last.shot);
    const keys = run.keys;
    let i = 0;
    while (i < keys.length - 2 && run.time >= (keys[i + 1]?.time ?? Infinity)) i += 1;
    const a = keys[i];
    const b = keys[i + 1];
    if (a && b) {
      const u = clamp((run.time - a.time) / Math.max(1e-3, b.time - a.time), 0, 1);
      const k = easeInOutSine(u);
      this.shot.eye.x = a.shot.eye.x + (b.shot.eye.x - a.shot.eye.x) * k;
      this.shot.eye.y = a.shot.eye.y + (b.shot.eye.y - a.shot.eye.y) * k;
      this.shot.eye.z = a.shot.eye.z + (b.shot.eye.z - a.shot.eye.z) * k;
      this.shot.look.x = a.shot.look.x + (b.shot.look.x - a.shot.look.x) * k;
      this.shot.look.y = a.shot.look.y + (b.shot.look.y - a.shot.look.y) * k;
      this.shot.look.z = a.shot.look.z + (b.shot.look.z - a.shot.look.z) * k;
      this.shot.fov = a.shot.fov + (b.shot.fov - a.shot.fov) * k;
    }
    this.apply(this.shot);
    if (run.time >= VICTORY_TIMELINE.total) this.finishCinematic(false);
  }

  // ----------------------------------------------------------------- tour
  private resolvedTour(view: IslandView): ResolvedTour {
    let tour = this.tours.get(view.id);
    if (!tour) {
      tour = resolveTour(view.blueprint);
      this.tours.set(view.id, tour);
    }
    return tour;
  }

  /** Starts (or restarts) the guided tour of an island. Works before the puzzle is solved; costs no moves. */
  startTour(islandId: string): boolean {
    const view = this.view(islandId);
    if (!view || this.cinematic) return false;
    this.leaveIslandMode();
    if (!this.modes.request('tour', islandId, 'tour')) return false;
    const player = new TourPlayer(this.resolvedTour(view), this.reduced);
    this.tour = { islandId, player, jumps: player.jumpCount, announced: -1 };
    view.setCalm(true);
    this.take(CLOSE_NEAR);
    this.startBlend(ENTER_SECONDS);
    this.emit({ type: 'tour-start', islandId, archetype: view.blueprint.archetype });
    this.publishHud(true);
    return true;
  }

  replayTour(): void {
    const run = this.tour;
    if (!run) return;
    run.player.restart();
    run.player.resume();
    run.announced = -1;
    this.publishHud(true);
  }

  tourPause(paused?: boolean): void {
    const player = this.tour?.player;
    if (!player) return;
    if (paused === undefined) player.togglePause();
    else if (paused) player.pause();
    else player.resume();
    this.publishHud(true);
  }

  tourNext(): void {
    const run = this.tour;
    if (!run) return;
    if (!run.player.next()) this.publishHud(true);
  }

  tourPrevious(): void {
    this.tour?.player.previous();
  }

  private updateTour(dt: number): MutableShot | null {
    const run = this.tour;
    if (!run) return null;
    const view = this.view(run.islandId);
    if (!view) return null;
    const events = run.player.update(dt);
    for (const event of events) {
      if (event.type === 'arrive') {
        const stop = run.player.stops[event.index];
        if (stop?.landmark && run.announced !== event.index) {
          run.announced = event.index;
          this.emit({ type: 'landmark', islandId: run.islandId, landmarkId: stop.id, title: stop.title });
        }
      } else {
        this.emit({ type: 'tour-end', islandId: run.islandId, completed: true });
      }
    }
    if (run.player.jumpCount !== run.jumps) {
      run.jumps = run.player.jumpCount;
      // Previous / Next: glide to the new viewpoint instead of cutting.
      this.startBlend(JUMP_SECONDS);
    }
    run.player.sample(this.target);
    const local = this.target;
    this.avoidCanopies(view, local.eye);
    this.followTourLift(view, local.eye);
    const ground = groundHeight({ blueprint: view.blueprint }, local.eye.x, local.eye.z);
    this.closeUp(local.eye.y - ground < 0.9 && Math.hypot(local.eye.x, local.eye.z) < ISLAND_RADIUS * 1.05);
    this.updateProximity(view, local.eye.x, local.eye.y, local.eye.z);
    return this.localShotToWorld(view, local, this.target);
  }

  /**
   * Keeps a tour camera out of tree foliage and boulders (trees are generated per island on
   * the client, so the tour data cannot know them). The eye is pushed
   * horizontally to the edge of any canopy it would enter below the treetop;
   * the push grows continuously from zero, so the path stays smooth.
   */
  avoidCanopies(view: IslandView, eye: { x: number; y: number; z: number }): void {
    for (let pass = 0; pass < 2; pass += 1) {
      for (const tree of view.trees) {
        if (eye.y > tree.top.y + 0.06) continue;
        const r = tree.radius * 0.85 + 0.06;
        const dx = eye.x - tree.x;
        const dz = eye.z - tree.z;
        const d = Math.hypot(dx, dz);
        if (d >= r) continue;
        const nx = d > 1e-5 ? dx / d : 1;
        const nz = d > 1e-5 ? dz / d : 0;
        eye.x = tree.x + nx * r;
        eye.z = tree.z + nz * r;
      }
      for (const rock of view.rocks) {
        if (eye.y > rock.top + 0.05) continue;
        const r = rock.radius + 0.06;
        const dx = eye.x - rock.x;
        const dz = eye.z - rock.z;
        const d = Math.hypot(dx, dz);
        if (d >= r) continue;
        eye.x = rock.x + (d > 1e-5 ? dx / d : 1) * r;
        eye.z = rock.z + (d > 1e-5 ? dz / d : 0) * r;
      }
    }
  }

  // -------------------------------------------------------------- explore
  private walkWorld(view: IslandView): WalkWorld {
    let world = this.worlds.get(view.id);
    if (!world) {
      world = buildWalkWorld(view.blueprint, view.state.seed, view.trees, view.rocks);
      world.extraSurfaces = this.bridgeRamps.get(view.id) ?? [];
      this.worlds.set(view.id, world);
    }
    return world;
  }

  /** What the explorer is walking on: planks on a bridge, white stone in the tower's lobby and on its deck, otherwise the ground of the island. */
  private stepSurface(run: ExploreRun, view: IslandView): FootSurface {
    const p = run.walker.position;
    const tower = watchtowerOf(view.blueprint);
    if (!isElevated(run.walker.world, p.x, p.z, p.y)) return tower && Math.hypot(p.x - tower.x, p.z - tower.z) < ROOM_RADIUS ? 'stone' : surfaceAt(view.blueprint, p.x, p.z);
    return tower && Math.hypot(p.x - tower.x, p.z - tower.z) < DECK_RADIUS + 0.1 ? 'stone' : 'wood';
  }

  private landmarksOf(view: IslandView): readonly Landmark[] {
    let list = this.landmarkCache.get(view.id);
    if (!list) {
      list = islandLandmarks(view.blueprint);
      this.landmarkCache.set(view.id, list);
    }
    return list;
  }

  /**
   * Phase 7G.1.3: the walkable rope bridges (empty when there are none). Anyone standing on a bridge that goes away
   * is first put back on solid ground at that bridge's entrance, on the island they are in.
   */
  setBridges(plans: readonly BridgePlan[]): void {
    const key = plans.map((p) => p.id).join('|');
    const gone = this.bridgePlans.filter((old) => !plans.some((p) => p.id === old.id));
    const run = this.explore;
    const feet = run?.walker.position;
    // Only someone standing on the boards (not beside them on the island's ground) has to be moved.
    if (run && feet && gone.length > 0 && isElevated(run.walker.world, feet.x, feet.z, feet.y)) {
      const entry = evacuationPoint(gone, run.islandId, feet);
      if (entry) {
        run.walker.placeOnGround(entry.x, entry.z);
        this.input.clear();
        this.startBlend(0.6);
      }
    }
    if (key === this.bridgeKey && gone.length === 0) return;
    this.bridgeKey = key;
    this.bridgePlans = plans;
    this.bridgeRamps = bridgeSurfaces(plans);
    for (const [islandId, world] of this.worlds) world.extraSurfaces = this.bridgeRamps.get(islandId) ?? [];
  }

  /** The walker has crossed the middle of a bridge: from here on they are on the island at its other end. */
  private crossBridge(run: ExploreRun): void {
    if (this.bridgePlans.length === 0) return;
    const pos = run.walker.position;
    const handoff = bridgeHandoff(this.bridgePlans, run.islandId, pos, run.walker.yaw, pos.y ?? 0);
    if (!handoff) return;
    const to = this.view(handoff.toIsland);
    if (!to) return;
    const from = run.islandId;
    this.view(from)?.setCalm(false);
    this.view(from)?.updateInteriorVisibility(0, 0, false);
    to.setCalm(true);
    // Same place, same height, same heading on the board: the camera does not move, only the frame it is described in.
    run.walker.transfer(this.walkWorld(to), { x: handoff.x, z: handoff.z, y: handoff.y, yaw: handoff.yaw });
    run.islandId = handoff.toIsland;
    run.landmarks = this.landmarksOf(to);
    run.landmark = null;
    this.emit({ type: 'explore-island', islandId: handoff.toIsland, fromIsland: from, archetype: to.blueprint.archetype });
    this.publishHud(true);
  }

  /** Free first-person exploration of one island. Costs no moves and changes nothing in the puzzle. */
  startExplore(islandId: string): boolean {
    const view = this.view(islandId);
    if (!view || this.cinematic) return false;
    this.leaveIslandMode();
    if (!this.modes.request('explore', islandId, 'explore')) return false;
    const world = this.walkWorld(view);
    const walker = new Walker(world);
    this.explore = { islandId, walker, landmarks: this.landmarksOf(view), landmark: null, steps: new FootstepTracker(), frozen: this.reduced ? 0 : ENTER_SECONDS, lift: this.liftFor(view), promptKey: '' };
    this.parkLift(view);
    this.input.clear();
    view.setCalm(true);
    this.take(CLOSE_NEAR);
    this.startBlend(ENTER_SECONDS, this.approachPoint(view, world.entrance.x, world.entrance.z, new THREE.Vector3()));
    this.emit({ type: 'explore-start', islandId, archetype: view.blueprint.archetype });
    this.publishHud(true);
    return true;
  }

  /** Back to the island's entrance (also the recovery if the player feels stuck). */
  returnToEntrance(): void {
    const run = this.explore;
    if (!run) return;
    const view = this.view(run.islandId);
    const from = run.walker.position;
    // Leaving the watchtower deck: glide out above the rail rather than straight through the tower.
    const via = view && (from.y ?? 0) > 1 ? this.approachPoint(view, from.x, from.z, new THREE.Vector3(), from.y ?? 0) : null;
    // Leaving mid-ride cancels it: the car goes back to the lobby with its doors open.
    if (run.lift && view) {
      run.lift.reset();
      this.parkLift(view);
    }
    run.walker.returnToEntrance();
    this.input.clear();
    this.startBlend(0.6, via);
  }

  private readonly crowdPool: CrowdSlot[] = Array.from({ length: 24 }, () => ({ x: 0, z: 0, r: 0, y: 0 }));

  private updateCrowd(islandId: string, world: WalkWorld, at: { x: number; z: number }): void {
    const n = this.deps.civilization.crowdNear(islandId, at.x, at.z, 0.5, this.crowdPool);
    world.crowd.length = 0;
    for (let i = 0; i < n; i += 1) {
      const slot = this.crowdPool[i];
      if (slot) world.crowd.push(slot);
    }
  }

  private groundOf(world: WalkWorld, at: { x: number; z: number }): number {
    return groundHeight(world, at.x, at.z);
  }

  private updateExplore(dt: number, reducedMotion: boolean): MutableShot | null {
    const run = this.explore;
    if (!run) return null;
    this.crossBridge(run);
    const view = this.view(run.islandId);
    if (!view) return null;
    // Input waits until the camera has arrived at the entrance.
    if (run.frozen > 0) {
      run.frozen -= dt;
      this.input.takeLook();
    }
    // The people, animals and vehicles around the walker block the camera like any other solid (Phase 7G.2).
    this.updateCrowd(run.islandId, run.walker.world, run.walker.position);
    this.updateLift(run, view, dt);
    for (const door of run.walker.world.interiorDoors) {
      const step=dt/0.35;
      door.open=door.target>door.open?Math.min(door.target,door.open+step):Math.max(door.target,door.open-step);
      door.collider.disabled=door.open>=0.999;
      view.effects.interiorDoors.get(door.room.structure.id)?.set(door.open);
    }
    const started = performance.now();
    const frame = run.walker.update(run.frozen > 0 ? 0 : dt, run.frozen > 0 ? new ExploreInput() : this.input, reducedMotion);
    view.updateInteriorVisibility(run.walker.position.x, run.walker.position.z, true);
    this.timing.collision += performance.now() - started;
    this.deps.civilization.setPlayer(run.islandId, run.walker.position.x, run.walker.position.z, run.walker.position.y ?? this.groundOf(run.walker.world, run.walker.position));
    // Footsteps count only the distance collision accepted, and only once the entry descent has landed.
    const step = run.steps.update(dt, frame.stride, run.frozen <= 0 && this.blend === null);
    if (step) {
      const wet = isWetGround(this.deps.weather.state.params.wetness);
      this.emit({ type: 'footstep', islandId: run.islandId, surface: this.stepSurface(run, view), wet, running: step.running });
    }
    const prompt = this.elevatorPrompt(run, view);
    const promptKey = prompt ? `${prompt.label}|${prompt.busy}` : '';
    if (promptKey !== run.promptKey) {
      run.promptKey = promptKey;
      this.publishHud(true);
    }
    this.shelterTower(view);
    const landmark = nearestLandmark(run.landmarks, frame.eye.x, frame.eye.z);
    const id = landmark?.id ?? null;
    if (id !== run.landmark) {
      run.landmark = id;
      if (landmark) this.emit({ type: 'landmark', islandId: run.islandId, landmarkId: landmark.id, title: landmark.title });
      this.publishHud(true);
    }
    this.closeUp(true);
    this.updateProximity(view, frame.eye.x, frame.eye.y, frame.eye.z);
    this.target.eye.x = frame.eye.x;
    this.target.eye.y = frame.eye.y;
    this.target.eye.z = frame.eye.z;
    this.target.look.x = frame.look.x;
    this.target.look.y = frame.look.y;
    this.target.look.z = frame.look.z;
    this.target.fov = 60;
    return this.localShotToWorld(view, this.target, this.target);
  }

  // ------------------------------------------------------------ elevator (Haven's observation tower)
  /** A fresh elevator for the island's tower (null on islands without one). */
  private liftFor(view: IslandView): Elevator | null {
    const tower = watchtowerOf(view.blueprint);
    return tower && view.effects.elevator ? new Elevator(tower.ground, tower.deckY) : null;
  }

  /** Puts the island's car back in the lobby with its doors open. */
  private parkLift(view: IslandView): void {
    const tower = watchtowerOf(view.blueprint);
    if (tower) view.effects.elevator?.set(tower.ground, 1);
  }

  /** Which level the explorer is standing on: the observation deck, or the ground. */
  private onDeck(tower: WatchtowerView, run: ExploreRun): boolean {
    return (run.walker.position.y ?? 0) >= tower.deckY - 0.05;
  }

  /** The elevator control the HUD shows: only while the explorer stands inside the car at the level where it waits (or while it rides). */
  private elevatorPrompt(run: ExploreRun | null, view: IslandView): ElevatorPrompt | null {
    const lift = run?.lift;
    const tower = watchtowerOf(view.blueprint);
    if (run) {
      const p=run.walker.position;
      const door=doorNear(run.walker.world.interiorDoors,{x:p.x,y:p.y??0,z:p.z});
      if (door) return {label:door.target===1?'Close door':'Open door',busy:Math.abs(door.open-door.target)>0.001};
    }
    if (!run || !lift || !tower) return null;
    if (lift.riding) return { label: lift.destination === 'top' ? 'Going up…' : 'Going down…', busy: true };
    const p = run.walker.position;
    if (!insideCabin(tower, p.x, p.z) || (lift.level === 'top') !== this.onDeck(tower, run)) return null;
    return { label: lift.level === 'ground' ? 'Go to observation deck' : 'Return to ground floor', busy: false };
  }

  /**
   * The explorer pressed "Go to observation deck" / "Return to ground floor" (button, touch or the E key). Does nothing
   * unless they are inside the car at the level it waits at, and nothing while a ride is already running.
   */
  useElevator(): boolean {
    const run = this.explore;
    if (!run || run.frozen > 0 || this.blend) return false;
    const p=run.walker.position;
    const door=doorNear(run.walker.world.interiorDoors,{x:p.x,y:p.y??0,z:p.z});
    if(door){const accepted=toggleDoor(door,{x:p.x,y:p.y??0,z:p.z});this.publishHud(true);return accepted;}
    if (!run.lift) return false;
    const view = this.view(run.islandId);
    if (!view || this.elevatorPrompt(run, view)?.busy !== false) return false;
    if (!run.lift.request()) return false;
    // The player's hands come off the controls: nothing keeps moving on its own once the doors have closed.
    this.input.clear();
    this.playLiftSounds(run);
    this.publishHud(true);
    return true;
  }

  private playLiftSounds(run: ExploreRun): void {
    for (const sound of run.lift?.takeSounds() ?? []) this.emit({ type: 'elevator', islandId: run.islandId, sound });
  }

  /** One frame of a ride: advances the car, holds the rider in it, draws it, and lets them out when the doors have opened. */
  private updateLift(run: ExploreRun, view: IslandView, dt: number): void {
    const lift = run.lift;
    const tower = watchtowerOf(view.blueprint);
    if (!lift || !tower) return;
    if (lift.riding) {
      lift.update(dt);
      this.playLiftSounds(run);
    }
    if (lift.riding) run.walker.holdInCar(tower.x, tower.z, lift.cabinY);
    else if (run.walker.riding) {
      run.walker.leaveCar(lift.level === 'top' ? tower.deckY : null);
      this.input.clear();
      this.publishHud(true);
    }
    view.effects.elevator?.set(lift.cabinY, lift.doorOpen);
  }

  /** In a guided tour the car follows the camera: it rises with it through the shaft, and waits at whichever level the camera is on. */
  private followTourLift(view: IslandView, eye: { x: number; y: number; z: number }): void {
    const tower = watchtowerOf(view.blueprint);
    const rig = view.effects.elevator;
    if (!tower || !rig) return;
    const inCar = Math.hypot(eye.x - tower.x, eye.z - tower.z) < CABIN_HALF + 0.02 && eye.y >= tower.ground + WALKER_EYE - 0.02 && eye.y <= tower.deckY + WALKER_EYE + 0.02;
    if (inCar) {
      const floor = clamp(eye.y - WALKER_EYE, tower.ground, tower.deckY);
      // The doors are open at either end and shut in between.
      rig.set(floor, clamp(1 - Math.min(floor - tower.ground, tower.deckY - floor) / 0.12, 0, 1));
    } else {
      rig.set(eye.y > (tower.ground + tower.deckY) / 2 ? tower.deckY : tower.ground, 1);
    }
    this.shelterTower(view);
  }

  /** No rain or snow falls inside the tower (its lobby and the glazed room): the weather outside still shows through the windows. */
  private shelterTower(view: IslandView): void {
    const rooms=interiorsOf(view.blueprint);
    WEATHER_UNIFORMS.roomCount.value=Math.min(12,rooms.length);
    for(let i=0;i<rooms.length && i<12;i++){
      const room=rooms[i]; if(!room)continue;
      const s=room.structure;
      this.toWorld(view,s.x,room.floor-0.01,s.z,this.scratch);
      const x=this.scratch.x,z=this.scratch.z,lo=this.scratch.y;
      this.toWorld(view,s.x+Math.cos(s.rotation),room.ceiling,s.z-Math.sin(s.rotation),this.scratch2);
      const dx=this.scratch2.x-x,dz=this.scratch2.z-z,scale=Math.hypot(dx,dz);
      WEATHER_UNIFORMS.rooms.value[i]?.set(x,z,s.width*scale/2,s.depth*scale/2);
      WEATHER_UNIFORMS.roomAxes.value[i]?.set(dx/scale,-dz/scale,lo,this.scratch2.y);
    }
    const tower = watchtowerOf(view.blueprint);
    if (!tower) {
      this.deps.weather.setShelter(null);
      return;
    }
    const low = this.toWorld(view, tower.x, tower.ground - 0.05, tower.z, this.scratch);
    const x = low.x;
    const z = low.z;
    const minY = low.y;
    const high = this.toWorld(view, tower.x, tower.deckY + ROOM_HEIGHT + ROOF_THICKNESS * 0.4, tower.z, this.scratch);
    this.deps.weather.setShelter({ x, z, radius: ROOM_RADIUS + 0.01, minY, maxY: high.y });
  }

  // ------------------------------------------------------------ leaving
  private closeUpOn = false;

  private closeUp(on: boolean): void {
    if (on !== this.closeUpOn) {
      this.closeUpOn = on;
      this.deps.weather.setCloseUp(on);
    }
    // Camera-local night readability: a gentle exposure lift at street level only.
    const night = this.deps.environment.night;
    this.deps.environment.setViewAssist(on ? 1 + 0.38 * night : 1);
  }

  private updateProximity(view: IslandView, x: number, y: number, z: number): void {
    this.proximityNow = proximityLevels(view.blueprint.audio, x, y, z);
  }

  /** Ends a tour/exploration state without moving the camera (used when switching straight to another island mode). */
  private leaveIslandMode(): boolean {
    const had = this.tour !== null || this.explore !== null;
    if (this.tour) {
      this.emit({ type: 'tour-end', islandId: this.tour.islandId, completed: false });
      const view = this.view(this.tour.islandId);
      view?.setCalm(false);
      if (view) this.parkLift(view);
      this.tour = null;
    }
    if (this.explore) {
      this.explore.walker.world.crowd.length = 0;
      // Leaving exploration (Escape, a mode switch, a reset) in the middle of a ride cancels it safely.
      this.explore.lift?.reset();
      const view = this.view(this.explore.islandId);
      if (view) this.parkLift(view);
      view?.updateInteriorVisibility(0, 0, false);
      this.deps.civilization.setPlayer(null);
      this.emit({ type: 'explore-end', islandId: this.explore.islandId });
      this.view(this.explore.islandId)?.setCalm(false);
      this.explore = null;
    }
    this.input.clear();
    this.deps.weather.setShelter(null);
    return had;
  }

  /** Leaves the tour or exploration and glides back to the view the player had before. */
  exitIslandMode(selectedIsland: string | null): void {
    if (!this.tour && !this.explore) return;
    let via: THREE.Vector3 | null = null;
    if (this.explore) {
      const view = this.view(this.explore.islandId);
      const p = this.explore.walker.position;
      if (view) via = this.approachPoint(view, p.x, p.z, new THREE.Vector3(), p.y ?? 0);
    } else if (this.tour) {
      // A tour that ends on the observation deck leaves over the rail and roof, not through them.
      const view = this.view(this.tour.islandId);
      const sample = createShot();
      this.tour.player.sample(sample);
      const tower = view ? watchtowerOf(view.blueprint) : null;
      if (view && tower && Math.hypot(sample.eye.x - tower.x, sample.eye.z - tower.z) < 1.2 && sample.eye.y > tower.deckY - 0.4) {
        via = this.approachPoint(view, sample.eye.x, sample.eye.z, new THREE.Vector3(), sample.eye.y - 0.2);
      }
    }
    this.leaveIslandMode();
    this.beginExit(EXIT_SECONDS, selectedIsland ? 'inspect' : 'overview', selectedIsland, via);
  }

  private beginExit(duration: number, to: CameraMode, island: string | null, via: THREE.Vector3 | null = null): void {
    this.publishHud(false);
    this.closeUp(false);
    this.proximityNow = null;
    const from = copyShot(this.shot, createShot());
    if (this.reduced || duration <= 0.02) {
      this.release(to, island);
      return;
    }
    this.blend = null;
    this.exit = { from, via, t: 0, duration, to, island };
  }

  private release(to: CameraMode, island: string | null): void {
    this.exit = null;
    this.blend = null;
    this.deps.camera.setDirected(false);
    if (!this.modes.request(to, island, 'return')) this.modes.forceOverview('return');
  }

  private interruptTourOrExplore(): void {
    if (!this.tour && !this.explore) return;
    this.leaveIslandMode();
    this.publishHud(false);
    this.closeUp(false);
    this.release('overview', null);
  }

  /**
   * Something outside the presentation changed the world (a reset, a new
   * puzzle, the tutorial, a resumed save): every director mode ends at once
   * and the orbit view returns. The cinematic's completion callback still runs
   * so nothing waits on it.
   */
  interrupt(reason = 'interrupted'): void {
    const run = this.cinematic;
    this.cinematic = null;
    this.leaveIslandMode();
    this.publishHud(false);
    this.closeUp(false);
    this.proximityNow = null;
    this.exit = null;
    this.blend = null;
    this.deps.camera.setDirected(false);
    this.modes.forceOverview(reason);
    if (run) {
      this.emit({ type: 'cinematic-end', skipped: true });
      run.onDone(true);
    }
  }

  /** Page hidden, focus lost: stop moving and pause the tour (nothing keeps running unattended). */
  suspend(): void {
    this.input.clear();
    this.tour?.player.pause();
    this.publishHud(true);
  }

  // ------------------------------------------------------------------ HUD
  private publishHud(active: boolean): void {
    let model: ExplorationHudModel | null = null;
    if (active && this.tour) {
      const view = this.view(this.tour.islandId);
      const player = this.tour.player;
      const stop = player.current;
      model = {
        mode: 'tour',
        islandId: this.tour.islandId,
        islandName: view ? `${view.state.name}` : '',
        landmarkTitle: stop.title,
        landmarkDescription: stop.description,
        progress: player.progress,
        paused: player.paused,
        finished: player.finished,
        elevator: null,
      };
    } else if (active && this.explore) {
      const view = this.view(this.explore.islandId);
      const landmark = this.explore.landmarks.find((l) => l.id === this.explore?.landmark) ?? null;
      model = {
        mode: 'explore',
        islandId: this.explore.islandId,
        islandName: view ? view.state.name : '',
        landmarkTitle: landmark?.title ?? null,
        landmarkDescription: landmark?.description ?? (view ? ARCHETYPE_DEFINITIONS[view.state.archetype].title : null),
        progress: null,
        paused: false,
        finished: false,
        elevator: view ? this.elevatorPrompt(this.explore, view) : null,
      };
    }
    const key = model ? `${model.mode}|${model.islandId}|${model.landmarkTitle}|${model.paused}|${model.finished}|${Math.round((model.progress ?? 0) * 200)}|${model.elevator?.label ?? ''}|${model.elevator?.busy ?? ''}` : 'none';
    if (key === this.hudKey) return;
    this.hudKey = key;
    this.hudModel = model;
    for (const listener of this.hudListeners) listener(model);
  }

  // --------------------------------------------------------------- update
  update(frame: FrameInfo): void {
    const dt = boundedDt(frame.dt);
    this.reduced = frame.reducedMotion;
    const started = performance.now();
    if (this.cinematic) {
      this.updateCinematic(dt);
    } else if (this.exit) {
      const exit = this.exit;
      exit.t += dt / exit.duration;
      this.orbitShot(this.target);
      this.blendInto(exit.from, this.target, exit.via, exit.t, this.shot);
      this.apply(this.shot);
      if (exit.t >= 1) this.release(exit.to, exit.island);
    } else if (this.tour || this.explore) {
      const target = this.tour ? this.updateTour(dt) : this.updateExplore(dt, frame.reducedMotion);
      if (!target) {
        this.interrupt('island missing');
      } else {
        if (this.blend) {
          this.blend.t += dt / this.blend.duration;
          this.blendInto(this.blend.from, target, this.blend.via, this.blend.t, this.shot);
          if (this.blend.t >= 1) this.blend = null;
        } else {
          copyShot(target, this.shot);
        }
        this.apply(this.shot);
        if (this.tour) this.publishHud(true);
      }
    }
    if (this.modes.owner === 'director' || this.exit) {
      this.timing.camera += performance.now() - started;
      this.timing.frames += 1;
    }
  }

  dispose(): void {
    this.interrupt('disposed');
    this.listeners.clear();
    this.hudListeners.clear();
  }
}
