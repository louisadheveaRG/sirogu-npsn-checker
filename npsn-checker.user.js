// ==UserScript==
// @name         Sirogu NPSN Checker
// @namespace    sirogu-npsn-checker
// @version      1.3
// @description  Cek apakah nama & jenjang organisasi sesuai dengan data School (berdasarkan referenceId / NPSN)
// @match        https://organization.sirogu.com/*
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const CONCURRENCY = 6;

  // ---------- Jenjang ----------
  // "MIN"/"MAN" ambigu: MIN = Madrasah Ibtidaiyah Negeri, MAN = Aliyah Negeri.
  const levelOf = (raw) => {
    const s = String(raw || '').trim().toLowerCase().replace(/[`'\u2019.]/g, '');
    if (!s) return '';
    // spesifik dulu
    if (/^(slb|sdlb|smplb|smalb)/.test(s)) return 'SLB';
    if (/^(smk|mak\b|sekolah menengah kejuruan)/.test(s)) return 'SMK';
    if (/^(smp|mts|sekolah menengah pertama|madrasah tsanawiyah)/.test(s)) return 'SMP';
    if (/^(sma|man\b|mas\b|ma\b|sekolah menengah atas|madrasah aliyah)/.test(s)) return 'SMA';
    if (/^(sd|min\b|mis\b|mi\b|sekolah dasar|madrasah ibtidaiyah)/.test(s)) return 'SD';
    if (/^(paud|kb\b|tk|ra\b|taman kanak|raudhatul|play ?group|kober|sps\b|tpa\b)/.test(s)) return 'PAUD';
    if (/^(pkbm|spnf|skb)/.test(s)) return 'PKBM';
    return '';
  };
  // Dari nama organisasi (mis. "SMAIT Al Fatih") ambil jenjang di kata pertama.
  const levelFromName = (name) => levelOf(name);
  // Dari field type data School (mis. "SD", "SMP", "MTs", ...)
  const levelFromType = (type) => levelOf(type) || String(type || '').toUpperCase();

  // ---------- Nama ----------
  const normName = (s) =>
    String(s || '')
      .toLowerCase()
      .replace(/[`'\u2019.]/g, '')
      .replace(/\bnegeri\b/g, 'n')
      .replace(/\bswasta\b/g, 's')
      .replace(/\bislam terpadu\b/g, 'it')
      .replace(/\bislamic\b/g, 'islam')
      .replace(/[^a-z0-9]+/g, '');

  const lev = (a, b) => {
    if (a === b) return 0;
    const m = a.length, n = b.length;
    if (!m) return n;
    if (!n) return m;
    let prev = Array.from({ length: n + 1 }, (_, i) => i);
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      }
      prev = cur;
    }
    return prev[n];
  };
  const similarity = (a, b) => {
    const x = normName(a), y = normName(b);
    if (!x || !y) return 0;
    return 1 - lev(x, y) / Math.max(x.length, y.length);
  };

  // ---------- Data ----------
  // Parser sederhana untuk format devalue SvelteKit (__data.json).
  const parseOrganizations = (json) => {
    const d = json.nodes.find((n) => n && n.type === 'data' && n.data).data;
    const list = d[d[0].organizations];
    return list.map((i) => {
      const o = {};
      for (const [k, v] of Object.entries(d[i])) o[k] = d[v];
      return o;
    });
  };

  const getNpsn = (org) => {
    if (!org.metadata) return '';
    try {
      const m = JSON.parse(org.metadata);
      for (const k of Object.keys(m)) if (k.trim().toLowerCase() === 'npsn') return String(m[k]).trim();
    } catch (e) { /* metadata bukan JSON */ }
    return '';
  };

  // Kunci penghubung org -> School: utamanya referenceId (serial School, mis. "ID-70028663-0"),
  // cadangan: metadata npsn/NPSN.
  const getKey = (org) => {
    if (org.referenceId) return 'ref:' + org.referenceId;
    const n = getNpsn(org);
    return n ? 'npsn:' + n : '';
  };

  const cache = new Map();
  const fetchSchool = async (npsn) => {
    if (cache.has(npsn)) return cache.get(npsn);
    let res;
    try {
      const url = npsn.startsWith('ref:') ? '/api/proxy/rg-school/school/' + encodeURIComponent(npsn.slice(4)) : '/api/proxy/rg-school/school/npsn/' + encodeURIComponent(npsn.slice(5));
      const r = await fetch(url, { credentials: 'same-origin' });
      if (r.status === 404 || r.status === 400) res = { notFound: true };
      else if (!r.ok) res = { error: 'HTTP ' + r.status };
      else {
        const j = await r.json();
        res = j && j.data && j.data.npsn ? { school: j.data } : { notFound: true };
      }
    } catch (e) {
      res = { error: String(e) };
    }
    cache.set(npsn, res);
    return res;
  };

  const compare = (org, npsn, r) => {
    const row = {
      serial: org.serial, orgName: org.name, orgType: org.type, npsn: npsn.replace(/^(ref|npsn):/, ''),
      orgLevel: levelFromName(org.name), schoolName: '', schoolType: '', schoolLevel: '',
      sim: 0, nameOk: false, levelOk: false, status: '',
    };
    if (r.error) { row.status = 'ERROR'; row.note = r.error; return row; }
    if (r.notFound) { row.status = 'NPSN TIDAK DITEMUKAN'; row.note = 'NPSN tidak ada di data School, cek apakah salah ketik'; return row; }
    const s = r.school;
    row.schoolName = s.name || '';
    row.npsn = s.npsn || row.npsn;
    const mn = getNpsn(org);
    if (mn && s.npsn && mn !== s.npsn) row.note = 'NPSN di metadata (' + mn + ') beda dengan referensi School (' + s.npsn + ')';
    row.schoolType = s.type || '';
    row.schoolLevel = levelFromType(s.type) || levelOf(s.name);
    row.sim = similarity(org.name, s.name);
    row.nameOk = row.sim >= 0.9;
    row.levelOk = !!row.orgLevel && row.orgLevel === row.schoolLevel;
    if (!row.orgLevel) row.note = (row.note ? row.note + '; ' : '') + 'jenjang tidak terdeteksi dari nama org';
    if (row.nameOk && row.levelOk) row.status = 'SESUAI';
    else if (!row.nameOk && !row.levelOk) row.status = 'NAMA & JENJANG BEDA';
    else if (!row.nameOk) row.status = 'NAMA BEDA';
    else row.status = 'JENJANG BEDA';
    if (row.status !== 'SESUAI') row.note = (row.note ? row.note + '; ' : '') + 'Org: "' + org.name + '" \u2260 School: "' + s.name + '" (' + (s.type || 'tipe kosong') + ')';
    return row;
  };

  // ---------- UI ----------
  const STATUS_COLOR = {
    'SESUAI': '#16a34a', 'NAMA BEDA': '#d97706', 'JENJANG BEDA': '#d97706',
    'NAMA & JENJANG BEDA': '#dc2626', 'NPSN TIDAK DITEMUKAN': '#7c3aed', 'ERROR': '#6b7280',
  };
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

  let rows = [];
  let curFilter = '__bad'; // default: tampilkan semua yang BELUM sesuai
  let panel;

  const toCsv = () => {
    const head = ['Serial', 'Nama Org', 'NPSN', 'Jenjang Org', 'Nama School', 'Tipe School', 'Jenjang School', 'Kemiripan Nama', 'Status', 'Catatan'];
    const lines = [head].concat(rows.map((r) => [r.serial, r.orgName, r.npsn, r.orgLevel, r.schoolName, r.schoolType, r.schoolLevel, Math.round(r.sim * 100) + '%', r.ack ? 'SUDAH DICEK (valid)' : r.status, r.note || '']));
    return '﻿' + lines.map((l) => l.map((c) => '"' + String(c == null ? '' : c).replace(/"/g, '""') + '"').join(',')).join('\r\n');
  };

  const render = (filter, q) => {
    const body = panel.querySelector('#npc-body');
    const okMap = loadOk();
    rows.forEach((r) => (r.ack = r.status !== 'SESUAI' && okMap[r.serial] === sig(r)));
    const counts = {};
    rows.forEach((r) => { if (!r.ack) counts[r.status] = (counts[r.status] || 0) + 1; });
    const nBad = rows.filter((r) => r.status !== 'SESUAI' && !r.ack).length;
    const nAck = rows.filter((r) => r.ack).length;
    panel.querySelector('#npc-summary').innerHTML = Object.entries(counts)
      .map(([k, v]) => `<span style="background:${STATUS_COLOR[k] || '#444'};color:#fff;padding:2px 8px;border-radius:10px;margin-right:6px;cursor:pointer" data-f="${esc(k)}">${esc(k)}: ${v}</span>`)
      .join('') + `<b style="cursor:pointer;text-decoration:underline;margin-right:10px" data-f="__bad">PERLU DICEK (${nBad})</b>`
      + `<span style="cursor:pointer;text-decoration:underline;margin-right:10px;color:#0369a1" data-f="__ack">SUDAH DICEK/VALID (${nAck})</span>`
      + `<span style="cursor:pointer;text-decoration:underline" data-f="">semua (${rows.length})</span>`;
    const query = (q || '').toLowerCase();
    const match = (r) => {
      if (filter === '__bad') return r.status !== 'SESUAI' && !r.ack;
      if (filter === '__ack') return r.ack;
      if (filter) return r.status === filter && !r.ack;
      return true;
    };
    const show = rows.filter((r) => match(r) &&
      (!query || (r.orgName + r.schoolName + r.npsn + r.serial).toLowerCase().includes(query)));
    body.innerHTML = show.map((r) => `<tr>
      <td>${esc(r.serial)}</td><td>${esc(r.orgName)}</td><td>${esc(r.npsn)}</td>
      <td>${esc(r.schoolName)}</td>
      <td>${esc(r.orgLevel || '?')} / ${esc(r.schoolType || '-')}</td>
      <td>${r.schoolName ? Math.round(r.sim * 100) + '%' : '-'}</td>
      <td><b style="color:${r.ack ? '#0369a1' : STATUS_COLOR[r.status] || '#000'}">${r.ack ? 'SUDAH DICEK (valid)' : esc(r.status)}</b>${r.note ? '<br><small>' + esc(r.note) + '</small>' : ''}</td>
      <td>${r.status === 'SESUAI' ? '' : `<button data-act="${r.ack ? 'unack' : 'ack'}" data-s="${esc(r.serial)}">${r.ack ? 'Batalkan' : 'Tandai valid'}</button>`}</td></tr>`).join('');
  };

  // ---------- Daftar "sudah dicek / valid" (tersimpan di browser) ----------
  // Disimpan per serial org + tanda tangan (nama org, NPSN, nama & tipe School).
  // Kalau nama org atau referensi School-nya berubah, baris itu otomatis muncul lagi.
  const OK_KEY = 'npsn-checker-ok-v1';
  const loadOk = () => { try { return JSON.parse(localStorage.getItem(OK_KEY) || '{}'); } catch (e) { return {}; } };
  const saveOk = (m) => localStorage.setItem(OK_KEY, JSON.stringify(m));
  const sig = (r) => [r.orgName, r.npsn, r.schoolName, r.schoolType].join('|');

  const buildPanel = () => {
    if (panel) { panel.style.display = 'flex'; return; }
    panel = document.createElement('div');
    panel.style.cssText = 'position:fixed;inset:4vh 3vw;z-index:99999;background:#fff;color:#111;border:1px solid #888;border-radius:8px;box-shadow:0 8px 40px #0006;display:flex;flex-direction:column;font:13px system-ui,sans-serif';
    panel.innerHTML = `
      <style>#npc-t{border-collapse:collapse;width:100%}#npc-t th,#npc-t td{border-bottom:1px solid #e5e7eb;padding:4px 8px;text-align:left;vertical-align:top}#npc-t th{position:sticky;top:0;background:#f3f4f6}</style>
      <div style="padding:10px 14px;display:flex;gap:10px;align-items:center;border-bottom:1px solid #ddd">
        <b style="font-size:15px">NPSN Checker</b>
        <span id="npc-prog" style="flex:1"></span>
        <input id="npc-q" placeholder="cari nama / NPSN / serial" style="padding:4px 8px;border:1px solid #bbb;border-radius:4px;width:220px">
        <button id="npc-run">Mulai cek</button>
        <button id="npc-csv">Export CSV</button>
        <button id="npc-x">Tutup</button>
      </div>
      <div id="npc-summary" style="padding:8px 14px"></div>
      <div style="overflow:auto;flex:1;padding:0 14px 10px">
        <table id="npc-t"><thead><tr><th>Serial</th><th>Nama Org</th><th>NPSN</th><th>Nama di School</th><th>Jenjang (org / school)</th><th>Mirip</th><th>Status</th><th>Aksi</th></tr></thead><tbody id="npc-body"></tbody></table>
      </div>`;
    document.body.appendChild(panel);
    const q = panel.querySelector('#npc-q');
    panel.querySelector('#npc-x').onclick = () => (panel.style.display = 'none');
    panel.querySelector('#npc-summary').onclick = (e) => { if (e.target.dataset && 'f' in e.target.dataset) { curFilter = e.target.dataset.f; render(curFilter, q.value); } };
    q.oninput = () => render(curFilter, q.value);
    panel.querySelector('#npc-body').onclick = (e) => {
      const b = e.target.closest('button[data-act]');
      if (!b) return;
      const r = rows.find((x) => x.serial === b.dataset.s);
      if (!r) return;
      const m = loadOk();
      if (b.dataset.act === 'ack') m[r.serial] = sig(r); else delete m[r.serial];
      saveOk(m);
      render(curFilter, q.value);
    };
    panel.querySelector('#npc-csv').onclick = () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([toCsv()], { type: 'text/csv;charset=utf-8' }));
      a.download = 'npsn-check-' + new Date().toISOString().slice(0, 10) + '.csv';
      a.click();
    };
    panel.querySelector('#npc-run').onclick = run;
    setTimeout(run, 0); // langsung jalan saat panel dibuka
  };

  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    const prog = panel.querySelector('#npc-prog');
    const btn = panel.querySelector('#npc-run');
    btn.disabled = true;
    rows = [];
    cache.clear();
    try {
      prog.textContent = 'Mengambil daftar organisasi...';
      const json = await (await fetch('/organization/__data.json', { credentials: 'same-origin' })).json();
      const orgs = parseOrganizations(json);
      const targets = orgs.map((o) => [o, getKey(o)]).filter(([, n]) => n);
      let done = 0, idx = 0;
      const worker = async () => {
        while (idx < targets.length) {
          const [org, npsn] = targets[idx++];
          rows.push(compare(org, npsn, await fetchSchool(npsn)));
          done++;
          if (done % 5 === 0 || done === targets.length) {
            prog.textContent = `Cek ${done}/${targets.length} (dari ${orgs.length} org, ${orgs.length - targets.length} tanpa referensi School/NPSN dilewati)`;
          }
        }
      };
      await Promise.all(Array.from({ length: CONCURRENCY }, worker));
      const order = { 'NAMA & JENJANG BEDA': 0, 'NAMA BEDA': 1, 'JENJANG BEDA': 2, 'NPSN TIDAK DITEMUKAN': 3, 'ERROR': 4, 'SESUAI': 5 };
      rows.sort((a, b) => (order[a.status] - order[b.status]) || a.sim - b.sim);
      prog.textContent = `Selesai: ${targets.length} org ber-referensi School dicek (dari ${orgs.length} org).`;
      render(curFilter, panel.querySelector('#npc-q').value);
    } catch (e) {
      prog.textContent = 'Gagal: ' + e;
    } finally {
      running = false;
      btn.disabled = false;
    }
  };

  const addButton = () => {
    if (document.getElementById('npc-open')) return;
    const b = document.createElement('button');
    b.id = 'npc-open';
    b.textContent = 'Cek NPSN';
    b.style.cssText = 'position:fixed;right:18px;bottom:18px;z-index:99998;padding:10px 16px;background:#2563eb;color:#fff;border:0;border-radius:8px;font:600 13px system-ui;cursor:pointer;box-shadow:0 2px 10px #0004';
    b.onclick = buildPanel;
    document.body.appendChild(b);
  };
  addButton();
  new MutationObserver(addButton).observe(document.body, { childList: true });
})();

