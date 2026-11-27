// /home/user/games/Web-Studio/scripts/drive-transfer-worker.mjs
// Persistent GitHub Actions Worker for background Google Drive downloads.
// Survives browser tab close, uses permanent Google OAuth refresh token in Supabase,
// and supports PineDrama, DramaBox, and Hongguo (1080p HD via Unicorn ARM64 SDK).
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

async function processJob(accessToken, job, persist) {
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
    const pl = await getHongguoSeriesPlaylist(seriesId, { refresh: true });
    allEpisodes = pl.episodes;
    if (!series.title) series.title = pl.series.title;
    if (!series.poster) series.poster = pl.series.poster;
    if (!series.description) series.description = pl.series.description;
    series.episodeCount = allEpisodes.length;
  } else if (source === "dramabox") {
    const pl = await getDramaBoxSeriesPlaylist(seriesId, { refresh: true });
    allEpisodes = pl.episodes;
    if (!series.title) series.title = pl.movie?.title || pl.series?.title;
    if (!series.poster) series.poster = pl.movie?.poster || pl.series?.poster;
    series.episodeCount = allEpisodes.length;
  } else {
    const pl = await playlist({ id: seriesId, episodeCount: Number(series.episodeCount) || null });
    allEpisodes = pl.episodes;
    series.episodeCount = allEpisodes.length;
  }

  const fromEp = job.mode === "range" ? Number(job.fromEpisode || 1) : 1;
  const toEp = job.mode === "range" ? Number(job.toEpisode || allEpisodes.length) : allEpisodes.length;
  const selected = allEpisodes.filter(e => e.number >= fromEp && e.number <= toEp).sort((a, b) => a.number - b.number);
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

  let newlyUploaded = 0;
  let skipped = 0;

  for (let i = 0; i < selected.length; i++) {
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
        const fresh = await getDramaBoxSeriesPlaylist(seriesId, { refresh: true });
        url = fresh.episodes.find(x => x.number === epNum)?.url;
      }
      if (!url) throw Error(`Tập ${epNum} không có URL`);
      await streamRemoteMP4ToDrive({ videoUrl: url, userAgent: "okhttp/4.10.0", folderId, fileName, accessToken });
    } else {
      if (ep.locked) throw Error(`Tập ${epNum} đang bị khóa`);
      const video = await resolve(ep);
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

async function main() {
  const accessToken = await getGoogleAccessToken();
  const state = await readPersistentTransferQueue(accessToken);
  const queue = state.jobs || [];
  const pending = queue.filter(j => j.status === "queued" || j.status === "running");
  if (!pending.length) {
    console.log("[drive-transfer-worker] No queued transfer jobs.");
    return;
  }

  const persist = async () => {
    await writePersistentTransferQueue(accessToken, queue, state.fileId, state.rootId);
  };

  for (const job of pending) {
    console.log(`[drive-transfer-worker] Processing ${job.jobId} (${job.source} ${job.seriesId})`);
    try {
      await processJob(accessToken, job, persist);
    } catch (err) {
      console.error(`[drive-transfer-worker] Job ${job.jobId} failed:`, err.message);
      job.status = "error";
      job.error = String(err.message || err);
      job.message = `Lỗi tại Tập ${job.currentEpisode || 1}: ${job.error}`;
      job.updatedAt = new Date().toISOString();
      await persist();
    }
  }
}

main()
  .catch(err => {
    console.error("[drive-transfer-worker] fatal:", err);
    process.exitCode = 1;
  })
  .finally(() => {
    sdkSession.close();
  });
