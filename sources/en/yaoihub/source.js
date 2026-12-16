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
