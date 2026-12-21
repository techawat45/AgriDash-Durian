// Safe GIS Sync & field normalization helpers for Plot and Tree documents.
const STRIP_FIELDS = new Set(["_id", "__v", "userEmail", "createdAt", "updatedAt"]);

function createBadRequestError(message) {
  const err = new Error(message);
  err.status = 400;
  return err;
}

function stripMeta(doc) {
  const out = {};
  Object.keys(doc || {}).forEach((key) => {
    if (!STRIP_FIELDS.has(key)) out[key] = doc[key];
  });
  return out;
}

/** Normalize Plot payload fields (boundary <-> boundaryGeoJSON, coords, lat/lng). */
function normalizePlotDoc(doc) {
  const out = stripMeta(doc);
  if (typeof out.name === "string") out.name = out.name.trim();
  if (typeof out.orchardId === "string") out.orchardId = out.orchardId.trim();

  if (out.boundaryGeoJSON !== undefined && out.boundary === undefined) {
    out.boundary = out.boundaryGeoJSON;
  } else if (out.boundary !== undefined && out.boundaryGeoJSON === undefined) {
    out.boundaryGeoJSON = out.boundary;
  }

  ["lat", "lng"].forEach((coordKey) => {
    if (out[coordKey] !== undefined) {
      if (out[coordKey] === null || out[coordKey] === "") {
        out[coordKey] = null;
      } else {
        const parsed = parseFloat(out[coordKey]);
        out[coordKey] = Number.isFinite(parsed) ? parsed : null;
      }
    }
  });

  return out;
}

/** Normalize Tree payload fields and GeoJSON point location. */
function normalizeTreeDoc(doc) {
  const out = stripMeta(doc);
  if (typeof out.orchardId === "string") out.orchardId = out.orchardId.trim();
  if (typeof out.plotId === "string") out.plotId = out.plotId.trim();

  if (out.treeCode !== undefined || out.code !== undefined) {
    const resolvedCode = String(out.treeCode ?? out.code ?? "").trim();
    out.treeCode = resolvedCode;
    out.code = resolvedCode;
  }

  if (out.age !== undefined && out.age !== null && out.age !== "") {
    const parsedAge = Number(out.age);
    if (Number.isFinite(parsedAge)) {
      out.age = parsedAge;
      if (out.ageYears === undefined || out.ageYears === null || out.ageYears === "") {
        out.ageYears = parsedAge;
      }
    }
  } else if (out.ageYears !== undefined && out.ageYears !== null && out.ageYears !== "") {
    const parsedYears = Number(out.ageYears);
    if (Number.isFinite(parsedYears)) {
      out.ageYears = parsedYears;
      out.age = parsedYears;
    }
  }

  if (out.health !== undefined || out.status !== undefined) {
    const resolvedHealth = String(out.health ?? out.status ?? "ปกติ").trim() || "ปกติ";
    out.health = resolvedHealth;
    out.status = resolvedHealth;
  }

  const lat = out.lat !== undefined && out.lat !== null && out.lat !== "" ? parseFloat(out.lat) : NaN;
  const lng = out.lng !== undefined && out.lng !== null && out.lng !== "" ? parseFloat(out.lng) : NaN;

  if (Number.isFinite(lat) && Number.isFinite(lng)) {
    out.lat = lat;
    out.lng = lng;
    out.location = { type: "Point", coordinates: [lng, lat] };
  } else if (
    out.location &&
    out.location.type === "Point" &&
    Array.isArray(out.location.coordinates) &&
    out.location.coordinates.length === 2
  ) {
    const cLng = Number(out.location.coordinates[0]);
    const cLat = Number(out.location.coordinates[1]);
    if (Number.isFinite(cLat) && Number.isFinite(cLng)) {
      out.lat = cLat;
      out.lng = cLng;
      out.location = { type: "Point", coordinates: [cLng, cLat] };
    } else {
      out.lat = null;
      out.lng = null;
      delete out.location;
    }
  } else {
    if (out.lat !== undefined || out.lng !== undefined || "location" in out) {
      out.lat = null;
      out.lng = null;
    }
    delete out.location;
  }

  delete out.photoThumb;
  delete out.coverAttachmentId;
  delete out.attachmentCount;

  return out;
}

/** Ensure Plot documents read from MongoDB expose compatible polygon aliases. */
function hydratePlotRead(doc) {
  if (!doc || typeof doc !== "object") return doc;
  const out = { ...doc };
  if (out.boundary == null && out.boundaryGeoJSON != null) out.boundary = out.boundaryGeoJSON;
  if (out.boundaryGeoJSON == null && out.boundary != null) out.boundaryGeoJSON = out.boundary;
  return out;
}

/** Ensure Tree documents read from MongoDB expose compatible code/age/health/lat/lng fields. */
function hydrateTreeRead(doc) {
  if (!doc || typeof doc !== "object") return doc;
  const out = { ...doc };
  if (!out.treeCode && out.code) out.treeCode = out.code;
  if (!out.code && out.treeCode) out.code = out.treeCode;
  if (out.age == null && out.ageYears != null) out.age = out.ageYears;
  if (out.ageYears == null && out.age != null) out.ageYears = out.age;
  if (!out.health && out.status) out.health = out.status;
  if (!out.status && out.health) out.status = out.health;
  if (
    (out.lat == null || out.lng == null) &&
    out.location &&
    out.location.type === "Point" &&
    Array.isArray(out.location.coordinates) &&
    out.location.coordinates.length === 2
  ) {
    out.lng = Number(out.location.coordinates[0]);
    out.lat = Number(out.location.coordinates[1]);
  }
  if (typeof out.photoThumb !== "string") out.photoThumb = "";
  if (typeof out.coverAttachmentId !== "string") out.coverAttachmentId = "";
  out.attachmentCount = Math.max(0, Math.round(Number(out.attachmentCount) || 0));
  return out;
}

function normalizeIdList(list, fieldName) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) {
    throw createBadRequestError(`${fieldName} must be an array`);
  }
  return [...new Set(list.map((v) => String(v || "").trim()).filter(Boolean))];
}

async function runBulkWrites(Model, ops, chunkSize = 1000) {
  for (let i = 0; i < ops.length; i += chunkSize) {
    await Model.bulkWrite(ops.slice(i, i + chunkSize), { ordered: false });
  }
}

/**
 * Safe GIS bulk sync:
 * - Upserts plots & trees keyed by (id, userEmail).
 * - Never wipes existing plots/trees on empty arrays unless explicit deleted*Ids
 *   are provided or allowEmptyPlots === true / allowEmptyTrees === true.
 */
async function syncGisData({ userEmail, Plot, Tree, TreeAttachment, body }) {
  if (!userEmail || typeof userEmail !== "string") {
    throw createBadRequestError("Missing authenticated owner identifier");
  }
  const payload = body && typeof body === "object" ? body : {};
  const { plots, trees, allowEmptyPlots, allowEmptyTrees } = payload;

  if (plots !== undefined && !Array.isArray(plots)) {
    throw createBadRequestError("plots must be an array");
  }
  if (trees !== undefined && !Array.isArray(trees)) {
    throw createBadRequestError("trees must be an array");
  }

  const delPlotIds = normalizeIdList(payload.deletedPlotIds, "deletedPlotIds");
  const delTreeIds = normalizeIdList(payload.deletedTreeIds, "deletedTreeIds");
  const delPlotSet = new Set(delPlotIds);
  const delTreeSet = new Set(delTreeIds);

  const plotOps = [];
  if (Array.isArray(plots)) {
    for (const raw of plots) {
      if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !raw.id.trim()) {
        throw createBadRequestError("Each plot item must include a valid string id");
      }
      const id = raw.id.trim();
      if (delPlotSet.has(id)) continue;
      const prepared = normalizePlotDoc(raw);
      prepared.id = id;
      plotOps.push({
        updateOne: {
          filter: { id, userEmail },
          update: { $set: { ...prepared, userEmail, deletedAt: null } },
          upsert: true
        }
      });
    }
  }

  const treeOps = [];
  if (Array.isArray(trees)) {
    for (const raw of trees) {
      if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || !raw.id.trim()) {
        throw createBadRequestError("Each tree item must include a valid string id");
      }
      const id = raw.id.trim();
      if (delTreeSet.has(id)) continue;
      const prepared = normalizeTreeDoc(raw);
      prepared.id = id;
      const updateDoc = {
        $set: { ...prepared, userEmail, deletedAt: null }
      };
      if (!prepared.location) {
        updateDoc.$unset = { location: "" };
      }
      treeOps.push({
        updateOne: {
          filter: { id, userEmail },
          update: updateDoc,
          upsert: true
        }
      });
    }
  }

  if (plotOps.length) await runBulkWrites(Plot, plotOps);
  if (treeOps.length) await runBulkWrites(Tree, treeOps);

  const now = new Date();
  let deletedPlots = 0;
  if (Array.isArray(plots) && plots.length === 0 && allowEmptyPlots === true) {
    const r = await Plot.updateMany({ userEmail, deletedAt: null }, { $set: { deletedAt: now } });
    deletedPlots = r.modifiedCount || 0;
  } else if (delPlotIds.length > 0) {
    const r = await Plot.updateMany(
      { userEmail, id: { $in: delPlotIds }, deletedAt: null },
      { $set: { deletedAt: now } }
    );
    deletedPlots = r.modifiedCount || 0;
  }

  let deletedTrees = 0;
  if (Array.isArray(trees) && trees.length === 0 && allowEmptyTrees === true) {
    const r = await Tree.updateMany({ userEmail, deletedAt: null }, { $set: { deletedAt: now } });
    deletedTrees = r.modifiedCount || 0;
    if (TreeAttachment && typeof TreeAttachment.updateMany === "function") {
      await TreeAttachment.updateMany({ userEmail, deletedAt: null }, { $set: { deletedAt: now } });
    }
  } else if (delTreeIds.length > 0) {
    const r = await Tree.updateMany(
      { userEmail, id: { $in: delTreeIds }, deletedAt: null },
      { $set: { deletedAt: now } }
    );
    deletedTrees = r.modifiedCount || 0;
    if (TreeAttachment && typeof TreeAttachment.updateMany === "function") {
      await TreeAttachment.updateMany(
        { userEmail, treeId: { $in: delTreeIds }, deletedAt: null },
        { $set: { deletedAt: now } }
      );
    }
  }

  return {
    success: true,
    upsertedPlots: plotOps.length,
    upsertedTrees: treeOps.length,
    deletedPlots,
    deletedTrees,
    syncedAt: new Date().toISOString()
  };
}

module.exports = {
  normalizePlotDoc,
  normalizeTreeDoc,
  hydratePlotRead,
  hydrateTreeRead,
  syncGisData
};
