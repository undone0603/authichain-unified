// @vitest-environment node
import { describe, expect, it } from "vitest";
import QRCode from "qrcode";
import { decodePngDataUrl } from "./scannable-living-qr";
import { DEFAULT_DECODERS, validateRaster } from "./qron-studio/validate";
import { canonicalDigitalLenticularResolveUrl } from "./digital-lenticular";

describe("digital lenticular QR scan asset", () => {
  it("decodes the exact canonical resolver URL with both independent decoders", async () => {
    const payload = canonicalDigitalLenticularResolveUrl("qron:url:1a2b3c4d");
    const dataUrl = await QRCode.toDataURL(payload, {
      errorCorrectionLevel: "H",
      margin: 4,
      width: 400,
      color: { dark: "#101114", light: "#ffffff" },
    });
    const raster = decodePngDataUrl(dataUrl);
    expect(raster).not.toBeNull();
    const report = validateRaster(raster!, payload, {
      ppm: 4,
      conditions: [
        {
          id: "clean-display",
          label: "Exact displayed QR image",
          required: true,
          apply: image => image,
        },
      ],
      decoders: DEFAULT_DECODERS,
    });
    expect(report.pass).toBe(true);
    expect(report.failures).toEqual([]);
  });
});
