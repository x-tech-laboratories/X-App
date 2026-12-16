// A QR code drawn as SVG from a text, such as a link a phone's camera opens. It stays dark on white in either theme,
// since cameras read that best, with a quiet zone around it.

import { useEffect, useState } from "react";
import QRCode from "qrcode";

export interface QrCodeProps {
  text: string;
  // What the code holds in words, for a screen reader, such as "Code to link a phone".
  label: string;
  // Its width and height in CSS; 16rem unless set.
  size?: string;
}

export function QrCode({ text, label, size = "16rem" }: QrCodeProps) {
  const [svg, set_svg] = useState("");

  useEffect(() => {
    let current = true;
    void QRCode.toString(text, { type: "svg", errorCorrectionLevel: "M", margin: 3, color: { dark: "#000000", light: "#ffffff" } }).then(
      (drawn) => current && set_svg(drawn.replace("<svg ", "<svg width=\"100%\" height=\"100%\" aria-hidden=\"true\" ")),
      () => current && set_svg(""),
    );
    return () => void (current = false);
  }, [text]);

  return (
    <span
      className="qr-code"
      role="img"
      aria-label={label}
      style={{ display: "block", width: size, maxWidth: "100%", aspectRatio: "1", background: "#ffffff", borderRadius: "var(--radius-default)", lineHeight: 0 }}
      // oxlint-disable-next-line react/no-danger -- the SVG is drawn here by the qrcode package from the text, never taken from elsewhere
      dangerouslySetInnerHTML={{ __html: svg }}
    />
  );
}
