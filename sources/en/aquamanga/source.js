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
