/*
 * avatar-assistant-card
 * Carte Lovelace : un avatar animé qui écoute, répond à voix haute
 * (synchronisation des lèvres) et pilote Home Assistant via un pipeline Assist.
 *
 * Le pipeline Assist fait tout le travail côté HA :
 *   micro (STT) -> agent de conversation (OpenAI, Assist, ...) -> actions HA -> voix (TTS)
 * La carte se charge de l'avatar, du micro et de la lecture audio.
 */

const CARD_VERSION = "1.2.0";

const STATE_LABELS = {
  idle: "Je vous écoute quand vous voulez",
  listening: "J'écoute…",
  thinking: "Je réfléchis…",
  speaking: "",
  error: "Oups…",
};

// Petit AudioWorklet : renvoie des blocs PCM 16 bits mono au thread principal.
const RECORDER_WORKLET = `
class AvatarRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buf = new Int16Array(2048); // ~40 ms à 48 kHz : moins de messages WebSocket
    this.n = 0;
  }
  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (ch) {
      for (let i = 0; i < ch.length; i++) {
        const s = Math.max(-1, Math.min(1, ch[i]));
        this.buf[this.n++] = s < 0 ? s * 0x8000 : s * 0x7fff;
        if (this.n === this.buf.length) {
          this.port.postMessage(this.buf, [this.buf.buffer]);
          this.buf = new Int16Array(2048);
          this.n = 0;
        }
      }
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
    --c: var(--avatar-color, #31d0ff);
    display: flex; flex-direction: column; align-items: center;
    padding: 16px 16px 12px; gap: 8px;
    background:
      radial-gradient(circle at 50% 38%, color-mix(in srgb, var(--c) 22%, transparent), transparent 62%),
      var(--ha-card-background, var(--card-background-color, #111));
    transition: background 0.6s;
  }
  .wrap[data-state="listening"] { --c: var(--avatar-listen-color, #3ee08f); }
  .wrap[data-state="thinking"]  { --c: var(--avatar-think-color, #a679ff); }
  .wrap[data-state="error"]     { --c: var(--avatar-error-color, #ff5a6a); }
  .title { font-size: 1.1em; font-weight: 500; color: var(--primary-text-color); letter-spacing: .04em; }

  .stage { position: relative; width: min(100%, var(--avatar-size, 260px)); aspect-ratio: 1; cursor: pointer;
           -webkit-tap-highlight-color: transparent; }
  svg { width: 100%; height: 100%; overflow: visible; }

  /* Lévitation et respiration */
  .float { animation: float 6s ease-in-out infinite; transform-origin: 150px 160px; }
  @keyframes float { 0%,100% { transform: translateY(0) } 50% { transform: translateY(-7px) } }
  .breath { animation: breath 4s ease-in-out infinite; transform-origin: 150px 170px; }
  @keyframes breath { 0%,100% { transform: scale(1) } 50% { transform: scale(1.015) } }

  .ring { fill: none; stroke: var(--c); transition: stroke .5s; }
  .halo { opacity: .35; stroke-dasharray: 18 14; transform-origin: 150px 155px; animation: spin 18s linear infinite; }
  .wrap[data-state="thinking"] .halo { opacity: .9; animation-duration: 2.2s; stroke-dasharray: 40 22; }
  @keyframes spin { to { transform: rotate(360deg) } }

  .ripple { opacity: 0; transform-origin: 150px 155px; }
  .vu { fill: var(--c); opacity: 0; transition: opacity .3s; }
  .wrap[data-state="listening"] .vu { opacity: .18; }
  .wrap[data-state="listening"] .ripple { animation: ripple 1.8s ease-out infinite; }
  .wrap[data-state="listening"] .ripple.r2 { animation-delay: .6s; }
  .wrap[data-state="listening"] .ripple.r3 { animation-delay: 1.2s; }
  @keyframes ripple { 0% { opacity: .8; transform: scale(.75) } 100% { opacity: 0; transform: scale(1.25) } }

  .head { fill: url(#headGrad); stroke: color-mix(in srgb, var(--c) 55%, #fff 10%); stroke-width: 2.5; transition: stroke .5s; }
  .visor { fill: #07131c; stroke: color-mix(in srgb, var(--c) 40%, transparent); stroke-width: 1.5; }
  .glow { fill: var(--c); transition: fill .5s; filter: url(#glow); }
  .eye { transition: fill .5s; }
  .eyes { transition: transform .25s ease-out; }
  .lids { transform-origin: 150px 140px; }
  .antenna-tip { animation: pulse 2.4s ease-in-out infinite; }
  .wrap[data-state="listening"] .antenna-tip { animation-duration: .8s; }
  .wrap[data-state="thinking"] .antenna-tip { animation-duration: .45s; }
  @keyframes pulse { 0%,100% { opacity: .55 } 50% { opacity: 1 } }
  .cheek { fill: #ff7aa8; opacity: .0; transition: opacity .6s; }
  .wrap[data-state="speaking"] .cheek, .wrap[data-state="idle"].happy .cheek { opacity: .35; }
  .dots circle { fill: var(--c); opacity: 0; }
  .wrap[data-state="thinking"] .dots circle { animation: dot 1.2s ease-in-out infinite; }
  .wrap[data-state="thinking"] .dots circle:nth-child(2) { animation-delay: .2s; }
  .wrap[data-state="thinking"] .dots circle:nth-child(3) { animation-delay: .4s; }
  @keyframes dot { 0%,100% { opacity: .15; transform: translateY(0) } 50% { opacity: 1; transform: translateY(-5px) } }
  .mouth { fill: #04090d; stroke: var(--c); stroke-width: 2.5; stroke-linejoin: round; transition: stroke .5s; }

  .bubble {
    min-height: 1.4em; max-width: 100%; text-align: center; color: var(--primary-text-color);
    font-size: 1.02em; line-height: 1.4; padding: 0 8px; white-space: pre-wrap; overflow-wrap: anywhere;
  }
  .you { color: var(--secondary-text-color); font-size: .88em; font-style: italic; min-height: 1.2em; text-align: center; }
  .chips { display: flex; flex-wrap: wrap; gap: 6px; justify-content: center; }
  .chip { font-size: .78em; padding: 3px 9px; border-radius: 12px;
          background: color-mix(in srgb, var(--c) 20%, transparent); color: var(--primary-text-color); }
  .chip.ko { background: color-mix(in srgb, #ff5a6a 25%, transparent); }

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

const AVATAR_SVG = `
<svg viewBox="0 0 300 300" role="img" aria-label="Avatar de l'assistant">
  <defs>
    <radialGradient id="headGrad" cx="50%" cy="35%" r="70%">
      <stop offset="0%" stop-color="#2b3a4a"/>
      <stop offset="100%" stop-color="#121a24"/>
    </radialGradient>
    <filter id="glow" x="-50%" y="-50%" width="200%" height="200%">
      <feGaussianBlur stdDeviation="3.2" result="b"/>
      <feMerge><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>
  </defs>

  <circle class="ring ripple r1" cx="150" cy="155" r="128" stroke-width="3"/>
  <circle class="ring ripple r2" cx="150" cy="155" r="128" stroke-width="3"/>
  <circle class="ring ripple r3" cx="150" cy="155" r="128" stroke-width="3"/>
  <circle class="ring halo" cx="150" cy="155" r="134" stroke-width="3"/>
  <circle class="vu" id="vu" cx="150" cy="155" r="100"/>

  <g class="float">
    <g class="breath">
      <!-- antenne -->
      <line x1="150" y1="58" x2="150" y2="30" stroke="#5b6b7c" stroke-width="4" stroke-linecap="round"/>
      <circle class="glow antenna-tip" cx="150" cy="24" r="8"/>
      <!-- oreilles -->
      <rect x="40" y="128" width="22" height="54" rx="10" fill="#1b2633" stroke="#3a4a5a" stroke-width="2"/>
      <rect x="238" y="128" width="22" height="54" rx="10" fill="#1b2633" stroke="#3a4a5a" stroke-width="2"/>
      <rect class="glow" x="46" y="146" width="10" height="18" rx="5" opacity=".7"/>
      <rect class="glow" x="244" y="146" width="10" height="18" rx="5" opacity=".7"/>
      <!-- tête -->
      <rect class="head" x="58" y="58" width="184" height="196" rx="78"/>
      <!-- visière -->
      <rect class="visor" x="78" y="96" width="144" height="128" rx="56"/>
      <!-- yeux -->
      <g class="eyes">
        <g class="lids">
          <ellipse class="glow eye" id="eyeL" cx="122" cy="140" rx="13" ry="17"/>
          <ellipse class="glow eye" id="eyeR" cx="178" cy="140" rx="13" ry="17"/>
        </g>
        <circle cx="126" cy="133" r="4" fill="#fff" opacity=".8"/>
        <circle cx="182" cy="133" r="4" fill="#fff" opacity=".8"/>
      </g>
      <!-- joues -->
      <ellipse class="cheek" cx="100" cy="176" rx="11" ry="6"/>
      <ellipse class="cheek" cx="200" cy="176" rx="11" ry="6"/>
      <!-- bouche -->
      <path class="mouth" id="mouth" d=""/>
      <!-- points de réflexion -->
      <g class="dots">
        <circle cx="136" cy="238" r="4"/><circle cx="150" cy="238" r="4"/><circle cx="164" cy="238" r="4"/>
      </g>
    </g>
  </g>
</svg>`;

const ICON_MIC = `<svg viewBox="0 0 24 24"><path d="M12 14a3 3 0 0 0 3-3V5a3 3 0 0 0-6 0v6a3 3 0 0 0 3 3Zm5-3a5 5 0 0 1-10 0H5a7 7 0 0 0 6 6.92V21h2v-3.08A7 7 0 0 0 19 11h-2Z"/></svg>`;
const ICON_STOP = `<svg viewBox="0 0 24 24"><path d="M7 7h10v10H7z"/></svg>`;
const ICON_SEND = `<svg viewBox="0 0 24 24"><path d="M3 20.5 21 12 3 3.5v6.6L15 12 3 13.9z"/></svg>`;

class AvatarAssistantCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._state = "idle";
    this._conversationId = null;
    this._mouth = { open: 0, wide: 0.5 }; // valeurs lissées
    this._look = { x: 0, y: 0 };
    this._nextBlink = performance.now() + 2500;
    this._blinkUntil = 0;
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
      ...config,
    };
    if (!this.shadowRoot.querySelector(".wrap")) this._build();
    this.shadowRoot.querySelector(".title").textContent = this._config.name;
    if (this._config.color) this._wrap.style.setProperty("--avatar-color", this._config.color);
    this._form.style.display = this._config.show_text_input ? "" : "none";
    if (this._config.greeting && !this._spoken) this._setBubble(this._config.greeting);
  }

  set hass(hass) {
    this._hass = hass;
  }

  getCardSize() {
    return 6;
  }

  connectedCallback() {
    if (!this._raf) this._raf = requestAnimationFrame((t) => this._tick(t));
  }

  disconnectedCallback() {
    cancelAnimationFrame(this._raf);
    this._raf = null;
    this._stopAll();
  }

  // ---------- Construction du DOM ----------
  _build() {
    this.shadowRoot.innerHTML = `
      <style>${STYLE}</style>
      <ha-card>
        <div class="wrap" data-state="idle">
          <div class="title"></div>
          <div class="stage" title="Touchez pour parler">${AVATAR_SVG}</div>
          <div class="you"></div>
          <div class="bubble" aria-live="polite"></div>
          <div class="chips"></div>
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
    this._hint = $(".hint");
    this._form = $("form");
    this._input = $("input");
    this._micBtn = $("button.mic");
    this._mouthEl = $("#mouth");
    this._eyesEl = $(".eyes");
    this._eyeL = $("#eyeL");
    this._eyeR = $("#eyeR");
    this._vuEl = $("#vu");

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
    // Les yeux suivent le pointeur
    this.shadowRoot.addEventListener("pointermove", (ev) => {
      const r = $(".stage").getBoundingClientRect();
      this._look.x = Math.max(-1, Math.min(1, (ev.clientX - (r.left + r.width / 2)) / (r.width / 1.5)));
      this._look.y = Math.max(-1, Math.min(1, (ev.clientY - (r.top + r.height / 2)) / (r.height / 1.5)));
    });
    this.shadowRoot.addEventListener("pointerleave", () => (this._look = { x: 0, y: 0 }));
    this._setState("idle");
  }

  // ---------- États ----------
  _setState(state, label) {
    this._state = state;
    this._wrap.dataset.state = state;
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
    this._bubble.textContent = text || "";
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
        this._chips.appendChild(c);
      });
    add(data.success, false);
    add(data.failed, true);
    return offline;
  }

  // ---------- Boucle d'animation ----------
  _tick(t) {
    this._raf = requestAnimationFrame((tt) => this._tick(tt));
    if (!this._mouthEl) return;

    // Lèvres : amplitude et "forme" mesurées sur la voix en cours de lecture
    let targetOpen = 0;
    let targetWide = 0.5;
    if (this._state === "speaking" && this._analysing) {
      const buf = this._freqBuf;
      this._analyser.getByteFrequencyData(buf);
      // Énergie dans la bande de la voix (~150 Hz – 4 kHz)
      const binHz = this._audioCtx.sampleRate / 2 / buf.length;
      const lo = Math.floor(150 / binHz);
      const mid = Math.floor(1000 / binHz);
      const hi = Math.floor(4000 / binHz);
      let low = 0, high = 0;
      for (let i = lo; i < mid; i++) low += buf[i];
      for (let i = mid; i < hi; i++) high += buf[i];
      low /= (mid - lo) * 255;
      high /= (hi - mid) * 255;
      const energy = low * 0.7 + high * 0.6;
      targetOpen = Math.max(0, Math.min(1, (energy - 0.06) * 3.2));
      // Plus d'aigus => bouche plus étirée ("i", "é") ; plus de graves => plus ronde ("o", "ou")
      targetWide = Math.max(0, Math.min(1, 0.35 + (high - low * 0.6) * 2.2));
    } else if (this._state === "speaking") {
      // Pas d'analyse possible : mouvement de parole simulé
      targetOpen = 0.35 + 0.35 * Math.abs(Math.sin(t / 95)) * Math.abs(Math.sin(t / 233));
    } else if (this._state === "thinking") {
      targetOpen = 0.05;
      targetWide = 0.2;
    } else if (this._state === "listening") {
      targetOpen = 0.12;
      targetWide = 0.3;
    }
    const k = targetOpen > this._mouth.open ? 0.55 : 0.25; // ouverture rapide, fermeture plus douce
    this._mouth.open += (targetOpen - this._mouth.open) * k;
    this._mouth.wide += (targetWide - this._mouth.wide) * 0.2;
    this._drawMouth();

    // Regard
    let lx = this._look.x, ly = this._look.y;
    if (this._state === "thinking") {
      lx = 0.6 * Math.cos(t / 400);
      ly = -0.6 + 0.2 * Math.sin(t / 400);
    } else if (this._state === "listening") {
      ly = Math.min(ly, -0.15);
    }
    this._eyesEl.setAttribute("transform", `translate(${(lx * 9).toFixed(2)} ${(ly * 7).toFixed(2)})`);

    // Clignement des yeux
    if (t > this._nextBlink) {
      this._blinkUntil = t + 140;
      this._nextBlink = t + 2200 + Math.random() * 3800;
    }
    let ry = 17;
    if (t < this._blinkUntil) ry = 2;
    else if (this._state === "speaking") ry = 15 + 2 * Math.sin(t / 300);
    else if (this._state === "listening") ry = 19;
    this._eyeL.setAttribute("ry", ry);
    this._eyeR.setAttribute("ry", ry);

    // Vu-mètre du micro : grossit quand on parle
    this._micLevel = (this._micLevel || 0) * 0.9;
    this._vuEl.setAttribute("r", (100 + Math.min(1, this._micLevel) * 34).toFixed(1));
  }

  _drawMouth() {
    const o = this._mouth.open;
    const w = 22 + this._mouth.wide * 16 - o * 4; // demi-largeur
    const cx = 150, cy = 188;
    const smile = this._state === "error" ? -5 : 5;
    if (o < 0.04) {
      // bouche fermée : un sourire
      this._mouthEl.setAttribute(
        "d",
        `M ${cx - w} ${cy} Q ${cx} ${cy + smile * 2.2} ${cx + w} ${cy} Q ${cx} ${cy + smile * 2.2 + 3} ${cx - w} ${cy} Z`
      );
      return;
    }
    const top = cy - 2 - o * 6;
    const bottom = cy + 4 + o * 22;
    this._mouthEl.setAttribute(
      "d",
      `M ${cx - w} ${cy} Q ${cx} ${top} ${cx + w} ${cy} Q ${cx + w * 0.9} ${bottom} ${cx} ${bottom} Q ${cx - w * 0.9} ${bottom} ${cx - w} ${cy} Z`
    );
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
      this._analysing = false; // la bouche utilisera l'animation simulée
      audio.onended = () => resolve(true);
      audio.onerror = () => resolve(false);
      audio.play().catch(() => resolve(false));
    });
  }

  // Rejoue une réponse que le navigateur avait bloquée (appelé depuis un toucher).
  async _replay() {
    const url = this._blockedUrl;
    this._blockedUrl = null;
    this._ensureAudioCtx();
    this._setState("speaking");
    const ok = await this._play(url);
    if (this._state === "speaking") this._setState("idle", ok ? undefined : "🔇 Le son est bloqué par l'appareil");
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

  async _startMic() {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error(
        "Micro indisponible : ouvrez Home Assistant en HTTPS (ou via l'app mobile) pour utiliser la voix. Vous pouvez écrire en attendant."
      );
    }
    const ctx = this._ensureAudioCtx();
    this._micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
    if (!AvatarAssistantCard._workletUrl) {
      AvatarAssistantCard._workletUrl = URL.createObjectURL(new Blob([RECORDER_WORKLET], { type: "text/javascript" }));
    }
    if (!this._workletLoaded) {
      await ctx.audioWorklet.addModule(AvatarAssistantCard._workletUrl);
      this._workletLoaded = true;
    }
    if (ctx.state !== "running") await ctx.resume();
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
    return ctx.sampleRate;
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

  // ---------- Pipeline Assist ----------
  _toggleListen() {
    if (this._state === "listening") {
      this._endAudioStream();
      this._setState("thinking");
      return;
    }
    if (this._state === "speaking" || this._state === "thinking") {
      this._stopAll();
      this._setState("idle");
      return;
    }
    this._listen();
  }

  async _listen() {
    this._stopAll();
    this._blockedUrl = null;
    this._you.textContent = "";
    this._setBubble("");
    this._setChips(null);
    let sampleRate;
    try {
      sampleRate = await this._startMic();
    } catch (e) {
      this._showError(e.name === "NotAllowedError" ? "Accès au micro refusé." : e.message);
      return;
    }
    this._setState("listening");
    const pending = []; // audio capté avant que HA ne donne l'identifiant
    const mic = { chunks: 0, peak: 0 };
    this._recorder.port.onmessage = (ev) => {
      const run = this._run;
      if (!run || run.audioEnded) return;
      const samples = ev.data;
      let sum = 0;
      for (let i = 0; i < samples.length; i += 4) sum += (samples[i] / 32768) ** 2;
      const rms = Math.sqrt(sum / Math.ceil(samples.length / 4));
      mic.chunks++;
      mic.peak = Math.max(mic.peak, rms);
      this._micLevel = Math.max(this._micLevel || 0, rms * 8);
      const pcm = new Uint8Array(samples.buffer);
      if (run.handlerId == null) {
        pending.push(pcm);
        return;
      }
      while (pending.length) this._sendChunk(run.handlerId, pending.shift());
      this._sendChunk(run.handlerId, pcm);
    };
    this._startRun({ start_stage: "stt", input: { sample_rate: sampleRate } });
    this._mic = mic;
    // Diagnostic : prévenir si le micro n'envoie rien ou seulement du silence
    clearTimeout(this._micCheck);
    this._micCheck = setTimeout(() => {
      if (this._state !== "listening") return;
      if (!mic.chunks) this._hint.textContent = "⚠ Le micro n'envoie aucun son";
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
      case "stt-vad-end":
        // Fin de phrase détectée par HA : on coupe le micro.
        this._endAudioStream();
        this._setState("thinking");
        break;
      case "stt-end":
        this._endAudioStream();
        this._you.textContent = d.stt_output?.text ? `« ${d.stt_output.text} »` : "";
        this._setState("thinking");
        break;
      case "intent-progress":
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
        const offline = this._setChips(resp.data);
        if (offline.length) {
          this._setBubble(
            `${speech || ""}\n⚠ En réalité, ${offline.join(", ")} ne répond pas (appareil hors ligne) : rien n'a changé.`
          );
        }
        this._wrap.classList.toggle("happy", resp.response_type === "action_done" && !offline.length);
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
      this._setState("idle", "🔇 Touchez l'avatar pour entendre la réponse");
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
    this._setState("error");
    clearTimeout(this._errTimer);
    this._errTimer = setTimeout(() => this._state === "error" && this._setState("idle"), 4000);
  }

  _stopAll() {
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
