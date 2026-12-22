import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "GoodBetterBestReads",
    short_name: "GBBReads",
    description:
      "Your AI-powered Personal Librarian, Reading DNA, and in-store barcode scanner.",
    start_url: "/",
    display: "standalone",
    background_color: "#070a12",
    theme_color: "#10b981",
    icons: [
      {
        src: "/icon",
        sizes: "32x32",
        type: "image/png",
      },
      {
        src: "/apple-icon",
        sizes: "180x180",
        type: "image/png",
      },
    ],
  };
}
