import { existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

/**
 * The kit fonts (Schibsted Grotesk, IBM Plex Mono) are drawn from apps/api/assets/fonts, listed in its fonts.conf.
 * sharp (librsvg) reads FONTCONFIG_FILE once, at start-up, so the dev, start and test commands and the Docker image
 * set it before the process starts. Setting it here as well covers other launches on Linux (it is read when sharp
 * loads, so import this before "sharp"); on Windows only a value set before the process starts is seen.
 * The fonts are static weights: librsvg doesn't choose weights from variable fonts.
 */
export const FONT_DIR = resolve(process.cwd(), "assets/fonts");
export const FONT_CONF = resolve(FONT_DIR, "fonts.conf");
export const brandFonts = () => (existsSync(FONT_DIR) ? readdirSync(FONT_DIR).filter((f) => /\.(ttf|otf)$/i.test(f)) : []);
if (!process.env.FONTCONFIG_FILE && existsSync(FONT_CONF)) process.env.FONTCONFIG_FILE = FONT_CONF;
