/* ============================================================
   AgriDash - โมดูลสวนและแปลง (orchards.js)
   ผู้ใช้สร้างสวน ตั้งชื่อสวน และแปลงย่อยเองได้ไม่จำกัด
   ============================================================ */
const AGRI_ORCHARDS = (() => {
  const COMMON_LABEL = 'กองกลาง / ใช้ร่วมกัน';
  let orchards = [];
  let plots = [];
  let offline = false;
  const listeners = [];

  const esc = (s) => String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const byCreated = (a, b) => String(a.createdAt || a.id).localeCompare(String(b.createdAt || b.id));

  function newId(prefix) {
    return prefix + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  function onChange(fn) { listeners.push(fn); }
  function notify() { listeners.forEach((fn) => { try { fn(); } catch (e) { console.error(e); } }); }

  function syncFromState() {
    if (typeof AGRI_DATA !== 'undefined' && AGRI_DATA.state) {
      orchards = [...(AGRI_DATA.state.orchards || [])].sort(byCreated);
      plots = [...(AGRI_DATA.state.plots || [])].sort(byCreated);
      notify();
    }
  }

  async function load() {
    const [o, p] = await Promise.all([AGRI_DATA.list('orchards'), AGRI_DATA.list('plots')]);
    orchards = [...o.data].sort(byCreated);
    plots = [...p.data].sort(byCreated);
    offline = Boolean(o.offline || p.offline);
    notify();
    return { offline };
  }

  const getOrchard = (id) => orchards.find((o) => o.id === id) || null;
  const getPlot = (id) => plots.find((p) => p.id === id) || null;
  const allOrchards = () => orchards;
  const allPlots = (activeOnly = false) => activeOnly ? plots.filter((p) => p.active !== false) : plots;
  const activeOrchards = () => orchards.filter((o) => o.active !== false);
  const plotsOf = (orchardId, activeOnly = false) =>
    plots.filter((p) => p.orchardId === orchardId && (!activeOnly || p.active !== false));
  const hasOrchards = () => orchards.length > 0;
  const isOffline = () => offline;

  function plotLabel(plot) {
    const orchard = plot && getOrchard(plot.orchardId);
    return orchard ? `${orchard.name} › ${plot.name}` : (plot ? plot.name : '');
  }
  const orchardLabel = (orchard) => `${orchard.name} (ทั้งสวน)`;

  /** ค่าที่เลือกจาก <select> → { kind, orchardId, plotId, label } */
  function resolve(value) {
    const v = String(value || '');
    if (v === 'all') return { kind: 'all', orchardId: '', plotId: '', label: '' };
    if (v === '' || v === 'common') return { kind: 'empty', orchardId: '', plotId: '', label: '' };
    if (v.startsWith('p:')) {
      const plot = getPlot(v.slice(2));
      if (plot) return { kind: 'plot', orchardId: plot.orchardId, plotId: plot.id, label: plotLabel(plot) };
    }
    if (v.startsWith('o:')) {
      const orchard = getOrchard(v.slice(2));
      if (orchard) return { kind: 'orchard', orchardId: orchard.id, plotId: '', label: orchardLabel(orchard) };
    }
    const legacy = v.startsWith('legacy:') ? v.slice(7) : v;
    return { kind: 'legacy', orchardId: '', plotId: '', label: legacy };
  }

  /** ป้ายชื่อแปลงของรายการ — ใช้ชื่อปัจจุบัน หากแปลงถูกลบจะใช้ชื่อที่บันทึกไว้ตอนทำรายการ */
  function entryLabel(entry) {
    if (!entry) return '';
    if (entry.plotId) {
      const plot = getPlot(entry.plotId);
      if (plot) return plotLabel(plot);
    } else if (entry.orchardId) {
      const orchard = getOrchard(entry.orchardId);
      if (orchard) return orchardLabel(orchard);
    }
    return entry.plot || '';
  }

  /** รายการนี้ตรงกับตัวกรองหรือไม่ (all | common | o:<id> | p:<id> | legacy:<ป้ายชื่อ>) */
  function matchesFilter(entry, filterValue, fallbackLabel) {
    const f = String(filterValue || 'all');
    if (f === 'all') return true;
    if (f.startsWith('p:')) return entry.plotId === f.slice(2);
    if (f.startsWith('o:')) return entry.orchardId === f.slice(2);
    const label = entry.plot || fallbackLabel || '';
    if (f === 'common') return !entry.orchardId && !entry.plotId && label === COMMON_LABEL;
    if (f.startsWith('legacy:')) return !entry.orchardId && !entry.plotId && label === f.slice(7);
    return true;
  }

  /** ค่าเริ่มต้นของ Dropdown สวน/แปลง — เลือกแปลงแรกที่มีในระบบก่อน แล้วค่อย fallback เป็นทั้งสวน */
  function firstTargetValue(allowOrchardLevel = true) {
    const orcs = activeOrchards();
    for (const o of orcs) {
      const firstPlot = plotsOf(o.id, true)[0];
      if (firstPlot) return 'p:' + firstPlot.id;
    }
    if (allowOrchardLevel && orcs[0]) return 'o:' + orcs[0].id;
    return '';
  }

  /** เติมตัวเลือกสวน/แปลงลง <select> และเลือกค่าเดิมหรือแปลงแรกโดยอัตโนมัติ */
  function populateTargetSelect(sel, opts = {}, prevOverride) {
    if (!sel) return;
    if (!sel.dataset.plotPickListener) {
      sel.addEventListener('change', () => { sel.dataset.userPicked = '1'; });
      sel.dataset.plotPickListener = '1';
    }
    const prev = prevOverride !== undefined ? prevOverride : sel.value;
    sel.innerHTML = optionsHTML(opts);
    const optionValues = new Set(
      Array.from(sel.options).filter((op) => !op.disabled && op.value).map((op) => op.value)
    );
    const def = (!opts.includeAll && !opts.includeSkip)
      ? firstTargetValue(opts.allowOrchardLevel !== false)
      : '';
    const shouldUpgradeAutoOrchard =
      sel.dataset.userPicked !== '1' && prev && prev.startsWith('o:') && def.startsWith('p:');
    if (prev && optionValues.has(prev) && !shouldUpgradeAutoOrchard) {
      sel.value = prev;
      return;
    }
    if (def && optionValues.has(def)) sel.value = def;
  }

  /** สร้าง <option> จัดกลุ่มตามสวน — ไม่มีชื่อสวน/แปลงตายตัว ดึงจากฐานข้อมูลของผู้ใช้ทั้งหมด */
  function optionsHTML(opts = {}) {
    const { includeAll = false, allLabel = 'ทุกสวนและทุกแปลง',
      allowOrchardLevel = true, legacyLabels = [], includeSkip = false, skipLabel = '— ยังไม่จับคู่ —' } = opts;
    const out = [];
    if (includeSkip) out.push(`<option value="skip">${esc(skipLabel)}</option>`);
    if (includeAll) out.push(`<option value="all">${esc(allLabel)}</option>`);
    activeOrchards().forEach((o) => {
      let inner = '';
      plotsOf(o.id, true).forEach((p) => { inner += `<option value="p:${esc(p.id)}">${esc(p.name)}</option>`; });
      if (allowOrchardLevel) inner += `<option value="o:${esc(o.id)}">ทั้งสวน ${esc(o.name)}</option>`;
      if (inner) out.push(`<optgroup label="${esc(o.name)}">${inner}</optgroup>`);
    });
    if (legacyLabels.length) {
      out.push(`<optgroup label="รายการเดิม (ยังไม่จับคู่กับแปลง)">${
        legacyLabels.map((l) => `<option value="legacy:${esc(l)}">${esc(l)}</option>`).join('')}</optgroup>`);
    }
    if (!activeOrchards().length && !includeAll && !includeSkip) {
      out.push('<option value="" disabled>— ยังไม่ได้สร้างสวน: ไปที่เมนู "สวนและแปลง" —</option>');
    }
    return out.join('');
  }

  // ----- บันทึกข้อมูล -----
  async function saveOrchard(doc) {
    const res = await AGRI_DATA.save('orchards', doc);
    const i = orchards.findIndex((o) => o.id === doc.id);
    const merged = { ...(i >= 0 ? orchards[i] : {}), ...res.data };
    if (i >= 0) orchards[i] = merged; else orchards.push(merged);
    notify();
    return res;
  }
  async function savePlot(doc) {
    const res = await AGRI_DATA.save('plots', doc);
    const i = plots.findIndex((p) => p.id === doc.id);
    const merged = { ...(i >= 0 ? plots[i] : {}), ...res.data };
    if (i >= 0) plots[i] = merged; else plots.push(merged);
    notify();
    return res;
  }
  async function removeOrchard(id) {
    const res = await AGRI_DATA.remove('orchards', id);
    orchards = orchards.filter((o) => o.id !== id);
    plots = plots.filter((p) => p.orchardId !== id);
    notify();
    return res;
  }
  async function removePlot(id) {
    const res = await AGRI_DATA.remove('plots', id);
    plots = plots.filter((p) => p.id !== id);
    notify();
    return res;
  }

  function reset() { orchards = []; plots = []; notify(); }

  if (typeof AGRI_DATA !== 'undefined') {
    AGRI_DATA.onChange((_, reason) => {
      if (reason === 'workspace' || reason === 'workspace-offline') syncFromState();
    });
  }

  return {
    COMMON_LABEL, esc, newId, onChange, load, syncFromState, reset,
    getOrchard, getPlot, allOrchards, allPlots, activeOrchards, plotsOf, hasOrchards, isOffline,
    plotLabel, orchardLabel, resolve, entryLabel, matchesFilter, optionsHTML, firstTargetValue, populateTargetSelect,
    saveOrchard, savePlot, removeOrchard, removePlot
  };
})();

/* ============================================================
   ส่วนหน้าจอ: จัดการสวนและแปลง
   ============================================================ */
(function () {
  const O = AGRI_ORCHARDS;
  const $ = (id) => document.getElementById(id);
  const val = (id) => ($(id) ? $(id).value : '');
  const numOr = (v, d) => { const n = parseFloat(v); return Number.isFinite(n) ? n : d; };
  const toast = (msg, type) => (typeof showToast === 'function' ? showToast(msg, type || 'success') : alert(msg));

  const VARIETIES = ['หมอนทอง', 'กระดุม', 'พวงมณี', 'ชะนี', 'ก้านยาว', 'มังคุด'];
  const IRRIGATIONS = ['สปริงเกอร์', 'มินิสปริงเกอร์', 'น้ำหยด', 'ไม่มีระบบน้ำ'];

  let map = null, marker = null, mapReady = false;
  let legacyRows = [];
  let searchQuery = '';
  let statusFilter = 'all';
  let orchardFilter = 'all';
  let varietyFilter = 'all';

  function localTodayISO() {
    if (typeof getTodayISO === 'function') return getTodayISO();
    const n = new Date();
    return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
  }

  function daysBetweenISO(a, b) {
    if (!a || !b) return 0;
    const da = new Date(String(a).slice(0, 10) + 'T00:00:00');
    const db = new Date(String(b).slice(0, 10) + 'T00:00:00');
    return Math.round((db - da) / 86400000);
  }

  /** ประเมินสถานะการดูแลแปลง (อัตโนมัติจากข้อมูลจริง หรือตามที่ผู้ใช้ระบุเอง) */
  function computePlotStatus(plot, orchard) {
    if (!plot || plot.active === false || (orchard && orchard.active === false)) {
      return { key: 'inactive', label: 'ปิดใช้งาน', reason: 'ปิดใช้งานชั่วคราว' };
    }

    const manual = plot.healthStatus;
    if (manual === 'critical') return { key: 'critical', label: 'เฝ้าระวังด่วน', reason: 'ปักธงดูแลเร่งด่วน' };
    if (manual === 'attention') return { key: 'attention', label: 'ต้องดูแลพิเศษ', reason: 'ปักธงดูแลพิเศษ' };
    if (manual === 'normal') return { key: 'normal', label: 'ปกติ', reason: 'กำหนดสถานะปกติ' };

    const st = (typeof AGRI_DATA !== 'undefined' && AGRI_DATA.state) ? AGRI_DATA.state : {};
    const today = localTodayISO();
    const fullName = O.plotLabel(plot);

    // 1. ตรวจสอบระยะปลอดภัยก่อนเก็บเกี่ยว (PHI) ที่ยังไม่พ้นกำหนด
    const sprays = (st.sprays || []).filter((s) => {
      if (!s || !s.phiUntil || s.phiUntil < today) return false;
      if (Array.isArray(s.plotIds) && s.plotIds.length) return s.plotIds.includes(plot.id);
      return String(s.plotNames || '').includes(plot.name);
    });
    if (sprays.length) {
      const latestPhi = [...sprays].sort((a, b) => String(b.phiUntil).localeCompare(String(a.phiUntil)))[0];
      const left = Math.max(0, daysBetweenISO(today, latestPhi.phiUntil));
      return { key: 'critical', label: 'เฝ้าระวังด่วน', reason: `ติดระยะหยุดพ่นอีก ${left} วัน` };
    }

    // 2. ตรวจสอบสุขภาพต้นในทะเบียนรายต้น (GIS)
    const problemTrees = (st.trees || []).filter((t) => t && !t.deletedAt && t.plotId === plot.id && t.health && t.health !== 'ปกติ');
    if (problemTrees.length) {
      const severe = problemTrees.some((t) => /เร่งด่วน|รุนแรง|ตาย|โรค/.test(String(t.health)));
      if (severe) {
        return { key: 'critical', label: 'เฝ้าระวังด่วน', reason: `พบต้นโทรม/โรค ${problemTrees.length} ต้น` };
      }
      return { key: 'attention', label: 'ต้องดูแลพิเศษ', reason: `เฝ้าระวังสุขภาพ ${problemTrees.length} ต้น` };
    }

    // 3. ตรวจสอบผลสำรวจอาการต้นล่าสุด
    const surveys = (typeof plantSurveys !== 'undefined' ? plantSurveys : (st.plantSurveys || []))
      .filter((sv) => sv && (sv.plotId === plot.id || sv.plot === fullName))
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    if (surveys.length) {
      const v = Number(surveys[0].vigour || 0);
      if (v > 0 && v <= 2) return { key: 'critical', label: 'เฝ้าระวังด่วน', reason: `ผลสำรวจล่าสุดระดับ ${v}/5` };
      if (v === 3) return { key: 'attention', label: 'ต้องดูแลพิเศษ', reason: 'ผลสำรวจล่าสุดปานกลาง (3/5)' };
    }

    // 4. ตรวจสอบรอบให้น้ำล่าสุดของแปลงนี้
    const irrigations = (st.irrigations || [])
      .filter((ir) => ir && (ir.plotId === plot.id || ir.plotName === fullName))
      .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    if (irrigations.length) {
      const gap = daysBetweenISO(irrigations[0].date, today);
      if (gap >= 5) return { key: 'attention', label: 'ต้องดูแลพิเศษ', reason: `เว้นให้น้ำมาแล้ว ${gap} วัน` };
    }

    // 5. ตรวจสอบความครบถ้วนของข้อมูลแปลง
    if (!(+plot.areaRai > 0) || !plot.irrigationType || plot.irrigationType === 'ไม่มีระบบน้ำ') {
      return {
        key: 'attention',
        label: 'ต้องดูแลพิเศษ',
        reason: !(+plot.areaRai > 0) ? 'ยังไม่ได้ระบุพื้นที่ (ไร่)' : 'ยังไม่มีระบบน้ำในแปลง'
      };
    }

    return { key: 'normal', label: 'ปกติ', reason: 'พร้อมผลิต · ดูแลตามรอบ' };
  }

  function refreshToolbarControls(orchards) {
    const orcSel = $('orc-filter-orchard');
    if (orcSel) {
      const prev = orchardFilter || 'all';
      orcSel.innerHTML = [`<option value="all">ทุกสวนทั้งหมด (${orchards.length})</option>`]
        .concat(orchards.map((o) => `<option value="${O.esc(o.id)}">${O.esc(o.name)}</option>`)).join('');
      orcSel.value = Array.from(orcSel.options).some((op) => op.value === prev) ? prev : 'all';
      orchardFilter = orcSel.value;
    }

    const varSel = $('orc-filter-variety');
    if (varSel) {
      const prevV = varietyFilter || 'all';
      const setV = new Set();
      O.allPlots(false).forEach((p) => { if (p.mainVariety) setV.add(p.mainVariety); });
      varSel.innerHTML = [`<option value="all">ทุกสายพันธุ์</option>`]
        .concat([...setV].sort().map((v) => `<option value="${O.esc(v)}">${O.esc(v)}</option>`)).join('');
      varSel.value = Array.from(varSel.options).some((op) => op.value === prevV) ? prevV : 'all';
      varietyFilter = varSel.value;
    }

    // อัปเดตตัวเลขสรุปบนปุ่มกรองสถานะ
    const counts = { all: 0, normal: 0, attention: 0, critical: 0, inactive: 0 };
    orchards.forEach((o) => {
      O.plotsOf(o.id).forEach((p) => {
        if (orchardFilter !== 'all' && o.id !== orchardFilter) return;
        const st = computePlotStatus(p, o);
        counts.all++;
        if (counts[st.key] != null) counts[st.key]++;
      });
    });
    Object.keys(counts).forEach((k) => {
      const el = $('orc-cnt-' + k);
      if (el) el.innerText = counts[k].toLocaleString('th-TH');
    });

    document.querySelectorAll('#orc-status-chips .orc-filter-chip').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.status === statusFilter);
    });
  }

  function onOrchardFilterChange() {
    searchQuery = ($('orc-search-input')?.value || '').trim().toLowerCase();
    orchardFilter = $('orc-filter-orchard')?.value || 'all';
    varietyFilter = $('orc-filter-variety')?.value || 'all';
    render();
  }

  function setOrchardStatusFilter(next) {
    statusFilter = next || 'all';
    render();
  }

  function resetOrchardFilters() {
    searchQuery = '';
    statusFilter = 'all';
    orchardFilter = 'all';
    varietyFilter = 'all';
    if ($('orc-search-input')) $('orc-search-input').value = '';
    render();
  }

  // ====== หน้ารวมสวนและแปลง ======
  function render() {
    const host = $('orchards-list');
    if (!host) return;
    const orchards = O.allOrchards();

    const totalPlots = orchards.reduce((n, o) => n + O.plotsOf(o.id).length, 0);
    const totalRai = orchards.reduce((n, o) => n + O.plotsOf(o.id).reduce((s, p) => s + (+p.areaRai || 0), 0), 0);
    const totalTrees = orchards.reduce((n, o) => n + O.plotsOf(o.id).reduce((s, p) => s + AGRI_CALC.estimateTrees(p.areaRai, p.spacingX, p.spacingY), 0), 0);
    const setText = (id, v) => { if ($(id)) $(id).innerText = v; };
    setText('orc-sum-orchards', orchards.length.toLocaleString('th-TH'));
    setText('orc-sum-plots', totalPlots.toLocaleString('th-TH'));
    setText('orc-sum-rai', totalRai.toLocaleString('th-TH', { maximumFractionDigits: 2 }));
    setText('orc-sum-trees', totalTrees.toLocaleString('th-TH'));

    refreshToolbarControls(orchards);
    const toolbar = $('orc-filter-toolbar');
    if (toolbar) toolbar.classList.toggle('hidden', !orchards.length);

    if (!orchards.length) {
      host.innerHTML = `
        <div class="card orchard-empty">
          <div class="orchard-empty-icon"><i data-lucide="trees" style="width:44px;height:44px;color:var(--emerald-500);"></i></div>
          <h3>เริ่มต้นด้วยการสร้างสวนแรกของคุณ</h3>
          <p>ตั้งชื่อสวนเองได้อิสระ แล้วเพิ่มแปลงย่อยกี่แปลงก็ได้ ระบบจะนำรายชื่อไปใช้ในบัญชี คลังปุ๋ย แรงงาน และแผนที่ให้อัตโนมัติ</p>
          <button type="button" class="btn btn-primary" onclick="openOrchardModal()"><i data-lucide="plus"></i> เพิ่มสวนใหม่</button>
        </div>`;
      renderLegacyMapping();
      if (typeof renderLucideIcons === 'function') renderLucideIcons();
      return;
    }

    const q = searchQuery;
    const cardsHtml = orchards.map((o) => {
      if (orchardFilter !== 'all' && o.id !== orchardFilter) return '';
      const allPlotList = O.plotsOf(o.id);
      const orchardText = `${o.name} ${o.address || ''} ${o.note || ''}`.toLowerCase();
      const orchardMatchedQuery = !q || orchardText.includes(q);

      const evaluated = allPlotList.map((p) => ({ plot: p, status: computePlotStatus(p, o) }));
      const critCount = evaluated.filter((x) => x.status.key === 'critical').length;
      const attCount = evaluated.filter((x) => x.status.key === 'attention').length;
      const normCount = evaluated.filter((x) => x.status.key === 'normal').length;

      const visiblePlots = evaluated.filter(({ plot: p, status: st }) => {
        if (statusFilter !== 'all' && st.key !== statusFilter) return false;
        if (varietyFilter !== 'all' && (p.mainVariety || '') !== varietyFilter) return false;
        if (q) {
          const pText = `${p.name} ${p.mainVariety || ''} ${p.irrigationType || ''} ${st.reason} ${o.name}`.toLowerCase();
          if (!pText.includes(q) && !orchardMatchedQuery) return false;
        }
        return true;
      });

      const hasActiveFilter = Boolean(q || statusFilter !== 'all' || varietyFilter !== 'all');
      if (hasActiveFilter && !visiblePlots.length) {
        if (!allPlotList.length && statusFilter === 'all' && varietyFilter === 'all' && orchardMatchedQuery) {
          // สวนเปล่าที่ตรงคำค้นให้ยังแสดงได้
        } else {
          return '';
        }
      }

      const area = AGRI_CALC.formatArea({ rai: o.areaRai, ngan: o.areaNgan, wah: o.areaWah });
      const gps = (o.lat != null && o.lng != null) ? `${(+o.lat).toFixed(5)}, ${(+o.lng).toFixed(5)}` : 'ยังไม่ปักหมุด';
      const inactive = o.active === false;
      const cardToneCls = inactive ? 'is-inactive' : (critCount > 0 ? 'has-critical' : (attCount > 0 ? 'has-attention' : ''));

      const rows = visiblePlots.length ? visiblePlots.map(({ plot: p, status: st }) => {
        const trees = AGRI_CALC.estimateTrees(p.areaRai, p.spacingX, p.spacingY);
        const off = p.active === false;
        return `<tr class="${off ? 'row-inactive' : ''}">
          <td data-label="แปลง"><strong>${O.esc(p.name)}</strong></td>
          <td data-label="สถานะ">
            <span class="orc-status-pill status-${st.key}"><i class="status-pill-dot dot-${st.key}"></i> ${O.esc(st.label)}</span>
            <div class="orc-status-reason">${O.esc(st.reason)}</div>
          </td>
          <td data-label="พื้นที่">${(+p.areaRai || 0).toLocaleString('th-TH', { maximumFractionDigits: 2 })} ไร่</td>
          <td data-label="ระยะปลูก">${O.esc(p.spacingX)}×${O.esc(p.spacingY)} ม.</td>
          <td data-label="สายพันธุ์">${O.esc(p.mainVariety || '-')}</td>
          <td data-label="อายุต้น">${+p.treeAge ? O.esc(p.treeAge) + ' ปี' : '-'}</td>
          <td data-label="ระบบน้ำ">${O.esc(p.irrigationType || '-')}${+p.valveCount ? ' · ' + O.esc(p.valveCount) + ' วาล์ว' : ''}</td>
          <td data-label="ประมาณต้น">${trees ? '≈ ' + trees.toLocaleString('th-TH') + ' ต้น' : '-'}</td>
          <td data-label="จัดการ" class="orc-actions">
            <button type="button" class="btn-icon" title="แก้ไข" onclick="openPlotModal('${O.esc(o.id)}','${O.esc(p.id)}')"><i data-lucide="pencil"></i></button>
            <button type="button" class="btn-icon" title="${off ? 'เปิดใช้งาน' : 'ปิดใช้งาน'}" onclick="togglePlotActive('${O.esc(p.id)}')"><i data-lucide="${off ? 'play' : 'pause'}"></i></button>
            <button type="button" class="btn-icon danger" title="ลบแปลง" onclick="deletePlot('${O.esc(p.id)}')"><i data-lucide="trash-2"></i></button>
          </td></tr>`;
      }).join('') : `<tr><td colspan="9" class="orc-no-plot">ยังไม่มีแปลงในสวนนี้ — กด "เพิ่มแปลง" เพื่อเริ่มต้น</td></tr>`;

      const summaryChips = allPlotList.length ? `
        ${normCount ? `<span class="orc-status-pill status-normal"><i class="status-pill-dot dot-normal"></i> ปกติ ${normCount}</span>` : ''}
        ${attCount ? `<span class="orc-status-pill status-attention"><i class="status-pill-dot dot-attention"></i> ดูแลพิเศษ ${attCount}</span>` : ''}
        ${critCount ? `<span class="orc-status-pill status-critical"><i class="status-pill-dot dot-critical"></i> ด่วน ${critCount}</span>` : ''}
      ` : '';

      return `
      <div class="card orchard-card ${cardToneCls}">
        <div class="orchard-head">
          <div>
            <h3><i data-lucide="trees" style="color:var(--emerald-500);"></i> ${O.esc(o.name)} ${inactive ? '<span class="badge-muted">ปิดใช้งาน</span>' : ''} ${summaryChips}</h3>
            <div class="orchard-meta">
              <span style="display:inline-flex;align-items:center;gap:4px;"><i data-lucide="map-pin"></i> ${O.esc(gps)}</span>
              <span style="display:inline-flex;align-items:center;gap:4px;"><i data-lucide="scan"></i> ${O.esc(area)}</span>
              ${o.address ? `<span style="display:inline-flex;align-items:center;gap:4px;"><i data-lucide="home"></i> ${O.esc(o.address)}</span>` : ''}
              <span style="display:inline-flex;align-items:center;gap:4px;"><i data-lucide="layout-grid"></i> ${allPlotList.length} แปลง</span>
            </div>
          </div>
          <div class="orchard-actions">
            <button type="button" class="btn btn-primary" onclick="openPlotModal('${O.esc(o.id)}')"><i data-lucide="plus"></i> เพิ่มแปลง</button>
            <button type="button" class="btn btn-outline" onclick="openOrchardModal('${O.esc(o.id)}')"><i data-lucide="pencil"></i> แก้ไขสวน</button>
            <button type="button" class="btn btn-outline" onclick="toggleOrchardActive('${O.esc(o.id)}')"><i data-lucide="${inactive ? 'play' : 'pause'}"></i> ${inactive ? 'เปิดใช้งาน' : 'ปิดใช้งาน'}</button>
            <button type="button" class="btn btn-outline danger" onclick="deleteOrchard('${O.esc(o.id)}')"><i data-lucide="trash-2"></i> ลบ</button>
          </div>
        </div>
        <div class="table-wrap">
          <table class="table-responsive-card orc-table">
            <thead><tr><th>แปลง</th><th>สถานะ</th><th>พื้นที่</th><th>ระยะปลูก</th><th>สายพันธุ์</th><th>อายุต้น</th><th>ระบบน้ำ</th><th>ประมาณต้น</th><th></th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </div>`;
    }).join('');

    host.innerHTML = cardsHtml || `
      <div class="card orchard-empty">
        <div class="orchard-empty-icon"><i data-lucide="search" style="width:42px;height:42px;color:var(--emerald-500);"></i></div>
        <h3>ไม่พบสวนหรือแปลงที่ตรงกับตัวกรอง</h3>
        <p>ลองเปลี่ยนคำค้นหา สายพันธุ์ หรือสถานะที่เลือกดูอีกครั้ง</p>
        <button type="button" class="btn btn-outline" onclick="resetOrchardFilters()"><i data-lucide="rotate-ccw"></i> แสดงทั้งหมด</button>
      </div>`;
    renderLegacyMapping();
    if (typeof renderLucideIcons === 'function') renderLucideIcons();
  }

  // ====== หน้าต่างสวน ======
  function openOrchardModal(id) {
    const o = id ? O.getOrchard(id) : null;
    $('orchard-modal-title').innerHTML = o ? '<i data-lucide="pencil"></i> แก้ไขข้อมูลสวน' : '<i data-lucide="plus-circle"></i> เพิ่มสวนใหม่';
    $('orc-id').value = o ? o.id : '';
    $('orc-name').value = o ? o.name : '';
    $('orc-address').value = o ? (o.address || '') : '';
    $('orc-rai').value = o ? (o.areaRai || 0) : '';
    $('orc-ngan').value = o ? (o.areaNgan || 0) : '';
    $('orc-wah').value = o ? (o.areaWah || 0) : '';
    $('orc-lat').value = o && o.lat != null ? o.lat : '';
    $('orc-lng').value = o && o.lng != null ? o.lng : '';
    $('orc-note').value = o ? (o.note || '') : '';
    updateOrchardAreaPreview();
    $('orchard-modal').classList.remove('hidden');
    if (typeof renderLucideIcons === 'function') renderLucideIcons();
    setTimeout(initOrchardMap, 120);
    setTimeout(() => $('orc-name').focus(), 150);
  }
  function closeOrchardModal(e) {
    if (e && e.target !== e.currentTarget) return;
    $('orchard-modal').classList.add('hidden');
  }
  function updateOrchardAreaPreview() {
    const total = AGRI_CALC.toSqWah({ rai: val('orc-rai'), ngan: val('orc-ngan'), wah: val('orc-wah') });
    $('orc-area-preview').innerText = total
      ? `รวม ${total.toLocaleString('th-TH')} ตารางวา (${(total / 400).toLocaleString('th-TH', { maximumFractionDigits: 2 })} ไร่ · ${(total * 4).toLocaleString('th-TH')} ตร.ม.)`
      : 'กรอกขนาดพื้นที่รวมของสวน (ไม่บังคับ)';
  }

  async function saveOrchardForm(e) {
    if (e) e.preventDefault();
    const name = val('orc-name').trim();
    if (!name) { toast('กรุณาตั้งชื่อสวน', 'error'); $('orc-name').focus(); return; }
    const existing = val('orc-id') ? O.getOrchard(val('orc-id')) : null;
    const lat = val('orc-lat') === '' ? null : numOr(val('orc-lat'), null);
    const lng = val('orc-lng') === '' ? null : numOr(val('orc-lng'), null);
    if ((lat != null && (lat < -90 || lat > 90)) || (lng != null && (lng < -180 || lng > 180))) {
      toast('พิกัดไม่ถูกต้อง (ละติจูด -90 ถึง 90, ลองจิจูด -180 ถึง 180)', 'error'); return;
    }
    const norm = AGRI_CALC.fromSqWah(AGRI_CALC.toSqWah({ rai: val('orc-rai'), ngan: val('orc-ngan'), wah: val('orc-wah') }));
    const doc = {
      id: existing ? existing.id : O.newId('orc'),
      name, address: val('orc-address').trim(), lat, lng,
      areaRai: norm.rai, areaNgan: norm.ngan, areaWah: norm.wah,
      active: existing ? existing.active !== false : true,
      note: val('orc-note').trim()
    };
    const btn = $('orc-save-btn'); btn.classList.add('loading');
    try {
      const res = await O.saveOrchard(doc);
      closeOrchardModal();
      toast(res.queued ? 'บันทึกในเครื่องแล้ว จะส่งขึ้นคลาวด์เมื่อมีสัญญาณ' : (existing ? 'แก้ไขข้อมูลสวนเรียบร้อย' : 'สร้างสวนเรียบร้อย — เพิ่มแปลงต่อได้เลย'), res.queued ? 'warning' : 'success');
      if (!existing && !O.plotsOf(doc.id).length) openPlotModal(doc.id);
    } catch (err) {
      toast('บันทึกสวนไม่สำเร็จ: ' + err.message, 'error');
    } finally { btn.classList.remove('loading'); }
  }

  async function toggleOrchardActive(id) {
    const o = O.getOrchard(id); if (!o) return;
    const next = o.active === false;
    if (!next && !confirm(`ปิดใช้งานสวน "${o.name}" ?\nสวนและแปลงจะไม่แสดงในตัวเลือกของฟอร์มใหม่ แต่ข้อมูลเดิมยังอยู่ครบ`)) return;
    try { await O.saveOrchard({ ...o, active: next }); toast(next ? 'เปิดใช้งานสวนแล้ว' : 'ปิดใช้งานสวนแล้ว'); }
    catch (err) { toast(err.message, 'error'); }
  }

  async function deleteOrchard(id) {
    const o = O.getOrchard(id); if (!o) return;
    const n = O.plotsOf(id).length;
    if (!confirm(`ลบสวน "${o.name}" ?\n\nแปลงในสวน ${n} แปลงจะถูกซ่อนไปด้วย\nรายการบัญชี/งานแปลงเดิมจะ "ยังอยู่" และแสดงด้วยชื่อที่บันทึกไว้ตอนทำรายการ`)) return;
    try { await O.removeOrchard(id); toast('ลบสวนเรียบร้อยแล้ว'); if (typeof renderAllTables === 'function') renderAllTables(); }
    catch (err) { toast(err.message, 'error'); }
  }

  // ====== แผนที่ปักหมุด ======
  function initOrchardMap() {
    const box = $('orc-map');
    if (!box) return;
    if (typeof L === 'undefined') { box.innerHTML = '<div class="orc-map-fallback">ไม่สามารถโหลดแผนที่ได้ (ไม่มีสัญญาณ) — กรอกพิกัดด้วยตนเองได้</div>'; return; }
    if (!map) {
      map = L.map(box, { zoomControl: true, maxZoom: 22 }).setView([12.61, 102.10], 8);
      const googleSat = L.tileLayer('https://mt{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', {
        subdomains: ['0', '1', '2', '3'], maxNativeZoom: 20, maxZoom: 22, attribution: 'ภาพถ่ายดาวเทียม © Google'
      }).addTo(map);
      const esriSat = L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
        maxNativeZoom: 17, maxZoom: 22, attribution: 'ภาพถ่ายดาวเทียม © Esri, Maxar, Earthstar Geographics'
      });
      L.control.layers({ 'ดาวเทียม Google': googleSat, 'ดาวเทียม Esri': esriSat }, {}, { position: 'topright', collapsed: true }).addTo(map);
      map.on('click', (ev) => setPin(ev.latlng.lat, ev.latlng.lng, false));
      mapReady = true;
    }
    map.invalidateSize();
    const lat = numOr(val('orc-lat'), null), lng = numOr(val('orc-lng'), null);
    if (lat != null && lng != null) { setPin(lat, lng, true); map.setView([lat, lng], 16); }
    else if (marker) { map.removeLayer(marker); marker = null; map.setView([12.61, 102.10], 8); }
  }
  function setPin(lat, lng, silent) {
    if (!map) return;
    if (!marker) {
      marker = L.marker([lat, lng], { draggable: true }).addTo(map);
      marker.on('dragend', () => { const p = marker.getLatLng(); setPin(p.lat, p.lng, false); });
    } else marker.setLatLng([lat, lng]);
    if (!silent) { $('orc-lat').value = (+lat).toFixed(6); $('orc-lng').value = (+lng).toFixed(6); }
  }
  function onLatLngInput() {
    const lat = numOr(val('orc-lat'), null), lng = numOr(val('orc-lng'), null);
    if (lat != null && lng != null && map) { setPin(lat, lng, true); map.setView([lat, lng], Math.max(map.getZoom(), 15)); }
  }
  function useMyLocation() {
    if (!navigator.geolocation) { toast('อุปกรณ์นี้ไม่รองรับการระบุตำแหน่ง', 'error'); return; }
    toast('กำลังค้นหาตำแหน่งของคุณ...', 'success');
    navigator.geolocation.getCurrentPosition(
      (pos) => { setPin(pos.coords.latitude, pos.coords.longitude, false); if (map) map.setView([pos.coords.latitude, pos.coords.longitude], 17); toast('ปักหมุดตำแหน่งปัจจุบันแล้ว'); },
      () => toast('ไม่สามารถอ่านตำแหน่งได้ กรุณาอนุญาตการเข้าถึงตำแหน่ง หรือแตะบนแผนที่เพื่อปักหมุด', 'error'),
      { enableHighAccuracy: true, timeout: 12000 }
    );
  }

  // ====== หน้าต่างแปลง ======
  function fillSelectWithCustom(selectId, customId, items, current) {
    const sel = $(selectId);
    sel.innerHTML = items.map((v) => `<option value="${O.esc(v)}">${O.esc(v)}</option>`).join('') + '<option value="__other">อื่นๆ (ระบุเอง)</option>';
    if (current && !items.includes(current)) { sel.value = '__other'; $(customId).value = current; $(customId).classList.remove('hidden'); }
    else { sel.value = current || items[0]; $(customId).value = ''; $(customId).classList.add('hidden'); }
  }
  function onPlotSelectChange(selectId, customId) {
    $(customId).classList.toggle('hidden', $(selectId).value !== '__other');
  }
  const pickValue = (selectId, customId) => ($(selectId).value === '__other' ? $(customId).value.trim() : $(selectId).value);

  function openPlotModal(orchardId, plotId) {
    const p = plotId ? O.getPlot(plotId) : null;
    const orchardIdUse = p ? p.orchardId : orchardId;
    const sel = $('plt-orchard');
    sel.innerHTML = O.allOrchards().map((o) => `<option value="${O.esc(o.id)}">${O.esc(o.name)}</option>`).join('');
    sel.value = orchardIdUse || (O.allOrchards()[0] && O.allOrchards()[0].id) || '';
    if (!sel.value) { toast('กรุณาสร้างสวนก่อนเพิ่มแปลง', 'error'); openOrchardModal(); return; }
    $('plot-modal-title').innerHTML = p ? '<i data-lucide="pencil"></i> แก้ไขแปลง' : '<i data-lucide="plus-circle"></i> เพิ่มแปลง / โซนย่อย';
    $('plt-id').value = p ? p.id : '';
    $('plt-name').value = p ? p.name : '';
    $('plt-area').value = p ? (p.areaRai || '') : '';
    $('plt-sx').value = p ? (p.spacingX || 8) : 8;
    $('plt-sy').value = p ? (p.spacingY || 8) : 8;
    $('plt-age').value = p ? (p.treeAge || '') : '';
    $('plt-valves').value = p ? (p.valveCount || '') : '';
    if ($('plt-health-status')) $('plt-health-status').value = (p && p.healthStatus) || 'auto';
    $('plt-note').value = p ? (p.note || '') : '';
    fillSelectWithCustom('plt-variety', 'plt-variety-other', VARIETIES, p ? p.mainVariety : VARIETIES[0]);
    fillSelectWithCustom('plt-irrigation', 'plt-irrigation-other', IRRIGATIONS, p ? p.irrigationType : IRRIGATIONS[0]);
    updatePlotPreview();
    $('plot-modal').classList.remove('hidden');
    if (typeof renderLucideIcons === 'function') renderLucideIcons();
    setTimeout(() => $('plt-name').focus(), 150);
  }
  function closePlotModal(e) {
    if (e && e.target !== e.currentTarget) return;
    $('plot-modal').classList.add('hidden');
  }
  function updatePlotPreview() {
    const trees = AGRI_CALC.estimateTrees(val('plt-area'), val('plt-sx'), val('plt-sy'));
    const per = AGRI_CALC.treesPerRai(val('plt-sx'), val('plt-sy'));
    $('plt-preview').innerText = trees
      ? `ระยะปลูก ${val('plt-sx')}×${val('plt-sy')} ม. ≈ ${per.toLocaleString('th-TH', { maximumFractionDigits: 1 })} ต้น/ไร่ → แปลงนี้ประมาณ ${trees.toLocaleString('th-TH')} ต้น`
      : 'กรอกพื้นที่และระยะปลูกเพื่อประมาณจำนวนต้น';
  }

  async function savePlotForm(e) {
    if (e) e.preventDefault();
    const name = val('plt-name').trim();
    const orchardId = val('plt-orchard');
    if (!orchardId) { toast('กรุณาเลือกสวน', 'error'); return; }
    if (!name) { toast('กรุณาตั้งชื่อแปลง', 'error'); $('plt-name').focus(); return; }
    const sx = numOr(val('plt-sx'), 8), sy = numOr(val('plt-sy'), 8);
    if (sx <= 0 || sy <= 0) { toast('ระยะปลูกต้องมากกว่า 0 เมตร', 'error'); return; }
    const existing = val('plt-id') ? O.getPlot(val('plt-id')) : null;
    const dup = O.plotsOf(orchardId).find((p) => p.name.trim() === name && (!existing || p.id !== existing.id));
    if (dup && !confirm(`มีแปลงชื่อ "${name}" ในสวนนี้แล้ว ต้องการเพิ่มชื่อซ้ำหรือไม่?`)) return;
    const doc = {
      id: existing ? existing.id : O.newId('plt'),
      orchardId, name,
      areaRai: Math.max(0, numOr(val('plt-area'), 0)),
      spacingX: sx, spacingY: sy,
      mainVariety: pickValue('plt-variety', 'plt-variety-other'),
      treeAge: Math.max(0, numOr(val('plt-age'), 0)),
      valveCount: Math.max(0, Math.round(numOr(val('plt-valves'), 0))),
      irrigationType: pickValue('plt-irrigation', 'plt-irrigation-other'),
      healthStatus: val('plt-health-status') || 'auto',
      active: existing ? existing.active !== false : true,
      note: val('plt-note').trim()
    };
    if (existing && existing.boundary) doc.boundary = existing.boundary;
    const btn = $('plt-save-btn'); btn.classList.add('loading');
    try {
      const res = await O.savePlot(doc);
      closePlotModal();
      toast(res.queued ? 'บันทึกในเครื่องแล้ว จะส่งขึ้นคลาวด์เมื่อมีสัญญาณ' : (existing ? 'แก้ไขแปลงเรียบร้อย' : 'เพิ่มแปลงเรียบร้อย'), res.queued ? 'warning' : 'success');
    } catch (err) {
      toast('บันทึกแปลงไม่สำเร็จ: ' + err.message, 'error');
    } finally { btn.classList.remove('loading'); }
  }

  async function togglePlotActive(id) {
    const p = O.getPlot(id); if (!p) return;
    const next = p.active === false;
    if (!next && !confirm(`ปิดใช้งานแปลง "${p.name}" ?\nแปลงจะไม่แสดงในตัวเลือกของฟอร์มใหม่ แต่ข้อมูลเดิมยังอยู่ครบ`)) return;
    try { await O.savePlot({ ...p, active: next }); toast(next ? 'เปิดใช้งานแปลงแล้ว' : 'ปิดใช้งานแปลงแล้ว'); }
    catch (err) { toast(err.message, 'error'); }
  }
  async function deletePlot(id) {
    const p = O.getPlot(id); if (!p) return;
    if (!confirm(`ลบแปลง "${p.name}" ?\n\nรายการบัญชี/งานแปลงเดิมจะ "ยังอยู่" และแสดงด้วยชื่อที่บันทึกไว้ตอนทำรายการ`)) return;
    try { await O.removePlot(id); toast('ลบแปลงเรียบร้อยแล้ว'); if (typeof renderAllTables === 'function') renderAllTables(); }
    catch (err) { toast(err.message, 'error'); }
  }

  // ====== ข้อมูลเดิมที่ระบุแปลงเป็นข้อความ ======
  function legacyLabelOf(item) {
    if (item.orchardId || item.plotId) return '';
    const label = item.plot || (typeof extractEntryPlot === 'function' ? extractEntryPlot(item) : '');
    return label && label !== O.COMMON_LABEL ? label : '';
  }
  function collectLegacyLabels() {
    const counts = new Map();
    [typeof accEntries !== 'undefined' ? accEntries : [], typeof fieldLogs !== 'undefined' ? fieldLogs : [],
      typeof plantSurveys !== 'undefined' ? plantSurveys : []].forEach((arr) => (arr || []).forEach((it) => {
      const l = legacyLabelOf(it);
      if (l) counts.set(l, (counts.get(l) || 0) + 1);
    }));
    return [...counts.entries()].map(([label, count]) => ({ label, count }));
  }
  function renderLegacyMapping() {
    const card = $('legacy-map-card'); const body = $('legacy-map-body');
    if (!card || !body) return;
    legacyRows = collectLegacyLabels();
    card.classList.toggle('hidden', !legacyRows.length);
    if (!legacyRows.length) return;
    const options = O.optionsHTML({ includeSkip: true });
    body.innerHTML = legacyRows.map((r, i) => `
      <div class="legacy-row">
        <div class="legacy-label"><strong>${O.esc(r.label)}</strong><span>${r.count} รายการ</span></div>
        <select id="legacy-sel-${i}" class="form-control">${options}</select>
      </div>`).join('') + (O.hasOrchards() ? '' : '<p class="legacy-hint">สร้างสวนและแปลงก่อน แล้วจึงเลือกจับคู่ได้</p>');
  }
  function applyLegacyMapping() {
    let changed = 0;
    legacyRows.forEach((row, i) => {
      const v = val('legacy-sel-' + i);
      if (!v || v === 'skip') return;
      const t = O.resolve(v);
      [accEntries, fieldLogs, plantSurveys].forEach((arr) => arr.forEach((it) => {
        if (legacyLabelOf(it) === row.label) { it.plot = t.label; it.orchardId = t.orchardId; it.plotId = t.plotId; changed++; }
      }));
    });
    if (!changed) { toast('ยังไม่ได้เลือกแปลงปลายทาง', 'error'); return; }
    saveLocalData();
    renderAllTables();
    if (typeof refreshPlotSelects === 'function') refreshPlotSelects();
    renderLegacyMapping();
    toast(`จับคู่ข้อมูลเดิม ${changed} รายการเรียบร้อย`);
  }

  async function adoptLegacyGuestData() {
    if (!confirm('นำเข้าข้อมูลเดิมจากโหมดผู้เยี่ยมชมแบบเก่า (ที่ใช้ร่วมกันทุกเครื่อง) เข้าบัญชีนี้?\nข้อมูลจะถูกย้ายมาที่บัญชีนี้และหายจากที่เดิม')) return;
    try {
      const r = await AGRI_STORAGE.authFetch('/api/migrate/adopt-guest', { method: 'POST' });
      const j = await AGRI_STORAGE.parseResponseSafely(r);
      const m = j.moved || {};
      toast(`นำเข้าแล้ว: บัญชี ${m.accEntries || 0} · งานแปลง ${m.fieldLogs || 0} · สำรวจต้น ${m.plantSurveys || 0} รายการ`);
      if (typeof reloadUserWorkspace === 'function') await reloadUserWorkspace();
    } catch (err) { toast('นำเข้าไม่สำเร็จ: ' + err.message, 'error'); }
  }

  O.onChange(render);
  if (typeof AGRI_DATA !== 'undefined') {
    AGRI_DATA.onChange(render);
  }

  Object.assign(window, {
    openOrchardModal, closeOrchardModal, saveOrchardForm, updateOrchardAreaPreview, onLatLngInput, useMyLocation,
    toggleOrchardActive, deleteOrchard, openPlotModal, closePlotModal, savePlotForm, updatePlotPreview,
    onPlotSelectChange, togglePlotActive, deletePlot, applyLegacyMapping, adoptLegacyGuestData,
    onOrchardFilterChange, setOrchardStatusFilter, resetOrchardFilters, computePlotStatus,
    renderOrchardsView: render, renderLegacyMapping, collectLegacyLabels
  });
})();
