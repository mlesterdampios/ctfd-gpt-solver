import { gptSolveFollowup } from '../routines/gpt-solve-followup.mjs';

export const commands = ['/gpt_solve_followup'];

export async function execute(ctx) {
  return gptSolveFollowup(ctx);
}
