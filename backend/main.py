import os
import asyncio
import re
import time
import secrets
import hashlib
from datetime import datetime, timedelta, timezone
from typing import Any
from urllib.parse import urlencode

import httpx
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse
from sqlalchemy import BigInteger, DateTime, ForeignKey, String, create_engine, select
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, sessionmaker

APP_URL = os.getenv("PUBLIC_API_URL", "https://metaviewer-api.onrender.com").rstrip("/")
STRATZ_USER_AGENT = os.getenv("STRATZ_USER_AGENT", "STRATZ_API").strip() or "STRATZ_API"
FRONTEND_URL = os.getenv("FRONTEND_URL", "https://max9a0.github.io/metaviewer/")

app = FastAPI(title="MetaViewer API", version="0.2.0")
allowed_origins = [x.strip() for x in os.getenv(
    "CORS_ORIGINS",
    "https://max9a0.github.io,https://web.telegram.org,https://t.me",
).split(",") if x.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["*"],
)

_cache: dict[str, tuple[float, Any]] = {}

def cache_get(key: str):
    item = _cache.get(key)
    if not item:
        return None
    expires_at, value = item
    if time.monotonic() >= expires_at:
        _cache.pop(key, None)
        return None
    return value

def cache_set(key: str, value: Any, ttl: int = 600):
    _cache[key] = (time.monotonic() + ttl, value)


async def stratz_graphql(query: str, variables: dict[str, Any] | None = None) -> dict[str, Any]:
    token = os.getenv("STRATZ_API_TOKEN", "").strip()
    if not token:
        raise HTTPException(status_code=503, detail="STRATZ_API_TOKEN is not configured")
    if token.lower().startswith("bearer "):
        token = token[7:].strip()
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
        "Accept": "application/json",
        "User-Agent": STRATZ_USER_AGENT,
        "GraphQL-Require-Preflight": "true",
    }
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(25.0, connect=10.0)) as client:
            response = await client.post("https://api.stratz.com/graphql", json={"query": query, "variables": variables or {}}, headers=headers)
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail="Could not reach STRATZ API") from exc
    if response.status_code in (401, 403):
        raise HTTPException(status_code=502, detail={"message":"STRATZ rejected the request", "upstream_status":response.status_code, "cf_ray":response.headers.get("cf-ray")})
    if response.status_code == 429:
        raise HTTPException(status_code=503, detail="STRATZ rate limit reached. Try again later.")
    if not response.is_success:
        raise HTTPException(status_code=502, detail=f"STRATZ returned HTTP {response.status_code}")
    try:
        payload = response.json()
    except ValueError as exc:
        raise HTTPException(status_code=502, detail="STRATZ returned invalid JSON") from exc
    if payload.get("errors"):
        first = payload["errors"][0] if payload["errors"] else {}
        message = first.get("message", "GraphQL query failed") if isinstance(first, dict) else "GraphQL query failed"
        raise HTTPException(status_code=502, detail={"message":"STRATZ GraphQL query failed", "graphql_error":message[:700]})
    return payload.get("data") or {}


STRATZ_PLAYER_QUERY = """
query MetaViewerPlayer($id: Long!) {
  player(steamAccountId: $id) {
    steamAccountId
    matchCount
    winCount
    firstMatchDate
    lastMatchDate
    steamAccount {
      id
      name
      seasonRank
      seasonLeaderboardRank
    }
  }
}
"""

STRATZ_PLAYER_MATCHES_QUERY = """
query MetaViewerPlayerMatches($id: Long!, $take: Int!) {
  player(steamAccountId: $id) {
    steamAccountId
    matches(request: { take: $take, skip: 0 }) {
      id
      didRadiantWin
      durationSeconds
      startDateTime
      gameVersionId
      gameMode
      lobbyType
      averageRank
      players {
        matchId
        steamAccountId
        playerSlot
        isRadiant
        isVictory
        heroId
        hero { displayName }
        position
        lane
        role
        kills
        deaths
        assists
        networth
        gold
        goldSpent
        goldPerMinute
        experiencePerMinute
      }
    }
  }
}
"""


def stratz_match_to_opendota(match: dict[str, Any], account_id: int | None = None) -> dict[str, Any]:
    players = match.get("players") or []
    if account_id is not None:
        players = [p for p in players if str(p.get("steamAccountId", "")) == str(account_id)]
    player = players[0] if players else {}
    hero_data = player.get("hero") or {}
    start = match.get("startDateTime")
    try:
        start_time = int(start) if start is not None else None
        if start_time and start_time > 10**12:
            start_time //= 1000
    except (TypeError, ValueError):
        start_time = None
    slot = player.get("playerSlot")
    return {
        "match_id": int(match.get("id") or 0),
        "radiant_win": bool(match.get("didRadiantWin")),
        "duration": match.get("durationSeconds") or 0,
        "start_time": start_time,
        "game_mode": match.get("gameMode"),
        "lobby_type": match.get("lobbyType"),
        "average_rank": match.get("averageRank"),
        "hero_id": player.get("heroId"),
        "hero_name": hero_data.get("displayName") or hero_data.get("name"),
        "kills": player.get("kills"),
        "deaths": player.get("deaths"),
        "assists": player.get("assists"),
        "gold_per_min": player.get("goldPerMinute"),
        "xp_per_min": player.get("experiencePerMinute"),
        "players": [{
            "account_id": int(player.get("steamAccountId") or account_id or 0),
            "player_slot": slot if slot is not None else (0 if player.get("isRadiant") else 128),
            "hero_id": player.get("heroId"),
            "hero_name": hero_data.get("displayName"),
            "kills": player.get("kills"),
            "deaths": player.get("deaths"),
            "assists": player.get("assists"),
            "net_worth": player.get("networth"),
            "gold": player.get("gold"),
            "gold_spent": player.get("goldSpent"),
            "position": player.get("position"),
            "lane": player.get("lane"),
            "role": player.get("role"),
        }] if player else [],
        "stratz_parsed": True,
    }

class Base(DeclarativeBase):
    pass

class Player(Base):
    __tablename__ = "players"
    steam_id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    account_id: Mapped[int] = mapped_column(BigInteger, unique=True, index=True)
    persona_name: Mapped[str | None] = mapped_column(String(128), nullable=True)
    avatar_url: Mapped[str | None] = mapped_column(String(512), nullable=True)
    profile_url: Mapped[str | None] = mapped_column(String(512), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    last_login: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))

class LoginAttempt(Base):
    __tablename__ = "steam_login_attempts"
    state: Mapped[str] = mapped_column(String(64), primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))

class UserSession(Base):
    __tablename__ = "user_sessions"
    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    steam_id: Mapped[int] = mapped_column(ForeignKey("players.steam_id", ondelete="CASCADE"), index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))

class MatchParseRequest(Base):
    __tablename__ = "match_parse_requests"
    match_id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    job_id: Mapped[str | None] = mapped_column(String(128), nullable=True)
    status: Mapped[str] = mapped_column(String(32), default="queued")
    requested_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=lambda: datetime.now(timezone.utc))
    retry_after: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    error: Mapped[str | None] = mapped_column(String(500), nullable=True)

def get_engine():
    url = os.getenv("DATABASE_URL", "").strip()
    if not url:
        raise HTTPException(status_code=503, detail="DATABASE_URL is not configured in Render")
    if url.startswith("postgres://"):
        url = "postgresql+psycopg://" + url[len("postgres://"):]
    elif url.startswith("postgresql://"):
        url = "postgresql+psycopg://" + url[len("postgresql://"):]
    return create_engine(url, pool_pre_ping=True, pool_recycle=300)

def get_db():
    engine = get_engine()
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine, expire_on_commit=False)()

def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()

def get_session_token(request: Request) -> str | None:
    authorization = request.headers.get("authorization", "")
    if authorization.lower().startswith("bearer "):
        return authorization[7:].strip()
    return request.cookies.get("mv_session")


def get_current_player(request: Request):
    token = get_session_token(request)
    if not token:
        raise HTTPException(status_code=401, detail="Not signed in with Steam")
    db = get_db()
    try:
        session = db.get(UserSession, hash_token(token))
        if not session or session.expires_at < datetime.now(timezone.utc):
            raise HTTPException(status_code=401, detail="Steam session expired")
        player = db.get(Player, session.steam_id)
        if not player:
            raise HTTPException(status_code=401, detail="Steam profile not found")
        return player
    finally:
        db.close()

@app.get("/")
async def root():
    return {"name": "MetaViewer API", "status": "ok", "docs": "/docs"}

@app.get("/health")
async def health():
    return {"status": "ok"}

STRATZ_HERO_POSITION_QUERY = """
query MetaViewerHeroPositionStats($pos: [MatchPlayerPositionType!]) {
  heroStats {
    winWeek(positionIds: $pos, take: 200) {
      heroId
      matchCount
      winCount
    }
  }
}
"""

@app.get("/api/heroes/positions")
async def hero_positions():
    cache_key = "stratz_hero_position_stats_v1"
    cached = cache_get(cache_key)
    if cached is not None:
        return {"source": "STRATZ", "cached": True, "positions": cached}

    position_names = {
        "POSITION_1": "Carry",
        "POSITION_2": "Mid",
        "POSITION_3": "Offlane",
        "POSITION_4": "Soft Support",
        "POSITION_5": "Hard Support",
    }
    positions: dict[str, list[dict[str, Any]]] = {}
    for position_id, label in position_names.items():
        data = await stratz_graphql(
            STRATZ_HERO_POSITION_QUERY,
            {"pos": [position_id]},
        )
        rows = ((data.get("heroStats") or {}).get("winWeek") or [])
        for row in rows:
            hero_id = str(row.get("heroId"))
            if not hero_id or hero_id == "None":
                continue
            positions.setdefault(hero_id, []).append({
                "position": position_id,
                "label": label,
                "matches": int(row.get("matchCount") or 0),
                "wins": int(row.get("winCount") or 0),
            })

    cache_set(cache_key, positions, ttl=3600)
    return {"source": "STRATZ", "cached": False, "positions": positions}


@app.get("/api/heroes")
async def heroes():
    """
    Live public-meta aggregates from OpenDota.
    The frontend calculates win rate and pick share from the raw pick/win
    counts for the selected skill bracket; this endpoint deliberately does
    not fabricate role- or position-specific statistics.
    """
    cache_key = "opendota_hero_stats"
    cached = cache_get(cache_key)
    if cached is not None:
        return {
            "source": "OpenDota",
            "cached": True,
            "updated_at": cached["updated_at"],
            "heroes": cached["heroes"],
        }

    try:
        async with httpx.AsyncClient(
            timeout=httpx.Timeout(20.0, connect=8.0),
            headers={"Accept": "application/json", "User-Agent": "MetaViewer/1.0"},
        ) as client:
            response = await client.get("https://api.opendota.com/api/heroStats")
            response.raise_for_status()
            source_heroes = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(
            status_code=502,
            detail="OpenDota hero statistics are temporarily unavailable",
        ) from exc

    if not isinstance(source_heroes, list) or not source_heroes:
        raise HTTPException(status_code=502, detail="OpenDota returned an empty hero statistics response")

    updated_at = datetime.now(timezone.utc).isoformat()
    payload = {
        "updated_at": updated_at,
        "heroes": source_heroes,
    }
    cache_set(cache_key, payload, ttl=300)
    return {
        "source": "OpenDota",
        "cached": False,
        "updated_at": updated_at,
        "heroes": source_heroes,
    }

@app.get("/auth/steam/start")
async def steam_start():
    state = secrets.token_urlsafe(24)
    db = get_db()
    try:
        db.add(LoginAttempt(state=state))
        db.commit()
    finally:
        db.close()
    callback = APP_URL + "/auth/steam/callback"
    params = {
        "openid.ns": "http://specs.openid.net/auth/2.0",
        "openid.mode": "checkid_setup",
        "openid.return_to": callback + "?" + urlencode({"state": state}),
        "openid.realm": APP_URL + "/",
        "openid.identity": "http://specs.openid.net/auth/2.0/identifier_select",
        "openid.claimed_id": "http://specs.openid.net/auth/2.0/identifier_select",
    }
    return RedirectResponse("https://steamcommunity.com/openid/login?" + urlencode(params), status_code=302)

@app.get("/auth/steam/callback")
async def steam_callback(request: Request):
    state = request.query_params.get("state", "")
    db = get_db()
    try:
        attempt = db.get(LoginAttempt, state)
        if not attempt or attempt.created_at < datetime.now(timezone.utc) - timedelta(minutes=10):
            raise HTTPException(status_code=400, detail="Steam login expired. Please try again.")
        db.delete(attempt)
        db.commit()
    finally:
        db.close()

    params = dict(request.query_params)
    params["openid.mode"] = "check_authentication"
    params.pop("state", None)
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            verify = await client.post("https://steamcommunity.com/openid/login", data=params)
            verify.raise_for_status()
            verified = "is_valid:true" in verify.text.replace("\\n", "").replace("\r", "").replace(" ", "").lower()
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail="Could not verify Steam login") from exc

    claimed = request.query_params.get("openid.claimed_id", "")
    match = re.fullmatch(r"https?://steamcommunity\.com/openid/id/(\d+)", claimed)
    if not verified or not match:
        raise HTTPException(status_code=401, detail="Steam could not verify this login")
    steam_id = int(match.group(1))
    account_id = steam_id - 76561197960265728
    if account_id <= 0:
        raise HTTPException(status_code=400, detail="Invalid Steam account identifier")

    profile = {}
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            r = await client.get(f"https://api.opendota.com/api/players/{account_id}")
            if r.is_success:
                profile = r.json() or {}
    except (httpx.HTTPError, ValueError):
        profile = {}

    pd = profile.get("profile") or {}
    db = get_db()
    try:
        player = db.get(Player, steam_id)
        now = datetime.now(timezone.utc)
        if not player:
            player = Player(steam_id=steam_id, account_id=account_id)
            db.add(player)
        player.persona_name = pd.get("personaname")
        player.avatar_url = pd.get("avatarfull") or pd.get("avatar")
        player.profile_url = pd.get("profileurl")
        player.last_login = now
        raw_session = secrets.token_urlsafe(40)
        db.add(UserSession(token_hash=hash_token(raw_session), steam_id=steam_id, expires_at=now + timedelta(days=30)))
        db.commit()
    finally:
        db.close()

    # Return the opaque session in the URL fragment. Fragments are not sent to
    # web servers or included in referrer headers, avoiding third-party cookie blocking.
    redirect = RedirectResponse(FRONTEND_URL.rstrip("/") + "/#steam_session=" + raw_session, status_code=302)
    return redirect

@app.get("/api/me")
async def me(request: Request):
    player = get_current_player(request)
    cache_key = f"stratz_player_{player.account_id}"
    raw = cache_get(cache_key)
    if raw is None:
        data = await stratz_graphql(STRATZ_PLAYER_QUERY, {"id": player.account_id})
        raw = data.get("player")
        if not raw:
            raise HTTPException(status_code=404, detail="Player not found or STRATZ profile is unavailable")
        cache_set(cache_key, raw, ttl=300)
    account = raw.get("steamAccount") or {}
    return {
        "steam_id": str(player.steam_id),
        "account_id": player.account_id,
        "personaname": account.get("name") or player.persona_name or "Steam player",
        "avatar": player.avatar_url,
        "profile_url": account.get("profileUri") or player.profile_url,
        "mmr_estimate": None,
        "rank_tier": account.get("seasonRank"),
        "leaderboard_rank": account.get("seasonLeaderboardRank"),
        "match_count": raw.get("matchCount"),
        "win_count": raw.get("winCount"),
        "source": "STRATZ",
    }

@app.get("/api/players/{account_id}")
async def public_player(account_id: int):
    if account_id <= 0 or account_id > 2_000_000_000:
        raise HTTPException(status_code=400, detail="Invalid Dota account ID")
    cache_key = f"stratz_public_player_{account_id}"
    cached = cache_get(cache_key)
    if cached is not None:
        return cached
    profile_data, matches_data = await asyncio.gather(
        stratz_graphql(STRATZ_PLAYER_QUERY, {"id": account_id}),
        stratz_graphql(STRATZ_PLAYER_MATCHES_QUERY, {"id": account_id, "take": 20}),
    )
    raw = profile_data.get("player")
    if not raw:
        raise HTTPException(status_code=404, detail="Player not found or STRATZ profile is unavailable")
    account = raw.get("steamAccount") or {}
    native_matches = ((matches_data.get("player") or {}).get("matches") or [])
    matches = [stratz_match_to_opendota(m, account_id) for m in native_matches]
    payload = {
        "source": "STRATZ",
        "player": {
            "profile": {"personaname": account.get("name") or f"Игрок #{account_id}", "profileurl": account.get("profileUri")},
            "rank_tier": account.get("seasonRank"),
            "mmr_estimate": None,
            "match_count": raw.get("matchCount"),
            "win_count": raw.get("winCount"),
        },
        "matches": matches,
    }
    cache_set(cache_key, payload, ttl=300)
    return payload

@app.get("/api/items")
async def items():
    cache_key = "stratz_item_constants"
    cached = cache_get(cache_key)
    if cached is not None:
        return {"source": "STRATZ", "cached": True, "items": cached}
    query = """
    query MetaViewerItemConstants {
      constants {
        items {
          id
          name
          displayName
        }
      }
    }
    """
    data = await stratz_graphql(query, {})
    source_items = ((data.get("constants") or {}).get("items") or [])
    if not source_items:
        raise HTTPException(status_code=502, detail="STRATZ returned an empty item list")
    payload = {
        str(item.get("id")): {
            "id": item.get("id"),
            "name": item.get("name"),
            "dname": item.get("displayName") or item.get("name"),
        }
        for item in source_items if item.get("id") is not None
    }
    cache_set(cache_key, payload, ttl=3600)
    return {"source": "STRATZ", "cached": False, "items": payload}


STRATZ_MATCH_DETAILS_QUERY = """
query MetaViewerMatchDetails($id: Long!) {
  match(id: $id) {
    id
    didRadiantWin
    durationSeconds
    startDateTime
    gameMode
    lobbyType
    players {
      matchId
      steamAccountId
      playerSlot
      isRadiant
      heroId
      hero { displayName }
      kills
      deaths
      assists
      networth
      gold
      goldSpent
      goldPerMinute
      experiencePerMinute
      numLastHits
      numDenies
      heroDamage
      item0Id
      item1Id
      item2Id
      item3Id
      item4Id
      item5Id
      neutral0Id
      stats {
        level
        lastHitsPerMinute
        goldPerMinute
        experiencePerMinute
        heroDamagePerMinute
        towerDamagePerMinute
        networthPerMinute
        deniesPerMinute
        itemPurchases { time itemId }
        wards { time type positionX positionY }
      }
      playbackData {
        purchaseEvents { time itemId }
      }
    }
  }
}
"""


def stratz_match_details_to_frontend(match: dict[str, Any]) -> dict[str, Any]:
    start = match.get("startDateTime")
    try:
        start_time = int(start) if start is not None else None
        if start_time and start_time > 10**12:
            start_time //= 1000
    except (TypeError, ValueError):
        start_time = None
    players_out = []
    for p in match.get("players") or []:
        stats = p.get("stats") or {}
        playback = p.get("playbackData") or {}
        purchases = stats.get("itemPurchases") or playback.get("purchaseEvents") or []
        purchase_log = []
        for event in purchases:
            item_id = event.get("itemId")
            if item_id is not None:
                purchase_log.append({"time": event.get("time") or 0, "key": item_id})
        wards = stats.get("wards") or []
        obs = sum(1 for w in wards if str(w.get("type", "")).lower() in ("observer", "obs", "0"))
        sen = sum(1 for w in wards if str(w.get("type", "")).lower() in ("sentry", "sen", "1"))
        hero = p.get("hero") or {}
        duration_minutes = max(1, (match.get("durationSeconds") or 0) / 60)
        players_out.append({
            "account_id": int(p.get("steamAccountId") or 0),
            "player_slot": p.get("playerSlot") if p.get("playerSlot") is not None else (0 if p.get("isRadiant") else 128),
            "hero_id": p.get("heroId"),
            "hero_name": hero.get("displayName"),
            "kills": p.get("kills"),
            "deaths": p.get("deaths"),
            "assists": p.get("assists"),
            "net_worth": p.get("networth"),
            "gold": p.get("gold"),
            "gold_spent": p.get("goldSpent"),
            "level": stats.get("level"),
            "last_hits": p.get("numLastHits") if p.get("numLastHits") is not None else round((stats.get("lastHitsPerMinute") or 0) * duration_minutes),
            "denies": p.get("numDenies") if p.get("numDenies") is not None else round((stats.get("deniesPerMinute") or 0) * duration_minutes),
            "gold_per_min": p.get("goldPerMinute") if p.get("goldPerMinute") is not None else stats.get("goldPerMinute"),
            "xp_per_min": p.get("experiencePerMinute") if p.get("experiencePerMinute") is not None else stats.get("experiencePerMinute"),
            "hero_damage": p.get("heroDamage") if p.get("heroDamage") is not None else stats.get("heroDamagePerMinute"),
            "tower_damage": stats.get("towerDamagePerMinute"),
            "obs_placed": obs,
            "sen_placed": sen,
            "purchase_log": purchase_log,
            "item_0": p.get("item0Id"),
            "item_1": p.get("item1Id"),
            "item_2": p.get("item2Id"),
            "item_3": p.get("item3Id"),
            "item_4": p.get("item4Id"),
            "item_5": p.get("item5Id"),
            "item_neutral": p.get("neutral0Id"),
        })
    return {
        "match_id": int(match.get("id") or 0),
        "radiant_win": bool(match.get("didRadiantWin")),
        "duration": match.get("durationSeconds") or 0,
        "start_time": start_time,
        "game_mode": match.get("gameMode"),
        "lobby_type": match.get("lobbyType"),
        "players": players_out,
        "parsed_at": match.get("statsDateTime") or match.get("parsedDateTime"),
        "data_source": "STRATZ",
    }


@app.get("/api/matches/{match_id}")
async def match_details(match_id: int):
    if match_id <= 0:
        raise HTTPException(status_code=400, detail="Invalid match ID")
    cache_key = f"stratz_match_{match_id}"
    cached = cache_get(cache_key)
    if cached is not None:
        return {"source": "STRATZ", "cached": True, "match": cached, "parse_status": "parsed"}
    data = await stratz_graphql(STRATZ_MATCH_DETAILS_QUERY, {"id": match_id})
    native_match = data.get("match")
    if not native_match:
        raise HTTPException(status_code=404, detail="Match not found or STRATZ has no data for this match")
    payload = stratz_match_details_to_frontend(native_match)
    cache_set(cache_key, payload, ttl=900)
    return {"source": "STRATZ", "cached": False, "match": payload, "parse_status": "parsed"}

async def auto_request_recent_parses(matches: list[dict[str, Any]]) -> dict[str, int]:
    """
    Pilot automation: ask OpenDota to parse up to three recent, unparsed matches.
    OpenDota performs the replay retrieval and parsing; this is not our own parser.
    """
    checked = 0
    requested = 0
    now = datetime.now(timezone.utc)
    candidates = []
    for match in matches[:3]:
        match_id = match.get("match_id")
        start_time = match.get("start_time")
        if not match_id:
            continue
        # Valve replay files are only retained for a limited time; avoid old matches.
        if start_time and now.timestamp() - float(start_time) > 10 * 24 * 60 * 60:
            continue
        candidates.append(int(match_id))

    if not candidates:
        return {"checked": 0, "requested": 0}

    db = get_db()
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(18.0, connect=8.0)) as client:
            for match_id in candidates:
                existing = db.get(MatchParseRequest, match_id)
                if existing and (not existing.retry_after or existing.retry_after > now):
                    continue
                checked += 1
                try:
                    detail_response = await client.get(f"https://api.opendota.com/api/matches/{match_id}")
                    if detail_response.status_code == 404:
                        continue
                    detail_response.raise_for_status()
                    detail = detail_response.json() or {}
                    if detail.get("parsed_at"):
                        record = existing or MatchParseRequest(match_id=match_id)
                        record.status = "parsed"
                        record.error = None
                        record.retry_after = None
                        db.add(record)
                        db.commit()
                        continue

                    parse_response = await client.post(f"https://api.opendota.com/api/request/{match_id}")
                    parse_response.raise_for_status()
                    parse_payload = parse_response.json() or {}
                    job_id = (parse_payload.get("job") or {}).get("jobId")
                    record = existing or MatchParseRequest(match_id=match_id)
                    record.job_id = str(job_id) if job_id is not None else None
                    record.status = "queued"
                    record.requested_at = now
                    record.retry_after = now + timedelta(hours=12)
                    record.error = None
                    db.add(record)
                    db.commit()
                    requested += 1
                except (httpx.HTTPError, ValueError) as exc:
                    record = existing or MatchParseRequest(match_id=match_id)
                    record.status = "retry"
                    record.retry_after = now + timedelta(hours=1)
                    record.error = str(exc)[:480]
                    db.add(record)
                    db.commit()
    finally:
        db.close()
    return {"checked": checked, "requested": requested}


@app.get("/api/me/matches")
async def my_matches(request: Request, limit: int = 20):
    player = get_current_player(request)
    limit = max(1, min(limit, 50))
    cache_key = f"stratz_matches_{player.account_id}_{limit}"
    cached = cache_get(cache_key)
    if cached is not None:
        return cached
    data = await stratz_graphql(STRATZ_PLAYER_MATCHES_QUERY, {"id": player.account_id, "take": limit})
    native_matches = ((data.get("player") or {}).get("matches") or [])
    matches = [stratz_match_to_opendota(m, player.account_id) for m in native_matches]
    payload = {"source":"STRATZ", "matches":matches, "parse_automation":{"checked":0,"requested":0}}
    cache_set(cache_key, payload, ttl=120)
    return payload

@app.post("/auth/logout")
async def logout(request: Request, response: Response):
    token = get_session_token(request)
    if token:
        db = get_db()
        try:
            session = db.get(UserSession, hash_token(token))
            if session:
                db.delete(session)
                db.commit()
        finally:
            db.close()
    response.delete_cookie("mv_session", path="/", secure=True, httponly=True, samesite="none")
    return {"status": "signed_out"}

@app.get("/api/status")
async def status():
    return {
        "api": "online",
        "opendota": "available",
        "stratz": "configured" if os.getenv("STRATZ_API_TOKEN") else "token_missing",
        "database": "configured" if os.getenv("DATABASE_URL") else "missing",
        "steam_login": "ready" if os.getenv("DATABASE_URL") else "waiting_for_database",
    }

@app.get("/api/stratz/check")
async def stratz_check():
    token = os.getenv("STRATZ_API_TOKEN", "").strip()
    if not token:
        raise HTTPException(status_code=503, detail="STRATZ_API_TOKEN is not configured on the server")
    if token.lower().startswith("bearer "):
        token = token[7:].strip()
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
        "Accept": "application/json",
        "User-Agent": STRATZ_USER_AGENT,
        "GraphQL-Require-Preflight": "true",
    }
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(20.0)) as client:
            response = await client.post("https://api.stratz.com/graphql", json={"query": "query MetaViewerConnectionCheck { __typename }"}, headers=headers)
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail="Could not reach STRATZ API") from exc
    if response.status_code in (401, 403):
        body = response.text[:2000].lower()
        if "just a moment" in body or "cf-chl-" in body or response.headers.get("cf-mitigated", "").lower() == "challenge":
            raise HTTPException(status_code=502, detail={"message": "STRATZ request blocked by Cloudflare before GraphQL authentication", "upstream_status": response.status_code, "cf_ray": response.headers.get("cf-ray"), "cf_mitigated": response.headers.get("cf-mitigated"), "hint": "Cloudflare blocked the request before GraphQL authentication. Confirm the STRATZ_USER_AGENT value with STRATZ support; if the User-Agent is accepted and this persists, the Render outbound network may still be blocked."})
        raise HTTPException(status_code=502, detail={"message": "STRATZ authorization failed", "upstream_status": response.status_code, "hint": "Check STRATZ_API_TOKEN in Render."})
    if response.status_code == 429:
        raise HTTPException(status_code=503, detail="STRATZ rate limit reached. Try again later.")
    if not response.is_success:
        raise HTTPException(status_code=502, detail=f"STRATZ returned HTTP {response.status_code}")
    body = response.json()
    if body.get("errors"):
        raise HTTPException(status_code=502, detail="STRATZ GraphQL validation failed")
    return {"source": "STRATZ", "status": "connected", "user_agent": STRATZ_USER_AGENT, "check": body.get("data")}
