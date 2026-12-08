import type { MetadataRoute } from "next";

export default function sitemap(): MetadataRoute.Sitemap {
  // Workspace routes are intentionally excluded from search listings.
  return [{ url: "https://oskren.space/" }];
}
