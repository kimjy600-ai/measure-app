/* 태블릿 → 구글 드라이브 자동 올리기 (v0.6)
 * 현장 폴더를 드라이브 '내 드라이브/MEASURE/실측/<현장 이름>/'에 풀어서 올림 (PC '실측' 폴더와 같은 모양: backup.json, 치수.txt, files/).
 * 바뀐 파일만 올림(도면 PDF는 처음 한 번). 고친 뒤 30초 지나면·첫 화면으로 갈 때·앱을 내릴 때·인터넷이 다시 잡힐 때 올림.
 * PC는 드라이브 프로그램이 D:\김준영\MEASURE\실측 으로 내려받고, PC 앱이 그 폴더를 읽어 들임.
 * 로그인: 구글 로그인 창(GIS). 웹 앱이라 로그인은 약 1시간만 유지 → 끊기면 첫 화면 왼쪽 아래 [다시 연결]을 한 번 눌러야 함.
 * CLIENT_ID: 구글 클라우드에 등록한 'OAuth 클라이언트 ID' (비밀번호가 아님. 등록한 주소에서만 쓰임). */
const Drive = (() => {
  const CLIENT_ID = '261097531929-859eg0e24pje1pdjknunq6enbd2ec2pt.apps.googleusercontent.com'   // 구글 클라우드 measure-app 프로젝트의 웹 클라이언트 ID (비밀 아님)
    || (location.hostname === 'localhost' && localStorage.getItem('drv:testClient')) || '';   // PC 시험용
  const SCOPE = 'https://www.googleapis.com/auth/drive';
  const PATH = ['MEASURE', '실측'];   // 내 드라이브 안의 위치
  const API = 'https://www.googleapis.com/drive/v3', UP = 'https://www.googleapis.com/upload/drive/v3', FOLDER = 'application/vnd.google-apps.folder';
  let B, tok = null, client = null, timer = null, running = null, again = false, status = '', need = false;
  const L = { get: k => JSON.parse(localStorage.getItem('drv:' + k) || 'null'), set: (k, v) => localStorage.setItem('drv:' + k, JSON.stringify(v)) };
  const enabled = () => !!CLIENT_ID;
  const linked = () => enabled() && !!L.get('on');

  /* ---------- 로그인 ---------- */
  function loadGis() {
    if (window.google?.accounts?.oauth2) return Promise.resolve();
    return new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client';
      s.onload = res; s.onerror = () => rej(new Error('구글 로그인 화면을 불러오지 못했습니다 (인터넷 확인)')); document.head.append(s);
    });
  }
  // 손으로 누를 때만 로그인 창을 띄움(브라우저가 저절로 뜨는 창을 막음). 자동 올리기 중에 끊기면 need=true로 버튼만 보여 줌
  async function token(interactive) {
    if (tok && tok.exp > Date.now() + 60000) { need = false; return tok.v; }
    const saved = JSON.parse(sessionStorage.getItem('drv:tok') || 'null');
    if (saved?.exp > Date.now() + 60000) { need = false; return (tok = saved).v; }
    if (!interactive) { need = true; throw Object.assign(new Error('드라이브 로그인이 끊겼습니다'), { needTap: true }); }
    await loadGis();
    const r = await new Promise((res, rej) => {
      client = google.accounts.oauth2.initTokenClient({
        client_id: CLIENT_ID, scope: SCOPE, login_hint: L.get('who') || undefined,
        callback: x => x.error ? rej(new Error(x.error_description || x.error)) : res(x),
        error_callback: x => rej(new Error(x.type === 'popup_closed' ? '로그인 창을 닫았습니다' : x.message || x.type)),
      });
      client.requestAccessToken({ prompt: L.get('on') ? '' : 'consent' });
    });
    tok = { v: r.access_token, exp: Date.now() + (r.expires_in || 3600) * 1000 };
    sessionStorage.setItem('drv:tok', JSON.stringify(tok)); need = false;
    return tok.v;
  }
  async function api(url, opt = {}, raw) {
    const t = await token(false);
    const r = await fetch(url, { ...opt, headers: { Authorization: 'Bearer ' + t, ...(opt.headers || {}) } });
    if (r.status === 401) { tok = null; sessionStorage.removeItem('drv:tok'); need = true; throw Object.assign(new Error('드라이브 로그인이 끊겼습니다'), { needTap: true }); }
    if (!r.ok) throw new Error(`드라이브 오류 ${r.status}: ${(await r.text()).slice(0, 200)}`);
    return raw ? r : r.status === 204 ? null : r.json();
  }
  const q = s => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");

  /* ---------- 드라이브 파일 다루기 ---------- */
  async function list(parent) {
    const out = []; let page = '';
    do {
      const u = `${API}/files?q=${encodeURIComponent(`'${parent}' in parents and trashed=false`)}&fields=nextPageToken,files(id,name,size,mimeType,appProperties)&pageSize=1000${page ? '&pageToken=' + page : ''}`;
      const r = await api(u); out.push(...r.files); page = r.nextPageToken;
    } while (page);
    return out;
  }
  async function child(parent, name, folder) {
    const r = await api(`${API}/files?q=${encodeURIComponent(`'${parent}' in parents and name='${q(name)}' and trashed=false${folder ? ` and mimeType='${FOLDER}'` : ''}`)}&fields=files(id,name,size,md5Checksum,appProperties)`);
    return r.files[0] || null;
  }
  async function folder(parent, name) {
    return (await child(parent, name, true)) || await api(`${API}/files?fields=id,name`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, parents: [parent], mimeType: FOLDER }) });
  }
  async function alive(id) { try { const f = await api(`${API}/files/${id}?fields=id,trashed`); return f && !f.trashed; } catch (e) { if (e.needTap) throw e; return false; } }
  // 올리기: 있으면 내용만 바꿈(드라이브에 예전 판이 남음), 없으면 새로 만듦. 큰 파일도 되게 '이어 올리기' 방식
  async function upload(parent, name, blob, id, props) {
    const meta = id ? (props ? { appProperties: props } : {}) : { name, parents: [parent], ...(props ? { appProperties: props } : {}) };
    const r = await api(`${UP}/files${id ? '/' + id : ''}?uploadType=resumable&fields=id,md5Checksum`, {
      method: id ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json; charset=UTF-8', 'X-Upload-Content-Type': blob.type || 'application/octet-stream' }, body: JSON.stringify(meta),
    }, true);
    const loc = r.headers.get('Location'); if (!loc) throw new Error('드라이브 올리기 주소를 받지 못했습니다');
    const u = await fetch(loc, { method: 'PUT', body: blob });
    if (!u.ok) throw new Error(`올리기 실패 ${u.status}`);
    return await u.json();
  }
  const remove = id => api(`${API}/files/${id}`, { method: 'DELETE' });

  /* ---------- 현장 하나 올리기 ---------- */
  async function root() {
    let id = L.get('root');
    if (id && await alive(id)) return id;
    id = 'root';
    for (const name of PATH) { const f = await child(id, name, true); if (!f) throw new Error(`드라이브에서 '${PATH.join('/')}' 폴더를 찾지 못했습니다`); id = f.id; }
    L.set('root', id); return id;
  }
  async function push(fid, interactive) {
    const { meta, blobs, text } = await B.gather(fid);
    const subs = L.get('subs') || {};
    let sub = subs[fid] && await alive(subs[fid]) ? subs[fid] : null;
    if (!sub) { sub = (await folder(await root(), B.safe(meta.folder.name))).id; subs[fid] = sub; L.set('subs', subs); }
    // 드라이브에 이 기기가 모르는 더 새 자료(PC에서 고친 것)가 있으면 덮어쓰지 않음
    // (PC가 고치면 드라이브 프로그램이 backup.json 내용을 바꿈 → 이 기기가 마지막에 올린 것과 내용 지문(md5)이 달라짐)
    const bj = await child(sub, 'backup.json'), sums = L.get('md5') || {}, theirs = +(bj?.appProperties?.saved || 0);
    if (bj && bj.md5Checksum !== sums[fid]) {
      if (!interactive || !confirm(`드라이브의 '${meta.folder.name}'에 다른 기기(PC)에서 고쳤거나 이 기기가 모르는 자료가 있습니다${theirs ? ` (${B.fmtDate(theirs)} 무렵)` : ''}.\n이 태블릿 것으로 덮어쓸까요?`)) {
        status = `⚠ '${meta.folder.name}': 드라이브에 더 새 자료가 있어 올리지 않음`; return false;
      }
    }
    const fd = (await folder(sub, 'files')).id, have = new Map((await list(fd)).map(f => [f.name, f]));
    const dirty = new Set(JSON.parse(localStorage.getItem('bkBlobsDrive') || '[]')), want = new Map();
    for (const [id, b] of blobs) want.set(meta.files[id].slice(6), [id, b]);
    let k = 0; const todo = [...want].filter(([name, [id, b]]) => !have.has(name) || dirty.has(id) || +have.get(name).size !== b.size);
    for (const [name, [id, b]] of todo) {
      status = `☁ '${meta.folder.name}' 올리는 중… ${++k}/${todo.length}`; B.renderSide();
      await upload(fd, name, b, have.get(name)?.id);
      dirty.delete(id); localStorage.setItem('bkBlobsDrive', JSON.stringify([...dirty]));
    }
    for (const [name, f] of have) if (!want.has(name)) await remove(f.id);
    const tx = await child(sub, '치수.txt');
    await upload(sub, '치수.txt', new Blob(['\ufeff' + text], { type: 'text/plain' }), tx?.id);
    const up = await upload(sub, 'backup.json', new Blob([JSON.stringify(meta)], { type: 'application/json' }), bj?.id, { saved: String(meta.saved) });
    sums[fid] = up.md5Checksum; L.set('md5', sums);
    B.mark(fid, { synced: meta.saved });
    L.set('last', Date.now());
    return true;
  }
  // 고친 게 아직 안 올라간 현장 전부 올리기
  async function sync(interactive) {
    if (!linked()) return;
    if (running) { again = true; return running; }
    clearTimeout(timer);
    running = (async () => {
      try {
        status = '';
        if (!navigator.onLine) { status = '☁ 인터넷이 없어 기다리는 중'; return; }
        await token(interactive);
        const s = B.st(), folders = await DB_all();
        let n = 0;
        for (const f of folders) if ((s[f.id]?.changed || 0) > (s[f.id]?.synced || 0) || interactive === 'all') { if (await push(f.id, !!interactive)) n++; }
        if (n && !status.startsWith('⚠')) status = `☁ ${B.fmtDate(Date.now()).slice(11)} 드라이브에 올림`;
      } catch (e) {
        status = e.needTap ? '' : `⚠ 드라이브 올리기 실패: ${e.message}`;
        if (!e.needTap) console.warn(e);
        if (interactive && !e.needTap) alert(status);
      } finally {
        running = null; B.renderSide();
        if (again) { again = false; setTimeout(() => sync(false), 1000); }
      }
    })();
    return running;
  }
  let DB_all;
  function changed() { if (!linked()) return; clearTimeout(timer); timer = setTimeout(() => sync(false), 30000); }
  function flush() { if (linked()) sync(false); }

  /* ---------- 첫 화면 왼쪽 아래 ---------- */
  function sideHtml() {
    if (!enabled()) return '';
    if (!linked()) return `<button class="link" data-bk="drive-on">☁ 구글 드라이브 자동 올리기 켜기</button>`;
    const last = L.get('last');
    return `<div class="bkst">☁ 드라이브 자동 올리기 <b>켜짐</b> · MEASURE/실측<br>${B.esc(status || (last ? `마지막: ${B.fmtDate(last)}` : '아직 안 올림'))}
      ${need ? `<br><button class="link" data-bk="drive-tap">🔑 드라이브 다시 연결 (눌러서 로그인)</button>` : ''}
      <br><button class="link small" data-bk="drive-now">지금 올리기</button><button class="link small" data-bk="drive-off">끄기</button></div>`;
  }
  async function onSide(k) {
    try {
      if (k === 'drive-on') {
        L.set('on', false); await token(true); L.set('on', true);
        const me = await api(`${API}/about?fields=user(emailAddress)`); L.set('who', me.user.emailAddress);
        await root();
        status = ''; B.renderSide(); B.toast('드라이브에 연결했습니다 · 현장을 올립니다');
        await sync('all');
      } else if (k === 'drive-tap') { await token(true); B.renderSide(); await sync(true); }
      else if (k === 'drive-now') { await token(true); await sync('all'); B.toast(status || '드라이브에 올렸습니다'); }
      else if (k === 'drive-off') { if (confirm('드라이브 자동 올리기를 끌까요?\n(드라이브에 올린 파일은 그대로 둡니다)')) { L.set('on', false); B.renderSide(); } }
    } catch (e) { if (k === 'drive-on') L.set('on', false); alert('드라이브에 연결하지 못했습니다.\n' + e.message); B.renderSide(); }
  }
  function start(b) {
    B = b; DB_all = b.allFolders;
    addEventListener('online', () => flush());
    if (linked()) setTimeout(() => sync(false), 3000);
  }
  return { start, changed, flush, linked, sideHtml, onSide, sync, _t: { push, upload, list, child, token, get status() { return status; } } };
})();
window.Drive = Drive;
