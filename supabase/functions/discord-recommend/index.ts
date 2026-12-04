import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.7";

const DISCORD_API = "https://discord.com/api/v10";
const DEFAULT_SITE = "https://animeuniverse.pages.dev";
const DEFAULT_COLOR = 0xe5c180;
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const recentSent = new Map<string, number>();
const MONTHS = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
const ALLOWED_HOSTS = [
  "anilist.co","anili.st","myanimelist.net","kitsu.io","kitsu.app","supabase.co",
  "weserv.nl","wsrv.nl","bgm.tv","tmdb.org","thetvdb.com","media-amazon.com",
  "crunchyroll.com","vrv.co","imgur.com","cloudinary.com","googleusercontent.com",
  "shikimori.one","hdslb.com","bilibili.com","qpic.cn","qq.com","doubanio.com",
];
const FIELDS = `id idMal format episodes duration status season seasonYear averageScore genres isAdult description(asHtml:false) bannerImage trailer{id site} startDate{year month day} coverImage{extraLarge large medium} title{english romaji native}`;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

function isAllowedHost(h: string): boolean {
  const host = String(h || "").toLowerCase().trim();
  if (!host || host === "localhost" || host.endsWith(".local") || /^[0-9.]+$/.test(host) || host.includes(":")) return false;
  return ALLOWED_HOSTS.some((s) => host === s || host.endsWith(`.${s}`));
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode(...bytes.subarray(i, Math.min(i + 0x8000, bytes.length)));
  }
  return btoa(bin);
}

async function fetchPosterDataUrl(rawUrl: string): Promise<string | null> {
  try {
    const clean = String(rawUrl || "").trim();
    if (!clean || clean.length > 2048) return null;
    const u = new URL(clean);
    if (u.protocol === "http:") u.protocol = "https:";
    if (u.protocol !== "https:" || !isAllowedHost(u.hostname)) return null;
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 5500);
    const r = await fetch(u.toString(), {
      redirect: "follow",
      headers: {
        Accept: "image/png,image/jpeg,image/webp,image/*;q=0.8",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36",
      },
      signal: ac.signal,
    });
    clearTimeout(t);
    if (!r.ok) return null;
    const ct = String(r.headers.get("content-type") || "image/jpeg").split(";")[0].trim().toLowerCase();
    const buf = new Uint8Array(await r.arrayBuffer());
    if (!buf.byteLength || buf.byteLength > 6 * 1024 * 1024) return null;
    return `data:${ct.startsWith("image/") ? ct : "image/jpeg"};base64,${toBase64(buf)}`;
  } catch { return null; }
}

function cleanHttpUrl(raw: unknown): string {
  const s = String(raw || "").trim().replace(/^http:\/\//i, "https://");
  return /^https:\/\/[^\s]+$/i.test(s) ? s : "";
}

function stripHtml(raw: unknown): string {
  return String(raw || "")
    .replace(/<br\s*\/?>/gi, " ")
    .replace(/<\/p>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&quot;/gi, '"')
    .replace(/&#039;|&apos;/gi, "'")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/\s+/g, " ")
    .trim();
}

async function queryAniList(query: string, variables: Record<string, unknown>): Promise<any | null> {
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 3500);
    const r = await fetch("https://graphql.anilist.co", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables }),
      signal: ac.signal,
    });
    clearTimeout(t);
    if (!r.ok) return null;
    return (await r.json().catch(() => null))?.data?.Media || null;
  } catch { return null; }
}

async function fetchAniList(id: number, title = ""): Promise<any | null> {
  if (Number.isFinite(id) && id > 0) {
    const m1 = await queryAniList(`query($id:Int){Media(id:$id,type:ANIME){${FIELDS}}}`, { id });
    if (m1) return m1;
    const m2 = await queryAniList(`query($idMal:Int){Media(idMal:$idMal,type:ANIME){${FIELDS}}}`, { idMal: id });
    if (m2) return m2;
  }
  const q = String(title || "").trim();
  if (q.length >= 2) {
    return await queryAniList(`query($search:String){Media(search:$search,type:ANIME){${FIELDS}}}`, { search: q });
  }
  return null;
}

async function fetchJikanPoster(id: number): Promise<string> {
  if (!Number.isFinite(id) || id <= 0) return "";
  try {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 3500);
    const r = await fetch(`https://api.jikan.moe/v4/anime/${id}`, { headers: { Accept: "application/json" }, signal: ac.signal });
    clearTimeout(t);
    if (!r.ok) return "";
    const imgs = (await r.json().catch(() => null))?.data?.images;
    return cleanHttpUrl(imgs?.jpg?.large_image_url || imgs?.jpg?.image_url || imgs?.webp?.large_image_url || "");
  } catch { return ""; }
}

function formatDuration(minsRaw: unknown, isMovie: boolean): string {
  const mins = Number(minsRaw || 0);
  if (!Number.isFinite(mins) || mins <= 0) return "";
  if (isMovie && mins >= 60) {
    const h = Math.floor(mins / 60), m = mins % 60;
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  return `${mins} min`;
}

function formatRelease(startDate: any, season: unknown, seasonYear: unknown): string {
  const y = Number(startDate?.year || 0), m = Number(startDate?.month || 0), d = Number(startDate?.day || 0);
  const datePart = y > 0 ? (m >= 1 && m <= 12 ? (d > 0 ? `${MONTHS[m - 1]} ${d}, ${y}` : `${MONTHS[m - 1]} ${y}`) : `${y}`) : "";
  const sRaw = String(season || "").trim().toUpperCase();
  const sPart = sRaw && Number(seasonYear || 0) > 0 ? `${sRaw[0]}${sRaw.slice(1).toLowerCase()} ${seasonYear}` : "";
  return datePart && sPart ? `${datePart} (${sPart})` : (datePart || sPart);
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "Method Not Allowed" }, 405);

  const supabaseUrl = (Deno.env.get("SUPABASE_URL") || "").trim();
  const anonKey = (Deno.env.get("SUPABASE_ANON_KEY") || "").trim();
  const serviceKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "").trim();
  const botToken = (Deno.env.get("DISCORD_BOT_TOKEN") || "").trim().replace(/^Bot\s+/i, "");
  const siteUrl = (Deno.env.get("ANIME_UNIVERSE_WEBSITE_URL") || DEFAULT_SITE).trim();
  if (!supabaseUrl || !anonKey || !serviceKey) return json({ error: "Server Supabase config missing." }, 500);

  let body: any;
  try { body = await req.json(); } catch { return json({ error: "Invalid JSON body." }, 400); }

  if (String(body?.action || "").trim() === "fetch_poster") {
    const rawUrl = String(body?.poster_url || body?.url || "").trim();
    const aid = Number(body?.anime_id || body?.animeId || 0);
    const titleHint = String(body?.anime_title || body?.animeTitle || "").trim();
    let dataUrl = rawUrl ? await fetchPosterDataUrl(rawUrl) : null;
    if (!dataUrl && ((Number.isFinite(aid) && aid > 0) || titleHint)) {
      const meta = await fetchAniList(aid, titleHint);
      const fb = cleanHttpUrl(meta?.coverImage?.extraLarge || meta?.coverImage?.large || meta?.coverImage?.medium);
      if (fb) dataUrl = await fetchPosterDataUrl(fb);
    }
    if (!dataUrl && Number.isFinite(aid) && aid > 0) {
      const jk = await fetchJikanPoster(aid);
      if (jk) dataUrl = await fetchPosterDataUrl(jk);
    }
    return dataUrl ? json({ ok: true, data_url: dataUrl }) : json({ ok: false, error: "Poster unavailable." }, 404);
  }

  if (!botToken) return json({ error: "DISCORD_BOT_TOKEN secret is missing." }, 503);
  const authHeader = req.headers.get("Authorization") || "";
  if (!authHeader.toLowerCase().startsWith("bearer ")) return json({ error: "Sign in to share recommendations." }, 401);

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: { user }, error: authErr } = await userClient.auth.getUser();
  if (authErr || !user?.id) return json({ error: "Invalid or expired session." }, 401);

  const animeId = Number(body?.anime_id || body?.animeId || 0);
  const clientTitle = String(body?.anime_title || body?.animeTitle || "").trim();
  const guildId = String(body?.guild_id || body?.guildId || "").trim();
  const hex = String(body?.accent_color || body?.accentColor || "").trim().replace(/^#/, "");
  const embedColor = /^[0-9a-fA-F]{6}$/.test(hex) ? parseInt(hex, 16) : DEFAULT_COLOR;
  const clientInfo = body?.anime_info && typeof body.anime_info === "object" ? body.anime_info : {};
  const userRating10 = Number(body?.user_rating10 || clientInfo?.user_rating10 || 0);
  const userNote = String(body?.user_review_note || clientInfo?.user_review_note || "").trim().slice(0, 320);

  if (!Number.isFinite(animeId) || animeId <= 0) return json({ error: "Valid anime_id required." }, 400);

  const dedupeKey = `${user.id}:${animeId}`;
  const now = Date.now();
  const prev = recentSent.get(dedupeKey) || 0;
  if (now - prev < 12_000) return json({ error: `Please wait ${Math.ceil((12_000 - (now - prev)) / 1000)}s.` }, 429);

  const admin = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  const [profRes, cfgRes, aniMeta] = await Promise.all([
    admin.from("profiles").select("username").eq("id", user.id).maybeSingle(),
    (() => {
      let q = admin.from("discord_server_configs").select("guild_id,channel_id,role_id").not("channel_id", "is", null).not("role_id", "is", null);
      return guildId ? q.eq("guild_id", guildId) : q;
    })(),
    fetchAniList(animeId, clientTitle),
  ]);
  if (cfgRes.error) return json({ error: "Unable to read Discord server config." }, 500);

  const configs = (cfgRes.data || []).filter((c: any) => /^[0-9]{15,22}$/.test(String(c.channel_id || "")) && /^[0-9]{15,22}$/.test(String(c.role_id || "")));
  if (!configs.length) return json({ error: "No Discord server completed /setup yet." }, 404);

  const username = String(profRes.data?.username || user.user_metadata?.username || user.email?.split("@")[0] || "Member")
    .trim().replace(/[\r\n@`]/g, "").slice(0, 48) || "Member";

  let posterUrl = cleanHttpUrl(
    aniMeta?.coverImage?.extraLarge || aniMeta?.coverImage?.large || aniMeta?.coverImage?.medium ||
    body?.anime_cover || clientInfo?.cover_image
  );
  if (!posterUrl) posterUrl = await fetchJikanPoster(animeId);
  const bannerUrl = cleanHttpUrl(aniMeta?.bannerImage || body?.anime_banner || clientInfo?.banner_image);

  const title = String(
    aniMeta?.title?.english || clientTitle || aniMeta?.title?.romaji || "Anime Recommendation"
  ).trim().slice(0, 220);
  const nativeTitle = String(
    aniMeta?.title?.native || clientInfo?.native_title ||
    (aniMeta?.title?.romaji && aniMeta.title.romaji.toLowerCase() !== title.toLowerCase() ? aniMeta.title.romaji : "")
  ).trim();
  const isAdult = Boolean(aniMeta?.isAdult || clientInfo?.is_adult);

  const fmtMap: Record<string, string> = { TV: "TV Series", TV_SHORT: "TV Short", MOVIE: "Movie", SPECIAL: "Special", OVA: "OVA", ONA: "ONA", MUSIC: "Music" };
  const stMap: Record<string, string> = { FINISHED: "✅ Finished", RELEASING: "🟢 Airing", NOT_YET_RELEASED: "🗓️ Upcoming", CANCELLED: "❌ Cancelled", HIATUS: "⏸️ Hiatus" };
  const rawFmt = String(aniMeta?.format || clientInfo?.format || "").trim().toUpperCase();
  const isMovie = rawFmt === "MOVIE";
  const fmtLabel = fmtMap[rawFmt] || (rawFmt ? rawFmt.replace(/_/g, " ") : "Anime");
  const episodesNum = Number(aniMeta?.episodes ?? clientInfo?.episodes ?? 0);
  const durLabel = formatDuration(aniMeta?.duration ?? clientInfo?.duration ?? 0, isMovie);
  const releaseStr = formatRelease(aniMeta?.startDate || clientInfo?.startDate, aniMeta?.season || clientInfo?.season, aniMeta?.seasonYear ?? clientInfo?.seasonYear);
  const statusLabel = stMap[String(aniMeta?.status || clientInfo?.status || "").trim().toUpperCase()] || "Available";
  const genres: string[] = (
    (Array.isArray(aniMeta?.genres) && aniMeta.genres.length ? aniMeta.genres : null) ||
    (Array.isArray(clientInfo?.genres) && clientInfo.genres.length ? clientInfo.genres : [])
  ).map((g: unknown) => String(g || "").trim()).filter(Boolean).slice(0, 5);

  const ytId = aniMeta?.trailer?.site === "youtube" && aniMeta?.trailer?.id ? String(aniMeta.trailer.id).trim() : "";
  const trailerUrl = cleanHttpUrl(ytId ? `https://www.youtube.com/watch?v=${ytId}` : clientInfo?.trailer_url);

  const synopsis = stripHtml(aniMeta?.description || clientInfo?.description || "");
  const shortSynopsis = synopsis.length > 280 ? `${synopsis.slice(0, 277).trim()}…` : synopsis;

  const aniScore10 = Number(aniMeta?.averageScore || clientInfo?.average_score || 0) / 10;
  const ratingText = userRating10 > 0
    ? `★ ${(userRating10 / 2).toFixed(1)} / 5 (${userRating10.toFixed(1)}/10)`
    : aniScore10 > 0
    ? `★ ${aniScore10.toFixed(1)} / 10`
    : "";

  const descParts: string[] = [];
  if (nativeTitle) descParts.push(`*${nativeTitle}*${isAdult ? "  •  `18+`" : ""}`);
  else if (isAdult) descParts.push("`18+`");
  if (shortSynopsis) descParts.push(`> ${shortSynopsis}`);
  if (userNote) {
    descParts.push(`\n💬 **${username}'s Note:** *“${userNote}”*`);
  }

  const fields: Array<{ name: string; value: string; inline?: boolean }> = [
    { name: "📺 Type", value: fmtLabel, inline: true },
  ];
  if (isMovie) {
    if (durLabel) fields.push({ name: "⏱️ Runtime", value: durLabel, inline: true });
  } else if (episodesNum > 0) {
    fields.push({ name: "▶️ Episodes", value: `${episodesNum}${durLabel ? ` (${durLabel}/ep)` : ""}`, inline: true });
  } else if (durLabel) {
    fields.push({ name: "⏱️ Duration", value: `${durLabel}/ep`, inline: true });
  }
  fields.push({ name: "📡 Status", value: statusLabel, inline: true });
  if (releaseStr) fields.push({ name: "📅 Released", value: releaseStr, inline: true });
  if (ratingText) fields.push({ name: "⭐ Rating", value: ratingText, inline: true });
  if (genres.length) {
    fields.push({ name: "✦ Genres", value: genres.map((g) => `\`${g}\``).join("  "), inline: false });
  }
  if (trailerUrl) {
    fields.push({ name: "🎬 Trailer", value: `[${title} – Official Trailer](${trailerUrl})`, inline: false });
  }

  const embed: Record<string, unknown> = {
    color: embedColor,
    author: { name: "👑 PREMIUM  •  ANIME UNIVERSE", url: siteUrl },
    title,
    url: siteUrl,
    description: descParts.join("\n\n") || `Recommended by **${username}** on Anime Universe.`,
    fields,
    footer: { text: "✦ Shared from Anime Universe  •  animeuniverse.pages.dev" },
    timestamp: new Date().toISOString(),
  };

  if (posterUrl && bannerUrl) {
    embed.thumbnail = { url: posterUrl };
    embed.image = { url: bannerUrl };
  } else if (posterUrl) {
    embed.image = { url: posterUrl };
  } else if (bannerUrl) {
    embed.image = { url: bannerUrl };
  }

  const buttons: Array<Record<string, unknown>> = [];
  if (trailerUrl) {
    buttons.push({ type: 2, style: 5, label: "Watch Trailer", url: trailerUrl });
  }
  buttons.push({ type: 2, style: 5, label: "Open Anime Universe", url: siteUrl });

  recentSent.set(dedupeKey, now);
  let delivered = 0;
  const errors: string[] = [];

  for (const cfg of configs) {
    try {
      const r = await fetch(`${DISCORD_API}/channels/${cfg.channel_id}/messages`, {
        method: "POST",
        headers: {
          Authorization: `Bot ${botToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          content: `By: ${username} <@&${cfg.role_id}>`,
          allowed_mentions: { parse: [], roles: [String(cfg.role_id)] },
          embeds: [embed],
          components: [{ type: 1, components: buttons }],
        }),
      });
      if (!r.ok) {
        const e = await r.json().catch(() => ({}));
        errors.push(`Guild ${cfg.guild_id}: ${e?.message || `HTTP ${r.status}`}`);
        continue;
      }
      delivered += 1;
    } catch (e: any) {
      errors.push(`Guild ${cfg.guild_id}: ${e?.message || "Network error"}`);
    }
  }

  if (!delivered) {
    recentSent.delete(dedupeKey);
    return json({ error: errors[0] || "Failed to post to Discord." }, 502);
  }
  return json({ ok: true, username, anime_id: animeId, delivered_servers: delivered });
});
