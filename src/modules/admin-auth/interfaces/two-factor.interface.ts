export interface AuthenticatorSetupView {
  /** The QR code as an SVG element (no data: URL, no script). */
  qrSvg: string;
  /** The secret in groups of four, to type in by hand. */
  secret: string;
}
