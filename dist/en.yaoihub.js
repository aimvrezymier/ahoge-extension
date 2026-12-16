var source = null;
const META = {"id":"en.yaoihub","name":"Yaoihub","lang":"en","version":"1.0.1","nsfw":true,"baseUrl":"https://yaoihub.io","upstream":"src/en/yaoihub"};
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

// YaoiHub left Madara for a Next.js site at yaoihub.io. Ported from keiyoushi src/en/yaoihub
// (Apache-2.0). Lists and series metadata come from the HTML; the chapter list and the reader
// images from the Next.js flight data the page embeds. Manga urls are "/read/<slug>", chapter
// urls "/read/<slug>/<chapter slug>"; entries saved under Madara ("/manga/<slug>/…") still work.
const HEADERS = { Referer: META.baseUrl + "/" };
const STATUSES = { Ongoing: "ongoing", Completed: "completed", "On hiatus": "hiatus", Cancelled: "cancelled" };

async function getDocument(url) {
  const res = ensureOk(await http.get(url, { headers: HEADERS }));
  return html.parse(res.body, res.url);
}

// Covers go through Next.js's resizer; its `url` parameter is the original file.
function coverOf(img) {
  if (!img) return "";
  const src = img.attr("src") || String(img.attr("srcset")).split(" ")[0];
  const m = /[?&]url=([^&]+)/.exec(src);
  const path = m ? decodeURIComponent(m[1]) : src;
  if (!path) return "";
  return /^https?:/.test(path) ? path : META.baseUrl + (path.charAt(0) === "/" ? "" : "/") + path;
}

function listing(doc, page) {
  const manga = unique(
    doc.select("a[href^=/read/]").filter((a) => a.selectFirst("h3")).map((a) =>
      JSON.stringify({ url: "/read/" + a.attr("href").split("/read/")[1].split(/[/?#]/)[0], title: a.selectFirst("h3").text(), cover: coverOf(a.selectFirst("img")) }),
    ),
  ).map((s) => JSON.parse(s));
  const next = doc.select("a[href*=page=]").some((a) => new RegExp("[?&]page=" + (page + 1) + "(&|$)").test(a.attr("href")));
  return { manga, hasNextPage: next };
}

// Slugs from "/read/<slug>[/<chapter>]" or Madara's "/manga/<slug>[/<chapter>]/".
function slugs(url) {
  const parts = pathOf(url).split(/[?#]/)[0].split("/").filter(Boolean);
  if ((parts[0] === "read" || parts[0] === "manga") && parts[1]) return { series: parts[1], chapter: parts[2] || null };
  throw new Error("Not a YaoiHub url: " + url);
}

// The page's self.__next_f.push([1,"…"]) chunks, joined.
function flightOf(doc) {
  const out = [];
  doc.select("script").forEach((s) => {
    const re = /self\.__next_f\.push\(\[1,("(?:\\.|[^"\\])*")\]\)/g;
    let m;
    const text = s.data();
    while ((m = re.exec(text))) out.push(JSON.parse(m[1]));
  });
  return out.join("");
}

// End index of the JSON value starting at text[start] ("{" or "["), aware of strings.
function balancedEnd(text, start) {
  let depth = 0;
  let inString = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (ch === "\\") i++;
      else if (ch === '"') inString = false;
    } else if (ch === '"') inString = true;
    else if (ch === "{" || ch === "[") depth++;
    else if (ch === "}" || ch === "]") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

// The first JSON object in the flight data holding `key` whose parsed value passes `ok`.
function findObject(flight, key, ok) {
  let at = flight.indexOf('"' + key + '":');
  while (at !== -1) {
    let start = flight.lastIndexOf("{", at);
    for (let tries = 0; start !== -1 && tries < 8; tries++) {
      const end = balancedEnd(flight, start);
      if (end > at) {
        try {
          const value = JSON.parse(flight.slice(start, end + 1));
          if (ok(value)) return value;
        } catch (e) {
          // Not a whole object; try the enclosing one.
        }
      }
      start = flight.lastIndexOf("{", start - 1);
    }
    at = flight.indexOf('"' + key + '":', at + 1);
  }
  return null;
}

async function popular(page) {
  return listing(await getDocument(META.baseUrl + "/manga?" + query([["sort", "popular"], ["page", page]])), page);
}

source = {
  popular,
  latest: async (page) => listing(await getDocument(META.baseUrl + "/manga?" + query([["sort", "updated"], ["page", page]])), page),
  async search(q, page) {
    const text = String(q || "").trim();
    if (!text) return popular(page);
    return listing(await getDocument(META.baseUrl + "/search?" + query([["q", text], ["page", page]])), page);
  },

  async details(url) {
    const doc = await getDocument(META.baseUrl + "/read/" + slugs(url).series);
    const ld = doc.selectFirst("script[type=application/ld+json]");
    if (!ld) throw new Error("Series data not found on " + url);
    const series = JSON.parse(ld.data());
    // The badges (type link, status, age) sit just before the visible title.
    const badges = doc.select("main div:has(> span)").filter((d) => d.select("span").some((s) => STATUSES[s.text()]))[0];
    const status = badges ? badges.select("span").map((s) => STATUSES[s.text()]).filter(Boolean)[0] : null;
    const type = badges && badges.selectFirst("a") ? badges.selectFirst("a").text() : null;
    let description = String(series.description || "").trim();
    const alts = (series.alternateName || []).filter(Boolean);
    if (alts.length) description = (description + "\n\nAlternative Names: " + alts.join(", ")).trim();
    return {
      title: String(series.name || "").trim(),
      cover: series.image || "",
      author: (series.author || []).map((a) => (a && a.name) || a).filter((a) => typeof a === "string").join(", "),
      artist: (series.illustrator || []).map((a) => (a && a.name) || a).filter((a) => typeof a === "string").join(", "),
      description,
      genres: unique([type].concat(series.genre || []).filter(Boolean)),
      status: status || "unknown",
    };
  },

  async chapters(url) {
    const slug = slugs(url).series;
    const flight = flightOf(await getDocument(META.baseUrl + "/read/" + slug));
    const data = findObject(flight, "chapters", (v) => Array.isArray(v.chapters) && "mangaSlug" in v);
    if (!data) throw new Error("Chapter list not found on " + url);
    return data.chapters
      .slice()
      .reverse()
      .map((ch) => {
        const number = Number(ch.number);
        const title = ch.title && String(ch.title).trim();
        return {
          url: "/read/" + slug + "/" + ch.slug,
          name: "Chapter " + (Number.isNaN(number) ? ch.number : number) + (title ? " - " + title : ""),
          number: Number.isNaN(number) ? -1 : number,
          date: ch.publishedAt ? parseDate(String(ch.publishedAt).replace(/\.\d+/, "")) : null,
          scanlator: null,
        };
      });
  },

  async pages(url) {
    const ids = slugs(url);
    if (!ids.chapter) throw new Error("Not a chapter url: " + url);
    const flight = flightOf(await getDocument(META.baseUrl + "/read/" + ids.series + "/" + ids.chapter));
    const chapter = findObject(flight, "images", (v) => Array.isArray(v.images) && v.images.length > 0 && v.images[0].url);
    if (!chapter) throw new Error("Pages not found on " + url);
    return chapter.images
      .slice()
      .sort((a, b) => (a.position || 0) - (b.position || 0))
      .map((img) => ({ url: img.url, headers: HEADERS }));
  },
};
