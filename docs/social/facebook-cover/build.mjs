// Facebook cover, 1640 x 720, from the Hourpay social kit. Desktop trims the top and bottom 48px, phones trim 180px
// off each side, and the profile photo covers the bottom left, so everything that matters sits inside x 180-1460, y 48-672. Writes the board as HTML (needs the kit's tokens.css and bundle.css) to stdout:
//   node docs/social/facebook-cover/build.mjs <logo url> <scale>
const c = (n) => `var(--${n})`;
const SKIN = { deep: "#4a2c1f", dark: "#5f3a28", mid: "#7b4d34", warm: "#93603f" };
const r = (x, y, w, h, f, rx = 0, extra = "") => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${f}" ${extra}/>`;
const o = (x, y, rad, f, extra = "") => `<circle cx="${x}" cy="${y}" r="${rad}" fill="${f}" ${extra}/>`;
const p = (d, f, extra = "") => `<path d="${d}" fill="${f}" ${extra}/>`;
const l = (d, s, w, extra = "") => `<path d="${d}" fill="none" stroke="${s}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" ${extra}/>`;
const torso = (x, f) => p(`M${x - 58} 400V176Q${x - 58} 144 ${x - 24} 138H${x + 24}Q${x + 58} 144 ${x + 58} 176V400Z`, f);
/** Shoulder, elbow, hand: a sleeve to the elbow, then a bare forearm. */
const arm = ([a, b], [e, f], [h, i], sleeve, skin, long = false) =>
  l(`M${e} ${f}L${h} ${i}`, long ? sleeve : skin, long ? 26 : 20) + l(`M${a} ${b}L${e} ${f}`, sleeve, 30) + o(h, i, 13, skin);
const head = (x, skin) => {
  const ink = c("ink-950");
  return r(x - 13, 104, 26, 42, skin, 12) + p(`M${x - 13} 118Q${x} 130 ${x + 13} 118V126Q${x} 138 ${x - 13} 126Z`, "rgba(13,16,14,.28)")
    + o(x - 29, 86, 7, skin) + o(x + 29, 86, 7, skin) + `<ellipse cx="${x}" cy="84" rx="29" ry="35" fill="${skin}"/>`
    + o(x - 11, 84, 3, ink) + o(x + 11, 84, 3, ink) + l(`M${x - 17} 75q6 -4 12 0M${x + 5} 75q6 -4 12 0`, ink, 2.6)
    + l(`M${x} 87v6h3`, "rgba(13,16,14,.45)", 2.2) + p(`M${x - 10} 100Q${x} 112 ${x + 10} 100Z`, c("paper-0"));
};
const chip = (t, x = 120) => { const w = t.length * 14.4 + 30; return r(x - w / 2, 258, w, 42, c("paper-0"), 4, `stroke="${c("ink-900")}" stroke-width="3"`) + `<text x="${x}" y="287" text-anchor="middle" font-family="var(--font-mono)" font-weight="600" font-size="24" fill="${c("ink-900")}">${t}</text>`; };

const painter = () => {
  const s = SKIN.dark, x = 136;
  return r(0, -48, 240, 360, c("ochre-100")) + p("M0 -48H112V44Q106 60 98 46V150Q90 166 82 150V64H24V214Q14 230 0 216Z", c("kola-300"))
    + l("M54 150V84H54", c("ink-700"), 7) + l("M54 92H108V50H96", c("ink-700"), 6) + r(8, 34, 90, 32, c("kola-500"), 8) + r(8, 34, 90, 10, c("kola-300"), 5)
    + torso(x, c("paper-0")) + p(`M${x - 34} 400V196H${x + 34}V400Z`, c("kola-700")) + l(`M${x - 28} 200L${x - 34} 146M${x + 28} 200L${x + 34} 146`, c("kola-700"), 11)
    + o(x - 27, 202, 5, c("ochre-500")) + o(x + 27, 202, 5, c("ochre-500")) + r(x - 16, 214, 32, 24, c("kola-800"), 4)
    + arm([190, 166], [216, 216], [184, 248], c("paper-0"), s) + arm([82, 166], [46, 212], [54, 150], c("paper-0"), s)
    + head(x, s) + p(`M${x - 31} 70Q${x - 30} 40 ${x} 40Q${x + 30} 40 ${x + 31} 70Z`, c("kola-700")) + p(`M${x - 34} 64H${x + 8}V72H${x - 48}Q${x - 46} 64 ${x - 34} 64Z`, c("kola-900"))
    + chip("PAINTER");
};
const electrician = () => {
  const s = SKIN.warm, x = 96;
  const sw = [0, 1, 2].flatMap((i) => [0, 1].map((j) => r(180 + j * 24, 72 + i * 32, 17, 23, c(i === 1 && j ? "ochre-500" : "ink-700"), 3))).join("");
  return r(0, -48, 240, 360, c("kola-500")) + l("M190 178V312M204 178V312M218 178V312", c("kola-900"), 5) + l("M204 -48V52", c("kola-900"), 7) + r(166, 50, 68, 132, c("paper-0"), 6) + r(172, 58, 56, 6, c("paper-300"), 3) + sw
    + o(x, 92, 41, c("ink-950")) + torso(x, c("ink-900")) + p(`M${x - 44} 400V143L${x - 20} 138L${x} 180L${x + 20} 138L${x + 44} 143V400Z`, c("ochre-500")) + r(x - 44, 206, 88, 14, c("paper-0"))
    + arm([46, 168], [28, 220], [64, 246], c("ink-900"), s) + l("M182 150L194 118", c("paper-200"), 5) + l("M176 168L182 150", c("clay-500"), 13)
    + arm([146, 168], [166, 222], [174, 172], c("ink-900"), s)
    + head(x, s) + p(`M${x - 33} 66Q${x - 33} 26 ${x} 26Q${x + 33} 26 ${x + 33} 66Z`, c("ochre-500")) + r(x - 41, 62, 82, 9, c("ochre-300"), 4.5) + r(x - 7, 23, 14, 40, c("ochre-300"), 6)
    + chip("ELECTRICIAN");
};
const tailor = () => {
  const s = SKIN.deep, x = 84, k = c("ink-900");
  const shirt = (a, f, t) => p(`M${a} 8l-26 12l8 30l12 -5V${t}h50V45l12 5l8 -30l-26 -12q-19 14 -38 0Z`, f);
  return r(0, -48, 420, 360, c("clay-500")) + l("M262 -4H420", k, 6) + l("M301 -4V10M373 -4V10", k, 4) + shirt(282, c("paper-50"), 132) + shirt(354, c("kola-700"), 150) + l("M301 18V124", c("paper-300"), 3)
    + torso(x, c("paper-100")) + l(`M${x} 146V200`, c("ochre-700"), 4) + l(`M${x - 26} 140Q${x - 34} 190 ${x - 30} 224M${x + 26} 140Q${x + 32} 180 ${x + 28} 206`, c("ochre-500"), 9)
    + r(0, 232, 420, 100, c("paper-200")) + r(0, 232, 420, 8, c("paper-300"))
    + p("M96 224H196Q250 216 290 228T420 222V264Q360 280 300 262T180 250Q130 252 96 236Z", c("ochre-300"))
    + arm([32, 168], [20, 218], [92, 226], c("paper-100"), s) + arm([136, 168], [152, 206], [134, 226], c("paper-100"), s)
    + r(150, 214, 92, 16, k, 4) + r(208, 138, 26, 82, k, 5) + r(148, 132, 86, 28, k, 9) + r(148, 136, 22, 52, k, 5) + l("M159 188V214", c("paper-200"), 4) + o(240, 152, 14, c("ochre-500")) + o(240, 152, 5, k) + r(178, 142, 26, 6, c("ochre-500"), 3) + r(186, 116, 12, 16, c("kola-300"), 2)
    + head(x, s) + p(`M${x - 30} 70L${x - 26} 38Q${x} 28 ${x + 26} 38L${x + 30} 70Q${x} 60 ${x - 30} 70Z`, c("kola-700")) + l(`M${x - 24} 52l8 8l8 -10l8 8l8 -8l8 10l8 -8`, c("ochre-300"), 3)
    + chip("TAILOR", x);
};
const cook = () => {
  const s = SKIN.mid, x = 120;
  return r(0, 0, 240, 360, c("ochre-500")) + l("M16 40H70M16 40V40", c("ink-900"), 5) + l("M28 40V66M50 40V60", c("ink-900"), 4) + o(28, 80, 14, c("ink-900")) + r(41, 60, 18, 30, c("ink-900"), 5)
    + torso(x, c("paper-0")) + p(`M${x - 24} 138L${x} 172L${x + 24} 138L${x + 13} 130H${x - 13}Z`, c("clay-500")) + o(x - 12, 188, 4, c("ink-700")) + o(x + 12, 188, 4, c("ink-700"))
    + r(0, 250, 240, 110, c("ink-800"))
    + l("M172 178L150 214", c("paper-200"), 7) + r(62, 206, 116, 60, c("ink-600"), 8) + r(54, 200, 132, 12, c("ink-700"), 6) + l("M54 220H42M186 220H198", c("ink-700"), 9)
    + arm([66, 168], [30, 204], [46, 220], c("paper-0"), s) + arm([174, 168], [212, 208], [174, 178], c("paper-0"), s)
    + l("M88 194q-7 -8 0 -16t0 -16M104 194q-6 -7 0 -14", c("paper-300"), 4)
    + head(x, s) + p(`M${x - 28} 66V44Q${x - 48} 34 ${x - 38} 18Q${x - 28} 4 ${x - 12} 12Q${x} 0 ${x + 12} 12Q${x + 28} 4 ${x + 38} 18Q${x + 48} 34 ${x + 28} 44V66Q${x} 58 ${x - 28} 66Z`, c("paper-0")) + l(`M${x - 12} 46V32M${x + 12} 46V32`, c("paper-300"), 3) + o(x - 31, 98, 4, c("paper-0")) + o(x + 31, 98, 4, c("paper-0"))
    + chip("COOK");
};
const tiler = () => {
  const s = SKIN.deep, x = 130; let t = "";
  for (let a = 0; a < 4; a++) for (let b = 0; b < 6; b++) {
    if (a === 0 && b >= 2) continue;
    t += r(a * 62 - 4, b * 62 + 2, 58, 58, c((a + b) % 2 ? "paper-0" : "kola-100"), 3);
    if ((a + b) % 2 === 0) t += p(`M${a * 62 + 25} ${b * 62 + 14}l17 17l-17 17l-17 -17Z`, c("kola-300"));
  }
  return r(0, 0, 240, 360, c("paper-300")) + t + torso(x, c("clay-500")) + p(`M${x - 22} 138L${x} 164L${x + 22} 138Z`, s) + l(`M${x - 24} 138L${x} 166L${x + 24} 138`, c("clay-700"), 6)
    + r(4, 126, 62, 62, c("paper-0"), 3, `stroke="${c("ink-900")}" stroke-width="3"`) + p("M35 138l19 19l-19 19l-19 -19Z", c("kola-500"))
    + arm([76, 168], [44, 222], [62, 176], c("clay-500"), s) + p("M196 92L222 128H176Z", c("ink-500"), `stroke="${c("ink-900")}" stroke-width="2"`) + l("M199 128V146", c("ink-900"), 5) + l("M199 146V176", c("ochre-700"), 12)
    + arm([184, 168], [216, 218], [199, 168], c("clay-500"), s)
    + head(x, s) + p(`M${x - 29} 88Q${x - 28} 122 ${x} 122Q${x + 28} 122 ${x + 29} 88Q${x + 20} 96 ${x + 12} 95Q${x} 91 ${x - 12} 95Q${x - 20} 96 ${x - 29} 88Z`, c("ink-950")) + p(`M${x - 9} 101Q${x} 110 ${x + 9} 101Z`, c("paper-0"))
    + p(`M${x - 31} 70Q${x - 30} 42 ${x} 42Q${x + 30} 42 ${x + 31} 70Q${x} 62 ${x - 31} 70Z`, c("ochre-500")) + o(x, 43, 4, c("ochre-700"))
    + chip("TILER");
};
const tutor = () => {
  const s = SKIN.mid, x = 82, ch = c("paper-200"), tx = (a, b, t, z) => `<text x="${a}" y="${b}" font-family="var(--font-mono)" font-weight="500" font-size="${z}" fill="${ch}">${t}</text>`;
  return r(0, 0, 420, 360, c("kola-900")) + r(0, 0, 420, 10, c("ochre-700"))
    + l("M166 34V104H232Z", ch, 4) + l("M166 92H178V104", ch, 3) + tx(250, 62, "A = ½bh", 34) + l("M250 78H392", c("ochre-300"), 4) + tx(250, 130, "½×6×4", 30) + tx(250, 172, "= 12", 30) + l("M342 160l9 10l20 -24", c("kola-300"), 5)
    + o(350, 252, 34, "none", `stroke="${ch}" stroke-width="4"`) + l("M350 252V228M350 252L368 260", ch, 4)
    + p(`M${x - 40} 84Q${x - 42} 36 ${x} 36Q${x + 42} 36 ${x + 40} 84L${x + 50} 190H${x - 50}Z`, c("kola-300")) + torso(x, c("ochre-500"))
    + arm([134, 168], [172, 204], [184, 146], c("ochre-500"), s, true) + l("M186 138L191 118", c("paper-0"), 7)
    + head(x, s) + p(`M${x} 34Q${x + 43} 34 ${x + 41} 86Q${x + 42} 150 ${x + 56} 176Q${x} 208 ${x - 56} 176Q${x - 42} 150 ${x - 41} 86Q${x - 43} 34 ${x} 34ZM${x} 54Q${x - 25} 56 ${x - 25} 88Q${x - 24} 116 ${x} 119Q${x + 24} 116 ${x + 25} 88Q${x + 25} 56 ${x} 54Z`, c("kola-300"), 'fill-rule="evenodd"')
    + l(`M${x - 24} 130Q${x} 152 ${x + 28} 128`, c("kola-500"), 3)
    + o(x - 11, 85, 9, "none", `stroke="${c("ink-950")}" stroke-width="2.6"`) + o(x + 11, 85, 9, "none", `stroke="${c("ink-950")}" stroke-width="2.6"`)
    + r(38, 196, 66, 60, c("clay-500"), 4) + r(38, 196, 9, 60, c("clay-700"), 3) + r(58, 212, 34, 6, c("paper-50"), 3) + arm([30, 168], [18, 226], [56, 244], c("ochre-500"), s, true)
    + chip("TUTOR", x);
};
const TILES = [[painter, 740, 48, 240, -48], [electrician, 980, 48, 240, -48], [tailor, 1220, 48, 420, -48], [cook, 740, 360, 240, 0], [tiler, 980, 360, 240, 0], [tutor, 1220, 360, 420, 0]];
const art = TILES.map(([f, x, y, w, t], i) => `<clipPath id="fb${i}"><rect x="0" y="${t}" width="${w}" height="360"/></clipPath><g transform="translate(${x} ${y})"><g clip-path="url(#fb${i})">${f()}</g></g>`).join("\n");
const holes = Array.from({ length: 13 }, (_, i) => `<circle cx="740" cy="${i * 60}" r="12" fill="${c("kola-800")}"/>`).join("");
const logo = process.argv[2] ?? "../../../apps/web/public/logo-dark.png";
process.stdout.write(`<div class="hp-board kola" style="--s:${process.argv[3] ?? 1};width:calc(1640*var(--u));height:calc(720*var(--u));padding:0;display:block" role="img" aria-label="Hourpay. Every skill pays. Hourly work near you. Six drawn workers on the job: painter, electrician, tailor, cook, tiler and tutor.">
<style>.hp-fb::before{display:none}.hp-fb-copy{position:absolute;left:calc(212*var(--u));top:calc(80*var(--u));width:calc(496*var(--u));display:flex;flex-direction:column;gap:calc(26*var(--u))}</style>
<svg viewBox="0 0 1640 720" style="position:absolute;inset:0;width:100%;height:100%;display:block" aria-hidden="true">
${art}
${holes}
</svg>
<div class="hp-fb-copy">
  <div class="hp-head"><img class="hp-logo" style="height:calc(56*var(--u))" src="${logo}" alt="Hourpay"><span class="hp-eyebrow" style="text-transform:none;letter-spacing:0">hourpay.live</span></div>
  <h1 class="hp-hero" style="font-size:calc(96*var(--u))">Every skill <span class="hp-hl">pays.</span></h1>
  <p class="hp-body" style="font-size:calc(28*var(--u))">Hourly work near you. Vetted people.<br>Pay held safely before work starts.</p>
</div>
</div>
`.replace('class="hp-board kola"', 'class="hp-board hp-fb kola"'));
