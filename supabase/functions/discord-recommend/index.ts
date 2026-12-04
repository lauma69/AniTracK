import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7";

/**
 * ANIME UNIVERSE — Discord Template-Based Recommendation Publisher (`discord-recommend`)
 *
 * Also supports `action: "fetch_poster"` so the shared template canvas renderer can always
 * load external anime poster images (AniList / MAL / Kitsu / etc.) as CORS-free base64 data URLs
 * without ever missing a poster.
 */

const DISCORD_API_BASE = "https://discord.com/api/v10";
const DEFAULT_WEBSITE_URL = "https://animeuniverse.pages.dev";
const DEFAULT_EMBED_COLOR = 0xe5c180;

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const recentRecommendationTimestamps = new Map<string, number>();
const DUPLICATE_COOLDOWN_MS = 12_000;
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const ALLOWED_POSTER_HOST_SUFFIXES = [
  "anilist.co",
  "anili.st",
  "myanimelist.net",
  "kitsu.io",
  "kitsu.app",
  "supabase.co",
  "weserv.nl",
  "wsrv.nl",
  "bgm.tv",
  "tmdb.org",
  "thetvdb.com",
  "media-amazon.com",
  "crunchyroll.com",
  "vrv.co",
  "imgur.com",
  "cloudinary.com",
  "googleusercontent.com",
  "shikimori.one",
  "hdslb.com",
  "bilibili.com",
  "qpic.cn",
  "qq.com",
  "doubanio.com",
];

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

function isAllowedPosterHost(hostname: string): boolean {
  const host = String(hostname || "").toLowerCase().trim();
  if (!host || host === "localhost" || host.endsWith(".local") || /^[0-9.]+$/.test(host) || host.includes(":")) {
    return false;
  }
  return ALLOWED_POSTER_HOST_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const sub = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...sub);
  }
  return btoa(binary);
}

async function fetchPosterAsDataUrl(rawUrl: string): Promise<string | null> {
  try {
    const clean = String(rawUrl || "").trim();
    if (!clean || clean.length > 2048) return null;
    const parsed = new URL(clean);
    if (parsed.protocol === "http:") parsed.protocol = "https:";
    if (parsed.protocol !== "https:" || !isAllowedPosterHost(parsed.hostname)) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5500);
    const resp = await fetch(parsed.toString(), {
      method: "GET",
      redirect: "follow",
      headers: {
        Accept: "image/png,image/jpeg,image/webp,image/*;q=0.8",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
      },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const rawCt = String(resp.headers.get("content-type") || "image/jpeg").split(";")[0].trim().toLowerCase();
    const mime = rawCt.startsWith("image/") ? rawCt : "image/jpeg";
    const buf = new Uint8Array(await resp.arrayBuffer());
    if (buf.byteLength === 0 || buf.byteLength > 6 * 1024 * 1024) return null;
    return `data:${mime};base64,${bytesToBase64(buf)}`;
  } catch (_) {
    return null;
  }
}

function decodeBase64Png(rawBase64: string): Uint8Array | null {
  try {
    const cleaned = rawBase64.trim().replace(/^data:image\/png;base64,/i, "").replace(/\s+/g, "");
    if (!cleaned || cleaned.length > 10 * 1024 * 1024) return null;
    const binary = atob(cleaned);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    if (bytes.length < 64 || bytes[0] !== 0x89 || bytes[1] !== 0x50 || bytes[2] !== 0x4e || bytes[3] !== 0x47) {
      return null;
    }
    return bytes;
  } catch (_) {
    return null;
  }
}

function parseHexColorToInt(rawHex: unknown): number {
  const clean = String(rawHex || "").trim().replace(/^#/, "");
  return /^[0-9a-fA-F]{6}$/.test(clean) ? parseInt(clean, 16) : DEFAULT_EMBED_COLOR;
}

function formatAniListFormat(raw: unknown): string {
  const f = String(raw || "").trim().toUpperCase();
  switch (f) {
    case "TV": return "TV Series";
    case "TV_SHORT": return "TV Short";
    case "MOVIE": return "Movie";
    case "SPECIAL": return "Special";
    case "OVA": return "OVA";
    case "ONA": return "ONA";
    case "MUSIC": return "Music";
    default: return f ? f.replace(/_/g, " ") : "";
  }
}

function formatAniListStatus(raw: unknown): string {
  const s = String(raw || "").trim().toUpperCase();
  switch (s) {
    case "FINISHED": return "Finished";
    case "RELEASING": return "Airing";
    case "NOT_YET_RELEASED": return "Upcoming";
    case "CANCELLED": return "Cancelled";
    case "HIATUS": return "Hiatus";
    default: return "";
  }
}

function formatDurationMinutes(minsRaw: unknown, isMovie: boolean): string {
  const mins = Number(minsRaw || 0);
  if (!Number.isFinite(mins) || mins <= 0) return "";
  if (isMovie && mins >= 60) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  return `${mins} min`;
}

function formatReleaseDate(startDate: any, season: unknown, seasonYear: unknown): string {
  const y = Number(startDate?.year || 0);
  const m = Number(startDate?.month || 0);
  const d = Number(startDate?.day || 0);
  let datePart = "";
  if (y > 0) {
    if (m >= 1 && m <= 12) datePart = d > 0 ? `${MONTH_NAMES[m - 1]} ${d}, ${y}` : `${MONTH_NAMES[m - 1]} ${y}`;
    else datePart = `${y}`;
  }
  const sRaw = String(season || "").trim().toUpperCase();
  const sTitle = sRaw ? sRaw.charAt(0) + sRaw.slice(1).toLowerCase() : "";
  const sYear = Number(seasonYear || 0);
  const seasonPart = sTitle && sYear > 0 ? `${sTitle} ${sYear}` : "";
  if (datePart && seasonPart) return `${datePart} (${seasonPart})`;
  return datePart || seasonPart || "";
}

async function queryAniListSingle(query: string, variables: Record<string, unknown>): Promise<any | null> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const resp = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables }),
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) return null;
    const json = await resp.json().catch(() => null);
    return json?.data?.Media || null;
  } catch (_) {
    return null;
  }
}

const ANILIST_MEDIA_FIELDS = `
  id
  idMal
  format
  episodes
  duration
  status
  season
  seasonYear
  genres
  startDate { year month day }
  coverImage { extraLarge large medium }
`;

async function fetchAniListAnimeInfo(animeId: number, animeTitle = ""): Promise<any | null> {
  if (Number.isFinite(animeId) && animeId > 0) {
    const byId = await queryAniListSingle(
      `query ($id: Int) { Media(id: $id, type: ANIME) { ${ANILIST_MEDIA_FIELDS} } }`,
      { id: animeId }
    );
    if (byId) return byId;

    const byMal = await queryAniListSingle(
      `query ($idMal: Int) { Media(idMal: $idMal, type: ANIME) { ${ANILIST_MEDIA_FIELDS} } }`,
      { idMal: animeId }
    );
    if (byMal) return byMal;
  }

  const cleanTitle = String(animeTitle || "").trim();
  if (cleanTitle.length >= 2) {
    const bySearch = await queryAniListSingle(
      `query ($search: String) { Media(search: $search, type: ANIME) { ${ANILIST_MEDIA_FIELDS} } }`,
      { search: cleanTitle }
    );
    if (bySearch) return bySearch;
  }

  return null;
}

async function fetchJikanPosterUrl(animeId: number): Promise<string> {
  if (!Number.isFinite(animeId) || animeId <= 0) return "";
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const resp = await fetch(`https://api.jikan.moe/v4/anime/${animeId}`, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    clearTimeout(timer);
    if (!resp.ok) return "";
    const json = await resp.json().catch(() => null);
    const imgs = json?.data?.images;
    return String(
      imgs?.jpg?.large_image_url ||
      imgs?.jpg?.image_url ||
      imgs?.webp?.large_image_url ||
      imgs?.webp?.image_url ||
      ""
    ).trim();
  } catch (_) {
    return "";
  }
}

function buildBottomInfoDescription(info: any, websiteUrl: string): string {
  const lines: string[] = [];
  const rawFormat = String(info?.format || "").trim().toUpperCase();
  const isMovie = rawFormat === "MOVIE";
  const formatLabel = formatAniListFormat(rawFormat);
  const episodesNum = Number(info?.episodes || 0);
  const durationLabel = formatDurationMinutes(info?.duration, isMovie);
  const releaseStr = formatReleaseDate(info?.startDate, info?.season, info?.seasonYear);
  const statusLabel = formatAniListStatus(info?.status);
  const genres: string[] = Array.isArray(info?.genres)
    ? info.genres.map((g: unknown) => String(g || "").trim()).filter(Boolean).slice(0, 4)
    : [];

  const row1: string[] = [];
  if (formatLabel) row1.push(`**Type:** ${formatLabel}`);
  if (isMovie) {
    if (durationLabel) row1.push(`**Runtime:** ${durationLabel}`);
  } else if (episodesNum > 0) {
    row1.push(`**Episodes:** ${episodesNum}${durationLabel ? ` (${durationLabel}/ep)` : ""}`);
  } else if (durationLabel) {
    row1.push(`**Duration:** ${durationLabel}/ep`);
  }
  if (row1.length) lines.push(row1.join("  •  "));

  const row2: string[] = [];
  if (releaseStr) row2.push(`**Released:** ${releaseStr}`);
  if (statusLabel) row2.push(`**Status:** ${statusLabel}`);
  if (row2.length) lines.push(row2.join("  •  "));

  if (genres.length) lines.push(`**Genres:** ${genres.join(", ")}`);
  lines.push("", `[animeuniverse](${websiteUrl})`);
  return lines.join("\n").trim();
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ error: "Method Not Allowed" }, 405);

  const supabaseUrl = (Deno.env.get("SUPABASE_URL") || "").trim();
  const supabaseAnonKey = (Deno.env.get("SUPABASE_ANON_KEY") || "").trim();
  const supabaseServiceKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "").trim();
  const botToken = (Deno.env.get("DISCORD_BOT_TOKEN") || "").trim().replace(/^Bot\s+/i, "");
  const websiteUrl = (Deno.env.get("ANIME_UNIVERSE_WEBSITE_URL") || DEFAULT_WEBSITE_URL).trim();

  if (!supabaseUrl || !supabaseAnonKey || !supabaseServiceKey) {
    return jsonResponse({ error: "Server Supabase configuration is missing." }, 500);
  }

  let body: any;
  try {
    body = await req.json();
  } catch (_) {
    return jsonResponse({ error: "Invalid JSON request body." }, 400);
  }

  // Server-side CORS-free poster fetcher for the shared Community Template PNG canvas renderer
  if (String(body?.action || "").trim() === "fetch_poster") {
    const rawPosterUrl = String(body?.poster_url || body?.url || "").trim();
    const aid = Number(body?.anime_id || body?.animeId || 0);
    const titleHint = String(body?.anime_title || body?.animeTitle || "").trim();

    let dataUrl = rawPosterUrl ? await fetchPosterAsDataUrl(rawPosterUrl) : null;
    if (!dataUrl && ((Number.isFinite(aid) && aid > 0) || titleHint)) {
      const meta = await fetchAniListAnimeInfo(aid, titleHint);
      const fallbackUrl = String(
        meta?.coverImage?.extraLarge || meta?.coverImage?.large || meta?.coverImage?.medium || ""
      ).trim();
      if (fallbackUrl) {
        dataUrl = await fetchPosterAsDataUrl(fallbackUrl);
      }
    }
    if (!dataUrl && Number.isFinite(aid) && aid > 0) {
      const jikanUrl = await fetchJikanPosterUrl(aid);
      if (jikanUrl) {
        dataUrl = await fetchPosterAsDataUrl(jikanUrl);
      }
    }
    if (!dataUrl) {
      return jsonResponse({ ok: false, error: "Poster image unavailable." }, 404);
    }
    return jsonResponse({ ok: true, data_url: dataUrl });
  }

  if (!botToken) {
    return jsonResponse({ error: "Discord bot is not configured on the server (DISCORD_BOT_TOKEN secret is missing)." }, 503);
  }

  const authHeader = req.headers.get("Authorization") || "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) {
    return jsonResponse({ error: "Sign in to share recommendations to Discord." }, 401);
  }

  const supabaseUserClient = createClient(supabaseUrl, supabaseAnonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: { user }, error: authError } = await supabaseUserClient.auth.getUser();
  if (authError || !user?.id) {
    return jsonResponse({ error: "Invalid or expired session. Please sign in again." }, 401);
  }

  const animeId = Number(body?.anime_id || body?.animeId || 0);
  const animeTitle = String(body?.anime_title || body?.animeTitle || "").trim();
  const imageBase64 = String(body?.image_base64 || body?.imageBase64 || "");
  const requestedGuildId = String(body?.guild_id || body?.guildId || "").trim();
  const embedColor = parseHexColorToInt(body?.accent_color || body?.accentColor);
  const clientAnimeInfo = body?.anime_info && typeof body.anime_info === "object" ? body.anime_info : {};

  if (!Number.isFinite(animeId) || animeId <= 0) {
    return jsonResponse({ error: "A valid anime_id from the active live chat is required." }, 400);
  }

  const pngBytes = decodeBase64Png(imageBase64);
  if (!pngBytes) {
    return jsonResponse({ error: "Rendered community template PNG is missing or invalid." }, 400);
  }

  const dedupeKey = `${user.id}:${animeId}`;
  const now = Date.now();
  const lastSentAt = recentRecommendationTimestamps.get(dedupeKey) || 0;
  if (now - lastSentAt < DUPLICATE_COOLDOWN_MS) {
    const waitSec = Math.ceil((DUPLICATE_COOLDOWN_MS - (now - lastSentAt)) / 1000);
    return jsonResponse(
      { error: `Recommendation already sent. Please wait ${waitSec}s before recommending this anime again.` },
      429
    );
  }

  const supabaseAdmin = createClient(supabaseUrl, supabaseServiceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const [profileRes, configsRes, aniListMeta] = await Promise.all([
    supabaseAdmin.from("profiles").select("username").eq("id", user.id).maybeSingle(),
    (() => {
      let q = supabaseAdmin
        .from("discord_server_configs")
        .select("guild_id, channel_id, role_id")
        .not("channel_id", "is", null)
        .not("role_id", "is", null);
      if (requestedGuildId) q = q.eq("guild_id", requestedGuildId);
      return q;
    })(),
    fetchAniListAnimeInfo(animeId, animeTitle),
  ]);

  const fallbackMetaName = user.user_metadata?.username || user.email?.split("@")[0] || "Member";
  const cleanUsername = String(profileRes.data?.username || fallbackMetaName)
    .trim()
    .replace(/[\r\n@`]/g, "")
    .slice(0, 48) || "Member";

  if (configsRes.error) {
    return jsonResponse({ error: "Unable to read Discord server configuration." }, 500);
  }

  const validConfigs = (configsRes.data || []).filter(
    (c: any) =>
      typeof c.channel_id === "string" &&
      /^[0-9]{15,22}$/.test(c.channel_id) &&
      typeof c.role_id === "string" &&
      /^[0-9]{15,22}$/.test(c.role_id)
  );

  if (validConfigs.length === 0) {
    return jsonResponse(
      { error: "No Discord server has completed `/setup` yet. Ask the Discord server owner or an admin to run `/setup` in Discord first." },
      404
    );
  }

  const mergedAnimeInfo = {
    format: aniListMeta?.format || clientAnimeInfo?.format || null,
    episodes: aniListMeta?.episodes ?? clientAnimeInfo?.episodes ?? null,
    duration: aniListMeta?.duration ?? clientAnimeInfo?.duration ?? null,
    status: aniListMeta?.status || clientAnimeInfo?.status || null,
    season: aniListMeta?.season || clientAnimeInfo?.season || null,
    seasonYear: aniListMeta?.seasonYear ?? clientAnimeInfo?.seasonYear ?? null,
    startDate: aniListMeta?.startDate || clientAnimeInfo?.startDate || null,
    genres:
      (Array.isArray(aniListMeta?.genres) && aniListMeta.genres.length ? aniListMeta.genres : null) ||
      (Array.isArray(clientAnimeInfo?.genres) && clientAnimeInfo.genres.length ? clientAnimeInfo.genres : []),
  };

  const bottomDescription = buildBottomInfoDescription(mergedAnimeInfo, websiteUrl);
  recentRecommendationTimestamps.set(dedupeKey, now);

  const fileName = `anime-universe-template-${animeId}.png`;
  let deliveredCount = 0;
  const errors: string[] = [];

  for (const cfg of validConfigs) {
    const channelId = String(cfg.channel_id);
    const roleId = String(cfg.role_id);

    try {
      const formData = new FormData();
      const messagePayload = {
        content: `By: ${cleanUsername}\n<@&${roleId}>`,
        allowed_mentions: { parse: [], roles: [roleId] },
        embeds: [
          { color: embedColor, image: { url: `attachment://${fileName}` } },
          { color: embedColor, description: bottomDescription },
        ],
        attachments: [{ id: 0, filename: fileName }],
      };

      formData.append("payload_json", JSON.stringify(messagePayload));
      formData.append("files[0]", new Blob([pngBytes], { type: "image/png" }), fileName);

      const resp = await fetch(`${DISCORD_API_BASE}/channels/${channelId}/messages`, {
        method: "POST",
        headers: { Authorization: `Bot ${botToken}` },
        body: formData,
      });

      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        errors.push(`Guild ${cfg.guild_id}: ${errData?.message || `Discord HTTP ${resp.status}`}`);
        continue;
      }

      deliveredCount += 1;
    } catch (e: any) {
      errors.push(`Guild ${cfg.guild_id}: ${e?.message || "Network error"}`);
    }
  }

  if (deliveredCount === 0) {
    recentRecommendationTimestamps.delete(dedupeKey);
    return jsonResponse(
      { error: errors[0] || "Failed to publish recommendation to Discord. Verify bot permissions in the configured channel." },
      502
    );
  }

  return jsonResponse({ ok: true, username: cleanUsername, anime_id: animeId, delivered_servers: deliveredCount });
});
