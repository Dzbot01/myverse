import { createClient } from "@supabase/supabase-js";
import { useSyncExternalStore } from "react";

export const SUPABASE_URL = "https://zcxtbtleeeaeqeryiwea.supabase.co";
export const SUPABASE_ANON_KEY = "sb_publishable_5rQxfGd82O_EooSxxBkcRw_S5ATDox0";

/**
 * Video utama MyVerse — diambil dari repo GitHub, bukan Supabase Storage.
 *
 * Sumber: file WhatsApp terbaru yang diunggah ke repo ini
 * ("WhatsApp Video 2026-12-07 at 14.25.08.mp4"), lalu diperkecil dengan ffmpeg:
 *   854x480 · H.264 (Main@3.1, 2-pass 80 kbps) · AAC-LC 32 kbps · faststart
 *   834 KB → 439 KB (-46%), supaya render tidak menggantung saat dimuat.
 *
 * Hasil kompresi disimpan di `assets/video/myverse-intro.mp4` dan otomatis
 * ikut ter-copy ke `dist/assets/video/` saat build (lihat vite.config.ts).
 */
export const GITHUB_VIDEO_URL = "assets/video/myverse-intro.mp4";
export const GITHUB_VIDEO_TITLE = "WhatsApp Video 2026-12-07 at 14.25.08";

/** Cadangan bila file di folder assets tidak tersedia di host produksi. */
export const GITHUB_VIDEO_RAW_URL =
  "https://raw.githubusercontent.com/Dzbot01/myverse/main/assets/video/myverse-intro.mp4";

/* ---------- Simple request/error tracker ---------- */
type Stats = { requests: number; errors: number };
let stats: Stats = { requests: 0, errors: 0 };
const listeners = new Set<() => void>();

function bump(key: keyof Stats) {
  stats = { ...stats, [key]: stats[key] + 1 };
  listeners.forEach((l) => l());
}

export function trackRequest() {
  bump("requests");
}
export function trackError() {
  bump("errors");
}

export function useStats(): Stats {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => stats
  );
}

/* Every call that goes through supabase-js is counted here */
const trackedFetch: typeof fetch = async (input, init) => {
  trackRequest();
  try {
    const res = await fetch(input, init);
    if (!res.ok) trackError();
    return res;
  } catch (e) {
    trackError();
    throw e;
  }
};

export const supabase = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
  global: { fetch: trackedFetch },
});

export type VideoRow = {
  id?: number | string;
  title?: string | null;
  created_at?: string | null;
  video_url: string;
  [key: string]: unknown;
};

/**
 * Baris video yang selalu tersedia: file video dari GitHub.
 * Dipakai sebagai video utama (halaman ringkasan) dan sebagai item pertama
 * di library, apa pun hasil query tabel `Video` di Supabase.
 */
export const GITHUB_VIDEO: VideoRow = {
  id: "github-whatsapp",
  title: GITHUB_VIDEO_TITLE,
  created_at: "2026-12-07T07:32:44.000Z",
  video_url: GITHUB_VIDEO_URL,
};

export async function fetchVideos(): Promise<VideoRow[]> {
  // Coba ambil kolom video_url dari tabel Video.
  // Jika tabel tidak ada / kolom berbeda / data kosong → throw supaya fallback aktif.
  const { data, error } = await supabase
    .from("Video")
    .select("*")
    .limit(50);

  if (error) throw error;

  const rows = (data ?? []) as Record<string, unknown>[];
  if (!rows.length) throw new Error("empty");

  // Terima kolom apa pun yang mengandung URL video (video_url, url, src, link)
  const urlKeys = ["video_url", "url", "src", "link"];
  const mapped: VideoRow[] = [];
  for (const row of rows) {
    let url = "";
    for (const key of urlKeys) {
      const val = row[key];
      if (typeof val === "string" && val.trim()) {
        url = val.trim();
        break;
      }
    }
    if (url) {
      mapped.push({
        id: (row.id as number | string | undefined) ?? mapped.length,
        title: typeof row.title === "string" ? row.title : null,
        created_at: typeof row.created_at === "string" ? row.created_at : null,
        video_url: url,
      });
    }
  }

  if (!mapped.length) throw new Error("no video_url found");
  return mapped;
}
