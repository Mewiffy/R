// standalone-synthesis.js — 改版專屬系統（原創模組）
// 鐵匠忽克連新增分頁：精煉（新規則）／升星／洗鍊／裝備大熔爐／卡片合成
// 寵物親密度階級滑桿注入角色面板寵物詳情。
//
// 規則（2026-12-14 定案）：
// - 精煉與升星：無上限、完全免費、全裝備可升；第 n 級成功率 100%×0.99^(n-1)，
//   失敗掉一級（0 級不掉）；每級數值 ×1.05 複利（倍率在 main 的 ed() 統一計算）。
// - 洗鍊：不限品質（有詞綴即可）、免費、選一條詞綴重抽保證不同。
// - 大熔爐：消耗同名裝備（不限 Tier/品質，優先消耗最低 Tier、最低品質；
//   排除裝備中、safe 保護、起始/節慶裝備；材料鑲卡退回收藏、寶石退回 stash.jewels）
//   → 該 itemId 全域等級 +1。2026-12-14 重平衡：效果線性 +10%/級（倍率 1+0.1×等級），
//   下一級需求 ⌈3×1.1^目前等級⌉ 件，不封頂。
// - 卡片合成：消耗同卡庫存（未鑲嵌）→ 全域等級 +1，效果與需求同大熔爐，免費。
// 全域等級存 stash.gearFusion / stash.cardFusion / stash.fusionStats，
// 並同步到 globalThis.__roFusion 供 main 的倍率錨點同步讀取。

const fusionMult = (level) => 1 + 0.1 * level;
const fusionCost = (level) => Math.ceil(3 * Math.pow(1.1, level));
// 以 have 件材料、目前等級 level，最多可升幾級、共消耗多少
function fusionPlan(have, level) {
  let times = 0, spent = 0;
  while (spent + fusionCost(level + times) <= have) { spent += fusionCost(level + times); times++; }
  return { times, spent };
}
const LEVEL_MULT = 1.05;
const successRate = (targetLevel) => Math.pow(0.99, Math.max(0, targetLevel - 1)); // 0..1
const fmtMult = (m) => "×" + (m >= 100 ? m.toFixed(0) : m >= 10 ? m.toFixed(1) : m.toFixed(2));
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

let A = null; // adapter
let currentCharacterId = null;

function syncGlobal(stash) {
  globalThis.__roFusion = {
    gear: stash?.gearFusion ?? {},
    card: stash?.cardFusion ?? {},
  };
}

function readStash() {
  const stash = A.getStash();
  stash.gearFusion ??= {};
  stash.cardFusion ??= {};
  stash.fusionStats ??= { gear: 0, card: 0 };
  return stash;
}
function writeStash(stash) {
  syncGlobal(stash);
  A.saveStash(stash);
}

const gearLevel = (stash, itemId) => stash.gearFusion[itemId] ?? 0;
const cardLevel = (stash, cardId) => stash.cardFusion[cardId] ?? 0;

// ---------- 材料選擇 ----------
function equippedUidSet() {
  try { const m = A.equippedUids(); return m instanceof Map ? new Set(m.keys()) : new Set(m ?? []); } catch { return new Set(); }
}
function isFurnaceMaterial(item, equipped) {
  const def = A.gearDefinitions[item.itemId];
  if (!def || def.starter || def.season) return false;
  if (item.safe || item.owner) return false;
  if (equipped.has(item.uid)) return false;
  return true;
}
// 依 itemId 分組可熔材料，組內依 Tier、品質、精煉、星級由低到高（優先消耗最差的）
function furnaceGroups(stash) {
  const equipped = equippedUidSet();
  const groups = new Map();
  for (const item of stash.inventory) {
    if (!isFurnaceMaterial(item, equipped)) continue;
    if (!groups.has(item.itemId)) groups.set(item.itemId, []);
    groups.get(item.itemId).push(item);
  }
  for (const list of groups.values()) {
    list.sort((x, y) =>
      (A.itemTier(x) - A.itemTier(y)) ||
      ((x.quality ?? 0) - (y.quality ?? 0)) ||
      ((x.refine ?? 0) - (y.refine ?? 0)) ||
      ((x.star ?? 0) - (y.star ?? 0)));
  }
  return groups;
}

// 熔掉 list 前 count 件，鑲卡與寶石退回
function consumeGear(stash, list, count) {
  const victims = list.slice(0, count);
  const uids = new Set(victims.map((v) => v.uid));
  for (const v of victims) {
    for (const c of v.cards ?? []) if (c) stash.cards[c] = (stash.cards[c] ?? 0) + 1;
    for (const j of v.jewels ?? []) {
      if (!j) continue;
      stash.jewels ??= {};
      stash.jewels[j] = (stash.jewels[j] ?? 0) + 1;
    }
  }
  // 原地移除，保持 character.inventory 參照有效
  for (let i = stash.inventory.length - 1; i >= 0; i--) {
    if (uids.has(stash.inventory[i].uid)) stash.inventory.splice(i, 1);
  }
  return victims.length;
}

function fuseGear(itemId, times) {
  const stash = readStash();
  const list = furnaceGroups(stash).get(itemId) ?? [];
  const level = gearLevel(stash, itemId);
  const plan = fusionPlan(list.length, level);
  const n = Math.min(times, plan.times);
  if (n <= 0) return 0;
  let spent = 0;
  for (let i = 0; i < n; i++) spent += fusionCost(level + i);
  consumeGear(stash, list, spent);
  stash.gearFusion[itemId] = level + n;
  stash.fusionStats.gear += spent;
  writeStash(stash);
  return n;
}

function fuseCard(cardId, times) {
  const stash = readStash();
  const have = stash.cards[cardId] ?? 0;
  const level = cardLevel(stash, cardId);
  const plan = fusionPlan(have, level);
  const n = Math.min(times, plan.times);
  if (n <= 0) return 0;
  let spent = 0;
  for (let i = 0; i < n; i++) spent += fusionCost(level + i);
  stash.cards[cardId] = have - spent;
  if (stash.cards[cardId] <= 0) delete stash.cards[cardId];
  stash.cardFusion[cardId] = level + n;
  stash.fusionStats.card += spent;
  writeStash(stash);
  return n;
}

// ---------- 升星 / 精煉 / 洗鍊 ----------
function upgrade(item, field) {
  const cur = item[field] ?? 0;
  const ok = Math.random() < successRate(cur + 1);
  item[field] = ok ? cur + 1 : Math.max(0, cur - 1);
  return { ok, level: item[field] };
}

function rerollAffix(item, index, job) {
  const old = item.affixes?.[index];
  if (!old) return null;
  for (let tries = 0; tries < 200; tries++) {
    const rolled = A.rollAffixes(item.quality ?? 0, A.itemTier(item), item.itemId, job);
    const cand = rolled?.[index];
    if (!cand) continue;
    const same = old.skill || cand.skill
      ? old.skill === cand.skill && old.value === cand.value
      : old.stat === cand.stat;
    if (!same) {
      item.affixes[index] = cand;
      return cand;
    }
  }
  return null;
}

// ---------- UI ----------
const CSS = `
#syn-tabs{display:flex;gap:6px;padding:8px 12px 0;flex-wrap:wrap}
#syn-tabs .tab-btn{cursor:pointer}
#syn-panel{padding:10px 12px;overflow:auto;max-height:62vh}
#syn-panel .syn-tools{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:8px}
#syn-panel .syn-tools input[type=search]{flex:1;min-width:120px;padding:6px 8px;border-radius:6px;border:1px solid #555;background:rgba(0,0,0,.35);color:inherit}
#syn-panel .syn-row{display:flex;gap:10px;align-items:center;padding:6px 8px;border:1px solid rgba(255,255,255,.12);border-radius:8px;margin-bottom:6px}
#syn-panel .syn-row img{width:36px;height:36px;image-rendering:pixelated}
#syn-panel .syn-info{flex:1;min-width:0}
#syn-panel .syn-info small{display:block;opacity:.75}
#syn-panel .syn-btns{display:flex;gap:6px}
#syn-panel .syn-msg{min-height:1.4em;margin:6px 0;font-weight:600}
#syn-panel .syn-affix{display:flex;gap:8px;align-items:center;padding:4px 0}
#syn-panel .syn-head{font-weight:700;margin:4px 0 8px}
.pet-rank-slider{display:flex;gap:8px;align-items:center;margin:6px 0}
.pet-rank-slider input[type=range]{flex:1}
`;

function injectCss() {
  if (document.getElementById("syn-css")) return;
  const style = document.createElement("style");
  style.id = "syn-css";
  style.textContent = CSS;
  document.head.appendChild(style);
}

const TABS = [
  ["refine", "精煉"],
  ["star", "升星"],
  ["reroll", "洗鍊"],
  ["furnace", "大熔爐"],
  ["card", "卡片合成"],
];
let activeTab = "refine";
let selectedUid = null;
let onlyEnough = true;
let searchText = "";
let message = "";

function character() {
  return currentCharacterId ? A.getCharacter(currentCharacterId) : null;
}
function qualityName(q) {
  return A.qualityNames[q]?.name ?? "";
}
function gearRow(item, extra = "") {
  const ch = character();
  const gs = ch ? A.gearScore(item, ch.job) : 0;
  return `<div class="syn-row" data-uid="${esc(item.uid)}">
    <img src="${esc(A.itemIcon(item.itemId))}" alt="">
    <div class="syn-info"><b>${esc(A.gearName(item))}${item.star ? ` ★${item.star}` : ""}</b>
    <small>${esc(qualityName(item.quality ?? 0))} · Tier ${A.itemTier(item)} · GS ${gs}${extra}</small></div>
  </div>`;
}

function renderPanel(panel) {
  const stash = readStash();
  syncGlobal(stash);
  const ch = character();
  let html = `<div class="syn-msg">${esc(message)}</div>`;

  if (activeTab === "refine" || activeTab === "star" || activeTab === "reroll") {
    const field = activeTab === "star" ? "star" : "refine";
    const items = [...stash.inventory].sort((x, y) =>
      (ch ? Number(A.isEquipped(ch, y.uid)) - Number(A.isEquipped(ch, x.uid)) : 0) ||
      (ch ? A.gearScore(y, ch.job) - A.gearScore(x, ch.job) : 0));
    const sel = items.find((i) => i.uid === selectedUid) ?? items[0];
    if (sel) selectedUid = sel.uid;
    html += `<div class="syn-tools"><input type="search" id="syn-search" placeholder="搜尋裝備" value="${esc(searchText)}"></div>`;
    if (sel) {
      const cur = sel[field] ?? 0;
      const base = A.baseStats(sel);
      html += `<div class="syn-head">${esc(A.gearName(sel))}${sel.star ? ` ★${sel.star}` : ""}</div>
        <div>ATK ${base.atk} · MATK ${base.matk} · DEF ${base.def}</div>
        <div>${A.bonusLines(A.itemBonuses(sel)).map(esc).join("<br>")}</div>`;
      if (activeTab === "reroll") {
        const affixes = sel.affixes ?? [];
        html += affixes.length
          ? affixes.map((af, i) => `<div class="syn-affix"><span style="flex:1">${esc(A.affixText(af) ?? af.stat ?? af.skill ?? "")}</span><button class="ro-btn small" data-reroll="${i}">洗鍊（免費）</button></div>`).join("")
          : `<div>這件裝備沒有詞綴。</div>`;
      } else {
        const rate = (successRate(cur + 1) * 100).toFixed(cur + 1 > 60 ? 2 : 1);
        html += `<div style="margin:8px 0">目前 ${activeTab === "star" ? "★" : "+"}${cur}（倍率 ${fmtMult(Math.pow(LEVEL_MULT, cur))}）
          → ${activeTab === "star" ? "★" : "+"}${cur + 1}（${fmtMult(Math.pow(LEVEL_MULT, cur + 1))}），成功率 ${rate}%，失敗掉一級，免費</div>
          <button class="ro-btn primary" id="syn-upgrade">${activeTab === "star" ? "升星" : "精煉"}</button>`;
      }
    }
    const q = searchText.trim().toLowerCase();
    const shown = items.filter((i) => !q || A.gearName(i).toLowerCase().includes(q)).slice(0, 200);
    html += `<div style="margin-top:10px">${shown.map((i) => gearRow(i)).join("")}</div>`;
  }

  if (activeTab === "furnace") {
    const groups = furnaceGroups(stash);
    const q = searchText.trim().toLowerCase();
    let rows = [...groups.entries()].map(([itemId, list]) => ({ itemId, list, level: gearLevel(stash, itemId) }));
    rows.sort((x, y) => y.list.length - x.list.length);
    if (onlyEnough) rows = rows.filter((r) => r.list.length >= fusionCost(r.level));
    if (q) rows = rows.filter((r) => A.itemName(r.itemId).toLowerCase().includes(q));
    html += `<div class="syn-head">裝備大熔爐 — 累計熔化 ${stash.fusionStats.gear} 件</div>
      <div class="syn-tools"><input type="search" id="syn-search" placeholder="搜尋裝備" value="${esc(searchText)}">
      <label><input type="checkbox" id="syn-only" ${onlyEnough ? "checked" : ""}> 只顯示數量夠的</label></div>`;
    html += rows.slice(0, 200).map((r) => {
      const def = A.gearDefinitions[r.itemId];
      const times = fusionPlan(r.list.length, r.level).times;
      return `<div class="syn-row"><img src="${esc(A.itemIcon(r.itemId))}" alt="">
        <div class="syn-info"><b>${esc(A.itemName(r.itemId))}${r.level ? ` +${r.level}` : ""}</b>
        <small>可熔 ${r.list.length} 件 · 下一級需 ${fusionCost(r.level)} 件 · ${esc(def?.slot ?? "")} · 效果 ${fmtMult(fusionMult(r.level))} → ${fmtMult(fusionMult(r.level + 1))}</small></div>
        <div class="syn-btns"><button class="ro-btn small" data-fuse-gear="${r.itemId}" ${times ? "" : "disabled"}>熔煉 1 次</button>
        <button class="ro-btn small" data-fuse-gear-all="${r.itemId}" ${times ? "" : "disabled"}>全部（${times} 次）</button></div></div>`;
    }).join("") || `<div>沒有可熔的裝備。</div>`;
  }

  if (activeTab === "card") {
    const q = searchText.trim().toLowerCase();
    let rows = Object.entries(stash.cards)
      .filter(([id, n]) => n > 0 && A.cardDefinitions[id])
      .map(([id, n]) => ({ id: Number(id), n, level: cardLevel(stash, id) }));
    rows.sort((x, y) => y.n - x.n);
    if (onlyEnough) rows = rows.filter((r) => r.n >= fusionCost(r.level));
    if (q) rows = rows.filter((r) => A.cardName(r.id).toLowerCase().includes(q));
    html += `<div class="syn-head">卡片合成 — 累計合成 ${stash.fusionStats.card} 張</div>
      <div class="syn-tools"><input type="search" id="syn-search" placeholder="搜尋卡片" value="${esc(searchText)}">
      <label><input type="checkbox" id="syn-only" ${onlyEnough ? "checked" : ""}> 只顯示張數夠的</label></div>`;
    html += rows.slice(0, 200).map((r) => {
      const def = A.cardDefinitions[r.id];
      const times = fusionPlan(r.n, r.level).times;
      const lines = A.bonusLines(def.bonuses ?? []);
      return `<div class="syn-row"><img src="${esc(A.cardIcon())}" alt="">
        <div class="syn-info"><b>${esc(A.cardName(r.id))}${r.level ? ` +${r.level}` : ""}</b>
        <small>庫存 ${r.n} 張 · 下一級需 ${fusionCost(r.level)} 張 · 效果 ${fmtMult(fusionMult(r.level))} → ${fmtMult(fusionMult(r.level + 1))}${lines.length ? " · " + esc(lines.join("、")) : ""}</small></div>
        <div class="syn-btns"><button class="ro-btn small" data-fuse-card="${r.id}" ${times ? "" : "disabled"}>合成 1 張</button>
        <button class="ro-btn small" data-fuse-card-all="${r.id}" ${times ? "" : "disabled"}>全部（${times} 次）</button></div></div>`;
    }).join("") || `<div>沒有可合成的卡片。</div>`;
  }

  panel.innerHTML = html;
  bindPanel(panel);
}

function refresh(panel) {
  renderPanel(panel);
  A.onChanged?.();
}

function bindPanel(panel) {
  const search = panel.querySelector("#syn-search");
  search?.addEventListener("input", () => {
    searchText = search.value;
    const pos = search.selectionStart;
    renderPanel(panel);
    const again = panel.querySelector("#syn-search");
    again?.focus();
    again?.setSelectionRange(pos, pos);
  });
  panel.querySelector("#syn-only")?.addEventListener("change", (e) => {
    onlyEnough = e.target.checked;
    renderPanel(panel);
  });
  panel.querySelectorAll("[data-uid]").forEach((el) => {
    el.addEventListener("click", () => { selectedUid = el.dataset.uid; message = ""; renderPanel(panel); });
  });
  panel.querySelector("#syn-upgrade")?.addEventListener("click", () => {
    const stash = readStash();
    const item = stash.inventory.find((i) => i.uid === selectedUid);
    if (!item) return;
    const field = activeTab === "star" ? "star" : "refine";
    const { ok, level } = upgrade(item, field);
    writeStash(stash);
    message = ok ? `成功！${A.gearName(item)}${field === "star" ? ` ★${level}` : ""}` : `失敗，掉到 ${field === "star" ? "★" : "+"}${level}`;
    refresh(panel);
  });
  panel.querySelectorAll("[data-reroll]").forEach((el) => {
    el.addEventListener("click", () => {
      const stash = readStash();
      const item = stash.inventory.find((i) => i.uid === selectedUid);
      if (!item) return;
      const cand = rerollAffix(item, Number(el.dataset.reroll), character()?.job);
      if (cand) writeStash(stash);
      message = cand ? "洗鍊完成" : "洗鍊失敗（詞綴池無其他選項）";
      refresh(panel);
    });
  });
  const fuse = (attr, all, fn, label) => {
    panel.querySelectorAll(`[${attr}]`).forEach((el) => {
      el.addEventListener("click", () => {
        const id = Number(el.getAttribute(attr));
        const n = fn(id, all ? Number.MAX_SAFE_INTEGER : 1);
        message = n ? `${label}完成，等級 +${n}` : "材料不足";
        refresh(panel);
      });
    });
  };
  fuse("data-fuse-gear", false, fuseGear, "熔煉");
  fuse("data-fuse-gear-all", true, fuseGear, "熔煉");
  fuse("data-fuse-card", false, fuseCard, "合成");
  fuse("data-fuse-card-all", true, fuseCard, "合成");
}

function mountSmith() {
  const smith = document.getElementById("smith");
  if (!smith || smith.classList.contains("hidden")) return;
  const win = smith.querySelector(".smith-window");
  if (!win) return;
  let tabs = win.querySelector("#syn-tabs");
  let panel = win.querySelector("#syn-panel");
  if (!tabs) {
    tabs = document.createElement("div");
    tabs.id = "syn-tabs";
    tabs.innerHTML = TABS.map(([id, label]) =>
      `<button class="tab-btn${id === activeTab ? " active" : ""}" data-syn-tab="${id}">${label}</button>`).join("");
    const body = win.querySelector(".smith-body");
    win.insertBefore(tabs, body);
    panel = document.createElement("div");
    panel.id = "syn-panel";
    win.insertBefore(panel, body.nextSibling);
    tabs.querySelectorAll("[data-syn-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        activeTab = btn.dataset.synTab;
        message = "";
        tabs.querySelectorAll("[data-syn-tab]").forEach((b) => b.classList.toggle("active", b === btn));
        applyTabVisibility(win);
        renderPanel(panel);
      });
    });
  }
  applyTabVisibility(win);
  renderPanel(panel);
}

function applyTabVisibility(win) {
  // 五個分頁全部由本模組渲染（精煉改用新規則），原精煉 UI 隱藏
  const body = win.querySelector(".smith-body");
  const go = document.getElementById("smith-go");
  if (body) body.style.display = "none";
  if (go) go.style.display = "none";
  const panel = win.querySelector("#syn-panel");
  if (panel) panel.style.display = "";
}

// ---------- 寵物階級滑桿 ----------
function mountPetSlider() {
  const detail = document.getElementById("cp-pet-detail");
  if (!detail || detail.querySelector(".pet-rank-slider")) return;
  const useBtn = detail.querySelector("[data-pet-use]");
  const petId = useBtn?.dataset.petUse ?? detail.querySelector("[data-pet]")?.dataset.pet;
  if (!petId) return;
  const pets = A.readPets();
  const pet = pets.pets[petId];
  if (!pet) return;
  const rank = Math.floor((pet.intimacy ?? 0) / 1000);
  if (rank <= 0) return;
  const applied = Math.min(rank, pet.appliedRank ?? rank);
  const wrap = document.createElement("div");
  wrap.className = "pet-rank-slider";
  wrap.innerHTML = `<span>強度階級</span>
    <input type="range" min="0" max="${rank}" step="1" value="${applied}">
    <b>★${applied}（${fmtMult(Math.pow(2, applied))}）</b>`;
  detail.appendChild(wrap);
  const input = wrap.querySelector("input");
  const label = wrap.querySelector("b");
  input.addEventListener("input", () => {
    const v = Number(input.value);
    label.textContent = `★${v}（${fmtMult(Math.pow(2, v))}）`;
    const fresh = A.readPets();
    if (fresh.pets[petId]) {
      fresh.pets[petId].appliedRank = v;
      A.writePets(fresh);
    }
    A.onChanged?.();
  });
}

export function installSynthesis(adapter) {
  A = adapter;
  injectCss();
  try { syncGlobal(readStash()); } catch { /* stash 尚未就緒時忽略，開啟鐵匠時再同步 */ }
  const smith = document.getElementById("smith");
  if (smith) {
    new MutationObserver(() => mountSmith()).observe(smith, { attributes: true, attributeFilter: ["class"] });
  }
  const petDetail = document.getElementById("cp-pet-detail");
  if (petDetail) {
    new MutationObserver(() => mountPetSlider()).observe(petDetail, { childList: true, subtree: true });
  }
}

export function setSynthesisCharacter(characterId) {
  currentCharacterId = characterId;
}
