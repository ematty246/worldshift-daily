import { clamp } from '../cinematic/camera-path.ts';

/**
 * The watchtower's elevator ride as a small state machine (no rendering, no input): the doors close, the car rises
 * smoothly, the doors open. The camera director feeds it the frame time and reads back the car's height and the door
 * opening, and the island model draws exactly that. While a ride runs the rider is held in the car (see `Walker.ride`).
 */

export type ElevatorLevel = 'ground' | 'top';
export type ElevatorPhase = 'idle' | 'closing' | 'moving' | 'opening';

/** Seconds each part of a ride takes. */
export const ELEVATOR_TIMES = { close: 0.9, travel: 3.6, open: 0.9 } as const;

/** What the rider hears: the doors, the car setting off, and its arrival. */
export type ElevatorSound = 'doors' | 'start' | 'arrive';

const smoothstep = (t: number): number => {
  const c = clamp(t, 0, 1);
  return c * c * c * (c * (c * 6 - 15) + 10);
};

export class Elevator {
  private levelNow: ElevatorLevel = 'ground';
  private target: ElevatorLevel = 'ground';
  private phaseNow: ElevatorPhase = 'idle';
  private clock = 0;
  private readonly pendingSounds: ElevatorSound[] = [];

  /** `groundY`/`topY`: the height of the car's floor at the lobby and in the observation room. */
  readonly groundY: number;
  readonly topY: number;

  constructor(groundY: number, topY: number) {
    this.groundY = groundY;
    this.topY = topY;
  }

  get phase(): ElevatorPhase {
    return this.phaseNow;
  }

  /** The level the car rests at, or is leaving. */
  get level(): ElevatorLevel {
    return this.levelNow;
  }

  /** The level a ride in progress is going to (the resting level when idle). */
  get destination(): ElevatorLevel {
    return this.target;
  }

  /** True from the moment a ride is accepted until the doors have finished opening: the rider is held in the car. */
  get riding(): boolean {
    return this.phaseNow !== 'idle';
  }

  /** Height of the car's floor. */
  get cabinY(): number {
    if (this.phaseNow === 'moving') {
      const t = smoothstep(this.clock / ELEVATOR_TIMES.travel);
      const from = this.levelNow === 'ground' ? this.groundY : this.topY;
      const to = this.target === 'ground' ? this.groundY : this.topY;
      return from + (to - from) * t;
    }
    // Before and after the ride the car stands at one level (after the move the level is the destination).
    return this.levelNow === 'ground' ? this.groundY : this.topY;
  }

  /** How far the car's doors are open: 1 wide, 0 shut. */
  get doorOpen(): number {
    if (this.phaseNow === 'closing') return 1 - smoothstep(this.clock / ELEVATOR_TIMES.close);
    if (this.phaseNow === 'moving') return 0;
    if (this.phaseNow === 'opening') return smoothstep(this.clock / ELEVATOR_TIMES.open);
    return 1;
  }

  /** The level a new ride would go to (the other one). */
  get otherLevel(): ElevatorLevel {
    return this.levelNow === 'ground' ? 'top' : 'ground';
  }

  /** Starts a ride to the other level. Refused (false) while a ride is already running: a second press does nothing. */
  request(): boolean {
    if (this.phaseNow !== 'idle') return false;
    this.target = this.otherLevel;
    this.phaseNow = 'closing';
    this.clock = 0;
    this.pendingSounds.push('doors');
    return true;
  }

  /** Advances the ride by `dt` seconds. */
  update(dt: number): void {
    let left = Math.max(0, Number.isFinite(dt) ? dt : 0);
    // A long frame may carry the ride across more than one phase.
    while (this.phaseNow !== 'idle') {
      const length = this.phaseNow === 'closing' ? ELEVATOR_TIMES.close : this.phaseNow === 'moving' ? ELEVATOR_TIMES.travel : ELEVATOR_TIMES.open;
      const room = length - this.clock;
      if (left < room) {
        this.clock += left;
        break;
      }
      left -= room;
      this.clock = 0;
      if (this.phaseNow === 'closing') {
        this.phaseNow = 'moving';
        this.pendingSounds.push('start');
      } else if (this.phaseNow === 'moving') {
        this.levelNow = this.target;
        this.phaseNow = 'opening';
        this.pendingSounds.push('arrive', 'doors');
      } else {
        this.phaseNow = 'idle';
      }
    }
  }

  /** The sounds that began since this was last called (the press, the car setting off, the arrival). */
  takeSounds(): readonly ElevatorSound[] {
    const out = [...this.pendingSounds];
    this.pendingSounds.length = 0;
    return out;
  }

  /** Abandons any ride and puts the car back at the lobby with its doors open (leaving exploration, returning to the entrance). */
  reset(): void {
    this.levelNow = 'ground';
    this.target = 'ground';
    this.phaseNow = 'idle';
    this.clock = 0;
    this.pendingSounds.length = 0;
  }
}
