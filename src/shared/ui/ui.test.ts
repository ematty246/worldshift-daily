import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  classifyInput,
  helpSections,
  isSeparator,
  keysLabel,
  type InputCapabilities,
} from './input-mode.ts';
import { OverlayState } from './overlay-state.ts';

const PHONE: InputCapabilities = {
  anyFinePointer: false,
  anyCoarsePointer: true,
  primaryCoarse: true,
  primaryHover: false,
  maxTouchPoints: 5,
};
const DESKTOP: InputCapabilities = {
  anyFinePointer: true,
  anyCoarsePointer: false,
  primaryCoarse: false,
  primaryHover: true,
  maxTouchPoints: 0,
};
const TOUCH_LAPTOP: InputCapabilities = {
  anyFinePointer: true,
  anyCoarsePointer: true,
  primaryCoarse: false,
  primaryHover: true,
  maxTouchPoints: 10,
};
const TABLET_TRACKPAD: InputCapabilities = {
  anyFinePointer: true,
  anyCoarsePointer: true,
  primaryCoarse: true,
  primaryHover: false,
  maxTouchPoints: 5,
};
const UNKNOWN: InputCapabilities = {
  anyFinePointer: false,
  anyCoarsePointer: false,
  primaryCoarse: false,
  primaryHover: false,
  maxTouchPoints: 0,
};

void describe('input-aware help', () => {
  void it('classifies by capability, never by width', () => {
    assert.equal(classifyInput(PHONE), 'touch');
    assert.equal(classifyInput(DESKTOP), 'desktop');
    assert.equal(classifyInput(TOUCH_LAPTOP), 'hybrid');
    assert.equal(classifyInput(TABLET_TRACKPAD), 'hybrid');
    assert.equal(
      classifyInput(UNKNOWN),
      'desktop',
      'an unanswered query falls back to the view that lists every control'
    );
    // A narrow desktop window is still a desktop: width is not an input.
    assert.equal(classifyInput({ ...DESKTOP }), 'desktop');
  });

  void it('shows keyboard shortcuts on desktop and never on touch-only devices', () => {
    const desktop = helpSections('desktop');
    assert.deepEqual(
      desktop.map((s) => s.id),
      ['keyboard', 'mouse']
    );
    const touch = helpSections('touch');
    assert.deepEqual(
      touch.map((s) => s.id),
      ['touch']
    );
    assert.ok(!touch.some((s) => s.id === 'keyboard'));
  });

  void it('lists exactly the desktop shortcuts, with the island cycle written as "[ / ]"', () => {
    const keyboard = helpSections('desktop').find((s) => s.id === 'keyboard');
    assert.ok(keyboard);
    const rows = keyboard.rows.map((r) => `${keysLabel(r)} — ${r.action}`);
    assert.deepEqual(rows, [
      'Shift + Arrow Keys — Move selected island',
      'Q / E — Rotate left / right',
      'U — Undo',
      '[ / ] — Previous island / Next island',
      'R — Reset camera',
      'L — Resource legend',
      'H — Help',
      'Esc — Close active panel',
    ]);
    const cycle = keyboard.rows.find((r) => r.action.startsWith('Previous'));
    assert.ok(cycle);
    assert.equal(keysLabel(cycle), '[ / ]');
    assert.ok(!keysLabel(cycle).includes('[]'), 'never the run-together "[]"');
    assert.deepEqual(
      cycle.keys.filter(isSeparator),
      ['/'],
      'a visible slash separates the two bracket keys'
    );
  });

  void it('lists the supported touch gestures and keeps the desktop mouse controls', () => {
    const touch = helpSections('touch')[0];
    assert.deepEqual(
      touch?.rows.map((r) => `${keysLabel(r)} — ${r.action}`),
      [
        'Drag — Orbit camera',
        'Pinch — Zoom',
        'Two-finger drag — Pan camera',
        'Tap — Select an island or a highlighted destination cell',
      ]
    );
    const mouse = helpSections('desktop').find((s) => s.id === 'mouse');
    assert.ok(
      mouse && mouse.rows.length === 4,
      'the mouse is still explained on desktop'
    );
  });

  void it('orders a hybrid device by what the player used last, and shows everything', () => {
    assert.deepEqual(
      helpSections('hybrid', 'touch').map((s) => s.id),
      ['touch', 'keyboard', 'mouse']
    );
    assert.deepEqual(
      helpSections('hybrid', 'pen').map((s) => s.id),
      ['touch', 'keyboard', 'mouse']
    );
    assert.deepEqual(
      helpSections('hybrid', 'keyboard').map((s) => s.id),
      ['keyboard', 'mouse', 'touch']
    );
    assert.deepEqual(
      helpSections('hybrid', null).map((s) => s.id),
      ['keyboard', 'mouse', 'touch']
    );
  });
});

void describe('overlay state', () => {
  void it('keeps exactly one surface open and closes the previous one', () => {
    const state = new OverlayState();
    assert.equal(state.open, null);
    assert.deepEqual(state.show('leaderboard'), {
      closed: null,
      opened: 'leaderboard',
    });
    assert.deepEqual(state.show('settings'), {
      closed: 'leaderboard',
      opened: 'settings',
    });
    assert.equal(state.open, 'settings');
    assert.deepEqual(state.show('modes'), {
      closed: 'settings',
      opened: 'modes',
    });
    assert.equal(state.kind, 'drawer');
    assert.deepEqual(
      state.show('modes'),
      { closed: null, opened: null },
      'showing the open one changes nothing'
    );
  });

  void it('toggles from a trigger and closes on a second use', () => {
    const state = new OverlayState();
    assert.deepEqual(state.toggle('help'), { closed: null, opened: 'help' });
    assert.deepEqual(state.toggle('help'), { closed: 'help', opened: null });
    assert.equal(state.open, null);
    state.toggle('profile');
    assert.deepEqual(state.toggle('community'), {
      closed: 'profile',
      opened: 'community',
    });
    assert.deepEqual(state.hide(), { closed: 'community', opened: null });
    assert.deepEqual(state.hide(), { closed: null, opened: null });
  });

  void it('pauses gameplay input for modals and the drawer, not for the small popovers', () => {
    const state = new OverlayState();
    for (const id of [
      'leaderboard',
      'community',
      'profile',
      'settings',
      'modes',
    ] as const) {
      state.show(id);
      assert.equal(state.blocksGameplay, true, id);
    }
    state.show('help');
    assert.equal(state.blocksGameplay, false);
    state.show('legend');
    assert.equal(state.blocksGameplay, false);
    state.hide();
    assert.equal(state.blocksGameplay, false);
  });
});

import {
  inspectorControls,
  inspectorPages,
  inspectorResources,
  inspectorSections,
  connectionTone,
  INSPECTOR_SECTION_IDS,
} from './inspector-layout.ts';
import { DEFAULT_RESOURCE_CONFIGURATION } from '../resource-model.ts';
import type { IslandReport } from '../resource-engine.ts';

function reportFor(
  archetype: 'residential' | 'power',
  patch: Partial<IslandReport> = {}
): IslandReport {
  return {
    islandId: archetype,
    archetype,
    bootstrap: archetype === 'power',
    operational: false,
    state: 'dormant',
    stage: null,
    required: {},
    receivedRequired: {},
    unmet: {},
    bonus: {},
    receivedBonus: {},
    production: {},
    supplied: {},
    points: 0,
    ...patch,
  };
}

void describe('desktop inspector layout', () => {
  void it('keeps move and turn controls while the puzzle is active', () => {
    assert.deepEqual(inspectorControls({ restored: false, canAct: true }), {
      showPuzzleControls: true,
      puzzleControlsEnabled: true,
      showCameraAndVisits: true,
    });
    // Out of moves: the controls stay (so the player sees why), but disabled.
    assert.deepEqual(inspectorControls({ restored: false, canAct: false }), {
      showPuzzleControls: true,
      puzzleControlsEnabled: false,
      showCameraAndVisits: true,
    });
  });

  void it('drops the movement and rotation groups once restored, and keeps camera focus and visits', () => {
    const restored = inspectorControls({ restored: true, canAct: true });
    assert.equal(restored.showPuzzleControls, false);
    assert.equal(restored.puzzleControlsEnabled, false);
    assert.equal(restored.showCameraAndVisits, true);
    const sections = inspectorSections(null, { restored: true, canAct: true });
    assert.ok(!sections.includes('controls'));
    assert.ok(sections.includes('visit'), 'Guided tour and Explore stay');
  });

  void it('brings the controls back when Undo or Reset returns the puzzle to play', () => {
    let state = { restored: true, canAct: true };
    assert.ok(!inspectorSections(null, state).includes('controls'));
    state = { restored: false, canAct: true }; // undo
    assert.ok(inspectorSections(null, state).includes('controls'));
    state = { restored: true, canAct: true };
    assert.ok(!inspectorSections(null, state).includes('controls'));
    state = { restored: false, canAct: true }; // reset
    assert.deepEqual(inspectorControls(state).showPuzzleControls, true);
  });

  void it('orders sections: status, required, bonus, production, connections, controls, visit, about', () => {
    const profile = DEFAULT_RESOURCE_CONFIGURATION.islands.water; // requires electricity, bonus ecology, produces water
    const resources = inspectorResources(profile, reportFor('residential'));
    const sections = inspectorSections(resources, {
      restored: false,
      canAct: true,
    });
    assert.deepEqual(sections, [
      'status',
      'required',
      'bonus',
      'production',
      'connections',
      'controls',
      'visit',
      'about',
    ]);
    const order = (id: (typeof INSPECTOR_SECTION_IDS)[number]): number =>
      INSPECTOR_SECTION_IDS.indexOf(id);
    assert.ok(
      sections.every(
        (id, i) => i === 0 || order(id) > order(sections[i - 1] ?? 'status')
      ),
      'sections stay in the documented order'
    );
  });

  void it('splits the inspector into an actions page and an information page without losing a section', () => {
    const profile = DEFAULT_RESOURCE_CONFIGURATION.islands.water;
    const resources = inspectorResources(profile, reportFor('residential'));
    const playing = inspectorSections(resources, { restored: false, canAct: true });
    const pages = inspectorPages(playing);
    assert.deepEqual(pages.actions, ['controls', 'visit'], 'page 1: move and turn, then visit');
    assert.deepEqual(pages.info, ['about', 'status', 'required', 'bonus', 'production', 'connections'], 'page 2: About first, then the rest in order');
    assert.deepEqual([...pages.actions, ...pages.info].sort(), [...playing].sort(), 'every section appears exactly once');
    // Restored: the move and turn controls stay hidden on page 1, but Visit remains.
    const restored = inspectorPages(inspectorSections(resources, { restored: true, canAct: true }));
    assert.deepEqual(restored.actions, ['visit']);
    assert.ok(restored.info[0] === 'about' && !restored.info.includes('controls'));
    // Out of moves: the controls stay on page 1 (the view disables them).
    assert.ok(inspectorPages(inspectorSections(null, { restored: false, canAct: false })).actions.includes('controls'));
  });

  void it('slides inside the one inspector card, starts on page 1 for every selection, and respects reduced motion', () => {
    const css = readFileSync(fileURLToPath(new URL('../../client/game.css', import.meta.url)), 'utf8');
    const view = readFileSync(fileURLToPath(new URL('../../client/ui/IslandInspector.ts', import.meta.url)), 'utf8');
    assert.ok(/transform 220ms/.test(css), 'a 200–250 ms slide');
    const start = css.lastIndexOf('Two-page island inspector');
    const tail = css.slice(start, css.indexOf('Tutorial: a subtle gold', start));
    const reduced = tail.slice(tail.lastIndexOf('prefers-reduced-motion: reduce'));
    assert.ok(reduced.includes('.insp-page') && reduced.includes('transition: none'), 'reduced motion removes the slide');
    assert.ok(view.includes('this.island?.id !== island.id') && view.includes("this.page = 'actions';") && view.includes('if (island) this.setSheet(true, false)'), 'a different island or a reopened inspector starts on page 1');
    assert.ok(view.includes('openInfo') && view.includes("setPage('actions')") && !view.includes('insp-more'), 'the floating button opens the page; no More information button inside');
    assert.equal((view.match(/class: 'inspector-body'/g) ?? []).length, 1, 'one card, no second inspector or sheet');
  });

  void it('leaves out resource sections an island does not have', () => {
    const power = inspectorResources(
      DEFAULT_RESOURCE_CONFIGURATION.islands.power,
      reportFor('power', { operational: true })
    );
    assert.equal(
      power.required.length,
      0,
      'a bootstrap island requires nothing'
    );
    const sections = inspectorSections(power, {
      restored: false,
      canAct: true,
    });
    assert.ok(!sections.includes('required'));
    assert.ok(sections.includes('bonus') && sections.includes('production'));
    const haven = inspectorResources(
      DEFAULT_RESOURCE_CONFIGURATION.islands.residential,
      reportFor('residential')
    );
    assert.ok(
      !inspectorSections(haven, { restored: false, canAct: true }).includes(
        'production'
      ),
      'Haven produces nothing'
    );
  });

  void it('reports quantities and whether each need is met', () => {
    const profile = DEFAULT_RESOURCE_CONFIGURATION.islands.residential; // electricity 1, food 1, materials 1; bonus water 1
    const res = inspectorResources(
      profile,
      reportFor('residential', {
        receivedRequired: { electricity: 1 },
        receivedBonus: {},
      })
    );
    const byName = Object.fromEntries(res.required.map((l) => [l.resource, l]));
    assert.equal(byName['electricity']?.met, true);
    assert.equal(byName['food']?.met, false);
    assert.equal(byName['food']?.amount, 1);
    assert.equal(res.bonus[0]?.resource, 'water');
    assert.equal(res.bonus[0]?.met, false);
    const producing = inspectorResources(
      DEFAULT_RESOURCE_CONFIGURATION.islands.water,
      reportFor('residential', { operational: true, supplied: { water: 1 } })
    );
    assert.equal(producing.production[0]?.amount, 2);
    assert.equal(producing.production[0]?.current, 1);
    assert.equal(producing.production[0]?.met, true);
  });

  void it('maps port statuses to consistent tones', () => {
    assert.equal(connectionTone('connected'), 'flowing');
    assert.equal(connectionTone('available'), 'linked');
    assert.equal(connectionTone('inactive'), 'open');
    assert.equal(connectionTone('incompatible'), 'blocked');
  });
});
