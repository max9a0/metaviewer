# MetaViewer

**See Beyond the Meta.**  
A dark, responsive Dota 2 analytics Telegram Mini App concept.

## Current status

This repository contains the frontend MVP with an initial live data integration:
- Responsive desktop and mobile layout
- Telegram Mini App SDK initialization
- Russian / English interface switch
- Overview dashboard with sample trend visualization
- Hero database with search, role and sorting filters
- Item analytics cards
- Meta Radar signal cards
- Pro Scene, Patch Lab, Builds and Settings sections

> **Data status:** Hero win rate and pick rate are loaded from the OpenDota `heroStats` endpoint. Other areas that require historical snapshots (Meta Radar, trends, item builds and pro analysis) remain explicitly unavailable until the backend ingestion pipeline is deployed. The browser caches the hero response for 10 minutes. This direct browser integration is an initial validation step, not the final public architecture: OpenDota documents a 50,000-call monthly free quota and a 60 requests/minute rate limit. Move requests behind a shared backend cache before scaling to a larger audience.

## Run locally

Open `index.html` in a browser, or serve the folder with any static HTTP server.

## Deploy with GitHub Pages

1. Open repository **Settings → Pages**.
2. Under **Build and deployment**, choose **Deploy from a branch**.
3. Select branch `main` and folder `/ (root)`.
4. Save and wait for the Pages URL to appear.

The frontend can be opened as a Telegram Mini App after configuring its URL in the bot settings.

## Planned data architecture

- **STRATZ** — planned primary detailed match and draft data source (GraphQL; requires an API token).
- **OpenDota** — current initial source for live hero aggregates and future cross-checks.
- Backend API — Python / FastAPI or aiogram service.
- PostgreSQL — historical match aggregates and snapshots.
- Scheduled ingestion — centralized collection, aggregation and trend detection.

The frontend must never treat sample data as live. Production Meta Radar should account for sample size, confidence intervals, rank bracket, position, patch age and statistical noise.

## Security notes

Telegram `initData` must be validated server-side before trusting user identity or authorizing private actions. A static GitHub Pages frontend cannot securely validate Telegram identity or keep API secrets.

## Roadmap

1. Move OpenDota requests behind a cached backend endpoint.
2. Obtain a STRATZ API token and validate the required GraphQL queries.
3. Connect data ingestion and historical snapshots.
4. Replace remaining unavailable item/pro/build metrics with sourced aggregates.
5. Add rank- and position-specific breakdowns.
6. Implement matchups, item timings, skill builds and patch comparisons.
7. Add pro-scene drafts and player/team views.
8. Add user preferences and meaningful change notifications.


## Render backend (new)

A FastAPI backend is configured in `backend/` with a Render Blueprint in `render.yaml`.

### Deploy

1. Open the Render Dashboard and choose **New → Blueprint**.
2. Connect the GitHub repository `max9a0/metaviewer`.
3. Select branch `main` and deploy the Blueprint from `render.yaml`.
4. When prompted, set `STRATZ_API_TOKEN` to the token created at STRATZ. Keep it in Render only; never commit it to GitHub or put it in frontend JavaScript.
5. After deployment, test `/health`, `/api/status`, `/api/heroes`, and `/api/stratz/check` on the generated `onrender.com` URL.

The free Render web service may spin down after 15 minutes without traffic and take about a minute to wake up. This backend currently provides health/status checks, a cached OpenDota hero-stats endpoint, and a minimal STRATZ authentication/connectivity check. It is the deployment foundation; the frontend will be switched to this API after the service URL is available.
