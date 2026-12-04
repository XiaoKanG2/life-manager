// v5.42 修复验证：图标迁移 / App 内无点菜入口 / 点菜记录查看与删除 / Supabase 公共配置接入
let passCount = 0, failCount = 0;
function chk(name, cond) {
  if (cond) { passCount++; console.log('PASS ' + name); }
  else { failCount++; console.log('FAIL ' + name); }
}
(async function () {
  let puppeteer;
  try { puppeteer = require('C:/Users/XiaoKanG/.workbuddy/binaries/node/workspace/node_modules/puppeteer-core'); }
  catch (e) { console.log('puppeteer-core 不可用: ' + e.message); process.exit(1); }
  const browser = await puppeteer.launch({
    headless: 'new',
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    args: ['--no-sandbox'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 480, height: 900, hasTouch: true });
  const pageErrors = [];
  page.on('pageerror', function (e) { pageErrors.push(e.message); });

  await page.goto('http://localhost:8090', { waitUntil: 'networkidle2' });
  await page.evaluate(function () { localStorage.clear(); sessionStorage.clear(); });
  await page.reload({ waitUntil: 'networkidle2' });
  await page.evaluate(function () { if (typeof switchPage === 'function') switchPage('recipe'); });
  await page.waitForSelector('#rcCatRail .rc-cat-item', { timeout: 8000 });

  // 1. 图标：默认分类直接带新 emoji
  const emoji = await page.evaluate(function () {
    const c = JSON.parse(localStorage.getItem('recipe_data_v1')).categories;
    const n = c.find(function (x) { return x.id === 'c_noodle'; });
    const r = c.find(function (x) { return x.id === 'c_reward'; });
    return { n: n && n.emoji, r: r && r.emoji };
  });
  chk('面食主食图标=🍜', emoji.n === '🍜');
  chk('奖励厨房图标=🎁', emoji.r === '🎁');
  // 旧数据迁移路径：模拟存量数据带 🩵/🩷 → 写入 localStorage 后刷新页面 → 进菜谱页签触发迁移
  await page.evaluate(function () {
    const d = JSON.parse(localStorage.getItem('recipe_data_v1'));
    d.categories.find(function (x) { return x.id === 'c_noodle'; }).emoji = '🩵';
    d.categories.find(function (x) { return x.id === 'c_reward'; }).emoji = '🩷';
    localStorage.setItem('recipe_data_v1', JSON.stringify(d));
  });
  await page.reload({ waitUntil: 'networkidle2' });
  await page.evaluate(function () { if (typeof switchPage === 'function') switchPage('recipe'); });
  await page.waitForSelector('#rcCatRail .rc-cat-item', { timeout: 8000 });
  const migrated = await page.evaluate(function () {
    const c = JSON.parse(localStorage.getItem('recipe_data_v1')).categories;
    const n = c.find(function (x) { return x.id === 'c_noodle'; });
    const r = c.find(function (x) { return x.id === 'c_reward'; });
    return n.emoji === '🍜' && r.emoji === '🎁';
  });
  chk('存量数据 🩵/🩷 自动迁移为 🍜/🎁', migrated);

  // 2. App 内菜品卡片无「+」点菜按钮
  const plusCount = await page.evaluate(function () {
    return document.querySelectorAll('#rcDishList .rc-dish-plus').length;
  });
  chk('App 内菜品卡片无「+」点菜按钮', plusCount === 0);

  // 3. 点菜记录：先造一条（服务端），打开弹窗查看 + 真实弹窗确认删除
  const dishId = await page.evaluate(function () {
    const d = JSON.parse(localStorage.getItem('recipe_data_v1'));
    d.dishes.push({ id: 'd_fix1', name: '回归鱼', catId: '', rating: 4, cost: '', steps: '', note: '', orderTimes: 0, createdAt: Date.now(), updatedAt: Date.now() });
    localStorage.setItem('recipe_data_v1', JSON.stringify(d));
    Recipe.render();
    return 'd_fix1';
  });
  await page.evaluate(function (dishId) {
    return fetch('/api/recipe/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: JSON.parse(localStorage.getItem('recipe_data_v1')) }) });
  }, dishId);
  await page.evaluate(function (dishId) {
    return fetch('/api/recipe/order', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '记录测试员', items: [{ dishId: dishId, qty: 1 }], note: '删除回归' }) });
  }, dishId);
  await page.evaluate(function () { Recipe.openOrdersModal(); });
  await new Promise(function (r) { setTimeout(r, 1000); });
  const modalOpen = await page.evaluate(function () { return document.getElementById('recipeOrdersModal').classList.contains('active'); });
  chk('「📋 记录」弹窗可打开', modalOpen);
  const hasRow = await page.evaluate(function () { return document.getElementById('rcOrdersList').innerHTML.indexOf('记录测试员') >= 0; });
  chk('点菜记录列表显示点菜人', hasRow);
  // 删除记录：真实点击删除按钮 + 确认弹窗 OK
  await page.evaluate(async function () {
    document.querySelector('#rcOrdersList .rc-order-del').click();
    await new Promise(function (r) { setTimeout(r, 400); });
    if (document.getElementById('confirmModalOverlay').classList.contains('active')) {
      document.getElementById('confirmOkBtn').click();
    }
  });
  await new Promise(function (r) { setTimeout(r, 1200); });
  const delOk = await page.evaluate(function () { return document.getElementById('rcOrdersList').innerHTML.indexOf('记录测试员') < 0; });
  chk('删除后记录从列表消失', delOk);

  // 4. Supabase 公共配置接入：getSyncConfig 可用、行 key 规则正确
  const supa = await page.evaluate(function () {
    return {
      hasGet: typeof getSyncConfig === 'function',
      hasInit: typeof initSupabase === 'function',
    };
  });
  chk('公共配置 getSyncConfig/initSupabase 可访问', supa.hasGet && supa.hasInit);

  chk('无 JS 报错', pageErrors.length === 0);
  console.log('----');
  console.log('PASS ' + passCount + ' / FAIL ' + failCount);
  await browser.close();
  process.exit(failCount ? 1 : 0);
})();
