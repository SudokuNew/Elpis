'use strict';
/* Elpis — 総合暗記補助アプリ
   構成: 教材(data/*.csv) → カード → 忘却曲線(SRS) → 1日セッション(新規→テスト→復習→やり直し)
   拡張: data/index.json に教材を追加するだけで他教科にも対応 */
(() => {
  /* ---------- util ---------- */
  const $ = (s, el = document) => el.querySelector(s);
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const nl = s => esc(s).replace(/\n/g, '<br>');
  const pad = n => String(n).padStart(2, '0');
  const store = {
    get(k, d) { try { const v = localStorage.getItem('elpis.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('elpis.' + k, JSON.stringify(v)); return true; } catch (e) { return false; } }
  };
  function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
  function shuffle(a) { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
  const uniq = a => [...new Set(a)];
  let toastT;
  function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 2400); }

  /* 学習日: 午前4時で切り替え（夜更かし学習が翌日扱いにならない） */
  function dayKey(d = new Date()) { const t = new Date(d.getTime() - 4 * 3600e3); return t.getFullYear() + '-' + pad(t.getMonth() + 1) + '-' + pad(t.getDate()); }
  function addDays(key, n) { const [y, m, d] = key.split('-').map(Number); const t = new Date(Date.UTC(y, m - 1, d + n)); return t.getUTCFullYear() + '-' + pad(t.getUTCMonth() + 1) + '-' + pad(t.getUTCDate()); }
  function dayIndex(key) { const [y, m, d] = key.split('-').map(Number); return Math.floor(Date.UTC(y, m - 1, d) / 864e5); }
  const WD = ['日', '月', '火', '水', '木', '金', '土'];
  function dateLabel(key) { const [y, m, d] = key.split('-').map(Number); return m + '月' + d + '日（' + WD[new Date(Date.UTC(y, m - 1, d)).getUTCDay()] + '）'; }

  /* ---------- state ---------- */
  const DEF = { newPerDay: 10, reviewCap: 60, caseSensitive: false, showLength: false, autoAdvance: true, autoDelay: 1100, kbMode: 'auto', shuffle: true, skipLearn: false, reduceMotion: false, theme: 'auto', disabled: [] };
  const S = {
    builtin: [], decks: [], cards: new Map(),
    progress: store.get('progress', {}),
    settings: Object.assign({}, DEF, store.get('settings', {})),
    log: store.get('log', {}),
    session: store.get('session', null),
    view: 'home', errors: []
  };
  const saveProgress = () => store.set('progress', S.progress);
  const saveSettings = () => store.set('settings', S.settings);
  const saveLog = () => store.set('log', S.log);
  const saveSession = () => store.set('session', S.session);

  /* ---------- CSV / 教材 ---------- */
  function parseCSV(text) {
    text = text.replace(/^﻿/, '');
    const first = text.split(/\r?\n/, 1)[0];
    const delim = first.split('\t').length > first.split(',').length ? '\t' : ',';
    const rows = []; let row = [], f = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
      else if (c === '"' && f === '') q = true;
      else if (c === delim) { row.push(f); f = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); f = ''; rows.push(row); row = []; }
      else f += c;
    }
    if (f !== '' || row.length) { row.push(f); rows.push(row); }
    return rows.filter(r => r.some(x => x.trim() !== ''));
  }
  const H = {
    q: ['question', 'q', '問題', '用法', '用例', '例文', 'prompt', '意味', '日本語', 'meaning'], a: ['answer', 'a', '答え', '解答', '答', '単語', '英単語', 'word'],
    alt: ['alt', '別解', 'answers'], hint: ['hint', 'ヒント'], note: ['note', '補足', '解説', 'メモ'], id: ['id']
  };
  function buildCards(rows, deckId, cfg = {}) {
    if (!rows.length) return [];
    const hdr = rows[0].map(x => x.trim()), lower = hdr.map(x => x.toLowerCase());
    const find = names => lower.findIndex(x => names.includes(x));
    const spec = cfg.columns || null;
    let map, body = rows;
    if (spec) {
      // data/index.json の "columns" による明示指定（列名 or 列番号(1始まり)、配列で複数列も可）
      const hasHeader = cfg.header !== false;
      const resolve = (v, key) => {
        if (v === undefined || v === null || v === '') return [];
        return [].concat(v).map(x => {
          if (typeof x === 'number') return x - 1;
          const k = lower.indexOf(String(x).trim().toLowerCase());
          if (k < 0) throw new Error('列「' + x + '」(' + key + ')が見つかりません');
          return k;
        });
      };
      map = { q: resolve(spec.question, 'question'), a: resolve(spec.answer, 'answer'), alt: resolve(spec.alt, 'alt'), hint: resolve(spec.hint, 'hint'), note: resolve(spec.note, 'note'), id: resolve(spec.id, 'id') };
      if (!map.q.length || !map.a.length) throw new Error('columns には question と answer の指定が必要です');
      if (hasHeader) body = rows.slice(1);
    } else {
      let m;
      if (find(H.q) >= 0 && find(H.a) >= 0) { m = { q: find(H.q), a: find(H.a), alt: find(H.alt), hint: find(H.hint), note: find(H.note), id: find(H.id) }; body = rows.slice(1); }
      else m = { q: 0, a: 1, hint: 2, note: 3, alt: -1, id: -1 };
      const arr = i => (i >= 0 ? [i] : []);
      map = { q: arr(m.q), a: arr(m.a), alt: arr(m.alt), hint: arr(m.hint), note: arr(m.note), id: arr(m.id) };
    }
    const seen = new Set(), out = [];
    for (const r of body) {
      const vals = idxs => idxs.map(i => (r[i] !== undefined ? r[i].trim() : '')).filter(Boolean);
      const q = vals(map.q).join('\n'), answers = [...vals(map.a), ...vals(map.alt)].flatMap(x => x.split('|')).map(x => x.trim()).filter(Boolean);
      if (!q || !answers.length) continue;
      let id = deckId + ':' + (vals(map.id)[0] || hash(q + '\u0001' + answers[0]));
      while (seen.has(id)) id += '_';
      seen.add(id);
      out.push({ id, deckId, q, a: answers, hint: vals(map.hint).join(' '), note: vals(map.note).join('\n') });
    }
    return out;
  }
  async function fetchText(u) {
    const r = await fetch(u, { cache: 'no-cache' }); if (!r.ok) throw new Error(u + ' ' + r.status);
    const buf = await r.arrayBuffer();
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { return new TextDecoder('shift_jis').decode(buf); } // Excel(Shift-JIS)のCSVにも対応
  }
  async function loadBuiltin() {
    try {
      const idx = JSON.parse(await fetchText('data/index.json'));
      const out = [];
      for (const d of idx.decks || []) {
        try {
          const t = await fetchText('data/' + d.file);
          let cards;
          if (/\.json$/i.test(d.file)) {
            cards = JSON.parse(t).map((x, i) => ({ id: d.id + ':' + (x.id || hash(x.q + x.a)), deckId: d.id, q: x.q, a: [].concat(x.a, x.alt || []).filter(Boolean), hint: x.hint || '', note: x.note || '' }));
          } else cards = buildCards(parseCSV(t), d.id, { columns: d.columns, header: d.header });
          out.push({ id: d.id, name: d.name, subject: d.subject || '', image: d.image ? 'data/' + d.image : '', keyboard: d.keyboard === 'numeric' ? 'numeric' : 'alpha', user: false, cards });
        } catch (e) { console.warn('deck load failed', d, e); S.errors.push(d.name + ': ' + e.message); }
      }
      store.set('deckcache', out);
      return out;
    } catch (e) { return store.get('deckcache', []); }
  }
  function rebuildDecks() {
    const users = store.get('userdecks', []).map(u => ({ id: u.id, name: u.name, subject: u.subject || '', user: true, cards: buildCards(parseCSV(u.csv), u.id) }));
    S.decks = [...S.builtin, ...users];
    S.cards = new Map();
    S.decks.forEach(d => d.cards.forEach(c => S.cards.set(c.id, c)));
  }
  const enabledDecks = () => S.decks.filter(d => !S.settings.disabled.includes(d.id));
  const activeCards = () => enabledDecks().flatMap(d => d.cards);

  /* ---------- 判定（正確さ最優先: 厳密一致。空白と大文字小文字・引用符の揺れのみ吸収） ---------- */
  function norm(s, cs) {
    s = s.normalize('NFKC').replace(/[‘’ʼ]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim();
    return cs ? s : s.toLowerCase();
  }
  function lev1(a, b) {
    if (a === b) return true;
    if (Math.abs(a.length - b.length) > 1) return false;
    let i = 0; while (i < a.length && i < b.length && a[i] === b[i]) i++;
    if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
    if (a.length > b.length) return a.slice(i + 1) === b.slice(i);
    return a.slice(i) === b.slice(i + 1);
  }
  function judge(card, input) {
    const cs = S.settings.caseSensitive, x = norm(input, cs);
    if (!x) return { ok: false, empty: true };
    for (const a of card.a) if (norm(a, cs) === x) return { ok: true };
    let close = false;
    if (x.length >= 4) for (const a of card.a) { const n = norm(a, cs); if (lev1(n, x)) { close = true; break; } }
    return { ok: false, close };
  }

  /* ---------- 忘却曲線（間隔反復） ---------- */
  const IV = [1, 2, 4, 7, 14, 30, 60, 120]; // 連続正解ごとの次回間隔(日)
  const MASTER = 6;
  function applyFirst(card, ok) {
    const today = dayKey();
    const p = S.progress[card.id] || { s: 0, d: today, n: 0, c: 0, w: 0, l: 0 };
    p.n++;
    if (ok) { p.c++; p.s = Math.min(p.s + 1, IV.length); p.d = addDays(today, IV[p.s - 1]); }
    else { p.w++; p.lw = today; if (p.n > 1) p.l++; p.s = Math.floor(p.s / 2); p.d = addDays(today, 1); }
    p.t = today;
    S.progress[card.id] = p;
  }
  function plan() {
    const today = dayKey(), dis = S.settings.disabled;
    const dueAll = activeCards().filter(c => S.progress[c.id] && S.progress[c.id].d <= today)
      .sort((a, b) => S.progress[a.id].d.localeCompare(S.progress[b.id].d));
    const pools = enabledDecks().map(d => d.cards.filter(c => !S.progress[c.id]));
    const newCards = []; let i = 0;
    while (newCards.length < S.settings.newPerDay && pools.some(p => p.length > i)) {
      for (const p of pools) if (p[i] && newCards.length < S.settings.newPerDay) newCards.push(p[i]);
      i++;
    }
    return { newCards, dueAll, due: dueAll.slice(0, S.settings.reviewCap) };
  }
  function calcStreak() {
    let d = dayKey(), n = 0;
    if (!(S.log[d] && S.log[d].a > 0)) d = addDays(d, -1);
    while (S.log[d] && S.log[d].a > 0) { n++; d = addDays(d, -1); }
    return n;
  }

  /* ---------- テーマ & 背景 ---------- */
  const THEMES = [
    { n: 'Midnight Indigo', dark: 1, bg: ['#0a0e2e', '#2b1a63'], ac: '#8ea2ff', ac2: '#c490ff', on: '#0a0e2e', ink: '#eef0ff', mu: '#a8aed8', line: '150,170,255', p: 'hex' },
    { n: 'Citrus Morning', dark: 0, bg: ['#fff6e0', '#ffd9a8'], ac: '#d9480f', ac2: '#c92a2a', on: '#ffffff', ink: '#3a2410', mu: '#86613a', line: '217,72,15', p: 'tri' },
    { n: 'Emerald Night', dark: 1, bg: ['#04201a', '#0d4a3a'], ac: '#5eead4', ac2: '#a3e635', on: '#04201a', ink: '#e8fff8', mu: '#96c9bb', line: '94,234,212', p: 'rings' },
    { n: 'Sakura', dark: 0, bg: ['#fff0f5', '#ffd6e5'], ac: '#c2255c', ac2: '#9c36b5', on: '#ffffff', ink: '#3d1b2a', mu: '#8d5c70', line: '194,37,92', p: 'dots' },
    { n: 'Ocean Air', dark: 0, bg: ['#e6f4ff', '#b9dcff'], ac: '#1864ab', ac2: '#0c8599', on: '#ffffff', ink: '#0f2a44', mu: '#4b6c8c', line: '24,100,171', p: 'waves' },
    { n: 'Ember', dark: 1, bg: ['#1c0a0a', '#4a1414'], ac: '#ffa94d', ac2: '#ff6b6b', on: '#1c0a0a', ink: '#fff1e6', mu: '#d1a58f', line: '255,169,77', p: 'diamond' },
    { n: 'Mint Fresh', dark: 0, bg: ['#e9fbf1', '#bdf0d3'], ac: '#087f5b', ac2: '#0b7285', on: '#ffffff', ink: '#0b2e22', mu: '#44705e', line: '8,127,91', p: 'hex' },
    { n: 'Violet Dusk', dark: 1, bg: ['#170b2e', '#321a52'], ac: '#f783ac', ac2: '#9775fa', on: '#170b2e', ink: '#f6eeff', mu: '#bda6d9', line: '247,131,172', p: 'tri' },
    { n: 'Warm Sand', dark: 0, bg: ['#f7f1e3', '#e6d5b8'], ac: '#8a4b0f', ac2: '#a61e4d', on: '#ffffff', ink: '#2e2412', mu: '#7a6643', line: '138,75,15', p: 'rings' },
    { n: 'Graphite', dark: 1, bg: ['#0f1115', '#23272f'], ac: '#22d3ee', ac2: '#818cf8', on: '#0f1115', ink: '#eceff4', mu: '#9aa3b2', line: '34,211,238', p: 'dots' }
  ];
  // 教材の窓（画像）をテーマに馴染ませる値: [彩度, 明るさ, 色かぶりの濃さ]
  const WIN = [[.9, .88, .12], [.62, 1.02, .26], [.75, .85, .22], [.6, 1.04, .24], [.85, 1, .1], [.7, .84, .26], [.62, 1.03, .24], [.8, .86, .18], [.55, 1, .28], [.6, .86, .18]];
  const themeIdx = () => S.settings.theme === 'auto' ? dayIndex(dayKey()) % THEMES.length : Math.min(Number(S.settings.theme) || 0, THEMES.length - 1);
  const hexRgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)).join(',');
  let TH = THEMES[0];
  function applyTheme() {
    TH = THEMES[themeIdx()];
    const r = document.documentElement.style;
    r.setProperty('--bg1', TH.bg[0]); r.setProperty('--bg2', TH.bg[1]);
    r.setProperty('--accent', TH.ac); r.setProperty('--accent2', TH.ac2); r.setProperty('--on', TH.on);
    r.setProperty('--ink', TH.ink); r.setProperty('--muted', TH.mu); r.setProperty('--line', TH.line); r.setProperty('--glow', hexRgb(TH.ac));
    const w = WIN[themeIdx()] || WIN[0];
    r.setProperty('--w-sat', w[0]); r.setProperty('--w-bri', w[1]); r.setProperty('--w-tint', w[2]);
    document.body.classList.toggle('dark', !!TH.dark);
    const m = document.querySelector('meta[name=theme-color]'); if (m) m.content = TH.bg[0];
    BG.glow = hexRgb(TH.ac);
    BG.redrawStatic();
  }
  const P2 = Math.PI * 2;
  const PATTERNS = {
    hex(c, w, h, t, L, G) {
      const s = Math.max(38, Math.min(w, h) / 9), sq = Math.sqrt(3), dx = (t * 6) % (3 * s), dy = (t * 3.5) % (sq * s);
      c.lineWidth = 1.2;
      for (let col = -2; col * 1.5 * s - dx < w + 2 * s; col++) {
        const x = col * 1.5 * s - dx;
        for (let row = -2; row * sq * s - dy < h + 2 * s; row++) {
          const y = row * sq * s - dy + ((col % 2 + 2) % 2 ? sq * s / 2 : 0);
          c.strokeStyle = L(.13 + .1 * Math.sin(t * .5 + (x + y) * .008));
          c.beginPath();
          for (let k = 0; k < 6; k++) { const a = Math.PI / 3 * k, px = x + s * Math.cos(a), py = y + s * Math.sin(a); k ? c.lineTo(px, py) : c.moveTo(px, py); }
          c.closePath(); c.stroke();
          if (((col * 7 + row * 13) & 15) === 0) { c.fillStyle = G(.07 + .06 * Math.sin(t * .8 + col)); c.fill(); }
        }
      }
    },
    tri(c, w, h, t, L) {
      const s = Math.max(54, Math.min(w, h) / 7), hh = s * Math.sqrt(3) / 2, D = Math.hypot(w, h), cx = w / 2, cy = h / 2;
      const tx = t * 5, ty = t * 3; c.lineWidth = 1.1;
      for (let f = 0; f < 3; f++) {
        const a = f * Math.PI / 3, nx = -Math.sin(a), ny = Math.cos(a), ux = Math.cos(a), uy = Math.sin(a);
        const dr = (((tx * nx + ty * ny) % hh) + hh) % hh, n = Math.ceil(D / hh / 2) + 1;
        c.strokeStyle = L(.13 + .08 * Math.sin(t * .4 + f * 2.1)); c.beginPath();
        for (let k = -n; k <= n; k++) {
          const off = k * hh + dr, px = cx + nx * off, py = cy + ny * off;
          c.moveTo(px - ux * D, py - uy * D); c.lineTo(px + ux * D, py + uy * D);
        }
        c.stroke();
      }
    },
    rings(c, w, h, t, L) {
      const cs = [[.25 + .1 * Math.sin(t * .1), .3 + .1 * Math.cos(t * .13)], [.75 + .1 * Math.cos(t * .09), .65 + .1 * Math.sin(t * .11)], [.5, .92]];
      const R = Math.hypot(w, h) * .7, gap = Math.max(36, Math.min(w, h) / 10); c.lineWidth = 1.1;
      cs.forEach(([fx, fy], i) => {
        for (let r = (t * 9 + i * 17) % gap; r < R; r += gap) { c.strokeStyle = L(.22 * (1 - r / R) + .02); c.beginPath(); c.arc(fx * w, fy * h, r, 0, P2); c.stroke(); }
      });
    },
    dots(c, w, h, t, L) {
      const g = Math.max(26, Math.min(w, h) / 12), ox = w / 2, oy = h / 2;
      for (let y = g / 2; y < h; y += g) for (let x = g / 2; x < w; x += g) {
        const k = .5 + .5 * Math.sin(Math.hypot(x - ox, y - oy) * .018 - t * .9);
        c.fillStyle = L(.12 + .3 * k); c.beginPath(); c.arc(x, y, 1 + 2.4 * k, 0, P2); c.fill();
      }
    },
    waves(c, w, h, t, L) {
      const n = 20, gap = h / n; c.lineWidth = 1.2;
      for (let i = 0; i < n; i++) {
        const y0 = gap * (i + .5); c.strokeStyle = L(.09 + .12 * (.5 + .5 * Math.sin(t * .3 + i * .5))); c.beginPath();
        for (let x = 0; x <= w + 12; x += 12) {
          const y = y0 + Math.sin(x * .012 + t * .45 + i * .4) * gap * .9 + Math.sin(x * .005 - t * .2 + i) * gap * .6;
          x ? c.lineTo(x, y) : c.moveTo(x, y);
        }
        c.stroke();
      }
    },
    diamond(c, w, h, t, L) {
      const cs = [[.5, .4], [.1, .85], [.95, .1]], gap = Math.max(34, Math.min(w, h) / 11), M = Math.hypot(w, h) * .6; c.lineWidth = 1.1;
      cs.forEach(([fx, fy], i) => {
        c.save(); c.translate(fx * w, fy * h); c.rotate(Math.PI / 4 + t * .02 * (i % 2 ? -1 : 1));
        for (let s = (t * 8 + i * 11) % gap; s < M; s += gap) { c.strokeStyle = L(.24 * (1 - s / M) + .02); c.strokeRect(-s, -s, 2 * s, 2 * s); }
        c.restore();
      });
    }
  };
  const BG = {
    cv: null, ctx: null, w: 0, h: 0, raf: 0, last: 0, t0: performance.now(), glow: '142,162,255',
    init() {
      this.cv = $('#bg'); this.ctx = this.cv.getContext('2d');
      const rs = () => { const d = Math.min(window.devicePixelRatio || 1, 2); this.w = innerWidth; this.h = innerHeight; this.cv.width = this.w * d; this.cv.height = this.h * d; this.ctx.setTransform(d, 0, 0, d, 0, 0); this.redrawStatic(); };
      addEventListener('resize', rs); rs();
      document.addEventListener('visibilitychange', () => { document.hidden ? this.stop() : this.start(); });
      this.start();
    },
    calm() { return S.settings.reduceMotion || (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches); },
    draw(t) {
      const c = this.ctx; if (!c) return;
      c.clearRect(0, 0, this.w, this.h);
      const L = a => 'rgba(' + TH.line + ',' + a.toFixed(3) + ')', G = a => 'rgba(' + this.glow + ',' + a.toFixed(3) + ')';
      PATTERNS[TH.p](c, this.w, this.h, t, L, G);
    },
    redrawStatic() { if (this.ctx && (this.calm() || !this.raf)) this.draw(6); },
    start() {
      this.stop(); document.body.classList.toggle('calm', this.calm());
      if (this.calm()) { this.draw(6); return; }
      const f = now => { this.raf = requestAnimationFrame(f); if (now - this.last < 33) return; this.last = now; this.draw((now - this.t0) / 1000); };
      this.raf = requestAnimationFrame(f);
    },
    stop() { if (this.raf) cancelAnimationFrame(this.raf); this.raf = 0; }
  };

  /* ---------- 演出（幾何学のバースト。コンパクト） ---------- */
  const FX = {
    cv: null, c: null, items: [], raf: 0, w: 0, h: 0,
    init() {
      this.cv = $('#fx'); this.c = this.cv.getContext('2d');
      const rs = () => { const d = Math.min(window.devicePixelRatio || 1, 2); this.w = innerWidth; this.h = innerHeight; this.cv.width = this.w * d; this.cv.height = this.h * d; this.c.setTransform(d, 0, 0, d, 0, 0); };
      addEventListener('resize', rs); rs();
    },
    on() { return !BG.calm(); },
    col() { return { a: TH.ac, b: TH.ac2, bad: getComputedStyle(document.body).getPropertyValue('--bad').trim() || '#ff6b8a' }; },
    push(o) { o.born = performance.now() + (o.delay || 0); this.items.push(o); if (!this.raf) this.raf = requestAnimationFrame(t => this.frame(t)); },
    poly(x, y, r, n, rot) { const c = this.c; c.beginPath(); for (let i = 0; i < n; i++) { const a = rot + i * P2 / n, px = x + r * Math.cos(a), py = y + r * Math.sin(a); i ? c.lineTo(px, py) : c.moveTo(px, py); } c.closePath(); },
    frame(now) {
      const c = this.c; c.clearRect(0, 0, this.w, this.h);
      this.items = this.items.filter(o => now - o.born < o.life);
      for (const o of this.items) {
        if (now < o.born) continue;
        const t = (now - o.born) / o.life, e = 1 - Math.pow(1 - t, 3);
        c.globalAlpha = Math.max(0, 1 - t) * (o.alpha || 1);
        if (o.k === 'ring') { c.strokeStyle = o.col; c.lineWidth = o.lw || 1.6; this.poly(o.x, o.y, o.r0 + (o.r1 - o.r0) * e, o.n, o.rot + (o.spin || 0) * e); c.stroke(); }
        else { c.fillStyle = c.strokeStyle = o.col; c.lineWidth = 1.4; this.poly(o.x + o.vx * e, o.y + o.vy * e + (o.g || 0) * t * t, o.s * (1 - .4 * t), o.n, o.rot + o.vr * e); o.fill ? c.fill() : c.stroke(); }
      }
      c.globalAlpha = 1;
      if (this.items.length) this.raf = requestAnimationFrame(t => this.frame(t)); else { this.raf = 0; c.clearRect(0, 0, this.w, this.h); }
    },
    result(ok, x, y) {
      if (!this.on()) return; const k = this.col();
      if (ok) {
        this.push({ k: 'ring', x, y, r0: 8, r1: 64, n: 6, rot: 0, spin: .6, col: k.a, life: 650, lw: 2 });
        this.push({ k: 'ring', x, y, r0: 4, r1: 38, n: 3, rot: -Math.PI / 2, spin: -.8, col: k.b, life: 520, delay: 60 });
        for (let i = 0; i < 8; i++) { const a = i * P2 / 8 + .2, d = 52 + Math.random() * 30; this.push({ k: 'p', x, y, vx: Math.cos(a) * d, vy: Math.sin(a) * d, s: 5 + Math.random() * 3, n: i % 2 ? 3 : 4, rot: Math.random() * 6, vr: (Math.random() - .5) * 5, col: i % 2 ? k.a : k.b, fill: true, life: 620 + Math.random() * 120 }); }
      } else {
        this.push({ k: 'ring', x, y, r0: 34, r1: 10, n: 4, rot: Math.PI / 4, col: k.bad, life: 440, alpha: .85 });
        for (let i = 0; i < 4; i++) { const a = Math.PI / 4 + i * Math.PI / 2; this.push({ k: 'p', x, y, vx: Math.cos(a) * 26, vy: Math.sin(a) * 26, g: 34, s: 4, n: 3, rot: i, vr: 2, col: k.bad, life: 480, alpha: .8 }); }
      }
    },
    big(scale = 1) {
      if (!this.on()) return; const k = this.col(), x = this.w / 2, y = this.h * .4;
      [0, 140, 280].forEach((d, i) => this.push({ k: 'ring', x, y, r0: 10, r1: (110 + i * 46) * scale, n: 6, rot: i * .3, spin: i % 2 ? -1 : 1, col: i % 2 ? k.b : k.a, life: 1000, delay: d, lw: 2 }));
      for (let i = 0; i < 16; i++) { const a = i * P2 / 16, d = (90 + (i % 3) * 38) * scale; this.push({ k: 'p', x, y, vx: Math.cos(a) * d, vy: Math.sin(a) * d, s: 6 + (i % 2) * 3, n: i % 2 ? 3 : 4, rot: i, vr: 3 * (i % 2 ? 1 : -1), col: i % 2 ? k.a : k.b, fill: i % 3 === 0, life: 900, delay: 60 }); }
    }
  };

  /* ---------- オリジナル・タッチキーボード ---------- */
  const isMobile = () => /iPhone|iPad|iPod|Android/i.test(navigator.userAgent)
    || (/Mac/i.test(navigator.platform) && navigator.maxTouchPoints > 1)
    || (window.matchMedia && matchMedia('(hover: none) and (pointer: coarse)').matches);
  const KB = {
    el: null, shown: false, active: false, layout: 'alpha', built: '', shift: 0, lastShift: 0, rep: 0, repI: 0, // shift: 0=off 1=次の1文字だけ 2=ロック
    want() { const m = S.settings.kbMode; return m === 'on' || (m !== 'off' && isMobile()); },
    init() {
      this.el = $('#kb');
      const stop = () => { clearTimeout(this.rep); clearInterval(this.repI); };
      this.el.addEventListener('pointerdown', e => {
        const b = e.target.closest('.key'); if (!b) return;
        e.preventDefault(); const v = b.dataset.k; this.press(v);
        if (v === 'back') { stop(); this.rep = setTimeout(() => { this.repI = setInterval(() => this.press('back'), 70); }, 420); }
      });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach(t => this.el.addEventListener(t, stop));
      this.el.addEventListener('contextmenu', e => e.preventDefault());
    },
    build() {
      this.built = this.layout;
      if (this.layout === 'num') { // 数字だけ: ダイヤル式 0-9
        const kk = (v, cls, label) => `<button type="button" class="key ${cls || ''}" data-k="${v}">${label || v}</button>`;
        this.el.innerHTML = [['1', '2', '3'], ['4', '5', '6'], ['7', '8', '9']].map(r => `<div class="kr">${r.map(x => kk(x)).join('')}</div>`).join('')
          + `<div class="kr">${kk('back', 'fn', '⌫')}${kk('0')}${kk('enter', 'enter', '決定')}</div>`;
        return;
      }
      const k = (v, cls, label) => `<button type="button" class="key ${cls || ''}" data-k="${v}">${label || v}</button>`;
      const L = r => [...r].map(ch => k(ch, '', this.shift ? ch.toUpperCase() : ch)).join('');
      this.el.innerHTML = `<div class="kr">${L('qwertyuiop')}</div><div class="kr r2">${L('asdfghjkl')}</div>
        <div class="kr">${k('shift', 'wide fn' + (this.shift ? ' on' : '') + (this.shift === 2 ? ' lock' : ''), this.shift === 2 ? '⇪' : '⇧')}${L('zxcvbnm')}${k('back', 'wide fn', '⌫')}</div>
        <div class="kr">${k(',')}${k('.')}${k("'", '', '\'')}${k('space', 'space', '␣')}${k('?')}${k('!')}${k('enter', 'enter', '決定')}</div>`;
    },
    show() {
      this.active = true; this.shown = true; this.shift = 0; this.build(); this.el.classList.toggle('num', this.layout === 'num');
      this.el.classList.add('show'); this.el.classList.remove('fb'); document.body.classList.add('kb-on');
      requestAnimationFrame(() => document.documentElement.style.setProperty('--kb-h', this.el.offsetHeight + 'px'));
    },
    setLayout(card) { // 教材ごとにキーボードを切り替え
      const d = S.decks.find(x => x.id === card.deckId);
      this.layout = d && d.keyboard === 'numeric' ? 'num' : 'alpha';
      if (!this.shown || this.built === this.layout) return;
      this.shift = 0; this.build(); this.el.classList.toggle('num', this.layout === 'num');
      requestAnimationFrame(() => document.documentElement.style.setProperty('--kb-h', this.el.offsetHeight + 'px'));
    },
    hide() { this.shown = false; this.active = false; clearTimeout(this.rep); clearInterval(this.repI); if (this.el) this.el.classList.remove('show'); document.body.classList.remove('kb-on'); },
    setFb(v) { if (this.el) this.el.classList.toggle('fb', !!v); },
    press(v) {
      if (!this.shown || S.view !== 'session') return;
      const a = $('#ans'); if (!a) return;
      if (v === 'enter') { submit(false); return; }
      if (mode === 'fb') return;
      if (v === 'back') a.value = a.value.slice(0, -1);
      else if (v === 'shift') { // 1回=次の1文字だけ大文字 / すばやく2回=ロック / もう一度=解除
        const now = Date.now();
        this.shift = this.shift === 0 ? 1 : (this.shift === 1 && now - this.lastShift < 400 ? 2 : 0);
        this.lastShift = now; this.build();
      }
      else if (a.value.length < 60) {
        a.value += v === 'space' ? ' ' : (this.shift ? v.toUpperCase() : v);
        if (this.shift === 1) { this.shift = 0; this.build(); }
      }
    }
  };

  /* ---------- セッション ---------- */
  const ORDER = ['learn', 'newtest', 'review', 'retry', 'done'];
  const PHASE = { learn: '新規の暗記', newtest: '新規テスト', review: '復習', retry: '間違えた問題のやり直し' };
  function enterPhase(ph) {
    const s = S.session;
    for (; ;) {
      s.phase = ph; s.idx = 0;
      if (ph === 'learn') s.queue = S.settings.skipLearn ? [] : s.newIds.slice();
      else if (ph === 'newtest') s.queue = S.settings.shuffle ? shuffle(s.newIds) : s.newIds.slice();
      else if (ph === 'review') s.queue = s.reviewIds.slice();
      else if (ph === 'retry') s.queue = S.settings.shuffle ? shuffle(uniq(s.wrong)) : uniq(s.wrong);
      else s.queue = [];
      s.queue = s.queue.filter(id => S.cards.has(id));
      if (ph === 'done' || s.queue.length) break;
      ph = ORDER[ORDER.indexOf(ph) + 1];
    }
    saveSession();
  }
  function startSession() {
    const p = plan();
    if (!p.newCards.length && !p.due.length) { toast('今日の分はありません'); return; }
    S.session = { date: dayKey(), newIds: p.newCards.map(c => c.id), reviewIds: (S.settings.shuffle ? shuffle(p.due) : p.due).map(c => c.id), wrong: [], first: {}, phase: '', queue: [], idx: 0, rAns: 0 };
    enterPhase('learn'); S.view = 'session'; render();
  }
  function advancePhase() {
    const s = S.session, prev = s.phase; enterPhase(ORDER[ORDER.indexOf(s.phase) + 1]);
    if (s.phase === 'done') { S.view = 'summary'; }
    render();
    if (prev !== 'learn') FX.big(s.phase === 'done' ? 1 : .65);
  }
  function logAnswer(ok, isNew) {
    const d = dayKey(), l = S.log[d] || (S.log[d] = { a: 0, c: 0, n: 0 });
    l.a++; if (ok) l.c++; if (isNew) l.n++; saveLog();
  }

  /* ---------- 画面: 共通 ---------- */
  const app = () => $('#app');
  function render() {
    const v = S.view;
    document.body.dataset.view = v;
    $('#nav').style.display = (v === 'session' || v === 'summary') ? 'none' : '';
    KB.hide(); app().onclick = null; app().onchange = null;
    ({ home, stats, wrong: wrongView, settings, session: sessionView, summary })[v]();
    $('#nav').querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === v));
    window.scrollTo(0, 0);
  }
  function buildNav() {
    const I = {
      home: '<path d="M4 11l8-7 8 7v9a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z"/>',
      stats: '<path d="M5 20V10M12 20V4M19 20v-7"/>',
      wrong: '<path d="M6 4h12v16H6z"/><path d="M9.5 9.5l5 5M14.5 9.5l-5 5"/>',
      settings: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>'
    };
    const L = { home: 'ホーム', stats: '進捗', wrong: '間違い', settings: '設定' };
    $('#nav').innerHTML = Object.keys(I).map(k => `<button data-v="${k}"><svg viewBox="0 0 24 24">${I[k]}</svg>${L[k]}</button>`).join('');
    $('#nav').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { S.view = b.dataset.v; render(); } });
  }

  /* ---------- ホーム ---------- */
  function home() {
    const today = dayKey(), p = plan(), s = S.session;
    const inProg = s && s.date === today && s.phase !== 'done';
    const done = s && s.date === today && s.phase === 'done';
    const tl = S.log[today] || { a: 0 };
    const mastered = Object.entries(S.progress).filter(([id, v]) => S.cards.has(id) && v.s >= MASTER).length;
    let main;
    const errBox = S.errors.length ? `<div class="card" style="margin-top:14px;border-color:var(--bad)"><b style="color:var(--bad)">教材を読み込めません</b><div class="help">${S.errors.map(esc).join('<br>')}</div></div>` : '';
    if (!activeCards().length) {
      main = `<div class="card empty">${S.decks.length ? '下の一覧から教材を選んでください。' : '教材がありません。<br>「設定」から教材を追加してください。'}</div>`;
    } else {
      let label = 'はじめる', sub = `新規 ${p.newCards.length} ・ 復習 ${p.due.length}`, dis = false;
      if (inProg) { label = '続きから'; sub = `${PHASE[s.phase]} ${Math.min(s.idx + 1, s.queue.length)}/${s.queue.length}`; }
      else if (done) { label = '完了'; sub = '今日もおつかれさま'; dis = true; }
      else if (!p.newCards.length && !p.due.length) { label = 'おしまい'; sub = '今日の分はありません'; dis = true; }
      main = `<div class="hero"><button class="start" id="start" ${dis ? 'disabled' : ''}><span class="start-ring"></span><span class="start-ring r2"></span><b>${label}</b><small>${sub}</small></button>
        ${done && (p.newCards.length || p.due.length) ? `<button class="sub-btn" id="extra">追加で学習する（新規 ${p.newCards.length} ・ 復習 ${p.due.length}）</button>` : ''}</div>`;
    }
    const locked = !!inProg;
    const deckList = S.decks.length ? `<h2>教材</h2><div class="decks${locked ? ' locked' : ''}">${S.decks.map((d, i) => {
      const on = !S.settings.disabled.includes(d.id);
      const nw = d.cards.filter(c => !S.progress[c.id]).length, du = d.cards.filter(c => S.progress[c.id] && S.progress[c.id].d <= today).length;
      const pic = d.image ? `<img src="${esc(d.image)}" alt="" draggable="false">` : `<span class="ph">${esc((d.subject || d.name).slice(0, 1))}</span>`;
      return `<button class="deck${on ? ' on' : ''}" data-deckpick="${esc(d.id)}" ${locked ? 'disabled' : ''}>
        <span class="win">${pic}<span class="lamp">${String(i + 1).padStart(2, '0')}</span></span>
        <span class="dn"><b>${esc(d.name)}</b><small>${esc(d.subject || '教材')}<br>未学習 ${nw} ・ 復習 ${du}</small></span><span class="chk"></span></button>`;
    }).join('')}</div>${locked ? '<p class="help" style="text-align:center">学習の途中は変更できません。終えると選び直せます。</p>' : ''}` : '';
    app().innerHTML = `<section>
      <div class="brand"><span class="logo">ELPIS</span><span class="date">${dateLabel(today)}</span></div>
      ${main}
      ${deckList}
      <div class="chips">
        <div class="chip"><b>${calcStreak()}</b><span>連続日数</span></div>
        <div class="chip"><b>${tl.a}</b><span>今日の回答</span></div>
        <div class="chip"><b>${mastered}</b><span>定着</span></div>
      </div>
      ${errBox}
      <div class="theme-tag">TODAY'S TONE · ${esc(TH.n)}</div></section>`;
    const st = $('#start'); if (st) st.onclick = () => { if (inProg) { S.view = 'session'; render(); } else startSession(); };
    const ex = $('#extra'); if (ex) ex.onclick = startSession;
    app().onclick = e => { const b = e.target.closest('[data-deckpick]'); if (b && !b.disabled) toggleDeck(b.dataset.deckpick); };
  }

  function toggleDeck(id) {
    const dis = S.settings.disabled;
    if (!dis.includes(id)) { if (enabledDecks().length <= 1) { toast('教材をひとつは選んでください'); return; } S.settings.disabled = [...dis, id]; }
    else S.settings.disabled = dis.filter(x => x !== id);
    saveSettings(); const y = window.scrollY; home(); window.scrollTo(0, y);
  }

  /* ---------- セッション画面 ---------- */
  let mode = 'ask', lastInput = '', autoT = 0;
  const curCard = () => { const s = S.session; return S.cards.get(s.queue[s.idx]); };
  function sessionView() { clearTimeout(autoT); S.session.phase === 'learn' ? learnView() : quizView(); }

  function topBar() { const s = S.session; return `<header class="s-top"><button class="icon" id="quit" aria-label="中断">×</button><div class="s-phase">${PHASE[s.phase]}</div><div class="s-count" id="cnt"></div></header><div class="bar"><i id="fill"></i></div>`; }
  function setCount() { const s = S.session; $('#cnt').textContent = Math.min(s.idx + 1, s.queue.length) + ' / ' + s.queue.length; $('#fill').style.width = (s.idx / Math.max(1, s.queue.length) * 100) + '%'; }
  function bindQuit() { $('#quit').onclick = () => { clearTimeout(autoT); S.view = 'home'; render(); }; }

  function learnView() {
    const s = S.session;
    app().innerHTML = `<div class="session">${topBar()}<div id="lc"></div>
      <div class="row"><button class="ghost small" id="prev">前へ</button><button class="primary" id="next"></button></div>
      <button class="skip" id="skip">暗記をスキップしてテストへ</button></div>`;
    bindQuit();
    const show = () => {
      const c = curCard(); if (!c) { advancePhase(); return; }
      setCount();
      $('#lc').innerHTML = `<div class="card q-card learn-card"><div class="q-tag">覚える</div><div class="q-text">${nl(c.q)}</div><div class="divider"></div>
        <div class="l-ans">${esc(c.a[0])}</div>${c.a.length > 1 ? `<div class="alts">別解: ${esc(c.a.slice(1).join(' / '))}</div>` : ''}
        ${c.note ? `<div class="q-hint">${nl(c.note)}</div>` : ''}</div>`;
      $('#next').textContent = s.idx >= s.queue.length - 1 ? 'テストへ' : '次へ';
      $('#prev').style.visibility = s.idx ? 'visible' : 'hidden';
    };
    $('#next').onclick = () => { s.idx++; saveSession(); if (s.idx >= s.queue.length) advancePhase(); else show(); };
    $('#skip').onclick = () => advancePhase();
    $('#prev').onclick = () => { if (s.idx > 0) { s.idx--; saveSession(); show(); } };
    show();
  }

  function quizView() {
    app().innerHTML = `<div class="session">${topBar()}
      <div class="card q-card" id="qc"><div class="q-tag" id="qtag"></div><div class="q-text" id="qt"></div><div class="q-hint" id="qh"></div><div id="fb"></div></div>
      <input id="ans" class="ans" type="text" inputmode="text" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false" enterkeyhint="done" placeholder="答えを入力" aria-label="答え">
      <div class="row"><button class="ghost small" id="giveup">わからない</button><button class="primary" id="go">答える</button></div></div>`;
    bindQuit();
    if (KB.want()) { KB.show(); const an = $('#ans'); an.readOnly = true; an.setAttribute('inputmode', 'none'); an.classList.add('kbin'); }
    $('#go').onclick = () => submit(false);
    $('#giveup').onclick = () => submit(true);
    $('#ans').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); submit(false); } });
    showQ(true);
  }
  function showQ(first) {
    const s = S.session;
    if (s.idx >= s.queue.length) { advancePhase(); return; }
    const c = curCard(); if (!c) { s.idx++; showQ(); return; }
    mode = 'ask'; clearTimeout(autoT);
    const qc = $('#qc'); qc.className = 'card q-card'; qc.style.animation = 'none'; void qc.offsetWidth; qc.style.animation = '';
    $('#qtag').textContent = PHASE[s.phase];
    $('#qt').innerHTML = nl(c.q);
    const hs = [];
    if (c.hint) hs.push('ヒント: ' + c.hint);
    if (S.settings.showLength) hs.push(c.a[0].length + '文字');
    $('#qh').textContent = hs.join('  ・  '); $('#qh').style.display = hs.length ? '' : 'none';
    $('#fb').innerHTML = ''; $('#fb').className = '';
    KB.setFb(false); KB.setLayout(c);
    const a = $('#ans'); a.value = ''; a.readOnly = KB.active;
    $('#go').textContent = '答える'; $('#giveup').style.display = '';
    if (!KB.active) { a.setAttribute('inputmode', KB.layout === 'num' ? 'numeric' : 'text'); a.focus(); }
    setCount();
  }
  function submit(giveUp) {
    if (mode === 'fb') { next(); return; }
    const s = S.session, c = curCard(), a = $('#ans');
    let r;
    if (giveUp) r = { ok: false, gave: true };
    else { r = judge(c, a.value); if (r.empty) { a.classList.remove('shake'); void a.offsetWidth; a.classList.add('shake'); if (!KB.active) a.focus(); return; } }
    mode = 'fb'; KB.setFb(true); lastInput = a.value.trim(); a.readOnly = true;
    const firstTry = s.phase === 'newtest' || s.phase === 'review';
    if (firstTry) { s.first[c.id] = r.ok; applyFirst(c, r.ok); saveProgress(); if (!r.ok) s.wrong.push(c.id); }
    else { s.rAns = (s.rAns || 0) + 1; if (!r.ok) s.queue.push(c.id); }
    logAnswer(r.ok, s.phase === 'newtest');
    saveSession();
    const qc = $('#qc'); qc.classList.add(r.ok ? 'ok' : 'ng');
    const fb = $('#fb'); fb.className = 'fb ' + (r.ok ? 'ok' : 'ng');
    fb.innerHTML = `<div class="mark">${r.ok ? '✓ 正解' : (r.gave ? '答えを確認' : '✗ 不正解')}</div>
      <div class="corr">${esc(c.a[0])}</div>
      ${c.a.length > 1 ? `<div class="mine">別解: ${esc(c.a.slice(1).join(' / '))}</div>` : ''}
      ${!r.ok && !r.gave ? `<div class="mine">あなたの答え: ${esc(lastInput)}${r.close ? '　— 惜しい！綴りを確認' : ''}</div>` : ''}
      ${c.note ? `<div class="note">${nl(c.note)}</div>` : ''}
      ${!r.ok && firstTry ? '<span class="later">この後もう一度出題します</span>' : ''}`;
    $('#go').textContent = '次へ'; $('#giveup').style.display = 'none';
    { const mk = $('#fb .mark').getBoundingClientRect(), cr = qc.getBoundingClientRect(); FX.result(r.ok, cr.left + cr.width / 2, mk.top + mk.height / 2); }
    const last = s.idx >= s.queue.length - 1;
    if (r.ok && S.settings.autoAdvance && !c.note && !last) {
      const d = Number(S.settings.autoDelay);
      if (d > 0) autoT = setTimeout(() => { if (mode === 'fb') next(); }, d); else next();
    }
  }
  function next() { clearTimeout(autoT); const s = S.session; s.idx++; saveSession(); showQ(); }

  /* ---------- まとめ ---------- */
  function summary() {
    const s = S.session, ids = Object.keys(s.first), ok = ids.filter(i => s.first[i]).length;
    const wrong = uniq(s.wrong).filter(i => S.cards.has(i));
    const pct = ids.length ? Math.round(ok / ids.length * 100) : 0;
    app().innerHTML = `<section><div class="sum-hero"><div class="big">${pct}%</div><p>${ids.length}問中 ${ok}問 正解（初回）</p></div>
      <div class="chips"><div class="chip"><b>${s.newIds.length}</b><span>新規</span></div><div class="chip"><b>${s.reviewIds.length}</b><span>復習</span></div><div class="chip"><b>${calcStreak()}</b><span>連続日数</span></div></div>
      <h2>今日間違えた問題（${wrong.length}）</h2>
      <div class="list">${wrong.length ? wrong.map(i => { const c = S.cards.get(i); return `<div class="li"><span>${nl(c.q)}</span><b>${esc(c.a[0])}</b></div>`; }).join('') : '<div class="li"><span>ありません。完璧です！</span></div>'}</div>
      <div class="row" style="margin-top:22px"><button class="primary" id="close">ホームへ</button></div></section>`;
    $('#close').onclick = () => { S.view = 'home'; render(); };
  }

  /* ---------- 進捗 ---------- */
  function stats() {
    const today = dayKey(), days = [];
    for (let i = 6; i >= 0; i--) days.push(addDays(today, -i));
    const max = Math.max(5, ...days.map(d => (S.log[d] || {}).a || 0));
    const up = []; for (let i = 0; i < 7; i++) up.push(0);
    for (const [id, v] of Object.entries(S.progress)) { if (!S.cards.has(id)) continue; const k = Math.max(0, dayIndex(v.d) - dayIndex(today)); if (k < 7) up[k]++; }
    const upMax = Math.max(3, ...up);
    const deckRows = S.decks.map(d => {
      let nw = 0, lr = 0, ms = 0;
      d.cards.forEach(c => { const p = S.progress[c.id]; if (!p) nw++; else if (p.s >= MASTER) ms++; else lr++; });
      const t = d.cards.length || 1;
      return `<div class="card" style="margin-bottom:10px"><div class="deck-name">${esc(d.name)} <span class="muted" style="font-size:12px">${esc(d.subject)}</span></div>
        <div class="stack"><i style="width:${ms / t * 100}%;background:var(--good)"></i><i style="width:${lr / t * 100}%;background:var(--accent)"></i></div>
        <div class="legend"><span>定着 <b>${ms}</b></span><span>学習中 <b>${lr}</b></span><span>未学習 <b>${nw}</b></span><span>計 <b>${d.cards.length}</b></span></div></div>`;
    }).join('') || '<div class="card empty">教材がありません</div>';
    const weak = Object.entries(S.progress).filter(([id, v]) => S.cards.has(id) && v.w > 0).sort((a, b) => b[1].w - a[1].w).slice(0, 8);
    app().innerHTML = `<section><div class="brand"><span class="logo">PROGRESS</span></div>
      <h2>直近7日の回答数</h2><div class="card"><div class="bars">${days.map(d => { const n = (S.log[d] || {}).a || 0; return `<div><span>${n || ''}</span><i style="height:${n / max * 80}%"></i><span>${Number(d.slice(8))}</span></div>`; }).join('')}</div></div>
      <h2>これからの復習予定</h2><div class="card"><div class="bars">${up.map((n, i) => `<div><span>${n || ''}</span><i style="height:${n / upMax * 80}%"></i><span>${i ? '+' + i : '今日'}</span></div>`).join('')}</div></div>
      <h2>教材ごとの定着</h2>${deckRows}
      <h2>苦手な問題</h2><div class="list">${weak.length ? weak.map(([id, v]) => { const c = S.cards.get(id); return `<div class="li"><span>${nl(c.q)}</span><b>${esc(c.a[0])}<br><span class="muted" style="font-weight:400">誤答${v.w}回</span></b></div>`; }).join('') : '<div class="li"><span>まだ間違えた問題はありません</span></div>'}</div></section>`;
  }

  /* ---------- 間違い一覧（教科別） ---------- */
  const WF = { subject: 'all', sort: 'count', only: false };
  function wrongView() {
    const deckOf = c => S.decks.find(d => d.id === c.deckId) || {};
    const all = Object.entries(S.progress).filter(([id, v]) => S.cards.has(id) && v.w > 0)
      .map(([id, v]) => { const c = S.cards.get(id), d = deckOf(c); return { c, v, sub: d.subject || 'その他', deck: d.name || '' }; });
    const subs = uniq(all.map(x => x.sub));
    if (WF.subject !== 'all' && !subs.includes(WF.subject)) WF.subject = 'all';
    let list = all.filter(x => WF.subject === 'all' || x.sub === WF.subject);
    if (WF.only) list = list.filter(x => x.v.s < MASTER);
    list.sort(WF.sort === 'count' ? (a, b) => b.v.w - a.v.w || a.c.q.localeCompare(b.c.q)
      : (a, b) => (b.v.lw || b.v.t || '').localeCompare(a.v.lw || a.v.t || ''));
    const chip = (k, label, on, n) => `<button class="fchip ${on ? 'on' : ''}" data-wf="${k}">${esc(label)}${n !== undefined ? ` <b>${n}</b>` : ''}</button>`;
    const item = x => {
      const done = x.v.s >= MASTER;
      return `<div class="wi"><div class="wq">${nl(x.c.q)}</div><div class="wa">${esc(x.c.a[0])}</div>
        ${x.c.a.length > 1 ? `<div class="wm">別解: ${esc(x.c.a.slice(1).join(' / '))}</div>` : ''}
        <div class="wm">誤答 <b>${x.v.w}</b>回 ・ 正答 <b>${x.v.c}</b>回${x.v.lw ? ' ・ 最終ミス ' + esc(x.v.lw.slice(5).replace('-', '/')) : ''}</div>
        <div class="wm"><span class="badge ${done ? 'good' : ''}">${done ? '定着済み' : '要復習'}</span> 次回 ${esc(x.v.d.slice(5).replace('-', '/'))}${x.c.note ? '<br>' + nl(x.c.note) : ''}</div></div>`;
    };
    let body;
    if (!list.length) body = `<div class="card empty">${all.length ? '条件に合う問題はありません' : 'まだ間違えた問題はありません'}</div>`;
    else if (WF.subject === 'all') body = uniq(list.map(x => x.sub)).map(sub => { const g = list.filter(x => x.sub === sub); return `<h2>${esc(sub)}（${g.length}）</h2><div class="wlist">${g.map(item).join('')}</div>`; }).join('');
    else body = `<div class="wlist" style="margin-top:14px">${list.map(item).join('')}</div>`;
    app().innerHTML = `<section><div class="brand"><span class="logo">MISTAKES</span><span class="date">${all.length}語</span></div>
      <div class="fchips" style="margin-top:16px">${chip('s:all', 'すべて', WF.subject === 'all', all.length)}${subs.map(sb => chip('s:' + sb, sb, WF.subject === sb, all.filter(x => x.sub === sb).length)).join('')}</div>
      <div class="fchips">${chip('o:count', '誤答が多い順', WF.sort === 'count')}${chip('o:recent', '最近ミスした順', WF.sort === 'recent')}${chip('only', '要復習のみ', WF.only)}</div>
      ${body}</section>`;
    app().onclick = e => {
      const b = e.target.closest('[data-wf]'); if (!b) return;
      const k = b.dataset.wf;
      if (k === 'only') WF.only = !WF.only; else if (k.startsWith('s:')) WF.subject = k.slice(2); else WF.sort = k.slice(2);
      const y = window.scrollY; wrongView(); window.scrollTo(0, y);
    };
  }

  /* ---------- 設定 ---------- */
  function settings() {
    const st = S.settings;
    const stepper = (k, label, min, max, step, note) => `<div class="set-row"><div>${label}${note ? `<small>${note}</small>` : ''}</div><div class="stepper" data-k="${k}" data-min="${min}" data-max="${max}" data-step="${step}"><button data-d="-1">−</button><b>${st[k]}</b><button data-d="1">＋</button></div></div>`;
    const sw = (k, label, note) => `<div class="set-row"><div>${label}${note ? `<small>${note}</small>` : ''}</div><label class="switch"><input type="checkbox" data-k="${k}" ${st[k] ? 'checked' : ''}><span></span></label></div>`;
    const decks = S.decks.map(d => `<div class="set-row"><div><div class="deck-name">${esc(d.name)}</div><small>${esc(d.subject)} ・ ${d.cards.length}問${d.user ? ' ・ 取り込み' : ''}</small>
      <div class="btns" style="margin-top:6px"><button class="btn danger" data-reset="${esc(d.id)}">進捗をリセット</button>${d.user ? `<button class="btn danger" data-del="${esc(d.id)}">削除</button>` : ''}</div></div>
      <label class="switch"><input type="checkbox" data-deck="${esc(d.id)}" ${st.disabled.includes(d.id) ? '' : 'checked'}><span></span></label></div>`).join('');
    app().innerHTML = `<section><div class="brand"><span class="logo">SETTINGS</span></div>
      <h2>学習</h2><div class="card">
        ${stepper('newPerDay', '1日の新規数', 0, 100, 1)}
        ${stepper('reviewCap', '1日の復習上限', 10, 300, 10, '超えた分は翌日以降に持ち越し')}
        ${sw('caseSensitive', '大文字小文字を区別', 'オンなら大文字・小文字も正誤に含めます（Shiftキーで大文字入力）')}
        ${sw('showLength', '文字数をヒント表示')}
        <div class="set-row" style="display:block"><div>タッチキーボード<small>自動: iPhone・iPadなどでは表示、PCでは非表示</small></div>
          <div class="seg three" id="kbSeg">${[['auto', '自動'], ['on', '常に表示'], ['off', '表示しない']].map(([v, l]) => `<button data-kbmode="${v}" class="${st.kbMode === v ? 'on' : ''}">${l}</button>`).join('')}</div></div>
        ${sw('shuffle', '出題順をシャッフル', 'オフなら教材の順番どおり（復習は期限が古い順）')}
        ${sw('skipLearn', '暗記フェーズを省略', '新規もいきなりテストから始めます')}
        ${sw('autoAdvance', '正解時に自動で次へ')}
        <div class="set-row" style="display:block"><div>次の問題までの待ち時間<small>正解のあと、自動で進むまでの時間</small></div>
          <div class="seg" id="delaySeg">${[[0, '即時'], [300, '0.3秒'], [600, '0.6秒'], [1100, '1.1秒']].map(([v, l]) => `<button data-delay="${v}" class="${Number(st.autoDelay) === v ? 'on' : ''}">${l}${v === 1100 ? '<i>標準</i>' : ''}</button>`).join('')}</div></div>
      </div>
      <h2>デザイン</h2><div class="card">
        ${sw('reduceMotion', '背景の動きを止める')}
        <div class="themes"><button class="sw auto ${st.theme === 'auto' ? 'on' : ''}" data-theme="auto">日替わり（おすすめ）</button>
        ${THEMES.map((t, i) => `<button class="sw ${String(st.theme) === String(i) ? 'on' : ''}" data-theme="${i}" style="background:linear-gradient(135deg,${t.bg[0]},${t.ac},${t.ac2})" aria-label="${esc(t.n)}"></button>`).join('')}</div>
      </div>
      <h2>教材</h2><div class="card">${decks || '<div class="muted">教材なし</div>'}
        <div class="set-row" style="display:block"><div class="deck-name">CSVを取り込む</div>
          <p class="help">列: <b>question, answer</b>（任意: alt=別解, hint, note, id）。別解は「|」区切り。同じ名前で取り込むと入れ替わり、進捗は引き継がれます（id列があると確実）。</p>
          <input class="field" id="impName" placeholder="教材名（例: 理科 化学）"><input class="field" id="impSub" placeholder="教科（例: 理科）">
          <input class="field" id="impFile" type="file" accept=".csv,.tsv,.txt,text/csv,text/plain"><textarea class="field" id="impText" placeholder="またはCSVをここに貼り付け"></textarea>
          <div class="btns"><button class="btn acc" id="impGo">取り込む</button></div></div></div>
      <h2>データ</h2><div class="card">
        <p class="help" style="margin-top:0">学習記録はこの端末のブラウザ内に保存されます。機種変更やSafariのデータ削除に備えて、ときどきバックアップしてください。</p>
        <div class="btns"><button class="btn" id="exp">バックアップを保存</button><button class="btn" id="expCopy">コピー</button></div>
        <textarea class="field" id="bkText" placeholder="復元するバックアップを貼り付け"></textarea>
        <div class="btns"><button class="btn" id="bkFile">ファイルから復元</button><button class="btn acc" id="bkGo">貼り付けから復元</button></div>
        <input type="file" id="bkInput" accept=".json,application/json" class="hidden"></div></section>`;
    bindSettings();
  }
  async function readFileText(file) {
    const buf = await file.arrayBuffer();
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { return new TextDecoder('shift_jis').decode(buf); }
  }
  function backupObj() { return { v: 1, at: new Date().toISOString(), progress: S.progress, settings: S.settings, log: S.log, userdecks: store.get('userdecks', []) }; }
  function bindSettings() {
    const a = app();
    a.onclick = e => {
      const b = e.target.closest('button'); if (!b) return;
      const sp = b.closest('.stepper');
      if (sp) { const k = sp.dataset.k, v = Math.max(+sp.dataset.min, Math.min(+sp.dataset.max, S.settings[k] + (+b.dataset.d) * (+sp.dataset.step))); S.settings[k] = v; saveSettings(); sp.querySelector('b').textContent = v; return; }
      if (b.dataset.kbmode) { S.settings.kbMode = b.dataset.kbmode; saveSettings(); $('#kbSeg').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); return; }
      if (b.dataset.delay !== undefined) { S.settings.autoDelay = Number(b.dataset.delay); saveSettings(); $('#delaySeg').querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)); return; }
      if (b.dataset.theme !== undefined) { S.settings.theme = b.dataset.theme; saveSettings(); applyTheme(); render(); return; }
      if (b.dataset.reset) { if (confirm('この教材の学習進捗をすべて消します。よろしいですか？')) { S.cards.forEach((c, id) => { if (c.deckId === b.dataset.reset) delete S.progress[id]; }); saveProgress(); toast('リセットしました'); } return; }
      if (b.dataset.del) { if (confirm('この教材を削除します。よろしいですか？')) { store.set('userdecks', store.get('userdecks', []).filter(u => u.id !== b.dataset.del)); S.cards.forEach((c, id) => { if (c.deckId === b.dataset.del) delete S.progress[id]; }); saveProgress(); rebuildDecks(); render(); } return; }
      if (b.id === 'impGo') doImport();
      if (b.id === 'exp') { const blob = new Blob([JSON.stringify(backupObj())], { type: 'application/json' }); const u = URL.createObjectURL(blob); const l = document.createElement('a'); l.href = u; l.download = 'elpis-backup-' + dayKey() + '.json'; document.body.appendChild(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(u), 3000); }
      if (b.id === 'expCopy') { const t = JSON.stringify(backupObj()); (navigator.clipboard ? navigator.clipboard.writeText(t) : Promise.reject()).then(() => toast('コピーしました'), () => { $('#bkText').value = t; $('#bkText').select(); toast('テキストを選択しました。コピーしてください'); }); }
      if (b.id === 'bkFile') $('#bkInput').click();
      if (b.id === 'bkGo') restore($('#bkText').value);
    };
    a.onchange = async e => {
      const t = e.target;
      if (t.dataset.k) { S.settings[t.dataset.k] = t.checked; saveSettings(); if (t.dataset.k === 'reduceMotion') BG.start(); }
      if (t.dataset.deck) { const d = S.settings.disabled.filter(x => x !== t.dataset.deck); if (!t.checked) d.push(t.dataset.deck); S.settings.disabled = d; saveSettings(); }
      if (t.id === 'bkInput' && t.files[0]) restore(await readFileText(t.files[0]));
      if (t.id === 'impFile' && t.files[0]) { $('#impText').value = await readFileText(t.files[0]); if (!$('#impName').value) $('#impName').value = t.files[0].name.replace(/\.[^.]+$/, ''); }
    };
  }
  function doImport() {
    const name = $('#impName').value.trim(), text = $('#impText').value;
    if (!name) { toast('教材名を入力してください'); return; }
    const id = 'u-' + hash(name), cards = buildCards(parseCSV(text), id);
    if (!cards.length) { toast('問題を読み取れませんでした。列を確認してください'); return; }
    const list = store.get('userdecks', []).filter(u => u.id !== id);
    list.push({ id, name, subject: $('#impSub').value.trim(), csv: text });
    if (!store.set('userdecks', list)) { toast('保存容量が足りません'); return; }
    rebuildDecks(); toast(cards.length + '問を取り込みました'); render();
  }
  function restore(text) {
    try {
      const o = JSON.parse(text);
      if (!o || o.v !== 1 || typeof o.progress !== 'object') throw 0;
      if (!confirm('現在の学習記録を上書きして復元します。よろしいですか？')) return;
      S.progress = o.progress || {}; S.log = o.log || {}; S.settings = Object.assign({}, DEF, o.settings || {});
      saveProgress(); saveLog(); saveSettings(); store.set('userdecks', o.userdecks || []);
      S.session = null; saveSession(); rebuildDecks(); applyTheme(); BG.start(); toast('復元しました'); render();
    } catch (e) { toast('バックアップを読み込めませんでした'); }
  }

  /* ---------- 起動 ---------- */
  document.addEventListener('keydown', e => {
    if (e.key !== 'Enter' || S.view !== 'session' || e.target.tagName === 'INPUT' || e.target.tagName === 'BUTTON' || e.target.tagName === 'TEXTAREA') return;
    if (S.session.phase === 'learn') $('#next').click(); else if (mode === 'fb') next(); else if (KB.shown) submit(false);
  });
  document.addEventListener('keydown', e => { // 物理キーボードでもキーボード表示中は入力できる
    if (!KB.shown || S.view !== 'session' || !S.session || S.session.phase === 'learn' || e.metaKey || e.ctrlKey || e.altKey) return;
    let v = null;
    if (e.key === 'Backspace') v = 'back'; else if (e.key === ' ') v = 'space'; else if ((KB.layout === 'num' ? /^[0-9]$/ : /^[a-zA-Z,.?!'0-9]$/).test(e.key)) v = e.key;
    if (v) { e.preventDefault(); KB.press(v); }
  });
  document.addEventListener('gesturestart', e => e.preventDefault()); // iOSのピンチ拡大を無効化
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { applyTheme(); if (S.view === 'home') render(); } });
  async function boot() {
    buildNav(); BG.init(); FX.init(); KB.init(); applyTheme();
    S.builtin = await loadBuiltin(); rebuildDecks();
    render();
    if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });
  }
  window.__elpis = { S, judge, applyFirst, plan, buildCards, parseCSV, IV };
  boot();
})();
