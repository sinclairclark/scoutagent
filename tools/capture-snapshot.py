#!/usr/bin/env python3
"""
Capture a REAL ScoutAgent due-diligence snapshot from the CoinGecko API.

For each selected Solana pool this captures:
  - pool detail (name, DEX, base/quote tokens, reserve USD, 24h volume,
    created_at) from the onchain pool endpoint
  - base-token info (name, symbol, description, market cap / FDV, GT score,
    holders, mint/freeze authority, honeypot flag) from the token endpoints
  - hourly OHLCV candles (one limit=1000 page; dead pools are hunted by
    paging backwards with before_timestamp until their last trades appear)

Access goes ONLY through the secure-connector helper, which injects the
API key itself; this script never sees, prints, or stores the key:

    python3 ~/workspace/custom-connectors/custom.coingecko/bin/cg.py get "<path>"

Usage:  python3 tools/capture-snapshot.py
Output: data/snapshot.json with top-level keys
        {capturedAt, source, network, pools}
        and per-pool keys
        {address, name, dex, baseToken, quoteToken, reserveUsd,
         volumeUsd24h, createdAt, tokenInfo, candles}
"""

import json
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

CG = Path.home() / "workspace/custom-connectors/custom.coingecko/bin/cg.py"
ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "snapshot.json"
NETWORK = "solana"
CAPTURE_DATE = datetime.now(timezone.utc).strftime("%Y-%m-%d")

# Pool selection (Solana) — chosen for due-diligence variety:
# large liquid majors, mid/small pools, a very young pool, a thin pool
# with volume dwarfing its reserve, and a dead pool (h24 volume 0).
POOLS = [
    # address, selection note
    ("Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE", "large liquid — SOL/USDC, top Solana pool by h24 volume"),
    ("2TAgfogn8JRwwTnsGKUa6WUT5Xdv1iMEzfEDMor68X9C", "large liquid — ZEC/SOL, multi-million reserve"),
    ("Q2sPHPdUWFMg7M7wwrQKLrn619cAucfRsmhVJffodSp", "mid — USELESS/SOL on Raydium, established May 2026"),
    ("Fe7bpDYCs74GqiCUF14HwgUMToPKV1d9mDYVX5BTohFr", "mid/small — CLAUDIA/SOL"),
    ("AYzvYWV6Q2pHWs18JRAesCZUzxRp6JVg8WavWbVmk1Gs", "very young — SANTAHAT/SOL, created 2026-12-07"),
    ("bFFhKc4dHsiBBzgC4NkGWoWvmTQBJkq2NXTFS73PAHN", "thin/red-flag — LAURA/SOL, reserve ~$2k vs ~$1.5M h24 volume"),
    ("E7NDNE6dGfZ9GCegojpgWATjLQNsrHt5jNTqA6dtYpU7", "dead — QST/SOL duplicate, h24 volume 0"),
]

PAGE_SECONDS = 1000 * 3600  # one limit=1000 hourly page spans ~41.6 days
MAX_STEPBACKS = 10           # how far back to hunt for a dead pool's last trades
MAX_CANDLES = 1000           # cap per pool

FAILURES = []


def cg_get(path):
    """Call the connector helper; returns parsed JSON. Key stays inside it."""
    res = subprocess.run(
        [sys.executable, str(CG), "get", path],
        capture_output=True, text=True, timeout=120,
    )
    if res.returncode != 0:
        raise RuntimeError(f"cg.py failed for {path}: {res.stderr.strip()[:300]}")
    return json.loads(res.stdout)


def to_float(value):
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def fetch_candles(address):
    """Most recent hourly page; if it holds no traded candle (dead pool),
    step backwards in ~41-day jumps until the pool's last trades appear.
    Returns ascending [{t, o, h, l, c, v}] dicts, de-duplicated by t."""
    by_ts = {}
    before = None
    for _step in range(MAX_STEPBACKS + 1):
        path = (f"/api/v3/onchain/networks/{NETWORK}/pools/{address}/ohlcv/hour"
                f"?aggregate=1&limit=1000&currency=usd")
        if before is not None:
            path += f"&before_timestamp={before}"
        payload = cg_get(path)
        rows = payload.get("data", {}).get("attributes", {}).get("ohlcv_list", [])
        rows = [[float(x) for x in r] for r in rows if len(r) >= 6]
        for r in rows:
            by_ts[int(r[0])] = {
                "t": int(r[0]), "o": r[1], "h": r[2],
                "l": r[3], "c": r[4], "v": r[5],
            }
        if any(c["v"] > 0 for c in by_ts.values()):
            break
        if not rows:
            base = before if before is not None else int(time.time())
            before = base - PAGE_SECONDS
        else:
            before = min(r[0] for r in rows)
        time.sleep(0.3)
    out = [by_ts[k] for k in sorted(by_ts)]
    return out[-MAX_CANDLES:]


def fetch_token_info(base_address):
    """Merge the token /info payload (GT score, description, holders,
    authorities) with the token payload (price, FDV, market cap).
    Raw-ish: fields are kept as the API returned them."""
    info = {}
    try:
        payload = cg_get(f"/api/v3/onchain/networks/{NETWORK}/tokens/{base_address}/info")
        a = payload.get("data", {}).get("attributes", {}) or {}
        desc = a.get("description")
        info.update({
            "description": desc[:1000] if isinstance(desc, str) else desc,
            "gt_score": a.get("gt_score"),
            "gt_score_details": a.get("gt_score_details"),
            "gt_verified": a.get("gt_verified"),
            "coingecko_coin_id": a.get("coingecko_coin_id"),
            "websites": a.get("websites"),
            "twitter_handle": a.get("twitter_handle"),
            "telegram_handle": a.get("telegram_handle"),
            "discord_url": a.get("discord_url"),
            "categories": a.get("categories"),
            "holders": a.get("holders"),
            "mint_authority": a.get("mint_authority"),
            "freeze_authority": a.get("freeze_authority"),
            "is_honeypot": a.get("is_honeypot"),
            "developer_address": a.get("developer_address"),
            "developer_holding_percentage": a.get("developer_holding_percentage"),
        })
    except RuntimeError as err:
        FAILURES.append(f"token /info {base_address}: {err}")
        print(f"  ! token /info failed for {base_address}: {err}", file=sys.stderr)
    try:
        payload = cg_get(f"/api/v3/onchain/networks/{NETWORK}/tokens/{base_address}")
        a = payload.get("data", {}).get("attributes", {}) or {}
        info.update({
            "price_usd": to_float(a.get("price_usd")),
            "fdv_usd": to_float(a.get("fdv_usd")),
            "market_cap_usd": to_float(a.get("market_cap_usd")),
            "total_supply": a.get("total_supply"),
            "normalized_total_supply": a.get("normalized_total_supply"),
            "total_reserve_in_usd": to_float(a.get("total_reserve_in_usd")),
            "volume_usd": a.get("volume_usd") or {},
        })
    except RuntimeError as err:
        FAILURES.append(f"token {base_address}: {err}")
        print(f"  ! token failed for {base_address}: {err}", file=sys.stderr)
    return info


def main():
    pools = []
    for address, note in POOLS:
        detail = cg_get(f"/api/v3/onchain/networks/{NETWORK}/pools/{address}"
                        "?include=base_token,quote_token,dex")
        resource = detail["data"]
        a = resource.get("attributes", {})
        rel = resource.get("relationships", {})
        included = {i["id"]: i for i in detail.get("included", [])}

        def token_of(key):
            tid = (rel.get(key, {}).get("data") or {}).get("id")
            inc = included.get(tid) if tid else None
            ia = (inc or {}).get("attributes", {})
            return {
                "address": ia.get("address") or (tid.split("_", 1)[1] if tid and "_" in tid else ""),
                "symbol": ia.get("symbol", "?"),
                "name": ia.get("name", ""),
            }

        dex_id = (rel.get("dex", {}).get("data") or {}).get("id", "")
        dex = dex_id[len("solana_"):] if dex_id.startswith("solana_") else dex_id

        base = token_of("base_token")
        quote = token_of("quote_token")
        time.sleep(0.3)

        token_info = fetch_token_info(base["address"]) if base["address"] else {}
        time.sleep(0.3)

        try:
            candles = fetch_candles(address)
        except RuntimeError as err:
            FAILURES.append(f"ohlcv {address}: {err}")
            print(f"  ! ohlcv failed for {address}: {err}", file=sys.stderr)
            candles = []

        pool = {
            "address": a.get("address") or address,
            "name": a.get("name", ""),
            "dex": dex,
            "baseToken": base,
            "quoteToken": quote,
            "reserveUsd": to_float(a.get("reserve_in_usd")),
            "volumeUsd24h": to_float((a.get("volume_usd") or {}).get("h24")),
            "createdAt": a.get("pool_created_at"),
            "tokenInfo": token_info,
            "candles": candles,
        }
        pools.append(pool)
        print(f"  {pool['name']:<18} dex={dex:<10} reserve={pool['reserveUsd']} "
              f"vol24h={pool['volumeUsd24h']} candles={len(candles)}  ({note})")
        time.sleep(0.3)

    snapshot = {
        "capturedAt": CAPTURE_DATE,
        "source": "CoinGecko API",
        "network": NETWORK,
        "pools": pools,
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(snapshot, indent=2) + "\n")
    total = sum(len(p["candles"]) for p in pools)
    print(f"Wrote {OUT} ({OUT.stat().st_size/1024:.0f} KiB, {len(pools)} pools, {total} candles)")
    if FAILURES:
        print(f"FAILURES ({len(FAILURES)}):")
        for f in FAILURES:
            print(f"  - {f}")


if __name__ == "__main__":
    main()
