import { gptSolve } from '../routines/gpt-solve.mjs';

export const commands = ['/gpt_solve'];

export async function execute(ctx) {
  return gptSolve(ctx);
}
