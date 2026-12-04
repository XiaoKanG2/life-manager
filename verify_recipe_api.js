// 菜谱 API 单测：save → data → order（orderTimes 累加/合并）→ orders → 快照恢复
let pass = 0, fail = 0;
function chk(name, cond, extra) {
  if (cond) { pass++; console.log('PASS ' + name); }
  else { fail++; console.log('FAIL ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : '')); }
}

const BASE = 'http://127.0.0.1:8090';

async function main() {
  // 1. 初始为空
  let r = await (await fetch(BASE + '/api/recipe/data')).json();
  chk('data ok', r.ok === true);
  chk('初始 dishes 为空数组', Array.isArray(r.data.dishes) && r.data.dishes.length === 0);

  // 2. save：2 个分类 + 3 道菜（orderTimes 由前端传 5，服务端应保留更大值合并逻辑）
  const payload = {
    data: {
      ver: 1,
      categories: [
        { id: 'c_rice', name: '下饭必做', emoji: '❤️' },
        { id: 'c_party', name: '朋友聚餐', emoji: '🧡' }
      ],
      dishes: [
        { id: 'd_a', name: '爆炒花甲', catId: 'c_party', img: '', steps: '1. 吐沙\n2. 爆炒', rating: 5, cost: '52', note: '', orderTimes: 5, createdAt: 1, updatedAt: 1 },
        { id: 'd_b', name: '鱼香肉丝', catId: 'c_rice', img: '', steps: '腌制\n爆炒', rating: 4, cost: '', note: '少辣', orderTimes: 0, createdAt: 2, updatedAt: 2 },
        { id: 'd_c', name: '清蒸鲈鱼', catId: 'c_light_x', img: '', steps: '', rating: 4, cost: '40', note: '', orderTimes: 2, createdAt: 3, updatedAt: 3 }
      ]
    }
  };
  r = await (await fetch(BASE + '/api/recipe/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })).json();
  chk('save ok', r.ok === true && r.dishes === 3, r);

  // 3. data 读回
  r = await (await fetch(BASE + '/api/recipe/data')).json();
  chk('读回 3 道菜', r.data.dishes.length === 3);
  chk('orderTimes 保留前端值 5', r.data.dishes[0].orderTimes === 5 || r.data.dishes.find(d => d.id === 'd_a').orderTimes === 5);

  // 4. 访客点菜：d_a ×2 + d_b ×1 + 无效 id 被过滤
  r = await (await fetch(BASE + '/api/recipe/order', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '小明', items: [{ dishId: 'd_a', qty: 2 }, { dishId: 'd_b', qty: 1 }, { dishId: 'd_zzz', qty: 1 }], note: '明天中午' }) })).json();
  chk('order ok', r.ok === true, r);
  chk('order 返回 2 项（无效 id 过滤）', r.order.items.length === 2, r.order);
  chk('notified=false（mock 未配置推送）', r.notified === false, r);

  // 5. 点过次数已累加
  r = await (await fetch(BASE + '/api/recipe/data')).json();
  const da = r.data.dishes.find(d => d.id === 'd_a');
  const db = r.data.dishes.find(d => d.id === 'd_b');
  chk('d_a orderTimes 5→7', da.orderTimes === 7, da.orderTimes);
  chk('d_b orderTimes 0→1', db.orderTimes === 1, db.orderTimes);

  // 6. orders 记录
  r = await (await fetch(BASE + '/api/recipe/orders?limit=10')).json();
  chk('orders 有 1 条记录', r.orders.length === 1 && r.orders[0].name === '小明', r.orders);

  // 7. 再次 save（模拟 owner 改菜名）：服务端 orderTimes 不被前端旧值覆盖
  payload.data.dishes.find(d => d.id === 'd_a').name = '爆炒花蛤';
  payload.data.dishes.find(d => d.id === 'd_a').orderTimes = 5; // 前端旧值
  r = await (await fetch(BASE + '/api/recipe/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })).json();
  chk('save again ok', r.ok === true);
  r = await (await fetch(BASE + '/api/recipe/data')).json();
  const da2 = r.data.dishes.find(d => d.id === 'd_a');
  chk('save 后 orderTimes 合并保留 7（不被前端旧值 5 覆盖）', da2.orderTimes === 7, da2);
  chk('菜名已更新', da2.name === '爆炒花蛤', da2.name);

  // 8. 非法数据被拒
  r = await (await fetch(BASE + '/api/recipe/save', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ data: { categories: 'x' } }) })).json();
  chk('非法 save 返回 400', r.ok === false);
  r = await (await fetch(BASE + '/api/recipe/order', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: '', items: [] }) })).json();
  chk('缺 name 返回 400', r.ok === false);

  // 9. menu.html 可访问且不含敏感信息泄露
  const html = await (await fetch(BASE + '/menu.html')).text();
  chk('menu.html 200', html.indexOf('家庭小厨房') >= 0);
  const plans = await fetch(BASE + '/data/recipe.json');
  chk('data/recipe.json 不可直接下载（封堵生效）', plans.status === 404, plans.status);

  console.log('----');
  console.log('PASS ' + pass + ' / FAIL ' + fail);
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('TEST-ERROR', e); process.exit(1); });
