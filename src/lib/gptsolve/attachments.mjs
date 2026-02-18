/**
 * Pull attachments from the standardized state file.
 *
 * Returns:
 *   [{ filename, localPath, url, contentLength, lastModified, lastHash, lastSize }]
 */
export function getAttachmentsFromState(state, challengeId) {
  const filesNs = state?.ns?.(['ctfd', 'files']) ?? state?.data?.ctfd?.files;
  const byChallenge = filesNs?.[String(challengeId)] || {};

  const out = [];
  for (const [filename, meta] of Object.entries(byChallenge)) {
    out.push({
      filename,
      localPath: meta?.localPath,
      url: meta?.url,
      contentLength: meta?.contentLength,
      lastModified: meta?.lastModified,
      lastHash: meta?.lastHash,
      lastSize: meta?.lastSize,
    });
  }
  return out;
}
