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

  function signedInView(player, matches) {
    const avatar = player.avatar ? `<img class="profile-avatar" src="${esc(player.avatar)}" alt="">` : '<div class="profile-avatar profile-avatar-fallback">MV</div>';
    const mmr = player.mmr_estimate ?? "—";
    const rank = player.rank_tier ? "Rank tier " + player.rank_tier : "Ранг не определён";
    const matchRows = matches.map(m => {
      const radiant = Number(m.player_slot) < 128;
      const won = Boolean(m.radiant_win) === radiant;
      const result = won ? "Победа" : "Поражение";
      const cls = won ? "match-win" : "match-loss";
      const kda = [m.kills,m.deaths,m.assists].map(v => Number(v)||0).join(" / ");
      return `<article class="match-row"><div class="match-result ${cls}">${result}</div><div class="match-main"><b>Матч #${esc(m.match_id)}</b><small>${duration(m.duration)} · ${esc(m.lobby_type === 7 ? "Ранговый" : "Публичный/другой")}</small></div><div class="match-kda"><b>${kda}</b><small>K / D / A</small></div><div class="match-gpm"><b>${Number(m.gold_per_min)||0}</b><small>GPM</small></div></article>`;
    }).join("") || '<div class="empty-state">История матчей пока недоступна или скрыта настройками Steam.</div>';

    root.innerHTML = `
      <div class="panel profile-card"><div class="profile-identity">${avatar}<div class="profile-name"><h2>${esc(player.personaname)}</h2><p>SteamID64: ${esc(player.steam_id)}</p><a href="${esc(player.profile_url || "#")}" target="_blank" rel="noopener">Открыть Steam-профиль ↗</a></div><button class="outline-button" id="steamLogout">Выйти</button></div>
      <div class="profile-stats"><div><small>MMR ESTIMATE</small><b>${esc(mmr)}</b></div><div><small>RANK</small><b>${esc(rank)}</b></div><div><small>ACCOUNT ID</small><b>${esc(player.account_id)}</b></div></div></div>
      <div class="panel matches-panel"><div class="panel-heading"><div><div class="eyebrow">RECENT MATCHES</div><h2>Последние матчи</h2></div><span class="trend neutral">OPENDOTA</span></div><div class="match-list">${matchRows}</div></div>
      <p class="profile-source-note">Источник: OpenDota. Данные могут отсутствовать, если профиль или история матчей скрыты.</p>`;
    document.getElementById("steamLogout")?.addEventListener("click", async () => {
      await fetch(API + "/auth/logout", {method:"POST", credentials:"include"});
      loadProfile();
    });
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
      const matchesResponse = await fetch(API + "/api/me/matches?limit=20", {credentials:"include",headers:{Accept:"application/json"}});
      const matchData = matchesResponse.ok ? await matchesResponse.json() : {matches:[]};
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