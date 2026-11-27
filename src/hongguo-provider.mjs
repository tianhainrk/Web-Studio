// /home/user/games/Web-Studio/src/hongguo-provider.mjs
// Self-contained Hongguo Short Drama provider for Vercel & GitHub Actions Worker.
// Supports: Discover, New Releases, Ranking, 7-dimension Vietnamese Filter, Search,
// Full Episode List, Highest-Quality Playback (Unicorn SDK / WASM / Web fallback),
// and Pure-JS CENC-AES-128-CTR MP4 Decryption + moov rebuild.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";
import { createClient, memoryProfileStore, fileProfileStore } from "../vendor/openhongguo/index.js";
import {
  DIM_LABELS_VI,
  RANK_CONTENT_VI,
  RANK_BOARD_VI,
  translateOption,
  translateScore
} from "./hongguo-vi.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SDK_SCRIPT = path.resolve(__dirname, "../vendor/hongguo-sdk/run_sdk.py");
const SDK_CACHE_DIR = process.env.HONGGUO_SDK_CACHE || path.join(os.tmpdir(), "hongguo-sdk-cache");
const PROFILE_PATH = process.env.VERCEL ? null : path.join(os.tmpdir(), "hongguo-ohg-anonymous.json");

const KDF_SALT = Buffer.from(
  "4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58",
  "hex"
);
const WEB_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36";
const VIDEO_UA =
  "com.phoenix.read/74332 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)";
const SITE_ORIGIN = "https://hongguoduanju.com";
const PROCESS_NONCE = crypto.randomBytes(18).toString("base64url");
const PROCESS_STARTED = Date.now();

export const HONGGUO_FEEDS = ["discover", "rank", "filter", "new", "search"];

export function validHongguoId(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (/^hongguo:(\d{6,30})$/i.test(s)) return s.split(":")[1];
  if (/^\d{6,30}$/.test(s)) return s;
  const m =
    s.match(/(?:video_series_id|series_id)[=:]"?(\d{6,30})/i) ||
    s.match(/\/player\/(\d{6,30})(?:\/|$)/i);
  return m ? m[1] : null;
}

export function normalizeHongguoCover(raw) {
  const value = String(raw || "").trim();
  if (!value) return null;
  try {
    const u = new URL(value);
    if (!["http:", "https:"].includes(u.protocol)) return null;
    if (
      /\.heic$/i.test(u.pathname) &&
      /(^|\.)(fqnovelpic\.com|byteimg\.com)$/i.test(u.hostname) &&
      u.pathname.startsWith("/novel-pic/") &&
      u.pathname.includes("~")
    ) {
      return `https://p3-novel.byteimg.com${u.pathname.split("~", 1)[0]}~tplv-shrink:640:0.image`;
    }
    return u.href;
  } catch {
    return null;
  }
}

// ---------- Pure-JS SM3 + Metadata Signer (for 7-dimension landpage filter API) ----------
function sm3(input) {
  const source = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const data = Buffer.alloc(Math.ceil((source.length + 9) / 64) * 64);
  source.copy(data);
  data[source.length] = 0x80;
  data.writeBigUInt64BE(BigInt(source.length) * 8n, data.length - 8);
  const state = new Uint32Array([
    0x7380166f, 0x4914b2b9, 0x172442d7, 0xda8a0600,
    0xa96f30bc, 0x163138aa, 0xe38dee4d, 0xb0fb0e4e
  ]);
  const words = new Uint32Array(68);
  const rot = (x, n) => ((x << (n & 31)) | (x >>> ((32 - n) & 31))) >>> 0;
  for (let off = 0; off < data.length; off += 64) {
    for (let i = 0; i < 16; i++) words[i] = data.readUInt32BE(off + i * 4);
    for (let i = 16; i < 68; i++) {
      const x = words[i - 16] ^ words[i - 9] ^ rot(words[i - 3], 15);
      words[i] = x ^ rot(x, 15) ^ rot(x, 23) ^ rot(words[i - 13], 7) ^ words[i - 6];
    }
    let [a, b, c, d, e, f, g, h] = state;
    for (let i = 0; i < 64; i++) {
      const a12 = rot(a, 12);
      const s1 = rot((a12 + e + rot(i < 16 ? 0x79cc4519 : 0x7a879d8a, i)) >>> 0, 7);
      const s2 = s1 ^ a12;
      const ff = i < 16 ? a ^ b ^ c : (a & b) | (a & c) | (b & c);
      const gg = i < 16 ? e ^ f ^ g : (e & f) | (~e & g);
      const t1 = (ff + d + s2 + (words[i] ^ words[i + 4])) >>> 0;
      const t2 = (gg + h + s1 + words[i]) >>> 0;
      d = c; c = rot(b, 9); b = a; a = t1;
      h = g; g = rot(f, 19); f = e;
      e = (t2 ^ rot(t2, 9) ^ rot(t2, 17)) >>> 0;
    }
    const next = [a, b, c, d, e, f, g, h];
    for (let i = 0; i < 8; i++) state[i] ^= next[i];
  }
  const out = Buffer.alloc(32);
  for (let i = 0; i < 8; i++) out.writeUInt32BE(state[i], i * 4);
  return out;
}

const u32 = v => Number(v) >>> 0;
const rol32 = (v, n) => u32((u32(v) << (n & 31)) | (u32(v) >>> (32 - (n & 31))));
const ror32 = (v, n) => u32((u32(v) >>> (n & 31)) | (u32(v) << (32 - (n & 31))));
const ror64 = (v, n) => {
  const s = BigInt(n) & 63n;
  const x = BigInt.asUintN(64, BigInt(v));
  return BigInt.asUintN(64, (x >> s) | (x << (64n - s)));
};
const le32 = v => { const b = Buffer.alloc(4); b.writeUInt32LE(u32(v)); return b; };
const be32 = v => { const b = Buffer.alloc(4); b.writeUInt32BE(u32(v)); return b; };
const zigzag = v => { const n = BigInt(v); return n < 0n ? (-n) * 2n - 1n : n * 2n; };
const varint = v => {
  let n = BigInt(v);
  const out = [];
  while (n > 127n) { out.push(Number((n & 127n) | 128n)); n >>= 7n; }
  out.push(Number(n));
  return Buffer.from(out);
};
function protoField(tag, value, type = "string") {
  if (value === undefined || value === null || value === "") return Buffer.alloc(0);
  if (type === "bytes" || type === "string" || type === "message") {
    const body = type === "bytes" ? Buffer.from(value) : type === "message" ? value : Buffer.from(String(value));
    return Buffer.concat([varint((BigInt(tag) << 3n) | 2n), varint(body.length), body]);
  }
  if (type === "float") {
    const body = Buffer.alloc(4);
    body.writeFloatLE(Number(value));
    return Buffer.concat([varint((BigInt(tag) << 3n) | 5n), body]);
  }
  return Buffer.concat([varint(BigInt(tag) << 3n), varint(type === "sint" ? zigzag(value) : value)]);
}
const proto = fields => Buffer.concat(fields.map(([t, v, ty]) => protoField(t, v, ty)));
const getIv = (iv, data) => {
  let value = u32(iv);
  for (let i = 0; i < data.length; i++) {
    value = (i & 1) === 0
      ? u32((value >>> 4) ^ value ^ (value << 6) ^ data[i])
      : u32(~((value >>> 7) ^ value ^ (data[i] | (value << 12))));
  }
  return value;
};
const sumMd5 = data => {
  let check = 0x20220420;
  for (let i = 0; i < 12; i++) {
    const temp = (i & 1) === 0 ? (check >>> 3) ^ check : (check >>> 5) ^ check;
    check = (i & 1) === 0 ? data[i] ^ (check << 7) : ~(data[i] | (check << 11));
    check = u32(check ^ temp);
  }
  return u32((check | 4) ^ 0x1000000);
};
const bxor = (a, b) => {
  const out = Buffer.alloc(Math.min(a.length, b.length));
  for (let i = 0; i < out.length; i++) out[i] = a[i] ^ b[i];
  return out;
};
function hashF13Branch0(querySm3, bodyMd5, tsBytes, khronos) {
  const iv = getIv(getIv(getIv(0x20230928, querySm3), bodyMd5), tsBytes);
  const low = iv & 15;
  const ivV0 = (low * 171) >> 9;
  const ivV1List = [0xc4a78580, 0xb3c0fd39, 0xc58c5686, 0xc9aa3ba7, 0xf5a7adf2, 0x963c2ed1];
  const ivV1 = ivV1List[ivV0];
  const countV1 = (ivV1 + khronos + 1) & 255;
  const countV2 = u32(ivV1 + khronos);
  const tt02 = [
    0xebb64faf,0x7aadcc2,0xcf3187bf,0xe01138ff,0x6d0bfcff,0x5a30a3be,0xb41ad638,0x34180eb8,
    0xf233eb6f,0xb1a584cc,0xccc30dc7,0x47d1db51,0xd55653de,0x70a84fa1,0x57473c12,0xf76f0288,
    0x2c077f0a,0xda0dcad0,0xfbb86f6c,0xfdc4cf00,0x688a020d,0xe676c6a6,0x8cd6338b,0x1a3c8d0e,
    0xcce8b06b,0x6ad0ed0b,0xa0522717,0xdc71ac83,0x2285db71,0xd5b4dda6,0x736f8650,0x6560306c,
    0x617ce2a6,0xe423417e,0xa40e143,0x544e4032,0x88dffb2a,0x716c1ae0,0x4c467a88,0x5b23bb3,
    0xe1d0b866,0xbaa3dcb8,0xae3374d3,0xc3381a50,0x1702f75b,0xfe6da368,0xf0b4cf48,0x4e0ffbb8,
    0x72aad10d,0x26c53a3d,0xf2bce0f6,0xb4557581,0x4a257fdd,0x8c3182a2,0xab0b3b86,0x3d5dfb14,
    0x4f103634,0xd37b52d7,0x444eff16,0xeb0a33d1,0x6ca86f6e,0x284ba7,0x8387cfa,0x5fb37586
  ];
  const tt = tt02.map(v => ror32(v, countV1));
  const n0 = (countV2 + 2) & 7;
  const pad = Buffer.from([0xfa, 0x45, 0x61, 0xd7].map(v => ((v | (v << 8)) >> n0) & 255));
  const data = Buffer.concat([querySm3, bodyMd5, tsBytes, pad, Buffer.from("00000000000001a0", "hex")]);
  const di = [];
  for (let i = 0; i < data.length; i += 4) di.push(data.readUInt32BE(i));
  let di0 = di[0];
  for (let i = 0; i < 112; i++) {
    const di1 = di[i + 1], di14 = di[i + 14];
    const r1 = rol32(di1, 14) ^ rol32(di1, 25) ^ (di1 >>> 3);
    const r2 = rol32(di14, 13) ^ rol32(di14, 15) ^ (di14 >>> 10);
    di.push(u32(di0 + di[i + 9] + r1 + r2));
    di0 = di1;
  }
  const init = [0x7aba4fc8,0x67166507,0x6403fa00,0x340f512f,984304912,3005047866,2874125293,2152413264].map(v => ror32(v, countV2 & 31));
  const chosen = [[101,5,7,6,3,2,1,0,5,4,3],[96,0,6,7,5,3,2,1,5,4,4],[96,7,6,2,1,4,0,5,4,3,5],[99,3,6,2,4,5,1,0,0,7,6],[96,0,5,6,7,3,1,2,5,4,4],[100,2,0,3,5,4,6,7,2,1,5]][ivV0];
  const d = init.slice();
  for (let i = 0; i < chosen[0]; i++) {
    const base = ivV1 + i;
    const n1 = ((d[chosen[3]] ^ d[chosen[4]]) & d[chosen[1]]) ^ d[chosen[3]];
    const n2 = rol32(d[chosen[1]], 26) ^ rol32(d[chosen[1]], 21) ^ rol32(d[chosen[1]], 7);
    const n4 = u32(di[base & 127] + n1 + n2 + tt[base & 63] + d[chosen[5]]);
    const n5 = rol32(d[chosen[2]], 30) ^ rol32(d[chosen[2]], 19) ^ rol32(d[chosen[2]], 10);
    const n6 = (d[chosen[2]] & d[chosen[6]]) | ((d[chosen[2]] | d[chosen[6]]) & d[chosen[7]]);
    const old = d[chosen[9]];
    d.unshift(d.pop());
    d[chosen[10]] = u32(u32(n5 + n6) + n4);
    d[chosen[8]] = u32(old + n4);
  }
  const ret = Buffer.alloc(32);
  for (let i = 0; i < 8; i++) ret.writeUInt32BE(u32(d[i] + init[i]), i * 4);
  const folded = bxor(ret.subarray(0, 16), ret.subarray(16));
  return Buffer.concat([folded, le32(sumMd5(folded))]);
}

const META_SBOX = Buffer.from(
  "+n0Ia5xZs0sEXznQOEqRmQBnpiCf9U2Ccybu3xhmgzOAAxn72f6uqqmwUsYL83klTni0NqxdGieeiNu9PGPsSRXBMB/cuFbUbM3KCUPINaPvHvSW0vwOcnuUhNHqRVpiAj/TEoE0K91+5ijypUYTATsh9mE3KSoN7Yyvv51cuyR2D3XkU4nhmI2xmmVwT1RMWKtub4sjxAcRDLrPoKSO2AU9FLLadMPX577Wf95IFj6FkKFVt3dCIsmGUC4X+WQxLJvxbRxEaOPpqJOXyzJX6+Vxaq3AzMfF/WAdoi1Hp+JRaV56zgpBtpWP97mH4DoGEIq1+FvV8LyS/3wvwugbQOwb2r26mJEMsiuDQTRn+wrYdrVGBVlhI3WQhyrjUBVMrLF5667llUcEaPCGPVGLD8qO5LlO8hKCvA7V9+8oJc9bXelqVQLhM76T5/WtnT45JKji+hdX0HoNCDDWuKON/QeaxB5uImSX0h2wv0VmP2zd2yeApxHcpsVS+MC2yFwAc2B7oBkTqsk1SEvTpM2fmfMQREBUfin0Bh+iq6EvPPavhWI2IX9e3yAas7Tm/3KEj2UmlFp36kN4x0rMLBRrxuh0U/zUHM4xcAMYjJY4MonxOl/X+alpt2M3WMI7w3HLnpIBigtNiJu7T21v4P6lSd5WFgntnMEt7oF92XzRLkJbTcGmXepE/UVOG6E/0YnhfS+q26utWcuxzpooyeD2cDlK1/8w9d28VzsRjbLuALbmGlp8+d7EzS6Au7lMpZ+ECMZvQmzwJ+eLOpxR+2chdUExp8ogQyq3v9l68rX4jCwjg0+PYKAEEzcU4wHFY2ZcdIHfWL1okD3SszT0GZMyKdZJrg1L2AeerB4tC0C4crp2EHGo5FYdSP7lwkeR2ocmnR+Ia8CYviUJlzOjhRZef9xuVOn3qcjow3fQgivsAmKKkg4+sA8F8/GWeDiGNhg8JM8KtFPMYWWkx5TVFX5t73kiNRJqjlIGVXtGZFCV4gzt0xcDopuZ6xz8r9Rzafpf9ywev8jh8592gHFIqpStZPuJxmDDMrNN0uBE3V+oscdoIzTJbRJ/t+sVvqnReJOgDJKk10fjisJwqyZBmnmn2BSFj8BvVtCMEbkuPOKdzw7eA11GPs04Qw8zWtkaZWwiO/wwpojqN6K0jY5RnNZA7vn4hPSul+nKCkVnVwQvg1zVxcSCtqORmB9KrJaBbssbCQivGJVJfVTt+hYxOtq4ZvWl8f4QAQZ0zGPffCgl9s6yT4vlvIdpu4YhBwA25wtQWZsc6GJYGWHyvSdeuh3mmUI9DSq13Fsp8C1MU3tqc04/df9LoTUXVXI5INOw/e8C7Hd+5CvbkMEFnnrUUmskEw==",
  "base64"
);
function xorBytes(a, b) { const o = Buffer.from(a); for (let i = 0; i < o.length; i++) o[i] ^= b[i % b.length]; return o; }
class AesV3 {
  constructor(key, khronos) {
    this.w = khronos & 3;
    this.box = META_SBOX.subarray(this.w * 256, (this.w + 1) * 256);
    this.con2 = [[1,0,2,3],[2,0,3,1],[0,1,3,2],[1,0,2,3]][this.w];
    this.order = [[0,9,14,11,4,13,2,7,8,1,6,15,12,5,10,3],[0,9,14,15,4,13,2,7,8,1,6,3,12,5,10,11],[0,9,14,7,4,13,2,11,8,1,6,3,12,5,10,15],[0,9,14,11,4,13,2,7,8,1,6,15,12,5,10,3]][this.w];
    const init = [0xca025ddc,0x823dc546,0xc9420583,0xc298225f][this.w];
    const initial = Buffer.alloc(16);
    for (let i = 0; i < 4; i++) initial.writeUInt32LE(init, i * 4);
    const exp = Buffer.concat([xorBytes(initial, key), Buffer.alloc(32)]);
    let rounds = 8;
    for (let i = 4; i < 12; i++) {
      const at = 4 * (i - 1);
      let a = exp[at], b = exp[at + 1], c = exp[at + 2], d = exp[at + 3];
      if ((i & 3) === 0) {
        const t = (u32(init >> (rounds & 24)) ^ this.box[b]) & 255;
        b = this.box[c]; c = this.box[d]; d = this.box[a]; a = t;
      }
      rounds += 2;
      exp[at + 4] = a ^ exp[at - 12]; exp[at + 5] = b ^ exp[at - 11];
      exp[at + 6] = c ^ exp[at - 10]; exp[at + 7] = d ^ exp[at - 9];
    }
    this.keys = Array.from({ length: 12 }, (_, i) => Array.from(exp.subarray(i * 4, i * 4 + 4)));
  }
  block(value) {
    const rows = Array.from({ length: 4 }, (_, i) => Array.from(value.subarray(i * 4, i * 4 + 4)));
    const addCon = keys => { for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) rows[i][j] ^= keys[i][this.con2[j]]; };
    addCon(this.keys.slice(0, 4));
    for (let r = 1; r < 3; r++) {
      for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) rows[i][j] = this.box[rows[i][j]];
      const old = rows.map(x => x.slice());
      for (let i = 0; i < 4; i++) rows[i] = old[this.con2[i]];
      const b = Buffer.from(rows.flat());
      for (let i = 0; i < 16; i++) rows[Math.floor(i / 4)][i % 4] = b[this.order[i]];
      if (r === 1) {
        const old2 = rows.map(x => x.slice());
        for (let i = 0; i < 4; i++) rows[i] = this.con2.map(x => old2[i][x]);
        const xt = x => ((x << 1) ^ ((x & 128) ? 0x1b : 0)) & 255;
        for (let i = 0; i < 4; i++) {
          const t = rows[0][i] ^ rows[1][i] ^ rows[2][i] ^ rows[3][i], u = rows[0][i];
          rows[0][i] ^= t ^ xt(rows[0][i] ^ rows[1][i]);
          rows[1][i] ^= t ^ xt(rows[1][i] ^ rows[2][i]);
          rows[2][i] ^= t ^ xt(rows[2][i] ^ rows[3][i]);
          rows[3][i] ^= t ^ xt(rows[3][i] ^ u);
        }
      }
      addCon(this.keys.slice(r * 4));
    }
    for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) rows[i][j] ^= this.keys[4 + i][j];
    return Buffer.from(rows.flat());
  }
  encrypt(data, iv) {
    const src = Buffer.from(data), pt = Buffer.alloc(32);
    for (let i = 0; i < 31; i++) {
      const at = i * 8;
      pt[i] = ((src[at] >> 4) & 2) | (src[at + 1] & 64) | ((src[at + 2] >> 2) & 1) | ((src[at + 3] << 3) & 128) |
        ((src[at + 4] >> 1) & 4) | ((src[at + 5] << 3) & 16) | ((src[at + 6] << 5) & 32) | ((src[at + 7] >> 4) & 8);
    }
    pt[31] = 1;
    let prev = Buffer.from(iv);
    const blocks = [];
    for (let i = 0; i < 32; i += 16) { const v = this.block(xorBytes(pt.subarray(i, i + 16), prev)); blocks.push(v); prev = v; }
    const key = Buffer.concat(blocks), out = Buffer.from(src);
    for (let i = 0; i < 31; i++) {
      const at = i * 8, k = key[i];
      out[at] = (out[at] & 0xdf) | ((k << 4) & 32); out[at + 1] = (out[at + 1] & 0xbf) | (k & 64);
      out[at + 2] = (out[at + 2] & 0xfb) | ((k << 2) & 4); out[at + 3] = (out[at + 3] & 0xef) | ((k >> 3) & 16);
      out[at + 4] = (out[at + 4] & 0xf7) | ((k + k) & 8); out[at + 5] = (out[at + 5] & 0xfd) | ((k >> 3) & 2);
      out[at + 6] = (out[at + 6] & 0xfe) | ((k >> 5) & 1); out[at + 7] = (out[at + 7] & 0x7f) | ((k << 4) & 128);
    }
    return Buffer.concat([key.subarray(-1), out]);
  }
}

function xmxor(data, key) {
  const enc = Buffer.alloc(data.length);
  for (let i = 0; i < data.length; i++) {
    const at = (i * 4) & 28, d0 = key[at], d1 = key[at + 1];
    let d2 = (~((((data[i] << 4) | (data[i] >>> 4)) & 255) + d0)) ^ d1;
    d2 = (((d2 & 255) << 3) | ((d2 & 255) >>> 5)) & 255;
    enc[data.length - i - 1] = (~(((d2 + d1) & 255) ^ d0)) & 255;
  }
  const last = enc[enc.length - 1] ^ enc[enc.length - 2], first = enc[0];
  enc[0] = (~last + first) & 255;
  enc[1] = ((enc[0] ^ enc[enc.length - 1] ^ 254) + enc[1]) & 255;
  enc[2] = (enc[2] + ((last - first) ^ (((enc[1] << 3) | (enc[1] >>> 5)) & 255) ^ 2)) & 255;
  for (let i = 0; i < enc.length - 4; i++) {
    const tmp = (((enc[i + 2] << 3) | (enc[i + 2] >>> 5)) & 255) ^ enc[i + 1] ^ (i + 3);
    enc[i + 3] = (~tmp + enc[i + 3]) & 255;
  }
  enc[enc.length - 1] ^= enc[enc.length - 2];
  let sum = 0;
  for (let i = 1; i < enc.length; i++) sum += enc[i];
  enc[0] = ((enc[0] ^ enc[1]) + sum) & 255;
  return enc;
}

function signedMetadataRequest(apiPath, queryValues = {}, payload = null) {
  const localId = () => String(1000000000000000n + BigInt("0x" + crypto.randomBytes(6).toString("hex")));
  const device = {
    ac: "wifi", channel: "update_64", aid: "8662", app_name: "novelread",
    version_code: "73532", version_name: "7.3.5.32", device_platform: "android", os: "android",
    ssmix: "a", device_type: "25053RT47C", device_brand: "Redmi", language: "zh", os_api: "36",
    os_version: "16", manifest_version_code: "73532", resolution: "1280*2772", dpi: "520",
    update_version_code: "73532", host_abi: "arm64-v8a", dragon_device_type: "phone", pv_player: "73532",
    compliance_status: "0", need_personal_recommend: "1", player_so_load: "1", is_android_pad_screen: "0",
    iid: localId(), device_id: localId()
  };
  const body = payload === null ? null : Buffer.from(JSON.stringify(payload));
  const bodyMd5 = body ? crypto.createHash("md5").update(body).digest() : Buffer.alloc(16);
  const khronos = Math.floor(Date.now() / 1000);
  const ticketBase = Date.now();
  const enc = s => encodeURIComponent(String(s)).replace(/[!'()]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
  let query = "", url = "", requestTicket = ticketBase;
  for (let n = 0; n < 128; n++) {
    requestTicket = ticketBase + n;
    query = Object.entries({ ...queryValues, ...device, ts: String(khronos), _rticket: String(requestTicket) })
      .map(([k, v]) => `${enc(k)}=${enc(v)}`).join("&");
    const iv = getIv(getIv(getIv(0x20230928, sm3(query)), bodyMd5), le32(khronos));
    const low = iv & 15;
    if (low - (((low * 171) >> 9) * 3) === 0) {
      url = `https://api5-normal-sinfonlineb.fqnovel.com${apiPath}?${query}`;
      break;
    }
  }
  const querySm3 = sm3(query);
  const queryBodyTs = hashF13Branch0(querySm3, bodyMd5, le32(khronos), khronos);
  const devProto = proto([
    [1,1,"sint"],[2,2,"sint"],[3,"8662"],[4,device.device_id],[5,PROCESS_NONCE],[6,"!noperm!"],
    [7,-888888,"sint"],[8,-888888,"sint"],[9,3,"sint"],[10,-888888,"sint"],[11,"!notset!"],
    [12,"Asia/Shanghai,8"],[13,"zh_CN"],[14,4,"sint"],[16,0,"float"],[17,0,"float"],[18,0,"float"],
    [19,0,"float"],[20,0,"float"],[21,0,"float"],[22,"16"],[23,41,"sint"],[24,36,"sint"],
    [25,PROCESS_STARTED,"sint"],[26,PROCESS_STARTED,"sint"],[27,PROCESS_STARTED,"sint"],[28,PROCESS_STARTED,"sint"],
    [29,-1,"sint"],[30,"25053RT47C"],[31,"Redmi"],[32,"25053RT47C"],[33,"25053RT47C"],[34,"Xiaomi"],
    [35,"Redmi"],[36,"Redmi"],[38,31,"sint"]
  ]);
  const env = proto([
    [1,110,"sint"],[2,146331399,"sint"],[3,146331396,"sint"],[5,7,"sint"],[6,"v04.06.04.03-bugfix"],
    [7,11001,"sint"],[12,devProto,"message"],
    [13,proto([[1,khronos,"sint"],[2,-2,"sint"],[4,200,"sint"]]),"message"],[14,device.version_name]
  ]);
  const msg = proto([
    [1,Buffer.from("f7e85ffad7d7dc3bd62ac87057cf6118","hex"),"bytes"],[2,3,"sint"],
    [3,crypto.randomBytes(4).readUInt32LE(),"sint"],[4,"8662"],[5,device.device_id],[6,"1588093228"],
    [7,device.version_name],[8,"v04.06.04-ml-android"],[9,67503104,"sint"],
    [10,Buffer.from("4001000000000000","hex"),"bytes"],[12,khronos,"sint"],[13,queryBodyTs,"bytes"],
    [14,querySm3.subarray(0,6),"bytes"],[15,proto([[1,111,"sint"],[2,10,"sint"],[3,694367,"sint"],[5,586952199,"sint"]]),"message"],
    [16,PROCESS_NONCE],[17,khronos,"sint"],[19,sm3(Buffer.concat([Buffer.from(query),bodyMd5,Buffer.from("none")])),"bytes"],
    [20,"none"],[21,312,"sint"],[23,env,"message"],
    [24,'{"cmr":16777216,"cmr2":16777216,"un_h":1879194040,"vpn":0,"kd":0,"fkd":3672518972,"pd":-1872573247,"dyn":"","do":0,"tk":true}']
  ]);
  const rand = crypto.randomBytes(4).readUInt32LE();
  const signKey = Buffer.from("8ebdfa3806ecc5cee79423e6029ed82540bc2218bb7eaef71cb691f7aa8aa2f5", "hex");
  const kHash = sm3(Buffer.concat([signKey, le32(rand), signKey]));
  const d1 = (rand >> 16) & 255;
  const seed = le32(~(((d1 << 11) | (rand >>> 24)) ^ (d1 >> 5) ^ d1));
  const transformed = Buffer.concat([Buffer.from("4001000000000000", "hex"), xmxor(msg, kHash)]).reverse();
  for (let i = 0; i < transformed.length; i++) transformed[i] ^= seed[(~i) & 3];
  const check = ((querySm3[0] & 63) << 14) | 0x18000001 | ((queryBodyTs[0] & 63) << 8);
  const packed = Buffer.concat([Buffer.from([0x35]), le32(crypto.randomBytes(4).readUInt32LE()), le32(check), transformed, Buffer.from([rand >> 16, rand >> 24])]);
  const encrypted = new AesV3(Buffer.from("f1593376766ea98d34f31b057a9d5be4", "hex"), khronos).encrypt(packed, Buffer.from("1fe109a4125283f418de9e051a969e12", "hex"));
  const ver = Buffer.from("03000000f7e85ffad7d7dc3bd62ac87057cf6118", "hex");
  const prefix = Buffer.alloc(20);
  for (let i = 0; i < 20; i += 4) prefix.writeUInt32LE(u32(ver.readUInt32LE(i) ^ khronos), i);
  const medusa = Buffer.concat([prefix, Buffer.from([rand & 255, (rand >> 8) & 255, 0, 1]), encrypted]).toString("base64");

  const hRand = crypto.randomBytes(4).readUInt32LE();
  const hAscii = Buffer.from(crypto.createHash("md5").update(Buffer.concat([le32(hRand), Buffer.from("8662")])).digest("hex"), "ascii");
  const hWords = Array.from({ length: 4 }, (_, i) => hAscii.readBigUInt64LE(i * 8));
  const hTab = [hWords[0]];
  let b0 = hWords.shift(), b8 = hWords.shift();
  for (let i = 0; i < 34; i++) {
    let x8 = BigInt.asUintN(64, ror64(b8, 8) + b0) ^ BigInt(i);
    hWords.push(x8);
    x8 = BigInt.asUintN(64, x8 ^ ror64(b0, 61));
    hTab.push(x8); b0 = x8; b8 = hWords.shift();
  }
  const hText = Buffer.from(`${khronos}-1588093228-8662`);
  const hPad = Buffer.alloc(Math.ceil((hText.length + 1) / 16) * 16, 16 - (hText.length % 16));
  hText.copy(hPad);
  const hOut = [];
  for (let at = 0; at < hPad.length; at += 16) {
    let a = hPad.readBigUInt64LE(at), b = hPad.readBigUInt64LE(at + 8);
    for (let i = 0; i < 34; i++) { b = BigInt.asUintN(64, hTab[i] ^ (a + ror64(b, 8))); a = BigInt.asUintN(64, b ^ ror64(a, 61)); }
    const blk = Buffer.alloc(16); blk.writeBigUInt64LE(a); blk.writeBigUInt64LE(b, 8); hOut.push(blk);
  }
  const helios = Buffer.concat([le32(hRand), ...hOut]).toString("base64");

  const gRand = crypto.randomBytes(2).readUInt16LE();
  const gIn = Buffer.concat([crypto.createHash("md5").update(query).digest().subarray(0, 4), body ? bodyMd5.subarray(0, 4) : Buffer.alloc(4), Buffer.alloc(4), le32(67503104), be32(khronos)]);
  const gKey = [0x4a, 0x40, 0x16, (gRand >> 8) & 255, 0x47, 0x6c, 0x01, gRand & 255];
  const s = Array.from({ length: 256 }, (_, i) => i);
  for (let i = 0, j = 0; i < 256; i++) { j = (j + s[i] + gKey[i % 8]) & 255; s[i] = s[j]; }
  const gOut = Buffer.alloc(gIn.length);
  for (let k = 0, i = 0, j = 0; k < gIn.length; k++) { i++; const x = s[i]; j += x; const y = s[j & 255]; s[i] = y; gOut[k] = gIn[k] ^ s[(y + y) & 255]; }
  const revBits = v => { let r = 0; for (let i = 0; i < 8; i++) r = (r << 1) | ((v >> i) & 1); return r; };
  for (let i = 0; i < gOut.length; i++) {
    const v = ((gOut[i] >> 4) | (gOut[i] << 4)) & 255;
    const nxt = i + 1 < gOut.length ? gOut[i + 1] : gOut[0];
    gOut[i] = (~(revBits((nxt ^ v) & 255) ^ 20)) & 255;
  }
  const gorgon = Buffer.concat([Buffer.from("8404", "hex"), Buffer.from([gRand & 255, (gRand >> 8) & 255, 0x40, 0x01]), gOut]).toString("hex");

  const headers = {
    "User-Agent": VIDEO_UA.replace("74332", "73532"),
    Accept: "application/json",
    "Accept-Encoding": "identity",
    "x-xs-from-web": "0",
    "sdk-version": "2",
    "x-ss-dp": "8662",
    "x-tt-store-region": "cn",
    "x-tt-store-region-src": "did",
    "x-ss-req-ticket": String(requestTicket),
    "x-khronos": String(khronos),
    "x-gorgon": gorgon,
    "x-ladon": be32(khronos).toString("base64"),
    "x-argus": le32(khronos).toString("base64"),
    "x-helios": helios,
    "x-medusa": medusa,
    "x-tt-dt": ""
  };
  if (body) {
    headers["Content-Type"] = "application/json; charset=utf-8";
    headers["x-ss-stub"] = bodyMd5.toString("hex").toUpperCase();
  }
  return { url, body, headers };
}

// ---------- openhongguo WASM Client ----------
async function fetchTransport(req) {
  const res = await fetch(req.url, {
    method: req.method || "GET",
    headers: req.headers,
    body: req.body && req.body.length ? Buffer.from(req.body) : undefined,
    redirect: "follow",
    signal: AbortSignal.timeout(15000)
  });
  const headers = {};
  const cookies = {};
  for (const [k, v] of res.headers.entries()) {
    const lower = k.toLowerCase();
    if (lower === "set-cookie") {
      const pair = v.split(";", 1)[0];
      const idx = pair.indexOf("=");
      if (idx > 0) cookies[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
    } else if (lower !== "content-encoding") {
      headers[lower] = v;
    }
  }
  return { status: res.status, headers, cookies, body: new Uint8Array(await res.arrayBuffer()) };
}

let ohgPromise = null;
export function getOhgClient() {
  if (!ohgPromise) {
    ohgPromise = createClient({
      profile: PROFILE_PATH ? fileProfileStore(PROFILE_PATH) : memoryProfileStore(),
      transport: fetchTransport,
      retryAttempts: 2,
      deviceResets: 1,
      timeoutMs: 15000
    }).catch(err => {
      ohgPromise = null;
      throw err;
    });
  }
  return ohgPromise;
}

// ---------- Optional Unicorn Python SDK Session (available in GitHub Actions Worker & local Linux) ----------
function findSdkPython() {
  const candidates = [
    process.env.HONGGUO_SDK_PYTHON,
    path.resolve(__dirname, "../../honggou/sdk-venv/bin/python"),
    "python3"
  ].filter(Boolean);
  for (const bin of candidates) {
    if (bin === "python3" || fs.existsSync(bin)) return bin;
  }
  return null;
}

class SdkSession {
  constructor() {
    this.child = null;
    this.buffer = "";
    this.nextId = 1;
    this.pending = new Map();
    this.queue = Promise.resolve();
    this.cache = new Map();
    this.unavailable = false;
  }
  _reset(reason = "SDK helper exited") {
    if (this.child && !this.child.killed) {
      try { this.child.kill("SIGTERM"); } catch {}
    }
    this.child = null;
    this.buffer = "";
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
    }
    this.pending.clear();
  }
  _ensureChild() {
    if (this.unavailable || !fs.existsSync(SDK_SCRIPT)) {
      throw new Error("SDK helper unavailable in this runtime");
    }
    if (this.child && !this.child.killed && this.child.exitCode === null) return this.child;
    const py = findSdkPython();
    if (!py) {
      this.unavailable = true;
      throw new Error("Python SDK helper not found");
    }
    fs.mkdirSync(SDK_CACHE_DIR, { recursive: true });
    const proc = spawn(py, [SDK_SCRIPT, "--serve", "--cache", SDK_CACHE_DIR], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env }
    });
    this.child = proc;
    let stderrTail = "";
    proc.stdout.on("data", chunk => {
      this.buffer += chunk.toString("utf8");
      for (;;) {
        const nl = this.buffer.indexOf("\n");
        if (nl < 0) break;
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line);
          const entry = this.pending.get(msg.id);
          if (!entry) continue;
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.ok && msg.model) entry.resolve({ model: msg.model, userAgent: msg.userAgent || VIDEO_UA });
          else entry.reject(new Error(msg.error || "SDK playback failed"));
        } catch (err) {
          this._reset(`Invalid SDK JSON: ${err.message}`);
          break;
        }
      }
    });
    proc.stderr.on("data", chunk => {
      stderrTail = (stderrTail + chunk.toString("utf8")).slice(-1024);
      if (/ModuleNotFoundError.*unicorn/i.test(stderrTail)) this.unavailable = true;
    });
    proc.on("error", err => {
      if (err.code === "ENOENT") this.unavailable = true;
      if (this.child === proc) this._reset(err.message);
    });
    proc.on("close", code => {
      if (this.child === proc) this._reset(`SDK exited (${code})`);
    });
    return proc;
  }
  resolve(vid, contentType = "1004") {
    const key = `${contentType}:${vid}`;
    const cached = this.cache.get(key);
    if (cached && cached.expires > Date.now()) return Promise.resolve(cached.value);
    const run = this.queue.then(
      () =>
        new Promise((resolve, reject) => {
          const proc = this._ensureChild();
          const id = this.nextId++;
          const timer = setTimeout(() => {
            this.pending.delete(id);
            this._reset("SDK timeout");
            reject(new Error("SDK timeout"));
          }, 45000);
          this.pending.set(id, {
            timer,
            resolve: val => {
              this.cache.set(key, { value: val, expires: Date.now() + 90_000 });
              if (this.cache.size > 128) this.cache.delete(this.cache.keys().next().value);
              resolve(val);
            },
            reject
          });
          proc.stdin.write(JSON.stringify({ id, video: String(vid), contentType: String(contentType) }) + "\n");
        })
    );
    this.queue = run.catch(() => {});
    return run;
  }
  close() { this._reset("shutdown"); }
}
export const sdkSession = new SdkSession();

// ---------- Spade Key & URL Decryption ----------
export function deriveContentKey(spadeA) {
  const s = String(spadeA || "").trim().replace(/-/g, "+").replace(/_/g, "/");
  const raw = Buffer.from(s, "base64");
  if (raw.length < 3) throw new Error("spade_a too short");
  let v8 = raw.length - (raw[0] ^ raw[1] ^ raw[2]) + 47;
  v8 = Math.min(v8, raw.length - 1);
  if (v8 < 33) throw new Error("spade_a key length invalid");
  const work = Buffer.from(raw.subarray(1, 1 + v8));
  let a = 85, b = 246;
  for (let i = 0; i < v8; i++) {
    const old = work[i], prev = i & 1 ? a : b;
    if (i & 1) a = old; else b = old;
    const pop = i.toString(2).split("1").length - 1;
    work[i] = (-21 - pop + (prev ^ old)) & 255;
  }
  const hex = work.subarray(1, 33).toString("ascii");
  if (!/^[0-9a-f]{32}$/i.test(hex)) throw new Error("Invalid derived AES key");
  return Buffer.from(hex, "hex");
}

export function decryptSpadeUrl(encoded, seedBuf) {
  const s = String(encoded || "").trim();
  if (!s) return "";
  if (/^https?:\/\//i.test(s)) return s;
  const raw = Buffer.from(s, "base64");
  if (raw.length < 5 || raw[0] !== 0xa8 || raw[2] !== 0x01 || raw[3] !== 0x00) {
    throw new Error("Invalid spade URL header");
  }
  const cipherLen = Math.floor((raw.length - 4) / 16) * 16;
  const h1 = crypto.createHash("sha512").update(seedBuf).digest();
  const h2 = crypto.createHash("sha512").update(Buffer.concat([h1, KDF_SALT])).digest();
  const decipher = crypto.createDecipheriv("aes-128-cbc", h2.subarray(0, 16), h2.subarray(16, 32));
  decipher.setAutoPadding(false);
  let plain = Buffer.concat([decipher.update(raw.subarray(4, 4 + cipherLen)), decipher.final()]);
  if (plain.length) {
    const pad = plain[plain.length - 1];
    if (pad >= 1 && pad <= 16 && pad <= plain.length) plain = plain.subarray(0, plain.length - pad);
  }
  while (plain.length && plain[plain.length - 1] === 0) plain = plain.subarray(0, plain.length - 1);
  return plain.toString("utf8");
}

function cleanMediaUrl(raw) {
  return String(raw || "")
    .replace(/\\u002F/g, "/")
    .replace(/\\\//g, "/")
    .replace(/\\u0026/g, "&")
    .replace(/&amp;/g, "&")
    .replace(/([?&])Range=[^&]*/gi, "$1")
    .replace(/[?&]$/, "");
}

function extractBestStream(info, userAgent) {
  const list = Object.values(info?.video_list || {}).filter(
    item => item && (item.main_url || item.backup_url || item.backup_url_1 || Array.isArray(item.backup_url_list))
  );
  const seed = info?.key_seed ? Buffer.from(info.key_seed, "base64") : null;
  const scored = [];
  for (const item of list) {
    const codec = String(item.codec_type || item.video_meta?.codec_type || "").toLowerCase();
    const codecRank = ["h264", "avc", "avc1"].includes(codec)
      ? 0
      : ["hevc", "h265", "hvc1", "hev1", "bytevc1"].includes(codec)
        ? 1
        : 9;
    if (codecRank >= 9) continue;
    const meta = item.video_meta || {};
    const dims = [
      [item.vwidth, item.vheight], [item.width, item.height],
      [meta.vwidth, meta.vheight], [meta.width, meta.height]
    ].map(p => p.map(Number)).find(p => p[0] > 0 && p[1] > 0) || [0, 0];
    const shortSide = dims[0] && dims[1] ? Math.min(dims[0], dims[1]) : 0;
    const pixels = dims[0] * dims[1];
    const bitrate = Number(item.bitrate || meta.bitrate || meta.real_bitrate || 0) || 0;
    const spade = item.spade_a || item.encrypt_info?.spade_a || null;
    let contentKeyHex = null;
    if (spade) {
      try { contentKeyHex = deriveContentKey(spade).toString("hex"); } catch { continue; }
    }
    const candidates = [
      item.main_url, item.backup_url, item.backup_url_1,
      ...(Array.isArray(item.backup_url_list) ? item.backup_url_list : [])
    ].filter(u => typeof u === "string" && u);
    let url = "";
    for (const c of candidates) {
      try {
        const decoded = seed ? decryptSpadeUrl(c, seed) : cleanMediaUrl(c);
        const parsed = new URL(decoded);
        if (["https:", "http:"].includes(parsed.protocol)) { url = parsed.href; break; }
      } catch {}
    }
    if (!url) continue;
    scored.push({
      url,
      contentKeyHex,
      codec: codec === "bytevc1" ? "hevc" : codec || "h264",
      codecRank,
      width: dims[0],
      height: dims[1],
      shortSide,
      pixels,
      bitrate,
      quality: shortSide ? `${shortSide}p` : "HD",
      userAgent: userAgent || VIDEO_UA,
      source: "sdk"
    });
  }
  scored.sort(
    (a, b) => b.shortSide - a.shortSide || b.pixels - a.pixels || b.bitrate - a.bitrate || a.codecRank - b.codecRank
  );
  return scored[0] || null;
}

async function fetchFallbackModel(fallbackApi, codec = "", forceCodec = "") {
  let raw = "";
  if (typeof fallbackApi === "string") raw = fallbackApi;
  else if (Array.isArray(fallbackApi)) raw = String(fallbackApi[0] || "");
  else if (fallbackApi && typeof fallbackApi === "object") raw = String(fallbackApi.fallback_api || "");
  if (!raw) return null;
  const target = new URL(raw);
  if (codec) target.searchParams.set("codec_type", codec);
  if (forceCodec) target.searchParams.set("force_codec", forceCodec);
  const res = await fetch(target.href, {
    headers: { "User-Agent": VIDEO_UA, Accept: "application/json" },
    signal: AbortSignal.timeout(12000)
  });
  if (!res.ok) return null;
  const data = await res.json();
  return data?.video_info?.data || data?.data || null;
}

const webTokensCache = new Map();
async function fetchWebFallback(vid, sid, epIndex) {
  let itemId = String(vid);
  if (sid && epIndex >= 1) {
    let tokens = webTokensCache.get(String(sid));
    if (!tokens || tokens.expires < Date.now()) {
      const htmlRes = await fetch(`${SITE_ORIGIN}/player/${encodeURIComponent(sid)}`, {
        headers: { "User-Agent": WEB_UA, Referer: `${SITE_ORIGIN}/` },
        signal: AbortSignal.timeout(8000)
      });
      if (htmlRes.ok) {
        const html = await htmlRes.text();
        const m = html.match(/"vid_list"\s*:\s*\[([^\]]+)\]/);
        if (m) {
          tokens = { list: [...m[1].matchAll(/"([^"]+)"/g)].map(x => x[1]), expires: Date.now() + 300_000 };
          webTokensCache.set(String(sid), tokens);
        }
      }
    }
    const tok = tokens?.list?.[epIndex - 1];
    if (tok && /^v\d+_[A-Za-z0-9_-]{8,128}$/.test(tok)) itemId = tok;
  }
  const res = await fetch(`${SITE_ORIGIN}/api/video/protected/fallback-play-info`, {
    method: "POST",
    headers: { "User-Agent": WEB_UA, Accept: "application/json", "Content-Type": "application/json", Referer: `${SITE_ORIGIN}/` },
    body: JSON.stringify({ item_id: itemId }),
    signal: AbortSignal.timeout(8000)
  });
  if (!res.ok) return null;
  const payload = await res.json();
  if (!payload?.main_url) return null;
  return {
    url: cleanMediaUrl(payload.main_url),
    contentKeyHex: null,
    codec: "h264",
    width: 360,
    height: 640,
    shortSide: 360,
    quality: "360p (Web)",
    userAgent: WEB_UA,
    referer: `${SITE_ORIGIN}/`,
    source: "web"
  };
}

export async function resolveHongguoEpisodeStream(seriesId, vid, { epIndex = 0, contentType = "1004" } = {}) {
  // 1. Local/Worker Unicorn ARM64 SDK Helper (Highest Quality 1080p/720p for ALL episodes)
  if (!sdkSession.unavailable && fs.existsSync(SDK_SCRIPT)) {
    try {
      const { model, userAgent } = await sdkSession.resolve(String(vid), contentType);
      let best = extractBestStream(model, userAgent);
      if (!best && model?.fallback_api) {
        for (const [c, fc] of [["", ""], ["1", ""], ["0", "h264"]]) {
          const fb = await fetchFallbackModel(model.fallback_api, c, fc);
          if (fb) { best = extractBestStream(fb, userAgent); if (best) break; }
        }
      }
      if (best) return best;
    } catch {}
  }

  // 2. Pure-WASM openhongguo.resolvePlayback (runs natively on Vercel Node.js)
  try {
    const client = await getOhgClient();
    const res = await client.resolvePlayback(String(vid));
    const streams = (res?.playback?.streams || []).filter(s => s && (s.url || s.backup_url) && !s.dash && !s.hls);
    if (streams.length) {
      const key = res?.contentKey?.key || null;
      const scored = streams
        .map(s => {
          const codec = String(s.codec || "").toLowerCase();
          const codecRank = ["h264", "avc", "avc1"].includes(codec) ? 0 : ["hevc", "h265", "hvc1", "hev1", "bytevc1"].includes(codec) ? 1 : 9;
          const w = Number(s.width) || 0, h = Number(s.height) || 0;
          return { s, codec, codecRank, shortSide: w && h ? Math.min(w, h) : 0, pixels: w * h, w, h };
        })
        .filter(x => x.codecRank < 9)
        .sort((a, b) => b.shortSide - a.shortSide || b.pixels - a.pixels || a.codecRank - b.codecRank);
      if (scored[0]) {
        const top = scored[0];
        return {
          url: cleanMediaUrl(top.s.url || top.s.backup_url),
          contentKeyHex: key,
          codec: top.codec === "bytevc1" ? "hevc" : top.codec || "h264",
          width: top.w,
          height: top.h,
          shortSide: top.shortSide,
          quality: top.shortSide ? `${top.shortSide}p` : "HD",
          userAgent: "okhttp/4.12.0",
          source: "openhongguo"
        };
      }
    }
  } catch {}

  // 3. Official Web Public Fallback
  try {
    const web = await fetchWebFallback(vid, seriesId, epIndex);
    if (web) return web;
  } catch {}

  throw new Error(
    "Tập phim này yêu cầu Unicorn SDK (1080p HD). Hãy bấm 'Tải ngầm lên Drive (Chạy ngay cả khi tắt tab)' để Worker tự động tải & giải mã 1080p lên Google Drive."
  );
}

// ---------- Pure-JS CENC-AES-128-CTR MP4 Decryptor + moov Rebuilder ----------
function aes128EcbEncrypt(key16, data) {
  const cipher = crypto.createCipheriv("aes-128-ecb", key16, null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(data), cipher.final()]);
}

function decryptSample(key, nonce, cipherBuf) {
  if (!cipherBuf || !cipherBuf.length) return Buffer.alloc(0);
  const nblocks = Math.ceil(cipherBuf.length / 16);
  const full = Buffer.alloc(nblocks * 16);
  for (let k = 0; k < nblocks; k++) {
    nonce.copy(full, k * 16, 0, 8);
    full.writeBigUInt64BE(BigInt(k), k * 16 + 8);
  }
  const ks = aes128EcbEncrypt(key, full);
  const plain = Buffer.alloc(cipherBuf.length);
  for (let i = 0; i < cipherBuf.length; i++) plain[i] = cipherBuf[i] ^ ks[i];
  return plain;
}

function parseBoxes(data, start, end) {
  const boxes = [];
  let off = start;
  while (off + 8 <= end) {
    let size = data.readUInt32BE(off);
    const typ = data.subarray(off + 4, off + 8).toString("latin1");
    let hdr = 8;
    if (size === 1) {
      if (off + 16 > end) break;
      size = Number(data.readBigUInt64BE(off + 8));
      hdr = 16;
    } else if (size === 0) size = end - off;
    if (size < hdr || off + size > end) break;
    const children = ["moov", "trak", "mdia", "minf", "stbl", "edts", "dinf", "udta", "meta"].includes(typ)
      ? parseBoxes(data, off + hdr, off + size)
      : null;
    boxes.push({ typ, off, size, hdr, children });
    off += size;
  }
  return boxes;
}

function rebuildMoov(data, moovOff, moovSize, top) {
  const moovBox = top.find(b => b.typ === "moov");
  if (!moovBox) throw new Error("No moov box");
  const clone = b => ({ typ: b.typ, off: b.off, size: b.size, hdr: b.hdr, children: b.children ? b.children.map(clone) : null });
  const prune = b => {
    if (!b.children) return b;
    b.children = b.children.filter(c => !["senc", "saio", "saiz", "sgpd", "sbgp"].includes(c.typ)).map(prune);
    return b;
  };
  const tree = prune(clone(moovBox));
  function* walk(b) { for (const c of b.children || []) { yield c; yield* walk(c); } }
  const patches = {};
  for (const b of walk(tree)) {
    if (b.typ === "stsd") {
      const content = b.off + 8, count = data.readUInt32BE(content + 4);
      let p = content + 8;
      const entries = [];
      for (let i = 0; i < count; i++) {
        const esize = data.readUInt32BE(p);
        const etyp = data.subarray(p + 4, p + 8).toString("latin1");
        if (etyp === "encv" || etyp === "enca") {
          const hdrSize = etyp === "encv" ? 78 : 28;
          const children = parseBoxes(data, p + 8 + hdrSize, p + esize);
          let newType = "mp4a";
          if (etyp === "encv") {
            const sinf = children.find(c => c.typ === "sinf");
            const frma = sinf && parseBoxes(data, sinf.off + sinf.hdr, sinf.off + sinf.size).find(c => c.typ === "frma");
            const orig = frma && frma.size === frma.hdr + 4 ? data.toString("latin1", frma.off + frma.hdr, frma.off + frma.hdr + 4) : null;
            newType = orig || (children.some(c => c.typ === "hvcC") ? "hvc1" : "avc1");
          }
          const entry = Buffer.alloc(8 + hdrSize);
          entry.write(newType, 4, 4, "latin1");
          data.copy(entry, 8, p + 8, p + 8 + hdrSize);
          const extra = Buffer.concat(children.filter(c => c.typ !== "sinf").map(c => data.subarray(c.off, c.off + c.size)));
          const full = Buffer.concat([entry, extra]);
          full.writeUInt32BE(full.length, 0);
          entries.push(full);
        } else entries.push(data.subarray(p, p + esize));
        p += esize;
      }
      const stsdHdr = Buffer.alloc(16);
      data.copy(stsdHdr, 0, b.off, content + 8);
      stsdHdr.writeUInt32BE(entries.length, 12);
      const fullStsd = Buffer.concat([stsdHdr, ...entries]);
      fullStsd.writeUInt32BE(fullStsd.length, 0);
      patches[b.off] = fullStsd;
    }
  }
  const serialize = b => {
    if (!b.children) return patches[b.off] || data.subarray(b.off, b.off + b.size);
    const body = Buffer.concat(b.children.map(serialize));
    const hdrb = Buffer.alloc(b.hdr);
    data.copy(hdrb, 0, b.off, b.off + b.hdr);
    if (b.hdr === 8) hdrb.writeUInt32BE(8 + body.length, 0);
    else { hdrb.writeUInt32BE(1, 0); hdrb.writeBigUInt64BE(BigInt(16 + body.length), 8); }
    return Buffer.concat([hdrb, body]);
  };
  const first = serialize(tree);
  const delta = moovSize - first.length;
  for (const b of walk(tree)) {
    if (b.typ === "stco") {
      const nc = data.readUInt32BE(b.off + 12);
      for (let i = 0; i < nc; i++) {
        const v = data.readUInt32BE(b.off + 16 + i * 4);
        if (v >= moovOff + moovSize) data.writeUInt32BE(v - delta, b.off + 16 + i * 4);
      }
    }
  }
  return serialize(tree);
}

export function decryptMp4Buffer(data, keyHex) {
  const key = Buffer.isBuffer(keyHex) ? keyHex : Buffer.from(keyHex, "hex");
  const total = data.length;
  const top = parseBoxes(data, 0, total);
  const moov = top.find(b => b.typ === "moov");
  if (!moov) return data;
  const getBox = (boxes, typ) => (boxes || []).find(b => b.typ === typ);
  function* walk(boxes) { for (const b of boxes) { if (b.children) yield* walk(b.children); yield b; } }
  const stbls = Array.from(walk(top)).filter(b => b.typ === "stbl");
  let hasSenc = false;
  for (const stbl of stbls) {
    const stsz = getBox(stbl.children, "stsz"), stco = getBox(stbl.children, "stco"), stsc = getBox(stbl.children, "stsc"), senc = getBox(stbl.children, "senc");
    if (!stsz || !stco || !stsc || !senc) continue;
    hasSenc = true;
    const ss = data.readUInt32BE(stsz.off + 12), n = data.readUInt32BE(stsz.off + 16);
    const sizes = ss === 0 ? Array.from({ length: n }, (_, i) => data.readUInt32BE(stsz.off + 20 + i * 4)) : new Array(n).fill(ss);
    const nc = data.readUInt32BE(stco.off + 12);
    const chunkOffs = Array.from({ length: nc }, (_, i) => data.readUInt32BE(stco.off + 16 + i * 4));
    const ns = data.readUInt32BE(stsc.off + 12);
    const stscTab = Array.from({ length: ns }, (_, i) => [data.readUInt32BE(stsc.off + 16 + i * 12), data.readUInt32BE(stsc.off + 20 + i * 12)]);
    const sc = data.readUInt32BE(senc.off + 12);
    const ivs = Array.from({ length: sc }, (_, i) => data.subarray(senc.off + 16 + i * 8, senc.off + 24 + i * 8));
    const chunkSpc = {};
    for (let i = 0; i < stscTab.length; i++) {
      const [fc, spc] = stscTab[i], nxt = i + 1 < stscTab.length ? stscTab[i + 1][0] : nc + 1;
      for (let ci = fc - 1; ci < nxt - 1; ci++) chunkSpc[ci] = spc;
    }
    let si = 0;
    for (let ci = 0; ci < nc; ci++) {
      let off = chunkOffs[ci];
      const spc = chunkSpc[ci] || 1;
      for (let s = 0; s < spc && si < n; s++, si++) {
        const sz = sizes[si];
        if (si < ivs.length && off + sz <= total) {
          decryptSample(key, ivs[si].subarray(0, 8), data.subarray(off, off + sz)).copy(data, off);
        }
        off += sz;
      }
    }
  }
  if (!hasSenc) return data;
  const newMoov = rebuildMoov(data, moov.off, moov.size, top);
  const out = [];
  let off = 0;
  while (off + 8 <= total) {
    let size = data.readUInt32BE(off);
    const typ = data.subarray(off + 4, off + 8).toString("latin1");
    let hdr = 8;
    if (size === 1) { size = Number(data.readBigUInt64BE(off + 8)); hdr = 16; }
    else if (size === 0) size = total - off;
    if (size < hdr || off + size > total) break;
    out.push(typ === "moov" ? newMoov : data.subarray(off, off + size));
    off += size;
  }
  return Buffer.concat(out);
}

export async function downloadAndDecryptHongguoMp4(streamInfo, signal = null) {
  const headers = { "User-Agent": streamInfo.userAgent || VIDEO_UA };
  if (streamInfo.referer) headers.Referer = streamInfo.referer;
  const res = await fetch(streamInfo.url, { headers, signal: signal || AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`CDN Hongguo HTTP ${res.status}`);
  let buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error("CDN trả về video rỗng");
  if (streamInfo.contentKeyHex) buf = decryptMp4Buffer(buf, streamInfo.contentKeyHex);
  return buf;
}

// ---------- Catalog, Filter, Ranking, Search, Playlist ----------
function normalizeMovie(item, extra = {}) {
  const id = String(item.id || item.series_id || "");
  return {
    id,
    source: "hongguo",
    platform: "hongguo",
    title: String(item.title || item.series_title || item.series_name || `Phim Hongguo #${id}`),
    poster: normalizeHongguoCover(item.cover_url || item.cover || item.series_cover || ""),
    description: String(item.description || item.video_desc || item.series_intro || ""),
    genres: Array.isArray(item.tags) ? item.tags.slice(0, 4).join(" · ") : "",
    episodeCount: Number(item.episode_count || item.episode_cnt || 0) || null,
    viewCount: null,
    heatScore: null,
    ...extra
  };
}

let filterPanelCache = null;
const catalogCache = new Map();

function readCatalogCache(key) {
  const hit = catalogCache.get(key);
  if (hit && hit.expires > Date.now()) return hit.data;
  catalogCache.delete(key);
  return null;
}
function writeCatalogCache(key, data, ttlMs = 120_000) {
  catalogCache.set(key, { data, expires: Date.now() + ttlMs });
  if (catalogCache.size > 64) catalogCache.delete(catalogCache.keys().next().value);
}

async function fetchLandpagePureJs({ filters = {}, offset = 0, sessionId = "", needPanel = false } = {}) {
  const genre = String(filters.genre || "");
  const reqScene = genre === "comic_series" ? "comic_series" : genre === "ai_series" ? "ai_series" : "default";
  const off = Number(offset) > 0 ? Number(offset) : 0;
  const body = {
    filter_ids: "",
    req_scene: reqScene,
    offset: off,
    need_selector_panel: Boolean(needPanel),
    limit: 18,
    select_items: {
      genre: genre ? [genre] : [],
      sort: filters.sort ? [String(filters.sort)] : [],
      category_dim_theme: filters.category_dim_theme ? [String(filters.category_dim_theme)] : [],
      category_dim_role: filters.category_dim_role ? [String(filters.category_dim_role)] : [],
      category_dim_epoch: filters.category_dim_epoch ? [String(filters.category_dim_epoch)] : [],
      gender: filters.gender !== undefined && filters.gender !== "" ? [String(filters.gender)] : [],
      online_time: filters.online_time ? [String(filters.online_time)] : [],
      creation_status: []
    },
    session_id: String(sessionId || ""),
    req_type: off === 0 ? "default" : "only_content",
    client_req_type: 3
  };
  const signed = signedMetadataRequest("/reading/distribution/category/landpage/v/", {}, body);
  const res = await fetch(signed.url, {
    method: "POST",
    headers: signed.headers,
    body: signed.body,
    signal: AbortSignal.timeout(12000)
  });
  if (!res.ok) throw new Error(`Hongguo landpage HTTP ${res.status}`);
  const rawText = await res.text();
  const safeJson = rawText.replace(/("(?:series_id|vid)"\s*:\s*)(-?\d{16,})(?=\s*[,}\]])/g, '$1"$2"');
  const payload = JSON.parse(safeJson);
  if (Number(payload?.code) !== 0) throw new Error("Danh mục Hongguo tạm không khả dụng");
  return payload.data || {};
}

export async function getHongguoFilters() {
  if (filterPanelCache && filterPanelCache.expires > Date.now()) return filterPanelCache.data;
  // Pure-JS landpage request: zero WASM cold start, zero device_register round-trip!
  const data = await fetchLandpagePureJs({ filters: { genre: "short_play" }, needPanel: true });
  const rows = Array.isArray(data.selector_rows) ? data.selector_rows : [];
  const dims = rows.map(row => {
    const key = String(row.type || "");
    const meta = DIM_LABELS_VI[key] || { label: row.name || key, all: row.name || key };
    const opts = [];
    for (const item of row.items || []) {
      const val = String(item?.selector_item_id || "");
      const name = String(item?.show_name || "").trim();
      if (!val || !name || val === "all" || name.startsWith("全部")) continue;
      opts.push({ value: val, label: translateOption(name), rawName: name });
    }
    return { key, label: meta.label, allLabel: meta.all, options: opts };
  }).filter(d => d.key && d.options.length);
  filterPanelCache = { data: dims, expires: Date.now() + 10 * 60_000 };
  return dims;
}

export async function discoverHongguoLibrary({
  feed = "discover",
  cursor = "",
  content = "",
  board = "",
  filters = {},
  offset = 0,
  sessionId = "",
  query = ""
} = {}) {
  // Fast pure-JS paths (zero WASM load, zero device_register) for discover, new, filter, rank!
  if (feed === "discover" || feed === "new" || feed === "filter") {
    const effectiveFilters =
      feed === "discover"
        ? { genre: "short_play", sort: "hot_score" }
        : feed === "new"
          ? { genre: "short_play", sort: "online_time", online_time: "days_7" }
          : filters;
    const cacheKey = `${feed}:${JSON.stringify(effectiveFilters)}:${offset}:${sessionId}`;
    const cached = readCatalogCache(cacheKey);
    if (cached) return cached;

    const data = await fetchLandpagePureJs({ filters: effectiveFilters, offset, sessionId, needPanel: false });
    const seen = new Set();
    const movies = [];
    for (const v of data.video_data || []) {
      const id = String(v?.series_id || "");
      if (!/^\d{6,30}$/.test(id) || seen.has(id)) continue;
      seen.add(id);
      movies.push(
        normalizeMovie({
          ...v,
          tags: Array.isArray(v.sub_title_list) ? v.sub_title_list.map(t => t?.content).filter(Boolean) : []
        })
      );
    }
    const result = {
      movies,
      hasMore: data.has_more === true,
      nextOffset: Number(data.next_offset || Number(offset || 0) + movies.length),
      sessionId: String(data.session_id || sessionId || ""),
      nextCursor: String(data.next_offset || "")
    };
    writeCatalogCache(cacheKey, result);
    return result;
  }

  if (feed === "rank") {
    const selContent = content || "all";
    const selBoard = board || (selContent === "all" ? "ranklist_hot_play_sc" : "");
    const off = Number(offset || cursor || 0) || 0;
    const cacheKey = `rank:${selContent}:${selBoard}:${off}:${sessionId}`;
    const cached = readCatalogCache(cacheKey);
    if (cached) return cached;

    const signed = signedMetadataRequest(
      "/reading/bookapi/bookmall/cell/change/v",
      {
        tab_type: off === 0 ? "26" : "18",
        client_req_type: "2",
        client_template: "2",
        background_selected_items: "",
        category_id: "0",
        limit: "20",
        cell_sub_id: "0",
        gender: "2",
        cell_id: "7470092475068071998",
        selected_items: selContent,
        sub_selected_items: selBoard,
        panel_selected_items: "",
        offset: String(off),
        session_id: String(sessionId || ""),
        filter_ids: "",
        unlimited_selector_change_type: "0"
      },
      null
    );
    const res = await fetch(signed.url, { method: "GET", headers: signed.headers, signal: AbortSignal.timeout(12000) });
    if (!res.ok) throw new Error(`Hongguo rank HTTP ${res.status}`);
    const rawText = await res.text();
    const safeJson = rawText.replace(/("(?:series_id|vid)"\s*:\s*)(-?\d{16,})(?=\s*[,}\]])/g, '$1"$2"');
    const payload = JSON.parse(safeJson);
    if (Number(payload?.code) !== 0) throw new Error("Bảng xếp hạng Hongguo tạm không khả dụng");
    const cv = payload.data?.cell_view || {};
    const outer = cv.cell_selector?.outer_row?.items || [];
    const contents = outer.map(g => ({
      id: String(g.selector_item_id || ""),
      label: RANK_CONTENT_VI[g.selector_item_id] || g.show_name || g.selector_item_id,
      selected: g.is_selected === true,
      boards: (g.sub_cell_selector?.outer_row?.items || []).map(b => ({
        id: String(b.selector_item_id || ""),
        label: RANK_BOARD_VI[b.show_name] || b.show_name || b.selector_item_id,
        selected: b.is_selected === true
      }))
    }));
    const rows = (cv.cell_data || []).flatMap(c =>
      Array.isArray(c?.video_data) ? c.video_data : c?.video_data ? [c.video_data] : []
    );
    const seen = new Set();
    const movies = [];
    for (let i = 0; i < rows.length; i++) {
      const v = rows[i];
      const id = String(v?.series_id || "");
      if (!/^\d{6,30}$/.test(id) || seen.has(id)) continue;
      seen.add(id);
      movies.push(
        normalizeMovie(
          {
            ...v,
            tags: Array.isArray(v.sub_title_list) ? v.sub_title_list.map(t => t?.content).filter(Boolean) : []
          },
          {
            rankNumber: off + movies.length + 1,
            scoreText: translateScore(v.score_text || v.hot_text || "")
          }
        )
      );
    }
    const result = {
      movies,
      contents,
      content: selContent,
      board: selBoard || contents.find(c => c.id === selContent)?.boards?.[0]?.id || "",
      hasMore: cv.has_more === true,
      nextOffset: Number(cv.next_offset || off + movies.length),
      sessionId: String(cv.session_id || sessionId || ""),
      nextCursor: String(cv.next_offset || "")
    };
    writeCatalogCache(cacheKey, result);
    return result;
  }

  // Search uses openhongguo WASM (lazy loaded only when user searches)
  const client = await getOhgClient();
  const q = String(query || "").trim();
  if (!q) return { movies: [], hasMore: false, nextCursor: "" };
  const res = await client.search(q, cursor ? { cursor } : {});
  return {
    movies: (res?.items || []).map(x => normalizeMovie(x)).filter(x => /^\d{6,30}$/.test(x.id)),
    hasMore: Boolean(res?.has_more),
    nextCursor: res?.cursor || ""
  };
}

const playlistCache = new Map();
export async function getHongguoSeriesPlaylist(rawId, { refresh = false } = {}) {
  const sid = validHongguoId(rawId);
  if (!sid) throw new Error("Series ID Hongguo không hợp lệ");
  const cached = !refresh && playlistCache.get(sid);
  if (cached && Date.now() - cached.time < 120_000) return cached.value;

  const client = await getOhgClient();
  const batch = await client.getSeriesBatch([sid]);
  const detail = Array.isArray(batch) ? batch[0] : null;
  if (!detail?.series || !Array.isArray(detail.episodes)) {
    throw new Error("Không tìm thấy phim Hongguo ID " + sid);
  }
  const series = normalizeMovie(detail.series, { episodeCount: detail.episodes.length });
  const episodes = detail.episodes
    .map((ep, idx) => ({
      id: String(ep.id || ep.vid || ""),
      seriesId: sid,
      number: Number(ep.number) > 0 ? Number(ep.number) : idx + 1,
      title: ep.title || `Tập ${Number(ep.number) > 0 ? ep.number : idx + 1}`,
      contentType: String(ep.content_type || "1004"),
      locked: false
    }))
    .filter(ep => /^\d{6,30}$/.test(ep.id))
    .sort((a, b) => a.number - b.number);

  const result = { id: sid, source: "hongguo", series, episodes };
  playlistCache.set(sid, { time: Date.now(), value: result });
  if (playlistCache.size > 64) playlistCache.delete(playlistCache.keys().next().value);
  return result;
}
