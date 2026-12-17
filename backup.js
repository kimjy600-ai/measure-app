/* 현장 폴더 백업 (v0.6)
 * - 백업 파일(.zip): 현장 폴더 하나 = 파일 하나. 안에 backup.json(문서·치수 값), 치수.txt(사람이 읽는 치수 목록), files/(도면 PDF·사진).
 *   태블릿에서 [백업 파일로 내보내기] → 퀵쉐어·드라이브로 PC에 보냄 → PC 앱 [백업 불러오기] 또는 '실측' 폴더에 넣어 두면 자동으로 들어옴.
 * - PC '실측' 폴더 연결(크롬 PC만): 열 때 폴더의 .zip·현장 폴더를 읽어 새것이면 가져오고, 고친 내용은 '실측/<현장 이름>/'에 풀어서 저장.
 *   그 폴더가 구글 드라이브와 동기화되면 드라이브에도 저절로 올라감. 가져온 .zip은 '실측/_가져온 백업/'으로 옮김.
 * app.js의 DB, MK, itemsOf, fmtDate, busy, toast, renderHome, S를 start()로 받아 씀. */
const Backup = (() => {
  const FORMAT = 1, enc = new TextEncoder(), dec = new TextDecoder();
  let DB, MK, itemsOf, S, busy, toast, renderHome, fmtDate, esc;   // app.js가 start()로 넘겨줌

  /* ---------- zip (압축 없이 묶기. PDF·사진은 이미 압축되어 있음) ---------- */
  const CRC = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; CRC[n] = c >>> 0; }
  function crc32(u8) { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  function dosTime(t) {
    const d = new Date(t);
    return [(d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()];
  }
  async function zip(entries, prog) {
    const parts = [], cent = [], [tm, dt] = dosTime(Date.now()); let off = 0;
    for (let i = 0; i < entries.length; i++) {
      prog?.(i + 1, entries.length);
      const { name, blob } = entries[i], data = new Uint8Array(await blob.arrayBuffer()), c = crc32(data), nm = enc.encode(name);
      const L = new DataView(new ArrayBuffer(30));
      L.setUint32(0, 0x04034b50, true); L.setUint16(4, 20, true); L.setUint16(6, 0x0800, true); L.setUint16(8, 0, true);
      L.setUint16(10, tm, true); L.setUint16(12, dt, true); L.setUint32(14, c, true); L.setUint32(18, data.length, true); L.setUint32(22, data.length, true);
      L.setUint16(26, nm.length, true); L.setUint16(28, 0, true);
      parts.push(L.buffer, nm, blob);
      const H = new DataView(new ArrayBuffer(46));
      H.setUint32(0, 0x02014b50, true); H.setUint16(4, 20, true); H.setUint16(6, 20, true); H.setUint16(8, 0x0800, true); H.setUint16(10, 0, true);
      H.setUint16(12, tm, true); H.setUint16(14, dt, true); H.setUint32(16, c, true); H.setUint32(20, data.length, true); H.setUint32(24, data.length, true);
      H.setUint16(28, nm.length, true); H.setUint32(42, off, true);
      cent.push(H.buffer, nm);
      off += 30 + nm.length + data.length;
    }
    const cdSize = cent.reduce((a, x) => a + x.byteLength, 0), E = new DataView(new ArrayBuffer(22));
    E.setUint32(0, 0x06054b50, true); E.setUint16(8, entries.length, true); E.setUint16(10, entries.length, true);
    E.setUint32(12, cdSize, true); E.setUint32(16, off, true);
    return new Blob([...parts, ...cent, E.buffer], { type: 'application/zip' });
  }
  // zip 읽기 → 이름별 꺼내기 함수
  async function unzip(file) {
    const tl = Math.min(file.size, 65557), tail = new DataView(await file.slice(file.size - tl).arrayBuffer());
    let e = -1; for (let i = tl - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error('백업 파일(zip)이 아니거나 깨졌습니다');
    const n = tail.getUint16(e + 10, true), cdSize = tail.getUint32(e + 12, true), cdOff = tail.getUint32(e + 16, true);
    const cd = new DataView(await file.slice(cdOff, cdOff + cdSize).arrayBuffer()), map = new Map();
    for (let k = 0, p = 0; k < n; k++) {
      const method = cd.getUint16(p + 10, true), size = cd.getUint32(p + 20, true), nl = cd.getUint16(p + 28, true),
        el = cd.getUint16(p + 30, true), cl = cd.getUint16(p + 32, true), lho = cd.getUint32(p + 42, true);
      const name = dec.decode(new Uint8Array(cd.buffer, p + 46, nl));
      p += 46 + nl + el + cl;
      if (!name.endsWith('/')) map.set(name, { method, size, lho });
    }
    return async name => {
      const z = map.get(name); if (!z) return null;
      const h = new DataView(await file.slice(z.lho, z.lho + 30).arrayBuffer()), st = z.lho + 30 + h.getUint16(26, true) + h.getUint16(28, true);
      const b = file.slice(st, st + z.size);
      return z.method === 8 ? await new Response(b.stream().pipeThrough(new DecompressionStream('deflate-raw'))).blob() : b;
    };
  }

  /* ---------- 현장 폴더 → 백업 내용 ---------- */
  const extOf = b => /pdf/.test(b?.type) ? 'pdf' : /png/.test(b?.type) ? 'png' : 'jpg';
  // 문서 하나가 쓰는 저장 칸(파일·치수) 이름 전부
  function refsOf(d) {
    const files = [d.pdfBlobId], marks = [];
    for (const ins of d.inserts) for (const id of [...ins.photos, ...(ins.details || [])]) { files.push(id); marks.push(MK(id)); }
    for (let p = 1; p <= d.pages; p++) marks.push(MK(`pdf:${d.id}:${p}`));
    return { files, marks };
  }
  async function gather(fid) {
    const folder = await DB.get('folders', fid); if (!folder) throw new Error('현장 폴더를 찾지 못했습니다');
    const docs = (await DB.all('docs')).filter(d => d.folderId === fid).sort((a, b) => a.created - b.created);
    const files = {}, marks = {}, blobs = new Map();
    for (const d of docs) {
      const r = refsOf(d);
      for (const id of r.files) { const b = await DB.get('blobs', id); if (b) { files[id] = `files/${id}.${extOf(b)}`; blobs.set(id, b); } }
      for (const k of r.marks) { const m = await DB.get('blobs', k); if (m) marks[k] = m; }
    }
    const meta = { app: '실측 노트', format: FORMAT, saved: Date.now(), folder, docs, files, marks };
    return { meta, blobs, text: summary(meta) };
  }
  // 치수.txt: 페이지 순서대로 치수 값 (사람과 Claude가 읽는 용)
  function summary(meta) {
    const L = [`현장: ${meta.folder.name}`, `백업: ${fmtDate(meta.saved)}`, '치수 값은 같은 선을 여러 번 잰 것 중 가장 작은 값(mm). 괄호 안은 잰 값 전부.', ''];
    const no = i => i < 20 ? String.fromCharCode(0x2460 + i) : `(${i + 1})`;
    const dims = rec => (rec?.lines || []).map((l, i) => {
      const r = l.r || [], fi = l.f ? r.map((_, j) => j).filter(j => l.f[j]).pop() ?? -1 : -1, p = r.filter((_, j) => !l.f?.[j]);
      const v = fi >= 0 ? r[fi] : p.length ? Math.min(...p) : null, fx = fi >= 0 ? l.f[fi] : null;
      return `    ${no(i)} ${v == null ? '— (안 잼)' : v.toLocaleString('ko-KR')}${fx ? `  (= ${fx})` : ''}${r.length > 1 ? `  (${r.join(', ')})` : ''}${fi < 0 && p.length > 1 && Math.max(...p) - v > 10 ? '  ⚠ 차이 큼' : ''}`;
    });
    const ink = rec => rec?.strokes?.length ? [`    + 손글씨 ${rec.strokes.length}획 (그림으로만 있음)`] : [];
    for (const d of meta.docs) {
      L.push(`■ ${d.name}  (도면 ${d.pages}쪽)`);
      let any = false;
      for (const it of itemsOf(d)) {
        const fur = d.labels?.[it.p - 1] ? ` ${d.labels[it.p - 1]}` : '';
        const recs = it.t === 'pdf' ? [[`도면 ${it.p}쪽${fur}`, meta.marks[MK(`pdf:${d.id}:${it.p}`)]]]
          : it.t === 'photo' ? [[`${it.p}-${it.n}쪽${fur} 사진 (files/${meta.files[it.ins.photos[0]]?.slice(6) || '없음'})`, meta.marks[MK(it.ins.photos[0])]]]
          : it.ids.map((id, k) => [`${it.p}-${it.n}쪽${fur} 디테일 ${k + 1} (files/${meta.files[id]?.slice(6) || '없음'})`, meta.marks[MK(id)]]);
        for (const [title, rec] of recs) {
          const rows = [...dims(rec), ...ink(rec)];
          if (it.t === 'pdf' && !rows.length) continue;
          L.push(`  ${title}`, ...(rows.length ? rows : ['    (치수 없음)'])); any = true;
        }
      }
      if (!any) L.push('  (사진·치수 없음)');
      L.push('');
    }
    return L.join('\r\n');
  }
  const safe = s => String(s).replace(/[\\/:*?"<>|]/g, '_').trim() || '현장';
  const stamp = t => fmtDate(t).replace(/[-:]/g, '').replace(' ', '-');

  /* ---------- 백업 파일 만들기 (태블릿·PC) ---------- */
  async function exportFolder(fid) {
    try {
      busy('백업 파일 만드는 중…');
      const { meta, blobs, text } = await gather(fid);
      const entries = [{ name: 'backup.json', blob: new Blob([JSON.stringify(meta)], { type: 'application/json' }) },
        { name: '치수.txt', blob: new Blob(['﻿' + text], { type: 'text/plain' }) }];
      for (const [id, b] of blobs) entries.push({ name: meta.files[id], blob: b });
      const z = await zip(entries, (i, n) => busy(`백업 파일 만드는 중… ${i}/${n}`));
      const name = `${safe(meta.folder.name)}_실측백업_${stamp(meta.saved)}.zip`, file = new File([z], name, { type: 'application/zip' });
      mark(fid, { synced: meta.saved });
      busy('');
      if (dir && await granted()) { await writeOut(fid); toast('백업했습니다 · 실측 폴더에도 저장'); }
      if (navigator.canShare?.({ files: [file] }) && confirm(`백업 파일을 만들었습니다 (${(file.size / 1048576).toFixed(1)}MB).\n\n[확인]: 공유 (퀵쉐어·드라이브로 보내기)\n[취소]: 이 기기에 파일로 저장`)) {
        try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
      }
      const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 60000);
      toast(`'${name}' 저장 · 다운로드 폴더에 있습니다`);
    } catch (err) { busy(''); alert('백업 파일을 만들지 못했습니다.\n' + err.message); }
  }

  /* ---------- 백업 불러오기 ---------- */
  // get(name) → Blob. 같은 현장이 이미 있으면 그 현장을 백업 내용으로 바꿈
  async function restore(get, { ask = true, from = '백업' } = {}) {
    const mj = await get('backup.json'); if (!mj) throw new Error('backup.json이 없습니다 (실측 노트 백업이 아닙니다)');
    const meta = JSON.parse(await mj.text());
    if (meta.format > FORMAT) throw new Error('더 새 버전의 앱에서 만든 백업입니다. 앱을 새로 고친 뒤 다시 해 보세요');
    const old = await DB.get('folders', meta.folder.id);
    // 파일이 다 있는지 먼저 확인 (드라이브가 아직 다 내려받지 못한 폴더면 손대지 않고 다음에 다시)
    const got = new Map(), miss = [];
    for (const id of Object.keys(meta.files)) { let b = null; try { b = await get(meta.files[id]); } catch { } if (b) got.set(id, b); else miss.push(meta.files[id]); }
    if (miss.length) { const e = new Error(`파일 ${miss.length}개가 아직 없습니다 (${miss.slice(0, 3).join(', ')}…)`); e.incomplete = true; throw e; }
    if (old && ask && !confirm(`'${old.name}' 현장이 이미 있습니다.\n${from} 내용(${fmtDate(meta.saved)})으로 바꿀까요?\n이 기기에서 그 뒤에 고친 것은 없어집니다.`)) return null;
    quiet = true;
    try {
      const keep = new Set([...Object.keys(meta.files), ...Object.keys(meta.marks)]);
      let i = 0; const ids = Object.keys(meta.files);
      for (const id of ids) {
        busy(`${from} 가져오는 중… ${++i}/${ids.length}`);
        const b = got.get(id);
        const ext = meta.files[id].split('.').pop();
        // 내용을 통째로 복사해 넣음 (파일을 가리키기만 하면 원본 zip을 옮기거나 지울 때 사진이 사라짐)
        await DB.put('blobs', new Blob([await b.arrayBuffer()], { type: ext === 'pdf' ? 'application/pdf' : ext === 'png' ? 'image/png' : 'image/jpeg' }), id);
      }
      for (const [k, m] of Object.entries(meta.marks)) await DB.put('blobs', m, k);
      const oldDocs = (await DB.all('docs')).filter(d => d.folderId === meta.folder.id);
      for (const d of meta.docs) await DB.put('docs', d);
      await DB.put('folders', { ...old, ...meta.folder });
      const now = new Set(meta.docs.map(d => d.id));
      for (const d of oldDocs) {   // 백업에 없는 예전 것 치우기
        const r = refsOf(d);
        for (const k of [...r.files, ...r.marks]) if (!keep.has(k)) await DB.del('blobs', k);
        if (!now.has(d.id)) await DB.del('docs', d.id);
      }
    } finally { quiet = false; busy(''); }
    mark(meta.folder.id, { synced: meta.saved, changed: 0 });
    return meta;
  }
  async function importFile(file) {
    try {
      busy('백업 파일 읽는 중…');
      const meta = await restore(await unzip(file)); busy('');
      if (!meta) return;
      S.folderId = meta.folder.id; await renderHome();
      toast(`'${meta.folder.name}' 현장을 불러왔습니다 · PDF ${meta.docs.length}개`);
      if (dir && await granted()) writeOut(meta.folder.id);
    } catch (err) { busy(''); alert('백업을 불러오지 못했습니다.\n' + err.message); }
  }

  /* ---------- 고친 시각 기록 (이 기기 안에서만) ---------- */
  let quiet = false, timer = null;
  const st = () => JSON.parse(localStorage.getItem('bk') || '{}');
  function mark(fid, v) { const s = st(); s[fid] = { ...s[fid], ...v }; localStorage.setItem('bk', JSON.stringify(s)); }
  // 저장할 때마다 app.js가 부름: 지금 보는 현장이 바뀌었다고 적고, PC 폴더가 연결돼 있으면 잠시 뒤 폴더에 저장
  function touch(fid, blobId) {
    if (quiet || !fid) return;
    mark(fid, { changed: Date.now() });
    if (blobId) for (const key of ['bkBlobs', 'bkBlobsDrive']) { const s = new Set(JSON.parse(localStorage.getItem(key) || '[]')); s.add(blobId); localStorage.setItem(key, JSON.stringify([...s])); }
    if (dir) { clearTimeout(timer); timer = setTimeout(() => flush(), 20000); }
    window.Drive?.changed();
  }

  /* ---------- PC '실측' 폴더 연결 ---------- */
  let dir = null, scanned = new Map();   // 폴더 id → 그 현장의 하위 폴더
  // 폴더 연결은 PC만. 요즘 안드로이드 크롬도 폴더 고르기가 되지만 태블릿은 드라이브 올리기를 씀 (손가락이 주 입력이면 태블릿으로 봄)
  const touchFirst = navigator.maxTouchPoints > 0 && matchMedia('(pointer: coarse)').matches;
  const canLink = 'showDirectoryPicker' in window && !touchFirst;
  async function granted(ask) {
    if (!dir) return false;
    let p = await dir.queryPermission({ mode: 'readwrite' });
    if (p !== 'granted' && ask) p = await dir.requestPermission({ mode: 'readwrite' });
    return p === 'granted';
  }
  async function link() {
    try { dir = await showDirectoryPicker({ id: 'measure-silcheuk', mode: 'readwrite' }); }
    catch (e) { if (e.name !== 'AbortError') alert('폴더를 열지 못했습니다.\n' + e.message); return; }
    await DB.put('blobs', dir, 'cfg:dir');
    renderSide(); await syncIn();
    for (const f of await DB.all('folders')) await writeOut(f.id);
    toast(`'${dir.name}' 폴더에 연결했습니다`);
  }
  async function unlink() { if (!confirm('실측 폴더 연결을 끊을까요?\n(폴더 안의 파일은 그대로 둡니다)')) return; dir = null; await DB.del('blobs', 'cfg:dir'); renderSide(); }
  async function readJSON(fh) { return JSON.parse(await (await fh.getFile()).text()); }
  // 폴더에서 새 백업 찾아 가져오기: .zip(받은 백업) → 하위 현장 폴더 순
  let syncing = false;
  async function syncIn() {
    if (syncing) return;   // 이미 읽는 중이면 또 읽지 않음
    if (!(await granted())) return renderSide();
    let n = 0; syncing = true;
    try {
      const zips = [], subs = []; scanned = new Map();
      for await (const [name, h] of dir.entries()) {
        if (h.kind === 'file' && /\.zip$/i.test(name)) zips.push(h);
        else if (h.kind === 'directory' && !name.startsWith('_')) {
          try { const m = await readJSON(await h.getFileHandle('backup.json')); scanned.set(m.folder.id, h); subs.push([h, m]); } catch { }
        }
      }
      const zl = [];
      for (const h of zips) { try { const f = await h.getFile(), get = await unzip(f), m = JSON.parse(await (await get('backup.json')).text()); zl.push([h, get, m]); } catch { } }
      zl.sort((a, b) => a[2].saved - b[2].saved);
      for (const [h, get, m] of zl) {
        try { if (await takeIn(get, m, `받은 백업 파일 '${h.name}'`)) n++; else if (!(await done(m))) continue; await stash(h); }
        catch (e) { console.warn(e); toast(`'${h.name}'을(를) 불러오지 못했습니다: ${e.message}`); }
      }
      for (const [h, m] of subs) {
        const get = async name => { let d = h; const ps = name.split('/'); for (const p of ps.slice(0, -1)) d = await d.getDirectoryHandle(p); return (await d.getFileHandle(ps.at(-1))).getFile(); };
        try { if (await takeIn(get, m, `실측 폴더의 '${h.name}'`)) n++; } catch (e) { console.warn(e); toast(`'${h.name}'을(를) 불러오지 못했습니다: ${e.message}`); }
      }
    } catch (err) { busy(''); console.warn(err); toast('실측 폴더를 읽지 못했습니다: ' + err.message); }
    finally { syncing = false; }
    if (n) { await renderHome(); toast(`실측 폴더에서 현장 ${n}개를 새로 불러왔습니다`); }
    renderSide();
  }
  // 새것이면 가져옴. 이 기기에서 그 뒤에 고친 게 있으면 물어봄
  async function takeIn(get, m, from) {
    const s = st()[m.folder.id] || {}, have = await DB.get('folders', m.folder.id);
    if (have && m.saved <= (s.synced || 0)) return false;
    const mine = have && (s.changed || 0) > (s.synced || 0);
    if (mine && !confirm(`${from}이(가) 더 새것입니다 (${fmtDate(m.saved)}).\n그런데 이 PC에서도 '${have.name}' 현장을 고쳤습니다.\n\n[확인]: 받은 것으로 바꾸기 (이 PC에서 고친 것은 없어짐)\n[취소]: 이 PC 것 그대로 두기`)) {
      mark(m.folder.id, { synced: m.saved, changed: Date.now() }); flush(); return false;   // 이 PC 것을 폴더에 다시 씀
    }
    let r;
    try { r = await restore(get, { ask: false, from }); }
    catch (e) { if (e.incomplete) { console.info('아직 다 안 내려옴:', from, e.message); return false; } throw e; }
    if (r) await writeOut(r.folder.id);
    return !!r;
  }
  // 이 백업 내용이 이미 이 기기에 반영됐는지 (다 안 내려온 zip은 옮기지 않고 다음에 다시)
  async function done(m) { return (st()[m.folder.id]?.synced || 0) >= m.saved; }
  // 가져온 .zip은 '_가져온 백업'으로 옮김 (폴더가 어지럽지 않게, 지우지는 않음)
  async function stash(h) {
    try {
      const to = await dir.getDirectoryHandle('_가져온 백업', { create: true });
      try { await to.removeEntry(h.name); } catch { }
      if (h.move) return await h.move(to);
      const w = await (await to.getFileHandle(h.name, { create: true })).createWritable(); await w.write(await h.getFile()); await w.close();
      await dir.removeEntry(h.name);
    } catch (e) { console.warn('zip 옮기기 실패', e); }
  }
  // 현장 하나를 '실측/<현장 이름>/'에 풀어서 저장. 바뀐 파일만 씀
  async function writeOut(fid) {
    if (!(await granted())) return;
    const { meta, blobs, text } = await gather(fid);
    let sub = scanned.get(fid);
    if (!sub) { sub = await dir.getDirectoryHandle(safe(meta.folder.name), { create: true }); scanned.set(fid, sub); }
    const fd = await sub.getDirectoryHandle('files', { create: true }), want = new Map(), dirty = new Set(JSON.parse(localStorage.getItem('bkBlobs') || '[]'));
    for (const [id, b] of blobs) want.set(meta.files[id].slice(6), [id, b]);
    for await (const [name, h] of fd.entries()) if (h.kind === 'file' && !want.has(name)) await fd.removeEntry(name);
    for (const [name, [id, b]] of want) {
      let same = false;
      try { same = !dirty.has(id) && (await (await fd.getFileHandle(name)).getFile()).size === b.size; } catch { }
      if (!same) await put(fd, name, b);
      dirty.delete(id);
    }
    localStorage.setItem('bkBlobs', JSON.stringify([...dirty]));
    await put(sub, '치수.txt', new Blob(['﻿' + text]));
    await put(sub, 'backup.json', new Blob([JSON.stringify(meta)]));
    mark(fid, { synced: meta.saved });
  }
  async function put(d, name, blob) { const w = await (await d.getFileHandle(name, { create: true })).createWritable(); await w.write(blob); await w.close(); }
  // 고친 게 아직 폴더에 안 들어간 현장들을 폴더에 저장
  let flushing = null;
  async function flush() {
    clearTimeout(timer);
    window.Drive?.flush();
    if (!dir || flushing || !(await granted())) return;
    flushing = (async () => {
      const s = st();
      for (const f of await DB.all('folders')) if ((s[f.id]?.changed || 0) > (s[f.id]?.synced || 0)) {
        try { await writeOut(f.id); } catch (e) { console.warn(e); toast('실측 폴더에 저장하지 못했습니다: ' + e.message); }
      }
    })();
    try { await flushing; } finally { flushing = null; }
  }

  /* ---------- 첫 화면 왼쪽 아래 버튼 ---------- */
  async function renderSide() {
    const box = document.getElementById('bkBox'); if (!box) return;
    let h = `<button class="link" data-bk="import">📥 백업 파일 불러오기</button>`;
    if (canLink) {
      if (!dir) h += `<button class="link" data-bk="link">📁 PC '실측' 폴더 연결</button>`;
      else if (await granted()) h += `<div class="bkst">📁 <b>${esc(dir.name)}</b> 폴더와 연결됨<br><button class="link small" data-bk="sync">지금 다시 읽기</button><button class="link small" data-bk="unlink">연결 끊기</button></div>`;
      else h += `<button class="link" data-bk="allow">📁 '${esc(dir.name)}' 폴더 열기 (눌러서 허용)</button>`;
    }
    if (window.Drive && (!canLink || Drive.linked())) h += Drive.sideHtml();
    box.innerHTML = h;
  }
  async function onSide(e) {
    const b = e.target.closest('[data-bk]'); if (!b) return;
    const k = b.dataset.bk;
    if (k === 'import') document.getElementById('bkInput').click();
    else if (k === 'link') link();
    else if (k === 'unlink') unlink();
    else if (k === 'allow') { if (await granted(true)) { renderSide(); await syncIn(); await flush(); } }
    else if (k.startsWith('drive')) Drive.onSide(k);
    else if (k === 'sync') { busy('실측 폴더 읽는 중…'); await flush(); await syncIn(); busy(''); toast('실측 폴더를 다시 읽었습니다'); }
  }
  async function start(app) {
    ({ DB, MK, itemsOf, S, busy, toast, renderHome, fmtDate, esc } = app);
    document.getElementById('bkBox')?.addEventListener('click', onSide);
    document.getElementById('bkInput')?.addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) importFile(f); });
    if (canLink) { try { dir = (await DB.get('blobs', 'cfg:dir')) || null; } catch { dir = null; } }
    window.Drive?.start({ gather, mark, st, safe, renderSide, toast, busy, fmtDate, esc, allFolders: () => DB.all('folders') });
    await renderSide();
    if (dir && await granted()) await syncIn();
    // 다른 창을 보다 돌아오면 폴더를 다시 읽고, 창을 떠날 때 저장
    addEventListener('focus', () => { if (dir && !DimEditor.isOpen() && document.getElementById('doc').hidden) syncIn(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
  }

  return { exportFolder, importFile, touch, flush, start, refsOf, renderSide, _t: { zip, unzip, gather, restore, crc32, writeOut, syncIn, get dir() { return dir; }, set dir(v) { dir = v; }, get app() { return { DB, S, renderHome }; } } };
})();
