source = MangaThemesia({
  baseUrl: META.baseUrl,
  // Chapters still behind coins have no link to read; hide them like keiyoushi does.
  chapterSelector: "#chapterlist li:has(.eph-num a[href]):not(:has([data-athlc-amount]))",
});
