(() => {
  const API = "https://metaviewer-api.onrender.com";
  const root = document.getElementById("profileRoot");
  const playerRoot = document.getElementById("playerPageRoot");

  // Telegram/mobile webviews may block cross-site cookies; use a bearer session.
  const hashParams = new URLSearchParams(location.hash.replace(/^#/, ""));
  const returnedSession = hashParams.get("steam_session");
  if (returnedSession) {
    localStorage.setItem("mv_session_token", returnedSession);
    history.replaceState({}, "", location.pathname + location.search);
  }
  let sessionToken = localStorage.getItem("mv_session_token") || "";
  function apiFetch(path, options = {}) {
    const headers = new Headers(options.headers || {});
    if (sessionToken) headers.set("Authorization", "Bearer " + sessionToken);
    if (!headers.has("Accept")) headers.set("Accept", "application/json");
    return fetch(API + path, {...options, headers, credentials:"omit"});
  }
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

  function signedInView(player, matches, parseAutomation = null) {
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
      return `<button class="match-row match-open" data-match-id="${esc(m.match_id)}" type="button"><div class="match-result ${cls}">${result}</div><div class="match-main"><div class="match-hero-line">${img?`<img class="match-hero-image" src="${esc(img)}" alt="">`:""}<b>${esc(hero?.localized_name || m.hero_name || "Неизвестный герой")}</b></div><small>#${esc(m.match_id)} · ${duration(m.duration)} · ${esc(m.lobby_type === 7 ? "Ранговый" : "Публичный/другой")}</small></div><div class="match-kda"><b>${kda}</b><small>K / D / A</small></div><div class="match-gpm"><b>${Number(m.gold_per_min)||0}</b><small>GPM</small></div></button>`;
    }).join("") || '<div class="empty-state">История матчей пока недоступна или скрыта настройками Steam.</div>';

    const parseStatusMarkup = '<div class="parse-status-panel"><b>АВТОРАЗБОР МАТЧЕЙ</b><span>Проверено: '+esc(parseAutomation?.checked ?? 0)+' · Отправлено на разбор: '+esc(parseAutomation?.requested ?? 0)+'</span><small>'+(Number(parseAutomation?.requested)>0?'Запросы отправлены. Разбор занимает время; проверь матч позже.':'Новых запросов сейчас нет. Возможно, матчи уже разобраны или повторный запрос пока ограничен.')+'</small></div>';
    root.innerHTML = `
      <div class="panel profile-card"><div class="profile-identity">${avatar}<div class="profile-name"><h2>${esc(player.personaname)}</h2><p>SteamID64: ${esc(player.steam_id)}</p><a href="${esc(player.profile_url || "#")}" target="_blank" rel="noopener">Открыть Steam-профиль ↗</a></div><button class="outline-button" id="steamLogout">Выйти</button></div>
      <div class="profile-stats"><div><small>MMR ESTIMATE</small><b>${esc(mmr)}</b></div><div><small>RANK</small><b>${esc(rank)}</b></div><div><small>ACCOUNT ID</small><b>${esc(player.account_id)}</b></div></div></div>
      <div class="panel matches-panel"><div class="panel-heading"><div><div class="eyebrow">RECENT MATCHES</div><h2>Последние матчи</h2></div><span class="trend neutral">STRATZ</span></div>${parseStatusMarkup}<div class="match-list">${matchRows}</div></div>
      <p class="profile-source-note">Профиль и история матчей загружаются напрямую из STRATZ GraphQL. Подробности матча пока используют отдельный источник.</p>`;
    document.getElementById("steamLogout")?.addEventListener("click", async () => {
      await apiFetch("/auth/logout", {method:"POST"});
      localStorage.removeItem("mv_session_token");
      sessionToken = "";
      loadProfile();
    });
    root.querySelectorAll("[data-match-id]").forEach(button => button.addEventListener("click", () => openMatch(button.dataset.matchId)));
  }

  async function openMatch(matchId) {
    const panel = document.getElementById("matchPageRoot");
    if (!panel) return;
    if (typeof navigate === "function") navigate("match");
    panel.innerHTML = '<div class="panel empty-state">Загружаем подробную статистику матча…</div>';
    try {
      const response = await apiFetch("/api/matches/" + encodeURIComponent(matchId));
      if (!response.ok) throw new Error("Match API HTTP " + response.status);
      const payload = await response.json();
      renderMatch(payload.match || payload, payload.parse_status || "unknown");
      if (payload.parse_status === "queued" || payload.parse_status === "retry") {
        const panel = document.getElementById("matchPageRoot");
        const notice = document.createElement("div");
        notice.className = "panel empty-state match-parse-notice";
        notice.textContent = "OpenDota отправил матч на разбор. Предметы и история покупок появятся после обработки реплея. Проверяем автоматически…";
        panel?.prepend(notice);
        let attempts = 0;
        const checkAgain = async () => {
          if (!document.getElementById("matchPageRoot")?.isConnected || !panel?.isConnected) return;
          if (!panel.querySelector(".match-parse-notice")) return;
          attempts += 1;
          if (attempts > 12) {
            notice.textContent = "Разбор ещё выполняется. Вернись к матчу позже — предметы появятся, когда OpenDota закончит обработку.";
            return;
          }
          await new Promise(resolve => setTimeout(resolve, 20000));
          try {
            const next = await apiFetch("/api/matches/" + encodeURIComponent(matchId));
            if (!next.ok) return;
            const nextPayload = await next.json();
            if (nextPayload.parse_status === "parsed" || nextPayload.match?.parsed_at) {
              renderMatch(nextPayload.match || nextPayload, "parsed");
            } else {
              checkAgain();
            }
          } catch (e) { console.warn("Match parse status check failed", e); }
        };
        checkAgain();
      }
    } catch (error) {
      console.error("Match details failed", error);
      panel.innerHTML = '<div class="panel empty-state">Не удалось загрузить детали матча. Попробуй ещё раз позже.</div>';
    }
  }

  function renderMatch(match) {
    const panel = document.getElementById("matchPageRoot");
    if (!panel) return;
    const radiantWon = Boolean(match.radiant_win);
    const date = match.start_time ? new Date(match.start_time * 1000).toLocaleString("ru-RU") : "Дата неизвестна";
    const players = (match.players || []).slice().sort((a,b)=>Number(a.player_slot)-Number(b.player_slot));
    const radiant = players.filter(p=>Number(p.player_slot)<128);
    const dire = players.filter(p=>Number(p.player_slot)>=128);
    const sideStats = list => ({
      networth:list.reduce((s,p)=>s+(Number(p.net_worth)||0),0),
      towers:list.reduce((s,p)=>s+(Number(p.tower_damage)||0),0)
    });
    const rs=sideStats(radiant), ds=sideStats(dire);
    const fmt=n=>Number(n||0).toLocaleString("ru-RU");
    const itemByNumericId = Object.values(itemById || {}).reduce((acc,item)=>{
      if (item && item.id !== undefined && item.id !== null) acc[String(item.id)] = item;
      return acc;
    },{});
    const resolveItem = value => {
      if (value === undefined || value === null || value === 0 || value === "0") return null;
      return itemById[String(value)] || itemByNumericId[String(value)] || null;
    };
    const itemMarkup = (item, extraClass="") => {
      const src=itemImage(item);
      if (!src) return "";
      const name=item.dname||item.name||"Предмет";
      return '<img class="stratz-item '+extraClass+'" src="'+esc(src)+'" alt="'+esc(name)+'" title="'+esc(name)+'" loading="lazy" onerror="this.style.display=\'none\'">';
    };
    const playerRows = list => list.map(p=>{
      const hero=heroById[p.hero_id];
      const heroName=hero?.localized_name||("Hero "+p.hero_id);
      const heroPic=heroImage(hero);
      const finalItems=[p.item_0,p.item_1,p.item_2,p.item_3,p.item_4,p.item_5].map(resolveItem).filter(Boolean);
      const neutral=resolveItem(p.item_neutral);
      const purchases=(Array.isArray(p.purchase_log)?p.purchase_log:[])
        .filter(x=>x && x.key)
        .slice()
        .sort((a,b)=>(Number(a.time)||0)-(Number(b.time)||0));
      const playerName=p.personaname||"Игрок";
      const playerLink = Number(p.account_id)>0 ? '<button type="button" class="match-player-link" data-player-id="'+esc(p.account_id)+'">'+esc(playerName)+'</button>' : esc(playerName);
      const stats=[
        ["GPM",p.gold_per_min],["XPM",p.xp_per_min],["LH",p.last_hits],["DN",p.denies],["УРОН ГЕРОЯ",p.hero_damage]
      ];
      const purchaseMarkup=purchases.length
        ? purchases.map(x=>{
            const item=resolveItem(x.key);
            const src=itemImage(item);
            const label=item?.dname||item?.name||String(x.key).replace(/^item_/,"").replace(/_/g," ");
            return '<span class="stratz-purchase-item" title="'+esc(label)+' · '+Math.floor((Number(x.time)||0)/60)+' мин">'+
              (src?'<img src="'+esc(src)+'" alt="" loading="lazy" onerror="this.style.display=\'none\'">':'')+
              '<small>'+Math.floor((Number(x.time)||0)/60)+'m</small></span>';
          }).join("")
        : '<span class="stratz-no-purchases">История покупок недоступна для этого матча</span>';
      const extra=[
        ["Уровень",p.level],["Net worth",p.net_worth],["Урон строениям",p.tower_damage],
        ["Лечение",p.hero_healing],["Варды observer / sentry",(Number(p.obs_placed)||0)+" / "+(Number(p.sen_placed)||0)],
        ["Рошан",p.roshans_killed]
      ];
      return '<article class="stratz-player-card">'+
        '<div class="stratz-card-top"><div class="stratz-hero-cell">'+
          (heroPic?'<img class="stratz-hero" src="'+esc(heroPic)+'" alt="'+esc(heroName)+'" loading="lazy">':'')+
          '<div><b>'+esc(heroName)+'</b><small>'+playerLink+'</small></div></div>'+
          '<div class="stratz-kda"><b>'+fmt(p.kills)+' / '+fmt(p.deaths)+' / '+fmt(p.assists)+'</b><small>K / D / A</small></div></div>'+
        '<div class="stratz-player-stats">'+stats.map(([label,value])=>'<div><small>'+label+'</small><b>'+fmt(value)+'</b></div>').join("")+'</div>'+
        '<div class="stratz-inventory"><span class="stratz-section-label">СОБРАННЫЕ ПРЕДМЕТЫ</span><div class="stratz-inventory-icons">'+
          (finalItems.map(item=>itemMarkup(item)).join("")||'<span class="stratz-no-purchases">Инвентарь не записан</span>')+
          (neutral?itemMarkup(neutral,"neutral"):"")+'</div></div>'+
        '<details class="stratz-purchase-details" open><summary>История покупок <span>'+purchases.length+'</span></summary><div class="stratz-purchase-timeline">'+purchaseMarkup+'</div></details>'+
        '<details class="stratz-extra-details"><summary>Дополнительная статистика</summary><div class="stratz-expanded-grid">'+
          extra.map(([label,value])=>'<span><small>'+label+'</small><b>'+fmt(value)+'</b></span>').join("")+
        '</div></details></article>';
    }).join("");
    const score=list=>list.reduce((s,p)=>s+(Number(p.kills)||0),0);
    panel.innerHTML =
      '<div class="stratz-match-hero"><div class="eyebrow">MATCH ID · '+esc(match.match_id)+'</div>'+
      '<div class="stratz-match-score"><div class="stratz-team-score radiant"><small>RADIANT</small><b>'+fmt(score(radiant))+'</b><span>'+(radiantWon?'WIN':'LOSS')+'</span></div>'+
      '<div class="stratz-score-center"><strong>'+(radiantWon?'RADIANT VICTORY':'DIRE VICTORY')+'</strong><span>'+duration(match.duration)+'</span></div>'+
      '<div class="stratz-team-score dire"><small>DIRE</small><b>'+fmt(score(dire))+'</b><span>'+(radiantWon?'LOSS':'WIN')+'</span></div></div>'+
      '<div class="stratz-match-meta"><span>'+esc(date)+'</span><span>'+esc(match.game_mode_name||("Game mode "+match.game_mode))+'</span><span>PATCH '+esc(match.patch||"—")+'</span><span>LOBBY '+esc(match.lobby_type??"—")+'</span></div></div>'+
      '<div class="stratz-team-summary"><div><small>RADIANT NET WORTH</small><b>'+fmt(rs.networth)+'</b></div><div><small>RADIANT TOWER DAMAGE</small><b>'+fmt(rs.towers)+'</b></div><div><small>DIRE NET WORTH</small><b>'+fmt(ds.networth)+'</b></div><div><small>DIRE TOWER DAMAGE</small><b>'+fmt(ds.towers)+'</b></div></div>'+
      '<section class="panel stratz-team-panel radiant-panel"><div class="stratz-team-heading"><h2><i></i> RADIANT · Силы Света</h2><span>'+(radiantWon?'ПОБЕДА':'ПОРАЖЕНИЕ')+'</span></div><div class="stratz-player-list">'+playerRows(radiant)+'</div></section>'+
      '<section class="panel stratz-team-panel dire-panel"><div class="stratz-team-heading"><h2><i></i> DIRE · Силы Тьмы</h2><span>'+(!radiantWon?'ПОБЕДА':'ПОРАЖЕНИЕ')+'</span></div><div class="stratz-player-list">'+playerRows(dire)+'</div></section>'+
      '<div class="stratz-footnote">Данные матча предоставлены OpenDota. История покупок и расширенные показатели отображаются, если они сохранены в записи матча.</div>';
    panel.querySelectorAll("[data-player-id]").forEach(button => button.addEventListener("click", () => openPlayer(button.dataset.playerId)));
    document.getElementById("backToProfile")?.addEventListener("click",()=>{if(typeof navigate==="function")navigate("profile");});
  }

  async function openPlayer(accountId) {
    if (!/^\d+$/.test(String(accountId)) || Number(accountId)<=0) return;
    if (typeof navigate === "function") navigate("player");
    if (!playerRoot) return;
    if (!Object.keys(heroById).length) {
      try {
        const heroResponse = await apiFetch("/api/heroes");
        if (heroResponse.ok) {
          const heroData = await heroResponse.json();
          heroById = Object.fromEntries((heroData.heroes || []).map(h => [h.id,h]));
        }
      } catch (_) {}
    }
    playerRoot.innerHTML = '<div class="panel empty-state">Загружаем профиль игрока…</div>';
    try {
      const response = await apiFetch("/api/players/" + encodeURIComponent(accountId));
      if (!response.ok) throw new Error("Player API HTTP " + response.status);
      const data = await response.json();
      const raw = data.player || {};
      const profile = raw.profile || {};
      const matches = data.matches || [];
      const avatar = profile.avatarfull || profile.avatar || "";
      const name = profile.personaname || ("Игрок #" + accountId);
      const rank = raw.rank_tier ? "Rank tier " + raw.rank_tier : "Ранг не определён";
      const rows = matches.map(m => {
        const radiant = Number(m.player_slot)<128;
        const won = Boolean(m.radiant_win)===radiant;
        const hero = heroById[m.hero_id];
        const img = heroImage(hero);
        return '<button class="match-row match-open" data-match-id="'+esc(m.match_id)+'"><div class="match-result '+(won?'match-win':'match-loss')+'">'+(won?'Победа':'Поражение')+'</div><div class="match-main"><div class="match-hero-line">'+(img?'<img class="match-hero-image" src="'+esc(img)+'" alt="">':'')+'<b>'+esc(hero?.localized_name||"Неизвестный герой")+'</b></div><small>#'+esc(m.match_id)+' · '+duration(m.duration)+'</small></div><div class="match-kda"><b>'+[m.kills,m.deaths,m.assists].map(v=>Number(v)||0).join(" / ")+'</b><small>K / D / A</small></div></button>';
      }).join("") || '<div class="empty-state">История матчей недоступна или скрыта настройками приватности.</div>';
      playerRoot.innerHTML = '<div class="panel profile-card"><div class="profile-identity">'+(avatar?'<img class="profile-avatar" src="'+esc(avatar)+'" alt="">':'<div class="profile-avatar profile-avatar-fallback">DOTA</div>')+'<div class="profile-name"><h2>'+esc(name)+'</h2><p>Dota Account ID: '+esc(accountId)+'</p>'+(profile.profileurl?'<a href="'+esc(profile.profileurl)+'" target="_blank" rel="noopener">Открыть Steam-профиль ↗</a>':'')+'</div></div><div class="profile-stats"><div><small>MMR ESTIMATE</small><b>'+esc(raw.mmr_estimate??"—")+'</b></div><div><small>RANK</small><b>'+esc(rank)+'</b></div><div><small>ACCOUNT ID</small><b>'+esc(accountId)+'</b></div></div></div><div class="panel matches-panel"><div class="panel-heading"><div><div class="eyebrow">PLAYER MATCHES</div><h2>Последние матчи</h2></div><span class="trend neutral">STRATZ</span></div><div class="match-list">'+rows+'</div></div>';
      playerRoot.querySelectorAll("[data-match-id]").forEach(button=>button.addEventListener("click",()=>openMatch(button.dataset.matchId)));
    } catch(error) {
      console.error("Public player lookup failed",error);
      playerRoot.innerHTML = '<div class="panel empty-state">Не удалось найти игрока. Проверь ID, доступность профиля и настройки приватности.</div>';
    }
  }

  function bindIdSearch() {
    const form=document.getElementById("globalIdSearch");
    form?.addEventListener("submit",event=>{
      event.preventDefault();
      const rawId=document.getElementById("globalIdInput")?.value.trim();
      if(!rawId || !/^\\d+$/.test(rawId)){
        alert("Введи числовой ID игрока или матча.");
        return;
      }
      const id=Number(rawId);
      if(!Number.isSafeInteger(id) || id<=0){
        alert("Проверь ID: он должен быть положительным числом.");
        return;
      }
      const popover=document.getElementById("globalSearchPopover");
      const toggle=document.getElementById("globalSearchToggle");
      if(popover) popover.hidden=true;
      toggle?.setAttribute("aria-expanded","false");
      if(id<=2147483647) openPlayer(String(id));
      else openMatch(String(id));
    });
  }

  async function loadProfile() {
    root.innerHTML = '<div class="panel empty-panel"><div class="empty-symbol">◎</div><h2>Загружаем профиль</h2><p>Проверяем Steam-сессию и получаем статистику.</p></div>';
    try {
      const meResponse = await apiFetch("/api/me");
      if (meResponse.status === 401) {
        root.innerHTML = '<div class="panel empty-panel"><div class="empty-symbol">◎</div><h2>Подключи Steam</h2><p>Войди через официальный Steam OpenID. MetaViewer не получает твой пароль или код Steam Guard.</p><button class="steam-login-button" id="steamLogin">Войти через Steam</button></div>';
        document.getElementById("steamLogin")?.addEventListener("click", () => { window.location.href = API + "/auth/steam/start"; });
        return;
      }
      if (!meResponse.ok) throw new Error("Profile API HTTP " + meResponse.status);
      const player = await meResponse.json();
      const [matchesResponse, heroesResponse, itemsResponse] = await Promise.all([
        apiFetch("/api/me/matches?limit=20"),
        apiFetch("/api/heroes"),
        apiFetch("/api/items")
      ]);
      const matchData = matchesResponse.ok ? await matchesResponse.json() : {matches:[]};
      const heroesData = heroesResponse.ok ? await heroesResponse.json() : {heroes:[]};
      const itemsData = itemsResponse.ok ? await itemsResponse.json() : {items:{}};
      heroById = Object.fromEntries((heroesData.heroes || []).map(h => [h.id,h]));
      itemById = itemsData.items || {};
      signedInView(player, Array.isArray(matchData.matches) ? matchData.matches : [], matchData.parse_automation || null);
    } catch (error) {
      console.error("Profile load failed", error);
      root.innerHTML = '<div class="panel empty-panel"><div class="empty-symbol">!</div><h2>Не удалось загрузить профиль</h2><p>Проверь Render: DATABASE_URL и успешный деплой backend. Затем обнови страницу.</p><button class="outline-button" id="profileRetry">Повторить</button></div>';
      document.getElementById("profileRetry")?.addEventListener("click", loadProfile);
    }
  }

  document.getElementById("backToProfile")?.addEventListener("click",()=>{if(typeof navigate==="function")navigate("profile");});
  document.getElementById("backToProfileFromPlayer")?.addEventListener("click",()=>{if(typeof navigate==="function")navigate("profile");});
  const searchToggle=document.getElementById("globalSearchToggle");
  const searchPopover=document.getElementById("globalSearchPopover");
  searchToggle?.addEventListener("click",()=>{
    const opening=searchPopover?.hidden ?? true;
    if(searchPopover) searchPopover.hidden=!opening;
    searchToggle.setAttribute("aria-expanded",String(opening));
    if(opening) document.getElementById("globalIdInput")?.focus();
  });
  document.addEventListener("click",event=>{
    if(searchPopover && !searchPopover.hidden && !event.target.closest(".global-search-wrap")){
      searchPopover.hidden=true;
      searchToggle?.setAttribute("aria-expanded","false");
    }
  });
  bindIdSearch();
  document.getElementById("profileButton")?.addEventListener("click", () => {
    if (typeof navigate === "function") navigate("profile");
    loadProfile();
  });
  document.querySelectorAll('[data-page="profile"]').forEach(button => button.addEventListener("click", loadProfile));
  if (returnedSession) {
    if (typeof navigate === "function") navigate("profile");
    loadProfile();
  }
  window.mvLoadProfile = loadProfile;
})();