import { ImageResponse } from "next/og";

export const DEFAULT_OG_IMAGE_PATH = "/opengraph-image";
export const DEFAULT_OG_IMAGE_ALT =
  "Panaw - Stays and island trips in San Agustin, Surigao del Sur";
export const DEFAULT_OG_IMAGE_SIZE = {
  width: 1200,
  height: 630,
} as const;
export const DEFAULT_OG_IMAGE_CONTENT_TYPE = "image/png";

/**
 * Generates the branded 1200x630 Panaw Open Graph PNG using only bundled
 * ImageResponse capabilities (no external fonts or network fetches).
 */
export function createDefaultOgImageResponse(headers?: HeadersInit): ImageResponse {
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          background: "linear-gradient(135deg, #fbfbfd 0%, #f3f4f6 100%)",
          padding: "76px 96px",
          fontFamily: "sans-serif",
          position: "relative",
        }}
      >
        {/* Top brand accent bar */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: "16px",
          }}
        >
          <div
            style={{
              width: "56px",
              height: "8px",
              borderRadius: "9999px",
              backgroundColor: "#14b8a6",
            }}
          />
          <div
            style={{
              display: "flex",
              alignItems: "center",
              padding: "6px 16px",
              borderRadius: "9999px",
              backgroundColor: "rgba(20, 184, 166, 0.12)",
              color: "#0f766e",
              fontSize: "20px",
              fontWeight: 700,
              letterSpacing: "0.08em",
              textTransform: "uppercase",
            }}
          >
            Britania &bull; San Agustin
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
              fontWeight: 800,
              color: "#09090b",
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
              color: "#52525b",
              lineHeight: 1.35,
              maxWidth: "880px",
            }}
          >
            Book homestays and resorts in San Agustin, Surigao del Sur
          </div>
        </div>

        {/* Subtle bottom accent line */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            borderTop: "2px solid rgba(9, 9, 11, 0.08)",
            paddingTop: "24px",
            fontSize: "22px",
            fontWeight: 600,
            color: "#52525b",
          }}
        >
          <span>Direct local stays &amp; island trips</span>
          <span style={{ color: "#14b8a6", fontWeight: 700 }}>
            Surigao del Sur
          </span>
        </div>
      </div>
    ),
    {
      width: DEFAULT_OG_IMAGE_SIZE.width,
      height: DEFAULT_OG_IMAGE_SIZE.height,
      headers,
    }
  );
}
