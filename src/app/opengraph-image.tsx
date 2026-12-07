import { createDefaultOgImageResponse } from "@/lib/default-og-image";

export const runtime = "nodejs";
export const alt =
  "Panaw - Stays and island trips in San Agustin, Surigao del Sur";
export const size = {
  width: 1200,
  height: 630,
};
export const contentType = "image/png";

export default function Image() {
  return createDefaultOgImageResponse();
}
