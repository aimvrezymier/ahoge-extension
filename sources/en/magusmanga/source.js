// Magus Manga's JSON API (api.<host>/api), the one its site calls. Ported from keiyoushi
// src/en/magusmanga (Apache-2.0). Manga urls are "/series/<slug>#<id>", chapter urls
// "/series/<slug>/<chapter slug>#<id>"; Iken's old urls have the same shape.
const API = META.baseUrl.replace("https://", "https://api.") + "/api";
const HEADERS = { Referer: META.baseUrl + "/", Origin: META.baseUrl };

async function api(path, pairs) {
  const res = ensureOk(await http.get(API + path + (pairs && pairs.length ? "?" + query(pairs) : ""), { headers: HEADERS }));
  return JSON.parse(res.body);
}

const STATUS = { ONGOING: "ongoing", MASS_RELEASED: "ongoing", COMING_SOON: "ongoing", COMPLETED: "completed", HIATUS: "hiatus", CANCELLED: "cancelled", DROPPED: "cancelled" };
const isNovel = (s) => s.type === "NOVEL";
const stub = (s) => ({ url: "/series/" + s.slug + "#" + s.id, title: String(s.title || "").trim(), cover: s.cover || "" });

// "/series/<slug>[/<chapter>][#id]"
function slugs(url) {
  const parts = pathOf(String(url).split("#")[0]).split("/").filter(Boolean);
  if (parts[0] !== "series" || !parts[1]) {
    // Iken stored a bare "slug#id"
    if (parts.length === 1) return { series: parts[0], chapter: null };
    throw new Error("Not a Magus Manga url: " + url);
  }
  return { series: parts[1], chapter: parts[2] || null };
}

const SORTS = [
  { value: "popular", label: "Popular" },
  { value: "latest", label: "Latest" },
  { value: "newest", label: "Newest" },
  { value: "alphabetical", label: "Alphabetical" },
];
const STATUSES = [
  { value: "", label: "All" },
  { value: "ONGOING", label: "Ongoing" },
  { value: "COMPLETED", label: "Completed" },
  { value: "HIATUS", label: "Hiatus" },
  { value: "CANCELLED", label: "Cancelled" },
  { value: "DROPPED", label: "Dropped" },
  { value: "MASS_RELEASED", label: "Mass released" },
  { value: "COMING_SOON", label: "Coming soon" },
];
const TYPES = [
  { value: "", label: "All" },
  { value: "MANGA", label: "Manga" },
  { value: "MANHUA", label: "Manhua" },
  { value: "MANHWA", label: "Manhwa" },
];
let genreOptions = null;

async function filters() {
  if (!genreOptions) {
    try {
      const genres = await api("/v1/series/genres", []);
      genreOptions = [{ value: "", label: "All" }].concat(
        (Array.isArray(genres) ? genres : []).filter((g) => g.slug && g.name).map((g) => ({ value: g.slug, label: String(g.name).trim() })),
      );
    } catch (e) {
      genreOptions = null;
    }
  }
  const out = [
    { type: "header", name: "Filters are ignored when searching by title" },
    { type: "sort", key: "sort", name: "Sort by", options: SORTS },
    { type: "select", key: "status", name: "Status", options: STATUSES },
    { type: "select", key: "type", name: "Type", options: TYPES },
  ];
  if (genreOptions && genreOptions.length > 1) out.push({ type: "select", key: "genre", name: "Genre", options: genreOptions });
  return out;
}

async function list(page, q, f) {
  const text = String(q || "").trim();
  let data;
  if (text) {
    // The API rejects queries shorter than 2 characters; search pages overlap at the default size.
    if (text.length < 2) return { manga: [], hasNextPage: false };
    data = await api("/v1/series/search", [["q", text], ["perPage", 100], ["page", page]]);
  } else {
    const sort = (f && f.sort) || { value: "popular", ascending: false };
    const pairs = [["sort", sort.value], ["order", sort.ascending ? "asc" : "desc"]];
    if (f && f.status) pairs.push(["status", f.status]);
    if (f && f.type) pairs.push(["type", f.type]);
    if (f && f.genre) pairs.push(["genre", f.genre]);
    pairs.push(["page", page]);
    data = await api("/v1/series", pairs);
  }
  return { manga: (data.data || []).filter((s) => !isNovel(s)).map(stub), hasNextPage: data.next != null };
}

function chapterOf(series, ch) {
  const number = Number(ch.number);
  const title = ch.title && String(ch.title).trim() ? " - " + String(ch.title).trim() : "";
  return {
    url: "/series/" + series + "/" + ch.slug + "#" + ch.id,
    name: (ch.requiresPurchase ? "🔒 " : "") + "Chapter " + (Number.isNaN(number) ? ch.number : number) + title,
    number: Number.isNaN(number) ? -1 : number,
    date: ch.createdAt ? parseDate(String(ch.createdAt).replace(/\.\d+/, "")) : null,
    scanlator: null,
  };
}

// Imported chapters list their pages out of order; the file names hold the real order.
const PAGE_NUMBER = /^(?:page-)?(\d{1,6})(?=[._])/;
function orderPages(images) {
  const urls = images.slice().sort((a, b) => a.order - b.order).map((i) => i.url);
  const numbers = urls.map((u) => {
    const m = PAGE_NUMBER.exec(pathOf(u).split("/").pop());
    return m ? parseInt(m[1], 10) : null;
  });
  if (numbers.indexOf(null) !== -1) return urls;
  return urls.map((u, i) => [u, numbers[i], i]).sort((a, b) => a[1] - b[1] || a[2] - b[2]).map((x) => x[0]);
}

source = {
  popular: (page) => list(page, "", { sort: { value: "popular", ascending: false } }),
  latest: (page) => list(page, "", { sort: { value: "latest", ascending: false } }),
  search: (q, page, f) => list(page, q, f),
  filters,

  async details(url) {
    const s = await api("/v1/series/" + encodeURIComponent(slugs(url).series), []);
    if (isNovel(s)) throw new Error("Novels are unsupported");
    let description = s.description ? html.parse("<div>" + s.description + "</div>", META.baseUrl).text() : "";
    if (s.releaseDate) description = ("Released: " + s.releaseDate + "\n\n" + description).trim();
    const alts = String(s.alternativeTitles || "").split("\n").map((t) => t.trim()).filter(Boolean);
    if (alts.length) description = (description + "\n\nAlternative Names: " + alts.join(", ")).trim();
    const type = s.type ? s.type.charAt(0) + s.type.slice(1).toLowerCase() : null;
    return {
      title: String(s.title || "").trim(),
      cover: s.cover || "",
      author: String(s.author || "").trim(),
      artist: String(s.artist || "").trim(),
      description,
      genres: unique([type].concat((s.genres || []).map((g) => g.name)).filter(Boolean)),
      status: STATUS[s.status] || "unknown",
    };
  },

  async chapters(url) {
    const series = slugs(url).series;
    const out = [];
    let cursor = null;
    for (let i = 0; i < 100; i++) {
      const pairs = [["limit", 100]];
      if (cursor) pairs.push(["cursor", cursor]);
      const data = await api("/v2/series/" + encodeURIComponent(series) + "/chapters", pairs);
      (data.data || []).forEach((ch) => {
        // Paid chapters have no images until bought on the site.
        if (!ch.requiresPurchase) out.push(chapterOf(series, ch));
      });
      cursor = data.nextCursor || null;
      if (!cursor) break;
    }
    return out;
  },

  async pages(url) {
    const ids = slugs(url);
    if (!ids.chapter) throw new Error("Not a chapter url: " + url);
    const data = await api("/v1/series/" + encodeURIComponent(ids.series) + "/chapters/" + encodeURIComponent(ids.chapter), []);
    return orderPages(data.images || []).map((u) => ({ url: u, headers: { Referer: META.baseUrl + "/" } }));
  },
};
