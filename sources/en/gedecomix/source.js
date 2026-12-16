// GEDE Comix keeps Madara's listings and search but its series and reader pages use the site's
// own "mc-*" theme; the chapter list is printed on the series page.
const term = (label) => "div.mc-terms__row:has(dt:contains(" + label + ")) dd a";

source = Madara({
  baseUrl: META.baseUrl,
  filterNonMangaItems: false,
  titleSelector: "h1.mc-hero__title, div.post-title h1",
  thumbnailSelector: "img.mc-hero__img, div.summary_image img",
  statusSelector: ".mc-tag--status",
  genreSelector: term("Genre"),
  authorSelector: term("Author"),
  artistSelector: term("Artist"),
  chapterMode: "mangaPage",
  chapterSelector: "li.mc-chapter",
  chapterNameSelector: ".mc-chapter__name",
  chapterDateSelector: "time",
  pageSelector: "img.mc-rpage__img, div.page-break",
});
