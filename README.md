# MetaViewer

**See Beyond the Meta.**  
A dark, responsive Dota 2 analytics Telegram Mini App concept.

## Current status

This repository contains the first frontend MVP:
- Responsive desktop and mobile layout
- Telegram Mini App SDK initialization
- Russian / English interface switch
- Overview dashboard with sample trend visualization
- Hero database with search, role and sorting filters
- Item analytics cards
- Meta Radar signal cards
- Pro Scene, Patch Lab, Builds and Settings sections

> **Important:** all numbers and hero trends currently displayed are demonstration data. They are not live Dota 2 statistics.

## Run locally

Open `index.html` in a browser, or serve the folder with any static HTTP server.

## Deploy with GitHub Pages

1. Open repository **Settings → Pages**.
2. Under **Build and deployment**, choose **Deploy from a branch**.
3. Select branch `main` and folder `/ (root)`.
4. Save and wait for the Pages URL to appear.

The frontend can be opened as a Telegram Mini App after configuring its URL in the bot settings.

## Planned data architecture

- **STRATZ** — primary detailed match and draft data source (subject to API access and terms).
- **OpenDota** — secondary source and cross-check.
- Backend API — Python / FastAPI or aiogram service.
- PostgreSQL — historical match aggregates and snapshots.
- Scheduled ingestion — centralized collection, aggregation and trend detection.

The frontend must never treat sample data as live. Production Meta Radar should account for sample size, confidence intervals, rank bracket, position, patch age and statistical noise.

## Security notes

Telegram `initData` must be validated server-side before trusting user identity or authorizing private actions. A static GitHub Pages frontend cannot securely validate Telegram identity or keep API secrets.

## Roadmap

1. Connect data ingestion and historical snapshots.
2. Replace demo hero/item metrics with sourced aggregates.
3. Add rank- and position-specific breakdowns.
4. Implement matchups, item timings, skill builds and patch comparisons.
5. Add pro-scene drafts and player/team views.
6. Add user preferences and meaningful change notifications.
