# Two-minute recording script

## Before you record

- Start with a 20 second countdown so the wait doesn’t drag: `LIFEBOAT_COUNTDOWN=20 node lifeboat.js`
- Browser window at about 1440×900, zoom 100%, bookmarks bar hidden. Everything fits on one screen, no scrolling.
- Press **Reset** (top right) right before each take. It creates a fresh deposit, so the log starts at #0.
- Let it run for 3 or 4 seconds first so the heartbeat counter is moving.

## Script

| Time | On screen | Say |
| --- | --- | --- |
| 0:00 | Whole dashboard. Hover the thermostat. | This is the Kestrel One, a smart thermostat. Like most connected devices, it only works while its maker’s cloud is running. |
| 0:12 | Hover the sealed bundle, then the trustees. | When Kestrel launched, it deposited a rescue bundle with Lifeboat: its server code, firmware and its firmware signing key, encrypted. The key is split between five independent trustees. |
| 0:25 | Hover the heartbeat line. Click **+** on the thermostat. | Today everything works. Kestrel’s cloud sends Lifeboat a signed heartbeat every second. |
| 0:32 | Click **Try it without Lifeboat**. | And if Kestrel disappears, you can’t just reflash it. The thermostat only accepts firmware signed by Kestrel. |
| 0:40 | Click **Shut Kestrel down**. Wait for *Locked*. Click **+** and let the error toast show. | Now Kestrel goes bust and its servers go dark. Within seconds the thermostat locks itself and stops heating. The hardware is fine. The company is gone. |
| 0:55 | Countdown ring running. Point at the transparency log. | Lifeboat noticed the silence and started a public countdown, written to a log anyone can audit. If Kestrel comes back, it stops. In real life this takes weeks. Here it’s twenty seconds. |
| 1:15 | Trustees turn green one by one. Point at trustee E, then the checks box. | The countdown ends. Each trustee checks the evidence on its own, then publishes its share. One trustee is offline, and it doesn’t matter: any three of five rebuild the key. Nobody can release early or block it, me included. |
| 1:30 | Click **Recover**. The file list turns green. | Now any owner can rebuild the key and decrypt the bundle. Every file matches what Kestrel signed at deposit time. |
| 1:38 | Click **Start**, then **Install**. | I run Kestrel’s own server code on my machine, sign a firmware update with the released key, and install it. |
| 1:48 | Thermostat goes *Online*, starts heating. Click **+**. | And the thermostat is back. Same hardware, Kestrel’s code, my server. |
| 1:55 | Hold on the full dashboard. | That’s Lifeboat. When the company dies, the product doesn’t. |

## Alternate beats, if you have time

- **The vendor comes back.** During the countdown, click **Bring Kestrel back**. The next heartbeat cancels the countdown and the log records it. Shows the system can’t be triggered by a short outage.
- **End of life.** Instead of shutting down, click **Declare end of life**. The vendor signs the notice itself, the countdown starts at once, and heartbeats can’t cancel it.
- **Threshold.** Click trustees to take two more offline before the countdown ends. With only two left, the release stalls. Bring one back and it completes.
