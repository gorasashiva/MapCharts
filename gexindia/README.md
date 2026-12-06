# GEX tab (Delta options)

The GEX tab of the charting platform: dealer gamma exposure for every coin Delta Exchange India lists options on
(BTC, ETH and Tether Gold today; new listings appear by themselves). No account, token or key: it reads Delta's public
market-data API.

* **Dashboard**: gamma leaning headline, Call Resistance / spot / Put Support, gamma-balance gauge, net-gamma line for the
  day, calls vs puts, changes since open / 15 m / 1 h, strikes building above and below.
* **GEX**: Graph, Chain, Compare, Timeline. **Chart**: candles with the levels drawn on. **Calculator**, **Integrations**
  (data source and recording settings), **Replay** (rebuilds the board from recorded snapshots).

Maths: per strike, call GEX = gamma x call OI x S^2 x 1% and put GEX likewise (USD per 1% move), with gamma re-priced by
Black-Scholes from each strike's mark IV and the time left to the exact settlement. Call Resistance = strike with the
largest call GEX, Put Support = largest put GEX, HVL = spot level where the re-priced net-GEX profile flips sign.

Backend (FastAPI + SQLite) polls every coin every 10 s, stores a snapshot per (coin, expiry) each minute for the nearest
2 expiries (30 days kept), and serves `/api/*`. Frontend: React + lightweight-charts, built to `frontend/dist`.

```sh
./start.sh                     # standalone on :8000
PORT=8790 ./start.sh           # behind the charting platform's dev server (it proxies /gexindia/ to :8790)
```
In production nginx serves the build at `/gexindia/` and proxies `/gexindia/api/` to the `candl-gexindia` service
(`deploy/aws-ec2/gexindia-setup.sh`). Settings and history live in `GEX_DATA_DIR` (default `./data`).
