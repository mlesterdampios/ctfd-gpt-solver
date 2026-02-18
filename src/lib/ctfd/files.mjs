import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import { withRetry, sleep } from '../utils/retry.mjs';
import { headMeta, makeAbsoluteUrl, buildCtfdHeaders } from './api.mjs';
import { ensureThreadWritable } from '../discord/threads.mjs';

const fsp = fs.promises;

function safePathSegment(name) {
  const cleaned = String(name || 'uncategorized')
    .normalize('NFKC')
    .replace(/[\/\\]+/g, '-') // no path separators
    .replace(/[^\w\- .]/g, '') // keep word chars, dash, space, dot
    .trim()
    .replace(/\s+/g, '_')
    .slice(0, 80);
  return cleaned || 'uncategorized';
}

async function ensureDir(dir) {
  await fsp.mkdir(dir, { recursive: true });
}

function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (n < 1024) return `${n} B`;
  const kb = n / 1024;
  if (kb < 1024) return `${kb.toFixed(2)} KB`;
  const mb = kb / 1024;
  if (mb < 1024) return `${mb.toFixed(2)} MB`;
  const gb = mb / 1024;
  return `${gb.toFixed(2)} GB`;
}

function extractFileLocation(f) {
  if (!f) return null;
  if (typeof f === 'string') return f;
  if (typeof f === 'object') {
    return f.location || f.url || f.download_url || f.uri || f.path || null;
  }
  return null;
}

function extractFileName(f, urlStr) {
  if (f && typeof f === 'object') {
    if (f.name) return String(f.name);
    if (f.filename) return String(f.filename);
  }
  try {
    const u = new URL(urlStr);
    const base = path.basename(u.pathname);
    return decodeURIComponent(base || 'file.bin');
  } catch (_) {
    return 'file.bin';
  }
}

async function downloadToTempAndHash(url, tmpPath, headers) {
  const res = await fetch(url, { headers: { ...headers, accept: '*/*' } });
  if (!res.ok) {
    throw new Error(`File download failed (${res.status}) for ${url}`);
  }

  const hash = crypto.createHash('sha256');
  let size = 0;

  // Stream to disk while hashing (works for both web streams and Node streams).
  const hashingTap = new Transform({
    transform(chunk, _enc, cb) {
      try {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        hash.update(buf);
        size += buf.length;
        cb(null, buf);
      } catch (e) {
        cb(e);
      }
    },
  });

  const body = res.body;
  if (!body) throw new Error(`No response body while downloading ${url}`);

  // Node 18 global fetch uses WHATWG ReadableStream
  const readable = typeof body.pipe === 'function' ? body : Readable.fromWeb(body);

  await pipeline(readable, hashingTap, fs.createWriteStream(tmpPath));

  return { sha256: hash.digest('hex'), size };
}

export async function syncChallengeFiles({
  thread,
  challengeDetails,
  categoryName,
  config,
  state,
}) {
  const files = Array.isArray(challengeDetails?.files) ? challengeDetails.files : [];
  if (files.length === 0) return { changed: false, uploaded: 0, downloaded: 0 };

  const headers = buildCtfdHeaders(config);
  const baseUrl = config?.ctfd?.baseUrl;

  const catSeg = safePathSegment(categoryName || challengeDetails.category || 'Uncategorized');
  const chalId = String(challengeDetails.id);
  const challengeDir = path.join(config.paths.challengeFilesDir, catSeg, chalId);
  await ensureDir(challengeDir);

  const filesNs = state.ns(['ctfd', 'files']);
  if (!filesNs[chalId] || typeof filesNs[chalId] !== 'object') filesNs[chalId] = {};

  let changed = false;
  let uploadedCount = 0;
  let downloadedCount = 0;

  for (const f of files) {
    const loc = extractFileLocation(f);
    if (!loc) continue;

    const url = makeAbsoluteUrl(baseUrl, loc);
    if (!url) continue;

    const filename = extractFileName(f, url);
    const destPath = path.join(challengeDir, filename);

    const prev = filesNs[chalId][filename] || {};
    const prevUploaded = Array.isArray(prev.uploadedHashes) ? prev.uploadedHashes : [];
    const prevHash = prev.lastHash || null;

    // Optional HEAD optimization
    const hm = await headMeta(url, headers);
    const canSkipDownload =
      hm &&
      prev.etag &&
      hm.etag &&
      prev.etag === hm.etag &&
      prev.lastModified &&
      hm.lastModified &&
      prev.lastModified === hm.lastModified &&
      prev.contentLength &&
      hm.contentLength &&
      prev.contentLength === hm.contentLength &&
      prevHash &&
      fs.existsSync(destPath);

    let sha256 = prevHash;
    let size = prev.lastSize || null;

    if (!canSkipDownload) {
      const tmpPath = `${destPath}.tmp_${Date.now()}`;

      const { sha256: newHash, size: newSize } = await downloadToTempAndHash(url, tmpPath, headers);
      sha256 = newHash;
      size = newSize;

      // If file unchanged, discard tmp (keep current dest)
      if (prevHash && prevHash === sha256 && fs.existsSync(destPath)) {
        try {
          await fsp.unlink(tmpPath);
        } catch (_) {}
      } else {
        // Keep old local file copy (don’t delete)
        if (fs.existsSync(destPath) && prevHash) {
          const ext = path.extname(destPath);
          const base = path.basename(destPath, ext);
          const oldName = `${base}.old_${String(prevHash).slice(0, 12)}${ext}`;
          const oldPath = path.join(challengeDir, oldName);
          try {
            await fsp.rename(destPath, oldPath);
          } catch (_) {}
        }

        // Move tmp into place
        await fsp.rename(tmpPath, destPath);
      }

      downloadedCount++;
    }

    // Update state meta
    filesNs[chalId][filename] = {
      ...prev,
      lastHash: sha256,
      lastSize: size,
      etag: hm?.etag ?? prev.etag ?? null,
      lastModified: hm?.lastModified ?? prev.lastModified ?? null,
      contentLength: hm?.contentLength ?? prev.contentLength ?? null,
      localPath: destPath,
      url,
      uploadedHashes: prevUploaded,
      lastSeenAt: new Date().toISOString(),
    };
    changed = true;

    // Upload logic (only if this hash hasn't been posted before)
    const alreadyUploaded = prevUploaded.includes(sha256);
    if (!alreadyUploaded) {
      await ensureThreadWritable(thread);

      const marker = `\`sha256:${sha256}\``;
      const sizeStr = size == null ? 'unknown' : formatBytes(size);
      const localNote = `Local: \`${destPath}\``;

      const maxAttach = config?.limits?.discordMaxAttachBytes ?? 10 * 1024 * 1024;

      if (size != null && size <= maxAttach) {
        try {
          await withRetry(() =>
            thread.send({
              content:
                `📎 **Challenge File**\n` +
                `**Name:** ${filename}\n` +
                `**Size:** ${sizeStr}\n` +
                `**Hash:** ${marker}\n` +
                `${localNote}`,
              files: [{ attachment: destPath, name: filename }],
            }),
          );
        } catch (e) {
          await withRetry(() =>
            thread.send({
              content:
                `⚠️ **Challenge File (could not attach)**\n` +
                `**Name:** ${filename}\n` +
                `**Size:** ${sizeStr}\n` +
                `**Hash:** ${marker}\n` +
                `Reason: ${String(e?.message || e)}\n` +
                `${localNote}`,
            }),
          );
        }
      } else {
        await withRetry(() =>
          thread.send({
            content:
              `📦 **Challenge File (too large to attach in Discord)**\n` +
              `**Name:** ${filename}\n` +
              `**Size:** ${sizeStr}\n` +
              `**Hash:** ${marker}\n` +
              `${localNote}`,
          }),
        );
      }

      // Record that THIS hash has been posted (do not delete old ones)
      filesNs[chalId][filename].uploadedHashes = [...prevUploaded, sha256];
      uploadedCount++;
      changed = true;

      // small spacing to reduce rate-limits
      await sleep(350);
    }

    await sleep(150);
  }

  if (changed) state.markDirty();
  return { changed, uploaded: uploadedCount, downloaded: downloadedCount };
}
