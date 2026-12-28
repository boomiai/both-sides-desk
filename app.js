/* Both Sides Desk — check claims in a video or podcast, quest #23942.
   Input is a pasted transcript/captions, or a short audio/video file transcribed
   with a free speech-to-text model. Claims are checked against Exa Search sources.
   No local fake verdicts or sources. */
(() => {
  "use strict";

  const CHAT_URL = "https://gen.pollinations.ai/v1/chat/completions";
  const TRANSCRIBE_URL = "https://gen.pollinations.ai/v1/audio/transcriptions";
  const EXA_URL = "https://gen.pollinations.ai/mcp/exa";
  const AUTH_URL = "https://enter.pollinations.ai/authorize";
  const SAVE_KEY = "both-sides-desk:v1";
  const MODEL_KEY = "both-sides-desk:model";
  const FRAGMENT_KEY = "both-sides-desk:fragment-key";
  const TIMEOUT_MS = 90000;
  const TRANSCRIBE_MODEL = "openai/whisper-large-v3";
  const SCOPES = "text,audio";

  // Verified against https://gen.pollinations.ai/v1/models on 2026-12-29: paid_only: false.
  const MODELS = [
    { id: "openai/gpt-5.4-nano", label: "GPT-5.4 Nano (default)" },
    { id: "openai/gpt-6-luna", label: "GPT-6 Luna" },
    { id: "deepseek/deepseek-v4.1-flash-1017", label: "DeepSeek V4.1 Flash" },
    { id: "z-ai/glm-5.3-flash", label: "GLM 5.3 Flash" },
    { id: "tencent/hy4-flash", label: "HY4 Flash" },
  ];

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function freshState() {
    return { transcript: "", sourceNote: "", claims: [], phase: "setup", fileName: "" };
  }
  function loadState() {
    try {
      const s = JSON.parse(localStorage.getItem(SAVE_KEY) || "null");
      if (s && typeof s.transcript === "string" && Array.isArray(s.claims)) return Object.assign(freshState(), s);
    } catch { /* ignore */ }
    return freshState();
  }
  function save() {
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(state)); } catch { /* ignore */ }
  }

  let state = loadState();
  let model = MODELS.some((m) => m.id === localStorage.getItem(MODEL_KEY)) ? localStorage.getItem(MODEL_KEY) : MODELS[0].id;
  let fragmentKey = null;
  let connectEl = null;
  let busy = false;
  let retryAction = null;
  let pendingFile = null;

  function readFragmentKey() {
    const hash = location.hash.startsWith("#") ? location.hash.slice(1) : "";
    if (!hash) {
      try { fragmentKey = sessionStorage.getItem(FRAGMENT_KEY); } catch { /* ignore */ }
      return;
    }
    const params = new URLSearchParams(hash);
    const key = params.get("api_key");
    if (key) {
      fragmentKey = key;
      try { sessionStorage.setItem(FRAGMENT_KEY, key); } catch { /* ignore */ }
      history.replaceState(null, "", location.pathname + location.search);
    } else if (params.get("error")) {
      history.replaceState(null, "", location.pathname + location.search);
      showBanner("Sign-in was not completed", "Pollinations returned: " + params.get("error") + ". You can try connecting again.", null);
    }
  }
  function apiKey() {
    const widgetKey = connectEl && typeof connectEl.apiKey === "string" ? connectEl.apiKey : null;
    return widgetKey || fragmentKey || null;
  }
  function authorizeUrl() {
    const redirect = location.origin + location.pathname;
    const p = new URLSearchParams({ redirect_uri: redirect, scope: "usage", models: SCOPES, budget: "1", expiry: "1" });
    return AUTH_URL + "?" + p.toString();
  }
  function disconnectFragment() {
    fragmentKey = null;
    try { sessionStorage.removeItem(FRAGMENT_KEY); } catch { /* ignore */ }
    render();
  }

  class ApiError extends Error {
    constructor(title, message) { super(message); this.title = title; }
  }

  function explainStatus(status, detail) {
    const suffix = detail ? " (" + String(detail).slice(0, 220) + ")" : "";
    if (status === 401) return new ApiError("Sign-in expired or invalid", "Pollinations rejected the key (401). Disconnect and connect again." + suffix);
    if (status === 402) return new ApiError("Not enough balance", "Your Pollinations balance or the budget you approved is used up (402). Top up or reconnect with a higher budget." + suffix);
    if (status === 403) return new ApiError("Request not allowed", "Pollinations refused this request (403). The key may not allow this model." + suffix);
    if (status === 429) return new ApiError("Too many requests", "Pollinations is rate-limiting requests (429). Wait a few seconds and retry." + suffix);
    if (status >= 500) return new ApiError("Pollinations server error", "The API returned " + status + ". Retry, or pick another model." + suffix);
    return new ApiError("Pollinations error " + status, "The request failed." + suffix);
  }
  async function readDetail(res) {
    try {
      const err = await res.json();
      return (err && (err.error?.message || err.message || err.detail)) || "";
    } catch { return ""; }
  }
  function extractJson(text) {
    if (typeof text !== "string") return null;
    let t = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
    try { return JSON.parse(t); } catch { /* locate */ }
    const start = t.indexOf("{");
    const end = t.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try { return JSON.parse(t.slice(start, end + 1)); } catch { /* give up */ }
    }
    return null;
  }

  async function callModel(messages, maxTokens) {
    const key = apiKey();
    if (!key) throw new ApiError("Not connected", "Connect your Pollinations account first. Your own balance or quest credit pays for each request.");
    const body = { model, messages, response_format: { type: "json_object" }, max_completion_tokens: maxTokens, reasoning_effort: "low" };
    const send = async (payload) => {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), TIMEOUT_MS);
      try {
        return await fetch(CHAT_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + key },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
      } catch (e) {
        if (e && e.name === "AbortError") throw new ApiError("Pollinations timed out", "The model did not answer in time.");
        throw new ApiError("Could not reach Pollinations", "Network error while calling gen.pollinations.ai. Check your connection and retry.");
      } finally { clearTimeout(t); }
    };
    let res = await send(body);
    if (res.status === 400) res = await send({ model, messages, max_tokens: maxTokens });
    if (!res.ok) throw explainStatus(res.status, await readDetail(res));
    let data;
    try { data = await res.json(); } catch { throw new ApiError("Unreadable response", "Pollinations returned something that is not JSON."); }
    const parsed = extractJson(data?.choices?.[0]?.message?.content);
    if (!parsed || typeof parsed !== "object") throw new ApiError("The reply was not usable", "The model did not return the expected JSON. Retry; your transcript is kept.");
    return parsed;
  }

  function encodeWav(buffer) {
    const rate = 16000;
    const channels = buffer.numberOfChannels;
    const length = buffer.length;
    const ratio = buffer.sampleRate / rate;
    const outLen = Math.max(1, Math.floor(length / ratio));
    const samples = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const src = Math.min(length - 1, Math.floor(i * ratio));
      let sum = 0;
      for (let c = 0; c < channels; c++) sum += buffer.getChannelData(c)[src] || 0;
      samples[i] = sum / channels;
    }
    const bytes = new ArrayBuffer(44 + samples.length * 2);
    const view = new DataView(bytes);
    const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
    writeStr(0, "RIFF");
    view.setUint32(4, 36 + samples.length * 2, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, "data");
    view.setUint32(40, samples.length * 2, true);
    let off = 44;
    for (let i = 0; i < samples.length; i++, off += 2) {
      const s = Math.max(-1, Math.min(1, samples[i]));
      view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
    }
    return new Blob([bytes], { type: "audio/wav" });
  }

  async function fileToWav(file) {
    const buf = await file.arrayBuffer();
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) throw new ApiError("This browser cannot read the clip", "Paste the transcript or captions instead.");
    const ctx = new Ctx();
    try {
      const audio = await ctx.decodeAudioData(buf.slice(0));
      if (audio.duration > 12 * 60) throw new ApiError("Clip is too long", "Use a clip under 12 minutes, or paste the transcript.");
      return encodeWav(audio);
    } catch (e) {
      if (e instanceof ApiError) throw e;
      throw new ApiError("Could not read audio from this file", "The browser could not decode the soundtrack. Paste the transcript or captions instead.");
    } finally {
      try { await ctx.close(); } catch { /* ignore */ }
    }
  }

  async function transcribe(file) {
    const key = apiKey();
    if (!key) throw new ApiError("Not connected", "Connect your Pollinations account first. Your own balance or quest credit pays for each request.");
    const wav = await fileToWav(file);
    const form = new FormData();
    form.append("file", wav, "clip.wav");
    form.append("model", TRANSCRIBE_MODEL);
    form.append("response_format", "json");
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let res;
    try {
      res = await fetch(TRANSCRIBE_URL, { method: "POST", headers: { Authorization: "Bearer " + key }, body: form, signal: controller.signal });
    } catch (e) {
      if (e && e.name === "AbortError") throw new ApiError("Transcription timed out", "The transcription model did not answer in time. You can paste the transcript instead.");
      throw new ApiError("Could not reach Pollinations", "Network error while transcribing. Retry, or paste the transcript.");
    } finally { clearTimeout(t); }
    if (!res.ok) throw explainStatus(res.status, await readDetail(res));
    const raw = await res.text();
    let text = "";
    try {
      const data = JSON.parse(raw);
      text = data.text || data.transcript || "";
      if (!text && Array.isArray(data.segments)) text = data.segments.map((s) => s.text || "").join(" ");
    } catch { text = raw; }
    text = String(text || "").trim();
    if (text.length < 20) throw new ApiError("Transcript was empty", "The transcription model returned too little text. Paste the transcript or captions instead.");
    return text;
  }

  function parseMcp(raw) {
    const text = String(raw || "").trim();
    if (!text) return null;
    if (text.startsWith("{") || text.startsWith("[")) {
      try { return JSON.parse(text); } catch { /* sse */ }
    }
    const chunks = [];
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith("data:")) chunks.push(line.slice(5).trim());
    }
    for (let i = chunks.length - 1; i >= 0; i--) {
      try { return JSON.parse(chunks[i]); } catch { /* next */ }
    }
    return null;
  }

  function sourcesFromMcp(payload) {
    const result = payload && (payload.result || payload);
    const content = result && result.content;
    let text = "";
    if (Array.isArray(content)) text = content.map((c) => c && c.text ? c.text : "").join("\n");
    else if (typeof result === "string") text = result;
    else if (result) text = JSON.stringify(result);
    const found = [];
    const re = /https?:\/\/[^\s)\]"'>]+/g;
    const lines = text.split(/\n+/);
    let lastTitle = "";
    for (const line of lines) {
      const urls = line.match(re) || [];
      if (!urls.length) {
        const maybe = line.replace(/^\s*(title|name)\s*:\s*/i, "").replace(/^[#*\-\d.\s]+/, "").trim();
        if (maybe) lastTitle = maybe;
        continue;
      }
      for (const url of urls) {
        const clean = url.replace(/[.,;]+$/, "");
        if (found.some((s) => s.url === clean)) continue;
        let title = line.replace(re, "").replace(/^\s*(url|link)\s*:\s*/i, "").replace(/^[#*\-\d.\s:]+/, "").trim();
        if (!title || /^url:?$/i.test(title)) title = lastTitle;
        if (!title) {
          try { title = new URL(clean).hostname; } catch { title = clean; }
        }
        found.push({ title: title.slice(0, 140), url: clean, snippet: line.slice(0, 280) });
        if (found.length >= 6) return found;
      }
    }
    return found;
  }

  async function searchSources(query) {
    const key = apiKey();
    if (!key) throw new ApiError("Not connected", "Connect your Pollinations account first.");
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), TIMEOUT_MS);
    let res;
    try {
      res = await fetch(EXA_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: "Bearer " + key,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "web_search_exa", arguments: { query, numResults: 5 } } }),
        signal: controller.signal,
      });
    } catch (e) {
      if (e && e.name === "AbortError") throw new ApiError("Search timed out", "Exa Search did not answer in time.");
      throw new ApiError("Could not reach search", "Network error while calling Exa Search through Pollinations.");
    } finally { clearTimeout(t); }
    if (!res.ok) throw explainStatus(res.status, await readDetail(res));
    const raw = await res.text();
    const payload = parseMcp(raw);
    if (!payload) throw new ApiError("Search reply was unreadable", "Exa Search returned something this app could not read.");
    if (payload.error) throw new ApiError("Search failed", String(payload.error.message || "Exa Search returned an error."));
    return sourcesFromMcp(payload);
  }

  const str = (v, fallback = "") => (typeof v === "string" && v.trim() ? v.trim() : fallback);

  async function extractClaims(transcript) {
    const out = await callModel([
      { role: "system", content: "You extract checkable factual claims from a video or podcast transcript. Ignore opinions, jokes and questions. Reply with JSON only." },
      { role: "user", content: "Transcript:\n" + transcript.slice(0, 12000) + "\n\nExtract up to 5 checkable factual claims, in the order spoken. Keep each claim as one sentence close to the speaker's words.\nReturn JSON: {\"claims\": [{\"claim\": \"...\", \"quote\": \"short quote from the transcript\"}]}" },
    ], 900);
    const claims = (Array.isArray(out.claims) ? out.claims : []).map((c) => ({
      claim: str(c && c.claim),
      quote: str(c && c.quote),
      verdict: "",
      explanation: "",
      support: [],
      contradict: [],
      sources: [],
    })).filter((c) => c.claim).slice(0, 5);
    if (!claims.length) throw new ApiError("No checkable claims found", "The model did not find a factual claim in this transcript. Try a longer passage.");
    return claims;
  }

  function matchSource(sources, ref) {
    const needle = String(ref || "").trim();
    if (!needle) return null;
    const byUrl = sources.find((s) => s.url === needle || needle.includes(s.url) || s.url.includes(needle));
    if (byUrl) return byUrl;
    const low = needle.toLowerCase();
    return sources.find((s) => s.title.toLowerCase() === low) || null;
  }

  async function judgeClaim(claim) {
    const sources = await searchSources(claim.claim);
    claim.sources = sources;
    if (!sources.length) {
      claim.verdict = "unverifiable";
      claim.explanation = "Search returned no sources for this claim, so it is left unverifiable.";
      claim.support = [];
      claim.contradict = [];
      return;
    }
    const listed = sources.map((s, i) => (i + 1) + ". " + s.title + " — " + s.url + "\n" + s.snippet).join("\n");
    const out = await callModel([
      { role: "system", content: "You compare one claim with web search results. Use only the supplied sources. Do not invent URLs. Classify each source as supporting, contradicting, or not about the claim. Reply with JSON only." },
      { role: "user", content: "Claim: " + claim.claim + "\n\nSources:\n" + listed + "\n\nReturn JSON: {\"verdict\": \"supported|contradicted|mixed|unverifiable\", \"explanation\": \"two sentences, based only on these sources\", \"supporting\": [\"url\"], \"contradicting\": [\"url\"]}" },
    ], 700);
    const verdict = str(out.verdict, "unverifiable").toLowerCase();
    claim.verdict = ["supported", "contradicted", "mixed", "unverifiable"].includes(verdict) ? verdict : "unverifiable";
    claim.explanation = str(out.explanation, "The sources did not settle this claim.");
    const take = (arr) => (Array.isArray(arr) ? arr : []).map((x) => matchSource(sources, typeof x === "string" ? x : x && (x.url || x.title))).filter(Boolean);
    claim.support = take(out.supporting);
    claim.contradict = take(out.contradicting);
  }

  async function runCheck() {
    if (!apiKey()) {
      showBanner("Not connected", "Connect your Pollinations account (top right) to check claims. Requests are paid from your own balance; quest credit works.", null);
      return;
    }
    const pasted = ($("#transcriptInput") ? $("#transcriptInput").value : state.transcript).trim();
    state.transcript = pasted;
    save();
    await run("Checking the claims…", async () => {
      if (pendingFile && !pasted) {
        setBusy(true, "Transcribing the clip…");
        state.transcript = await transcribe(pendingFile);
        state.sourceNote = "Transcribed from " + (pendingFile.name || "uploaded clip") + " with " + TRANSCRIBE_MODEL + ".";
        state.fileName = pendingFile.name || "";
        pendingFile = null;
        save();
      } else if (pasted) {
        state.sourceNote = "Pasted transcript or captions.";
      }
      if (state.transcript.trim().length < 40) throw new ApiError("Transcript is too short", "Paste a transcript or captions, or upload a short video or audio clip.");
      setBusy(true, "Finding checkable claims…");
      const claims = await extractClaims(state.transcript);
      for (let i = 0; i < claims.length; i++) {
        setBusy(true, "Searching sources for claim " + (i + 1) + " of " + claims.length + "…");
        await judgeClaim(claims[i]);
      }
      state.claims = claims;
      state.phase = "done";
      save();
    }, runCheck);
  }

  function setBusy(on, text) {
    busy = on;
    let el = document.querySelector(".loading");
    if (on) {
      if (!el) {
        el = document.createElement("div");
        el.className = "loading";
        el.setAttribute("role", "status");
        document.body.appendChild(el);
      }
      el.innerHTML = "<div class=\"loading-card\"><span class=\"spinner\" aria-hidden=\"true\"></span><p>" + esc(text) + "<small>Live from Pollinations</small></p></div>";
    } else if (el) el.remove();
  }
  function showBanner(title, msg, retry) {
    $("#bannerTitle").textContent = title;
    $("#bannerMsg").textContent = msg;
    retryAction = retry || null;
    $("#bannerRetry").hidden = !retry;
    $("#banner").hidden = false;
  }
  function hideBanner() { $("#banner").hidden = true; retryAction = null; }
  async function run(label, fn, retry) {
    if (busy) return;
    hideBanner();
    setBusy(true, label);
    try { await fn(); }
    catch (e) {
      const title = e instanceof ApiError ? e.title : "Something went wrong";
      const msg = e instanceof ApiError ? e.message : String(e && e.message ? e.message : e);
      showBanner(title, msg, retry);
      if (!(e instanceof ApiError)) console.error(e);
    } finally {
      setBusy(false);
      render();
    }
  }

  function sourceList(items, empty) {
    if (!items || !items.length) return "<p class=\"empty\">" + esc(empty) + "</p>";
    return "<ul>" + items.map((s) => "<li><a href=\"" + esc(s.url) + "\" target=\"_blank\" rel=\"noopener\">" + esc(s.title || s.url) + "</a></li>").join("") + "</ul>";
  }

  function renderBoard() {
    if (!state.claims.length) {
      return "<section class=\"board\"><h2>Claim desk</h2><p class=\"placeholder\">Paste a transcript or captions, or upload a short clip, then check the claims. Each claim is shown with the sources that support it beside the sources that contradict it.</p></section>";
    }
    const cards = state.claims.map((c) => {
      const v = c.verdict || "unverifiable";
      return "<article class=\"claim\"><div class=\"claim-top\"><h3>" + esc(c.claim) + "</h3><span class=\"stamp " + esc(v) + "\">" + esc(v) + "</span></div>" +
        (c.quote ? "<p class=\"why\">“" + esc(c.quote) + "”</p>" : "") +
        "<p class=\"why\">" + esc(c.explanation) + "</p>" +
        "<div class=\"sides\"><div class=\"side for\"><h4>For</h4>" + sourceList(c.support, "No supporting source in these results.") + "</div>" +
        "<div class=\"side against\"><h4>Against</h4>" + sourceList(c.contradict, "No contradicting source in these results.") + "</div></div></article>";
    }).join("");
    return "<section class=\"board\"><div class=\"board-head\"><h2>" + state.claims.length + " claims</h2><span>" + esc(state.sourceNote) + "</span></div>" + cards + "</section>";
  }

  function renderInput() {
    return "<aside class=\"panel\"><h2>Source</h2>" +
      "<label for=\"transcriptInput\">Transcript or captions</label>" +
      "<textarea id=\"transcriptInput\" maxlength=\"20000\" placeholder=\"Paste a transcript, or YouTube captions. Timestamps are fine.\">" + esc(state.transcript) + "</textarea>" +
      "<label for=\"clipFile\">Or upload a short video or audio clip</label>" +
      "<input id=\"clipFile\" type=\"file\" accept=\"audio/*,video/*\">" +
      "<p class=\"note\" id=\"fileNote\">" + esc(state.fileName ? "Selected: " + state.fileName : "The clip's sound is transcribed with openai/whisper-large-v3, which is not paid-only. If the browser cannot read the file, paste the transcript.") + "</p>" +
      "<div class=\"row\"><button class=\"btn btn-primary\" type=\"button\" id=\"checkBtn\">Check claims</button>" +
      "<button class=\"btn btn-ghost\" type=\"button\" id=\"clearBtn\">Clear</button>" +
      (fragmentKey && !(connectEl && connectEl.apiKey) ? "<button class=\"btn btn-ghost\" type=\"button\" id=\"disconnectFragment\">Disconnect</button>" : "") +
      "</div><p class=\"note\">This app does not watch the picture. It checks what was said, from the transcript, captions, or the clip's soundtrack.</p></aside>";
  }

  function render() {
    $("#desk").innerHTML = "<div class=\"layout\">" + renderInput() + renderBoard() + "</div>";
    bind();
  }

  function bind() {
    $("#transcriptInput")?.addEventListener("input", (e) => { state.transcript = e.target.value; save(); });
    $("#clipFile")?.addEventListener("change", (e) => {
      pendingFile = e.target.files && e.target.files[0] ? e.target.files[0] : null;
      state.fileName = pendingFile ? pendingFile.name : "";
      const note = $("#fileNote");
      if (note) note.textContent = pendingFile ? "Selected: " + pendingFile.name + ". Leave the transcript empty to transcribe this clip." : "";
    });
    $("#checkBtn")?.addEventListener("click", runCheck);
    $("#clearBtn")?.addEventListener("click", () => {
      state = freshState();
      pendingFile = null;
      save();
      hideBanner();
      render();
    });
    $("#disconnectFragment")?.addEventListener("click", disconnectFragment);
  }

  function init() {
    readFragmentKey();
    const sel = $("#modelSelect");
    sel.innerHTML = MODELS.map((m) => "<option value=\"" + m.id + "\"" + (m.id === model ? " selected" : "") + ">" + esc(m.label) + "</option>").join("");
    sel.addEventListener("change", () => {
      model = sel.value;
      try { localStorage.setItem(MODEL_KEY, model); } catch { /* ignore */ }
    });
    connectEl = document.querySelector("polli-connect");
    if (connectEl) connectEl.addEventListener("change", () => render());
    const fallback = $("#fallbackConnect");
    fallback.href = authorizeUrl();
    const checkWidget = () => {
      const defined = !!customElements.get("polli-connect");
      fallback.hidden = defined;
      if (connectEl) connectEl.hidden = !defined;
    };
    customElements.whenDefined("polli-connect").then(checkWidget);
    setTimeout(checkWidget, 6000);
    $("#bannerRetry").addEventListener("click", () => { const fn = retryAction; hideBanner(); if (fn) fn(); });
    $("#bannerDismiss").addEventListener("click", hideBanner);
    render();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
