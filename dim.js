'use strict';
/* 치수 넣기 화면 — 사진(또는 도면 쪽) 위에 선을 긋고, 보쉬 레이저·직접 입력으로 치수를 넣은 뒤 이미지 한 장으로 저장
 * - 선을 그은 순서대로 ①②③… 번호. 지금 칸(주황)에 측정값이 계속 쌓이고, [다음 ▶]이나 칸을 눌러서 넘어감
 * - 같은 자리를 여러 번 재면 가장 작은 값을 씀(레이저가 비뚤면 항상 길게 나오므로). 값 차이가 10mm 넘으면 ⚠
 * - [✏ 손글씨]로 바꾸면 자유롭게 쓸 수 있음(빨강·파랑·검정, 두께 3단계 · 고른 두께는 기억). [🧽 지우개]는 문지른 부분만 지움
 * - 두 손가락으로 확대·이동(글씨 쓰기 편하게 화면만 커짐, 저장 그림은 그대로)
 * 앱(app.js)은 window.DimEditor.open({...})으로 부른다. */
(() => {
const $ = s => document.querySelector(s);
const fmt = n => n.toLocaleString('ko-KR');
const CIRC = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';
const no = i => CIRC[i] || `(${i + 1})`;
const WARN_MM = 10;

/* ---------- 보쉬 GLM 레이저 (test.html에서 시험한 것과 같은 방식) ---------- */
class GlmLaser extends EventTarget {
  static SERVICE = '02a6c0d0-0451-4000-b000-fb3210111989';
  static CHAR    = '02a6c0d1-0451-4000-b000-fb3210111989';
  static CMD_AUTOSYNC = new Uint8Array([0xC0, 0x55, 0x02, 0x01, 0x00, 0x1A]);
  device = null; char = null; manualClose = false; lastKey = ''; lastAt = 0;
  static get supported() { return !!(navigator.bluetooth && navigator.bluetooth.requestDevice); }
  async connect() {
    this.manualClose = false;
    this._status('busy', '측정기 고르는 중…');
    this.device = await navigator.bluetooth.requestDevice({
      filters: [{ services: [GlmLaser.SERVICE] }, { namePrefix: 'GLM' }, { namePrefix: 'Bosch' }],
      optionalServices: [GlmLaser.SERVICE],
    });
    this.device.addEventListener('gattserverdisconnected', () => this._onDisconnected());
    await this._setup();
  }
  async _setup() {
    this._status('busy', '연결 중…');
    const server = await this.device.gatt.connect();
    const svc = await server.getPrimaryService(GlmLaser.SERVICE);
    this.char = await svc.getCharacteristic(GlmLaser.CHAR);
    this.char.addEventListener('characteristicvaluechanged', e => this._onData(e.target.value));
    await this.char.startNotifications();
    await new Promise(r => setTimeout(r, 300));
    const w = GlmLaser.CMD_AUTOSYNC;
    if (this.char.writeValueWithResponse) await this.char.writeValueWithResponse(w); else await this.char.writeValue(w);
    this._status('ok', `${this.device.name || '레이저'} 연결됨`);
  }
  _onData(dv) {
    const b = new Uint8Array(dv.buffer, dv.byteOffset, dv.byteLength);
    if (b.length >= 11 && b[0] === 0xC0 && b[1] === 0x55 && b[2] === 0x10 && b[3] === 0x06) {
      const m = new DataView(b.buffer, b.byteOffset + 7, 4).getFloat32(0, true);
      if (!Number.isFinite(m) || m <= 0) return;
      const key = Array.from(b.slice(0, 11)).join(','), now = Date.now();
      if (key === this.lastKey && now - this.lastAt < 400) return;   // 같은 패킷이 두 번 오는 경우
      this.lastKey = key; this.lastAt = now;
      this.dispatchEvent(new CustomEvent('measurement', { detail: { mm: Math.round(m * 1000) } }));
    }
  }
  async _onDisconnected() {
    this.char = null;
    if (this.manualClose) { this._status('', '레이저 연결 안 됨'); return; }
    for (let i = 1; i <= 5 && !this.manualClose; i++) {      // 측정기가 절전으로 끊기면 다시 연결
      this._status('busy', `끊겨서 다시 연결 중… (${i}/5)`);
      await new Promise(r => setTimeout(r, 1500 * i));
      try { await this._setup(); return; } catch {}
    }
    if (!this.manualClose) this._status('err', '연결이 끊겼습니다 · 측정기 블루투스를 켜고 [연결]');
  }
  disconnect() { this.manualClose = true; if (this.device?.gatt?.connected) this.device.gatt.disconnect(); else this._status('', '레이저 연결 안 됨'); }
  simulate(mm) { this.dispatchEvent(new CustomEvent('measurement', { detail: { mm } })); }
  _status(kind, text) { this.kind = kind; this.text = text; this.dispatchEvent(new CustomEvent('status', { detail: { kind, text } })); }
}

// 한국어 숫자 말 → 숫자 ("천백칠십이", "일일칠이", "1,172" 모두). 키보드 마이크로 말해도 됨
function koreanToNumber(text) {
  const t = String(text).replace(/[,\s.]|밀리미터|밀리|미리|mm/gi, '');
  const d = t.match(/\d+/g);
  if (d && !/[천백십만]/.test(t)) return parseInt(d.join(''), 10);
  const D = { 공: 0, 영: 0, 빵: 0, 일: 1, 하나: 1, 이: 2, 둘: 2, 삼: 3, 셋: 3, 사: 4, 넷: 4, 오: 5, 육: 6, 륙: 6, 칠: 7, 팔: 8, 구: 9 };
  const U = { 십: 10, 백: 100, 천: 1000 };
  const tokens = t.match(/\d+|하나|둘|셋|넷|[공영빵일이삼사오육륙칠팔구십백천만]/g);
  if (!tokens) return null;
  if (!tokens.some(k => U[k] || k === '만')) { const s = tokens.map(k => /\d/.test(k) ? k : D[k]).join(''); return s ? parseInt(s, 10) : null; }
  let total = 0, part = 0, cur = null;
  for (const k of tokens) {
    if (/\d/.test(k)) cur = parseInt(k, 10);
    else if (k in D) cur = D[k];
    else if (U[k]) { part += (cur ?? 1) * U[k]; cur = null; }
    else if (k === '만') { total += (part + (cur ?? 0) || 1) * 10000; part = 0; cur = null; }
  }
  return total + part + (cur ?? 0);
}

// 직접 입력: 숫자 하나 또는 빼기·더하기 식 ("6670-1130-730", "육천육백칠십 빼기 천백삼십") → { n: 결과, f: 식 }
function parseEntry(text) {
  const s = String(text).replace(/빼기|마이너스/g, '-').replace(/더하기|플러스/g, '+').replace(/[−–—]/g, '-');
  const parts = s.split(/([+\-])/).map(x => x.trim()).filter(Boolean);
  if (parts.filter(p => p !== '+' && p !== '-').length < 2) return { n: koreanToNumber(s), f: null };
  let n = null, op = '+'; const terms = [];
  for (const p of parts) {
    if (p === '+' || p === '-') { op = p; continue; }
    const v = koreanToNumber(p); if (v == null || Number.isNaN(v)) return { n: null, f: null };
    terms.push((terms.length ? op : '') + v); n = n == null ? v : op === '+' ? n + v : n - v;
  }
  return { n, f: terms.join('') };
}

const laser = new GlmLaser();
let wakeLock = null;
async function keepAwake() {
  if (!('wakeLock' in navigator) || wakeLock) return;
  try { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => wakeLock = null); } catch {}
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && laser.char) keepAwake(); });

let audio;
// 값이 들어왔을 때: 현장 소음 속에서도 들리게 "삐-삑" 두 번 (12/23 크게·길게) + 진동 두 번
function beep() {
  try {
    audio ??= new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
    const t0 = audio.currentTime;
    [[1568, 0], [2093, 0.16]].forEach(([f, dt]) => {
      const o = audio.createOscillator(), g = audio.createGain(), t = t0 + dt;
      o.type = 'square'; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.35, t + 0.01);
      g.gain.setValueAtTime(0.35, t + 0.11); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
      o.connect(g).connect(audio.destination); o.start(t); o.stop(t + 0.15);
    });
  } catch {}
  navigator.vibrate?.([90, 60, 90]);
}

/* ---------- 화면 상태 ---------- */
const E = { open: false, img: null, W: 0, H: 0, lines: [], strokes: [], mode: 'dim', color: '#e8483f', width: +(localStorage.getItem('penWidth') || 1.5), act: -1, undo: [], opts: null, view: null, rects: [], draft: null, pid: null, dirty: false,
  tool: null, eraser: null, lastEr: null, erased: false, zoom: { z: 1, tx: 0, ty: 0 }, base: null,
  leaving: false, fs: false };
const ERASE_R = 14;   // 지우개 반지름 (화면 px)
// 보여 줄 값: 계산식으로 넣은 값이 있으면 마지막 계산 값(만들 크기), 없으면 잰 값 중 가장 작은 값
const fxIdx = L => { if (!L.f) return -1; for (let j = L.r.length - 1; j >= 0; j--) if (L.f[j]) return j; return -1; };
const plain = L => L.r.filter((_, j) => !L.f?.[j]);
const valOf = L => { const j = fxIdx(L); if (j >= 0) return L.r[j]; const p = plain(L); return p.length ? Math.min(...p) : null; };
// 계산식으로 넣은 값의 식 (예: 6670-1130-730 → 4,810). L.f는 L.r과 같은 순서 (식이 아니면 null)
const fOf = L => { const j = fxIdx(L); return j >= 0 ? L.f[j] : ''; };
const valText = L => { const v = valOf(L); return v == null ? '—' : fmt(v) + (fOf(L) ? ` (${fOf(L)})` : ''); };
const lineData = L => ({ a: L.a, b: L.b, r: [...(L.r || [])], ...(L.f ? { f: [...L.f] } : {}) });
const warnOf = L => { const p = plain(L); return fxIdx(L) < 0 && p.length > 1 && Math.max(...p) - Math.min(...p) > WARN_MM; };

function snapshot() { E.undo.push(JSON.stringify({ lines: E.lines, strokes: E.strokes, act: E.act })); if (E.undo.length > 60) E.undo.shift(); }
function changed() { E.dirty = true; render(); renderList(); E.opts?.onChange?.(E.lines.map(lineData), E.strokes); }

/* ---------- 그리기 ---------- */
function layout() {
  const st = $('#dimStage'), cv = $('#dimCanvas'), dpr = Math.min(devicePixelRatio || 1, 2.5);
  const cw = st.clientWidth, ch = st.clientHeight;
  if (cw < 40 || ch < 40) { E.view = null; return; }
  cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr); cv.style.width = cw + 'px'; cv.style.height = ch + 'px';
  const s0 = Math.min((cw - 16) / E.W, (ch - 16) / E.H);
  E.base = { s0, ox0: (cw - E.W * s0) / 2, oy0: (ch - E.H * s0) / 2, dpr };
  applyView(); render();
}
// 확대: 화면 좌표 = z × (확대 안 한 화면 좌표) + (tx, ty). 저장 이미지에는 영향 없음
function applyView() {
  const { s0, ox0, oy0, dpr } = E.base, { z, tx, ty } = E.zoom;
  E.view = { s: s0 * z, s0, ox: ox0 * z + tx, oy: oy0 * z + ty, dpr };
}
function setZoom(z, tx, ty) {
  z = Math.max(1, Math.min(8, z));
  E.zoom = z <= 1.02 ? { z: 1, tx: 0, ty: 0 } : { z, tx, ty };
  applyView(); render();
}
function zoomAround(m, z) {   // 화면의 점 m을 그 자리에 두고 확대 배율 z로
  const { z: z0, tx, ty } = E.zoom, cx = (m.x - tx) / z0, cy = (m.y - ty) / z0;
  setZoom(z, m.x - cx * z, m.y - cy * z);
}
const toScr = p => ({ x: E.view.ox + p.x * E.view.s, y: E.view.oy + p.y * E.view.s });
const toImg = (x, y) => ({ x: Math.max(0, Math.min(E.W, (x - E.view.ox) / E.view.s)), y: Math.max(0, Math.min(E.H, (y - E.view.oy) / E.view.s)) });

// 선 하나 그리기 (화면/저장 공용). k = 굵기·글씨 크기 배율
function drawLine(g, a, b, k, color) {
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1, nx = -dy / len, ny = dx / len, t = 9 * k;
  g.strokeStyle = color; g.lineWidth = 3 * k; g.lineCap = 'round';
  g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y);
  g.moveTo(a.x + nx * t, a.y + ny * t); g.lineTo(a.x - nx * t, a.y - ny * t);
  g.moveTo(b.x + nx * t, b.y + ny * t); g.lineTo(b.x - nx * t, b.y - ny * t);
  g.stroke();
}
// 손글씨 한 획 그리기 (점들을 부드럽게 이음). f = 이미지 좌표 → 그릴 좌표 변환, k = 굵기 배율
function drawStroke(g, st, f, k) {
  const P = st.pts.map(f); if (!P.length) return;
  g.strokeStyle = st.c; g.fillStyle = st.c; g.lineWidth = st.w * k; g.lineCap = 'round'; g.lineJoin = 'round';
  if (P.length === 1) { g.beginPath(); g.arc(P[0].x, P[0].y, st.w * k / 2, 0, Math.PI * 2); g.fill(); return; }
  g.beginPath(); g.moveTo(P[0].x, P[0].y);
  for (let i = 1; i < P.length - 1; i++) g.quadraticCurveTo(P[i].x, P[i].y, (P[i].x + P[i + 1].x) / 2, (P[i].y + P[i + 1].y) / 2);
  g.lineTo(P[P.length - 1].x, P[P.length - 1].y); g.stroke();
}
// 치수 칸 그리기. 반환: 칸 사각형 (누르기 판정용)
function drawLabel(g, L, i, a, b, k, style) {
  const v = valOf(L), text = `${no(i)} ${valText(L)}${warnOf(L) && style !== 'out' ? ' ⚠' : ''}`;
  const out = style === 'out';   // 저장 이미지: 글자·칸을 작고 얇게 (사진을 덜 가리게)
  g.font = `700 ${Math.round((out ? 16 : 18) * k)}px system-ui,"Noto Sans KR","Malgun Gothic",sans-serif`;
  const w = g.measureText(text).width + (out ? 8 : 14) * k, h = (out ? 21 : 27) * k;
  const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
  const x = cx - w / 2, y = cy - h / 2;
  const [bg, fg, bd] = style === 'act' ? ['#ff9a1f', '#fff', '#ff9a1f']
    : out ? ['rgba(255,255,255,.85)', '#d0302a', '#e8483f']
    : v == null ? ['#fff', '#666', '#e8483f'] : ['#2f6fed', '#fff', '#2f6fed'];
  g.fillStyle = bg; g.strokeStyle = bd; g.lineWidth = (out ? 1 : 2) * k;
  g.beginPath(); g.roundRect ? g.roundRect(x, y, w, h, (out ? 4 : 7) * k) : g.rect(x, y, w, h); g.fill(); g.stroke();
  g.fillStyle = fg; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, cx, cy + 1 * k);
  return { x, y, w, h };
}

function render() {
  if (!E.open || !E.view) return;
  const cv = $('#dimCanvas'), g = cv.getContext('2d'), { s, ox, oy, dpr } = E.view;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, cv.width, cv.height);
  g.drawImage(E.img, ox, oy, E.W * s, E.H * s);
  E.rects = [];
  E.strokes.forEach(st => drawStroke(g, st, toScr, s));
  if (E.ink) drawStroke(g, E.ink, toScr, s);
  E.lines.forEach((L, i) => drawLine(g, toScr(L.a), toScr(L.b), 1, i === E.act ? '#ff9a1f' : '#e8483f'));
  if (E.draft) drawLine(g, toScr(E.draft.a), toScr(E.draft.b), 1, '#ff9a1f');
  E.lines.forEach((L, i) => { E.rects[i] = drawLabel(g, L, i, toScr(L.a), toScr(L.b), 1, i === E.act ? 'act' : ''); });
  if (E.flash) {   // 값이 들어온 칸: 초록 테두리가 퍼지며 사라짐 (접은 화면에선 목록이 없어서 사진 위에서 보여 줌)
    const r = E.rects[E.flash.i], k = Math.min(1, (performance.now() - E.flash.t) / 700);
    if (r && k < 1) {
      const pad = 3 + k * 14;
      g.lineWidth = 4; g.strokeStyle = `rgba(62,207,142,${1 - k})`;
      g.beginPath(); g.roundRect ? g.roundRect(r.x - pad, r.y - pad, r.w + pad * 2, r.h + pad * 2, 9 + pad) : g.rect(r.x - pad, r.y - pad, r.w + pad * 2, r.h + pad * 2); g.stroke();
      requestAnimationFrame(render);
    } else E.flash = null;
  }
  if (E.eraser) {
    g.lineWidth = 2; g.setLineDash([4, 3]); g.strokeStyle = '#fff'; g.fillStyle = 'rgba(255,255,255,.25)';
    g.beginPath(); g.arc(E.eraser.x, E.eraser.y, ERASE_R, 0, Math.PI * 2); g.fill(); g.stroke(); g.setLineDash([]);
  }
  $('#dimZoomReset').hidden = E.zoom.z === 1;
  $('#dimHint').hidden = E.lines.length > 0 || E.strokes.length > 0;
  $('#dimHint').innerHTML = E.mode === 'pen' ? '✏ 손글씨: 자유롭게 쓰세요 · 두 손가락으로 확대' : E.mode === 'erase' ? '🧽 지울 곳을 문지르세요' : '펜이나 손가락으로 <b>잴 곳에 선</b>을 그으세요';
}

/* 접은 화면(폴드 바깥 화면·폰 세로): 사진 크게 + 아래 버튼 한 줄 (치수 목록은 숨김) */
const NARROW = matchMedia('(max-width: 599px)');

function renderList() {
  const st = laser.kind;
  $('#dimDot').className = 'dot ' + (st || '');
  $('#dimStatus').textContent = laser.text || (GlmLaser.supported ? '레이저 연결 안 됨' : '이 브라우저는 블루투스 안 됨 (크롬으로 열기)');
  $('#dimConnect').textContent = st === 'ok' || st === 'busy' ? '끊기' : '연결';
  $('#dimConnect').disabled = !GlmLaser.supported;
  $('#dimList').innerHTML = !E.lines.length
    ? `<div class="dempty">사진에서 <b>잴 곳에 선</b>을 그으세요.<br>그은 순서대로 ①②③ 번호가 붙습니다.<br><br>그다음 레이저로 재면<br><b>주황색 칸</b>에 값이 들어갑니다.</div>`
    : E.lines.map((L, i) => {
        const v = valOf(L);
        return `<div class="ditem ${i === E.act ? 'act' : ''} ${v != null ? 'done' : ''}" data-li="${i}" role="button">
          <span class="no">${no(i)}</span><b>${v == null ? (i === E.act ? '측정 기다리는 중' : '—') : fmt(v) + ' mm'}${fOf(L) ? `<small class="fx"> = ${fOf(L)}</small>` : ''}</b>${warnOf(L) ? '<span class="warn" title="값 차이가 10mm보다 큽니다. 다시 재 보세요">⚠ 차이 큼</span>' : ''}
          ${L.r.length > 1 || (i === E.act && L.r.length) ? `<div class="rds">${L.r.map((r, j) => `<button data-rd="${i}:${j}" aria-label="${fmt(r)} 지우기">${fmt(r)}${i === E.act ? ' ✕' : ''}</button>`).join('')}</div>` : ''}</div>`;
      }).join('');
  $('#dimList .act')?.scrollIntoView({ block: 'nearest' });
  $('#dimDelLine').disabled = E.act < 0; $('#dimUndo').disabled = !E.undo.length;
  $('#dimType').disabled = E.act < 0; $('#dimNextBtn').disabled = E.lines.length < 2;
  $('#dimSave').disabled = !E.lines.length && !E.strokes.length;
  document.querySelectorAll('#dimTools [data-mode]').forEach(b => b.classList.toggle('on', b.dataset.mode === E.mode));
  document.querySelectorAll('#dimTools [data-color]').forEach(b => { b.classList.toggle('on', b.dataset.color === E.color); b.hidden = E.mode !== 'pen'; });
  document.querySelectorAll('#dimTools [data-width]').forEach(b => { b.classList.toggle('on', +b.dataset.width === E.width); b.hidden = E.mode !== 'pen'; });
}

/* ---------- 선 긋기 / 칸 누르기 ---------- */
function hitLabel(x, y) {
  for (let i = E.rects.length - 1; i >= 0; i--) { const r = E.rects[i]; if (r && x >= r.x - 8 && x <= r.x + r.w + 8 && y >= r.y - 8 && y <= r.y + r.h + 8) return i; }
  return -1;
}
function snap(a, b) {   // 거의 수평·수직이면 딱 맞춤 (6° 이내)
  const ang = Math.abs(Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI);
  if (ang < 6 || ang > 174) return { x: b.x, y: a.y };
  if (Math.abs(ang - 90) < 6) return { x: a.x, y: b.y };
  return b;
}
function pos(e) { const r = $('#dimCanvas').getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }

/* ---------- 부분 지우개: 문지른 자리만 손글씨를 잘라 냄 (치수선은 [선 지우기]로) ---------- */
function densify(pts, step) {
  const out = [pts[0]];
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i], n = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step);
    for (let j = 1; j <= n; j++) out.push({ x: +(a.x + (b.x - a.x) * j / n).toFixed(1), y: +(a.y + (b.y - a.y) * j / n).toFixed(1) });
  }
  return out;
}
function eraseAt(p) {
  const { s, ox, oy } = E.view, q = { x: (p.x - ox) / s, y: (p.y - oy) / s }, r = ERASE_R / s;
  const from = E.lastEr || q; E.lastEr = q;
  const n = Math.max(1, Math.ceil(Math.hypot(q.x - from.x, q.y - from.y) / (r / 2)));
  const cs = []; for (let i = 0; i <= n; i++) cs.push({ x: from.x + (q.x - from.x) * i / n, y: from.y + (q.y - from.y) * i / n });
  const bx0 = Math.min(...cs.map(c => c.x)), bx1 = Math.max(...cs.map(c => c.x)), by0 = Math.min(...cs.map(c => c.y)), by1 = Math.max(...cs.map(c => c.y));
  const out = []; let hit = false;
  for (const st of E.strokes) {
    const rr = r + st.w / 2, xs = st.pts.map(t => t.x), ys = st.pts.map(t => t.y);
    if (Math.min(...xs) > bx1 + rr || Math.max(...xs) < bx0 - rr || Math.min(...ys) > by1 + rr || Math.max(...ys) < by0 - rr) { out.push(st); continue; }
    const pts = st.pts.length > 1 ? densify(st.pts, Math.max(rr / 2, 0.5)) : st.pts;
    const runs = []; let cur = [], cut = false;
    for (const t of pts) {
      if (cs.some(c => (t.x - c.x) ** 2 + (t.y - c.y) ** 2 < rr * rr)) { cut = true; if (cur.length) runs.push(cur); cur = []; }
      else cur.push(t);
    }
    if (cur.length) runs.push(cur);
    if (!cut) { out.push(st); continue; }
    hit = true;
    for (const ru of runs) if (ru.length >= 2) out.push({ c: st.c, w: st.w, pts: ru });
  }
  if (hit) { E.strokes = out; E.erased = true; }
  E.eraser = p; render();
}

/* ---------- 펜·손가락 ----------
 * - S펜·손가락 한 개: 그리기. 펜 옆 버튼을 누른 채 문지르면 지우개
 * - 손가락 두 개: 확대·이동 (그리기와 따로). 펜으로 쓰는 중에는 확대하지 않음 */
const touches = new Map(); let pinch = null;
const evs = e => { const l = e.getCoalescedEvents?.(); return l?.length ? l : [e]; };   // 펜 움직임을 촘촘히
const penSide = e => e.pointerType === 'pen' && ((e.buttons & 2) || (e.buttons & 32) || e.button === 5);
function startPinch() {
  const [a, b] = [...touches.values()];
  if (E.pid != null && touches.has(E.pid)) {   // 손가락으로 그리던 중이면 그것은 취소
    if (E.tool === 'erase' && E.erased) changed();
    E.pid = null; E.ink = null; E.draft = null; E.eraser = null; E.lastEr = null;
  }
  pinch = { z0: E.zoom.z, tx0: E.zoom.tx, ty0: E.zoom.ty, m0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, d0: Math.hypot(a.x - b.x, a.y - b.y) || 1 };
  render();
}
function movePinch() {
  const [a, b] = [...touches.values()], m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, d = Math.hypot(a.x - b.x, a.y - b.y);
  const z = Math.max(1, Math.min(8, pinch.z0 * d / pinch.d0)), cx = (pinch.m0.x - pinch.tx0) / pinch.z0, cy = (pinch.m0.y - pinch.ty0) / pinch.z0;
  setZoom(z, m.x - cx * z, m.y - cy * z);
}

function bindCanvas() {
  const cv = $('#dimCanvas');
  cv.addEventListener('contextmenu', e => e.preventDefault());   // 펜 옆 버튼이 메뉴를 띄우지 않게
  cv.addEventListener('pointerdown', e => {
    const p = pos(e);
    if (e.pointerType === 'touch') {
      touches.set(e.pointerId, p);
      const penBusy = E.pid != null && !touches.has(E.pid);   // 펜으로 쓰는 중
      if (touches.size === 2 && !penBusy) return startPinch();
      if (touches.size > 1 || pinch) return;
    }
    if (E.pid != null) return;
    const tool = penSide(e) ? 'erase' : E.mode;
    if (tool === 'dim') { const hit = hitLabel(p.x, p.y); if (hit >= 0) { if (hit === E.act && NARROW.matches) { $('#dimType').click(); return; } E.act = hit; render(); renderList(); return; } }   // 접은 화면: 주황 칸을 한 번 더 누르면 직접 입력
    E.pid = e.pointerId; E.tool = tool; try { cv.setPointerCapture(e.pointerId); } catch {}
    if (tool === 'pen') { E.ink = { c: E.color, w: E.width / E.view.s0, pts: [toImg(p.x, p.y)] }; render(); return; }
    if (tool === 'erase') { snapshot(); E.erased = false; E.lastEr = null; eraseAt(p); return; }
    const a = toImg(p.x, p.y); E.draft = { a, b: a };
  });
  cv.addEventListener('pointermove', e => {
    if (touches.has(e.pointerId)) { touches.set(e.pointerId, pos(e)); if (pinch && touches.size >= 2) return movePinch(); }
    if (e.pointerId !== E.pid) return;
    if (E.tool === 'erase') { for (const ev of evs(e)) eraseAt(pos(ev)); return; }
    if (E.ink) {
      for (const ev of evs(e)) { const q = pos(ev); E.ink.pts.push(toImg(q.x, q.y)); }
      render(); return;
    }
    if (!E.draft) return;
    const p = pos(e); E.draft.b = snap(E.draft.a, toImg(p.x, p.y)); render();
  });
  const end = e => {
    if (touches.has(e.pointerId)) { touches.delete(e.pointerId); if (pinch && touches.size < 2) pinch = null; }
    if (E.fs && !document.fullscreenElement && e.type === 'pointerup') enterFullscreen();   // 뒤로 등으로 풀렸으면 다시
    if (e.pointerId !== E.pid) return;
    E.pid = null;
    if (E.tool === 'erase') { E.eraser = null; E.lastEr = null; if (E.erased) changed(); else { E.undo.pop(); render(); } return; }
    if (E.ink) { const st = E.ink; E.ink = null; snapshot(); E.strokes.push(st); changed(); return; }
    const d = E.draft; E.draft = null;
    if (d && Math.hypot(d.b.x - d.a.x, d.b.y - d.a.y) * E.view.s > 24) {   // 너무 짧으면 실수로 보고 버림
      snapshot();
      E.lines.push({ a: d.a, b: d.b, r: [] });
      if (E.act < 0 || E.lines[E.act].r.length) E.act = firstEmpty(E.lines.length - 1);
      changed();
    } else render();
  };
  cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
  // PC: 마우스 휠로 확대
  cv.addEventListener('wheel', e => { e.preventDefault(); zoomAround(pos(e), E.zoom.z * (e.deltaY < 0 ? 1.15 : 1 / 1.15)); }, { passive: false });
}
const firstEmpty = fallback => { const i = E.lines.findIndex(L => !L.r.length); return i >= 0 ? i : fallback; };

function addReading(mm, src, formula) {
  if (!E.open) return;
  if (E.act < 0) { toast('먼저 사진에 선을 그어 주세요'); return; }
  snapshot();
  const L = E.lines[E.act];
  if (formula || L.f) { L.f ||= []; while (L.f.length < L.r.length) L.f.push(null); L.f.push(formula || null); }
  L.r.push(mm);
  E.flash = { i: E.act, t: performance.now() };
  beep(); changed();
  const box = document.querySelector('#dimList .act'); box?.classList.remove('flash'); void box?.offsetWidth; box?.classList.add('flash');
}

function toast(t) { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => el.hidden = true, 2600); }

/* ---------- 저장: 원본 크기 이미지 한 장 ---------- */
// 사진 + 손글씨 + 치수선·칸을 원본 크기 그림 하나로 (저장 이미지 · 앱 사진 페이지 · 실측 PDF 공용)
function compose(img, W, H, lines, strokes, foot = 0, s = 1) {   // s: 화면용으로 줄여 그릴 때 (좌표는 원본 픽셀 그대로)
  const k = Math.max(W, H) / 900;
  const c = document.createElement('canvas'); c.width = Math.round(W * s); c.height = Math.round((H + foot) * s);
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  if (s !== 1) g.scale(s, s);
  g.drawImage(img, 0, 0, W, H);
  strokes.forEach(st => drawStroke(g, st, q => q, 1));
  lines.forEach(L => drawLine(g, L.a, L.b, k, '#e8483f'));
  lines.forEach((L, i) => drawLabel(g, L, i, L.a, L.b, k, 'out'));   // 2026-12-17 현장 피드백: 칸·글자가 너무 커서 줄임 (예전 k*1.5)
  return { c, g, k };
}
// 앱이 부름: 치수(rec = { lines, strokes })가 있으면 그려 넣은 캔버스, 없으면 null
async function marked(blob, rec, max = 0) {   // max: 긴 변을 이 크기로 줄여 그림 (화면용, 0이면 원본 크기)
  if (!blob || !(rec?.lines?.length || rec?.strokes?.length)) return null;
  const img = await createImageBitmap(blob);
  const s = max ? Math.min(1, max / Math.max(img.width, img.height)) : 1;
  try { return compose(img, img.width, img.height, (rec.lines || []).map(lineData), rec.strokes || [], 0, s).c; }
  finally { img.close(); }
}
async function exportImage() {
  const k0 = Math.max(E.W, E.H) / 900, foot = Math.round(46 * k0);
  const { c, g, k } = compose(E.img, E.W, E.H, E.lines, E.strokes, foot);
  // 아래 띠: 현장·가구 번호·날짜, 그리고 치수 목록
  g.fillStyle = '#1d2228'; g.fillRect(0, E.H, c.width, foot);
  g.fillStyle = '#fff'; g.textBaseline = 'middle'; g.textAlign = 'left';
  g.font = `600 ${Math.round(18 * k)}px system-ui,"Noto Sans KR","Malgun Gothic",sans-serif`;
  g.fillText(E.opts.footer || '', 14 * k, E.H + foot / 2);
  g.textAlign = 'right';
  const list = E.lines.map((L, i) => `${no(i)} ${valOf(L) == null ? '—' : fmt(valOf(L))}`).join('   ');
  g.fillText(list, c.width - 14 * k, E.H + foot / 2, c.width * 0.6);
  return await new Promise(res => c.toBlob(res, 'image/jpeg', 0.9));
}

let lastFile = null;
// 만든 파일을 [공유] / [태블릿에 저장]으로 내보내는 창 (PDF 내보내기에서도 씀)
function offer(file, text, title = '저장했습니다') {
  lastFile = file;
  $('#dimDoneTitle').textContent = title;
  $('#dimDoneTxt').textContent = text;
  $('#dimShare').hidden = !(navigator.canShare && navigator.canShare({ files: [file] }));
  $('#dimDone').hidden = false;
}
// 그림을 만들어 앱에 넘김 (도면 쪽 치수는 이것으로 사진 페이지가 만들어짐)
async function persist() {
  const blob = await exportImage();
  await E.opts.onSave?.(blob, E.lines);
  E.dirty = false;
  return blob;
}
async function save() {
  if (E.lines.length && E.lines.some(L => !L.r.length) && !confirm('아직 값이 없는 칸이 있습니다. 그래도 만들까요?')) return;
  $('#busyText').textContent = '이미지 만드는 중…'; $('#busy').hidden = false;
  try {
    const blob = await persist();
    const d = new Date(), p = n => String(n).padStart(2, '0');
    const name = `${(E.opts.fileBase || '치수').replace(/[\\/:*?"<>|]/g, '_')}_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}.jpg`;
    $('#busy').hidden = true;
    offer(new File([blob], name, { type: 'image/jpeg' }), E.opts.savedText || '앱에 저장했습니다.', E.opts.savedTitle || '저장했습니다');
  } catch (err) { $('#busy').hidden = true; alert('이미지를 만들지 못했습니다.\n' + err.message); }
}

/* ---------- 열기 / 닫기 ---------- */
function enterFullscreen() {   // 아래 내비게이션 바(홈·뒤로)를 숨겨 손바닥이 눌러도 앱이 안 나가게
  const el = document.documentElement;
  if (!document.fullscreenEnabled || document.fullscreenElement || !el.requestFullscreen) return;
  el.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
}
async function open(opts) {
  E.fs = matchMedia('(pointer: coarse)').matches;   // 태블릿·폰에서만 전체 화면
  if (E.fs) enterFullscreen();
  const url = URL.createObjectURL(opts.blob);
  const img = new Image();
  await new Promise((res, rej) => { img.onload = res; img.onerror = () => rej(new Error('사진을 열지 못했습니다')); img.src = url; });
  Object.assign(E, { open: true, img, url, view: null, W: img.naturalWidth, H: img.naturalHeight, opts, undo: [], draft: null, pid: null, dirty: false, leaving: false,
    zoom: { z: 1, tx: 0, ty: 0 }, eraser: null, lastEr: null, tool: null, flash: null,
    lines: (opts.lines || []).map(lineData), strokes: (opts.strokes || []).map(st => ({ ...st, pts: [...st.pts] })), ink: null, mode: 'dim' });
  touches.clear(); pinch = null;
  E.act = E.lines.length ? firstEmpty(0) : -1;
  $('#dimTitle').textContent = opts.title || '치수 넣기';
  $('#dimSave').textContent = opts.saveLabel || '💾 이미지 한 장으로 저장';
  $('#dim').hidden = false;
  history.pushState({ ...(history.state || {}), dim: 1 }, '', location.hash || '#dim');
  layout(); renderList();
  if (laser.char) keepAwake();
}
function close() {
  if (!E.open) return;
  E.open = false; $('#dim').hidden = true; $('#dimDone').hidden = true;
  if (!$('#dimEntry').hidden) $('#dimEntryCancel').click();
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  E.fs = false;
  URL.revokeObjectURL(E.url); E.img = null;
  E.opts?.onClose?.();
}
// 브라우저 [뒤로]: 화면의 ← 버튼으로 나갈 때만 닫음. 손바닥이 뒤로를 건드려도 작업 화면이 안 닫히게
function back() {
  if (E.leaving) return close();
  if (!$('#dimEntry').hidden) { $('#dimEntryCancel').click(); history.pushState({ ...(history.state || {}), dim: 1 }, '', location.hash || '#dim'); return; }   // 뒤로 = 입력 창 닫기
  history.pushState({ ...(history.state || {}), dim: 1 }, '', location.hash || '#dim');
  toast('나가려면 치수 칸 맨 위의 ← 버튼을 누르세요');
}
async function leave() {
  if (E.dirty && E.opts.askSave && confirm(E.opts.askSave)) {
    $('#busyText').textContent = '저장하는 중…'; $('#busy').hidden = false;
    try { await persist(); } catch (err) { alert('저장하지 못했습니다.\n' + err.message); }
    $('#busy').hidden = true;
  }
  E.leaving = true; history.back();
}

/* ---------- 버튼 ---------- */
function bind() {
  bindCanvas();
  $('#dimBack').addEventListener('click', leave);
  $('#dimConnect').addEventListener('click', async () => {
    if (laser.kind === 'ok' || laser.kind === 'busy') { laser.disconnect(); return; }
    try { await laser.connect(); keepAwake(); }
    catch (e) { laser._status(e.name === 'NotFoundError' ? '' : 'err', e.name === 'NotFoundError' ? '레이저 연결 안 됨' : '연결 실패: ' + e.message); }
  });
  laser.addEventListener('status', renderList);
  laser.addEventListener('measurement', e => addReading(e.detail.mm, 'laser'));
  $('#dimList').addEventListener('click', e => {
    const rd = e.target.closest('[data-rd]');
    if (rd) {
      const [i, j] = rd.dataset.rd.split(':').map(Number);
      if (i !== E.act) { E.act = i; render(); renderList(); return; }
      snapshot(); E.lines[i].r.splice(j, 1); E.lines[i].f?.splice(j, 1); changed(); return;
    }
    const it = e.target.closest('[data-li]'); if (it) { E.act = +it.dataset.li; render(); renderList(); }
  });
  $('#dimNextBtn').addEventListener('click', () => {
    if (!E.lines.length) return;
    const n = E.lines.length;
    for (let s = 1; s <= n; s++) { const i = (E.act + s) % n; if (!E.lines[i].r.length) { E.act = i; render(); renderList(); return; } }
    E.act = (E.act + 1) % n; render(); renderList();
  });
  /* 직접 입력 창 — 2026-12-18 오룡고: 창 안에 🎤 버튼 (키보드 마이크 찾아 누르지 않게) */
  const inp = $('#dimEntryIn'), sub = $('#dimEntrySub'), mic = $('#dimMic');
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null, local = false;
  const hint = '숫자를 쓰거나 🎤를 누르고 말하세요 · 빼고 더한 값도 됩니다';
  const preview = () => {
    const t = inp.value.trim(); sub.classList.remove('ok');
    if (!t) { sub.textContent = hint; return; }
    const { n, f } = parseEntry(t);
    if (n != null && !Number.isNaN(n) && n > 0) { sub.textContent = `→ ${fmt(n)} mm${f ? `  (= ${f})` : ''}`; sub.classList.add('ok'); }
    else sub.textContent = f ? '0보다 큰 값이 나오지 않습니다' : '숫자를 찾지 못했습니다';
  };
  const stopMic = () => { try { rec?.abort(); } catch {} rec = null; mic.classList.remove('on'); };
  const closeEntry = () => { stopMic(); $('#dimEntry').hidden = true; inp.blur(); };
  const commit = () => {
    const t = inp.value.trim(); if (!t) return closeEntry();
    const { n, f } = parseEntry(t);
    if (n == null || Number.isNaN(n) || n <= 0) { preview(); inp.focus(); return; }
    closeEntry(); addReading(n, 'type', f);
    if (f) toast(`${fmt(n)} = ${f}`);
  };
  function listen() {
    if (rec) return stopMic();
    if (!SR) { sub.textContent = '이 브라우저는 말로 넣기를 지원하지 않습니다 (키보드 🎤를 쓰세요)'; return; }
    inp.blur();   // 키보드를 내려 화면을 가리지 않게
    const r = rec = new SR();
    r.lang = 'ko-KR'; r.interimResults = true; r.maxAlternatives = 3; r.continuous = false;
    if (local) r.processLocally = true;
    r.onstart = () => { mic.classList.add('on'); sub.classList.remove('ok'); sub.textContent = '듣는 중… 숫자를 말하세요 (예: 천백칠십이, 육천육백칠십 빼기 천백삼십)'; };
    r.onresult = e => {
      const res = e.results[e.results.length - 1], alts = Array.from(res, a => a.transcript);
      const good = alts.find(a => { const { n } = parseEntry(a); return n != null && !Number.isNaN(n) && n > 0; });
      inp.value = (good ?? alts[0]).trim();
      if (res.isFinal) preview(); else sub.textContent = `들린 말: "${alts[0]}" …`;
    };
    r.onerror = e => {
      if (rec !== r) return;
      if (e.error === 'network' && !local) { local = true; rec = null; mic.classList.remove('on'); return listen(); }   // 인터넷 없으면 기기 안 인식으로 한 번 더
      sub.textContent = { 'not-allowed': '마이크가 막혀 있습니다 → 주소창 왼쪽 아이콘(또는 앱 정보) → 권한 → 마이크 허용',
        'network': '인터넷이 없어서 알아듣지 못했습니다 · 숫자로 써 주세요',
        'language-not-supported': '이 기기에 한국어 음성 자료가 없습니다 (인터넷 되는 곳에서는 됩니다)',
        'no-speech': '말소리를 듣지 못했습니다 · 🎤를 다시 누르세요', 'aborted': hint }[e.error] || ('말로 넣기 오류: ' + e.error);
    };
    r.onend = () => { if (rec === r) { rec = null; mic.classList.remove('on'); } };
    try { r.start(); } catch (err) { rec = null; sub.textContent = '말로 넣기를 시작하지 못했습니다: ' + err.message; }
  }
  $('#dimType').addEventListener('click', () => {
    if (E.act < 0) return;
    $('#dimEntryTitle').textContent = `${no(E.act)} 치수 (mm)`;
    inp.value = ''; preview(); $('#dimEntry').hidden = false; inp.focus();
  });
  inp.addEventListener('input', preview);
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); commit(); } if (e.key === 'Escape') closeEntry(); });
  mic.addEventListener('click', listen);
  $('#dimEntryOk').addEventListener('click', commit);
  $('#dimEntryCancel').addEventListener('click', closeEntry);
  $('#dimEntry').addEventListener('click', e => { if (e.target.id === 'dimEntry') closeEntry(); });
  $('#dimUndo').addEventListener('click', () => {
    const s = E.undo.pop(); if (!s) return;
    const o = JSON.parse(s); E.lines = o.lines; E.strokes = o.strokes || []; E.act = o.act; changed();
  });
  $('#dimDelLine').addEventListener('click', () => {
    if (E.act < 0) return;
    const L = E.lines[E.act];
    if (L.r.length && !confirm(`${no(E.act)} 선과 측정값 ${L.r.length}개를 지울까요?`)) return;
    snapshot(); E.lines.splice(E.act, 1);
    E.act = E.lines.length ? Math.min(E.act, E.lines.length - 1) : -1; changed();
  });
  $('#dimTools').addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if (b.dataset.mode) E.mode = b.dataset.mode;
    if (b.dataset.color) E.color = b.dataset.color;
    if (b.dataset.width) { E.width = +b.dataset.width; localStorage.setItem('penWidth', E.width); }
    if (b.id === 'dimZoomReset') setZoom(1, 0, 0);
    render(); renderList();
  });
  $('#dimSave').addEventListener('click', save);
  $('#dimShare').addEventListener('click', async () => {
    try { await navigator.share({ files: [lastFile], title: lastFile.name }); } catch (e) { if (e.name !== 'AbortError') alert('공유하지 못했습니다.\n' + e.message); }
  });
  $('#dimDownload').addEventListener('click', () => {
    const u = URL.createObjectURL(lastFile), a = document.createElement('a');
    a.href = u; a.download = lastFile.name; document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(u), 5000);
    toast(`다운로드 폴더에 저장했습니다 · ${lastFile.name}`);
  });
  $('#dimDoneClose').addEventListener('click', () => { $('#dimDone').hidden = true; });
  let rt; addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { if (E.open) layout(); }, 150); });
}
bind();

window.DimEditor = { open, close, back, offer, marked, isOpen: () => E.open, laser, valText, _test: { addReading, koreanToNumber, parseEntry, E } };
})();
