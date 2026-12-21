/* ============================================================
   AgriDash Durian Pro - โมดูลแผนที่ดาวเทียม GIS และตารางทะเบียนรายต้น (gis.js)
   รองรับวาดขอบเขตแปลง คำนวณเนื้อที่ ผังระยะปลูกอัตโนมัติ ตารางเชื่อม 2 ทาง และนำเข้า/ส่งออก SW Maps
   ============================================================ */
const AGRI_GIS = (() => {
  const O = AGRI_ORCHARDS;
  const C = AGRI_CALC;
  const $ = (id) => document.getElementById(id);

  const HEALTH_COLORS = {
    'ปกติ': '#10b981',
    'เฝ้าระวังไฟท็อปธอร่า': '#f59e0b',
    'ฟื้นฟู': '#e11d48',
    'ต้นซ่อม': '#3b82f6'
  };
  const VARIETY_COLORS = {
    'หมอนทอง': '#059669',
    'กระดุม': '#d97706',
    'พวงมณี': '#9333ea',
    'ชะนี': '#0284c7',
    'ก้านยาว': '#be123c',
    'มังคุด': '#4f46e5'
  };
  const HEALTH_OPTIONS = ['ปกติ', 'เฝ้าระวังไฟท็อปธอร่า', 'ฟื้นฟู', 'ต้นซ่อม'];
  const STAGE_OPTIONS = ['พักต้น', 'แตกใบอ่อน', 'ใบเพสลาด', 'ใบแก่', 'สะสมอาหาร', 'ออกดอก', 'หางแย้', 'ขยายพู'];
  const VARIETY_OPTIONS = ['หมอนทอง', 'กระดุม', 'พวงมณี', 'ชะนี', 'ก้านยาว', 'มังคุด'];

  let map = null;
  let polygonGroup = null;
  let treeGroup = null;
  let drawControl = null;
  let colorMode = 'health'; // 'health' | 'variety'
  let addPointMode = false;
  let gridBannerActive = false;
  let dragTreeMode = false;
  let manualDrawPts = [];
  let manualDrawPolyline = null;
  let manualDrawMode = false;
  let selectedTreeId = '';
  const selectedTreeIds = new Set();

  const markerById = new Map();
  const polyLayerByPlotId = new Map();
  let activeModalAttachments = [];
  let lightboxState = { treeId: '', images: [], index: 0 };

  let gisDirty = false;
  let gisSyncInFlight = false;
  let workspaceOffline = false;
  let lastSyncedAt = null;
  const pendingDeletedTreeIds = new Set();
  const pendingDeletedPlotIds = new Set();
  let explicitEmptyTreesConfirmed = false;
  let explicitEmptyPlotsConfirmed = false;
  let hasExplicitFilterScope = false;

  const toast = (msg, type) => (typeof showToast === 'function' ? showToast(msg, type || 'success') : alert(msg));

  function formatThaiTimeHHMM(dateInput) {
    const d = dateInput instanceof Date ? dateInput : new Date(dateInput || Date.now());
    if (Number.isNaN(d.getTime())) return '00:00';
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  }

  function updateSaveStatusUI() {
    const buttons = [$('gis-save-cloud-btn'), $('gis-table-save-btn')].filter(Boolean);
    const badges = [$('gis-save-status-badge'), $('gis-table-save-status')].filter(Boolean);

    buttons.forEach((btn) => {
      btn.classList.toggle('loading', gisSyncInFlight);
      btn.disabled = gisSyncInFlight;
    });

    let stateClass = 'is-synced';
    let statusText = '';
    if (gisSyncInFlight) {
      stateClass = 'is-saving';
      statusText = 'กำลังบันทึกลง MongoDB...';
    } else if (gisDirty) {
      stateClass = 'is-dirty';
      statusText = 'ยังไม่บันทึกการเปลี่ยนแปลง';
    } else if (workspaceOffline && !lastSyncedAt) {
      stateClass = 'is-dirty';
      statusText = 'โหมดออฟไลน์ — รอเชื่อมต่อ MongoDB';
    } else {
      stateClass = 'is-synced';
      statusText = `บันทึกลง MongoDB แล้ว (เวลา ${formatThaiTimeHHMM(lastSyncedAt || new Date())} น.)`;
    }

    badges.forEach((badge) => {
      badge.classList.remove('is-synced', 'is-dirty', 'is-saving');
      badge.classList.add(stateClass);
      const textEl = badge.querySelector('.gis-save-text');
      if (textEl) textEl.innerText = statusText;
      else badge.innerText = statusText;
    });
  }

  function markGisDirty() {
    gisDirty = true;
    updateSaveStatusUI();
  }

  function upsertLocalTree(doc) {
    if (!doc || !doc.id) return;
    if (!Array.isArray(AGRI_DATA.state.trees)) AGRI_DATA.state.trees = [];
    const list = AGRI_DATA.state.trees;
    const idx = list.findIndex((x) => x.id === doc.id);
    if (idx >= 0) list[idx] = { ...list[idx], ...doc, deletedAt: null };
    else list.push({ ...doc, deletedAt: null });
    pendingDeletedTreeIds.delete(doc.id);
    explicitEmptyTreesConfirmed = false;
    markGisDirty();
  }

  function upsertLocalTreesBulk(docs) {
    if (!Array.isArray(docs) || !docs.length) return;
    if (!Array.isArray(AGRI_DATA.state.trees)) AGRI_DATA.state.trees = [];
    const list = AGRI_DATA.state.trees;
    const indexById = new Map(list.map((t, i) => [t.id, i]));
    docs.forEach((doc) => {
      if (!doc || !doc.id) return;
      const idx = indexById.get(doc.id);
      if (idx !== undefined) {
        list[idx] = { ...list[idx], ...doc, deletedAt: null };
      } else {
        indexById.set(doc.id, list.length);
        list.push({ ...doc, deletedAt: null });
      }
      pendingDeletedTreeIds.delete(doc.id);
    });
    explicitEmptyTreesConfirmed = false;
    markGisDirty();
  }

  function deleteLocalTreesByIds(ids, { isBulkOrFilterDelete = false } = {}) {
    if (!Array.isArray(ids) || !ids.length) return;
    const idSet = new Set(ids.map(String));
    AGRI_DATA.state.trees = (AGRI_DATA.state.trees || []).filter((t) => !idSet.has(String(t.id)));
    idSet.forEach((id) => pendingDeletedTreeIds.add(id));
    const remainingActive = (AGRI_DATA.state.trees || []).filter((t) => t && !t.deletedAt);
    if (isBulkOrFilterDelete && remainingActive.length === 0) {
      explicitEmptyTreesConfirmed = true;
    }
    markGisDirty();
  }

  function updateLocalPlot(updatedPlot) {
    if (!updatedPlot || !updatedPlot.id) return;
    if (!Array.isArray(AGRI_DATA.state.plots)) AGRI_DATA.state.plots = [];
    const list = AGRI_DATA.state.plots;
    const idx = list.findIndex((p) => p.id === updatedPlot.id);
    if (idx >= 0) list[idx] = { ...list[idx], ...updatedPlot };
    else list.push(updatedPlot);
    pendingDeletedPlotIds.delete(updatedPlot.id);
    if (typeof O.syncFromState === 'function') O.syncFromState();
    markGisDirty();
  }

  async function saveGisToMongo() {
    if (gisSyncInFlight) return;
    if (typeof AGRI_DATA === 'undefined' || typeof AGRI_DATA.syncGisToMongo !== 'function') {
      toast('ระบบซิงค์ข้อมูลยังไม่พร้อม กรุณารีเฟรชหน้าจอ', 'error');
      return;
    }

    const activePlots = (AGRI_DATA.state.plots || []).filter((p) => p && !p.deletedAt && !pendingDeletedPlotIds.has(p.id));
    const activeTrees = (AGRI_DATA.state.trees || []).filter((t) => t && !t.deletedAt && !pendingDeletedTreeIds.has(t.id));
    const deletedPlotIds = Array.from(pendingDeletedPlotIds);
    const deletedTreeIds = Array.from(pendingDeletedTreeIds);

    // Safe Sync: NEVER wipe MongoDB with empty arrays unless user explicitly confirmed bulk/filter delete leaving 0 items
    const allowEmptyTrees = Boolean(explicitEmptyTreesConfirmed && activeTrees.length === 0);
    const allowEmptyPlots = Boolean(explicitEmptyPlotsConfirmed && activePlots.length === 0);

    gisSyncInFlight = true;
    updateSaveStatusUI();
    try {
      const res = await AGRI_DATA.syncGisToMongo({
        plots: activePlots,
        trees: activeTrees,
        deletedPlotIds,
        deletedTreeIds,
        allowEmptyTrees,
        allowEmptyPlots
      });

      if (res && res.queued) {
        toast('ขณะนี้อยู่ในโหมดออฟไลน์ — ข้อมูลถูกจัดเก็บคิวเพื่อรอซิงค์เข้า MongoDB อัตโนมัติ', 'warning');
        return;
      }
      if (res && res.ok === false) {
        throw new Error(res.message || 'ซิงค์ข้อมูลไม่สำเร็จ');
      }

      gisDirty = false;
      workspaceOffline = false;
      pendingDeletedTreeIds.clear();
      pendingDeletedPlotIds.clear();
      explicitEmptyTreesConfirmed = false;
      explicitEmptyPlotsConfirmed = false;
      lastSyncedAt = res && res.syncedAt ? new Date(res.syncedAt) : new Date();

      renderMapLayers(false);
      renderTreeTable();
      updateBoundaryInfoBar();
      updateSaveStatusUI();

      toast(`บันทึกข้อมูลแปลงและต้นไม้ลง MongoDB สำเร็จ (เวลา ${formatThaiTimeHHMM(lastSyncedAt)} น.)`);
    } catch (err) {
      toast('บันทึกข้อมูลลง MongoDB ไม่สำเร็จ: ' + (err?.message || err), 'error');
    } finally {
      gisSyncInFlight = false;
      updateSaveStatusUI();
    }
  }

  function ensureMap() {
    const box = $('gis-map-canvas');
    if (!box || typeof L === 'undefined') return null;
    if (map) {
      map.invalidateSize({ animate: false });
      setTimeout(() => map && map.invalidateSize({ animate: false }), 80);
      return map;
    }

    map = L.map(box, { zoomControl: true, maxZoom: 22, preferCanvas: false }).setView([12.6096, 102.1045], 15);
    map.attributionControl?.setPrefix('Leaflet');

    const googleSat = L.tileLayer(
      'https://mt{s}.google.com/vt/lyrs=s&x={x}&y={y}&z={z}',
      { subdomains: ['0', '1', '2', '3'], maxNativeZoom: 20, maxZoom: 22, attribution: 'ภาพถ่ายดาวเทียม © Google' }
    ).addTo(map);

    const googleHybrid = L.tileLayer(
      'https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}',
      { subdomains: ['0', '1', '2', '3'], maxNativeZoom: 20, maxZoom: 22, attribution: 'ภาพดาวเทียม+ชื่อถนน © Google' }
    );

    const esriSat = L.tileLayer(
      'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      { maxNativeZoom: 17, maxZoom: 22, attribution: 'ภาพถ่ายดาวเทียม © Esri, Maxar, Earthstar Geographics' }
    );

    const street = L.tileLayer(
      'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
      { maxNativeZoom: 19, maxZoom: 22, attribution: '© OpenStreetMap' }
    );

    polygonGroup = new L.FeatureGroup().addTo(map);
    treeGroup = new L.FeatureGroup().addTo(map);

    L.control.layers(
      {
        'ภาพถ่ายดาวเทียม (Google ชัดสุด)': googleSat,
        'ดาวเทียม + ชื่อสถานที่ (Google)': googleHybrid,
        'ภาพถ่ายดาวเทียม (Esri)': esriSat,
        'แผนที่ถนน': street
      },
      { 'ขอบเขตแปลงปลูก': polygonGroup, 'หมุดต้นทุเรียน': treeGroup },
      { position: 'topright', collapsed: true }
    ).addTo(map);

    if (L.Control && L.Control.Draw) {
      drawControl = new L.Control.Draw({
        position: 'topleft',
        draw: {
          polygon: { allowIntersection: false, showArea: true, shapeOptions: { color: '#10b981', weight: 3, fillOpacity: 0.18 } },
          polyline: false,
          rectangle: false,
          circle: false,
          circlemarker: false,
          marker: false
        },
        edit: { featureGroup: polygonGroup, remove: false }
      });
      map.addControl(drawControl);

      map.on(L.Draw.Event.CREATED, async (ev) => {
        if (ev.layerType === 'polygon') {
          const gj = ev.layer.toGeoJSON();
          await saveDrawnBoundaryForSelectedPlot(gj.geometry);
        }
      });

      map.on(L.Draw.Event.EDITED, async (ev) => {
        const edits = [];
        ev.layers.eachLayer((layer) => {
          if (layer._agriPlotId) {
            edits.push({ plotId: layer._agriPlotId, geometry: layer.toGeoJSON().geometry });
          }
        });
        for (const item of edits) {
          await savePlotBoundary(item.plotId, item.geometry);
        }
      });
    }

    map.on('click', onMapClick);
    renderMapLayers(true);
    return map;
  }

  function getPlotBoundaryGeoJSON(plot) {
    if (!plot || typeof plot !== 'object') return null;
    if (plot.boundary) return plot.boundary;
    if (plot.boundaryGeoJSON) return plot.boundaryGeoJSON;
    if (Array.isArray(plot.coords) && plot.coords.length >= 3) {
      const ring = plot.coords
        .map((pt) => {
          if (Array.isArray(pt) && pt.length >= 2) return [Number(pt[1]), Number(pt[0])];
          if (pt && typeof pt === 'object' && pt.lat != null && pt.lng != null) return [Number(pt.lng), Number(pt.lat)];
          return null;
        })
        .filter((pt) => pt && Number.isFinite(pt[0]) && Number.isFinite(pt[1]));
      if (ring.length >= 3) {
        if (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1]) {
          ring.push([...ring[0]]);
        }
        return { type: 'Polygon', coordinates: [ring] };
      }
    }
    return null;
  }

  function getTreeLatLng(t) {
    if (!t || t.deletedAt) return null;
    const lat = t.lat != null && t.lat !== '' ? Number(t.lat) : (t.location?.coordinates?.[1] ?? null);
    const lng = t.lng != null && t.lng !== '' ? Number(t.lng) : (t.location?.coordinates?.[0] ?? null);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return [lat, lng];
  }

  function getPlotFocusTarget(plot) {
    if (!plot || typeof L === 'undefined') return null;
    const poly = polyLayerByPlotId.get(plot.id);
    if (poly && poly.getBounds && poly.getBounds().isValid()) {
      return { bounds: poly.getBounds(), zoom: 19 };
    }
    const boundary = getPlotBoundaryGeoJSON(plot);
    if (boundary) {
      try {
        const tmp = L.geoJSON(boundary);
        const b = tmp.getBounds();
        if (b && b.isValid()) return { bounds: b, zoom: 19 };
      } catch (e) {}
    }
    const plotTreePts = (AGRI_DATA.state.trees || [])
      .filter((t) => !t.deletedAt && t.plotId === plot.id)
      .map(getTreeLatLng)
      .filter(Boolean);
    if (plotTreePts.length === 1) {
      return { center: plotTreePts[0], zoom: 18 };
    }
    if (plotTreePts.length > 1) {
      return { bounds: L.latLngBounds(plotTreePts), zoom: 18 };
    }
    const pLat = plot.lat != null && plot.lat !== '' ? Number(plot.lat) : NaN;
    const pLng = plot.lng != null && plot.lng !== '' ? Number(plot.lng) : NaN;
    if (Number.isFinite(pLat) && Number.isFinite(pLng)) {
      return { center: [pLat, pLng], zoom: 17 };
    }
    const orchard = O.getOrchard(plot.orchardId);
    if (orchard) {
      const oLat = orchard.lat != null && orchard.lat !== '' ? Number(orchard.lat) : NaN;
      const oLng = orchard.lng != null && orchard.lng !== '' ? Number(orchard.lng) : NaN;
      if (Number.isFinite(oLat) && Number.isFinite(oLng)) {
        return { center: [oLat, oLng], zoom: 17 };
      }
    }
    return null;
  }

  function getSelectedTargetPlot() {
    const val = $('gis-target-plot')?.value || '';
    if (val.startsWith('p:')) return O.getPlot(val.slice(2));
    const filterVal = $('gis-filter-scope')?.value || 'all';
    if (filterVal.startsWith('p:')) return O.getPlot(filterVal.slice(2));
    return O.allPlots(true)[0] || null;
  }

  async function onMapClick(ev) {
    if (manualDrawMode) {
      manualDrawPts.push([ev.latlng.lat, ev.latlng.lng]);
      if (!manualDrawPolyline) {
        manualDrawPolyline = L.polygon(manualDrawPts, { color: '#10b981', weight: 3, dashArray: '6,4', fillOpacity: 0.2 }).addTo(map);
      } else {
        manualDrawPolyline.setLatLngs(manualDrawPts);
      }
      const statusEl = $('gis-draw-hint');
      if (statusEl) statusEl.innerText = `แตะปักมุมแปลงแล้ว ${manualDrawPts.length} จุด (ต้องมีอย่างน้อย 3 จุด แล้วกดปุ่ม "บันทึกขอบเขตแปลง")`;
      return;
    }

    if (!addPointMode) return;
    const plot = getSelectedTargetPlot();
    if (!plot) {
      toast('กรุณาสร้างและเลือกแปลงเป้าหมายก่อนปักหมุดต้นไม้', 'error');
      return;
    }
    const existingInPlot = (AGRI_DATA.state.trees || []).filter((t) => t.plotId === plot.id);
    const nextNum = existingInPlot.length + 1;
    const prefix = plot.name.slice(0, 4).replace(/\s+/g, '') || 'T';
    const doc = {
      id: O.newId('tr'),
      treeCode: `${prefix}-${String(nextNum).padStart(3, '0')}`,
      orchardId: plot.orchardId,
      plotId: plot.id,
      variety: plot.mainVariety || 'หมอนทอง',
      age: C.num(plot.treeAge) || 0,
      spacing: `${plot.spacingX || 8}x${plot.spacingY || 8}`,
      valveZone: plot.valveCount ? 'วาล์ว 1' : '',
      health: 'ปกติ',
      stage: 'พักต้น',
      lat: Number(ev.latlng.lat.toFixed(6)),
      lng: Number(ev.latlng.lng.toFixed(6)),
      location: { type: 'Point', coordinates: [Number(ev.latlng.lng.toFixed(6)), Number(ev.latlng.lat.toFixed(6))] },
      note: ''
    };
    try {
      upsertLocalTree(doc);
      selectedTreeId = doc.id;
      renderMapLayers(false);
      renderTreeTable();
      toast(`ปักหมุดต้น ${doc.treeCode} ในแปลง "${plot.name}" แล้ว — กด "บันทึกข้อมูลแปลงและต้นไม้" เพื่อบันทึกลง MongoDB`);
    } catch (e) {
      toast('ปักหมุดต้นไม้ไม่สำเร็จ: ' + e.message, 'error');
    }
  }

  // ====== โหมดวาดขอบเขตแปลง (รองรับแตะทีละจุดบนจอมือถือและเมาส์บนคอม) ======
  function startDrawBoundary() {
    ensureMap();
    const plot = getSelectedTargetPlot();
    if (!plot) {
      toast('กรุณาสร้างสวนและเลือกแปลงก่อนวาดขอบเขต', 'error');
      return;
    }
    addPointMode = false;
    updateModeButtons();
    manualDrawMode = true;
    manualDrawPts = [];
    if (manualDrawPolyline && map) { map.removeLayer(manualDrawPolyline); manualDrawPolyline = null; }
    const bar = $('gis-draw-toolbar');
    if (bar) bar.classList.remove('hidden');
    const hint = $('gis-draw-hint');
    if (hint) hint.innerText = `กำลังวาดขอบเขตแปลง "${plot.name}" — แตะปักมุมรอบแปลงบนแผนที่อย่างน้อย 3 จุด`;
    updateEmptyPlotNotice();
  }

  function undoDrawVertex() {
    if (!manualDrawPts.length) return;
    manualDrawPts.pop();
    if (manualDrawPolyline) {
      if (manualDrawPts.length) manualDrawPolyline.setLatLngs(manualDrawPts);
      else { map.removeLayer(manualDrawPolyline); manualDrawPolyline = null; }
    }
    const hint = $('gis-draw-hint');
    if (hint) hint.innerText = `เหลือมุมที่ปัก ${manualDrawPts.length} จุด`;
  }

  async function finishManualDrawBoundary() {
    if (manualDrawPts.length < 3) {
      toast('กรุณาแตะปักมุมรอบแปลงอย่างน้อย 3 จุด', 'error');
      return;
    }
    const ring = manualDrawPts.map(([lat, lng]) => [Number(lng.toFixed(6)), Number(lat.toFixed(6))]);
    ring.push([...ring[0]]);
    const geometry = { type: 'Polygon', coordinates: [ring] };
    cancelManualDrawBoundary();
    await saveDrawnBoundaryForSelectedPlot(geometry);
  }

  function cancelManualDrawBoundary() {
    manualDrawMode = false;
    manualDrawPts = [];
    if (manualDrawPolyline && map) { map.removeLayer(manualDrawPolyline); manualDrawPolyline = null; }
    $('gis-draw-toolbar')?.classList.add('hidden');
    updateEmptyPlotNotice();
  }

  async function saveDrawnBoundaryForSelectedPlot(geometry) {
    const plot = getSelectedTargetPlot();
    if (!plot) {
      toast('กรุณาเลือกแปลงที่จะบันทึกขอบเขต', 'error');
      return;
    }
    await savePlotBoundary(plot.id, geometry);
  }

  async function savePlotBoundary(plotId, geometry) {
    const plot = O.getPlot(plotId);
    if (!plot) return;
    const sqm = C.polygonAreaSqm(geometry);
    const parts = C.sqmToThaiParts(sqm);
    const decRai = C.round2(C.sqmToRai(sqm));
    const updated = {
      ...plot,
      boundary: geometry,
      boundaryGeoJSON: geometry,
      areaRai: decRai,
      areaNgan: parts.ngan,
      areaWah: parts.wah
    };
    try {
      updateLocalPlot(updated);
      renderMapLayers(false);
      updateBoundaryInfoBar();
      toast(`วาดขอบเขตแปลง "${plot.name}" แล้ว เนื้อที่ ${C.formatArea(parts)} (${decRai} ไร่) — กด "บันทึกข้อมูลแปลงและต้นไม้" เพื่อบันทึกลง MongoDB`);
    } catch (e) {
      toast('อัปเดตขอบเขตแปลงไม่สำเร็จ: ' + e.message, 'error');
    }
  }

  async function clearSelectedPlotBoundary() {
    const plot = getSelectedTargetPlot();
    if (!plot || !getPlotBoundaryGeoJSON(plot)) { toast('แปลงนี้ยังไม่มีเส้นขอบเขต', 'warning'); return; }
    if (!confirm(`ต้องการล้างเส้นขอบเขตของแปลง "${plot.name}" ใช่หรือไม่?`)) return;
    updateLocalPlot({ ...plot, boundary: null, boundaryGeoJSON: null, coords: null });
    renderMapLayers(false);
    updateBoundaryInfoBar();
    toast('ล้างเส้นขอบเขตแปลงแล้ว — กด "บันทึกข้อมูลแปลงและต้นไม้" เพื่อบันทึกลง MongoDB');
  }

  function toggleAddPointMode() {
    cancelManualDrawBoundary();
    addPointMode = !addPointMode;
    updateModeButtons();
    updateActivePlotBanner();
    if (addPointMode) toast('โหมดปักหมุดรายต้นเปิดแล้ว — แตะตำแหน่งต้นทุเรียนบนแผนที่ได้เลย');
  }

  function updateEmptyPlotNotice() {
    const notice = $('gis-empty-plot-notice');
    const nameEl = $('gis-empty-plot-name');
    if (!notice || !nameEl) return;
    const scope = $('gis-filter-scope')?.value || 'all';
    const plot = getSelectedTargetPlot();
    const isIsolated = Boolean(plot && scope === ('p:' + plot.id));
    const hasBoundary = plot ? Boolean(getPlotBoundaryGeoJSON(plot)) : false;
    const plotTrees = plot ? (AGRI_DATA.state.trees || []).filter((t) => !t.deletedAt && t.plotId === plot.id).length : 0;
    const shouldShow = isIsolated && !hasBoundary && plotTrees === 0 && !manualDrawMode;
    notice.classList.toggle('hidden', !shouldShow);
    if (!shouldShow) return;
    const orchard = O.getOrchard(plot.orchardId);
    nameEl.innerText = orchard ? `${orchard.name} > ${plot.name}` : plot.name;
    if (typeof renderLucideIcons === 'function') renderLucideIcons(notice);
  }

  function updateActivePlotBanner() {
    const banner = $('gis-active-plot-banner');
    const labelEl = $('gis-active-plot-label');
    if (!banner || !labelEl) return;
    const plot = getSelectedTargetPlot();
    const shouldShow = Boolean(plot && (addPointMode || gridBannerActive));
    banner.classList.toggle('hidden', !shouldShow);
    if (!shouldShow) return;
    const orchard = O.getOrchard(plot.orchardId);
    const fullName = orchard ? `${orchard.name} > ${plot.name}` : plot.name;
    labelEl.innerText = fullName;
    if (typeof renderLucideIcons === 'function') renderLucideIcons(banner);
  }

  function changeGisTargetPlotFromBanner() {
    if (gridBannerActive) {
      gridBannerActive = false;
      $('gis-grid-modal')?.classList.add('hidden');
      updateActivePlotBanner();
    }
    const sel = $('gis-target-plot');
    if (!sel) return;
    sel.scrollIntoView({ behavior: 'smooth', block: 'center' });
    sel.focus();
    sel.classList.remove('gis-select-pulse');
    void sel.offsetWidth;
    sel.classList.add('gis-select-pulse');
    toast('เลือกสวนและแปลงเป้าหมายจากช่องด้านบนได้เลย');
  }

  function toggleDragTreeMode() {
    dragTreeMode = !dragTreeMode;
    updateModeButtons();
    renderMapLayers(false);
    toast(dragTreeMode ? 'เปิดโหมดลากปรับตำแหน่งหมุดแล้ว — ลากหมุดให้ตรงทรงพุ่มจริงได้เลย' : 'ล็อกตำแหน่งหมุดต้นไม้แล้ว');
  }

  function setMarkerColorMode(mode) {
    colorMode = mode === 'variety' ? 'variety' : 'health';
    $('gis-color-health-btn')?.classList.toggle('active', colorMode === 'health');
    $('gis-color-variety-btn')?.classList.toggle('active', colorMode === 'variety');
    renderLegend();
    renderMapLayers(false);
  }

  function updateModeButtons() {
    const addBtn = $('gis-btn-add-point');
    if (addBtn) {
      addBtn.classList.toggle('active', addPointMode);
      const label = addBtn.querySelector('.gis-dock-label');
      if (label) label.innerText = addPointMode ? 'กำลังปักหมุด (แตะหยุด)' : 'ปักหมุดรายต้น';
    }
    const dragBtn = $('gis-btn-drag-tree');
    if (dragBtn) {
      dragBtn.classList.toggle('active', dragTreeMode);
      const iconEl = dragBtn.querySelector('.gis-dock-icon');
      if (iconEl) iconEl.innerHTML = `<i data-lucide="${dragTreeMode ? 'move' : 'lock'}"></i>`;
      const label = dragBtn.querySelector('.gis-dock-label');
      if (label) label.innerText = dragTreeMode ? 'กำลังลากหมุดได้' : 'ลากปรับตำแหน่งหมุด';
      if (typeof renderLucideIcons === 'function') renderLucideIcons();
    }
  }

  function renderLegend() {
    const host = $('gis-map-legend');
    if (!host) return;
    const dict = colorMode === 'variety' ? VARIETY_COLORS : HEALTH_COLORS;
    host.innerHTML = Object.entries(dict)
      .map(([label, col]) => `<span class="gis-legend-chip"><i style="background:${col}"></i>${O.esc(label)}</span>`)
      .join('');
  }

  // ====== วาดเลเยอร์ขอบเขตแปลงและหมุดรายต้นบนแผนที่ ======
  function getFilteredTrees() {
    const scope = $('gis-filter-scope')?.value || 'all';
    const variety = $('gis-filter-variety')?.value || 'all';
    const health = $('gis-filter-health')?.value || 'all';
    const stage = $('gis-filter-stage')?.value || 'all';
    const q = ($('gis-search-input')?.value || '').trim().toLowerCase();

    return (AGRI_DATA.state.trees || []).filter((t) => {
      if (t.deletedAt) return false;
      if (scope.startsWith('o:') && t.orchardId !== scope.slice(2)) return false;
      if (scope.startsWith('p:') && t.plotId !== scope.slice(2)) return false;
      if (variety !== 'all' && t.variety !== variety) return false;
      if (health !== 'all' && t.health !== health) return false;
      if (stage !== 'all' && t.stage !== stage) return false;
      if (q) {
        const hay = `${t.treeCode || ''} ${t.valveZone || ''} ${t.variety || ''} ${t.note || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function colorForTree(t) {
    if (colorMode === 'variety') return VARIETY_COLORS[t.variety] || '#059669';
    return HEALTH_COLORS[t.health] || '#10b981';
  }

  function makeTreeIcon(color, isSelected) {
    const size = isSelected ? 22 : 16;
    const ring = isSelected ? '0 0 0 5px rgba(16,185,129,0.45)' : '0 1px 4px rgba(0,0,0,0.45)';
    return L.divIcon({
      className: 'agri-tree-pin',
      html: `<div style="width:${size}px;height:${size}px;border-radius:50%;background:${color};border:2.5px solid #ffffff;box-shadow:${ring};"></div>`,
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2]
    });
  }

  function renderMapLayers(autoFit = false) {
    if (!map || !polygonGroup || !treeGroup) return;
    polygonGroup.clearLayers();
    treeGroup.clearLayers();
    markerById.clear();
    polyLayerByPlotId.clear();

    const scope = $('gis-filter-scope')?.value || 'all';
    const activeTargetPlot = getSelectedTargetPlot();
    const plots = O.allPlots().filter((p) => {
      if (p.active === false) return false;
      if (scope.startsWith('o:')) return p.orchardId === scope.slice(2);
      if (scope.startsWith('p:')) return p.id === scope.slice(2);
      return true;
    });

    const boundsPts = [];

    // 1. วาดขอบเขตแปลง (Polygon)
    plots.forEach((p) => {
      const boundary = getPlotBoundaryGeoJSON(p);
      if (!boundary) return;
      const isTargetPlot = Boolean(activeTargetPlot && p.id === activeTargetPlot.id);
      try {
        const geoLayer = L.geoJSON(boundary, {
          style: {
            color: p.color || '#10b981',
            weight: isTargetPlot ? 4 : 2.5,
            fillColor: p.color || '#10b981',
            fillOpacity: isTargetPlot ? 0.24 : 0.12
          }
        });
        geoLayer.eachLayer((lyr) => {
          lyr._agriPlotId = p.id;
          const sqm = C.polygonAreaSqm(boundary);
          const areaTxt = C.formatArea(C.sqmToThaiParts(sqm));
          lyr.bindTooltip(`<strong>${O.esc(p.name)}</strong><br>${O.esc(areaTxt)}`, { permanent: false, direction: 'center' });
          polygonGroup.addLayer(lyr);
          polyLayerByPlotId.set(p.id, lyr);
          if (isTargetPlot && lyr.bringToFront) lyr.bringToFront();
          if (lyr.getBounds) {
            const b = lyr.getBounds();
            if (b.isValid()) {
              boundsPts.push(b.getSouthWest(), b.getNorthEast());
            }
          }
        });
      } catch (e) {}
    });

    // 2. วาดหมุดพิกัดรายต้น (Point)
    const trees = getFilteredTrees();
    trees.forEach((t) => {
      const pt = getTreeLatLng(t);
      if (!pt) return;
      const [lat, lng] = pt;

      const isSel = t.id === selectedTreeId;
      const m = L.marker([lat, lng], {
        icon: makeTreeIcon(colorForTree(t), isSel),
        draggable: dragTreeMode
      });
      const plot = O.getPlot(t.plotId);
      const orchard = O.getOrchard(t.orchardId);
      const attCnt = C.num(t.attachmentCount);
      const popupPhotoHtml = t.photoThumb
        ? `<img src="${O.esc(t.photoThumb)}" class="tree-popup-photo" onclick="openTreeAttachmentViewer('${O.esc(t.id)}')" alt="รูปต้น ${O.esc(t.treeCode || '')}" title="คลิกเพื่อดูรูปขนาดเต็ม" />`
        : '';
      const popupAttInfo = attCnt > 0
        ? `<div style="font-size:0.76rem;color:#047857;font-weight:700;margin-top:4px;"><i data-lucide="paperclip"></i> แนบรูป/ไฟล์ ${attCnt} รายการ</div>`
        : '';
      m.bindPopup(`
        <div style="min-width:205px;font-family:'Inter','Noto Sans Thai',sans-serif;line-height:1.5;">
          ${popupPhotoHtml}
          <div style="font-family:'Prompt','Noto Sans Thai',sans-serif;font-weight:700;font-size:0.96rem;color:#065f46;display:flex;align-items:center;gap:5px;"><i data-lucide="tree-deciduous"></i> ${O.esc(t.treeCode || t.id)}</div>
          <div style="font-size:0.8rem;color:#475569;margin-bottom:5px;">${O.esc(orchard ? orchard.name : '')}${plot ? ' › ' + O.esc(plot.name) : ''}</div>
          <div style="font-size:0.82rem;line-height:1.5;">
            <strong>พันธุ์:</strong> ${O.esc(t.variety || '-')}<br>
            <strong>สุขภาพ:</strong> ${O.esc(t.health || 'ปกติ')}<br>
            <strong>ระยะ:</strong> ${O.esc(t.stage || '-')}<br>
            <strong>วาล์วน้ำ:</strong> ${O.esc(t.valveZone || '-')} · อายุ ${C.num(t.age)} ปี
          </div>
          ${popupAttInfo}
          <div style="margin-top:8px;display:flex;gap:6px;">
            <button type="button" class="btn-cta-primary" onclick="openTreeEditModal('${O.esc(t.id)}')" style="flex:1;padding:6px 10px;border-radius:10px;font-size:0.82rem;cursor:pointer;"><i data-lucide="pencil"></i> แก้ไขต้นนี้</button>
            <button type="button" class="btn btn-outline" onclick="openTreeEditModal('${O.esc(t.id)}', true)" style="padding:6px 10px;border-radius:10px;font-size:0.82rem;cursor:pointer;background:#fff;color:#0f172a;border:1px solid #cbd5e1;" title="แนบหรือดูรูป/ไฟล์"><i data-lucide="paperclip"></i></button>
          </div>
        </div>
      `, {
        maxWidth: 255,
        // Handle framing ourselves after Lucide icon expansion so Leaflet's animated pan doesn't stop short
        autoPan: false
      });

      m.on('popupopen', (ev) => {
        if (window.lucide && typeof window.lucide.createIcons === 'function') {
          try { window.lucide.createIcons(); } catch (_) {}
        } else if (typeof renderLucideIcons === 'function') {
          renderLucideIcons();
        }
        const popup = ev && ev.popup;
        frameOpenPopupInMap(popup);
        requestAnimationFrame(() => frameOpenPopupInMap(popup));
        setTimeout(() => frameOpenPopupInMap(popup), 120);
      });
      m.on('click', () => highlightTreeRowFromMap(t.id));
      m.on('dragend', () => {
        const pos = m.getLatLng();
        const newLat = Number(pos.lat.toFixed(6));
        const newLng = Number(pos.lng.toFixed(6));
        upsertLocalTree({
          ...t,
          lat: newLat,
          lng: newLng,
          location: { type: 'Point', coordinates: [newLng, newLat] }
        });
        renderMapLayers(false);
        renderTreeTable();
        toast(`ปรับตำแหน่งต้น ${t.treeCode} แล้ว — กด "บันทึกข้อมูลแปลงและต้นไม้" เพื่อบันทึกลง MongoDB`);
      });

      treeGroup.addLayer(m);
      markerById.set(t.id, m);
      boundsPts.push([lat, lng]);
    });

    if (autoFit) {
      map.invalidateSize({ animate: false });
      if (boundsPts.length === 1) {
        map.setView(boundsPts[0], 18, { animate: false });
      } else if (boundsPts.length > 1) {
        map.fitBounds(L.latLngBounds(boundsPts), { padding: [28, 28], maxZoom: 18, animate: false });
      } else {
        let fallbackTarget = null;
        if (scope.startsWith('p:')) {
          fallbackTarget = getPlotFocusTarget(O.getPlot(scope.slice(2)));
        } else if (scope.startsWith('o:')) {
          const scopeOrc = O.getOrchard(scope.slice(2));
          if (scopeOrc && scopeOrc.lat != null && scopeOrc.lng != null) {
            fallbackTarget = { center: [Number(scopeOrc.lat), Number(scopeOrc.lng)], zoom: 16 };
          }
        }
        if (!fallbackTarget) {
          fallbackTarget = getPlotFocusTarget(activeTargetPlot);
        }
        if (!fallbackTarget) {
          const orc = O.activeOrchards().find((o) => o.lat != null && o.lng != null);
          if (orc) fallbackTarget = { center: [Number(orc.lat), Number(orc.lng)], zoom: 16 };
        }
        if (fallbackTarget) {
          if (fallbackTarget.bounds && fallbackTarget.bounds.isValid()) {
            map.fitBounds(fallbackTarget.bounds, { padding: [28, 28], maxZoom: fallbackTarget.zoom || 18, animate: false });
          } else if (fallbackTarget.center) {
            map.setView(fallbackTarget.center, fallbackTarget.zoom || 16, { animate: false });
          }
        }
      }
    }
    updateBoundaryInfoBar();
    updateEmptyPlotNotice();
  }

  function updateBoundaryInfoBar() {
    const el = $('gis-plot-area-summary');
    if (!el) return;
    const plot = getSelectedTargetPlot();
    if (!plot) {
      el.innerText = 'ยังไม่ได้เลือกแปลง — สร้างสวนและแปลงได้ที่เมนู "สวนและแปลง"';
      return;
    }
    const treeCount = (AGRI_DATA.state.trees || []).filter((t) => !t.deletedAt && t.plotId === plot.id).length;
    const boundary = getPlotBoundaryGeoJSON(plot);
    if (boundary) {
      const sqm = C.polygonAreaSqm(boundary);
      const areaTxt = C.formatArea(C.sqmToThaiParts(sqm));
      el.innerHTML = `<i data-lucide="ruler"></i> แปลง "${O.esc(plot.name)}": วาดขอบเขตแล้ว เนื้อที่ ${O.esc(areaTxt)} · ต้นไม้ในทะเบียน ${treeCount.toLocaleString('th-TH')} ต้น`;
    } else {
      el.innerHTML = `<i data-lucide="ruler"></i> แปลง "${O.esc(plot.name)}": พื้นที่ระบุ ${C.num(plot.areaRai)} ไร่ (ยังไม่ได้วาดเส้นขอบเขตบนแผนที่) · ต้นไม้ในทะเบียน ${treeCount.toLocaleString('th-TH')} ต้น`;
    }
    if (typeof renderLucideIcons === 'function') renderLucideIcons();
  }

  // ====== เชื่อม 2 ทาง: คลิกหมุด → ไฮไลต์แถวในตาราง (ไม่เลื่อนหน้าจอ) / คลิกแถว → ซูมไปหาหมุดบนแผนที่ ======
  function highlightTreeRowFromMap(treeId) {
    selectedTreeId = treeId;
    document.querySelectorAll('#gis-tree-tbody tr').forEach((tr) => {
      tr.classList.toggle('gis-row-selected', tr.dataset.treeId === treeId);
    });
  }

  function frameOpenPopupInMap(popup) {
    if (!map || !popup || (typeof popup.isOpen === 'function' && !popup.isOpen())) return;
    const popupEl = typeof popup.getElement === 'function' ? popup.getElement() : null;
    const mapEl = typeof map.getContainer === 'function' ? map.getContainer() : null;
    if (!popupEl || !mapEl) return;
    const pRect = popupEl.getBoundingClientRect();
    const mRect = mapEl.getBoundingClientRect();
    const pad = 18;
    let panX = 0;
    let panY = 0;
    if (pRect.left < mRect.left + pad) panX = Math.round(pRect.left - (mRect.left + pad));
    else if (pRect.right > mRect.right - pad) panX = Math.round(pRect.right - (mRect.right - pad));
    if (pRect.top < mRect.top + pad) panY = Math.round(pRect.top - (mRect.top + pad));
    else if (pRect.bottom > mRect.bottom - pad) panY = Math.round(pRect.bottom - (mRect.bottom - pad));
    if (panX !== 0 || panY !== 0) {
      const z = map.getZoom();
      const nextCenter = map.unproject(map.project(map.getCenter(), z).add([panX, panY]), z);
      map.stop();
      map.setView(nextCenter, z, { animate: false });
    }
  }

  function focusTreeOnMap(treeId) {
    selectedTreeId = treeId;
    document.querySelectorAll('#gis-tree-tbody tr').forEach((tr) => {
      tr.classList.toggle('gis-row-selected', tr.dataset.treeId === treeId);
    });
    ensureMap();
    const marker = markerById.get(treeId);
    if (marker && map) {
      const ll = marker.getLatLng();
      const wasOpen = typeof marker.isPopupOpen === 'function' && marker.isPopupOpen();
      // Cancel animations and toggle popup so popupopen + frameOpenPopupInMap always re-frame the card
      map.stop();
      map.invalidateSize({ animate: false });
      map.setView(ll, Math.max(map.getZoom(), 19), { animate: false });
      if (wasOpen) marker.closePopup();
      marker.openPopup();
      $('gis-map-canvas')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } else {
      toast('ต้นนี้ยังไม่มีพิกัดบนแผนที่ สามารถกดแก้ไขเพื่อระบุพิกัดได้', 'warning');
    }
  }

  function focusSelectedPlotOnMap() {
    ensureMap();
    const plot = getSelectedTargetPlot();
    if (!plot || !map) return;
    map.invalidateSize({ animate: false });
    const target = getPlotFocusTarget(plot);
    if (!target) return;
    if (target.bounds && target.bounds.isValid()) {
      map.fitBounds(target.bounds, { padding: [28, 28], maxZoom: target.zoom || 19, animate: true });
    } else if (target.center) {
      map.setView(target.center, target.zoom || 17, { animate: true });
    }
  }

  // ====== เครื่องมือสร้างผังระยะปลูกอัตโนมัติ ======
  function openGridGeneratorModal() {
    const plot = getSelectedTargetPlot();
    if (!plot) {
      toast('กรุณาสร้างและเลือกแปลงก่อนสร้างผังระยะปลูก', 'error');
      return;
    }
    if (!getPlotBoundaryGeoJSON(plot)) {
      toast(`กรุณาวาดเส้นขอบเขตของแปลง "${plot.name}" บนแผนที่ก่อน เพื่อให้ระบบวางผังต้นไม้ลงในขอบเขตแปลง`, 'error');
      return;
    }
    gridBannerActive = true;
    updateActivePlotBanner();
    const orchard = O.getOrchard(plot.orchardId);
    $('grid-plot-name').innerText = orchard ? `${orchard.name} > ${plot.name}` : plot.name;
    $('grid-sx').value = plot.spacingX || 8;
    $('grid-sy').value = plot.spacingY || 8;
    $('grid-angle').value = 0;
    $('grid-margin').value = 2;
    $('grid-prefix').value = plot.name.slice(0, 4).replace(/\s+/g, '') || 'T';
    $('grid-variety').value = VARIETY_OPTIONS.includes(plot.mainVariety) ? plot.mainVariety : 'หมอนทอง';
    $('grid-age').value = plot.treeAge || 1;
    $('grid-valve').value = plot.valveCount ? 'วาล์ว 1' : '';
    $('grid-staggered').checked = false;
    $('grid-replace').checked = false;
    previewGridGenerator();
    $('gis-grid-modal')?.classList.remove('hidden');
    if (typeof renderLucideIcons === 'function') renderLucideIcons($('gis-grid-modal'));
  }

  function closeGridGeneratorModal(e) {
    if (e && e.target !== e.currentTarget) return;
    gridBannerActive = false;
    $('gis-grid-modal')?.classList.add('hidden');
    updateActivePlotBanner();
  }

  function previewGridGenerator() {
    const plot = getSelectedTargetPlot();
    const el = $('grid-preview-count');
    const boundary = getPlotBoundaryGeoJSON(plot);
    if (!plot || !boundary || !el) return;
    const pts = C.generateTreeGrid(boundary, {
      spacingX: $('grid-sx')?.value,
      spacingY: $('grid-sy')?.value,
      angleDeg: $('grid-angle')?.value,
      marginMeters: $('grid-margin')?.value,
      staggered: $('grid-staggered')?.checked,
      codePrefix: $('grid-prefix')?.value
    });
    el.innerText = `คำนวณได้ ${pts.length.toLocaleString('th-TH')} ต้น ภายในขอบเขตแปลง (ลากขยับปรับให้ตรงทรงพุ่มจริงภายหลังได้ทุกต้น)`;
  }

  async function executeGridGenerator(e) {
    if (e) e.preventDefault();
    const plot = getSelectedTargetPlot();
    const boundary = getPlotBoundaryGeoJSON(plot);
    if (!plot || !boundary) return;

    const sx = Math.max(2, C.num($('grid-sx')?.value) || 8);
    const sy = Math.max(2, C.num($('grid-sy')?.value) || 8);
    const pts = C.generateTreeGrid(boundary, {
      spacingX: sx,
      spacingY: sy,
      angleDeg: $('grid-angle')?.value,
      marginMeters: $('grid-margin')?.value,
      staggered: $('grid-staggered')?.checked,
      codePrefix: $('grid-prefix')?.value
    });

    if (!pts.length) {
      toast('ไม่พบจุดต้นไม้ในขอบเขต ลองลดระยะเว้นขอบแปลงหรือตรวจสอบขนาดแปลง', 'error');
      return;
    }

    const btn = $('grid-submit-btn');
    if (btn) btn.classList.add('loading');
    try {
      if ($('grid-replace')?.checked) {
        const oldIds = (AGRI_DATA.state.trees || [])
          .filter((t) => !t.deletedAt && t.plotId === plot.id)
          .map((t) => t.id);
        if (oldIds.length) deleteLocalTreesByIds(oldIds, { isBulkOrFilterDelete: false });
      }

      const variety = $('grid-variety')?.value || 'หมอนทอง';
      const age = Math.max(0, C.num($('grid-age')?.value));
      const valveZone = ($('grid-valve')?.value || '').trim();
      const spacingStr = `${sx}x${sy}`;

      const docs = pts.map((pt) => ({
        id: O.newId('tr'),
        treeCode: pt.treeCode,
        orchardId: plot.orchardId,
        plotId: plot.id,
        variety,
        age,
        spacing: spacingStr,
        valveZone,
        health: 'ปกติ',
        stage: 'พักต้น',
        lat: pt.lat,
        lng: pt.lng,
        location: { type: 'Point', coordinates: [pt.lng, pt.lat] },
        note: `แถวที่ ${pt.row} ต้นที่ ${pt.col}`
      }));

      upsertLocalTreesBulk(docs);
      closeGridGeneratorModal();
      renderMapLayers(true);
      renderTreeTable();
      toast(`สร้างผังต้นทุเรียนอัตโนมัติ ${docs.length.toLocaleString('th-TH')} ต้น ลงในแปลง "${plot.name}" แล้ว — กด "บันทึกข้อมูลแปลงและต้นไม้" เพื่อบันทึกลง MongoDB`);
    } catch (err) {
      toast('สร้างผังระยะปลูกไม่สำเร็จ: ' + err.message, 'error');
    } finally {
      if (btn) btn.classList.remove('loading');
    }
  }

  // ====== ตารางข้อมูลเชิงพื้นที่ด้านล่างแผนที่ + การจัดการแบบกลุ่ม ======
  function getShownTrees(treesList) {
    return (treesList || getFilteredTrees()).slice(0, 400);
  }

  function pruneSelectedTrees(filteredTrees) {
    const validIds = new Set((filteredTrees || getFilteredTrees()).map((t) => t.id));
    Array.from(selectedTreeIds).forEach((id) => {
      if (!validIds.has(id)) selectedTreeIds.delete(id);
    });
  }

  function syncBulkSelectionUI(filteredTrees) {
    const allFiltered = filteredTrees || getFilteredTrees();
    const count = selectedTreeIds.size;
    const bar = $('gis-bulk-action-bar');
    const countEl = $('gis-bulk-count');
    if (countEl) countEl.innerText = `เลือกแล้ว ${count.toLocaleString('th-TH')} ต้น`;
    if (bar) {
      bar.classList.toggle('hidden', count === 0);
      if (count > 0 && typeof renderLucideIcons === 'function') renderLucideIcons(bar);
    }

    const selectAllChk = $('gis-select-all-chk');
    const selectAllBtnLabel = $('gis-select-all-btn-label');
    const checkedCount = allFiltered.filter((t) => selectedTreeIds.has(t.id)).length;
    const allChecked = allFiltered.length > 0 && checkedCount === allFiltered.length;
    if (selectAllChk) {
      selectAllChk.checked = allChecked;
      selectAllChk.indeterminate = checkedCount > 0 && !allChecked;
      selectAllChk.disabled = allFiltered.length === 0;
    }
    if (selectAllBtnLabel) {
      selectAllBtnLabel.innerText = allChecked && allFiltered.length > 0 ? 'ยกเลิกเลือกทั้งหมด' : 'เลือกทั้งหมด';
    }
  }

  function toggleSelectGisTree(treeId, checked) {
    if (checked) selectedTreeIds.add(treeId);
    else selectedTreeIds.delete(treeId);
    const row = Array.from(document.querySelectorAll('#gis-tree-tbody tr')).find((tr) => tr.dataset.treeId === treeId);
    if (row) row.classList.toggle('gis-row-checked', Boolean(checked));
    syncBulkSelectionUI();
  }

  function toggleSelectAllGisTrees(checked) {
    const trees = getFilteredTrees();
    if (checked) trees.forEach((t) => selectedTreeIds.add(t.id));
    else trees.forEach((t) => selectedTreeIds.delete(t.id));
    renderTreeTable();
  }

  function toggleSelectAllGisTreesFromButton() {
    const trees = getFilteredTrees();
    if (!trees.length) { toast('ไม่มีรายการต้นไม้ตามตัวกรอง', 'warning'); return; }
    const allChecked = trees.every((t) => selectedTreeIds.has(t.id));
    toggleSelectAllGisTrees(!allChecked);
  }

  function clearGisTreeSelection() {
    selectedTreeIds.clear();
    renderTreeTable();
  }

  function renderTreePhotoCell(t) {
    const tid = O.esc(t.id);
    const cnt = C.num(t.attachmentCount);
    if (t.photoThumb) {
      return `<button type="button" class="tree-thumb-btn" onclick="openTreeAttachmentViewer('${tid}')" title="ดูรูป / ไฟล์แนบ (${cnt || 1} รายการ)"><img src="${O.esc(t.photoThumb)}" alt="รูปต้น ${O.esc(t.treeCode || '')}" />${cnt > 1 ? `<span class="tree-thumb-badge">+${cnt - 1}</span>` : ''}</button>`;
    }
    if (cnt > 0) {
      return `<button type="button" class="tree-att-pill" onclick="openTreeEditModal('${tid}', true)" title="เปิดดูไฟล์แนบ (${cnt} รายการ)"><i data-lucide="paperclip"></i> ${cnt}</button>`;
    }
    return `<button type="button" class="tree-att-add-btn" onclick="openTreeEditModal('${tid}', true)" title="แนบรูปภาพหรือไฟล์"><i data-lucide="camera"></i></button>`;
  }

  function renderTreeTable() {
    const tbody = $('gis-tree-tbody');
    if (!tbody) return;
    const trees = getFilteredTrees();
    pruneSelectedTrees(trees);

    const countEl = $('gis-tree-count');
    if (countEl) countEl.innerText = `${trees.length.toLocaleString('th-TH')} ต้น`;

    if (!trees.length) {
      tbody.innerHTML = `<tr><td colspan="12" style="text-align:center;padding:26px;color:var(--slate-500);font-weight:600;">ยังไม่มีรายการต้นไม้ตามเงื่อนไขที่เลือก — วาดขอบเขตแปลงแล้วกด "สร้างผังระยะปลูกอัตโนมัติ" หรือกด "ปักหมุดรายต้น" บนแผนที่</td></tr>`;
      syncBulkSelectionUI([]);
      return;
    }

    // แสดงสูงสุด 400 แถวต่อหน้าเพื่อความลื่นไหลบนมือถือ
    const shown = getShownTrees(trees);
    tbody.innerHTML = shown.map((t) => {
      const orchard = O.getOrchard(t.orchardId);
      const plot = O.getPlot(t.plotId);
      const hCol = HEALTH_COLORS[t.health] || '#10b981';
      const isSel = t.id === selectedTreeId;
      const isChecked = selectedTreeIds.has(t.id);
      return `
        <tr data-tree-id="${O.esc(t.id)}" class="${isSel ? 'gis-row-selected' : ''} ${isChecked ? 'gis-row-checked' : ''}" style="cursor:pointer;" onclick="focusTreeOnMap('${O.esc(t.id)}')">
          <td data-label="เลือก" class="gis-chk-cell" onclick="event.stopPropagation();">
            <input type="checkbox" class="gis-tree-chk" ${isChecked ? 'checked' : ''} aria-label="เลือกต้น ${O.esc(t.treeCode || t.id)}" onchange="toggleSelectGisTree('${O.esc(t.id)}', this.checked)" />
          </td>
          <td data-label="รหัสต้น"><strong>${O.esc(t.treeCode || '-')}</strong></td>
          <td data-label="สวน">${O.esc(orchard ? orchard.name : '-')}</td>
          <td data-label="แปลง">${O.esc(plot ? plot.name : '-')}</td>
          <td data-label="สายพันธุ์">${O.esc(t.variety || '-')}</td>
          <td data-label="ระยะปลูก">${O.esc(t.spacing || '-')} ม.</td>
          <td data-label="อายุต้น">${C.num(t.age)} ปี</td>
          <td data-label="โซนวาล์วน้ำ">${O.esc(t.valveZone || '-')}</td>
          <td data-label="สุขภาพต้น"><span class="gis-health-pill" style="background:${hCol}1a;color:${hCol};border:1px solid ${hCol}55;">${O.esc(t.health || 'ปกติ')}</span></td>
          <td data-label="ระยะพัฒนาการ"><span class="badge-op">${O.esc(t.stage || '-')}</span></td>
          <td data-label="รูป / ไฟล์" style="text-align:center;" onclick="event.stopPropagation();">${renderTreePhotoCell(t)}</td>
          <td data-label="จัดการ" onclick="event.stopPropagation();" style="white-space:nowrap;">
            <button type="button" class="btn-icon" title="แก้ไข / ย้ายแปลง" onclick="openTreeEditModal('${O.esc(t.id)}')"><i data-lucide="pencil"></i></button>
            <button type="button" class="btn-icon danger" title="ลบต้นนี้" onclick="deleteSingleTree('${O.esc(t.id)}')"><i data-lucide="trash-2"></i></button>
          </td>
        </tr>
      `;
    }).join('');
    syncBulkSelectionUI(trees);
    if (typeof renderLucideIcons === 'function') renderLucideIcons();
  }

  function formatFileBytes(bytes) {
    const n = C.num(bytes);
    if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    if (n >= 1024) return `${Math.round(n / 1024)} KB`;
    return `${n} B`;
  }

  function readFileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error(`ไม่สามารถอ่านไฟล์ ${file.name}`));
      reader.readAsDataURL(file);
    });
  }

  function loadImageFromFile(file) {
    return new Promise((resolve, reject) => {
      const url = typeof URL !== 'undefined' && URL.createObjectURL ? URL.createObjectURL(file) : '';
      const img = new Image();
      img.onload = () => {
        if (url && URL.revokeObjectURL) URL.revokeObjectURL(url);
        resolve(img);
      };
      img.onerror = async () => {
        if (url && URL.revokeObjectURL) URL.revokeObjectURL(url);
        try {
          const fallbackUrl = await readFileAsDataUrl(file);
          const img2 = new Image();
          img2.onload = () => resolve(img2);
          img2.onerror = () => reject(new Error(`ไม่สามารถประมวลผลรูปภาพ ${file.name}`));
          img2.src = fallbackUrl;
        } catch (err) {
          reject(err);
        }
      };
      if (url) img.src = url;
      else readFileAsDataUrl(file).then((u) => { img.src = u; }).catch(reject);
    });
  }

  function drawResizedCanvas(img, maxDim, quality = 0.82) {
    const w = img.naturalWidth || img.width || 1;
    const h = img.naturalHeight || img.height || 1;
    const scale = Math.min(1, maxDim / Math.max(w, h));
    const cw = Math.max(1, Math.round(w * scale));
    const ch = Math.max(1, Math.round(h * scale));
    const canvas = document.createElement('canvas');
    canvas.width = cw;
    canvas.height = ch;
    const ctx = canvas.getContext('2d');
    ctx.drawImage(img, 0, 0, cw, ch);
    return canvas.toDataURL('image/jpeg', quality);
  }

  async function prepareTreeAttachmentPayload(file, { takenAt, caption }) {
    const mime = String(file.type || 'application/octet-stream').toLowerCase();
    const blocked = new Set(['image/svg+xml', 'text/html', 'application/xhtml+xml', 'application/javascript', 'text/javascript']);
    if (blocked.has(mime)) {
      throw new Error(`ไม่อนุญาตให้อัปโหลดไฟล์ชนิด ${mime}`);
    }
    if (mime.startsWith('image/')) {
      const img = await loadImageFromFile(file);
      let dataUrl = drawResizedCanvas(img, 1280, 0.82);
      if (dataUrl.length > 3_600_000) {
        dataUrl = drawResizedCanvas(img, 960, 0.68);
      }
      if (dataUrl.length > 3_800_000) {
        throw new Error(`รูปภาพ ${file.name} มีขนาดใหญ่เกินไปหลังบีบอัด`);
      }
      const thumbDataUrl = drawResizedCanvas(img, 140, 0.74);
      return {
        fileName: file.name,
        mimeType: 'image/jpeg',
        sizeBytes: Math.round((dataUrl.length * 3) / 4),
        takenAt,
        caption,
        thumbDataUrl,
        dataUrl
      };
    }

    const maxRawBytes = 2.5 * 1024 * 1024;
    if (file.size > maxRawBytes) {
      throw new Error(`ไฟล์ "${file.name}" มีขนาดเกิน 2.5 MB (${formatFileBytes(file.size)})`);
    }
    const dataUrl = await readFileAsDataUrl(file);
    return {
      fileName: file.name,
      mimeType: mime || 'application/octet-stream',
      sizeBytes: file.size || Math.round((dataUrl.length * 3) / 4),
      takenAt,
      caption,
      thumbDataUrl: '',
      dataUrl
    };
  }

  function renderTreeModalAttachments() {
    const host = $('tree-att-list');
    const badge = $('tree-att-count-badge');
    if (badge) badge.innerText = `${activeModalAttachments.length.toLocaleString('th-TH')} รายการ`;
    if (!host) return;

    if (!activeModalAttachments.length) {
      host.innerHTML = `<div style="padding:8px 0;color:var(--text-muted);">ยังไม่มีรูปภาพหรือไฟล์แนบสำหรับต้นนี้</div>`;
      return;
    }

    const imgs = activeModalAttachments.filter((a) => a.kind === 'image');
    const files = activeModalAttachments.filter((a) => a.kind !== 'image');

    const imgHtml = imgs.length ? `
      <div class="tree-att-gallery">
        ${imgs.map((a) => {
          const aid = O.esc(a.id);
          const dateTxt = a.takenAt && typeof formatDateSlashThai === 'function' ? formatDateSlashThai(a.takenAt) : (a.takenAt || '');
          return `
            <div class="tree-att-card">
              <div class="tree-att-card-img-wrap" onclick="openTreeAttachmentViewer('${O.esc(a.treeId)}', '${aid}')" title="คลิกเพื่อดูภาพขนาดเต็ม">
                <img src="${O.esc(a.thumbDataUrl || '')}" alt="${O.esc(a.fileName)}" />
                ${a.isCover ? `<span class="tree-att-cover-tag">รูปหลัก</span>` : ''}
              </div>
              <div class="tree-att-card-body">
                <div style="font-weight:700;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${O.esc(a.caption || a.fileName)}">${O.esc(a.caption || a.fileName)}</div>
                <div style="color:var(--text-muted);font-size:0.7rem;">${O.esc(dateTxt)}${dateTxt ? ' · ' : ''}${formatFileBytes(a.sizeBytes)}</div>
                <div class="tree-att-card-actions">
                  ${!a.isCover ? `<button type="button" class="tree-att-mini-btn" onclick="setTreeAttachmentAsCover('${aid}')" title="ตั้งเป็นรูปหลัก"><i data-lucide="star"></i> รูปหลัก</button>` : ''}
                  <button type="button" class="tree-att-mini-btn" onclick="editTreeAttachmentCaption('${aid}')" title="แก้คำอธิบาย"><i data-lucide="pencil"></i></button>
                  <button type="button" class="tree-att-mini-btn danger" onclick="deleteTreeAttachmentItem('${aid}')" title="ลบไฟล์นี้"><i data-lucide="trash-2"></i></button>
                </div>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    ` : '';

    const fileHtml = files.length ? `
      <div class="tree-att-file-list">
        ${files.map((a) => {
          const aid = O.esc(a.id);
          const dateTxt = a.takenAt && typeof formatDateSlashThai === 'function' ? formatDateSlashThai(a.takenAt) : (a.takenAt || '');
          return `
            <div class="tree-att-file-row">
              <div style="min-width:0;flex:1;">
                <div style="font-weight:700;color:var(--text-primary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;"><i data-lucide="file-text"></i> ${O.esc(a.fileName)}</div>
                <div style="font-size:0.74rem;color:var(--text-muted);">${O.esc(a.caption || 'ไม่มีคำอธิบาย')}${dateTxt ? ` · ${O.esc(dateTxt)}` : ''} · ${formatFileBytes(a.sizeBytes)}</div>
              </div>
              <div style="display:flex;gap:4px;flex-shrink:0;">
                <button type="button" class="btn-icon" onclick="openTreeAttachmentFile('${aid}')" title="เปิด / ดาวน์โหลดไฟล์"><i data-lucide="download"></i></button>
                <button type="button" class="btn-icon" onclick="editTreeAttachmentCaption('${aid}')" title="แก้คำอธิบาย"><i data-lucide="pencil"></i></button>
                <button type="button" class="btn-icon danger" onclick="deleteTreeAttachmentItem('${aid}')" title="ลบไฟล์"><i data-lucide="trash-2"></i></button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    ` : '';

    host.innerHTML = imgHtml + fileHtml;
    if (typeof renderLucideIcons === 'function') renderLucideIcons(host);
  }

  async function loadTreeAttachmentsForModal(treeId) {
    const host = $('tree-att-list');
    if (host) host.innerHTML = `<div style="padding:8px 0;color:var(--text-muted);">กำลังโหลดรูปและไฟล์แนบ...</div>`;
    try {
      activeModalAttachments = await AGRI_DATA.listTreeAttachments(treeId);
      renderTreeModalAttachments();
    } catch (e) {
      if (host) host.innerHTML = `<div style="padding:8px 0;color:var(--text-expense);">โหลดไฟล์แนบไม่สำเร็จ: ${O.esc(e.message || e)}</div>`;
    }
  }

  function buildTreeDocFromEditModal() {
    const plotVal = $('tree-edit-plot')?.value || '';
    const resolved = O.resolve(plotVal);
    if (!resolved.plotId) {
      toast('กรุณาเลือกแปลงของต้นไม้', 'error');
      return null;
    }
    const id = $('tree-edit-id')?.value || O.newId('tr');
    const existing = (AGRI_DATA.state.trees || []).find((x) => x.id === id);
    const latStr = ($('tree-edit-lat')?.value || '').trim();
    const lngStr = ($('tree-edit-lng')?.value || '').trim();
    const lat = latStr !== '' ? parseFloat(latStr) : null;
    const lng = lngStr !== '' ? parseFloat(lngStr) : null;

    return {
      ...(existing || {}),
      id,
      treeCode: ($('tree-edit-code')?.value || '').trim() || id,
      orchardId: resolved.orchardId,
      plotId: resolved.plotId,
      variety: ($('tree-edit-variety')?.value || 'หมอนทอง').trim(),
      spacing: ($('tree-edit-spacing')?.value || '8x8').trim(),
      age: Math.max(0, C.num($('tree-edit-age')?.value)),
      valveZone: ($('tree-edit-valve')?.value || '').trim(),
      health: $('tree-edit-health')?.value || 'ปกติ',
      stage: $('tree-edit-stage')?.value || 'พักต้น',
      lat: Number.isFinite(lat) ? lat : null,
      lng: Number.isFinite(lng) ? lng : null,
      location: Number.isFinite(lat) && Number.isFinite(lng) ? { type: 'Point', coordinates: [lng, lat] } : undefined,
      note: ($('tree-edit-note')?.value || '').trim()
    };
  }

  async function ensureTreePersistedForAttachment() {
    const doc = buildTreeDocFromEditModal();
    if (!doc) return '';
    const isNew = !$('tree-edit-id')?.value;
    if (isNew) {
      $('tree-edit-id').value = doc.id;
      upsertLocalTree(doc);
      $('tree-edit-delete-btn')?.classList.remove('hidden');
      renderMapLayers(false);
      renderTreeTable();
    }
    await AGRI_DATA.save('trees', doc);
    return doc.id;
  }

  function triggerTreeAttachmentPicker() {
    const inp = $('tree-att-file-input');
    if (inp) {
      inp.value = '';
      inp.click();
    }
  }

  async function handleTreeAttachmentSelect(event) {
    const files = Array.from(event?.target?.files || []);
    if (!files.length) return;
    const btn = $('tree-att-upload-btn');
    if (btn) { btn.disabled = true; btn.classList.add('loading'); }
    try {
      let treeId = ($('tree-edit-id')?.value || '').trim();
      if (!treeId) {
        treeId = await ensureTreePersistedForAttachment();
      }
      if (!treeId) return;

      const takenAt = $('tree-att-date')?.value || (typeof getTodayISO === 'function' ? getTodayISO() : new Date().toISOString().slice(0, 10));
      const caption = ($('tree-att-caption')?.value || '').trim();
      let uploaded = 0;

      for (const file of files) {
        const payload = await prepareTreeAttachmentPayload(file, { takenAt, caption });
        try {
          await AGRI_DATA.uploadTreeAttachment(treeId, payload);
        } catch (err) {
          if (err && err.status === 404) {
            await ensureTreePersistedForAttachment();
            await AGRI_DATA.uploadTreeAttachment(treeId, payload);
          } else {
            throw err;
          }
        }
        uploaded++;
      }

      if ($('tree-att-caption')) $('tree-att-caption').value = '';
      await loadTreeAttachmentsForModal(treeId);
      toast(`แนบไฟล์/รูปภาพสำเร็จ ${uploaded} รายการ`);
    } catch (err) {
      toast(err?.message || 'อัปโหลดไฟล์ไม่สำเร็จ', 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.classList.remove('loading'); }
    }
  }

  async function setTreeAttachmentAsCover(attId) {
    try {
      await AGRI_DATA.updateTreeAttachment(attId, { isCover: true });
      const treeId = $('tree-edit-id')?.value;
      if (treeId) await loadTreeAttachmentsForModal(treeId);
      toast('ตั้งเป็นรูปหลักของต้นไม้แล้ว');
    } catch (err) {
      toast('อัปเดตรูปหลักไม่สำเร็จ: ' + (err?.message || err), 'error');
    }
  }

  async function editTreeAttachmentCaption(attId) {
    const cur = activeModalAttachments.find((a) => a.id === attId);
    const nextCap = prompt('แก้ไขคำอธิบายรูป/ไฟล์:', cur ? (cur.caption || '') : '');
    if (nextCap === null) return;
    try {
      await AGRI_DATA.updateTreeAttachment(attId, { caption: nextCap.trim() });
      const treeId = $('tree-edit-id')?.value;
      if (treeId) await loadTreeAttachmentsForModal(treeId);
      toast('บันทึกคำอธิบายแล้ว');
    } catch (err) {
      toast('แก้ไขคำอธิบายไม่สำเร็จ: ' + (err?.message || err), 'error');
    }
  }

  async function deleteTreeAttachmentItem(attId) {
    if (!confirm('ลบไฟล์แนบ/รูปภาพนี้ใช่หรือไม่?')) return;
    try {
      await AGRI_DATA.deleteTreeAttachment(attId);
      const treeId = $('tree-edit-id')?.value;
      if (treeId) await loadTreeAttachmentsForModal(treeId);
      toast('ลบไฟล์แนบแล้ว');
    } catch (err) {
      toast('ลบไฟล์แนบไม่สำเร็จ: ' + (err?.message || err), 'error');
    }
  }

  function dataUrlToBlob(dataUrl) {
    const [meta, b64] = String(dataUrl).split(',');
    const mimeMatch = /^data:([^;]+)/i.exec(meta || '');
    const mime = mimeMatch ? mimeMatch[1] : 'application/octet-stream';
    const bin = atob(b64 || '');
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return new Blob([arr], { type: mime });
  }

  async function openTreeAttachmentFile(attId, forceDownload = false) {
    try {
      const full = await AGRI_DATA.getTreeAttachment(attId);
      if (!full || !full.dataUrl) {
        toast('ไม่พบข้อมูลไฟล์', 'error');
        return;
      }
      const blob = dataUrlToBlob(full.dataUrl);
      const url = URL.createObjectURL(blob);
      const isInlineSafe = full.mimeType === 'application/pdf' || String(full.mimeType).startsWith('image/');
      if (!forceDownload && isInlineSafe) {
        window.open(url, '_blank', 'noopener');
      } else {
        const a = document.createElement('a');
        a.href = url;
        a.download = full.fileName || 'attachment';
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      toast('เปิดไฟล์ไม่สำเร็จ: ' + (err?.message || err), 'error');
    }
  }

  async function renderLightboxFrame() {
    const item = lightboxState.images[lightboxState.index];
    if (!item) return;
    const t = (AGRI_DATA.state.trees || []).find((x) => x.id === lightboxState.treeId);
    const total = lightboxState.images.length;
    $('tree-lightbox-title').innerHTML = `<i data-lucide="image"></i> รูปต้น ${O.esc(t ? (t.treeCode || t.id) : '')} (${lightboxState.index + 1}/${total})`;
    $('tree-lightbox-prev')?.classList.toggle('hidden', total <= 1);
    $('tree-lightbox-next')?.classList.toggle('hidden', total <= 1);
    const imgEl = $('tree-lightbox-img');
    if (imgEl) imgEl.src = item.thumbDataUrl || '';
    const dateTxt = item.takenAt && typeof formatDateSlashThai === 'function' ? formatDateSlashThai(item.takenAt) : (item.takenAt || '');
    if ($('tree-lightbox-meta')) {
      $('tree-lightbox-meta').innerText = `${item.caption || item.fileName}${dateTxt ? ' · ' + dateTxt : ''} (${formatFileBytes(item.sizeBytes)})`;
    }
    const dlBtn = $('tree-lightbox-download-btn');
    if (dlBtn) dlBtn.onclick = () => openTreeAttachmentFile(item.id, true);
    const mgrBtn = $('tree-lightbox-manage-btn');
    if (mgrBtn) mgrBtn.onclick = () => { closeTreeLightboxModal(); openTreeEditModal(lightboxState.treeId, true); };
    if (typeof renderLucideIcons === 'function') renderLucideIcons($('gis-tree-lightbox-modal'));

    try {
      const full = await AGRI_DATA.getTreeAttachment(item.id);
      if (full && full.dataUrl && lightboxState.images[lightboxState.index]?.id === item.id && imgEl) {
        imgEl.src = full.dataUrl;
      }
    } catch (e) {}
  }

  async function openTreeAttachmentViewer(treeId, preferredAttId = '') {
    try {
      const list = await AGRI_DATA.listTreeAttachments(treeId);
      const images = list.filter((x) => x.kind === 'image');
      if (!images.length) {
        openTreeEditModal(treeId, true);
        return;
      }
      const idx = preferredAttId ? Math.max(0, images.findIndex((x) => x.id === preferredAttId)) : 0;
      lightboxState = { treeId, images, index: idx };
      $('gis-tree-lightbox-modal')?.classList.remove('hidden');
      await renderLightboxFrame();
    } catch (err) {
      toast('โหลดรูปภาพไม่สำเร็จ: ' + (err?.message || err), 'error');
    }
  }

  function stepTreeLightbox(delta) {
    const n = lightboxState.images.length;
    if (n <= 1) return;
    lightboxState.index = (lightboxState.index + delta + n) % n;
    renderLightboxFrame();
  }

  function closeTreeLightboxModal(e) {
    if (e && e.target !== e.currentTarget) return;
    $('gis-tree-lightbox-modal')?.classList.add('hidden');
  }

  function openTreeEditModal(treeId, focusAttachments = false) {
    const t = treeId ? (AGRI_DATA.state.trees || []).find((x) => x.id === treeId) : null;
    const plotSel = $('tree-edit-plot');
    if (plotSel) {
      plotSel.innerHTML = O.optionsHTML({ includeAll: false, includeCommon: false, allowOrchardLevel: false });
    }
    const today = typeof getTodayISO === 'function' ? getTodayISO() : new Date().toISOString().slice(0, 10);
    if ($('tree-att-date')) $('tree-att-date').value = today;
    if ($('tree-att-caption')) $('tree-att-caption').value = '';

    if (t) {
      $('tree-modal-title').innerHTML = `<i data-lucide="pencil"></i> แก้ไขข้อมูลต้น ${O.esc(t.treeCode || '')}`;
      $('tree-edit-id').value = t.id;
      if (plotSel) plotSel.value = 'p:' + t.plotId;
      $('tree-edit-code').value = t.treeCode || '';
      $('tree-edit-variety').value = t.variety || 'หมอนทอง';
      $('tree-edit-spacing').value = t.spacing || '8x8';
      $('tree-edit-age').value = C.num(t.age);
      $('tree-edit-valve').value = t.valveZone || '';
      $('tree-edit-health').value = HEALTH_OPTIONS.includes(t.health) ? t.health : 'ปกติ';
      $('tree-edit-stage').value = STAGE_OPTIONS.includes(t.stage) ? t.stage : 'พักต้น';
      $('tree-edit-lat').value = t.lat ?? (t.location?.coordinates?.[1] ?? '');
      $('tree-edit-lng').value = t.lng ?? (t.location?.coordinates?.[0] ?? '');
      $('tree-edit-note').value = t.note || '';
      activeModalAttachments = [];
      renderTreeModalAttachments();
      loadTreeAttachmentsForModal(t.id);
    } else {
      const plot = getSelectedTargetPlot();
      if (!plot) { toast('กรุณาสร้างสวนและแปลงก่อนเพิ่มต้นไม้', 'error'); return; }
      $('tree-modal-title').innerHTML = '<i data-lucide="plus-circle"></i> เพิ่มทะเบียนรายต้น';
      $('tree-edit-id').value = '';
      if (plotSel) plotSel.value = 'p:' + plot.id;
      const cnt = (AGRI_DATA.state.trees || []).filter((x) => x.plotId === plot.id).length + 1;
      $('tree-edit-code').value = `${plot.name.slice(0, 4).replace(/\s+/g, '') || 'T'}-${String(cnt).padStart(3, '0')}`;
      $('tree-edit-variety').value = plot.mainVariety || 'หมอนทอง';
      $('tree-edit-spacing').value = `${plot.spacingX || 8}x${plot.spacingY || 8}`;
      $('tree-edit-age').value = plot.treeAge || 1;
      $('tree-edit-valve').value = '';
      $('tree-edit-health').value = 'ปกติ';
      $('tree-edit-stage').value = 'พักต้น';
      $('tree-edit-lat').value = '';
      $('tree-edit-lng').value = '';
      $('tree-edit-note').value = '';
      activeModalAttachments = [];
      renderTreeModalAttachments();
    }
    $('tree-edit-delete-btn')?.classList.toggle('hidden', !t);
    $('gis-tree-modal')?.classList.remove('hidden');
    if (focusAttachments && $('tree-att-section')?.scrollIntoView) {
      setTimeout(() => $('tree-att-section')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 80);
    }
    if (typeof renderLucideIcons === 'function') renderLucideIcons();
  }

  function closeTreeEditModal(e) {
    if (e && e.target !== e.currentTarget) return;
    $('gis-tree-modal')?.classList.add('hidden');
  }

  async function saveTreeEditForm(e) {
    if (e) e.preventDefault();
    const doc = buildTreeDocFromEditModal();
    if (!doc) return;

    try {
      upsertLocalTree(doc);
      closeTreeEditModal();
      renderMapLayers(false);
      renderTreeTable();
      toast('อัปเดตข้อมูลต้นไม้แล้ว — กด "บันทึกข้อมูลแปลงและต้นไม้" เพื่อบันทึกลง MongoDB');
    } catch (err) {
      toast('อัปเดตข้อมูลไม่สำเร็จ: ' + err.message, 'error');
    }
  }

  function openBulkEditModal() {
    if (!selectedTreeIds.size) { toast('กรุณาติ๊กเลือกต้นไม้ที่ต้องการแก้ไขก่อน', 'warning'); return; }
    const countEl = $('bulk-edit-count');
    if (countEl) countEl.innerText = selectedTreeIds.size.toLocaleString('th-TH');
    if ($('bulk-edit-variety')) $('bulk-edit-variety').value = '';
    if ($('bulk-edit-age')) $('bulk-edit-age').value = '';
    if ($('bulk-edit-spacing')) $('bulk-edit-spacing').value = '';
    if ($('bulk-edit-valve')) $('bulk-edit-valve').value = '';
    if ($('bulk-edit-health')) $('bulk-edit-health').value = '';
    if ($('bulk-edit-stage')) $('bulk-edit-stage').value = '';
    $('gis-bulk-edit-modal')?.classList.remove('hidden');
    if (typeof renderLucideIcons === 'function') renderLucideIcons($('gis-bulk-edit-modal'));
  }

  function closeBulkEditModal(e) {
    if (e && e.target !== e.currentTarget) return;
    $('gis-bulk-edit-modal')?.classList.add('hidden');
  }

  async function executeBulkEditTrees(e) {
    if (e) e.preventDefault();
    const variety = ($('bulk-edit-variety')?.value || '').trim();
    const ageStr = ($('bulk-edit-age')?.value || '').trim();
    const spacing = ($('bulk-edit-spacing')?.value || '').trim();
    const valve = ($('bulk-edit-valve')?.value || '').trim();
    const health = ($('bulk-edit-health')?.value || '').trim();
    const stage = ($('bulk-edit-stage')?.value || '').trim();

    const patch = {};
    if (variety !== '') patch.variety = variety;
    if (ageStr !== '') {
      const parsedAge = Number(ageStr);
      if (!Number.isFinite(parsedAge) || parsedAge < 0) {
        toast('กรุณาระบุอายุต้นเป็นตัวเลขที่ถูกต้อง (0 ขึ้นไป)', 'error');
        return;
      }
      patch.age = parsedAge;
    }
    if (spacing !== '') patch.spacing = spacing;
    if (valve !== '') patch.valveZone = valve;
    if (health !== '') patch.health = health;
    if (stage !== '') patch.stage = stage;

    if (!Object.keys(patch).length) {
      toast('กรุณาระบุข้อมูลที่ต้องการแก้ไขอย่างน้อย 1 ช่อง', 'warning');
      return;
    }

    const allTrees = AGRI_DATA.state.trees || [];
    const targetTrees = allTrees.filter((t) => !t.deletedAt && selectedTreeIds.has(t.id));
    if (!targetTrees.length) {
      toast('ไม่พบต้นไม้ที่เลือก', 'warning');
      return;
    }

    const updatedDocs = targetTrees.map((t) => ({
      ...t,
      ...patch
    }));

    const btn = $('bulk-edit-submit-btn');
    if (btn) btn.classList.add('loading');
    try {
      upsertLocalTreesBulk(updatedDocs);
      selectedTreeIds.clear();
      closeBulkEditModal();
      renderMapLayers(false);
      renderTreeTable();
      toast(`อัปเดตข้อมูล ${updatedDocs.length.toLocaleString('th-TH')} ต้นแล้ว — กด "บันทึกข้อมูลแปลงและต้นไม้" เพื่อบันทึกลง MongoDB`);
    } catch (err) {
      toast('อัปเดตข้อมูลไม่สำเร็จ: ' + err.message, 'error');
    } finally {
      if (btn) btn.classList.remove('loading');
    }
  }

  function openBulkMoveModal() {
    if (!selectedTreeIds.size) { toast('กรุณาติ๊กเลือกต้นไม้ที่ต้องการย้ายก่อน', 'warning'); return; }
    const activeOrcs = O.activeOrchards();
    if (!activeOrcs.length) { toast('ยังไม่มีสวนที่เปิดใช้งาน', 'error'); return; }
    const orcSel = $('bulk-move-orchard');
    if (orcSel) {
      orcSel.innerHTML = activeOrcs.map((o) => `<option value="${O.esc(o.id)}">${O.esc(o.name)}</option>`).join('');
      const targetPlot = getSelectedTargetPlot();
      if (targetPlot && activeOrcs.some((o) => o.id === targetPlot.orchardId)) {
        orcSel.value = targetPlot.orchardId;
      }
    }
    const countEl = $('bulk-move-count');
    if (countEl) countEl.innerText = selectedTreeIds.size.toLocaleString('th-TH');
    onBulkMoveOrchardChange();
    $('gis-bulk-move-modal')?.classList.remove('hidden');
    if (typeof renderLucideIcons === 'function') renderLucideIcons($('gis-bulk-move-modal'));
  }

  function closeBulkMoveModal(e) {
    if (e && e.target !== e.currentTarget) return;
    $('gis-bulk-move-modal')?.classList.add('hidden');
  }

  function onBulkMoveOrchardChange() {
    const orcId = $('bulk-move-orchard')?.value || '';
    const plotSel = $('bulk-move-plot');
    if (!plotSel) return;
    const plots = O.plotsOf(orcId, true);
    if (!plots.length) {
      plotSel.innerHTML = `<option value="">— สวนนี้ยังไม่มีแปลงย่อย —</option>`;
      return;
    }
    plotSel.innerHTML = plots.map((p) => `<option value="${O.esc(p.id)}">${O.esc(p.name)}</option>`).join('');
    const targetPlot = getSelectedTargetPlot();
    if (targetPlot && targetPlot.orchardId === orcId && plots.some((p) => p.id === targetPlot.id)) {
      plotSel.value = targetPlot.id;
    }
  }

  async function executeBulkMoveTrees(e) {
    if (e) e.preventDefault();
    const targetOrchardId = $('bulk-move-orchard')?.value || '';
    const targetPlotId = $('bulk-move-plot')?.value || '';
    if (!targetOrchardId || !targetPlotId) {
      toast('กรุณาเลือกสวนปลายทางและแปลงปลายทางให้ครบถ้วน', 'error');
      return;
    }
    const allTrees = AGRI_DATA.state.trees || [];
    const targetTrees = allTrees.filter((t) => !t.deletedAt && selectedTreeIds.has(t.id));
    if (!targetTrees.length) {
      toast('ไม่พบต้นไม้ที่เลือก', 'warning');
      return;
    }
    const updatedDocs = targetTrees.map((t) => ({
      ...t,
      orchardId: targetOrchardId,
      plotId: targetPlotId
    }));

    const btn = $('bulk-move-submit-btn');
    if (btn) btn.classList.add('loading');
    try {
      upsertLocalTreesBulk(updatedDocs);
      const orc = O.getOrchard(targetOrchardId);
      const plt = O.getPlot(targetPlotId);
      const destLabel = orc && plt ? `${orc.name} > ${plt.name}` : (plt?.name || '');
      selectedTreeIds.clear();
      closeBulkMoveModal();
      renderMapLayers(false);
      renderTreeTable();
      toast(`ย้ายต้นไม้ ${updatedDocs.length.toLocaleString('th-TH')} ต้น ไปยัง "${destLabel}" แล้ว — กด "บันทึกข้อมูลแปลงและต้นไม้" เพื่อบันทึกลง MongoDB`);
    } catch (err) {
      toast('ย้ายสวน/แปลงไม่สำเร็จ: ' + err.message, 'error');
    } finally {
      if (btn) btn.classList.remove('loading');
    }
  }

  async function deleteSelectedGisTrees() {
    const ids = Array.from(selectedTreeIds);
    if (!ids.length) { toast('กรุณาติ๊กเลือกต้นไม้ที่ต้องการลบก่อน', 'warning'); return; }
    if (!confirm(`ต้องการลบต้นไม้ที่เลือกทั้งหมด ${ids.length.toLocaleString('th-TH')} ต้น ออกจากทะเบียนใช่หรือไม่?`)) return;
    try {
      deleteLocalTreesByIds(ids, { isBulkOrFilterDelete: true });
      selectedTreeIds.clear();
      renderMapLayers(false);
      renderTreeTable();
      toast(`ลบต้นไม้ที่เลือก ${ids.length.toLocaleString('th-TH')} ต้นแล้ว — กด "บันทึกข้อมูลแปลงและต้นไม้" เพื่อยืนยันบน MongoDB`);
    } catch (err) {
      toast('ลบต้นไม้ไม่สำเร็จ: ' + err.message, 'error');
    }
  }

  async function deleteSingleTree(id) {
    const t = (AGRI_DATA.state.trees || []).find((x) => x.id === id);
    const label = t?.treeCode ? ` "${t.treeCode}"` : 'นี้';
    if (!confirm(`ต้องการลบต้นไม้${label} ออกจากทะเบียนใช่หรือไม่?`)) return false;
    try {
      deleteLocalTreesByIds([id], { isBulkOrFilterDelete: false });
      selectedTreeIds.delete(id);
      if (selectedTreeId === id) selectedTreeId = '';
      renderMapLayers(false);
      renderTreeTable();
      toast('ลบต้นไม้แล้ว — กด "บันทึกข้อมูลแปลงและต้นไม้" เพื่อยืนยันบน MongoDB');
      return true;
    } catch (err) {
      toast('ลบต้นไม้ไม่สำเร็จ: ' + err.message, 'error');
      return false;
    }
  }

  async function deleteTreeFromEditModal() {
    const id = ($('tree-edit-id')?.value || '').trim();
    if (!id) return;
    const deleted = await deleteSingleTree(id);
    if (deleted) closeTreeEditModal();
  }

  async function clearFilteredTrees() {
    const trees = getFilteredTrees();
    if (!trees.length) { toast('ไม่มีต้นไม้ตามตัวกรองที่เลือก', 'warning'); return; }
    if (!confirm(`ต้องการลบต้นไม้ที่แสดงอยู่ทั้งหมด ${trees.length.toLocaleString('th-TH')} ต้น ใช่หรือไม่?`)) return;
    deleteLocalTreesByIds(trees.map((t) => t.id), { isBulkOrFilterDelete: true });
    selectedTreeIds.clear();
    renderMapLayers(false);
    renderTreeTable();
    toast(`ลบต้นไม้ ${trees.length.toLocaleString('th-TH')} ต้นแล้ว — กด "บันทึกข้อมูลแปลงและต้นไม้" เพื่อยืนยันบน MongoDB`);
  }

  // ====== นำเข้าและส่งออกไฟล์ .geojson และ .csv สำหรับแอป SW Maps ======
  function downloadBlob(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  }

  function exportGeoJSON() {
    const features = [];
    const scope = $('gis-filter-scope')?.value || 'all';
    O.allPlots().forEach((p) => {
      const boundary = getPlotBoundaryGeoJSON(p);
      if (p.active === false || !boundary) return;
      if (scope.startsWith('o:') && p.orchardId !== scope.slice(2)) return;
      if (scope.startsWith('p:') && p.id !== scope.slice(2)) return;
      const orc = O.getOrchard(p.orchardId);
      features.push({
        type: 'Feature',
        properties: {
          layer_type: 'plot_boundary',
          plot_id: p.id,
          orchard_name: orc ? orc.name : '',
          plot_name: p.name,
          area_rai: p.areaRai,
          main_variety: p.mainVariety || '',
          spacing: `${p.spacingX || 8}x${p.spacingY || 8}`
        },
        geometry: boundary.type === 'Feature' ? boundary.geometry : boundary
      });
    });

    getFilteredTrees().forEach((t) => {
      const lat = t.lat ?? t.location?.coordinates?.[1];
      const lng = t.lng ?? t.location?.coordinates?.[0];
      if (!Number.isFinite(Number(lat)) || !Number.isFinite(Number(lng))) return;
      const orc = O.getOrchard(t.orchardId);
      const plot = O.getPlot(t.plotId);
      features.push({
        type: 'Feature',
        properties: {
          layer_type: 'tree',
          Tree_ID: t.treeCode || t.id,
          Orchard: orc ? orc.name : '',
          Plot: plot ? plot.name : '',
          Variety: t.variety || '',
          Spacing: t.spacing || '',
          Age_Years: C.num(t.age),
          Valve_Zone: t.valveZone || '',
          Health_Status: t.health || 'ปกติ',
          Growth_Stage: t.stage || 'พักต้น',
          Remarks: t.note || ''
        },
        geometry: { type: 'Point', coordinates: [Number(lng), Number(lat)] }
      });
    });

    const fc = { type: 'FeatureCollection', name: 'AgriDash_Orchard_SWMaps', features };
    const stamp = typeof getTodayISO === 'function' ? getTodayISO() : 'export';
    downloadBlob(`แผนที่สวนทุเรียน_SWMaps_${stamp}.geojson`, JSON.stringify(fc, null, 2), 'application/geo+json;charset=utf-8');
    toast(`ส่งออกไฟล์ GeoJSON (${features.length} รายการ) สำหรับ SW Maps เรียบร้อย`);
  }

  function exportTreesCSV() {
    const trees = getFilteredTrees();
    const header = ['Tree_ID', 'Orchard', 'Plot', 'Variety', 'Spacing', 'Age_Years', 'Valve_Zone', 'Health_Status', 'Growth_Stage', 'Latitude', 'Longitude', 'Remarks'];
    const rows = [header];
    trees.forEach((t) => {
      const orc = O.getOrchard(t.orchardId);
      const plot = O.getPlot(t.plotId);
      rows.push([
        t.treeCode || t.id,
        orc ? orc.name : '',
        plot ? plot.name : '',
        t.variety || '',
        t.spacing || '',
        C.num(t.age),
        t.valveZone || '',
        t.health || 'ปกติ',
        t.stage || 'พักต้น',
        t.lat ?? (t.location?.coordinates?.[1] ?? ''),
        t.lng ?? (t.location?.coordinates?.[0] ?? ''),
        t.note || ''
      ]);
    });
    const csv = rows.map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\n');
    const stamp = typeof getTodayISO === 'function' ? getTodayISO() : 'export';
    downloadBlob(`ทะเบียนต้นทุเรียน_SWMaps_${stamp}.csv`, '\uFEFF' + csv, 'text/csv;charset=utf-8');
    toast(`ส่งออกไฟล์ CSV (${trees.length} ต้น) เรียบร้อย`);
  }

  function parseCSVText(text) {
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim() !== '');
    if (lines.length < 2) return [];
    const splitLine = (line) => {
      const res = [];
      let cur = '', inQ = false;
      for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (ch === '"') {
          if (inQ && line[i + 1] === '"') { cur += '"'; i++; }
          else inQ = !inQ;
        } else if (ch === ',' && !inQ) {
          res.push(cur); cur = '';
        } else cur += ch;
      }
      res.push(cur);
      return res.map((s) => s.trim());
    };
    const headers = splitLine(lines[0]).map((h) => h.toLowerCase());
    return lines.slice(1).map((l) => {
      const vals = splitLine(l);
      const obj = {};
      headers.forEach((h, idx) => { obj[h] = vals[idx] ?? ''; });
      return obj;
    });
  }

  async function handleImportGISFile(event) {
    const file = event.target?.files?.[0];
    if (!file) return;
    const plot = getSelectedTargetPlot();
    if (!plot) {
      toast('กรุณาสร้างและเลือกแปลงปลายทางก่อนนำเข้าไฟล์', 'error');
      event.target.value = '';
      return;
    }

    try {
      const text = await file.text();
      const nameLower = file.name.toLowerCase();
      let importedTrees = [];
      let importedBoundary = null;

      if (nameLower.endsWith('.geojson') || nameLower.endsWith('.json') || text.trim().startsWith('{')) {
        const gj = JSON.parse(text);
        const features = gj.type === 'FeatureCollection' ? (gj.features || []) : (gj.type === 'Feature' ? [gj] : [{ type: 'Feature', geometry: gj, properties: {} }]);
        features.forEach((f, idx) => {
          const geom = f.geometry;
          const props = f.properties || {};
          if (!geom) return;
          if (geom.type === 'Polygon' || geom.type === 'MultiPolygon') {
            importedBoundary = geom;
          } else if (geom.type === 'Point' && Array.isArray(geom.coordinates) && geom.coordinates.length >= 2) {
            const lng = Number(geom.coordinates[0]);
            const lat = Number(geom.coordinates[1]);
            if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
            importedTrees.push({
              id: O.newId('tr'),
              treeCode: String(props.Tree_ID || props.tree_id || props.treeCode || props.name || `IMP-${String(idx + 1).padStart(3, '0')}`),
              orchardId: plot.orchardId,
              plotId: plot.id,
              variety: String(props.Variety || props.variety || plot.mainVariety || 'หมอนทอง'),
              spacing: String(props.Spacing || props.spacing || `${plot.spacingX || 8}x${plot.spacingY || 8}`),
              age: C.num(props.Age_Years ?? props.age ?? plot.treeAge),
              valveZone: String(props.Valve_Zone || props.valveZone || ''),
              health: String(props.Health_Status || props.health || 'ปกติ'),
              stage: String(props.Growth_Stage || props.stage || 'พักต้น'),
              lat,
              lng,
              location: { type: 'Point', coordinates: [lng, lat] },
              note: String(props.Remarks || props.remarks || props.note || '')
            });
          }
        });
      } else {
        const rows = parseCSVText(text);
        rows.forEach((r, idx) => {
          const lat = parseFloat(r.latitude ?? r.lat ?? r.y ?? '');
          const lng = parseFloat(r.longitude ?? r.lng ?? r.lon ?? r.x ?? '');
          const hasCoord = Number.isFinite(lat) && Number.isFinite(lng);
          importedTrees.push({
            id: O.newId('tr'),
            treeCode: r.tree_id || r.treecode || r['รหัสต้น'] || `CSV-${String(idx + 1).padStart(3, '0')}`,
            orchardId: plot.orchardId,
            plotId: plot.id,
            variety: r.variety || r['สายพันธุ์'] || plot.mainVariety || 'หมอนทอง',
            spacing: r.spacing || r['ระยะปลูก'] || `${plot.spacingX || 8}x${plot.spacingY || 8}`,
            age: C.num(r.age_years ?? r.age ?? r['อายุต้น'] ?? plot.treeAge),
            valveZone: r.valve_zone || r['โซนวาล์วน้ำ'] || '',
            health: r.health_status || r['สุขภาพต้น'] || 'ปกติ',
            stage: r.growth_stage || r['ระยะพัฒนาการ'] || 'พักต้น',
            lat: hasCoord ? lat : null,
            lng: hasCoord ? lng : null,
            location: hasCoord ? { type: 'Point', coordinates: [lng, lat] } : undefined,
            note: r.remarks || r.note || r['หมายเหตุ'] || ''
          });
        });
      }

      if (importedBoundary) await savePlotBoundary(plot.id, importedBoundary);
      if (importedTrees.length) upsertLocalTreesBulk(importedTrees);

      renderMapLayers(true);
      renderTreeTable();
      toast(`นำเข้าสำเร็จ: ต้นไม้ ${importedTrees.length.toLocaleString('th-TH')} ต้น${importedBoundary ? ' และเส้นขอบเขตแปลง 1 แปลง' : ''} — กด "บันทึกข้อมูลแปลงและต้นไม้" เพื่อบันทึกลง MongoDB`);
    } catch (err) {
      toast('นำเข้าไฟล์ไม่สำเร็จ: ' + err.message, 'error');
    } finally {
      event.target.value = '';
    }
  }

  function refreshSelects() {
    const targetSel = $('gis-target-plot');
    if (targetSel) {
      const prev = targetSel.value;
      targetSel.innerHTML = O.optionsHTML({ includeAll: false, includeCommon: false, allowOrchardLevel: false });
      if (prev && Array.from(targetSel.options).some((op) => op.value === prev)) targetSel.value = prev;
    }
    const filterSel = $('gis-filter-scope');
    if (filterSel) {
      const prev = filterSel.value || 'all';
      filterSel.innerHTML = O.optionsHTML({ includeAll: true, allLabel: 'ทุกสวนและทุกแปลง', includeCommon: false, allowOrchardLevel: true });
      const activePlot = getSelectedTargetPlot();
      const targetScope = activePlot ? ('p:' + activePlot.id) : '';
      if (!hasExplicitFilterScope && targetScope && Array.from(filterSel.options).some((op) => op.value === targetScope)) {
        filterSel.value = targetScope;
      } else if (Array.from(filterSel.options).some((op) => op.value === prev)) {
        filterSel.value = prev;
      }
    }
  }

  function onViewShown() {
    refreshSelects();
    renderLegend();
    ensureMap();
    renderMapLayers(true);
    renderTreeTable();
    updateActivePlotBanner();
    updateEmptyPlotNotice();
    updateSaveStatusUI();
    if (typeof renderLucideIcons === 'function') renderLucideIcons($('view-gis'));
  }

  function onFilterChange() {
    const scope = $('gis-filter-scope')?.value || 'all';
    const targetSel = $('gis-target-plot');
    if (scope.startsWith('p:')) {
      hasExplicitFilterScope = false;
      if (targetSel && Array.from(targetSel.options).some((op) => op.value === scope)) {
        targetSel.value = scope;
      }
    } else {
      hasExplicitFilterScope = true;
      if (targetSel && scope.startsWith('o:')) {
        const oid = scope.slice(2);
        const curPlot = getSelectedTargetPlot();
        if (!curPlot || curPlot.orchardId !== oid) {
          const firstPlot = O.plotsOf(oid, true)[0];
          if (firstPlot && Array.from(targetSel.options).some((op) => op.value === 'p:' + firstPlot.id)) {
            targetSel.value = 'p:' + firstPlot.id;
          }
        }
      }
    }
    updateBoundaryInfoBar();
    updateActivePlotBanner();
    updateEmptyPlotNotice();
    renderMapLayers(true);
    renderTreeTable();
  }

  function onTargetPlotChange() {
    const plot = getSelectedTargetPlot();
    const filterSel = $('gis-filter-scope');
    let filterChanged = false;
    hasExplicitFilterScope = false;
    if (plot && filterSel) {
      const targetVal = 'p:' + plot.id;
      if (filterSel.value !== targetVal && Array.from(filterSel.options).some((op) => op.value === targetVal)) {
        filterSel.value = targetVal;
        filterChanged = true;
      }
    }
    updateBoundaryInfoBar();
    updateActivePlotBanner();
    updateEmptyPlotNotice();
    if (map) renderMapLayers(false);
    if (filterChanged) renderTreeTable();
    focusSelectedPlotOnMap();
  }

  O.onChange(() => {
    refreshSelects();
    if (map) renderMapLayers(false);
    renderTreeTable();
    updateActivePlotBanner();
    updateEmptyPlotNotice();
  });
  AGRI_DATA.onChange((_, reason) => {
    if (reason === 'workspace') {
      gisDirty = false;
      workspaceOffline = false;
      pendingDeletedTreeIds.clear();
      pendingDeletedPlotIds.clear();
      explicitEmptyTreesConfirmed = false;
      explicitEmptyPlotsConfirmed = false;
      lastSyncedAt = new Date();
    } else if (reason === 'workspace-offline') {
      workspaceOffline = true;
    } else if (reason === 'flushed' && (!AGRI_DATA.pendingCount || AGRI_DATA.pendingCount() === 0)) {
      gisDirty = false;
      workspaceOffline = false;
      pendingDeletedTreeIds.clear();
      pendingDeletedPlotIds.clear();
      explicitEmptyTreesConfirmed = false;
      explicitEmptyPlotsConfirmed = false;
      lastSyncedAt = new Date();
    }
    if (reason === 'trees' || reason === 'plots' || reason === 'gis-sync' || reason === 'tree-attachments' || reason === 'flushed' || reason === 'workspace' || reason === 'workspace-offline') {
      if (map) renderMapLayers(false);
      renderTreeTable();
      updateSaveStatusUI();
    }
  });

  Object.assign(window, {
    onGisViewShown: onViewShown,
    onGisFilterChange: onFilterChange,
    onGisTargetPlotChange: onTargetPlotChange,
    saveGisToMongo,
    startGisDrawBoundary: startDrawBoundary,
    undoGisDrawVertex: undoDrawVertex,
    finishGisDrawBoundary: finishManualDrawBoundary,
    cancelGisDrawBoundary: cancelManualDrawBoundary,
    clearSelectedPlotBoundary,
    toggleGisAddPointMode: toggleAddPointMode,
    changeGisTargetPlotFromBanner,
    toggleGisDragTreeMode: toggleDragTreeMode,
    setGisMarkerColorMode: setMarkerColorMode,
    openGridGeneratorModal,
    closeGridGeneratorModal,
    previewGridGenerator,
    executeGridGenerator,
    focusTreeOnMap,
    openTreeEditModal,
    closeTreeEditModal,
    saveTreeEditForm,
    triggerTreeAttachmentPicker,
    handleTreeAttachmentSelect,
    openTreeAttachmentViewer,
    setTreeAttachmentAsCover,
    editTreeAttachmentCaption,
    deleteTreeAttachmentItem,
    openTreeAttachmentFile,
    stepTreeLightbox,
    closeTreeLightboxModal,
    toggleSelectGisTree,
    toggleSelectAllGisTrees,
    toggleSelectAllGisTreesFromButton,
    clearGisTreeSelection,
    openBulkEditModal,
    closeBulkEditModal,
    executeBulkEditTrees,
    openBulkMoveModal,
    closeBulkMoveModal,
    onBulkMoveOrchardChange,
    executeBulkMoveTrees,
    deleteSelectedGisTrees,
    deleteSingleTree,
    deleteTreeFromEditModal,
    clearFilteredTrees,
    exportGisGeoJSON: exportGeoJSON,
    exportGisCSV: exportTreesCSV,
    handleImportGISFile
  });

  return { onViewShown, refreshSelects, renderTreeTable, saveGisToMongo };
})();
