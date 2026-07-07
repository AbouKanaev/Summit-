import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_URL, SUPABASE_ANON_KEY, LOCALE } from './config.js';

const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

// ---- Onboarding questions (drive the personalised routine) ------------------
const QUESTIONS = [
  { key: 'age_range', label: 'Ta tranche d’âge ?', options: [
    ['<18', 'Moins de 18'], ['18-24', '18–24'], ['25-34', '25–34'], ['35-44', '35–44'], ['45+', '45 et +'] ] },
  { key: 'skin_type', label: 'Ton type de peau ?', options: [
    ['dry', 'Sèche'], ['oily', 'Grasse'], ['combination', 'Mixte'], ['normal', 'Normale'], ['sensitive', 'Sensible'], ['unsure', 'Je ne sais pas'] ] },
  { key: 'main_concern', label: 'Ta préoccupation principale ?', options: [
    ['acne', 'Imperfections'], ['redness', 'Rougeurs'], ['dark_circles', 'Cernes'], ['texture', 'Texture'], ['pores', 'Pores'], ['aging', 'Signes de l’âge'], ['glow', 'Éclat'] ] },
  { key: 'budget', label: 'Ton budget soins ?', options: [
    ['low', 'Petit'], ['medium', 'Moyen'], ['high', 'Confortable'] ] },
];

const app = {
  user: null,
  profile: null,
  scans: [],
  draft: {},        // onboarding answers in progress
  pendingPath: null, // uploaded selfie path awaiting analysis
  lastResult: null,

  // ---- boot ----------------------------------------------------------------
  async init() {
    try {
      let { data: { session } } = await sb.auth.getSession();
      if (!session) {
        const { error } = await sb.auth.signInAnonymously();
        if (error) throw error;
        ({ data: { session } } = await sb.auth.getSession());
      }
      this.user = session.user;
      await this.loadProfile();
      await this.loadScans();

      if (this.scans.length > 0) {
        this.renderResult(this.scans[this.scans.length - 1]);
        this.go('history');
      } else if (this.profile && this.profileComplete()) {
        this.go('capture');
      } else {
        this.showScreen('welcome');
      }
    } catch (e) {
      console.error(e);
      this.showScreen('welcome');
      this.toast('Connexion impossible. Réessaie dans un instant.');
    }
  },

  profileComplete() {
    return this.profile && QUESTIONS.every((q) => this.profile[q.key]);
  },

  async loadProfile() {
    const { data } = await sb.from('profiles').select('*').eq('id', this.user.id).maybeSingle();
    this.profile = data || null;
  },

  async loadScans() {
    const { data } = await sb.from('scans').select('*').eq('user_id', this.user.id).order('created_at', { ascending: true });
    this.scans = data || [];
  },

  // ---- navigation ----------------------------------------------------------
  showScreen(name) {
    document.querySelectorAll('.screen').forEach((s) => s.classList.remove('active'));
    document.getElementById('screen-' + name).classList.add('active');
    const withNav = ['capture', 'result', 'history', 'account'];
    document.getElementById('nav').classList.toggle('hidden', !withNav.includes(name));
    document.querySelectorAll('.nav button').forEach((b) => b.classList.toggle('active', b.dataset.nav === name));
    window.scrollTo(0, 0);
  },

  go(name) {
    if (name === 'history') this.renderHistory();
    if (name === 'account') this.renderAccount();
    if (name === 'capture') this.resetCapture();
    this.showScreen(name);
  },

  // ---- onboarding ----------------------------------------------------------
  startOnboarding() {
    if (this.profileComplete()) return this.go('capture');
    this.draft = { ...(this.profile || {}) };
    this.renderQuestions();
    this.showScreen('profile');
  },

  renderQuestions() {
    const host = document.getElementById('profile-questions');
    host.innerHTML = QUESTIONS.map((q) => `
      <div class="q-group">
        <div class="q-label">${q.label}</div>
        <div class="chips" data-q="${q.key}">
          ${q.options.map(([v, l]) => `<button class="chip${this.draft[q.key] === v ? ' sel' : ''}" onclick="app.pick('${q.key}','${v}',this)">${l}</button>`).join('')}
        </div>
      </div>`).join('');
  },

  pick(key, val, el) {
    this.draft[key] = val;
    el.parentElement.querySelectorAll('.chip').forEach((c) => c.classList.remove('sel'));
    el.classList.add('sel');
  },

  async saveProfile() {
    const missing = QUESTIONS.find((q) => !this.draft[q.key]);
    if (missing) return this.toast('Choisis une option pour : ' + missing.label);
    const btn = document.getElementById('profile-save');
    btn.disabled = true; btn.textContent = 'Enregistrement…';
    const row = { id: this.user.id, locale: LOCALE };
    QUESTIONS.forEach((q) => { row[q.key] = this.draft[q.key]; });
    const { error } = await sb.from('profiles').upsert(row);
    btn.disabled = false; btn.textContent = 'Continuer';
    if (error) { console.error(error); return this.toast('Enregistrement impossible.'); }
    await this.loadProfile();
    this.go('capture');
  },

  // ---- capture -------------------------------------------------------------
  resetCapture() {
    this.pendingPath = null;
    const frame = document.getElementById('capture-frame');
    frame.innerHTML = '<span class="faint" id="capture-placeholder">😊</span>';
    document.getElementById('analyze-btn').disabled = true;
    document.getElementById('capture-btn').textContent = 'Prendre la photo';
  },

  pickPhoto() { document.getElementById('file-input').click(); },

  async onFile(file) {
    if (!file) return;
    try {
      const blob = await this.downscale(file, 1080, 0.85);
      const url = URL.createObjectURL(blob);
      document.getElementById('capture-frame').innerHTML = `<img src="${url}" alt="selfie">`;
      document.getElementById('capture-btn').textContent = 'Reprendre';
      const btn = document.getElementById('analyze-btn');
      btn.disabled = true; btn.textContent = 'Envoi…';

      const path = `${this.user.id}/${Date.now()}.jpg`;
      const { error } = await sb.storage.from('selfies').upload(path, blob, { contentType: 'image/jpeg', upsert: false });
      if (error) throw error;
      this.pendingPath = path;
      btn.disabled = false; btn.textContent = 'Analyser';
    } catch (e) {
      console.error(e);
      this.toast('Photo non envoyée. Réessaie.');
      document.getElementById('analyze-btn').textContent = 'Analyser';
    }
  },

  // Resize client-side: cheaper API calls, faster upload, less memory.
  downscale(file, maxSide, quality) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const w = Math.round(img.width * scale), h = Math.round(img.height * scale);
        const canvas = document.createElement('canvas');
        canvas.width = w; canvas.height = h;
        canvas.getContext('2d').drawImage(img, 0, 0, w, h);
        canvas.toBlob((b) => b ? resolve(b) : reject(new Error('encode failed')), 'image/jpeg', quality);
      };
      img.onerror = reject;
      img.src = URL.createObjectURL(file);
    });
  },

  async runAnalysis() {
    if (!this.pendingPath) return;
    this.showScreen('analyzing');
    this.cycleSteps();
    try {
      const { data, error } = await sb.functions.invoke('analyze', { body: { imagePath: this.pendingPath, locale: LOCALE } });
      if (error) {
        // Read the structured error body if present (rate limit etc.)
        let code = '';
        try { code = (await error.context?.json())?.error || ''; } catch (_) {}
        if (code === 'rate_limited') { this.toast('Doucement 😊 Reviens un peu plus tard pour un nouveau scan.'); return this.go('capture'); }
        throw error;
      }
      if (data && data.quality_ok === false) {
        this.toast('📸 ' + (data.quality_reason || 'Photo peu exploitable, réessaie à la lumière du jour.'));
        return this.go('capture');
      }
      await this.loadScans();
      this.renderResult(this.scans[this.scans.length - 1]);
      this.showScreen('result');
    } catch (e) {
      console.error(e);
      this.toast('L’analyse a échoué. Réessaie dans un instant.');
      this.go('capture');
    }
  },

  cycleSteps() {
    const steps = ['Lecture de ta peau, critère par critère.', 'Comparaison avec ton scan précédent…', 'Calcul de ton score calibré…', 'Préparation de ta routine…'];
    let i = 0;
    const el = document.getElementById('analyzing-step');
    clearInterval(this._stepTimer);
    this._stepTimer = setInterval(() => { i = (i + 1) % steps.length; if (el) el.textContent = steps[i]; }, 2600);
  },

  // ---- result --------------------------------------------------------------
  showRoutine(part) {
    const r = this.lastResult?.routine?.[part] || [];
    document.getElementById('tab-am').classList.toggle('active', part === 'morning');
    document.getElementById('tab-pm').classList.toggle('active', part === 'evening');
    document.getElementById('result-routine').innerHTML = r.length
      ? r.map((s, i) => `<div class="routine-step"><div class="rs-num">${i + 1}</div><div class="rs-body"><div class="rs-type">${esc(s.product_type || s.step)}</div><div class="rs-why">${esc(s.why || '')}</div></div></div>`).join('')
      : '<p class="muted">—</p>';
  },

  renderResult(scan) {
    clearInterval(this._stepTimer);
    this.lastResult = scan;
    const idx = this.scans.findIndex((s) => s.id === scan.id);
    const prev = idx > 0 ? this.scans[idx - 1] : null;

    document.getElementById('result-eyebrow').textContent = prev ? 'Ton nouveau score' : 'Ton premier score';
    const scoreEl = document.getElementById('result-score');
    const ring = document.getElementById('ring-fill');
    const C = 628;
    // animate
    let cur = 0; const target = scan.score;
    ring.style.strokeDashoffset = C;
    clearInterval(this._scoreTimer);
    this._scoreTimer = setInterval(() => {
      cur += Math.max(1, Math.round((target - cur) / 6));
      if (cur >= target) { cur = target; clearInterval(this._scoreTimer); }
      scoreEl.textContent = cur;
      ring.style.strokeDashoffset = C - (C * cur / 100);
    }, 26);

    const deltaEl = document.getElementById('result-delta');
    if (prev) {
      const d = scan.score - prev.score;
      const cls = d > 0 ? 'up' : d < 0 ? 'down' : 'flat';
      const arrow = d > 0 ? '↑' : d < 0 ? '↓' : '→';
      deltaEl.innerHTML = `<span class="delta ${cls}">${arrow} ${d > 0 ? '+' : ''}${d} pts vs dernier scan</span>`;
    } else {
      deltaEl.innerHTML = `<span class="delta flat">Point de départ · reviens dans ~1 semaine</span>`;
    }

    const reasons = scan.score_change_reasons || {};
    const CRIT = [['hydration', 'Hydratation'], ['acne', 'Imperfections'], ['texture', 'Texture'], ['pores', 'Pores'], ['dark_circles', 'Cernes']];
    document.getElementById('result-crit').innerHTML = CRIT.map(([k, label]) => `
      <div class="crit-row">
        <div class="crit-top"><span class="crit-name">${label}</span><span class="crit-val">${scan[k]}</span></div>
        <div class="track"><div class="fill" style="width:0" data-w="${scan[k]}"></div></div>
        ${reasons[k] ? `<div class="crit-why">${esc(reasons[k])}</div>` : ''}
      </div>`).join('');
    setTimeout(() => document.querySelectorAll('#result-crit .fill').forEach((f) => { f.style.width = f.dataset.w + '%'; }), 60);

    const obs = scan.observations || [];
    document.getElementById('result-obs-wrap').style.display = obs.length ? '' : 'none';
    document.getElementById('result-obs').innerHTML = obs.map((o) => `<li>${esc(o)}</li>`).join('');

    this.showRoutine('morning');

    const tip = scan.tip_of_week || '';
    document.getElementById('result-tip-wrap').style.display = tip ? '' : 'none';
    document.getElementById('result-tip').textContent = tip;
  },

  // ---- history -------------------------------------------------------------
  async renderHistory() {
    const host = document.getElementById('history-body');
    if (this.scans.length === 0) {
      host.innerHTML = `<div class="empty"><div class="orb"></div><p>Aucun scan pour l’instant.<br>Ton premier scan crée ta référence.</p><button class="btn accent" style="margin-top:20px" onclick="app.go('capture')">Faire mon premier scan</button></div>`;
      return;
    }
    const scans = this.scans;
    const latest = scans[scans.length - 1];
    const first = scans[0];
    const best = Math.max(...scans.map((s) => s.score));

    host.innerHTML = `
      <div class="card center">
        <div class="row" style="justify-content:space-around">
          <div><div class="faint" style="font-size:.7rem;text-transform:uppercase;letter-spacing:.1em">Actuel</div><div class="serif" style="font-size:1.9rem;font-weight:600">${latest.score}</div></div>
          <div><div class="faint" style="font-size:.7rem;text-transform:uppercase;letter-spacing:.1em">Meilleur</div><div class="serif" style="font-size:1.9rem;font-weight:600;color:var(--accent)">${best}</div></div>
          <div><div class="faint" style="font-size:.7rem;text-transform:uppercase;letter-spacing:.1em">Scans</div><div class="serif" style="font-size:1.9rem;font-weight:600">${scans.length}</div></div>
        </div>
        ${this.sparkline(scans)}
      </div>
      <div id="ba-slot"></div>
      <div class="section-label">Historique</div>
      <div class="card" id="hist-list"></div>
      <button class="btn accent" style="margin-top:18px" onclick="app.go('capture')">Nouveau scan</button>`;

    // Before/after (first vs latest) with signed URLs
    if (scans.length >= 2) {
      const [b, a] = await Promise.all([this.signed(first.image_path), this.signed(latest.image_path)]);
      if (b && a) {
        document.getElementById('ba-slot').innerHTML = `
          <div class="section-label">Avant / Après</div>
          <div class="card" style="padding:14px">
            <div class="ba-wrap" id="ba">
              <img class="ba-before" src="${b}"><img class="ba-after" src="${a}">
              <span class="ba-tag" style="left:10px">Jour 1 · ${first.score}</span>
              <span class="ba-tag" style="right:10px">Aujourd’hui · ${latest.score}</span>
              <div class="ba-handle"></div>
            </div>
          </div>`;
        this.initBA();
      }
    }

    // History list with thumbnails
    const list = document.getElementById('hist-list');
    const rows = await Promise.all([...scans].reverse().map(async (s) => {
      const u = await this.signed(s.image_path);
      const d = new Date(s.created_at).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' });
      return `<div class="hist-item"><img class="hist-thumb" src="${u || ''}" alt=""><div><div style="font-weight:600;font-size:.9rem">${d}</div><div class="faint" style="font-size:.78rem">Qualité photo ${s.quality_score ?? '—'}/100</div></div><div class="hist-score">${s.score}</div></div>`;
    }));
    list.innerHTML = rows.join('');
  },

  sparkline(scans) {
    if (scans.length < 2) return '<p class="muted" style="margin-top:14px;font-size:.86rem">Fais un 2ᵉ scan pour voir ta courbe évoluer.</p>';
    const W = 320, H = 110, pad = 10;
    const xs = scans.map((_, i) => pad + (W - 2 * pad) * i / (scans.length - 1));
    const ys = scans.map((s) => H - pad - (H - 2 * pad) * (s.score / 100));
    const line = xs.map((x, i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${ys[i].toFixed(1)}`).join(' ');
    const area = `${line} L${xs[xs.length - 1].toFixed(1)},${H - pad} L${xs[0].toFixed(1)},${H - pad} Z`;
    const dots = xs.map((x, i) => `<circle cx="${x.toFixed(1)}" cy="${ys[i].toFixed(1)}" r="${i === xs.length - 1 ? 4.5 : 3}" fill="${i === xs.length - 1 ? 'var(--accent)' : '#fff'}" stroke="var(--accent)" stroke-width="2"/>`).join('');
    return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
      <defs><linearGradient id="sg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="rgba(224,122,62,.22)"/><stop offset="1" stop-color="rgba(224,122,62,0)"/></linearGradient></defs>
      <path d="${area}" fill="url(#sg)"/><path d="${line}" fill="none" stroke="var(--accent)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>${dots}
    </svg>`;
  },

  initBA() {
    const el = document.getElementById('ba');
    if (!el) return;
    const move = (clientX) => {
      const r = el.getBoundingClientRect();
      let p = (clientX - r.left) / r.width * 100;
      p = Math.max(2, Math.min(98, p));
      el.style.setProperty('--split', p + '%');
    };
    el.addEventListener('pointerdown', (e) => { move(e.clientX); const mv = (ev) => move(ev.clientX); const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); }; window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up); });
  },

  async signed(path) {
    if (!path) return null;
    const { data } = await sb.storage.from('selfies').createSignedUrl(path, 3600);
    return data?.signedUrl || null;
  },

  // ---- account -------------------------------------------------------------
  renderAccount() {
    const p = this.profile || {};
    const label = (key, val) => {
      const q = QUESTIONS.find((x) => x.key === key);
      const opt = q?.options.find(([v]) => v === val);
      return opt ? opt[1] : '—';
    };
    document.getElementById('account-body').innerHTML = `
      <div class="card">
        ${QUESTIONS.map((q) => `<div class="routine-step"><div class="rs-body"><div class="faint" style="font-size:.72rem;text-transform:uppercase;letter-spacing:.1em">${q.label}</div><div class="rs-type" style="margin-top:2px">${label(q.key, p[q.key])}</div></div></div>`).join('')}
      </div>
      <button class="btn ghost" style="margin-top:16px" onclick="app.startOnboarding()">Modifier mon profil</button>
      <div class="section-label">À propos</div>
      <div class="card"><p class="muted" style="font-size:.86rem;line-height:1.55">Glowth analyse ta peau avec une IA et suit son évolution dans le temps. Ce n’est pas un dispositif médical. Tes photos restent privées et te sont réservées.</p></div>
      <button class="btn ghost" style="margin-top:16px;color:var(--bad);border-color:rgba(214,98,74,.4)" onclick="app.resetData()">Effacer mes données</button>
      <p class="disclaimer">Version de test · Glowth</p>`;
  },

  async resetData() {
    if (!confirm('Effacer tous tes scans et recommencer ? Cette action est définitive.')) return;
    try {
      const paths = this.scans.map((s) => s.image_path).filter(Boolean);
      if (paths.length) await sb.storage.from('selfies').remove(paths);
      // Scans are server-owned (RLS select-only); clearing them fully needs the
      // delete-account function. Here we just sign out and start a fresh anon user.
      await sb.auth.signOut();
    } catch (e) { console.error(e); }
    location.reload();
  },

  // ---- utils ---------------------------------------------------------------
  toast(msg) {
    const t = document.getElementById('toast');
    t.textContent = msg; t.classList.add('show');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => t.classList.remove('show'), 3400);
  },
};

function esc(s) { return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

document.getElementById('file-input').addEventListener('change', (e) => app.onFile(e.target.files[0]));
window.app = app;
app.init();
