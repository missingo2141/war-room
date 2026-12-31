# War Room Hub

One small server on your network drives every wall iPad. Each iPad opens its own URL and shows whatever you assign to it in the admin panel: world clocks, game timers, repeating spawn timers or a message. Changes appear on the iPads straight away.

It uses the same LED look as the original `war-room` pages: the `digital` font, dim "88:88:88" ghost segments and the red/green glow.

```
            ┌──────────────── Wi-Fi ────────────────┐
  iPad 1  /d/1 ─┐                                   │
  iPad 2  /d/2 ─┤   live push (Server-Sent Events)  │
   ...          ├──────────────  War Room Hub ── /admin  ← your phone / laptop
  iPad 6  /d/6 ─┘                (Node, port 8080)
```

## Run the server

You need an always-on machine on the same network. It has **no dependencies** other than Node 18 or newer.

**Windows Server (one shot):** extract the zip, open the `hub` folder and double-click `install.cmd`. It installs Node if needed, copies everything to `C:\WarRoom`, opens the firewall to your local network, and sets the server to start at boot and restart itself if it crashes. Run it again to update; your layouts are kept. Options: `.\install-windows.ps1 -Port 8080 -AdminPin 1234`, `-SharePhotos` (shares the photos folder as `\\<server>\WarRoomPhotos` so you can drop pictures in from your PC), or `-Uninstall`.

**Plain Node**
```bash
cd hub
node server.js            # PORT=8080 by default; ADMIN_PIN=1234 to lock the admin
```

**Docker:** `docker compose up -d` (state is kept in `./data`). **systemd:** see `war-room.service`.

Give the server machine a **fixed IP** (a DHCP reservation on your router or UniFi controller). The iPads are pointed at that IP once and never touched again.

Then open `http://<server-ip>:8080/admin`.

## Pokémon GO events
Add the **Pokémon GO events** panel to a layout. Event data comes from LeekDuck.com through the community ScrapedDuck feed; the hub fetches it every couple of hours and keeps a copy, and caches the pictures. Event times are local (a 2pm Community Day is 2pm on the wall's clock) except worldwide events, which are converted from UTC.

## iPhone app
There's a companion iPhone app in [`ios/`](../ios/README.md): run the wall, upload photos to albums in bulk, private/shared notes, the task lists, reminders, and alerts from the wall on your phone (through the free ntfy app). It works offline and syncs when it's back on the home Wi-Fi. Build it with Xcode on a Mac; the README there has the steps.

## Droid Tycoon timers
Add a **Droid Tycoon timers** panel to a layout. It counts down to the next World Mission (every 35 minutes, 5 minutes long, the same on every server), shows the next or current global event, the bonuses running now, mini events and (optionally) blueprint timers. Sounds and a full-screen flash for mission/event starts can be switched on or off in the panel. There's no public feed for events, so the schedule lives in **Admin → Droid Tycoon**: it comes with the known schedule; add new events (in UTC, with their bonuses) as they're announced. Which World Mission comes next isn't published; tap it there when it appears in game and the wall shows it.

## Discord
Admin → **Discord** has the setup steps (make a bot at discord.com/developers, paste its token, turn on *Message Content Intent*, invite it with the link the admin gives you, paste two channel IDs).
- **Requests channel**: each new message becomes an item on the *Requests* task list (shows in Tasks panels and the app) with its own thread. Change its status from the admin or by typing `!start`, `!stop`, `!done`, `!reopen`, `!rename …` in the thread. Ticking it anywhere closes it in Discord.
- **Log channel**: what happens on the wall: alarms, timers, alerts, Twitch, reminders, screens, sign-ins, photo uploads and hub restarts. Each kind can be switched off.

## People and Twitch alerts
Admin → **People**: add each person with a PIN. They open `http://<hub>:8080/me` on their phone, pick their name and enter their PIN.
- **Twitch**: add channels, ⭐ the ones you want full-screen alerts for, pick the sound (or upload your own) and which screens. First the admin adds free Twitch app keys: dev.twitch.tv/console/apps → Register Your Application (OAuth Redirect URL `http://localhost`, category Other, Confidential) → copy the Client ID and a New Secret into Settings → Twitch.
- **Runs**: tick screens a person may change. Anyone signed in can push countdowns, alerts and streams to any screen.
- **Admin**: a person marked admin can use the admin page by signing in at /me first.

## Red alert
Press **🚨 Red alert** at the top of the admin. Choose red or yellow, an optional message and the sound, then **Engage**. Every iPad pulses until you press **Stand down**.

## Flight radar and Sydney Trains map
Both are wall screensavers (Wall & screensaver → Animation).
- **Flight radar:** set the centre with *Find place…* and pick a range. Data comes from the free adsb.lol network; the hub fetches it only while the radar is showing.
- **Sydney Trains live map:** needs a free API key. Sign up at opendata.transport.nsw.gov.au, click your profile icon → **API Tokens** → create one, and paste it into Settings → Live data keys. The first time, the hub downloads the timetable bundle to draw the track map (about a minute), then refreshes it weekly.

## Demo reel
Displays → **✨ Demo reel** plays a fast, roughly one-minute show on every iPad: clocks, a dashboard, your layouts, a timer running out, an alarm ringing, then every wall screensaver for a few seconds each. It plays once and returns the wall to normal (tick *keep looping* to repeat until **Stop demo**). Nothing you've saved is changed.

## Streams (YouTube & Twitch)
Admin → **Streams** → + Add stream. Paste a YouTube link (video, live or playlist), a Twitch channel name, or an MP4/HLS stream address, then **▶ Play on…** to pick screens. Press Stop on a display's card to go back to its layout.
- YouTube plays in YouTube's embedded player and starts muted (iOS rule); tap the iPad for sound. A few videos block embedding.
- Twitch only allows its player on **https://** pages, so it needs the hub installed with `-Https` and the iPads using the https address.

## Cameras

The hub server turns each camera into a stream of pictures for the iPads. A camera only runs while a screen or the admin is showing it, and stops 20 seconds after nobody is looking.

| Camera | How it connects | Needs |
|---|---|---|
| **Bambu P1P / P1S / A1 / A1 mini** | The printer's own picture feed on port 6000 (about 1–2 pictures a second) | Printer IP + **Access Code** (printer screen → Settings → WLAN/Network) |
| **Bambu X1 / X1C / X1E / X2D / H2D / H2S / H2C / P2S** | RTSPS on port 322, shown as **smooth video** (full frame rate, 2–4 s behind) | IP + Access Code, **LAN Mode Liveview** on, and ffmpeg. LAN Only mode is **not** needed. The printer allows **one** local stream at a time, so point OBS at the camera card's **OBS link** (the hub) rather than at the printer. |
| **UniFi Protect, snapshots** | Protect Integration API (about 2 pictures a second) | Console address + an **API key** (Protect → Integrations) |
| **UniFi Protect, live** | The camera's RTSP address (camera → Settings → Advanced → RTSP) | ffmpeg |
| **Any RTSP camera** | `rtsp://…` | ffmpeg |
| **MJPEG / snapshot URL** | `http://…` | nothing |

- **Installing ffmpeg:** run `.\install-windows.ps1 -Ffmpeg` once. It downloads ffmpeg into `C:\WarRoom\bin`.
- **Fixed IP addresses:** give printers and the Protect console DHCP reservations so the addresses stay put.
- **Secrets stay on the server:** access codes and API keys are stored only on the server and never sent back to the admin page.
- **Untested on real devices:** the camera code was tested against simulated printers and a simulated Protect console, not real hardware.

## Versions and restarting

- **Version number:** the hub's version is in `package.json`, and changes are listed in `CHANGELOG.md`. The admin shows it next to the title, and each display card shows the version its iPad is running, so you can spot one still on an old page.
- **⬆ Update** in the top bar lights up green when GitHub has something newer. In Settings → Updates you can pick the branch to update from, run the update, and read the update log.
- **⟳ Restart server** (Settings → Updates) restarts the hub. The Windows install, Docker and systemd bring it straight back. A server started by hand with `node server.js` would stay stopped, and the button warns you first.

## Updates from GitHub

Once the `hub` folder is in your GitHub repo, the server can update itself. No git is needed on the server.

1. **Put the hub in GitHub (once):** it lives in the `hub` folder of this repo.
2. **Install with updates on:** run `.\install-windows.ps1 -AutoUpdate` once. It pulls from `missingo2141/war-room` on the `gh-pages` branch by default; use `-Repo` and `-Branch` to point it somewhere else.
3. **To update later:** replace the `hub` folder in GitHub with the new one, then press **Settings → Updates → Update now** in the admin. With `-AutoUpdate` it also checks every night at 4:10am.

The update downloads the repo, copies in the code only (never `data`, `photos` or your settings), and restarts the server. The iPads then reload by themselves. If something goes wrong, the details are in `C:\WarRoom\data\update.log`. To run it by hand: `powershell -ExecutionPolicy Bypass -File C:\WarRoom\update.ps1 -Force`.

## Set up each iPad (once)

1. Plug it into power permanently.
2. **Settings → Display & Brightness → Auto-Lock → Never.**
3. In Safari, open `http://<server-ip>:8080/d/1`. Use `/d/2`, `/d/3`, … on the other iPads.
4. **Share → Add to Home Screen**, then launch it from the home screen. It opens full-screen with no address bar.
5. Lock it to the app: **Settings → Accessibility → Guided Access → On**, open the War Room app and triple-click the Home button. This stops the app from being closed, a Home-button press, notifications and the screen saver.
6. In the admin, press **Identify** on a display. That iPad shows its number in big green digits, so you know which one is which on the wall.

You don't need to do anything else on the iPad. Everything after this is done from the admin.

## What the admin can do

| Section | What it does |
|---|---|
| **Displays** | A **live wall** shows a small live copy of every screen, laid out like the real wall. Each card has **Mute**, a **volume** slider, **Test sound**, and shows whether that iPad's sound is ready or needs a tap. Rename each iPad, pick its layout, **Customise…** it (a clickable map of its screen: click one panel, e.g. the middle clock of a triple, and change just that one; save it for this iPad only or for every iPad using that layout), Sleep/Wake, Identify, Reload, and see if it's online. **Shuffle…** rotates an iPad through layouts you choose, every 15 s to 1 h, in order or at random. |
| **Timers** | Shared game timers (countdown or stopwatch): start, pause, reset, ±1 min. When a countdown hits zero, it can flash full screen and play a sound on the iPads showing it, or on all of them. |
| **Alarms** | Alarm times with days of the week, a sound, a colour, and which iPads ring. When one goes off, the iPads flash full screen and repeat the sound until someone taps an iPad, or you press Stop or Snooze. |
| **Task lists** | Shared to-do lists. Add, reorder and tick items from the admin, or tap an item on the wall iPad to tick it. |
| **Layouts** | Screens made of 1–9 panels (listed below), arranged automatically, stacked, side by side or in a 2-column grid, with a live preview. **Restore starter layouts** brings back the built-in ones. |
| **Wall & screensaver** | Tell it where each iPad hangs (rows × columns, landscape or portrait, gap size). It starts as 2 across × 3 down, with iPads 1–6 numbered left to right, top to bottom. Screensavers then span the whole wall as one picture. Start one now, run it for a minute, or run it automatically every N minutes. |
| **Videos** | Pick any folder on the server (default `C:\WarRoom\videos`); every MP4/M4V/MOV in it and its subfolders is listed. Press **▶ Play on…** to push a file, a whole folder (playlist, optionally shuffled), a **YouTube** link (video, live stream or playlist), a **Twitch** channel, or a stream URL (MP4 or HLS `.m3u8`) to any iPads. They play until you press **Stop** on the display's card. Or add a **Video / YouTube / Twitch** panel to a layout. |
| **Cameras** | Bambu Lab printers, UniFi Protect cameras, or any RTSP / MJPEG / snapshot camera (see **Cameras** below). Each card shows a live thumbnail, frame rate, or the reason it isn't working. Show a camera with **▶ Play on…**, or add a **Camera** panel to a layout. |
| **Photos** | Drop JPEG/PNG pictures into the `photos` folder on the server (`C:\WarRoom\photos` on Windows; subfolders become albums), or upload them here. Uploads are shrunk to 2048 px so old iPads don't run out of memory. HEIC files are skipped (export as JPEG). |
| **Scenes** | Save which layout every iPad is showing and switch the whole wall in one tap. |
| **⚠ Send alert** | Put a big flashing message with a sound on any or all iPads ("DINNER", "GAME STARTS"). |
| **Settings** | Nightly sleep/wake schedule and your home timezone. |

### Panel types
**Digital clock** (any timezone, `EPOCH`, 12/24 h, optional hourly chime or BBC-style pips) · **Analog clock** (optionally with the digital time underneath) · **Game timer** · **Countdown to a date** (shown as days + time, days, weeks, years/months/days, or total hours; can alert at zero) · **Age / time since** (years-months-days, years with ticking decimals, total days or total seconds, plus "next birthday in N days") · **Alarm clock** (time and next alarm) · **Task list** · **Today** (day, date, week number, month calendar) · **Progress** (how far through the day/week/month/year) · **Weather** (open-meteo.com, free, no key; needs the server to have internet): °C, °F, or both, with the unit beside every number; icon; optional conditions, high/low with rain chance, feels-like/humidity/wind, and a 1–4 day forecast; colour can follow the weather (sunny amber, rain blue, storm purple) · **Photo slideshow** (random or by name, 5 s–15 min, fill or fit, optional caption from the file name) · **Repeating spawn** · **Message**.

Starter layouts: Single, Double and Triple clock; Zulu + Epoch; Analog clock and Analog trio; Today; Progress; Countdown to New Year; Age; Alarm clock; To-do list; Weather; Dashboard (clock, date, weather and tasks); Game timer; Droid Tycoon spawns.

### Date line on clocks
Digital, analog and alarm clocks can show no date, the day (MONDAY), the date (30 NOV), day + date (MON 30 NOV), the full date (MONDAY 30 NOVEMBER 2026), numbers (30/11/2026) or ISO (2026-11-30). Tick **large date** to make it big and bright.

### Finding a timezone
Every timezone box has a 🔍: type a city, town or country ("Dallas", "Japan", "Perth") and pick from the list. Each result shows its current time and UTC offset. Choosing one fills in the timezone and the label. Searching any place in the world needs the server to have internet; without it you still get matches from the built-in timezone names.

### Screensavers
Giant clock across all screens · scrolling ticker · bouncing logo · radar sweep · warp starfield · digital rain · colour waves · **photo wall** (a different photo on each screen, changing at staggered times) · **big picture** (one photo spread across the whole wall) · **retro FPS** (a Doom-style walk-through: one first-person view across all screens, with monsters, a gun and a status bar; all art is original) · or **cycle** through them all, 40 s each. Photo screensavers use the album and timing you pick on the Wall & screensaver card. Every iPad works out its own slice from its position on the wall map and the shared server time, so nothing has to be streamed between them. Only iPads placed on the wall map take part.

### Sound

- **One tap after each page load.** iOS blocks all sound until someone touches the screen once since the page loaded. Each display card in the admin says **🔊 sound ready** or **🔇 tap this iPad once**. Use **Test sound** to check a display: it plays a chime and shows TEST SOUND on that iPad.
- **Silent mode doesn't matter.** Sounds play through an audio element, which iOS still plays with the side switch or Control Centre set to silent.
- **Volume.** The slider sets each display's alarm, timer and chime volume. Video volume on an iPad follows its hardware volume buttons, because iOS doesn't let web pages change it; **Mute** works for everything.
- **Reloads.** A reload (after an update, or the optional 4am refresh in Settings, which is now off by default) locks sound again until the next tap.

## Video notes

- **Formats.** iPads play **MP4/M4V/MOV encoded as H.264** (720p or 1080p suits older iPads). MKV, WebM and AVI are listed but marked as not playable. Convert them first, e.g. with HandBrake.
- **Folder access.** The server reads the folder as the Windows SYSTEM account, so use a folder on the server's own drives. Mapped network drives aren't visible to it.
- **Sound starts muted.** Videos and YouTube start muted (iOS only allows that without a tap) and switch to sound once the iPad has been tapped, unless the panel is set to "no sound".
- **YouTube.** Some videos are blocked by their owners from playing outside youtube.com.
- **Twitch needs HTTPS.** Twitch only allows its player on `https://` pages with a trusted certificate. To use it:
  1. Run `.\install-windows.ps1 -Https` on the server. It creates a certificate and opens port 8443.
  2. On each iPad open `http://<server-ip>:8080/warroom-ca.cer` and install the profile (Settings → Profile Downloaded → Install).
  3. Turn on trust for it: Settings → General → About → **Certificate Trust Settings** → *War Room Hub CA*.
  4. Twitch won't play on an IP address (it shows a white box), only on a **name**. The certificate also covers `<ip-with-dashes>.sslip.io` (e.g. `192-168-0-50.sslip.io`), a free public name that simply points back at that IP, so nothing needs setting up on your network. Press **🔒 HTTPS** on a screen's card in the admin and that iPad checks it can open `https://192-168-0-50.sslip.io:8443` and only then moves there; if it can't, it stays where it is and the server log says why. iPads already on `https://<ip>:8443` move by themselves.
  5. Got a certificate from before 1.16.1? After updating, run `powershell -ExecutionPolicy Bypass -File C:\WarRoom\install-windows.ps1 -RenewHttps` once. It re-signs the certificate with the same authority (iPads don't need to trust anything again), keeps your PIN and settings, and restarts the hub. Add your own names with `-HttpsName wall.mydomain.com` if you like.

  If the sslip.io name won't resolve (some routers block public names that point at local addresses, called DNS rebinding protection), allow `sslip.io` in the router, or use your own name with `-HttpsName`.

## Files

```
hub/
  server.js          the whole server (no npm packages)
  public/display.*   the iPad page
  public/admin.html  the control panel
  data/state.json    your layouts, timers, displays, scenes (created on first run)
```

The API is plain JSON under `/api/*`, e.g. `POST /api/timers/game/toggle`. You could trigger it from a Stream Deck, Home Assistant or a shortcut on your phone. If `ADMIN_PIN` is set, send it as the `x-pin` header.
