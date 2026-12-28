# Latency

This page explains where caption delay comes from, how to measure it and which settings reduce it.

**Short answer:** original-language captions appear about 3 seconds after the speaker says the words, and translations about 4.5–6 seconds after. Nearly all of that time is spent inside the speech model. The computer that runs the server makes no measurable difference, whether it's a Mac, Linux or Windows machine. That's with Gemini; in [local mode](#in-local-mode) the computer runs the models, so it matters.

Since 0.9, with Transcribe Live (the default speech model), phones show the words as they're spoken: the first ones about 1 s after the speaker says them (0.9–1.1 s on the bundled English and Spanish talks). The figures below are from before that change and time the finished sentence. `USE_INTERIM=0` goes back to whole sentences.

## Measured numbers

Real Gemini sessions, conference talks as input, server on a MacBook in Argentina, September 2026 (an October 2026 rehearsal with streaming translation, 3 rooms and 150 phones, measured 2.3–3.2 s for the original and 3–5 s for translations):

| Track | Typical delay |
|---|---|
| Original language (speech → first caption words) | about 3.2 s |
| Translation, `text` mode (speech → first translated words) | about 4.6–5.7 s |
| Translation, `live` mode (Live Translate's own translation) | Starts close to the original, then **drifts later** on long, fast talks. This is why `text` is the default. |

**30 rooms at once** (`npm run multi -- --rooms 30`, real Gemini, 30 recorded conference talks streamed from YouTube in real time, one server on a MacBook Pro, 25 September 2026):

| Metric (dashboard: speech onset → first caption) | p50 | p90 |
|---|---|---|
| Original language | 1.2 s | 2.7 s |
| Translation (`text` mode) | 1.8 s | 3.5 s |

| Resource | Value |
|---|---|
| Rooms streaming | 29 of 30 (one video refused by YouTube with HTTP 403) |
| Languages detected automatically | Spanish 27, English 1, Portuguese 1 |
| Server process | about 20 % of one CPU core, 151 MB RAM, event-loop lag p99 1.5 ms |
| Gemini cost | US$ 2.38 for the whole run (about US$ 1.2 per minute for 30 rooms) |

Latency did not degrade with 30 simultaneous rooms. The onset-based metric can read lower than the single-room figures above during continuous speech, because the first caption after a short pause may still belong to the previous sentence; treat about 2–3 s behind the speaker as the realistic figure for the original language.

The dashboard shows these per room as a moving average. Measure your own setup with `npm run multi` (see [Measure it yourself](#measure-it-yourself)).

**The room's sound on phones** (assistive listening) doesn't go through the AI: about 0.24 s from the room's microphone to the phone's speaker, measured in a browser ([accessibility](accessibility.md#delay-end-to-end)).

## Where the time goes

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/diagrams/latency-dark.png" />
  <img src="images/diagrams/latency-light.png" alt="Where the time goes: original captions arrive about 3 s after the words, almost all of it Gemini recognition; translations about 4.5–6 s, after the sentence ends and Flash-Lite translates it." />
</picture>

<details><summary>Text version of this diagram</summary>

```mermaid
flowchart LR
  A[Speaker] -->|~0 ms| B[Sound desk]
  B -->|100 ms chunk| C[Venue PC capture]
  C -->|10-150 ms network| D[Server]
  D -->|<5 ms relay| E[Gemini Live]
  E -->|~2-3 s recognition| F[Original caption]
  F -->|10-150 ms| G[Screens and phones]
  F -->|sentence end or 1.5 s partial, plus 0.4-1 s| H[Flash-Lite translation]
  H --> G
```

</details>

| Stage | Typical | Controlled by |
|---|---|---|
| Audio capture and 100 ms chunking | 100 ms | Fixed. It's the chunk size the Live API recommends. |
| Venue → server network | 10–150 ms | Topology and network quality. Wired beats Wi-Fi. |
| Stream pull instead (OBS/vMix → RTMP/SRT → ffmpeg) | under 0.1 s once running | Measured with an encoder pushing to `rtmp://0.0.0.0:1935/live/<key>`: ffmpeg hands audio to the server as it arrives. The first connection spends up to a few seconds probing the stream, once. |
| Server processing (relay, silence gate, fan-out) | < 5 ms | The event-loop lag on the dashboard shows it. It stays near zero. |
| Server → Gemini network | 20–200 ms | Distance to Google's edge |
| **Speech recognition inside the model** | **2–3 s** | The model. It waits for enough context to commit to words. |
| Translation | Waits for the sentence to end (or a provisional update every `MT_PARTIAL_MS`, in the languages someone is reading), plus 0.4–1 s per request | `MT_PARTIAL_MS`, sentence length, provider load |
| Server → viewers | 10–150 ms | Viewer network |

The model's recognition time is about 80% of the total. That's why hardware and operating system don't matter here. The server's CPU sits under a few percent per room.

### How 3 seconds compares

Human live captioning isn't instant either. A stenographer or respeaker has to hear a phrase before typing it. Ofcom measured UK live TV subtitles at [5.6 seconds behind speech on average](https://limpingchicken.com/2014/04/30/deaf-news-ofcom-study-reveals-average-5-6-second-delay-in-live-subtitles-nearly-double-recommended-delay/), against a 3-second target. OpenCaptions' original-language captions sit at about that target, and every caption language runs in parallel.

What viewers notice most is not the absolute delay but whether the text moves. Words in progress appear as they're recognized (each new word fades in, then settles), so the screen never looks frozen while a sentence is spoken.

### In local mode

With [local mode](local.md), the speech model runs on your machine, so its speed sets the delay. Whisper isn't a streaming model: OpenCaptions re-transcribes the sentence in progress about once a second and commits the words that two passes in a row agree on. Committed words therefore trail the speaker by roughly two passes plus the step between them.

| Machine (bundled speech server, CPU only) | Whisper | First provisional words | Committed words behind the speaker |
|---|---|---|---|
| Apple Silicon, 4 cores in a Linux VM | small | 1.5–1.7 s | about 4–5 s |
| Apple Silicon, 4 cores in a Linux VM | base | 2.2 s | about 2 s (but many errors in Spanish) |
| Cloud VM, 2 x86 vCPUs | base | 2.4 s | about 4.5 s |

To lower it: a GPU or Apple's Neural Engine (whisper.cpp or WhisperKit), a smaller model, or fewer rooms per speech server. `LOCAL_STEP_MS` trades provisional-word freshness for load. Full numbers and settings: [Local mode](local.md#measured-results).

## Which speech model

In `text` mode (the default) each room keeps one Gemini Live session open, and the app only uses what it hears in the original language: captions in other languages come from a separate text translation. Two models can do that job:

| | **Transcribe Live** (default since 0.6) | **Live Translate** |
|---|---|---|
| Model | `gemini-transcribe-live-1` | `gemini-3.5-live-translate-preview` (`GEMINI_MODEL`) |
| Cost per room-hour of speech | about **US$ 0.38** (US$ 0.0038 per minute of audio in, about US$ 0.0026 of text out) | about US$ 2.21 (it also speaks a translation) |
| Translated voice in headphones (🎧) | no | yes, in the first caption language |
| A speaker who switches language mid-talk | shown as spoken; the app tells the language from the words, so an answer of one or two unusual words can keep the previous language | shown as spoken |
| Captions while text translation is rate-limited | that language waits | Live Translate's own translation fills in for the first language |

Prices from Google's pricing page of 9 October 2026. Both take the same glossary and language hint. Transcribe Live connections last about 10 minutes; the app opens a fresh one each time and holds the audio meanwhile. `live` and `hybrid` rooms always use Live Translate: they need its voice.

**Newer models.** Google released a successor to each in December 2026. Transcribe Live 1 is the default; Gemini 4 Live Translate isn't.

| | `TRANSCRIBE_MODEL=gemini-transcribe-live-1` | `GEMINI_MODEL=gemini-4-live-translate` |
|---|---|---|
| Replaces | `gemini-3.5-transcribe-live` | `gemini-3.5-live-translate-preview` |
| Cost per room-hour of speech | about US$ 0.38 (US$ 0.0038 per minute in, 0.0026 out) | the same, about US$ 2.21 |
| What Google says | a drop-in upgrade, faster at the end of a turn, better with noise | first translation in under 2 s, sessions of up to 60 minutes |
| Different here | `TRANSCRIPTION_MODE=SMART` is ignored: this model then repeats the whole talk at every turn | |

If Google refuses the new model, or it keeps failing or hears nothing while people talk, the room goes on with the 3.5 one until its session closes, and the room's log says "refused or unavailable". Prices from Google's pricing page of 26 December 2026. To go back to the one before: `TRANSCRIBE_MODEL=gemini-3.5-transcribe-live`. Compare them with your key: `npm run compare-transcribe -- --new`.

**Two people, two languages** (26 December 2026, real API, Spanish and English computer voices, 1 to 3 runs each):

| | Before 1.2 (3.5 Transcribe Live) | 1.2 with 3.5 Transcribe Live | 1.2 with Transcribe Live 1 (default) | 1.2 with Gemini 4 Live Translate |
|---|---|---|---|---|
| Talking over each other: words never heard | 52 % | 52 % | **18 %** | 11 % |
| Talking over each other: words in the wrong language | 0 % | 0 % | 0 % | 2–6 % |
| Rapid turns: words never heard | 0–2 % | 0–2 % | **0 %** | 6 % |
| Rapid turns: words in the wrong language | 17–25 % | 2 % | **2 %** | 9–12 % |
| Interview: words in the wrong language | 0–8 % | 0 % | **0 %** | not measured |
| Cost per room-hour of speech | US$ 0.54 | US$ 0.54 | **US$ 0.38** | US$ 2.21 |

Gemini 4 Live Translate hears a little more when voices overlap, but loses words in quick turns and mixes the languages more, at almost six times the price: that's why it isn't the default. These are three short scripted conversations; real voices, microphones and room noise will give other numbers.

Transcribe Live 1 names the language of each piece, but sometimes one for two people's sentences, or a language nobody speaks: the app checks it against the words.

To choose, open the dashboard's **Settings → AI → Speech model**: **Captions only** (Transcribe Live) or **Captions + translated voice** (Live Translate). Running rooms reconnect with it at once (captions pause a few seconds; the dashboard asks first while a room is live), the choice is kept in `data/setup.json` and **History** can undo it. Or fix it in `.env`, and the dashboard then shows it without letting anyone change it:

```bash
TRANSCRIBE_MODEL=off
```

`off` means Live Translate; a model name means that transcription model.

**Measured** (`npm run compare-transcribe`, the three bundled talks, 9 October 2026), Transcribe Live next to Live Translate:

| | Live Translate | Transcribe Live |
|---|---|---|
| Words wrong (English / Spanish sample) | 0–1.1 % / 0 % | 0.6–2.2 % / 0 %: one real slip ("listen" for "listened"), the rest were missing spaces, now fixed |
| Speech → first provisional words | 2.8–3.3 s | **1.2–1.3 s** |
| Speech → finished text (median) | 3.2–3.3 s | 2.9–3.3 s (p90 9.5 s on the talk with long sentences) |
| Language of each piece of speech | yes | **no**: the app tells it from the words, adding up what each one says (`src/langid.js`), so the speaker's own language is shown as spoken, not translated into itself |
| Usage reported in the session | yes, but it doesn't add up to the bill | none: check Google's billing page |

On its own, Transcribe Live waits for a long silence before finishing text (23 s and 48 s on the samples, whose pauses are 0.3–0.6 s), and it ignores `VAD_SILENCE_MS`. So the app tells it when the speaker stops, after 0.3 s of quiet (`VAD_SILENCE_MS` if set), which is how Google says to make it finish text at once ("hybrid VAD"). That brought finished text down to Live Translate's delay.

**When to pick Live Translate:** someone needs the translated voice in headphones, or speakers often switch language mid-talk.

## Tuning

Try one change at a time and compare the dashboard latency over a few minutes of real speech.

| Setting | Effect on latency | Cost / risk | Recommendation |
|---|---|---|---|
| `MT_STREAM` (on by default) | When a sentence ends, its translation streams into the caption as Gemini writes it. Measured on Gemini 3.5 Flash-Lite, 10 sentences, 2 runs (October 2026): first translated words after a median **0.61 s** instead of 0.69 s for the whole answer, and an average of **0.61 s** instead of 0.83 s, because it cuts the slow responses most. | None: same requests, same cost. The caption never shrinks: streamed text replaces the provisional translation only once it's at least as long. | Leave it on. `MT_STREAM=0` waits for the whole answer. Local mode doesn't stream yet. |
| `MT_PARTIAL_MS=1000` (default 1500) | Provisional translations appear about 0.5 s sooner on long sentences | About 50% more translation requests (roughly +US$ 0.2 per talk-hour per language). Can hit rate limits on low tiers. | Good trade on a paid tier |
| Pin the room's `source` language (`"en"` instead of `"auto"`) | First words of a talk arrive sooner and more reliably. The model doesn't need to detect the language. | None, if you know the talk language | **Do it** whenever the schedule tells you the language |
| `VAD_SILENCE_MS=300` | The model closes turns sooner after pauses, so captions finalize sooner | May split sentences at hesitations | Try it for fast, dense speakers |
| Clean audio feed from the desk, not a room microphone | The model commits to words sooner with fewer corrections | None | **Do it** |
| Wired Ethernet for venue PCs | Removes Wi-Fi jitter spikes of 100 ms to several seconds | None | **Do it** |
| `TRANSCRIPTION_MODE=SMART` | Removes filler words. Shorter captions, easier to read. | Not strictly verbatim | Optional |
| `TRANSLATION_MODE=live` | Lower initial delay for translation, but it drifts on long talks | More sessions when you have several languages | Only for short, slow talks |
| Show original and translation together (dual view) | Doesn't change latency, but viewers can follow the original while the translation catches up | None | The projector does this by default |

**Settings that don't help:**

- A faster CPU, more RAM, or a different operating system (with Gemini; in local mode a faster machine does help).
- Moving the server into a US region. That saves at most about 100 ms towards Gemini but adds the same towards viewers in Latin America.
- Smaller audio chunks. They save tens of milliseconds and cost more messages.

## Measure it yourself

- **One room:** `npm run check` prints time-to-first-text for a 25-second sample. In local mode, `npm run local -- --check` prints word error rate and how far the captions trail the speaker.
- **Live Translate vs Transcribe Live:** `npm run compare-transcribe` plays the bundled talks (English, Spanish, and `samples/tor-talk.wav` if it's there) through both models at once in real time. For each, it prints the words right against the talk's script, the delay from speech to first caption, the language reported per piece, and the cost per hour from the usage Google reports. It takes about 5 minutes and costs about US$ 0.25. With `-- --new` it plays them through Google's newer models too, four at once (about US$ 0.45), and `-- --models <a,b>` compares the ones you name. The report goes to `data/transcribe-compare-*.json`.
- **Live:** open `/demo.html?mode=mic`, speak and read the delay shown on screen.
- **Many rooms at once, with real talks:**

  ```bash
  npm run multi -- --rooms 10 --minutes 5 --playlist "https://www.youtube.com/playlist?list=…"
  ```

  This opens 10 rooms, feeds each a different video from the playlist (or `--channel @handle`, `--query "search terms"`, `--file urls.txt`) in real time and prints p50/p90 latency per room. A JSON report is written to `data/latency-*.json`. This is also the best way to find your account's concurrent-session limit. It needs `yt-dlp`. Cost is about US$ 0.2/min for 10 rooms (US$ 0.45 with `TRANSCRIBE_MODEL=off`).

### How the dashboard measures latency

Latency is measured from **speech onset**, the first audio chunk above the speech threshold after a pause, to the **first caption text** of that utterance, per track. It's averaged with an exponential moving average. It reflects what a viewer experiences when a speaker starts a sentence. During long continuous speech, the lag stays in the same range because the model streams while the speaker talks.

## Ideas not implemented yet

- **Streaming in local mode:** Ollama can stream too; small local models take 0.6–0.7 s per sentence, so they'd gain more than Gemini.

- **Speculative translation:** translate stable prefixes of the sentence in progress, not only on a timer.
- **Adaptive partial interval:** translate provisional text more often when the provider is fast and quota is available.

Contributions are welcome. See [CONTRIBUTING.md](../.github/CONTRIBUTING.md).
