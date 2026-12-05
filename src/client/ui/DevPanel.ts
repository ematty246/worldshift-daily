import { PORT_STATUSES, type PortStatus } from '../../shared/resource-types';
import { EMPTY_CELL_STATES, RESTORATION_STATES, type RestorationState } from '../../shared/world-types';
import type { WorldScene } from '../world/WorldScene';
import { h } from './dom';

/**
 * DEVELOPMENT-ONLY preview of restoration and port visual states. It writes to
 * the logical store exactly as the future puzzle engine will, but is clearly
 * labelled and hidden from players by default.
 */
export class DevPanel {
  readonly element: HTMLElement;
  private readonly stats: HTMLElement;
  private readonly target: HTMLSelectElement;
  private demoTimer = 0;
  private statsTimer = 0;
  private bridges = false;

  constructor(private readonly world: WorldScene) {
    this.target = h('select', { attrs: { 'aria-label': 'Preview target' } }, [
      h('option', { text: 'Selected island', attrs: { value: 'selected' } }),
      h('option', { text: 'All islands', attrs: { value: 'all' } }),
    ]);
    const stateButtons = RESTORATION_STATES.map((state) => {
      const button = h('button', { class: 'dev-btn', text: state, attrs: { type: 'button' } });
      button.addEventListener('click', () => this.applyState(state));
      return button;
    });
    const portButtons = PORT_STATUSES.map((status) => {
      const button = h('button', { class: 'dev-btn', text: status, attrs: { type: 'button' } });
      button.addEventListener('click', () => this.applyPorts(status));
      return button;
    });
    const cellButtons = EMPTY_CELL_STATES.filter((state) => state !== 'hovered').map((state) => {
      const button = h('button', { class: 'dev-btn', text: state, attrs: { type: 'button' } });
      button.addEventListener('click', () => {
        for (const cell of this.world.store.world.emptyCells) this.world.grid.setCellState(cell, state);
      });
      return button;
    });
    const demo = h('button', { class: 'dev-btn wide', text: 'Play restoration demo', attrs: { type: 'button' } });
    demo.addEventListener('click', () => this.playDemo());
    const bridges = h('button', { class: 'dev-btn wide', text: 'Toggle bridge preview', attrs: { type: 'button', 'aria-pressed': 'false' } });
    bridges.addEventListener('click', () => {
      this.bridges = !this.bridges;
      bridges.setAttribute('aria-pressed', String(this.bridges));
      const count = this.world.previewBridges(this.bridges);
      bridges.textContent = this.bridges ? `Bridges on (${count})` : 'Toggle bridge preview';
    });
    this.stats = h('p', { class: 'dev-stats', text: 'measuring…' });
    this.element = h('section', { class: 'dev-panel panel', attrs: { 'aria-label': 'Developer preview' } }, [
      h('p', { class: 'dev-warning', text: 'DEV PREVIEW · not gameplay' }),
      this.target,
      h('p', { class: 'dev-label', text: 'Restoration state' }),
      h('div', { class: 'dev-grid' }, stateButtons),
      h('p', { class: 'dev-label', text: 'Port status' }),
      h('div', { class: 'dev-grid' }, portButtons),
      h('p', { class: 'dev-label', text: 'Empty cells (visual only)' }),
      h('div', { class: 'dev-grid' }, cellButtons),
      demo,
      bridges,
      this.stats,
    ]);
    this.statsTimer = window.setInterval(() => this.updateStats(), 1000);
  }

  private targets(): string[] {
    if (this.target.value === 'all') return this.world.store.islands.map((island) => island.id);
    const selected = this.world.selection.getSelected();
    return selected ? [selected.id] : [];
  }

  private applyState(state: RestorationState): void {
    window.clearInterval(this.demoTimer);
    for (const id of this.targets()) this.world.store.setRestoration(id, state);
  }

  private applyPorts(status: PortStatus): void {
    for (const id of this.targets()) {
      const island = this.world.store.getIsland(id);
      for (const port of island?.ports ?? []) this.world.store.setPortStatus(port.id, status);
    }
  }

  /** Walks every island through all four states in a staggered wave. */
  private playDemo(): void {
    window.clearInterval(this.demoTimer);
    const islands = this.world.store.islands.map((island) => island.id);
    for (const id of islands) this.world.store.setRestoration(id, 'dormant', true);
    let step = 0;
    this.demoTimer = window.setInterval(() => {
      step += 1;
      islands.forEach((id, index) => {
        const stage = Math.min(3, Math.max(0, step - Math.floor(index / 2)));
        const state = RESTORATION_STATES[stage];
        if (state) this.world.store.setRestoration(id, state);
      });
      if (step > 6) window.clearInterval(this.demoTimer);
    }, 1800);
  }

  private updateStats(): void {
    const s = this.world.stats();
    const fps = s.fps > 0 ? `${s.fps.toFixed(0)} fps (measured)` : 'fps warming up';
    this.stats.textContent = `${fps} · ${s.drawCalls} calls · ${(s.triangles / 1000).toFixed(0)}k tris · ${s.programs} programs · ${s.tier} @${s.pixelRatio.toFixed(2)}x`;
  }

  dispose(): void {
    window.clearInterval(this.demoTimer);
    window.clearInterval(this.statsTimer);
    this.element.remove();
  }
}
