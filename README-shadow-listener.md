# AgentZ Shadow Listener v0.1 (`$0` / Read-Only)

Drop `agentz-shadow-listener.py` and `shadow-bridge-adapter.mjs` into `C:\Users\rac\authichain-unified`.
Both files are **shadow/read-only only**: zero auto-posting to Twitch or chat, zero outbound emails, zero secrets, and zero touches to `main`, PR `#2990`, or PR `#3003`.

## (a) Zero-install `--mode demo` end-to-end test (PowerShell 5.1)

Window 1 — start the standalone loopback adapter on port `4100` (won't collide with `4099`):

```powershell
cd C:\Users\rac\authichain-unified
node .\shadow-bridge-adapter.mjs --port 4100
```

Window 2 — run the synthetic demo listener and verify `GET /shadow-events`:

```powershell
cd C:\Users\rac\authichain-unified
python .\agentz-shadow-listener.py --mode demo --post-bridge --bridge-url http://127.0.0.1:4100/shadow-event
Invoke-RestMethod -Uri "http://127.0.0.1:4100/shadow-events" | ConvertTo-Json -Depth 5
```

Default listener behavior without `--post-bridge` is `--dry-run` (writes `shadow-transcript.jsonl` locally only).

## (b) Optional free local install (for live audio / file mode)

```powershell
pip install faster-whisper
winget install Gyan.FFmpeg streamlink.streamlink
```

Open a new PowerShell window afterward so `ffmpeg` and `streamlink` are on `PATH`.

## (c) Tonight's 8:00 PM ET live shadow command (`twitch.tv/masterailabs`)

```powershell
cd C:\Users\rac\authichain-unified
python .\agentz-shadow-listener.py --mode stream --url https://twitch.tv/masterailabs --model base --post-bridge --bridge-url http://127.0.0.1:4100/shadow-event
```

Press `Ctrl+C` anytime for a clean stop. Events are saved locally to `shadow-transcript.jsonl` and `shadow-bridge-events.jsonl`.

### Optional mounting inside `authichain-local-bridge.mjs`

```javascript
import { handleShadowEvent } from "./shadow-bridge-adapter.mjs";
// Inside your HTTP request handler on 127.0.0.1:4099:
if (await handleShadowEvent(req, res)) return;
```

## Two crisp optional icebreakers

1. *"Love the local-first energy — I'm quietly stress-testing a zero-spend shadow transcript rig tonight just to see what actually holds up live."*
2. *"Curious where everyone's drawing the line between agents that suggest vs. agents that act — we keep ours read-only until a human signs off."*
