source = Madara({
  baseUrl: META.baseUrl,
  filterNonMangaItems: false,
  archivePath: "series",
  // The site's new title-page layout has no Madara markup; this cookie keeps the classic one.
  headers: { Cookie: "mtp_view=classic" },
});
