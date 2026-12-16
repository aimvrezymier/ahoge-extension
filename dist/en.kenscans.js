var source = null;
const META = {"id":"en.kenscans","name":"Ken Scans","lang":"en","version":"1.0.1","nsfw":false,"baseUrl":"https://kencomics.com","template":"renascans","upstream":"src/en/kenscans"};
// Helpers available to every source. Plain functions: no URL/fetch exist in the host.

function pathOf(url) {
  const match = String(url).match(/^(?:[a-z][a-z0-9+.-]*:)?\/\/[^/?#]+([^?#]*)/i);
  if (!match) return String(url).replace(/[?#].*$/, "");
  return match[1] || "/";
}

function query(pairs) {
  return pairs.map(([k, v]) => k + "=" + encodeURIComponent(String(v))).join("&");
}

function parseStatus(text) {
  const t = String(text || "").toLowerCase();
  if (/\b(?:not|in|un)\s*(?:completed?|finished)\b/.test(t)) return "ongoing";
  if (/\b(?:completed?|finished|concluded|ended|end)\b/.test(t)) return "completed";
  if (/\b(?:on.?going|publishing|releasing|en curso|em andamento)\b/.test(t)) return "ongoing";
  if (/\b(?:hiatus|on.?hold|paused)\b/.test(t)) return "hiatus";
  if (/\b(?:cancel(?:l?ed)?|dropped|discontinued)\b/.test(t)) return "cancelled";
  return "unknown";
}

const UNIT_MS = {
  second: 1000, sec: 1000, minute: 60000, min: 60000, hour: 3600000, hr: 3600000,
  day: 86400000, week: 604800000, month: 2592000000, year: 31536000000,
};

const MONTHS = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3, may: 4,
  jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8, september: 8,
  oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
};

// Midnight UTC for a calendar date, or null if the date does not exist (e.g. Feb 30).
function utcDate(year, month, day) {
  const ms = Date.UTC(year, month, day);
  const d = new Date(ms);
  return d.getUTCFullYear() === year && d.getUTCMonth() === month && d.getUTCDate() === day ? ms : null;
}

// Relative ("2 days ago", "an hour ago", "yesterday") and absolute dates. Absolute formats are
// parsed explicitly (never via Date.parse on free text) so results match across engines:
// YYYY-MM-DD[Thh:mm[:ss[.fff]][Z|+hh:mm]], "Mon D, YYYY", "D Month YYYY", MM/DD/YYYY (US order).
// A time without an offset is treated as UTC.
function parseDate(text, now) {
  const t = String(text || "").trim().toLowerCase();
  const current = now === undefined ? Date.now() : now;
  if (!t) return null;
  if (t === "today" || t === "just now") return current;
  if (t === "yesterday") return current - UNIT_MS.day;
  const rel = t.match(/(\d+|an?)\s*(second|sec|minute|min|hour|hr|day|week|month|year)s?\s*ago/);
  if (rel) return current - (/^\d/.test(rel[1]) ? Number(rel[1]) : 1) * UNIT_MS[rel[2]];
  let m = t.match(/^(\d{4})-(\d{2})-(\d{2})(?:[t ](\d{2}):(\d{2})(?::(\d{2})(\.\d+)?)?\s*(z|[+-]\d{2}:?\d{2})?)?$/);
  if (m) {
    if (m[4] === undefined) return utcDate(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
    let zone = m[8] === undefined ? "Z" : m[8].toUpperCase();
    if (/^[+-]\d{4}$/.test(zone)) zone = zone.slice(0, 3) + ":" + zone.slice(3);
    const iso = m[1] + "-" + m[2] + "-" + m[3] + "T" + m[4] + ":" + m[5] + ":" + (m[6] || "00") + (m[7] || "") + zone;
    const parsed = Date.parse(iso);
    return Number.isNaN(parsed) ? null : parsed;
  }
  m = t.match(/^([a-z]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  if (m && m[1] in MONTHS) return utcDate(Number(m[3]), MONTHS[m[1]], Number(m[2]));
  m = t.match(/^(\d{1,2})\s+([a-z]+)\.?,?\s+(\d{4})$/);
  if (m && m[2] in MONTHS) return utcDate(Number(m[3]), MONTHS[m[2]], Number(m[1]));
  m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m) return utcDate(Number(m[3]), Number(m[1]) - 1, Number(m[2]));
  return null;
}

function chapterNumber(name) {
  const text = String(name || "");
  const tagged = text.match(/(?:chapter|ch\.?|episode|ep\.?)\s*(\d+(?:\.\d+)?)/i);
  if (tagged) return Number(tagged[1]);
  const any = text.match(/\d+(?:\.\d+)?/);
  return any ? Number(any[0]) : -1;
}

function imageUrl(element) {
  if (!element) return "";
  for (const name of ["data-src", "data-lazy-src", "data-cfsrc", "src"]) {
    if (!element.attr(name).trim()) continue; // absUrl of an empty attribute is the base url
    const value = element.absUrl(name);
    if (value && !/^\s*data:/i.test(value)) return value.trim();
  }
  return "";
}

function unique(values) {
  const seen = new Set();
  return values.filter((v) => {
    const key = String(v).toLowerCase();
    if (!v || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function ensureOk(response) {
  if (response.status >= 400) throw new Error("HTTP " + response.status + " for " + response.url);
  return response;
}

// Renascans theme (JSON API at <host>/api/v1). Port of keiyoushi lib-multisrc/renascans (Apache-2.0).
// Manga urls are "/manga/<slug>", chapter urls "/manga/<slug>/chapter-<n>#<chapter id>".
function Renascans(config) {
  const c = Object.assign(
    {
      pageSize: 24,
      showLocked: false, // coin chapters only open after unlocking them on the site
    },
    config,
  );
  const base = c.baseUrl.replace(/\/$/, "");
  const api = base + "/api/v1";
  const headers = { Referer: base + "/", Accept: "application/json" };

  async function get(url) {
    return ensureOk(await http.get(url, { headers }));
  }
  async function getJson(url) {
    return JSON.parse((await get(url)).body);
  }

  const SORTS = [
    { value: "newest", label: "Latest update" },
    { value: "popular", label: "Popular" },
    { value: "title", label: "A - Z" },
    { value: "chapters", label: "Most chapters" },
  ];
  const AVAILABILITY = [
    { value: "", label: "Any" },
    { value: "on_sale", label: "On sale" },
    { value: "full_price", label: "Full price" },
  ];
  const TEXT_FILTERS = [
    { key: "min_chapters", name: "Minimum chapters" },
    { key: "max_chapters", name: "Maximum chapters" },
    { key: "created_after", name: "Added after (YYYY-MM-DD)" },
    { key: "created_before", name: "Added before (YYYY-MM-DD)" },
  ];
  const STATUS = { ongoing: "ongoing", completed: "completed", hiatus: "hiatus", cancelled: "cancelled", dropped: "cancelled" };
  const statusOf = (s) => STATUS[String(s || "").toLowerCase()] || "unknown";

  // Site paths are used as they are when absolute, otherwise under /uploads/.
  const uploadPath = (p) => (/^(https?:)?\//.test(p) ? p : "/uploads/" + p);
  const absolute = (p) => {
    const path = uploadPath(String(p));
    if (/^https?:/.test(path)) return path;
    if (path.indexOf("//") === 0) return "https:" + path;
    return base + path;
  };
  // Covers come as an images.weserv.nl proxy url around the site's storage host.
  function coverOf(p) {
    if (!p) return "";
    const url = absolute(p);
    const m = /^https?:\/\/images\.weserv\.nl\/?\?(.*)$/.exec(url);
    if (!m) return url;
    const pair = m[1].split("&").filter((kv) => kv.indexOf("url=") === 0)[0];
    if (!pair) return url;
    const origin = decodeURIComponent(pair.slice(4)).replace(/^ssl:/, "");
    return /^https?:/.test(origin) ? origin : "https://" + origin;
  }
  const typeGenre = (type) => (type ? String(type).charAt(0).toUpperCase() + String(type).slice(1) : null);
  const genresOf = (m) => unique([typeGenre(m.type)].concat(m.genres || []).filter(Boolean));

  const stub = (m) => ({ url: "/manga/" + m.slug, title: String(m.title || "").trim(), cover: coverOf(m.cover) });
  // "/manga/<slug>" (also "/series/<slug>" and Iken's old "slug#postId").
  function slugOf(url) {
    const parts = pathOf(url).split("#")[0].split("/").filter(Boolean);
    if (parts.length >= 2 && (parts[0] === "manga" || parts[0] === "series")) return parts[1];
    if (parts.length === 1) return parts[0];
    throw new Error("Not a series url: " + url);
  }

  async function list(page, q, f) {
    const offset = (page - 1) * c.pageSize;
    const pairs = [["limit", c.pageSize], ["offset", offset]];
    pairs.push(["sort", (f && f.sort) || "popular"]);
    const text = String(q || "").trim();
    if (text) pairs.push(["q", text]);
    const included = [];
    const excluded = [];
    const genres = (f && f.genres) || {};
    Object.keys(genres).forEach((k) => {
      if (genres[k] === 1) included.push(k);
      if (genres[k] === 2) excluded.push(k);
    });
    if (included.length) pairs.push(["genres", included.join(",")]);
    if (excluded.length) pairs.push(["exclude_genres", excluded.join(",")]);
    if (f && f.availability) pairs.push(["availability", f.availability]);
    TEXT_FILTERS.forEach((t) => {
      const v = f && String(f[t.key] || "").trim();
      if (v) pairs.push([t.key, v]);
    });
    const res = await get(api + "/manga?" + query(pairs));
    const items = JSON.parse(res.body);
    const manga = (Array.isArray(items) ? items : []).map(stub);
    const total = parseInt(res.headers["x-total-count"], 10);
    const hasNextPage = Number.isNaN(total) ? manga.length >= c.pageSize : offset + manga.length < total;
    return { manga, hasNextPage };
  }

  let genreCache = null;
  async function filters() {
    if (!genreCache) {
      try {
        const data = await getJson(api + "/genres");
        genreCache = (Array.isArray(data) ? data : []).map((g) => String(g.title || "").trim()).filter(Boolean);
      } catch (e) {
        genreCache = null;
      }
    }
    const out = [{ type: "select", key: "sort", name: "Sort by", options: SORTS, default: "popular" }];
    if (genreCache && genreCache.length) {
      out.push({ type: "group", key: "genres", name: "Genres", filters: genreCache.map((g) => ({ type: "tristate", key: g, name: g })) });
    }
    out.push({ type: "select", key: "availability", name: "Availability", options: AVAILABILITY });
    TEXT_FILTERS.forEach((t) => out.push({ type: "text", key: t.key, name: t.name }));
    return out;
  }

  const seriesJson = (url) => getJson(api + "/manga/" + encodeURIComponent(slugOf(url)));

  function chapterOf(slug, ch) {
    const number = Number(ch.chapter_number);
    const label = Number.isNaN(number) ? String(ch.chapter_number) : String(number);
    const when = (ch.released_at && String(ch.released_at)) || ch.created_at;
    return {
      url: "/manga/" + slug + "/chapter-" + label + "#" + ch.id,
      name: (ch.is_locked ? "🔒 " : "") + "Chapter " + label,
      number: Number.isNaN(number) ? -1 : number,
      date: when ? parseDate(String(when).replace(/\.\d+/, "")) : null,
      scanlator: null,
    };
  }

  return {
    popular: (page) => list(page, "", { sort: "popular" }),
    latest: (page) => list(page, "", { sort: "newest" }),
    search: (q, page, f) => list(page, q, f || {}),
    filters,

    async details(url) {
      const m = await seriesJson(url);
      let description = m.description ? html.parse("<div>" + m.description + "</div>", base).text() : "";
      if (m.release_year) description = ("Released: " + m.release_year + "\n\n" + description).trim();
      if (m.alt_titles && String(m.alt_titles).trim()) description = (description + "\n\nAlternative Names: " + String(m.alt_titles).trim()).trim();
      return {
        title: String(m.title || "").trim(),
        cover: coverOf(m.cover),
        author: String(m.author || "").trim(),
        artist: String(m.artist || "").trim(),
        description,
        genres: genresOf(m),
        status: statusOf(m.status),
      };
    },

    async chapters(url) {
      const m = await seriesJson(url);
      const slug = m.slug || slugOf(url);
      // The API lists oldest first.
      return (m.chapters || [])
        .filter((ch) => c.showLocked || !ch.is_locked)
        .slice()
        .reverse()
        .map((ch) => chapterOf(slug, ch));
    },

    async pages(url) {
      const id = String(url).split("#")[1];
      if (!id || !/^\d+$/.test(id)) throw new Error("Refresh the chapter list");
      const data = await getJson(api + "/chapters/" + id);
      // Page links are signed for up to 30 minutes.
      return (data.content || []).map((p) => ({ url: absolute(p), headers: { Referer: base + "/" } }));
    },
  };
}

source = Renascans({
  baseUrl: META.baseUrl,
});
