# PortalTab (2-Window Edition)

A ball bounces around one browser window and travels through the shared edge into a second window placed beside it. Pure HTML/CSS/JS, `BroadcastChannel`, `requestAnimationFrame`, no libraries.

**Live site:** https://shrutika-gawande.github.io/portal-tab/

**Screenshots / recording:** 

![alt text](image.png)

## How to try it
1. Open the live URL in a browser window, then open the same URL in a **second window** of the same browser (not a tab).
2. Place them side by side (Windows: Win+Left / Win+Right; macOS: drag each to half the screen). A small gap is fine, up to 150 px.
3. The HUD shows `Peers: connected`, and the facing edge glows (cyan = left portal, pink = right portal).
4. Click the ball, drag and release quickly to flick it into the other window.
5. Close one window: within about 1.8 s the glowing edge goes dark and becomes a solid wall again.
6. If the windows are separated or the ball is lost, press **Reset / spawn ball**.

Notes: both windows must be the same origin and browser profile. If testing locally, use a server (`python -m http.server`) rather than `file://`.

## Message protocol (BroadcastChannel `portaltab-sync`)
| type | purpose |
|---|---|
| `hello` / `hb` | window bounds `{x,y,w,h}` and `hasBall`; sent every 250 ms, on resize and when the window moves |
| `handoff` | ball transfer |
| `ack` | receiver confirms a handoff |
| `ghost` | position of the part of the ball overlapping the neighbour, so it looks continuous |
| `spawn` | Reset pressed: everyone else drops their ball |
| `bye` | sent on `beforeunload` / `pagehide` |

Coordinates: `getBounds()` returns `{ x: screenX, y: screenY + (outerHeight - innerHeight), w: innerWidth, h: innerHeight }`, the viewport's top-left in shared screen space.

## Question 01
`handoff()` sends:
`{ type:'handoff', from, to, hid, sx, sy, vx, vy, r, hue }`
- `hid`: unique handoff id (`crypto.randomUUID()`), `to`: target window id.
- `sx = b.x + ball.x`, `sy = b.y + ball.y`: ball centre in **shared screen coordinates**.
- `vx, vy`: velocity in px/s, copied unchanged, so speed and angle are preserved. `r`, `hue`: size and colour.

Vertical alignment happens in `receive()`: `ball.y = m.sy - b.y`, where `b = getBounds()` is the **receiving** window's own top-left in screen space (including its chrome offset). If Window B sits 80 px lower than A, `b.y` is 80 larger, so the local `y` is 80 smaller and the ball appears at the same physical height on screen. `x` is converted the same way (`m.sx - b.x`). Before a handoff, `yFits()` checks that the ball's screen `y` is inside the neighbour's vertical range, otherwise that part of the edge stays a wall.

## Question 02
In `step()`, with an open portal on the right, the ball is allowed to pass the wall until its **centre** crosses (`ball.x >= b.w`). On that exact frame `handoff(pt.right, b)` runs once:
1. It builds and posts the message.
2. It stores `limbo = { msg, ball }` and sets `ball = null` **synchronously in the same frame**. `step()` and the handoff check only run `if (ball && ...)`, so later frames can't send again or draw a second ball.
3. `receive()` on the other side records `m.hid` in `seenHandoffs`. A repeated message with the same `hid` is only re-acked and never creates another ball. It also ignores messages whose `to` isn't its own id.
4. The receiver replies `ack`, which clears `limbo`. If no ack arrives within 700 ms (receiver closed), the sender takes the ball back and bounces it.
5. For 2 s after a handoff or spawn, the auto-spawn check is suppressed, so a stale `hasBall: false` heartbeat can't cause a duplicate respawn.

## Heartbeat
Every window stores `seen` (local receive time) per peer. `computePortals()` drops peers not heard from for 1800 ms, so the edge reverts to a wall. `bye` removes a peer immediately on a clean close. If the window that owned the ball disappears, the remaining window with the lowest id spawns a new ball.
