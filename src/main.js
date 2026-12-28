// What GitHub runs for the step: action.yml names this file. It runs the step however it was started.
import { runAction } from './action.js';

process.exitCode = await runAction();
