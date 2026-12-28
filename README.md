[![Made with pollinations.ai](https://raw.githubusercontent.com/pollinations/pollinations/main/packages/ui/src/brand/badge-made-with.svg)](https://pollinations.ai/?ref=badge)

# Both Sides Desk

**Live demo:** https://boomiai.github.io/both-sides-desk/

Check the claims in a video or podcast. Paste a transcript or captions, or upload a short video or audio clip. The app finds up to five checkable claims, searches the web for sources, and shows each verdict with the sources that support the claim beside the sources that contradict it.

## Honest input

The default path does not watch the picture. On 2026-12-29 the live model list had no hosted video-input model with `paid_only: false`. The only non-paid-only model listing video input was the community model `community/immature-yt/alara-nova-1`, which is not used here. Instead:

- Paste a transcript or YouTube captions.
- Or upload a short video or audio file. The browser reads the soundtrack and sends it to `POST /v1/audio/transcriptions` with `openai/whisper-large-v3` (`paid_only: false`). If the browser cannot decode the file, the app asks you to paste the transcript.

## How a check works

1. Provide the transcript, captions, or clip.
2. A free text model extracts up to five factual claims.
3. Each claim is searched with Exa Search through Pollinations (`https://gen.pollinations.ai/mcp/exa`, `web_search_exa`). The quest notes that this search costs $0.007 and works with quest credit.
4. The text model compares the claim only with those search results and labels sources as supporting or contradicting.
5. Each card shows the verdict (supported, contradicted, mixed, or unverifiable), a short explanation, and two columns: For and Against.

There is no local fallback. If a request fails, a banner explains why and offers Retry.

## Pollinations

- **Sign-in:** `<polli-connect budget="1" expiry="1" models="text,audio" permissions="usage">`. Audio is included so an uploaded clip can be transcribed. If the widget cannot load, the authorize redirect uses the same `models=text,audio` scope. There is no API-key paste field.
- **Text models:** default `openai/gpt-5.4-nano`. Also `openai/gpt-6-luna`, `deepseek/deepseek-v4.1-flash-1017`, `z-ai/glm-5.3-flash`, and `tencent/hy4-flash`. All were `paid_only: false` on 2026-12-29.
- **Transcription:** `openai/whisper-large-v3`, `paid_only: false`.

Built for Pollinations quest [#23942 — Check the claims in a video](https://github.com/pollinations/pollinations/issues/23942).

## Run locally

No build step. Serve the folder over HTTP:

```bash
python3 -m http.server 8080
```

## Files

- `index.html`, `styles.css`, `app.js`, `screenshot.png`, `LICENSE` (MIT)
