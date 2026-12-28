# Changelog

All notable changes to this project are documented in this file. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/). Before 1.0, minor versions could include breaking changes, and they are marked **Breaking**.

## [Unreleased]

### Removed

- Internal planning notes, launch drafts, the social-video scripts with their font, and a long test recording. Nothing in the app changes.

## [1.2.0] - 2026-12-28

Two people speaking two languages no longer break the captions (in our test with overlapping voices, the words lost went from 52 % to 18 %), a crash or restart in the middle of a talk no longer loses it, pages open much faster on slow venue Wi-Fi, captions only costs about 30% less, and the dashboard says which build is running. Nothing to change when updating ([upgrade notes](docs/upgrading.md#11--12)).

### Added

- **Star Wars mode for the captions.** **Caption style** has a **Star Wars mode** switch: the captions turn the opening crawl's yellow and lean back into the distance, the oldest line fading out as it recedes, on the stream overlay and on the projector screen (over a starfield). It takes the text color, the effect and the screen's background; font, size and lines still apply, and turning it on in the overlay starts at 4 lines so there's a crawl to see. In a link: `&starwars=1` on `/overlay.html` or `/screen.html`.
- **The event's time zone, in Settings → Event.** Pick it from every zone there is; it wins over `TZ` and `config/event.json` (often just a container's UTC). Changing it keeps every talk at its clock time: an imported agenda is read again, a pasted one moves to the same hours in the new zone.
- **Agenda times in the event's time zone, and yours in brackets.** The audience pages (next talk, back from a break, transcripts) and the dashboard's agenda show the event's time; someone opening them from another time zone also sees their own: "23:00 (19:00 your time)".
- **When the audience pages open and close.** **Settings → Event → When the audience pages open** takes an opening and a closing date and time, with a message for before ("Live captions will show here when the event starts") and one for after ("Thanks for being part of it!"), each your own text or a standard one in the reader's language. Before and after, the home page shows the message (and the start time) instead of the rooms; a room's QR leads there. At the opening time the rooms show by themselves, and a phone that scanned a room's QR goes on to that room. The crew, signed in, still gets in to test.
- **The agenda updates itself from Sessionize or a calendar.** **Agenda → Import → Update automatically** reads the link again every 10 minutes and saves what changed (talks moved, renamed or added), recorded in History like any agenda. A link that can't be read keeps the agenda as it was, and the switch says when it last checked and what went wrong.
- **Google's newer speech models, to try.** `GEMINI_MODEL=gemini-4-live-translate` (same price; Google says its first translation comes in under 2 s); Transcribe Live 1 is now the default (see Changed). If Google refuses one or it isn't available for your key, the room goes on with the 3.5 model by itself, and its log says so. `npm run compare-transcribe -- --new` plays the sample talks through the four models with your key (about 5 minutes and US$ 0.45). [Which speech model](docs/latency.md#which-speech-model)
- **Which build is running, and when Docker has a newer one.** The startup log and **Settings** show the version, commit and date (or say the build is unknown). In Docker, the dashboard now compares builds, not only version numbers: when a newer image exists it names both, says that restarting the container doesn't update it, and **How to update…** has the commands for Compose and `docker run`. The check still sends nothing about you or the install. `OPENCAPTIONS_TAG` in `.env` pins the image, and [Before an event](docs/deployment.md#before-an-event) is the checklist.

### Changed

- **Captions only now listens with Transcribe Live 1** (`gemini-transcribe-live-1`): about US$ 0.38 per room-hour instead of 0.54, and it hears far more when people talk over each other: in our test with a Spanish and an English computer voice, 18 % of the words were never heard, instead of 52 % ([the comparison](docs/latency.md), Gemini 4 Live Translate included). Rooms already set to **Captions only** move to it too. A model named in `TRANSCRIBE_MODEL` or `event.json` stays; `TRANSCRIBE_MODEL=gemini-3.5-transcribe-live` goes back.
- **No provisional translations for languages nobody is reading.** While a sentence is being spoken, only the languages open on a phone, the projector, the overlay or an embedded page get provisional translations. Every finished sentence is still translated into every language, so transcripts, exports, connectors and webhooks are the same; the dashboard's preview of a language nobody reads moves a sentence at a time.
- **The same question asked again within 45 seconds** about the same talk (or the same event) gets the same answer, without asking the AI again.
- **Pages open much faster on slow venue Wi-Fi.** With 300 ms per round trip and 1.6 Mbit/s, the first caption after scanning a room's QR shows in 2.6 s instead of 3.9 s, and in 1.3 s instead of 3.8 s on later visits; the dashboard in 3.1 s instead of 4.8 s, then 1.3 s instead of 3.9 s. Phones keep the pages' scripts and styles until an update changes them, ask for all of them at once, and find the event's details already in the page. A page left open during an update goes on with its own files, never a mix of old and new.
- **A room's QR code opens its captions directly.** `/s/<room>` answers with the page instead of a redirect, and keeps parameters such as `?lang=es`, which the redirect dropped.

### Fixed

- **Security: a remote client could make the server run out of memory** by flooding it with WebSocket pings (`ws`, [GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr)). Updated `ws` to 8.23.4.
- **Two people speaking two languages no longer break the captions.** With Transcribe Live (the default) the room guessed the language of each piece of text on its own, and short pieces say little: a switch went unnoticed or came late, and a title in English flipped a Spanish talk. Now the evidence adds up word by word within the room's languages, words that say nothing neither confirm a switch nor cancel it, and the switch starts at the new speaker's first words, short answers ("Yes.", "Claro.") included. Loanwords, names and quotes don't flip the captions, and Spanish is no longer taken for Portuguese, Italian or Catalan.
- **People talking over each other, with Transcribe Live 1**. It can put two people's sentences together under one language; each sentence now goes to its own.
- **Words lost when the speakers switch quickly.** A translation that came back after the next speaker had begun could replace that speaker's words on screen and in the transcript. It now finishes its own caption. Each sentence is also translated from the language it was said in, never glued to the next speaker's.
- **A restart in the middle of a talk keeps the talk.** The room came back with an unnamed new talk and the transcript split in two; now the same talk goes on, with its name, speaker, times and captions, on the phones too (after 5 minutes of silence it's a new one, as always).
- **Back-to-back talks now switch on their own.** A room used to move on to the agenda's next talk only after 30 s of silence, and gave up after 45 minutes. When speakers and the host handed over without a break, the room stayed on the first talk. Now, once the next talk's start time has passed, the room switches at the first 2-second pause. With no pause, it switches anyway after 5 minutes (**Settings → Event → Moving on to the next talk**: 2, 5, 10 or 15 minutes, or never without a pause; `AGENDA_FORCE_MIN` and `AGENDA_PAUSE_SEC` in `.env`).

- **A quiet room no longer reconnects to Gemini for nothing.** Google closes a session after 2 minutes without sound; the room took it for a dropped connection, opened another one and showed "AI reconnecting". Now it waits, and the next words open a new session, with nothing lost.
- **A speaker who switches language** just after a sentence whose translation wasn't on screen yet no longer has their next words replaced by it: the translation gets its own caption.
- **Time zones browsers name differently than the server** (Asia/Kolkata, Europe/Kyiv) were refused by the setup wizard.
- **An imported break for every room** no longer shows up in the preview as a room that doesn't exist ("*").

- **A full disk no longer loses captions.** What can't be saved is kept in memory, tried again every 2 seconds and written once there's room; the **not saving** alert stays on until it all is.
- **Captions come back sooner after the AI has been away.** The server now tries again at least every 5 seconds instead of every 15, and waits as long as a "too many requests" answer asks (up to a minute).
- **Phones can't lock out a room's computer.** In a venue where everyone shares one public address, a flood of phones reconnecting used up the same connection limit as the computer sending the sound. Each now has its own.
- **Lighter on long events.** An open transcript library no longer re-reads the whole talk in progress, old agendas in the History stay on disk instead of in memory, connections with made-up addresses can't fill the memory or the log, and preparing a recording's sound gives way to the live rooms.

## [1.1.0] - 2026-11-01

A new look on every page and on the website, a room that no longer stays paused for music while someone talks, captions you can turn off from the dashboard, and no public address to set up behind your own tunnel or proxy. Nothing to change when updating ([upgrade notes](docs/upgrading.md#10--11)).

### Added

- **Turn captions off, and back on, from the dashboard.** **Who makes the captions?** (the AI badge at the top, and Settings → AI) has **Turn captions off**: no AI session opens in any room, whatever sound arrives, until **Turn captions back on** (or another AI is chosen), and it stays off after a restart. The server, the rooms' computers and the phones stay connected, so a hosted server can be left running overnight without captioning an empty room.
- **Your own tab icon and home page picture.** **Settings → Event** now takes, next to the logo, the **tab icon** every page shows in the browser's tab and bookmarks (also at `/favicon.ico`), and the **picture on the audience's home page**, in place of OpenCaptions' own. PNG, JPEG or WebP up to 2 MB, checked like the logo.
- **"It's a talk: caption anyway" on the room's audio page.** While music pauses a room's captions (a talk with a soundtrack behind it, a voice taken for music), the audio page now shows this button, as the dashboard's room card already did: captions come back at once and stay on until the next talk.
- **A debug log for when a room misbehaves.** `LOG_LEVEL=debug` adds to the server's log (the terminal, `docker compose logs`), for each room: every change the music detector makes, with what it measured; when audio starts going to the AI again and how much was held back; each Gemini connection (starting, ready and how long it took, closed and why); every caption and translation as it's confirmed; and every 30 seconds a summary (level, what the detector hears, whether audio is going to the AI, delay, and each AI session's audio sent, reconnects and errors). The startup message says it's on, and the Just for me room stays out of it. The log then holds what was said, so turn it off again afterwards. [Configuration](docs/reference/configuration.md)

### Fixed

- **A room no longer stays paused for music while someone talks.** Music piled up for as long as it played, and only a voice the detector heard clearly cleared it: after a long stretch of walk-in music, a speaker it couldn't call (far from the microphone, an echoey hall) in a room never quite silent left the captions paused for the whole talk. Music now ends after 3 seconds of a clear voice, 3 seconds of silence, or 10 seconds with more of anything else than of music.
- **Two sentences glued inside one piece of the AI's text get their space.** "dibujamos.Y recién" now reads "dibujamos. Y recién", and "¿Llegamos?¡Sí!" "¿Llegamos? ¡Sí!". Acronyms ("EE.UU.", "S.A.") and file names ("index.js") keep their dots.
- **Rooms made in the dashboard no longer disappear after a restart.** They were used only while `data/stages.json` was newer than `config/event.json`, so re-creating, copying or editing that file (filling an empty `config` folder in Docker, a `git pull`, renaming the event there) silently brought back its one room, and the rooms' computers, phones and the Live tab found nothing. Now the dashboard's rooms win unless the rooms written in `event.json` were edited since; then those are used and the dashboard's list is kept in `data/stages.json.bak`. A server with a missing `config/event.json` starts with the shipped room instead of restarting forever.
- **The sound page's level line no longer jumps at every pause.** It said **No sound: is the microphone on?** or **Too quiet** after a second and a half without words. It now judges the last 10 seconds: **Good level** stays through the pauses of a talk, a quiet room says **Listening: nobody speaking**, and a warning comes only after 10 seconds of the real problem (no signal at all, or a voice that never gets loud enough to caption, now judged against the level the AI actually needs). The dashboard's **mic muted?** alert (and its phone alert) likewise needs a minute of no signal at all, not of a quiet room.
- **The server's log says what happens, not only its startup** (`docker logs`, the terminal): every change made in the dashboard and who made it, sign-ins and wrong passwords, setup finished, each room's computer connecting and leaving, its AI sessions starting and closing, breaks and new talks, and every connection the server refuses with the reason (a dashboard on another address, not signed in, too many connections), at most once a minute each. The Just for me room's everyday lines stay out of it.
- **A dashboard that can't open its live connection says so** instead of staying empty: behind a proxy that doesn't let WebSockets through (Cloudflare with **Network → WebSockets** off), a banner says what to change, and the rooms keep updating every 5 seconds meanwhile.
- **Behind your own tunnel or reverse proxy, there's no public address to turn on.** The first time an admin opens the dashboard over HTTPS at a domain (a Cloudflare Tunnel to the container, a proxy with a certificate), OpenCaptions uses that address for QR codes and links, keeps it after restarts, ticks the checklist's step and says so in **Settings → Public address**, instead of offering a tunnel and asking for its token. Or type your address in **Settings → Public address → Use my own domain**, no token needed: OpenCaptions checks that it answers there (a one-time code through your tunnel) before printing it on the QR codes, and says what to check if it doesn't. `PUBLIC_URL`, or a tunnel turned on in Settings, still wins. In Docker, the startup message's links use it too. The deployment guide shows how to put the container on an existing tunnel's network.

### Changed

- **A new look, on every page and on the website.** One typeface, Inter, with light headlines (captions keep their own reading font, Atkinson Hyperlegible Next); labels in ordinary text instead of spaced-out capitals (monospace ones on the website); black or white pill buttons; thin hairlines instead of shadows and colour; the lime green only in small touches, like the live dot. Every page follows the device's light or dark setting, the website too (it was dark by default); the stage screen and the livestream overlay stay dark. The audience's home page, the setup wizard and the website's first screen have a new wallpaper of fine lines that bend like a voice (`public/lines.js`, drawn by the page itself; it stays still with reduced motion or the pause button). The AI-made illustrations are gone from the app and the website: the website draws its phone, dashboard and screens in the page, and under its headline a live caption types itself in English with its Spanish translation. The recorded talk player and the 30-second demo are gone too; **Try it live** opens the live demo instead. New screenshots in the README and on the website, and a new picture for links shared on social media.

## [1.0.0] - 2026-10-29

The first stable version. The slide on every phone in its reader's language, any word explained, the whole event answering questions, a page for every talk, a website that shows a real talk being captioned, and the first minutes made simpler. Nothing to change when updating ([upgrade notes](docs/upgrading.md#094--10)).

### Fixed

- **The sound check no longer puts the room's captions under its microphone button.** Before your microphone is on, another source's captions (the room's computer, a pulled stream) stayed visible behind the invitation; they show once yours starts. And the "Just for me" page no longer leaves a failed request in the browser's console on an event's server (the call-app check answers "none" there).
- **Spanish speakers get Spanish everywhere they first look.** The website's home page sends a Spanish browser to the Spanish site (the EN/ES links remember a choice). The public sandbox gives a Spanish browser a Spanish sample event ("Evento de ejemplo", "Sala principal", a talk in Spanish) instead of the English one. The projector no longer shows the same words twice when the talk is in the screen's language (a Spanish talk on a Spanish screen): the **Original** band hides while they match and comes back when the speaker switches language.
- **The first minutes, as a stranger.** Keeping the setup wizard's defaults no longer leads to a review step with a greyed-out button: it says Continue. On a Mac, the AI step and its button lead with captioning free on this Mac (Apple's speech is about as fast as the cloud), instead of "free, slower". The cost shown next to the API key now matches the measured one (about US$ 0.50 a room-hour plus about 0.50 per translated language, not "US$ 2"). The dashboard's checklist offers the key or this computer.
- **A phone back from the background shows live captions again at once, never old text that looks live.** It used to reconnect only after more than 20 seconds away, so a phone locked for a few seconds (iOS can cut its connection that fast) could keep showing the last lines as if the talk had stopped. Now any return, and a page restored from the back/forward cache, reconnects at once; until the new captions arrive it says **Reconnecting** and dims the text.
- **Reconnecting keeps the scrollback and your place.** In the same talk, the lines already on screen stay and the history continues after them, instead of the page dropping to the last 40 lines; someone who had scrolled up to re-read stays where they were, with the button back to live. Screen readers now hear the status (Live, Reconnecting) when it changes.
- **Speech that never ends a sentence** (no punctuation) no longer grows one paragraph without limit on phones: it breaks at four times the usual length, so the page stays a bounded size over a long talk.

### Added

- **The website looks like the app, and its first screen is a real talk being captioned.** Dark by default (light on the ◐ button), the app's line illustrations instead of photographed objects, and under the headline a stage screen and a phone captioning a real 58-second talk at the moment each word arrived, in English and Spanish; play adds the talk's sound. The captions are what the app produced from the recorded AI answers (`node scripts/site-talk.js` makes `site/media/talk.json` and `talk.m4a`); nothing is called, so it costs nothing.
- **One phone can run a room.** Its audio page, opened on a phone, shows the QR code for the audience on the same screen (also `?qr=1` on any computer) and warns before the battery runs out; **Share slides** stays off on phones, which can't share a screen. See [Getting started](docs/getting-started.md#7-try-a-live-microphone).
- **Audience pages say where the captions come from**: a quiet "Live captions by OpenCaptions · free for your event" link on the home page, the phone's sheets, the transcripts and each talk's page, and the website's address on the projector's footer, so the next organizer in the audience can find it. **Settings → Event → Say where the captions come from** turns it off.
- **A public demo that runs forever for free** ([`deploy/hosted/demo`](deploy/hosted/demo/README.md)): one room captioning the sample talk on a loop, with the AI's answers replayed from a recording of the whole talk; the website's and README's first button, **Try it live**, opens it. Replay now starts over with audio that loops, instead of going silent until the session restarts.
- **Every talk, its own page.** The transcript page now opens with the talk's chapters (each a link to its moment) and key quotes, word for word, in the language being read; **Share** uses the phone's share sheet; a shared link previews as the talk where its transcript is public. Talk pages stay out of search engines unless `INDEX_TALKS=on`.
- **Ask the whole event.** On the transcripts page, a question across every room and talk the person may read, answered in their language with the talk, the room and a link to the exact moment. Keyword search first, the model reads every talk when the words don't match; without the AI, the matching moments. Also the `ask_event` MCP tool. A link from a source opens the transcript at that moment (`talk.html?…&at=mm:ss`). See [Accessibility](docs/accessibility.md#ask-the-whole-event).
- **Tap a word you don't know.** On the phone, tapping a word in the captions (or selecting a phrase) explains it in plain words in the reader's language, from where the speaker said it, with the quote and its time; the general meaning only when the talk doesn't explain it, and then marked. Cached per talk and shared by every phone. Also from **What did I miss?** → **Explain a word**, for keyboards and screen readers. See [Accessibility](docs/accessibility.md#a-word-you-dont-know).
- **The slide, on every phone, in its reader's language.** The room's computer can share the presentation's screen next to the sound (**Share slides** on its audio page). Each new slide reaches the phones at once, then with its text read and translated into every caption language in one request (about a tenth of a cent a slide with Gemini). A **Slide** button on the phone shows it, with the last 12 to go back through. Slides stay in memory only. `SLIDES=off` turns it off. See [Accessibility](docs/accessibility.md#the-slide-on-the-phone-in-your-language).
- **`npm run soak`**, a long-run check: rooms hearing speech the whole time on the mock engine and phones coming and going, measured every minute (memory and event-loop lag).

## [0.9.4] - 2026-10-26

Every room in its colour on every page, language and theme buttons on the sign-in screen too, and updates that reach phones right away instead of hours later.

### Changed

- **Every room has its colour on every page.** The phones' list of rooms, the captions page and the transcripts now show each room in the same colour as the dashboard. A room without a chosen colour gets one from its place in the list (the picker's first option is now **Automatic**).
- **The sign-in screen has the language and theme buttons too**, so every page can switch them before signing in.
- **The glossary is for terms, not people:** its help and examples no longer mention speakers (the agenda already gives the AI their names), and the examples are generic.

### Fixed

- **After an update, phones and browsers behind Cloudflare kept the old version for up to 4 hours** (Cloudflare turned "check every time" into a 4-hour cache). Pages and code now say `no-cache`, which it leaves alone.

## [0.9.3] - 2026-10-26

Easier to start on a server: choose the admin password in the browser the first time, update Docker with one line, and language and theme each get their own button again.

### Added

- **Choose the admin password the first time you open it, like WordPress.** A new install on a server (Docker, a VPS) asks for the admin password in the dashboard instead of making you find it in the logs, then shows the crew password with a **Copy** button and opens the setup wizard. Only a brand-new install asks, only within an hour of starting and before anyone signs in; an install that already has a password never asks. `ADMIN_TOKEN` in `.env` still works and skips it.

### Changed

- **Language and theme are two buttons again,** on every page: the globe only changes the language, and the button next to it (its icon is the current theme) chooses Like the system, Light, Dark or High contrast.
- **Docker Compose updates in one line: `docker compose up -d`.** The compose file now uses the published image and gets the newest release each time, so there's no code to download or build. `docker compose up -d --build` still builds the folder (for `WITH_YTDLP=1` or your own changes). An older compose folder needs the new `docker-compose.yml` once.

## [0.9.2] - 2026-10-25

A security update: every computer now needs a Node.js with the October 2026 fixes (the apps get one by themselves). Also cleaner captions, captions over music, Check for Updates… in the apps, language and theme in one globe button, and a simpler website.

### Added

- **Check for Updates… in the Mac and Windows apps.** The Mac app's OpenCaptions menu and the Windows launcher's icon next to the clock ask GitHub for a new version right away (even with the daily check off) and install it, like the dashboard's **Update now**. The 0.9 apps don't have it yet: update them once from the dashboard ([Upgrading](docs/upgrading.md)).
- **"Detect automatically" between the languages you choose.** A room's settings, under the spoken language, now list "Only these languages": at an event where people speak only English and Spanish, check those two and the AI is told it's one of them, instead of guessing among every language. A sentence it reads as anything else stays in the language being spoken. None checked: any language, as before.

### Security

- **Node.js with the October 2026 security fixes is now required** (22.23.4, 24.22.1 or 26.12.1 and newer; Node 20 is no longer supported). The server refuses to start on an older Node with a message saying how to update, and the Mac and Windows apps download a fixed Node by themselves when theirs is too old. The server also refuses compressed request bodies, which kept anyone who could reach it away from the Brotli bug (CVE-2026-111497) even on an older Node.

### Fixed

- **Screen readers on the phone page hear each caption once, when it's finished**, instead of the sentence again with every new word.
- **Every language shows its name** ("Français", "Deutsch") instead of a code like "FR" when the event's list doesn't name it; on a phone, more languages than fit scroll sideways, with a fade that shows there are more.
- **"Just for me" on a phone:** the top bar no longer runs off the screen, so settings can be reached.
- **Simulated captions (the demo, a rehearsal without a key) no longer show an AI cost.**
- **The same words twice on phones.** When the confirmed text came more than a second after the provisional words (a pause, the Mac's engine), the provisional caption stayed on screen next to the final one. The confirmed text now replaces it in place.
- **Japanese, Chinese and Thai captions had spaces in the middle of sentences** with Transcribe Live, the default speech model, and translations of Japanese, Chinese, Hindi or Arabic speakers waited for a pause or 220 characters: sentences ending in 。？！, । or ؟ are now translated as soon as they end.
- **The app restarts itself after a crash.** The Mac and Windows apps (and `npm run app`) used to stop for the rest of the event if the server crashed; it now starts again after a second (up to five times), so captions come back without anyone at the computer.
- **A room computer kept sending sound after a busy moment.** Behind the public address every phone and computer shares one request limit; a "too many requests" answer was taken for a wrong password and the room's sound stopped for good. It now tries again.
- **No glued words or stray capitals in the original captions.** The AI that transcribes (Transcribe Live, the Mac's, the local one) ends a "sentence" at every short pause, so captions read "we also Think a lot" or "Amigo, Unas personas", and a missing space glued two sentences together ("Summit.My name"). Every engine's words now go through one check before any caption, transcript or translation: one space between fragments (not in Chinese, Japanese or Thai), and a capital after a pause mid-sentence is lowered, only for a word the speaker has already said in lowercase, so names ("Facebook", "Syria") never lose theirs. Live Translate's capitals are left alone, and German keeps its nouns. Tested on real fragments from both Gemini models (test/text-joins.test.js).
- Someone talking over loud music (a live stream at a party, a talk with a DJ behind it) was taken for music and their captions paused: half of a 15-minute stream of nonstop talk. A window is music now only if the voice's own band is steady too; that stream is never paused, and every full song tested is still found.
- A page that needs the password (the dashboard, Kit, Caption style, Sound check, the report, the setup wizard, Just for me) showed itself behind the sign-in: now only the sign-in shows until you're in, and the sign-in no longer explains where to find the password.

### Changed

- **Language and theme in one globe button on every page**, the dashboard and the phone page included, with High contrast next to Light and Dark. They are no longer in Settings or the phone page’s **Aa**, which keeps only how the captions look.
- **More color on the dashboard and the phone page:** each section and number has its own hue, room cards take the room’s color, and cards and numbers ease in (not with reduced motion). The captions themselves don’t move.
- **No more “Speaking:” buttons on the room card.** They only labeled transcripts; the transcript and subtitle files still name the speaker the agenda lists for each talk. (`POST /api/stages/:id/speaker` is gone too.)
- **A simpler website:** one short page, one comparison table, and the version it really is.

## [0.9.1] - 2026-10-21

Fixes from using 0.9 for real: Just for me keeps captioning a video played low or a voice over music, organizer pages ask for the password, one kind of menu everywhere, Settings regrouped, and a website with up-to-date screenshots.

### Changed

- **One kind of menu everywhere.** The page language and theme are a globe button with a menu (languages by name; Like the system, Light, Dark) on every page, instead of a loose select and a ◐ button. A room's right-click menu, ⋯ and Download on transcripts, and the AI badge all open, move with the arrows and close the same way.
- **Settings regrouped.** Event (name, logo, languages, public transcripts, Event mode), AI, Public address, Security, Alerts, This browser (language and theme, Advanced mode) and, in Advanced mode, System. Each setting sits in its own box.
- **The event logo** is one preview with Upload/Change and Remove; no advice text. No more "recommended" labels.
- A room with sound but nobody speaking says **Listening** instead of "Paused · silence": its captions come back the moment someone talks.
- **The website** shows the current dashboard, stage screen and phones, and lists Basic/Advanced modes and the event logo.

### Fixed

- **Just for me paused its captions while people talked:** "Music playing" for a voice over music, "Paused (silence)" for a video played low or a quiet call. It never pauses for music now, and anything audible counts as speech. The event's rooms keep both guards, so a stage microphone picking up chatter or walk-in music doesn't keep the AI running.
- **Kit, Caption style and Sound check opened without the password** from outside this computer: they ask to sign in first.
- On 360 px phones (many Androids) the captions page cut off the last button of its bottom bar.
- An uploaded event logo spilled out of its preview in Settings.
- A long option (Speech model) squeezed its setting's text into a narrow column. Turning on Advanced mode flashed the whole page and froze the captions for half a second.

## [0.9.0] - 2026-10-21

Easier to run and nicer to use: Basic and Advanced modes, one clear badge for which AI is captioning, "Automatic" language that works on a Mac even when the speaker switches languages, your event's logo on every screen, the app's own dropdowns everywhere, and a redesign of every page with smooth motion.

### Added

- **Your event's logo.** Upload it in Settings › General: it shows on the audience pages, the stage screen, the kit and transcripts.
- **Basic and Advanced modes.** The dashboard and Just for me start in Basic: what an organizer needs to run the event (rooms, agenda, transcripts, the essential settings) or to caption a call. Advanced shows the rest: glossary, integrations, history, each room's diagnostics and technical settings, cost and latency, and in Just for me the sound sources, microphone, spoken language, sound test and original text. A switch at the bottom of the sidebar (and in Just for me's ⋯ menu); opening something advanced from ⌘K turns it on.
- **One answer to "which AI is captioning?", and one switch.** A badge at the top of the dashboard and of Just for me says it the same way everywhere: Gemini in the cloud, Apple speech on this Mac (or Whisper on this computer), this computer covering while the internet is down, or simulated captions (and why). Clicking it chooses between Gemini, this computer, and Gemini with this computer as a backup; Settings → AI has the same switch, which replaces the old "AI and offline backup" list. The choice is kept across restarts.
- **"Automatic" language that works on a Mac, even in a talk that switches languages.** Apple's recognizer doesn't detect the language, so on "automatic" two of them now listen to the same sound, one per language (the one heard last, else the Mac's, and the room's other one). Each sentence is checked before it's captioned: one that reads as the other language is never shown, and the other recognizer takes over at that very second (every word now comes with its time), with nothing lost or said twice. Measured on a talk going Spanish → English → Spanish: every switch caught, both languages captioned word for word, sentences still shown as soon as they're said. A long stretch without a full stop (common in videos) switches as soon as both recognizers' words agree, not at the end of the sentence, and the language found is where the room starts next time, after a restart too.
- **Hosted test instances.** Let people try OpenCaptions without installing anything: `deploy/hosted/testers.sh add ana` starts an instance for one tester on your server, at `https://ana.<your domain>`, on your Gemini key, and prints their sign-in link. Each tester has their own rooms, passwords and transcripts, and a weekly AI spending cap (`BUDGET_USD_WEEK`, US$ 3 by default): past it, the rooms stop using the AI and the dashboard says so until Monday. The spend survives restarts. [How](docs/deployment.md#hosted-test-instances)

### Changed

- **Every dropdown is drawn by the app**, not the operating system: long lists have a search box, and on a phone they open as a sheet from the bottom. Radios, sliders and file pickers match too.
- **Transcripts, rebuilt.** A searchable list with each talk's date, length, words and languages, a Download menu per language, and Delete behind a menu that asks first. Settings › Alerts lists your channels with a test button, and adding one shows only that service's steps.
- **A redesign of every page, with motion.** Dialogs, menus and sheets glide in and out, pages crossfade, lists arrive one after another, every on/off is a switch and every multiple choice a row of pills. A page now appears once it's built, never half-built or for a moment in the wrong language.
  - **Dashboard:** a control room: big live numbers, a caption monitor on each room card with its three live actions, a marker that slides along the sidebar, settings as rows (title and description, control on the right), and room settings split into the basics and an Advanced card. **Integrations** is a gallery: one card and one Connect button per service, a clear Connected list with each one's status, a connect dialog that checks the link as you type.
  - **Just for me:** like Apple's Live Captions: one big Start in the middle, the choices as a sentence below it ("Listen to Microphone · Translate to Español"), captions filling the screen while a frosted control bar fades away until the pointer moves. Space starts and stops.
  - **On phones:** a sliding language control, text that glides up line by line, a reading sheet with theme swatches and font previews, a frosted bottom bar, "What did I miss?" as a chat, and clear states for before the talk, breaks and a lost connection. The room list puts live rooms first with one tap into your language; the transcript library and transcripts read like a book.
  - **The room's sound page** works like a recording app: the room's name, one big Start, a large level meter that says whether the level is good, and the options folded away. **The setup wizard** is full-screen with steps that slide; the QR kit, the event report and the sound check were redone to match.
- **Captions start about 2 seconds sooner, word by word.** With Transcribe Live (the default speech model), phones now show the words as they're spoken, about 1 s after the speaker says them, instead of each whole sentence about 3 s later. Measured on the bundled English and Spanish talks: first words after 0.9–1.1 s instead of 2.9 s, and about 100 updates a minute instead of 12. `USE_INTERIM=0` goes back to whole sentences.
- **Faster on phones and lighter on the server.** Pages, scripts and API answers go out compressed: the captions page now downloads about 46 KB instead of 169 KB, and the audience's pages no longer load the dashboard's English dictionary. Fonts and pictures stay on the phone for a day, and the stylesheets arrive together instead of one after another. A caption is encoded once for all the phones in a room, not once per phone. The server skips the dashboard's status when no dashboard is open. The public list of talks is computed once every few seconds, however many people have the library open.
- **A calmer dashboard for the computer running it.** The room cards only redraw what changed. A hidden tab draws nothing until it shows again; the floating mini-dashboard keeps updating. A burst of log lines redraws the log once.
- **Captions survive the page.** The room's sound page and Just for me carry on by themselves after a reload: changing the page's language, F5, or a tab closed by mistake and reopened (Ctrl+Shift+T). Closing the tab while it sends sound asks first. When the browser needs a click to let the sound through, a big **Continue captions** button says so.
- **Switching languages is instant.** On a phone, another caption language or Listen changes on the same connection: no reconnecting, no scroll through the whole talk, and Listen stays on in the new language (its voice, or the room's sound on Original). A dropped connection says "Reconnecting…" and dims the text instead of looking like a pause, and comes back the moment the phone's network does.
- **Room cards show what matters live.** What's being said shows the last two sentences and the one in progress, newest at the bottom; Screens & QR stays on the card while a room is live; the room's page folds the technical side (AI sessions, latency, cost, its id) into **Diagnostics**. The Live page counts languages instead of AI sessions, and on a phone the rooms come first.
- **Just for me in one click.** The first visit asks only for the AI (when there's none): the language is the computer's and the sound the microphone, both in the bar and in Settings. Download saves the language being read, and the original shows under the translation only when it adds something.
- **The livestream overlay is left-aligned by default**, like broadcast roll-up captions: a centered line slid sideways with every word. `&align=center` still centers it.
- **Explanations in view.** Short help shows under its heading instead of behind a "?", and every dashboard page says what it's for under its title. Settings sits right under the sections in the sidebar; Just for me and the server's figures moved to **Advanced**; the event report is in the sidebar; the cloud-hosting ads left Integrations.
- The setup wizard keeps its steps anchored at the top and the browser's Back button goes back a step; on a phone both first choices fit the screen.

### Fixed

- **A room's transcript link opened an empty page** after a restart or a new talk: it now opens the latest saved transcript, or says that nothing has been said yet.
- **Messages on the dashboard showed behind the Settings window**, and the integrations and alert services ran together on one line.
- **Security:** `compression` updated to 1.8.2 (a denial-of-service fix).
- **OpenCaptions started on "this computer" although a Gemini key was set.** A "Run it on this computer" from before the key existed was kept forever, and the offline backup kept saying "Always in the cloud" meanwhile. With a key it now starts on Gemini unless "this computer" was chosen on purpose (the badge), and the backup is part of that same choice.

- **The speaker's own language was translated into itself.** In a room whose spoken language is "auto" (the default), Transcribe Live never says which language it hears, so a phone that picked "English" while the speaker spoke English got an English-to-English machine translation: a sentence at a time, later than "Original", sometimes reworded, and paid for. The app now tells the language from the words (`src/langid.js`; never wrong on the bundled talks, and unsure rather than wrong on short sentences), so that channel shows the words as spoken, exactly like "Original", and costs nothing.
- **Just for me on a Mac garbled speech in another language than the Mac's.** Apple's recognizer doesn't detect the language, so a Spanish YouTube video on an English Mac went through the English model ("Ambitiones archaeologica…") and was then translated as nonsense; it also wrote rows of lone commas over music. "Automatic" now handles it (see Added); the commas are gone; the first seconds of sound are kept while the recognizers start; and Just for me has **Spoken language** to say it from the first word.
- **Changing the caption language in Just for me froze the captions.** The room threw away what had been said and the page showed "press Start" while it was running. What was said now stays, and a language added mid-talk starts with the last sentences already translated (phones too, when the organizer adds a language).
- **Changing the page's language stopped the captions** on the room's sound page and in Just for me (it reloads the page). They carry on now, as above.
- **A page that started its sound by itself could hang on "Connecting…"** (a kiosk's autostart, or a reload): the browser holds the sound until a click, and the page waited for it forever.
- **The Rooms page broke** on opening (so Deleted rooms, to restore, never showed).
- **An RTMP or SRT address picked on a room's Sound tab could switch a live room's sound later**, when Save was pressed on its Settings tab. Each tab now saves only its own fields.
- On the room list, the picture pushed every room below the first screen of a phone; the stage screen sliced its top caption line in half; audience pages told screen readers they were in Spanish; toasts covered the phone's buttons; the AI settings said "Connected" while captions were simulated; deleting a transcript and a webhook's secret used the browser's pop-ups, and removing an integration didn't ask.
- **A sentence could show twice for a moment.** Right after confirming a sentence, Transcribe Live sometimes starts its provisional text with that sentence again ("…a simple tablet.a good microphone"). Only the new words are shown now.

## [0.8.0] - 2026-10-14

A calmer, more polished app: the Mac app is a real Mac window instead of Terminal, rooms go in your own order, the sidebar is grouped by purpose, and the dashboard, the Sound page and every button were redesigned. Plus the fixes from a full security and reliability review.

### Added

- **The Mac app is a real Mac app.** A small OpenCaptions window shows it starting, installing what it needs the first time, and running, with **Open Dashboard**, the details for when something goes wrong, and a question before **Quit** stops the captions in every room. No Terminal window and no permission to control Terminal, and macOS's own prompts name OpenCaptions. If the app is force-quit or crashes, OpenCaptions stops with it instead of running on with no window. **Breaking:** Macs with an Intel chip need macOS 13 (Ventura) or later; Macs with an Apple chip still need macOS 11.
- **Rooms in your own order.** Drag them in the sidebar, or use **Move up** and **Move down** in a room's menu (right-click). The order is the same everywhere: the dashboard, the audience's list of rooms and the QR kit. Each reorder is in the History and can be undone.
- **An "AI errors" alert.** When the AI answers with errors other than its quota (a wrong key or model, a local speech server that's broken), the room says so on the dashboard and, after a minute, on the organizer's phone. Before, captions or translations could stop while the room still looked live.
- **Opening it the first time, step by step**, in English and Spanish: [docs/first-launch.md](docs/first-launch.md) ("Open Anyway" on each macOS, "Run anyway" on Windows), linked from the README, the website and the "Read me" files.

### Changed

- **A calmer, more consistent look.** Buttons are quiet fills instead of outlined boxes, with one main button per screen. One status badge with the same words everywhere ("Live", "No sound yet", "Break"); "live" is a red dot, and red alone now means a problem. Destructive actions are red words, apart from the everyday ones.
- **The dashboard puts the rooms first.** The four totals are one strip; Getting started is a progress bar and the next step (every step one click away); a room without sound shows one next step, a live room Break and Next talk, and the rest sits behind a chevron. A room's own page leads with what's being said, large, with every language, the AI's sessions and the room's tools below.
- **The sidebar is grouped by purpose:** Live; your rooms (the **Rooms** heading opens all of them), then **+ New room**; **Event** (Agenda, Glossary, Integrations); **Archive** (Transcripts, History); Settings.
- **The Sound page is a tool, not a form:** the room, where the sound comes from and the input, one big **Start**, and the level, large. Channel, volume, backup and autostart are under **More options**.
- **No passwords in logs.** Started in Docker or on a cloud platform (output to a log, not a terminal), OpenCaptions prints a sign-in link that works once within 30 minutes instead of the passwords. In a terminal it shows them as before.
- **A room's link sends sound to its own room only.** A browser signed in with a room link (and its tickets) can't send audio to another room.

### Fixed

- **Cloud deploys trust their proxy.** `TRUST_PROXY=1` (Fly.io, Render) was read as an address and trusted nothing: every visitor shared one address for the rate limits (one person could lock everyone out of signing in), cookies weren't marked secure and links used `http://`.
- **A busy port no longer stops the app.** When another program uses 8080, OpenCaptions takes the next free port and says so, instead of quitting with "port in use".
- **A room's sound keeps going after a server hiccup.** A 502 from a tunnel or proxy used to stop the room computer with "missing link or password".
- **The projector's QR card no longer covers the original-language line.** On phones, older lines fade under the header instead of being cut by it.
- Close buttons' icons are centered, and remove (×) buttons are big enough to tap.
- `/samples` serves only the bundled test talks, not any recording copied there to play.
- AI summaries that fell back to highlights (the AI busy or failing) are asked for again after 30 seconds, not a day later.
- Webhook connectors keep counting a talk when another room or connector changes, and webhooks don't follow redirects.
- Failover switches each room separately and logs what went wrong; dashboard connections that went quiet are dropped; no leftover helper processes (Apple speech, cloudflared, yt-dlp); interrupted recording uploads close their file.
- A glossary correction with `$&` in it is written as typed.
- The default glossary is empty: it shipped a test rule that wrote "pianno" whenever someone said "piano".

## [0.7.0] - 2026-10-12

Free captions on any computer with one click (Apple's built-in speech on Macs), an easier dashboard with one page per room, settings in a window, and nothing else to install.

### Added

- **Use another AI for translations.** Translations, talk summaries and the audience's questions can use OpenAI, OpenRouter, Groq, Mistral or any service compatible with OpenAI's API, instead of Gemini. In **Settings → AI → AI for translations**, type the service's address, API key and model name: OpenCaptions asks it one tiny question before saving, keeps the key with the other secrets and never shows it again. Or set `TEXT_API_URL`, `TEXT_API_KEY` and `TEXT_MODEL` in `.env`. Gemini stays the default, and the speech model doesn't change. [How](docs/reference/configuration.md#use-another-ai-for-translations)
- **Update in one click.** Once a day (and at start) the server asks GitHub for the latest release. When there's a newer one, the dashboard shows one quiet line: "OpenCaptions X is available · What's new · **Update now**". After a confirmation, OpenCaptions downloads the new version from GitHub, puts it in place of the old one and restarts: captions pause for about a minute, phones, screens and room computers reconnect by themselves, and settings, passwords and transcripts stay as they are. This works in the Mac and Windows apps and with `npm run app` (a copy of the code does `git pull`); not in Event mode. A Docker container can't replace itself, so it shows the one-line command instead. Nothing is installed until someone clicks, the daily check carries nothing about you or the event, and when GitHub can't be reached nothing happens. Turn the check off in **Settings → General → New versions** or with `UPDATE_CHECK=0`.
- **On a Mac, free captions and translations with nothing big to download.** On a Mac with an Apple chip and macOS 26 or later, "Run it on this computer" (and `npm run local`) now uses the speech recognition and translation built into the Mac, instead of downloading Whisper (about 670 MB) and needing Ollama for translations. Measured on a MacBook Pro (M3 Pro): about as accurate as Whisper (1–3 % of words wrong against 0–2.4 %), first words on screen sooner (about 1.1 s against 1.7 s), and about 60 times less work for the processor (about 4 seconds of processor time per minute of speech against about 4 minutes). Translations take about half a second per sentence. Set each room's language: Apple doesn't detect it. Summaries and questions still use Ollama when it's installed. Whisper is still there: `npm run local -- --asr builtin`, and on other computers nothing changes. See [Local mode](docs/local.md#on-a-mac-apples-speech-recognition-and-translation), and, for how Apple's own Live Translation with AirPods works and the evidence, [this report](docs/research/apple-live-translation.md).
- **On a Mac, a translated voice without the internet.** In local mode on a Mac with Apple's speech, people who tap 🎧 on their phone now hear each translated sentence read aloud by the Mac's own voice, as with AirPods' Live Translation, in every language the room translates into. Before, phones read the captions with their own voice. Measured on a MacBook Pro (M3 Pro): the sound is ready about 0.1 s after the translated text (about 1.5 s for the first sentence) and costs about 1 second of processor time per minute of voice. For a more natural voice, download an *Enhanced* or *Premium* one in System Settings → Accessibility → Spoken Content. See [Local mode](docs/local.md#on-a-mac-apples-speech-recognition-and-translation).
- **Free captions on this computer, without a terminal.** No Gemini key, or a free key that ran out mid-event? The welcome wizard, the **Just for me** page and a new dashboard banner ("Your free Gemini key reached its limit. Continue for free on this computer?") offer one button: OpenCaptions downloads a free speech model once (about 670 MB; captions about a minute after the click on a recent Mac) and moves every room to this computer, with a progress bar on the page. Translations need the free Ollama app: if it's missing, the page links to it and explains the three steps, notices it by itself once it's open, and downloads the translation model (about 3.1 GB, once) with a progress bar. The choice is remembered after a restart; saving a key, or **Back to Gemini**, goes back to the cloud. The desktop apps keep these downloads outside the app's folder, so updates don't repeat them. `npm run local` works as before and shares the same code. See [Local mode](docs/local.md#without-a-terminal-one-button).
- **Nothing else to install.** The Mac app and the Windows launcher download Node.js themselves the first time, when the computer doesn't have version 20 or later: the official one from nodejs.org, checked against its published checksums, kept in OpenCaptions' own folder. Before, people had to install Node.js first.
- **Ask your AI assistant about the event (MCP).** Claude, ChatGPT, Cursor and other assistants can connect to `https://<your address>/mcp` with the crew password (as `Authorization: Bearer`) and list the rooms and what's live, list a day's or a room's talks, read any transcript in any of its languages, search every transcript for a phrase (with the room, talk, time and quote), and read the event report. Read-only: no tool changes anything yet. Same sign-in rules, failed-attempt limit and rate limit as the API; no new dependency. Setup for Claude Code and Claude Desktop in [Integrations](docs/integrations.md#use-it-from-an-ai-assistant-mcp).
- **The `talk.ended` webhook now carries download links** for the talk's subtitles and text, in each of its languages (`files.orig.srt`, `files.es.vtt`, `files.en.txt`…), so Zapier, Make or n8n can save them to Drive, post them to YouTube or email them without building links. Downloading a finished talk needs the crew password as an `Authorization: Bearer` header (unless `PUBLIC_TRANSCRIPTS=all`); the webhook never contains it. Two step-by-step recipes in [Integrations](docs/integrations.md#webhooks). Only new fields: existing automations keep working.

### Changed

- **Easier to find your way around, with much less text.** Every organizer page (the dashboard, the setup wizard and the event report) has the same sidebar, like Slack's or Notion's. The rooms are listed in it with a live dot (live, paused, no sound, needs attention); click one to see only that room, or right-click it for its sound page, stage screen, phone captions, QR poster and transcripts. ☰ collapses the sidebar to icons, and it remembers; on a phone, ☰ opens it as a menu. A back button and a breadcrumb ("Dashboard › Transcripts › Event report") show where you are. **⌘K / Ctrl+K** (or **Search**) jumps to any room, page, setting or action, such as **New room** or **Turn on Event mode**, with your recent ones first. **?** lists the keyboard shortcuts, such as G then T for Transcripts. The paragraphs that explained each control are now behind a small **?** next to its title; warnings that matter on event day stay on screen. The event report opens in the same tab. Why these patterns: [ADR 0012](docs/adr/0012-navigation-borrowed-from-familiar-apps.md).
- **Settings is a window over the dashboard**, like a desktop app's: sections on the left (General, AI, Public address, Security, Alerts), the options on the right, a search box that finds any option, and × or Esc to close. Each section has its own link (`#settings/security`). On a phone the sections are a list that opens each one. Nothing moved out: the same options, now grouped. **Settings → Access** is now **Settings → Security**.
- **One page per room.** Click a room (in the sidebar or in **Rooms**) and everything about it is on one page, in four sections: **Live** (controls, level, status), **Screens & QR** (the QR, the audience link, the stage screen, overlays and the live transcript, each one row with **Copy** and **Open**), **Sound** (the stage computer's link, the sound page, the address for OBS or vMix) and **Settings** (name, languages, the room's own vocabulary, delete). The separate "Screens and QR" page is gone: the QR kit, caption style, sound check and floating window are in a small **Tools** menu. Old links (`#rooms/<room>`, `#live/<room>`, `#screens/<room>`) open the right section.
- **Rooms as a gallery or a list**, remembered: tiles with a status dot and the live caption line, or one row per room.
- **The sidebar reads top to bottom like other apps**: its collapse button at the top inside it, then search, the rooms, the pages, and **Settings** always last, at the bottom.
- **Just for me starts with three short steps, then it's just your captions.** The first time: your AI (paste a free Gemini key, checked right away, or run it on this computer), your language, and the sound, with **Test the sound** and a bar that moves when it hears something. Steps already done are skipped. After that the captions fill the page, with a slim bar at the bottom (start/stop, language, text size, floating captions, download) and **Settings**, which reopens one step and holds **Transcript** and **Use it for events**. Nothing was removed. [Just for me](docs/personal.md).

### Fixed

- **Copy buttons work on the venue's plain-http address and in browsers that refuse the clipboard**: they fall back to the older way of copying, and say so when they can't, instead of doing nothing.
- **Saving a room no longer loses what you typed when the server says no** (a taken ID, a bad stream address): the form stays as it was. Before, the panel closed first.
- **The Rooms page no longer shows an empty "Deleted rooms" heading** when nothing has been deleted.
- **Captions no longer show a grey box around each sentence** on the audience page and Just for me, and sentences in the transcript's Correct mode flow as normal text again. Caption text and button groups shared a style name; they now have their own.
- **Macs with Apple chips no longer ask to install Rosetta** to open the Mac app. Its program was a script, which macOS treats as an Intel app; it's now a small program for both Apple and Intel chips that starts the same script.
- **A damaged `data/secrets.json` stops the server with a clear message.** Before, it started over silently: new passwords, no Gemini key (simulated captions) and two-factor sign-in off, and the next save wiped the rest.
- **The dashboard and the organizers' phones warn when transcripts can't be saved** (a full disk, a removed folder): a "transcripts not being saved" alert, until saving works again. Before, captions kept showing but were lost without a word.
- **Settings files survive a power cut or full disk mid-save**: rooms, setup, sign-ins, passwords, glossary, agenda and each talk's details are written to a temporary file first and then swapped in.
- **Failed sign-ins are counted per real visitor.** A device on the venue Wi-Fi could fake the `X-Forwarded-For` header to get a fresh allowance for every password guess; proxy headers now count only from the proxies `TRUST_PROXY` trusts, the same rule the web server uses.
- **Cleaning up a cancelled recording on Windows no longer pauses the server** (up to 1.5 s of frozen captions in every room): the retries run in the background.

## [0.6.1] - 2026-10-09

### Fixed

- Captions no longer arrive 15–30 seconds late with Transcribe Live when the sound is loud, for example a talk played from a browser tab. A pause between sentences now counts as quiet compared with the speaker's own voice, not compared with a fixed level, so the captions come every few seconds at any volume.

## [0.6.0] - 2026-10-09

Captions for about a quarter of the cost: rooms transcribe with Gemini's new Transcribe Live by default, and the speech model can be picked in Settings.

### Added

- **Choose the speech model from the dashboard** (**Settings → Speech model**): *Captions only* (Transcribe Live, about US$ 0.54 per room-hour; the default, recommended when nobody needs the translated voice 🎧, but speakers who switch language mid-talk get less clever captions) or *Captions + translated voice* (Live Translate, about US$ 2.2 per room-hour). No `.env` edit or restart needed. Running `text`-mode rooms reconnect with the new model at once (captions pause a few seconds, and the dashboard asks first while a room is live); the choice is kept in `data/setup.json`, recorded in **History** and can be undone. `TRANSCRIBE_MODEL` in `.env` still wins, and the dashboard then shows it without letting anyone change it. The engine chip at the top says which one is in use in plain words (*Gemini · Captions only*), with the exact model names on hover. API: `speechModel` in `GET`/`PUT /api/setup` and in the dashboard feed.

- **`npm run compare-transcribe`** plays the bundled talks through Live Translate and Transcribe Live at once, in real time, and reports words right against each talk's script, the delay from speech to first caption, whether each piece of speech comes with its language, and the cost per hour (from the usage Google reports, when it adds up). The report goes to `data/transcribe-compare-*.json`. Results: [Latency](docs/latency.md#which-speech-model).

### Changed

- **Breaking: Captions only is the default speech model, about US$ 0.54 per room-hour instead of US$ 2.2.** `text`-mode rooms (the default mode) now transcribe the speaker with Gemini 3.5 Transcribe Live (`gemini-3.5-transcribe-live`) instead of Live Translate, which the app only used for its transcription in that mode. Measured on the three bundled talks with a real key: as accurate (0.6–2.2 % of words wrong in English, 0 % in Spanish, against 0–1.1 % and 0 %), first provisional words in 1.2 s instead of about 3 s, and finished text as fast (about 3 s). What changes: no translated voice in headphones (🎧); a speaker who switches language mid-talk still gets captions, but the track of the language they switched to shows a "translation" into that same language instead of their words; and while text translation is rate-limited, that language waits instead of showing Live Translate's captions. To keep the translated voice, pick **Captions + translated voice** in **Settings → Speech model**, or set `TRANSCRIBE_MODEL=off`. `live` and `hybrid` rooms keep Live Translate. Transcribe Live waits for a long silence before finishing a sentence (23–48 s on the samples), so the app tells it when the speaker pauses for 0.3 s (`VAD_SILENCE_MS` if set), as Google recommends; it also adds the space Transcribe Live leaves out between sentences. The dashboard's cost estimate uses each model's price. The website, README and docs show the new price.
- **Settings explains why "This computer" can't be picked.** When the server wasn't started with local mode or the offline backup, **Settings → AI and offline backup** now says it needs the Whisper speech server and Ollama running on this computer, and gives the command to start them (`npm run local -- --fallback`, or `npm run local` for this computer only). Before, the option was just greyed out (or the section was hidden without a Gemini key at startup). The dashboard feed's `failover` gains `backup`.

### Fixed

- **`npm run local -- --fallback` now accepts a Gemini key pasted in the dashboard.** Before, it stopped with "set GEMINI_API_KEY in .env first" unless the key was in `.env`, even though Settings tells people to run that command. It now asks the server's own settings, so a key saved from the dashboard (in `data/secrets.json`, or `DATA_DIR`) counts too; the message still appears when there's no key anywhere.
- **Windows:** cancelling a recording while it was being read left its temporary folder behind (Windows can't delete a file ffmpeg still has open); the job now deletes it once the decoder has stopped. The server can also be stopped by the program that started it with `child.send('shutdown')`, the same clean stop as Ctrl+C (on Windows, `child.kill()` ends a process at once), which the restart test uses there.

## [0.5.0] - 2026-10-09

Getting audio in, made solid after a hands-on review: recordings captioned in minutes, room audio that survives a restart, setup in plain words, and the room's sound on phones.

### Added

- **Caption a recording, much faster than real time** (dashboard → **Transcripts** → **Caption a recording**, or drop a file on that view). Choose or drop any audio or video file from your computer, pick the room, the spoken language (or *Detect automatically*) and the caption languages (the room's by default), see how long it will take and, with Gemini, about what it costs, then follow a progress bar. The result is a normal transcript of the room, so the exports, **Download all (.zip)**, the event report and the AI summary work on it. Before, every way to caption a file played it at 1×: an hour-long recording took an hour, and a room's file had to sit in `samples/`. Now the simulated AI does the 58-second sample in 0.1 s, and local mode in 17 s on a MacBook Pro M3 Pro (whisper-small on the CPU, gemma3:4b); a 3-minute video took 73 s. With Gemini (the regular API, not Live; `RECORDING_MODEL`, `gemini-3.5-flash-lite` by default), pieces of up to 5½ minutes are transcribed four at a time with timestamps, and sentences are translated 25 per request: about US$ 0.11 an hour plus US$ 0.05 per language. Nothing goes through a live room, and a live room comes first when both need the AI. Admin only. The file is uploaded in 16 MB pieces (`RECORDING_MAX_MB`, 2 GB) to a temporary folder, ffmpeg checks it's audio or video before anything else (no playlists), and the folder is deleted when the job ends. `npm run subtitle` keeps its options but uses this path, so it no longer plays the file in real time (`--room` also keeps the transcript). API: `/api/recordings`. Guide: [Caption a recording](docs/recording.md).
- **Every transcript in one .zip** (dashboard → **Transcripts** → **Download all (.zip)**, or `GET /api/transcripts.zip?day=&room=` for scripts; admin only). A folder per room and per talk (date, time and title), with SRT, VTT and TXT of the original and of every language the talk was translated into, like the bulk export of the captioning services used at big conferences. Before, it was one talk and one language at a time. In Just for me, only your own transcripts. Written with a small ZIP writer of its own (`src/zip.js`), so no new dependency.
- **The room's sound on phones** (assistive listening). People with hearing aids, cochlear implants or earbuds can hear the room on their phone, as some captioning services offer: **Original → 🎧 Listen**. It's a setting per room, off by default (**Rooms → Edit → The room's sound on phones**), because anyone with the room's link can then listen; the dialog says so. It plays with the iPhone's silent switch on, keeps going through breaks and music (it's the room's sound, not the captions), never plays in Just for me, and arrives about 0.24 s after the room's microphone. Each phone gets 128 kbit/s: 16 kHz μ-law, half the 16-bit audio the server receives. With 50 and 200 phones on one room the server used 1.8 % and 3.1 % of one CPU core (1.2 % with none) and sent 6.4 and 25.6 Mbit/s, so the venue's Wi-Fi is the limit: 100 phones per room by default (`ROOM_SOUND_MAX`, or per room in its dialog). The next phone is told the room's sound is full and that captions keep working. The room's card on the dashboard shows how many are listening. Numbers and how to check the Wi-Fi: [accessibility](docs/accessibility.md#hearing-the-room-on-a-phone). `npm run loadtest -- --listeners N` measures it. API: `/ws/view?audio=orig`, `listen` in `hello`, `roomSound` and `roomSoundMax` on rooms, `opencaptions_room_sound_listeners`.

### Changed

- **Getting sound into a room, without reading docs or knowing the words.** A first-time organizer found the way in hard to find and full of technical words ("ingest", "pull", "token"). Now:
  - **The setup wizard's step 7** shows each way in on screen, per room. *A microphone or the sound desk, into a computer*: what to plug in where, **Open the sound page here**, and **Link for another computer** (with a QR code). *OBS, vMix or another streaming app*: **Get an address for this room** sets the room up and shows the RTMP server and stream key (or an SRT address) to paste, with copy buttons; each room gets its own port. *A recording* opens **Transcripts → Caption a recording** for that room. The GitHub guide stays as a "More details" link. Leaving the wizard (say, to open the sound page) and coming back from the dashboard resumes at the same step instead of step 1.
  - **Room links** for the computer next to the stage (**Screens and QR → Computer next to the stage**, or the wizard): a link and QR code that work once, for 30 minutes, and sign that browser in to send the room's sound and nothing else. Nobody has to find the room-computer password, which the server only printed in its own terminal, and it never travels. The session shows in **Settings → Access** as "Room computer · <room>" and can be signed out there (`POST /api/ingest/link`, `POST /api/ingest/link/use`).
  - **The room's sound page** (`/ingest.html`) is titled *Send this room's sound* (tab: *Room sound*), was *Stage audio ingest* (and *Ingesta de audio* in the tab before the page was translated). The password box only appears when this computer can't send sound, and says what to do: open the room link, or type the room-computer password and where to find it. Sources, status chips, the AI's state and alerts read in plain words in both languages.
  - **The dashboard:** a room without sound says *No sound yet · Open this room's sound page on the computer next to the stage* on its card, with **Open the sound page** and **Link for another computer**; one waiting for OBS or vMix says *Waiting for the stream*, with **See the address**. The room form's *Audio pull (optional): SRT/RTMP/HLS/HTTP or file — pulled by the server with ffmpeg* is *Sound from a stream or a file (optional)*, with a line on when to use it. A file outside `samples/` is refused with what to do instead of *local files must be inside samples/ or MEDIA_DIR*.
- **Alerts in Settings, redone.** Each destination was a collapsed row: you clicked its description to open it, and its steps, the language, Save and the pause links were squeezed into one long column. Now the card shows what triggers an alert and the destinations as tiles, each saying whether it's connected. A tile opens its own dialog with roomy steps, and **Save and send a test** tests that destination alone (`POST /api/alerts/test` takes a `type`). The language is saved as soon as it's picked. The card went from about 930 to 400 pixels tall.
- **No brand in titles.** The AI options are *In the cloud* and *On your own computer* on the website, in Settings, the AI mode selector, the setup wizard and Just for me; Gemini (Google's) and the open models are named in the descriptions. The website's cloud option has its own illustration now, as the local one did.
- The Integrations page listed Microsoft Teams for alerts (they go to ntfy, Telegram, Slack, Discord or a webhook).

- **eslint 10** (with `@eslint/js` 10, which only work together). Its new recommended rules found two values assigned and then overwritten, and two errors that dropped the original one (now kept as `cause`). Dependabot now sends the eslint packages in one pull request, and keeps `@types/node` off major versions newer than the Node.js line the type check targets.

### Fixed

- **A server restart stopped every room's audio for good.** Stopping the server (Ctrl+C, an update) told every room computer that another source had taken its room (WebSocket close code `4000`): the audio page went back to *Start* and never reconnected, although it promises to; `npm run feed` quit; the agent waited 60 s. Now they hear `1012` *server restarting*. The audio page says *reconnecting…* while the server is away and sends what it buffered once it's back; `npm run feed` keeps its input playing and reconnects (it also quit on any dropped connection before, and would have started a file over); the agent is back within seconds. While stopping, the server refuses new connections, so a quick reconnect isn't told its room doesn't exist. `4000` now only means another source took the room. A deleted room also closes with `1012` (*room removed*); reconnecting then gets `4004`, and the audio page says *unknown room* instead of *reconnecting…* forever.
- **Audio files replayed endlessly.** A recording played on the audio page started over at its end, again and again (an 8-second file every 8 s), and a file set as a room's sound (**Rooms → Edit → Sound from a stream or a file**) started over a second after it ended even with **Loop** off. Each time captioned the same talk again and kept the paid AI session open. Now a file plays once. The audio page stops and says *file finished*, with **Start again**. The room's file ends with *pull finished* in the log and leaves the room with no audio source; it also comes off the room's settings, so a restart or a room computer leaving doesn't play it again from the top. The bundled test talk and **Loop** still loop, and live streams (SRT, RTMP, HLS) are still reconnected whenever they end. A file ffmpeg can't read is now reported as an error instead of looking like a file that finished.
- **Docker kept running an old version.** The image on GitHub is rebuilt on every change, but `docker run` reuses the copy it downloaded the first time, and `docker compose up -d` (without `--build`) reused the image built the first time. The `docker run` commands in the README, the deployment guide, the website and the release notes now include `--pull always`, and Compose always builds from the folder (`pull_policy: build`).
- **Local mode could lose a sentence when Whisper's later pass came back nearly empty.** In a live run of the Spanish sample, one pass heard 22 words ("carteles fáciles de leer… de personas mayores"), the next passes and the final one returned "la", and about ten seconds of speech never reached phones or translations. Now a pass that hears under a third of what an earlier pass of the same speech heard (from 6 words up) doesn't replace the words on screen; a final pass like that is retried once without Whisper's prompt (the previous sentences), and if it still comes back empty-handed the words the earlier passes heard are kept. Each case is logged and counted (`collapses` in the room's engine stats), so it can be traced if it happens again.
- **The event report and the dashboard's log showed Just for me.** In event mode, the report (`/report.html`, `GET /api/report` and its CSV), which the crew can read, listed the personal room's calls with their titles, length, words and speakers, and the dashboard's log showed their titles and corrected captions. In Just for me, the report listed the event's rooms. Both now keep to the rooms the rest of the app shows.
- A phone more than 3 s behind on the translated voice played two pieces of audio at once while it caught up. It now skips the late audio instead.
- The simulated AI (`ENGINE=mock`, used by the tests and demos) threw away audio while it was "connecting", so a test failed on the Linux CI runners, whose timers are precise. It now keeps that audio and sends it once connected, as the Gemini engine does.

## [0.4.1] - 2026-10-08

Reading options from the captioning services used at big conferences, and fixes found right after 0.4.0.

### Added

- **Whole sentences** (phones, **Aa → Captions**): a caption appears once its sentence is finished and doesn't change after that, for people who find words appearing one by one hard to follow. Word by word stays the default.
- **High contrast** (phones and transcripts, **Aa → Theme**): pure black and white, older lines not dimmed, heavier text, the original in yellow. For low vision.
- **Who can see what** ([security guide](docs/security-guide.md#who-can-see-what)): every kind of data against the audience, crew, admin and Just for me, in one table. **Pages and where they lead** ([architecture](docs/architecture.md#pages-and-where-they-lead)): every page, who opens it, how they get there and what happens when something is wrong.

### Fixed

- **Gemini keys made since May 2026 were refused.** AI Studio now only creates "auth keys", which start with `AQ.` (about 53 characters); the dashboard, the welcome wizard and `npm run setup` only accepted the older `AIza…` format. Now only copy-paste slips are refused (spaces, a cut-off key) and Google decides whether the key works. Live captions, translation and the key check were verified with a real `AQ.` key.
- **The agenda could pause a room again right after the crew resumed it.** During an agenda break (coffee, lunch), a break the crew, the room's computer or the vision mixer started or ended before the agenda's own one kicked in wasn't remembered, so the agenda paused the room at the next quiet moment. Now their decision wins for that slot, as a manual **New talk** does.
- **Caption pages set a cookie in 0.4.0**, breaking the privacy promise that they set none: the fresh start told pages their data folder that way. Now pages ask `GET /api/instance` instead, and the first page after a change reloads once without the old choices.
- A fresh start's temporary folder is also removed when the terminal window is closed, not only with Ctrl+C.
- A half-typed API key is no longer wiped when the Settings panel refreshes while you click elsewhere.
- The test suite hung on Windows (a process stopped twice); a test that hangs now fails after 2 minutes, and CI stops after 15.

## [0.4.0] - 2026-10-07

What a professional event needs beyond captions, measured against the AI captioning services used at big conferences.

### Added

- **Smooth captions.** The AI sends words in bursts and sometimes rewrites the last ones; every caption display used to show them as they came, and the stage screen, the overlay and the floating window cut the text by character count, so the visible lines re-wrapped with every new word. Now words come out one by one at the speaker's own pace (measured from how fast they arrive, never more than ~1.2 s behind), a word the AI keeps rewriting waits a moment until it settles, and lines roll up like TV captions: new words go on the last line, everything slides up one line when it's full, and old lines leave whole, so the visible ones never move sideways. On phones, the presenter screen, the overlay, the floating window and Just for me. Measured in headless Chrome on a replayed talk: one word at a time, no line re-wrapped. Respects *reduce motion*.
- **Captions don't blink at the end of the line.** The lime highlighter jumped to every new word, three times a second, and read as "still thinking"; Just for me also redrew every paragraph on every word of either language, replaying it. Now each new word fades in once, and only the caption that changed is touched (measured on Just for me and the phone page with local mode: 0 paragraphs redrawn in 75 s, one fade per word).
- **Paragraphs end with a sentence.** The local engine ends a caption at every pause, often mid-sentence, and each one used to be its own paragraph. On Just for me and phones, captions now flow into paragraphs that end with a sentence; in the transcript page and the .txt download too, which broke at every 4-second pause (on a 35-minute talk in local mode: 28 of 37 paragraphs ended mid-sentence before, 1 of 69 now).
- **Start from nothing, for testing** (`FRESH=1`, or `npm start -- --fresh` / `npm run local -- --fresh`): a new, empty data folder in a temporary place, deleted when the server stops. Your `data/` folder isn't touched, and `.env` still applies. Browsers that open it forget the choices and tips they remembered (pages now learn which data folder they belong to).
- **Back to Just for me from the dashboard** (**Settings → Just for me**), with a warning when rooms are live. Blocked in Event mode, since it takes the event offline.
- **Breaks.** Captions pause on purpose and every screen says so: phones show a banner and the presenter screen a card with *Back at 11:30* and the next talk; the overlay hides. A break starts from **Break** on the room's card, the **B** key on the room's audio page, the agenda, or the vision mixer, and ends with **Resume captions**, **Next talk**, or the next talk's slot. No audio goes to the AI meanwhile (no cost).
- **Breaks from the agenda.** Rows like *Coffee break*, *Almuerzo* or *Receso* (with no speaker), Sessionize service sessions, and breaks without a room (for every room) are kept as breaks. They start once the room is quiet, so a talk running over is never cut, and end early if people speak for a while.
- **Breaks from vMix or OBS** (**Integrations → Breaks from the vision mixer**): when the program output switches to a scene or input whose name says break (Break, Pausa, Publicidad, BRB, Starting soon…), that room's captions pause; switching back resumes them. vMix through its Web Controller API, OBS 28+ through obs-websocket v5 with its password (kept as a secret).
- **Music isn't captioned.** Walk-in music, a sponsor video or a song between talks is recognized after about ten seconds and captions pause (♪ on the screens and the overlay, at no cost) until someone speaks; the seconds before the voice is confirmed are sent then, so the first words aren't lost. Tuned on talks in English, Spanish and Portuguese (alone and over background music) and 19 music tracks: no speech was ever taken for music, 18 of 19 tracks were detected. **It's a talk: caption anyway** on the card, and a per-room setting, for talks with a soundtrack or music classes. `MUSIC_GUARD=off` turns it off.
- **Backup audio for each room.** A second computer (or another output of the sound desk) connects as the room's backup (**This is the room's backup** on the audio page, or `agent.js --backup`) and stands by. It takes over by itself when the main source stops sending (3 s) or goes silent while the backup still hears the room (20 s: a pulled fader, a loose cable), and hands back after the main one has sent sound for 10 s. The card says which is on air, and an alert says when the backup is.
- **Fix a caption live.** **See details → Fix captions** on a room card lists the latest sentences in any language; a correction replaces the caption on every phone, screen and overlay at once, and the transcript keeps it. Changing a single word offers to always write it that way (a glossary correction, also added to the AI's vocabulary, undoable from History).
- **Correct a transcript afterwards.** On a transcript's page, admins press **Correct** and edit any sentence in place; downloads (TXT, SRT, VTT) use the corrected text.
- **Listen in any language.** The 🎧 button reads the translation aloud with the phone's own voice in languages where the AI's natural voice isn't running (it plays the AI's voice where it is). Free and offline; when the voice falls behind, it skips ahead instead of drifting further from the room.
- **82 caption languages** (from 40): Afrikaans, Amharic, Armenian, Georgian, Hausa, Igbo, Yoruba, Zulu, Khmer, Lao, Burmese, Nepali, Sinhala, the Balkan and Baltic languages and more.

### Changed

- **"Use it for events" explains itself in the page** instead of a browser pop-up: what stays (your transcripts, still private; your AI; Just for me at `/me.html`) and what changes (the dashboard opens first, the audience pages open to anyone who reaches the computer, what the AI costs per room or how many rooms this computer keeps up with). The first time, the event's setup wizard comes next.
- **Any language can be removed in Settings**, also Spanish, English and Portuguese from `config/event.json`, as long as no room uses it (it says which room does) and one language is left. Removed ones can be added back.
- **Local mode translates whole sentences.** A caption that ends at a pause mid-sentence waits up to 6 s for the rest instead of being translated alone ("as muchas preguntas", "zonas rurales. Clínicas."). The previous sentences go to the model as earlier turns with their translations: written into the message, `gemma3:4b` copied that instruction into 4 of 90 captions of a real talk and repeated earlier captions in 3; now none. A translation that still starts with the previous captions is cut back to the new part.
- **The AI gets every language's name, not its code.** Translations and summaries were asked for "into gn" or "into no" for every language except six; now "into Guarani", "into Norwegian (Bokmål)".
- **YouTube Live captions are timed to when the words were said** (the talk's start plus the caption's start, corrected for the AI's delay) instead of when they were sent, so they line up with the video. Corrections aren't resent to Zoom, YouTube or Teams.
- **The room's audio page keeps the computer awake** while it's sending (on localhost or HTTPS), and shows what the room sounds like (voice, music, silence).
- A transcript line saved twice with the same id (a correction, or a translation that finished late) is read once, with the newest text.

### Fixed

- **The stream overlay showed the word "OpenCaptions" next to the captions.** Its heading for screen readers was hidden by a style the overlay doesn't load, so it appeared on the livestream. Since 0.2.0.

## [0.3.1] - 2026-10-06

### Added

- **Just for me notices a call app.** When Zoom, Microsoft Teams, Webex, FaceTime, Discord, Skype or GoTo Meeting is open, the personal page says how to caption the call. On Windows, it offers **Both** with the whole computer's sound in one click. On a Mac, where browsers can't capture another app's sound, it suggests joining the call in the browser. Only the names of running programs are checked, on this computer; a call in a browser tab can't be seen.
- **Captions in your language from the start:** Just for me translates into the computer's language by default (the browser's first language), and the pages already follow it. Choosing another language or *Don't translate* is remembered.

### Changed

- **Just for me has no event:** the room list, the audience and stage pages, the overlay, the kit, the report and the dashboard all lead to the personal page; no event name appears (it's kept for going back to events); and the transcript list is **My transcripts**, without a room filter, with its back link to your captions.

### Fixed

- **Buttons side by side line up:** a button with an icon (like **Edit** in Rooms) and one without (**Delete**) no longer sit at different heights.
- **The accessibility check runs on GitHub again:** Chrome on GitHub's Ubuntu runners now starts without its sandbox (only on CI), and if it can't start the check says why instead of crashing.

## [0.3.0] - 2026-10-05

### Added

- **The welcome screen asks what you want captions for,** with two big illustrated choices: *For an event* or *Just for me*.
- **Just for me: microphone and computer sound at once** (**Both**), to caption both sides of a call. The page suggests headphones, so the microphone doesn't pick up the speakers.
- **Just for me (personal mode).** The same app now also captions your own computer: choose **Just for me** on the welcome screen. Listen to the **microphone** (you, a conversation in the room) or the **computer's sound** (a video call, a video, a class: the whole computer on Windows, a tab on a Mac), translate into any of 40 languages, read in big text or in a **floating window** over everything, and keep a transcript to search, summarize or download. Nothing is public in this mode, not even on your Wi-Fi: captions and transcripts need this computer or a sign-in. Guide: [docs/personal.md](docs/personal.md).
- **Delete a transcript for good** from the dashboard's Transcripts (`DELETE /api/stages/:id/talks/:talk`).
- **Captions inside Zoom, YouTube Live and Microsoft Teams.** A new **Integrations** page in the dashboard: paste a meeting's or stream's caption link (Zoom's API token, YouTube's Captions ingestion URL, Teams' CART link), pick the room and language, and its captions appear inside the meeting or stream, translated if you like. Each connector shows what it sent or why it fails, and has a **Test** button. Links are kept with the secrets, and only each platform's own address is accepted. Guide: [docs/integrations.md](docs/integrations.md).
- **Webhooks:** each caption and/or each finished talk (with its transcript link), as JSON signed with HMAC-SHA256, to any system: an intranet, an archive, Zapier or Make.
- **Agenda import from Sessionize or a calendar link** (Google Calendar, Outlook, any `.ics`), on the Agenda page, with the same preview and undo as a pasted agenda. **Import again** re-reads it after changes. Tested against Sessionize's live demo event.
- **Deploy to Render, Fly.io or Railway** in a few minutes: `render.yaml` (a Deploy button in the README), `fly.toml` and `railway.json`, with a persistent disk and a server that never sleeps. On those platforms OpenCaptions finds its public address by itself.
- **Any language, without editing files.** The dashboard's **Settings → Languages** and the wizard's *Another language* add French, German, Japanese and 30-odd more (each by its own name). Then pick them in each room. A language a room still uses can't be removed by mistake.
- **Who can read transcripts is a dashboard setting:** **Settings → Transcripts for the audience** (only the talk in progress, every talk, or none).
- **The dashboard warns when the free public address changed** since the last start, so printed QR codes point nowhere, with a link to reprint them. The phone alert for it now also works across restarts.
- The wizard's summary warns when its address is `localhost`, which phones can't open, before anyone prints QR codes.
- New illustrations in the same hand-drawn style: the wizard's AI and phones steps have their own, the website's *Made for event day* section has three new panels (alerts on your phone, who's speaking, the event report) and its download section a picture, and an empty transcript library shows one instead of an icon.
- **A real demo on the website:** 30 seconds of a talk captioned live in Spanish, on the stage screen and on a phone, playing silently like a GIF on the website's dark band (no player controls, no frame). It's the real app with the AI played back from a recording, made by `npm run demo:record` (headless Chrome and ffmpeg), so it can be redone whenever the screens change.
- *How it works* has an illustration for each step (connecting the sound desk, the AI translating, everyone following along), and the feature cards' illustrations now fill the top of the card instead of sitting in a framed box.
- Three of the *Made for event day* panels are animated too (the laptop that keeps captioning offline, the phone that buzzes, the Q&A).
- The website's main illustration now moves: a five-second seamless loop (captions appearing on the phones and the stage screen, the audience reading), made with Higgsfield (Kling) from the illustration itself. About 100 KB each. Videos start only when they scroll into view, pause when they leave, and stay still for people who turn on "reduce motion".
- The QR posters show a small "scan me" pictogram next to the instructions, in black only so it prints anywhere. Posters still fit on one A4 page.
- **Guides on the website,** in English and Spanish, for what organizers search for: live captions for conferences, how to caption an event step by step, a FAQ (cost, accuracy, languages, offline use, privacy) and the captioning options compared. Each is an HTML fragment in `site/pages/<lang>/`; `scripts/site.js` gives it the shared layout and links it from the home page's footer. A test checks that every guide has its pair in the other language and that links resolve.
- The website tells search engines what it is: a generated sitemap (every page, both languages, and the demo video), `robots.txt`, and structured data (the app, the demo video, breadcrumbs, articles and the FAQ's questions).

- **[Licenses and responsibilities](docs/legal.md):** what OpenCaptions is made of and under which licenses, the AI providers' terms (including Gemini's free tier using data to improve Google's products), what organizers must tell speakers and the audience, and a ready-made notice in English and Spanish. The README, the FAQ and both event-day checklists point to it.

- **Privacy policy and accessibility statement** on the website, in English and Spanish, with a footer row that also links the code of conduct, the security policy and the license. The privacy policy describes visitor statistics only when they're turned on. A `security.txt` (RFC 9116) tells researchers how to report a vulnerability.
- **The accessibility check covers the website too:** `npm run a11y` builds it and checks every page in the sitemap. It found and we fixed a code box that keyboards couldn't scroll and two tables with an empty header.
- **By the numbers** on the website: measured facts (2–3 s from speech to caption, 150 phones in a rehearsal, about US$2.2 per room-hour, 10 rooms on a small server) that count up as they come into view.
- **Search engines:** organization and website structured data, descriptive image descriptions, a bilingual 404 page, an `llms.txt` summary for AI search tools, IndexNow notifications to Bing and others after every deploy, and optional Google and Bing verification codes and GoatCounter statistics through repository variables.
- **A lighter home page:** screenshots served as WebP and loaded only when the visitor gets near them, and the interface fonts preloaded. The home page went from 2.3 MB to under 1 MB.

### Changed

- **Just for me stays just for you.** The choice is remembered and the app opens straight to your captions. The personal page has **My transcripts** and a quieter **Use it for events** (it asks first) instead of a link to the event dashboard. In personal mode the room list and the transcript library show only your room, never an event's; in event mode your personal room and its transcripts stay private and out of the event's lists.
- **A level meter for each sound source** on the Just for me page: one for the microphone, one for the computer's sound, and both with **Both**, so you can see each one is heard. The meters now line up with the Start button.
- **Delete a transcript from its own page** (admin only, which includes anyone on the server computer), so personal users never need the event dashboard.
- **Sharper website:** every illustration has a 2× version for high-resolution screens (served only to them), and the animated loops are now 1600–1800 px wide instead of 960–1080. Upscaled with Higgsfield; the loops stay seamless. The audience, stage, organizer and Just for me illustrations no longer end in an empty band with cut-off legs.
- The website's phone mockup has its notch inside the screen, as on a real phone (it sat on the bezel, and turned light in dark mode).
- The transcript screenshot on the website and in the README shows the current page (line icons, not emoji). `npm run screenshots` retakes it from the real app.
- Transcript search says "1 match", not "1 matches" (and the same in Spanish and Portuguese).
- **Past transcripts are private by default.** The shipped `config/event.json` made every past talk public, though the docs (and the legal page) said only the talk in progress was. Organizers who want a public library choose it in Settings.
- **The crew no longer sees stream keys.** Audio addresses reach crew dashboards with only their scheme and host (`rtmp://host/…`): an RTMP key or SRT passphrase stays with the admins.
- **"Ask the talk" is limited per phone, not per venue.** Phones on one Wi-Fi share a public IP, so 6 questions a minute used to be shared by the whole audience. Now it's 6 per browser (a random id the page keeps), 60 per IP and 30 for the whole server.
- **One person guessing passwords no longer locks out the crew.** Failed sign-ins count per IP and browser (20 per 10 minutes), with a ceiling of 100 per IP.
- WebSocket connections allowed per IP per minute: 6000 (was 3000), so a full venue behind one IP reconnects at once after a restart.
- The glossary can only be read by the crew and admins (`GET /api/glossary`): it can hold names that aren't public yet.
- **Company sign-in with Microsoft's multi-tenant endpoint** (`/common/v2.0`) now requires `OIDC_TENANTS`: without it, any organization's accounts could claim an allowed email.
- **Downloads are pinned and checked:** `cloudflared` (in the app and the Docker image) and `yt-dlp` (Docker) are fixed versions verified against GitHub's SHA-256. GitHub Actions are pinned to commit hashes, and Dependabot (`.github/dependabot.yml`) keeps them and the npm packages current.
- **The website has a Content-Security-Policy:** only its own files, plus the statistics host when statistics are on. The app's pages allow YouTube only on the demo page.
- The live transcript page updates only the paragraph being written instead of rebuilding the whole transcript several times a second: smoother on phones during long talks, and a reader's selection and screen-reader position stay put.
- The agenda accepts `10h30` and `9h` times.
- The Mac app finds Node.js installed with nvm, fnm or volta.
- The server's "memory used" figure is right on macOS (it counted the file cache as used, so it read about 100 %).
- Updated `@google/genai`, `ws` and `dotenv` (minor versions).
- **Fonts are served by OpenCaptions itself** (`public/fonts/`, with their licenses) instead of Google Fonts. No page, including the audience's, sends visitors' addresses to Google any more (some courts in the EU found that unlawful without consent), the fonts work offline in local mode, and the Content-Security-Policy no longer allows Google's font servers. `scripts/fetch-fonts.js` updates them.
- The website names the warnings people actually see the first time they open the app ("could not verify" on a Mac, "protected your PC" on Windows).
- CI and release workflows use the current versions of GitHub's actions (no more Node.js 20 deprecation notices).

### Fixed

- The Windows app printed "[glossary] reload failed … ENOENT" at every start, because there's no glossary file until you save one. A missing glossary is now simply empty, and saving one later still applies it straight away.
- **Security: other websites could change settings through the server computer's browser.** On the computer running OpenCaptions no password is asked, and those requests skipped the check that refuses changes sent from another website. A page open in the organizer's browser could have restarted rooms, started a new talk or turned event mode on and off. Every change from a browser must now come from OpenCaptions' own pages. Scripts are unaffected. A test covers it.
- **Signing a device out now also cuts its open dashboard.** Before, a lost laptop that was signed out kept receiving the rooms' live status until someone reloaded its page.
- **The transcript library could freeze live captions.** Listing past talks re-read every saved transcript once per talk, on the thread that also sends captions: with 60 one-hour talks each visit to `/talks.html` took about 1.8 s, during which no captions went out. Summaries and recently read transcripts are now cached until their files change (0.2 s the first time, about 5 ms after).
- **A glossary typo could garble every caption.** A correction whose "from" was only `|` or spaces matched the empty string, so its replacement was written after almost every word of every live caption. Such corrections are now refused when saved and ignored if they're already in the file.
- With `RETENTION_DAYS` set, a stray file in the transcripts folder (such as the `.DS_Store` macOS Finder creates) crashed the server at startup.
- A crew member sending a room change they aren't allowed to make is refused before anything else happens. Their audio address used to be looked up on the network first.
- Transcript downloads build their file name only from safe characters. A link with a quote in the language could produce a broken `Content-Disposition` header.
- Five dashboard and demo messages stayed in Spanish for English users ("No se pudo iniciar", "(opcional)" and others): their dictionary entries had a space at the edge, which the lookup never matched.
- Renaming the event together with an invalid time zone renamed it in memory and in the history, but not on disk, and answered with an error. Now nothing changes unless everything is valid.
- Searching a transcript for "amp" or "lt" no longer garbles `&` and `<` in the text.
- **Linux service install:** the steps in `deploy/opencaptions.service` left `.env` owned by root with `chmod 600`, so the server (running as the `opencaptions` user) couldn't read it and silently ignored the passwords, public address and API key there. The steps now give the file to that user.
- `npm run setup` now makes `.env` readable only by you even when the file already existed (copied from `.env.example`). Before, only a new file got those permissions.
- **macOS room agent** (`deploy/com.opencaptions.agent.plist`): the ingest password moved from the command line, where any user could see it with `ps`, to `EnvironmentVariables`; the file is `chmod 600` when installed, and the steps say where `node` is on Apple Silicon Macs.
- A phone that went to sleep during a talk could show frozen captions when it woke up, until the connection timed out. The captions page now reconnects by itself after more than 20 seconds in the background and reloads what was said.
- The QR kit's warning about an address phones can't open now points to the dashboard's Settings instead of the `PUBLIC_URL` variable.
- **The sample talks are read by Kokoro now,** an open text-to-speech model (Apache-2.0). They used to be made with the voices built into macOS, whose license doesn't allow sharing what they say. Same scripts and length; Whisper still transcribes them with no errors. `scripts/make-samples.sh` rebuilds them on any system with Python and ffmpeg.
- The documentation link test used a JavaScript feature missing from Node.js 20, so CI failed there.

## [0.2.0] - 2026-10-04

The release that makes OpenCaptions ready for organizers who don't use a terminal, and safe to hand to a crew.

**Highlights**

- **Start without the terminal:** download the Mac app or the Windows launcher from the release page and open it, or run the published Docker image. The welcome wizard asks for the event, the rooms and the languages, connects Gemini with your API key and creates a public HTTPS address for the QR codes.
- **A dashboard you can't break by accident:** Event mode, history with undo, a trash for rooms, a review step in the wizard.
- **Safer sign-in:** sessions instead of passwords in the browser, a crew role for volunteers, two-factor codes, company sign-in (Google, Microsoft, any OpenID Connect provider).
- **For event day:** alerts on your phone, who's-speaking labels, an event report, an offline backup when the internet drops.
- **Accessibility:** every page passes WCAG 2.2 AA checks (axe-core), and screen readers read each caption once.

### Added — a production dashboard that protects the event manager's work

- **New dashboard layout:** a sidebar with Live, Rooms, Agenda, Glossary, Screens and QR, Transcripts, History and Settings. The Live view shows only what matters during the event; setup tools moved to their own pages, and the AI switch and setup wizard to Settings.
- **Event mode:** locks the setup on the server while the event is live (`POST /api/lock`; setup endpoints answer `423`). Starting the next talk, renaming the current one, reconnecting a room and the AI switch keep working.
- **History and undo:** every setup change (rooms, agenda, glossary, event name, AI mode) is recorded in `data/history.jsonl` with what it replaced, and can be undone (`GET /api/history`, `POST /api/history/:id/undo`). Each save shows an **Undo** button right away. Deleted rooms go to a trash and can be restored exactly as they were.
- **Overrun alert:** when the agenda says a new talk has started but the speaker is still going, the room's card says how many minutes over it is and offers **Start "…"** with one click (`dueTalk` in the room status).
- **Safer editing:** real confirmation dialogs instead of browser pop-ups; pasting an agenda shows what will be added and removed before replacing it (`PUT /api/schedule?dryRun=1`); the glossary is a table of terms and corrections instead of raw JSON.
- **The setup wizard no longer deletes anything silently:** it collects answers, then shows a review of every change. Rooms with transcripts are only removed if ticked, rooms with their own language setup keep it unless ticked, and nothing can be applied in Event mode.

### Added — set up from the browser, no terminal needed

- **API key in the dashboard:** the welcome wizard's AI step and **Settings → Gemini** explain where to get a key, check it with Google and connect it. Rooms on simulated captions switch to Gemini right away. The key is kept in `data/secrets.json` (mode 600), wins over `GEMINI_API_KEY`, and is never sent to a browser. Errors are explained (wrong format, rejected, project can't use Gemini, no free quota left, no internet with "Save it anyway"). `POST /api/ai/key/check`, `PUT` and `DELETE /api/ai/key`.
- **One-click public address:** the wizard's new "Phones" step and **Settings → Public address** start Cloudflare Tunnel: a free `trycloudflare.com` HTTPS address with no account, or a fixed address on your own domain with a tunnel token. `cloudflared` is downloaded the first time (the Docker image includes it). The link appears once it answers from the internet; it comes back after a restart, reconnects if `cloudflared` stops, and warns when a quick address changed. `POST /api/tunnel`, `TUNNEL`, `TUNNEL_HOST`, `CLOUDFLARED_PATH`. See [Deployment](docs/deployment.md#one-click-public-address).
- **QR codes never point at `localhost`:** without a public address, a dashboard opened as `localhost` gives phones this computer's Wi-Fi address.
- **Desktop downloads:** every release attaches `OpenCaptions-mac.zip` (an app with the OpenCaptions icon) and `OpenCaptions-windows.zip` (`Start OpenCaptions.exe`, a small launcher with the icon, built in CI). They point to the Node.js download if it's missing, install the libraries the first time, start the server in a terminal window and open the dashboard; started twice, they just reopen it. Data is kept outside the app (`~/Library/Application Support/OpenCaptions/data`, `%LOCALAPPDATA%\OpenCaptions\data`), so updating is replacing the app. Developers use `npm run app`; `--open` on the server opens the dashboard. Built with `npm run package`; see [ADR 0011](docs/adr/0011-desktop-launchers.md).
- **Published Docker image:** `ghcr.io/carraroesteban/opencaptions` (amd64, arm64), built by `.github/workflows/docker.yml` on every push to `main` and every `v*` tag. Runs with `docker run` and two named volumes, nothing to clone or build.
- The setup checklist and the "Simulated mode" badge now lead to Settings instead of `.env`.

### Added — for event day

- **Alerts on your phone:** when nobody is looking at the dashboard, OpenCaptions sends a message through the free ntfy app, Telegram, Slack, Discord or any webhook: a room's audio disconnected or silent, a muted microphone, the AI failing, translations throttled, captions running late, a talk 5 minutes past the agenda, the offline backup switching, no internet, the public address down or changed. Each problem once when it has lasted a little, and once more when it's over; no alerts for rooms the agenda says are off; at most 20 messages per 10 minutes; pause for an hour or until tomorrow. **Settings → Alerts**, `/api/alerts`. Messages in Spanish or English.
- **Who's speaking:** a tap on the room card (the agenda's speakers, the host, the audience in Q&A, or any name) labels the captions from then on. Phones show the name when the speaker changes, transcripts start a new paragraph, WebVTT exports get voice tags (`<v Ana Pérez>`), SRT and TXT name the speaker. `POST /api/stages/:id/speaker`. Gemini Live doesn't tell voices apart, so people set it.
- **Event report** (`/report.html`, from Dashboard → Transcripts): every talk with its length, words, caption languages, peak audience, reading minutes and AI cost, per room and in total, for one day or the whole event. Print it or save it as a PDF, or download a CSV that opens in Excel with its accents. `GET /api/report`, `/api/report.csv`.
- **Accessibility check:** `npm run a11y` runs axe-core (WCAG 2.2 AA) on every page, in light and dark, Spanish and English; CI runs it on every push. It found and we fixed: icon-only and unlabeled controls, faint text in the setup checklist and on the stage screen (the light theme's warning color is a little darker now), missing headings and page regions, and an image with an empty description. Screen readers now read each caption once, when it's final, instead of every word as the line is rewritten. See [Accessibility](docs/accessibility.md).
- **A clear message when Docker can't write its data folder** (the usual Linux permissions problem), with the `chown` command to fix it, instead of a crash.

### Changed — security

- **Strict styles in the Content-Security-Policy:** no more `style=""` attributes (utility classes instead) and no `'unsafe-inline'`; each page's own `<style>` block is allowed by its hash. Injected markup can't restyle a page. A test fails if one comes back.
- **No passwords in WebSocket URLs:** browsers on room computers get a one-minute, single-use ticket (`POST /api/ingest/ticket`) for the audio socket; the dashboard uses its session cookie. `?token=` is refused on sockets. The agent already sent its password in a header.
- The security diagram shows the admin, crew and ingest roles.

### Added — safer dashboard sign-in

- **Sessions instead of a password in the browser:** signing in exchanges the password for an `HttpOnly`, `SameSite=Strict` session cookie that expires (`SESSION_HOURS`, 24 by default). Nothing is kept in `localStorage`; an old `?token=` link is exchanged and removed from the address bar. Changes made with a session must come from the dashboard's own `Origin`.
- **A crew role:** a third password, `CREW_TOKEN` (generated if unset), opens only the live controls (next talk, rename the current talk, reconnect a room, stop a pull, the offline-backup switch) and read-only views. Everything else answers `403`.
- **Settings → Access:** signed-in devices with their names and last activity (sign out one, or every other one), changing generated passwords (shown once; devices signed in with the old one are signed out), two-factor sign-in, and company sign-in status. The History now records who made each change.
- **Two-factor sign-in:** a 6-digit authenticator code on top of the admin password (standard TOTP; each code works once). While on, the admin password alone opens nothing, not even in a script's header.
- **Company sign-in (OpenID Connect):** Google Workspace, Microsoft Entra ID, Okta, Auth0, Keycloak… with PKCE and full ID-token checks, no new dependencies. `OIDC_ISSUER`, `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET`, `OIDC_ADMINS`, `OIDC_CREW`, `OIDC_ONLY`. See [Security](docs/security-guide.md#company-sign-in).
- New sign-in screen in Spanish and English, with the device's name and the code step; `/api/auth/*` endpoints (see the [API reference](docs/reference/api.md#sign-in)).

### Changed — terminal and website

- **A friendlier terminal:** the server's startup screen shows the brand badge, a "Ready" line and what matters (dashboard, the address phones use, rooms, AI, passwords). `npm run local` shows spinners while servers load and progress bars with speed and time left for model downloads; the double-click starter shows a spinner instead of npm's output. Plain text when the output isn't a terminal, or with `NO_COLOR`. Shared code in `src/tty.js`, with no dependencies.
- **Website copy in Spanish rewritten** so it reads naturally instead of translated ("Gobierno y sesiones públicas" instead of "Sesiones públicas y concejos", "Preguntá sobre la charla", "Pantalla junto al escenario"…), and its event-day button now opens the Spanish guide. A few English sentences polished. The "Read the documentation" button pointed to a missing anchor.

### Changed — a new install starts blank

- `config/event.json` now ships with no event name and one room ("Main stage"); the welcome wizard asks for the rest. `config/glossary.json` ships empty, so no example names are sent to the AI as vocabulary. The old example glossary is in `config/glossary.example.json`.
- The dashboard and the wizard ask for the admin token with a sign-in screen that explains where to find it, and check it before saving, instead of a browser pop-up (cancelling the pop-up left an empty dashboard).
- Docker prints a dashboard link that signs in directly (`docker compose logs opencaptions | grep "Open the dashboard"`).

### Fixed

- WebVTT exports escape `&`, `<` and `>` in captions, as the format requires: a caption with "Q&A" made the file invalid for some players.
- `docker compose up` failed on a new install with "required variable TUNNEL_TOKEN is missing a value", even without the tunnel.

### Changed — a tidier project

- **Fewer files at the top of the repository:** the double-click starters moved into the desktop packaging (`deploy/desktop/`), and the contributing guide, security policy and code of conduct into `.github/`, where GitHub still finds them.
- **Time zone from the browser:** the welcome wizard offers the organizer's time zone and saves it (`data/setup.json`); the example `config/event.json` no longer sets one, so agendas no longer assumed Buenos Aires time. A `TZ` set in the environment still wins.
- **Lost the phone with the two-factor codes?** On the server computer itself, Settings → Access can turn two-factor sign-in off without a code.
- Documentation reviewed against the current dashboard (labels, sign-in, roles, downloads), two new ADRs ([0010](docs/adr/0010-sessions-roles-and-company-sign-in.md), [0011](docs/adr/0011-desktop-launchers.md)), and a test that fails when a link or anchor in the Markdown files breaks.
- Unused interface translations removed; `package.json` has a description, homepage, repository and keywords.

### Changed — tests

- Tests run against their own fictional event (`test/fixtures/event.json`, `test/fixtures/glossary.json`) and never read or write `config/`.

### Added — from the roadmap

- **Streaming translation:** when a sentence ends, its translation streams into the caption as Gemini writes it. Measured on Gemini 3.5 Flash-Lite: first translated words after a median 0.61 s instead of 0.69 s, and an average of 0.61 s instead of 0.83 s (slow answers gain most). The caption never shrinks while streaming. On by default; `MT_STREAM=0` turns it off. See [Latency](docs/latency.md#tuning).
- **Strict Content-Security-Policy:** every page's script moved to `public/pages/<page>.js`; `script-src` no longer allows inline scripts, and `script-src-attr 'none'` blocks `onclick=`-style handlers. A test fails if a page or template adds one back.
- **End-to-end test harness:** `test/e2e.test.js` runs the real server with Gemini replaced by a recorded session (`test/fixtures/talk-en.json`), from audio in to captions, transcripts, exports, summary and questions, with no API key. `npm run record` re-records it (`OC_RECORD` / `OC_REPLAY`, see `src/replay.js`).
- **Linting and type checking:** ESLint (`npm run lint`) on the server, scripts, tests and every page script, and TypeScript checking JSDoc types in `src/` and `scripts/` (`npm run typecheck`); both run in CI. They found a few real bugs: duplicate translations in `public/i18n.js`, a script that read a property the Gemini engine never sets (`check-gemini` always said the language was "not reported"), and JSDoc that no longer matched the code.

### Added — welcome wizard and offline backup

- **Welcome wizard** (`/welcome.html`): the first time someone opens the dashboard, five short illustrated steps ask for the event name, the rooms (with one-click presets) and the languages, explain which AI makes the captions, and show how to connect the sound. Every step can be skipped; **Skip setup** keeps the example configuration. The answers are saved in `data/setup.json` and through the existing room API, and the wizard can be reopened from **Setup wizard** in the toolbar. New `GET`/`PUT /api/setup`.
- **Offline backup:** `npm run local -- --fallback` keeps Gemini as the main engine and prepares the local engine on standby. If Google's API can't be reached for about 15 seconds, every room switches to Whisper and the local text model; after a minute of stable connection they switch back. The dashboard shows a banner and an AI selector (*Automatic*, *Always Gemini*, *Always this computer*); `POST /api/engine` does the same. Configure it with `FALLBACK=local` or `"fallback": "local"` in `config/event.json`. See [docs/local.md](docs/local.md#offline-backup).
- **Documentation in the brand style:** every technical diagram (how it works, components, one sentence end to end, room lifecycle, both deployment options, latency, local mode, offline backup, security) is redrawn like the website, in light and dark versions that follow the reader's GitHub theme, with a text version underneath. The main docs pages open with an illustration. Sources in `docs/diagrams/`, rendered with `npm run docs:images`.
- New illustrations for the wizard, and a 1280×640 GitHub social preview image (`docs/images/social-preview.png`).

### Changed — new identity

- **New brand: the "Open O"** logo, an ink / paper / lime palette, Bricolage Grotesque headlines and Atkinson Hyperlegible Next for everything you read. Every page shares one set of design tokens ([`public/tokens.css`](public/tokens.css)) with equally polished light and dark themes. See [docs/brand.md](docs/brand.md).
- **Highlighter on the live word:** the word being spoken right now gets a lime highlighter sweep on phones, the transcript page, the projector, the demo and floating captions.
- Restyled dashboard, audience page, transcripts, projector screen, overlay (the second language now uses a muted tone), QR posters, style editor, ingest and setup wizard. New favicon, app icons and link-preview image.
- The default caption font in the overlay and on the projector is now Atkinson Hyperlegible Next 700 (it was Inter 600), and the projector's default background is ink (`#111014`) instead of pure black. Existing URLs that set `font`, `weight` or `bg` look the same as before.
- The default `accent` is now lime (`#D4FF3A`). Text on an event's accent color switches between ink and paper automatically.

### Changed — ready for any event

- **Event-neutral defaults:** the example event, rooms, agenda, glossary and demo captions no longer refer to a specific conference or to tech talks, and the AI prompts no longer assume a software audience, so summaries, answers and translations fit any field.
- **Dashboard:** a cleaner header with icon buttons, KPI cards, a first-run guide with an illustration, and compact room cards (status, talk, audio level, latest line, audience, delay and cost) with a **See details** toggle for engines, metrics and per-language previews. The first-run guide is now fully translated.
- **Presenter screen:** captions fill the whole screen from the bottom up instead of a fixed three lines (set `lines` to keep a fixed height), and **F** or a double-click toggles full screen. In the style editor, unchecking *Also show the original* now also removes it from the preview, and *Lines* has an *Auto (fill the screen)* setting.
- **New demo recordings:** `samples/talk-en.wav` and `samples/talk-es.wav` are now short fictional talks at the example event, read by a synthetic voice. Rebuild them on a Mac with `scripts/make-samples.sh`. The accuracy table in [docs/local.md](docs/local.md#measured-results) was measured again with them.
- `npm run multi` no longer defaults to one event's YouTube channel: pass `--playlist`, `--file`, `--channel @handle` or `--query`.
- The website has a new *Made for event day* section about the welcome wizard and the offline backup, and a more tactile design: a centered hero with real objects on the table that follow the pointer, a typing announcement, film grain, a section dock, an endless use-case marquee, a dark band whose statement captions itself as you scroll, and a dock to switch between screenshots. It opens in light mode by default.
- **Polish:** custom select arrows with proper padding; numbers use the system font's digits (Atkinson Hyperlegible Next only has a slashed zero).
- **Illustrations** for the room list, dashboard, style editor and website.

### Added — website

- **[opencaptions.kvza.ar](https://opencaptions.kvza.ar)** in English and Spanish, built from `site/` and deployed to GitHub Pages by the new `Site` workflow. Preview it with `npm run site`.

### Added — local mode: captions without the cloud

- **`ENGINE=local`:** speech recognition with Whisper and translation, summaries and answers with an open model (Gemma 3 through Ollama by default), on the same computer or a server on your network. No API key, no cost per hour, and the room's audio never leaves the machine. Everything else (audience pages, projector, overlay, agenda, transcripts, dashboard) works unchanged. See [docs/local.md](docs/local.md) and [ADR 0009](docs/adr/0009-local-engine-with-whisper-and-ollama.md).
- **Streaming Whisper:** utterances are re-transcribed about once a second while the speaker talks; words two passes agree on are committed and the rest shown as provisional, so captions appear during the sentence. Long monologues are cut at a quiet moment without losing or repeating words; Whisper's typical hallucinations on silence ("Thanks for watching", "Amara.org") and repetition loops are removed; a language the event doesn't use (Galician for Spanish) is re-transcribed in the room's language.
- **`npm run local`:** finds or starts a speech server (whisper.cpp, WhisperKit on Apple Silicon, or a bundled one on sherpa-onnx that runs on any CPU), starts Ollama, downloads the models once and starts the server. `npm run local -- --check` streams a sample talk through the whole pipeline and reports word error rate, delay and speed.
- Works with any whisper.cpp or OpenAI-compatible speech server (speaches, LocalAI, WhisperKit) and any Ollama or OpenAI-compatible chat server (LM Studio, llama.cpp, vLLM), so a GPU machine can serve several OpenCaptions servers. Optional separate translation model (`LOCAL_MT_MODEL=translategemma`) with the prompt it was trained on.
- The setup wizard asks which AI engine to use (Gemini, local or demo); the dashboard shows a local chip and tells you what's missing (speech server down, Ollama not running, model not downloaded).

### Added — making it easy for people

- **What did I miss?** on the audience page: a summary of the last 5 minutes (or the whole talk) in the viewer's language, generated from the transcript and cached for everyone.
- **Ask the talk:** questions answered only from what was said, with quotes and timestamps; says so when the answer isn't there.
- **Transcript page** (`/talk.html`): paragraphs with timestamps, search with highlights, language switch, TXT/SRT/VTT download, copy link, print; updates live while the talk runs.
- **Transcript library** (`/talks.html`) of every talk, searchable by title, speaker or room (`publicTranscripts` in `config/event.json`).
- **Reading settings** on the audience page: text size, high-legibility fonts (Atkinson Hyperlegible, Lexend), line spacing, light/dark/automatic theme.
- **Agenda:** paste the schedule as CSV; rooms name their talks (title + speaker) automatically and wait for a pause before switching. "Up next" on the room list and dashboard. Event time zone setting.
- **QR kit** (`/kit.html`): printable bilingual A4 posters per room.
- **`npm run setup`:** a one-minute wizard that writes `.env` and `config/event.json` and prints the next steps.
- Dashboard **getting-started checklist**, agenda editor, links to the kit and library, live transcript link per room.

### Added — product polish

- **App identity:** icon, favicon, home-screen icon, installable web app manifest (named after the event), and link previews with an image for WhatsApp, Slack and LinkedIn. The logo on every secondary page links back to the dashboard (operator pages) or the room list (audience pages).
- **Floating captions** on the audience page (desktop): an always-on-top window over the livestream, the slides or a video call. Chrome and Edge use Document Picture-in-Picture (resizable, follows the reading settings); other browsers fall back to video picture-in-picture.
- **README** rewritten in the style of well-known self-hosted projects (logo, badges, one hero image, quick start without an API key, install options, supported-platforms table, cost, documentation map) with a new, consistent screenshot set in `docs/images/`.
- **Setup wizard:** numbered questions, a check that the API key looks like a Gemini key, this computer's LAN address (instead of `localhost`) in the links for other devices, and a one-line sample feed to try it without audio hardware.
- **Agenda from Swapcard / Sessionize / Sheets:** paste the export straight from Excel or Google Sheets. Columns are recognized by their header (English or Spanish), rooms by name ("Sala A - Planta baja" → `sala-a`), dates in `DD/MM/YYYY`, US, ISO or `HH:MM` form, and rows for rooms without captions are skipped and reported instead of failing the import.
- **The agenda is context for the AI:** the current and next talk's title and speaker names go into the recognizer's vocabulary and the translator's glossary, so names are spelled right and not translated.
- **Bilingual stream overlay:** `overlay.html?…&also=en` (or `orig`) adds a smaller second line in another language, for streams watched in more than one language; also in the style editor (*Second line*). It never repeats the same words twice.
- **Floating mini-dashboard** for operators: every room's status, alerts and last line in an always-on-top window over OBS or vMix. Clicking a room jumps to its card.

### Added — bilingual speakers

- Speakers can switch language mid-talk (Spanish hosts introducing an English talk, bilingual Q&A): every caption track follows — transcription when the speaker uses that language, translation when not. A switch is confirmed after ~15 characters, so a single foreign word doesn't flip the captions, and the words around the switch are never routed to the wrong language.
- Rooms with a pinned language now also give that language its own caption track (it used to be an alias of the original), so English speech in a Spanish room is translated into Spanish.
- **OBS / vMix can stream straight to a room**: set the room's pull to `rtmp://0.0.0.0:1935/live/<key>` and point the encoder's *Custom* stream target at it; the listener restarts when the encoder disconnects.
- `npm run multi` fills any number of rooms (e.g. 30) by reusing talks at different offsets when there aren't enough distinct videos.

### Fixed — event-day reliability (from a pre-launch review)

- A single oversized WebSocket frame or malformed upgrade URL could crash the whole server; sockets now have error handlers and there is a process-level safety net.
- A stream pull failing before its first byte (stream not live yet, typo) caused an unhandled rejection and a crash loop.
- Network blips before setup permanently downgraded the Gemini session config (dropping the glossary and pinned language); only real config rejections downgrade now, and resume handles survive transient errors.
- Words in flight were lost at every session renewal (`goAway`, watchdog); trailing transcriptions of the old connection are now kept.
- A hung Gemini connect was never retried; 12 s connect timeout and a dashboard alert.
- Text mode stored duplicate translated sentences (a provisional translation was committed on turn end or talk rollover); a talk rollover mid-sentence moved the translation into the next talk.
- Saving the room dialog (e.g. to set a title) cleared every phone/projector and restarted the audio pull; renames now keep captions, and pulls restart only when changed.
- Dead or slow viewer connections were never dropped (heartbeat + backpressure).
- A deleted room could keep a Live session running; its viewers are now disconnected.
- The agent didn't notice half-dead connections and fought other sources that took over a room.
- Double-click on "Start" in the ingest page could break it; unplugged inputs and suspended audio are now reported.
- A configured stream pull is resumed when a temporary browser/agent ingest leaves.
- SRT/VTT cue times are aligned to when words were spoken and talks start at their first words.
- Glossary JSON typos no longer silently empty the glossary; projector PCs keep the screen awake; iOS listen mode plays with the silent switch on; reconnects are jittered.


### Security

- **Breaking:** secure by default (`AUTH=auto`). Admin and ingest now need a token from every device except the server machine itself. If `ADMIN_TOKEN` or `INGEST_TOKEN` isn't set, a random token is generated into `data/secrets.json` and printed at startup. `AUTH=token` requires tokens everywhere. `AUTH=off` restores the old open behavior for labs.
- **Breaking:** `/metrics` now requires the admin token (use `Authorization: Bearer`).
- **Breaking:** transcript listing and past-talk exports need the admin token. The talk in progress stays public (`PUBLIC_TRANSCRIPTS=current|all|none`).
- **Breaking:** audio pulls are validated. Only allowed schemes are accepted. Cloud metadata and link-local addresses are always blocked. HTTP(S) to private addresses is blocked unless `PULL_ALLOW_PRIVATE=1`. Local files must be in `samples/` or `MEDIA_DIR`. ffmpeg gets a protocol whitelist for URLs.
- Security headers: CSP, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, COOP/CORP, `X-Frame-Options`, and HSTS over HTTPS.
- Rate limits on state-changing API calls, failed logins (lockout) and WebSocket connections.
- Origin checks on admin and ingest WebSockets. Message size limits. `MAX_STAGES` and `MAX_VIEWERS` caps.
- Input validation for rooms and the glossary. Generic error responses without stack traces.
- Tokens are compared in constant time. The agent and scripts send tokens in the `Authorization` header. Pages remove `?token=` from the address bar.

### Added

- `npm run multi`: a multi-room latency test with real YouTube talks, including a JSON report.
- Hardened Docker image (non-root, read-only filesystem, optional yt-dlp) and a Compose file with an optional Cloudflare Tunnel profile.
- A sandboxed systemd unit for the server (`deploy/opencaptions.service`).
- Documentation set: getting started, requirements, deployment, networking, security, latency, architecture, ADRs, configuration and API reference, runbook, troubleshooting, contributing guide, security policy.
- CI on Linux, macOS and Windows.
- Interface localization (Spanish and English), light and dark themes, CPU, memory and event-loop metrics, caption style editor, headless agent, live microphone and YouTube demo pages.

## [0.1.0] - 2026-09-24

### Added

- First version:
  - Gemini Live Translate captions with text translation per sentence.
  - Multi-room server, audience, projector and overlay pages.
  - Production dashboard, glossary, and SRT/VTT/TXT export.
  - Mock engine.
