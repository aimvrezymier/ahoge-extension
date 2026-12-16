// AllPornComic's child theme uses "mdr-cg" cards, "mdr-ci" details and "mdr-ct" chapter tiles.
source = Madara({
  baseUrl: META.baseUrl,
  chapterMode: "mangaPage",
  archivePath: "porncomic",
  archiveUrlSelector: ".mdr-cg-title a, .post-title a",
  thumbnailSelector: ".mdr-ci-cover img, div.summary_image img",
  statusSelector: ".mdr-ci-pill[class*=status-]",
  genreSelector: ".mdr-ci-details dt:contains(Genre) + dd a, div.genres-content a",
  artistSelector: ".mdr-ci-details dt:contains(Artist) + dd a, div.artist-content > a",
  chapterNameSelector: ".mdr-ct-name",
});
