/**
 * Verifikasi video utama MyVerse.
 *
 * Yang dicek:
 *  1. Video dimuat dari repo GitHub (assets/video/...), bukan Supabase Storage.
 *  2. Video benar-benar diputar (currentTime maju) di halaman ringkasan.
 *  3. Setelah pindah halaman, elemen video yang SAMA masih ter-mount dan
 *     masih diputar ( playback berjalan di latar belakang).
 *  4. Di halaman selain ringkasan, video tidak muncul sebagai overlay
 *     (opacity 0 + pointer-events none, tidak di area konten).
 *  5. Klik pertama membuka audio (unmute) tanpa regresi.
 *
 * Jalankan: node .github/workflows/verify-video.mjs
 * Butuh server preview di http://127.0.0.1:4173/
 *
 * Catatan: Chromium bawaan Playwright tidak membawa codec proprietary
 * (H.264/AAC), jadi untuk tes video MP4 dipakai Google Chrome
 * (VERIFY_BROWSER_CHANNEL=chrome) atau CHROMIUM_PATH dari browser yang
 * sudah mendukung H.264.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";

const OUT = path.resolve(".recon/verify-video");
const BASE = process.env.VERIFY_BASE_URL ?? "http://127.0.0.1:4173/";
const CHANNEL = process.env.VERIFY_BROWSER_CHANNEL || undefined;
const UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const problems = [];
const checks = [];
const extra = {};

function check(name, ok, detail) {
  checks.push({ name, ok: Boolean(ok), detail });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
  if (!ok) problems.push(name);
}

await fs.mkdir(OUT, { recursive: true });

const launchOptions = { args: ["--no-sandbox", "--disable-dev-shm-usage"] };
if (CHANNEL) launchOptions.channel = CHANNEL;
if (process.env.CHROMIUM_PATH) launchOptions.executablePath = process.env.CHROMIUM_PATH;

let browser;
try {
  browser = await chromium.launch(launchOptions);
} catch (err) {
  console.log(
    `FAIL  browser gagal dijalankan (${CHANNEL ? `channel=${CHANNEL}` : "chromium"}) — ${err.message}`,
  );
  await fs.writeFile(
    path.join(OUT, "verify-video-report.json"),
    JSON.stringify({ checks, problems: ["browser gagal dijalankan"] }, null, 2) + "\n",
  );
  process.exit(1);
}

try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    userAgent: UA,
  });
  const page = await context.newPage();

  const failedRequests = [];
  page.on("requestfailed", (r) => failedRequests.push(`REQFAIL ${r.url()}`));
  page.on("response", (r) => {
    if (r.status() >= 400) failedRequests.push(`${r.status()} ${r.url()}`);
  });

  /* Rekam respons file video (status + ukuran) */
  const videoResponses = [];
  page.on("response", (r) => {
    if (!/\.mp4(\?|$)/i.test(r.url())) return;
    const len = Number(r.headers()["content-length"] ?? 0);
    videoResponses.push({ url: r.url(), status: r.status(), contentLength: len });
  });

  const readVideo = () =>
    page.evaluate(() => {
      const section = document.querySelector('section[aria-label="Video player"]');
      const v = section?.querySelector("video");
      const host = document.querySelector('[data-video-layer="main"]');
      if (!v) return { found: false };
      const cs = host ? getComputedStyle(host) : null;
      const vs = getComputedStyle(v);
      const rect = v.getBoundingClientRect();
      return {
        found: true,
        marker: v.dataset.marker ?? null,
        src: v.getAttribute("src"),
        currentSrc: v.currentSrc,
        paused: v.paused,
        muted: v.muted,
        loop: v.loop,
        playsInline: v.playsInline,
        readyState: v.readyState,
        networkState: v.networkState,
        videoWidth: v.videoWidth,
        videoHeight: v.videoHeight,
        duration: Number.isFinite(v.duration) ? v.duration : null,
        currentTime: v.currentTime,
        errorCode: v.error ? v.error.code : null,
        hostOpacity: cs?.opacity ?? null,
        hostPosition: cs?.position ?? null,
        hostPointerEvents: cs?.pointerEvents ?? null,
        hostZIndex: cs?.zIndex ?? null,
        hostAriaHidden: host?.getAttribute("aria-hidden") ?? null,
        videoOpacity: vs.opacity,
        rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
        visibleInViewport:
          rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < window.innerHeight,
      };
    });

  /* ---------- 1. Halaman ringkasan ---------- */
  await page.goto(BASE, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.waitForSelector('section[aria-label="Video player"] video', { timeout: 20000 });

  /* Codec H.264 harus didukung oleh browser yang dipakai */
  const decoded = await page
    .waitForFunction(
      () => {
        const v = document.querySelector('section[aria-label="Video player"] video');
        if (!v) return false;
        if (v.readyState >= 1 && v.videoWidth > 0) return true;
        /* Error kode 4 = SRC_NOT_SUPPORTED (browser tanpa codec H.264) */
        return !!v.error && v.error.code === 4;
      },
      { timeout: 30000 },
    )
    .then(() => true)
    .catch(() => false);

  const first = await readVideo();
  if (!decoded || first.videoWidth === 0) {
    console.log(
      `FAIL  browser ini tidak bisa mem-decode H.264 (errorCode=${first.errorCode}) — ` +
        "gunakan Google Chrome (VERIFY_BROWSER_CHANNEL=chrome)",
    );
    problems.push("codec H.264 tidak didukung browser");
    throw new Error("codec tidak didukung");
  }

  await page.waitForFunction(
    () => {
      const v = document.querySelector('section[aria-label="Video player"] video');
      return !!v && v.readyState >= 2 && v.videoWidth > 0;
    },
    { timeout: 30000 },
  );

  const state = await readVideo();
  extra.first = state;
  check(
    "video dimuat dari repo GitHub (assets/video/...)",
    /assets\/video\/myverse-intro\.mp4/.test(state.src ?? ""),
    `src=${state.src}`,
  );
  check(
    "bukan dari Supabase Storage",
    !/supabase\.co/.test(state.currentSrc ?? ""),
    `currentSrc=${state.currentSrc}`,
  );
  check(
    "video punya dimensi valid",
    state.videoWidth > 0 && state.videoHeight > 0,
    `${state.videoWidth}x${state.videoHeight}`,
  );
  check("loop aktif", state.loop === true, `loop=${state.loop}`);
  check("playsInline aktif", state.playsInline === true, `playsInline=${state.playsInline}`);
  check("tidak ada error media", state.errorCode === null, `errorCode=${state.errorCode}`);

  /* Tandai elemen agar bisa dibuktikan tidak di-unmount saat pindah halaman */
  await page.evaluate(() => {
    const v = document.querySelector('section[aria-label="Video player"] video');
    if (v) v.dataset.marker = "persistent-video";
  });

  /* ---------- 2. Playback berjalan ---------- */
  const t0 = (await readVideo()).currentTime;
  await page.waitForTimeout(2000);
  const t1 = (await readVideo()).currentTime;
  check(
    "playback berjalan di halaman ringkasan",
    t1 > t0,
    `currentTime ${t0.toFixed(2)} → ${t1.toFixed(2)}`,
  );

  /* ---------- 3. Unlock audio lewat klik pertama ---------- */
  await page.mouse.click(720, 700);
  await page.waitForTimeout(800);
  const afterClick = await readVideo();
  check("klik pertama membuka audio (unmute)", afterClick.muted === false, `muted=${afterClick.muted}`);

  /* ---------- 4. Pindah halaman: video tetap main di latar belakang ---------- */
  await page.getByRole("button", { name: /Buka menu/i }).click({ timeout: 10000 });
  await page.waitForTimeout(800);
  await page.getByRole("button", { name: "Project", exact: true }).click({ timeout: 10000 });
  await page.waitForTimeout(1500);

  const onOther = await readVideo();
  extra.onOther = onOther;
  check(
    "elemen video tidak di-unmount saat pindah halaman",
    onOther.marker === "persistent-video",
    `marker=${onOther.marker}`,
  );
  check(
    "video tidak menjadi overlay mengambang di halaman lain",
    onOther.hostOpacity === "0" &&
      onOther.hostPointerEvents === "none" &&
      onOther.hostPosition === "fixed",
    `opacity=${onOther.hostOpacity} pointer-events=${onOther.hostPointerEvents} position=${onOther.hostPosition} z=${onOther.hostZIndex}`,
  );
  check(
    "video disembunyikan dari aksesibilitas di halaman lain",
    onOther.hostAriaHidden === "true",
    `aria-hidden=${onOther.hostAriaHidden}`,
  );

  const b0 = onOther.currentTime;
  await page.waitForTimeout(2000);
  const b1 = (await readVideo()).currentTime;
  check(
    "playback terus berjalan di latar belakang",
    b1 > b0 && !onOther.paused,
    `currentTime ${b0.toFixed(2)} → ${b1.toFixed(2)}`,
  );

  await page.screenshot({
    path: path.join(OUT, "halaman-lain-video-tersembunyi.png"),
    fullPage: false,
  });

  /* ---------- 5. Kembali ke ringkasan: video masih tampil & jalan ---------- */
  await page.getByRole("button", { name: /Buka menu/i }).click({ timeout: 10000 });
  await page.waitForTimeout(800);
  await page.getByRole("button", { name: "Ringkasan", exact: true }).click({ timeout: 10000 });
  await page.waitForTimeout(1200);

  const back = await readVideo();
  extra.back = back;
  check("video tampil lagi di halaman ringkasan", back.hostOpacity === "1", `opacity=${back.hostOpacity}`);
  check("video tetap diputar setelah kembali", !back.paused, `paused=${back.paused}`);
  check(
    "elemen video tetap sama (tidak dimount ulang)",
    back.marker === "persistent-video",
    `marker=${back.marker}`,
  );
  await page.screenshot({ path: path.join(OUT, "ringkasan-video.png"), fullPage: false });

  /* ---------- 6. Aset video ---------- */
  const assetOk = videoResponses.some(
    (r) =>
      (r.status === 200 || r.status === 206) &&
      /assets\/video\/myverse-intro\.mp4/.test(r.url) &&
      r.contentLength > 0,
  );
  check(
    "file video tersaji (200/206) + ada content-length",
    assetOk,
    JSON.stringify(videoResponses),
  );

  const assetFailures = failedRequests.filter((f) => /myverse-intro\.mp4/.test(f));
  check("tidak ada request video yang gagal", assetFailures.length === 0, assetFailures.join(", ") || "—");

  extra.videoResponses = videoResponses;
  extra.failedRequests = failedRequests;
} catch (err) {
  console.log(`ERROR ${err.message}`);
  problems.push(`error: ${err.message}`);
} finally {
  await fs.writeFile(
    path.join(OUT, "verify-video-report.json"),
    JSON.stringify({ checks, problems, ...extra }, null, 2) + "\n",
  );
  await browser.close();
}

console.log(`\n${checks.filter((c) => c.ok).length}/${checks.length} checks passed`);
if (problems.length) {
  console.log("PROBLEMS:", problems);
  process.exitCode = 1;
} else {
  console.log("DONE");
}
