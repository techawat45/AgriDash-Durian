/* ============================================================
   AgriDash Durian Pro - โมดูลภาพรวม & รายงานสวน (Executive Bento Dashboard)
   ระบบ Dynamic Multi-Orchard (SaaS Ready — ไม่มีชื่อสวนตายตัว)
   เชื่อมต่อข้อมูลจริงจาก MongoDB Atlas (/api/workspace), Ledger และ AGRI_ORCHARDS
   ============================================================ */
const AGRI_BENTO = (() => {
  const O = AGRI_ORCHARDS;
  const C = AGRI_CALC;
  const $ = (id) => document.getElementById(id);

  // ขอบเขตที่เลือก: 'all' | 'common' | 'o:<orchardId>' | 'p:<plotId>' | 'legacy:<label>'
  let currentScope = 'all';

  function todayISO() {
    if (typeof getTodayISO === 'function') return getTodayISO();
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function daysBetweenISO(a, b) {
    if (!a || !b) return 0;
    const da = new Date(String(a).slice(0, 10) + 'T00:00:00');
    const db = new Date(String(b).slice(0, 10) + 'T00:00:00');
    if (isNaN(da.getTime()) || isNaN(db.getTime())) return 0;
    return Math.round((db - da) / 86400000);
  }

  function addDaysISO(iso, days) {
    if (typeof C.addDaysISO === 'function') return C.addDaysISO(iso, days);
    const d = new Date(String(iso).slice(0, 10) + 'T00:00:00');
    if (isNaN(d.getTime())) return iso;
    d.setDate(d.getDate() + Number(days || 0));
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function formatCompactMoney(v) {
    const n = C.num(v);
    if (n === 0) return '฿0';
    if (Math.abs(n) >= 1000000) return '฿' + (n / 1000000).toFixed(1) + 'ล.';
    if (Math.abs(n) >= 10000) return '฿' + Math.round(n / 1000).toLocaleString('th-TH') + 'พ.';
    return '฿' + Math.round(n).toLocaleString('th-TH');
  }

  function formatThaiDateParts(iso) {
    const d = new Date(String(iso || todayISO()).slice(0, 10) + 'T00:00:00');
    const months = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
    const days = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];
    if (isNaN(d.getTime())) return { day: '--', month: 'วันนี้', shortDay: 'วันนี้', label: '-' };
    return {
      day: String(d.getDate()),
      month: months[d.getMonth()],
      shortDay: `${days[d.getDay()]} ${d.getDate()} ${months[d.getMonth()]}`,
      label: `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear() + 543}`
    };
  }

  function syncDynamicSelectors() {
    const activeOrcs = (typeof O !== 'undefined' && typeof O.activeOrchards === 'function') ? O.activeOrchards() : [];
    const allPlots = (typeof O !== 'undefined' && typeof O.allPlots === 'function') ? O.allPlots(true) : [];

    // ตรวจสอบว่าขอบเขตที่เลือกไว้ยังมีอยู่ในฐานข้อมูลหรือไม่
    if (currentScope.startsWith('o:') && !O.getOrchard(currentScope.slice(2))) currentScope = 'all';
    if (currentScope.startsWith('p:') && !O.getPlot(currentScope.slice(2))) currentScope = 'all';

    // 1. สร้างปุ่มตัวกรองทรงแคปซูลจากรายชื่อสวนจริงในระบบ (ไม่จำกัดจำนวน)
    const chipsHost = $('bento-orchard-filter');
    if (chipsHost) {
      const chipButtons = [
        `<button type="button" class="bento-seg-btn${currentScope === 'all' ? ' active' : ''}" data-bento-scope="all" onclick="setBentoOrchardScope('all')">ทั้งหมด${activeOrcs.length ? ` (${activeOrcs.length})` : ''}</button>`
      ];
      activeOrcs.forEach((o) => {
        const val = `o:${o.id}`;
        const isActive = currentScope === val || (currentScope.startsWith('p:') && O.getPlot(currentScope.slice(2))?.orchardId === o.id);
        chipButtons.push(
          `<button type="button" class="bento-seg-btn${isActive ? ' active' : ''}" data-bento-scope="${O.esc(val)}" onclick="setBentoOrchardScope('${O.esc(val)}')">${O.esc(o.name)}</button>`
        );
      });
      chipsHost.innerHTML = chipButtons.join('');
    }

    // 2. สร้าง Dropdown แยกรายสวนและแปลงย่อย/โซนแบบไดนามิก
    const sel = $('bento-scope-select');
    if (sel && typeof O.optionsHTML === 'function') {
      const prev = currentScope;
      sel.innerHTML = O.optionsHTML({
        includeAll: true,
        allLabel: activeOrcs.length ? 'ทั้งหมด (ทุกสวนและทุกแปลง)' : 'ทั้งหมด (ยังไม่มีสวนในระบบ)',
        includeCommon: false,
        allowOrchardLevel: true
      });
      if (allPlots.length && sel.options.length > 0 && Array.from(sel.options).some((op) => op.value === prev)) {
        sel.value = prev;
      } else if (Array.from(sel.options).some((op) => op.value === prev)) {
        sel.value = prev;
      } else {
        sel.value = 'all';
        currentScope = 'all';
      }
    }
  }

  function resolveScopedContext(scopeKey) {
    const orchards = (typeof O !== 'undefined' ? O.allOrchards() : []) || [];
    const plots = (typeof O !== 'undefined' ? O.allPlots(false) : []) || [];
    const st = (typeof AGRI_DATA !== 'undefined' && AGRI_DATA.state) ? AGRI_DATA.state : {};

    let scopedOrchards = orchards;
    let scopedPlots = plots;
    let scopeLabel = 'ทั้งหมด (ทุกสวนในระบบ)';

    if (scopeKey.startsWith('o:')) {
      const oid = scopeKey.slice(2);
      const orc = O.getOrchard(oid);
      scopedOrchards = orc ? [orc] : [];
      scopedPlots = plots.filter((p) => p.orchardId === oid);
      scopeLabel = orc ? orc.name : 'ไม่พบสวนที่เลือก';
    } else if (scopeKey.startsWith('p:')) {
      const pid = scopeKey.slice(2);
      const plt = O.getPlot(pid);
      const orc = plt ? O.getOrchard(plt.orchardId) : null;
      scopedOrchards = orc ? [orc] : [];
      scopedPlots = plt ? [plt] : [];
      scopeLabel = plt ? O.plotLabel(plt) : 'ไม่พบแปลงที่เลือก';
    } else if (scopeKey === 'common') {
      scopedOrchards = [];
      scopedPlots = [];
      scopeLabel = O.COMMON_LABEL || 'กองกลาง / ใช้ร่วมกัน';
    }

    const orchardIds = new Set(scopedOrchards.map((o) => o.id));
    const plotIds = new Set(scopedPlots.map((p) => p.id));

    const matchRec = (rec, fallbackField) => {
      if (!rec || rec.deletedAt) return false;
      if (scopeKey === 'all') return true;
      if (scopeKey.startsWith('p:')) {
        if (rec.plotId) return rec.plotId === scopeKey.slice(2);
        if (Array.isArray(rec.plotIds) && rec.plotIds.length) return rec.plotIds.includes(scopeKey.slice(2));
        return O.matchesFilter(rec, scopeKey, fallbackField ? rec[fallbackField] : '');
      }
      if (scopeKey.startsWith('o:')) {
        const oid = scopeKey.slice(2);
        if (rec.orchardId === oid) return true;
        if (rec.plotId && plotIds.has(rec.plotId)) return true;
        if (Array.isArray(rec.plotIds) && rec.plotIds.some((pid) => plotIds.has(pid))) return true;
        return O.matchesFilter(rec, scopeKey, fallbackField ? rec[fallbackField] : '');
      }
      return O.matchesFilter(rec, scopeKey, fallbackField ? rec[fallbackField] : '');
    };

    const rawAcc = (typeof accEntries !== 'undefined' && Array.isArray(accEntries)) ? accEntries : [];
    const rawFields = (typeof fieldLogs !== 'undefined' && Array.isArray(fieldLogs)) ? fieldLogs : [];
    const rawSurveys = (typeof plantSurveys !== 'undefined' && Array.isArray(plantSurveys)) ? plantSurveys : [];

    return {
      scopeKey,
      scopeLabel,
      orchards: scopedOrchards,
      plots: scopedPlots,
      allOrchards: orchards,
      allPlots: plots,
      orchardIds,
      plotIds,
      trees: (st.trees || []).filter((t) => matchRec(t)),
      sprays: (st.sprays || []).filter((s) => matchRec(s, 'plotNames')),
      irrigations: (st.irrigations || []).filter((ir) => matchRec(ir, 'plotName')),
      inventory: (st.inventory || []).filter((i) => i && i.active !== false && !i.deletedAt),
      workers: (st.workers || []).filter((w) => w && w.active !== false && !w.deletedAt),
      workLogs: (st.workLogs || []).filter((w) => matchRec(w, 'plotName')),
      harvests: (st.harvests || []).filter((h) => matchRec(h, 'plotName')),
      accEntries: rawAcc.filter((e) => matchRec(e, 'plot')),
      fieldLogs: rawFields.filter((f) => matchRec(f, 'plot')),
      plantSurveys: rawSurveys.filter((sv) => matchRec(sv, 'plot'))
    };
  }

  function getLowStockItems(ctx) {
    return ctx.inventory.filter((i) => C.num(i.stockQty) <= C.num(i.reorderLevel ?? 1));
  }

  function getSpecialPlots(ctx) {
    const out = [];
    const fn = typeof O.computePlotStatus === 'function' ? O.computePlotStatus : null;
    ctx.plots.forEach((p) => {
      if (p.active === false) return;
      const orc = ctx.allOrchards.find((o) => o.id === p.orchardId);
      const st = fn ? fn(p, orc) : { key: 'normal', label: 'ปกติ', reason: '' };
      if (st.key === 'critical' || st.key === 'attention') {
        out.push({ plot: p, orchard: orc, status: st });
      }
    });
    return out;
  }

  // ====== การ์ดที่ 1: งานถัดไปที่ต้องทำ (Next Up) ======
  function renderNextUp(ctx) {
    const today = todayISO();
    const spraysSorted = [...ctx.sprays].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    const irrsSorted = [...ctx.irrigations].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    const lowStock = getLowStockItems(ctx);
    const activePhi = ctx.sprays.filter((s) => s.phiUntil && s.phiUntil >= today)
      .sort((a, b) => String(b.phiUntil).localeCompare(String(a.phiUntil)));

    let targetDate = today;
    let title = 'เตรียมรอบพ่นยา / บำรุงทางใบ';
    let zone = ctx.scopeLabel;
    let tag1 = 'พ่นทางใบ';
    let tag2 = 'ระยะพัฒนาการ';
    let statusChip = 'พร้อมดำเนินการ';
    let stepDoneCount = lowStock.length > 0 ? 0 : 1;

    if (spraysSorted.length) {
      const last = spraysSorted[0];
      const nextDue = addDaysISO(last.date, 14);
      targetDate = nextDue >= today ? nextDue : today;
      const gap = daysBetweenISO(last.date, today);
      zone = last.plotNames || ctx.scopeLabel;
      tag2 = last.stage || 'ระยะพัฒนาการ';
      if (last.date === today) {
        statusChip = 'ดำเนินการวันนี้แล้ว';
        stepDoneCount = 3;
      } else if (gap >= 12) {
        statusChip = 'ถึงรอบพ่นถัดไป';
        stepDoneCount = lowStock.length ? 0 : 1;
      } else {
        statusChip = `อีก ${Math.max(1, 14 - gap)} วัน`;
        stepDoneCount = lowStock.length ? 0 : 1;
      }
    } else if (irrsSorted.length) {
      const lastIrr = irrsSorted[0];
      const gapIrr = daysBetweenISO(lastIrr.date, today);
      if (gapIrr >= 3) {
        title = 'ตรวจรอบการให้น้ำและโซนวาล์ว';
        zone = lastIrr.plotName || ctx.scopeLabel;
        tag1 = 'ระบบน้ำ';
        tag2 = lastIrr.valveZone || 'ทุกโซนวาล์ว';
        statusChip = `เว้นมา ${gapIrr} วัน`;
      }
    }

    const parts = formatThaiDateParts(targetDate);
    if ($('bento-nextup-day')) $('bento-nextup-day').innerText = parts.day;
    if ($('bento-nextup-month')) $('bento-nextup-month').innerText = parts.month;
    if ($('bento-nextup-title')) $('bento-nextup-title').innerText = title;
    if ($('bento-nextup-zone')) $('bento-nextup-zone').innerText = zone;
    if ($('bento-nextup-tag1')) $('bento-nextup-tag1').innerText = tag1;
    if ($('bento-nextup-tag2')) $('bento-nextup-tag2').innerText = tag2;
    if ($('bento-nextup-status')) $('bento-nextup-status').innerText = statusChip;

    const assignEl = $('bento-nextup-assignees');
    if (assignEl) {
      if (ctx.workers.length) {
        assignEl.innerHTML = ctx.workers.slice(0, 3).map((w) => {
          const display = (w.nickname || w.name || 'ทีม').trim();
          const initial = display.slice(0, 2);
          return `<span class="bento-avatar-pill"><span class="bento-avatar-dot">${O.esc(initial)}</span><span>${O.esc(display)}</span></span>`;
        }).join('');
      } else {
        assignEl.innerHTML = `<span class="bento-avatar-pill"><span class="bento-avatar-dot">สวน</span><span>ผู้ดูแลแปลง</span></span>`;
      }
    }

    let caution = 'ตรวจสอบหัวฉีด แรงดันปั๊ม และผสมสารตามลำดับหลักวิชาการเพื่อป้องกันการตกตะกอน';
    if (activePhi.length) {
      const topPhi = activePhi[0];
      const left = Math.max(0, daysBetweenISO(today, topPhi.phiUntil));
      caution = `เฝ้าระวัง PHI คงเหลือ ${left} วัน (${topPhi.plotNames || ctx.scopeLabel}) — งดตัดผลผลิตถึง ${formatThaiDateParts(topPhi.phiUntil).label}`;
    } else if (lowStock.length) {
      caution = `สารคงคลังใกล้หมด ${lowStock.length} รายการ (${lowStock.slice(0, 2).map((x) => x.name).join(', ')}) — ตรวจคลังก่อนผสมถัง`;
    } else if (ctx.plantSurveys.length && ctx.plantSurveys[0].recommendation) {
      caution = String(ctx.plantSurveys[0].recommendation);
    }
    if ($('bento-nextup-caution')) $('bento-nextup-caution').innerText = caution;

    const stepper = $('bento-nextup-stepper');
    if (stepper) {
      stepper.querySelectorAll('.bento-step').forEach((el) => {
        const s = Number(el.dataset.step || 0);
        el.classList.toggle('is-done', stepDoneCount >= 3 ? true : s <= stepDoneCount);
        el.classList.toggle('is-active', stepDoneCount < 3 && s === stepDoneCount + 1);
      });
    }
  }

  // ====== การ์ดที่ 2: กราฟแท่งเปรียบเทียบแผนงาน 4 สัปดาห์ ======
  function renderTargetVsActual(ctx) {
    const today = todayISO();
    const allOps = [
      ...ctx.sprays.map((s) => s.date),
      ...ctx.irrigations.map((ir) => ir.date),
      ...ctx.fieldLogs.map((f) => f.date),
      ...ctx.plantSurveys.map((p) => p.date),
      ...ctx.workLogs.map((w) => w.date)
    ].filter(Boolean);

    const activePlotCount = ctx.plots.filter((p) => p.active !== false).length;
    const weeklyTargetBase = activePlotCount > 0 ? Math.max(2, activePlotCount * 2) : 0;

    const weeks = [];
    for (let w = 3; w >= 0; w--) {
      const startIso = addDaysISO(today, -(w * 7 + 6));
      const endIso = addDaysISO(today, -(w * 7));
      const actual = allOps.filter((d) => {
        const iso = String(d).slice(0, 10);
        return iso >= startIso && iso <= endIso;
      }).length;
      const target = weeklyTargetBase > 0 ? weeklyTargetBase : (actual > 0 ? actual : 0);
      weeks.push({
        label: w === 0 ? 'สัปดาห์นี้' : `-${w} สัปดาห์`,
        actual,
        target
      });
    }

    const totalActual = weeks.reduce((s, x) => s + x.actual, 0);
    const totalTarget = weeks.reduce((s, x) => s + x.target, 0);
    const pct = totalTarget > 0 ? Math.min(100, Math.round((totalActual / totalTarget) * 100)) : 0;
    const maxScale = Math.max(1, ...weeks.map((x) => Math.max(x.target, x.actual)));

    if ($('bento-health-pct')) $('bento-health-pct').innerText = `${pct}%`;
    if ($('bento-health-avg-badge')) $('bento-health-avg-badge').innerText = `เฉลี่ย 4 สัปดาห์ ${pct}%`;
    if ($('bento-health-meta-sub')) {
      $('bento-health-meta-sub').innerText = `สะสม ${totalActual.toLocaleString('th-TH')} / ${totalTarget.toLocaleString('th-TH')} งานใน 4 สัปดาห์ล่าสุด`;
    }

    const barsHost = $('bento-health-bars');
    if (barsHost) {
      barsHost.innerHTML = weeks.map((wk) => {
        const targetH = wk.target > 0 ? Math.max(32, Math.round((wk.target / maxScale) * 92)) : 36;
        const actualFillPct = wk.target > 0 ? Math.min(100, Math.round((wk.actual / wk.target) * 100)) : 0;
        return `
          <div class="bento-bar-col">
            <div class="bento-bar-track">
              <span class="bento-bar-ratio tabular-nums">${wk.actual}/${wk.target}</span>
              <div class="bento-bar-target" style="height:${targetH}px;">
                <div class="bento-bar-actual" style="height:${actualFillPct}%;"></div>
              </div>
            </div>
            <span class="bento-bar-lbl">${O.esc(wk.label)}</span>
          </div>
        `;
      }).join('');
    }
  }

  // ====== การ์ดที่ 3: สัดส่วนต้นทุน (Donut) & Progress Bars ตามสวน/แปลงจริง (Dynamic Loop) ======
  function classifyCostBucket(cat) {
    const s = String(cat || '');
    if (s.includes('ยา') || s.includes('ฮอร์โมน') || s.includes('สารเคมี') || s.includes('แพคโคล')) return 'ยาและฮอร์โมน';
    if (s.includes('ปุ๋ย') || s.includes('ธาตุอาหาร')) return 'ปุ๋ยและธาตุอาหาร';
    if (s.includes('แรงงาน') || s.includes('ค่าแรง')) return 'ค่าแรงคนงาน';
    return 'อื่นๆ';
  }

  function renderCostAndProgress(ctx) {
    const buckets = [
      { key: 'ยาและฮอร์โมน', color: '#4F7DF3', amount: 0 },
      { key: 'ปุ๋ยและธาตุอาหาร', color: '#10B981', amount: 0 },
      { key: 'ค่าแรงคนงาน', color: '#F59E0B', amount: 0 },
      { key: 'อื่นๆ', color: '#8B5CF6', amount: 0 }
    ];

    ctx.accEntries.filter((e) => e.type === 'expense').forEach((e) => {
      const k = classifyCostBucket(e.category);
      const item = buckets.find((b) => b.key === k);
      if (item) item.amount += Math.max(0, C.num(e.amount));
    });

    const totalExp = buckets.reduce((s, b) => s + b.amount, 0);
    if ($('bento-cost-total-chip')) $('bento-cost-total-chip').innerText = formatCompactMoney(totalExp);

    const donutHost = $('bento-cost-donut');
    if (donutHost) {
      let offset = 25;
      const rings = totalExp > 0
        ? buckets.filter((b) => b.amount > 0).map((b) => {
            const pct = C.round2((b.amount / totalExp) * 100);
            const dash = `${pct} ${Math.max(0, 100 - pct)}`;
            const seg = `<circle cx="21" cy="21" r="15.915" fill="transparent" stroke="${b.color}" stroke-width="5.2" stroke-dasharray="${dash}" stroke-dashoffset="${offset}" />`;
            offset = (offset - pct + 100) % 100;
            return seg;
          }).join('')
        : '';

      donutHost.innerHTML = `
        <div style="position:relative;width:116px;height:116px;flex-shrink:0;display:flex;align-items:center;justify-content:center;">
          <svg width="116" height="116" viewBox="0 0 42 42" aria-label="สัดส่วนต้นทุนสวน">
            <circle cx="21" cy="21" r="15.915" fill="transparent" stroke="rgba(148,163,184,0.18)" stroke-width="5.2" />
            ${rings}
          </svg>
          <div style="position:absolute;text-align:center;pointer-events:none;">
            <div style="font-size:0.65rem;color:var(--bento-muted);font-weight:700;">ต้นทุนรวม</div>
            <div style="font-size:0.84rem;color:var(--bento-text);font-weight:700;" class="tabular-nums">${formatCompactMoney(totalExp)}</div>
          </div>
        </div>
        <div class="bento-donut-legend">
          ${buckets.map((b) => {
            const pct = totalExp > 0 ? Math.round((b.amount / totalExp) * 100) : 0;
            return `
              <div class="bento-leg-row">
                <span class="bento-leg-name"><span class="bento-leg-dot" style="background:${b.color};"></span>${O.esc(b.key)}</span>
                <span class="bento-leg-val">${pct}%</span>
              </div>`;
          }).join('')}
        </div>
      `;
    }

    // วนลูปสร้าง Progress Bar ตามสวนและแปลงจริงที่มีอยู่ในฐานข้อมูล (ไม่จำกัดแถว ไม่ใช้ชื่อสมมุติ)
    const statusFn = typeof O.computePlotStatus === 'function' ? O.computePlotStatus : null;
    const activeScopedPlots = ctx.plots.filter((p) => p.active !== false);
    const activeScopedOrchards = ctx.orchards.filter((o) => o.active !== false);
    const barsEl = $('bento-variety-bars');

    if (barsEl) {
      if (activeScopedPlots.length > 0) {
        barsEl.innerHTML = activeScopedPlots.map((p) => {
          const orc = ctx.allOrchards.find((o) => o.id === p.orchardId);
          const st = statusFn ? statusFn(p, orc) : { key: 'normal', label: 'ปกติ' };
          const pct = st.key === 'normal' ? 100 : (st.key === 'attention' ? 65 : 35);
          const title = orc ? `${orc.name} › ${p.name}` : p.name;
          const varietySub = p.mainVariety ? ` · ${p.mainVariety}` : '';
          const barBg = st.key === 'critical'
            ? 'linear-gradient(90deg, #f43f5e 0%, #fb7185 100%)'
            : (st.key === 'attention'
              ? 'linear-gradient(90deg, #f59e0b 0%, #fbbf24 100%)'
              : 'linear-gradient(90deg, #4F7DF3 0%, #10B981 100%)');
          return `
            <div class="bento-prog-item">
              <div class="bento-prog-head">
                <span title="${O.esc(title + varietySub)}">${O.esc(title)}${O.esc(varietySub)}</span>
                <span class="tabular-nums">${pct}%</span>
              </div>
              <div class="bento-prog-track"><div class="bento-prog-fill" style="width:${pct}%;background:${barBg};"></div></div>
            </div>`;
        }).join('');
      } else if (activeScopedOrchards.length > 0) {
        barsEl.innerHTML = activeScopedOrchards.map((o) => `
          <div class="bento-prog-item">
            <div class="bento-prog-head">
              <span>${O.esc(o.name)} (รอเพิ่มแปลงย่อย)</span>
              <span class="tabular-nums">0%</span>
            </div>
            <div class="bento-prog-track"><div class="bento-prog-fill" style="width:0%;"></div></div>
          </div>`).join('');
      } else {
        barsEl.innerHTML = `
          <div class="bento-prog-item">
            <div class="bento-prog-head">
              <span style="color:var(--bento-muted);">ยังไม่มีรายชื่อสวนและแปลงในระบบ</span>
              <span class="tabular-nums">0%</span>
            </div>
            <div class="bento-prog-track"><div class="bento-prog-fill" style="width:0%;"></div></div>
          </div>`;
      }
    }

    const specialPlots = getSpecialPlots(ctx);
    const spEl = $('bento-special-plot-alert');
    if (spEl) {
      spEl.classList.toggle('is-warn', specialPlots.length > 0);
      if (specialPlots.length) {
        const preview = specialPlots.slice(0, 2).map((x) => `${O.esc(x.plot.name)} (${O.esc(x.status.reason)})`).join(', ');
        spEl.innerHTML = `<i data-lucide="alert-triangle"></i><span>เฝ้าระวังดูแลพิเศษ ${specialPlots.length} แปลง: ${preview}</span>`;
      } else {
        spEl.innerHTML = `<i data-lucide="shield-check"></i><span>ทุกแปลงอยู่ในสถานะปกติ (0 แปลงต้องดูแลพิเศษ)</span>`;
      }
    }
  }

  // ====== การ์ดที่ 4: ตารางงานประจำสัปดาห์ ======
  function renderWeeklySchedule(ctx) {
    const today = todayISO();
    const weekAgo = addDaysISO(today, -6);

    const activePhi = ctx.sprays.filter((s) => s.phiUntil && s.phiUntil >= today)
      .sort((a, b) => String(a.phiUntil).localeCompare(String(b.phiUntil)));
    const spraysSorted = [...ctx.sprays].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    const irrsSorted = [...ctx.irrigations].sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));

    let hiTitle = 'ไม่มีนัดหมายเร่งด่วนในสัปดาห์นี้ (0 รายการ)';
    let hiSub = 'เมื่อมีการบันทึกพ่นสารที่มี PHI หรือรอบให้น้ำ ระบบจะคำนวณวันถัดไปให้โดยอัตโนมัติ';
    if (activePhi.length) {
      const first = activePhi[0];
      hiTitle = `ครบกำหนดพ้นระยะเว้นเก็บเกี่ยว (PHI) — ${first.plotNames || ctx.scopeLabel}`;
      hiSub = `ปลอดภัยเก็บเกี่ยววันที่ ${formatThaiDateParts(first.phiUntil).label} (เหลือ ${Math.max(0, daysBetweenISO(today, first.phiUntil))} วัน)`;
    } else if (spraysSorted.length) {
      const nextSp = addDaysISO(spraysSorted[0].date, 14);
      hiTitle = 'นัดหมายพ่นสารบำรุงรอบถัดไป';
      hiSub = `กำหนดแนะนำ ${formatThaiDateParts(nextSp).label} · โซน ${spraysSorted[0].plotNames || ctx.scopeLabel}`;
    } else if (irrsSorted.length) {
      const nextIr = addDaysISO(irrsSorted[0].date, 3);
      hiTitle = 'นัดหมายตรวจรอบให้น้ำแปลง';
      hiSub = `กำหนดแนะนำ ${formatThaiDateParts(nextIr).label} · ${irrsSorted[0].plotName || ctx.scopeLabel}`;
    }
    if ($('bento-schedule-highlight-title')) $('bento-schedule-highlight-title').innerText = hiTitle;
    if ($('bento-schedule-highlight-sub')) $('bento-schedule-highlight-sub').innerText = hiSub;

    const items = [];
    activePhi.slice(0, 2).forEach((s) => {
      items.push({ date: s.phiUntil, title: 'พ้นระยะปลอดภัย PHI', sub: s.plotNames || ctx.scopeLabel, tag: 'PHI' });
    });
    ctx.sprays.filter((s) => s.date >= weekAgo).forEach((s) => {
      items.push({ date: s.date, title: `พ่นสาร ${s.tankSize || 1000} ลิตร (${C.num(s.tanks)} ถัง)`, sub: s.plotNames || '-', tag: 'พ่นยา' });
    });
    ctx.irrigations.filter((ir) => ir.date >= weekAgo).forEach((ir) => {
      const mins = C.num(ir.durationMinutes) > 0 ? C.num(ir.durationMinutes) : C.round2(C.num(ir.durationHours) * 60);
      const hrs = C.num(ir.durationHours) > 0 ? C.num(ir.durationHours) : C.round2(mins / 60);
      const durText = mins > 0 ? `${mins} นาที · ${hrs.toFixed(2)} ชม.` : `${hrs.toFixed(2)} ชม.`;
      items.push({ date: ir.date, title: `ให้น้ำ ${ir.valveZone || 'โซนวาล์ว'} (${durText})`, sub: ir.plotName || '-', tag: 'ให้น้ำ' });
    });
    ctx.workLogs.filter((w) => w.date >= weekAgo).slice(0, 3).forEach((w) => {
      items.push({ date: w.date, title: `${w.taskType || 'งานสวน'} · ${w.workerName || 'คนงาน'}`, sub: w.plotName || '-', tag: 'แรงงาน' });
    });
    ctx.fieldLogs.filter((f) => f.date >= weekAgo).slice(0, 2).forEach((f) => {
      items.push({ date: f.date, title: f.activity || 'กิจกรรมแปลง', sub: f.plot || '-', tag: 'งานแปลง' });
    });

    items.sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const visible = items.slice(0, 5);
    if ($('bento-schedule-count')) $('bento-schedule-count').innerText = `${items.length} งาน`;

    const listEl = $('bento-schedule-list');
    if (listEl) {
      if (!visible.length) {
        listEl.innerHTML = `<div class="bento-sched-row"><div class="bento-sched-left"><span class="bento-sched-day">วันนี้</span><div class="bento-sched-text"><strong>ยังไม่มีกิจกรรมในสัปดาห์นี้ (0 รายการ)</strong><span>เริ่มบันทึกการพ่นยา ให้น้ำ หรือลงงานคนงาน</span></div></div></div>`;
      } else {
        listEl.innerHTML = visible.map((it) => `
          <div class="bento-sched-row">
            <div class="bento-sched-left">
              <span class="bento-sched-day">${O.esc(formatThaiDateParts(it.date).shortDay)}</span>
              <div class="bento-sched-text">
                <strong>${O.esc(it.title)}</strong>
                <span>${O.esc(it.sub)}</span>
              </div>
            </div>
            <span class="bento-muted-chip">${O.esc(it.tag)}</span>
          </div>
        `).join('');
      }
    }
  }

  // ====== การ์ดที่ 5: ตัวเลขสรุป 6 ช่องหลัก (30-Day Metrics Grid) ======
  function renderMetrics6(ctx) {
    const today = todayISO();
    const d30Ago = addDaysISO(today, -30);
    const monthPrefix = today.slice(0, 7);

    let treeCount = ctx.trees.length;
    if (treeCount === 0 && ctx.plots.length) {
      treeCount = ctx.plots.filter((p) => p.active !== false)
        .reduce((s, p) => s + C.estimateTrees(p.areaRai, p.spacingX, p.spacingY), 0);
    }

    const sprays30 = ctx.sprays.filter((s) => String(s.date || '').slice(0, 10) >= d30Ago).length;
    const monthExp = ctx.accEntries
      .filter((e) => e.type === 'expense' && String(e.date || '').startsWith(monthPrefix))
      .reduce((s, e) => s + Math.max(0, C.num(e.amount)), 0);

    const unpaidWork = ctx.workLogs.filter((w) => !w.paid).length;
    const specialPlots = getSpecialPlots(ctx).length;
    const pendingTasks = unpaidWork + specialPlots;
    const lowStockCount = getLowStockItems(ctx).length;

    const activePhi = ctx.sprays.filter((s) => s.phiUntil && s.phiUntil >= today);
    let maxPhiLeft = 0;
    if (activePhi.length) {
      const maxDate = [...activePhi].sort((a, b) => String(b.phiUntil).localeCompare(String(a.phiUntil)))[0].phiUntil;
      maxPhiLeft = Math.max(0, daysBetweenISO(today, maxDate));
    }

    if ($('bento-m-trees')) $('bento-m-trees').innerText = `${treeCount.toLocaleString('th-TH')} ต้น`;
    if ($('bento-m-sprays')) $('bento-m-sprays').innerText = `${sprays30.toLocaleString('th-TH')} รอบ`;
    if ($('bento-m-expense')) $('bento-m-expense').innerText = formatCompactMoney(monthExp);
    if ($('bento-m-pending')) $('bento-m-pending').innerText = `${pendingTasks.toLocaleString('th-TH')} งาน`;
    if ($('bento-m-lowstock')) $('bento-m-lowstock').innerText = `${lowStockCount.toLocaleString('th-TH')} รายการ`;
    if ($('bento-m-phi')) $('bento-m-phi').innerText = `${maxPhiLeft.toLocaleString('th-TH')} วัน`;
  }

  // ====== การ์ดที่ 6: คอลัมน์ขวา (Next Task, Then Queue & Pending Alerts) ======
  function renderRightColumn(ctx) {
    const today = todayISO();
    const lowStock = getLowStockItems(ctx);
    const unpaidLogs = ctx.workLogs.filter((w) => !w.paid);
    const specialPlots = getSpecialPlots(ctx);
    const activePhi = ctx.sprays.filter((s) => s.phiUntil && s.phiUntil >= today);

    let nextTime = 'วันนี้';
    let nextTitle = 'คำนวณสูตรพ่นสารบำรุงรอบถัดไป';
    let nextSub = `พร้อมวางแผนสูตรและตัดสต็อกคลังสำหรับ ${ctx.scopeLabel}`;
    let nextAction = "openOpsTab('spray')";
    let nextBtnLabel = 'เปิดหน้าคำนวณสูตรพ่นยา';

    if (!ctx.allOrchards.length && !ctx.allPlots.length) {
      nextTime = 'เริ่มต้น';
      nextTitle = 'สร้างชื่อสวนและแปลงแรกของคุณ';
      nextSub = 'ตั้งชื่อสวน แปลงย่อย สายพันธุ์ และระยะปลูกเพื่อเปิดใช้งานรายงานเต็มรูปแบบ';
      nextAction = 'openOrchardModal()';
      nextBtnLabel = '+ สร้างสวนแรกของคุณ';
    } else if (lowStock.length) {
      nextTime = 'ด่วน';
      nextTitle = `เติมสต็อก ${lowStock[0].name}`;
      nextSub = `คงเหลือ ${C.num(lowStock[0].stockQty)} ${lowStock[0].unit || 'หน่วย'} — ควรสั่งซื้อเพิ่มก่อนผสมถังพ่น`;
      nextAction = "openOpsTab('inventory')";
      nextBtnLabel = 'เปิดคลังปัจจัยการผลิต';
    } else if (specialPlots.length) {
      nextTime = 'เฝ้าระวัง';
      nextTitle = `ตรวจแปลง ${specialPlots[0].plot.name}`;
      nextSub = `${specialPlots[0].status.reason} (${specialPlots[0].status.label})`;
      nextAction = "switchView('orchards')";
      nextBtnLabel = 'ดูสถานะแปลงทั้งหมด';
    } else if (unpaidLogs.length) {
      nextTime = 'รอบจ่าย';
      nextTitle = `สรุปจ่ายค่าแรง (${unpaidLogs.length} รายการ)`;
      nextSub = `ค้างจ่ายรวม ${formatCompactMoney(unpaidLogs.reduce((s, w) => s + C.num(w.amount), 0))}`;
      nextAction = "switchView('workforce')";
      nextBtnLabel = 'เปิดหน้าสรุปจ่ายค่าแรง';
    }

    if ($('bento-right-time')) $('bento-right-time').innerText = nextTime;
    if ($('bento-right-task-title')) $('bento-right-task-title').innerText = nextTitle;
    if ($('bento-right-task-sub')) $('bento-right-task-sub').innerText = nextSub;
    if ($('bento-right-action-label')) $('bento-right-action-label').innerText = nextBtnLabel;
    const actionBtn = $('bento-right-action-btn');
    if (actionBtn) actionBtn.setAttribute('onclick', nextAction);

    const thenQueue = [];
    if (activePhi.length) {
      const p = activePhi[0];
      thenQueue.push({ title: `รอครบกำหนด PHI (${p.plotNames || ctx.scopeLabel})`, sub: `ถึง ${formatThaiDateParts(p.phiUntil).label}`, tag: 'PHI' });
    }
    if (ctx.irrigations.length) {
      const latestIr = [...ctx.irrigations].sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
      thenQueue.push({ title: `ให้น้ำรอบถัดไป · ${latestIr.plotName || 'แปลงสวน'}`, sub: `แนะนำ ${formatThaiDateParts(addDaysISO(latestIr.date, 3)).label}`, tag: 'ให้น้ำ' });
    }
    if (unpaidLogs.length) {
      thenQueue.push({ title: `ปิดงวดจ่ายค่าแรง (${unpaidLogs.length} รายการ)`, sub: `ยอดรอจ่าย ${formatCompactMoney(unpaidLogs.reduce((s, w) => s + C.num(w.amount), 0))}`, tag: 'ค่าแรง' });
    }
    if (lowStock.length > 1) {
      thenQueue.push({ title: `จัดซื้อสารคงคลังเพิ่มอีก ${lowStock.length - 1} รายการ`, sub: lowStock.slice(1, 3).map((x) => x.name).join(', '), tag: 'สต็อก' });
    }

    const thenHost = $('bento-then-list');
    if (thenHost) {
      if (!thenQueue.length) {
        thenHost.innerHTML = `<div class="bento-then-row"><div><strong>ยังไม่มีคิวงานค้างถัดไป (0 รายการ)</strong><span>สถานะงานสวนและสต็อกเรียบร้อย</span></div><span class="bento-muted-chip">0</span></div>`;
      } else {
        thenHost.innerHTML = thenQueue.slice(0, 3).map((q) => `
          <div class="bento-then-row">
            <div>
              <strong>${O.esc(q.title)}</strong>
              <span>${O.esc(q.sub)}</span>
            </div>
            <span class="bento-muted-chip">${O.esc(q.tag)}</span>
          </div>
        `).join('');
      }
    }

    const totalAlerts = lowStock.length + unpaidLogs.length + specialPlots.length;
    if ($('bento-alerts-total')) $('bento-alerts-total').innerText = totalAlerts.toLocaleString('th-TH');
    if ($('bento-al-stock')) $('bento-al-stock').innerText = `${lowStock.length.toLocaleString('th-TH')} รายการ`;
    if ($('bento-al-wage')) $('bento-al-wage').innerText = `${unpaidLogs.length.toLocaleString('th-TH')} รายการ`;
    if ($('bento-al-plots')) $('bento-al-plots').innerText = `${specialPlots.length.toLocaleString('th-TH')} แปลง`;
  }

  function setOrchardScope(scopeKey) {
    currentScope = String(scopeKey || 'all');
    render();
  }

  function render() {
    if (!$('view-bento')) return;
    syncDynamicSelectors();
    const ctx = resolveScopedContext(currentScope);

    // แสดง Empty State อัตโนมัติหากผู้ใช้ยังไม่มีสวนหรือแปลงในระบบ
    const isEmptyUser = ctx.allOrchards.length === 0 && ctx.allPlots.length === 0;
    const emptyEl = $('bento-empty-state');
    if (emptyEl) emptyEl.classList.toggle('hidden', !isEmptyUser);

    if ($('bento-scope-subtitle')) {
      $('bento-scope-subtitle').innerText = isEmptyUser
        ? 'ยังไม่ได้สร้างรายชื่อสวนในระบบ — กด "สร้างสวนแรกของคุณ" เพื่อเริ่มต้น'
        : `ข้อมูลสรุปแบบเรียลไทม์จากฐานข้อมูล — ${ctx.scopeLabel} (${ctx.orchards.length} สวน / ${ctx.plots.length} แปลง)`;
    }

    renderNextUp(ctx);
    renderTargetVsActual(ctx);
    renderCostAndProgress(ctx);
    renderWeeklySchedule(ctx);
    renderMetrics6(ctx);
    renderRightColumn(ctx);

    if (typeof renderLucideIcons === 'function') renderLucideIcons();
  }

  if (typeof O !== 'undefined' && typeof O.onChange === 'function') {
    O.onChange(render);
  }
  if (typeof AGRI_DATA !== 'undefined' && typeof AGRI_DATA.onChange === 'function') {
    AGRI_DATA.onChange(render);
  }

  Object.assign(window, {
    setBentoOrchardScope: setOrchardScope,
    refreshBentoDashboard: render
  });

  return { render, setOrchardScope };
})();
