'use strict';
/* Согласие на облако, экспорт и удаление данных (GDPR), глоссарий F13/B4.  Запуск: node tests/privacy.js */
const { chromium } = require('playwright');
const path = require('path');
const URL = 'file://' + path.resolve(__dirname, '..', 'index.html');
let fails = 0; const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) { fails++; process.exitCode = 1; } };
const U = (p, f, a) => p.evaluate(f, a);
const MOCK = `window.firebase=(function(){let cb=null,user=window.__preuser?{uid:'u1',email:'t@example.com',async delete(){await window.__dbDel('users/u1');user=null;cb&&cb(null)}}:null;const auth={async getRedirectResult(){return{user:null}},onAuthStateChanged(f){cb=f;setTimeout(()=>f(user),0)},async signInWithPopup(){user={uid:'u1',email:'t@example.com',async delete(){await window.__dbDel('users/u1');user=null;cb&&cb(null)}};cb&&cb(user)},async signOut(){user=null;cb&&cb(null)}};
const fs={collection(c){return{doc(id){const p=c+'/'+id;return{async get(){if(window.__denyUsers&&p.startsWith('users/')){const e=new Error('denied');e.code='permission-denied';throw e}const d=await window.__dbGet(p);return{exists:!!d,data:()=>d}},async set(v){await window.__dbSet(p,JSON.parse(JSON.stringify(v)))},async delete(){if(window.__failDel&&await window.__failDel())throw new Error('offline');await window.__dbDel(p)}}}}}};
const f={initializeApp(){},auth:()=>auth,firestore:()=>fs};f.auth.GoogleAuthProvider=function(){};f.firestore.FieldValue={serverTimestamp:()=>'TS'};return f})();`;

(async () => {
  const b = await chromium.launch(), store = new Map(); let fbReq = 0, failDel = false;
  const ctx = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'ru-RU', acceptDownloads: true });
  const p = await ctx.newPage(); p.errs = []; p.on('pageerror', e => p.errs.push(e.message));
  await p.addInitScript(() => { try { Object.defineProperty(navigator, 'canShare', { value: undefined }); } catch (e) {} });
  await p.exposeFunction('__dbGet', k => store.get(k) || null); await p.exposeFunction('__dbSet', (k, v) => { store.set(k, v); }); await p.exposeFunction('__dbDel', k => { store.delete(k); }); await p.exposeFunction('__failDel', () => failDel);
  await p.route('**/firebasejs/**', r => { fbReq++; r.fulfill({ contentType: 'application/javascript', body: r.request().url().includes('app-compat') ? MOCK : '/* */' }); });
  await p.goto(URL);

  /* 1. баннер и запрет внешних запросов до согласия */
  ok(await U(p, () => !!document.querySelector('#cb') && /без рекламы/.test(document.querySelector('#cb').innerText)), 'первый запуск: баннер о приватности');
  await p.tap('[data-a=obage][data-n="7"]'); await p.fill('#nm', 'Маша'); await p.tap('[data-a=obstart]');
  ok(await U(p, () => !!document.querySelector('#cb')), 'баннер остаётся, пока его не закрыли');
  await p.tap('#cb [data-a=privacy]'); ok(await U(p, () => document.querySelectorAll('.pv').length === 7 && !document.querySelector('#cb')), 'политика: 7 разделов, баннер на этом экране скрыт');
  await p.tap('[data-a=privback]'); await p.tap('#cb [data-a=cbok]'); ok(await U(p, () => !document.querySelector('#cb')), '«Понятно» закрывает баннер');
  await p.reload(); await p.waitForTimeout(200); ok(await U(p, () => !document.querySelector('#cb')), 'после перезапуска баннер не возвращается');
  await p.evaluate(() => { window.__umniki.A.profile(); }); await p.waitForTimeout(300);
  ok(fbReq === 0 && await U(p, () => !window.firebase), 'без согласия SDK Google не загружается (ни на онбординге, ни в профиле)');

  /* 2. согласие при входе */
  await U(p, () => { const u = window.__umniki; u.unlockParent(); u.setR('parent'); u.render(); });
  await p.tap('[data-a=login]'); ok(await U(p, () => /Включить облако/.test(document.querySelector('#modal').innerText)), 'вход через Google: сначала вопрос о согласии');
  await p.tap('[data-mi="1"]'); await p.waitForTimeout(200); ok(fbReq === 0 && await U(p, () => !window.__umniki.FAM().consent.cloud), '«Не сейчас»: ничего не загружено, согласия нет');
  await p.tap('[data-a=login]'); await p.tap('[data-mi="0"]'); await p.waitForTimeout(700);
  ok(await U(p, () => /Всё готово/.test(document.querySelector('#modal').innerText)), 'после согласия SDK загружается и просит нажать «Войти через Google» (вход только по нажатию, иначе браузер блокирует окно)');
  await p.tap('[data-mi="0"]'); await p.waitForTimeout(1000);
  const doc = store.get('users/u1');
  ok(fbReq > 0 && doc && doc.fam && doc.fam.kids.length === 1 && !('consent' in doc.fam), 'после согласия вход работает; в облако уходят только данные семьи, без записи о согласии');
  ok(await U(p, () => /^\d{4}-\d\d-\d\d/.test(window.__umniki.FAM().consent.cloud)), 'дата согласия сохранена');

  /* 3. экспорт */
  await U(p, () => { const u = window.__umniki; u.unlockParent(); u.setR('parent'); u.render(); });
  const [dl] = await Promise.all([p.waitForEvent('download'), p.tap('[data-a=exportdata]')]);
  const fp = await dl.path(), data = JSON.parse(require('fs').readFileSync(fp, 'utf8'));
  ok(/^umniki-data-\d{4}-\d\d-\d\d\.json$/.test(dl.suggestedFilename()), 'файл экспорта: ' + dl.suggestedFilename());
  ok(data.app === 'umniki' && data.children.length === 1 && data.children[0].name === 'Маша' && data.children[0].age === 7 && data.consent.cloud && !JSON.stringify(data).includes('"salt"') && !('pin' in data.family) && typeof data.family.parentPinSet === 'boolean', 'экспорт: дети, возраст, согласие; хэш PIN не выгружается');

  /* 4. отзыв согласия: данные из облака удалены, локальные остались */
  failDel = true; await p.tap('[data-a=withdraw]'); await p.tap('[data-mi="1"]'); await p.waitForTimeout(500);
  ok(store.has('users/u1') && await U(p, () => !!window.__umniki.FAM().consent.cloud), 'облако недоступно: согласие не отзывается, данные не теряются');
  failDel = false; await p.tap('[data-a=withdraw]'); await p.tap('[data-mi="1"]'); await p.waitForTimeout(600);
  ok(!store.has('users/u1') && await U(p, () => !window.__umniki.FAM().consent.cloud && window.__umniki.FAM().kids.length === 1), 'отзыв: документ в облаке удалён, согласие снято, ребёнок на устройстве остался');

  /* 5. удаление всех данных */
  await p.tap('[data-a=login]'); await p.tap('[data-mi="0"]'); await p.waitForTimeout(700); await p.tap('[data-mi="0"]'); await p.waitForTimeout(1000); ok(store.has('users/u1'), 'повторное согласие и вход');
  await U(p, () => { const u = window.__umniki; u.unlockParent(); u.setR('parent'); u.render(); });
  failDel = true; await p.tap('[data-a=eraseall]'); await p.tap('[data-mi="1"]'); await p.waitForTimeout(500);
  ok(store.has('users/u1') && await U(p, () => Object.keys(localStorage).some(k => k.startsWith('umniki'))), 'облако недоступно: ничего не удалено (нет «ложного» удаления)');
  failDel = false; await p.tap('[data-a=eraseall]');
  await Promise.all([p.waitForNavigation({ timeout: 8000 }).catch(() => {}), p.tap('[data-mi="1"]')]); await p.waitForTimeout(600);
  ok(!store.has('users/u1'), 'удаление: документ в облаке удалён');
  ok(await U(p, () => !Object.keys(localStorage).some(k => k.startsWith('umniki') && k !== 'umniki.cloud') && !!document.querySelector('.onb') && window.__umniki.FAM().kids.length === 0), 'удаление: на устройстве пусто, приложение вернулось к началу');
  ok(await U(p, () => !localStorage.getItem('umniki.cloud')), 'флаг облака снят');

  /* 6. глоссарий: тап по слову в задании и словарик */
  await p.tap('[data-a=obage][data-n="9"]'); await p.fill('#nm', 'Маша'); await p.tap('[data-a=obstart]');
  await p.evaluate(() => { const u = window.__umniki; u.A.skill({ dataset: { s: 'space' } }); const g = u.GENS.find(x => x.id === 'perim'); const q = g.make(2); q.skill = 'space'; q.gid = 'perim'; q.d = 2; q.seed = 1; const L = u.L(); L.queue[0] = q; L.bq = null; L.answered = false; L.intro = false; u.render(); });
  ok(await U(p, () => document.querySelectorAll('.qtext .gw').length >= 1), 'в тексте задания подсвечены слова из глоссария');
  const before = await U(p, () => ({ pend: window.__umniki.L().queue.length, st: JSON.stringify(window.__umniki.S().stat) }));
  await p.tap('.qtext .gw'); const md = await U(p, () => document.querySelector('#modal').innerText);
  ok(/Čeština|Čeština|English|Беларуская/i.test(md) && /obvod|perimeter|перыметр/i.test(md), 'тап по слову: перевод на других языках ' + md.replace(/\n/g, ' / ').slice(0, 90));
  await p.tap('[data-mi="0"]'); const after = await U(p, () => ({ pend: window.__umniki.L().queue.length, st: JSON.stringify(window.__umniki.S().stat), w: window.__umniki.S().words }));
  ok(after.pend === before.pend && after.st === before.st && Object.values(after.w).reduce((a, x) => a + x, 0) === 1, 'тап не меняет прогресс и не считается ошибкой; слово записано в «вопросы»');
  await p.evaluate(() => { const u = window.__umniki; u.A.home(); u.unlockParent(); u.setR('report'); u.render(); });
  ok(await U(p, () => /Слова, о которых спрашивал/i.test(document.body.innerText)), 'в отчёте родителя — слова, о которых спрашивал');
  await p.evaluate(() => { window.__umniki.A.home(); window.__umniki.A.profile(); }); await p.tap('[data-a=glossary]');
  ok(await U(p, () => document.querySelectorAll('.gl').length >= 100), 'словарик: ' + await U(p, () => document.querySelectorAll('.gl').length) + ' терминов');
  await p.fill('#gq', 'střelec'); ok(await U(p, () => document.querySelectorAll('.gl').length === 1 && /слон/.test(document.querySelector('.gl').innerText)), 'поиск находит слово на любом языке (střelec → слон)');
  await p.fill('#gq', 'zzzz'); ok(await U(p, () => /Такого слова нет/.test(document.querySelector('#gl').innerText)), 'пустой поиск: понятное сообщение');
  ok(p.errs.length === 0, 'нет ошибок в консоли ' + p.errs.join('|'));
  /* 7. возврат из Google после редиректа: приложение само подключает Firebase и показывает вход; сбой облака виден */
  {
    const ctx2 = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'ru-RU' }), q = await ctx2.newPage(); q.errs = []; q.on('pageerror', e => q.errs.push(e.message));
    await q.exposeFunction('__dbGet', k => store.get(k) || null); await q.exposeFunction('__dbSet', (k, v) => { store.set(k, v); }); await q.exposeFunction('__dbDel', k => { store.delete(k); });
    let req2 = 0; await q.route('**/firebasejs/**', r => { req2++; r.fulfill({ contentType: 'application/javascript', body: r.request().url().includes('app-compat') ? MOCK : '/* */' }); });
    await q.addInitScript(() => { window.__preuser = true; localStorage.setItem('umniki.authpending', String(Date.now())); localStorage.setItem('umniki.v2', JSON.stringify({ v: 2, active: 'a', consent: { seen: 'x', cloud: '2026-01-01' }, kids: [{ id: 'a', name: 'Маша', age: 9, pet: '🦊', pets: ['🦊'] }], parent: {} })); });
    await q.goto(URL); await q.waitForTimeout(1500);
    ok(req2 > 0 && await q.evaluate(() => /t@example.com/.test(document.querySelector('#toasts').innerText + JSON.stringify(localStorage.getItem('umniki.authlog')))), 'возврат из Google: приложение подключило Firebase само и сообщило о входе (' + req2 + ' запросов)');
    ok(await q.evaluate(() => !localStorage.getItem('umniki.authpending') && localStorage.getItem('umniki.cloud') === '1'), 'отметка «вход начат» снята, облако включено');
    await q.evaluate(() => { const u = window.__umniki; u.unlockParent(); u.setR('parent'); u.render(); });
    ok(await q.evaluate(() => /t@example.com/.test(document.body.innerText) && !!document.querySelector('.diag')), 'в родительской зоне виден аккаунт и «Диагностика входа»');
    await q.evaluate(() => { window.__denyUsers = true; window.__umniki.A.logout && window.__umniki.A.logout(); });
    await q.waitForTimeout(300);
    await q.evaluate(() => { window.__umniki.unlockParent(); }); 
    await ctx2.close();
    const ctx3 = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'ru-RU' }), w = await ctx3.newPage(); w.errs = []; w.on('pageerror', e => w.errs.push(e.message));
    await w.exposeFunction('__dbGet', k => store.get(k) || null); await w.exposeFunction('__dbSet', (k, v) => { store.set(k, v); }); await w.exposeFunction('__dbDel', k => { store.delete(k); });
    await w.route('**/firebasejs/**', r => r.fulfill({ contentType: 'application/javascript', body: r.request().url().includes('app-compat') ? MOCK : '/* */' }));
    await w.addInitScript(() => { window.__preuser = true; window.__denyUsers = true; localStorage.setItem('umniki.authpending', String(Date.now())); localStorage.setItem('umniki.v2', JSON.stringify({ v: 2, active: 'a', consent: { seen: 'x', cloud: '2026-01-01' }, kids: [{ id: 'a', name: 'Маша', age: 9, pet: '🦊', pets: ['🦊'] }], parent: {} })); });
    await w.goto(URL); await w.waitForTimeout(1500);
    ok(await w.evaluate(() => /облако не отвечает/.test(document.querySelector('#toasts').innerText) && /sync error at .*permission-denied/.test(localStorage.getItem('umniki.authlog') || '')), 'если облако отказало, вход не «молчит»: сообщение и запись в диагностике');
    await ctx3.close();
    /* новый аккаунт без данных, вход с экрана приветствия: понятное сообщение вместо тишины */
    const ctx4 = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'ru-RU' }), n = await ctx4.newPage(); n.errs = []; n.on('pageerror', e => n.errs.push(e.message));
    await n.exposeFunction('__dbGet', k => store.get(k) || null); await n.exposeFunction('__dbSet', (k, v) => { store.set(k, v); }); await n.exposeFunction('__dbDel', k => { store.delete(k); });
    await n.route('**/firebasejs/**', r => r.fulfill({ contentType: 'application/javascript', body: r.request().url().includes('app-compat') ? MOCK : '/* */' }));
    store.delete('users/u1');
    await n.addInitScript(() => { window.__preuser = true; localStorage.setItem('umniki.authpending', String(Date.now())); localStorage.setItem('umniki.v2', JSON.stringify({ v: 2, active: '', consent: { seen: 'x', cloud: '2026-01-01' }, kids: [], parent: {} })); });
    await n.goto(URL); await n.waitForTimeout(1500);
    ok(await n.evaluate(() => /пока нет сохранённого прогресса/.test(document.querySelector('#modal').innerText) && /t@example.com/.test(document.querySelector('.onb').innerText) && !document.querySelector('.onb [data-a=login]')), 'вход с пустым облаком: сообщение «прогресса пока нет, создайте профиль», на экране виден e-mail, кнопка входа скрыта');
    await ctx4.close();
    /* выход из аккаунта: экран сразу перестаёт показывать аккаунт; можно убрать профили с устройства */
    {
      const ctx5 = await b.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: 'ru-RU' }), o = await ctx5.newPage(); o.errs = []; o.on('pageerror', e => o.errs.push(e.message));
      await o.exposeFunction('__dbGet', k => store.get(k) || null); await o.exposeFunction('__dbSet', (k, v) => { store.set(k, v); }); await o.exposeFunction('__dbDel', k => { store.delete(k); });
      await o.route('**/firebasejs/**', r => r.fulfill({ contentType: 'application/javascript', body: r.request().url().includes('app-compat') ? MOCK : '/* */' }));
      await o.addInitScript(() => { window.__preuser = !sessionStorage.getItem('seeded'); if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded', '1'); localStorage.setItem('umniki.authpending', String(Date.now())); localStorage.setItem('umniki.v2', JSON.stringify({ v: 2, active: 'a', consent: { seen: 'x', cloud: '2026-01-01' }, kids: [{ id: 'a', name: 'Маша', age: 9, pet: '🦊', pets: ['🦊'] }], parent: {} })); } });
      await o.goto(URL); await o.waitForTimeout(1200);
      await o.evaluate(() => { const u = window.__umniki; u.unlockParent(); u.setR('parent'); u.render(); });
      ok(await o.evaluate(() => /t@example.com/.test(document.body.innerText) && !!document.querySelector('[data-a=logout]')), 'в родительской зоне виден аккаунт и «Выйти»');
      await o.tap('[data-a=logout]'); ok(await o.evaluate(() => document.querySelectorAll('#modal .btn').length === 3), 'выход спрашивает: оставить профили или убрать');
      await o.tap('[data-mi="0"]'); await o.waitForTimeout(400);
      ok(await o.evaluate(() => !/t@example.com/.test(document.querySelector('.page').innerText) && !!document.querySelector('[data-a=login]') && window.__umniki.FAM().kids.length === 1 && !localStorage.getItem('umniki.cloud')), 'после выхода экран сразу показывает «Войти», профиль на устройстве остался');
      await o.evaluate(() => { const u = window.__umniki; u.setR('parent'); u.render(); }); await o.waitForTimeout(100);
      await o.addInitScript(() => {});
      await o.evaluate(() => window.__umniki.A.logout()); await Promise.all([o.waitForNavigation({ timeout: 8000 }).catch(() => {}), o.tap('[data-mi="1"]')]); await o.waitForTimeout(600);
      ok(await o.evaluate(() => !Object.keys(localStorage).some(k => k.startsWith('umniki') && k !== 'umniki.authlog') && !!document.querySelector('.onb')), 'вариант «убрать профили»: на устройстве пусто, приложение вернулось к началу');
      await ctx5.close();
    }
  }
  await b.close(); console.log(fails ? `\n${fails} проверок НЕ прошло` : '\nвсе проверки пройдены');
})();
