#!/usr/bin/env python3
"""
QRON Hybrid-Image SquintHint Seal Generator implementation
Combines Oliva & Torralba multi-scale spatial-frequency blending with an
error-corrected QR code (ERROR_CORRECT_H) pointing to AuthiChain's live JWKS:
  - Up close / camera: high-frequency crisp QR modules decode reliably
  - Squinting / far away: low-frequency Gaussian-filtered AuthiChain shield + "AC" watermark pops
"""

from __future__ import annotations

import os
import sys
from urllib.parse import urlparse
import qrcode


MIN_MODULE_PX = 8
MIN_QR_CONTRAST_RATIO = 4.5


def qr_contrast_ratio(image: np.ndarray, module_mask: np.ndarray) -> float:
    """Return WCAG-style contrast between rendered dark and light QR modules."""
    import numpy as np

    dark = float(image[module_mask].mean()) / 255.0
    light = float(image[~module_mask].mean()) / 255.0

    def linearize(value: float) -> float:
        return value / 12.92 if value <= 0.04045 else ((value + 0.055) / 1.055) ** 2.4

    dark_luminance = linearize(dark)
    light_luminance = linearize(light)
    return (light_luminance + 0.05) / (dark_luminance + 0.05)


def decode_qr_with_opencv(image: Image.Image) -> str | None:
    import numpy as np
    import cv2

    rgb = np.asarray(image.convert("RGB"))
    decoded, _, _ = cv2.QRCodeDetector().detectAndDecode(cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR))
    return decoded or None


def decode_qr_with_zxing(image: Image.Image) -> str | None:
    import zxingcpp

    result = zxingcpp.read_barcode(image)
    return result.text if result else None


def decode_qr_independently(image: Image.Image) -> dict[str, str | None]:
    """Require independent OpenCV and ZXing decoders; never report one as both."""
    return {
        "opencv.QRCodeDetector": decode_qr_with_opencv(image),
        "zxing-cpp": decode_qr_with_zxing(image),
    }


def build_low_freq_watermark(size: int) -> np.ndarray:
    """Create a bold, high-contrast shield + AC silhouette for the low-pass squint channel."""
    import numpy as np
    from PIL import Image, ImageDraw, ImageFilter

    img = Image.new("L", (size, size), 235)
    draw = ImageDraw.Draw(img)

    # Bold outer dark shield silhouette (large low-frequency mass)
    m = int(size * 0.14)
    cx = size // 2
    shield = [
        (m, int(size * 0.18)),
        (cx, int(size * 0.08)),
        (size - m, int(size * 0.18)),
        (size - m, int(size * 0.56)),
        (cx, int(size * 0.90)),
        (m, int(size * 0.56)),
    ]
    draw.polygon(shield, fill=40)

    # Inner bright chevron / "A" peak inside the shield for unmistakable squint contrast
    inner = [
        (int(size * 0.30), int(size * 0.66)),
        (cx, int(size * 0.24)),
        (int(size * 0.70), int(size * 0.66)),
        (int(size * 0.59), int(size * 0.66)),
        (cx, int(size * 0.42)),
        (int(size * 0.41), int(size * 0.66)),
    ]
    draw.polygon(inner, fill=245)
    # Crossbar
    draw.rectangle(
        [int(size * 0.40), int(size * 0.54), int(size * 0.60), int(size * 0.61)],
        fill=245,
    )

    # Heavy Gaussian low-pass filter (Oliva & Torralba low-spatial-frequency channel)
    low_pass = img.filter(ImageFilter.GaussianBlur(radius=size * 0.028))
    return np.asarray(low_pass, dtype=np.float32)


def generate_qron_hybrid_seal(
    url: str = "https://authichain.com/.well-known/jwks.json",
    out_path: str = "qron_jwks_squinthint.png",
    canvas_size: int = 840,
) -> dict:
    import numpy as np
    from PIL import Image, ImageDraw

    parsed = urlparse(url)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("url must be an absolute HTTP(S) URL")
    qr = qrcode.QRCode(
        version=None,
        error_correction=qrcode.constants.ERROR_CORRECT_H,
        box_size=14,
        border=4,
    )
    qr.add_data(url)
    qr.make(fit=True)
    matrix = qr.get_matrix()
    n_mod = len(matrix)

    qr_size = 720
    mod_px = qr_size // n_mod
    if mod_px < MIN_MODULE_PX:
        raise ValueError(f"QR modules would be too small: {mod_px}px; minimum is {MIN_MODULE_PX}px")
    if canvas_size < qr_size:
        raise ValueError(f"canvas_size must be at least {qr_size}px")
    actual_qr = mod_px * n_mod

    # Render crisp QR base
    qr_img = Image.new("L", (actual_qr, actual_qr), 255)
    draw = ImageDraw.Draw(qr_img)
    for r in range(n_mod):
        for c in range(n_mod):
            if matrix[r][c]:
                x0, y0 = c * mod_px, r * mod_px
                draw.rectangle([x0, y0, x0 + mod_px - 1, y0 + mod_px - 1], fill=0)

    qr_arr = np.asarray(qr_img, dtype=np.float32)

    # Build low-frequency watermark at matching size
    low_freq = build_low_freq_watermark(actual_qr)

    # Multi-scale hybrid weave:
    # Dark QR modules stay dark enough to decode (< 85), modulated by low_freq (10..78)
    # Light QR modules stay light enough to decode (> 175), modulated by low_freq (182..252)
    # That preserves full QR binarization threshold around 128 while giving a clear low-pass squint silhouette!
    norm_low = (low_freq - low_freq.min()) / max(1.0, (low_freq.max() - low_freq.min()))
    hybrid = np.where(
        qr_arr < 128.0,
        8.0 + norm_low * 68.0,  # dark modules: 8..76
        178.0 + norm_low * 76.0,  # light modules: 178..254
    )
    module_mask = qr_arr < 128.0
    contrast_ratio = qr_contrast_ratio(hybrid, module_mask)
    if contrast_ratio < MIN_QR_CONTRAST_RATIO:
        raise ValueError(
            f"QR contrast ratio {contrast_ratio:.2f} is below the "
            f"{MIN_QR_CONTRAST_RATIO:.1f} minimum"
        )

    # Keep the 3 finder patterns (7x7 + 1-module quiet margin) ultra-crisp for instant phone lock
    b = 4  # quiet-zone border in modules
    finder_boxes = [
        (b, b, b + 7, b + 7),
        (b, n_mod - b - 7, b + 7, n_mod - b),
        (n_mod - b - 7, b, n_mod - b, b + 7),
    ]
    for r0, c0, r1, c1 in finder_boxes:
        y0, x0, y1, x1 = r0 * mod_px, c0 * mod_px, r1 * mod_px, c1 * mod_px
        hybrid[y0:y1, x0:x1] = qr_arr[y0:y1, x0:x1]

    # Tint subtly into AuthiChain deep slate/indigo palette for visual polish
    gray = np.clip(hybrid, 0, 255).astype(np.uint8)
    rgb = np.stack(
        [
            np.clip(gray * 0.94, 0, 255).astype(np.uint8),
            np.clip(gray * 0.97, 0, 255).astype(np.uint8),
            gray,
        ],
        axis=-1,
    )
    qr_final = Image.fromarray(rgb, mode="RGB")

    # Frame cleanly on a polished poster card with caption
    pad_top = 48
    pad_bottom = 72
    pad_side = (canvas_size - actual_qr) // 2
    card = Image.new("RGB", (canvas_size, actual_qr + pad_top + pad_bottom), (248, 250, 252))
    card.paste(qr_final, (pad_side, pad_top))

    cdraw = ImageDraw.Draw(card)
    cdraw.text((pad_side, 16), "AUTHICHAIN QRON HYBRID SEAL  ·  SQUINT TO SEE SHIELD  ·  SCAN FOR JWKS", fill=(30, 41, 59))
    cdraw.text((pad_side, pad_top + actual_qr + 18), f"Target: {url}", fill=(51, 65, 85))
    cdraw.text((pad_side, pad_top + actual_qr + 40), "ERROR_CORRECT_H (30%) · Multi-Scale Spatial Frequency Weave · Zachary Kietzman", fill=(100, 116, 139))

    decoder_results = decode_qr_independently(card)
    if not all(value == url for value in decoder_results.values()):
        raise RuntimeError(f"independent QR decoders did not agree with the payload: {decoder_results}")

    os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
    card.save(out_path, format="PNG")

    return {
        "out_path": out_path,
        "url": url,
        "qr_modules": n_mod,
        "module_pixels": mod_px,
        "contrast_ratio": contrast_ratio,
        "decoder_results": decoder_results,
        "verified_match": all(value == url for value in decoder_results.values()),
        "qr_bounds": [pad_side, pad_top, pad_side + actual_qr, pad_top + actual_qr],
    }


def main() -> None:
    out = sys.argv[1] if len(sys.argv) > 1 else "qron_jwks_squinthint.png"
    info = generate_qron_hybrid_seal(out_path=out)
    print(info)


if __name__ == "__main__":
    main()