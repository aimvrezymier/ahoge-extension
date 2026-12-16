import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { loadSource } from "../runtime/host.mjs";
import { validateFilters, defaultFilterValues } from "../runtime/filters.mjs";

const read = (f) => readFileSync(new URL(f, import.meta.url), "utf8");
const BASE = "https://ren.test";
const API = `${BASE}/api/v1`;

function makeSource(routes, calls = [], config = {}) {
  const script = ["var source = null;", read("./_common.js"), read("./renascans.js"), `source = Renascans(${JSON.stringify({ baseUrl: BASE, ...config })});`].join("\n");
  const fetchImpl = async (url) => {
    calls.push(url);
    const hit = routes[url];
    if (!hit) return new Response("missing " + url, { status: 404 });
    return new Response(JSON.stringify(hit.body), { status: 200, headers: { "content-type": "application/json", ...(hit.headers || {}) } });
  };
  return loadSource(script, { fetchImpl });
}

const LIST = [
  { title: "Alpha ", slug: "alpha", cover: "https://images.weserv.nl/?url=ssl:cdn.ren.test/covers/a.webp&w=300", status: "ongoing", type: "manhwa", genres: ["Action"] },
  { title: "Beta", slug: "beta", cover: "covers/b.webp", status: "completed", type: null, genres: [] },
];

test("popular pages the manga list by offset and reads X-Total-Count", async () => {
  const calls = [];
  const src = makeSource({ [`${API}/manga?limit=24&offset=24&sort=popular`]: { body: LIST, headers: { "X-Total-Count": "26" } } }, calls);
  const res = await src.popular(2);
  assert.deepEqual(res.manga, [
    { url: "/manga/alpha", title: "Alpha", cover: "https://cdn.ren.test/covers/a.webp" },
    { url: "/manga/beta", title: "Beta", cover: `${BASE}/uploads/covers/b.webp` },
  ]);
  assert.equal(res.hasNextPage, false);
  assert.deepEqual(calls, [`${API}/manga?limit=24&offset=24&sort=popular`]);
});

test("latest sorts by newest and has a next page while the total is larger", async () => {
  const src = makeSource({ [`${API}/manga?limit=24&offset=0&sort=newest`]: { body: LIST, headers: { "X-Total-Count": "30" } } });
  assert.equal((await src.latest(1)).hasNextPage, true);
});

test("search sends the query and the filters", async () => {
  const calls = [];
  const url = `${API}/manga?limit=24&offset=0&sort=title&q=solo%20leveling&genres=Action&exclude_genres=Romance&availability=on_sale&min_chapters=10`;
  const src = makeSource({ [`${API}/genres`]: { body: [{ title: "Action" }, { title: "Romance" }] }, [url]: { body: LIST, headers: { "X-Total-Count": "2" } } }, calls);
  const list = await src.filters();
  assert.deepEqual(validateFilters(list), []);
  const f = defaultFilterValues(list);
  assert.equal(f.sort, "popular");
  Object.assign(f, { sort: "title", availability: "on_sale", min_chapters: " 10 " });
  f.genres.Action = 1;
  f.genres.Romance = 2;
  assert.equal((await src.search(" solo leveling ", 1, f)).manga.length, 2);
  assert.equal(calls.at(-1), url);
});

const DETAILS = {
  title: "Alpha",
  slug: "alpha",
  cover: "covers/a.webp",
  description: "<p>First.</p><p>Second &amp; more.</p>",
  author: " Kim ",
  artist: "",
  status: "Hiatus",
  type: "manhwa",
  genres: ["Action", "Drama"],
  alt_titles: "알파",
  release_year: 2024,
  chapters: [
    { id: 11, chapter_number: 1, is_locked: false, released_at: "", created_at: "2024-01-01T00:00:00.000Z" },
    { id: 12, chapter_number: 1.5, is_locked: false, released_at: "2024-01-08T00:00:00Z", created_at: "2024-01-02T00:00:00Z" },
    { id: 13, chapter_number: 2, is_locked: true, released_at: null, created_at: "2024-01-09T00:00:00Z" },
  ],
};

test("details maps the series", async () => {
  const src = makeSource({ [`${API}/manga/alpha`]: { body: DETAILS } });
  assert.deepEqual(await src.details("/manga/alpha"), {
    title: "Alpha",
    cover: `${BASE}/uploads/covers/a.webp`,
    author: "Kim",
    artist: "",
    description: "Released: 2024\n\nFirst. Second & more.\n\nAlternative Names: 알파",
    genres: ["Manhwa", "Action", "Drama"],
    status: "hiatus",
  });
});

test("chapters are newest first, skip locked ones and carry the chapter id", async () => {
  const src = makeSource({ [`${API}/manga/alpha`]: { body: DETAILS } });
  assert.deepEqual(await src.chapters("/manga/alpha"), [
    { url: "/manga/alpha/chapter-1.5#12", name: "Chapter 1.5", number: 1.5, date: Date.UTC(2024, 0, 8), scanlator: null },
    { url: "/manga/alpha/chapter-1#11", name: "Chapter 1", number: 1, date: Date.UTC(2024, 0, 1), scanlator: null },
  ]);
  const all = makeSource({ [`${API}/manga/alpha`]: { body: DETAILS } }, [], { showLocked: true });
  assert.equal((await all.chapters("/manga/alpha"))[0].name, "🔒 Chapter 2");
});

test("old Iken-style series urls still resolve", async () => {
  const src = makeSource({ [`${API}/manga/alpha`]: { body: DETAILS } });
  assert.equal((await src.details("/series/alpha")).title, "Alpha");
});

test("pages read the chapter by id and keep signed links", async () => {
  const src = makeSource({ [`${API}/chapters/12`]: { body: { content: ["chapters/12/1.webp?exp=9&sig=x", "https://cdn.ren.test/12/2.webp"] } } });
  assert.deepEqual(await src.pages("/manga/alpha/chapter-1.5#12"), [
    { url: `${BASE}/uploads/chapters/12/1.webp?exp=9&sig=x`, headers: { Referer: `${BASE}/` } },
    { url: "https://cdn.ren.test/12/2.webp", headers: { Referer: `${BASE}/` } },
  ]);
  await assert.rejects(src.pages("/manga/alpha/chapter-1"), /Refresh the chapter list/);
});
