import os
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

@app.get("/api/heroes")
async def heroes():
    cached = cache_get("opendota_hero_stats")
    if cached is not None:
        return {"source": "OpenDota", "cached": True, "heroes": cached}
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(20.0, connect=10.0)) as client:
            response = await client.get("https://api.opendota.com/api/heroStats", headers={"Accept": "application/json"})
            response.raise_for_status()
            payload = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(status_code=502, detail="OpenDota is temporarily unavailable") from exc
    if not isinstance(payload, list) or not payload:
        raise HTTPException(status_code=502, detail="Invalid OpenDota response")
    cache_set("opendota_hero_stats", payload, ttl=600)
    return {"source": "OpenDota", "cached": False, "heroes": payload}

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
    profile = {}
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            r = await client.get(f"https://api.opendota.com/api/players/{player.account_id}")
            if r.is_success:
                profile = r.json() or {}
    except (httpx.HTTPError, ValueError):
        pass
    pd = profile.get("profile") or {}
    return {
        "steam_id": str(player.steam_id),
        "account_id": player.account_id,
        "personaname": pd.get("personaname") or player.persona_name or "Steam player",
        "avatar": pd.get("avatarfull") or player.avatar_url,
        "profile_url": pd.get("profileurl") or player.profile_url,
        "mmr_estimate": profile.get("mmr_estimate"),
        "rank_tier": profile.get("rank_tier"),
        "leaderboard_rank": profile.get("leaderboard_rank"),
        "source": "OpenDota",
    }


@app.get("/api/players/{account_id}")
async def public_player(account_id: int):
    if account_id <= 0 or account_id > 2_000_000_000:
        raise HTTPException(status_code=400, detail="Invalid Dota account ID")
    cache_key = f"opendota_player_{account_id}"
    cached = cache_get(cache_key)
    if cached is not None:
        return cached
    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(20.0, connect=8.0)) as client:
            profile_response = await client.get(f"https://api.opendota.com/api/players/{account_id}")
            if profile_response.status_code == 404:
                raise HTTPException(status_code=404, detail="Player not found")
            profile_response.raise_for_status()
            profile = profile_response.json() or {}
            matches = []
            try:
                matches_response = await client.get(f"https://api.opendota.com/api/players/{account_id}/recentMatches")
                if matches_response.is_success:
                    matches = matches_response.json() or []
            except (httpx.HTTPError, ValueError):
                # A private match history should not prevent opening the public profile.
                matches = []
    except HTTPException:
        raise
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(status_code=502, detail="OpenDota player lookup is temporarily unavailable") from exc
    payload = {"source": "OpenDota", "player": profile, "matches": matches[:20] if isinstance(matches, list) else []}
    cache_set(cache_key, payload, ttl=300)
    return payload


@app.get("/api/items")
async def items():
    cached = cache_get("opendota_items")
    if cached is not None:
        return {"source": "OpenDota", "cached": True, "items": cached}
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            response = await client.get("https://api.opendota.com/api/constants/items")
            response.raise_for_status()
            payload = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(status_code=502, detail="OpenDota item data is temporarily unavailable") from exc
    cache_set("opendota_items", payload, ttl=3600)
    return {"source": "OpenDota", "cached": False, "items": payload}

@app.get("/api/matches/{match_id}")
async def match_details(match_id: int):
    if match_id <= 0:
        raise HTTPException(status_code=400, detail="Invalid match ID")
    cache_key = f"opendota_match_{match_id}"
    cached = cache_get(cache_key)
    if cached is not None:
        return {"source": "OpenDota", "cached": True, "match": cached}
    try:
        async with httpx.AsyncClient(timeout=25.0) as client:
            response = await client.get(f"https://api.opendota.com/api/matches/{match_id}")
            if response.status_code == 404:
                raise HTTPException(status_code=404, detail="Match not found or unavailable")
            response.raise_for_status()
            payload = response.json()
    except HTTPException:
        raise
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(status_code=502, detail="OpenDota match details are temporarily unavailable") from exc
    cache_set(cache_key, payload, ttl=900)
    return {"source": "OpenDota", "cached": False, "match": payload}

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
    try:
        async with httpx.AsyncClient(timeout=20.0) as client:
            r = await client.get(f"https://api.opendota.com/api/players/{player.account_id}/recentMatches")
            r.raise_for_status()
            matches = r.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(status_code=502, detail="OpenDota match history is temporarily unavailable") from exc
    match_list = matches[:limit] if isinstance(matches, list) else []
    parse_automation = {"checked": 0, "requested": 0}
    try:
        parse_automation = await auto_request_recent_parses(match_list)
    except Exception:
        # Match history must remain available even if the optional parse queue is down.
        pass
    return {
        "source": "OpenDota",
        "matches": match_list,
        "parse_automation": parse_automation,
    }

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
