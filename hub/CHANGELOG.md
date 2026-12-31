# War Room Hub — changelog

The version is in `package.json`. The admin shows it in the header, each display card shows the version its iPad has loaded, and **Update** compares it with GitHub.

## 1.19.1 — 2026-12-31
- **Droid Tycoon: timers inside events.** Each event can repeat something while it runs (every N minutes, first one M minutes after it starts) with its own name and sound: the panel shows "MEGA CRATE IN 04:12" / "BALL DROP IN 06:42" and plays the sound (optionally with a flash) each time. Mega Crate (every 10 min) and the New Year's ball drop (hourly) come set up; Dance Party can be filled in once its timing is known.
- Each event can have its own start sound too ("panel's choice" by default). The panel has new switches for sounds and flashes during events.
- **Upload your own sounds in the admin** (Droid Tycoon → Sounds), and play them there to check. They appear in every sound list: panels, alarms, timers, Twitch alerts.

## 1.19.0 — 2026-12-31
- **Droid Tycoon timers panel** (Star Wars: Droid Tycoon in Fortnite): next World Mission countdown (they start every 35 min on one shared clock and run 5 min; green while one is on, with its type if you've set it), the next or current global event with time to start/end, bonuses running now, mini events (Mega Crate, Dance Party, Advent Calendar…) and optional Kyber/Mythic/Stellar blueprint timers. Each part can be switched off.
- Sounds per panel: a warning before a mission (30 s–5 min), mission start (with an optional full-screen flash) and event start. All can be turned off.
- **Admin → Droid Tycoon**: the event schedule (UTC, once or weekly, global or mini, bonuses), comes filled in with the known schedule; tap which mission is up; line the mission clock up with the game if it ever changes.

## 1.18.1 — 2026-12-17
- **Set all Twitch channels at once** (people page → Twitch → ⚙ Set all channels): sound, time on screen, how long the sound plays, and alerts on/off for every channel in one go. Anything left on "keep each" stays as it is.

## 1.18.0 — 2026-12-08
- **Discord**: the hub runs a Discord bot (Admin → Discord).
  - **Requests channel → checklist**: every new message becomes an item on the **Requests** task list (wall Tasks panels, the app, the admin) and gets its own thread. Start / stop / done / reopen and post updates from the admin, or type `!start`, `!stop`, `!done`, `!reopen`, `!rename …` in the thread. Ticking it on the wall or in the app closes it in Discord. The status shows as a reaction on the request and in the thread's name.
  - **Log channel**: alarms, timers, alerts and red alerts, Twitch (live, offline, title and game changes), reminders, screens (offline/back, what people put on them), sign-ins, photo uploads, and hub restarts/updates. Each kind can be switched off. Nothing in the log can ping @everyone.
- **Twitch alert sound length**: per channel on the people page: once, 5/10/30 s, 1 min, or the whole time the alert is up (as before).

## 1.17.4 — 2026-12-07
- **UniFi Protect cameras get their RTSP address by themselves:** leave the address blank (or if a saved one is broken, like just `rtsps://`) and the hub asks Protect for it with the API key, switching RTSP on for that camera if needed. Nothing to copy.

## 1.17.3 — 2026-12-07
- Camera errors from ffmpeg now end with the address the hub tried (secret parts hidden) and the hub version, so a bad paste is obvious.
- Camera addresses: stray spaces or line breaks from copy-paste are removed, and an address pasted without `rtsp://` is fixed.

## 1.17.2 — 2026-12-07
- **UniFi Protect RTSP cameras** failed with "ffmpeg: Error opening input… Invalid argument": Protect's `rtsps://<ip>:7441/<token>?enableSrtp` address is now automatically switched to the same stream on `rtsp://<ip>:7447/<token>`, which ffmpeg opens. Paste the address exactly as Protect gives it.

## 1.17.1 — 2026-12-07
- **Bambu X2D/X1/H2 + OBS together:** the printer allows only one local camera viewer, so each video camera card now shows an **OBS link** (`/hls/<id>/index.m3u8`). Point OBS's Media Source at the hub instead of the printer and both the wall and OBS get the picture.
- Bambu hints no longer suggest LAN Only / Developer Mode: **LAN Mode Liveview** alone is enough, and the printer stays on the cloud for Bambu Handy and Studio.

## 1.17.0 — 2026-12-06
- **iPhone app** (in `ios/`, build with Xcode): wall control, bulk photo upload into albums, private or shared notes, task lists, reminders and phone alerts. Works offline and syncs when back on the home Wi-Fi. See `ios/README.md`.
- **Phone alerts through ntfy** (free app): each person picks which they get: alarms, timers, reminders, Twitch go-lives, messages and hub problems (a screen offline for 3 minutes, the hub restarting or updating).
- **Reminders**: once, daily or weekly, to your phone and/or chosen screens.
- **Notes**: kept on the hub (`data\notes.json`), private unless shared; newest edit wins.
- Sign-in from the app uses a token (`Authorization: Bearer`); signing in now also returns it.

## 1.16.3 — 2026-12-06
- **🔒 HTTPS explains itself**: if a screen can't move, it tests the name lookup and https by IP separately and the log says which is the problem (router blocking sslip.io names, or the iPad not trusting the certificate / port blocked).

## 1.16.2 — 2026-12-06
- **🔒 HTTPS** now works on iPads opened by the server's name (`homer`, `homer.local`) as well as by IP: they move to the hub's `sslip.io` name too. Twitch won't play on those local names either. If it can't move, the log now shows the address it was on and the names the hub has.

## 1.16.1 — 2026-12-06
- **Twitch on HTTPS iPads**: Twitch refuses to play on an IP address (the white box). The HTTPS certificate now also covers `<ip-with-dashes>.sslip.io` names, which point back at the hub, and any names you add with `-HttpsName`. Run `install-windows.ps1 -RenewHttps` once to re-issue it with the same authority (no re-trusting on the iPads, PIN and settings kept).
- **🔒 HTTPS button** on each screen's card moves that iPad to the hub's https name. It checks the address works from that iPad first and stays put if not (the reason goes in the server log). iPads already on https by IP move by themselves. Instead of a white box, the Twitch panel now says what's going on.

## 1.16.0 — 2026-12-04
- **Pokémon GO events panel** (add *Pokémon GO events* to any layout): everything on now and coming up in the next 3, 7 or 14 days, from LeekDuck.com. Grouped by day (On now, Today, Tomorrow, then each day), colour-coded by type, with the Pokémon or event picture, the time in the wall's timezone, "ends in…" for running events and "in 1d 3h" for ones about to start, plus the featured Pokémon, Spotlight bonus or raid bosses. Leave out types you don't care about (seasons are left out by default). Pages through by itself if the list doesn't fit.

## 1.15.0 — 2026-12-04
- **People**: add people in the admin (People section) with their own PIN. Each signs in at **/me** on the hub's address (phone-friendly) and gets their own page. Mark someone **admin** to give them the whole admin page; tick the screens they **run** to let them change what those screens show. Five wrong PINs locks that name for 5 minutes.
- **Twitch, per person**: everyone keeps their own channel list showing who's live (avatar, game, title, viewers, how long), checked every 30 seconds. ⭐ a channel for a **full-screen alert with the streamer's picture** when they go live, with their own sound and time on screen, on the screens they choose. Needs free Twitch app keys (Settings → Twitch).
- **Upload your own sounds** (MP3/WAV/M4A) from the people page; they appear in every sound picker.
- **Put things on the wall from your phone**: anyone signed in can push an event countdown (the plain-text one), an alert, or a live Twitch stream to any screens, and stop it again.

## 1.14.0 — 2026-12-03
- **Rotate layouts** (🔁 Rotate… on any screen's card, replacing Shuffle): pick the layouts a screen cycles through, put them in order, and give **each one its own time** in seconds, minutes or hours (e.g. clocks for 2 minutes, weather for 30 seconds). Random order is still an option. **Also run this on** other screens to start them together so they change in step. Each rotating screen's card shows what's on and what's next, with a countdown to the change; *Next ›* skips ahead. Existing shuffles keep working.

## 1.13.0 — 2026-12-03
- **Event countdown** (⏱ button at the top of the admin): type it the way you'd say it, e.g. `Fortnite event 12/5/26 @ 1:20pm ET`, `Launch 5 Dec 9am PT`, `Match tomorrow 20:00 CET`. It works out the name, date, time and timezone (ET/PT/CT/MT, EST/PDT…, Eastern/Pacific, UTC, CET, JST, AEST and more, or any city timezone), shows the event's time and **your time** with how long to go, then puts it on the screens you tick or saves it as a layout. US-timezone dates are read month-first; a *Swap day and month* button fixes it if needed.
- Countdowns in another timezone show the event's own time (with its zone) and, underneath, **the same moment in your time** ("= SUN 06 DEC 2026 05:20 AEDT HERE"). Switch that line off with *also show it in our time*.

## 1.12.2 — 2026-12-03
- **Alarms stay up for at least 15 minutes.** Pick *Stays on screen*: 15 minutes (default), 30 minutes, 1 hour, or until dismissed, and *Sound plays*: for 1, 5 (default) or 15 minutes, or the whole time; after that the alarm stays on screen silently. The alarm shows how many minutes ago it went off. Existing alarms shorter than 15 minutes were raised to 15.
- HTTPS setup: the installer now writes the certificate in the AES256 format Node can read (on Server 2019 and newer), and the log says what to do if an old-format certificate is found.

## 1.12.1 — 2026-12-02
- **iPads heal themselves**: if an iPad is stuck on CONNECTING for a minute, or hears nothing from the hub for 3 minutes, it reloads itself, but only once the hub answers, so Safari never lands on its own "can't open the page" screen (which doesn't retry). It waits 1, 2, 4, 8, then 10 minutes between attempts, and notes each one in the server log.
- **Updates can't knock an iPad out**: before reloading for a new version (or for Reload / the daily refresh), each iPad downloads the new code and checks its own Safari can run it. If it can't, the iPad stays on the version that works and the reason shows in the server log and on its admin card.

## 1.12.0 — 2026-12-02
- **Updates are one click, start to finish**: when a new version is on GitHub the ⬆ button at the top turns solid green ("Update available · v1.x"), and so does *Update now* in Settings. Pressing it downloads, restarts the hub and reloads the admin by itself, then shows "✓ Update complete: v… → v…". If the new files are in but the hub didn't restart, the admin restarts it for you; if you're ever left in that state the button says "⟳ Restart to finish update".
- **The server log records iPads connecting and dropping off** (with their iOS version and address), so Settings → Server log shows which iPads are reaching the hub.

## 1.11.2 — 2026-12-02
- **No more stuck CONNECTING from the hub's side**: if the hub can't build one iPad's screen, that iPad now shows the error (instead of CONNECTING forever), the error goes in the log and on the iPad's admin card, and the other iPads are unaffected. An unexpected error no longer stops the hub; it's logged and the hub keeps running.
- **Server log in the admin** (Settings → Server log): the hub's recent messages, including iPad errors, with Refresh and Copy — no need to get onto the server.
- **Screensaver cycle is properly random**: every screensaver (now including Christmas tree, flight radar and the train map) in a freshly shuffled order each round, never the same one twice in a row, still in step across the wall. The demo reel's screensavers are shuffled each lap too.
- Includes 1.11.1's iPad page-error reporting.

## 1.11.1 — 2026-12-02
- **iPad diagnostics**: if an iPad's page hits an error, the CONNECTING screen now says what it is, the error is written to `data\hub.log` with the iPad's number and iOS version, and the iPad's card in the admin shows it in red. If an iPad is still on CONNECTING after 20 seconds with no error, it says it can't reach the hub (Wi-Fi or hub not running).

## 1.11.0 — 2026-12-02
- **Mini weather on clocks**: turn on *Mini weather* for any digital clock and pick left or right. It shows the weather icon, the temperature (°C or °F) and today's high / low, with conditions optional. It works out the place from the clock's name automatically, or use *Find place…*; picking a city as the clock's timezone sets it too.
- **Weather panels get the Name look options** (size, colour, plain / glowing / tag / bar), the same as clocks. "Same as the clock" uses the weather colour.

## 1.10.0 — 2026-12-02
- **Name look** for clocks (digital and analog), countdowns and age panels: make the city name **Large / Huge / Giant**, give it its own colour (same as the clock, white, or red, green, amber, blue, orange, purple, pink, cyan, yellow, lime), and pick a style — plain, glowing, a **coloured tag** behind the name, or a **coloured bar** across the top of that panel. Find it under each panel in the layout editor. The digits and analog face resize to make room.

## 1.9.1 — 2026-12-01
- Train map tidy-up after seeing it on the real wall: trains are now small carriage shapes with a headlight showing the direction (they were big house-like markers); only the named interchanges get bold labels; badges show at most four lines (Sydney Trains T lines first) plus "+N"; thinner track; softer platform glow; train labels only in the city close-up; the legend lists only lines with trains running; inner Sydney view moved north so less of the screen is Botany Bay.

## 1.9.0 — 2026-12-01
- **Red alert** (🚨 button at the top of the admin): every iPad pulses red and the light rolls down the wall, with a rising "whoop" alarm (once, repeating or silent) and an optional message. There's a **yellow alert** level too. **Stand down** clears it.
- **Hazard countdown look** for timers: amber segment digits with hundredths, warning stripes, a draining bar, and it turns red and flashes as time runs out. Pick *Look: Hazard countdown* on a timer panel in any layout.
- **Flight radar** screensaver: live aircraft around any place you choose (Find place…) and range (10–400 km), with altitude colours, trails, labels, emergency squawks in red and a "nearest" list. Free data from adsb.lol (adsb.fi as backup), no account.
- **Sydney Trains live map** screensaver: every train on the real track map in each line's colour, easing between updates. Major interchanges (Central, Town Hall, Wynyard, Redfern, Strathfield, Parramatta…) get a bold name, an interchange marker and badges for every line that stops there, and glow when a train is at the platform; other stations are named when zoomed in, with labels placed so they don't overlap. Trains show their line, and their destination in the city close-up. Views: **city close-up**, **inner Sydney** (default, spread across all six screens), the whole network, or around a place. Needs a free Transport for NSW API key (Settings → Live data keys).
- New **whoop** sound for timers and alarms. The demo reel now includes red alert, the hazard timer and the map screensavers.

## 1.8.1 — 2026-12-01
- Demo is now a fast **demo reel** of about a minute (2–5 seconds a scene): clocks, dashboard, your layouts, a timer running out, an alarm ringing, then **every** screensaver (plus the two photo ones when you have photos). It plays once and hands the wall back, or tick **keep looping**. The admin bar shows the scene count as it plays.

## 1.8.0 — 2026-12-01
- **Demo mode** (Displays → ✨ Demo mode): a looping show across the wall — world clocks, a dashboard, your own layouts, a countdown timer hitting zero with TIME'S UP, an alarm going off, then a few screensavers (different ones each lap). Choose how long each scene lasts and whether it plays sounds. It changes nothing you've saved; Stop puts every iPad back.
- **Hide / expand** in the admin: every section folds up with its ▾ arrow (remembered on that browser); each layout expands to list its panels (Expand all / Collapse all); **Hide** tucks unused layouts into a "Hidden layouts" group and out of the display and shuffle pickers.

## 1.7.0 — 2026-12-01
- **Streams** section in the admin: save YouTube videos/live streams/playlists, Twitch channels and stream URLs once, then ▶ Play on… any screens.
- **One picture across the wall**: the Big picture screensaver can show a chosen photo (pick it on the Wall & screensaver card, or press ⧉ wall on any photo).
- New wall screensavers: **Christmas tree** (twinkling lights, star, presents, snow) and **Fireplace** (bricks, flickering fire, embers, a clock on the chimney). Fireplace is also part of Cycle.

## 1.6.0 — 2026-12-01
- **Smooth camera video:** RTSP cameras (Bambu X1/X2/H2/P2S, UniFi RTSP, any RTSP) now play on the iPads at the camera's full frame rate. The server repackages the camera's own H.264 as HLS, without re-encoding, so it's light on the server; the video is 2–4 seconds behind. Thumbnails come from the same single camera connection, because Bambu printers allow only one local stream. A "re-encode" option is there for cameras whose picture stays black.
- The picture mode now goes up to 15 pictures a second. Clearer hints when a Bambu stream is closed (another app using it, or firmware).

## 1.5.3 — 2026-12-01
- **Update now** works on the Windows install: the button now asks Task Scheduler to run the update (a `WarRoomHub-UpdateNow` task), because Windows could block the hub from starting it directly. Every click is written to the update log.

## 1.5.2 — 2026-12-01
- Cameras: X2D (and H2C) listed with the RTSPS printers; Bambu RTSPS errors now say what to change on the printer (LAN Mode Liveview, LAN Only + Developer Mode, access code, IP).

## 1.5.1 — 2026-12-01
- Installer: `-Ffmpeg` now downloads from GitHub with a progress bar (gyan.dev as a fallback), before the hub is stopped, so the wall stays up while it downloads.

## 1.5.0 — 2026-12-01
- **Cameras:** Bambu Lab printers (P1/A1 built in, X1/H2 via ffmpeg), UniFi Protect (API key snapshots or RTSP), and any RTSP, MJPEG or snapshot camera. New Camera panel, and cameras in **Play on…**.
- **Updates:** an Update button in the header with a badge when a new version is on GitHub. You can choose which branch to update from, and failures say why.
- **Version numbers** everywhere, plus this changelog.
- **New icon:** a red LED "W" for the browser tab and the iPad home screen.

## 1.4.0 — 2026-12-01
- Sounds rebuilt: they play in silent mode, with per-display volume, Test sound, and "sound ready / tap this iPad" status.
- Videos from a server folder, YouTube, Twitch (with optional HTTPS mode), stream URLs; **Play on…**.
- Live wall previews in the admin; mute / volume per display.

## 1.3.0 — 2026-11-30
- Weather v2 (°C/°F/both, icons, high/low, forecast); date options on clocks.
- Screensavers: photo wall, big picture, retro FPS.
- Updates from GitHub (`update.ps1`, nightly option).

## 1.2.0 — 2026-11-30
- City/country timezone search; per-display **Customise**; photo slideshow.

## 1.1.0 — 2026-11-30
- Countdown, age, alarm, tasks, analog, today, progress, weather panels; alerts; shuffle; wall map and screensavers.

## 1.0.0 — 2026-11-30
- First release: server, iPad display page, admin, Windows installer.
