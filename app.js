const $ = (s, root=document) => root.querySelector(s);
const $$ = (s, root=document) => [...root.querySelectorAll(s)];
let heroes = [];
const radar = [];
const items = [];
const translations = {
 ru:{workspace:"РАБОЧАЯ ОБЛАСТЬ",overview:"Обзор",heroes:"Герои",items:"Предметы",builds:"Сборки",radar:"Meta Radar",pro:"Про-сцена",patch:"Патчи",settings:"Настройки",analytics:"АНАЛИТИКА",previewMode:"РЕЖИМ ПРЕДПРОСМОТРА",metaIntelligence:"АНАЛИТИКА МЕТЫ",overviewTitle:"Срез текущей меты",overviewSub:"Главные тенденции, сильнейшие герои и изменения за последние дни.",currentPatch:"ТЕКУЩИЙ ПАТЧ",demoData:"Демо-данные",demoNotice:"Это демонстрационный интерфейс. Цифры ниже — тестовые данные, не актуальная статистика матчей.",heroesTracked:"ГЕРОЕВ В АНАЛИЗЕ",acrossPositions:"по 5 позициям",metaShifts:"СДВИГИ МЕТЫ",last7days:"за последние 7 дней",sampleSize:"ВЫБОРКА МАТЧЕЙ",rankedMatches:"ранговые матчи",patchSnapshot:"срез меты",trendAnalysis:"АНАЛИЗ ТРЕНДОВ",metaActivity:"Активность меты",pickActivity:"Пики",banActivity:"Баны",earlySignals:"РАННИЕ СИГНАЛЫ",radarDescription:"Герои, чья эффективность растёт быстрее общей меты.",openRadar:"Открыть радар",performanceIndex:"ИНДЕКС ЭФФЕКТИВНОСТИ",topHeroes:"Лидеры меты",allHeroes:"Все герои",hero:"ГЕРОЙ",role:"РОЛЬ",metaChange:"ИЗМЕНЕНИЕ",footerLine:"Аналитика без шума.",heroesSub:"Эффективность героев с разбивкой по ролям и позициям.",demoLabel:"Тестовая выборка",itemsSub:"Популярность, эффективность и контекст покупки.",buildsSub:"Стартовые предметы, основные слоты и прокачка навыков.",buildsSoon:"Конструктор сборок",buildsSoonSub:"Раздел подготовлен. Подключение реальных skill builds и item timings — следующий этап.",radarSub:"Ранние сигналы: неочевидные пики, растущие винрейты и новые роли.",radarNotice:"В реальной версии сигнал учитывает объём выборки, доверительный интервал, ранг и динамику по патчам.",proSub:"Драфты, приоритеты команд и тенденции профессиональных матчей.",awaitingSource:"Ожидает подключения источника",liveDataLater:"Live-данные появятся позже",proSoon:"Pro Scene будет подключена отдельно",proSoonSub:"Профессиональная статистика будет отделена от паблик-меты, чтобы не смешивать разные игровые среды.",patchSub:"Как обновления меняют пики, сборки и силу героев.",patchCurrentDesc:"Текущий аналитический срез. Исторические изменения будут рассчитаны после накопления данных.",patchHistoryDesc:"Сравнение периодов, изменения win rate и появление новых стратегий.",settingsSub:"Настрой MetaViewer под свой стиль анализа.",interfaceLanguage:"Язык интерфейса",languageDesc:"Русский или English",defaultRank:"Ранг по умолчанию",rankDesc:"Фильтр статистики по уровню игры",dataSources:"Источники данных",sourcesDesc:"STRATZ + OpenDota — планируемое подключение"},
 en:{workspace:"WORKSPACE",overview:"Overview",heroes:"Heroes",items:"Items",builds:"Builds",radar:"Meta Radar",pro:"Pro Scene",patch:"Patches",settings:"Settings",analytics:"ANALYTICS",previewMode:"PREVIEW MODE",metaIntelligence:"META INTELLIGENCE",overviewTitle:"Current meta snapshot",overviewSub:"Key trends, strongest heroes and changes over recent days.",currentPatch:"CURRENT PATCH",demoData:"Demo data",demoNotice:"This is a demo interface. Figures below are sample data, not live match statistics.",heroesTracked:"HEROES TRACKED",acrossPositions:"across 5 positions",metaShifts:"META SHIFTS",last7days:"in the last 7 days",sampleSize:"MATCH SAMPLE",rankedMatches:"ranked matches",patchSnapshot:"meta snapshot",trendAnalysis:"TREND ANALYSIS",metaActivity:"Meta activity",pickActivity:"Picks",banActivity:"Bans",earlySignals:"EARLY SIGNALS",radarDescription:"Heroes whose performance is rising faster than the overall meta.",openRadar:"Open radar",performanceIndex:"PERFORMANCE INDEX",topHeroes:"Meta leaders",allHeroes:"All heroes",hero:"HERO",role:"ROLE",metaChange:"CHANGE",footerLine:"Signal over noise.",heroesSub:"Hero performance broken down by role and position.",demoLabel:"Sample dataset",itemsSub:"Popularity, effectiveness and purchase context.",buildsSub:"Starting items, core slots and skill progression.",buildsSoon:"Build explorer",buildsSoonSub:"Section prepared. Real skill builds and item timings are the next step.",radarSub:"Early signals: unexpected picks, rising win rates and emerging roles.",radarNotice:"In production, signals account for sample size, confidence intervals, rank and patch history.",proSub:"Drafts, team priorities and professional match trends.",awaitingSource:"Waiting for data source",liveDataLater:"Live data coming later",proSoon:"Pro Scene will be connected separately",proSoonSub:"Professional statistics will be separated from public matchmaking to avoid mixing different game environments.",patchSub:"How updates change picks, builds and hero strength.",patchCurrentDesc:"Current analytics snapshot. Historical changes will be calculated after data collection.",patchHistoryDesc:"Period comparisons, win-rate changes and emerging strategies.",settingsSub:"Tune MetaViewer to your analysis workflow.",interfaceLanguage:"Interface language",languageDesc:"Russian or English",defaultRank:"Default rank",rankDesc:"Filter statistics by skill level",dataSources:"Data sources",sourcesDesc:"STRATZ + OpenDota — planned integration"}
};
let lang = localStorage.getItem("mv_lang") || "ru";
const t = key => (translations[lang] && translations[lang][key]) || translations.ru[key] || key;
function applyLanguage(){document.documentElement.lang=lang;$$("[data-i18n]").forEach(el=>{const key=el.dataset.i18n;if(t(key))el.textContent=t(key)});$("#langSwitch").textContent=lang==="ru"?"EN":"RU";$("#settingsLang").textContent=lang==="ru"?"RU / EN":"EN / RU";}
const rankTiers = {
  all: null,
  "Divine / Immortal": [7, 8],
  Ancient: [6],
  Legend: [5],
  Archon: [4],
  Crusader: [3],
  Guardian: [2],
  Herald: [1]
};
let selectedRank = "all";
let dataLoaded = false;
let dataError = false;

function heroRow(h){
  const image=h.img?'<img class="hero-table-image" src="'+h.img+'" alt="" loading="lazy" onerror="this.hidden=true">':'<span class="mini-token">'+h.tag+'</span>';
  return `<tr><td><div class="hero-cell">${image}<span>${h.name}</span></div></td><td>${h.role}</td><td>${h.games?h.wr.toFixed(1)+"%":"—"}</td><td>${h.games?h.pick.toFixed(2)+"%":"—"}</td><td>${h.games?h.games.toLocaleString("en-US"):"—"}</td></tr>`;
}
function renderTop(){
  // Exclude tiny samples from the headline leaderboard to reduce statistical noise.
  const list=[...heroes].filter(h=>h.games>=1000).sort((a,b)=>b.wr-a.wr).slice(0,5);
  $("#topHeroes").innerHTML=list.map(heroRow).join("") || '<tr><td colspan="5">Недостаточно матчей для надёжного рейтинга</td></tr>';
}
function renderSignals(target){
  $(target).innerHTML='<div class="empty-state">Для обнаружения растущей меты нужны исторические снимки статистики. Сначала собираем базу реальных данных.</div>';
}
function renderHeroes(){
  const q=($("#heroSearch").value||"").toLowerCase();
  const role=$("#heroRole").value;
  const sort=$("#heroSort").value;
  let list=heroes.filter(h=>h.name.toLowerCase().includes(q)&&(role==="all"||h.positions.includes(role)));
  list.sort((a,b)=>sort==="win"?b.wr-a.wr:sort==="pick"?b.pick-a.pick:b.wr-a.wr);
  $("#heroGrid").innerHTML=list.map(h=>`<article class="hero-card"><div class="hero-portrait">${h.img?'<img src="'+h.img+'" alt="'+h.name+'" loading="lazy" onerror="this.style.display=\'none\'">':'<span>'+h.tag+'</span>'}</div><div class="hero-card-main"><h3>${h.name}</h3><p>${h.role}</p><small class="hero-games">${h.games?h.games.toLocaleString("en-US")+" matches":"No rank sample"}</small></div><div class="hero-metrics"><b>${h.games?h.wr.toFixed(1)+"%":"—"}</b><small>WIN RATE</small><small class="muted">${h.games?h.pick.toFixed(2)+"% PICK":"—"}</small></div></article>`).join("")||'<p class="muted">Ничего не найдено</p>';
}
function renderItems(){
  $("#itemGrid").innerHTML='<div class="panel empty-panel"><div class="empty-symbol">◇</div><h2>Предметная статистика подключается</h2><p>Не показываем выдуманные показатели. Добавим реальные сборки и эффективность предметов после подключения серверного сбора матчей.</p></div>';
}
function renderRadar(){
  $("#radarFull").innerHTML='<div class="panel empty-panel"><div class="empty-symbol">⌁</div><h2>Собираем историю меты</h2><p>Meta Radar начнёт выявлять тренды после накопления последовательных снимков реальной статистики. Один текущий срез не позволяет честно вычислить рост эффективности.</p></div>';
}
function getRankCounts(hero){
  if(selectedRank==="all") return [Number(hero.pub_pick)||0, Number(hero.pub_win)||0];
  const tiers=rankTiers[selectedRank]||[];
  return tiers.reduce((acc,tier)=>[acc[0]+(Number(hero[tier+"_pick"])||0),acc[1]+(Number(hero[tier+"_win"])||0)],[0,0]);
}
function applyRank(){
  const source=window.__mvRawHeroes||[];
  const counts=source.map(getRankCounts);
  const total=counts.reduce((sum,c)=>sum+c[0],0);
  heroes=source.map((h,i)=>{
    const [p,w]=counts[i];
    const wr=p?100*w/p:0;
    const name=h.localized_name||h.name||"Unknown";
    const roles=Array.isArray(h.roles)?h.roles:[];
    const imagePath=h.img||"";
    const img=imagePath?(imagePath.startsWith("http")?imagePath:"https://cdn.cloudflare.steamstatic.com"+imagePath):"";
    const positionRows=(window.__mvPositionStats||{})[String(h.id)]||[];
    const positions=positionRows.filter(x=>Number(x.matches)>0).sort((a,b)=>Number(b.matches)-Number(a.matches)).map(x=>x.position);
    const positionLabels={POSITION_1:"Carry",POSITION_2:"Mid",POSITION_3:"Offlane",POSITION_4:"Soft Support",POSITION_5:"Hard Support"};
    const role=positions.map(x=>positionLabels[x]).join(" / ")||"—";
    return {name,role,positions,wr,pick:total?100*p/total:0,games:p,img,tag:name.split(/\s+/).map(x=>x[0]).join("").slice(0,2).toUpperCase()};
  }).sort((a,b)=>b.wr-a.wr);
  renderTop();renderHeroes();
  $("#rankFilter").value=selectedRank;
  $("#heroCount").textContent=String(heroes.length);
  $("#dataStatus").textContent="OPENDOTA · LIVE";
  $("#dataStatus").classList.add("connected");
  $("#dataNotice").textContent=lang==="ru"?"Реальные агрегированные показатели OpenDota через сервер MetaViewer. Win rate и доля пиков рассчитаны по выбранному диапазону рейтинга; герои с выборкой менее 1 000 матчей скрыты.":"Live OpenDota aggregates via the MetaViewer backend. Win rate and pick share are calculated for the selected rank bracket; heroes with fewer than 1,000 matches are hidden.";
}
async function loadRealData(){
  const cacheKey="mv_opendota_hero_stats_v2";
  let payload=null;
  try{
    const cached=JSON.parse(localStorage.getItem(cacheKey)||"null");
    if(cached&&Date.now()-cached.savedAt<10*60*1000&&cached.positions){payload=cached.data;window.__mvPositionStats=cached.positions;}
  }catch(e){}
  try{
    if(!payload){
      const [response,positionResponse]=await Promise.all([
        fetch("https://metaviewer-api.onrender.com/api/heroes",{headers:{Accept:"application/json"}}),
        fetch("https://metaviewer-api.onrender.com/api/heroes/positions",{headers:{Accept:"application/json"}})
      ]);
      if(!response.ok) throw new Error("MetaViewer API HTTP "+response.status);
      if(!positionResponse.ok) throw new Error("STRATZ position API HTTP "+positionResponse.status);
      const [result,positionResult]=await Promise.all([response.json(),positionResponse.json()]);
      window.__mvPositionStats=positionResult.positions||{};
      payload=result.heroes;
      if(!Array.isArray(payload)||!payload.length) throw new Error("Empty backend hero response");
      const sample=payload.find(h=>h && (h.pub_pick!==undefined || h["1_pick"]!==undefined));
      if(!sample) throw new Error("Hero response has no OpenDota rank aggregates");
      try{localStorage.setItem(cacheKey,JSON.stringify({savedAt:Date.now(),data:payload,positions:window.__mvPositionStats||{}}));}catch(e){}
    }
    const sample=payload.find(h=>h && (h.pub_pick!==undefined || h["1_pick"]!==undefined));
    if(!sample) throw new Error("Cached hero data is missing rank aggregates");
    window.__mvRawHeroes=payload;
    dataLoaded=true;dataError=false;
    applyRank();
  }catch(error){
    console.error("Could not load OpenDota hero stats",error);
    dataError=true;
    $("#dataStatus").textContent="DATA UNAVAILABLE";
    $("#dataNotice").textContent="Не удалось загрузить статистику OpenDota. Проверьте соединение и попробуйте обновить страницу. Демонстрационные цифры не подставляются.";
    $("#topHeroes").innerHTML='<tr><td colspan="5">Источник статистики временно недоступен.</td></tr>';
    $("#heroGrid").innerHTML='<p class="muted">Не удалось загрузить реальные данные.</p>';
  }
}
function navigate(page){$$(".page").forEach(p=>p.classList.toggle("active",p.id===`page-${page}`));$$("[data-page]").forEach(b=>b.classList.toggle("active",b.dataset.page===page));const active=$(`[data-page="${page}"]`);$("#pageName").textContent=active?active.textContent.trim():page;window.scrollTo({top:0,behavior:"smooth"});if(page==="heroes")renderHeroes()}
$$("[data-page]").forEach(b=>b.addEventListener("click",()=>navigate(b.dataset.page)));
$$("[data-goto]").forEach(b=>b.addEventListener("click",()=>navigate(b.dataset.goto)));
function toggleLang(){lang=lang==="ru"?"en":"ru";localStorage.setItem("mv_lang",lang);applyLanguage();navigate("overview")}
$("#langSwitch").addEventListener("click",toggleLang);$("#settingsLang").addEventListener("click",toggleLang);
["heroSearch","heroRole","heroSort"].forEach(id=>$("#"+id).addEventListener(id==="heroSearch"?"input":"change",renderHeroes));
$("#rankFilter").addEventListener("change",()=>{selectedRank=$("#rankFilter").value; if(dataLoaded) applyRank(); });


applyLanguage();renderSignals("#radarPreview");renderItems();renderRadar();loadRealData();
try{const tg=window.Telegram?.WebApp;if(tg){tg.ready();tg.expand();if(tg.setHeaderColor)tg.setHeaderColor("#101113");if(tg.setBackgroundColor)tg.setBackgroundColor("#101113")}}catch(e){console.info("Telegram WebApp bridge unavailable",e)}
