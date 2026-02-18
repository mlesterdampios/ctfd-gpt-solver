import { syncCtfdChallenges } from '../routines/ctfd-sync.mjs';

export const commands = ['/pull_challenges'];

export async function execute(ctx) {
  return syncCtfdChallenges(ctx);
}
