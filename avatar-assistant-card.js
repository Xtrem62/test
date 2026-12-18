/*
 * avatar-assistant-card
 * Carte Lovelace : une orbe lumineuse qui écoute, répond à voix haute
 * (elle pulse au rythme de la voix) et pilote Home Assistant via un pipeline Assist.
 *
 * Le pipeline Assist fait tout le travail côté HA :
 *   micro (STT) -> agent de conversation (OpenAI, Assist, ...) -> actions HA -> voix (TTS)
 * La carte se charge de l'orbe, du micro et de la lecture audio.
 */

const CARD_VERSION = "2.16.0";

const STATE_LABELS = {
  idle: "Je vous écoute quand vous voulez",
  listening: "J'écoute…",
  thinking: "Je réfléchis…",
  speaking: "",
  error: "Oups…",
};

// Petit AudioWorklet : renvoie des blocs PCM 16 bits mono, rééchantillonnés en 16 kHz
// (ce qu'attendent la reconnaissance vocale et le mot d'activation : 3 fois moins de données).
const MIC_RATE = 16000;
const RECORDER_WORKLET = `
class AvatarRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = Math.max(1, sampleRate / ${MIC_RATE});
    // Filtre passe-bas (anti-repliement) avant de descendre en 16 kHz : sans lui, les aigus
    // du micro se replient en bruit dans la bande de la voix.
    this.taps = null;
    if (this.step > 1.05) {
      const N = 31, M = (N - 1) / 2, fc = 7200 / sampleRate;
      const h = new Float32Array(N);
      let sum = 0;
      for (let k = 0; k < N; k++) {
        const x = k - M;
        const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
        h[k] = sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * k) / (N - 1)));
        sum += h[k];
      }
      for (let k = 0; k < N; k++) h[k] /= sum;
      this.taps = h;
      this.hist = new Float32Array(N);
      this.hi = 0;
    }
    this.pos = 0; // position de lecture ; -1 = dernier échantillon du bloc précédent
    this.last = 0;
    this.buf = new Int16Array(1024); // 64 ms à 16 kHz
    this.n = 0;
  }
  push(v) {
    const s = Math.max(-1, Math.min(1, v));
    this.buf[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
    if (this.n === this.buf.length) {
      this.port.postMessage(this.buf, [this.buf.buffer]);
      this.buf = new Int16Array(1024);
      this.n = 0;
    }
  }
  filter(block) {
    const h = this.taps;
    if (!h) return block;
    const N = h.length, hist = this.hist, out = new Float32Array(block.length);
    for (let n = 0; n < block.length; n++) {
      hist[this.hi] = block[n];
      let acc = 0;
      for (let k = 0, j = this.hi; k < N; k++, j = j === 0 ? N - 1 : j - 1) acc += h[k] * hist[j];
      this.hi = this.hi === N - 1 ? 0 : this.hi + 1;
      out[n] = acc;
    }
    return out;
  }
  process(inputs) {
    const raw = inputs[0] && inputs[0][0];
    if (raw && raw.length) {
      const ch = this.filter(raw);
      let p = this.pos;
      for (; p < ch.length - 1; p += this.step) {
        const i = Math.floor(p);
        const f = p - i;
        const a = i < 0 ? this.last : ch[i];
        this.push(a + (ch[i + 1] - a) * f);
      }
      this.pos = p - ch.length;
      this.last = ch[ch.length - 1];
    }
    return true;
  }
}
registerProcessor("avatar-recorder", AvatarRecorder);
`;

const STYLE = `
  :host { display: block; }
  ha-card { overflow: hidden; position: relative; }
  .wrap {
    --c: var(--avatar-color, #4f8cff);
    display: flex; flex-direction: column; align-items: center;
    padding: 16px 16px 12px; gap: 8px;
    background:
      radial-gradient(circle at 50% 38%, color-mix(in srgb, var(--c) 22%, transparent), transparent 62%),
      var(--ha-card-background, var(--card-background-color, #111));
    transition: background 0.6s;
  }
  .wrap[data-state="listening"] { --c: var(--avatar-listen-color, #2ee6c9); }
  .wrap[data-state="thinking"]  { --c: var(--avatar-think-color, #a45cff); }
  .wrap[data-state="speaking"]  { --c: var(--avatar-speak-color, #ff8a3d); }
  .wrap[data-state="error"]     { --c: var(--avatar-error-color, #ff4d6a); }
  /* Alarme déclenchée : tout passe au rouge, halo qui palpite, ondes autour de l'orbe */
  .wrap[data-alarm][data-alarm] { --c: #ff1f3d; }
  .wrap[data-alarm]::after { content: ""; position: absolute; inset: 0; pointer-events: none; z-index: 0;
    box-shadow: inset 0 0 140px 30px rgba(255, 25, 50, .55); animation: alarm-vig 1s ease-in-out infinite; }
  @keyframes alarm-vig { 50% { box-shadow: inset 0 0 60px 6px rgba(255, 25, 50, .15); } }
  .wrap[data-alarm] .stage::before, .wrap[data-alarm] .stage::after { content: ""; position: absolute; inset: 6%;
    border-radius: 50%; border: 3px solid #ff1f3d; box-shadow: 0 0 18px #ff1f3d; pointer-events: none;
    animation: alarm-ring 1.6s cubic-bezier(.2,.6,.4,1) infinite; }
  .wrap[data-alarm] .stage::after { animation-delay: .8s; }
  @keyframes alarm-ring { from { transform: scale(.85); opacity: .95; } to { transform: scale(1.75); opacity: 0; } }
  .wrap[data-alarm] .title .tt { animation: alarm-shake .5s linear infinite; }
  @keyframes alarm-shake { 25% { transform: translateX(-2px); } 75% { transform: translateX(2px); } }
  .alert { display: none; }
  .wrap[data-alarm] .alert { display: flex; flex-direction: column; align-items: center; gap: 2px; position: relative; z-index: 2;
    padding: 10px 22px; border-radius: 14px; cursor: pointer; text-align: center; color: #fff;
    background: rgba(255, 25, 50, .22); border: 1.5px solid #ff1f3d; box-shadow: 0 0 28px rgba(255, 25, 50, .6);
    -webkit-tap-highlight-color: transparent; }
  .alert b { font-size: 1.35em; letter-spacing: .12em; font-weight: 600; animation: alarm-blink 1s steps(1) infinite; }
  .alert small { font-size: .8em; opacity: .85; }
  @keyframes alarm-blink { 50% { opacity: .35; } }
  :host([fullscreen]) .wrap[data-alarm] .alert { font-size: 1.3em; }
  @media (prefers-reduced-motion: reduce) { .wrap[data-alarm] *, .wrap[data-alarm]::after { animation-duration: 3s !important; } }
  /* Titre : lettres espacées, reflet lumineux qui passe, deux traits qui prennent la couleur de l'orbe */
  .title { position: relative; z-index: 1; display: flex; align-items: center; gap: .9em; font-size: 1.05em; line-height: 1.4; }
  .title .tt {
    font-weight: 300; text-transform: uppercase; letter-spacing: .5em; margin-right: -.5em;
    --tc: var(--primary-text-color, #e8eaf0);
    color: var(--tc);
    background: linear-gradient(100deg, var(--tc) 0%, var(--tc) 42%,
      color-mix(in srgb, var(--c) 60%, #fff) 50%, var(--tc) 58%, var(--tc) 100%);
    background-size: 300% 100%; background-position: 100% 0;
    -webkit-background-clip: text; background-clip: text; -webkit-text-fill-color: transparent;
    filter: drop-shadow(0 0 7px color-mix(in srgb, var(--c) 55%, transparent));
    animation: title-sheen 6s ease-in-out infinite;
  }
  .title .tl { position: relative; width: 2.6em; height: 1px;
    background: linear-gradient(90deg, transparent, color-mix(in srgb, var(--c) 85%, transparent)); }
  .title .tl::after { content: ""; position: absolute; right: -3px; top: -2px; width: 5px; height: 5px;
    border-radius: 50%; background: var(--c); box-shadow: 0 0 8px var(--c), 0 0 2px #fff; }
  .title .tl.r { transform: scaleX(-1); }
  .title .tl, .title .tl::after { transition: background .6s, box-shadow .6s; }
  .wrap:not([data-state="idle"]) .title .tl::after { animation: title-dot 1.2s ease-in-out infinite; }
  @keyframes title-sheen { 0% { background-position: 100% 0; } 55%, 100% { background-position: 0 0; } }
  @keyframes title-dot { 50% { opacity: .35; transform: scale(.7); } }
  @media (prefers-reduced-motion: reduce) { .title .tt, .title .tl::after { animation: none !important; } }

  .stage { position: relative; width: min(100%, var(--avatar-size, 260px)); aspect-ratio: 1; cursor: pointer;
           -webkit-tap-highlight-color: transparent; }
  .stage canvas { position: absolute; inset: -14%; width: 128%; height: 128%; display: block; pointer-events: none; }

  /* Plein écran (fullscreen: true), pour une vue de type panneau */
  :host([fullscreen]) { height: 100%; }
  :host([fullscreen]) ha-card {
    height: 100%; border: none; border-radius: 0; box-shadow: none; background: none;
    min-height: calc(100vh - var(--header-height, 56px));
    min-height: calc(100dvh - var(--header-height, 56px) - env(safe-area-inset-top, 0px));
  }
  :host([fullscreen]) .wrap { box-sizing: border-box; height: 100%; min-height: inherit; justify-content: center;
    gap: 14px; padding: 24px 20px 16px; background: none; }
  :host([fullscreen]) .stage { width: min(78vw, var(--avatar-size, 52vh)); }
  :host([fullscreen]) .title { font-size: 1.6em; margin-bottom: .2em; }
  :host([fullscreen]) .bubble { font-size: 1.25em; max-width: 760px; }
  :host([fullscreen]) .you { font-size: 1em; }
  :host([fullscreen]) .controls { max-width: 640px; }

  .bubble {
    min-height: 1.4em; max-width: 100%; text-align: center; color: var(--primary-text-color);
    font-size: 1.02em; line-height: 1.4; padding: 0 8px; white-space: pre-wrap; overflow-wrap: anywhere;
  }
  .wrap[data-cards] .bubble { display: none; }
  .you { color: var(--secondary-text-color); font-size: .88em; font-style: italic; min-height: 1.2em; text-align: center; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; justify-content: center; }
  .chip { font-size: .78em; padding: 3px 9px; border-radius: 12px;
          background: color-mix(in srgb, var(--c) 20%, transparent); color: var(--primary-text-color); }
  .chip.ko { background: color-mix(in srgb, #ff5a6a 25%, transparent); }

  /* Vignettes : météo en direct et appareils pilotés */
  .wrap { position: relative; }
  .widgets { display: flex; flex-wrap: wrap; gap: 10px; justify-content: center; width: 100%; max-width: 560px; }
  .widgets:empty { display: none; }
  .wg {
    box-sizing: border-box; position: relative; overflow: hidden; color: var(--primary-text-color);
    background: color-mix(in srgb, var(--card-background-color, #1c1f26) 72%, transparent);
    -webkit-backdrop-filter: blur(14px); backdrop-filter: blur(14px);
    border: 1px solid color-mix(in srgb, var(--c) 35%, transparent); border-radius: 18px;
    box-shadow: 0 8px 30px rgba(0,0,0,.35), inset 0 1px 0 rgba(255,255,255,.06);
    animation: wg-in .55s cubic-bezier(.2,1.3,.4,1) both; transition: border-color .6s;
  }
  .wg.out { animation: wg-out .45s ease-in both; }
  @keyframes wg-in { from { opacity: 0; transform: translateY(14px) scale(.92); } }
  @keyframes wg-out { to { opacity: 0; transform: translateY(10px) scale(.95); } }
  .wg .x { position: absolute; top: 6px; right: 8px; border: none; background: none; color: var(--secondary-text-color);
           font-size: 18px; line-height: 1; cursor: pointer; padding: 4px; }
  .wg .bar { position: absolute; left: 0; bottom: 0; height: 2px; width: 100%; background: var(--c); opacity: .7;
             transform-origin: left; animation: wg-bar linear both; }
  @keyframes wg-bar { to { transform: scaleX(0); } }

  .wx { width: 100%; max-width: 340px; padding: 14px 16px 12px; }
  .wx-top { display: flex; align-items: center; gap: 12px; }
  .wx-top .wi { width: 64px; height: 64px; flex: none; }
  .wx-t { font-size: 2.2em; font-weight: 300; line-height: 1; }
  .wx-c { font-size: .9em; color: var(--secondary-text-color); margin-top: 2px; }
  .wx-meta { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: .78em; color: var(--secondary-text-color); margin: 10px 0 8px; }
  .wx-meta b { color: var(--primary-text-color); font-weight: 500; }
  .wx-fc { display: flex; justify-content: space-between; gap: 4px; border-top: 1px solid color-mix(in srgb, var(--c) 20%, transparent); padding-top: 8px; }
  .wx-fc:empty { display: none; }
  .wx-fc div { display: flex; flex-direction: column; align-items: center; font-size: .74em; color: var(--secondary-text-color); }
  .wx-fc .wi { width: 28px; height: 28px; margin: 2px 0; }
  .wx-fc b { color: var(--primary-text-color); font-weight: 500; font-size: 1.1em; }
  .wx-loc { font-size: .7em; color: var(--secondary-text-color); margin-top: 8px; opacity: .8; }
  .wx-loc::before { content: ""; display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: #3ddc84;
                    margin-right: 6px; vertical-align: middle; animation: title-dot 1.6s ease-in-out infinite; }

  /* Icônes météo animées */
  .wi { overflow: visible; }
  .wi * { transform-box: fill-box; transform-origin: center; }
  .wi .sun circle { fill: #ffc94a; }
  .wi .rays { fill: none; stroke: #ffc94a; stroke-width: 3; stroke-linecap: round; animation: wi-spin 14s linear infinite; }
  .wi .moon { fill: #f3e7b3; animation: wi-float 5s ease-in-out infinite alternate; }
  .wi .cl { fill: #e3e9f2; animation: wi-drift 5s ease-in-out infinite alternate; }
  .wi .cl.dark { fill: #9aa6b8; }
  .wi .drops path { stroke: #5fb4ff; stroke-width: 3; stroke-linecap: round; animation: wi-drop 1.1s linear infinite; }
  .wi .drops path:nth-child(2) { animation-delay: .35s; } .wi .drops path:nth-child(3) { animation-delay: .7s; }
  .wi .flakes circle { fill: #fff; animation: wi-snow 2.4s linear infinite; }
  .wi .flakes circle:nth-child(2) { animation-delay: .8s; } .wi .flakes circle:nth-child(3) { animation-delay: 1.6s; }
  .wi .bolt { fill: #ffd84a; animation: wi-flash 2.6s steps(1) infinite; }
  .wi .fog path, .wi .wind path { fill: none; stroke: #c7d0dc; stroke-width: 3; stroke-linecap: round; animation: wi-slide 3s ease-in-out infinite alternate; }
  .wi .fog path:nth-child(2), .wi .wind path:nth-child(2) { animation-delay: -1.5s; }
  @keyframes wi-spin { to { transform: rotate(360deg); } }
  @keyframes wi-float { to { transform: translateY(-3px) rotate(-6deg); } }
  @keyframes wi-drift { to { transform: translateX(3px); } }
  @keyframes wi-drop { from { transform: translateY(-4px); opacity: 0; } 30% { opacity: 1; } to { transform: translateY(8px); opacity: 0; } }
  @keyframes wi-snow { from { transform: translateY(-3px); opacity: 0; } 30% { opacity: 1; } to { transform: translate(2px, 9px); opacity: 0; } }
  @keyframes wi-flash { 0%, 100% { opacity: 1; } 8% { opacity: .15; } 12% { opacity: 1; } 16% { opacity: .2; } }
  @keyframes wi-slide { from { transform: translateX(-3px); } to { transform: translateX(4px); } }

  /* Appareils */
  .dev { display: flex; align-items: center; gap: 12px; padding: 10px 34px 10px 12px; min-width: 210px; max-width: 340px; --lc: #ffd27a; }
  .dev .di { width: 50px; height: 50px; flex: none; overflow: visible; }
  .dev .di * { transform-box: fill-box; transform-origin: center; }
  .dev .dn { font-weight: 500; font-size: .95em; }
  .dev .ds { font-size: .8em; color: var(--secondary-text-color); margin-top: 2px; transition: color .4s; }
  .dev.on .ds { color: var(--lc); }
  .dev.dead { border-color: color-mix(in srgb, #ff5a6a 60%, transparent); }
  .dev.dead .ds { color: #ff6b7a; }
  .di .line { fill: none; stroke: var(--secondary-text-color); stroke-width: 3; stroke-linecap: round; stroke-linejoin: round; transition: stroke .5s; }
  .dev.on .di .line { stroke: var(--lc); }
  .di .glass { fill: rgba(255,255,255,.06); stroke: var(--secondary-text-color); stroke-width: 2.5; transition: fill .5s, stroke .5s; }
  .di .base { fill: var(--secondary-text-color); }
  .di .glow { fill: var(--lc); opacity: 0; filter: blur(7px); transition: opacity .6s; }
  .di .rays { fill: none; stroke: var(--lc); stroke-width: 3; stroke-linecap: round; opacity: 0; }
  .dev.on .di .glass { fill: var(--lc); stroke: var(--lc); }
  .dev.on .di .glow { opacity: calc(.25 + .45 * var(--lb, 1)); animation: di-burst .9s ease-out; }
  .dev.on .di .rays { opacity: 1; animation: di-rays .9s ease-out; }
  .dev.on .di .fanb { animation: wi-spin .9s linear infinite; }
  .dev.on .di .pw { filter: drop-shadow(0 0 5px var(--lc)); }
  .di .slats { transition: transform 1.4s cubic-bezier(.5,0,.3,1); transform-origin: top; }
  .dev.on .di .slats { transform: scaleY(.18); }
  .di .shackle { transition: transform .5s cubic-bezier(.3,1.6,.5,1); }
  .dev:not(.on) .di .shackle { transform: translateY(-6px); }
  .dev.on .di .spark { animation: di-twinkle 1.6s ease-in-out infinite; fill: var(--lc); }
  @keyframes di-burst { 0% { opacity: 0; transform: scale(.4); } 35% { opacity: 1; transform: scale(1.35); } }
  @keyframes di-rays { 0% { opacity: 0; transform: scale(.6); } 40% { opacity: 1; transform: scale(1.15); } }
  @keyframes di-twinkle { 50% { transform: scale(.7) rotate(20deg); opacity: .7; } }

  /* Alarme : couleur et pulsation selon l'état */
  .dev.pulse .di .glow { animation: di-pulse 1.2s ease-in-out infinite; opacity: .7; }
  .dev.alert { border-color: #ff4d6a; animation: wg-in .55s both, di-alert .8s steps(1) infinite; }
  @keyframes di-pulse { 50% { opacity: .15; transform: scale(.8); } }
  @keyframes di-alert { 50% { box-shadow: 0 0 30px rgba(255,77,106,.6); } }

  /* Panneaux : températures et ouvertures */
  .pn { width: 100%; max-width: 340px; padding: 12px 16px 12px; }
  .pn-h { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; padding-right: 22px; }
  .pn-h .ri { width: 34px; height: 34px; flex: none; }
  .pn.warn .pn-h .leaf { fill: color-mix(in srgb, #ffb547 35%, transparent); stroke: #ffb547; }
  .pn-h b { font-weight: 500; display: block; }
  .pn-h small { font-size: .8em; color: var(--secondary-text-color); }
  .pn.ok .pn-h small { color: #3ddc84; }
  .pn.warn .pn-h small { color: #ffb547; }
  .pn-l { display: flex; flex-direction: column; gap: 4px; max-height: 46vh; overflow: auto; }
  .row { display: flex; align-items: center; gap: 10px; font-size: .85em; padding: 4px 2px;
         border-top: 1px solid color-mix(in srgb, var(--c) 12%, transparent); animation: wg-in .5s both; }
  .row .ri { width: 26px; height: 26px; flex: none; overflow: visible; }
  .row .ri * { transform-box: fill-box; }
  .row .rn { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .row .rv { color: var(--secondary-text-color); white-space: nowrap; }
  .row .rv b { color: var(--primary-text-color); font-weight: 500; font-size: 1.1em; }
  .row.open .rv { color: #ffb547; font-weight: 500; }
  .row.dead .rv { color: #ff6b7a; }
  .ri .fr { fill: none; stroke: var(--secondary-text-color); stroke-width: 3; stroke-linejoin: round; }
  .ri .leaf { fill: color-mix(in srgb, #3ddc84 30%, transparent); stroke: #3ddc84; stroke-width: 2.5;
              transform-origin: left; }
  .row.open .ri .leaf { animation: leaf-open .9s cubic-bezier(.3,1.4,.5,1) .2s both; fill: color-mix(in srgb, #ffb547 35%, transparent); stroke: #ffb547; }
  @keyframes leaf-open { from { transform: none; } to { transform: perspective(60px) rotateY(55deg); } }
  .row.open .ri { filter: drop-shadow(0 0 5px rgba(255,181,71,.6)); }
  .ri.bulb .gl { fill: color-mix(in srgb, #ffd257 45%, transparent); stroke: #ffd257; stroke-width: 2.2; }
  .ri.bulb .base { fill: none; stroke: var(--secondary-text-color); stroke-width: 2.2; stroke-linecap: round; }
  .ri.bulb:not(.off) { filter: drop-shadow(0 0 6px rgba(255,210,87,.7)); }
  .ri.bulb.off .gl { fill: none; stroke: var(--secondary-text-color); }
  .pn.lit .pn-h small { color: #ffd257; }
  .row.lit .rv { color: #ffd257; font-weight: 500; }
  .ri .tube { fill: none; stroke: var(--secondary-text-color); stroke-width: 3; }
  .ri .merc { fill: var(--tc2, #3ddc84); transform-origin: bottom; transition: transform 1s, fill .6s; }
  .ri .drop { fill: #5fb4ff; }
  .temp { color: var(--tc2, inherit) !important; }
  .pn-big { font-size: 2em; font-weight: 300; line-height: 1; }

  /* Écran de repos (plein écran) : heure, date, météo, état de la maison */
  .amb { display: none; }
  :host([fullscreen]) .amb { display: flex; flex-direction: column; gap: 4px; color: var(--primary-text-color, #e8eaf0);
    transition: opacity .6s; pointer-events: none; z-index: 1; }
  .amb:empty { display: none !important; }
  .wrap:not([data-state="idle"]) .amb { opacity: .25; }
  .am-t { font-size: 4.2em; font-weight: 200; line-height: 1; letter-spacing: .02em;
    text-shadow: 0 0 24px color-mix(in srgb, var(--c) 45%, transparent); }
  .am-d { font-size: 1.05em; color: var(--secondary-text-color); margin-bottom: 10px; }
  .am-w { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; }
  .am-w .wi { width: 46px; height: 46px; }
  .am-w b { font-size: 1.9em; font-weight: 300; }
  .am-w span { color: var(--secondary-text-color); }
  .am-s { display: flex; flex-direction: column; gap: 6px; }
  .am-i { display: flex; align-items: center; gap: 8px; font-size: .92em; color: var(--secondary-text-color); }
  .am-i svg { width: 18px; height: 18px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
  .am-i.ok { color: #3ddc84; }
  .am-i.warn { color: #ffb547; }
  .am-i.cal { color: #7fc8ff; }
  .am-i.bad { color: #ff4d6a; animation: am-bad 1s ease-in-out infinite; }
  @keyframes am-bad { 50% { opacity: .4; } }
  @media (orientation: landscape) {
    :host([fullscreen]) .amb { position: absolute; left: 4vw; top: 50%; transform: translateY(-50%); width: min(320px, 28vw); }
  }
  @media (orientation: portrait) {
    :host([fullscreen]) .amb { align-items: center; text-align: center; font-size: .8em; }
    :host([fullscreen]) .amb .am-s { flex-direction: row; flex-wrap: wrap; justify-content: center; gap: 6px 14px; }
    :host([fullscreen]) .amb .am-w { margin-bottom: 6px; }
    :host([fullscreen]) .wrap:has(.widgets > *) .amb { display: none; }
  }

  /* École (Pronote) : devoirs, notes, emploi du temps */
  .pn .si { width: 34px; height: 34px; flex: none; fill: none; stroke: var(--c); stroke-width: 2.4;
            stroke-linecap: round; stroke-linejoin: round; filter: drop-shadow(0 0 6px color-mix(in srgb, var(--c) 50%, transparent)); }
  .pn .si .pg { transform-origin: 16px 16px; animation: si-page 2.4s ease-in-out infinite; }
  @keyframes si-page { 50% { transform: rotateY(40deg); } }
  .pn .si .hand { transform-origin: 16px 17px; animation: si-hand 6s linear infinite; }
  @keyframes si-hand { to { transform: rotate(360deg); } }
  .row.sc { align-items: flex-start; border-left: 3px solid var(--sc, var(--c)); padding-left: 8px; border-radius: 2px; }
  .row.sc .sd { flex: none; width: 46px; color: var(--secondary-text-color); font-size: .9em; padding-top: 1px; }
  .row.sc .rn { white-space: normal; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
  .row.sc .rn b { font-weight: 500; margin-right: 4px; }
  .row.sc .rv small { display: block; font-size: .8em; text-align: right; }
  .row.sc.done { opacity: .55; }
  .row.sc.done .rv { color: #3ddc84; }
  .row.sc.todo .rv { color: #ffb547; font-weight: 500; }
  .row.sc.cx { opacity: .6; }
  .row.sc.cx .rn b { text-decoration: line-through; }
  .row.sc.cx .rv { color: #ff6b7a; font-weight: 500; }
  .row.sc.now { background: color-mix(in srgb, var(--sc) 14%, transparent); }
  .row.sc .info { color: #ffb547; font-size: .85em; }
  .gr { font-weight: 500; font-size: 1.15em; }

  /* Plein écran à l'horizontale (tablette murale) : les vignettes se rangent à droite de l'orbe */
  @media (orientation: landscape) {
    :host([fullscreen]) .widgets {
      position: absolute; right: 3vw; top: 50%; transform: translateY(-50%);
      flex-direction: column; align-items: stretch; width: min(340px, 30vw); max-width: none;
      max-height: calc(100% - 24px); overflow-y: auto; scrollbar-width: none;
    }
  }
  /* À la verticale : l'orbe rétrécit pour laisser la place aux vignettes */
  @media (orientation: portrait) {
    :host([fullscreen]) .wrap:has(.widgets > *) { justify-content: flex-start; padding-top: 12px; }
    :host([fullscreen]) .wrap:has(.widgets > *) .stage { width: min(58vw, 30vh); }
    :host([fullscreen]) .widgets .dev { flex: 1 1 40%; min-width: 0; }
  }
  .stage { transition: width .6s cubic-bezier(.3,1,.4,1); }
  @media (prefers-reduced-motion: reduce) { .wg, .wi *, .di * { animation: none !important; } }

  .controls { display: flex; gap: 8px; width: 100%; align-items: center; margin-top: 4px; }
  .controls input {
    flex: 1; min-width: 0; border-radius: 20px; padding: 10px 14px; font: inherit;
    border: 1px solid var(--divider-color, #444); background: var(--secondary-background-color, #222);
    color: var(--primary-text-color); outline: none;
  }
  .controls input:focus { border-color: var(--c); }
  button.mic, button.send {
    flex: none; width: 44px; height: 44px; border-radius: 50%; border: none; cursor: pointer;
    display: grid; place-items: center; color: #fff; background: var(--c); transition: background .4s, transform .15s;
  }
  button.send { background: var(--secondary-background-color, #333); color: var(--primary-text-color); }
  button:active { transform: scale(.93); }
  button.mic[aria-pressed="true"] { box-shadow: 0 0 0 4px color-mix(in srgb, var(--c) 35%, transparent); }
  button svg { width: 22px; height: 22px; fill: currentColor; }
  .hint { min-height: 1.3em; font-size: .75em; color: var(--secondary-text-color); text-align: center; }
`;

// L'orbe : un shader WebGL sur un carré, plus des milliers de particules, sans bibliothèque.

// Bruit et contour de l'orbe, partagés par l'orbe et les particules :
// les particules suivent exactement la même déformation que le bord.
const ORB_COMMON = `
float hash(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}
float noise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
// Contour vivant : il respire, frémit, et ondule avec la voix et le micro.
float orbRadius(vec2 dir, float t, float energy, float voice, float mic) {
  float wob = (noise(dir * 1.4 + vec2(t * 0.35, -t * 0.27)) - 0.5) * (0.03 + 0.05 * energy)
            + (noise(dir * 2.6 + vec2(-t * 2.2, t * 1.7)) - 0.5) * 0.16 * voice
            + (noise(dir * 3.0 + vec2(t * 1.4, t * 1.1)) - 0.5) * 0.08 * mic;
  return 0.6 * (1.0 + 0.015 * sin(t * 1.3) + 0.07 * voice + 0.04 * mic + wob);
}
`;

const ORB_VERTEX = `
attribute vec2 aPos;
void main() { gl_Position = vec4(aPos, 0.0, 1.0); }
`;

const ORB_FRAGMENT = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
uniform vec2 uRes;
uniform float uTime;
uniform vec3 uA;       // couleur principale de l'état
uniform vec3 uB;       // couleur d'accent
uniform float uEnergy; // vivacité générale (0..1)
uniform float uVoice;  // niveau de la voix qui sort (0..1)
uniform float uMic;    // niveau du micro (0..1)
uniform float uThink;  // 1 pendant la réflexion
uniform float uListen; // 1 pendant l'écoute
uniform vec2 uLook;    // le reflet suit le doigt / la souris
${ORB_COMMON}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++) { s += a * noise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; }
  return s;
}

void main() {
  float px = 2.0 / min(uRes.x, uRes.y);
  vec2 p = (gl_FragCoord.xy - 0.5 * uRes) * px;
  float t = uTime;
  float len = length(p);
  vec2 dir = p / max(len, 1e-4);

  float R = orbRadius(dir, t, uEnergy, uVoice, uMic);
  float edge = (len - R) / R;
  float inside = 1.0 - smoothstep(-px / R, px / R, edge);

  // Intérieur : un plasma qui tourbillonne derrière un verre sombre.
  vec2 q = p / R;
  float z = sqrt(max(0.0, 1.0 - dot(q, q)));
  vec3 n = vec3(q, z);
  float spin = t * (0.12 + 0.9 * uThink);
  float cs = cos(spin), sn = sin(spin);
  vec2 uv = mat2(cs, -sn, sn, cs) * q * (1.15 + 0.6 * (1.0 - z));
  float f1 = fbm(uv * 1.7 + vec2(t * 0.11, -t * 0.08) + uVoice * 0.6 * vec2(sin(t * 3.1), cos(t * 2.7)));
  float f2 = fbm(uv * 2.5 - vec2(f1 * 2.0) + vec2(0.0, t * (0.18 + 0.5 * uThink)));
  vec3 plasma = mix(uA, uB, smoothstep(0.3, 0.75, f2));
  float core = 1.0 - smoothstep(0.0, 0.85, length(q));
  float lum = 0.18 + pow(f2, 1.6) * (0.75 + 0.9 * uEnergy) + core * (0.12 + 0.55 * uVoice);
  vec3 col = plasma * lum * (0.55 + 0.45 * z);

  // Bord irisé (arc-en-ciel teinté par l'état) et reflet de verre.
  float fres = pow(1.0 - z, 2.4);
  float ang = atan(p.y, p.x);
  vec3 rainbow = 0.5 + 0.45 * cos(ang + fres * 3.0 + t * 0.4 + vec3(0.0, 2.094, 4.188));
  rainbow = mix(rainbow, uA, 0.5);
  col += rainbow * fres * (1.0 + 0.9 * uVoice);
  vec3 L = normalize(vec3(-0.45 + uLook.x * 0.35, 0.55 - uLook.y * 0.35, 0.75));
  float spec = pow(max(dot(reflect(-L, n), vec3(0.0, 0.0, 1.0)), 0.0), 38.0);
  col += vec3(spec * 0.6);
  col += vec3(0.08) * pow(max(dot(reflect(-L, n), vec3(0.0, 0.0, 1.0)), 0.0), 4.0);

  // Extérieur : halo, et ondes qui s'éloignent pendant l'écoute.
  float out_ = max(edge, 0.0);
  float halo = exp(-out_ * 5.5) * (0.28 + 0.4 * uEnergy + 0.6 * uVoice + 0.4 * uMic);
  float ring = pow(0.5 + 0.5 * cos((out_ * 3.2 - t * 1.1) * 6.2831), 14.0);
  float rip = ring * exp(-out_ * 3.5) * uListen * (0.35 + 0.8 * uMic) * step(0.0, edge);
  vec3 glow = mix(uA, uB, 0.35);
  vec3 outside = glow * (halo + rip);
  // Tout s'éteint avant le bord du dessin : pas de carré visible sur fond sombre.
  float border = 1.0 - smoothstep(0.72, 0.98, max(abs(p.x), abs(p.y)));
  outside *= border;
  float aOut = clamp((halo * 0.7 + rip * 0.8) * border, 0.0, 1.0);

  gl_FragColor = vec4(mix(outside, col, inside), mix(aOut, 1.0, inside));
}
`;

// Particules en suspension : chacune flotte à sa distance du bord déformé.
// aP = (angle de départ, distance au bord, vitesse d'orbite, graine)
const PARTICLE_COUNT = 4000;
const PARTICLE_VERTEX = `
attribute vec4 aP;
uniform float uTime;
uniform float uEnergy;
uniform float uVoice;
uniform float uMic;
uniform float uThink;
uniform float uListen;
uniform float uSize;
uniform vec3 uA;
uniform vec3 uB;
varying vec4 vCol;
${ORB_COMMON}
void main() {
  float t = uTime;
  float seed = aP.w;
  float ang = aP.x + t * aP.z * (1.0 + 2.5 * uThink);
  vec2 dir = vec2(cos(ang), sin(ang));
  float R = orbRadius(dir, t, uEnergy, uVoice, uMic);
  // Chaque grain flotte un peu ; la voix les souffle vers l'extérieur avec les mêmes ondes que le bord.
  float drift = 0.03 * sin(t * (0.5 + seed * 0.7) + seed * 40.0);
  float push = noise(dir * 2.6 + vec2(-t * 2.2, t * 1.7)) * 0.7 * uVoice + uMic * 0.35 * seed;
  float d = aP.y * (1.0 + push) + drift + 0.03 * uListen * sin(t * 3.0 - aP.y * 25.0);
  vec2 p = dir * R * (1.0 + max(d, 0.012));
  p += 0.03 * vec2(noise(vec2(seed * 50.0, t * 0.3)) - 0.5, noise(vec2(t * 0.3, seed * 70.0)) - 0.5);
  gl_Position = vec4(p, 0.0, 1.0);
  float twinkle = 0.55 + 0.45 * sin(t * (1.5 + seed * 3.0) + seed * 90.0);
  float fade = exp(-aP.y * 2.6);
  gl_PointSize = uSize * (0.6 + 1.6 * fract(seed * 7.31)) * (1.0 + 0.4 * uVoice);
  vec3 col = mix(uA, uB, fract(seed * 13.7)) * 0.8 + 0.3;
  float a = fade * twinkle * (0.4 + 0.4 * uEnergy + 0.5 * uVoice + 0.3 * uMic);
  a *= 1.0 - smoothstep(0.78, 0.98, max(abs(p.x), abs(p.y)));
  vCol = vec4(col * a, a);
}
`;

const PARTICLE_FRAGMENT = `
precision mediump float;
varying vec4 vCol;
void main() {
  float m = smoothstep(0.5, 0.05, length(gl_PointCoord - 0.5));
  gl_FragColor = vCol * m;
}
`;

// Couleurs par état (teinte principale, décalage de l'accent, vivacité).
const ORB_STATES = {
  idle: { accent: 27, energy: 0.38 },
  listening: { accent: 14, energy: 0.95 },
  thinking: { accent: 33, energy: 0.82 },
  speaking: { accent: -20, energy: 1 },
  error: { accent: 30, energy: 0.3 },
};

const ICON_MIC = `<svg viewBox="0 0 24 24"><path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2Z"/></svg>`;
const ICON_STOP = `<svg viewBox="0 0 24 24"><path d="M7 7h10v10H7z"/></svg>`;
const ICON_SEND = `<svg viewBox="0 0 24 24"><path d="M3 20.5 21 12 3 3.5v6.6L15 12 3 13.9z"/></svg>`;

// ---------- Vignettes météo et appareils ----------
const WX_LABELS = {
  "clear-night": "Nuit dégagée", cloudy: "Nuageux", exceptional: "Exceptionnel", fog: "Brouillard", hail: "Grêle",
  lightning: "Orages", "lightning-rainy": "Orages et pluie", partlycloudy: "Éclaircies", pouring: "Averses",
  rainy: "Pluie", snowy: "Neige", "snowy-rainy": "Neige et pluie", sunny: "Ensoleillé", windy: "Venteux",
  "windy-variant": "Venteux et nuageux",
};
// Demandes de météo reconnues dans la phrase, si l'agent n'a pas appelé l'outil météo.
const WX_WORDS = /m[ée]t[ée]o|quel temps|temps qu.il fait|pr[ée]visions?|va.t.il (pleuvoir|neiger)|pleuvoir|il pleut|neiger|parapluie/i;

const _SUN = `<g class="sun"><g class="rays"><path d="M32 7v6M32 51v6M7 32h6M51 32h6M14.3 14.3l4.2 4.2M45.5 45.5l4.2 4.2M14.3 49.7l4.2-4.2M45.5 18.5l4.2-4.2"/></g><circle cx="32" cy="32" r="11"/></g>`;
const _MOON = `<path class="moon" d="M38 11a21 21 0 1 0 15 31 17 17 0 0 1-15-31z"/>`;
const _CLOUD = (dark) => `<path class="cl${dark ? " dark" : ""}" d="M19 50h27a11 11 0 0 0 1-22 15 15 0 0 0-28-3 12.5 12.5 0 0 0 0 25z"/>`;
function weatherIcon(cond) {
  const svg = (b) => `<svg class="wi" viewBox="0 0 64 64">${b}</svg>`;
  const behind = (x) => `<g transform="translate(-9 -11) scale(.85)">${x}</g>`;
  const drops = `<g class="drops"><path d="M24 54l-2 6"/><path d="M33 54l-2 6"/><path d="M42 54l-2 6"/></g>`;
  const flakes = `<g class="flakes"><circle cx="24" cy="56" r="2.2"/><circle cx="33" cy="57" r="2.2"/><circle cx="42" cy="56" r="2.2"/></g>`;
  const bolt = `<path class="bolt" d="M35 44l-8 11h6l-3 8 10-12h-6l4-7z"/>`;
  switch (cond) {
    case "sunny": return svg(_SUN);
    case "clear-night": return svg(_MOON);
    case "partlycloudy": return svg(behind(_SUN) + _CLOUD());
    case "cloudy": return svg(`<g transform="translate(-7 -8) scale(.8)">${_CLOUD(true)}</g>` + _CLOUD());
    case "rainy": return svg(_CLOUD() + drops);
    case "pouring": return svg(_CLOUD(true) + drops + `<g class="drops" transform="translate(5 -3)"><path d="M24 54l-2 6"/><path d="M33 54l-2 6"/></g>`);
    case "snowy": case "hail": return svg(_CLOUD() + flakes);
    case "snowy-rainy": return svg(_CLOUD() + `<g class="drops"><path d="M24 54l-2 6"/><path d="M42 54l-2 6"/></g><g class="flakes"><circle cx="33" cy="57" r="2.2"/></g>`);
    case "lightning": case "lightning-rainy": return svg(_CLOUD(true) + bolt + (cond === "lightning-rainy" ? drops : ""));
    case "fog": return svg(_CLOUD(true) + `<g class="fog"><path d="M14 55h36"/><path d="M20 61h28"/></g>`);
    case "windy": case "windy-variant":
      return svg((cond === "windy-variant" ? _CLOUD(true) : "") + `<g class="wind"><path d="M8 26h30a7 7 0 1 0-7-7"/><path d="M8 38h40a7 7 0 1 1-7 7"/></g>`);
    default: return svg(_CLOUD());
  }
}

// Questions sur les capteurs : l'agent les lit sans renvoyer leurs identifiants, on se fie à la phrase.
const CLIMATE_WORDS = /temp[ée]rature|humidit[ée]|degr[ée]s|fait.il (chaud|froid|combien)|il fait (chaud|froid|combien)|thermom/i;
const OUTSIDE_WORDS = /dehors|ext[ée]rieur|jardin/i;
const LIGHT_WORDS = /lumi[eè]res?|lampes?|[ée]clairages?|lustres?|\bled\b|\bspots?\b/i;
const LIGHT_STATE_WORDS = /allum|[ée]tein/i;
const OPEN_WORDS = /fen[êe]tres?|\bportes?\b|portail|baie|ouvert|ouverture/i;
const ALARM_WORDS = /alarme|alarm/i;
const HW_WORDS = /devoirs?|travail (a|à) faire|le[çc]ons?|r[ée]viser|contr[ôo]les?|interros?|[ée]valuations?/i;
const GRADE_WORDS = /\bnotes?\b|moyennes?|bulletin|r[ée]sultats? (scolaires|de)|a eu combien|il a eu/i;
const EDT_WORDS = /emploi du temps|\bcours\b|commence (a|à) quelle|finit (a|à) quelle|termine (a|à) quelle|quelle heure (il|elle) (commence|finit|termine|sort)|au coll[eè]ge|au lyc[ée]e|[àa] l.[ée]cole/i;
const SUBJECTS = [
  [/sciences? vie|svt/i, "SVT"], [/histoire/i, "Histoire-géo"], [/musique|musicale/i, "Musique"], [/arts? plast/i, "Arts plastiques"],
  [/anglais/i, "Anglais"], [/espagnol/i, "Espagnol"], [/allemand/i, "Allemand"], [/italien/i, "Italien"], [/latin/i, "Latin"],
  [/physique.chimie/i, "Physique-chimie"], [/math/i, "Maths"], [/fran[cç]ais/i, "Français"], [/techno/i, "Techno"],
  [/sport|eps\b|ed\.? ?physique/i, "Sport"], [/emc|civique/i, "EMC"], [/vie de classe/i, "Vie de classe"],
];
const subjectName = (s) => {
  for (const [re, n] of SUBJECTS) if (re.test(s || "")) return n;
  s = (s || "").toLowerCase();
  return s.charAt(0).toUpperCase() + s.slice(1);
};
const esc = (t) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const isoDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const dayLabel = (iso, long) => {
  const today = new Date();
  const tom = new Date(today.getTime() + 864e5);
  if (iso === isoDay(today)) return long ? "Aujourd'hui" : "Auj.";
  if (iso === isoDay(tom)) return "Demain";
  const d = new Date(`${iso}T12:00:00`);
  if (isNaN(d)) return iso;
  return d.toLocaleDateString("fr-FR", long ? { weekday: "long", day: "numeric", month: "long" } : { weekday: "short", day: "numeric" })
    .replace(/^./, (c) => c.toUpperCase());
};
const frNum = (v) => parseFloat(String(v ?? "").replace(",", "."));
const gradeColor = (r) => (isNaN(r) ? "var(--secondary-text-color)" : r >= 0.75 ? "#3ddc84" : r >= 0.5 ? "#ffb547" : "#ff6b7a");
const ICON_BOOK = `<svg class="si" viewBox="0 0 32 32"><path d="M16 8c-3-2-7-2-11-1v18c4-1 8-1 11 1 3-2 7-2 11-1V7c-4-1-8-1-11 1z"/><path d="M16 8v18"/><path class="pg" d="M16 9c2.5-1.5 5.5-1.6 8.5-1v15.5"/></svg>`;
const ICON_GRADE = `<svg class="si" viewBox="0 0 32 32"><path d="M3 12l13-6 13 6-13 6z"/><path d="M9 15v6c4 3 10 3 14 0v-6"/><path d="M29 12v7"/></svg>`;
const ICON_SHIELD_S = `<svg viewBox="0 0 24 24"><path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z"/></svg>`;
const ICON_DOOR_S = `<svg viewBox="0 0 24 24"><path d="M6 21V4h12v17M4 21h16"/><circle cx="14.5" cy="12.5" r=".9"/></svg>`;
const ICON_CAL_S = `<svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/></svg>`;
const ICON_TRASH_S = `<svg viewBox="0 0 24 24"><path d="M5 7h14M9 7V4h6v3M7 7l1 14h8l1-14M10.5 11v6M13.5 11v6"/></svg>`;
const ICON_CLOCK = `<svg class="si" viewBox="0 0 32 32"><circle cx="16" cy="17" r="11"/><path d="M16 17V11"/><path class="hand" d="M16 17l5 3"/><path d="M12 3h8"/></svg>`;
const norm = (t) => (t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const ICON_OPEN = (door) => door
  ? `<svg class="ri" viewBox="0 0 32 32"><rect class="fr" x="7" y="3" width="18" height="27" rx="1.5"/><rect class="leaf" x="9" y="5" width="14" height="23" rx="1"/></svg>`
  : `<svg class="ri" viewBox="0 0 32 32"><rect class="fr" x="3" y="5" width="26" height="22" rx="2"/><rect class="leaf" x="5.5" y="7.5" width="10" height="17"/><rect class="leaf" x="16.5" y="7.5" width="10" height="17" style="transform-origin:right"/></svg>`;
const ICON_BULB = (on) => `<svg class="ri bulb${on ? "" : " off"}" viewBox="0 0 32 32"><path class="gl" d="M16 3.5a8.5 8.5 0 0 0-5.2 15.2c1 .8 1.6 2 1.6 3.3V23h7.2v-1c0-1.3.6-2.5 1.6-3.3A8.5 8.5 0 0 0 16 3.5z"/><path class="base" d="M12.5 26h7M14 29h4"/></svg>`;
const ICON_THERMO = `<svg class="ri" viewBox="0 0 32 32"><path class="tube" d="M13 19V6a3 3 0 0 1 6 0v13a6 6 0 1 1-6 0z"/><rect class="merc" x="14.5" y="8" width="3" height="14" rx="1.5"/><circle class="merc" cx="16" cy="24" r="3.6"/></svg>`;
const ICON_DROP = `<svg viewBox="0 0 16 16" width="11" height="11" style="vertical-align:-1px"><path class="drop" fill="#5fb4ff" d="M8 1C6 5 3 7.5 3 10.5a5 5 0 0 0 10 0C13 7.5 10 5 8 1z"/></svg>`;
const tempColor = (t) => (t < 16 ? "#5fb4ff" : t < 19 ? "#4fd1c5" : t < 23 ? "#3ddc84" : t < 26 ? "#ffb547" : "#ff6b5a");

const DEVICE_DOMAINS = ["light", "switch", "input_boolean", "fan", "cover", "lock", "climate", "media_player", "scene", "alarm_control_panel"];
function deviceIcon(domain) {
  const svg = (b) => `<svg class="di" viewBox="0 0 64 64">${b}</svg>`;
  switch (domain) {
    case "light":
      return svg(`<circle class="glow" cx="32" cy="25" r="19"/>
        <g class="rays"><path d="M32 1v5M11 9l4 4M53 9l-4 4M3 27h5M56 27h5"/></g>
        <path class="glass" d="M32 9a15.5 15.5 0 0 0-8.9 28.2c1.7 1.3 2.7 3.3 2.7 5.4V45h12.4v-2.4c0-2.1 1-4.1 2.7-5.4A15.5 15.5 0 0 0 32 9z"/>
        <rect class="base" x="25.5" y="48" width="13" height="3.6" rx="1.6"/><rect class="base" x="27.5" y="54" width="9" height="3.6" rx="1.6"/>`);
    case "fan":
      return svg(`<circle class="glow" cx="32" cy="32" r="20"/><g class="fanb"><path class="line" d="M32 32c-2-9 0-18 7-18 6 0 6 9-7 18zM32 32c9-3 18 1 17 8-1 6-10 3-17-8zM32 32c-5 8-14 12-18 6-3-5 6-9 18-6z"/></g><circle class="base" cx="32" cy="32" r="3"/>`);
    case "cover":
      return svg(`<rect class="line" x="11" y="8" width="42" height="48" rx="3"/><g class="slats"><path class="line" d="M15 16h34M15 24h34M15 32h34M15 40h34M15 48h34"/></g>`);
    case "lock":
      return svg(`<circle class="glow" cx="32" cy="40" r="18"/><path class="line shackle" d="M22 29v-7a10 10 0 0 1 20 0v7"/><rect class="line" x="15" y="29" width="34" height="27" rx="5"/><circle class="base" cx="32" cy="42" r="3.5"/>`);
    case "climate":
      return svg(`<circle class="glow" cx="32" cy="46" r="14"/><path class="line" d="M26 37V12a6 6 0 0 1 12 0v25a11 11 0 1 1-12 0z"/><path class="line" d="M32 22v24"/>`);
    case "media_player":
      return svg(`<circle class="glow" cx="32" cy="32" r="20"/><path class="line" d="M24 46V16l24-5v30"/><circle class="line" cx="18" cy="46" r="6"/><circle class="line" cx="42" cy="41" r="6"/>`);
    case "scene":
      return svg(`<path class="spark" d="M32 6l5 15 15 5-15 5-5 15-5-15-15-5 15-5z"/><path class="spark" d="M50 40l2 6 6 2-6 2-2 6-2-6-6-2 6-2z"/>`);
    case "alarm_control_panel":
      return svg(`<circle class="glow" cx="32" cy="32" r="20"/><path class="line" d="M32 6l21 8v14c0 14-9 25-21 30C20 53 11 42 11 28V14z"/><path class="line" d="M23 32l7 7 12-13"/>`);
    default:
      return svg(`<circle class="glow" cx="32" cy="34" r="20"/><g class="pw"><path class="line" d="M21 18a19 19 0 1 0 22 0"/><path class="line" d="M32 9v22"/></g>`);
  }
}

class AvatarAssistantCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._state = "idle";
    this._conversationId = null;
    this._look = { x: 0, y: 0 };
    this._raf = null;
    this._run = null; // pipeline en cours
    this._playToken = 0;
  }

  // ---------- API Lovelace ----------
  static getStubConfig() {
    return { name: "EDITH" };
  }

  setConfig(config) {
    this._config = {
      name: "Assistant",
      pipeline_id: null, // null = pipeline préféré
      speaking_entity: null, // ex. input_boolean.jarvis_speaking
      continue_conversation: true, // ré-écoute si l'agent pose une question
      show_text_input: true,
      greeting: null,
      wake_word: false, // veille : écoute le mot d'activation du pipeline (ex. « Hey Jarvis »)
      wake_sound: true, // petit bip quand le mot d'activation est entendu
      silence_seconds: 1.4, // après le mot d'activation : silence qui termine la phrase
      keep_screen_on: false, // tablette murale : empêche l'écran de s'éteindre (si le navigateur le permet)
      show_widgets: true, // vignettes météo et appareils pendant les réponses
      weather_entity: null, // entité météo de la vignette (sinon celle utilisée par l'assistant)
      weather_seconds: 45, // durée d'affichage de la météo
      device_seconds: 15, // durée d'affichage des appareils pilotés
      sensors_seconds: 30, // durée d'affichage des températures, ouvertures et de l'alarme
      school_seconds: 45, // durée d'affichage des devoirs, notes et emploi du temps (Pronote)
      alarm_entity: null, // alarme à montrer (sinon celle d'Alarmo, ou la première trouvée)
      idle_screen: true, // plein écran : heure, météo et état de la maison quand personne ne parle
      trash_day: null, // jour de sortie des poubelles (mon, tue, … sun) pour l'écran de repos
      ignore_entities: [], // capteurs d'ouverture à ne jamais montrer (capteur douteux…)
      announce_entity: "input_text.jarvis_annonce", // texte à annoncer (« horodatage|message »)
      alarm_alert: true, // alarme déclenchée : orbe rouge, message et animation de danger
      alarm_siren: true, // … et une sirène jouée par l'appareil (touchez le message pour la couper)
      text_seconds: 60, // le texte écrit (question, réponse) s'efface au bout de … secondes (0 = jamais)
      text_with_cards: false, // false : quand une carte s'affiche, la réponse écrite est masquée (JARVIS la dit à voix haute)
      calendars: null, // agendas pour les rendez-vous du jour (sinon tous, sauf Pronote, numéros de semaine, recyclable)
      ...config,
    };
    if (!this.shadowRoot.querySelector(".wrap")) this._build();
    this.shadowRoot.querySelector(".title .tt").textContent = this._config.name;
    if (this._config.color) this._wrap.style.setProperty("--avatar-color", this._config.color);
    if (this._config.size) this._wrap.style.setProperty("--avatar-size", this._config.size);
    this.toggleAttribute("fullscreen", !!this._config.fullscreen);
    this._orbDirty = true;
    this._form.style.display = this._config.show_text_input ? "" : "none";
    if (this._config.greeting && !this._spoken) this._setBubble(this._config.greeting);
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    this._watchConnection();
    if (this._widgets) this._refreshWidgets();
    if (this._amb) this._renderAmbient();
    this._checkAnnounce();
    this._checkAlarm();
    if (first && this._config?.wake_word) setTimeout(() => this._resumeWake(), 0);
    if (first) this._keepAwake();
  }

  // Tablette murale : après une coupure Wi-Fi ou un redémarrage de Home Assistant, la veille
  // en cours est morte avec l'ancienne connexion. On la relance dès que la connexion revient.
  _watchConnection() {
    const conn = this._hass?.connection;
    if (!conn || conn === this._conn || !this.isConnected || typeof conn.addEventListener !== "function") return;
    this._unwatchConnection();
    this._conn = conn;
    this._onConnLost = () => {
      if (!this._run) return;
      this._stopAll();
      this._stopPlayback();
      this._setState("idle", "Connexion perdue, je reviens…");
    };
    this._onConnReady = () => {
      if (this._run || this._starting != null) this._stopAll();
      if (this._state !== "idle") this._setState("idle");
      this._scheduleWake(1000);
    };
    conn.addEventListener("disconnected", this._onConnLost);
    conn.addEventListener("ready", this._onConnReady);
  }

  _unwatchConnection() {
    if (!this._conn) return;
    this._conn.removeEventListener?.("disconnected", this._onConnLost);
    this._conn.removeEventListener?.("ready", this._onConnReady);
    this._conn = null;
  }

  // Garder l'écran allumé (API Wake Lock). Le verrou saute quand la page est cachée :
  // il est redemandé au retour. Sans prise en charge, on ne fait rien.
  async _keepAwake() {
    if (!this._config?.keep_screen_on || !navigator.wakeLock || document.hidden || this._wakeLock) return;
    try {
      this._wakeLock = await navigator.wakeLock.request("screen");
      this._wakeLock.addEventListener("release", () => (this._wakeLock = null));
    } catch (e) {}
  }

  getCardSize() {
    return 6;
  }

  connectedCallback() {
    if (!this._raf) this._raf = requestAnimationFrame((t) => this._tick(t));
    clearInterval(this._clock);
    this._clock = setInterval(() => this._renderAmbient(), 15000);
    if (!this._onVisibility) {
      this._onVisibility = () => {
        if (document.hidden) return this._pauseWake();
        this._keepAwake();
        this._resumeWake();
      };
      document.addEventListener("visibilitychange", this._onVisibility);
    }
    this._watchConnection();
    this._keepAwake();
    if (this._config?.wake_word) setTimeout(() => this._resumeWake(), 0);
  }

  disconnectedCallback() {
    this._siren(false);
    this._alarmOn = false;
    cancelAnimationFrame(this._raf);
    clearInterval(this._clock);
    this._raf = null;
    if (this._onVisibility) document.removeEventListener("visibilitychange", this._onVisibility);
    this._onVisibility = null;
    this._unwatchConnection();
    if (this._widgets) [...this._widgets.children].forEach((el) => this._dropWidget(el, true));
    this._wakeLock?.release().catch(() => {});
    this._wakeLock = null;
    clearTimeout(this._wakeTimer);
    this._stopAll();
  }

  // ---------- Construction du DOM ----------
  _build() {
    this.shadowRoot.innerHTML = `
      <style>${STYLE}</style>
      <ha-card>
        <div class="wrap" data-state="idle">
          <div class="title"><span class="tl"></span><span class="tt"></span><span class="tl r"></span></div>
          <div class="alert" role="alert"><b>⚠ ALARME DÉCLENCHÉE</b><small>Touchez pour couper la sirène</small></div>
          <div class="amb" aria-hidden="true"></div>
          <div class="stage" title="Touchez pour parler"><canvas role="img" aria-label="Orbe de l'assistant"></canvas></div>
          <div class="you"></div>
          <div class="bubble" aria-live="polite"></div>
          <div class="chips"></div>
          <div class="widgets"></div>
          <form class="controls">
            <input type="text" placeholder="Écrire un message…" enterkeyhint="send" autocomplete="off"/>
            <button type="submit" class="send" aria-label="Envoyer">${ICON_SEND}</button>
            <button type="button" class="mic" aria-label="Parler" aria-pressed="false">${ICON_MIC}</button>
          </form>
          <div class="hint"></div>
        </div>
      </ha-card>`;
    const $ = (s) => this.shadowRoot.querySelector(s);
    this._wrap = $(".wrap");
    this._bubble = $(".bubble");
    this._you = $(".you");
    this._chips = $(".chips");
    this._widgets = $(".widgets");
    this._amb = $(".amb");
    this._alert = $(".alert");
    this._alert.addEventListener("click", () => {
      this._sirenMuted = true;
      this._siren(false);
      this._alert.querySelector("small").textContent = "Sirène coupée sur cet appareil";
    });
    this._hint = $(".hint");
    this._form = $("form");
    this._input = $("input");
    this._micBtn = $("button.mic");

    $(".stage").addEventListener("click", () =>
      this._blockedUrl && this._state === "idle" ? this._replay() : this._toggleListen()
    );
    this._micBtn.addEventListener("click", () => this._toggleListen());
    this._form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const text = this._input.value.trim();
      if (!text) return;
      this._input.value = "";
      this._ask(text);
    });
    // Le reflet de l'orbe suit le pointeur
    this.shadowRoot.addEventListener("pointermove", (ev) => {
      const r = $(".stage").getBoundingClientRect();
      this._look.x = Math.max(-1, Math.min(1, (ev.clientX - (r.left + r.width / 2)) / (r.width / 1.5)));
      this._look.y = Math.max(-1, Math.min(1, (ev.clientY - (r.top + r.height / 2)) / (r.height / 1.5)));
    });
    this.shadowRoot.addEventListener("pointerleave", () => (this._look = { x: 0, y: 0 }));
    this._initOrb();
    this._setState("idle");
  }

  // ---------- États ----------
  _setState(state, label) {
    this._state = state;
    // La sirène se fait discrète pendant que JARVIS parle
    if (this._sirenNodes) this._sirenNodes.g.gain.setTargetAtTime(state === "speaking" ? 0.04 : 0.2, this._audioCtx.currentTime, 0.15);
    this._wrap.dataset.state = state;
    this._orbDirty = true;
    this._micBtn.innerHTML = state === "listening" ? ICON_STOP : ICON_MIC;
    this._micBtn.setAttribute("aria-pressed", state === "listening" ? "true" : "false");
    this._hint.textContent = label ?? STATE_LABELS[state] ?? "";
    if (this._config?.speaking_entity && this._hass) {
      const speaking = state === "speaking";
      if (speaking !== this._speakingFlag) {
        this._speakingFlag = speaking;
        const [domain] = this._config.speaking_entity.split(".");
        this._hass
          .callService(domain === "input_boolean" ? "input_boolean" : "homeassistant", speaking ? "turn_on" : "turn_off", {
            entity_id: this._config.speaking_entity,
          })
          .catch(() => {});
      }
    }
  }

  _setBubble(text) {
    if (!text) this._cardsOnly(false); // nouvelle question : on réaffiche le texte
    else this._armTextClear();
    // Pas de mise en forme Markdown dans la bulle (l'agent en met parfois : **18/20**, listes…)
    this._bubble.textContent = (text || "")
      .replace(/\*\*|__|`/g, "")
      .replace(/^#+\s*/gm, "")
      .replace(/^\s*[-*]\s+/gm, "• ");
  }

  // Efface le texte écrit après un moment sans conversation
  _armTextClear(delay) {
    clearTimeout(this._textTimer);
    const sec = this._config?.text_seconds;
    if (!sec) return;
    this._textTimer = setTimeout(() => {
      if (this._state !== "idle" || this._announcing) return this._armTextClear(5);
      this._setBubble("");
      this._you.textContent = "";
      this._setChips(null);
    }, (delay || sec) * 1000);
  }

  // Une carte répond à la question : on cache la réponse écrite (elle est dite à voix haute)
  _cardsOnly(on) {
    if (this._config.text_with_cards) on = false;
    this._wrap?.toggleAttribute("data-cards", !!on);
  }

  // Affiche ce que HA a fait. Renvoie les noms des appareils hors ligne :
  // HA annonce "réussi" même quand l'appareil ne répond plus.
  _setChips(data) {
    this._chips.innerHTML = "";
    const offline = [];
    if (!data) return offline;
    const add = (items, ko) =>
      (items || []).forEach((t) => {
        const name = (t.name || t.id || "").trim();
        const dead = !ko && t.id && this._hass?.states?.[t.id]?.state === "unavailable";
        const c = document.createElement("span");
        c.className = "chip" + (ko || dead ? " ko" : "");
        c.textContent = dead ? `⚠ ${name} : hors ligne` : (ko ? "✕ " : "✓ ") + name;
        if (dead) offline.push(name);
        if (!ko && this._devShown?.includes(t.id)) return; // déjà en vignette
        this._chips.appendChild(c);
      });
    add(data.success, false);
    add(data.failed, true);
    return offline;
  }

  // ---------- Vignettes ----------
  // Pendant la réponse, l'agent appelle des outils (allumer, météo…) : on lit leurs résultats
  // pour savoir quels appareils ont été pilotés et si la météo a été demandée.
  _toolEvent(run, delta) {
    if (!delta) return;
    for (const call of delta.tool_calls || []) {
      const tn = call.tool_name || "";
      if (/devoirs|homework/i.test(tn)) run.hw = true;
      if (/notes|grades|moyenne/i.test(tn)) run.grades = true;
      if (/emploi_du_temps|timetable/i.test(tn)) run.edt = call.tool_args?.jour || run.edt || true;
      if (/briefing/i.test(tn)) run.weather = true;
      // L'élève d'après le script appelé (script__notes_kaicy…) : plus sûr que le prénom entendu
      const kid = tn.match(/^script__(?:devoirs|notes|emploi_du_temps)_(.+)$/);
      if (kid) run.kid = kid[1];
      const dom = call.tool_args?.domain;
      if (/weather/i.test(call.tool_name || "") || dom === "weather" || (Array.isArray(dom) && dom.includes("weather")))
        run.weather = true;
    }
    if (this._config.show_widgets && (run.hw || run.grades || run.edt || run.weather)) this._cardsOnly(true);
    if (delta.role !== "tool_result") return;
    const res = delta.tool_result || delta.result?.data || {};
    const ids = (res.data?.success || []).map((t) => t.id).filter(Boolean);
    const wx = ids.find((id) => id.startsWith("weather."));
    if (wx || /weather/i.test(delta.tool_name || "")) {
      run.weather = true;
      if (wx) run.weatherEntity = wx;
    }
    if (/^intent__Hass(Turn|Light|Set|Toggle|Fan|Vacuum|Media|Climate|Cover)|^script__/.test(delta.tool_name || "") || !wx)
      this._showDevices(run, ids);
  }

  _showDevices(run, ids) {
    if (!this._config.show_widgets) return;
    ids = [...new Set(ids)].filter((id) => id && DEVICE_DOMAINS.includes(id.split(".")[0]) && this._hass?.states?.[id]);
    if (!ids.length) return;
    run.devShown = true;
    ids = [...new Set([...(run.devIds || []), ...ids])].slice(0, 4);
    run.devIds = ids;
    this._devShown = ids;
    this._widgets.querySelectorAll(".dev").forEach((el) => {
      if (!ids.includes(el.dataset.id)) this._dropWidget(el);
    });
    for (const id of ids) {
      let el = this._widgets.querySelector(`.dev[data-id="${CSS.escape(id)}"]`);
      if (!el) {
        el = document.createElement("div");
        el.className = "wg dev";
        el.dataset.id = id;
        el.innerHTML = `${deviceIcon(id.split(".")[0])}<div><div class="dn"></div><div class="ds"></div></div>
          <button class="x" aria-label="Fermer">×</button><div class="bar"></div>`;
        el.querySelector(".x").addEventListener("click", () => this._dropWidget(el));
        this._widgets.prepend(el);
      }
      this._armWidget(el, id.startsWith("alarm_control_panel.") ? this._config.sensors_seconds : this._config.device_seconds);
      el._st = null;
      this._refreshDevice(el);
    }
  }

  _refreshDevice(el) {
    const id = el.dataset.id;
    const st = this._hass?.states?.[id];
    if (!st || st === el._st) return;
    el._st = st;
    const [domain] = id.split(".");
    const a = st.attributes || {};
    const s = st.state;
    const dead = s === "unavailable" || s === "unknown";
    const on = !dead && (
      domain === "cover" ? s === "open" || s === "opening" :
      domain === "lock" ? s === "locked" || s === "locking" :
      domain === "climate" ? s !== "off" :
      domain === "media_player" ? !["off", "standby"].includes(s) :
      domain === "alarm_control_panel" ? s.startsWith("armed") || s === "arming" || s === "triggered" :
      domain === "scene" ? true : s === "on");
    const pct = (v) => `${Math.round(v)} %`;
    let label;
    if (dead) label = "Hors ligne : rien n'a changé";
    else if (domain === "light") label = on ? (a.brightness != null ? `Allumé · ${pct(a.brightness / 2.55)}` : "Allumé") : "Éteint";
    else if (domain === "fan") label = on ? (a.percentage ? `En marche · ${pct(a.percentage)}` : "En marche") : "Arrêté";
    else if (domain === "cover")
      label = ({ open: "Ouvert", closed: "Fermé", opening: "Ouverture…", closing: "Fermeture…" }[s] || s) +
        (a.current_position != null && s !== "closed" ? ` · ${pct(a.current_position)}` : "");
    else if (domain === "lock") label = { locked: "Verrouillé", unlocked: "Déverrouillé", locking: "Verrouillage…", unlocking: "Déverrouillage…", open: "Ouvert" }[s] || s;
    else if (domain === "climate") label = on ? `En marche${a.temperature != null ? ` · consigne ${a.temperature}°` : ""}` : "Arrêté";
    else if (domain === "media_player") label = { playing: "Lecture", paused: "En pause", off: "Éteint", standby: "En veille" }[s] || "Allumé";
    else if (domain === "scene") label = "Scène activée";
    else if (domain === "alarm_control_panel")
      label = s === "triggered" ? "ALARME DÉCLENCHÉE" : s === "arming" ? "Armement en cours…" : s === "pending" ? "Délai d'entrée…" :
        s === "disarmed" ? "Désarmée" : ({ armed_away: "Armée · absence", armed_home: "Armée · présence", armed_night: "Armée · nuit",
          armed_vacation: "Armée · vacances" }[s] || (on ? "Armée" : s));
    else label = on ? "Allumé" : "Éteint";
    // Couleur réelle de la lampe quand elle est connue
    let lc = domain === "light" ? "#ffd27a" : domain === "lock" ? "#3ddc84" : "var(--c)";
    if (domain === "alarm_control_panel")
      lc = s === "triggered" ? "#ff4d6a" : s === "arming" || s === "pending" ? "#ffb547" : "#3ddc84";
    el.classList.toggle("pulse", domain === "alarm_control_panel" && (s === "arming" || s === "pending"));
    el.classList.toggle("alert", domain === "alarm_control_panel" && s === "triggered");
    if (domain === "light" && Array.isArray(a.rgb_color)) {
      const [r, g, b] = a.rgb_color;
      lc = `rgb(${Math.max(r, 60)}, ${Math.max(g, 60)}, ${Math.max(b, 60)})`;
    }
    el.style.setProperty("--lc", lc);
    el.style.setProperty("--lb", a.brightness != null ? (0.3 + (0.7 * a.brightness) / 255).toFixed(2) : "1");
    el.classList.toggle("dead", dead);
    el.classList.toggle("on", on);
    const nm = (a.friendly_name || id).trim();
    el.querySelector(".dn").textContent = nm.charAt(0).toUpperCase() + nm.slice(1);
    el.querySelector(".ds").textContent = label;
  }

  async _showWeather(entity) {
    if (!this._config.show_widgets || !this._hass) return;
    const states = this._hass.states;
    const ids = Object.keys(states).filter((id) => id.startsWith("weather."));
    entity = this._config.weather_entity || (states[entity] ? entity : null) ||
      ids.find((id) => id !== "weather.home") || ids[0];
    if (!entity || !states[entity]) return;
    let el = this._widgets.querySelector(".wx");
    if (el && el.dataset.id !== entity) { this._dropWidget(el, true); el = null; }
    if (!el) {
      el = document.createElement("div");
      el.className = "wg wx";
      el.dataset.id = entity;
      el.innerHTML = `<button class="x" aria-label="Fermer">×</button>
        <div class="wx-top"><span class="wx-ic"></span><div><div class="wx-t"></div><div class="wx-c"></div></div></div>
        <div class="wx-meta"></div><div class="wx-fc"></div><div class="wx-loc"></div><div class="bar"></div>`;
      el.querySelector(".x").addEventListener("click", () => this._dropWidget(el));
      this._widgets.append(el);
      this._subscribeForecast(el, entity);
    }
    this._armWidget(el, this._config.weather_seconds);
    el._st = null;
    this._refreshWeather(el);
  }

  async _subscribeForecast(el, entity) {
    const feats = this._hass.states[entity]?.attributes?.supported_features || 0;
    const type = feats & 2 ? "hourly" : feats & 1 ? "daily" : feats & 4 ? "twice_daily" : null;
    if (!type) return;
    try {
      const unsub = await this._hass.connection.subscribeMessage(
        (ev) => { el._fc = { type, list: ev.forecast || [] }; el._st = null; this._refreshWeather(el); },
        { type: "weather/subscribe_forecast", entity_id: entity, forecast_type: type },
        { resubscribe: true }
      );
      if (!el.isConnected) unsub(); else el._unsub = unsub;
    } catch (e) {}
  }

  _refreshWeather(el) {
    const st = this._hass?.states?.[el.dataset.id];
    if (!st || st === el._st) return;
    el._st = st;
    const a = st.attributes || {};
    const n = (v, d = 1) => Number(v).toLocaleString("fr-FR", { maximumFractionDigits: d });
    if (el._cond !== st.state) {
      el._cond = st.state;
      el.querySelector(".wx-ic").innerHTML = weatherIcon(st.state);
    }
    el.querySelector(".wx-t").textContent = a.temperature != null ? `${n(a.temperature)}°` : "–";
    el.querySelector(".wx-c").textContent = WX_LABELS[st.state] || st.state;
    const meta = [];
    if (a.apparent_temperature != null) meta.push(["Ressenti", `${n(a.apparent_temperature, 0)}°`]);
    if (a.humidity != null) meta.push(["Humidité", `${n(a.humidity, 0)} %`]);
    if (a.wind_speed != null) meta.push(["Vent", `${n(a.wind_speed, 0)} ${a.wind_speed_unit || "km/h"}`]);
    if (a.precipitation != null) meta.push(["Pluie", `${n(a.precipitation)} ${a.precipitation_unit || "mm"}`]);
    el.querySelector(".wx-meta").innerHTML = meta.map(([k, v]) => `<span>${k} <b>${v}</b></span>`).join("");
    const fc = el._fc;
    const box = el.querySelector(".wx-fc");
    if (fc?.list?.length) {
      const now = Date.now();
      const items = fc.list.filter((f) => new Date(f.datetime).getTime() > now - 30 * 60000).slice(0, 5);
      const days = ["dim.", "lun.", "mar.", "mer.", "jeu.", "ven.", "sam."];
      box.innerHTML = items.map((f) => {
        const d = new Date(f.datetime);
        const lbl = fc.type === "hourly" ? `${d.getHours()} h` : days[d.getDay()];
        return `<div><span>${lbl}</span>${weatherIcon(f.condition)}<b>${f.temperature != null ? n(f.temperature, 0) + "°" : "–"}</b></div>`;
      }).join("");
    } else box.innerHTML = "";
    const name = (a.friendly_name || "").trim();
    el.querySelector(".wx-loc").textContent = `${name ? name + " · " : ""}en direct`;
  }

  // Météo, températures, ouvertures et alarme selon la question posée
  _showSensors(run) {
    const text = run.text || "";
    this._showSchool(run, text);
    if (run.weather || WX_WORDS.test(text) || (CLIMATE_WORDS.test(text) && OUTSIDE_WORDS.test(text)))
      this._showWeather(run.weatherEntity);
    else if (CLIMATE_WORDS.test(text)) this._showClimate(text);
    if (OPEN_WORDS.test(text)) this._showOpenings(text);
    // « Quelles lumières sont allumées ? » : la liste en carte (pas pour un ordre, déjà montré)
    if (LIGHT_WORDS.test(text) && LIGHT_STATE_WORDS.test(text) && !run.devShown) this._showLights(text);
    if (ALARM_WORDS.test(text) && !(run.devIds || []).some((id) => id.startsWith("alarm_control_panel."))) {
      const id = this._alarmEntity();
      if (id) this._showDevices(run, [id]);
    }
  }

  _alarmEntity() {
    const h = this._hass;
    if (this._config.alarm_entity && h.states[this._config.alarm_entity]) return this._config.alarm_entity;
    const ids = Object.keys(h.states).filter((id) => id.startsWith("alarm_control_panel."));
    return ids.find((id) => h.entities?.[id]?.platform === "alarmo") || ids[0];
  }

  // ---------- Alarme déclenchée ----------
  _checkAlarm() {
    if (!this._wrap || !this._hass || this._config.alarm_alert === false) return;
    const id = this._alarmEntity();
    const on = !!id && this._hass.states[id]?.state === "triggered";
    if (on === !!this._alarmOn) return;
    this._alarmOn = on;
    this._wrap.toggleAttribute("data-alarm", on);
    this._orbDirty = true;
    if (on) this._alert.querySelector("small").textContent = this._config.alarm_siren ? "Touchez pour couper la sirène" : "";
    else this._sirenMuted = false;
    this._siren(on);
  }

  // Sirène « deux tons montants » synthétisée (rien à télécharger)
  _siren(on) {
    const n = this._sirenNodes;
    if (on && !n && !this._sirenMuted && this._config.alarm_siren) {
      try {
        const ctx = this._ensureAudioCtx();
        const t = ctx.currentTime;
        const o = ctx.createOscillator();
        const lfo = ctx.createOscillator();
        const depth = ctx.createGain();
        const f = ctx.createBiquadFilter();
        const g = ctx.createGain();
        o.type = "sawtooth";
        o.frequency.value = 900;
        lfo.type = "triangle";
        lfo.frequency.value = 0.5; // monte et descend toutes les 2 s
        depth.gain.value = 420;
        f.type = "lowpass";
        f.frequency.value = 2600;
        g.gain.setValueAtTime(0, t);
        g.gain.linearRampToValueAtTime(this._state === "speaking" ? 0.04 : 0.2, t + 0.4);
        lfo.connect(depth).connect(o.frequency);
        o.connect(f).connect(g).connect(ctx.destination);
        o.start();
        lfo.start();
        this._sirenNodes = { o, lfo, g };
      } catch (e) { /* audio indisponible : l'alerte visuelle reste */ }
    } else if (!on && n) {
      this._sirenNodes = null;
      const t = this._audioCtx.currentTime;
      n.g.gain.cancelScheduledValues(t);
      n.g.gain.setTargetAtTime(0, t, 0.08);
      n.o.stop(t + 0.5);
      n.lfo.stop(t + 0.5);
    }
  }

  _areaOf(id) {
    const h = this._hass;
    const e = h.entities?.[id];
    const aid = e?.area_id || h.devices?.[e?.device_id]?.area_id;
    return aid ? { id: aid, name: h.areas?.[aid]?.name || aid } : null;
  }

  _visible(id) {
    const e = this._hass.entities?.[id];
    return !e || (!e.hidden && !e.hidden_by && !e.entity_category);
  }

  // Pièces citées dans la phrase (« dans la cuisine », « chambre parents »)
  _areasIn(text) {
    const t = ` ${norm(text)} `;
    return Object.values(this._hass.areas || {})
      .filter((a) => a.name && t.includes(` ${norm(a.name)} `))
      .map((a) => a.area_id);
  }

  _showClimate(text) {
    const h = this._hass;
    const want = this._areasIn(text);
    const rows = new Map(); // une ligne par pièce : température + humidité
    let avgId = null; // capteur « température moyenne » de la maison, s'il existe
    for (const [id, st] of Object.entries(h.states)) {
      const dc = st.attributes?.device_class;
      if (!id.startsWith("sensor.") || (dc !== "temperature" && dc !== "humidity") || !this._visible(id)) continue;
      const area = this._areaOf(id);
      if (!area && dc === "humidity") continue; // humidité sans pièce : souvent la météo
      if (want.length && (!area || !want.includes(area.id))) continue;
      if (!area && /moyenne|moy\b|average/i.test(st.attributes.friendly_name || id)) { avgId = avgId || id; continue; }
      const key = area?.id || id;
      const nm = area?.name || (st.attributes.friendly_name || id).trim();
      const r = rows.get(key) || { name: nm.charAt(0).toUpperCase() + nm.slice(1) };
      if (dc === "temperature" && !r.t) r.t = id;
      if (dc === "humidity" && !r.h) r.h = id;
      rows.set(key, r);
    }
    const list = [...rows.values()].filter((r) => r.t).sort((a, b) => (a.h ? 0 : 1) - (b.h ? 0 : 1) || a.name.localeCompare(b.name));
    if (!list.length) return;
    this._panel("climate", list, (el) => {
      const vals = [];
      el.querySelector(".pn-l").innerHTML = list.map((r) => {
        const t = parseFloat(this._hass.states[r.t]?.state);
        const hu = r.h ? parseFloat(this._hass.states[r.h]?.state) : NaN;
        if (!isNaN(t)) vals.push(t);
        const fill = isNaN(t) ? 0 : Math.max(0.1, Math.min(1, (t - 10) / 20));
        return `<div class="row" style="--tc2:${isNaN(t) ? "#888" : tempColor(t)}">
          ${ICON_THERMO.replace('class="merc" x', `class="merc" style="transform:scaleY(${fill.toFixed(2)})" x`)}
          <span class="rn">${r.name}</span>
          <span class="rv">${isNaN(hu) ? "" : `${ICON_DROP} ${Math.round(hu)} %&nbsp;&nbsp;`}<b class="temp">${isNaN(t) ? "–" : t.toLocaleString("fr-FR", { maximumFractionDigits: 1 }) + "°"}</b></span></div>`;
      }).join("");
      const avgS = avgId && !want.length ? parseFloat(this._hass.states[avgId]?.state) : NaN;
      const avg = !isNaN(avgS) ? avgS : vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
      const one = list.length === 1;
      el.querySelector(".pn-l").style.display = one ? "none" : "";
      el.querySelector(".pn-h").innerHTML = `${ICON_THERMO}<div style="flex:1"><b>${one ? list[0].name : "Températures"}</b>
        <small>${one ? el.querySelector(".rv")?.innerHTML.replace(/<b[\s\S]*$/, "").replace(/&nbsp;/g, "") || "" :
          avg == null ? "" : `Moyenne ${avg.toLocaleString("fr-FR", { maximumFractionDigits: 1 })}°`}</small></div>
        ${one && avg != null ? `<span class="temp pn-big">${avg.toLocaleString("fr-FR", { maximumFractionDigits: 1 })}°</span>` : ""}`;
      el.style.setProperty("--tc2", avg == null ? "#888" : tempColor(avg));
    }, () => [...list.flatMap((r) => [r.t, r.h]), avgId].filter(Boolean));
  }

  // Capteurs d'ouverture, un par appareil (Zigbee en crée souvent deux)
  _openingIds() {
    const h = this._hass;
    const byDevice = new Map();
    for (const [id, st] of Object.entries(h.states)) {
      const dc = st.attributes?.device_class;
      if (!id.startsWith("binary_sensor.") || !["door", "window", "opening", "garage_door"].includes(dc) || !this._visible(id)) continue;
      if ((this._config.ignore_entities || []).includes(id)) continue;
      const dev = h.entities?.[id]?.device_id || id;
      const prev = byDevice.get(dev);
      if (!prev || /_ouverture$/.test(prev) || id.length < prev.length) byDevice.set(dev, id);
    }
    return [...byDevice.values()];
  }

  // ---------- Écran de repos (plein écran) ----------
  // Heure, date, météo et état de la maison, à côté de l'orbe quand personne ne parle.
  _renderAmbient() {
    const el = this._amb;
    const h = this._hass;
    if (!el || !h || !this._config.idle_screen || !this._config.fullscreen) {
      if (el) el.innerHTML = "";
      return;
    }
    const now = new Date();
    const time = now.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
    const date = now.toLocaleDateString("fr-FR", { weekday: "long", day: "numeric", month: "long" }).replace(/^./, (c) => c.toUpperCase());
    const wids = Object.keys(h.states).filter((id) => id.startsWith("weather."));
    const wid = this._config.weather_entity || wids.find((id) => id !== "weather.home") || wids[0];
    const w = wid && h.states[wid];
    const items = [];
    const alarm = this._alarmEntity();
    const a = alarm && h.states[alarm]?.state;
    if (a && a !== "unavailable") {
      const lab = { disarmed: "Alarme désarmée", triggered: "Alarme déclenchée !", arming: "Alarme en cours d'armement", pending: "Alarme : entrée détectée" }[a] ||
        (a.startsWith("armed") ? "Alarme armée" : `Alarme : ${a}`);
      items.push([a === "triggered" ? "bad" : a.startsWith("armed") ? "ok" : a === "disarmed" ? "" : "warn", ICON_SHIELD_S, lab]);
    }
    const open = this._openingIds().filter((id) => h.states[id]?.state === "on");
    items.push(open.length
      ? ["warn", ICON_DOOR_S, `${open.length > 2 ? `${open.length} ouvertures` : open.map((id) => (h.states[id].attributes.friendly_name || id).replace(/\s*\?$/, "").replace(/^capteur\s+/i, "").trim().replace(/^./, (c) => c.toUpperCase())).join(", ")} : ouvert${open.length > 1 ? "s" : ""}`]
      : ["ok", ICON_DOOR_S, "Tout est fermé"]);
    const days = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
    const td = days.indexOf(String(this._config.trash_day || "").toLowerCase().slice(0, 3));
    if (td >= 0) {
      const eve = (td + 6) % 7; // la veille au soir
      if (now.getDay() === eve && now.getHours() >= 12) items.push(["warn", ICON_TRASH_S, "Poubelles à sortir ce soir"]);
      else if (now.getDay() === td && now.getHours() < 11) items.push(["", ICON_TRASH_S, "Collecte des poubelles ce matin"]);
    }
    this._loadAgenda(now);
    const hm = (d) => `${d.getHours()} h${d.getMinutes() ? " " + String(d.getMinutes()).padStart(2, "0") : ""}`;
    const evs = (this._agenda || []).filter((e) => e.end > now);
    const timed = evs.filter((e) => !e.allDay).sort((x, y) => x.start - y.start);
    const allDay = evs.filter((e) => e.allDay);
    for (const e of timed.slice(0, 2)) {
      items.push(["cal", ICON_CAL_S, e.start <= now ? `En cours : ${e.title}` : `Rendez-vous à ${hm(e.start)} : ${e.title}`]);
    }
    if (timed.length > 2) items.push(["cal", ICON_CAL_S, `et ${timed.length - 2} autre${timed.length > 3 ? "s" : ""} rendez-vous aujourd'hui`]);
    if (allDay.length) items.push(["cal", ICON_CAL_S, `Aujourd'hui : ${allDay.slice(0, 2).map((e) => e.title).join(", ")}`]);
    if (this._agenda && !evs.length) items.push(["", ICON_CAL_S, this._agenda.length ? "Plus de rendez-vous aujourd'hui" : "Pas de rendez-vous aujourd'hui"]);
    const t = w ? parseFloat(w.attributes.temperature) : NaN;
    const html = `<div class="am-t">${time}</div><div class="am-d">${date}</div>
      ${w ? `<div class="am-w">${weatherIcon(w.state)}<b>${isNaN(t) ? "" : Math.round(t) + "°"}</b><span>${WX_LABELS[w.state] || ""}</span></div>` : ""}
      <div class="am-s">${items.map(([c, ic, txt]) => `<div class="am-i ${c}">${ic}<span>${esc(txt)}</span></div>`).join("")}</div>`;
    if (html !== this._ambHtml) {
      this._ambHtml = html;
      el.innerHTML = html;
    }
  }

  // Rendez-vous du jour (agendas HA), rechargés toutes les 10 minutes
  _calendarIds() {
    const c = this._config.calendars;
    if (Array.isArray(c) && c.length) return c;
    return Object.keys(this._hass.states).filter((id) => id.startsWith("calendar.") && !/pronote|numero|semaine|recyclable/i.test(id));
  }

  async _loadAgenda(now) {
    const day = now.toDateString();
    if (this._agLoading || (this._agDay === day && now - this._agAt < 600000)) return;
    this._agLoading = true;
    try {
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
      const end = new Date(start.getTime() + 86400000);
      const q = `start=${encodeURIComponent(start.toISOString())}&end=${encodeURIComponent(end.toISOString())}`;
      const lists = await Promise.all(this._calendarIds().map((id) => this._hass.callApi("GET", `calendars/${id}?${q}`).catch(() => [])));
      const seen = new Set();
      const evs = [];
      for (const e of lists.flat()) {
        const title = String(e.summary || "").trim();
        if (!title || /poubelle|recyclable/i.test(title)) continue;
        const allDay = !e.start?.dateTime;
        const s = allDay ? new Date(`${e.start?.date}T00:00:00`) : new Date(e.start.dateTime);
        const en = allDay ? new Date(`${e.end?.date}T00:00:00`) : new Date(e.end?.dateTime || e.start.dateTime);
        const key = `${title}|${s.getTime()}`;
        if (isNaN(s) || seen.has(key)) continue;
        seen.add(key);
        evs.push({ title, allDay, start: s, end: isNaN(en) ? s : en });
      }
      this._agenda = evs;
      this._agDay = day;
      this._agAt = now.getTime();
    } catch (e) {
      this._agDay = day;
      this._agAt = now.getTime();
    } finally {
      this._agLoading = false;
    }
    this._renderAmbient();
  }

  // ---------- Annonces ----------
  // Une automatisation écrit « horodatage|message » dans un input_text : la carte le dit à voix haute.
  _checkAnnounce() {
    const id = this._config?.announce_entity;
    const st = id && this._hass?.states?.[id];
    if (!st) return;
    if (this._annSeen === undefined) {
      this._annSeen = st.state; // valeur déjà là au chargement : on ne la répète pas
      return;
    }
    if (st.state === this._annSeen) return;
    this._annSeen = st.state;
    const m = String(st.state).match(/^(\d{9,})\|(.+)$/s);
    const text = (m ? m[2] : st.state).trim();
    if (!text || text === "unknown" || text === "unavailable") return;
    if (m && Date.now() / 1000 - +m[1] > 120) return; // trop vieille
    (this._annQueue = this._annQueue || []).push(text);
    this._pumpAnnounce();
  }

  async _pumpAnnounce() {
    clearTimeout(this._annTimer);
    if (!this._annQueue?.length || this._announcing) return;
    const busy = ["listening", "thinking", "speaking"].includes(this._state) || (this._run && !this._waitingWake()) || this._starting != null;
    if (busy || document.hidden) {
      this._annTimer = setTimeout(() => this._pumpAnnounce(), 2000);
      return;
    }
    const text = this._annQueue.shift();
    this._announcing = true;
    try {
      this._stopAll(); // coupe la veille pendant l'annonce
      clearTimeout(this._wakeTimer);
      this._you.textContent = "";
      this._setChips(null);
      this._setBubble(text);
      if (!/sonne/i.test(text)) this._showSensors({ text });
      this._wakeChecked = this._wakeChecked && !!this._pipe;
      await this._wakeInfo();
      const pipe = this._pipe || {};
      let url = null;
      if (pipe.tts_engine) {
        const res = await this._hass.callApi("POST", "tts_get_url", {
          engine_id: pipe.tts_engine,
          message: text,
          language: pipe.tts_language || pipe.language || "fr-FR",
          ...(pipe.tts_voice ? { options: { voice: pipe.tts_voice } } : {}),
        });
        url = res?.path || res?.url;
      }
      this._ensureAudioCtx();
      this._chime();
      this._setState("speaking", "Annonce");
      const ok = url ? await this._play(url) : false;
      if (this._state === "speaking") this._setState("idle", ok || !url ? undefined : "🔇 Le son est bloqué par l'appareil");
    } catch (e) {
      if (this._state === "speaking") this._setState("idle");
    } finally {
      this._announcing = false;
      this._scheduleWake(600);
      if (this._annQueue.length) this._annTimer = setTimeout(() => this._pumpAnnounce(), 1500);
    }
  }

  _showOpenings(text) {
    const h = this._hass;
    let ids = this._openingIds();
    const want = this._areasIn(text);
    const words = new Set(norm(text).split(" ").map((w) => w.replace(/s$/, "")));
    const generic = new Set(["fenetre", "porte", "capteur", "ouverture", "baie", "vitree"]);
    const picked = ids.filter((id) => {
      const area = this._areaOf(id);
      if (area && want.includes(area.id)) return true;
      return norm(h.states[id].attributes.friendly_name || id).split(" ")
        .some((w) => w.length >= 4 && !generic.has(w.replace(/s$/, "")) && words.has(w.replace(/s$/, "")));
    });
    if (picked.length) ids = picked;
    else if (/baie/i.test(text)) ids = ids.filter((id) => /baie/i.test(h.states[id].attributes.friendly_name || id));
    else if (/portail/i.test(text)) ids = ids.filter((id) => /portail/i.test(h.states[id].attributes.friendly_name || id));
    if (!ids.length) return;
    this._panel("open", ids, (el) => {
      const isOpen = (id) => this._hass.states[id]?.state === "on";
      const sorted = [...ids].sort((a, b) => isOpen(b) - isOpen(a));
      const open = sorted.filter((id) => this._hass.states[id]?.state === "on").length;
      el.classList.toggle("ok", !open);
      el.classList.toggle("warn", !!open);
      el.querySelector(".pn-h").innerHTML = `${ICON_OPEN(false)}<div><b>Ouvertures</b>
        <small>${open ? `${open} ouverte${open > 1 ? "s" : ""}` : ids.length > 1 ? "✓ Tout est fermé" : "✓ Fermée"}</small></div>`;
      const many = sorted.length > 5;
      const shown = many ? sorted.filter((id) => !["off"].includes(this._hass.states[id]?.state)) : sorted;
      const rest = sorted.length - shown.length;
      el.querySelector(".pn-l").innerHTML = shown.map((id) => {
        const st = this._hass.states[id];
        const dead = !st || st.state === "unavailable" || st.state === "unknown";
        const door = st?.attributes.device_class === "door" || st?.attributes.device_class === "garage_door" || /porte|portail/i.test(st?.attributes.friendly_name || "");
        return `<div class="row${st?.state === "on" ? " open" : ""}${dead ? " dead" : ""}">${ICON_OPEN(door)}
          <span class="rn">${(st?.attributes.friendly_name || id).replace(/\s*\?$/, "").trim()}</span>
          <span class="rv">${dead ? "hors ligne" : st.state === "on" ? "Ouverte" : "Fermée"}</span></div>`;
      }).join("") + (rest ? `<div class="row">${ICON_OPEN(false)}<span class="rn">${shown.length ? "Les autres" : "Toutes les ouvertures"}</span>
          <span class="rv" style="color:#3ddc84">✓ ${rest} fermée${rest > 1 ? "s" : ""}</span></div>` : "");
    }, () => ids);
  }

  _showLights(text) {
    const h = this._hass;
    let ids = Object.keys(h.states).filter((id) => id.startsWith("light.") && !h.states[id].attributes.entity_id
      && !["unavailable", "unknown"].includes(h.states[id].state));
    const want = this._areasIn(text);
    if (want.length) {
      const inArea = ids.filter((id) => want.includes(this._areaOf(id)?.id));
      if (inArea.length) ids = inArea;
    }
    if (!ids.length) return;
    this._panel("lights", ids, (el) => {
      const on = ids.filter((id) => this._hass.states[id]?.state === "on");
      el.classList.toggle("lit", !!on.length);
      el.classList.toggle("ok", !on.length);
      el.querySelector(".pn-h").innerHTML = `${ICON_BULB(on.length)}<div><b>Lumières</b>
        <small>${on.length ? `${on.length} allumée${on.length > 1 ? "s" : ""}` : "✓ Tout est éteint"}</small></div>`;
      const shown = on.slice(0, 8);
      const name = (id) => esc((this._hass.states[id]?.attributes.friendly_name || id).trim());
      el.querySelector(".pn-l").innerHTML = shown.map((id) => {
        const b = this._hass.states[id]?.attributes.brightness;
        return `<div class="row lit">${ICON_BULB(true)}<span class="rn">${name(id)}</span>
          <span class="rv">${b ? Math.round((b / 255) * 100) + " %" : "Allumée"}</span></div>`;
      }).join("") + (on.length > shown.length ? `<div class="row">${ICON_BULB(true)}<span class="rn">et ${on.length - shown.length} autre${on.length - shown.length > 1 ? "s" : ""}</span><span class="rv"></span></div>` : "");
    }, () => ids);
  }

  // ---------- École (intégration Pronote) ----------
  // Élèves trouvés par leurs capteurs « sensor.pronote_<élève>_homework » ; on prend celui
  // dont le prénom est cité, sinon le premier.
  _pronote(text, hint) {
    const h = this._hass;
    const kids = Object.keys(h.states)
      .map((id) => id.match(/^sensor\.(pronote_.+)_homework$/)?.[1])
      .filter(Boolean)
      .map((p) => ({ p: `sensor.${p}`, name: h.states[`sensor.${p}_homework`].attributes.nickname || p.split("_").pop() }));
    if (!kids.length) return null;
    const byHint = hint && kids.find((k) => k.p.endsWith(`_${hint}`));
    if (byHint) return byHint;
    const t = norm(text);
    const sounds = (n) => norm(n).replace(/y/g, "i");
    return kids.find((k) => t.replace(/y/g, "i").includes(sounds(k.name))) || kids[0];
  }

  _showSchool(run, text) {
    if (!this._config.show_widgets) return;
    const wantHw = run.hw || HW_WORDS.test(text);
    const wantGr = run.grades || GRADE_WORDS.test(text);
    const wantEdt = run.edt || EDT_WORDS.test(text);
    if (!wantHw && !wantGr && !wantEdt) return;
    const kid = this._pronote(text, run.kid);
    if (!kid) return;
    const subj = SUBJECTS.filter(([re]) => re.test(text)).map(([, n]) => n);
    const secs = this._config.school_seconds;
    if (wantEdt) this._showTimetable(kid, run.edt, text, secs);
    if (wantHw) this._showHomework(kid, text, subj, secs);
    if (wantGr) this._showGrades(kid, subj, secs);
  }

  _showHomework(kid, text, subj, secs) {
    const id = `${kid.p}_homework`;
    const today = isoDay(new Date());
    const onlyDay = /demain/i.test(text) ? isoDay(new Date(Date.now() + 864e5)) : /aujourd/i.test(text) ? today : null;
    this._panel("hw", id, (el) => {
      let list = (this._hass.states[id]?.attributes.homework || []).filter((w) => String(w.date) >= today);
      if (onlyDay) list = list.filter((w) => String(w.date) === onlyDay);
      if (subj.length) list = list.filter((w) => subj.includes(subjectName(w.subject)));
      const todo = list.filter((w) => !w.done).length;
      el.classList.toggle("ok", !todo);
      el.classList.toggle("warn", !!todo);
      el.querySelector(".pn-h").innerHTML = `${ICON_BOOK}<div><b>Devoirs · ${esc(kid.name)}</b>
        <small>${onlyDay ? dayLabel(onlyDay) + " · " : ""}${todo ? `${todo} à faire` : list.length ? "✓ Tout est fait" : "✓ Rien à faire"}</small></div>`;
      el.querySelector(".pn-l").innerHTML = list.slice(0, 6).map((w) => `
        <div class="row sc ${w.done ? "done" : "todo"}" style="--sc:${esc(w.background_color || "var(--c)")}">
          <span class="sd">${esc(dayLabel(String(w.date)))}</span>
          <span class="rn"><b>${esc(subjectName(w.subject))}</b>${esc(w.short_description || w.description)}</span>
          <span class="rv">${w.done ? "✓" : "à faire"}</span></div>`).join("") ||
        `<div class="row sc done"><span class="rn">Aucun devoir 🎉</span></div>`;
    }, () => [id], secs);
  }

  _showGrades(kid, subj, secs) {
    const gid = `${kid.p}_grades`, aid = `${kid.p}_averages`, oid = `${kid.p}_overall_average`;
    if (!this._hass.states[gid]) return;
    this._panel("grades", gid, (el) => {
      const h = this._hass;
      const colors = {};
      for (const a of h.states[aid]?.attributes.averages || []) colors[subjectName(a.subject)] = a;
      let grades = h.states[gid]?.attributes.grades || [];
      if (subj.length) grades = grades.filter((g) => subj.includes(subjectName(g.subject)));
      const one = subj.length === 1 ? colors[subj[0]] : null;
      const avg = one ? frNum(one.average) : frNum(h.states[oid]?.state);
      const period = h.states[`${kid.p}_current_period`]?.state;
      el.querySelector(".pn-h").innerHTML = `${ICON_GRADE}<div style="flex:1"><b>${one ? esc(subj[0]) : "Notes"} · ${esc(kid.name)}</b>
        <small>${one ? `Classe ${esc(one.class)}` : esc(period || "Moyenne générale")}</small></div>
        ${isNaN(avg) ? "" : `<span class="pn-big" style="color:${gradeColor(avg / 20)}">${avg.toLocaleString("fr-FR", { maximumFractionDigits: 1 })}</span>`}`;
      el.querySelector(".pn-l").innerHTML = grades.slice(0, 5).map((g) => {
        const n = frNum(g.grade), on = frNum(g.out_of);
        const sn = subjectName(g.subject);
        return `<div class="row sc" style="--sc:${esc(colors[sn]?.background_color || "var(--c)")}">
          <span class="sd">${esc(dayLabel(String(g.date)))}</span>
          <span class="rn"><b>${esc(sn)}</b>${esc(g.comment || "")}</span>
          <span class="rv"><span class="gr" style="color:${gradeColor(n / on)}">${esc(g.grade)}</span>/${esc(g.out_of)}
            <small>classe ${esc(g.class_average || "–")}</small></span></div>`;
      }).join("") || `<div class="row sc"><span class="rn">Pas encore de note</span></div>`;
    }, () => [gid, aid, oid], secs);
  }

  _showTimetable(kid, jour, text, secs) {
    const h = this._hass;
    const ids = { today: `${kid.p}_today_s_timetable`, tomorrow: `${kid.p}_tomorrow_s_timetable`, next: `${kid.p}_next_day_s_timetable` };
    const j = typeof jour === "string" ? jour : "";
    let pick;
    if (/demain/i.test(j) || /demain/i.test(text)) pick = "tomorrow";
    else if (/aujourd/i.test(j) || /aujourd/i.test(text)) pick = "today";
    else if (/prochain/i.test(j)) pick = "next";
    else {
      const end = h.states[ids.today]?.attributes.day_end_at;
      pick = (h.states[ids.today]?.attributes.lessons || []).length && end && new Date(end) > new Date() ? "today" : "next";
    }
    const id = ids[pick];
    if (!h.states[id]) return;
    this._panel("edt", id, (el) => {
      const a = this._hass.states[id]?.attributes || {};
      const lessons = [...(a.lessons || [])].sort((x, y) => String(x.start_at).localeCompare(String(y.start_at)) || x.canceled - y.canceled);
      const start = a.day_start_at ? String(a.day_start_at) : null;
      const iso = start ? start.slice(0, 10) : null;
      const hm = (v) => (v ? String(v).slice(11, 16).replace(":", "h") : "");
      const nowT = Date.now();
      const cx = lessons.filter((l) => l.canceled).length;
      el.querySelector(".pn-h").innerHTML = `${ICON_CLOCK}<div><b>${iso ? esc(dayLabel(iso, true)) : "Pas de cours"} · ${esc(kid.name)}</b>
        <small>${start ? `${hm(a.day_start_at)} → ${hm(a.day_end_at)}` : ""}${cx ? ` · <span style="color:#ff6b7a">${cx} annulé${cx > 1 ? "s" : ""}</span>` : ""}</small></div>`;
      el.querySelector(".pn-l").innerHTML = lessons.map((l) => {
        const live = new Date(l.start_at).getTime() <= nowT && nowT < new Date(l.end_at).getTime() && !l.canceled;
        const info = l.canceled ? "" : l.status && l.status !== "Cours normal" ? `<span class="info">${esc(l.status)}</span>` : "";
        return `<div class="row sc${l.canceled ? " cx" : ""}${live ? " now" : ""}" style="--sc:${esc(l.background_color || "var(--c)")}">
          <span class="sd">${esc(l.start_time || "")}</span>
          <span class="rn"><b>${esc(subjectName(l.lesson))}</b>${info}</span>
          <span class="rv">${l.canceled ? "Annulé" : esc(l.classroom ? `Salle ${l.classroom}` : "")}</span></div>`;
      }).join("") || `<div class="row sc"><span class="rn">Aucun cours 🎉</span></div>`;
    }, () => [id], secs);
  }

  // Vignette « panneau » : une liste qui se met à jour avec les capteurs
  _panel(kind, key, render, watched, seconds) {
    let el = this._widgets.querySelector(`.pn[data-kind="${kind}"]`);
    if (!el) {
      el = document.createElement("div");
      el.className = "wg pn";
      el.dataset.kind = kind;
      el.innerHTML = `<button class="x" aria-label="Fermer">×</button><div class="pn-h"></div><div class="pn-l"></div><div class="bar"></div>`;
      el.querySelector(".x").addEventListener("click", () => this._dropWidget(el));
      this._widgets.append(el);
    }
    el._render = render;
    el._watched = watched;
    el._sig = null;
    this._armWidget(el, seconds || this._config.sensors_seconds);
    this._refreshPanel(el);
  }

  _refreshPanel(el) {
    const sig = el._watched().map((id) => this._hass.states[id]?.state).join("|");
    if (sig === el._sig) return;
    el._sig = sig;
    el._render(el);
  }

  // Compte à rebours avant disparition (la barre fine en bas de la vignette)
  _armWidget(el, seconds) {
    this._cardsOnly(true);
    clearTimeout(el._timer);
    el.classList.remove("out");
    const bar = el.querySelector(".bar");
    bar.style.animation = "none";
    void bar.offsetWidth; // relance l'animation
    bar.style.animation = "";
    bar.style.animationDuration = `${seconds}s`;
    el._timer = setTimeout(() => this._dropWidget(el), seconds * 1000);
  }

  _dropWidget(el, now) {
    clearTimeout(el._timer);
    if (el._unsub) { Promise.resolve(el._unsub()).catch(() => {}); el._unsub = null; }
    if (el.classList.contains("dev")) this._devShown = (this._devShown || []).filter((id) => id !== el.dataset.id);
    if (now) return el.remove();
    el.classList.add("out");
    setTimeout(() => el.remove(), 450);
  }

  _refreshWidgets() {
    for (const el of this._widgets.children) {
      if (el.classList.contains("dev")) this._refreshDevice(el);
      else if (el.classList.contains("wx")) this._refreshWeather(el);
      else if (el.classList.contains("pn") && el._render) this._refreshPanel(el);
    }
  }

  // ---------- Orbe ----------
  _initOrb() {
    const canvas = this.shadowRoot.querySelector(".stage canvas");
    this._orbCanvas = canvas;
    this._orb = { h: 218, s: 0.85, l: 0.6, acc: 27, energy: 0.38, voice: 0, mic: 0, think: 0, listen: 0, lx: 0, ly: 0 };
    this._orbDirty = true;
    canvas.addEventListener("webglcontextlost", (e) => {
      e.preventDefault();
      this._gl = null;
    });
    canvas.addEventListener("webglcontextrestored", () => this._initGl());
    if (!this._initGl()) this._ctx2d = canvas.getContext("2d"); // pas de WebGL : orbe simplifiée
    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.min(900, Math.round(canvas.clientWidth * dpr));
      if (w > 0 && canvas.width !== w) canvas.width = canvas.height = w;
    };
    if (window.ResizeObserver) new ResizeObserver(resize).observe(canvas);
    this._resizeOrb = resize;
  }

  _initGl() {
    let gl = null;
    try {
      gl = this._orbCanvas.getContext("webgl", { alpha: true, premultipliedAlpha: true, antialias: false });
    } catch (e) {}
    if (!gl) return false;
    const shader = (type, src) => {
      const s = gl.createShader(type);
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
      return s;
    };
    const program = (vs, fs, attr, data, names) => {
      const prog = gl.createProgram();
      gl.attachShader(prog, shader(gl.VERTEX_SHADER, vs));
      gl.attachShader(prog, shader(gl.FRAGMENT_SHADER, fs));
      gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      const u = {};
      for (const n of names) u[n] = gl.getUniformLocation(prog, n);
      return { prog, buf, loc: gl.getAttribLocation(prog, attr), u };
    };
    try {
      this._orbProg = program(ORB_VERTEX, ORB_FRAGMENT, "aPos", new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), [
        "uRes", "uTime", "uA", "uB", "uEnergy", "uVoice", "uMic", "uThink", "uListen", "uLook",
      ]);
      const pts = new Float32Array(PARTICLE_COUNT * 4);
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        pts[i * 4] = Math.random() * Math.PI * 2; // angle
        pts[i * 4 + 1] = 0.02 + Math.pow(Math.random(), 1.7) * 0.62; // plus dense près du bord
        pts[i * 4 + 2] = (Math.random() - 0.5) * 0.3; // orbite lente, dans les deux sens
        pts[i * 4 + 3] = Math.random(); // graine
      }
      this._partProg = program(PARTICLE_VERTEX, PARTICLE_FRAGMENT, "aP", pts, [
        "uTime", "uEnergy", "uVoice", "uMic", "uThink", "uListen", "uSize", "uA", "uB",
      ]);
      gl.clearColor(0, 0, 0, 0);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); // couleurs prémultipliées
      this._gl = gl;
      return true;
    } catch (e) {
      console.warn("avatar-assistant-card : WebGL indisponible, orbe simplifiée.", e);
      return false;
    }
  }

  // Couleur cible de l'orbe : celle du thème (--c) pour l'état en cours.
  _orbTarget() {
    const o = this._orb;
    const hsl = cssToHsl(getComputedStyle(this._wrap).getPropertyValue("--c"));
    if (!hsl) return;
    [o.th, o.ts, o.tl] = hsl;
    this._orbDirty = false;
  }

  // Niveau de la voix qui sort (bande ~150 Hz – 4 kHz), 0..1.
  _voiceLevel() {
    const buf = this._freqBuf;
    this._analyser.getByteFrequencyData(buf);
    const binHz = this._audioCtx.sampleRate / 2 / buf.length;
    const lo = Math.floor(150 / binHz);
    const mid = Math.floor(1000 / binHz);
    const hi = Math.floor(4000 / binHz);
    let low = 0, high = 0;
    for (let i = lo; i < mid; i++) low += buf[i];
    for (let i = mid; i < hi; i++) high += buf[i];
    low /= (mid - lo) * 255;
    high /= (hi - mid) * 255;
    return Math.max(0, Math.min(1, (low * 0.7 + high * 0.6 - 0.06) * 3.2));
  }

  // ---------- Boucle d'animation ----------
  _tick(t) {
    this._raf = requestAnimationFrame((tt) => this._tick(tt));
    const o = this._orb;
    if (!o || document.hidden) return;
    if (this._orbDirty && this.isConnected) this._orbTarget();

    let voice = 0;
    if (this._state === "speaking")
      voice = this._analysing
        ? this._voiceLevel()
        : 0.35 + 0.35 * Math.abs(Math.sin(t / 95)) * Math.abs(Math.sin(t / 233)); // pas d'analyse : parole simulée
    o.voice += (voice - o.voice) * (voice > o.voice ? 0.5 : 0.18);
    this._micLevel = (this._micLevel || 0) * 0.9;
    o.mic += (Math.min(1, this._micLevel) - o.mic) * 0.3;

    const st = this._alarmOn ? { accent: 14, energy: 1 } : ORB_STATES[this._state] || ORB_STATES.idle;
    if (this._alarmOn) o.voice = Math.max(o.voice, 0.25 + 0.75 * Math.abs(Math.sin(t / 250)) ** 3); // battement
    const k = 0.06;
    o.energy += (st.energy - o.energy) * k;
    o.acc += (st.accent - o.acc) * k;
    o.think += ((this._state === "thinking" ? 1 : 0) - o.think) * k;
    o.listen += ((this._state === "listening" ? 1 : 0) - o.listen) * k;
    if (o.th !== undefined) {
      o.h += ((((o.th - o.h) % 360) + 540) % 360 - 180) * k; // par le plus court chemin
      o.s += (o.ts - o.s) * k;
      o.l += (o.tl - o.l) * k;
    }
    o.lx += (this._look.x - o.lx) * 0.08;
    o.ly += (this._look.y - o.ly) * 0.08;
    // Au repos (et en veille), 30 images/s suffisent : la tablette chauffe et consomme moins.
    const calm = this._state === "idle" && Math.abs(st.energy - o.energy) < 0.01 && o.mic < 0.05;
    if (calm && t - (this._lastDraw || 0) < 30) return;
    this._lastDraw = t;
    this._drawOrb(t / 1000);
  }

  _drawOrb(time) {
    const canvas = this._orbCanvas;
    if (!canvas.width) this._resizeOrb();
    const w = canvas.width;
    if (!w) return;
    const o = this._orb;
    const a = hslToRgb(o.h, o.s, o.l);
    const b = hslToRgb(o.h + o.acc, Math.min(1, o.s + 0.1), o.l * 0.92);
    const gl = this._gl;
    if (gl) {
      const use = (pr, size) => {
        gl.useProgram(pr.prog);
        gl.bindBuffer(gl.ARRAY_BUFFER, pr.buf);
        gl.enableVertexAttribArray(pr.loc);
        gl.vertexAttribPointer(pr.loc, size, gl.FLOAT, false, 0, 0);
        return pr.u;
      };
      gl.viewport(0, 0, w, w);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.disable(gl.BLEND);
      let u = use(this._orbProg, 2);
      gl.uniform2f(u.uRes, w, w);
      gl.uniform1f(u.uTime, time % 3600);
      gl.uniform3fv(u.uA, a);
      gl.uniform3fv(u.uB, b);
      gl.uniform1f(u.uEnergy, o.energy);
      gl.uniform1f(u.uVoice, o.voice);
      gl.uniform1f(u.uMic, o.mic);
      gl.uniform1f(u.uThink, o.think);
      gl.uniform1f(u.uListen, o.listen);
      gl.uniform2f(u.uLook, o.lx, o.ly);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

      gl.enable(gl.BLEND);
      u = use(this._partProg, 4);
      gl.uniform1f(u.uTime, time % 3600);
      gl.uniform1f(u.uEnergy, o.energy);
      gl.uniform1f(u.uVoice, o.voice);
      gl.uniform1f(u.uMic, o.mic);
      gl.uniform1f(u.uThink, o.think);
      gl.uniform1f(u.uListen, o.listen);
      gl.uniform1f(u.uSize, w / 190);
      gl.uniform3fv(u.uA, a);
      gl.uniform3fv(u.uB, b);
      gl.drawArrays(gl.POINTS, 0, PARTICLE_COUNT);
      return;
    }
    const c = this._ctx2d;
    if (!c) return;
    const rgb = (v, al) => `rgba(${v.map((x) => Math.round(x * 255)).join(",")},${al})`;
    const R = w * 0.3 * (1 + 0.015 * Math.sin(time * 1.3) + 0.07 * o.voice + 0.04 * o.mic);
    const cx = w / 2;
    c.clearRect(0, 0, w, w);
    const halo = c.createRadialGradient(cx, cx, R * 0.9, cx, cx, R * 1.7);
    halo.addColorStop(0, rgb(a, 0.35 + 0.3 * o.energy + 0.4 * o.voice));
    halo.addColorStop(1, rgb(a, 0));
    c.fillStyle = halo;
    c.fillRect(0, 0, w, w);
    const body = c.createRadialGradient(cx - R * 0.35, cx - R * 0.4, R * 0.05, cx, cx, R);
    body.addColorStop(0, "rgba(255,255,255,0.75)");
    body.addColorStop(0.25, rgb(b, 1));
    body.addColorStop(0.8, rgb(a.map((x) => x * 0.45), 1));
    body.addColorStop(1, rgb(a, 1));
    c.fillStyle = body;
    c.beginPath();
    c.arc(cx, cx, R, 0, Math.PI * 2);
    c.fill();
  }

  // ---------- Audio ----------
  _ensureAudioCtx() {
    if (!this._audioCtx) {
      this._audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      this._analyser = this._audioCtx.createAnalyser();
      this._analyser.fftSize = 512;
      this._analyser.smoothingTimeConstant = 0.5;
      this._freqBuf = new Uint8Array(this._analyser.frequencyBinCount);
      this._analyser.connect(this._audioCtx.destination);
    }
    if (this._audioCtx.state === "suspended") this._audioCtx.resume();
    return this._audioCtx;
  }

  // Joue la réponse et renvoie false si le navigateur l'a bloquée.
  // La voix passe par le contexte audio, réveillé quand on touche l'avatar : il reste
  // ouvert ensuite, alors que l'app Android bloque un élément <audio> lancé plus de
  // ~5 s après le dernier toucher (le temps de parler puis d'attendre la réponse).
  async _play(url) {
    this._stopPlayback();
    const token = ++this._playToken;
    const abs = new URL(url, window.location.href);
    // Une autre origine sans CORS serait muette dans le contexte audio : lecture classique.
    if (abs.origin === window.location.origin) {
      try {
        const ctx = this._ensureAudioCtx();
        if (ctx.state !== "running") {
          // Hors d'un toucher, resume() peut ne jamais répondre : on n'attend pas plus de 300 ms.
          await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 300))]);
        }
        if (ctx.state === "running") {
          const res = await fetch(abs.href);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const buffer = await ctx.decodeAudioData(await res.arrayBuffer());
          if (token !== this._playToken) return true; // interrompu entre-temps
          const src = ctx.createBufferSource();
          src.buffer = buffer;
          src.connect(this._analyser);
          this._bufferSrc = src;
          this._analysing = true;
          await new Promise((resolve) => {
            src.onended = resolve;
            src.start();
          });
          return true;
        }
      } catch (e) {
        if (token !== this._playToken) return true;
      }
    }
    return new Promise((resolve) => {
      const audio = new Audio(abs.href);
      this._audio = audio;
      this._analysing = false; // l'orbe simulera la parole
      audio.onended = () => resolve(true);
      audio.onerror = () => resolve(false);
      audio.play().catch(() => resolve(false));
    });
  }

  // Rejoue une réponse que le navigateur avait bloquée (appelé depuis un toucher).
  async _replay() {
    const url = this._blockedUrl;
    this._blockedUrl = null;
    this._stopAll(); // coupe la veille pendant la réponse
    this._ensureAudioCtx();
    this._setState("speaking");
    const ok = await this._play(url);
    if (this._state === "speaking") this._setState("idle", ok ? undefined : "🔇 Le son est bloqué par l'appareil");
    this._scheduleWake();
  }

  _stopPlayback() {
    this._playToken = (this._playToken || 0) + 1;
    if (this._bufferSrc) {
      try {
        this._bufferSrc.stop();
      } catch (e) {}
      this._bufferSrc = null;
    }
    if (this._audio) {
      this._audio.pause();
      this._audio.src = "";
      this._audio = null;
    }
  }

  async _startMic(gen) {
    this._stopMic(); // jamais deux micros ouverts
    const stale = () => gen != null && gen !== this._listenGen;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        "Micro indisponible : ouvrez Home Assistant en HTTPS (ou via l'app mobile) pour utiliser la voix. Vous pouvez écrire en attendant."
      );
    }
    const ctx = this._ensureAudioCtx();
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: await this._micConstraints() });
    } catch (e) {
      if (!this._micMode || e.name === "NotAllowedError") throw e;
      this._micMode = 0; // micro choisi introuvable : retour au réglage par défaut
      stream = await navigator.mediaDevices.getUserMedia({ audio: await this._micConstraints() });
    }
    if (stale()) {
      stream.getTracks().forEach((t) => t.stop());
      return null;
    }
    this._stopMic();
    this._micStream = stream;
    if (!AvatarAssistantCard._workletUrl) {
      AvatarAssistantCard._workletUrl = URL.createObjectURL(new Blob([RECORDER_WORKLET], { type: "text/javascript" }));
    }
    if (!this._workletLoaded) {
      await ctx.audioWorklet.addModule(AvatarAssistantCard._workletUrl);
      this._workletLoaded = true;
    }
    if (ctx.state !== "running") await ctx.resume();
    if (stale() || this._micStream !== stream) {
      stream.getTracks().forEach((t) => t.stop());
      if (this._micStream === stream) this._micStream = null;
      return null;
    }
    this._micSource = ctx.createMediaStreamSource(this._micStream);
    this._recorder = new AudioWorkletNode(ctx, "avatar-recorder");
    this._micSource.connect(this._recorder);
    // Certains navigateurs (WebView Android) ne font tourner un noeud que s'il mène à la sortie.
    if (!this._muteOut) {
      this._muteOut = ctx.createGain();
      this._muteOut.gain.value = 0;
      this._muteOut.connect(ctx.destination);
    }
    this._recorder.connect(this._muteOut);
    return MIC_RATE;
  }

  _stopMic() {
    try {
      this._micSource?.disconnect();
      this._recorder?.port && (this._recorder.port.onmessage = null);
      this._recorder?.disconnect();
    } catch (e) {}
    this._micStream?.getTracks().forEach((t) => t.stop());
    this._micStream = this._micSource = this._recorder = null;
  }

  _endAudioStream() {
    const run = this._run;
    if (run && run.handlerId != null && !run.audioEnded) {
      run.audioEnded = true;
      // Un message binaire réduit à l'identifiant signale la fin de l'audio.
      this._sendBinary(new Uint8Array([run.handlerId]));
    }
    this._stopMic();
  }

  _sendBinary(bytes) {
    const socket = this._hass?.connection?.socket;
    if (socket && socket.readyState === 1) socket.send(bytes);
  }

  // ---------- Mot d'activation ----------
  // Le micro part en continu vers Home Assistant, qui guette le mot d'activation sur la box
  // (openWakeWord) ; la phrase n'est envoyée à la reconnaissance vocale qu'ensuite.
  async _wakeInfo() {
    if (this._wakeChecked) return;
    this._wakeChecked = true;
    try {
      const pipe = await this._hass.callWS({
        type: "assist_pipeline/pipeline/get",
        ...(this._config.pipeline_id ? { pipeline_id: this._config.pipeline_id } : {}),
      });
      this._pipe = pipe;
      this._wakeMissing = !pipe.wake_word_entity;
      if (pipe.wake_word_entity && pipe.wake_word_id) {
        const info = await this._hass.callWS({ type: "wake_word/info", entity_id: pipe.wake_word_entity });
        const w = (info.wake_words || []).find((x) => x.id === pipe.wake_word_id);
        this._wakePhrase = w?.phrase || w?.name || null;
      }
    } catch (e) {}
  }

  _wakeHint() {
    return this._wakePhrase ? `Dites « ${this._wakePhrase} »` : "Dites le mot d'activation";
  }

  _waitingWake() {
    return !!(this._run && this._run.wake && !this._run.woke);
  }

  // Relance la veille après chaque échange.
  _scheduleWake(delay = 400) {
    clearTimeout(this._wakeTimer);
    if (!this._config?.wake_word || !this._wakeArmed) return;
    this._wakeTimer = setTimeout(() => {
      if (this._wakeArmed && this.isConnected && !document.hidden && this._state === "idle" && !this._run && this._starting == null)
        this._listen(true);
    }, delay);
  }

  // Au retour sur la page : la veille reprend si le navigateur laisse rouvrir le son,
  // sinon il faudra toucher l'orbe.
  async _resumeWake() {
    if (!this._config?.wake_word || !this._hass || !this.isConnected || document.hidden) return;
    if (this._run || this._starting != null || this._state !== "idle") return;
    await this._wakeInfo();
    const ctx = this._ensureAudioCtx();
    if (ctx.state !== "running") await Promise.race([ctx.resume(), new Promise((r) => setTimeout(r, 300))]);
    if (ctx.state === "running" && (this._wakeArmed || navigator.userActivation?.hasBeenActive)) {
      this._wakeArmed = true;
      this._scheduleWake(0);
    } else if (this._state === "idle") {
      this._hint.textContent = `Touchez l'orbe pour activer « ${this._wakePhrase || "le mot d'activation"} »`;
    }
  }

  _pauseWake() {
    clearTimeout(this._wakeTimer);
    if (this._waitingWake()) {
      this._stopAll();
      this._setState("idle");
    }
  }

  _chime() {
    const ctx = this._audioCtx;
    if (!this._config.wake_sound || !ctx || ctx.state !== "running") return;
    const t = ctx.currentTime;
    [660, 990].forEach((freq, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      const at = t + i * 0.09;
      o.frequency.value = freq;
      g.gain.setValueAtTime(0, at);
      g.gain.linearRampToValueAtTime(0.12, at + 0.015);
      g.gain.exponentialRampToValueAtTime(0.001, at + 0.16);
      o.connect(g).connect(ctx.destination);
      o.start(at);
      o.stop(at + 0.18);
    });
  }

  // ---------- Pipeline Assist ----------
  _toggleListen() {
    if (this._config.wake_word && !this._wakeArmed) {
      // Premier toucher : il autorise le micro et le son, puis la veille commence.
      this._wakeArmed = true;
      this._ensureAudioCtx();
      this._listen(true);
      return;
    }
    if (this._waitingWake()) {
      // Pendant la veille, toucher l'orbe fait parler tout de suite.
      this._listen();
      return;
    }
    if (this._state === "listening") {
      this._endAudioStream();
      this._setState("thinking");
      return;
    }
    if (this._state === "speaking" || this._state === "thinking") {
      this._stopAll();
      this._setState("idle");
      this._scheduleWake();
      return;
    }
    this._listen();
  }

  async _listen(wake = false) {
    this._stopAll();
    clearTimeout(this._wakeTimer);
    // Un seul démarrage à la fois : si un autre démarrage (ou un arrêt) survient pendant
    // l'attente du micro, celui-ci s'efface. Sinon deux micros envoient leur son mélangé.
    const gen = this._listenGen;
    this._starting = gen;
    try {
      await this._listenStart(wake, gen);
    } finally {
      if (this._starting === gen) this._starting = null;
    }
  }

  async _listenStart(wake, gen) {
    if (wake) {
      await this._wakeInfo();
      if (gen !== this._listenGen) return;
      if (this._wakeMissing) {
        this._wakeArmed = false;
        this._showError("Le pipeline Assist n'a pas de mot d'activation : choisissez-en un dans ses réglages.");
        return;
      }
    } else {
      this._blockedUrl = null;
      this._you.textContent = "";
      this._setBubble("");
      this._setChips(null);
    }
    let sampleRate;
    try {
      sampleRate = await this._startMic(gen);
      if (sampleRate == null || gen !== this._listenGen) return;
    } catch (e) {
      if (gen !== this._listenGen) return;
      this._wakeArmed = false;
      this._showError(e.name === "NotAllowedError" ? "Accès au micro refusé." : e.message);
      return;
    }
    if (wake) this._setState("idle", this._wakeHint());
    else this._setState("listening");
    const pending = []; // audio capté avant que HA ne donne l'identifiant
    const mic = { chunks: 0, peak: 0 };
    const rec = this._recorder;
    rec.port.onmessage = (ev) => {
      if (rec !== this._recorder) return; // ancien micro : ignoré
      const run = this._run;
      if (!run || run.audioEnded) return;
      const samples = ev.data;
      let sum = 0;
      for (let i = 0; i < samples.length; i += 4) sum += (samples[i] / 32768) ** 2;
      const rms = Math.sqrt(sum / Math.ceil(samples.length / 4));
      mic.chunks++;
      mic.max = Math.max(mic.max || 0, rms);
      if (this._state === "listening") {
        mic.peak = Math.max(mic.peak, rms);
        this._micLevel = Math.max(this._micLevel || 0, rms * 8);
      }
      const pcm = new Uint8Array(samples.buffer);
      if (run.handlerId == null) {
        pending.push(pcm);
        return;
      }
      while (pending.length) this._sendChunk(run.handlerId, pending.shift());
      this._sendChunk(run.handlerId, pcm);
      if (run.wake) this._endpoint(run, rms); // après l'envoi : ce bloc fait partie de la phrase
    };
    this._mic = mic;
    this._silenceCheck(mic, rec, wake);
    if (wake) {
      // La veille dure jusqu'au mot d'activation (relancée chaque heure par sécurité).
      // no_vad : c'est la carte qui décide de la fin de la phrase (voir _endpoint).
      this._startRun({
        start_stage: "wake_word",
        input: { sample_rate: sampleRate, timeout: 3600, no_vad: true },
        timeout: 3600,
      });
      return;
    }
    this._startRun({ start_stage: "stt", input: { sample_rate: sampleRate } });
    this._micCheckStart(mic);
  }

  // Fin de phrase après le mot d'activation. Le détecteur de Home Assistant coupe après
  // 0,7 s de silence, souvent pendant la pause qui suit « Hey Jarvis » : ici on attend que la
  // personne parle, on ignore la fin du mot d'activation, puis on coupe après silence_seconds.
  _endpoint(run, rms) {
    const chunk = 1024 / MIC_RATE; // 64 ms
    if (!run.woke) {
      // Pendant la veille : niveau du bruit de fond de la pièce.
      if (run.floor == null) run.floor = rms;
      else if (rms < run.floor * 2.5) run.floor = run.floor * 0.97 + rms * 0.03;
      return;
    }
    if (run.audioEnded) return;
    const ep = run.ep || (run.ep = { t: 0, speech: 0, silence: 0, started: false });
    ep.t += chunk;
    if (ep.t < 0.35) return; // fin du mot d'activation
    const thr = Math.max(0.01, (run.floor || 0) * 3);
    if (rms > thr) {
      ep.speech += chunk;
      ep.silence = 0;
      if (ep.speech >= 0.2) ep.started = true;
    } else {
      ep.silence += chunk;
      if (!ep.started) ep.speech = 0;
    }
    if (!ep.started && ep.t >= 7) {
      // Personne n'a parlé après le mot d'activation : retour en veille.
      run.audioEnded = true;
      this._stopAll();
      this._setState("idle", "Je n'ai rien entendu");
      this._scheduleWake(1200);
    } else if ((ep.started && ep.silence >= this._config.silence_seconds) || ep.t >= 20) {
      this._endAudioStream();
      this._setState("thinking");
    }
  }

  // Un micro coupé par Android (accès au micro désactivé, ou pris par une autre appli)
  // envoie un silence absolu : la veille et la dictée n'entendent alors jamais rien.
  // Certaines tablettes ne donnent que du silence avec le traitement « appel » (annulation
  // d'écho) ou sur leur micro par défaut : on essaie alors un autre réglage, puis chaque
  // micro de l'appareil, et on retient celui qui marche.
  _silenceCheck(mic, rec, wake) {
    clearTimeout(this._silenceTimer);
    this._silenceTimer = setTimeout(() => {
      if (rec !== this._recorder || !mic.chunks) return;
      if (mic.max > 0) {
        try {
          localStorage.setItem("jarvis-mic-mode", String(this._micMode || 0));
        } catch (e) {}
        return;
      }
      const modes = this._micModes || [];
      if ((this._micMode || 0) + 1 < modes.length) {
        this._micMode = (this._micMode || 0) + 1;
        this._hint.textContent = "Le micro ne capte rien, j'essaie un autre réglage…";
        this._listen(wake);
        return;
      }
      this._micMode = 0;
      try {
        localStorage.removeItem("jarvis-mic-mode");
      } catch (e) {}
      this._hint.textContent =
        "⚠ Le micro ne capte rien : vérifiez l'accès au micro de la tablette (ou une autre appli qui l'utilise)";
    }, 4000);
  }

  async _micConstraints() {
    const proc = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
    const raw = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    const modes = [proc, raw];
    try {
      const devs = (await navigator.mediaDevices.enumerateDevices()).filter(
        (d) => d.kind === "audioinput" && d.deviceId && d.deviceId !== "default" && d.deviceId !== "communications"
      );
      for (const d of devs) {
        modes.push({ ...raw, deviceId: { exact: d.deviceId } });
        modes.push({ ...proc, deviceId: { exact: d.deviceId } });
      }
    } catch (e) {}
    this._micModes = modes;
    if (this._micMode == null) {
      let saved = 0;
      try {
        saved = parseInt(localStorage.getItem("jarvis-mic-mode") || "0", 10);
      } catch (e) {}
      this._micMode = saved >= 0 && saved < modes.length ? saved : 0;
    }
    if (this._micMode >= modes.length) this._micMode = 0;
    return modes[this._micMode];
  }

  // Diagnostic : prévenir si le micro n'envoie rien ou seulement du silence
  _micCheckStart(mic) {
    clearTimeout(this._micCheck);
    this._micCheck = setTimeout(() => {
      if (this._state !== "listening") return;
      if (!mic.chunks) this._hint.textContent = "⚠ Le micro n'envoie aucun son";
      else if (!mic.max) return; // déjà signalé par _silenceCheck
      else if (mic.peak < 0.003) this._hint.textContent = "⚠ Je n'entends que du silence. Le micro est-il autorisé ?";
    }, 2500);
  }

  _sendChunk(handlerId, pcm) {
    const msg = new Uint8Array(pcm.length + 1);
    msg[0] = handlerId;
    msg.set(pcm, 1);
    this._sendBinary(msg);
  }

  _ask(text) {
    this._stopAll();
    this._blockedUrl = null;
    this._ensureAudioCtx(); // déverrouille l'audio pendant le geste utilisateur
    this._you.textContent = `« ${text} »`;
    this._setBubble("");
    this._setChips(null);
    this._setState("thinking");
    this._startRun({ start_stage: "intent", input: { text } });
  }

  async _startRun(opts) {
    if (!this._hass) return this._showError("Home Assistant n'est pas encore connecté.");
    const run = { handlerId: null, audioEnded: false, played: false, speech: "", unsub: null };
    run.wake = opts.start_stage === "wake_word";
    run.text = opts.input?.text || "";
    this._run = run;
    const msg = {
      type: "assist_pipeline/run",
      end_stage: "tts",
      conversation_id: this._conversationId,
      ...opts,
    };
    if (this._config.pipeline_id) msg.pipeline = this._config.pipeline_id;
    try {
      const unsub = await this._hass.connection.subscribeMessage((ev) => this._onEvent(run, ev), msg, {
        resubscribe: false, // ne jamais relancer une commande après une reconnexion
      });
      let done = false;
      run.unsub = () => {
        if (done) return;
        done = true;
        Promise.resolve(unsub()).catch(() => {});
      };
      if (this._run !== run || run.ended) run.unsub();
    } catch (e) {
      if (this._run === run) this._showError(e.message || "Impossible de lancer le pipeline Assist.");
    }
  }

  _onEvent(run, ev) {
    if (this._run !== run) return;
    const d = ev.data || {};
    switch (ev.type) {
      case "run-start":
        run.handlerId = d.runner_data?.stt_binary_handler_id ?? null;
        // Avec un agent qui diffuse sa réponse, l'URL audio est connue dès le départ.
        if (d.tts_output?.url && d.tts_output?.stream_response) run.streamUrl = d.tts_output.url;
        break;
      case "wake_word-start":
        this._wakeRetry = 0; // le détecteur répond : on oublie les échecs précédents
        break;
      case "wake_word-end":
        if (d.wake_word_output && Object.keys(d.wake_word_output).length) {
          run.woke = true;
          this._you.textContent = "";
          this._setBubble("");
          this._setChips(null);
          this._chime();
          this._setState("listening");
          if (this._mic) this._micCheckStart(this._mic);
        }
        break;
      case "stt-vad-end":
        // Fin de phrase détectée par HA : on coupe le micro.
        this._endAudioStream();
        this._setState("thinking");
        break;
      case "stt-end":
        this._endAudioStream();
        run.text = d.stt_output?.text || "";
        this._you.textContent = d.stt_output?.text ? `« ${d.stt_output.text} »` : "";
        this._setState("thinking");
        break;
      case "intent-progress":
        this._toolEvent(run, d.chat_log_delta);
        if (d.chat_log_delta?.content) {
          run.speech += d.chat_log_delta.content;
          this._setBubble(run.speech);
        }
        if (d.tts_start_streaming && run.streamUrl && !run.played) this._speak(run, run.streamUrl);
        break;
      case "intent-end": {
        const out = d.intent_output || {};
        if (out.conversation_id) this._conversationId = out.conversation_id;
        run.continue = !!out.continue_conversation;
        const resp = out.response || {};
        const speech = resp.speech?.plain?.speech;
        if (speech) this._setBubble(speech);
        this._spoken = true;
        if (!run.devShown) this._showDevices(run, (resp.data?.success || []).map((t) => t.id));
        this._showSensors(run);
        // Aucune carte finalement affichée (entité introuvable…) : on garde le texte
        setTimeout(() => { if (!this._widgets.children.length) this._cardsOnly(false); }, 1500);
        const offline = this._setChips(resp.data);
        if (offline.length) {
          this._cardsOnly(false); // l'avertissement « hors ligne » doit rester lisible
          this._setBubble(
            `${speech || ""}\n⚠ En réalité, ${offline.join(", ")} ne répond pas (appareil hors ligne) : rien n'a changé.`
          );
        }
        break;
      }
      case "tts-end":
        if (d.tts_output?.url && !run.played) this._speak(run, d.tts_output.url);
        break;
      case "run-end":
        run.ended = true;
        run.unsub?.();
        if (!run.played && this._state !== "error") this._finish(run);
        break;
      case "error": {
        this._endAudioStream();
        run.unsub?.();
        if (run.wake && !run.woke) {
          this._run = null;
          if (d.code === "wake-word-timeout" || d.code === "timeout") {
            // Fin normale d'une longue veille : on la relance sans rien dire.
            this._setState("idle");
            this._scheduleWake(300);
          } else {
            // Détecteur absent (redémarrage, mise à jour…) : on réessaie de plus en plus
            // espacé (10 s, 20 s, 40 s, puis chaque minute) au lieu d'abandonner.
            this._wakeRetry = Math.min(60000, (this._wakeRetry || 5000) * 2);
            this._showError(`Mot d'activation indisponible : ${d.message || d.code}`);
            clearTimeout(this._errTimer);
            this._errTimer = setTimeout(() => {
              if (this._state !== "error") return;
              this._setState("idle", "Nouvel essai du mot d'activation…");
              this._scheduleWake(0);
            }, this._wakeRetry);
          }
          break;
        }
        let text = this._errorText(d);
        if (d.code?.startsWith("stt-") && this._mic) {
          if (!this._mic.chunks) text = "Le micro n'a envoyé aucun son à Home Assistant.";
          else if (this._mic.peak < 0.003) text = "Le micro n'a capté que du silence. Vérifiez qu'il est autorisé pour l'app.";
        }
        this._showError(text);
        break;
      }
    }
  }

  async _speak(run, url) {
    run.played = true;
    this._setState("speaking");
    const ok = await this._play(url);
    if (this._run !== run) return;
    if (!ok) {
      // Son refusé par l'appareil : on garde la réponse pour la rejouer au prochain toucher.
      this._run = null;
      this._blockedUrl = url;
      this._setState("idle", "🔇 Touchez l'orbe pour entendre la réponse");
      this._scheduleWake(1500);
      return;
    }
    this._finish(run);
  }

  _finish(run) {
    if (this._run !== run) return;
    this._run = null;
    this._stopPlayback();
    this._setState("idle");
    if (run.continue && this._config.continue_conversation) this._listen();
    else this._scheduleWake();
  }

  _errorText(d) {
    const map = {
      "stt-no-text-recognized": "Je n'ai rien entendu. Réessayez ?",
      "stt-stream-failed": "Le son n'est pas arrivé jusqu'à Home Assistant.",
      "intent-failed": "L'agent n'a pas pu répondre.",
      "tts-failed": "Je n'ai pas pu générer ma voix.",
      timeout: "Temps écoulé.",
    };
    return map[d.code] || d.message || "Erreur inconnue.";
  }

  _showError(text) {
    this._stopAll();
    this._setBubble(text);
    this._cardsOnly(false);
    this._setState("error");
    clearTimeout(this._errTimer);
    this._errTimer = setTimeout(() => {
      if (this._state !== "error") return;
      this._setState("idle");
      this._scheduleWake(0);
    }, 4000);
  }

  _stopAll() {
    this._listenGen = (this._listenGen || 0) + 1;
    this._starting = null;
    const run = this._run;
    this._run = null;
    if (run) {
      if (run.handlerId != null && !run.audioEnded) {
        run.audioEnded = true;
        this._sendBinary(new Uint8Array([run.handlerId]));
      }
      run.unsub?.();
    }
    this._stopMic();
    this._stopPlayback();
  }
}

// ---------- Couleurs ----------
let colorCtx = null;
function cssToHsl(css) {
  css = (css || "").trim();
  if (!css) return null;
  colorCtx = colorCtx || document.createElement("canvas").getContext("2d");
  colorCtx.fillStyle = "#000";
  colorCtx.fillStyle = css; // le navigateur normalise : #rrggbb ou rgba(...)
  const v = colorCtx.fillStyle;
  let r, g, b;
  if (v[0] === "#") [r, g, b] = [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16) / 255);
  else [r, g, b] = (v.match(/[\d.]+/g) || [0, 0, 0]).slice(0, 3).map((x) => +x / 255);
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2, d = max - min;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, s, l];
}

function hslToRgb(h, s, l) {
  h = ((h % 360) + 360) % 360;
  const k = (n) => (n + h / 30) % 12;
  const a = s * Math.min(l, 1 - l);
  return [0, 8, 4].map((n) => l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1)));
}

if (!customElements.get("avatar-assistant-card")) {
  customElements.define("avatar-assistant-card", AvatarAssistantCard);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: "avatar-assistant-card",
    name: "Avatar assistant",
    description: "Avatar animé qui vous répond à voix haute et pilote la maison via Assist.",
    preview: true,
  });
  console.info(`%c AVATAR-ASSISTANT-CARD %c v${CARD_VERSION} `, "background:#31d0ff;color:#000", "");
}
