import type { PuzzleAction } from './puzzle-engine.ts';
import { TUTORIAL_ACTIONS } from './puzzles.ts';
import type { GridCell } from './world-types.ts';

/**
 * The onboarding tutorial as data. It runs on a separate practice board, so it
 * never touches the real puzzle's moves, and every action it asks for is the
 * verified Voltspire / Haven sequence from `puzzles.ts`.
 */

export type TutorialAdvance =
  /** Completes when the named island is selected. */
  | 'select'
  /** Completes when the expected action is accepted. */
  | 'action'
  /** Completes when the player presses Next. */
  | 'next'
  /** Completes when the player opens the island's information page (the floating info icon). */
  | 'info'
  /** Completes when the player returns from the information page with the back arrow. */
  | 'back';

/** What to spotlight on screen (the HUD maps each name to real controls). */
export type TutorialFocus =
  | 'moves'
  | 'restored'
  | 'camera'
  | 'compass'
  | 'pad'
  | 'pad-west'
  | 'turns'
  | 'turn-ccw'
  | 'turn-cw'
  | 'undo'
  | 'undo-reset'
  | 'reset'
  | 'tools'
  | 'topbar'
  | 'modes'
  /** Phones: the radial controls around the selected island (see shared/ui/radial-layout.ts). */
  | 'radial'
  | 'radial-moves'
  | 'radial-turns'
  | 'radial-left'
  | 'radial-ccw'
  | 'radial-info'
  | 'radial-focus'
  | 'radial-visit';

/** Direction cues drawn as big animated arrows on the tutorial card. */
export type TutorialArrow = 'left' | 'right' | 'up' | 'down' | 'clockwise' | 'anticlockwise';

export type TutorialStep = {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  /** Wording for mouse-and-keyboard screens ("Click" instead of "Tap"). */
  readonly desktopBody?: string;
  readonly advance: TutorialAdvance;
  /** Island to highlight, and to select for `select` steps. */
  readonly island?: string;
  /** Destination cell to highlight. */
  readonly cell?: GridCell;
  readonly expected?: PuzzleAction;
  readonly nextLabel?: string;
  /** Interface control to spotlight with a pulsing ring. */
  readonly focus?: TutorialFocus;
  /** Arrows shown on the card: which way to move or turn. */
  readonly arrows?: readonly TutorialArrow[];
  /** Step to return to if the island this step needs is no longer selected. */
  readonly reselect?: string;
};

const [MOVE_STEP, ROTATE_STEP] = TUTORIAL_ACTIONS;

export const TUTORIAL_STEPS: readonly TutorialStep[] = [
  {
    id: 'welcome',
    title: 'Welcome to WorldShift',
    body: 'Every island needs resources from its neighbours. Slide and turn islands so their ports face each other and the whole world comes back to life. This short tour shows every control.',
    advance: 'next',
    nextLabel: "Let's go",
  },
  {
    id: 'moves',
    title: 'Your move counter',
    body: 'Top right: the number of moves you have left. Every slide and every turn costs one move. Running out before the world is restored ends the puzzle. Practice moves here are free.',
    advance: 'next',
    focus: 'moves',
  },
  {
    id: 'restored',
    title: 'World restoration',
    body: 'This ring fills as islands become operational. At 100% the world is restored and you win.',
    advance: 'next',
    focus: 'restored',
  },
  {
    id: 'camera',
    title: 'Look around',
    body: 'Drag the world to orbit the camera and pinch or scroll to zoom. The highlighted reset-camera button brings the whole world back into view.',
    desktopBody:
      'Drag with the mouse to orbit and scroll to zoom. The highlighted reset-camera button (R) brings the whole world back into view.',
    advance: 'next',
    focus: 'camera',
  },
  {
    id: 'compass',
    title: 'Island selector',
    body: 'These buttons list every island. Tap one to select it and fly the camera there; it is the easy way to pick an island that is hidden behind another.',
    desktopBody:
      'These buttons list every island. Click one to select it and fly the camera there; it is the easy way to pick an island that is hidden behind another.',
    advance: 'next',
    focus: 'compass',
  },
  {
    id: 'select',
    title: 'Select an island',
    body: 'Tap Voltspire, the glowing island with the wind turbines.',
    desktopBody: 'Click Voltspire, the glowing island with the wind turbines.',
    advance: 'select',
    island: 'island-power',
  },
  {
    id: 'info',
    title: 'Discover your island',
    body: "Tap the information icon beside the island's name to discover its purpose, resource requirements, production and connections.",
    desktopBody: "Click the information icon beside the island's name to discover its purpose, resource requirements, production and connections.",
    advance: 'info',
    island: 'island-power',
    reselect: 'select',
  },
  {
    id: 'info-back',
    title: 'Island information',
    body: 'Here you can learn about the island, what it needs to become operational and what resources it provides to your civilization. Select the back arrow to return to the island controls.',
    advance: 'back',
    island: 'island-power',
    reselect: 'select',
  },
  {
    id: 'destinations',
    title: 'Move pad: slide an island',
    body: 'The four arrows in the Move pad slide the island one cell up, down, left or right, into an empty cell only. Greyed-out arrows are blocked. Glowing cells on the board show where it can go.',
    advance: 'next',
    island: 'island-power',
    focus: 'pad',
    arrows: ['up', 'down', 'left', 'right'],
    reselect: 'select',
  },
  {
    id: 'turns',
    title: 'Turn buttons: rotate an island',
    body: 'Turning spins the island a quarter turn so its ports face a new side. Left turns anticlockwise, Right turns clockwise. A turn also costs one move.',
    desktopBody:
      'Turning spins the island a quarter turn so its ports face a new side. Left (Q) turns anticlockwise, Right (E) turns clockwise. A turn also costs one move.',
    advance: 'next',
    island: 'island-power',
    focus: 'turns',
    arrows: ['anticlockwise', 'clockwise'],
    reselect: 'select',
  },
  {
    id: 'move',
    title: 'Move Voltspire left',
    body: 'Press the highlighted left arrow in the Move pad, or tap the amber cell on the board. This costs one move.',
    desktopBody: 'Click the highlighted left arrow in the Move pad, or click the amber cell on the board. This costs one move.',
    advance: 'action',
    island: 'island-power',
    cell: MOVE_STEP.to,
    expected: MOVE_STEP,
    focus: 'pad-west',
    arrows: ['left'],
    reselect: 'select',
  },
  {
    id: 'select-haven',
    title: 'Select another island',
    body: 'Now tap Haven, the island with the houses. Select an island any time you want to move or turn it.',
    desktopBody: 'Now click Haven, the island with the houses. Select an island any time you want to move or turn it.',
    advance: 'select',
    island: ROTATE_STEP.islandId,
  },
  {
    id: 'rotate',
    title: 'Turn Haven anticlockwise',
    body: "Press the highlighted Left turn button. Haven's water port will swing round to face Aquafall.",
    desktopBody: "Click the highlighted Left turn button (or press Q). Haven's water port will swing round to face Aquafall.",
    advance: 'action',
    island: ROTATE_STEP.islandId,
    expected: ROTATE_STEP,
    focus: 'turn-ccw',
    arrows: ['anticlockwise'],
    reselect: 'select-haven',
  },
  {
    id: 'connections',
    title: 'Facing ports connect',
    body: 'Matching ports that face each other form a bridge. Resources flow along it once the sending island is working. Red rings mean the ports do not fit.',
    advance: 'next',
  },
  {
    id: 'undo',
    title: 'Undo: changed your mind?',
    body: 'Press the highlighted Undo button. It takes back your last action and refunds its move.',
    desktopBody: 'Click the highlighted Undo button (or press U). It takes back your last action and refunds its move.',
    advance: 'action',
    expected: { type: 'UNDO' },
    focus: 'undo',
  },
  {
    id: 'reset',
    title: 'Reset puzzle',
    body: 'This button restarts the puzzle from the beginning. Press it twice to confirm.',
    advance: 'next',
    focus: 'reset',
  },
  {
    id: 'tools',
    title: 'Legend and help',
    body: 'The legend explains every resource colour and port symbol. The question-mark button reopens the full how-to-play guide any time.',
    advance: 'next',
    focus: 'tools',
  },
  {
    id: 'topbar',
    title: 'Leaderboard, community, profile, settings',
    body: 'Along the top: compare scores on the leaderboard, see community results, check your profile and streaks, and change sound or settings.',
    advance: 'next',
    focus: 'topbar',
  },
  {
    id: 'modes',
    title: 'Daily, Archive and Practice',
    body: 'This menu switches between the daily puzzle, past puzzles in the archive, and free practice. You can replay this tutorial from the Help menu.',
    advance: 'next',
    focus: 'modes',
  },
  {
    id: 'done',
    title: 'Ready to restore the world',
    body: 'Practice moves do not count. You have ten moves on the real puzzle.',
    advance: 'next',
    nextLabel: 'Start puzzle',
  },
];

function base(id: string): TutorialStep {
  const found = TUTORIAL_STEPS.find((step) => step.id === id);
  if (!found) throw new Error(`Unknown tutorial step: ${id}`);
  return found;
}

/**
 * The phone tutorial. Phones have no side inspector: tapping an island shows its name and a ring of floating
 * controls instead, so every lesson points at those buttons. The practice board and the verified action sequence are
 * the same as on desktop, so nothing here can spend a real move.
 */
export const RADIAL_TUTORIAL_STEPS: readonly TutorialStep[] = [
  base('welcome'),
  base('moves'),
  base('restored'),
  {
    id: 'camera',
    title: 'Look around',
    body: 'Drag the world to orbit the camera and pinch to zoom. The highlighted reset-camera button brings the whole world back into view.',
    advance: 'next',
    focus: 'camera',
  },
  {
    id: 'select',
    title: 'Select an island',
    body: 'Tap Voltspire, the glowing island with the wind turbines.',
    advance: 'select',
    island: 'island-power',
  },
  {
    id: 'radial-intro',
    title: 'Name and controls',
    body: "Voltspire's name floats above it and ten gold buttons ring it: arrows slide the island, curved arrows turn it, and the rest focus the camera, explore, tour and inform.",
    advance: 'next',
    island: 'island-power',
    focus: 'radial',
    reselect: 'select',
  },
  {
    id: 'radial-moves',
    title: 'Arrows slide the island',
    body: 'The up, down, left and right arrows slide the island one cell into an empty cell. Faded arrows are blocked. Each slide costs one move.',
    advance: 'next',
    island: 'island-power',
    focus: 'radial-moves',
    arrows: ['up', 'down', 'left', 'right'],
    reselect: 'select',
  },
  {
    id: 'radial-turns',
    title: 'Curved arrows turn the island',
    body: 'The upper-left curved arrow turns the island anticlockwise. The upper-right one turns it clockwise. A turn costs one move.',
    advance: 'next',
    island: 'island-power',
    focus: 'radial-turns',
    arrows: ['anticlockwise', 'clockwise'],
    reselect: 'select',
  },
  {
    id: 'info',
    title: 'Island information',
    body: 'Tap the information button (the i) on the ring to see what this island does, which resources it needs, what it produces and how it connects.',
    advance: 'info',
    island: 'island-power',
    focus: 'radial-info',
    reselect: 'select',
  },
  {
    id: 'info-back',
    title: 'Essential resources',
    body: 'Essential requirements must all arrive before an island works; bonus resources make it flourish. Select the back arrow to return to the island controls.',
    advance: 'back',
    island: 'island-power',
    reselect: 'select',
  },
  {
    id: 'move',
    title: 'Move Voltspire left',
    body: 'Tap the highlighted left arrow, or the amber cell on the board. This costs one move.',
    advance: 'action',
    island: 'island-power',
    cell: MOVE_STEP.to,
    expected: MOVE_STEP,
    focus: 'radial-left',
    arrows: ['left'],
    reselect: 'select',
  },
  base('select-haven'),
  {
    id: 'rotate',
    title: 'Turn Haven anticlockwise',
    body: "Tap the highlighted anticlockwise arrow. Haven's water port will swing round to face Aquafall.",
    advance: 'action',
    island: ROTATE_STEP.islandId,
    expected: ROTATE_STEP,
    focus: 'radial-ccw',
    arrows: ['anticlockwise'],
    reselect: 'select-haven',
  },
  base('connections'),
  {
    id: 'radial-focus',
    title: 'Focus the camera',
    body: 'The focus button centres the camera on the selected island. Tap the reset-camera button any time to see the whole world again.',
    advance: 'next',
    island: ROTATE_STEP.islandId,
    focus: 'radial-focus',
    reselect: 'select-haven',
  },
  {
    id: 'radial-visit',
    title: 'Explore and tour',
    body: 'Explore lets you walk the island on foot. Guided tour flies you round its sights. Neither one costs a move.',
    advance: 'next',
    island: ROTATE_STEP.islandId,
    focus: 'radial-visit',
    reselect: 'select-haven',
  },
  base('undo'),
  base('reset'),
  base('tools'),
  {
    id: 'done',
    title: 'Restore the world',
    body: 'Link every island with matching ports until the restored ring reaches 100%. Practice moves do not count. You have ten moves on the real puzzle.',
    advance: 'next',
    nextLabel: 'Start puzzle',
  },
];

/** Eight concise lessons on a fresh prototype board, isolated from every scored mode. */
export const QUICK_START_STEPS: readonly TutorialStep[] = [
  { id: 'quick-objective', title: 'Objective', body: 'Restore all six islands in 10 moves.', advance: 'next', focus: 'moves' },
  { id: 'quick-select', title: 'Select', body: 'Tap an island to reveal its controls.', desktopBody: 'Click an island to reveal its controls.', advance: 'select', island: 'island-power' },
  { id: 'quick-move', title: 'Move', body: 'Move into a neighbouring empty space.', desktopBody: 'Move into a neighbouring empty space.', advance: 'action', island: 'island-power', cell: MOVE_STEP.to, expected: MOVE_STEP, focus: 'pad-west', arrows: ['left'] },
  { id: 'quick-rotate', title: 'Rotate', body: 'Rotate 90° to align resource ports.', desktopBody: 'Rotate 90° to align resource ports.', advance: 'action', island: ROTATE_STEP.islandId, expected: { type: 'ROTATE_ISLAND', islandId: 'island-residential', direction: 'clockwise' }, focus: 'turn-cw', arrows: ['clockwise'] },
  { id: 'quick-match', title: 'Resource matching', body: 'Connect matching resource icons to deliver supplies.', advance: 'next', island: 'island-residential', focus: 'restored' },
  { id: 'quick-requirements', title: 'Island requirements', body: 'Open Info to see which resources an island needs.', desktopBody: 'Open Info to see which resources an island needs.', advance: 'info', island: 'island-residential', focus: 'radial-info' },
  { id: 'quick-moves', title: 'Move management', body: 'Each move or rotation costs one move. Undo refunds it.', advance: 'next', focus: 'undo-reset' },
  { id: 'quick-connect', title: 'Restoration', body: 'Supply every island to restore civilization.', advance: 'next', focus: 'restored', nextLabel: "Start Today's Puzzle" },
];

/** Fixed line for the isolated tutorial restoration demonstration; it never uses or references a daily seed. */
export const QUICK_START_DEMO_ACTIONS: readonly PuzzleAction[] = [
  { type: 'ROTATE_ISLAND', islandId: 'island-residential', direction: 'anticlockwise' },
  { type: 'ROTATE_ISLAND', islandId: 'island-power', direction: 'anticlockwise' },
  { type: 'ROTATE_ISLAND', islandId: 'island-water', direction: 'anticlockwise' },
  { type: 'ROTATE_ISLAND', islandId: 'island-farm', direction: 'clockwise' },
  { type: 'MOVE_ISLAND', islandId: 'island-forest', to: { row: 1, col: 0 } },
  { type: 'MOVE_ISLAND', islandId: 'island-factory', to: { row: 1, col: 1 } },
  { type: 'MOVE_ISLAND', islandId: 'island-water', to: { row: 1, col: 2 } },
];

/** The steps for this device: phones with radial controls get their own script. */
export function tutorialStepsFor(radial: boolean): readonly TutorialStep[] {
  return radial ? RADIAL_TUTORIAL_STEPS : TUTORIAL_STEPS;
}

export function actionMatches(expected: PuzzleAction, action: PuzzleAction): boolean {
  if (expected.type !== action.type) return false;
  if (expected.type === 'MOVE_ISLAND' && action.type === 'MOVE_ISLAND') {
    return expected.islandId === action.islandId && expected.to.row === action.to.row && expected.to.col === action.to.col;
  }
  if (expected.type === 'ROTATE_ISLAND' && action.type === 'ROTATE_ISLAND') {
    return expected.islandId === action.islandId && expected.direction === action.direction;
  }
  return true;
}

/** During a tutorial, only the action the current step asks for is allowed. */
export function isActionAllowed(step: TutorialStep | undefined, action: PuzzleAction): boolean {
  if (!step) return true;
  return step.advance === 'action' && step.expected !== undefined && actionMatches(step.expected, action);
}
