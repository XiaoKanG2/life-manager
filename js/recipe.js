/* ==========================================================
   家庭菜谱 · 核心逻辑（v5.42 新增）
   - 分类目录 + 菜品 CRUD（localStorage 持久化）
   - 菜品：名称/分类/图片（压缩 dataURL）/评分/成本/做法/备注
   - 云端同步：同源后端 server.js 为权威源
     · 改动 3s 防抖全量上传 POST /api/recipe/save
     · 进入页签/切回前台自动拉取 GET /api/recipe/data（30s 节流）
   - 访客点菜统计：服务端累加 orderTicks，拉取时带回展示
   - 邀请朋友点菜：复制 /menu.html 分享链接，提交后微信通知
   ========================================================== */
'use strict';

(function () {

// ==================== 常量与状态 ====================

const RECIPE_KEY = 'recipe_data_v1';
const RECIPE_PULL_THROTTLE = 30000;   // 自动拉取节流
const RECIPE_PUSH_DEBOUNCE = 3000;    // 改动上传防抖

// 内置默认分类（参考家庭小厨房样式，首次使用自动初始化）
const RECIPE_DEF_CATS = [
  { id: 'c_rice',      name: '下饭必做', emoji: '❤️' },
  { id: 'c_party',     name: '朋友聚餐', emoji: '🧡' },
  { id: 'c_light',     name: '清淡营养', emoji: '💙' },
  { id: 'c_soup',      name: '汤羹炖煮', emoji: '💛' },
  { id: 'c_solo',      name: '一人食坊', emoji: '💚' },
  { id: 'c_breakfast', name: '早餐简餐', emoji: '💜' },
  { id: 'c_noodle',    name: '面食主食', emoji: '🍜' },
  { id: 'c_reward',    name: '奖励厨房', emoji: '🎁' }
];

// 图标兼容性迁移：🩵/🩷 为 Unicode 15，部分设备（旧 iOS/安卓）不显示 → 按内置 id 修正
const RC_EMOJI_MIGRATE = { c_noodle: '🍜', c_reward: '🎁' };

let recipeData = null;        // { ver, categories, dishes }
let rcCurrentCat = 'all';     // 当前选中分类
let rcSearchKw = '';          // 搜索关键词
let rcEditDishId = null;      // 正在编辑的菜品 id（null = 新增）
let rcDetailDishId = null;    // 详情弹窗当前菜品
let rcEditImg = '';           // 编辑中的图片 dataURL
let rcEditRating = 0;         // 编辑中的评分
let rcLastPullAt = 0;         // 上次自动拉取时刻
let rcPushTimer = null;       // 上传防抖 timer
let rcLastPushAt = 0;         // 上次成功上传时刻（防拉取回灌覆盖刚推的数据）
let rcDirty = false;          // 本地有未上传改动
let rcApplyingCloud = false;  // 正在应用云端数据（抑制上传钩子）
let rcFreshInit = false;      // 首次初始化未确认云端：拉取确认云端为空后才上传，防止覆盖他机数据
let rcLastSbPushAt = 0;       // 上次 Supabase 成功上传时刻（Supabase 拉取回显守卫）
let rcOrdersCache = [];       // 最近点菜记录缓存（弹窗展示用）

// ==================== 存取 ====================

function loadLocal() {
  try {
    const d = JSON.parse(localStorage.getItem(RECIPE_KEY));
    if (d && Array.isArray(d.categories) && Array.isArray(d.dishes)) return d;
  } catch (e) {}
  return null;
}

function saveLocal() {
  localStorage.setItem(RECIPE_KEY, JSON.stringify(recipeData));
}

function initData() {
  recipeData = { ver: 1, categories: RECIPE_DEF_CATS.map(c => ({ id: c.id, name: c.name, emoji: c.emoji })), dishes: [] };
  saveLocal();
  rcFreshInit = true; // 首次使用：不立即上传，等首次拉取确认云端为空后再上传，防止覆盖他机已有数据
}

function uid(prefix) {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}

function esc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

function apiBase() {
  try { return location.origin && location.origin.indexOf('http') === 0 ? location.origin : null; } catch (e) { return null; }
}

// ==================== 云端同步 ====================
// 双通道：
//   · Supabase（公共配置，行 key = syncKey__recipe）—— owner 设备间跨手机同步菜品本体
//   · 同源后端 /api/recipe/* —— menu.html 分享页镜像 + 点菜统计/点菜记录权威源
// 未配置公共 Supabase 时自动退化为纯后端同步（本地调试场景）。

// Supabase 公共配置就绪（沿用资产/生日的云端同步配置，无需单独填写）
function rcSupaReady() {
  return typeof window.sbGetClient === 'function'
    && typeof window.getSyncConfig === 'function'
    && !!window.getSyncConfig().syncKey
    && !!window.sbGetClient();
}

function rcSupaRowKey() {
  return window.getSyncConfig().syncKey + '__recipe';
}

// 全量上传（3s 防抖入口 rcQueuePush）
function rcQueuePush() {
  if (rcApplyingCloud) return;
  rcDirty = true;
  saveLocal();
  if (rcPushTimer) clearTimeout(rcPushTimer);
  rcPushTimer = setTimeout(function () { rcPushTimer = null; rcPushNow(); }, RECIPE_PUSH_DEBOUNCE);
}

async function rcPushNow() {
  if (!recipeData) return;
  let serverOk = false;
  // ① 后端镜像（menu.html 点菜数据源）
  const base = apiBase();
  if (base) {
    try {
      const res = await fetch(base + '/api/recipe/save', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ data: recipeData })
      });
      const r = await res.json().catch(function () { return null; });
      if (r && r.ok) {
        serverOk = true;
        rcLastPushAt = r.updatedAt || Date.now(); // 记录服务端权威时刻（拉取守卫用）
        console.log('[菜谱同步] 已上传后端镜像（' + (r.dishes || 0) + ' 道菜）');
      } else {
        console.warn('[菜谱同步] 后端上传失败：' + (r && r.error || res.status));
      }
    } catch (e) { console.warn('[菜谱同步] 后端上传异常：' + e.message); }
  }
  // ② Supabase 公共配置跨设备同步
  let supaOk = false;
  if (rcSupaReady()) {
    try {
      const iso = new Date().toISOString();
      const { error } = await window.sbGetClient().from('sync_data').upsert({
        sync_key: rcSupaRowKey(),
        data: { ver: 1, categories: recipeData.categories, dishes: recipeData.dishes },
        updated_at: iso
      }, { onConflict: 'sync_key' });
      if (error) throw error;
      supaOk = true;
      rcLastSbPushAt = Date.parse(iso) || Date.now();
      console.log('[菜谱同步] 已上传 Supabase（' + rcSupaRowKey() + '）');
    } catch (e) { console.warn('[菜谱同步] Supabase 上传失败：' + (e.message || e.code)); }
  }
  if (serverOk || supaOk) {
    rcSetBadge('synced');
    rcDirty = false;
  } else {
    rcSetBadge('error');
  }
}

// 拉取云端权威数据（进入页签 / 切回前台触发，30s 节流）
async function rcPullNow(silent) {
  const base = apiBase();
  if (!base) return;
  try {
    const res = await fetch(base + '/api/recipe/data', { cache: 'no-store' });
    const r = await res.json().catch(function () { return null; });
    if (!r || !r.ok || !r.data) {
      // 后端不可用：Supabase 本体同步不依赖后端，仍走 Supa 分支（含点亮徽标）
      if (rcSupaReady()) await applySupaPull(silent);
      return;
    }
    if (Array.isArray(r.orders)) rcOrdersCache = r.orders;
    // 本地有未上传改动 → 暂不应用（防回灌）；等推送完成后下次拉取再比对
    if (rcDirty) return;
    const cloud = r.data;
    if (!Array.isArray(cloud.categories) || !Array.isArray(cloud.dishes)) return;

    if (rcSupaReady()) {
      // Supabase 已配置：菜品本体走 Supabase；后端仅回填点菜统计与点菜记录
      applyServerOrderTimes(cloud.dishes);
      applySupaPull(silent);
    } else {
      // 未配置 Supabase：退化为纯后端同步（整包应用）
      if (r.updatedAt && r.updatedAt <= rcLastPushAt) { rcFreshInit = false; rcSetBadge('synced'); return; }
      // 云端完全为空（从未上传过）→ 上传本地默认分类建立云端
      if (!cloud.categories.length && !cloud.dishes.length) {
        rcFreshInit = false;
        rcQueuePush();
        return;
      }
      rcFreshInit = false;      const same = JSON.stringify(cloud) === JSON.stringify(recipeData);
      if (same) { rcSetBadge('synced'); return; }
      rcApplyingCloud = true;
      try {
        recipeData = { ver: 1, categories: cloud.categories, dishes: cloud.dishes };
        saveLocal();
      } finally { rcApplyingCloud = false; }
      rcSetBadge('synced');
      renderAll();
      if (!silent) showToast('菜谱已从云端更新 ✅');
    }
  } catch (e) {
    rcSetBadge('error');
    if (!silent) showToast('菜谱云端拉取失败：' + e.message, 'error');
  }
}

// 后端点菜统计回填：服务端为准（只更新 orderTimes，不动菜品本体）
function applyServerOrderTimes(serverDishes) {
  if (!Array.isArray(serverDishes)) return;
  const byId = {};
  serverDishes.forEach(d => { if (d && d.id) byId[d.id] = Number(d.orderTimes) || 0; });
  let changed = false;
  (recipeData.dishes || []).forEach(d => {
    if (byId[d.id] != null && byId[d.id] !== (Number(d.orderTimes) || 0)) {
      d.orderTimes = byId[d.id];
      changed = true;
    }
  });
  if (changed) { saveLocal(); renderAll(); }
}

// Supabase 菜品本体拉取（回显守卫：updated_at ≤ 本机上次推送 → 跳过）
async function applySupaPull(silent) {
  try {
    const client = window.sbGetClient();
    const { data, error } = await client.from('sync_data').select('data, updated_at').eq('sync_key', rcSupaRowKey()).single();
    if (error && error.code !== 'PGRST116') throw error;
    if (!data || !data.data || !Array.isArray(data.data.categories) || !Array.isArray(data.data.dishes)) {
      // 云端无行/数据无效：行不存在时上传不可能覆盖任何数据 → 上传本地数据建立云端
      rcFreshInit = false;
      rcQueuePush();
      return;
    }
    const upd = Date.parse(data.updated_at || '') || 0;
    if (rcDirty) return;
    if (upd && upd <= rcLastSbPushAt) { rcSetBadge('synced'); return; } // 云端不比本机新 → 已同步
    // 云端完全为空（从未上传过）→ 上传本地默认分类建立云端
    if (!data.data.categories.length && !data.data.dishes.length) {
      rcFreshInit = false;
      rcQueuePush();
      return;
    }
    rcFreshInit = false;
    const cloudData = { ver: 1, categories: data.data.categories, dishes: data.data.dishes };
    const same = JSON.stringify(cloudData) === JSON.stringify(recipeData);
    if (same) { rcSetBadge('synced'); return; } // 两边一致也要点亮「已同步」
    rcApplyingCloud = true;
    try {
      recipeData = cloudData;
      saveLocal();
    } finally { rcApplyingCloud = false; }
    rcSetBadge('synced');
    renderAll();
    if (!silent) showToast('菜谱已从云端更新 ✅');
  } catch (e) {
    console.warn('[菜谱同步] Supabase 拉取失败：' + (e.message || e.code));
  }
}

function rcAutoPull() {
  const now = Date.now();
  if (now - rcLastPullAt < RECIPE_PULL_THROTTLE) return;
  rcLastPullAt = now;
  rcPullNow(true);
}

function rcSetBadge(state) {
  const el = document.getElementById('rcSyncBadge');
  if (!el) return;
  if (state === 'synced') { el.textContent = '已同步'; el.className = 'rc-sync-badge ok'; }
  else if (state === 'error') { el.textContent = '同步失败'; el.className = 'rc-sync-badge err'; }
  else { el.textContent = '…'; el.className = 'rc-sync-badge'; }
}

// ==================== 分类 ====================

function catById(id) {
  return (recipeData.categories || []).find(c => c.id === id) || null;
}

function dishesOfCat(catId) {
  return (recipeData.dishes || []).filter(d => catId === 'all' ? true : (catId === '_none' ? !catById(d.catId) : d.catId === catId));
}

// ==================== 渲染 ====================

function starStr(n) {
  const full = Math.max(0, Math.min(5, Math.round(Number(n) || 0)));
  return '★'.repeat(full) + '☆'.repeat(5 - full);
}

function renderCats() {
  const rail = document.getElementById('rcCatRail');
  if (!rail) return;
  const noneCount = (recipeData.dishes || []).filter(d => !catById(d.catId)).length;
  let html = '<div class="rc-cat-item ' + (rcCurrentCat === 'all' ? 'active' : '') + '" onclick="Recipe.pickCat(\'all\')"><span class="rc-cat-emoji">🍽️</span><span class="rc-cat-name">全部</span></div>';
  (recipeData.categories || []).forEach(c => {
    const n = dishesOfCat(c.id).length;
    html += '<div class="rc-cat-item ' + (rcCurrentCat === c.id ? 'active' : '') + '" onclick="Recipe.pickCat(\'' + c.id + '\')"><span class="rc-cat-emoji">' + esc(c.emoji || '😋') + '</span><span class="rc-cat-name">' + esc(c.name) + '</span>' + (n ? '<span class="rc-cat-count">' + n + '</span>' : '') + '</div>';
  });
  if (noneCount) {
    html += '<div class="rc-cat-item ' + (rcCurrentCat === '_none' ? 'active' : '') + '" onclick="Recipe.pickCat(\'_none\')"><span class="rc-cat-emoji">❓</span><span class="rc-cat-name">未分类</span><span class="rc-cat-count">' + noneCount + '</span></div>';
  }
  rail.innerHTML = html;
}

function dishCard(d) {
  const img = d.img
    ? '<img class="rc-dish-img" src="' + d.img + '" alt="" loading="lazy">'
    : '<div class="rc-dish-img rc-dish-img-empty">🍽️</div>';
  const cost = d.cost ? '<span class="rc-dish-cost">🌾 ' + esc(d.cost) + '</span>' : '';
  return '<div class="rc-dish-card" onclick="Recipe.openDetail(\'' + d.id + '\')">' +
    img +
    '<div class="rc-dish-info">' +
      '<div class="rc-dish-name">' + esc(d.name) + '</div>' +
      '<div class="rc-dish-stars">' + starStr(d.rating) + '</div>' +
      '<div class="rc-dish-meta">点过 ' + (Number(d.orderTimes) || 0) + ' 次</div>' +
      (cost ? '<div class="rc-dish-costrow">' + cost + '</div>' : '') +
    '</div>' +
    '</div>';
}

function renderDishes() {
  const list = document.getElementById('rcDishList');
  if (!list) return;
  let dishes = dishesOfCat(rcCurrentCat);
  if (rcSearchKw) {
    const kw = rcSearchKw.toLowerCase();
    dishes = dishes.filter(d => (d.name || '').toLowerCase().indexOf(kw) >= 0 || (d.note || '').toLowerCase().indexOf(kw) >= 0 || (d.steps || '').toLowerCase().indexOf(kw) >= 0);
  }
  dishes.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  if (!dishes.length) {
    list.innerHTML = '<div class="rc-empty">' + (rcSearchKw ? '🔍 没有找到「' + esc(rcSearchKw) + '」相关菜谱' : '🍳 还没有菜谱，点击右上角「＋ 添加」记录第一道拿手菜吧') + '</div>';
    return;
  }
  list.innerHTML = dishes.map(dishCard).join('');
}

function renderAll() {
  renderCats();
  renderDishes();
}

// ==================== 页签生命周期 ====================

function onEnter() {
  if (!recipeData) {
    recipeData = loadLocal() || null;
    if (!recipeData) initData();
  }
  migrateCatEmoji();
  renderAll();
  rcSetBadge('');
  rcAutoPull();
  // 兜底：首次初始化若拉取失败（离线/网络异常），5s 后仍上传本地默认数据
  setTimeout(function () {
    if (rcFreshInit) { rcFreshInit = false; rcQueuePush(); }
  }, 5000);
}

// 图标迁移：修正旧数据里不显示的 Unicode 15 emoji（🩵/🩷）
function migrateCatEmoji() {
  let changed = false;
  (recipeData.categories || []).forEach(c => {
    if (RC_EMOJI_MIGRATE[c.id] && c.emoji !== RC_EMOJI_MIGRATE[c.id]) {
      c.emoji = RC_EMOJI_MIGRATE[c.id];
      changed = true;
    }
  });
  if (changed) { saveLocal(); rcQueuePush(); }
}

// ==================== 搜索 / 分类选择 ====================

function onSearch(v) {
  rcSearchKw = (v || '').trim();
  renderDishes();
}

function pickCat(id) {
  rcCurrentCat = id;
  renderCats();
  renderDishes();
}

// ==================== 菜品编辑 ====================

function fillCatSelect(selectedId) {
  const sel = document.getElementById('rcDishCat');
  if (!sel) return;
  let html = (recipeData.categories || []).map(c => '<option value="' + c.id + '"' + (c.id === selectedId ? ' selected' : '') + '>' + esc(c.emoji || '') + ' ' + esc(c.name) + '</option>').join('');
  if (!html) html = '<option value="">（先去「管理」添加分类）</option>';
  sel.innerHTML = html;
}

function renderStarPick() {
  const box = document.getElementById('rcStarPick');
  if (!box) return;
  let html = '';
  for (let i = 1; i <= 5; i++) {
    html += '<span class="rc-star-it ' + (i <= rcEditRating ? 'on' : '') + '" onclick="Recipe.setRating(' + i + ')">★</span>';
  }
  html += '<span class="rc-star-clear" onclick="Recipe.setRating(0)">清除</span>';
  box.innerHTML = html;
}

function setRating(n) {
  rcEditRating = n;
  renderStarPick();
}

function openDishModal(dishId) {
  rcEditDishId = dishId || null;
  const d = dishId ? (recipeData.dishes || []).find(x => x.id === dishId) : null;
  document.getElementById('rcDishModalTitle').textContent = d ? '编辑菜谱' : '添加菜谱';
  document.getElementById('rcDishName').value = d ? d.name : '';
  fillCatSelect(d ? d.catId : (rcCurrentCat !== 'all' && rcCurrentCat !== '_none' ? rcCurrentCat : (recipeData.categories[0] || {}).id));
  rcEditImg = d ? (d.img || '') : '';
  rcEditRating = d ? (Number(d.rating) || 0) : 0;
  document.getElementById('rcDishCost').value = d ? (d.cost || '') : '';
  document.getElementById('rcDishSteps').value = d ? (d.steps || '') : '';
  document.getElementById('rcDishNote').value = d ? (d.note || '') : '';
  renderImgPreview();
  renderStarPick();
  document.getElementById('rcDelRow').style.display = d ? '' : 'none';
  document.getElementById('recipeDishModal').classList.add('active');
}

function closeDishModal() {
  document.getElementById('recipeDishModal').classList.remove('active');
  rcEditDishId = null;
}

function renderImgPreview() {
  const img = document.getElementById('rcImgPreview');
  const empty = document.getElementById('rcImgEmpty');
  const clear = document.getElementById('rcImgClear');
  if (rcEditImg) {
    img.src = rcEditImg;
    img.style.display = '';
    empty.style.display = 'none';
    clear.style.display = '';
  } else {
    img.style.display = 'none';
    empty.style.display = '';
    clear.style.display = 'none';
  }
}

function pickImage() {
  document.getElementById('rcImgFile').click();
}

// 图片压缩：最长边 ≤ 640px，JPEG 质量 0.75（超 800KB 降级重压）
function onImageFile(input) {
  const file = input.files && input.files[0];
  input.value = '';
  if (!file) return;
  const reader = new FileReader();
  reader.onload = function () {
    const image = new Image();
    image.onload = function () {
      let max = 640, q = 0.75;
      const compress = function () {
        const scale = Math.min(1, max / Math.max(image.width, image.height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(image.width * scale);
        canvas.height = Math.round(image.height * scale);
        canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
        const data = canvas.toDataURL('image/jpeg', q);
        if (data.length > 800 * 1024 && max > 400) { max = 400; q = 0.6; compress(); return; }
        rcEditImg = data;
        renderImgPreview();
      };
      compress();
    };
    image.src = reader.result;
  };
  reader.readAsDataURL(file);
}

function clearImage() {
  rcEditImg = '';
  renderImgPreview();
}

function saveDish() {
  const name = document.getElementById('rcDishName').value.trim();
  if (!name) { showToast('请填写菜名'); return; }
  const catId = document.getElementById('rcDishCat').value || '';
  const cost = document.getElementById('rcDishCost').value.trim();
  const steps = document.getElementById('rcDishSteps').value.trim();
  const note = document.getElementById('rcDishNote').value.trim();
  const now = Date.now();
  if (rcEditDishId) {
    const d = (recipeData.dishes || []).find(x => x.id === rcEditDishId);
    if (d) {
      d.name = name; d.catId = catId; d.img = rcEditImg; d.rating = rcEditRating;
      d.cost = cost; d.steps = steps; d.note = note; d.updatedAt = now;
    }
  } else {
    recipeData.dishes.push({
      id: uid('d'), name: name, catId: catId, img: rcEditImg, rating: rcEditRating,
      cost: cost, steps: steps, note: note, orderTimes: 0, createdAt: now, updatedAt: now
    });
  }
  closeDishModal();
  renderAll();
  rcQueuePush();
  showToast('已保存 🍳');
}

function deleteDish() {
  if (!rcEditDishId) return;
  const d = (recipeData.dishes || []).find(x => x.id === rcEditDishId);
  if (!d) return;
  window.showConfirmModal('删除菜谱', '确定删除「' + d.name + '」吗？该操作不可恢复。').then(function (ok) {
    if (!ok) return;
    recipeData.dishes = recipeData.dishes.filter(x => x.id !== rcEditDishId);
    closeDishModal();
    closeDetail();
    renderAll();
    rcQueuePush();
    showToast('已删除');
  });
}

// ==================== 菜品详情 ====================

function openDetail(dishId) {
  const d = (recipeData.dishes || []).find(x => x.id === dishId);
  if (!d) return;
  rcDetailDishId = dishId;
  document.getElementById('rcDetailTitle').textContent = d.name;
  const cat = catById(d.catId);
  const imgHtml = d.img ? '<img class="rc-detail-img" src="' + d.img + '" alt="">' : '<div class="rc-detail-img rc-detail-img-empty">🍽️</div>';
  const steps = (d.steps || '').split('\n').filter(s => s.trim()).map(s => '<div class="rc-step-item">' + esc(s) + '</div>').join('');
  document.getElementById('rcDetailBody').innerHTML =
    imgHtml +
    '<div class="rc-detail-stars">' + starStr(d.rating) + '</div>' +
    '<div class="rc-detail-meta">' +
      (cat ? '<span class="rc-detail-tag">' + esc(cat.emoji || '') + ' ' + esc(cat.name) + '</span>' : '') +
      '<span class="rc-detail-tag">点过 ' + (Number(d.orderTimes) || 0) + ' 次</span>' +
      (d.cost ? '<span class="rc-detail-tag">🌾 ' + esc(d.cost) + ' 元</span>' : '') +
    '</div>' +
    (d.steps ? '<div class="rc-detail-sec">👨‍🍳 做法</div><div class="rc-steps">' + steps + '</div>' : '<div class="rc-detail-empty">还没有记录做法，点「编辑」补充吧</div>') +
    (d.note ? '<div class="rc-detail-sec">📝 备注</div><div class="rc-detail-note">' + esc(d.note) + '</div>' : '');
  document.getElementById('recipeDetailModal').classList.add('active');
}

function closeDetail() {
  document.getElementById('recipeDetailModal').classList.remove('active');
  rcDetailDishId = null;
}

function editFromDetail() {
  const id = rcDetailDishId;
  closeDetail();
  if (id) openDishModal(id);
}

// ==================== 分类管理 ====================

function renderCatList() {
  const box = document.getElementById('rcCatList');
  if (!box) return;
  box.innerHTML = (recipeData.categories || []).map(c => {
    const n = dishesOfCat(c.id).length;
    return '<div class="rc-cat-row">' +
      '<span class="rc-cat-row-emoji">' + esc(c.emoji || '😋') + '</span>' +
      '<input type="text" class="note-input rc-cat-row-name" value="' + esc(c.name) + '" onchange="Recipe.renameCat(\'' + c.id + '\', this.value)">' +
      '<span class="rc-cat-row-del" onclick="Recipe.deleteCat(\'' + c.id + '\')">🗑️</span>' +
      (n ? '<span class="rc-cat-row-count">' + n + ' 道菜</span>' : '<span class="rc-cat-row-count">空</span>') +
      '</div>';
  }).join('') || '<div class="rc-empty">还没有分类</div>';
}

function openCatModal() {
  renderCatList();
  document.getElementById('recipeCatModal').classList.add('active');
}

function closeCatModal() {
  document.getElementById('recipeCatModal').classList.remove('active');
}

function addCat() {
  const emoji = document.getElementById('rcNewCatEmoji').value.trim() || '😋';
  const name = document.getElementById('rcNewCatName').value.trim();
  if (!name) { showToast('请填写分类名称'); return; }
  if ((recipeData.categories || []).some(c => c.name === name)) { showToast('已有同名分类'); return; }
  recipeData.categories.push({ id: uid('c'), name: name, emoji: emoji });
  document.getElementById('rcNewCatEmoji').value = '';
  document.getElementById('rcNewCatName').value = '';
  renderCatList();
  renderAll();
  rcQueuePush();
}

function renameCat(id, name) {
  const c = catById(id);
  name = (name || '').trim();
  if (!c || !name || c.name === name) return;
  c.name = name.slice(0, 12);
  renderAll();
  renderCatList();
  rcQueuePush();
}

function deleteCat(id) {
  const c = catById(id);
  if (!c) return;
  const n = dishesOfCat(id).length;
  window.showConfirmModal('删除分类', '确定删除分类「' + c.name + '」吗？' + (n ? '其中 ' + n + ' 道菜会变为「未分类」。' : '')).then(function (ok) {
    if (!ok) return;
    recipeData.categories = recipeData.categories.filter(x => x.id !== id);
    if (rcCurrentCat === id) rcCurrentCat = 'all';
    renderCatList();
    renderAll();
    rcQueuePush();
  });
}

// ==================== 邀请点菜 ====================

function menuUrl() {
  try { return location.origin + '/menu.html'; } catch (e) { return ''; }
}

function shareMenu() {
  const url = menuUrl();
  if (!url || url.indexOf('http') !== 0) { showToast('请在部署后的线上环境使用分享功能'); return; }
  const done = function () { showToast('点菜链接已复制，发给朋友吧 🔗'); };
  const fail = function () {
    // clipboard API 不可用（如 iOS PWA）→ 选中提示手动复制
    showToast('复制失败，请手动复制：' + url, 'error', 6000);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(done).catch(fail);
  } else {
    try {
      const ta = document.createElement('textarea');
      ta.value = url;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      done();
    } catch (e) { fail(); }
  }
}

// ==================== 点菜记录 ====================

function fmtOrderTime(ts) {
  try {
    return new Date(ts).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch (e) { return ''; }
}

function renderOrders() {
  const box = document.getElementById('rcOrdersList');
  if (!box) return;
  if (!rcOrdersCache.length) {
    box.innerHTML = '<div class="rc-empty">📭 还没有人点菜<br><span style="font-size:12px;opacity:.6">朋友通过「邀请点菜」链接下单后会出现在这里</span></div>';
    return;
  }
  box.innerHTML = rcOrdersCache.map(o => {
    const items = (o.items || []).map(it => esc(it.dishName) + (it.qty > 1 ? ' ×' + it.qty : '')).join('、');
    return '<div class="rc-order-row">' +
      '<div class="rc-order-main">' +
        '<div class="rc-order-head"><span class="rc-order-name">🙋 ' + esc(o.name) + '</span><span class="rc-order-time">' + fmtOrderTime(o.ts) + '</span></div>' +
        '<div class="rc-order-items">' + items + '</div>' +
        (o.note ? '<div class="rc-order-note">💬 ' + esc(o.note) + '</div>' : '') +
      '</div>' +
      '<span class="rc-order-del" onclick="Recipe.deleteOrder(\'' + esc(o.id) + '\')">🗑️</span>' +
    '</div>';
  }).join('');
}

function openOrdersModal() {
  renderOrders();
  document.getElementById('recipeOrdersModal').classList.add('active');
  refreshOrders();
}

function closeOrdersModal() {
  document.getElementById('recipeOrdersModal').classList.remove('active');
}

async function refreshOrders() {
  const base = apiBase();
  if (!base) return;
  try {
    const res = await fetch(base + '/api/recipe/orders?limit=50', { cache: 'no-store' });
    const r = await res.json().catch(function () { return null; });
    if (r && r.ok && Array.isArray(r.orders)) {
      rcOrdersCache = r.orders;
      renderOrders();
    }
  } catch (e) {}
}

function deleteOrder(id) {
  const o = rcOrdersCache.find(x => x && x.id === id);
  if (!o) return;
  window.showConfirmModal('删除点菜记录', '确定删除「' + o.name + '」的点菜记录吗？').then(function (ok) {
    if (!ok) return;
    const base = apiBase();
    if (!base) return;
    fetch(base + '/api/recipe/order/delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: id })
    }).then(function (res) { return res.json(); }).then(function (r) {
      if (r && r.ok) {
        rcOrdersCache = Array.isArray(r.orders) ? r.orders : rcOrdersCache.filter(x => x.id !== id);
        renderOrders();
        showToast('记录已删除');
      } else {
        showToast(r && r.error || '删除失败', 'error');
      }
    }).catch(function (e) { showToast('删除失败：' + e.message, 'error'); });
  });
}

// ==================== 导出 ====================

window.Recipe = {
  onEnter: onEnter,
  render: renderAll,
  onSearch: onSearch,
  pickCat: pickCat,
  openDishModal: openDishModal,
  closeDishModal: closeDishModal,
  pickImage: pickImage,
  onImageFile: onImageFile,
  clearImage: clearImage,
  setRating: setRating,
  saveDish: saveDish,
  deleteDish: deleteDish,
  openDetail: openDetail,
  closeDetail: closeDetail,
  editFromDetail: editFromDetail,
  openCatModal: openCatModal,
  closeCatModal: closeCatModal,
  addCat: addCat,
  renameCat: renameCat,
  deleteCat: deleteCat,
  shareMenu: shareMenu,
  openOrdersModal: openOrdersModal,
  closeOrdersModal: closeOrdersModal,
  refreshOrders: refreshOrders,
  deleteOrder: deleteOrder,
  cloudPull: function () { return rcPullNow(false); }
};

})();
