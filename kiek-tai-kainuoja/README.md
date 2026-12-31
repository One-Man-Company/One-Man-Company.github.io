# Kiek tai kainuoja?!

Public-party price-guessing quiz. Projector screen: `screen.html?room=CODE`; players scan the QR from the lobby or open `play.html?room=CODE` and enter only a name; the organiser runs the show from `host.html`.

- 100 real Lithuanian retail listings (pigu.lt and senukai.lt), five stages of 20, 30 seconds per item by default (organiser can change).
- Closest guess 3 points, second 2, third 1. Product photos and price proofs are preloaded ahead of each question.
- Prices checked 2026-12-30 public regular prices; price screenshots are stored under `assets/proofs/`.
- Static site; live state uses a public MQTT-over-WebSocket broker, so keep the organiser tab open during the game.

## TV / projector

Open the site root (`index.html` / `/kiek-tai-kainuoja/`) on the TV. It immediately redirects to `screen.html` in zero-input TV mode: no keyboard, mouse or clicks. It automatically finds the organiser's active room, shows a huge QR + connected players, then follows questions/reveal/breaks and even a new-game room. The classic info/landing page lives at `about.html`.
