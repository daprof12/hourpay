/**
 * The Hourpay wordmark (public/logo.png, transparent). The dark theme uses public/logo-dark.png, where the green
 * "Hour" is cream so it reads on a dark background; the amber "Pay" is the same in both.
 *  - tone "auto": follows the app theme
 *  - tone "paper": always the light version (receipts, statements, certificates: they print on white)
 *  - tone "inverse": for dark bars in the light theme and light bars in the dark theme (the admin top bar)
 */
export function Logo({ height = 28, tone = "auto", className = "" }: { height?: number; tone?: "auto" | "paper" | "inverse"; className?: string }) {
  const style = { height };
  if (tone === "paper") return <img className={`logo-img ${className}`} src="/logo.png" alt="Hourpay" style={style} />;
  const [onLight, onDark] = tone === "inverse" ? ["/logo-dark.png", "/logo.png"] : ["/logo.png", "/logo-dark.png"];
  return (
    <span className={`logo-pair ${className}`}>
      <img className="logo-img on-light" src={onLight} alt="Hourpay" style={style} />
      <img className="logo-img on-dark" src={onDark} alt="" aria-hidden="true" style={style} />
    </span>
  );
}
