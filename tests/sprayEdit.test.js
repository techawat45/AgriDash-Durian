const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');

const { issueToken, requireAuth } = require('../lib/auth');
const { makeErpRouter } = require('../routes/erp');

function createModelStub(initialDocs = []) {
  const rows = initialDocs.map((d) => ({ ...d }));

  const matches = (doc, filter) => {
    for (const [k, v] of Object.entries(filter || {})) {
      if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
        if (Array.isArray(v.$in) && !v.$in.includes(doc[k])) return false;
      } else if (v === null) {
        if (doc[k] !== null && doc[k] !== undefined) return false;
      } else if (doc[k] !== v) {
        return false;
      }
    }
    return true;
  };

  const wrapDoc = (row) => {
    const proxy = Object.assign({}, row);
    proxy.save = async () => {
      const idx = rows.findIndex((r) => r.id === proxy.id && r.userEmail === proxy.userEmail);
      const copy = { ...proxy };
      delete copy.save;
      if (idx >= 0) rows[idx] = copy;
      else rows.push(copy);
      return proxy;
    };
    return proxy;
  };

  return {
    rows,
    find(query) {
      const matched = rows.filter((r) => matches(r, query)).map((r) => wrapDoc(r));
      const chain = {
        sort() { return chain; },
        limit(n) { matched.splice(n); return chain; },
        lean: async () => matched.map((m) => { const c = { ...m }; delete c.save; return c; }),
        then(resolve, reject) {
          return Promise.resolve(matched).then(resolve, reject);
        }
      };
      return chain;
    },
    findOne(query) {
      const found = rows.find((r) => matches(r, query));
      const doc = found ? wrapDoc(found) : null;
      const chain = {
        lean: async () => {
          if (!doc) return null;
          const c = { ...doc };
          delete c.save;
          return c;
        },
        then(resolve, reject) {
          return Promise.resolve(doc).then(resolve, reject);
        }
      };
      return chain;
    },
    findOneAndUpdate(filter, update, opts = {}) {
      let idx = rows.findIndex((r) => matches(r, filter));
      if (idx < 0 && opts.upsert) {
        rows.push({ ...filter, deletedAt: null });
        idx = rows.length - 1;
      }
      if (idx >= 0 && update && update.$set) {
        Object.assign(rows[idx], update.$set);
      }
      const resDoc = idx >= 0 ? { ...rows[idx] } : null;
      return {
        lean: async () => resDoc,
        then(resolve, reject) {
          return Promise.resolve(resDoc).then(resolve, reject);
        }
      };
    },
    async updateOne(filter, update) {
      const idx = rows.findIndex((r) => matches(r, filter));
      if (idx >= 0 && update && update.$inc) {
        for (const [k, delta] of Object.entries(update.$inc)) {
          rows[idx][k] = (rows[idx][k] || 0) + delta;
        }
      }
      return { modifiedCount: idx >= 0 ? 1 : 0 };
    },
    async deleteMany(filter) {
      let deletedCount = 0;
      for (let i = rows.length - 1; i >= 0; i--) {
        if (matches(rows[i], filter)) {
          rows.splice(i, 1);
          deletedCount++;
        }
      }
      return { deletedCount };
    }
  };
}

function makeEmptyStub() {
  return createModelStub([]);
}

function startTestServer() {
  const models = {
    Orchard: createModelStub([
      { id: 'orc-1', userEmail: 'owner@farm.th', name: 'สวนจันทจรูญ', deletedAt: null }
    ]),
    Plot: createModelStub([
      { id: 'plt-1', userEmail: 'owner@farm.th', orchardId: 'orc-1', name: 'หมอนทอง', areaRai: 4, deletedAt: null },
      { id: 'plt-2', userEmail: 'owner@farm.th', orchardId: 'orc-1', name: 'กระดุม', areaRai: 6, deletedAt: null }
    ]),
    Tree: makeEmptyStub(),
    InventoryItem: createModelStub([
      { id: 'inv-a', userEmail: 'owner@farm.th', name: 'อะบาเมกติน', unit: 'ลิตร', doseUnit: 'ซีซี', avgCost: 400, stockQty: 10, phiDays: 14, formulation: 'EC', deletedAt: null },
      { id: 'inv-b', userEmail: 'owner@farm.th', name: 'ไบเฟนทริน', unit: 'ลิตร', doseUnit: 'ซีซี', avgCost: 500, stockQty: 8, phiDays: 7, formulation: 'EC', deletedAt: null }
    ]),
    StockMovement: makeEmptyStub(),
    SprayLog: makeEmptyStub(),
    IrrigationLog: makeEmptyStub(),
    Worker: makeEmptyStub(),
    WorkLog: makeEmptyStub(),
    Advance: makeEmptyStub(),
    Payroll: makeEmptyStub(),
    Harvest: makeEmptyStub(),
    WeatherReading: makeEmptyStub()
  };
  const FieldLogModel = makeEmptyStub();
  const PlantSurveyModel = makeEmptyStub();
  const AccEntryModel = makeEmptyStub();

  const app = express();
  app.use(express.json());
  app.use('/api', makeErpRouter({
    auth: requireAuth,
    ready: () => true,
    models,
    FieldLogModel,
    PlantSurveyModel,
    AccEntryModel
  }));

  const server = http.createServer(app);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}`, models, FieldLogModel, AccEntryModel });
    });
  });
}

async function api(baseUrl, method, path, token, body) {
  const r = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: r.status, json: await r.json() };
}

test('PUT /api/spray/:id updates spray, reverses & re-deducts stock, syncs ledger and fieldLog', async () => {
  const { server, baseUrl, models, FieldLogModel, AccEntryModel } = await startTestServer();
  const token = issueToken('owner@farm.th');

  try {
    // 1. Commit initial spray: 1000L x 2 tanks, inv-a 200cc/200L => 2L (@400 = 800฿), split 2 plots (320 / 480)
    const createRes = await api(baseUrl, 'POST', '/api/spray/commit', token, {
      id: 'spr-edit-1',
      date: '2026-12-01',
      orchardId: 'orc-1',
      plotIds: ['plt-1', 'plt-2'],
      stage: 'สะสมอาหาร',
      tankSize: 1000,
      tanks: 2,
      ingredients: [{ itemId: 'inv-a', ratePer200L: 200, doseUnit: 'ซีซี' }],
      postToLedger: true,
      note: 'รอบแรก'
    });
    assert.equal(createRes.status, 200);
    assert.equal(createRes.json.spray.totalCost, 800);
    assert.equal(models.InventoryItem.rows.find((x) => x.id === 'inv-a').stockQty, 8);
    assert.equal(AccEntryModel.rows.length, 2);
    assert.equal(FieldLogModel.rows.length, 1);

    // 2. Invalid edit (empty ingredients) returns 400 without touching stock or ledger
    const badRes = await api(baseUrl, 'PUT', '/api/spray/spr-edit-1', token, {
      date: '2026-12-02',
      ingredients: []
    });
    assert.equal(badRes.status, 400);
    assert.equal(models.InventoryItem.rows.find((x) => x.id === 'inv-a').stockQty, 8);

    // 3. Valid edit: 1000L x 5 tanks, replace inv-a with inv-b (100cc/200L => 2.5L @500 = 1250฿) + manual item (100g/200L => 2.5kg @100 = 250฿), single plot plt-1
    const editRes = await api(baseUrl, 'PUT', '/api/spray/spr-edit-1', token, {
      date: '2026-12-05',
      orchardId: 'orc-1',
      plotIds: ['plt-1'],
      stage: 'ระยะตาดอก',
      tankSize: 1000,
      tanks: 5,
      ingredients: [
        { itemId: 'inv-b', ratePer200L: 100, doseUnit: 'ซีซี' },
        { itemId: '', name: '13-0-46', formulation: 'ปุ๋ยเกร็ด/ผง', ratePer200L: 100, doseUnit: 'กรัม', stockUnit: 'กิโลกรัม', unitCost: 100, phiDays: 0 }
      ],
      note: 'แก้เป็น 5 ถัง'
    });
    assert.equal(editRes.status, 200);
    assert.equal(editRes.json.spray.tanks, 5);
    assert.equal(editRes.json.spray.totalWaterLiters, 5000);
    assert.equal(editRes.json.spray.totalCost, 1500);
    assert.equal(editRes.json.spray.stage, 'ระยะตาดอก');
    assert.equal(editRes.json.spray.note, 'แก้เป็น 5 ถัง');
    assert.equal(editRes.json.spray.phiUntil, '2026-12-12');

    // inv-a restored to 10L; inv-b deducted 2.5L => 5.5L; both returned in updatedInventory
    assert.equal(models.InventoryItem.rows.find((x) => x.id === 'inv-a').stockQty, 10);
    assert.equal(models.InventoryItem.rows.find((x) => x.id === 'inv-b').stockQty, 5.5);
    assert.equal(editRes.json.updatedInventory.length, 2);

    // AccEntry replaced with single plot plt-1 (1500฿); FieldLog updated in place (still 1 row)
    assert.equal(AccEntryModel.rows.length, 1);
    assert.equal(AccEntryModel.rows[0].amount, 1500);
    assert.equal(AccEntryModel.rows[0].plotId, 'plt-1');
    assert.equal(FieldLogModel.rows.length, 1);
    assert.equal(FieldLogModel.rows[0].cost, 1500);
    assert.equal(FieldLogModel.rows[0].date, '2026-12-05');
    assert.match(FieldLogModel.rows[0].detail, /5,000 ลิตร/);

    // 4. Delete after edit restores inv-b back to 8L and clears ledger/fieldLog
    const delRes = await api(baseUrl, 'DELETE', '/api/spray/spr-edit-1', token);
    assert.equal(delRes.status, 200);
    assert.equal(models.InventoryItem.rows.find((x) => x.id === 'inv-b').stockQty, 8);
    assert.equal(AccEntryModel.rows.length, 0);
    assert.equal(FieldLogModel.rows.length, 0);
  } finally {
    server.close();
  }
});

test('PUT /api/spray/:id preserves postToLedger=false unless explicitly enabled, and 404s when missing', async () => {
  const { server, baseUrl, AccEntryModel } = await startTestServer();
  const token = issueToken('owner@farm.th');

  try {
    const missing = await api(baseUrl, 'PUT', '/api/spray/not-found', token, {
      ingredients: [{ name: '13-0-46', ratePer200L: 100 }]
    });
    assert.equal(missing.status, 404);

    await api(baseUrl, 'POST', '/api/spray/commit', token, {
      id: 'spr-noledger',
      date: '2026-11-20',
      orchardId: 'orc-1',
      plotIds: [],
      tankSize: 1000,
      tanks: 1,
      ingredients: [{ name: '13-0-46', ratePer200L: 1000, doseUnit: 'กรัม', stockUnit: 'กิโลกรัม', unitCost: 40 }],
      postToLedger: false
    });
    assert.equal(AccEntryModel.rows.length, 0);

    // Omitting postToLedger keeps it off
    const r1 = await api(baseUrl, 'PUT', '/api/spray/spr-noledger', token, {
      date: '2026-11-20',
      orchardId: 'orc-1',
      plotIds: [],
      tankSize: 1000,
      tanks: 5,
      ingredients: [{ name: '13-0-46', ratePer200L: 1000, doseUnit: 'กรัม', stockUnit: 'กิโลกรัม', unitCost: 40 }]
    });
    assert.equal(r1.status, 200);
    assert.equal(r1.json.spray.totalCost, 1000);
    assert.equal(AccEntryModel.rows.length, 0);

    // Explicitly toggling postToLedger=true creates entry, then false removes it
    const r2 = await api(baseUrl, 'PUT', '/api/spray/spr-noledger', token, {
      date: '2026-11-20',
      orchardId: 'orc-1',
      plotIds: [],
      tankSize: 1000,
      tanks: 5,
      ingredients: [{ name: '13-0-46', ratePer200L: 1000, doseUnit: 'กรัม', stockUnit: 'กิโลกรัม', unitCost: 40 }],
      postToLedger: true
    });
    assert.equal(r2.status, 200);
    assert.equal(AccEntryModel.rows.length, 1);
    assert.equal(AccEntryModel.rows[0].amount, 1000);

    const r3 = await api(baseUrl, 'PUT', '/api/spray/spr-noledger', token, {
      date: '2026-11-20',
      orchardId: 'orc-1',
      plotIds: [],
      tankSize: 1000,
      tanks: 5,
      ingredients: [{ name: '13-0-46', ratePer200L: 1000, doseUnit: 'กรัม', stockUnit: 'กิโลกรัม', unitCost: 40 }],
      postToLedger: false
    });
    assert.equal(r3.status, 200);
    assert.equal(AccEntryModel.rows.length, 0);
  } finally {
    server.close();
  }
});

test('Frontend AGRI_DATA.updateSpray syncs online server response and handles offline fallback cleanly', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const { server, baseUrl, models, FieldLogModel, AccEntryModel } = await startTestServer();
  const token = issueToken('owner@farm.th');

  try {
    const store = new Map();
    const accEntries = [];
    const fieldLogs = [];
    const plantSurveys = [];
    let fieldRenderCount = 0;
    let accRenderCount = 0;

    const sandbox = {
      console, setTimeout, clearTimeout, Math, Date, JSON, Promise, Map, Set, Array, Object, String, Number, Boolean, Error,
      encodeURIComponent,
      fetch: global.fetch,
      AbortSignal: global.AbortSignal,
      window: { addEventListener() {} },
      accEntries,
      fieldLogs,
      plantSurveys,
      renderFieldLogs: () => { fieldRenderCount++; },
      renderAccEntries: () => { accRenderCount++; },
      renderAllTables: () => {},
      AGRI_DASHBOARD: { refreshAll() {} },
      AGRI_CALC: require('../public/js/lib/calc.js'),
      AGRI_STORAGE: {
        ls: {
          get: (k) => (store.has(k) ? store.get(k) : null),
          set: (k, v) => store.set(k, String(v))
        },
        getToken: () => token,
        ensureToken: async () => token,
        getTimeoutMs: () => 5000,
        saveDataCache: () => {},
        async authFetch(endpoint, opts = {}) {
          return fetch(`${baseUrl}${endpoint}`, {
            ...opts,
            headers: { ...(opts.headers || {}), Authorization: `Bearer ${token}` }
          });
        },
        async parseResponseSafely(r) {
          const j = await r.json();
          if (!r.ok) {
            const err = new Error(j.message || 'HTTP ' + r.status);
            err.status = r.status;
            throw err;
          }
          return j;
        }
      }
    };
    vm.createContext(sandbox);
    const dataCode = fs.readFileSync(path.join(__dirname, '../public/js/data.js'), 'utf8');
    vm.runInContext(`${dataCode}; this.AGRI_DATA = AGRI_DATA;`, sandbox);
    const AGRI_DATA = sandbox.AGRI_DATA;
    AGRI_DATA.setScope('owner@farm.th');
    await AGRI_DATA.loadWorkspace();

    // Online commit
    const cRes = await AGRI_DATA.commitSpray({
      id: 'spr-fe-1',
      date: '2026-12-10',
      orchardId: 'orc-1',
      plotIds: ['plt-1'],
      stage: 'ระยะมะเขือพวง',
      tankSize: 1000,
      tanks: 1,
      ingredients: [{ itemId: 'inv-a', ratePer200L: 200, doseUnit: 'ซีซี' }],
      postToLedger: true,
      note: 'เริ่มต้น'
    });
    assert.equal(cRes.queued, false);
    assert.equal(AGRI_DATA.state.sprays.length, 1);
    assert.equal(AGRI_DATA.state.inventory.find((x) => x.id === 'inv-a').stockQty, 9);
    assert.equal(fieldLogs.length, 1);
    assert.equal(accEntries.length, 1);

    // Online update via PUT /api/spray/:id
    const uRes = await AGRI_DATA.updateSpray('spr-fe-1', {
      date: '2026-12-12',
      orchardId: 'orc-1',
      plotIds: ['plt-2'],
      stage: 'ขยายพู',
      tankSize: 1000,
      tanks: 5,
      ingredients: [{ itemId: 'inv-b', ratePer200L: 100, doseUnit: 'ซีซี' }],
      postToLedger: false,
      note: 'อัปเดตเป็น 5 ถัง'
    });
    assert.equal(uRes.queued, false);
    assert.equal(AGRI_DATA.state.sprays.length, 1);
    assert.equal(AGRI_DATA.state.sprays[0].tanks, 5);
    assert.equal(AGRI_DATA.state.sprays[0].totalCost, 1250);
    assert.equal(AGRI_DATA.state.inventory.find((x) => x.id === 'inv-a').stockQty, 10);
    assert.equal(AGRI_DATA.state.inventory.find((x) => x.id === 'inv-b').stockQty, 5.5);
    assert.equal(accEntries.length, 0);
    assert.equal(fieldLogs.length, 1);
    assert.equal(fieldLogs[0].cost, 1250);
    assert.equal(fieldLogs[0].plotId, 'plt-2');
    assert.ok(fieldRenderCount >= 2);
    assert.ok(accRenderCount >= 1);

    // Verify backend DB matches
    assert.equal(models.SprayLog.rows.find((x) => x.id === 'spr-fe-1').tanks, 5);
    assert.equal(AccEntryModel.rows.length, 0);
    assert.equal(FieldLogModel.rows.length, 1);
  } finally {
    server.close();
  }
});

test('Frontend operations.js opens spray detail/edit modal and saves changes', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');

  const elements = new Map();
  const makeEl = (id, tag = 'div') => {
    if (elements.has(id)) return elements.get(id);
    const classes = new Set();
    const el = {
      id,
      tagName: tag.toUpperCase(),
      value: '',
      innerHTML: '',
      innerText: '',
      checked: false,
      options: [],
      style: {},
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        toggle: (c, force) => {
          const on = force === undefined ? !classes.has(c) : Boolean(force);
          if (on) classes.add(c); else classes.delete(c);
        },
        contains: (c) => classes.has(c)
      },
      prepend(opt) { this.options.unshift(opt); },
      scrollIntoView() {}
    };
    elements.set(id, el);
    return el;
  };

  for (const id of [
    'ops-spray-history-tbody', 'ops-spray-rows', 'spray-edit-rows', 'spray-detail-modal',
    'spray-detail-view', 'spray-detail-edit-form', 'spray-modal-title', 'spray-modal-meta',
    'spray-detail-kpis', 'spray-detail-note-box', 'spray-detail-ing-list',
    'spray-edit-id', 'spray-edit-date', 'spray-edit-stage', 'spray-edit-orchard',
    'spray-edit-plots-box', 'spray-edit-tank-preset', 'spray-edit-tank-size',
    'spray-edit-tank-count', 'spray-edit-sum-water', 'spray-edit-sum-tank-cost',
    'spray-edit-sum-total', 'spray-edit-sum-phi', 'spray-edit-note', 'spray-edit-post-ledger',
    'spray-edit-save-btn', 'ops-spray-stage', 'ops-spray-orchard', 'ops-spray-plots-box',
    'ops-tank-preset', 'ops-tank-size', 'ops-tank-count', 'ops-spray-date', 'ops-spray-note'
  ]) {
    makeEl(id);
  }
  elements.get('ops-spray-stage').innerHTML = '<option value="ระยะมะเขือพวง">ระยะมะเขือพวง</option><option value="ขยายพู">ขยายพู</option>';
  elements.get('ops-spray-stage').options = [{ value: 'ระยะมะเขือพวง' }, { value: 'ขยายพู' }];
  elements.get('spray-detail-modal').classList.add('hidden');

  const initialSpray = {
    id: 'spr-ui-1',
    date: '2026-12-16',
    orchardId: 'orc-1',
    plotIds: [],
    plotNames: 'สวนจันทจรูญ (ทั้งสวน)',
    stage: 'ระยะมะเขือพวง',
    tankSize: 1000,
    tanks: 5,
    totalWaterLiters: 5000,
    ingredients: [
      {
        itemId: '',
        name: '13-0-46',
        formulation: 'ปุ๋ยเกร็ด/ผง',
        mixOrder: 5,
        mixStepName: 'ธาตุอาหาร',
        ratePer200L: 1500,
        doseUnit: 'กรัม',
        dosePerTank: 7500,
        totalDose: 37500,
        stockUnit: 'กิโลกรัม',
        unitCost: 40,
        cost: 1500,
        phiDays: 0
      }
    ],
    totalCost: 1500,
    costPerTank: 300,
    maxPhiDays: 0,
    phiUntil: '',
    ledgerIds: [],
    note: 'พ่นช่วงเช้า'
  };

  let lastUpdateCall = null;
  const spraysState = [initialSpray];
  const sandbox = {
    console, Date, Math, Array, Object, String, Number, Boolean, Set, Map,
    window: {},
    document: {
      getElementById: (id) => elements.get(id) || null,
      createElement: (tag) => makeEl('_tmp_' + Math.random(), tag),
      querySelectorAll: () => []
    },
    confirm: () => true,
    showToast: () => {},
    renderLucideIcons: () => {},
    formatDateSlashThai: (d) => d,
    getTodayISO: () => '2026-12-17',
    switchView: () => {},
    renderFieldLogs: () => {},
    AGRI_CALC: require('../public/js/lib/calc.js'),
    AGRI_ORCHARDS: {
      esc: (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
      activeOrchards: () => [{ id: 'orc-1', name: 'สวนจันทจรูญ' }],
      plotsOf: () => [{ id: 'plt-1', name: 'หมอนทอง', areaRai: 19.21 }],
      getOrchard: (id) => (id === 'orc-1' ? { id: 'orc-1', name: 'สวนจันทจรูญ' } : null),
      getPlot: () => null,
      orchardLabel: (o) => `${o.name} (ทั้งสวน)`,
      plotLabel: (p) => p?.name || '',
      populateTargetSelect: () => {},
      onChange: () => {},
      newId: (p) => `${p}-1`
    },
    AGRI_DATA: {
      state: { inventory: [], sprays: spraysState, stockMovements: [], irrigations: [] },
      onChange: () => {},
      async updateSpray(id, payload) {
        lastUpdateCall = { id, payload };
        const updated = {
          ...initialSpray,
          ...payload,
          id,
          totalWaterLiters: payload.tankSize * payload.tanks,
          totalCost: 900,
          costPerTank: 300,
          ingredients: payload.ingredients.map((ing) => ({
            ...ing,
            dosePerTank: ing.ratePer200L * (payload.tankSize / 200),
            totalDose: ing.ratePer200L * ((payload.tankSize * payload.tanks) / 200),
            cost: 900
          }))
        };
        spraysState[0] = updated;
        return { success: true, spray: updated, queued: false };
      }
    }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  const opsCode = fs.readFileSync(path.join(__dirname, '../public/js/modules/operations.js'), 'utf8');
  vm.runInContext(opsCode, sandbox);

  // Render spray history & verify eye/pencil/trash buttons exist
  sandbox.refreshOpsAll();
  const tbodyHtml = elements.get('ops-spray-history-tbody').innerHTML;
  assert.match(tbodyHtml, /openSprayDetailModal\('spr-ui-1'\)/);
  assert.match(tbodyHtml, /openSprayDetailModal\('spr-ui-1', true\)/);
  assert.match(tbodyHtml, /removeSprayRecord\('spr-ui-1'\)/);

  // Open detail modal in View Mode
  sandbox.openSprayDetailModal('spr-ui-1');
  assert.equal(elements.get('spray-detail-modal').classList.contains('hidden'), false);
  assert.equal(elements.get('spray-detail-view').classList.contains('hidden'), false);
  assert.equal(elements.get('spray-detail-edit-form').classList.contains('hidden'), true);
  assert.match(elements.get('spray-detail-ing-list').innerHTML, /13-0-46/);
  assert.match(elements.get('spray-detail-note-box').innerHTML, /พ่นช่วงเช้า/);

  // Switch to Edit Mode, change tanks 5 -> 3 and note, and save
  sandbox.switchSprayModalToEdit();
  assert.equal(elements.get('spray-detail-edit-form').classList.contains('hidden'), false);
  elements.get('spray-edit-tank-count').value = '3';
  elements.get('spray-edit-note').value = 'แก้เป็น 3 ถัง';
  await sandbox.saveSprayEditForm({ preventDefault() {} });

  assert.ok(lastUpdateCall);
  assert.equal(lastUpdateCall.id, 'spr-ui-1');
  assert.equal(lastUpdateCall.payload.tanks, 3);
  assert.equal(lastUpdateCall.payload.note, 'แก้เป็น 3 ถัง');
  assert.equal(lastUpdateCall.payload.postToLedger, false);
  assert.equal(elements.get('spray-detail-view').classList.contains('hidden'), false);
  assert.match(elements.get('spray-detail-note-box').innerHTML, /แก้เป็น 3 ถัง/);
});

test('Frontend AGRI_DATA.updateSpray offline fallback queues PUT and updates local state & fieldLogs', async () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');

  const store = new Map();
  const accEntries = [];
  const fieldLogs = [{ id: 'field-spr-off-1', date: '2026-12-01', refType: 'spray', refId: 'spr-off-1', cost: 200 }];
  const plantSurveys = [];

  const sandbox = {
    console, setTimeout, clearTimeout, Math, Date, JSON, Promise, Map, Set, Array, Object, String, Number, Boolean, Error,
    encodeURIComponent,
    fetch: async () => { throw new Error('network down'); },
    AbortSignal: global.AbortSignal,
    window: { addEventListener() {} },
    accEntries,
    fieldLogs,
    plantSurveys,
    renderFieldLogs: () => {},
    renderAccEntries: () => {},
    renderAllTables: () => {},
    AGRI_DASHBOARD: { refreshAll() {} },
    AGRI_CALC: require('../public/js/lib/calc.js'),
    AGRI_STORAGE: {
      ls: {
        get: (k) => (store.has(k) ? store.get(k) : null),
        set: (k, v) => store.set(k, String(v))
      },
      getToken: () => 'tok',
      ensureToken: async () => 'tok',
      getTimeoutMs: () => 5000,
      saveDataCache: () => {},
      async authFetch() { throw new Error('network down'); },
      async parseResponseSafely() { throw new Error('network down'); }
    }
  };
  vm.createContext(sandbox);
  const dataCode = fs.readFileSync(path.join(__dirname, '../public/js/data.js'), 'utf8');
  vm.runInContext(`${dataCode}; this.AGRI_DATA = AGRI_DATA;`, sandbox);
  const AGRI_DATA = sandbox.AGRI_DATA;
  AGRI_DATA.setScope('owner@farm.th');

  // Seed offline state directly via commitSpray offline path
  await AGRI_DATA.save('inventory', { id: 'inv-x', name: 'ยา X', unit: 'ลิตร', doseUnit: 'ซีซี', avgCost: 500, stockQty: 10 });
  const cRes = await AGRI_DATA.commitSpray({
    id: 'spr-off-1',
    date: '2026-12-01',
    orchardId: 'orc-1',
    plotIds: [],
    tankSize: 1000,
    tanks: 1,
    ingredients: [{ itemId: 'inv-x', ratePer200L: 200, doseUnit: 'ซีซี' }],
    postToLedger: false
  });
  assert.equal(cRes.queued, true);
  assert.equal(AGRI_DATA.state.inventory.find((x) => x.id === 'inv-x').stockQty, 9);

  const uRes = await AGRI_DATA.updateSpray('spr-off-1', {
    date: '2026-12-02',
    orchardId: 'orc-1',
    plotIds: [],
    stage: 'ขยายพู',
    tankSize: 1000,
    tanks: 3,
    ingredients: [{ itemId: 'inv-x', ratePer200L: 200, doseUnit: 'ซีซี' }],
    postToLedger: true,
    note: 'แก้ตอนออฟไลน์'
  });
  assert.equal(uRes.queued, true);
  assert.equal(AGRI_DATA.state.inventory.find((x) => x.id === 'inv-x').stockQty, 7);
  assert.equal(AGRI_DATA.state.sprays.find((x) => x.id === 'spr-off-1').tanks, 3);
  assert.equal(accEntries.length, 1);
  assert.equal(accEntries[0].amount, 1500);
  assert.equal(fieldLogs[0].cost, 1500);
});
