import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  return {
    // App pages remain crawlable so their noindex directives can be read.
    rules: { userAgent: "*", allow: "/", disallow: "/api/" },
    sitemap: "https://oskren.space/sitemap.xml",
  };
}
