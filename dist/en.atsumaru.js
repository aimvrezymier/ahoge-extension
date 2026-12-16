var source = null;
const META = {"id":"en.atsumaru","name":"Atsumaru","lang":"en","version":"1.0.1","nsfw":false,"baseUrl":"https://atsu.moe","upstream":"src/en/atsumaru"};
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

// Atsumaru (atsu.moe) JSON API, the one its web app calls. Port of keiyoushi src/en/atsumaru (Apache-2.0).
const BASE = META.baseUrl;
const HEADERS = { Referer: BASE + "/" };
const LIMIT = 40;
const BROWSE_TYPES = ["Manga", "Manwha", "Manhua", "OEL"];

async function api(path) {
  const res = ensureOk(await http.get(BASE + path, { headers: HEADERS }));
  return JSON.parse(res.body);
}

// Images are served from the cdn subdomain; the main host answers 410 for them.
function staticUrl(path) {
  if (!path) return "";
  const p = String(path);
  let url;
  if (/^https?:/.test(p)) url = p;
  else if (p.indexOf("//") === 0) url = "https:" + p;
  else url = BASE + "/static/" + p.replace(/^\//, "").replace(/^static\//, "");
  return url.replace(/^https?:\/\/(?:www\.)?atsu\.moe\//, "https://cdn.atsu.moe/");
}

function cover(m) {
  const image = (v) => (v && typeof v === "object" ? v.largeImage || v.image : v);
  // Search documents carry only posterMedium.
  const poster = m.posterMedium ? String(m.posterMedium).replace("-medium.", "-large.") : "";
  return staticUrl(m.largeImage || image(m.imagePath) || image(m.poster) || m.image || poster);
}

// "/manga/<id>"
const idOf = (url) => pathOf(url).split("/").filter(Boolean)[1];
const stub = (m) => ({ url: "/manga/" + m.id, title: m.title || m.englishTitle || "", cover: cover(m) });

// The site's home lists (/api/home2/<path>).
async function browse(path, page, o) {
  const opts = o || {};
  const types = opts.types || BROWSE_TYPES;
  const pairs = [["offset", (page - 1) * LIMIT], ["limit", LIMIT]];
  if (types.length) pairs.push(["types", types.join(",")]);
  pairs.push(["mediums", "Comic"]);
  if (opts.timeframe) pairs.push(["timeframe", opts.timeframe]);
  if (opts.adult) pairs.push(["adult", "1"]);
  if (opts.included && opts.included.length) pairs.push(["includedTags", opts.included.join(",")]);
  if (opts.excluded && opts.excluded.length) pairs.push(["excludedTags", opts.excluded.join(",")]);
  const json = await api("/api/home2/" + path + "?" + query(pairs));
  const items = json.items || [];
  return { manga: items.map(stub), hasNextPage: items.length >= LIMIT };
}

// Search and filters follow the site's explore page (keiyoushi 6047e9736). Sorts with a search
// index field query the index; the rest, and Popularity with a timeframe, read a home list.
const SORTS = [
  { value: "popularity", label: "Popularity", index: "views:desc", home: "popular", timeframe: true },
  { value: "trending", label: "Trending", index: "trending:desc" },
  { value: "added", label: "Recently added", index: "dateAdded:desc" },
  { value: "release", label: "Release date", index: "releaseDate:desc" },
  { value: "rated", label: "Top rated", index: "mbRating:desc" },
  { value: "title", label: "Title", index: "title:asc" },
  { value: "hotUpdates", label: "Hot updates", home: "hotUpdates" },
  { value: "recentlyUpdated", label: "Recently updated", home: "recentlyUpdated" },
  { value: "rising", label: "Rising", home: "rising" },
  { value: "hotArrivals", label: "Hot arrivals", home: "hotArrivals" },
  { value: "mostBookmarked", label: "Most bookmarked", home: "mostBookmarked", timeframe: true },
  { value: "mostTalkedAbout", label: "Most talked about", home: "mostTalkedAbout", timeframe: true },
  { value: "bingeWorthy", label: "Binge-worthy", home: "bingeWorthy" },
  { value: "mostPolarizing", label: "Most polarizing", home: "mostPolarizing" },
  { value: "hiddenGems", label: "Hidden gems", home: "hiddenGems" },
  { value: "random", label: "Random", random: true },
];
const TIMEFRAMES = [
  { value: "all", label: "All time" },
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
];
const ADULT = [
  { value: "hide", label: "Hide" },
  { value: "show", label: "Show" },
  { value: "only", label: "Only" },
];

let available = null;
async function loadAvailable() {
  if (!available) available = await api("/api/explore/availableFilters");
  return available;
}

async function filters() {
  let data = {};
  try {
    data = await loadAvailable();
  } catch (e) {
    data = {};
  }
  const list = (items) => (Array.isArray(items) ? items.filter((x) => x && x.id && x.name) : []);
  const out = [];
  const genres = list(data.genres);
  if (genres.length) out.push({ type: "group", key: "genres", name: "Genres", filters: genres.map((g) => ({ type: "tristate", key: String(g.id), name: g.name })) });
  out.push({ type: "text", key: "tagsInclude", name: "Include tags (comma-separated names)" });
  out.push({ type: "text", key: "tagsExclude", name: "Exclude tags (comma-separated names)" });
  const types = list(data.types);
  if (types.length) out.push({ type: "group", key: "types", name: "Manga type", filters: types.map((t) => ({ type: "checkbox", key: String(t.id), name: t.name })) });
  const statuses = list(data.statuses);
  if (statuses.length) out.push({ type: "group", key: "statuses", name: "Publishing status", filters: statuses.map((t) => ({ type: "checkbox", key: String(t.id), name: t.name })) });
  out.push(
    { type: "text", key: "years", name: "Years (e.g. 2019, 2020)" },
    { type: "text", key: "minChapters", name: "Minimum chapters" },
    { type: "text", key: "maxChapters", name: "Maximum chapters" },
    { type: "select", key: "sort", name: "Sort by", options: SORTS.map((x) => ({ value: x.value, label: x.label })) },
    { type: "select", key: "timeframe", name: "Timeframe (Popularity, Most bookmarked, Most talked about)", options: TIMEFRAMES },
    { type: "header", name: "Hot updates and the sorts below it, and Popularity with a timeframe, ignore status, year, chapter and official filters, and treat adult Show as Hide" },
    { type: "select", key: "adult", name: "Adult content", options: ADULT },
    { type: "checkbox", key: "official", name: "Only official translations" },
  );
  return out;
}

// Tag names typed by the user, mapped to the site's tag ids (case-insensitive).
async function tagIds(text) {
  const names = String(text || "").split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
  if (!names.length) return [];
  const tags = (await loadAvailable()).tags || [];
  const ids = [];
  names.forEach((n) => {
    const hit = tags.filter((t) => String(t.name).toLowerCase() === n)[0];
    if (hit) ids.push(String(hit.id));
  });
  return ids;
}

const quoted = (ids) => ids.map((x) => "`" + x + "`").join(",");
const checked = (group) => Object.keys(group || {}).filter((k) => group[k] === true);
const tri = (group, v) => Object.keys(group || {}).filter((k) => group[k] === v);
const toInt = (t) => (/^\s*\d+\s*$/.test(String(t || "")) ? parseInt(t, 10) : null);

// The site's seeded shuffle over its two random index fields.
let randomSeed = 1;
function randomSort(seed) {
  const first = seed % 2 === 0 ? "shuffleA" : "shuffleB";
  const second = seed % 2 === 0 ? "shuffleB" : "shuffleA";
  return (seed >>> 1) & 1
    ? "_eval(" + first + ":<=" + seed + "):desc," + first + ":desc," + second + ":desc"
    : "_eval(" + first + ":>=" + seed + "):desc," + first + ":asc," + second + ":asc";
}

async function explore(q, page, f) {
  const opts = f || {};
  const text = String(q || "").trim();
  const sort = SORTS.filter((x) => x.value === opts.sort)[0] || SORTS[0];
  const timeframe = opts.timeframe || "all";
  const adult = opts.adult || "hide";
  const genresIn = tri(opts.genres, 1);
  const genresOut = tri(opts.genres, 2);
  const tagsIn = await tagIds(opts.tagsInclude);
  const tagsOut = await tagIds(opts.tagsExclude);
  const types = checked(opts.types);

  const home = sort.home && (!sort.index || (sort.timeframe && timeframe !== "all")) ? sort.home : null;
  if (!text && home) {
    return browse(home, page, {
      types,
      included: genresIn.concat(tagsIn),
      excluded: genresOut.concat(tagsOut),
      timeframe: sort.timeframe ? timeframe : null,
      adult: adult === "only",
    });
  }

  const filterBy = [];
  genresIn.forEach((g) => filterBy.push("genreIds:=`" + g + "`"));
  if (genresOut.length) filterBy.push("genreIds:!=[" + quoted(genresOut) + "]");
  tagsIn.forEach((t) => filterBy.push("tagIds:=`" + t + "`"));
  if (tagsOut.length) filterBy.push("tagIds:!=[" + quoted(tagsOut) + "]");
  // The site's data spells Manhwa "Manwha".
  const typeIds = [];
  types.forEach((t) => (t === "Manhwa" ? typeIds.push(t, "Manwha") : typeIds.push(t)));
  if (typeIds.length) filterBy.push("type:=[" + quoted(typeIds) + "]");
  filterBy.push("medium:!=[`Novel`]");
  const statuses = checked(opts.statuses);
  if (statuses.length) filterBy.push("status:=[" + quoted(statuses) + "]");
  const years = String(opts.years || "").split(",").map(toInt).filter((y) => y !== null);
  if (years.length) filterBy.push("releaseYear:=[" + years.join(",") + "]");
  const min = toInt(opts.minChapters);
  const max = toInt(opts.maxChapters);
  if (min !== null) filterBy.push("chapterCount:>=" + min);
  if (max !== null) filterBy.push("chapterCount:<=" + max);
  if (adult === "only") filterBy.push("isAdult:=true");
  else {
    if (adult === "hide") filterBy.push("isAdult:=false");
    if (!text) filterBy.push("mbContentRating:!=[`Pornographic`]");
  }
  if (opts.official === true) filterBy.push("officialTranslation:=true");
  if (sort.value === "rated") filterBy.push("mbRating:>0");
  if (sort.value === "popularity") filterBy.push("views:>0");
  filterBy.push("hidden:!=true");

  const pairs = [
    ["q", text || "*"],
    ["query_by", "title,englishTitle,otherNames,authors,acronyms"],
    ["query_by_weights", "4,3,2,2,1"],
    ["num_typos", "4,3,2,1,0"],
    ["prefix", "true,true,true,true,false"],
    ["include_fields", "id,title,posterMedium"],
    ["filter_by", filterBy.join(" && ")],
    ["page", page],
    ["per_page", LIMIT],
  ];
  if (text) pairs.push(["infix", "off,off,fallback,off,off"]);
  else {
    if (sort.random && page === 1) randomSeed = 1 + Math.floor(Math.random() * 2147483646);
    pairs.push(["sort_by", sort.random ? randomSort(randomSeed) : sort.index]);
  }
  const json = await api("/collections/manga/documents/search?" + query(pairs));
  const hits = json.hits || [];
  const perPage = (json.request_params && json.request_params.per_page) || LIMIT;
  return { manga: hits.map((h) => stub(h.document)), hasNextPage: json.page * perPage < json.found };
}

const names = (list) => (Array.isArray(list) ? list.map((x) => (typeof x === "string" ? x : x && x.name)).filter(Boolean) : []);
const STATUS = { ongoing: "ongoing", completed: "completed", hiatus: "hiatus", canceled: "cancelled", cancelled: "cancelled" };

source = {
  popular: (page) => browse("popular", page, { timeframe: "daily" }),
  latest: (page) => browse("recentlyUpdated", page),
  filters,
  search: explore,

  async details(url) {
    const m = (await api("/api/manga/page?id=" + encodeURIComponent(idOf(url)))).mangaPage;
    const people = Array.isArray(m.authors) ? m.authors : [];
    const byType = (type) =>
      unique(people.filter((a) => typeof a === "object" && a.type === type).map((a) => a.name)).join(", ");
    let description = m.synopsis || "";
    const alt = (m.otherNames || []).filter(Boolean);
    if (alt.length) description += (description ? "\n\n" : "") + "Alternative names:\n" + alt.map((n) => "- " + n).join("\n");
    const genres = names(m.genres);
    if (m.type) genres.unshift(m.type === "Manwha" ? "Manhwa" : m.type);
    return {
      title: m.title,
      cover: cover(m),
      author: byType("Author") || unique(names(people)).join(", "),
      artist: byType("Artist"),
      description,
      genres: unique(genres),
      status: STATUS[String(m.status || "").toLowerCase().trim()] || "unknown",
    };
  },

  async chapters(url) {
    const id = idOf(url);
    const page = (await api("/api/manga/page?id=" + encodeURIComponent(id))).mangaPage;
    const all = (await api("/api/manga/allChapters?mangaId=" + encodeURIComponent(id))).chapters || [];
    const groups = {};
    const scores = {};
    for (const s of page.scanlators || []) {
      groups[s.id] = s.name;
      scores[s.id] = s.score;
    }
    // Several groups often upload the same chapter; keep the best-voted upload of each number.
    const best = {};
    for (const c of all) {
      const key = String(c.number);
      const prev = best[key];
      const score = (c2) => (scores[c2.scanlationMangaId] === undefined ? -1e9 : scores[c2.scanlationMangaId]);
      if (!prev || score(c) > score(prev) || (score(c) === score(prev) && (c.createdAt || 0) > (prev.createdAt || 0))) best[key] = c;
    }
    return Object.keys(best)
      .map((k) => best[k])
      .sort((a, b) => b.number - a.number)
      .map((c) => ({
        url: "/read/" + id + "/" + c.id,
        name: c.title || "Chapter " + c.number,
        number: Number(c.number),
        date: typeof c.createdAt === "number" ? c.createdAt : parseDate(c.createdAt),
        scanlator: groups[c.scanlationMangaId] || null,
      }));
  },

  async pages(url) {
    const parts = pathOf(url).split("/").filter(Boolean);
    const json = await api("/api/read/chapter?" + query([["mangaId", parts[1]], ["chapterId", parts[2]]]));
    return ((json.readChapter && json.readChapter.pages) || []).map((p) => ({ url: staticUrl(p.image), headers: HEADERS }));
  },
};
