'use strict';
/* 실측 노트 v0.7 — 1단계: 현장 폴더 → PDF 가져오기 → 페이지 보기 → 도면 뒤에 사진 페이지 끼우기
 * 모든 데이터(PDF, 사진)는 폰 안(IndexedDB)에만 저장됩니다. */
{
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const fmtDate = t => { const d = new Date(t), p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`; };
const FUR_RE = /\b[A-Z]{2,4}-[A-Z]{1,4}-\d{1,3}(?:-\d{1,3})?\b/;   // FUR-W-01, FUR-RN-04-1 …

pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';

/* ---------- 저장소 (폰 안) ---------- */
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      const r = indexedDB.open('measure-app', 1);
      r.onupgradeneeded = () => { const d = r.result; d.createObjectStore('folders', { keyPath: 'id' }); d.createObjectStore('docs', { keyPath: 'id' }); d.createObjectStore('blobs'); };
      r.onsuccess = () => { this.db = r.result; res(); };
      r.onerror = () => rej(r.error);
    });
  },
  req(store, mode, fn) {
    return new Promise((res, rej) => {
      const t = this.db.transaction(store, mode), q = fn(t.objectStore(store));
      t.oncomplete = () => res(q?.result); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error);
    });
  },
  all(s) { return this.req(s, 'readonly', st => st.getAll()); },
  get(s, k) { return this.req(s, 'readonly', st => st.get(k)); },
  put(s, v, k) { changedNow(s, k, v); return this.req(s, 'readwrite', st => st.put(v, k)); },
  del(s, k) { changedNow(s, k); return this.req(s, 'readwrite', st => st.delete(k)); },
};

// 고친 현장을 백업(backup.js)에 알림: 보기 화면이면 그 문서의 현장, 첫 화면이면 고른 현장
function changedNow(s, k, v) {
  if (typeof k === 'string' && k.startsWith('cfg:')) return;
  const fid = s === 'folders' ? (v?.id || k) : s === 'docs' && v?.folderId ? v.folderId : (C.doc && !$('#doc').hidden ? C.doc.folderId : S.folderId);
  Backup.touch(fid, s === 'blobs' && v instanceof Blob ? k : null);
}

/* ---------- 공용 ---------- */
function busy(text) { $('#busyText').textContent = text; $('#busy').hidden = !text; }
let toastT;
function toast(text) { const t = $('#toast'); t.textContent = text; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 2600); }
function menu(anchor, items) {
  document.querySelector('.menu')?.remove();
  const m = document.createElement('div'); m.className = 'menu';
  for (const [label, fn, danger] of items) {
    const b = document.createElement('button'); b.textContent = label; if (danger) b.className = 'danger';
    b.addEventListener('click', () => { m.remove(); fn(); }); m.append(b);
  }
  document.body.append(m);
  const r = anchor.getBoundingClientRect(), mw = m.offsetWidth, mh = m.offsetHeight;
  m.style.left = Math.max(8, Math.min(innerWidth - mw - 8, r.right - mw)) + 'px';
  m.style.top = (r.bottom + mh + 8 < innerHeight ? r.bottom + 4 : Math.max(8, r.top - mh - 4)) + 'px';
  setTimeout(() => document.addEventListener('pointerdown', function off(e) { if (!m.contains(e.target)) { m.remove(); document.removeEventListener('pointerdown', off); } }), 0);
}

/* ---------- 첫 화면: 폴더 + PDF ---------- */
const S = { folders: [], docs: [], folderId: localStorage.getItem('folderId') || null };

async function renderHome() {
  S.folders = (await DB.all('folders')).sort((a, b) => a.created - b.created);
  S.docs = (await DB.all('docs')).sort((a, b) => b.created - a.created);
  if (!S.folders.some(f => f.id === S.folderId)) S.folderId = S.folders[0]?.id || null;
  localStorage.setItem('folderId', S.folderId || '');

  $('#folderList').innerHTML = S.folders.map(f => {
    const n = S.docs.filter(d => d.folderId === f.id).length;
    return `<div class="fitem ${f.id === S.folderId ? 'sel' : ''}" data-id="${esc(f.id)}" role="button">
      <div class="fold"></div><div class="ell"><b class="ell">${esc(f.name)}</b><span>PDF ${n}개 · ${fmtDate(f.created).slice(5, 10).replace('-', '/')}</span></div>
      <button class="more" data-fmenu="${esc(f.id)}" aria-label="폴더 메뉴">⋯</button></div>`;
  }).join('');

  const folder = S.folders.find(f => f.id === S.folderId);
  $('#folderName').textContent = folder ? folder.name : '현장 폴더를 먼저 만들어 주세요';
  $('#btnImport').hidden = !folder;
  const docs = S.docs.filter(d => d.folderId === S.folderId);
  $('#docGrid').innerHTML = !folder
    ? `<div class="empty"><b>현장 폴더가 없습니다</b><br>왼쪽 <b>＋ 새 현장 폴더</b>를 눌러 현장 이름으로 폴더를 만드세요.<br>예: 판교 ○○아파트 1203호</div>`
    : !docs.length
      ? `<div class="empty"><b>도면 PDF가 없습니다</b><br>오른쪽 위 <b>＋ PDF 가져오기</b>를 눌러<br>폰에 저장된 도면 PDF를 고르세요.</div>`
      : docs.map(d => `<div class="card" data-id="${esc(d.id)}" role="button">
          <div class="th">${d.thumb ? `<img src="${esc(d.thumb)}" alt="">` : ''}</div>
          <b class="ell">${esc(d.name)}</b><span>${d.pages}쪽${d.inserts.length ? ` · 사진 ${d.inserts.length}장` : ''}${d.inserts.some(i => i.details?.length) ? ` · 디테일 ${d.inserts.reduce((a, i) => a + (i.details?.length || 0), 0)}장` : ''}</span>
          <button class="more" data-dmenu="${esc(d.id)}" aria-label="PDF 메뉴">⋯</button></div>`).join('');
}

$('#folderList').addEventListener('click', e => {
  const m = e.target.closest('[data-fmenu]');
  if (m) { e.stopPropagation(); return folderMenu(m, m.dataset.fmenu); }
  const it = e.target.closest('.fitem'); if (it) { S.folderId = it.dataset.id; renderHome(); }
});
$('#docGrid').addEventListener('click', e => {
  const m = e.target.closest('[data-dmenu]');
  if (m) { e.stopPropagation(); return docMenu(m, m.dataset.dmenu); }
  const c = e.target.closest('.card'); if (c) openDoc(c.dataset.id);
});

$('#btnNewFolder').addEventListener('click', async () => {
  const name = prompt('새 현장 폴더 이름', '')?.trim(); if (!name) return;
  const f = { id: uid(), name, created: Date.now() };
  await DB.put('folders', f); S.folderId = f.id; renderHome();
});

function folderMenu(btn, id) {
  const f = S.folders.find(x => x.id === id);
  menu(btn, [
    ['이름 바꾸기', async () => { const n = prompt('폴더 이름', f.name)?.trim(); if (n) { f.name = n; await DB.put('folders', f); renderHome(); } }],
    ['💾 백업 파일로 내보내기', () => Backup.exportFolder(id)],
    ['폴더 삭제', async () => {
      const docs = S.docs.filter(d => d.folderId === id);
      if (!confirm(`"${f.name}" 폴더를 지울까요?${docs.length ? `\n안의 PDF ${docs.length}개와 사진도 모두 지워집니다.` : ''}`)) return;
      for (const d of docs) await deleteDoc(d);
      await DB.del('folders', id); renderHome();
    }, true],
  ]);
}
function docMenu(btn, id) {
  const d = S.docs.find(x => x.id === id);
  menu(btn, [
    ['이름 바꾸기', async () => { const n = prompt('PDF 이름', d.name)?.trim(); if (n) { d.name = n; await DB.put('docs', d); renderHome(); } }],
    ['다른 현장으로 옮기기', async () => {
      const others = S.folders.filter(f => f.id !== d.folderId); if (!others.length) return toast('옮길 다른 현장 폴더가 없습니다');
      const pick = prompt('옮길 현장 번호를 입력하세요\n' + others.map((f, i) => `${i + 1}. ${f.name}`).join('\n'), '1');
      const f = others[parseInt(pick, 10) - 1]; if (!f) return;
      d.folderId = f.id; await DB.put('docs', d); renderHome();
    }],
    ['📄 실측 PDF로 저장', () => exportDoc(id)],
    ['삭제', async () => { if (confirm(`"${d.name}"을(를) 지울까요?\n끼워 넣은 사진 페이지도 함께 지워집니다.`)) { await deleteDoc(d); renderHome(); } }, true],
  ]);
}
async function deleteDoc(d) {
  await DB.del('blobs', d.pdfBlobId);
  for (const ins of d.inserts) for (const p of [...ins.photos, ...(ins.details || [])]) { await DB.del('blobs', p); await DB.del('blobs', MK(p)); }
  for (let p = 1; p <= d.pages; p++) await DB.del('blobs', MK(`pdf:${d.id}:${p}`));
  await DB.del('docs', d.id);
}

/* ---------- PDF 가져오기 ---------- */
$('#btnImport').addEventListener('click', () => $('#pdfInput').click());
$('#pdfInput').addEventListener('change', async e => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  try {
    busy('PDF 읽는 중…');
    navigator.storage?.persist?.();                       // 폰이 저장 공간을 정리할 때 지우지 않도록 요청
    const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const labels = [];
    for (let p = 1; p <= pdf.numPages; p++) {             // 페이지마다 가구 번호(FUR-W-01 등) 찾기
      busy(`가구 번호 찾는 중… ${p}/${pdf.numPages}쪽`);
      const tc = await (await pdf.getPage(p)).getTextContent();
      const m = tc.items.map(i => i.str).join(' ').match(FUR_RE);
      labels.push(m ? m[0] : '');
    }
    busy('미리보기 만드는 중…');
    const thumb = await renderThumb(pdf, 1, 360);
    const blobId = uid();
    await DB.put('blobs', new Blob([await file.arrayBuffer()], { type: 'application/pdf' }), blobId);
    const doc = { id: uid(), folderId: S.folderId, name: file.name.replace(/\.pdf$/i, ''), pdfBlobId: blobId,
      pages: pdf.numPages, labels, thumb, inserts: [], created: Date.now() };
    await DB.put('docs', doc);
    pdf.destroy();
    busy(''); await renderHome();
    const found = labels.filter(Boolean).length;
    toast(`가져왔습니다 · ${doc.pages}쪽${found ? ` · 가구 번호 ${found}개 찾음` : ''}`);
  } catch (err) {
    busy(''); alert('PDF를 열지 못했습니다.\n' + err.message);
  }
});

async function renderThumb(pdf, p, width) {
  const page = await pdf.getPage(p), v = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: width / v.width });
  const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
  await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
  return c.toDataURL('image/jpeg', 0.8);
}

/* ---------- PDF 보기 ---------- */
const C = { doc: null, pdf: null, items: [], idx: 0, task: null, url: null, gen: 0, hide: new Set(), src: new Map(), own: new Set() };

/* 치수 그림 정리 (v0.5)
 * 예전(v0.3~0.4)에는 [저장]하면 치수 그린 그림이 디테일 사진으로 하나 더 붙었다. 이제는 사진 페이지·디테일 칸·PDF에
 * 원본 사진 위로 치수를 바로 그려 넣으므로, 그 예전 그림은 화면과 PDF에서 숨긴다(지우지는 않음).
 * hide: 숨길 그림 id / src: 그림 id → 원본 { photo: 사진 id } 또는 { pdf: 쪽 } / own: 자기 치수가 있는 사진 id */
async function scanOuts(d) {
  const hide = new Set(), src = new Map(), own = new Set(), recs = new Map();
  const ids = d.inserts.flatMap(ins => [...ins.photos, ...(ins.details || [])]);
  (await Promise.all(ids.map(id => DB.get('blobs', MK(id))))).forEach((r, j) => {   // 한꺼번에 읽기 (하나씩 기다리면 사진이 많을 때 느림)
    if (!r) return; recs.set(ids[j], r); if (r.lines?.length || r.strokes?.length) own.add(ids[j]);
  });
  for (const ins of d.inserts) for (const id of [...ins.photos, ...(ins.details || [])]) {
    const r = recs.get(id); if (!r?.out || r.out === id) continue;
    src.set(r.out, { photo: id });
    if ((ins.details || []).includes(r.out) && !own.has(r.out)) hide.add(r.out);   // 그 그림 위에 따로 그린 것이 있으면 숨기지 않음
  }
  const pr = await Promise.all(Array.from({ length: d.pages }, (_, j) => DB.get('blobs', MK(`pdf:${d.id}:${j + 1}`))));
  pr.forEach((r, j) => { if (r?.out) src.set(r.out, { pdf: j + 1 }); });
  return { hide, src, own };
}
async function rebuild() { Object.assign(C, await scanOuts(C.doc)); buildItems(); }
// 사진 한 장과 그 치수, 그 치수로 만든(숨겨 둔) 예전 그림까지 지우기
async function dropPhoto(id, ins) {
  const r = await DB.get('blobs', MK(id));
  await DB.del('blobs', id); await DB.del('blobs', MK(id));
  if (r?.out && r.out !== id && ins.details.includes(r.out) && C.hide.has(r.out)) {
    ins.details = ins.details.filter(x => x !== r.out); await DB.del('blobs', r.out); await DB.del('blobs', MK(r.out));
  }
}
// 사진에 치수가 있으면 그려 넣은 그림(Blob), 없으면 원본 — 화면용
// 2026-12-18 오룡고: 사진 페이지가 늦게 뜸 → 화면 크기(긴 변 1800)로 그리고, 치수가 그대로면 만든 그림을 다시 씀
const SHOWN = new Map();
async function shownBlob(id) {
  const [b, rec] = await Promise.all([DB.get('blobs', id), DB.get('blobs', MK(id))]); if (!b) return null;
  if (!(rec?.lines?.length || rec?.strokes?.length)) return b;
  const sig = b.size + '|' + JSON.stringify([rec.lines, rec.strokes]), hit = SHOWN.get(id);
  if (hit?.sig === sig) return hit.blob;
  const c = await DimEditor.marked(b, rec, 1800);
  const out = await new Promise(res => c.toBlob(res, 'image/jpeg', 0.85));
  SHOWN.delete(id); SHOWN.set(id, { sig, blob: out });
  if (SHOWN.size > 40) SHOWN.delete(SHOWN.keys().next().value);
  return out;
}
// 다음 페이지를 미리 만들어 둠 (넘길 때 바로 뜨게)
function warm(i) {
  const it = C.items[i]; if (!it || it.t === 'pdf') return;
  (it.t === 'photo' ? [it.ins.photos[0]] : it.ids).reduce((p, id) => p.then(() => shownBlob(id)).catch(() => {}), Promise.resolve());
}

function buildItems() { C.items = itemsOf(C.doc, C.hide); }
// 문서의 페이지 순서: 도면 1쪽, 그 뒤 사진·디테일, 도면 2쪽 … (화면 목록과 PDF 내보내기가 같이 씀)
function itemsOf(d, hide = new Set()) {
  const items = [];
  for (let p = 1; p <= d.pages; p++) {
    items.push({ t: 'pdf', p });
    let n = 0;   // 도면 p쪽 뒤에 붙는 페이지 번호: p-1, p-2 …
    d.inserts.filter(i => i.after === p).sort((a, b) => a.created - b.created).forEach(ins => {
      ins.details ||= [];
      items.push({ t: 'photo', p, n: ++n, ins });
      // 디테일 사진: 4장씩 한 페이지 (1장 크게 / 2장 반씩 / 3~4장 4칸), 5장부터 다음 페이지. 예전 치수 그림(hide)은 뺌
      const ds = ins.details.filter(id => !hide.has(id));
      for (let c = 0; c * 4 < ds.length; c++)
        items.push({ t: 'detail', p, n: ++n, ins, chunk: c, ids: ds.slice(c * 4, c * 4 + 4) });
    });
  }
  return items;
}
const itemLabel = it => it.t === 'pdf' ? `${it.p}쪽` : `${it.p}-${it.n}쪽`;
const furOf = p => C.doc.labels?.[p - 1] || '';
const nDet = ins => ins.details.filter(id => !C.hide.has(id)).length;   // 보이는 디테일 장수

async function openDoc(id, push = true) {
  try {
    busy('PDF 여는 중…');
    const doc = await DB.get('docs', id); if (!doc) { busy(''); return showHome(); }
    const blob = await DB.get('blobs', doc.pdfBlobId);
    C.pdf?.destroy();
    C.pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
    C.doc = doc; C.idx = 0; C.gen++;
    await rebuild();
    $('#home').hidden = true; $('#doc').hidden = false;
    $('#docName').textContent = doc.name;
    if (push) history.pushState({ doc: id }, '', '#doc');
    busy('');
    renderList(); show(0);
  } catch (err) { busy(''); alert('PDF를 열지 못했습니다.\n' + err.message); }
}
function showHome() {
  $('#doc').hidden = true; $('#home').hidden = false; Backup.flush();
  C.pdf?.destroy(); C.pdf = null; C.doc = null; C.gen++;
  renderHome();
}
$('#btnBack').addEventListener('click', () => history.state?.doc ? history.back() : showHome());
addEventListener('popstate', e => { if (DimEditor.isOpen()) return DimEditor.back(); if (e.state?.doc) openDoc(e.state.doc, false); else if (!$('#doc').hidden) showHome(); });

function renderList() {
  $('#pageList').innerHTML = C.items.map((it, i) => it.t === 'pdf'
    ? `<button class="pitem" data-i="${i}"><div class="m"><canvas data-thumb="${it.p}"></canvas></div><div class="ell"><b>${itemLabel(it)}</b>${furOf(it.p) ? `<span>${esc(furOf(it.p))}</span>` : '<span>도면</span>'}</div></button>`
    : it.t === 'photo'
      ? `<button class="pitem photo" data-i="${i}"><div class="m"><canvas data-photo="${esc(it.ins.photos[0])}"></canvas></div><div class="ell"><b>${itemLabel(it)} <span class="tag">사진</span></b><span>${fmtDate(it.ins.created).slice(5)}</span></div></button>`
      : `<button class="pitem photo" data-i="${i}"><div class="m"><canvas data-photo="${esc(it.ids[0])}"></canvas></div><div class="ell"><b>${itemLabel(it)} <span class="tag blue">디테일</span></b><span>${it.ids.length}장</span></div></button>`).join('');
  fillThumbs();
}
/* 왼쪽 목록 미리보기 — 2026-12-18 오룡고: 사진 넣을 때마다 목록 전체(큰 사진·도면 쪽 전부)를 다시 그려서 느렸음
 * → 작은 그림을 만들어 메모리에 두고 다시 씀, 화면에 보이는(곧 보일) 것만 만듦 */
const TH = new Map(); let thObs = null, thQ = [], thTok = 0, thRun = -1;   // thRun: 지금 돌고 있는 목록 번호 (예전 목록 일이 멈춰도 새 목록은 따로 돎)
const thKey = el => el.dataset.photo ? 'p:' + el.dataset.photo : `d:${C.doc?.id}:${el.dataset.thumb}`;
function putThumb(cv, bm) { cv.width = bm.width; cv.height = bm.height; cv.getContext('2d').drawImage(bm, 0, 0); }
function fillThumbs() {
  thObs?.disconnect(); thQ = []; thTok++;
  thObs = new IntersectionObserver(es => {
    for (const e of es) if (e.isIntersecting) { thObs.unobserve(e.target); thQ.push(e.target); }
    pumpThumbs();
  }, { rootMargin: '400px 0px' });
  for (const cv of document.querySelectorAll('#pageList canvas[data-photo],#pageList canvas[data-thumb]')) {
    const bm = TH.get(thKey(cv)); if (bm) putThumb(cv, bm); else thObs.observe(cv);
  }
}
async function pumpThumbs() {
  const tok = thTok; if (thRun === tok) return; thRun = tok;
  try {
    while (thQ.length && tok === thTok) {
      const cv = thQ.shift(); if (!cv.isConnected) continue;
      const k = thKey(cv); let bm = TH.get(k);
      try { if (!bm) { bm = await makeThumb(cv); if (bm) TH.set(k, bm); if (TH.size > 400) { const o = TH.keys().next().value; TH.get(o).close?.(); TH.delete(o); } } } catch { bm = null; }   // 문서를 닫으면 중단
      if (bm && cv.isConnected) putThumb(cv, bm);
    }
  } finally { if (thRun === tok) thRun = -1; }
}
async function makeThumb(cv) {
  if (cv.dataset.photo) {
    const b = await DB.get('blobs', cv.dataset.photo); if (!b) return null;
    const im = await createImageBitmap(b);
    try { const s = 160 / Math.max(im.width, im.height); return await createImageBitmap(im, { resizeWidth: Math.round(im.width * s), resizeHeight: Math.round(im.height * s), resizeQuality: 'medium' }); }
    finally { im.close(); }
  }
  if (!C.pdf) return null;
  const page = await C.pdf.getPage(+cv.dataset.thumb), v = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: 124 / v.width });
  const off = document.createElement('canvas'); off.width = Math.round(vp.width); off.height = Math.round(vp.height);
  await page.render({ canvasContext: off.getContext('2d'), viewport: vp }).promise;
  return await createImageBitmap(off);
}
$('#pageList').addEventListener('click', e => { const b = e.target.closest('.pitem'); if (b) show(+b.dataset.i); });

async function show(i) {
  C.idx = Math.max(0, Math.min(C.items.length - 1, i));
  const it = C.items[C.idx];
  zReset();
  document.querySelectorAll('#pageList .pitem').forEach(b => b.classList.toggle('sel', +b.dataset.i === C.idx));
  document.querySelector(`#pageList .pitem[data-i="${C.idx}"]`)?.scrollIntoView({ block: 'nearest' });
  $('#btnPrev').disabled = C.idx === 0; $('#btnNext').disabled = C.idx === C.items.length - 1;
  renderActions(it);
  $('#pageCanvas').hidden = it.t !== 'pdf'; $('#photoPage').hidden = true; $('#detailPage').hidden = true;
  if (it.t === 'pdf') await drawPage(it.p);
  else if (it.t === 'photo') await drawPhotoPage(it);
  else await drawDetailPage(it);
  if (C.items[C.idx] === it) warm(C.idx + 1);
}

async function drawPage(p, zs = 1) {   // zs: 확대한 배율 → 그만큼 촘촘하게 다시 그림 (화면 크기는 그대로)
  const st = $('#stage'), cv = $('#pageCanvas');
  C.task?.cancel();
  const page = await C.pdf.getPage(p), v = page.getViewport({ scale: 1 });
  const fit = Math.min((st.clientWidth - 16) / v.width, (st.clientHeight - 16) / v.height);
  const dpr = Math.min(devicePixelRatio || 1, 2.5);
  const cap = Math.sqrt(12e6 / (v.width * v.height));   // 그림 하나 1,200만 화소까지 (태블릿 메모리)
  const vp = page.getViewport({ scale: Math.min(fit * dpr * zs, Math.max(cap, fit * dpr)) });
  const off = document.createElement('canvas'); off.width = Math.round(vp.width); off.height = Math.round(vp.height);
  C.task = page.render({ canvasContext: off.getContext('2d'), viewport: vp });
  try { await C.task.promise; } catch { return; }          // 다른 페이지로 넘어가면 취소됨
  if (C.items[C.idx]?.p !== p || C.items[C.idx]?.t !== 'pdf') return;
  cv.width = off.width; cv.height = off.height;
  cv.style.width = Math.round(v.width * fit) + 'px'; cv.style.height = Math.round(v.height * fit) + 'px';
  cv.getContext('2d').drawImage(off, 0, 0);
}

async function drawPhotoPage(it) {
  const box = $('#photoPage'); fitA3(box);
  const folder = S.folders.find(f => f.id === C.doc.folderId);
  const fur = furOf(it.p);
  $('#photoInfo').innerHTML = `<h3>${esc(fur || C.doc.name)}</h3>
    <div class="dim">${esc(folder?.name || '')}<br>${fmtDate(it.ins.created)}<br>도면 ${it.p}쪽 뒤 · ${itemLabel(it)}</div>
    <h4>치수 (mm)</h4><div class="dim" id="photoDims">–</div>
    <h4>특이사항</h4><div class="dim">–</div>`;
  $('#photoImg').removeAttribute('src'); box.hidden = false;   // 페이지부터 보여 주고 사진은 되는 대로
  const mk = await DB.get('blobs', MK(it.ins.photos[0]));
  if (C.items[C.idx] !== it) return;
  if (mk?.lines?.length) $('#photoDims').innerHTML = mk.lines.map((L, i) => `${i + 1}. ${esc(DimEditor.valText(L))}`).join('<br>');
  const b = await shownBlob(it.ins.photos[0]);
  if (C.items[C.idx] !== it) return;
  if (C.url) URL.revokeObjectURL(C.url);
  C.url = b ? URL.createObjectURL(b) : '';
  $('#photoImg').src = C.url;
}

function fitA3(box) {
  const st = $('#stage'), W = st.clientWidth - 84, H = st.clientHeight - 16, w = Math.min(W, H * 1.414);   // 좌우 넘김 버튼(‹ ›)에 안 가리게
  box.style.width = w + 'px'; box.style.height = (w / 1.414) + 'px';
}
async function drawDetailPage(it) {
  const box = $('#detailPage'); fitA3(box);
  $('#detTitle').textContent = `${furOf(it.p) || C.doc.name} · 디테일`;
  $('#detNo').textContent = itemLabel(it);
  const n = it.ids.length, cols = n === 1 ? 1 : 2, rows = n <= 2 ? 1 : 2;
  const g = $('#detGrid');
  g.style.gridTemplateColumns = `repeat(${cols},minmax(0,1fr))`; g.style.gridTemplateRows = `repeat(${rows},minmax(0,1fr))`;
  (C.durls || []).forEach(u => URL.revokeObjectURL(u)); C.durls = [];
  g.innerHTML = it.ids.map((id, j) => `<div class="dtile"><div class="im"><img data-d="${j}" alt=""></div>
    <div class="cap"><span class="num">${it.chunk * 4 + j + 1}</span>디테일 ${it.chunk * 4 + j + 1}</div>
    <button class="x dm" data-dm="${esc(id)}" aria-label="이 사진에 치수 넣기">📏 치수</button>
    <button class="x" data-dx="${esc(id)}" aria-label="이 디테일 사진 삭제">✕</button></div>`).join('');
  box.hidden = false;   // 칸부터 보여 주고 그림은 되는 대로 채움
  await Promise.all(it.ids.map(async (id, j) => {
    const b = await shownBlob(id); if (C.items[C.idx] !== it || !b) return;
    const u = URL.createObjectURL(b); C.durls.push(u); g.querySelector(`img[data-d="${j}"]`).src = u;
  }));
}
$('#detGrid').addEventListener('click', async e => {
  const dm = e.target.closest('[data-dm]'); if (dm) return dimPhoto(C.items[C.idx], dm.dataset.dm);
  const x = e.target.closest('[data-dx]'); if (!x) return;
  const it = C.items[C.idx]; if (!confirm('이 디테일 사진을 지울까요?')) return;
  it.ins.details = it.ins.details.filter(id => id !== x.dataset.dx);
  await dropPhoto(x.dataset.dx, it.ins); await DB.put('docs', C.doc);
  await rebuild(); renderList();
  const same = C.items.filter(y => y.t === 'detail' && y.ins.id === it.ins.id);
  show(C.items.indexOf(same[Math.min(it.chunk, same.length - 1)] ?? C.items.find(y => y.t === 'photo' && y.ins.id === it.ins.id)));
  toast('디테일 사진을 지웠습니다');
});

function renderActions(it) {
  const fur = furOf(it.p);
  $('#actions').innerHTML = it.t === 'pdf'
    ? `<button class="btn" data-act="add">＋ ${it.p}쪽 뒤에 사진 페이지<small>📷 촬영${fur ? ` · ${esc(fur)}` : ''}</small></button>
       <button class="btn g" data-act="addFile">🖼 갤러리에서 사진 고르기</button>
       <button class="btn g" data-act="dimPdf">📏 이 도면 쪽에 치수 넣기</button>`
    : it.t === 'photo'
      ? `<button class="btn dimb" data-act="dim">📏 이 사진에 치수 넣기<small>선 긋고 레이저로 재기</small></button>
         <button class="btn g" data-act="detail">📷 디테일 사진 추가<small>지금 ${nDet(it.ins)}장 · 찍는 대로 자동 배치</small></button>
         <div class="row2"><button class="btn g" data-act="retake">📷 다시 찍기</button><button class="btn red" data-act="del">🗑 삭제</button></div>`
      : `<button class="btn" data-act="detail">📷 디테일 한 장 더<small>지금 ${nDet(it.ins)}장</small></button>
         <button class="btn g" data-act="detailFile">🖼 갤러리에서 여러 장 고르기</button>`;
}
let camMode = null;
$('#actions').addEventListener('click', async e => {
  const a = e.target.closest('[data-act]')?.dataset.act; if (!a) return;
  const it = C.items[C.idx];
  const cam = $('#camInput');
  if (a === 'add' || a === 'retake' || a === 'detail') { camMode = a; cam.setAttribute('capture', 'environment'); cam.multiple = false; cam.click(); }
  if (a === 'addFile') { camMode = 'add'; cam.removeAttribute('capture'); cam.multiple = false; cam.click(); }
  if (a === 'dim') return dimPhoto(it, it.ins.photos[0]);
  if (a === 'dimPdf') return dimPdf(it);
  if (a === 'detailFile') { camMode = 'detail'; cam.removeAttribute('capture'); cam.multiple = true; cam.click(); }
  if (a === 'del' && confirm(`${itemLabel(it)} 사진 페이지를 지울까요?${nDet(it.ins) ? `\n디테일 사진 ${nDet(it.ins)}장도 함께 지워집니다.` : ''}`)) {
    for (const p of [...it.ins.photos, ...it.ins.details]) { await DB.del('blobs', p); await DB.del('blobs', MK(p)); }
    C.doc.inserts = C.doc.inserts.filter(x => x.id !== it.ins.id);
    await DB.put('docs', C.doc);
    await rebuild(); renderList(); show(C.idx - 1);
    toast('사진 페이지를 지웠습니다');
  }
});

$('#camInput').addEventListener('change', async e => {
  const files = [...e.target.files]; e.target.value = '';
  const file = files[0];
  if (!file || !C.doc) return;
  if (camMode === 'detail') return addDetails(files);
  try {
    busy('사진 넣는 중…');
    const blob = await shrinkPhoto(file);
    const pid = uid(); await DB.put('blobs', blob, pid);
    const it = C.items[C.idx];
    let target;
    if (camMode === 'retake' && it.t === 'photo') {
      await dropPhoto(it.ins.photos[0], it.ins); it.ins.photos[0] = pid; target = it.ins.id;
    } else {
      const ins = { id: uid(), after: it.p, photos: [pid], created: Date.now() };
      C.doc.inserts.push(ins); target = ins.id;
    }
    await DB.put('docs', C.doc);
    await rebuild(); renderList();
    busy('');
    show(C.items.findIndex(x => x.t === 'photo' && x.ins.id === target));
    toast(camMode === 'retake' ? '사진을 바꿨습니다' : `${it.p}쪽 뒤에 사진 페이지를 넣었습니다`);
  } catch (err) { busy(''); alert('사진을 넣지 못했습니다.\n' + err.message); }
});

async function addDetails(files) {
  const it = C.items[C.idx]; if (it.t === 'pdf') return;
  try {
    for (let k = 0; k < files.length; k++) {
      busy(`디테일 사진 넣는 중… ${k + 1}/${files.length}`);
      const pid = uid(); await DB.put('blobs', await shrinkPhoto(files[k]), pid);
      it.ins.details.push(pid);
    }
    await DB.put('docs', C.doc);
    await rebuild(); renderList(); busy('');
    show(C.items.findLastIndex(x => x.t === 'detail' && x.ins.id === it.ins.id));
    toast(`디테일 사진 ${files.length}장을 넣었습니다 · 모두 ${nDet(it.ins)}장`);
  } catch (err) { busy(''); alert('사진을 넣지 못했습니다.\n' + err.message); }
}

// 폰 사진(수 MB)을 긴 변 2400px로 줄여서 저장 공간 절약. 방향(세로/가로)은 사진 정보대로 맞춤
async function shrinkPhoto(file, max = 2400) {
  let src;
  try { src = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
  catch { src = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = URL.createObjectURL(file); }); }
  const w0 = src.width, h0 = src.height, k = Math.min(1, max / Math.max(w0, h0));
  const c = document.createElement('canvas'); c.width = Math.round(w0 * k); c.height = Math.round(h0 * k);
  c.getContext('2d').drawImage(src, 0, 0, c.width, c.height);
  return await new Promise(res => c.toBlob(res, 'image/jpeg', 0.86));
}

/* ---------- 치수 넣기 (dim.js) ----------
 * 선·측정값·손글씨는 'marks:<원본 사진 id>'에 그을 때마다 자동 저장(나중에 다시 열어 고칠 수 있음).
 * 사진: 저장 버튼 없이도 사진 페이지·디테일 칸·PDF에 치수가 그려져 나옴. 버튼은 삼성노트용 그림 내보내기.
 * 도면 쪽: [저장]하면 치수 그린 그림이 도면 뒤 사진 페이지가 됨(다시 저장하면 바꿔 끼움). */
const MK = id => 'marks:' + id;
async function openDim(key, blob, title, put, extra = {}) {
  const rec = (await DB.get('blobs', MK(key))) || { lines: [], strokes: [], out: null };
  const folder = S.folders.find(f => f.id === C.doc.folderId)?.name || '';
  let goto = null;
  await DimEditor.open({
    blob, title: `${title} · 치수`, lines: rec.lines, strokes: rec.strokes || [], fileBase: `${folder}_${title}`,
    footer: [folder, title, fmtDate(Date.now())].filter(Boolean).join('  ·  '),
    onChange: (lines, strokes) => { rec.lines = lines; rec.strokes = strokes; DB.put('blobs', rec, MK(key)); },
    onSave: async (out, lines) => { rec.lines = lines; const r = await put(out, rec.out); rec.out = r.id; goto = r.goto; await DB.put('blobs', rec, MK(key)); await DB.put('docs', C.doc); },
    onClose: async () => { await rebuild(); renderList(); show(goto ? Math.max(0, C.items.findIndex(goto)) : C.idx); },
    ...extra,
  });
}
// 사진(대표 사진 또는 디테일)에 치수 넣기. 예전 치수 그림을 누르면 그 원본을 연다
async function dimPhoto(it, photoId) {
  const from = !C.own.has(photoId) && C.src.get(photoId);
  if (from?.photo) return dimPhoto(it, from.photo);
  if (from?.pdf) return dimPdf({ p: from.pdf });
  const blob = await DB.get('blobs', photoId); if (!blob) return toast('사진을 찾지 못했습니다');
  await openDim(photoId, blob, furOf(it.p) || C.doc.name, async (out, prevId) => {
    if (prevId && await DB.get('blobs', prevId)) await DB.put('blobs', out, prevId);   // 예전에 만든 그림이 있으면 새것으로 (숨겨 둔 채)
    return { id: prevId || null, goto: null };
  }, {
    saveLabel: '🖼 이미지로 내보내기 (삼성노트·공유)', savedTitle: '이미지를 만들었습니다',
    savedText: '치수는 앱에 자동으로 저장되어 사진 페이지와 PDF에 그대로 들어갑니다.\n삼성노트에 붙이려면 [공유], 파일로 받으려면 [태블릿에 저장]을 누르세요.',
  });
}
// 도면 쪽 → 그 쪽을 이미지로 만들어 치수 넣기, 저장하면 도면 뒤 사진 페이지로
async function dimPdf(it) {
  try {
    busy('도면을 이미지로 만드는 중…');
    const page = await C.pdf.getPage(it.p), v = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: 2400 / Math.max(v.width, v.height) });
    const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
    await page.render({ canvasContext: g, viewport: vp }).promise;
    const blob = await new Promise(res => c.toBlob(res, 'image/jpeg', 0.9));
    busy('');
    await openDim(`pdf:${C.doc.id}:${it.p}`, blob, `${furOf(it.p) || C.doc.name} ${it.p}쪽`, async (out, prevId) => {
      let ins = prevId && C.doc.inserts.find(x => x.photos[0] === prevId);
      if (ins) await DB.put('blobs', out, prevId);
      else { const id = uid(); await DB.put('blobs', out, id); ins = { id: uid(), after: it.p, photos: [id], details: [], created: Date.now() }; C.doc.inserts.push(ins); }
      return { id: ins.photos[0], goto: x => x.t === 'photo' && x.ins.id === ins.id };
    }, {
      saveLabel: '💾 사진 페이지로 저장',
      savedText: '치수 그린 도면을 이 쪽 뒤 사진 페이지에 넣었습니다. 삼성노트에 붙이려면 [공유]나 [태블릿에 저장]을 누르세요.',
      askSave: '도면에 넣은 치수를 아직 사진 페이지로 저장하지 않았습니다.\n지금 저장할까요? ([취소]: 치수는 남겨 두고 그냥 나가기)',
    });
  } catch (err) { busy(''); alert('치수 화면을 열지 못했습니다.\n' + err.message); }
}

/* ---------- PDF 한 파일로 내보내기 ----------
 * 앱 화면 순서 그대로: 도면 쪽은 원본 그대로(확대해도 선명), 사진·디테일 페이지는 A3 가로 이미지로 */
const A3 = [1190.55, 841.89], PX = [2480, 1754];   // A3 가로 (pt) / 150dpi 그림 크기
const FONT = '"Noto Sans KR","Malgun Gothic",system-ui,sans-serif';
function fitDraw(g, im, x, y, w, h) {
  const k = Math.min(w / im.width, h / im.height), dw = im.width * k, dh = im.height * k;
  g.drawImage(im, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}
// 사진 그림: 치수가 있으면 그려 넣은 캔버스, 없으면 원본 (쓴 뒤 close)
async function pictureOf(id) {
  const b = await DB.get('blobs', id); if (!b) return null;
  const c = await DimEditor.marked(b, await DB.get('blobs', MK(id)));
  if (c) return { im: c, close() { c.width = 0; } };
  const im = await createImageBitmap(b); return { im, close() { im.close(); } };
}
function canvasPage() { const c = document.createElement('canvas'); [c.width, c.height] = PX; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); return [c, g]; }
const label = it => it.t === 'pdf' ? `${it.p}쪽` : `${it.p}-${it.n}쪽`;

async function photoPageImage(d, it, folder) {
  const [c, g] = canvasPage(), [W, H] = PX, pad = 36, pw = (W - pad * 3) * 2 / 3, fur = d.labels?.[it.p - 1] || '';
  g.fillStyle = '#2a2d31'; g.fillRect(pad, pad, pw, H - pad * 2);
  const pic = await pictureOf(it.ins.photos[0]); if (pic) { fitDraw(g, pic.im, pad, pad, pw, H - pad * 2); pic.close(); }
  const x = pad * 2 + pw + 24, mw = W - x - pad; let y = pad + 60;
  g.fillStyle = '#ddd'; g.fillRect(pad * 2 + pw, pad, 2, H - pad * 2);
  const text = (t, size, color = '#1d2228', weight = 400) => { g.font = `${weight} ${size}px ${FONT}`; g.fillStyle = color; g.fillText(t, x, y, mw); y += size * 1.5; };
  const head = t => { y += 20; g.fillStyle = '#ddd'; g.fillRect(x, y - 30, mw, 2); y += 20; text(t, 34, '#1d2228', 700); };
  g.textBaseline = 'alphabetic';
  text(fur || d.name, 60, '#1d2228', 700);
  text(folder, 32, '#6b7580'); text(fmtDate(it.ins.created), 32, '#6b7580'); text(`도면 ${it.p}쪽 뒤 · ${label(it)}`, 32, '#6b7580');
  head('치수 (mm)');
  const mk = await DB.get('blobs', MK(it.ins.photos[0]));
  if (mk?.lines?.length) mk.lines.forEach((L, i) => text(`${i + 1}.  ${DimEditor.valText(L)}`, 38, '#1d2228', 600));
  else text('–', 32, '#6b7580');
  head('특이사항'); text('–', 32, '#6b7580');
  return c;
}
async function detailPageImage(d, it) {
  const [c, g] = canvasPage(), [W, H] = PX, pad = 36, fur = d.labels?.[it.p - 1] || '';
  g.textBaseline = 'alphabetic';
  g.font = `700 34px ${FONT}`; g.fillStyle = '#1d2228'; g.textAlign = 'left'; g.fillText(`${fur || d.name} · 디테일`, pad, pad + 30);
  g.font = `400 30px ${FONT}`; g.fillStyle = '#6b7580'; g.textAlign = 'right'; g.fillText(label(it), W - pad, pad + 30); g.textAlign = 'left';
  const n = it.ids.length, cols = n === 1 ? 1 : 2, rows = n <= 2 ? 1 : 2, gap = 40, top = pad + 60, cap = 50;
  const tw = (W - pad * 2 - gap * (cols - 1)) / cols, th = (H - top - pad - gap * (rows - 1)) / rows;
  for (let j = 0; j < n; j++) {
    const x = pad + (j % cols) * (tw + gap), y = top + Math.floor(j / cols) * (th + gap), no = it.chunk * 4 + j + 1;
    g.fillStyle = '#2a2d31'; g.fillRect(x, y, tw, th - cap);
    const pic = await pictureOf(it.ids[j]); if (pic) { fitDraw(g, pic.im, x, y, tw, th - cap); pic.close(); }
    g.fillStyle = '#e8483f'; g.beginPath(); g.arc(x + 18, y + th - cap / 2, 17, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#fff'; g.font = `800 22px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(no), x + 18, y + th - cap / 2 + 1);
    g.fillStyle = '#1d2228'; g.font = `400 28px ${FONT}`; g.textAlign = 'left'; g.fillText(`디테일 ${no}`, x + 46, y + th - cap / 2 + 1);
    g.textBaseline = 'alphabetic';
  }
  return c;
}
async function exportDoc(id) {
  try {
    busy('PDF 만드는 중…');
    const d = await DB.get('docs', id); if (!d) return busy('');
    const folder = S.folders.find(f => f.id === d.folderId)?.name || (await DB.get('folders', d.folderId))?.name || '';
    const bytes = new Uint8Array(await (await DB.get('blobs', d.pdfBlobId)).arrayBuffer());
    const { PDFDocument } = PDFLib, out = await PDFDocument.create();
    let src = null, raster = null;
    try { src = await PDFDocument.load(bytes, { ignoreEncryption: true }); } catch { /* 원본을 못 읽으면 그림으로 */ }
    const items = itemsOf(d, (await scanOuts(d)).hide);
    const addImage = async c => {
      const jpg = await (await new Promise(r => c.toBlob(r, 'image/jpeg', 0.88))).arrayBuffer();
      const img = await out.embedJpg(jpg), pg = out.addPage(A3);
      pg.drawImage(img, { x: 0, y: 0, width: A3[0], height: A3[1] });
    };
    for (let k = 0; k < items.length; k++) {
      const it = items[k];
      busy(`PDF 만드는 중… ${k + 1}/${items.length}쪽`);
      if (it.t === 'pdf') {
        let ok = false;
        if (src) try { const [pg] = await out.copyPages(src, [it.p - 1]); out.addPage(pg); ok = true; } catch {}
        if (!ok) {   // 원본 쪽을 옮길 수 없으면 고해상도 그림으로
          raster ??= await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
          const page = await raster.getPage(it.p), v = page.getViewport({ scale: 1 });
          const vp = page.getViewport({ scale: 3000 / Math.max(v.width, v.height) });
          const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
          const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
          await page.render({ canvasContext: g, viewport: vp }).promise;
          const jpg = await (await new Promise(r => c.toBlob(r, 'image/jpeg', 0.9))).arrayBuffer();
          const img = await out.embedJpg(jpg), pg = out.addPage([v.width, v.height]);
          pg.drawImage(img, { x: 0, y: 0, width: v.width, height: v.height });
        }
      } else if (it.t === 'photo') await addImage(await photoPageImage(d, it, folder));
      else await addImage(await detailPageImage(d, it));
    }
    raster?.destroy();
    out.setTitle(`${folder} ${d.name} 실측`);
    const pdf = await out.save();
    const t = new Date(), p2 = n => String(n).padStart(2, '0');
    const name = `${[folder, d.name].filter(Boolean).join('_')}_실측_${t.getFullYear()}${p2(t.getMonth() + 1)}${p2(t.getDate())}.pdf`.replace(/[\\/:*?"<>|]/g, '_');
    busy('');
    DimEditor.offer(new File([pdf], name, { type: 'application/pdf' }),
      `${items.length}쪽 · ${(pdf.length / 1048576).toFixed(1)}MB\n[태블릿에 저장]은 '내 파일 → 다운로드'에, [공유]는 카톡·드라이브로 보낼 수 있습니다.`, 'PDF를 만들었습니다');
  } catch (err) { busy(''); alert('PDF를 만들지 못했습니다.\n' + err.message); }
}
$('#btnExport').addEventListener('click', () => C.doc && exportDoc(C.doc.id));

/* 넘기기: 버튼, 화면 밀기, 키보드 화살표
 * 확대 (2026-12-18 오룡고): 도면 쪽·사진 페이지를 두 손가락으로 벌려 확대, 한 손가락으로 이동, 두 번 톡 = 확대/원래대로, PC는 마우스 휠.
 * 확대했을 때는 밀어도 안 넘어감 (‹ › 버튼은 됨). 도면은 손을 떼면 그 배율로 다시 그려 글씨가 선명해짐 */
$('#btnPrev').addEventListener('click', () => show(C.idx - 1));
$('#btnNext').addEventListener('click', () => show(C.idx + 1));
const Z = { s: 1, x: 0, y: 0, el: null, rt: 0 };
const zEl = () => { const it = C.items[C.idx]; return it?.t === 'pdf' ? $('#pageCanvas') : it?.t === 'photo' ? $('#photoPage') : null; };
function zApply() {
  if (!Z.el) return;
  Z.el.style.transformOrigin = '0 0';
  Z.el.style.transform = Z.s === 1 ? '' : `translate(${Z.x}px,${Z.y}px) scale(${Z.s})`;
  $('#zoomReset').hidden = Z.s === 1;
}
function zReset() {
  if (Z.el) Z.el.style.transform = '';
  Z.s = 1; Z.x = Z.y = 0; Z.el = null; clearTimeout(Z.rt); $('#zoomReset').hidden = true;
}
function zClamp() {   // 확대한 그림이 화면 밖으로 다 나가지 않게
  const st = $('#stage'), W = st.clientWidth, H = st.clientHeight, el = Z.el, m = 40;
  const bx = el.offsetLeft, by = el.offsetTop, w = el.offsetWidth * Z.s, h = el.offsetHeight * Z.s;
  Z.x = w > W - 2 * m ? Math.min(m - bx, Math.max(W - m - bx - w, Z.x)) : (W - w) / 2 - bx;
  Z.y = h > H - 2 * m ? Math.min(m - by, Math.max(H - m - by - h, Z.y)) : (H - h) / 2 - by;
}
function zSharp() {   // 도면: 손 뗀 뒤 그 배율로 선명하게 다시 그림
  clearTimeout(Z.rt);
  const it = C.items[C.idx]; if (it?.t !== 'pdf') return;
  Z.rt = setTimeout(() => { if (C.items[C.idx] === it && Z.s > 1) drawPage(it.p, Z.s); }, 350);
}
function zTo(s2, fx, fy) {   // (fx, fy) 화면 칸 안의 점을 그 자리에 두고 배율 바꾸기
  Z.el ||= zEl(); if (!Z.el) return;
  s2 = Math.min(8, Math.max(1, s2));
  const bx = Z.el.offsetLeft, by = Z.el.offsetTop;
  Z.x = fx - bx - (fx - bx - Z.x) * s2 / Z.s; Z.y = fy - by - (fy - by - Z.y) * s2 / Z.s; Z.s = s2;
  if (s2 === 1) Z.x = Z.y = 0; else zClamp();
  zApply();
}
$('#zoomReset').addEventListener('click', () => { const z = Z.s; zReset(); if (z > 1 && C.items[C.idx]?.t === 'pdf') drawPage(C.items[C.idx].p); });
{
  const st = $('#stage'), P = new Map();
  let g = null, multi = false, tap = null;
  const loc = e => { const r = st.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const pinchStart = () => {
    const [a, b] = [...P.values()];
    g = { pinch: true, d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, m0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, s0: Z.s, x0: Z.x, y0: Z.y };
  };
  const panStart = p => { g = { p0: p, x0: Z.x, y0: Z.y, t: Date.now() }; };
  st.addEventListener('pointerdown', e => {
    if (e.target.closest('button')) return;
    if (!P.size) { multi = false; Z.el ||= zEl(); }
    P.set(e.pointerId, loc(e));
    try { st.setPointerCapture(e.pointerId); } catch {}
    if (P.size === 2 && Z.el) { multi = true; pinchStart(); }
    else if (P.size === 1) panStart(P.get(e.pointerId));
  });
  st.addEventListener('pointermove', e => {
    if (!P.has(e.pointerId) || !g) return;
    P.set(e.pointerId, loc(e));
    if (g.pinch && P.size >= 2) {
      const [a, b] = [...P.values()], d = Math.hypot(a.x - b.x, a.y - b.y), m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const s = Math.min(8, Math.max(1, g.s0 * d / g.d0)), bx = Z.el.offsetLeft, by = Z.el.offsetTop;
      Z.x = m.x - bx - (g.m0.x - bx - g.x0) / g.s0 * s; Z.y = m.y - by - (g.m0.y - by - g.y0) / g.s0 * s; Z.s = s;
      if (s === 1) Z.x = Z.y = 0; else zClamp();
      zApply();
    } else if (!g.pinch && Z.s > 1 && Z.el) {
      const p = P.get(e.pointerId); Z.x = g.x0 + p.x - g.p0.x; Z.y = g.y0 + p.y - g.p0.y; zClamp(); zApply();
    }
  });
  const up = e => {
    if (!P.has(e.pointerId)) return;
    const p = loc(e); P.delete(e.pointerId);
    if (g?.pinch) { if (P.size === 1) panStart([...P.values()][0]); else if (!P.size) g = null; zSharp(); return; }
    if (P.size || !g) return;
    const dx = p.x - g.p0.x, dy = p.y - g.p0.y, quick = Date.now() - g.t < 300, wasZoomed = Z.s > 1; g = null;
    if (multi || e.type === 'pointercancel') return;
    if (wasZoomed) zSharp();
    else if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) { show(C.idx + (dx < 0 ? 1 : -1)); return; }
    if (quick && Math.hypot(dx, dy) < 12) {   // 두 번 톡
      if (tap && Date.now() - tap.t < 350 && Math.hypot(p.x - tap.x, p.y - tap.y) < 40) {
        tap = null;
        if (Z.s > 1) $('#zoomReset').click(); else { zTo(2.5, p.x, p.y); zSharp(); }
      } else tap = { t: Date.now(), x: p.x, y: p.y };
    }
  };
  st.addEventListener('pointerup', up); st.addEventListener('pointercancel', up);
  st.addEventListener('wheel', e => {   // PC: 휠로 확대
    if (!zEl()) return; e.preventDefault();
    const p = loc(e); zTo(Z.s * (e.deltaY < 0 ? 1.2 : 1 / 1.2), p.x, p.y); zSharp();
  }, { passive: false });
}
addEventListener('keydown', e => {
  if ($('#doc').hidden) return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown') show(C.idx + 1);
  if (e.key === 'ArrowLeft' || e.key === 'PageUp') show(C.idx - 1);
});
let rt; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (C.doc) show(C.idx); }, 200); });

$('#btnRotateOk').addEventListener('click', () => document.body.classList.add('portrait-ok'));

/* ---------- 시작 ---------- */
(async () => {
  try { await DB.open(); }
  catch (err) { alert('폰 저장 공간을 열지 못했습니다.\n' + err.message); return; }
  await renderHome();
  Backup.start({ DB, MK, itemsOf, S, busy, toast, renderHome, fmtDate, esc });
  history.replaceState({}, '', location.pathname);
  if ('serviceWorker' in navigator) {
    // 새 버전이 들어오면 한 번 자동으로 다시 열기 (치수 화면에서 작업 중일 때는 하지 않음)
    const had = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (had && !DimEditor.isOpen()) location.reload(); });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => r.update()).catch(() => {});
  }
})();
}
