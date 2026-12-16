var source = null;
const META = {"id":"en.aquamanga","name":"Aqua Manga","lang":"en","version":"1.0.1","nsfw":false,"baseUrl":"https://aquamanga.io","template":"madara"};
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

// ---- WP Manga chapter-protector ----
// Pages are a CryptoJS AES passphrase blob ({ct, iv, s}): key and iv come from OpenSSL's
// EVP_BytesToKey (MD5) over the page's nonce and salt, then AES-256-CBC with PKCS#7 padding.
// The host has no crypto, so MD5 and AES decryption are written out here.
const madaraProtector = (function () {
  const K = [];
  for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296) | 0;
  const R = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];

  function md5(bytes) {
    const len = bytes.length;
    const n = (((len + 8) >>> 6) + 1) * 16;
    const w = [];
    for (let i = 0; i < n; i++) w[i] = 0;
    for (let i = 0; i < len; i++) w[i >> 2] |= bytes[i] << ((i % 4) * 8);
    w[len >> 2] |= 0x80 << ((len % 4) * 8);
    w[n - 2] = (len * 8) | 0;
    w[n - 1] = Math.floor(len / 536870912) | 0;
    let a0 = 0x67452301;
    let b0 = 0xefcdab89 | 0;
    let c0 = 0x98badcfe | 0;
    let d0 = 0x10325476;
    for (let i = 0; i < n; i += 16) {
      let a = a0;
      let b = b0;
      let c = c0;
      let d = d0;
      for (let j = 0; j < 64; j++) {
        let f;
        let g;
        if (j < 16) {
          f = (b & c) | (~b & d);
          g = j;
        } else if (j < 32) {
          f = (d & b) | (~d & c);
          g = (5 * j + 1) % 16;
        } else if (j < 48) {
          f = b ^ c ^ d;
          g = (3 * j + 5) % 16;
        } else {
          f = c ^ (b | ~d);
          g = (7 * j) % 16;
        }
        const s = R[(j >> 4) * 4 + (j % 4)];
        const x = (a + f + K[j] + w[i + g]) | 0;
        a = d;
        d = c;
        c = b;
        b = (b + ((x << s) | (x >>> (32 - s)))) | 0;
      }
      a0 = (a0 + a) | 0;
      b0 = (b0 + b) | 0;
      c0 = (c0 + c) | 0;
      d0 = (d0 + d) | 0;
    }
    const out = [];
    for (const v of [a0, b0, c0, d0]) for (let k = 0; k < 4; k++) out.push((v >>> (k * 8)) & 0xff);
    return out;
  }

  const SBOX = [];
  const INV = [];
  (function () {
    const rotl = (x, s) => ((x << s) | (x >>> (8 - s))) & 0xff;
    let p = 1;
    let q = 1;
    do {
      p = (p ^ (p << 1) ^ (p & 0x80 ? 0x1b : 0)) & 0xff;
      q ^= q << 1;
      q ^= q << 2;
      q ^= q << 4;
      q &= 0xff;
      if (q & 0x80) q ^= 0x09;
      const x = q ^ rotl(q, 1) ^ rotl(q, 2) ^ rotl(q, 3) ^ rotl(q, 4) ^ 0x63;
      SBOX[p] = x;
      INV[x] = p;
    } while (p !== 1);
    SBOX[0] = 0x63;
    INV[0x63] = 0;
  })();
  const xtime = (x) => ((x << 1) ^ (x & 0x80 ? 0x1b : 0)) & 0xff;
  function gmul(a, b) {
    let r = 0;
    while (b) {
      if (b & 1) r ^= a;
      a = xtime(a);
      b >>= 1;
    }
    return r;
  }
  const M9 = [];
  const M11 = [];
  const M13 = [];
  const M14 = [];
  for (let i = 0; i < 256; i++) {
    M9[i] = gmul(i, 9);
    M11[i] = gmul(i, 11);
    M13[i] = gmul(i, 13);
    M14[i] = gmul(i, 14);
  }

  // AES-256 key schedule: 60 words of 4 bytes.
  function expandKey(key) {
    const w = [];
    for (let i = 0; i < 8; i++) w[i] = key.slice(i * 4, i * 4 + 4);
    let rcon = 1;
    for (let i = 8; i < 60; i++) {
      let t = w[i - 1].slice();
      if (i % 8 === 0) {
        t = [SBOX[t[1]] ^ rcon, SBOX[t[2]], SBOX[t[3]], SBOX[t[0]]];
        rcon = xtime(rcon);
      } else if (i % 8 === 4) {
        t = t.map((b) => SBOX[b]);
      }
      w[i] = w[i - 8].map((b, k) => b ^ t[k]);
    }
    return w;
  }

  function decryptBlock(w, input) {
    const s = input.slice();
    const addKey = (round) => {
      for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) s[r + 4 * c] ^= w[round * 4 + c][r];
    };
    const invShiftSub = () => {
      const t = s.slice();
      for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) s[r + 4 * c] = INV[t[r + 4 * ((c - r + 4) % 4)]];
    };
    addKey(14);
    for (let round = 13; round > 0; round--) {
      invShiftSub();
      addKey(round);
      for (let c = 0; c < 4; c++) {
        const a0 = s[4 * c];
        const a1 = s[4 * c + 1];
        const a2 = s[4 * c + 2];
        const a3 = s[4 * c + 3];
        s[4 * c] = M14[a0] ^ M11[a1] ^ M13[a2] ^ M9[a3];
        s[4 * c + 1] = M9[a0] ^ M14[a1] ^ M11[a2] ^ M13[a3];
        s[4 * c + 2] = M13[a0] ^ M9[a1] ^ M14[a2] ^ M11[a3];
        s[4 * c + 3] = M11[a0] ^ M13[a1] ^ M9[a2] ^ M14[a3];
      }
    }
    invShiftSub();
    addKey(0);
    return s;
  }

  function aes256CbcDecrypt(key, iv, data) {
    if (data.length === 0 || data.length % 16) throw new Error("chapter-protector: bad ciphertext length");
    const w = expandKey(key);
    const out = [];
    let prev = iv;
    for (let i = 0; i < data.length; i += 16) {
      const block = data.slice(i, i + 16);
      const plain = decryptBlock(w, block);
      for (let k = 0; k < 16; k++) out.push(plain[k] ^ prev[k]);
      prev = block;
    }
    const pad = out[out.length - 1];
    if (pad < 1 || pad > 16) throw new Error("chapter-protector: bad padding (wrong key?)");
    return out.slice(0, out.length - pad);
  }

  const bytesOf = (latin1) => latin1.split("").map((ch) => ch.charCodeAt(0) & 0xff);
  const latin1Of = (bytes) => {
    let s = "";
    for (let i = 0; i < bytes.length; i += 4096) s += String.fromCharCode.apply(null, bytes.slice(i, i + 4096));
    return s;
  };
  const utf8Bytes = (text) => bytesOf(unescape(encodeURIComponent(text)));
  const hexBytes = (hex) => (String(hex).match(/[0-9a-f]{2}/gi) || []).map((h) => parseInt(h, 16));

  // EVP_BytesToKey(MD5, 1 round): 32-byte key then 16-byte iv.
  function decrypt(blob, password) {
    const pass = utf8Bytes(password);
    const salt = hexBytes(blob.s);
    let material = [];
    let prev = [];
    while (material.length < 48) {
      prev = md5(prev.concat(pass, salt));
      material = material.concat(prev);
    }
    const plain = aes256CbcDecrypt(material.slice(0, 32), material.slice(32, 48), bytesOf(atob(blob.ct)));
    return decodeURIComponent(escape(latin1Of(plain)));
  }

  // The script is inline or a data:text/javascript;base64 src.
  function pagesFrom(el) {
    const src = el.attr("src");
    const script = /^data:text\/javascript;base64,/.test(src)
      ? decodeURIComponent(escape(atob(src.slice(src.indexOf(",") + 1))))
      : el.data() || el.html();
    const pass = /wpmangaprotectornonce\s*=\s*'([^']*)'/.exec(script);
    const data = /chapter_data\s*=\s*'([^']*)'/.exec(script);
    if (!pass || !data) throw new Error("chapter-protector: data not found");
    let out = JSON.parse(decrypt(JSON.parse(data[1].replace(/\\\//g, "/")), pass[1]));
    if (typeof out === "string") out = JSON.parse(out);
    if (!Array.isArray(out)) throw new Error("chapter-protector: unexpected page list");
    return out.map((u) => String(u).trim()).filter(Boolean);
  }

  return { md5, decrypt, pagesFrom };
})();

// Madara (WordPress "WP Manga" theme). Port of keiyoushi lib-multisrc/madara (Apache-2.0).
function Madara(config) {
  const c = Object.assign(
    {
      pageSize: 25,
      filterNonMangaItems: true,
      chapterMode: "mangaAjax", // "mangaPage" | "adminAjax" | "mangaAjax" | "mangaAjaxPaginated"
      chapterPageParam: "t", // query parameter that pages ajax/chapters/ in "mangaAjaxPaginated"
      headers: {}, // extra headers for every request, e.g. a Cookie that picks a site layout
      fallbackArchivePath: "manga", // paged archive used when admin-ajax load-more fails or is empty
      archiveSelector: "div.page-item-detail, .manga__item, .c-tabs-item__content",
      archiveUrlSelector: ".post-title a",
      titleSelector: "div.post-title h3, div.post-title h1, #manga-title > h1",
      authorSelector: "div.author-content > a, div.manga-authors > a",
      artistSelector: "div.artist-content > a",
      statusSelector: "div.summary-content, div.summary-heading:contains(Status) + div",
      descriptionSelector:
        "div.description-summary div.summary__content, div.summary_content div.post-content_item > h5 + div, div.summary_content div.manga-excerpt",
      thumbnailSelector: "div.summary_image img",
      genreSelector: "div.genres-content a, div.tags-content a",
      chapterSelector: "li.wp-manga-chapter",
      chapterDateSelector: "span.chapter-release-date",
      chapterNameSelector: null, // element inside the chapter holding just its name, when the link holds more
      pageSelector: "div.page-break, li.blocks-gallery-item, .reading-content .text-left:not(:has(.blocks-gallery-item))",
    },
    config,
  );
  const base = c.baseUrl.replace(/\/$/, "");
  const referer = Object.assign({ Referer: base + "/" }, c.headers);
  const xhr = Object.assign({ "X-Requested-With": "XMLHttpRequest", Referer: base + "/" }, c.headers);

  async function getDocument(url) {
    const res = ensureOk(await http.get(url, { headers: referer }));
    return html.parse(res.body, res.url);
  }

  async function postDocument(url, body) {
    const res = ensureOk(await http.post(url, { headers: xhr, body }));
    return html.parse(res.body, res.url);
  }

  function dedupeBy(items, keyOf) {
    const seen = new Set();
    return items.filter((item) => {
      const key = keyOf(item);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }

  function parseArchive(doc) {
    const items = doc
      .select(c.archiveSelector)
      .map((el) => {
        const link = el.selectFirst(c.archiveUrlSelector) || el.selectFirst("h3 a, h5 a") || el.selectFirst("a[href]");
        const href = link ? link.absUrl("href") : "";
        if (!href) return null;
        return { url: pathOf(href), title: link.text(), cover: imageUrl(el.selectFirst("img")) };
      })
      .filter(Boolean);
    return dedupeBy(items, (m) => m.url);
  }

  async function loadMore(page, vars) {
    const body = {
      action: "madara_load_more",
      page: String(page - 1),
      template: "madara-core/content/content-archive",
      "vars[paged]": "1",
      "vars[template]": "archive",
      "vars[posts_per_page]": String(c.pageSize),
      "vars[post_type]": "wp-manga",
      "vars[post_status]": "publish",
      "vars[manga_archives_item_layout]": "big_thumbnail",
    };
    if (c.filterNonMangaItems) {
      body["vars[meta_query][0][key]"] = "_wp_manga_chapter_type";
      body["vars[meta_query][0][value]"] = "manga";
    }
    Object.assign(body, vars);
    const doc = await postDocument(base + "/wp-admin/admin-ajax.php", body);
    const manga = parseArchive(doc);
    return { manga, hasNextPage: manga.length > 0 && !doc.selectFirst(".no-posts") };
  }

  const sortBy = (key) => ({ "vars[orderby]": "meta_value_num", "vars[meta_key]": key, "vars[order]": "DESC" });

  function parseChapters(doc) {
    return doc
      .select(c.chapterSelector)
      .map((el) => {
        const link = el.selectFirst("a");
        const href = link ? link.absUrl("href") : "";
        if (!href) return null;
        const imgAlt = el.selectFirst("img:not(.thumb)");
        const titled = el.selectFirst("span a");
        const dated = el.selectFirst(c.chapterDateSelector);
        const candidates = [imgAlt && imgAlt.attr("alt"), titled && titled.attr("title"), dated && dated.text()];
        let date = null;
        for (const candidate of candidates) {
          if (!candidate) continue;
          const parsed = parseDate(candidate);
          if (parsed !== null) {
            date = parsed;
            break;
          }
        }
        const named = c.chapterNameSelector ? el.selectFirst(c.chapterNameSelector) : null;
        const name = named ? named.text() : link.ownText() || link.text();
        return { url: pathOf(href), name, number: chapterNumber(name), date, scanlator: null };
      })
      .filter(Boolean);
  }

  // Filters mirror the theme's advanced search form; genres and statuses are read from the site's own form.
  const ORDER = [
    { value: "", label: "Relevance" },
    { value: "latest", label: "Latest" },
    { value: "alphabet", label: "A-Z" },
    { value: "rating", label: "Rating" },
    { value: "trending", label: "Trending" },
    { value: "views", label: "Most views" },
    { value: "new-manga", label: "New" },
  ];
  const STATUSES = [
    { value: "on-going", label: "Ongoing" },
    { value: "end", label: "Completed" },
    { value: "canceled", label: "Cancelled" },
    { value: "on-hold", label: "On hold" },
  ];
  let filterCache = null;

  function formOptions(doc, name) {
    return doc
      .select("input")
      .filter((input) => input.attr("name") === name && input.attr("value"))
      .map((input) => {
        const id = input.attr("id");
        const label = id ? doc.selectFirst('label[for="' + id + '"]') : null;
        return { value: input.attr("value"), label: (label && label.text()) || input.attr("value") };
      });
  }

  async function filters() {
    if (filterCache) return filterCache;
    let genres = [];
    let statuses = STATUSES;
    let loaded = false;
    try {
      const doc = await getDocument(base + "/?s=&post_type=wp-manga");
      genres = dedupeBy(formOptions(doc, "genre[]"), (o) => o.value);
      const found = formOptions(doc, "status[]");
      if (found.length) statuses = found;
      loaded = true;
    } catch (e) {
      // Browse still works with the fixed filters; the genre list is fetched again next time.
    }
    const list = [
      { type: "select", key: "orderby", name: "Order by", options: ORDER },
      { type: "group", key: "status", name: "Status", filters: statuses.map((o) => ({ type: "checkbox", key: o.value, name: o.label })) },
      { type: "text", key: "author", name: "Author" },
      { type: "text", key: "artist", name: "Artist" },
      { type: "text", key: "year", name: "Year of release" },
      {
        type: "select",
        key: "adult",
        name: "Adult content",
        options: [{ value: "", label: "All" }, { value: "0", label: "None" }, { value: "1", label: "Only" }],
      },
    ];
    if (genres.length) {
      list.push(
        { type: "group", key: "genres", name: "Genres", filters: genres.map((o) => ({ type: "checkbox", key: o.value, name: o.label })) },
        {
          type: "select",
          key: "genreMode",
          name: "Genres condition",
          options: [{ value: "", label: "Any selected genre (OR)" }, { value: "1", label: "All selected genres (AND)" }],
        },
      );
    }
    if (loaded) filterCache = list;
    return list;
  }

  const checked = (group) => Object.keys(group || {}).filter((k) => group[k] === true);

  // The advanced search page, used once any filter differs from its default.
  function searchPairs(q, f) {
    const pairs = [["s", q], ["post_type", "wp-manga"]];
    for (const g of checked(f.genres)) pairs.push(["genre[]", g]);
    if (f.genreMode) pairs.push(["op", f.genreMode]);
    if (f.author) pairs.push(["author", f.author]);
    if (f.artist) pairs.push(["artist", f.artist]);
    if (f.year) pairs.push(["release", f.year]);
    if (f.adult) pairs.push(["adult", f.adult]);
    for (const s of checked(f.status)) pairs.push(["status[]", s]);
    if (f.orderby) pairs.push(["m_orderby", f.orderby]);
    return pairs;
  }

  function hasFilters(f) {
    return Boolean(
      f && (checked(f.genres).length || checked(f.status).length || f.author || f.artist || f.year || f.adult || f.orderby),
    );
  }

  const hasNextLink = (doc) => Boolean(doc.selectFirst("a.nextpostslink, .nav-previous a, a.next.page-numbers"));

  // Many sites now block or empty admin-ajax load-more; their paged archive and search page still work.
  async function viaLoadMore(page, vars, fallback) {
    let res = null;
    let error = null;
    try {
      res = await loadMore(page, vars);
    } catch (e) {
      if (e instanceof CloudflareError) throw e;
      error = e;
    }
    if (res && res.manga.length) return res;
    try {
      return await fallback();
    } catch (e) {
      // An empty load-more page past the end is a real end of list, not a failure.
      if (res) return res;
      throw error || e;
    }
  }

  async function searchPage(q, page, f) {
    const path = page > 1 ? "/page/" + page + "/" : "/";
    const doc = await getDocument(base + path + "?" + query(searchPairs(q, f || {})));
    const manga = parseArchive(doc);
    return { manga, hasNextPage: manga.length > 0 && hasNextLink(doc) };
  }

  function search(q, page, f) {
    if (!c.archivePath && !hasFilters(f)) return viaLoadMore(page, { "vars[s]": q }, () => searchPage(q, page, f));
    return searchPage(q, page, f);
  }

  // Paged archive (/<archivePath>/page/N/?m_orderby=…), for sites whose admin-ajax is challenged.
  async function archivePage(page, order, archivePath) {
    const path = "/" + (archivePath || c.archivePath) + "/" + (page > 1 ? "page/" + page + "/" : "");
    const doc = await getDocument(base + path + "?m_orderby=" + order);
    const manga = parseArchive(doc);
    return { manga, hasNextPage: manga.length > 0 && hasNextLink(doc) };
  }

  return {
    popular: (page) =>
      c.archivePath
        ? archivePage(page, "views")
        : viaLoadMore(page, sortBy("_wp_manga_views"), () => archivePage(page, "views", c.fallbackArchivePath)),
    latest: (page) =>
      c.archivePath
        ? archivePage(page, "latest")
        : viaLoadMore(page, sortBy("_latest_update"), () => archivePage(page, "latest", c.fallbackArchivePath)),
    search,
    filters,

    async details(url) {
      const doc = await getDocument(base + url);
      const titleEl = doc.selectFirst(c.titleSelector);
      if (!titleEl) throw new Error("Manga title not found on " + url);
      const names = (sel) =>
        doc.select(sel).map((e) => e.text()).filter((t) => t && !/updating|atualizando/i.test(t)).join(", ");
      const descEl = doc.selectFirst(c.descriptionSelector);
      let description = "";
      if (descEl) {
        const paragraphs = descEl.select("p");
        description = paragraphs.length ? paragraphs.map((p) => p.text()).join("\n\n") : descEl.text();
      }
      const statusEls = doc.select(c.statusSelector);
      return {
        title: titleEl.ownText() || titleEl.text(),
        cover: imageUrl(doc.selectFirst(c.thumbnailSelector)),
        author: names(c.authorSelector),
        artist: names(c.artistSelector),
        description,
        genres: unique(doc.select(c.genreSelector).map((e) => e.text())),
        status: parseStatus(statusEls.length ? statusEls[statusEls.length - 1].text() : ""),
      };
    },

    async chapters(url) {
      if (c.chapterMode === "mangaPage") return parseChapters(await getDocument(base + url));
      if (c.chapterMode === "adminAjax") {
        const page = await getDocument(base + url);
        const holder = page.selectFirst("#manga-chapters-holder[data-id]");
        const id = holder ? holder.attr("data-id") : (page.selectFirst("[data-post-id]") || { attr: () => "" }).attr("data-post-id");
        if (!id) throw new Error("Madara post id not found on " + url);
        return parseChapters(await postDocument(base + "/wp-admin/admin-ajax.php", { action: "manga_get_chapters", manga: id }));
      }
      const ajaxUrl = base + url.replace(/\/$/, "") + "/ajax/chapters/";
      if (c.chapterMode === "mangaAjaxPaginated") {
        // ajax/chapters/?t=N returns one page of the list; stop on a 404, an empty page or a repeat.
        const all = [];
        let last = null;
        for (let page = 1; ; page++) {
          const res = await http.post(ajaxUrl + "?" + query([[c.chapterPageParam, page]]), { headers: xhr, body: {} });
          if (res.status === 404) break;
          const chapters = parseChapters(html.parse(ensureOk(res).body, res.url));
          if (!chapters.length || chapters[chapters.length - 1].url === last) break;
          for (const ch of chapters) all.push(ch);
          last = chapters[chapters.length - 1].url;
        }
        return dedupeBy(all, (ch) => ch.url);
      }
      return parseChapters(await postDocument(ajaxUrl, {}));
    },

    async pages(url) {
      let doc = await getDocument(base + url);
      if (doc.selectFirst("#single-pager")) {
        let listUrl;
        if (/[?&]style=/.test(url)) listUrl = url.replace(/([?&]style=)[^&#]*/, "$1list");
        else listUrl = url + (url.includes("?") ? "&" : "?") + "style=list";
        if (listUrl !== url) doc = await getDocument(base + listUrl);
      }
      const protector = doc.selectFirst("#chapter-protector-data");
      const urls = protector
        ? madaraProtector.pagesFrom(protector)
        : doc
            .select(c.pageSelector)
            .map((el) => imageUrl(el.selectFirst("img")))
            .filter(Boolean);
      // Some sites still print http:// image links; iOS blocks plain http, and the https copy is the same file.
      const secure = /^https:/i.test(base) ? urls.map((u) => u.replace(/^http:\/\//i, "https://")) : urls;
      return dedupeBy(secure, (u) => u).map((u) => ({ url: u, headers: { Referer: base + "/" } }));
    },
  };
}

// Aqua Manga runs Madara with a custom theme: listings and the series page use its own
// "aqua-*" markup, and admin-ajax load-more returns nothing, so browse the paged archive.
// Search results, the chapter list (ajax/chapters) and the reader are stock Madara.
const fact = (label) => "div.aqua-sp-fact:has(dt:contains(" + label + ")) dd";

source = Madara({
  baseUrl: META.baseUrl,
  filterNonMangaItems: false,
  archivePath: "manga",
  archiveSelector: "article.aqua-manga-card, div.page-item-detail, .c-tabs-item__content",
  archiveUrlSelector: ".aqua-manga-card__title a, .post-title a",
  titleSelector: "h1.aqua-sp-title, div.post-title h1",
  thumbnailSelector: "img.aqua-series-cover__img, div.summary_image img",
  descriptionSelector: "#aqua-synopsis, div.description-summary div.summary__content",
  genreSelector: "a.aqua-series-genre-pill, div.genres-content a",
  authorSelector: fact("Author") + " a",
  artistSelector: fact("Artist") + " a",
  statusSelector: fact("Status"),
});
