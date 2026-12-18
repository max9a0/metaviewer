import os
import time
from typing import Any

import httpx
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

app = FastAPI(title="MetaViewer API", version="0.1.0")

allowed_origins = [
    origin.strip()
    for origin in os.getenv(
        "CORS_ORIGINS",
        "https://max9a0.github.io,https://web.telegram.org,https://t.me",
    ).split(",")
    if origin.strip()
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=allowed_origins,
    allow_credentials=False,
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

    timeout = httpx.Timeout(20.0, connect=10.0)
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            response = await client.get(
                "https://api.opendota.com/api/heroStats",
                headers={"Accept": "application/json"},
            )
            response.raise_for_status()
            payload = response.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(
            status_code=502,
            detail="OpenDota is temporarily unavailable",
        ) from exc

    if not isinstance(payload, list) or not payload:
        raise HTTPException(status_code=502, detail="Invalid OpenDota response")

    cache_set("opendota_hero_stats", payload, ttl=600)
    return {"source": "OpenDota", "cached": False, "heroes": payload}


@app.get("/api/stratz/check")
async def stratz_check():
    token = os.getenv("STRATZ_API_TOKEN", "").strip()
    if not token:
        raise HTTPException(
            status_code=503,
            detail="STRATZ_API_TOKEN is not configured on the server",
        )

    # Accept either a raw STRATZ token or a value accidentally prefixed with "Bearer ".
    if token.lower().startswith("bearer "):
        token = token[7:].strip()

    query = "query MetaViewerConnectionCheck { __typename }"
    headers = {
        "Authorization": f"Bearer {token}",
        "Content-Type": "application/json",
        "GraphQL-Require-Preflight": "true",
    }

    try:
        async with httpx.AsyncClient(timeout=httpx.Timeout(20.0)) as client:
            response = await client.post(
                "https://api.stratz.com/graphql",
                json={"query": query},
                headers=headers,
            )
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail="Could not reach STRATZ API") from exc

    if response.status_code in (401, 403):
        # Cloudflare challenge pages are served before GraphQL authentication.
        upstream_text = response.text[:2000].lower()
        is_cloudflare_challenge = (
            "just a moment" in upstream_text
            or "cf-chl-" in upstream_text
            or response.headers.get("cf-mitigated", "").lower() == "challenge"
        )
        if is_cloudflare_challenge:
            raise HTTPException(
                status_code=502,
                detail={
                    "message": "STRATZ request blocked by Cloudflare before GraphQL authentication",
                    "upstream_status": response.status_code,
                    "cf_ray": response.headers.get("cf-ray"),
                    "cf_mitigated": response.headers.get("cf-mitigated"),
                    "hint": "This is a hosting/network access block, not proof of an invalid token. Contact STRATZ support with the CF-Ray value and ask whether Render outbound IPs can access the API.",
                },
            )

        upstream_message = " ".join(response.text.split())[:400]
        raise HTTPException(
            status_code=502,
            detail={
                "message": "STRATZ authorization failed",
                "upstream_status": response.status_code,
                "upstream_message": upstream_message or "No response body",
                "hint": "Check that STRATZ_API_TOKEN is the raw token, without quotes or extra text.",
            },
        )
    if response.status_code == 429:
        raise HTTPException(
            status_code=503,
            detail="STRATZ rate limit reached. Try again later.",
        )
    if not response.is_success:
        raise HTTPException(
            status_code=502,
            detail=f"STRATZ returned HTTP {response.status_code}",
        )

    try:
        body = response.json()
    except ValueError as exc:
        raise HTTPException(status_code=502, detail="Invalid STRATZ response") from exc

    if body.get("errors"):
        raise HTTPException(
            status_code=502,
            detail="STRATZ GraphQL validation failed",
        )

    return {"source": "STRATZ", "status": "connected", "check": body.get("data")}


@app.get("/api/status")
async def status():
    return {
        "api": "online",
        "opendota": "available",
        "stratz": "configured" if os.getenv("STRATZ_API_TOKEN") else "token_missing",
    }
