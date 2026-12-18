(() => {
  const API = "https://metaviewer-api.onrender.com";
  const root = document.getElementById("profileRoot");
  if (!root) return;

  const esc = (value) => String(value ?? "").replace(/[&<>"']/g, ch => ({
    "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"
  }[ch]));

  function duration(seconds) {
    const n = Number(seconds) || 0;
    return Math.floor(n / 60) + " мин";
  }

  let heroById = {};
  let itemById = {};

  function heroImage(hero) {
    if (!hero) return "";
    const path = hero.img || hero.icon || "";
    if (!path) return "";
    return path.startsWith("http") ? path : "https://cdn.cloudflare.steamstatic.com" + path;
  }

  function itemImage(item) {
    if (!item || !item.name || item.name === "empty") return "";
    const name = item.name.replace(/^item_/, "");
    return "https://cdn.cloudflare.steamstatic.com/apps/dota2/images/dota_react/items/" + encodeURIComponent(name) + ".png";
  }

  function signedInView(player, matches) {
    const avatar = player.avatar ? `<img class="profile-avatar" src="${esc(player.avatar)}" alt="">` : '<div class="profile-avatar profile-avatar-fallback">MV</div>';
    const mmr = player.mmr_estimate ?? "—";
    const rank = player.rank_tier ? "Rank tier " + player.rank_tier : "Ранг не определён";
    const matchRows = matches.map(m => {
      const radiant = Number(m.player_slot) < 128;
      const won = Boolean(m.radiant_win) === radiant;
      const result = won ? "Победа" : "Поражение";
      const cls = won ? "match-win" : "match-loss";
      const hero = heroById[m.hero_id];
      const img = heroImage(hero);
      const kda = [m.kills,m.deaths,m.assists].map(v => Number(v)||0).join(" / ");
      return `<button class="match-row match-open" data-match-id="${esc(m.match_id)}" type="button"><div class="match-result ${cls}">${result}</div><div class="match-main"><div class="match-hero-line">${img?`<img class="match-hero-image" src="${esc(img)}" alt="">`:""}<b>${esc(hero?.localized_name || "Неизвестный герой")}</b></div><small>#${esc(m.match_id)} · ${duration(m.duration)} · ${esc(m.lobby_type === 7 ? "Ранговый" : "Публичный/другой")}</small></div><div class="match-kda"><b>${kda}</b><small>K / D / A</small></div><div class="match-gpm"><b>${Number(m.gold_per_min)||0}</b><small>GPM</small></div></button>`;
    }).join("") || '<div class="empty-state">История матчей пока недоступна или скрыта настройками Steam.</div>';

    root.innerHTML = `
      <div class="panel profile-card"><div class="profile-identity">${avatar}<div class="profile-name"><h2>${esc(player.personaname)}</h2><p>SteamID64: ${esc(player.steam_id)}</p><a href="${esc(player.profile_url || "#")}" target="_blank" rel="noopener">Открыть Steam-профиль ↗</a></div><button class="outline-button" id="steamLogout">Выйти</button></div>
      <div class="profile-stats"><div><small>MMR ESTIMATE</small><b>${esc(mmr)}</b></div><div><small>RANK</small><b>${esc(rank)}</b></div><div><small>ACCOUNT ID</small><b>${esc(player.account_id)}</b></div></div></div>
      <div class="panel matches-panel"><div class="panel-heading"><div><div class="eyebrow">RECENT MATCHES</div><h2>Последние матчи</h2></div><span class="trend neutral">OPENDOTA</span></div><div class="match-list">${matchRows}</div></div>
      <div id="matchDetailRoot"></div>
      <p class="profile-source-note">Источник: OpenDota. Нажми на матч, чтобы открыть подробную статистику. Данные могут отсутствовать, если профиль или история матчей скрыты.</p>`;
    document.getElementById("steamLogout")?.addEventListener("click", async () => {
      await fetch(API + "/auth/logout", {method:"POST", credentials:"include"});
      loadProfile();
    });
    root.querySelectorAll("[data-match-id]").forEach(button => button.addEventListener("click", () => openMatch(button.dataset.matchId)));
  }

  async function openMatch(matchId) {
    const panel = document.getElementById("matchDetailRoot");
    if (!panel) return;
    panel.innerHTML = '<div class="panel empty-state">Загружаем подробную статистику матча…</div>';
    panel.scrollIntoView({behavior:"smooth",block:"start"});
    try {
      const response = await fetch(API + "/api/matches/" + encodeURIComponent(matchId), {headers:{Accept:"application/json"}});
      if (!response.ok) throw new Error("Match API HTTP " + response.status);
      const payload = await response.json();
      renderMatch(payload.match || payload);
    } catch (error) {
      console.error("Match details failed", error);
      panel.innerHTML = '<div class="panel empty-state">Не удалось загрузить детали матча. Попробуй ещё раз позже.</div>';
    }
  }

  function renderMatch(match) {
    const panel = document.getElementById("matchDetailRoot");
    if (!panel) return;
    const radiantWon = Boolean(match.radiant_win);
    const date = match.start_time ? new Date(match.start_time * 1000).toLocaleString("ru-RU") : "Дата неизвестна";
    const players = (match.players || []).slice().sort((a,b)=>Number(a.player_slot)-Number(b.player_slot));
    const sideName = slot => Number(slot)<128 ? "Силы Света" : "Силы Тьмы";
    const rows = players.map(p => {
      const hero = heroById[p.hero_id];
      const heroName = hero?.localized_name || ("Hero " + p.hero_id);
      const heroPic = heroImage(hero);
      const won = (Number(p.player_slot)<128) === radiantWon;
      const slots = [p.item_0,p.item_1,p.item_2,p.item_3,p.item_4,p.item_5,p.backpack_0,p.backpack_1,p.backpack_2].map(id=>itemById[id]).filter(Boolean);
      const itemMarkup = slots.map(item => {
        const src = itemImage(item);
        return src ? `<img class="detail-item-icon" src="${esc(src)}" alt="${esc(item.dname || item.name)}" title="${esc(item.dname || item.name)}" loading="lazy" onerror="this.style.display='none'">` : "";
      }).join("");
      const neutral = itemById[p.item_neutral];
      const neutralMarkup = neutral && itemImage(neutral) ? `<img class="detail-item-icon neutral-item-icon" src="${esc(itemImage(neutral))}" alt="" title="${esc(neutral.dname || neutral.name)}">` : "";
      const purchases = (p.purchase_log || []).filter(x=>x.key && itemById[x.key]).slice(-12).map(x=>{
        const item=itemById[x.key];
        return `<span class="purchase-entry">${esc(item.dname || item.name)} <small>${Math.floor((Number(x.time)||0)/60)}m</small></span>`;
      }).join("");
      return `<article class="detail-player"><div class="detail-player-top">${heroPic?`<img class="detail-hero-image" src="${esc(heroPic)}" alt="">`:""}<div class="detail-player-name"><b>${esc(heroName)}</b><small>${esc(p.personaname || "Игрок")} · ${sideName(p.player_slot)}</small></div><span class="detail-result ${won?"match-win":"match-loss"}">${won?"WIN":"LOSS"}</span></div><div class="detail-items">${itemMarkup || '<span class="muted small">Предметы не получены</span>'}${neutralMarkup}</div><div class="detail-stats"><span><b>${p.level??"—"}</b><small>Уровень</small></span><span><b>${p.kills??0}/${p.deaths??0}/${p.assists??0}</b><small>K/D/A</small></span><span><b>${p.gold_per_min??0}</b><small>GPM</small></span><span><b>${p.xp_per_min??0}</b><small>XPM</small></span><span><b>${p.last_hits??0}/${p.denies??0}</b><small>LH/DN</small></span><span><b>${p.hero_damage??0}</b><small>Урон героям</small></span><span><b>${p.tower_damage??0}</b><small>Урон строениям</small></span><span><b>${p.hero_healing??0}</b><small>Лечение</small></span><span><b>${p.net_worth??0}</b><small>Net worth</small></span><span><b>${p.obs_placed??0}/${p.sen_placed??0}</b><small>Варды O/S</small></span></div>${purchases?`<details class="purchase-log"><summary>Покупки по ходу матча</summary><div class="purchase-list">${purchases}</div></details>`:""}</article>`;
    }).join("");
    const durationText = duration(match.duration);
    panel.innerHTML = `<section class="panel match-detail-panel"><div class="panel-heading"><div><div class="eyebrow">MATCH DETAILS · ${esc(match.match_id)}</div><h2>${radiantWon?"Победа Сил Света":"Победа Сил Тьмы"}</h2><p class="match-detail-meta">${date} · ${durationText} · ${esc(match.game_mode_name || ("Game mode " + match.game_mode))}</p></div><button class="outline-button" id="closeMatchDetail">Закрыть</button></div><div class="detail-team-label">${radiantWon?"Силы Света — победа":"Силы Света — поражение"}</div><div class="detail-players-grid">${rows}</div></section>`;
    document.getElementById("closeMatchDetail")?.addEventListener("click",()=>{panel.innerHTML="";});
  }

  async function loadProfile() {
    root.innerHTML = '<div class="panel empty-panel"><div class="empty-symbol">◎</div><h2>Загружаем профиль</h2><p>Проверяем Steam-сессию и получаем статистику.</p></div>';
    try {
      const meResponse = await fetch(API + "/api/me", {credentials:"include",headers:{Accept:"application/json"}});
      if (meResponse.status === 401) {
        root.innerHTML = '<div class="panel empty-panel"><div class="empty-symbol">◎</div><h2>Подключи Steam</h2><p>Войди через официальный Steam OpenID. MetaViewer не получает твой пароль или код Steam Guard.</p><button class="steam-login-button" id="steamLogin">Войти через Steam</button></div>';
        document.getElementById("steamLogin")?.addEventListener("click", () => { window.location.href = API + "/auth/steam/start"; });
        return;
      }
      if (!meResponse.ok) throw new Error("Profile API HTTP " + meResponse.status);
      const player = await meResponse.json();
      const [matchesResponse, heroesResponse, itemsResponse] = await Promise.all([
        fetch(API + "/api/me/matches?limit=20", {credentials:"include",headers:{Accept:"application/json"}}),
        fetch(API + "/api/heroes", {headers:{Accept:"application/json"}}),
        fetch(API + "/api/items", {headers:{Accept:"application/json"}})
      ]);
      const matchData = matchesResponse.ok ? await matchesResponse.json() : {matches:[]};
      const heroesData = heroesResponse.ok ? await heroesResponse.json() : {heroes:[]};
      const itemsData = itemsResponse.ok ? await itemsResponse.json() : {items:{}};
      heroById = Object.fromEntries((heroesData.heroes || []).map(h => [h.id,h]));
      itemById = itemsData.items || {};
      signedInView(player, Array.isArray(matchData.matches) ? matchData.matches : []);
    } catch (error) {
      console.error("Profile load failed", error);
      root.innerHTML = '<div class="panel empty-panel"><div class="empty-symbol">!</div><h2>Не удалось загрузить профиль</h2><p>Проверь Render: DATABASE_URL и успешный деплой backend. Затем обнови страницу.</p><button class="outline-button" id="profileRetry">Повторить</button></div>';
      document.getElementById("profileRetry")?.addEventListener("click", loadProfile);
    }
  }

  document.getElementById("profileButton")?.addEventListener("click", () => {
    if (typeof navigate === "function") navigate("profile");
    loadProfile();
  });
  document.querySelectorAll('[data-page="profile"]').forEach(button => button.addEventListener("click", loadProfile));
  if (new URLSearchParams(location.search).get("steam_login") === "success") {
    history.replaceState({}, "", location.pathname);
    if (typeof navigate === "function") navigate("profile");
    loadProfile();
  }
  window.mvLoadProfile = loadProfile;
})();