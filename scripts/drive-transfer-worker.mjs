// /home/user/games/Web-Studio/scripts/drive-transfer-worker.mjs
// Persistent GitHub Actions Worker for background Google Drive downloads.
// Survives browser tab close, uses permanent Google OAuth refresh token in Supabase,
// and supports PineDrama, DramaBox, and Hongguo (1080p HD via Unicorn ARM64 SDK).
import { execFileSync } from "node:child_process";
import { getGoogleAccessToken } from "../src/reels-core.mjs";
import { playlist, resolve } from "../src/provider.mjs";
import { getDramaBoxSeriesPlaylist } from "../src/dramabox-provider.mjs";
import {
  getHongguoSeriesPlaylist,
  resolveHongguoEpisodeStream,
  downloadAndDecryptHongguoMp4,
  sdkSession
} from "../src/hongguo-provider.mjs";
import {
  ensureDriveSeriesFolder,
  writeDriveMovieJson,
  streamRemoteMP4ToDrive,
  uploadBufferToDrive,
  readPersistentTransferQueue,
  writePersistentTransferQueue,
  formatEpisodeName,
  parseEpisodeName
} from "../src/transfer-queue.mjs";

const DRIVE_API = "https://www.googleapis.com/drive/v3/";
const MAX_RUN_MS = 18 * 60 * 1000;

let hongguoPyReady = false;
function ensureHongguoPythonDeps() {
  if (hongguoPyReady) return;
  const targetDir = "/tmp/hg-py";
  const envWithTarget = {
    ...process.env,
    PYTHONPATH: process.env.PYTHONPATH ? `${targetDir}:${process.env.PYTHONPATH}` : targetDir
  };
  try {
    execFileSync("python3", ["-c", "import unicorn, Crypto, requests"], {
      env: envWithTarget,
      stdio: "ignore",
      timeout: 15000
    });
    process.env.PYTHONPATH = envWithTarget.PYTHONPATH;
    hongguoPyReady = true;
    return;
  } catch {}
  try {
    console.log("[drive-transfer-worker] Installing Python deps (unicorn, requests, pycryptodome) for Hongguo...");
    execFileSync(
      "python3",
      ["-m", "pip", "install", "--quiet", "--disable-pip-version-check", "--target", targetDir, "unicorn", "requests", "pycryptodome"],
      { stdio: "inherit", timeout: 180000 }
    );
    process.env.PYTHONPATH = envWithTarget.PYTHONPATH;
    hongguoPyReady = true;
  } catch (err) {
    console.warn("[drive-transfer-worker] Python deps install skipped/failed, will fall back to WASM:", err?.message || err);
  }
}

async function listFolderChildren(accessToken, folderId) {
  const all = [];
  let pageToken = "";
  for (let p = 0; p < 10; p++) {
    const q = `'${String(folderId).replace(/'/g, "\\'")}' in parents and trashed = false`;
    const url =
      `${DRIVE_API}files?fields=nextPageToken,files(id,name,size,mimeType)&pageSize=200&q=${encodeURIComponent(q)}` +
      (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "");
    const res = await fetch(url, { headers: { Authorization: "Bearer " + accessToken }, signal: AbortSignal.timeout(30000) });
    if (!res.ok) throw Error(`Drive list HTTP ${res.status}`);
    const data = await res.json();
    if (Array.isArray(data.files)) all.push(...data.files);
    if (!data.nextPageToken) break;
    pageToken = data.nextPageToken;
  }
  return all;
}

async function uploadCoverIfNeeded(accessToken, folderId, posterUrl, children) {
  if (!posterUrl || !/^https?:\/\//i.test(posterUrl)) return;
  if (children.some(f => /^cover\.(jpg|jpeg|png|webp)$/i.test(f.name || ""))) return;
  try {
    const imgRes = await fetch(posterUrl, {
      headers: { "User-Agent": "Mozilla/5.0", Referer: "https://hongguoduanju.com/" },
      signal: AbortSignal.timeout(20000)
    });
    if (!imgRes.ok) return;
    const buf = Buffer.from(await imgRes.arrayBuffer());
    if (!buf.length || buf.length > 15 * 1024 * 1024) return;
    const ct = imgRes.headers.get("content-type") || "image/jpeg";
    const ext = /png/i.test(ct) ? "png" : /webp/i.test(ct) ? "webp" : "jpg";
    await uploadBufferToDrive({
      buffer: buf,
      folderId,
      fileName: `cover.${ext}`,
      mimeType: ct,
      accessToken
    });
  } catch (err) {
    console.warn("[drive-transfer-worker] Cover upload skipped:", err?.message || err);
  }
}

async function fetchPineDramaPlaylist(seriesId, episodeCount) {
  const total = Number(episodeCount) || null;
  if (Number.isInteger(total) && total >= 1 && total <= 5000) {
    try {
      return await playlist({ id: seriesId, episodeCount: total });
    } catch (e) {
      if (e.code === "incomplete_playlist") {
        return await playlist({ id: seriesId, episodeCount: null });
      }
      throw e;
    }
  }
  return await playlist({ id: seriesId, episodeCount: null });
}

async function isJobCancelledRemotely(accessToken, jobId) {
  try {
    const latest = await readPersistentTransferQueue(accessToken);
    const found = (latest.jobs || []).find(j => j.jobId === jobId);
    return found?.status === "cancelled";
  } catch {
    return false;
  }
}

async function processJob(accessToken, job, persist, startedAt) {
  const source = String(job.source || "pinedrama").toLowerCase();
  const seriesId = String(job.seriesId || job.series?.id || "").trim();
  const series = { ...(job.series || {}), id: seriesId, source, platform: source };

  job.status = "running";
  job.phase = "preparing";
  job.message = `Worker đang chuẩn bị phim ${series.title || seriesId} (${source.toUpperCase()})...`;
  job.updatedAt = new Date().toISOString();
  await persist();

  let allEpisodes = [];
  if (source === "hongguo") {
    ensureHongguoPythonDeps();
    const pl = await getHongguoSeriesPlaylist(seriesId, { refresh: true });
    allEpisodes = pl.episodes;
    if (!series.title) series.title = pl.series.title;
    if (!series.poster) series.poster = pl.series.poster;
    if (!series.description) series.description = pl.series.description;
    series.episodeCount = allEpisodes.length;
  } else if (source === "dramabox") {
    const pl = await getDramaBoxSeriesPlaylist(seriesId, { refresh: true, lang: "vi" });
    allEpisodes = pl.episodes;
    if (!series.title) series.title = pl.movie?.title || pl.series?.title;
    if (!series.poster) series.poster = pl.movie?.poster || pl.series?.poster;
    if (!series.description) series.description = pl.movie?.description || pl.series?.description;
    series.episodeCount = allEpisodes.length;
  } else {
    const pl = await fetchPineDramaPlaylist(seriesId, series.episodeCount);
    allEpisodes = pl.episodes;
    series.episodeCount = allEpisodes.length;
  }

  const fromEp = job.mode === "range" ? Number(job.fromEpisode || 1) : 1;
  const toEp = job.mode === "range" ? Number(job.toEpisode || allEpisodes.length) : allEpisodes.length;
  const selected = allEpisodes
    .filter(e => e.number >= fromEp && e.number <= toEp)
    .sort((a, b) => a.number - b.number);
  if (!selected.length) throw Error(`Không có tập nào trong khoảng ${fromEp}-${toEp}`);

  const { folderId } = await ensureDriveSeriesFolder(accessToken, series);
  job.folderId = folderId;
  job.folderUrl = `https://drive.google.com/drive/folders/${folderId}`;
  job.totalSelected = selected.length;

  const children = await listFolderChildren(accessToken, folderId);
  let movieJsonFile = children.find(f => f.name === "movie.json") || null;
  const existingSet = new Set();
  for (const f of children) {
    const n = parseEpisodeName(f.name);
    if (n !== null && Number(f.size || 0) > 0) existingSet.add(n);
  }
  const uploadedSet = new Set(existingSet);

  movieJsonFile = await writeDriveMovieJson(accessToken, folderId, series, allEpisodes, [...uploadedSet], movieJsonFile);

  if (job.downloadCover !== false && series.poster) {
    await uploadCoverIfNeeded(accessToken, folderId, series.poster, children);
  }

  let newlyUploaded = Number(job.newlyUploadedCount || 0);
  let skipped = 0;

  for (let i = 0; i < selected.length; i++) {
    if (Date.now() - startedAt > MAX_RUN_MS) {
      job.status = "queued";
      job.phase = "queued";
      job.message = `Đã tải ${uploadedSet.size}/${selected.length} tập. Worker sẽ tự động tiếp tục các tập còn lại ở lượt kế tiếp...`;
      job.updatedAt = new Date().toISOString();
      await persist();
      return;
    }

    if (i > 0 && i % 2 === 0 && (await isJobCancelledRemotely(accessToken, job.jobId))) {
      job.status = "cancelled";
      job.phase = "cancelled";
      job.message = "Đã dừng tải theo yêu cầu người dùng.";
      job.updatedAt = new Date().toISOString();
      await persist();
      return;
    }

    const ep = selected[i];
    const epNum = Number(ep.number);
    const fileName = formatEpisodeName(epNum);
    job.currentIndex = i;
    job.currentEpisode = epNum;

    if (job.skipExisting !== false && existingSet.has(epNum)) {
      skipped++;
      job.skippedCount = skipped;
      job.episodePercent = 100;
      job.overallPercent = Math.round(((i + 1) / selected.length) * 100);
      job.uploadedEpisodes = [...uploadedSet].sort((a, b) => a - b);
      continue;
    }

    job.phase = "uploading";
    job.episodePercent = 10;
    job.message = `[${i + 1}/${selected.length}] Đang tải Tập ${epNum} (${fileName})...`;
    job.updatedAt = new Date().toISOString();
    await persist();

    if (source === "hongguo") {
      const streamInfo = await resolveHongguoEpisodeStream(seriesId, ep.id, {
        epIndex: epNum,
        contentType: ep.contentType || "1004"
      });
      const mp4Buf = await downloadAndDecryptHongguoMp4(streamInfo);
      await uploadBufferToDrive({
        buffer: mp4Buf,
        folderId,
        fileName,
        accessToken
      });
    } else if (source === "dramabox") {
      let url = ep.url;
      if (!url) {
        const fresh = await getDramaBoxSeriesPlaylist(seriesId, { refresh: true, lang: "vi" });
        url = fresh.episodes.find(x => x.number === epNum)?.url;
      }
      if (!url) throw Error(`Tập ${epNum} không có URL`);
      try {
        await streamRemoteMP4ToDrive({ videoUrl: url, userAgent: "okhttp/4.10.0", folderId, fileName, accessToken });
      } catch (firstErr) {
        // Refresh signed CDN URL once if expired
        const fresh = await getDramaBoxSeriesPlaylist(seriesId, { refresh: true, lang: "vi" });
        const freshUrl = fresh.episodes.find(x => x.number === epNum)?.url;
        if (!freshUrl || freshUrl === url) throw firstErr;
        await streamRemoteMP4ToDrive({ videoUrl: freshUrl, userAgent: "okhttp/4.10.0", folderId, fileName, accessToken });
      }
    } else {
      if (ep.locked) throw Error(`Tập ${epNum} đang bị khóa`);
      const video = await resolve(ep);
      if (video.mime && video.mime !== "video/mp4") {
        throw Error(`Tập ${epNum} không phải MP4 trực tiếp (${video.mime})`);
      }
      await streamRemoteMP4ToDrive({
        videoUrl: video.url,
        userAgent: "PineDrama/466003 CFNetwork/Darwin",
        folderId,
        fileName,
        accessToken
      });
    }

    newlyUploaded++;
    uploadedSet.add(epNum);
    existingSet.add(epNum);
    job.newlyUploadedCount = newlyUploaded;
    job.uploadedEpisodes = [...uploadedSet].sort((a, b) => a - b);
    job.episodePercent = 100;
    job.overallPercent = Math.round(((i + 1) / selected.length) * 100);
    job.message = `[${i + 1}/${selected.length}] Đã tải xong Tập ${epNum} (${fileName}) ✓`;
    job.updatedAt = new Date().toISOString();

    await writeDriveMovieJson(accessToken, folderId, series, allEpisodes, [...uploadedSet], movieJsonFile).catch(() => {});
    await persist();
  }

  job.status = "completed";
  job.phase = "done";
  job.overallPercent = 100;
  job.message = `Hoàn tất! Tải mới ${newlyUploaded} tập, bỏ qua ${skipped} tập. Lưu tại PineDrama-Library/${seriesId}`;
  job.updatedAt = new Date().toISOString();
  await persist();
}

export async function processDriveTransferQueue() {
  const startedAt = Date.now();
  let accessToken;
  try {
    accessToken = await getGoogleAccessToken();
  } catch (err) {
    console.log("[drive-transfer-worker] Permanent Google Drive OAuth not linked:", err?.message || err);
    return { processed: 0, skipped: true };
  }

  const state = await readPersistentTransferQueue(accessToken);
  const queue = state.jobs || [];
  const pending = queue.filter(j => j.status === "queued" || j.status === "running");
  if (!pending.length) {
    console.log("[drive-transfer-worker] No queued transfer jobs.");
    return { processed: 0 };
  }

  const persist = async () => {
    const res = await writePersistentTransferQueue(accessToken, queue, state.fileId, state.rootId);
    if (res?.fileId) state.fileId = res.fileId;
  };

  let processed = 0;
  try {
    for (const job of pending) {
      if (Date.now() - startedAt > MAX_RUN_MS) {
        console.log("[drive-transfer-worker] Time budget reached; remaining jobs stay queued for next run.");
        break;
      }
      processed++;
      console.log(`[drive-transfer-worker] Processing ${job.jobId} (${job.source} ${job.seriesId})`);
      try {
        await processJob(accessToken, job, persist, startedAt);
      } catch (err) {
        console.error(`[drive-transfer-worker] Job ${job.jobId} failed:`, err.message);
        job.status = "error";
        job.error = String(err.message || err);
        job.message = `Lỗi tại Tập ${job.currentEpisode || 1}: ${job.error}`;
        job.updatedAt = new Date().toISOString();
        await persist();
      }
    }
  } finally {
    sdkSession.close();
  }
  return { processed };
}

if (import.meta.url === new URL("file://" + process.argv[1]).href) {
  processDriveTransferQueue().catch(err => {
    console.error("[drive-transfer-worker] fatal:", err);
    process.exitCode = 1;
  });
}
