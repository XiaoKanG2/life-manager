// v5.42 验证：家庭菜谱页签 + menu.html 分享点菜全链路
// 覆盖：菜谱 tab 注册与切换 / 默认分类渲染 / 添加菜品（含图片跳过、评分、做法）/ 搜索 /
//       详情弹窗 / menu.html 加载菜品 / 加菜篮 / 提交点菜（真实 POST /api/recipe/order）/ 成功页 / 点过次数回显
let passCount = 0, failCount = 0;
function chk(name, cond, extra) {
  if (cond) { passCount++; console.log('PASS ' + name); }
  else { failCount++; console.log('FAIL ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : '')); }
}

(async function () {
  let puppeteer;
  try { puppeteer = require('C:/Users/XiaoKanG/.workbuddy/binaries/node/workspace/node_modules/puppeteer-core'); }
  catch (e) { console.log('puppeteer-core 不可用: ' + e.message); process.exit(1); }

  const browser = await puppeteer.launch({
    headless: 'new',
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 480, height: 900, hasTouch: true });
  const pageErrors = [];
  page.on('pageerror', function (e) { pageErrors.push(e.message); });

  // ========== Part 1：App 菜谱页签 ==========
  await page.evaluateOnNewDocument(function () {
    // 每次全新 localStorage，测首次使用初始化路径
    // supabase mock：避免资产/课表同步报错干扰（菜谱不依赖 supabase）
    window.supabase = { createClient: function () { return { from: function () { return {
      select: function () { return Promise.resolve({ data: [], error: null }); },
      upsert: function () { return Promise.resolve({ data: null, error: null }); },
      eq: function () { return Promise.resolve({ data: [], error: null }); }
    }; } }; } };
  });
  await page.goto('http://127.0.0.1:8090/', { waitUntil: 'networkidle2', timeout: 30000 });
  await new Promise(r => setTimeout(r, 800));

  // 1. 菜谱 tab 已注册
  const tabInfo = await page.evaluate(function () {
    const items = Array.from(document.querySelectorAll('#tabBar .tab-item')).map(t => ({ id: t.dataset.page, label: t.querySelector('.tab-label').textContent }));
    return { tabs: items, hasRecipe: items.some(t => t.id === 'recipe') };
  });
  chk('底部导航含「菜谱」tab', tabInfo.hasRecipe, tabInfo);

  // 2. 切到菜谱页 → 默认分类渲染
  await page.evaluate(function () { switchPage('recipe'); });
  await new Promise(r => setTimeout(r, 600));
  const catInfo = await page.evaluate(function () {
    const cats = Array.from(document.querySelectorAll('#rcCatRail .rc-cat-name')).map(e => e.textContent);
    const pageActive = document.getElementById('page-recipe').classList.contains('active');
    return { cats: cats, pageActive: pageActive, emptyText: (document.querySelector('#rcDishList .rc-empty') || {}).textContent || '' };
  });
  chk('page-recipe 已激活', catInfo.pageActive);
  chk('默认 8 个分类渲染', catInfo.cats.length >= 8 && catInfo.cats.indexOf('下饭必做') >= 0 && catInfo.cats.indexOf('奖励厨房') >= 0, catInfo.cats);
  chk('空态提示展示', catInfo.emptyText.indexOf('添加') >= 0, catInfo.emptyText);
  await page.screenshot({ path: 'verify_recipe_tab.png' });

  // 3. 打开添加弹窗 → 填写 → 保存
  await page.evaluate(function () { Recipe.openDishModal(); });
  await new Promise(r => setTimeout(r, 300));
  await page.evaluate(function () {
    document.getElementById('rcDishName').value = '爆炒花甲';
    document.getElementById('rcDishSteps').value = '1. 花甲吐沙洗净\n2. 蒜蓉豆豉爆香\n3. 大火爆炒两分钟';
    Recipe.setRating(5);
    document.getElementById('rcDishCost').value = '52';
  });
  const catSelOk = await page.evaluate(function () { return document.getElementById('rcDishCat').options.length > 0; });
  chk('分类下拉已填充', catSelOk);
  await page.evaluate(function () { Recipe.saveDish(); });
  await new Promise(r => setTimeout(r, 400));
  const afterAdd = await page.evaluate(function () {
    const cards = Array.from(document.querySelectorAll('#rcDishList .rc-dish-card'));
    const stars = (document.querySelector('#rcDishList .rc-dish-stars') || {}).textContent || '';
    return { count: cards.length, name: (document.querySelector('#rcDishList .rc-dish-name') || {}).textContent || '', stars: stars, local: JSON.parse(localStorage.getItem('recipe_data_v1')) };
  });
  chk('保存后菜品卡片出现', afterAdd.count === 1, afterAdd.count);
  chk('菜品名称正确', afterAdd.name === '爆炒花甲', afterAdd.name);
  chk('5 星渲染', afterAdd.stars.indexOf('★★★★★') >= 0, afterAdd.stars);
  chk('localStorage 持久化（含 orderTimes=0）', afterAdd.local.dishes.length === 1 && afterAdd.local.dishes[0].orderTimes === 0);
  await page.screenshot({ path: 'verify_recipe_dish.png' });

  // 4. 搜索
  await page.evaluate(function () { Recipe.onSearch('花甲'); });
  await new Promise(r => setTimeout(r, 200));
  const searchHit = await page.evaluate(function () { return document.querySelectorAll('#rcDishList .rc-dish-card').length; });
  chk('搜索「花甲」命中 1 条', searchHit === 1, searchHit);
  await page.evaluate(function () { Recipe.onSearch('不存在菜'); });
  await new Promise(r => setTimeout(r, 200));
  const searchMiss = await page.evaluate(function () { return (document.querySelector('#rcDishList .rc-empty') || {}).textContent || ''; });
  chk('搜索无结果空态', searchMiss.indexOf('没有找到') >= 0, searchMiss);
  await page.evaluate(function () { Recipe.onSearch(''); });

  // 5. 分类切换（选「朋友聚餐」→ 空态；再切回全部）
  await page.evaluate(function () {
    const target = Array.from(document.querySelectorAll('#rcCatRail .rc-cat-item')).find(x => x.querySelector('.rc-cat-name').textContent === '朋友聚餐');
    target.click();
  });
  await new Promise(r => setTimeout(r, 200));
  const partyEmpty = await page.evaluate(function () { return document.querySelectorAll('#rcDishList .rc-dish-card').length; });
  chk('切到「朋友聚餐」为空（菜品在未分类）', partyEmpty === 0, partyEmpty);
  await page.evaluate(function () { Recipe.pickCat('all'); });

  // 6. 详情弹窗：做法展示（取第一张卡片的菜品）
  await page.evaluate(function () {
    var local = JSON.parse(localStorage.getItem('recipe_data_v1'));
    var card = document.querySelector('#rcDishList .rc-dish-card');
    // 卡片按 updatedAt 倒序，本地刚加的菜应排第一；直接用本地第一条 id 开详情
    Recipe.openDetail(local.dishes[0].id);
  });
  await new Promise(r => setTimeout(r, 300));
  const detailOk = await page.evaluate(function () {
    return {
      active: document.getElementById('recipeDetailModal').classList.contains('active'),
      title: document.getElementById('rcDetailTitle').textContent,
      steps: document.querySelectorAll('#rcDetailBody .rc-step-item').length,
      tags: document.querySelectorAll('#rcDetailBody .rc-detail-tag').length
    };
  });
  chk('详情弹窗打开且标题正确', detailOk.active && detailOk.title === '爆炒花甲', detailOk);
  chk('做法 3 步展示', detailOk.steps === 3, detailOk.steps);
  await page.screenshot({ path: 'verify_recipe_detail.png' });
  await page.evaluate(function () { Recipe.closeDetail(); });

  // 7. 同步徽标（8090 为同源 server → 数据应自动上传）
  await new Promise(r => setTimeout(r, 3500)); // 等 3s 防抖上传
  const badge = await page.evaluate(function () {
    return { text: document.getElementById('rcSyncBadge').textContent, cls: document.getElementById('rcSyncBadge').className };
  });
  chk('3s 防抖后同步徽标=已同步', badge.text === '已同步', badge);

  // ========== Part 2：menu.html 分享点菜 ==========
  const menuPage = await browser.newPage();
  await menuPage.setViewport({ width: 480, height: 900, hasTouch: true });
  menuPage.on('pageerror', function (e) { pageErrors.push('MENU:' + e.message); });
  await menuPage.goto('http://127.0.0.1:8090/menu.html', { waitUntil: 'networkidle2', timeout: 30000 });
  await new Promise(r => setTimeout(r, 800));

  const menuLoad = await menuPage.evaluate(function () {
    return {
      cats: Array.from(document.querySelectorAll('#rail .cat-name')).map(e => e.textContent),
      dishes: Array.from(document.querySelectorAll('#list .name')).map(e => e.textContent),
      orderTimes: (document.querySelector('#list .meta') || {}).textContent || ''
    };
  });
  chk('menu.html 分类加载', menuLoad.cats.length >= 8, menuLoad.cats);
  chk('menu.html 菜品显示（云端数据）', menuLoad.dishes.indexOf('爆炒花甲') >= 0, menuLoad.dishes);
  chk('点过次数 0 次展示', menuLoad.orderTimes.indexOf('0 次') >= 0, menuLoad.orderTimes);
  await menuPage.screenshot({ path: 'verify_menu_page.png' });

  // 8. 加菜篮 → 提交点菜
  await menuPage.evaluate(function () {
    document.getElementById('whoInput') && addToCart(JSON.parse(localStorage.getItem('recipe_data_v1') || 'null') ? null : null);
  }).catch(function () {});
  // 直接通过页面内数据点 + 按钮
  await menuPage.evaluate(function () {
    var btn = document.querySelector('#list .plus');
    btn.click(); // 第一次加
  });
  await new Promise(r => setTimeout(r, 200));
  const cartState = await menuPage.evaluate(function () {
    return {
      badge: document.getElementById('cartBadge').textContent,
      btnText: document.getElementById('submitBtn').textContent,
      enabled: !document.getElementById('submitBtn').disabled
    };
  });
  chk('加菜篮后角标=1', cartState.badge === '1', cartState);
  chk('下单按钮激活', cartState.enabled, cartState);

  await menuPage.evaluate(function () { openCart(); });
  await new Promise(r => setTimeout(r, 300));
  await menuPage.evaluate(function () {
    document.getElementById('whoInput').value = '小美';
    document.getElementById('noteInput').value = '明天中午想吃，少辣';
  });
  await menuPage.screenshot({ path: 'verify_menu_cart.png' });
  await menuPage.evaluate(function () { submitOrder(); });
  await new Promise(r => setTimeout(r, 1500));
  const doneState = await menuPage.evaluate(function () {
    return {
      doneActive: document.getElementById('doneMask').classList.contains('active'),
      title: document.getElementById('doneTitle').textContent,
      sub: document.getElementById('doneSub').textContent
    };
  });
  chk('点菜成功页展示', doneState.doneActive && doneState.title.indexOf('小美') >= 0, doneState);
  await menuPage.screenshot({ path: 'verify_menu_done.png' });

  // 9. 回到 App：点过次数应更新（重新拉取）
  await page.evaluate(function () { Recipe.cloudPull(); });
  await new Promise(r => setTimeout(r, 1200));
  const orderTimesNow = await page.evaluate(function () {
    return { meta: (document.querySelector('#rcDishList .rc-dish-meta') || {}).textContent || '', cartBadgeShow: document.getElementById('cartBadge') ? true : false };
  });
  chk('App 内点过次数更新为 1', orderTimesNow.meta.indexOf('1 次') >= 0, orderTimesNow.meta);

  // 10. 页面无 JS 错误
  chk('无 PAGE-ERROR', pageErrors.length === 0, pageErrors);

  await browser.close();
  console.log('----');
  console.log('PASS ' + passCount + ' / FAIL ' + failCount);
  process.exit(failCount ? 1 : 0);
})().catch(e => { console.error('TEST-ERROR', e); process.exit(1); });
