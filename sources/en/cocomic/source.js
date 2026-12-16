// Cocomic's redesigned series and reader pages use "asura-*" markup on top of Madara.
source = Madara({
  baseUrl: META.baseUrl,
  filterNonMangaItems: false,
  titleSelector: "h1.asura-series-title, div.post-title h1",
  authorSelector: ".asura-chip-author .author-name-text",
  artistSelector: ".asura-chip:has(.chip-label:containsOwn(Artist)) .chip-val",
  statusSelector: ".asura-badge-status",
  descriptionSelector: ".asura-synopsis-content",
  thumbnailSelector: "img.asura-poster-img",
  genreSelector: "a.asura-genre-tag",
  pageSelector: "div.asura-stream-images img, div.page-break",
});
