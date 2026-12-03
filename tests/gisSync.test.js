const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const mongoose = require('mongoose');

const { issueToken, requireAuth } = require('../lib/auth');
const { syncGisData, normalizePlotDoc, normalizeTreeDoc } = require('../lib/gisSync');
const { makeErpRouter } = require('../routes/erp');

function createInMemoryCollection(initialDocs = []) {
  const rows = initialDocs.map((d) => ({ ...d }));

  const matches = (doc, filter) => {
    for (const [k, v] of Object.entries(filter || {})) {
      if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
        if (Array.isArray(v.$in)) {
          if (!v.$in.includes(doc[k])) return false;
        }
      } else if (v === null) {
        if (doc[k] !== null && doc[k] !== undefined) return false;
      } else if (doc[k] !== v) {
        return false;
      }
    }
    return true;
  };

  return {
    rows,
    find(query) {
      const matched = rows.filter((r) => matches(r, query)).map((r) => ({ ...r }));
      const chain = {
        sort() { return chain; },
        limit(n) { matched.splice(n); return chain; },
        lean: async () => matched
      };
      return chain;
    },
    async bulkWrite(ops) {
      for (const op of ops) {
        const { filter, update, upsert } = op.updateOne;
        let idx = rows.findIndex((r) => matches(r, filter));
        if (idx < 0 && upsert) {
          const base = { ...filter, deletedAt: null };
          rows.push(base);
          idx = rows.length - 1;
        }
        if (idx >= 0) {
          if (update.$set) Object.assign(rows[idx], update.$set);
          if (update.$unset) {
            for (const key of Object.keys(update.$unset)) delete rows[idx][key];
          }
        }
      }
      return { ok: 1 };
    },
    async updateMany(filter, update) {
      let modifiedCount = 0;
      for (const r of rows) {
        if (matches(r, filter)) {
          if (update.$set) Object.assign(r, update.$set);
          modifiedCount++;
        }
      }
      return { modifiedCount };
    }
  };
}

function makeEmptyModelStub() {
  return {
    find() {
      const chain = {
        sort() { return chain; },
        limit() { return chain; },
        lean: async () => []
      };
      return chain;
    }
  };
}

function startTestServer(Plot, Tree) {
  const app = express();
  app.use(express.json());
  const empty = makeEmptyModelStub();
  app.use('/api', makeErpRouter({
    auth: requireAuth,
    ready: () => true,
    models: {
      Orchard: empty,
      Plot,
      Tree,
      InventoryItem: empty,
      StockMovement: empty,
      SprayLog: empty,
      IrrigationLog: empty,
      Worker: empty,
      WorkLog: empty,
      Advance: empty,
      Payroll: empty,
      Harvest: empty,
      WeatherReading: empty
    },
    FieldLogModel: empty,
    PlantSurveyModel: empty,
    AccEntryModel: empty
  }));
  const server = http.createServer(app);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

test('1) Mongoose Plot and Tree schemas support all required GIS & alias fields', () => {
  const testMongoose = new mongoose.Mongoose();
  const models = require('../models')(testMongoose);
  const plotPaths = models.Plot.schema.paths;
  const treePaths = models.Tree.schema.paths;

  for (const field of ['boundary', 'boundaryGeoJSON', 'coords', 'lat', 'lng']) {
    assert.ok(plotPaths[field], `PlotSchema missing ${field}`);
  }
  for (const field of [
    'treeCode', 'code', 'orchardId', 'plotId', 'lat', 'lng', 'variety',
    'age', 'ageYears', 'plantedDate', 'spacing', 'rowCol', 'valveZone',
    'health', 'status', 'stage', 'note'
  ]) {
    assert.ok(treePaths[field], `TreeSchema missing ${field}`);
  }
});

test('2) Normalizers sync Plot boundary/boundaryGeoJSON and Tree alias fields + GeoJSON Point', () => {
  const poly = { type: 'Polygon', coordinates: [[[102.1, 12.6], [102.11, 12.6], [102.11, 12.61], [102.1, 12.6]]] };
  const p = normalizePlotDoc({ id: 'plt-1', orchardId: 'orc-1', name: ' โซน A ', boundaryGeoJSON: poly, coords: [[12.6, 102.1]], lat: '12.6', lng: '102.1' });
  assert.deepEqual(p.boundary, poly);
  assert.deepEqual(p.boundaryGeoJSON, poly);
  assert.equal(p.name, 'โซน A');
  assert.equal(p.lat, 12.6);
  assert.equal(p.lng, 102.1);

  const t = normalizeTreeDoc({
    id: 'tr-1',
    code: 'A-001',
    orchardId: 'orc-1',
    plotId: 'plt-1',
    lat: 12.605,
    lng: 102.105,
    variety: 'หมอนทอง',
    ageYears: 5,
    plantedDate: '2021-06-01',
    spacing: '8x8',
    rowCol: 'R1-C1',
    valveZone: 'V1',
    status: 'ฟื้นฟู',
    stage: 'สะสมอาหาร',
    note: 'ตรวจแล้ว'
  });
  assert.equal(t.treeCode, 'A-001');
  assert.equal(t.code, 'A-001');
  assert.equal(t.age, 5);
  assert.equal(t.ageYears, 5);
  assert.equal(t.health, 'ฟื้นฟู');
  assert.equal(t.status, 'ฟื้นฟู');
  assert.deepEqual(t.location, { type: 'Point', coordinates: [102.105, 12.605] });

  const tNoCoords = normalizeTreeDoc({ id: 'tr-2', treeCode: 'A-002', orchardId: 'orc-1', plotId: 'plt-1', lat: null, lng: null });
  assert.equal(tNoCoords.location, undefined);
});

test('3) Safe Sync Logic: empty plots/trees arrays NEVER wipe existing MongoDB records without explicit confirmation', async () => {
  const Plot = createInMemoryCollection([
    { id: 'plt-1', userEmail: 'owner@farm.th', orchardId: 'orc-1', name: 'แปลง 1', deletedAt: null },
    { id: 'plt-other', userEmail: 'other@farm.th', orchardId: 'orc-2', name: 'แปลงคนอื่น', deletedAt: null }
  ]);
  const Tree = createInMemoryCollection([
    { id: 'tr-1', userEmail: 'owner@farm.th', orchardId: 'orc-1', plotId: 'plt-1', treeCode: 'T-001', deletedAt: null },
    { id: 'tr-2', userEmail: 'owner@farm.th', orchardId: 'orc-1', plotId: 'plt-1', treeCode: 'T-002', deletedAt: null },
    { id: 'tr-other', userEmail: 'other@farm.th', orchardId: 'orc-2', plotId: 'plt-other', treeCode: 'X-001', deletedAt: null }
  ]);

  // Empty arrays without allowEmpty* and without deleted*Ids => 0 deletions!
  const res1 = await syncGisData({
    userEmail: 'owner@farm.th',
    Plot,
    Tree,
    body: { plots: [], trees: [] }
  });
  assert.equal(res1.success, true);
  assert.equal(res1.upsertedPlots, 0);
  assert.equal(res1.upsertedTrees, 0);
  assert.equal(res1.deletedPlots, 0);
  assert.equal(res1.deletedTrees, 0);
  assert.equal(Plot.rows.filter((r) => r.userEmail === 'owner@farm.th' && !r.deletedAt).length, 1);
  assert.equal(Tree.rows.filter((r) => r.userEmail === 'owner@farm.th' && !r.deletedAt).length, 2);

  // Explicit deletedTreeIds deletes ONLY the listed tree for that owner
  const res2 = await syncGisData({
    userEmail: 'owner@farm.th',
    Plot,
    Tree,
    body: { plots: [], trees: [], deletedTreeIds: ['tr-1', 'tr-other'] }
  });
  assert.equal(res2.deletedTrees, 1);
  assert.ok(Tree.rows.find((r) => r.id === 'tr-1').deletedAt);
  assert.equal(Tree.rows.find((r) => r.id === 'tr-2').deletedAt, null);
  assert.equal(Tree.rows.find((r) => r.id === 'tr-other').deletedAt, null);

  // Explicit allowEmptyTrees: true with trees: [] soft-deletes remaining owner trees (not other owners!)
  const res3 = await syncGisData({
    userEmail: 'owner@farm.th',
    Plot,
    Tree,
    body: { trees: [], allowEmptyTrees: true }
  });
  assert.equal(res3.deletedTrees, 1);
  assert.equal(Tree.rows.filter((r) => r.userEmail === 'owner@farm.th' && !r.deletedAt).length, 0);
  assert.equal(Tree.rows.filter((r) => r.userEmail === 'other@farm.th' && !r.deletedAt).length, 1);
  assert.equal(Plot.rows.filter((r) => r.userEmail === 'owner@farm.th' && !r.deletedAt).length, 1);
});

test('4) HTTP POST /api/erp/gis/sync & GET /api/erp/workspace enforce auth, upsert, and safe delete', async () => {
  const Plot = createInMemoryCollection();
  const Tree = createInMemoryCollection();
  const { server, baseUrl } = await startTestServer(Plot, Tree);

  try {
    const tokenA = issueToken('guest-device0001');
    const tokenB = issueToken('user@example.com');

    // Unauthenticated rejected
    const unauth = await fetch(`${baseUrl}/api/erp/gis/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plots: [], trees: [] })
    });
    assert.equal(unauth.status, 401);

    // Guest A syncs 1 plot + 2 trees
    const syncRes = await fetch(`${baseUrl}/api/erp/gis/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({
        plots: [{
          id: 'plt-g1',
          orchardId: 'orc-g1',
          name: 'แปลงทดลอง',
          boundaryGeoJSON: { type: 'Polygon', coordinates: [[[102.1, 12.6], [102.11, 12.6], [102.11, 12.61], [102.1, 12.6]]] }
        }],
        trees: [
          { id: 'tr-g1', treeCode: 'G-001', orchardId: 'orc-g1', plotId: 'plt-g1', lat: 12.601, lng: 102.101, variety: 'หมอนทอง' },
          { id: 'tr-g2', code: 'G-002', orchardId: 'orc-g1', plotId: 'plt-g1', lat: 12.602, lng: 102.102, ageYears: 4, status: 'ปกติ' }
        ]
      })
    });
    assert.equal(syncRes.status, 200);
    const syncJson = await syncRes.json();
    assert.equal(syncJson.success, true);
    assert.equal(syncJson.upsertedPlots, 1);
    assert.equal(syncJson.upsertedTrees, 2);
    assert.ok(syncJson.syncedAt);

    // Sending empty arrays accidentally does NOT wipe guest A's data
    const emptyRes = await fetch(`${baseUrl}/api/erp/gis/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA}` },
      body: JSON.stringify({ plots: [], trees: [] })
    });
    assert.equal(emptyRes.status, 200);
    const emptyJson = await emptyRes.json();
    assert.equal(emptyJson.deletedPlots, 0);
    assert.equal(emptyJson.deletedTrees, 0);

    // Workspace returns guest A's plot & trees, and does NOT leak to User B
    const wsA = await (await fetch(`${baseUrl}/api/erp/workspace`, { headers: { Authorization: `Bearer ${tokenA}` } })).json();
    assert.equal(wsA.success, true);
    assert.equal(wsA.data.plots.length, 1);
    assert.ok(wsA.data.plots[0].boundary);
    assert.equal(wsA.data.trees.length, 2);
    assert.equal(wsA.data.trees[1].treeCode, 'G-002');

    const wsB = await (await fetch(`${baseUrl}/api/erp/workspace`, { headers: { Authorization: `Bearer ${tokenB}` } })).json();
    assert.equal(wsB.data.plots.length, 0);
    assert.equal(wsB.data.trees.length, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('5) Client AGRI_DATA.loadWorkspace & syncGisToMongo treat MongoDB as Source of Truth and protect against empty wipes', async () => {
  const dataJsCode = fs.readFileSync(path.join(__dirname, '../public/js/data.js'), 'utf-8');
  const memStore = new Map();
  const calls = [];
  let workspaceData = {
    orchards: [{ id: 'orc-1', name: 'สวนหลัก' }],
    plots: [{ id: 'plt-1', orchardId: 'orc-1', name: 'แปลง A' }],
    trees: [{ id: 'tr-1', treeCode: 'A-001', orchardId: 'orc-1', plotId: 'plt-1', lat: 12.6, lng: 102.1 }]
  };
  let online = true;

  const AGRI_STORAGE = {
    ls: {
      get: (k) => (memStore.has(k) ? memStore.get(k) : null),
      set: (k, v) => memStore.set(k, String(v)),
      remove: (k) => memStore.delete(k)
    },
    getToken: () => 'tok-guest',
    ensureToken: async () => 'tok-guest',
    getTimeoutMs: (a) => a,
    authFetch: async (url, opts) => {
      calls.push({ url, method: opts.method, body: opts.body ? JSON.parse(opts.body) : null });
      if (!online) throw new Error('Network offline');
      if (url === '/api/erp/workspace' && opts.method === 'GET') {
        return { ok: true, status: 200, jsonData: { success: true, data: workspaceData } };
      }
      if (url === '/api/erp/gis/sync' && opts.method === 'POST') {
        const b = JSON.parse(opts.body);
        return {
          ok: true,
          status: 200,
          jsonData: {
            success: true,
            upsertedPlots: Array.isArray(b.plots) ? b.plots.length : 0,
            upsertedTrees: Array.isArray(b.trees) ? b.trees.length : 0,
            deletedPlots: Array.isArray(b.deletedPlotIds) ? b.deletedPlotIds.length : 0,
            deletedTrees: Array.isArray(b.deletedTreeIds) ? b.deletedTreeIds.length : 0,
            syncedAt: '2026-12-03T16:30:00.000Z'
          }
        };
      }
      return { ok: false, status: 404, jsonData: { message: 'Not found' } };
    },
    parseResponseSafely: async (r) => r.jsonData
  };

  const sandbox = {
    AGRI_STORAGE,
    AbortSignal: { timeout: () => undefined },
    console,
    Set, Map, Array, Object, String, Number, Boolean, Date, JSON, Promise, Math,
    setTimeout, clearTimeout
  };
  vm.createContext(sandbox);
  vm.runInContext(`${dataJsCode}\nthis.AGRI_DATA = AGRI_DATA;`, sandbox);
  const AGRI_DATA = sandbox.AGRI_DATA;

  // Startup loadWorkspace pulls from /api/erp/workspace without sending any POST wipe
  const wsRes = await AGRI_DATA.loadWorkspace();
  assert.equal(wsRes.offline, false);
  assert.equal(AGRI_DATA.state.plots.length, 1);
  assert.equal(AGRI_DATA.state.trees.length, 1);
  assert.equal(calls.filter((c) => c.method === 'POST').length, 0);

  // Calling syncGisToMongo with empty arrays & allowEmpty*=false does NOT wipe local state
  const safeRes = await AGRI_DATA.syncGisToMongo({ plots: [], trees: [] });
  assert.equal(safeRes.ok, true);
  assert.equal(safeRes.queued, false);
  assert.equal(AGRI_DATA.state.plots.length, 1);
  assert.equal(AGRI_DATA.state.trees.length, 1);

  // Offline syncGisToMongo queues to outbox and flushes cleanly once back online
  online = false;
  const queuedRes = await AGRI_DATA.syncGisToMongo({
    plots: [{ id: 'plt-1', orchardId: 'orc-1', name: 'แปลง A-แก้' }],
    trees: [{ id: 'tr-2', treeCode: 'A-002', orchardId: 'orc-1', plotId: 'plt-1', lat: 12.61, lng: 102.11 }],
    deletedTreeIds: ['tr-1']
  });
  assert.equal(queuedRes.ok, true);
  assert.equal(queuedRes.queued, true);
  assert.equal(AGRI_DATA.pendingCount(), 1);
  assert.equal(AGRI_DATA.state.trees.map((t) => t.id).join(','), 'tr-2');

  online = true;
  const flushed = await AGRI_DATA.flush();
  assert.equal(flushed.sent, 1);
  assert.equal(flushed.left, 0);
});
