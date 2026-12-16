source = Madara({
  baseUrl: META.baseUrl,
  filterNonMangaItems: false,
  // admin-ajax load-more returns an empty page; list from the paged archive.
  archivePath: "manga",
  // Chapters moved from admin-ajax to ajax/chapters/?t=<page>.
  chapterMode: "mangaAjaxPaginated",
});
