const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const mongoose = require('mongoose');

const { issueToken, requireAuth } = require('../lib/auth');
const { normalizeTreeDoc, hydrateTreeRead, syncGisData } = require('../lib/gisSync');
const { makeErpRouter } = require('../routes/erp');

function createModelStub(initialDocs = []) {
  const rows = initialDocs.map((d) => ({ ...d }));

  const matches = (doc, filter) => {
    for (const [k, v] of Object.entries(filter || {})) {
      if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date)) {
        if (Array.isArray(v.$in) && !v.$in.includes(doc[k])) return false;
        if (v.$ne !== undefined && doc[k] === v.$ne) return false;
      } else if (v === null) {
        if (doc[k] !== null && doc[k] !== undefined) return false;
      } else if (doc[k] !== v) {
        return false;
      }
    }
    return true;
  };

  const applyProjection = (doc, proj) => {
    const c = { ...doc };
    delete c.save;
    if (!proj || typeof proj !== 'string') return c;
    const parts = proj.trim().split(/\s+/).filter(Boolean);
    if (parts.every((p) => p.startsWith('-'))) {
      const omit = new Set(parts.map((p) => p.slice(1)));
      for (const k of omit) delete c[k];
      return c;
    }
    const pick = new Set(parts);
    const out = {};
    for (const k of pick) {
      if (c[k] !== undefined) out[k] = c[k];
    }
    return out;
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
    find(query, projection) {
      let matched = rows.filter((r) => matches(r, query)).map((r) => wrapDoc(r));
      const chain = {
        sort(spec) {
          if (spec && typeof spec === 'object') {
            const entries = Object.entries(spec);
            matched.sort((a, b) => {
              for (const [k, dir] of entries) {
                const av = a[k] === true ? 1 : (a[k] === false ? 0 : String(a[k] ?? ''));
                const bv = b[k] === true ? 1 : (b[k] === false ? 0 : String(b[k] ?? ''));
                if (av < bv) return dir < 0 ? 1 : -1;
                if (av > bv) return dir < 0 ? -1 : 1;
              }
              return 0;
            });
          }
          return chain;
        },
        limit(n) { matched.splice(n); return chain; },
        lean: async () => matched.map((m) => applyProjection(m, projection)),
        then(resolve, reject) {
          return Promise.resolve(matched).then(resolve, reject);
        }
      };
      return chain;
    },
    findOne(query, projection) {
      const found = rows.find((r) => matches(r, query));
      const doc = found ? wrapDoc(found) : null;
      const chain = {
        lean: async () => (doc ? applyProjection(doc, projection) : null),
        then(resolve, reject) {
          return Promise.resolve(doc).then(resolve, reject);
        }
      };
      return chain;
    },
    findOneAndUpdate(filter, update, opts = {}) {
      let idx = rows.findIndex((r) => matches(r, filter));
      if (idx < 0 && opts.upsert) {
        rows.push({ ...filter, deletedAt: null, createdAt: new Date().toISOString() });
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
      if (idx >= 0 && update && update.$set) Object.assign(rows[idx], update.$set);
      return { modifiedCount: idx >= 0 ? 1 : 0 };
    },
    async updateMany(filter, update) {
      let modifiedCount = 0;
      for (const r of rows) {
        if (matches(r, filter)) {
          if (update && update.$set) Object.assign(r, update.$set);
          modifiedCount++;
        }
      }
      return { modifiedCount };
    },
    async bulkWrite(ops) {
      for (const op of ops) {
        const { filter, update, upsert } = op.updateOne;
        let idx = rows.findIndex((r) => matches(r, filter));
        if (idx < 0 && upsert) {
          rows.push({ ...filter, deletedAt: null });
          idx = rows.length - 1;
        }
        if (idx >= 0 && update && update.$set) Object.assign(rows[idx], update.$set);
      }
      return { ok: 1 };
    }
  };
}

function makeEmptyStub() {
  return createModelStub([]);
}

function startTestServer() {
  const models = {
    Orchard: createModelStub([{ id: 'orc-1', userEmail: 'owner@farm.th', name: 'สวนจันทจรูญ', deletedAt: null }]),
    Plot: createModelStub([{ id: 'plt-1', userEmail: 'owner@farm.th', orchardId: 'orc-1', name: 'กระดุม', areaRai: 8.64, deletedAt: null }]),
    Tree: createModelStub([
      { id: 'tr-1', userEmail: 'owner@farm.th', orchardId: 'orc-1', plotId: 'plt-1', treeCode: 'ก-001', variety: 'กระดุม', age: 6, photoThumb: '', coverAttachmentId: '', attachmentCount: 0, deletedAt: null },
      { id: 'tr-other', userEmail: 'other@farm.th', orchardId: 'orc-2', plotId: 'plt-2', treeCode: 'X-001', deletedAt: null }
    ]),
    TreeAttachment: makeEmptyStub(),
    InventoryItem: makeEmptyStub(),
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

  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use('/api', makeErpRouter({
    auth: requireAuth,
    ready: () => true,
    models,
    FieldLogModel: makeEmptyStub(),
    PlantSurveyModel: makeEmptyStub(),
    AccEntryModel: makeEmptyStub()
  }));

  const server = http.createServer(app);
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}`, models });
    });
  });
}

async function api(baseUrl, method, pathStr, token, body) {
  const r = await fetch(`${baseUrl}${pathStr}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: r.status, json: await r.json() };
}

const SAMPLE_IMG_DATAURL = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRof';
const SAMPLE_THUMB_1 = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/thumb1==';
const SAMPLE_THUMB_2 = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/thumb2==';
const SAMPLE_PDF_DATAURL = 'data:application/pdf;base64,JVBERi0xLjQK';

test('1) Mongoose Tree & TreeAttachment schemas and gisSync summary protection', async () => {
  const testMongoose = new mongoose.Mongoose();
  const models = require('../models')(testMongoose);
  for (const field of ['photoThumb', 'coverAttachmentId', 'attachmentCount']) {
    assert.ok(models.Tree.schema.paths[field], `TreeSchema missing ${field}`);
  }
  for (const field of ['treeId', 'kind', 'fileName', 'mimeType', 'sizeBytes', 'takenAt', 'caption', 'isCover', 'thumbDataUrl', 'dataUrl']) {
    assert.ok(models.TreeAttachment.schema.paths[field], `TreeAttachmentSchema missing ${field}`);
  }

  // normalizeTreeDoc strips client summary fields so stale GIS sync never overwrites them
  const norm = normalizeTreeDoc({
    id: 'tr-1',
    orchardId: 'orc-1',
    plotId: 'plt-1',
    photoThumb: 'stale',
    coverAttachmentId: 'stale-id',
    attachmentCount: 99
  });
  assert.equal(norm.photoThumb, undefined);
  assert.equal(norm.coverAttachmentId, undefined);
  assert.equal(norm.attachmentCount, undefined);

  const hydrated = hydrateTreeRead({ id: 'tr-1' });
  assert.equal(hydrated.photoThumb, '');
  assert.equal(hydrated.coverAttachmentId, '');
  assert.equal(hydrated.attachmentCount, 0);

  // syncGisData cascade-deletes TreeAttachment when tree is deleted
  const Tree = createModelStub([
    { id: 'tr-1', userEmail: 'owner@farm.th', orchardId: 'orc-1', plotId: 'plt-1', deletedAt: null },
    { id: 'tr-other', userEmail: 'other@farm.th', orchardId: 'orc-2', plotId: 'plt-2', deletedAt: null }
  ]);
  const TreeAttachment = createModelStub([
    { id: 'att-1', userEmail: 'owner@farm.th', treeId: 'tr-1', deletedAt: null },
    { id: 'att-other', userEmail: 'other@farm.th', treeId: 'tr-other', deletedAt: null }
  ]);
  await syncGisData({
    userEmail: 'owner@farm.th',
    Plot: makeEmptyStub(),
    Tree,
    TreeAttachment,
    body: { deletedTreeIds: ['tr-1', 'tr-other'] }
  });
  assert.ok(TreeAttachment.rows.find((x) => x.id === 'att-1').deletedAt);
  assert.equal(TreeAttachment.rows.find((x) => x.id === 'att-other').deletedAt, null);
});

test('2) HTTP attachment CRUD lifecycle: upload image + PDF, omit dataUrl in list, switch cover, promote on delete', async () => {
  const { server, baseUrl, models } = await startTestServer();
  const tokenOwner = issueToken('owner@farm.th');
  const tokenOther = issueToken('other@farm.th');

  try {
    // Upload 1st image -> auto-becomes cover
    const up1 = await api(baseUrl, 'POST', '/api/trees/tr-1/attachments', tokenOwner, {
      id: 'att-img-1',
      fileName: 'leaf1.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 12345,
      takenAt: '2026-12-20',
      caption: 'ใบชุดที่ 1',
      thumbDataUrl: SAMPLE_THUMB_1,
      dataUrl: SAMPLE_IMG_DATAURL
    });
    assert.equal(up1.status, 200);
    assert.equal(up1.json.attachment.isCover, true);
    assert.equal(up1.json.attachment.dataUrl, undefined);
    assert.equal(up1.json.treeSummary.attachmentCount, 1);
    assert.equal(up1.json.treeSummary.coverAttachmentId, 'att-img-1');
    assert.equal(up1.json.treeSummary.photoThumb, SAMPLE_THUMB_1);

    // Upload PDF file -> count becomes 2, cover stays att-img-1
    const upPdf = await api(baseUrl, 'POST', '/api/trees/tr-1/attachments', tokenOwner, {
      id: 'att-pdf-1',
      fileName: 'soil-report.pdf',
      mimeType: 'application/pdf',
      sizeBytes: 45000,
      takenAt: '2026-12-21',
      caption: 'ผลตรวจดิน',
      dataUrl: SAMPLE_PDF_DATAURL
    });
    assert.equal(upPdf.status, 200);
    assert.equal(upPdf.json.attachment.kind, 'file');
    assert.equal(upPdf.json.treeSummary.attachmentCount, 2);
    assert.equal(upPdf.json.treeSummary.coverAttachmentId, 'att-img-1');

    // Upload 2nd image
    const up2 = await api(baseUrl, 'POST', '/api/trees/tr-1/attachments', tokenOwner, {
      id: 'att-img-2',
      fileName: 'flower.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 22222,
      takenAt: '2026-12-21',
      caption: 'ระยะออกดอก',
      thumbDataUrl: SAMPLE_THUMB_2,
      dataUrl: SAMPLE_IMG_DATAURL
    });
    assert.equal(up2.status, 200);
    assert.equal(up2.json.treeSummary.attachmentCount, 3);

    // List omits dataUrl
    const listRes = await api(baseUrl, 'GET', '/api/trees/tr-1/attachments', tokenOwner);
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.data.length, 3);
    listRes.json.data.forEach((item) => assert.equal(item.dataUrl, undefined));

    // Single get includes dataUrl
    const getOne = await api(baseUrl, 'GET', '/api/tree-attachments/att-pdf-1', tokenOwner);
    assert.equal(getOne.status, 200);
    assert.equal(getOne.json.data.dataUrl, SAMPLE_PDF_DATAURL);

    // Other user cannot access owner's tree or attachment
    const crossList = await api(baseUrl, 'GET', '/api/trees/tr-1/attachments', tokenOther);
    assert.equal(crossList.status, 404);
    const crossGet = await api(baseUrl, 'GET', '/api/tree-attachments/att-img-1', tokenOther);
    assert.equal(crossGet.status, 404);

    // PATCH: switch cover to att-img-2 & update caption
    const patchRes = await api(baseUrl, 'PATCH', '/api/tree-attachments/att-img-2', tokenOwner, {
      isCover: true,
      caption: 'ดอกบานเต็มที่'
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.json.treeSummary.coverAttachmentId, 'att-img-2');
    assert.equal(patchRes.json.treeSummary.photoThumb, SAMPLE_THUMB_2);
    assert.equal(patchRes.json.attachment.caption, 'ดอกบานเต็มที่');

    // DELETE cover att-img-2 -> promotes att-img-1 back to cover
    const delRes = await api(baseUrl, 'DELETE', '/api/tree-attachments/att-img-2', tokenOwner);
    assert.equal(delRes.status, 200);
    assert.equal(delRes.json.treeSummary.attachmentCount, 2);
    assert.equal(delRes.json.treeSummary.coverAttachmentId, 'att-img-1');
    assert.equal(delRes.json.treeSummary.photoThumb, SAMPLE_THUMB_1);

    // DELETE last image -> clears photoThumb & coverAttachmentId while PDF stays (count=1)
    const delLastImg = await api(baseUrl, 'DELETE', '/api/tree-attachments/att-img-1', tokenOwner);
    assert.equal(delLastImg.status, 200);
    assert.equal(delLastImg.json.treeSummary.attachmentCount, 1);
    assert.equal(delLastImg.json.treeSummary.coverAttachmentId, '');
    assert.equal(delLastImg.json.treeSummary.photoThumb, '');
    assert.equal(models.Tree.rows.find((x) => x.id === 'tr-1').attachmentCount, 1);
  } finally {
    server.close();
  }
});

test('3) Attachment upload security & validation (blocks SVG/HTML, oversized, bad dataUrl, missing tree)', async () => {
  const { server, baseUrl } = await startTestServer();
  const token = issueToken('owner@farm.th');

  try {
    const svg = await api(baseUrl, 'POST', '/api/trees/tr-1/attachments', token, {
      fileName: 'xss.svg',
      mimeType: 'image/svg+xml',
      dataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4='
    });
    assert.equal(svg.status, 400);

    const html = await api(baseUrl, 'POST', '/api/trees/tr-1/attachments', token, {
      fileName: 'bad.html',
      mimeType: 'text/html',
      dataUrl: 'data:text/html;base64,PGgxPkhlbGxvPC9oMT4='
    });
    assert.equal(html.status, 400);

    const badThumb = await api(baseUrl, 'POST', '/api/trees/tr-1/attachments', token, {
      fileName: 'img.jpg',
      mimeType: 'image/jpeg',
      thumbDataUrl: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=',
      dataUrl: SAMPLE_IMG_DATAURL
    });
    assert.equal(badThumb.status, 400);

    const huge = await api(baseUrl, 'POST', '/api/trees/tr-1/attachments', token, {
      fileName: 'huge.pdf',
      mimeType: 'application/pdf',
      dataUrl: 'data:application/pdf;base64,' + 'A'.repeat(3_900_000)
    });
    assert.equal(huge.status, 400);

    const noTree = await api(baseUrl, 'POST', '/api/trees/tr-missing/attachments', token, {
      fileName: 'leaf.jpg',
      mimeType: 'image/jpeg',
      thumbDataUrl: SAMPLE_THUMB_1,
      dataUrl: SAMPLE_IMG_DATAURL
    });
    assert.equal(noTree.status, 404);
  } finally {
    server.close();
  }
});

test('4) Frontend AGRI_DATA attachment methods & gis.js UI rendering (table thumb + map popup + modal)', async () => {
  const { server, baseUrl } = await startTestServer();
  const token = issueToken('owner@farm.th');

  try {
    const store = new Map();
    const emitted = [];
    const sandbox = {
      console, setTimeout, clearTimeout, Math, Date, JSON, Promise, Map, Set, Array, Object, String, Number, Boolean, Error,
      encodeURIComponent,
      fetch: global.fetch,
      AbortSignal: global.AbortSignal,
      window: { addEventListener() {} },
      accEntries: [],
      fieldLogs: [],
      plantSurveys: [],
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
    AGRI_DATA.onChange((_, reason) => emitted.push(reason));
    AGRI_DATA.setScope('owner@farm.th');
    await AGRI_DATA.loadWorkspace();

    const up = await AGRI_DATA.uploadTreeAttachment('tr-1', {
      id: 'att-fe-1',
      fileName: 'durian.jpg',
      mimeType: 'image/jpeg',
      sizeBytes: 15000,
      takenAt: '2026-12-21',
      caption: 'ต้นสวย',
      thumbDataUrl: SAMPLE_THUMB_1,
      dataUrl: SAMPLE_IMG_DATAURL
    });
    assert.equal(up.treeSummary.attachmentCount, 1);
    assert.equal(AGRI_DATA.state.trees.find((t) => t.id === 'tr-1').photoThumb, SAMPLE_THUMB_1);
    assert.ok(emitted.includes('tree-attachments'));

    const list = await AGRI_DATA.listTreeAttachments('tr-1');
    assert.equal(list.length, 1);
    const full = await AGRI_DATA.getTreeAttachment('att-fe-1');
    assert.equal(full.dataUrl, SAMPLE_IMG_DATAURL);

    // Verify gis.js renders thumbnail column & modal attachment list cleanly
    const elements = new Map();
    const makeEl = (id) => {
      if (elements.has(id)) return elements.get(id);
      const classes = new Set();
      const el = {
        id,
        value: '',
        innerHTML: '',
        innerText: '',
        checked: false,
        disabled: false,
        style: {},
        querySelector: () => null,
        classList: {
          add: (...c) => c.forEach((x) => classes.add(x)),
          remove: (...c) => c.forEach((x) => classes.delete(x)),
          toggle: (c, f) => {
            const on = f === undefined ? !classes.has(c) : Boolean(f);
            if (on) classes.add(c); else classes.delete(c);
          },
          contains: (c) => classes.has(c)
        },
        scrollIntoView() {}
      };
      elements.set(id, el);
      return el;
    };
    for (const id of [
      'gis-tree-tbody', 'gis-tree-count', 'gis-select-all-chk', 'gis-bulk-action-bar',
      'gis-bulk-count', 'gis-select-all-btn-label', 'gis-tree-modal', 'tree-modal-title',
      'tree-edit-id', 'tree-edit-plot', 'tree-edit-code', 'tree-edit-variety',
      'tree-edit-spacing', 'tree-edit-age', 'tree-edit-valve', 'tree-edit-health',
      'tree-edit-stage', 'tree-edit-lat', 'tree-edit-lng', 'tree-edit-note',
      'tree-edit-delete-btn', 'tree-att-date', 'tree-att-caption', 'tree-att-list',
      'tree-att-count-badge', 'gis-filter-scope', 'gis-filter-variety', 'gis-filter-health',
      'gis-filter-stage', 'gis-search-input'
    ]) {
      makeEl(id);
    }

    const gisSandbox = {
      console, Date, Math, Array, Object, String, Number, Boolean, Set, Map, Promise, setTimeout, clearTimeout,
      window: {},
      document: {
        getElementById: (id) => elements.get(id) || null,
        querySelectorAll: () => []
      },
      renderLucideIcons: () => {},
      formatDateSlashThai: (d) => d,
      getTodayISO: () => '2026-12-21',
      showToast: () => {},
      AGRI_CALC: require('../public/js/lib/calc.js'),
      AGRI_DATA,
      AGRI_ORCHARDS: {
        esc: (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
        activeOrchards: () => [{ id: 'orc-1', name: 'สวนจันทจรูญ' }],
        allPlots: () => [{ id: 'plt-1', orchardId: 'orc-1', name: 'กระดุม', areaRai: 8.64, active: true }],
        getOrchard: (id) => (id === 'orc-1' ? { id: 'orc-1', name: 'สวนจันทจรูญ' } : null),
        getPlot: (id) => (id === 'plt-1' ? { id: 'plt-1', orchardId: 'orc-1', name: 'กระดุม', areaRai: 8.64 } : null),
        optionsHTML: () => '<option value="p:plt-1">กระดุม</option>',
        resolve: () => ({ orchardId: 'orc-1', plotId: 'plt-1' }),
        onChange: () => {},
        newId: (p) => `${p}-new`
      }
    };
    gisSandbox.window = gisSandbox;
    vm.createContext(gisSandbox);
    const gisCode = fs.readFileSync(path.join(__dirname, '../public/js/modules/gis.js'), 'utf8');
    vm.runInContext(gisCode, gisSandbox);

    gisSandbox.AGRI_GIS_RENDER_TEST = true;
    AGRI_DATA.emitChange('tree-attachments');
    const tbodyHtml = elements.get('gis-tree-tbody').innerHTML;
    assert.match(tbodyHtml, /tree-thumb-btn/);
    assert.match(tbodyHtml, /openTreeAttachmentViewer\('tr-1'\)/);

    gisSandbox.openTreeEditModal('tr-1');
    await new Promise((r) => setTimeout(r, 40));
    assert.match(elements.get('tree-att-list').innerHTML, /ต้นสวย/);
    assert.equal(elements.get('tree-att-count-badge').innerText, '1 รายการ');
  } finally {
    server.close();
  }
});
