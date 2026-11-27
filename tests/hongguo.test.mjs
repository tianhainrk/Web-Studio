// /home/user/games/Web-Studio/tests/hongguo.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { inferSourceById } from "../public/drive-transfer.js";
import { validHongguoId, normalizeHongguoCover } from "../src/hongguo-provider.mjs";
import { DIM_LABELS_VI, translateOption } from "../src/hongguo-vi.mjs";

test("validHongguoId extracts Series ID from raw IDs, prefixed IDs, and hongguoduanju URLs", () => {
  assert.equal(validHongguoId("7701328280862854168"), "7701328280862854168");
  assert.equal(validHongguoId("hongguo:7701328280862854168"), "7701328280862854168");
  assert.equal(validHongguoId("https://hongguoduanju.com/player/7701328280862854168"), "7701328280862854168");
  assert.equal(validHongguoId("https://hongguoduanju.com/detail?series_id=7701328280862854168"), "7701328280862854168");
  assert.equal(validHongguoId("invalid"), null);
});

test("normalizeHongguoCover converts HEIC fqnovelpic URLs to JPEG byteimg URLs", () => {
  const heic =
    "https://p3-reading-sign.fqnovelpic.com/novel-pic/dd47bf8f4357b931ef542a2f91478aed~tplv-81nmtwyey9-superreso-aifit:400:0.heic?x-signature=abc";
  assert.equal(
    normalizeHongguoCover(heic),
    "https://p3-novel.byteimg.com/novel-pic/dd47bf8f4357b931ef542a2f91478aed~tplv-shrink:640:0.image"
  );
});

test("inferSourceById recognizes hongguo hint alongside pinedrama and dramabox", () => {
  assert.equal(inferSourceById("7701328280862854168", "hongguo"), "hongguo");
  assert.equal(inferSourceById("42000009080"), "dramabox");
  assert.equal(inferSourceById("7698688530096116744"), "pinedrama");
});

test("Vietnamese filter translations cover all 7 Hongguo filter dimensions", () => {
  for (const key of ["genre", "category_dim_theme", "category_dim_role", "category_dim_epoch", "sort", "gender", "online_time"]) {
    assert.ok(DIM_LABELS_VI[key]?.label, `Missing label for ${key}`);
  }
  assert.equal(translateOption("真人剧"), "Phim người đóng");
  assert.equal(translateOption("古装"), "Cổ trang");
  assert.equal(translateOption("最高热度"), "Độ hot cao nhất");
});

test("index.html integrates Hongguo tab, Vietnamese filter/rank panels, Manager filter, and permanent Drive button", () => {
  const html = fs.readFileSync(path.resolve("public/index.html"), "utf8");
  assert.match(html, /data-tab="hongguo"/);
  assert.match(html, /id="hgFeed"/);
  assert.match(html, /id="hgFilterPanel"/);
  assert.match(html, /id="hgRankPanel"/);
  assert.match(html, /<option value="hongguo">Nguồn: Hongguo<\/option>/);
  assert.match(html, /id="googleConnectPermanent"/);
});
