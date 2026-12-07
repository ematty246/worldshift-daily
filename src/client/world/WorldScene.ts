import * as THREE from 'three';
import { boardFramingPoints } from '../../shared/camera-framing';
import { detectGeometricConnections } from '../../shared/puzzle-engine';
import { actionableMoves, bridgeStateFor, type ScheduledRestoration } from '../../shared/restoration-presentation';
import { DIRECTION_OFFSETS, oppositeDirection } from '../../shared/resource-types';
import { ISLAND_RADIUS, cellToWorld, worldDirectionOf } from '../../shared/world-layout';
import { ndcToOverlay, type OverlayOrigin } from '../../shared/ui/radial-layout';
import type { GridCell } from '../../shared/world-types';
import type { ResourceType } from '../../shared/resource-types';
import { IslandFactory } from '../islands/IslandFactory';
import type { IslandView } from '../islands/IslandView';
import { ConnectionRenderer, type LinkSpec } from '../resources/ConnectionRenderer';
import { BridgeSystem } from './BridgeSystem';
import { resolvePortAnchor } from '../resources/ResourcePort';
import { AnimationSystem, type FrameInfo } from '../systems/AnimationSystem';
import {
  PerformanceSystem,
  QUALITY_PROFILES,
  detectInitialTier,
  type QualityPreference,
  type QualityProfile,
} from '../systems/PerformanceSystem';
import { RestorationVisualSystem } from '../systems/RestorationVisualSystem';
import { SelectionSystem } from '../systems/SelectionSystem';
import { DisposalManager } from '../utils/DisposalManager';
import { GeometryPool } from '../utils/GeometryPool';
import { SharedMaterials } from '../utils/MaterialPool';
import { Atmosphere, HORIZON_COLOR } from './Atmosphere';
import { IslandAmbience } from './IslandAmbience';
import { WorldCamera, type CameraRestore, type HudLayout } from './WorldCamera';
import { WorldGrid } from './WorldGrid';
import { WorldLighting } from './WorldLighting';
import { EnvironmentRig } from './EnvironmentRig';
import { CivilizationSystem } from '../civilization/CivilizationSystem';
import type { EnvironmentTimeMode } from '../../shared/environment/time-of-day';
import { WeatherSystem } from '../weather/WeatherSystem';
import type { WeatherState } from '../../shared/weather/weather-controller';
import { DEFAULT_WEATHER_MODE, DEFAULT_WEATHER_OPTIONS, type WeatherMode, type WeatherOptions } from '../../shared/weather/weather-types';
import type { EnvironmentState } from '../../shared/environment/environment-state';
import type { WorldStore } from './WorldStore';
import { CameraDirector } from './CameraDirector';
import { CelebrationEffects } from './CelebrationEffects';
import { planVictory, type VictoryPlan } from '../../shared/cinematic/victory';

export type WorldSceneOptions = {
  readonly quality: QualityPreference;
  readonly reducedMotion: boolean;
  /** Environment Time setting (Phase 7B); Automatic follows the device clock. */
  readonly environmentTime?: EnvironmentTimeMode;
  /** Weather setting (Phase 7D); Automatic follows the simulated schedule. */
  readonly weather?: WeatherMode;
  readonly weatherOptions?: WeatherOptions;
  readonly onContextLost: () => void;
  readonly onContextRestored: () => void;
};

/** Where the board projects on screen, for automated layout verification. */
export type FramingReport = {
  readonly width: number;
  readonly height: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly offscreen: number;
  readonly total: number;
  readonly cells: readonly { readonly row: number; readonly col: number; readonly x: number; readonly y: number }[];
  readonly points: readonly { readonly x: number; readonly y: number }[];
};

export type RenderStats = {
  readonly drawCalls: number;
  readonly triangles: number;
  readonly fps: number;
  readonly pixelRatio: number;
  readonly tier: string;
  readonly programs: number;
};

/**
 * Owns the renderer, scene graph and every world system. Logical state lives
 * in the WorldStore; this class only renders and routes interaction.
 */
export class WorldScene {
  readonly camera: WorldCamera;
  readonly selection: SelectionSystem;
  readonly restoration: RestorationVisualSystem;
  readonly performance: PerformanceSystem;
  readonly connections: ConnectionRenderer;
  readonly grid: WorldGrid;
  readonly views = new Map<string, IslandView>();
  /** Time-of-day environment (Phase 7B). Visual only. */
  readonly environment: EnvironmentRig;
  /** Living civilization (Phase 7C). Visual only; never part of puzzle state. */
  readonly civilization: CivilizationSystem;
  /** Dynamic weather (Phase 7D). Cosmetic only; never part of puzzle state. */
  readonly weather: WeatherSystem;
  /** Phase 7E: owns the camera for the restoration cinematic, guided tours and free exploration. */
  readonly director: CameraDirector;
  /** Phase 7E: bounded celebration particles. */
  readonly effects: CelebrationEffects;
  /** Phase 7G.1.3: walkable rope bridges between restored islands. Derived from the puzzle; never part of its state. */
  readonly bridges: BridgeSystem;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly disposal = new DisposalManager();
  private readonly animation: AnimationSystem;
  private readonly lighting: WorldLighting;
  private readonly atmosphere: Atmosphere;
  private readonly geometries = new GeometryPool();
  private readonly shared = new SharedMaterials();
  private readonly frameListeners = new Set<(frame: FrameInfo) => void>();
  private contextLost = false;
  private destinationsDirty = true;
  private hintCell: GridCell | null = null;

  constructor(
    private readonly container: HTMLElement,
    readonly store: WorldStore,
    options: WorldSceneOptions,
  ) {
    const canvas = document.createElement('canvas');
    canvas.className = 'world-canvas';
    canvas.setAttribute('aria-hidden', 'true');
    container.prepend(canvas);
    this.disposal.onDispose(() => canvas.remove());

    const initialTier = options.quality === 'auto' ? detectInitialTier() : options.quality;
    this.renderer = new THREE.WebGLRenderer({
      canvas,
      // Antialiasing is fixed at context creation, so it follows the starting tier.
      antialias: QUALITY_PROFILES[initialTier].antialias,
      powerPreference: 'high-performance',
      stencil: false,
    });
    this.renderer.setClearColor(HORIZON_COLOR, 1);
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.disposal.track(this.renderer);

    this.performance = new PerformanceSystem(this.renderer, options.quality);
    // Fog starts beyond the board so islands keep full contrast; it only hazes distant scenery.
    this.scene.fog = new THREE.Fog(HORIZON_COLOR, 75, 290);

    this.lighting = new WorldLighting();
    this.scene.add(this.lighting.group);
    this.disposal.track(this.lighting);

    this.atmosphere = new Atmosphere(this.geometries, this.performance.current.cloudDensity);
    this.scene.add(this.atmosphere.group);

    this.grid = new WorldGrid(store.world.gridSize, store.world.emptyCells);
    this.scene.add(this.grid.group);
    this.disposal.track(this.grid);

    const factory = new IslandFactory(this.geometries, this.shared);
    this.disposal.track(factory);
    for (const island of store.islands) {
      const view = factory.create(island);
      this.views.set(island.id, view);
      this.scene.add(view.root);
      this.disposal.track(view);
    }

    this.environment = new EnvironmentRig(
      { scene: this.scene, renderer: this.renderer, lighting: this.lighting, atmosphere: this.atmosphere, shared: this.shared, views: () => this.views.values() },
      { mode: options.environmentTime ?? 'auto', reducedMotion: options.reducedMotion, quality: initialTier },
    );

    this.connections = new ConnectionRenderer(this.shared, this.geometries);
    this.scene.add(this.connections.group);
    this.disposal.track(this.connections);

    this.camera = new WorldCamera(canvas, this.disposal);
    this.selection = new SelectionSystem(this.camera, canvas, [...this.views.values()], this.geometries, this.grid);
    this.disposal.track(this.selection);
    this.restoration = new RestorationVisualSystem(store, this.views);
    this.disposal.track(this.restoration);
    const ambience = new IslandAmbience([...this.views.values()], this.geometries);
    this.scene.add(ambience.mesh);
    this.disposal.track(ambience);

    // Port status changes flow from the store to the port views.
    const unsubscribe = store.subscribe((event) => {
      if (event.type !== 'port') return;
      const view = this.views.get(event.islandId);
      view?.ports.find((port) => port.spec.id === event.portId)?.setStatus(event.status);
    });
    this.disposal.onDispose(unsubscribe);

    // Puzzle changes: islands glide to their new logical placement, bridges and destinations follow.
    const unsubscribePuzzle = store.subscribe((event) => {
      if (event.type === 'layout') {
        for (const id of new Set([...event.moved, ...event.rotated])) this.views.get(id)?.retarget(this.animation.reducedMotion);
      } else if (event.type === 'puzzle') {
        this.grid.setEmptyCells(store.world.emptyCells);
        this.syncLinks(event.schedule, event.baseDelay);
        this.destinationsDirty = true;
      }
    });
    this.disposal.onDispose(unsubscribePuzzle);
    this.disposal.onDispose(this.selection.subscribe(() => (this.destinationsDirty = true)));

    this.animation = new AnimationSystem((frame) => this.render(frame));
    this.animation.reducedMotion = options.reducedMotion;
    this.animation.add(this.camera);
    this.animation.add(this.restoration);
    this.animation.add(ambience);
    this.animation.add(this.selection);
    this.disposal.track(this.environment);
    this.animation.add(this.environment);
    this.civilization = new CivilizationSystem(this.views, () => this.environment.state, initialTier, options.reducedMotion, () => this.camera.camera);
    this.disposal.track(this.civilization);
    this.weather = new WeatherSystem(
      { scene: this.scene, rig: this.environment, atmosphere: this.atmosphere, views: this.views, camera: () => this.camera.camera },
      { mode: options.weather ?? DEFAULT_WEATHER_MODE, options: options.weatherOptions ?? { ...DEFAULT_WEATHER_OPTIONS }, quality: initialTier, reducedMotion: options.reducedMotion },
    );
    this.disposal.track(this.weather);
    this.civilization.setWeatherSource(() => this.weather.civilWeather());
    this.animation.add(this.weather);
    this.animation.add(this.civilization);
    this.animation.add(this.atmosphere);
    this.animation.add(this.grid);
    this.animation.add(this.connections);
    this.animation.add(this.performance);
    this.animation.add({ update: (frame) => this.views.forEach((view) => view.update(frame)) });
    this.effects = new CelebrationEffects();
    this.effects.setReducedMotion(options.reducedMotion);
    this.scene.add(this.effects.mesh);
    this.disposal.track(this.effects);
    this.animation.add(this.effects);
    // The director runs after the islands so tours follow their final transform of the frame.
    this.director = new CameraDirector({
      camera: this.camera,
      views: this.views,
      connections: this.connections,
      civilization: this.civilization,
      weather: this.weather,
      environment: this.environment,
      effects: this.effects,
    });
    this.director.setReducedMotion(options.reducedMotion);
    this.disposal.track(this.director);
    this.bridges = new BridgeSystem(store, this.views, this.shared, this.geometries);
    this.bridges.setReducedMotion(options.reducedMotion);
    this.bridges.attach(this.director);
    this.scene.add(this.bridges.group);
    this.disposal.track(this.bridges);
    // The bridges follow the islands' rest state, so they update after the views and before the director walks them.
    this.animation.add(this.bridges);
    this.animation.add(this.director);
    // Destinations appear once islands have come to rest, so they never flash mid-glide.
    this.animation.add({
      update: () => {
        if (!this.destinationsDirty || this.isAnimating()) return;
        this.destinationsDirty = false;
        this.refreshDestinations();
      },
    });
    this.syncLinks();

    this.applyQuality(this.performance.current);
    this.disposal.onDispose(this.performance.onChange((profile) => this.applyQuality(profile)));
    this.disposal.onDispose(this.performance.onResolutionChange(() => this.resize()));

    const resizeObserver = new ResizeObserver(() => this.resize());
    resizeObserver.observe(container);
    this.disposal.onDispose(() => resizeObserver.disconnect());
    this.resize();

    this.disposal.listenDocument('visibilitychange', () => {
      if (document.hidden) {
        this.director.suspend();
        this.animation.stop();
      }
      else if (!this.contextLost) {
        this.environment.resync();
        this.weather.resync();
        this.performance.resetMeasurement();
        this.animation.start();
      }
    });
    // Returning to the window or restoring a cached page re-reads the clock (device clock or timezone may have changed).
    this.disposal.listenWindow('focus', () => this.environment.resync());
    this.disposal.listenWindow('pageshow', () => this.environment.resync());
    canvas.addEventListener('webglcontextlost', this.handleContextLost);
    canvas.addEventListener('webglcontextrestored', this.handleContextRestored);
    this.disposal.onDispose(() => {
      canvas.removeEventListener('webglcontextlost', this.handleContextLost);
      canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);
    });
    this.onContextLost = options.onContextLost;
    this.onContextRestored = options.onContextRestored;

    this.disposal.track(this.atmosphere);
    this.disposal.track(this.geometries);
    this.disposal.track(this.shared);
  }

  private readonly onContextLost: () => void;
  private readonly onContextRestored: () => void;

  private readonly handleContextLost = (event: Event): void => {
    event.preventDefault();
    this.contextLost = true;
    this.animation.stop();
    this.onContextLost();
  };

  private readonly handleContextRestored = (): void => {
    this.contextLost = false;
    this.applyQuality(this.performance.current);
    this.animation.start();
    this.onContextRestored();
  };

  /** The WebGL canvas (exploration look controls attach here). */
  get canvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  start(): void {
    if (!document.hidden) this.animation.start();
  }

  setReducedMotion(reduced: boolean): void {
    this.animation.reducedMotion = reduced;
    this.environment.setReducedMotion(reduced);
    this.weather.setReducedMotion(reduced);
    this.director.setReducedMotion(reduced);
  }

  /** Weather setting: Automatic or a fixed condition. Glides there; never touches puzzle, camera or progress. */
  setWeatherMode(mode: WeatherMode): void {
    this.weather.setMode(mode);
  }

  /** Effect intensity, particles and lightning. Cosmetic only. */
  setWeatherOptions(options: Partial<WeatherOptions>): void {
    this.weather.setOptions(options);
  }

  /** Notified when the displayed or target weather (or the mode) changes. */
  onWeatherChange(listener: (state: WeatherState) => void): () => void {
    return this.weather.subscribe(listener);
  }

  /** Environment Time setting: Automatic or a manual period. Never touches puzzle, camera or progress. */
  setEnvironmentTime(mode: EnvironmentTimeMode): void {
    this.environment.setMode(mode);
  }

  /** Notified when the displayed period, minute or mode changes (for the Settings readout). */
  onEnvironmentChange(listener: (state: EnvironmentState) => void): () => void {
    return this.environment.controller.subscribe(listener);
  }

  setQuality(preference: QualityPreference): void {
    this.performance.setPreference(preference);
  }

  onFrame(listener: (frame: FrameInfo) => void): () => void {
    this.frameListeners.add(listener);
    return () => this.frameListeners.delete(listener);
  }

  /** True while any island is still gliding or turning. Input is held back until this clears. */
  isAnimating(): boolean {
    for (const view of this.views.values()) if (!view.isSettled()) return true;
    return false;
  }

  /**
   * Draws a bridge for every pair of facing, compatible ports, styled by the
   * cached simulation: delivering (with packets flowing in the real direction),
   * standby or interrupted. Packets wait for their producer's cascade wave.
   */
  private syncLinks(schedule: readonly ScheduledRestoration[] = [], baseDelay = 0): void {
    const specs: LinkSpec[] = [];
    const reports = new Map(this.store.evaluation.simulation.connections.map((report) => [report.connectionId, report]));
    const delays = new Map(schedule.map((entry) => [entry.islandId, entry.delay]));
    for (const connection of detectGeometricConnections(this.store.puzzle)) {
      if (connection.kind !== 'matched') continue;
      const report = reports.get(connection.id);
      const state = report ? bridgeStateFor(report.state) : null;
      if (!report || !state) continue;
      const direction = report.from !== null && report.from === connection.b.islandId ? -1 : 1;
      const delay = report.from ? (delays.get(report.from) ?? baseDelay) : baseDelay;
      const viewA = this.views.get(connection.a.islandId);
      const viewB = this.views.get(connection.b.islandId);
      const portA = viewA?.state.ports.find((port) => port.id === connection.a.portId);
      const portB = viewB?.state.ports.find((port) => port.id === connection.b.portId);
      if (!viewA || !viewB || !portA || !portB) continue;
      specs.push({
        id: connection.id,
        resource: connection.a.resource,
        from: () => resolvePortAnchor(portA, viewA.float),
        to: () => resolvePortAnchor(portB, viewB.float),
        state,
        direction,
        delay,
      });
    }
    this.connections.setLinks(specs);
  }

  /** Lights the legal destinations (and arrows) for the selected island, plus any tutorial hint cell. */
  private refreshDestinations(): void {
    this.grid.clearCellStates();
    const selected = this.selection.getSelected();
    // No destinations or arrows once the world is restored (or out of moves).
    const moves = selected ? actionableMoves(this.store.puzzle, this.store.evaluation.outcome, selected.id) : [];
    for (const move of moves) this.grid.setCellState(move.cell, 'valid');
    this.grid.setArrows(moves.map((move) => ({ to: move.cell, direction: move.direction })));
    if (this.hintCell) this.grid.setCellState(this.hintCell, 'selected');
  }

  /** Victory flourish: a radiant ring over every island. Purely visual. */
  celebrate(): void {
    for (const view of this.views.values()) view.playBloom();
  }

  /**
   * Phase 7E: the restoration cinematic's beats, read from the cached
   * simulation (never re-simulated). `replay` shows every working bridge and
   * island without anything "changing".
   */
  victoryPlan(replay: boolean, newlyMatched: readonly string[] = []): VictoryPlan {
    const simulation = this.store.evaluation.simulation;
    const transition = this.store.transition;
    return planVictory({
      connections: simulation.connections,
      flowsStarted: replay ? [] : (transition?.flowsStarted ?? []),
      stateChanges: replay ? [] : (transition?.stateChanges ?? []),
      islands: simulation.islands.map((report) => {
        const island = this.store.getIsland(report.islandId);
        return { id: report.islandId, archetype: island?.archetype ?? 'residential', state: report.state, stage: report.stage };
      }),
      newlyMatched,
      replay,
    });
  }

  /** Tutorial: pulse one island and/or mark one destination cell. */
  setTutorialHighlight(islandId: string | null, cell: GridCell | null): void {
    for (const view of this.views.values()) view.setHint(view.id === islandId);
    this.hintCell = cell;
    this.destinationsDirty = true;
  }

  /** Solution-aware clue targets share the existing restrained island glow, without a camera or board overlay. */
  setClueHighlights(islandIds: readonly string[], resource: ResourceType | null = null): void {
    const targets = new Set(islandIds);
    for (const view of this.views.values()) {
      const target = targets.has(view.id);
      view.setHint(target);
      view.setClueHighlight(target);
      view.setClueResource(target ? resource : null);
    }
  }

  private readonly discCenter = new THREE.Vector3();
  private readonly discEdge = new THREE.Vector3();

  /**
   * Projects an island's centre and its on-screen radius (container pixels), for the phone's radial controls. It follows
   * every camera move, zoom and orbit because it uses the live camera. Allocation-free: it runs every frame while an
   * island is selected.
   */
  projectIslandDisc(id: string, target: { x: number; y: number; radius: number; visible: boolean; width: number; height: number }, overlay: OverlayOrigin): void {
    const view = this.views.get(id);
    if (!view) {
      target.visible = false;
      return;
    }
    const camera = this.camera.camera;
    // Fresh matrices: the island may have just moved or the camera just eased, and this runs before the frame is rendered.
    camera.updateMatrixWorld();
    view.float.updateWorldMatrix(true, false);
    const center = this.discCenter.set(0, 0.4, 0);
    view.float.localToWorld(center);
    // The camera's right vector is the first column of its world matrix.
    const m = camera.matrixWorld.elements;
    const edge = this.discEdge.set(center.x + (m[0] ?? 1) * ISLAND_RADIUS, center.y + (m[1] ?? 0) * ISLAND_RADIUS, center.z + (m[2] ?? 0) * ISLAND_RADIUS);
    center.project(camera);
    edge.project(camera);
    // The centre is the island's world position (all parent transforms applied by `localToWorld`) through the live camera,
    // then converted once to CSS pixels inside the overlay the menu is drawn in.
    const rect = this.container.getBoundingClientRect();
    const point = ndcToOverlay(center.x, center.y, rect, overlay);
    target.x = point.x;
    target.y = point.y;
    target.radius = Math.abs(edge.x - center.x) * 0.5 * rect.width;
    target.width = rect.width;
    target.height = rect.height;
    // z outside -1..1 means behind the camera or past the far plane; NaN fails both comparisons and is hidden too.
    target.visible = center.z < 1 && center.z > -1;
  }

  /**
   * Focus Camera mode: frames the island from its own geometry bounds. Returns the view to restore when the mode ends
   * (null when there is no such island).
   */
  focusIsland(id: string, reducedMotion: boolean): CameraRestore | null {
    const view = this.views.get(id);
    if (!view) return null;
    const restore = this.camera.captureRestore();
    this.camera.focusIsland(view.focusPoints(), reducedMotion);
    return restore;
  }

  /** Forwards the HUD's on-screen footprint to the camera framing. */
  setHudLayout(layout: HudLayout): void {
    this.camera.setHudLayout(layout);
  }

  /** Cinematic reveal: wide atmospheric view settling into the play perspective. */
  playIntro(duration: number): void {
    const home = this.camera.getHomePose();
    // Stays within the cloud-safe envelope (see shared/atmosphere-layout).
    this.camera.jumpTo({
      target: new THREE.Vector3(0, -3.5, 0),
      yaw: home.yaw + 1.05,
      pitch: 0.18,
      distance: Math.min(home.distance * 1.7, this.camera.getMaxDistance()),
    });
    this.camera.goHome(duration);
    let index = 0;
    for (const view of this.views.values()) {
      const out = view.root.position.clone().setY(0).normalize().multiplyScalar(2.4);
      view.startIntro(new THREE.Vector3(out.x, -2.8 - index * 0.35, out.z), duration * 0.85 + index * 0.08);
      index += 1;
    }
  }

  /** Jumps every intro animation to its end state. */
  finishIntro(reducedMotion: boolean): void {
    this.camera.goHome(reducedMotion ? 0 : 0.35);
    for (const view of this.views.values()) view.startIntro(new THREE.Vector3(), 0.001);
  }

  /** Projects an island's label anchor to container pixels. */
  projectIsland(id: string, target: { x: number; y: number; visible: boolean }): void {
    const view = this.views.get(id);
    if (!view) {
      target.visible = false;
      return;
    }
    const point = new THREE.Vector3(0, 1.9, 0);
    view.float.localToWorld(point);
    point.project(this.camera.camera);
    const rect = this.container.getBoundingClientRect();
    target.x = (point.x * 0.5 + 0.5) * rect.width;
    target.y = (-point.y * 0.5 + 0.5) * rect.height;
    target.visible = point.z < 1 && point.z > -1;
  }

  /** Projects the board's framing points with the live camera (verification only). */
  framingReport(): FramingReport {
    const rect = this.container.getBoundingClientRect();
    const point = new THREE.Vector3();
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let offscreen = 0;
    const points = boardFramingPoints();
    const projected: { x: number; y: number }[] = [];
    for (const p of points) {
      point.set(p.x, p.y, p.z).project(this.camera.camera);
      const x = (point.x * 0.5 + 0.5) * rect.width;
      const y = (-point.y * 0.5 + 0.5) * rect.height;
      projected.push({ x, y });
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
      if (x < 0 || x > rect.width || y < 0 || y > rect.height) offscreen += 1;
    }
    const cells: { row: number; col: number; x: number; y: number }[] = [];
    for (let row = 0; row < this.store.world.gridSize; row += 1) {
      for (let col = 0; col < this.store.world.gridSize; col += 1) {
        const { x, z } = cellToWorld({ row, col });
        point.set(x, 0, z).project(this.camera.camera);
        cells.push({ row, col, x: (point.x * 0.5 + 0.5) * rect.width, y: (-point.y * 0.5 + 0.5) * rect.height });
      }
    }
    return { width: rect.width, height: rect.height, minX, maxX, minY, maxY, offscreen, total: points.length, cells, points: projected };
  }

  /** Development preview: draw bridges between every pair of facing ports on adjacent islands. */
  previewBridges(enabled: boolean): number {
    this.connections.clear();
    if (!enabled) return 0;
    let count = 0;
    const islands = this.store.islands;
    for (const a of islands) {
      for (const portA of a.ports) {
        const dirA = worldDirectionOf(portA, a.rotation);
        const offset = DIRECTION_OFFSETS[dirA];
        const b = islands.find((i) => i.cell.row === a.cell.row + offset.dRow && i.cell.col === a.cell.col + offset.dCol);
        if (!b || a.id > b.id) continue;
        const portB = b.ports.find((p) => worldDirectionOf(p, b.rotation) === oppositeDirection(dirA));
        const viewA = this.views.get(a.id);
        const viewB = this.views.get(b.id);
        if (!portB || !viewA || !viewB) continue;
        this.connections.createBridge(
          `${portA.id}|${portB.id}`,
          resolvePortAnchor(portA, viewA.float),
          resolvePortAnchor(portB, viewB.float),
          portA.resource,
        );
        count += 1;
      }
    }
    return count;
  }

  stats(): RenderStats {
    const info = this.renderer.info;
    return {
      drawCalls: info.render.calls,
      triangles: info.render.triangles,
      fps: this.performance.fps,
      pixelRatio: this.performance.resolutionScale,
      tier: this.performance.current.tier,
      programs: info.programs?.length ?? 0,
    };
  }

  private applyQuality(profile: QualityProfile): void {
    this.lighting.configureShadows(profile.shadows, profile.shadowMapSize);
    this.renderer.shadowMap.enabled = profile.shadows;
    for (const view of this.views.values()) view.setQuality(profile.tier);
    this.environment.setQuality(profile.tier);
    this.civilization.setQuality(profile.tier);
    this.weather.setQuality(profile.tier);
    this.effects.setQuality(profile.tier);
    this.bridges.setQuality(profile.tier);
    this.resize();
  }

  private resize(): void {
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.performance.applyResolution(width, height);
    this.camera.resize(width, height);
  }

  private render(frame: FrameInfo): void {
    for (const listener of this.frameListeners) listener(frame);
    this.renderer.render(this.scene, this.camera.camera);
  }

  dispose(): void {
    this.animation.stop();
    this.frameListeners.clear();
    this.disposal.dispose();
  }
}
