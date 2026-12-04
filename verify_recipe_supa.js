// v5.42 修复验证补充：Supabase 公共配置双通道同步（mock supabase，页面加载后注入）
const puppeteer = require('C:/Users/XiaoKanG/.workbuddy/binaries/node/workspace/node_modules/puppeteer-core');
(async () => {
  const assert = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
  const browser = await puppeteer.launch({ headless: 'new', executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', args: ['--no-sandbox'] });
  const page = await browser.newPage();
  page.on('pageerror', e => console.log('[pageerror]', e.message));
  await page.goto('http://localhost:8090', { waitUntil: 'networkidle2' });
  // 页面加载完成后再注入：配置 + mock supabase（此时真实 supabase.min.js 已加载完毕，mock 覆盖不会被冲掉）
  await page.evaluate(function () {
    localStorage.clear();
    localStorage.setItem('asset_sync_config', JSON.stringify({ url: 'https://test.supabase.co', key: 'anon', syncKey: 'testk' }));
    window.__sbUpserts = [];
    const table = {
      upsert: function (payload) { window.__sbUpserts.push(payload); return Promise.resolve({ data: null, error: null }); },
      select: function () {
        return { eq: function () {
          return { single: function () {
            return Promise.resolve({ data: { sync_key: 'testk__recipe', updated_at: '2020-01-01T00:00:00Z', data: {
              ver: 1,
              categories: [{ id: 'c_rice', name: '下饭必做', emoji: '❤️' }, { id: 'c_sb', name: '云端新增分类', emoji: '🌟' }],
              dishes: [{ id: 'd_sb1', name: '云端菜', catId: 'c_rice', img: '', rating: 5, cost: '', steps: '', note: '', orderTimes: 3, createdAt: 1, updatedAt: 1 }]
            } }, error: null });
          } };
        } };
      }
    };
    window.supabase = { createClient: function () { return { from: function () { return table; } }; } };
  });
  // 进菜谱页签（首次 → initData → 拉取应用云端）
  await page.evaluate(function () { switchPage('recipe'); });
  await page.waitForSelector('#rcCatRail .rc-cat-item', { timeout: 8000 });
  await new Promise(r => setTimeout(r, 1500));
  const state = await page.evaluate(function () {
    const d = JSON.parse(localStorage.getItem('recipe_data_v1') || '{}');
    return {
      supaPullApplied: (d.categories || []).some(function (c) { return c.id === 'c_sb'; }),
      dishFromSb: (d.dishes || []).some(function (x) { return x.id === 'd_sb1'; })
    };
  });
  assert(state.supaPullApplied, 'Supabase 拉取：云端新增分类已应用');
  assert(state.dishFromSb, 'Supabase 拉取：云端菜品已应用');
  // 改动 → 3s 防抖后应上传 Supabase（公共配置派生行 key）+ 后端镜像
  await page.evaluate(function () {
    document.querySelector('.rc-add-btn').click();
    document.getElementById('rcDishName').value = '新增菜';
    Recipe.saveDish();
  });
  await new Promise(r => setTimeout(r, 4500));
  const state2 = await page.evaluate(function () {
    return {
      upserts: window.__sbUpserts.map(function (u) { return { key: u.sync_key, cats: (u.data.categories || []).length, hasNew: (u.data.dishes || []).some(function (x) { return x.name === '新增菜'; }), upd: !!u.updated_at }; })
    };
  });
  const up = state2.upserts[0];
  assert(!!up, '改动后 3s 防抖触发 Supabase 上传');
  assert(!!up && up.key === 'testk__recipe', '上传行 key = syncKey__recipe（公共配置派生）');
  assert(!!up && up.upd, 'upsert 带 updated_at 时间戳');
  assert(!!up && up.hasNew, '上传 payload 包含新增菜品');
  await browser.close();
})();
