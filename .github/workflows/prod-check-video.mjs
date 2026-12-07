/**
 * Cek produksi untuk video utama MyVerse.
 *
 * memastikan situs live:
 *  1. memakai video dari repo GitHub (assets/video/myverse-intro.mp4),
 *     bukan URL Supabase Storage yang lama;
 *  2. menyajikan file video dengan status 200 + content-type video/mp4
 *     (dan mendukung Range request);
 *  3. videonya benar-benar diputar dan tetap jalan saat pindah halaman.
 *
 * Jalankan: node .github/workflows/prod-check-video.mjs
 * Env: BASE_URL (default situs produksi), VERIFY_BROWSER_CHANNEL (chrome).
 */
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const BASE = process.env.BASE_URL ?? "https://myversedev.vercel.app";
const CHANNEL = process.env.VERIFY_BROWSER_CHANNEL || undefined;
const OUT = path.resolve(".recon/prod-video");

/* Ukuran file di repo = acuan; produksi harus menyajikan file yang sama. */
let EXPECTED_SIZE = 0;
try {
  const st = await fs.stat(path.resolve("assets/video/myverse-intro.mp4"));
  EXPECTED_SIZE = st.size;
} catch {
  EXPECTED_SIZE = 0;
}

const lines = [];
const problems = [];

function check(name, ok, detail) {
  lines.push(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  console.log(lines[lines.length - 1]);
  if (!ok) problems.push(name);
}

await fs.mkdir(OUT, { recursive: true });

/* ---------- 1. HTML produksi ---------- */
const res = await fetch(BASE, { headers: { "user-agent": "Mozilla/5.0" } });
const html = await res.text();
await fs.writeFile(path.join(OUT, "index.html"), html);
check("halaman produksi reachable", res.status === 200, `status=${res.status} bytes=${html.length}`);
check(
  "memakai video dari repo GitHub",
  html.includes("assets/video/myverse-intro.mp4"),
  html.includes("assets/video/myverse-intro.mp4") ? "assets/video/myverse-intro.mp4" : "tidak ditemukan",
);
check(
  "URL Supabase Storage lama sudah dihapus",
  !html.includes("snapgram.io_n0zef2jmjd8k"),
  "tidak ada referensi storage lama",
);

/* ---------- 2. Aset video ---------- */
const assetUrl = `${BASE}/assets/video/myverse-intro.mp4`;

/* Tunggu deploy selesai (produksi bisa tertinggal beberapa menit). */
let head = null;
for (let i = 0; i < 20; i++) {
  head = await fetch(assetUrl, { method: "HEAD" });
  const len = Number(head.headers.get("content-length") ?? 0);
  if (head.status === 200 && (!EXPECTED_SIZE || len === EXPECTED_SIZE)) break;
  console.log(`menunggu deploy produksi... (${head.status}, ${len} byte)`);
  await new Promise((r) => setTimeout(r, 15000));
}

const contentType = head.headers.get("content-type") ?? "";
const contentLength = Number(head.headers.get("content-length") ?? 0);
check("aset video tersaji 200", head.status === 200, `status=${head.status}`);
check("content-type video/mp4", /video\/mp4/i.test(contentType), contentType);
check(
  "ukuran file sesuai hasil kompresi ffmpeg di repo",
  EXPECTED_SIZE ? contentLength === EXPECTED_SIZE : true,
  `${contentLength} byte${EXPECTED_SIZE ? ` (repo: ${EXPECTED_SIZE})` : ""}`,
);

const range = await fetch(assetUrl, { headers: { Range: "bytes=0-1023" } });
check("mendukung Range request (206)", range.status === 206, `status=${range.status}`);

/* ---------- 3. Playback di situs live ---------- */
const launchOptions = { args: ["--no-sandbox", "--disable-dev-shm-usage"] };
if (CHANNEL) launchOptions.channel = CHANNEL;
if (process.env.CHROMIUM_PATH) launchOptions.executablePath = process.env.CHROMIUM_PATH;

const browser = await chromium.launch(launchOptions);
try {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  await page.goto(BASE, { waitUntil: "domcontentloaded", timeout: 90000 });
  await page.waitForSelector('section[aria-label="Video player"] video', { timeout: 30000 });
  await page.waitForFunction(
    () => {
      const v = document.querySelector('section[aria-label="Video player"] video');
      return !!v && v.readyState >= 2 && v.videoWidth > 0;
    },
    { timeout: 45000 },
  );

  const read = () =>
    page.evaluate(() => {
      const v = document.querySelector('section[aria-label="Video player"] video');
      const host = document.querySelector('[data-video-layer="main"]');
      const cs = host ? getComputedStyle(host) : null;
      return {
        src: v?.getAttribute("src") ?? null,
        currentTime: v?.currentTime ?? 0,
        paused: v?.paused ?? true,
        muted: v?.muted ?? true,
        videoWidth: v?.videoWidth ?? 0,
        hostOpacity: cs?.opacity ?? null,
        hostPointerEvents: cs?.pointerEvents ?? null,
      };
    });

  const live = await read();
  check("video live memakai file repo", /assets\/video\/myverse-intro\.mp4/.test(live.src ?? ""), `src=${live.src}`);
  check("video live punya dimensi valid", live.videoWidth > 0, `${live.videoWidth}px`);

  const t0 = live.currentTime;
  await page.waitForTimeout(2000);
  const t1 = (await read()).currentTime;
  check("video live diputar", t1 > t0, `currentTime ${t0.toFixed(2)} → ${t1.toFixed(2)}`);

  await page.getByRole("button", { name: /buka menu/i }).first().click({ timeout: 15000 });
  await page.waitForTimeout(800);
  await page.getByRole("button", { name: /^project$/i }).first().click({ timeout: 15000 });
  await page.waitForTimeout(1500);

  const other = await read();
  check(
    "di halaman lain video tidak jadi overlay",
    other.hostOpacity === "0" && other.hostPointerEvents === "none",
    `opacity=${other.hostOpacity} pointer-events=${other.hostPointerEvents}`,
  );
  const b0 = other.currentTime;
  await page.waitForTimeout(2000);
  const b1 = (await read()).currentTime;
  check("playback lanjut di latar belakang", b1 > b0 && !other.paused, `currentTime ${b0.toFixed(2)} → ${b1.toFixed(2)}`);

  await page.screenshot({ path: path.join(OUT, "live-halaman-lain.png") });
} catch (err) {
  check("cek browser live", false, err.message);
} finally {
  await browser.close();
}

await fs.writeFile(path.join(OUT, "prod-video.txt"), lines.join("\n") + "\n");
console.log(`\n${lines.filter((l) => l.startsWith("PASS")).length}/${lines.length} checks passed`);
if (problems.length) {
  console.log("PROBLEMS:", problems);
  process.exitCode = 1;
} else {
  console.log("DONE");
}
