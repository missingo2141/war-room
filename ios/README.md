# War Room for iPhone

A companion app for the War Room hub: run the wall from your phone, upload photos in bulk to the screensaver albums, keep notes, tick off the shared task lists, set reminders, and get alerts from the wall on your phone.

## What it does

| Tab | |
|---|---|
| **Wall** | Every screen with its status. Tap one to change its layout or stop what's on it (screens assigned to you; an admin assigns them under People → Runs screens). Start, pause and reset timers. Dismiss alerts. Put an alert or an event countdown (any time zone) on the wall. ⚙️ has the hub addresses and the full admin page. |
| **Photos** | Pick as many photos as you like, choose an album (or make a new one) and they're sent to the hub's photos folder as JPEG (old iPads can't show HEIC). They're queued on the phone, so if the hub isn't reachable they go next time it is. Sending the same photo twice is skipped. |
| **Notes** | Private by default. Turn on *Shared* to let everyone signed in read one (only you can change it). Pin the important ones. Works offline. |
| **Tasks** | The hub's task lists, the same ones the wall's Tasks panels show. Shared with everyone. Works offline. |
| **Alerts** | Reminders (once, daily or weekly) to your phone and/or chosen screens. Message someone's phone. Choose which wall events reach your phone. |

**Offline and away from home:** the app keeps its own copy of everything. Changes made without the hub (notes, tasks, reminders) wait on the phone and are sent automatically when it can reach the hub again, e.g. when you're back on the home Wi-Fi. Add a second address under ⚙️ → Hub addresses when you have a VPN home (UniFi Teleport, WireGuard or Tailscale); the app tries them in order.

**Alerts from the wall to your phone** go through **ntfy**, a free app, because Apple only allows apps from paid developer accounts to receive push notifications. The hub sends each alert to a private ntfy "topic" and the ntfy app shows it, even when this app is closed. Set it up in Alerts → *Alerts on this phone*. You can switch each kind on or off: alarms, timers, reminders, Twitch, messages, and hub problems (a screen offline for 3 minutes, the hub restarting or updating). Without ntfy, reminders still pop up because the phone schedules them itself.

## Build and install (Mac mini, free Apple ID)

Needs **Xcode 16 or newer** and an iPhone on **iOS 17 or newer**. The hub needs **1.17.0** or newer (press Update in the admin page).

1. Get the code on the Mac: `git clone https://github.com/missingo2141/war-room.git` (or `git pull` in an existing copy), and switch to the `gh-pages` branch.
2. Open `ios/WarRoom/WarRoom.xcodeproj` in Xcode.
3. Click the blue **WarRoom** project → target **WarRoom** → **Signing & Capabilities** → **Team**: pick your personal team (*Ben Miller (Personal Team)*). If Xcode says the bundle identifier isn't available, change `com.missingo2141.warroom` to something of your own, e.g. `com.benmiller.warroom`.
4. Plug in the iPhone (or use the same Wi-Fi with *Connect via network*), choose it at the top, press **▶ Run**.
5. On the iPhone, the first time: Settings → General → **VPN & Device Management** → your Apple ID → **Trust**. Developer Mode must be on (Settings → Privacy & Security → Developer Mode).
6. Open War Room, allow **Local Network** access, enter the hub address (`192.168.0.131:8080`), pick your name and type your PIN. No name yet? Add yourself in the admin page under **People**.

With a free Apple ID the app stops opening after **7 days**; plug in and press Run again to renew it (your data stays). A paid developer account ($149 AUD a year) removes that and allows real push notifications.

## Set up phone alerts (ntfy)

1. Alerts tab → **Alerts on this phone**. The app makes you a private topic like `warroom-k3h8p2…`.
2. Install **ntfy** from the App Store (the button is there), tap **+**, paste the topic, leave the server as `ntfy.sh`, Subscribe.
3. Back in War Room tap **Send a test**. It should pop up in a few seconds.
4. Switch off anything you don't want.

The hub needs internet access to reach ntfy.sh. Keep the topic private; *Make a new topic* if it ever gets out.

## How it talks to the hub

It signs in with your name and PIN like the `/me` page and keeps a session token (180 days). All calls go to `/api/me/...` on the hub, e.g. `GET /api/me/sync`, `PUT /api/me/notes/<id>`, `POST /api/me/photos?album=…&name=…`. Notes are stored on the hub in `data\notes.json`, reminders in the hub state, and photos in the photos folder's albums.
