import { createPuzzleSource } from '../../shared/progress/puzzle-source';
import { dailyService } from '../routes/daily';
import { modeService } from '../routes/modes';

/** The canonical puzzles (the same generators and bounded caches that serve the game), shared by progress and statistics. */
export const puzzleSource = createPuzzleSource({ daily: dailyService, modes: modeService });
