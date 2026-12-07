import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ImageResponse } from "next/og";

export const DEFAULT_OG_IMAGE_PATH = "/opengraph-image";
export const DEFAULT_OG_IMAGE_ALT =
  "Panaw - Stays and island trips in San Agustin, Surigao del Sur";
export const DEFAULT_OG_IMAGE_SIZE = {
  width: 1200,
  height: 630,
} as const;
export const DEFAULT_OG_IMAGE_CONTENT_TYPE = "image/png";

interface BundledFonts {
  medium: Buffer;
  bold: Buffer;
}

let cachedFonts: BundledFonts | null = null;

function getBundledFonts(): BundledFonts {
  if (cachedFonts) return cachedFonts;

  const fontsDir = join(process.cwd(), "src", "assets", "fonts");
  cachedFonts = {
    medium: readFileSync(join(fontsDir, "Geist-Medium.woff")),
    bold: readFileSync(join(fontsDir, "Geist-Bold.woff")),
  };
  return cachedFonts;
}

/**
 * Generates the monochrome 1200x630 Panaw Open Graph PNG using only the
 * app's neutral theme tokens and bundled Geist font files (no network fetches).
 */
export function createDefaultOgImageResponse(headers?: HeadersInit): ImageResponse {
  const fonts = getBundledFonts();

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          backgroundColor: "#fbfbfd",
          padding: "80px 96px",
          fontFamily: "Geist",
        }}
      >
        {/* Top black rounded pill with white text */}
        <div style={{ display: "flex", alignItems: "center" }}>
          <div
            style={{
              display: "flex",
              alignItems: "center",
              padding: "10px 22px",
              borderRadius: "9999px",
              backgroundColor: "#1d1d1f",
              color: "#ffffff",
              fontSize: "20px",
              fontWeight: 700,
              letterSpacing: "0.06em",
              textTransform: "uppercase",
            }}
          >
            San Agustin &bull; Surigao del Sur
          </div>
        </div>

        {/* Main wordmark and tagline inside safe margins */}
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "24px",
            maxWidth: "960px",
          }}
        >
          <div
            style={{
              fontSize: "112px",
              fontWeight: 700,
              color: "#1d1d1f",
              letterSpacing: "-0.04em",
              lineHeight: 1.02,
            }}
          >
            Panaw
          </div>
          <div
            style={{
              fontSize: "34px",
              fontWeight: 500,
              color: "#86868b",
              lineHeight: 1.35,
              maxWidth: "880px",
            }}
          >
            Book homestays and resorts in San Agustin, Surigao del Sur
          </div>
        </div>

        {/* Subtle neutral bottom divider */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            borderTop: "1px solid rgba(0, 0, 0, 0.08)",
            paddingTop: "24px",
            fontSize: "22px",
            fontWeight: 500,
            color: "#86868b",
          }}
        >
          <span>Direct local stays &amp; island trips</span>
        </div>
      </div>
    ),
    {
      width: DEFAULT_OG_IMAGE_SIZE.width,
      height: DEFAULT_OG_IMAGE_SIZE.height,
      fonts: [
        {
          name: "Geist",
          data: fonts.medium,
          style: "normal",
          weight: 500,
        },
        {
          name: "Geist",
          data: fonts.bold,
          style: "normal",
          weight: 700,
        },
      ],
      headers,
    }
  );
}
