# Upgrading

Every update keeps your settings, passwords, rooms and transcripts: they live in the data folder, which no update touches. Back it up anyway before an event ([where it is](deployment.md#backups-and-upgrades)), and update between events, not between talks: captions pause for about a minute while it restarts. What changed in each version is in the [changelog](../CHANGELOG.md).

## How to update

| You run | Update with |
|---|---|
| The Mac app or the Windows launcher | **Check for Updates…** in the app's menu, then **Update and Restart**. The dashboard's line **Update…** does the same. [Details](deployment.md#updates) |
| `npm run app` from a clone | **Update…** in the dashboard (it runs `git pull --ff-only`), or `git pull` and start it again |
| `npm start` from a clone, or a service | `git pull`, `npm ci --omit=dev`, then restart |
| Docker Compose | `docker compose up -d` (it gets the newest release). Building it yourself: `git pull && docker compose up -d --build` |
| The published Docker image | `docker rm -f opencaptions`, then the same `docker run --pull always …` line again |

## 1.1 → 1.2

**Nothing to change in your settings.** Your `.env`, `config/` files and data folder work as they are.

**New settings, all optional** ([`.env.example`](../.env.example)): `AGENDA_PAUSE_SEC` (2) and `AGENDA_FORCE_MIN` (5), for when a room moves on to the agenda's next talk, and `OPENCAPTIONS_TAG`, to keep Docker Compose on one build during an event.

**What you'll notice:**

- **Captions only listens with Google's newer model,** Transcribe Live 1: about US$ 0.38 per room-hour instead of 0.54. If `TRANSCRIBE_MODEL` or `event.json` names a model, that one stays. If Google refuses the new one, the room uses the one before by itself.
- **Two languages in one room** switch by what is being said. Choose in the room's settings the languages people will speak: with Transcribe Live, words tagged as any other language are checked against those.
- **Provisional translations only in the languages someone has open.** Finished sentences are still translated into all of them.
- **A restart in the middle of a talk continues the same talk,** unless nobody spoke for 5 minutes.
- **Settings shows the version, commit and date of the build.** In Docker, restarting a container doesn't update it: use the command above.

## 1.0 → 1.1

**Nothing to change in your settings.** Your `.env`, `config/` files and data folder work as they are.

**New settings, all optional** ([Configuration](reference/configuration.md)): `LOG_LEVEL=debug`, for when a room misbehaves (turn it off afterwards: the log then holds what was said).

**What you'll notice:**

- **A new look** on every page. Pages follow the device's light or dark setting; the stage screen and the livestream overlay stay dark.
- **Rooms made in the dashboard stay after a restart.** If you edit the rooms in `config/event.json` by hand, those win, and the dashboard's list is kept in `data/stages.json.bak`.
- **Turn captions off** in **Who makes the captions?** stops every room's AI until you turn them back on, also after a restart.
- **Behind your own tunnel or proxy,** opening the dashboard once at its HTTPS address makes it the public address for QR codes; `PUBLIC_URL` still wins.

## 0.9.4 → 1.0

**Nothing to change in your settings.** Your `.env`, `config/` files and data folder work as they are, and nothing is turned off.

**New settings, all optional** ([Configuration](reference/configuration.md)): `SLIDES` (on), `INDEX_TALKS` (off), `EXPLAIN_PER_CLIENT_PER_MIN` (12), `EXPLAIN_RPM` (60), and **Settings → Event → Say where the captions come from** (on).

**What you'll notice:**

- **Slides on phones,** when a room's computer clicks **Share slides** on its audio page. Nothing is shared until someone does.
- **Tap a word** in the captions to have it explained, and **Ask the whole event** on the transcripts page. Both follow the transcript rules you already have (`PUBLIC_TRANSCRIPTS`) and the assistant's switch (`AUDIENCE_AI`).
- **Talk pages** open with chapters and key quotes, and preview as the talk when shared, where the transcript is public. They stay out of search engines unless `INDEX_TALKS=on`.
- **A quiet line on the audience pages,** "Live captions by OpenCaptions · free for your event". Switch it off in **Settings → Event**.

## 0.9.2 → 0.9.4

**Nothing to change in your settings.**

**Docker Compose, once.** Since 0.9.3 the compose file runs the published image, so `docker compose up -d` gets the newest release by itself. A compose folder from before needs the new `docker-compose.yml` once: `git pull`, then `docker compose up -d`. To keep building it yourself (`WITH_YTDLP=1`, or your own changes), use `docker compose up -d --build`.

**What you'll notice:**

- **A new server asks for the admin password in the browser** the first time, within an hour of starting. An install that already has a password never asks, and `ADMIN_TOKEN` in `.env` still skips it.
- **Language and theme are two buttons** on every page: the globe for the language, and next to it Like the system, Light, Dark or High contrast.
- **Every room has its color on every page:** the phones' list of rooms, the captions and the transcripts.
- **Phones behind Cloudflare get a new version at once,** instead of keeping the old one for up to 4 hours.

## 0.9.1 → 0.9.2

**Nothing to change in your settings.** Your `.env`, `config/` files and data folder work as they are.

**Node.js with the October 2026 security fixes is required** (22.23.4, 24.22.1 or 26.12.1 and newer; Node 20 is no longer supported). The Mac and Windows apps download one by themselves; on a server or from source, update Node first or OpenCaptions won't start and will say how.

**Updating the app itself, once.** The 0.9 apps don't have **Check for Updates…** in their menu yet. Click **Update now** in the dashboard as before, or download the new app and use it instead of the old one (on a Mac, drag it to Applications and replace the old copy). When an update also changes the app's window, the update dialog says so and offers **Download the App**. From then on, the menu does it all.

**What you'll notice:**

- **Cleaner original captions.** No more words glued together ("Summit.My name") or capitals in the middle of a sentence ("we also Think a lot"), with every speech engine. Names keep their capitals.
- **Talks over music are captioned.** A voice over loud music (a DJ behind a host, a party stream) used to be taken for music and paused; now only real music pauses the captions.
- **"Only these languages."** A room on *Detect automatically* can list the languages the talk can be in (its settings, under the spoken language), so the AI chooses only among them. None checked: any language, as before. In `config/event.json` it's the room's new `spoken` field ([Configuration](reference/configuration.md#stage-object)).
- **Pages that need the password** (the dashboard, QR kit, caption style, sound check, the report, the setup wizard, Just for me) show only the sign-in until you're in.

## Before 0.9

Settings were regrouped in 0.9.1: what used to be under **Settings → General** is now under **Settings → Event** (name, logo, languages, transcripts for the audience, Event mode) or, in Advanced mode, **Settings → System** (new versions, Just for me). Breaking changes in earlier versions are marked **Breaking** in the [changelog](../CHANGELOG.md).
