import { gptHelp } from '../routines/gpt-help.mjs';

export const commands = ['/gpt_help'];

export async function execute(ctx) {
  return gptHelp(ctx);
}
