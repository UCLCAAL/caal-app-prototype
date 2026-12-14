// ========================================================
// RESOURCE VIEWER ROUTES
// Read-only multi-layer viewer:
// - RS3 polygons
// - RS3 lines
// - RS3 groups
// - institutions
// - vernacular
// ========================================================

const express = require("express");
const pool = require("./db");
const { getViewerAccessPolicy } = require("./viewerAccess");

const {
  getSessionWorkspaceCode
} = require("./workspaceStorage");

const router = express.Router();

// Time connection acquisition separately from query execution. Do not start
// work for a disconnected client, even if it disconnected in the pool queue.
async function viewerReadQuery(req, operation, sql, values, spatialSql = null) {
  const started = Date.now();
  const disconnected = () => req.res?.destroyed || req.res?.writableEnded;
  const check = () => {
    if (disconnected()) {
      const error = new Error("Viewer client disconnected");
      error.code = "VIEWER_DISCONNECTED";
      throw error;
    }
  };
  check();
  let client;
  try {
    client = await pool.connect();
  } catch (error) {
    console.warn("[Viewer query acquisition failed]", { operation, queueMs: Date.now() - started, disconnected: Boolean(disconnected()) });
    throw error;
  }
  const acquired = Date.now();
  let executed = false;
  let queryError;
  const tuneClusters = operation === "clusters" && process.env.CAAL_VIEWER_CLUSTER_OPTIMISE === "1";
  let queryPath = "base";
  let fallbackReason = spatialSql ? "refresh-or-stale" : "disabled-or-incompatible";
  try {
    check();
    executed = true;
    if (spatialSql) {
      // The refresh job commits each materialised view and its status marker
      // atomically. Read status and rows from one MVCC snapshot, without
      // acquiring the scheduled job's advisory lock or blocking its launch.
      let transaction = false;
      try {
        await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        transaction = true;
        if (tuneClusters) await client.query("SET LOCAL jit = off");
        const status = await client.query(`
            SELECT COALESCE(s.refreshed_at >= b.refreshed_at, false)
              AND to_regclass('ui.mv_resource_viewer_spatial') IS NOT NULL AS ready
            FROM (SELECT 1) seed
            LEFT JOIN ui.app_cache_status b ON b.cache_key = 'resource_viewer_base_cache'
            LEFT JOIN ui.app_cache_status s ON s.cache_key = 'resource_viewer_spatial_cache'
          `);
        if (status.rows[0]?.ready === true) {
          check();
          queryPath = "spatial";
          const result = await client.query(spatialSql, values);
          await client.query("COMMIT");
          transaction = false;
          return result;
        }
        await client.query("ROLLBACK");
        transaction = false;
      } catch (error) {
        if (transaction) await client.query("ROLLBACK");
        // Only recover from a missing/incompatible deployment or grants.
        // Do not repeat expensive queries on timeout or disconnect.
        if (!["42P01", "42703", "42501", "42883"].includes(error.code)) throw error;
        fallbackReason = "spatial-schema-or-grant";
        console.warn("[Viewer spatial fallback]", { code: error.code });
      }
      queryPath = "base";
      check();
    }
    if (tuneClusters) {
      await client.query("BEGIN READ ONLY");
      try {
        await client.query("SET LOCAL jit = off");
        check();
        const result = await client.query(sql, values);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
    return await client.query(sql, values);
  } catch (error) {
    if (executed) queryError = error;
    throw error;
  } finally {
    const finished = Date.now();
    client.release(queryError);
    if (finished - started >= 1000 || disconnected() || process.env.VIEWER_QUERY_DEBUG === "true") {
      console.info("[Viewer query]", { operation, queueMs: acquired - started,
        executionMs: executed ? finished - acquired : 0, executed,
        disconnected: Boolean(disconnected()),
        ...(operation === "clusters" ? { queryPath, jitDisabled: tuneClusters, ...(queryPath === "base" ? { fallbackReason } : {}) } : {}) });
    }
  }
}


const {
  buildMonumentRecordData,
  loadMonumentRecordFieldLabels,
  loadMonumentRecordDocumentLabels
} = require("./recordDocuments/monument/monumentRecordData");

const {
  buildMonumentRecordModel
} = require("./recordDocuments/monument/monumentRecordModel");

const {
  renderMonumentRecordPdf
} = require("./recordDocuments/monument/monumentRecordRenderer");

// ========================================================
// CONFIG
// ========================================================

const VIEWER_BASE_MV = "ui.mv_resource_viewer_base";

const VIEWER_RS_DISPLAY_MV =
  "ui.mv_resource_rs_display_geometry";

const VIEWER_RS_RECORD_TYPES = new Set([
  "rs3_poly",
  "rs3_line",
  "rs3_group"
]);

const VIEWER_LAYER_MVS = {
  rs3_poly: "ui.mv_resource_viewer_rs3_poly_map",
  rs3_line: "ui.mv_resource_viewer_rs3_line_map",
  rs3_group: "ui.mv_resource_viewer_rs3_group_map",
  institution: "ui.mv_resource_viewer_institution_map",
  vernacular: "ui.mv_resource_viewer_vernacular_map",
  monument: "ui.mv_resource_viewer_monument_map",
  dataset: "ui.mv_resource_viewer_dataset_map",
  cartography: "ui.mv_resource_viewer_cartography_map",

  survey_grid_region: "ui.mv_resource_viewer_survey_grid_region_map",
  survey_grid: "ui.mv_resource_viewer_survey_grid_map"
};

const VIEWER_RAW_TABLES = {
  "public.CAAL_RS3_Poly": 'public."CAAL_RS3_Poly"',
  "public.CAAL_RS3_Line": 'public."CAAL_RS3_Line"',
  "public.CAAL_RS3_Group": 'public."CAAL_RS3_Group"',
  "public.CAAL_Institution": 'public."CAAL_Institution"',
  "public.CAAL_Vernacular": 'public."CAAL_Vernacular"',
  "public.CAAL_Monuments": 'public."CAAL_Monuments"',
  "public.CAAL_Archive": 'public."CAAL_Archive"',
  "public.CAAL_Datasets": 'public."CAAL_Datasets"',
  "public.CAAL_Cartography": 'public."CAAL_Cartography"',
  "public.caal_grid": "ui.v_caal_grid_survey_status",

  "kz.CAAL_RS3_Poly": 'kz."CAAL_RS3_Poly"',
  "kz.CAAL_RS3_Line": 'kz."CAAL_RS3_Line"',
  "kz.CAAL_RS3_Group": 'kz."CAAL_RS3_Group"',
  "kz.CAAL_Institution": 'kz."CAAL_Institution"',
  "kz.CAAL_Vernacular": 'kz."CAAL_Vernacular"',
  "kz.CAAL_Monuments": 'kz."CAAL_Monuments"',
  "kz.CAAL_Archive": 'kz."CAAL_Archive"',

  "kg.CAAL_RS3_Poly": 'kg."CAAL_RS3_Poly"',
  "kg.CAAL_RS3_Line": 'kg."CAAL_RS3_Line"',
  "kg.CAAL_RS3_Group": 'kg."CAAL_RS3_Group"',
  "kg.CAAL_Institution": 'kg."CAAL_Institution"',
  "kg.CAAL_Vernacular": 'kg."CAAL_Vernacular"',
  "kg.CAAL_Monuments": 'kg."CAAL_Monuments"',
  "kg.CAAL_Archive": 'kg."CAAL_Archive"'
};

const ALLOWED_RECORD_TYPES = new Set([
  "rs3_poly",
  "rs3_line",
  "rs3_group",
  "institution",
  "vernacular",
  "monument",
  "archive",
  "dataset",
  "cartography"
]);

const ALLOWED_VIEWER_LAYER_TYPES = new Set([
  ...ALLOWED_RECORD_TYPES,
  "survey_grid_region",
  "survey_grid",
  "admin_boundary"
]);

const ALLOWED_SCOPES = new Set([
  "workspace",
  "national_ref",
  "all_caal"
]);

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 250;

const VIEWER_REFERENCE_LAYER_CONFIG = {
  survey_grid: {
    mv: "ui.mv_resource_viewer_survey_grid_map",
    geomColumn: "geom_4326",
    propsSql: `
      v.survey_status,
      v.site_count,
      v.checked,
      NULL::integer AS grid_cell_count,
      NULL::integer AS checked_cell_count,
      NULL::text AS boundary_id,
      NULL::integer AS admin_level,
      NULL::text AS boundary_name
    `,
    props: ["survey_status", "site_count", "checked",
            "grid_cell_count", "checked_cell_count"]
  },

  survey_grid_region: {
    mv: "ui.mv_resource_viewer_survey_grid_region_map",
    geomColumn: "geom_4326",
    propsSql: `
      v.survey_status,
      v.site_count,
      NULL::boolean AS checked,
      v.grid_cell_count,
      v.checked_cell_count,
      NULL::text AS boundary_id,
      NULL::integer AS admin_level,
      NULL::text AS boundary_name
    `,
    props: ["survey_status", "site_count", "checked",
            "grid_cell_count", "checked_cell_count"]
  },

  admin_boundary: {
    mv: "ui.mv_admin_boundaries_map",
    geomColumn: "geom",
    propsSql: `
      NULL::text AS survey_status,
      NULL::integer AS site_count,
      NULL::boolean AS checked,
      NULL::integer AS grid_cell_count,
      NULL::integer AS checked_cell_count,
      v.boundary_id::text AS boundary_id,
      v.admin_level,
      v.admin_name AS admin_name        -- display column
    `,
    props: ["boundary_id", "admin_level", "admin_name"]
  }
};

const VIEWER_REFERENCE_LAYERS = new Set(
  Object.keys(VIEWER_REFERENCE_LAYER_CONFIG)
);

function requestedViewerLayerTypes(req) {
  const raw =
    parseCsvParam(req.query.layers).length
      ? parseCsvParam(req.query.layers)
      : parseCsvParam(req.query.recordTypes);

  const types = raw.length
    ? raw
    : Array.from(ALLOWED_RECORD_TYPES);

  return unique(types).filter((type) => ALLOWED_VIEWER_LAYER_TYPES.has(type));
}

async function loadReferenceLayer(recordType, req) {
  const config = VIEWER_REFERENCE_LAYER_CONFIG[recordType];
  if (!config) return emptyFeatureCollection();

  const simplifyTolerance = mapSimplifyToleranceForZoom(req.query.zoom);
  const g = config.geomColumn;

  const result = await viewerReadQuery(req, "map-reference",
    `
    SELECT
      '${recordType}'::text AS record_type,
      ${config.propsSql},
      CASE
        WHEN $1::double precision > 0
          AND GeometryType(v.${g}) IN
              ('MULTIPOLYGON', 'POLYGON', 'MULTILINESTRING', 'LINESTRING')
        THEN ST_AsGeoJSON(
          ST_SimplifyPreserveTopology(v.${g}, $1::double precision)
        )::json
        ELSE ST_AsGeoJSON(v.${g})::json
      END AS geometry
    FROM ${sqlIdentFromSafeMv(config.mv)} v
    WHERE v.${g} IS NOT NULL
    `,
    [simplifyTolerance]
  );

  return {
    type: "FeatureCollection",
    features: result.rows
      .filter((row) => row.geometry)
      .map((row) => {
        const properties = { record_type: row.record_type };
        config.props.forEach((p) => { properties[p] = row[p]; });
        return { type: "Feature", geometry: row.geometry, properties };
      })
  };
}

// ========================================================
// SESSION / PARAM HELPERS
// ========================================================

function currentSession(req) {
  return req.session?.appSession || null;
}

function requireSession(req, res) {
  const session = currentSession(req);

  if (!session) {
    res.status(401).json({
      ok: false,
      error: "No active session"
    });
    return null;
  }

  if (!getViewerAccessPolicy(session).can_view) {
    res.status(403).json({ ok: false, error: "viewer_not_permitted" });
    return null;
  }
  return session;
}

router.get("/policy", (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  return res.json({ ok: true, policy: getViewerAccessPolicy(session) });
});

function requireExportCapability(req, res, session) {
  if (getViewerAccessPolicy(session).can_export_data) return true;
  res.status(403).json({
    ok: false,
    error: "export_not_permitted",
    detail: "This account can view data but not download it."
  });
  return false;
}

function currentAppUserIdFromSession(session) {
  const value = session?.user?.user_id ?? null;
  const parsed = Number(value);

  return Number.isInteger(parsed) ? parsed : null;
}

function isCaalWorkspace(session) {
  return getSessionWorkspaceCode(session) === "caal";
}

function parseCsvParam(value) {
  if (!value) return [];

  return String(value)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function unique(values) {
  return Array.from(new Set(values));
}

function parseLimit(value) {
  const parsed = Number(value);

  if (!Number.isInteger(parsed) || parsed <= 0) {
    return DEFAULT_LIMIT;
  }

  return Math.min(parsed, MAX_LIMIT);
}

function parseOffset(value) {
  const parsed = Number(value);

  if (!Number.isInteger(parsed) || parsed < 0) {
    return 0;
  }

  return parsed;
}

function normalizeSearchText(value) {
  return String(value || "")
    .trim()
    .replace(/[-‐-‒–—]+/g, " ")
    .toLowerCase();
}

function parseBboxParam(bboxParam) {
  if (!bboxParam) return null;

  const parts = String(bboxParam)
    .split(",")
    .map((value) => Number(value.trim()));

  if (parts.length !== 4 || parts.some((value) => !Number.isFinite(value))) {
    return null;
  }

  const [minLng, minLat, maxLng, maxLat] = parts;

  return {
    minLng,
    minLat,
    maxLng,
    maxLat
  };
}

function parseSpatialPolygonParam(value) {
  if (!value) return null;

  let geometry;

  try {
    geometry = JSON.parse(String(value));
  } catch {
    return null;
  }

  if (
    !geometry ||
    geometry.type !== "Polygon" ||
    !Array.isArray(geometry.coordinates) ||
    !geometry.coordinates.length
  ) {
    return null;
  }

  let vertexCount = 0;

  for (const ring of geometry.coordinates) {
    if (!Array.isArray(ring) || ring.length < 4) {
      return null;
    }

    for (const coordinate of ring) {
      if (
        !Array.isArray(coordinate) ||
        coordinate.length < 2
      ) {
        return null;
      }

      const lng = Number(coordinate[0]);
      const lat = Number(coordinate[1]);

      if (
        !Number.isFinite(lng) ||
        !Number.isFinite(lat) ||
        lng < -180 ||
        lng > 180 ||
        lat < -90 ||
        lat > 90
      ) {
        return null;
      }

      vertexCount += 1;

      if (vertexCount > 200) {
        return null;
      }
    }
  }

  return geometry;
}

const ALLOWED_VIEWER_LANGS = new Set([
  "en", "ru", "zh", "kk", "ky", "tg", "tk", "uz"
]);

function safeViewerLang(lang) {
  const value = String(lang || "en").trim().toLowerCase();
  return ALLOWED_VIEWER_LANGS.has(value) ? value : "en";
}

function fallbackViewerLang(lang) {
  return ["kk", "ky", "tg", "tk", "uz"].includes(lang) ? "ru" : "en";
}

function viewerLangFromReq(req, session) {
  return safeViewerLang(
    req.query.lang ||
    session?.profile?.preferred_language ||
    "en"
  );
}

function parseAdminBoundaryId(value) {
  const parsed = Number(value);

  return Number.isInteger(parsed) ? parsed : null;
}

function allowedScopesForSession(session) {
  return getViewerAccessPolicy(session).allowed_scopes;
}

function requestedScopes(req, session) {
  const requested = parseCsvParam(req.query.scopes);
  const allowedScopes = allowedScopesForSession(session);
  const allowed = new Set(allowedScopes);

  const rawScopes = requested.length
    ? requested
    : allowedScopes;

  return unique(rawScopes)
    .filter((scope) => ALLOWED_SCOPES.has(scope))
    .filter((scope) => allowed.has(scope));
}

function requestedRecordTypes(req) {
  const raw =
    parseCsvParam(req.query.recordTypes).length
      ? parseCsvParam(req.query.recordTypes)
      : parseCsvParam(req.query.layers);

  const types = raw.length
    ? raw
    : Array.from(ALLOWED_RECORD_TYPES);

  return unique(types).filter((type) => ALLOWED_RECORD_TYPES.has(type));
}

function surveyMapExtraSelectSql(recordType) {
  if (recordType === "survey_grid") {
    return `
      v.survey_status,
      v.site_count,
      v.checked,
      NULL::integer AS grid_cell_count,
      NULL::integer AS checked_cell_count
    `;
  }

  if (recordType === "survey_grid_region") {
    return `
      v.survey_status,
      v.site_count,
      NULL::boolean AS checked,
      v.grid_cell_count,
      v.checked_cell_count
    `;
  }

  return `
    NULL::text AS survey_status,
    NULL::integer AS site_count,
    NULL::boolean AS checked,
    NULL::integer AS grid_cell_count,
    NULL::integer AS checked_cell_count
  `;
}

function sqlIdentFromSafeMv(mvName) {
  /*
    All MV names are internal constants from VIEWER_LAYER_MVS.
    This is only here to keep dynamic SQL readable.
  */
  return mvName;
}


async function loadViewerRelationsForCaalId(caalId, session) {
  const id = String(caalId || "").trim();

  if (!id) return [];

  const result = await pool.query(
    `
    SELECT
      edge_id,
      relation_type,
      relation_type_norm,
      relation_direction,

      related_record_type,
      related_dataset_label,
      related_caal_id,
      related_display_label,
      related_source_schema,
      related_source_table,
      related_source_row_id,

      related_found_in_table_norm,
      related_name_blob,

      CASE
        WHEN related_source_row_id IS NOT NULL THEN true
        ELSE false
      END AS related_id_exists
    FROM ui.mv_resource_related_search r
    WHERE lower(trim(returned_caal_id)) = lower(trim($1))
      AND ${relatedViewerVisibilitySql("r", "$2", "$3")}
    ORDER BY
      related_record_type,
      related_display_label NULLS LAST,
      related_caal_id,
      relation_type
    `,
    [id, getSessionWorkspaceCode(session), allowedScopesForSession(session)]
  );

  return result.rows.map((row) => ({
    edge_id: row.edge_id,
    relation_type: row.relation_type,
    relation_type_norm: row.relation_type_norm,
    relation_direction: row.relation_direction,

    related_record_type: row.related_record_type,
    related_dataset_label: row.related_dataset_label,
    related_caal_id: row.related_caal_id,
    related_display_label: row.related_display_label,
    related_source_schema: row.related_source_schema,
    related_source_table: row.related_source_table,
    related_source_row_id: row.related_source_row_id,

    related_id_found_in: row.related_source_table,
    related_id_found_in_norm: row.related_found_in_table_norm,
    related_id_exists: row.related_id_exists,

    related_name_blob: row.related_name_blob
  }));
}

// =========================================================
// SOURCE SCOPE SQL
// ========================================================

function relatedViewerVisibilitySql(alias, workspaceParam, scopesParam) {
  return ["returned", "related"].map(endpoint => `EXISTS (
    SELECT 1 FROM ${VIEWER_BASE_MV} permitted_${endpoint}
    WHERE permitted_${endpoint}.record_type = ${alias}.${endpoint}_record_type
      AND permitted_${endpoint}.source_schema = ${alias}.${endpoint}_source_schema
      AND permitted_${endpoint}.source_table = ${alias}.${endpoint}_source_table
      AND permitted_${endpoint}.source_row_id = ${alias}.${endpoint}_source_row_id
      AND ${sourceScopeCaseSql(workspaceParam, "permitted_" + endpoint)} = ANY(${scopesParam}::text[])
  )`).join(" AND ");
}

function sourceScopeCaseSql(workspaceCodeParam = "$1", tableAlias = "v") {
  if (!/^[a-z_][a-z0-9_]*$/i.test(tableAlias || "")) {
    throw new Error("Viewer visibility requires a qualified source alias");
  }
  const p = `${tableAlias}.`;

  return `
    CASE
      WHEN ${p}source_schema = ${workspaceCodeParam} THEN 'workspace'

      WHEN ${workspaceCodeParam} <> 'caal'
           AND ${p}source_schema = 'public'
           AND ${p}assigned_workspace_code = ${workspaceCodeParam}
        THEN 'national_ref'

      WHEN ${workspaceCodeParam} <> 'caal'
           AND ${p}record_type IN ('dataset', 'cartography')
           AND EXISTS (
             SELECT 1 FROM ui.mv_viewer_national_coverage coverage
             WHERE coverage.workspace_code = ${workspaceCodeParam}
               AND coverage.record_type = ${p}record_type
               AND coverage.source_schema = ${p}source_schema
               AND coverage.source_table = ${p}source_table
               AND coverage.source_row_id = ${p}source_row_id
           ) THEN 'national_ref'

      ELSE 'all_caal'
    END
  `;
}

function storageScopeCaseSql(alias) {
  const p = alias ? `${alias}.` : "";

  return `
    CASE
      WHEN ${p}source_schema = 'public' THEN 'public_caal'
      ELSE ${p}source_schema || '_workspace'
    END
  `;
}

function viewerMvLangValueSql(alias, baseName, rawSql, lang = "en") {
  const p = alias ? `${alias}.` : "";
  const safeLang = safeViewerLang(lang);
  const fallbackLang = fallbackViewerLang(safeLang);

  return `
    COALESCE(
      ${p}${baseName}_${safeLang},
      ${p}${baseName}_${fallbackLang},
      ${p}${baseName}_en,
      ${rawSql}
    )
  `;
}

function viewerDisplayJsonSql(alias = "v", lang = "en") {
  const p = alias ? `${alias}.` : "";

  return `
    jsonb_strip_nulls(jsonb_build_object(
      'Country', ${viewerMvLangValueSql(alias, "filter_country", `${p}filter_country`, lang)},

      'Monument type1', ${viewerMvLangValueSql(alias, "list_monument_type1", `${p}list_monument_type1`, lang)},
      'Monument type2', ${viewerMvLangValueSql(alias, "list_monument_type2", `${p}list_monument_type2`, lang)},
      'Monument type3', ${viewerMvLangValueSql(alias, "list_monument_type3", `${p}list_monument_type3`, lang)},
      'Monument type4', ${viewerMvLangValueSql(alias, "list_monument_type4", `${p}list_monument_type4`, lang)},
      'Monument type5', ${viewerMvLangValueSql(alias, "list_monument_type5", `${p}list_monument_type5`, lang)},
      'Monument type6', ${viewerMvLangValueSql(alias, "list_monument_type6", `${p}list_monument_type6`, lang)},

      'Monument type 1', ${viewerMvLangValueSql(alias, "list_monument_type1", `${p}list_monument_type1`, lang)},
      'Monument type 2', ${viewerMvLangValueSql(alias, "list_monument_type2", `${p}list_monument_type2`, lang)},
      'Monument type 3', ${viewerMvLangValueSql(alias, "list_monument_type3", `${p}list_monument_type3`, lang)},
      'Monument type 4', ${viewerMvLangValueSql(alias, "list_monument_type4", `${p}list_monument_type4`, lang)},
      'Monument type 5', ${viewerMvLangValueSql(alias, "list_monument_type5", `${p}list_monument_type5`, lang)},
      'Monument type 6', ${viewerMvLangValueSql(alias, "list_monument_type6", `${p}list_monument_type6`, lang)}
    ))
  `;
}

function viewerCanonicalJsonSql(alias = "v") {
  const p = alias ? `${alias}.` : "";

  return `
    jsonb_strip_nulls(jsonb_build_object(
      'Country', ${p}filter_country_canonical,
      'Monument type1', ${p}list_monument_type1_concept_id,
      'Monument type2', ${p}list_monument_type2_concept_id,
      'Monument type3', ${p}list_monument_type3_concept_id,
      'Monument type4', ${p}list_monument_type4_concept_id,
      'Monument type5', ${p}list_monument_type5_concept_id,
      'Monument type6', ${p}list_monument_type6_concept_id
    ))
  `;
}

function viewerMonumentTypePathDisplaySql(alias = "v", lang = "en") {
  const p = alias ? `${alias}.` : "";

  return `
    ARRAY_REMOVE(ARRAY[
      ${viewerMvLangValueSql(alias, "list_monument_type1", `${p}list_monument_type1`, lang)},
      ${viewerMvLangValueSql(alias, "list_monument_type2", `${p}list_monument_type2`, lang)},
      ${viewerMvLangValueSql(alias, "list_monument_type3", `${p}list_monument_type3`, lang)},
      ${viewerMvLangValueSql(alias, "list_monument_type4", `${p}list_monument_type4`, lang)},
      ${viewerMvLangValueSql(alias, "list_monument_type5", `${p}list_monument_type5`, lang)},
      ${viewerMvLangValueSql(alias, "list_monument_type6", `${p}list_monument_type6`, lang)}
    ], NULL)::text[]
  `;
}

function viewerMonumentTypeConceptPathSql(alias = "v") {
  const p = alias ? `${alias}.` : "";

  return `
    ARRAY_REMOVE(ARRAY[
      ${p}list_monument_type1_concept_id,
      ${p}list_monument_type2_concept_id,
      ${p}list_monument_type3_concept_id,
      ${p}list_monument_type4_concept_id,
      ${p}list_monument_type5_concept_id,
      ${p}list_monument_type6_concept_id
    ], NULL)::text[]
  `;
}

function monumentTypeDescendantFilterSql(columnSql, paramSql) {
  return `
    (
      ${columnSql} && (
        WITH RECURSIVE selected_tree AS (
          SELECT concept_id
          FROM ui.v_lkp_site_types_context
          WHERE concept_id = ANY(${paramSql}::text[])

          UNION

          SELECT child.concept_id
          FROM ui.v_lkp_site_types_context child
          JOIN selected_tree parent
            ON child.parent_id = parent.concept_id
        )
        SELECT COALESCE(array_agg(concept_id), ARRAY[]::text[])
        FROM selected_tree
      )
    )
  `;
}

function isEditableSql() {
  // Editing remains on Monuments/Archive; Viewer is read-only for every caller.
  return "false";
}

function parseIntCsvParam(value) {
  return parseCsvParam(value)
    .map((item) => Number(item))
    .filter((number) => Number.isInteger(number));
}

function parseOptionalInteger(value) {
  const number = Number(value);
  return Number.isInteger(number) ? number : null;
}

// ========================================================
// FILTER SQL BUILDERS
// ========================================================

// Central Viewer chronology: same inclusive historical dates and fallback as Extents.
function viewerChronologyAllowed(session) {
  return getSessionWorkspaceCode(session) === "caal" && getViewerAccessPolicy(session).can_view;
}
function viewerChronologyRange(req) {
  const a = req.query.chronoFrom, b = req.query.chronoTo;
  if (a === undefined && b === undefined) return null;
  if (typeof a !== "string" || typeof b !== "string" || !/^-?\d+$/.test(a) || !/^-?\d+$/.test(b)) throw new Error("Invalid chronology interval");
  const lo=Number(a), hi=Number(b);
  if (!Number.isSafeInteger(lo)||!Number.isSafeInteger(hi)||!lo||!hi||lo>hi||lo< -10000000||hi>2100) throw new Error("Invalid chronology interval");
  return [lo,hi];
}
function viewerChronologyUsable(a,b) {
  return `COALESCE(${a} BETWEEN -10000000 AND 2100 AND ${b} BETWEEN -10000000 AND 2100 AND ${a} <> 0 AND ${b} <> 0 AND ${a} <= ${b},false)`;
}
function viewerChronologyYear(expr) {
  return `CASE WHEN btrim(${expr}::text) ~ '^[+-]?[0-9]{1,12}$' THEN btrim(${expr}::text)::bigint END`;
}
function viewerChronologyIdsSql(lo,hi,relation='overlap',undated=false) {
  const a='m."Start Date"', b='m."End Date"';
  const valid=viewerChronologyUsable(a,b);
  // Keep the existing inexpensive overlap path for the default mode.
  if (relation === 'overlap' && !undated) return `SELECT m.id::text FROM ui.mv_monuments_caal m
    WHERE (${valid} AND ${a} <= ${hi} AND ${b} >= ${lo})
      OR (NOT ${valid} AND EXISTS (
        SELECT 1 FROM ui.v_lkp_cultural_periods_context cp
        CROSS JOIN LATERAL (SELECT ${viewerChronologyYear('cp.date_from')} AS s, ${viewerChronologyYear('cp.date_to')} AS e) d
        WHERE cp.concept_id = ANY(m.cultural_periods_arr)
          AND ${viewerChronologyUsable('d.s','d.e')} AND d.s <= ${hi} AND d.e >= ${lo}
      ))`;
  // Ordinals remove year zero; discrete ranges merge adjacent years correctly.
  const ord=x=>`(CASE WHEN ${x}<0 THEN ${x}+1 ELSE ${x} END)::bigint`;
  const range=(x,y)=>`int8range(${ord(x)},${ord(y)},'[]')`;
  const target=`int8multirange(${range(lo,hi)})`;
  const op=relation==='within'?'<@':relation==='throughout'?'@>':'&&';
  const primary=`int8multirange(${range(a,b)}) ${op} ${target}`;
  return `SELECT m.id::text FROM ui.mv_monuments_caal m
    WHERE CASE WHEN ${valid} THEN ${primary} ELSE (
      SELECT CASE WHEN count(*)=0 THEN ${undated?'true':'false'}
        ELSE range_agg(${range('d.s','d.e')}) ${op} ${target} END
      FROM ui.v_lkp_cultural_periods_context cp
      CROSS JOIN LATERAL (SELECT ${viewerChronologyYear('cp.date_from')} AS s, ${viewerChronologyYear('cp.date_to')} AS e) d
      WHERE cp.concept_id = ANY(m.cultural_periods_arr)
        AND ${viewerChronologyUsable('d.s','d.e')}
    ) END`;
}

function buildViewerWhereSql({
  req,
  session,
  baseParamIndex = 1,
  tableAlias = "v"
}) {
  const values = [];
  const clauses = [];
  let index = baseParamIndex;
  
  const p = tableAlias ? `${tableAlias}.` : "";

  // "strict" reproduces the pre-change behaviour for A/B comparison.
  const filterMode =
    String(req.query.filterMode || "scoped") === "strict" ? "strict" : "scoped";
  const scopedFilters = [];

  const workspaceCode = getSessionWorkspaceCode(session) || "caal";
  values.push(workspaceCode);
  index += 1;

  const scopes = requestedScopes(req, session);
  const recordTypes = requestedRecordTypes(req);

  if (!scopes.length) {
    clauses.push("false");
  } else {
    clauses.push(`${sourceScopeCaseSql("$1", tableAlias)} = ANY($${index}::text[])`);
    values.push(scopes);
    index += 1;
  }

  if (recordTypes.length) {
    clauses.push(`${p}record_type = ANY($${index}::text[])`);
    values.push(recordTypes);
    index += 1;
  }

  // Exact concept IDs. Parent expansion is explicit in the client hierarchy.
  const periodIds = unique(parseCsvParam(req.query.culturalPeriods));
  if (periodIds.length) {
    if (!viewerChronologyAllowed(session) || periodIds.length > 2000) {
      clauses.push("false");
    } else {
      clauses.push(`(${p}record_type <> 'monument' OR (${p}source_schema = 'public' AND ${p}source_table = 'CAAL_Monuments' AND ${p}source_row_id IN (SELECT m.id::text FROM ui.mv_monuments_caal m WHERE m.cultural_periods_arr && $${index}::text[])))`);
      values.push(periodIds);
      index += 1;
    }
  }

  const chronologyRange = viewerChronologyRange(req);
  const chronologyRelation = req.query.chronoRelation || "overlap";
  if (chronologyRange && !["overlap","within","throughout"].includes(chronologyRelation)) throw new Error("Invalid chronology relation");
  if (chronologyRange) {
    if (!viewerChronologyAllowed(session)) {
      clauses.push("false");
    } else {
      clauses.push(`${p}record_type = 'monument' AND ${p}source_schema = 'public' AND ${p}source_table = 'CAAL_Monuments' AND ${p}source_row_id IN (${viewerChronologyIdsSql(`$${index}::bigint`,`$${index+1}::bigint`,chronologyRelation,req.query.chronoUndated === "1")})`);
      values.push(...chronologyRange);
      index += 2;
    }
  }

  const rawText = String(req.query.text || req.query.q || "").trim();
  const text = normalizeSearchText(rawText);

  if (text) {
    clauses.push(`
      (
        ${p}search_blob ILIKE $${index}
        OR ${p}caal_id ILIKE $${index + 1}
        OR ${p}display_label ILIKE $${index + 1}
      )
    `);

  values.push(`%${text}%`);
  values.push(`%${rawText}%`);
  index += 2;
}

  const caalId = String(req.query.caalId || req.query.caal_id || "").trim();

  if (caalId) {
    clauses.push(`${p}caal_id ILIKE $${index}`);
    values.push(`%${caalId}%`);
    index += 1;
  }

  const countries = parseCsvParam(req.query.countries);

  if (countries.length) {
    clauses.push(scopeFilterSql(
      "country",
      `COALESCE(${p}filter_country_canonical, ${p}filter_country) = ANY($${index}::text[])`,
      p, filterMode
    ));
    scopedFilters.push("country");
    values.push(countries);
    index += 1;
  }

  const monumentTypes = parseCsvParam(req.query.monumentTypes);

  if (monumentTypes.length) {
    clauses.push(scopeFilterSql(
      "monument_types",
      `${monumentTypeDescendantFilterSql(`${p}filter_monument_type_concept_ids`, `$${index}`)}
        OR ${p}filter_monument_types && $${index}::text[]`,
      p, filterMode
    ));
    scopedFilters.push("monument_types");
    values.push(monumentTypes);
    index += 1;
  }

  const conditionLevels = parseIntCsvParam(req.query.condition);

  if (conditionLevels.length) {
    clauses.push(scopeFilterSql(
      "condition_levels",
      `${p}filter_condition_levels && $${index}::int[]`,
      p, filterMode
    ));
    scopedFilters.push("condition_levels");
    values.push(conditionLevels);
    index += 1;
  }

  const deteriorationCauses = parseCsvParam(req.query.deteriorationCause);

  if (deteriorationCauses.length) {
    clauses.push(scopeFilterSql(
      "deterioration_causes",
      `${p}filter_deterioration_causes && $${index}::text[]`,
      p, filterMode
    ));
    scopedFilters.push("deterioration_causes");
    values.push(deteriorationCauses);
    index += 1;
  }

  const riskTypes = parseCsvParam(req.query.riskType);
  const riskMin = parseOptionalInteger(req.query.riskMin);

  if (riskTypes.length) {
    const effectiveRiskMin = riskMin ?? 2;

    clauses.push(scopeFilterSql("risk_levels", `
      EXISTS (
        SELECT 1
        FROM jsonb_each_text(${p}filter_risk_levels) AS risk(key, value)
        WHERE risk.key = ANY($${index}::text[])
          AND CASE
                WHEN btrim(risk.value) ~ '^-?\\d+$'
                THEN btrim(risk.value)::int
                ELSE NULL
              END >= $${index + 1}::int
      )
    `, p, filterMode));
    scopedFilters.push("risk_levels");

    values.push(riskTypes, effectiveRiskMin);
    index += 2;
  } else if (riskMin !== null) {
    clauses.push(scopeFilterSql("risk_levels", `
      EXISTS (
        SELECT 1
        FROM jsonb_each_text(${p}filter_risk_levels) AS risk(key, value)
        WHERE CASE
                WHEN btrim(risk.value) ~ '^-?\\d+$'
                THEN btrim(risk.value)::int
                ELSE NULL
              END >= $${index}::int
      )
    `, p, filterMode));
    scopedFilters.push("risk_levels");

    values.push(riskMin);
    index += 1;
  }

  const spatialPolygon = parseSpatialPolygonParam(
    req.query.spatialPolygon
  );

  if (req.query.spatialPolygon && !spatialPolygon) {
    clauses.push("false");
  } else if (spatialPolygon) {
    clauses.push(`
      (
        ST_IsValid(
          ST_SetSRID(
            ST_GeomFromGeoJSON($${index}),
            4326
          )
        )
        AND NOT ST_IsEmpty(
          ST_SetSRID(
            ST_GeomFromGeoJSON($${index}),
            4326
          )
        )
        AND ${p}geom_4326 && ST_SetSRID(
          ST_GeomFromGeoJSON($${index}),
          4326
        )
        AND ST_Intersects(
          ${p}geom_4326,
          ST_SetSRID(
            ST_GeomFromGeoJSON($${index}),
            4326
          )
        )
      )
    `);

    values.push(JSON.stringify(spatialPolygon));
    index += 1;
  }

  const bbox = spatialPolygon
    ? null
    : parseBboxParam(req.query.bbox);

  let viewportPredicate = null;
  if (bbox) {
    const envelopeSql = `ST_MakeEnvelope($${index}, $${index + 1}, $${index + 2}, $${index + 3}, 4326)`;
    const bboxClause = `
      (
        ${p}geom_4326 && ST_MakeEnvelope(
          $${index},
          $${index + 1},
          $${index + 2},
          $${index + 3},
          4326
        )
        AND ST_Intersects(
          ${p}geom_4326,
          ST_MakeEnvelope(
            $${index},
            $${index + 1},
            $${index + 2},
            $${index + 3},
            4326
          )
        )
      )
    `;
    clauses.push(bboxClause);
    viewportPredicate = { bbox, bboxClause, envelopeSql };

    values.push(
      bbox.minLng,
      bbox.minLat,
      bbox.maxLng,
      bbox.maxLat
    );

    index += 4;
  }

  const boundaryId = parseAdminBoundaryId(req.query.adminBoundaryId);

  if (boundaryId) {
    clauses.push(`
      EXISTS (
        SELECT 1
        FROM ui.mv_admin_boundaries_map b
        WHERE b.boundary_id = $${index}
          AND ST_Intersects(${p}geom_4326, b.geom)
      )
    `);

    values.push(boundaryId);
    index += 1;
  }

  return {
    whereSql: clauses.length ? `WHERE ${clauses.join(" AND ")}` : "",
    values,
    nextParamIndex: index,
    scopes,
    recordTypes,
    filterMode,
    scopedFilters,
    viewportPredicate
  };
}

function mapSimplifyToleranceForZoom(zoomValue) {
  const zoom = Number(zoomValue || 0);

  if (!Number.isFinite(zoom)) return 0.02;

  if (zoom < 4) return 0.08;
  if (zoom < 6) return 0.035;
  if (zoom < 8) return 0.015;
  if (zoom < 10) return 0.006;

  return 0;
}

function viewerRsDisplayZoomBand(zoomValue) {
  const zoom = Number(zoomValue);

  if (!Number.isFinite(zoom)) {
    return null;
  }

  const zoomBand = Math.floor(zoom);

  return zoomBand >= 7 && zoomBand <= 8
    ? zoomBand
    : null;
}

// ========================================================
// RECORD BUILDERS
// ========================================================

async function loadViewerRawSourceRow(identityRow) {
  const sourceSchema = String(identityRow?.source_schema || "").trim();
  const sourceTable = String(identityRow?.source_table || "").trim();
  const sourceRowId = String(identityRow?.source_row_id || "").trim();

  if (!sourceSchema || !sourceTable || !sourceRowId) {
    return null;
  }

  const rawTableKey = `${sourceSchema}.${sourceTable}`;
  const safeTableSql = VIEWER_RAW_TABLES[rawTableKey];

  if (!safeTableSql) {
    return null;
  }

  const result = await pool.query(
    `
    SELECT
      jsonb_strip_nulls(
        to_jsonb(t)
          - 'geom'
          - 'geometry'
          - 'geom_4326'
          - 'centroid_4326'
      ) AS raw
    FROM ${safeTableSql} t
    WHERE t.id::text = $1
    LIMIT 1
    `,
    [sourceRowId]
  );

  return result.rows[0]?.raw || null;
}

function viewerStructuredDetailSections(detailsJson) {
  if (
    detailsJson &&
    typeof detailsJson === "object" &&
    !Array.isArray(detailsJson) &&
    Array.isArray(detailsJson.sections)
  ) {
    return detailsJson.sections;
  }

  return [];
}

function buildViewerRecord(row) {
  return {
    identity: {
      id: row.source_row_id,
      caal_id: row.caal_id,
      record_type: row.record_type,
      dataset_label: row.dataset_label
    },

    summary: {
      display_label: row.display_label,
      source_schema: row.source_schema,
      source_table: row.source_table,
      source_scope: row.source_scope,
      storage_scope: row.storage_scope,
      monument_type_path: row.monument_type_path || [],
      monument_type_concept_path: row.monument_type_concept_path || [],
      monument_type_leaf:
        Array.isArray(row.monument_type_path) && row.monument_type_path.length
          ? row.monument_type_path[row.monument_type_path.length - 1]
          : null,
      monument_type_concept_leaf:
        Array.isArray(row.monument_type_concept_path) && row.monument_type_concept_path.length
          ? row.monument_type_concept_path[row.monument_type_concept_path.length - 1]
          : null
    },

    source: {
      schema: row.source_schema,
      table: row.source_table,
      row_id: row.source_row_id,
      scope: row.source_scope,
      storage: row.storage_scope,
      is_editable: row.is_editable === true || row.is_editable === "true"
    },

    geometry: row.geometry || null,

    raw: row.raw || {},
    display: row.display || {},
    canonical: row.canonical || {},
    detail_sections: Array.isArray(row.detail_sections) ? row.detail_sections : [],

    relation_summary: row.relation_summary || {
      count: 0,
      items: []
    },

    relations: Array.isArray(row.relations) ? row.relations : [],

    details: row.details_json || null,
  };
}

function buildMapFeature(row) {
  const monumentTypePath = Array.isArray(row.monument_type_path)
    ? row.monument_type_path.filter(Boolean)
    : [];

  return {
    type: "Feature",
    geometry: row.geometry,
    properties: {
      record_type: row.record_type,
      dataset_label: row.dataset_label,
      source_schema: row.source_schema,
      source_table: row.source_table,
      source_row_id: row.source_row_id,
      caal_id: row.caal_id,
      display_label: row.display_label,
      source_scope: row.source_scope,
      storage_scope: row.storage_scope,
      is_editable: row.is_editable === true || row.is_editable === "true",
      display_geometry:
        row.is_display_geometry === true ||
        row.is_display_geometry === "true",

      display_zoom_band:
        row.display_zoom_band !== null &&
        row.display_zoom_band !== undefined
          ? Number(row.display_zoom_band)
          : null,

      monument_type_path: monumentTypePath,
      monument_type_leaf: monumentTypePath.length
        ? monumentTypePath[monumentTypePath.length - 1]
        : null,

      survey_status: row.survey_status || null,
      site_count: row.site_count ?? null,
      checked: row.checked ?? null,
      grid_cell_count: row.grid_cell_count ?? null,
      checked_cell_count: row.checked_cell_count ?? null
    }
  };
}

function emptyFeatureCollection() {
  return {
    type: "FeatureCollection",
    features: []
  };
}

// ========================================================
// ROUTES
// ============================================================
// EXPORT
const EXPORT_LIMITS = Object.freeze({
  csv: 60000,
  gpkg: 60000,
  kml: 2000,
  geojson: 20000
});

function exportLimitFor(format) {
  const key = String(format || "").trim().toLowerCase();

  return Object.prototype.hasOwnProperty.call(
    EXPORT_LIMITS,
    key
  )
    ? EXPORT_LIMITS[key]
    : null;
}

const EXPORT_STRUCTURED_KML_MAX_SELECTED = 1500;
// Centroids-only roughly halves per-record node cost, so allow a
// larger node budget when the caller has requested it.
const EXPORT_KML_NODE_BUDGET_CENTROIDS = 8000;
const EXPORT_KML_NODE_BUDGET = 4000;        // structured-KML sidebar budget

function buildExportEstimateSql({ whereSql, scopesParam, includeRelated }) {
  // Selection = exactly what /records counts, deduplicated on caal_id_norm.
  // Related = one hop via mv_resource_related_search, re-checked for
  // visibility with the same scope rules, never silently exposing a
  // restricted endpoint (dropped edges are counted, not shown).
  const relatedCtes = includeRelated
    ? `,
    edges AS (
      SELECT
        r.edge_id,
        lower(btrim(r.returned_caal_id)) AS from_norm,
        lower(btrim(r.related_caal_id))  AS to_norm,
        r.relation_type_norm
      FROM ui.mv_resource_related_search r
      JOIN sel_dedup s
        ON lower(btrim(r.returned_caal_id)) = s.caal_id_norm
      WHERE r.related_caal_id IS NOT NULL
        AND ${relatedViewerVisibilitySql("r", "$1", scopesParam)}
    ),
    visible_related AS (
      SELECT DISTINCT v.caal_id_norm
      FROM ${VIEWER_BASE_MV} v
      JOIN (SELECT DISTINCT to_norm FROM edges) e
        ON v.caal_id_norm = e.to_norm
      WHERE ${sourceScopeCaseSql("$1", "v")} = ANY(${scopesParam}::text[])
        AND v.caal_id_norm NOT IN (SELECT caal_id_norm FROM sel_dedup)
    ),
    export_set AS (
      SELECT caal_id_norm FROM sel_dedup
      UNION
      SELECT caal_id_norm FROM visible_related
    ),
    edges_kept AS (
      SELECT e.*
      FROM edges e
      WHERE e.to_norm IN (SELECT caal_id_norm FROM export_set)
    )`
    : `,
    visible_related AS (SELECT NULL::text AS caal_id_norm WHERE false),
    edges_kept AS (
      SELECT NULL::bigint AS edge_id, NULL::text AS from_norm,
             NULL::text AS to_norm, NULL::text AS relation_type_norm
      WHERE false
    )`;

  return `
    WITH sel_dedup AS (
      SELECT DISTINCT v.caal_id_norm, v.record_type, v.source_schema
      FROM ${VIEWER_BASE_MV} v
      ${whereSql}
    )${relatedCtes}
    SELECT
      (SELECT COUNT(*) FROM sel_dedup)::integer            AS selected_record_count,
      (SELECT COUNT(*) FROM visible_related)::integer      AS related_record_count,
      (SELECT COUNT(DISTINCT edge_id) FROM edges_kept)::integer AS unique_relationship_count,
      (SELECT COUNT(*) FROM edges_kept)::integer           AS membership_count,
      (SELECT COUNT(DISTINCT (from_norm, relation_type_norm))
         FROM edges_kept)::integer                         AS relation_folder_count
  `;
}

router.get("/export/estimate", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!requireExportCapability(req, res, session)) return;

  const lang = viewerLangFromReq(req, session);
  const includeRelated = String(req.query.includeRelated || "true") !== "false";
  const centroidsOnly = String(req.query.centroidsOnly || "false") === "true";

  const format = String(
    req.query.format || ""
  ).trim().toLowerCase();

  const cap = exportLimitFor(format);

  if (!cap) {
    return res.status(400).json({
      ok: false,
      error: "invalid_export_format",
      detail: "Choose csv, gpkg or kml."
    });
  }

  try {
    const filter = buildViewerWhereSql({
      req,
      session,
      baseParamIndex: 1,
      tableAlias: "v"
    });

    if (!filter.scopes.length || !filter.recordTypes.length) {
      return res.json({
        ok: true,
        lang,
        includeRelated,
        selectedRecordCount: 0,
        relatedRecordCount: 0,
        totalUniqueRecordCount: 0,
        uniqueRelationshipCount: 0,
        selectedRelationshipMembershipCount: 0,
        eligible: false,
        eligibleWithoutRelated: false,
        kmlMode: null,
        projectedKmlNodeCount: 0,
        limit: cap
      });
    }

    // Visibility scopes for the related-record re-check ride as one
    // extra parameter after everything the filter builder produced.
    const values = filter.values.slice();
    let scopesParam = null;
    if (includeRelated) {
      scopesParam = `$${values.length + 1}`;
      values.push(filter.scopes);
    }

    const sql = buildExportEstimateSql({
      whereSql: filter.whereSql,
      scopesParam,
      includeRelated
    });

    const result = await pool.query(sql, values);
    const row = result.rows[0] || {};

    const selected = Number(row.selected_record_count || 0);
    const related = Number(row.related_record_count || 0);
    const total = selected + related;
    const membership = Number(row.membership_count || 0);
    const relationFolders = Number(row.relation_folder_count || 0);

    // Sidebar-node projection for structured KML:
    // per selected record: its folder + "Primary" subfolder + placemark (3)
    // per kept edge membership: relation entry + duplicate placemark (2)
    // plus one node per distinct (record, relation-type) subfolder.
    const withinCap = total > 0 && total <= cap;
    const perRecordNodes = centroidsOnly ? 2 : 3;
    const perEdgeNodes = centroidsOnly ? 1 : 2;
    const projectedKmlNodeCount =
      selected * perRecordNodes + membership * perEdgeNodes + relationFolders;
 
    const nodeBudget = centroidsOnly
      ? EXPORT_KML_NODE_BUDGET_CENTROIDS
      : EXPORT_KML_NODE_BUDGET;
    const kmlMode = !withinCap
      ? null
      : selected <= EXPORT_STRUCTURED_KML_MAX_SELECTED &&
        projectedKmlNodeCount <= nodeBudget
        ? "structured"
        : "flat";

    return res.json({
      ok: true,
      lang,
      includeRelated,
      selectedRecordCount: selected,
      relatedRecordCount: related,
      totalUniqueRecordCount: total,
      uniqueRelationshipCount: Number(row.unique_relationship_count || 0),
      selectedRelationshipMembershipCount: membership,
      eligible: withinCap,
      eligibleWithoutRelated:
        selected > 0 && selected <= cap,
      kmlMode,
      projectedKmlNodeCount,
      limit: cap
    });
  } catch (error) {
    console.error("viewer export estimate failed", error);
    return res.status(500).json({ ok: false, error: "estimate_failed" });
  }
});

// EXPORT HELPERS
// CACHE LABELS IN NODE (RARELY CHANGE)
const EXPORT_LABEL_CACHE_TTL_MS =
  5 * 60 * 1000;

const exportLabelCache = new Map();

async function loadColumnLabelsCached(
  pool,
  recordType,
  lang
) {
  const cacheKey =
    `${recordType}:${lang}`;

  const cached =
    exportLabelCache.get(
      cacheKey
    );

  const now =
    Date.now();

  if (
    cached &&
    now - cached.loadedAt <
      EXPORT_LABEL_CACHE_TTL_MS
  ) {
    return cached.labels;
  }

  const labels =
    await loadColumnLabels(
      pool,
      recordType,
      lang
    );

  exportLabelCache.set(
    cacheKey,
    {
      labels,
      loadedAt: now
    }
  );

  return labels;
}

function exportColumnAliasMap(
  columns,
  labels
) {
  const displayNames =
    exportDisplayNames(
      columns,
      labels,
      ["fid", "geom"]
    );

  return new Map(
    columns.map(
      (column, index) => [
        column,
        displayNames[index]
      ]
    )
  );
}

function exportDisplayNames(
  columns,
  labels,
  reservedNames = []
) {
  const used = new Set(
    reservedNames.map((name) =>
      String(name).toLocaleLowerCase()
    )
  );

  return columns.map((column) => {
    const translated =
      labels?.get(column);

    const base =
      String(
        translated ||
        prettifyExportName(column) ||
        column
      )
        .replace(/\s+/g, " ")
        .trim() || column;

    let candidate = base;
    let suffix = 2;

    /*
      Duplicate translated labels are possible, particularly for
      repeated measurements or administrative subdivisions.
    */
    while (
      used.has(
        candidate.toLocaleLowerCase()
      )
    ) {
      candidate =
        `${base} (${suffix})`;

      suffix += 1;
    }

    used.add(
      candidate.toLocaleLowerCase()
    );

    return candidate;
  });
}

// ============================================================
// RESULT EXTENT endpoint — true bounds of the filtered result set,
// independent of the current viewport. Powers "zoom to all results".
//
// Add to resourceViewerRoutes.js near the other viewer GET routes
// (e.g. beside /export/estimate). Reuses buildViewerWhereSql, so the
// extent always matches exactly what the results count reflects.
// ============================================================

router.get("/results-extent", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;

  try {
    const filter = buildViewerWhereSql({
      req, session, baseParamIndex: 1, tableAlias: "v"
    });

    // No visible record types / scopes => nothing to fit.
    if (!filter.scopes.length || !filter.recordTypes.length) {
      return res.json({ ok: true, extent: null });
    }

    // ST_Extent over the matching geometries — one row, cheap, and
    // spans the whole result set regardless of what's on screen.
    const sql = `
      SELECT ST_XMin(e) AS min_lon, ST_YMin(e) AS min_lat,
             ST_XMax(e) AS max_lon, ST_YMax(e) AS max_lat
      FROM (
        SELECT ST_Extent(v.geom_4326) AS e
        FROM ${VIEWER_BASE_MV} v
        ${filter.whereSql}
      ) x
      WHERE e IS NOT NULL
    `;

    const result = await viewerReadQuery(req, "results-extent", sql, filter.values);
    const row = result.rows[0];

    if (!row) {
      // Result set has no geometry at all (e.g. only archives/datasets).
      return res.json({ ok: true, extent: null });
    }

    return res.json({
      ok: true,
      extent: [
        Number(row.min_lon), Number(row.min_lat),
        Number(row.max_lon), Number(row.max_lat)
      ]
    });
  } catch (error) {
    if (req.res?.destroyed || error.code === "VIEWER_DISCONNECTED") return;
    console.error("viewer results-extent failed", error);
    return res.status(500).json({ ok: false, error: "extent_failed" });
  }
});


// EXPORT 
// pinned to v7: v8.0.0 (July 2026) rewrote the API to classes; migrate via streamZip() helper once 8.x matures
const archiver = require("archiver");

const fs = require("fs");
const os = require("os");
const path = require("path");
const { writeGeoPackage } = require("./viewerGeoPackage");
const { buildKml } = require("./viewerKml");
const { featureCollectionJson } = require("./viewerGeoJson");

const {
  COMMON_FIELDS,
  fieldsForRecordType,
  commonFields,
  rowValues,
  CONDITIONAL_FIELDS,
  scopeFilterSql,
  vocabArrayJoinsFor,
  EXPORT_SPECS,
  exportTypeRecordsSql,
  labelKeysForRecordType,
  prettifyExportName
} = require("./viewerFieldMap");

const EXPORT_LANG_SUFFIXES = {
  en: "en", ru: "ru", zh: "zh", kk: "kk",
  ky: "ky", tg: "tg", tk: "tk", uz: "uz"
};
const EXPORT_WKT_MAX_CHARS = 30000; // Excel cell limit is 32,767
// Confirm this matches the key used by /cache-status for the base MV:
const EXPORT_BASE_CACHE_KEY = "resource_viewer_base_cache";

// ---------- CSV helpers ----------

function csvCell(value) {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  let s = String(value);
  // Formula-injection guard: neutralise leading =, +, -, @, tab, CR
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  if (/[",\r\n]/.test(s)) s = '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function csvFile(headerCells, rows) {
  const lines = [headerCells.map(csvCell).join(",")];
  for (const row of rows) lines.push(row.map(csvCell).join(","));
  // BOM so Excel opens UTF-8 (Cyrillic/Chinese) correctly
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}

async function timedExportQuery(
  queryable,
  label,
  sql,
  values,
  requestId
) {
  const startedAt = process.hrtime.bigint();

  try {
    const result = await queryable.query(
      sql,
      values
    );

    const elapsedMs =
      Number(
        process.hrtime.bigint() -
        startedAt
      ) / 1_000_000;

    console.log(
      `[viewer/export timing] ` +
      `request=${requestId} ` +
      `phase=${label} ` +
      `rows=${result.rowCount ?? result.rows?.length ?? 0} ` +
      `ms=${elapsedMs.toFixed(1)}`
    );

    return result;
  } catch (error) {
    const elapsedMs =
      Number(
        process.hrtime.bigint() -
        startedAt
      ) / 1_000_000;

    console.error(
      `[viewer/export timing] ` +
      `request=${requestId} ` +
      `phase=${label} ` +
      `failed=true ` +
      `ms=${elapsedMs.toFixed(1)}`
    );

    throw error;
  }
}

// ---------- SQL builders ----------

function exportCtesSql({ whereSql, scopesParam, includeRelated }) {
  // Same selection semantics Stage 1 verified, kept in one place.
  const related = includeRelated
    ? `,
    edges AS (
      SELECT r.edge_id, r.relation_type, r.relation_type_norm,
             r.relation_direction,
             lower(btrim(r.returned_caal_id)) AS from_norm,
             lower(btrim(r.related_caal_id))  AS to_norm
      FROM ui.mv_resource_related_search r
      JOIN sel_dedup s ON lower(btrim(r.returned_caal_id)) = s.caal_id_norm
      WHERE r.related_caal_id IS NOT NULL
        AND ${relatedViewerVisibilitySql("r", "$1", scopesParam)}
    ),
    visible_related AS (
      SELECT DISTINCT v.caal_id_norm
      FROM ${VIEWER_BASE_MV} v
      JOIN (SELECT DISTINCT to_norm FROM edges) e ON v.caal_id_norm = e.to_norm
      WHERE ${sourceScopeCaseSql("$1", "v")} = ANY(${scopesParam}::text[])
        AND v.caal_id_norm NOT IN (SELECT caal_id_norm FROM sel_dedup)
    ),
    export_set AS (
      SELECT caal_id_norm FROM sel_dedup
      UNION
      SELECT caal_id_norm FROM visible_related
    ),
    edges_kept AS (
      SELECT e.* FROM edges e
      WHERE e.to_norm IN (SELECT caal_id_norm FROM export_set)
    )`
    : `,
    export_set AS (SELECT caal_id_norm FROM sel_dedup),
    edges_kept AS (
      SELECT NULL::bigint AS edge_id, NULL::text AS relation_type,
             NULL::text AS relation_type_norm, NULL::text AS relation_direction,
             NULL::text AS from_norm, NULL::text AS to_norm
      WHERE false
    )`;

  return `
    WITH sel_dedup AS (
      SELECT DISTINCT v.caal_id_norm
      FROM ${VIEWER_BASE_MV} v
      ${whereSql}
    )${related}`;
}

/**
 * Body of the `picked` CTE: one row per resource identity, with localised
 * value columns. Extracted so the thin export and each per-type export
 * build on an identical selection and cannot drift apart.
 */
function pickedCteBody(sfx) {
  return `
      SELECT DISTINCT ON (v.caal_id_norm)
        v.caal_id, v.caal_id_norm, v.record_type, v.dataset_label,
        v.display_label,
        COALESCE(v.filter_country_${sfx}, v.filter_country_en,
                 v.filter_country_canonical, v.filter_country) AS country,
        (SELECT string_agg(t, '; ')
           FROM unnest(ARRAY[
             COALESCE(v.list_monument_type1_${sfx}, v.list_monument_type1_en, v.list_monument_type1),
             COALESCE(v.list_monument_type2_${sfx}, v.list_monument_type2_en, v.list_monument_type2),
             COALESCE(v.list_monument_type3_${sfx}, v.list_monument_type3_en, v.list_monument_type3),
             COALESCE(v.list_monument_type4_${sfx}, v.list_monument_type4_en, v.list_monument_type4),
             COALESCE(v.list_monument_type5_${sfx}, v.list_monument_type5_en, v.list_monument_type5),
             COALESCE(v.list_monument_type6_${sfx}, v.list_monument_type6_en, v.list_monument_type6)
           ]) AS t WHERE t IS NOT NULL) AS monument_types,
        array_to_string(v.filter_condition_levels, '; ')     AS condition_levels,
        array_to_string(v.filter_deterioration_causes, '; ') AS deterioration_causes,
        CASE
          WHEN v.filter_risk_levels IS NULL THEN NULL
          WHEN jsonb_typeof(v.filter_risk_levels) = 'array' THEN
            (SELECT string_agg(elem, '; ')
               FROM jsonb_array_elements_text(v.filter_risk_levels) AS t(elem))
          WHEN jsonb_typeof(v.filter_risk_levels) = 'object' THEN
            (SELECT string_agg(key || ': ' || value, '; ')
               FROM jsonb_each_text(v.filter_risk_levels) AS t(key, value))
          ELSE v.filter_risk_levels #>> '{}'
        END                                                 AS risk_levels,
        v.source_schema, v.source_table, v.source_row_id,
        CASE WHEN v.centroid_4326 IS NOT NULL THEN ST_X(v.centroid_4326) END AS centroid_lon,
        CASE WHEN v.centroid_4326 IS NOT NULL THEN ST_Y(v.centroid_4326) END AS centroid_lat,
        wkt.txt      AS geometry_wkt,
        wkt.truncated AS geometry_truncated,
        CASE WHEN v.caal_id_norm IN (SELECT caal_id_norm FROM sel_dedup)
             THEN 'selected' ELSE 'related' END AS export_role
      FROM ${VIEWER_BASE_MV} v
      JOIN export_set es ON es.caal_id_norm = v.caal_id_norm
      CROSS JOIN LATERAL (
        SELECT CASE
                 WHEN v.geom_4326 IS NULL THEN NULL
                 WHEN length(ST_AsText(v.geom_4326)) > ${EXPORT_WKT_MAX_CHARS} THEN NULL
                 ELSE ST_AsText(v.geom_4326)
               END AS txt,
               (v.geom_4326 IS NOT NULL
                AND length(ST_AsText(v.geom_4326)) > ${EXPORT_WKT_MAX_CHARS}) AS truncated
        OFFSET 0
      ) wkt
      ORDER BY v.caal_id_norm, v.record_type
  `;
}

function exportRecordsSql(ctes, sfx) {
  // One row per resource identity; localised value columns fall back
  // lang -> en -> canonical/raw (matches viewer display behaviour).
  return `${ctes}
    , picked AS (${pickedCteBody(sfx)})
    SELECT * FROM picked
    ORDER BY export_role, record_type, caal_id`;
}

function exportRelationshipsSql(ctes, sfx) {
  // One row per edge. When both perspectives were kept (both endpoints
  // selected), the forward row wins; orientation is therefore stable.
  return `${ctes}
    , picked_edge AS (
      SELECT DISTINCT ON (edge_id) *
      FROM edges_kept
      ORDER BY edge_id, (relation_direction = 'forward') DESC
    )
    SELECT
      p.edge_id,
      bf.caal_id       AS from_caal_id,
      bf.display_label AS from_display_label,
      bf.record_type   AS from_record_type,
      COALESCE(lf.label_${sfx}, lf.label_en, p.relation_type) AS relationship,
      bt.caal_id       AS to_caal_id,
      bt.display_label AS to_display_label,
      bt.record_type   AS to_record_type,
      COALESCE(li.label_${sfx}, li.label_en)                  AS inverse_relationship,
      CASE WHEN p.from_norm IN (SELECT caal_id_norm FROM sel_dedup)
           THEN 'selected' ELSE 'related' END AS from_role,
      CASE WHEN p.to_norm IN (SELECT caal_id_norm FROM sel_dedup)
           THEN 'selected' ELSE 'related' END AS to_role
    FROM picked_edge p
    CROSS JOIN LATERAL (
      SELECT caal_id, display_label, record_type FROM ${VIEWER_BASE_MV}
      WHERE caal_id_norm = p.from_norm ORDER BY record_type LIMIT 1
    ) bf
    CROSS JOIN LATERAL (
      SELECT caal_id, display_label, record_type FROM ${VIEWER_BASE_MV}
      WHERE caal_id_norm = p.to_norm ORDER BY record_type LIMIT 1
    ) bt
    LEFT JOIN ui.relation_type_labels lf
      ON lf.relation_type_norm = p.relation_type_norm
     AND lf.relation_direction = p.relation_direction
    LEFT JOIN ui.relation_type_labels li
      ON li.relation_type_norm = p.relation_type_norm
     AND li.relation_direction = CASE p.relation_direction
                                   WHEN 'forward' THEN 'reverse'
                                   ELSE 'forward' END
    ORDER BY p.edge_id`;
}

function pickedGpkgCteBody(sfx) {
  return `
      SELECT DISTINCT ON (v.caal_id_norm, v.record_type, v.source_schema)
        v.caal_id, v.caal_id_norm, v.record_type, v.dataset_label,
        v.display_label,
        COALESCE(v.filter_country_${sfx}, v.filter_country_en,
                 v.filter_country_canonical, v.filter_country) AS country,
        (SELECT string_agg(t, '; ')
           FROM unnest(ARRAY[
             COALESCE(v.list_monument_type1_${sfx}, v.list_monument_type1_en, v.list_monument_type1),
             COALESCE(v.list_monument_type2_${sfx}, v.list_monument_type2_en, v.list_monument_type2),
             COALESCE(v.list_monument_type3_${sfx}, v.list_monument_type3_en, v.list_monument_type3),
             COALESCE(v.list_monument_type4_${sfx}, v.list_monument_type4_en, v.list_monument_type4),
             COALESCE(v.list_monument_type5_${sfx}, v.list_monument_type5_en, v.list_monument_type5),
             COALESCE(v.list_monument_type6_${sfx}, v.list_monument_type6_en, v.list_monument_type6)
           ]) AS t WHERE t IS NOT NULL) AS monument_types,
        array_to_string(v.filter_condition_levels, '; ')     AS condition_levels,
        array_to_string(v.filter_deterioration_causes, '; ') AS deterioration_causes,
        CASE
          WHEN v.filter_risk_levels IS NULL THEN NULL
          WHEN jsonb_typeof(v.filter_risk_levels) = 'array' THEN
            (SELECT string_agg(elem, '; ')
               FROM jsonb_array_elements_text(v.filter_risk_levels) AS t(elem))
          WHEN jsonb_typeof(v.filter_risk_levels) = 'object' THEN
            (SELECT string_agg(key || ': ' || value, '; ')
               FROM jsonb_each_text(v.filter_risk_levels) AS t(key, value))
          ELSE v.filter_risk_levels #>> '{}'
        END                                                 AS risk_levels,
        v.source_schema, v.source_table, v.source_row_id,
        CASE WHEN v.centroid_4326 IS NOT NULL THEN ST_X(v.centroid_4326) END AS centroid_lon,
        CASE WHEN v.centroid_4326 IS NOT NULL THEN ST_Y(v.centroid_4326) END AS centroid_lat,
        ST_AsBinary(v.geom_4326)                            AS geom_wkb,
        CASE WHEN v.geom_4326 IS NOT NULL THEN ST_XMin(v.geom_4326) END AS min_x,
        CASE WHEN v.geom_4326 IS NOT NULL THEN ST_YMin(v.geom_4326) END AS min_y,
        CASE WHEN v.geom_4326 IS NOT NULL THEN ST_XMax(v.geom_4326) END AS max_x,
        CASE WHEN v.geom_4326 IS NOT NULL THEN ST_YMax(v.geom_4326) END AS max_y,
        CASE WHEN v.caal_id_norm IN (SELECT caal_id_norm FROM sel_dedup)
             THEN 'selected' ELSE 'related' END AS export_role
      FROM ${VIEWER_BASE_MV} v
      JOIN export_set es ON es.caal_id_norm = v.caal_id_norm
      ORDER BY v.caal_id_norm, v.record_type, v.source_schema, v.source_row_id
  `;
}

function exportRecordsGpkgSql(ctes, sfx) {
  return `${ctes}
    , picked AS (${pickedGpkgCteBody(sfx)})
    SELECT * FROM picked
    ORDER BY export_role, record_type, caal_id`;
}

function pickedKmlCteBody(sfx, centroidsOnly = false) {
  const geometrySelect =
    centroidsOnly
      ? `NULL::text AS geom_geojson`
      : `ST_AsGeoJSON(
          v.geom_4326
        ) AS geom_geojson`;

  return `
      SELECT DISTINCT ON (v.caal_id_norm, v.record_type, v.source_schema)
        v.caal_id, v.caal_id_norm, v.record_type, v.dataset_label,
        v.display_label,
        COALESCE(v.filter_country_${sfx}, v.filter_country_en,
                 v.filter_country_canonical, v.filter_country) AS country,
        (SELECT string_agg(t, '; ')
           FROM unnest(ARRAY[
             COALESCE(v.list_monument_type1_${sfx}, v.list_monument_type1_en, v.list_monument_type1),
             COALESCE(v.list_monument_type2_${sfx}, v.list_monument_type2_en, v.list_monument_type2),
             COALESCE(v.list_monument_type3_${sfx}, v.list_monument_type3_en, v.list_monument_type3),
             COALESCE(v.list_monument_type4_${sfx}, v.list_monument_type4_en, v.list_monument_type4),
             COALESCE(v.list_monument_type5_${sfx}, v.list_monument_type5_en, v.list_monument_type5),
             COALESCE(v.list_monument_type6_${sfx}, v.list_monument_type6_en, v.list_monument_type6)
           ]) AS t WHERE t IS NOT NULL) AS monument_types,
        array_to_string(v.filter_condition_levels, '; ')     AS condition_levels,
        CASE
          WHEN v.filter_risk_levels IS NULL THEN NULL
          WHEN jsonb_typeof(v.filter_risk_levels) = 'object' THEN
            (SELECT string_agg(key || ': ' || value, '; ')
               FROM jsonb_each_text(v.filter_risk_levels) AS t(key, value))
          WHEN jsonb_typeof(v.filter_risk_levels) = 'array' THEN
            (SELECT string_agg(elem, '; ')
               FROM jsonb_array_elements_text(v.filter_risk_levels) AS t(elem))
          ELSE v.filter_risk_levels #>> '{}'
        END                                                 AS risk_levels,
        v.source_schema, v.source_table, v.source_row_id,
        ${geometrySelect},
        CASE WHEN v.centroid_4326 IS NOT NULL THEN ST_X(v.centroid_4326) END AS centroid_lon,
        CASE WHEN v.centroid_4326 IS NOT NULL THEN ST_Y(v.centroid_4326) END AS centroid_lat,
        CASE WHEN v.caal_id_norm IN (SELECT caal_id_norm FROM sel_dedup)
             THEN 'selected' ELSE 'related' END AS export_role
      FROM ${VIEWER_BASE_MV} v
      JOIN export_set es ON es.caal_id_norm = v.caal_id_norm
      ORDER BY v.caal_id_norm, v.record_type, v.source_schema, v.source_row_id
  `;
}

function exportRecordsKmlSql(ctes, sfx, centroidsOnly = false) {
  return `${ctes}
    , picked AS (
      ${pickedKmlCteBody(
        sfx,
        centroidsOnly
      )}
    )
    SELECT *
    FROM picked
    ORDER BY
      export_role, record_type, caal_id
    `;
}


/**
 * Map of export column name -> localised label for one record type.
 *
 * Label views are keyed on the SOURCE column name ("Primary Name"), so
 * the spec's `raw` is the join key. Labels carry real newlines — they
 * are two-line form labels in the app UI — so whitespace is collapsed.
 *
 * Falls back to a prettified export name for anything unmatched, which
 * means a record type with no label view still reads sensibly.
 */
async function loadColumnLabels(
  pool,
  recordType,
  lang
) {
  const spec =
    EXPORT_SPECS[recordType];

  const keys =
    labelKeysForRecordType(
      recordType
    );

  const labels =
    new Map();

  let rows = [];

  if (
    spec &&
    spec.labelView &&
    keys.length
  ) {
    const sfx =
      EXPORT_LANG_SUFFIXES[lang] ||
      "en";

    const requiredLabelNames =
      [...new Set(
        keys
          .map(({ labelKey }) =>
            labelKey
          )
          .filter(Boolean)
      )];

    try {
      rows = (
        await pool.query(
          `
          SELECT
            label_name,
            COALESCE(
              display_${sfx},
              display_en,
              label_name
            ) AS label
          FROM ${spec.labelView}
          WHERE label_name =
                ANY($1::text[])
          `,
          [requiredLabelNames]
        )
      ).rows;
    } catch (err) {
      console.warn(
        `[viewer/export] labels ` +
        `${recordType}: ` +
        `${err.message} - ` +
        `falling back to prettified names`
      );
    }
  }

  const byName = new Map();

  for (const row of rows) {
    byName.set(
      row.label_name,
      String(row.label || "")
        .replace(/\s+/g, " ")
        .trim()
    );
  }

  for (
    const {
      column,
      labelKey
    } of keys
  ) {
    labels.set(
      column,
      byName.get(labelKey) ||
        prettifyExportName(column)
    );
  }

  return labels;
}

// ---------- Route ----------

router.get("/export", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;
  if (!requireExportCapability(req, res, session)) return;

  const startedMs = Date.now();
  const requestId =
    `${Date.now().toString(36)}-` +
    `${Math.random().toString(36).slice(2, 8)}`;

  const lang = viewerLangFromReq(req, session);
  const sfx = EXPORT_LANG_SUFFIXES[lang] || "en";
  const includeRelated = String(req.query.includeRelated || "true") !== "false";
  const centroidsOnly = String(req.query.centroidsOnly || "false") === "true";
  const relationshipLines = String(req.query.relationshipLines || "false") === "true";
  const format = String(req.query.format || "csv").toLowerCase();

  console.log(
    `[viewer/export timing] ` +
    `request=${requestId} ` +
    `started format=${format}`
  );

  if (!["csv", "gpkg", "kml", "geojson"].includes(format)) {
    return res.status(400).json({
      ok: false, error: "format_not_available",
      detail: "csv, gpkg, kml and geojson are available"
    });
  }

  try {
    const filter = buildViewerWhereSql({
      req, session, baseParamIndex: 1, tableAlias: "v"
    });
    if (!filter.scopes.length || !filter.recordTypes.length) {
      return res.status(400).json({ ok: false, error: "empty_selection" });
    }

    const values = filter.values.slice();
    let scopesParam = null;
    if (includeRelated) {
      scopesParam = `$${values.length + 1}`;
      values.push(filter.scopes);
    }

    // 1. Enforce the cap server-side with the verified estimate
    const estimateSql = buildExportEstimateSql({
      whereSql: filter.whereSql, scopesParam, includeRelated
    });
    const estimateResult =
    await timedExportQuery(
      pool,
      "estimate",
      estimateSql,
      values,
      requestId
    );

  const est =
    estimateResult.rows[0] || {};
    const selected = Number(est.selected_record_count || 0);
    const total = selected + Number(est.related_record_count || 0);
    if (!selected) {
      return res.status(400).json({ ok: false, error: "empty_selection" });
    }
    const cap = exportLimitFor(format);
    if (total > cap) {
      return res.status(413).json({
        ok: false, error: "over_limit",
        totalUniqueRecordCount: total, limit: cap,
        detail: "Narrow the selection, or untick related records"
      });
    }

    if (format === "gpkg") {
      const ctes = exportCtesSql({
        whereSql: filter.whereSql, scopesParam, includeRelated
      });
      const recordRows =
        (await pool.query(exportRecordsGpkgSql(ctes, sfx), values)).rows;
      const relationshipRows = includeRelated
        ? (await pool.query(exportRelationshipsSql(ctes, sfx), values)).rows
        : [];
 
      // ---- per-type layers, mirroring the CSV bundle ----
      // Record types with an export spec get their full column set from the
      // per-type MV; the rest keep the thin common+applicable columns. A
      // failed spec query falls back rather than failing the whole export.
      const gpkgCommonCols = commonFields("gpkg");
      const byRecordType = new Map();
      for (const row of recordRows) {
        const t = row.record_type || "records";
        if (!byRecordType.has(t)) byRecordType.set(t, []);
        byRecordType.get(t).push(row);
      }

      const layers = [];
      for (const [recordType, rows] of [...byRecordType.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))) {

        let layer = null;

        if (EXPORT_SPECS[recordType]) {
          try {
            const typeQuery = exportTypeRecordsSql({
              ctes,
              pickedSql: pickedGpkgCteBody(sfx),
              recordType,
              lang,
              commonCols: gpkgCommonCols,
              format: "gpkg"
            });
            const typeRows = (await pool.query(typeQuery.sql, values)).rows;

            const dropped = rows.length - typeRows.length;
            if (dropped !== 0) {
              console.warn(
                `[viewer/export] gpkg ${recordType}: spec query returned ` +
                `${typeRows.length} of ${rows.length} rows (${dropped} unmatched)`
              );
            }

            const labels =
              await loadColumnLabelsCached(
                pool,
                recordType,
                lang
              );

            const columnAliases =
              exportColumnAliasMap(
                typeQuery.columns,
                labels
              );

            layer = {
              recordType,
              columns: typeQuery.columns,
              columnAliases,
              rows: typeRows
            };
          } catch (err) {
            console.warn(
              `[viewer/export] gpkg ${recordType}: spec query failed, ` +
              `falling back to common columns — ${err.message}`
            );
          }
        }

        if (!layer) {
          const columns =
            fieldsForRecordType(
              recordType,
              "gpkg"
            );

          const labels =
            EXPORT_SPECS[recordType]
              ? await loadColumnLabelsCached(
                  pool,
                  recordType,
                  lang
                )
              : new Map();

          layer = {
            recordType,
            columns,
            columnAliases:
              exportColumnAliasMap(
                columns,
                labels
              ),
            rows
          };
        }
        layers.push(layer);
      }

        let refreshedAt = null;
      try {
        const cache = await pool.query(
          `SELECT COALESCE(checked_at, refreshed_at) AS at
           FROM ui.app_cache_status WHERE cache_key = $1`,
          [EXPORT_BASE_CACHE_KEY]
        );
        refreshedAt = cache.rows[0] ? cache.rows[0].at : null;
      } catch (e) { /* non-fatal */ }
 
      const infoRows = [
        { key: "generated_at", value: new Date().toISOString() },
        { key: "language", value: lang },
        { key: "include_related", value: String(includeRelated) },
        { key: "selected_record_count", value: String(selected) },
        { key: "related_record_count",
          value: String(Number(est.related_record_count || 0)) },
        { key: "relationship_count", value: String(relationshipRows.length) },
        { key: "record_limit", value: String(exportLimitFor(format)) },
        { key: "data_refreshed_at",
          value: refreshedAt ? new Date(refreshedAt).toISOString() : "unknown" },
        { key: "coordinate_reference_system", value: "EPSG:4326 (WGS84 lon/lat)" },
        { key: "geometry_note",
          value: "Full-resolution source geometry; no simplification applied" },
        { key: "filters", value: req.originalUrl.split("?")[1] || "" },
        { key: "source", value: "CAAL Viewer export" }
      ];
 
      const tmpPath = path.join(
        os.tmpdir(),
        `caal_export_${Date.now()}_${Math.random().toString(36).slice(2)}.gpkg`
      );
 
      try {
        writeGeoPackage({
          filePath: tmpPath, layers, relationshipRows, infoRows
        });
      } catch (buildError) {
        fs.rm(tmpPath, { force: true }, () => {});
        throw buildError;
      }
 
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
      const filename = `caal_export_${lang}_${stamp}.gpkg`;
 
      console.log(
        `[viewer export] gpkg lang=${lang} related=${includeRelated} ` +
        `records=${recordRows.length} edges=${relationshipRows.length} ` +
        `ms=${Date.now() - startedMs}`
      );
 
      return res.download(tmpPath, filename, downloadError => {
        fs.rm(tmpPath, { force: true }, () => {});
        if (downloadError) {
          console.error("viewer export gpkg stream failed", downloadError);
        }
      });
    }

    if (format === "kml") {
      const ctes = exportCtesSql({
        whereSql: filter.whereSql, scopesParam, includeRelated
      });
      const kmlRecordsSql =
        exportRecordsKmlSql(
          ctes,
          sfx,
          centroidsOnly
        );

      const recordResult =
        await timedExportQuery(
          pool,
          "kml-records",
          kmlRecordsSql,
          values,
          requestId
        );

      const recordRows =
        recordResult.rows;
      
      let relationshipRows = [];

      if (includeRelated) {
        const relationshipResult =
          await timedExportQuery(
            pool,
            "kml-relationships",
            exportRelationshipsSql(
              ctes,
              sfx
            ),
            values,
            requestId
          );

        relationshipRows =
          relationshipResult.rows;
      }
 
      // Unlike CSV and GPKG, KML keeps ONE flat list of records — buildKml
      // groups them into folders itself. So rather than building separate
      // layers, run each spec query and merge its columns onto the rows
      // already fetched, keyed on caal_id_norm. descriptionHtml then reads
      // spec.kmlFields to decide what goes in the balloon.
      const kmlCommonCols = commonFields("kml");
      const recordTypesPresent = [...new Set(
        recordRows.map(r => r.record_type).filter(Boolean)
      )].sort();

      // enrichment route
      for (const recordType of recordTypesPresent) {
        const spec = EXPORT_SPECS[recordType];

        if (
          !spec ||
          !Array.isArray(spec.kmlFields) ||
          spec.kmlFields.length === 0
        ) {
          continue;
        }
        try {
          const typeQuery = exportTypeRecordsSql({
            ctes,
            pickedSql: pickedKmlCteBody(sfx, centroidsOnly),
            recordType,
            lang,
            commonCols: kmlCommonCols,
            format: "kml"
          });
          const typeResult =
            await timedExportQuery(
              pool,
              `kml-enrich-${recordType}`,
              typeQuery.sql,
              values,
              requestId
            );

          const typeRows =
            typeResult.rows;

          const byKey = new Map();
          for (const row of typeRows) byKey.set(row.caal_id_norm, row);

          let merged = 0;
          for (const row of recordRows) {
            if (row.record_type !== recordType) continue;
            const extra = byKey.get(row.caal_id_norm);
            if (!extra) continue;
            for (const col of typeQuery.columns) {
              if (row[col] === undefined) row[col] = extra[col];
            }
            merged += 1;
          }

          console.log(
            `[viewer/export] kml ${recordType}: enriched ${merged} of ` +
            `${typeRows.length} rows with ${typeQuery.columns.length} columns`
          );
        } catch (err) {
          console.warn(
            `[viewer/export] kml ${recordType}: spec query failed, ` +
            `placemarks keep the common description — ${err.message}`
          );
        }
      }

      const labelsByType = new Map();

      for (const recordType of recordTypesPresent) {
         const spec = EXPORT_SPECS[recordType];

          if (
            !spec ||
            !Array.isArray(spec.kmlFields) ||
            spec.kmlFields.length === 0
          ) {
            continue;
          }

        const labelsStartedAt =
          process.hrtime.bigint();

        const labels =
          await loadColumnLabelsCached(
            pool,
            recordType,
            lang
          );

        const labelsElapsedMs =
          Number(
            process.hrtime.bigint() -
            labelsStartedAt
          ) / 1_000_000;

        console.log(
          `[viewer/export timing] ` +
          `request=${requestId} ` +
          `phase=kml-labels-${recordType} ` +
          `ms=${labelsElapsedMs.toFixed(1)}`
        );

        labelsByType.set(
          recordType,
          labels
        );
}

      // Recompute mode with the same rule the estimate used, honouring centroidsOnly.
      const membership = Number(est.membership_count || 0);
      const relationFolders = Number(est.relation_folder_count || 0);
      const perRecordNodes = centroidsOnly ? 2 : 3;
      const perEdgeNodes = centroidsOnly ? 1 : 2;
      const projectedNodes =
        selected * perRecordNodes + membership * perEdgeNodes + relationFolders;
      const nodeBudget = centroidsOnly ? 8000 : EXPORT_KML_NODE_BUDGET;
      const mode = (selected <= EXPORT_STRUCTURED_KML_MAX_SELECTED &&
                    projectedNodes <= nodeBudget) ? "structured" : "flat";
 
      let refreshedAt = null;
      try {
        const cache = await pool.query(
          `SELECT COALESCE(checked_at, refreshed_at) AS at
           FROM ui.app_cache_status WHERE cache_key = $1`,
          [EXPORT_BASE_CACHE_KEY]
        );
        refreshedAt = cache.rows[0] ? cache.rows[0].at : null;
      } catch (e) { /* non-fatal */ }
 
      const kmlBuildStartedAt =
        process.hrtime.bigint();

      const kml = buildKml({
        recordRows,
        relationshipRows,
        mode,
        options: {
          centroidsOnly,
          relationshipLines
        },
        meta: {
          lang,
          selected,
          related:
            Number(
              est.related_record_count || 0
            ),
          refreshedAt:
            refreshedAt
              ? new Date(
                  refreshedAt
                ).toISOString()
              : null
        },
        labelsByType
      });

      const kmlBuildElapsedMs =
        Number(
          process.hrtime.bigint() -
          kmlBuildStartedAt
        ) / 1_000_000;

      console.log(
        `[viewer/export timing] ` +
        `request=${requestId} ` +
        `phase=kml-build ` +
        `records=${recordRows.length} ` +
        `relationships=${relationshipRows.length} ` +
        `characters=${kml.length} ` +
        `ms=${kmlBuildElapsedMs.toFixed(1)}`
      );
 
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
      const filename = `caal_export_${lang}_${stamp}.kml`;
 
      console.log(
        `[viewer export] ` +
        `request=${requestId} ` +
        `kml ` +
        `lang=${lang} ` +
        `mode=${mode} ` +
        `centroids=${centroidsOnly} ` +
        `lines=${relationshipLines} ` +
        `records=${recordRows.length} ` +
        `edges=${relationshipRows.length} ` +
        `characters=${kml.length} ` +
        `total_ms=${Date.now() - startedMs}`
      );
 
      res.setHeader("Content-Type", "application/vnd.google-earth.kml+xml");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      return res.send(kml);
    }

    // GeoJSON - reuses pickedKmlCteBody — it already emits geom_geojson
    // ============================================================

    if (format === "geojson") {
      const ctes = exportCtesSql({
        whereSql: filter.whereSql, scopesParam, includeRelated
      });

      // pickedKmlCteBody is the only picked body that emits
      // ST_AsGeoJSON(geom_4326), which is exactly what this format needs.
      const recordRows =
        (await pool.query(exportRecordsKmlSql(ctes, sfx), values)).rows;

      let refreshedAt = null;
      try {
        const cache = await pool.query(
          `SELECT COALESCE(checked_at, refreshed_at) AS at
           FROM ui.app_cache_status WHERE cache_key = $1`,
          [EXPORT_BASE_CACHE_KEY]
        );
        refreshedAt = cache.rows[0] ? cache.rows[0].at : null;
      } catch (e) { /* non-fatal */ }

      const geoCommonCols = commonFields("geojson");
      const byRecordType = new Map();
      for (const row of recordRows) {
        const t = row.record_type || "records";
        if (!byRecordType.has(t)) byRecordType.set(t, []);
        byRecordType.get(t).push(row);
      }

      const layerFiles = [];
      const skippedTypes = [];

      for (const [recordType, rows] of [...byRecordType.entries()]
        .sort((a, b) => a[0].localeCompare(b[0]))) {

        // Nothing in this type has geometry — archives today. A
        // FeatureCollection of null geometries is legal but unhelpful,
        // and several desktop tools mishandle it.
        const hasGeometry = rows.some(
          r => r.geom_geojson ||
               (r.centroid_lon !== null && r.centroid_lon !== undefined)
        );
        if (!hasGeometry) {
          skippedTypes.push(`${recordType} (${rows.length})`);
          continue;
        }

        let columns = null;
        let outRows = rows;
        let columnsSource = "common";

        if (EXPORT_SPECS[recordType]) {
          try {
            const typeQuery = exportTypeRecordsSql({
              ctes,
              pickedSql: pickedKmlCteBody(sfx),
              recordType,
              lang,
              commonCols: geoCommonCols,
              format: "geojson"
            });
            const t0 = Date.now();
            outRows = (await pool.query(typeQuery.sql, values)).rows;
            columns = typeQuery.columns;
            columnsSource = "spec";
            console.log(
              `[viewer/export] geojson ${recordType}: ${outRows.length} rows, ` +
              `${columns.length} properties in ${Date.now() - t0}ms`
            );
          } catch (err) {
            console.warn(
              `[viewer/export] geojson ${recordType}: spec query failed, ` +
              `falling back to common columns — ${err.message}`
            );
            outRows = rows;
          }
        }

        if (!columns) columns = fieldsForRecordType(recordType, "geojson");

        layerFiles.push({
          name: `${recordType}_${lang}.geojson`,
          recordType,
          columns,
          rowCount: outRows.length,
          columnsSource,
          content: featureCollectionJson({ rows: outRows, columns })
        });
      }

      // Localised display names for each column, from the record type's
      // label view where one exists. Types without one fall back to
      // prettified export names, so this is safe for RS and vernacular.
      const labelsByType = new Map();
      for (const f of layerFiles) {
        labelsByType.set(
          f.recordType,
          await loadColumnLabels(pool, f.recordType, lang)
        );
      }

      const infoRows = [
        ["generated_at", new Date().toISOString()],
        ["language", lang],
        ["include_related", String(includeRelated)],
        ["selected_record_count", String(selected)],
        ["related_record_count", String(Number(est.related_record_count || 0))],
        ["record_limit", String(exportLimitFor(format))],
        ["data_refreshed_at",
         refreshedAt ? new Date(refreshedAt).toISOString() : "unknown"],
        ["coordinate_reference_system", "EPSG:4326 (WGS84 lon/lat)"],
        ["format_note",
         "RFC 7946 FeatureCollection per record type. Coordinates rounded to 6 decimal places (~10cm)."],
        ["geometry_note",
         skippedTypes.length
           ? `Record types with no geometry are omitted from this bundle: ${skippedTypes.join(", ")}. Use the CSV export for those.`
           : "All exported record types carry geometry."],
        ["column_note",
         "Per-record-type files carry only the properties that apply to that type. A property absent from a file means the concept does not exist for that record type, not that the value is unrecorded."],
        ["filters", req.originalUrl.split("?")[1] || ""],
        ["source", "CAAL Viewer export"]
      ];
      const infoCsv = csvFile(["key", "value"], infoRows);

      const contentsCsv = csvFile(
        ["file", "record_type", "row_count", "column_count",
         "columns_source", "columns", "column_labels"],
        [
          ...layerFiles.map(f => {
            const labels = labelsByType.get(f.recordType);
            return [
              f.name, f.recordType, String(f.rowCount),
              String(f.columns.length), f.columnsSource,
              f.columns.join("; "),
              f.columns.map(c => (labels && labels.get(c)) || c).join("; ")
            ];
          }),
          ["export_information.csv", "(provenance)", String(infoRows.length),
           "2", "common", "key; value", "key; value"]
        ]
      );

      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
      const filename = `caal_export_${lang}_${stamp}.zip`;

      console.log(
        `[viewer export] geojson lang=${lang} related=${includeRelated} ` +
        `files=${layerFiles.length} records=${recordRows.length} ` +
        `ms=${Date.now() - startedMs}`
      );

      res.setHeader("Content-Type", "application/zip");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);

      const zip = archiver("zip", { zlib: { level: 6 } });
      zip.on("error", err => { throw err; });
      zip.pipe(res);
      zip.append(contentsCsv, { name: "contents.csv" });
      for (const f of layerFiles) zip.append(f.content, { name: f.name });
      zip.append(infoCsv, { name: "export_information.csv" });
      await zip.finalize();
      return;
    }

    // 2. Fetch rows (bounded by the cap, so in-memory is fine)
    const ctes = exportCtesSql({
      whereSql: filter.whereSql, scopesParam, includeRelated
    });
    const records = (await pool.query(exportRecordsSql(ctes, sfx), values)).rows;
    const relationships = includeRelated
      ? (await pool.query(exportRelationshipsSql(ctes, sfx), values)).rows
      : [];

    // 3. Data-currency stamp for export_information
    let refreshedAt = null;
    try {
      const cache = await pool.query(
        `SELECT COALESCE(checked_at, refreshed_at) AS at
         FROM ui.app_cache_status WHERE cache_key = $1`,
        [EXPORT_BASE_CACHE_KEY]
      );
      refreshedAt = cache.rows[0] ? cache.rows[0].at : null;
    } catch (e) { /* non-fatal */ }

    // 4. Compose the CSV bundle.
    //    records.csv  - common columns only, every row
    //    <type>.csv   - one per record type present, with that type's columns
    //    contents.csv - what is in the zip and what each file's columns are
    const commonCols = commonFields("csv");
    const recordsCsv = csvFile(
      commonCols,
      records.map(r => rowValues(r, commonCols))
    );

    const byRecordType = new Map();
    for (const r of records) {
      const t = r.record_type || "unknown";
      if (!byRecordType.has(t)) byRecordType.set(t, []);
      byRecordType.get(t).push(r);
    }

    // Record types with an export spec get the full column set from their
    // own MV; everything else keeps the thin common+applicable columns.
    // A failed rich query falls back rather than failing the whole export,
    // and the contents records which path each file took.
    const layerFiles = [];
    for (const [recordType, rows] of [...byRecordType.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))) {

      let file = null;

      if (EXPORT_SPECS[recordType]) {
        try {
          const typeQuery = exportTypeRecordsSql({
            ctes,
            pickedSql: pickedCteBody(sfx),
            recordType,
            lang,
            commonCols
          });
          const typeRows = (await pool.query(typeQuery.sql, values)).rows;

          const labels =
            await loadColumnLabelsCached(
              pool,
              recordType,
              lang
            );

          const displayHeaders =
            exportDisplayNames(
              typeQuery.columns,
              labels
            );

          // An inner join to the per-type MV can silently drop rows the
          // thin query found — e.g. a workspace whose MV does not exist.
          const dropped = rows.length - typeRows.length;
          if (dropped !== 0) {
            console.warn(
              `[viewer/export] ${recordType}: spec query returned ` +
              `${typeRows.length} of ${rows.length} rows (${dropped} unmatched)`
            );
          }

          file = {
            name: `${recordType}_${lang}.csv`,
            recordType,
            /* Stable machine keys used to retrieve row values. */
            columns: typeQuery.columns,
            /* Requested-language labels written into the first row of the CSV.*/
            displayHeaders,
            rowCount: typeRows.length,
            columnsSource:
              dropped === 0
                ? "spec"
                : `spec (${dropped} rows unmatched)`,

            content: csvFile(displayHeaders,            // visible CSV header
              typeRows.map((row) =>
                    rowValues(row, typeQuery.columns))) // data lookup
          };
        } catch (err) {
          console.warn(
            `[viewer/export] ${recordType}: spec query failed, ` +
            `falling back to common columns — ${err.message}`
          );
        }
      }

      if (!file) {
        const columns = fieldsForRecordType(recordType, "csv");

        const labels =
          EXPORT_SPECS[recordType]
            ? await loadColumnLabelsCached(
                pool,
                recordType,
                lang
              )
            : new Map();

        const displayHeaders = exportDisplayNames(columns, labels);

        file = {
          name: `${recordType}_${lang}.csv`,
          recordType,
          columns,
          displayHeaders,
          rowCount: rows.length,
          columnsSource: "common",
          content: csvFile(displayHeaders, rows.map((row) =>
                  rowValues(row, columns)))
        };
      }

      layerFiles.push(file);
    }

    const RELATIONSHIP_HEADER = [
      "edge_id","from_caal_id","from_display_label","from_record_type",
      "from_role","relationship","to_caal_id","to_display_label",
      "to_record_type","to_role","inverse_relationship"
    ];
    const relationshipsCsv = csvFile(
      RELATIONSHIP_HEADER,
      relationships.map(r => RELATIONSHIP_HEADER.map(f => r[f]))
    );

    const infoRows = [
      ["generated_at", new Date().toISOString()],
      ["language", lang],
      ["include_related", String(includeRelated)],
      ["selected_record_count", String(selected)],
      ["related_record_count", String(Number(est.related_record_count || 0))],
      ["relationship_count", String(relationships.length)],
      ["record_limit", String(exportLimitFor(format))],
      ["data_refreshed_at", refreshedAt ? new Date(refreshedAt).toISOString() : "unknown"],
      ["coordinate_reference_system", "EPSG:4326 (WGS84 lon/lat)"],
      ["geometry_note",
       `geometry_wkt omitted and geometry_truncated=true when WKT exceeds ${EXPORT_WKT_MAX_CHARS} chars; use centroid or a GIS format for full geometry`],
      ["column_note",
       "Per-record-type files carry only the columns that apply to that type. A column absent from a file means the concept does not exist for that record type, not that the value is unrecorded."],
      ["filters", req.originalUrl.split("?")[1] || ""],
      ["source", "CAAL Viewer export"]
    ];
    const infoCsv = csvFile(["key", "value"], infoRows);

    const manifestCsv = csvFile(
      [ "file",
        "record_type",
        "row_count",
        "column_count",
        "columns_source",
        "machine_columns",
        "display_headers"
      ],
      [
        [`records_${lang}.csv`, "(all types)", String(records.length),
         String(commonCols.length), "common", commonCols.join("; "), commonCols.join("; ")],
        ...layerFiles.map(
          (file) => [
            file.name,
            file.recordType,
            String(file.rowCount),
            String(file.columns.length),
            file.columnsSource,
            file.columns.join("; "),
            file.displayHeaders.join("; ")
          ]
        ),
        ...(includeRelated ? [[
          `relationships_${lang}.csv`, "(edges)", String(relationships.length),
          String(RELATIONSHIP_HEADER.length), "common",
          RELATIONSHIP_HEADER.join("; "), RELATIONSHIP_HEADER.join("; ")
        ]] : []),
        ["export_information.csv", "(provenance)", String(infoRows.length),
         "2", "common", "key; value", "key; value"]
      ]
    );

    // 5. Stream the zip
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, "");
    const filename = `caal_export_${lang}_${stamp}.zip`;
    res.setHeader("Content-Type", "application/zip");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);

    const zip = archiver("zip", { zlib: { level: 6 } });
    zip.on("error", err => { throw err; });
    zip.pipe(res);
    zip.append(manifestCsv, { name: "contents.csv" });
    zip.append(recordsCsv, { name: `records_${lang}.csv` });
    for (const f of layerFiles) zip.append(f.content, { name: f.name });
    if (includeRelated) zip.append(relationshipsCsv, { name: `relationships_${lang}.csv` });
    zip.append(infoCsv, { name: "export_information.csv" });
    await zip.finalize();

    console.log(
      `[viewer export] csv lang=${lang} related=${includeRelated} ` +
      `records=${records.length} edges=${relationships.length} ` +
      `ms=${Date.now() - startedMs}`
    );
  } catch (error) {
    console.error("viewer export failed", error);
    if (!res.headersSent) {
      res.status(500).json({ ok: false, error: "export_failed" });
    } else {
      res.end();
    }
  }
});



// cache status bar read endpoint
router.get("/cache-status", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;

  try {
    const result = await pool.query(
      `
      SELECT
        cache_key,
        refreshed_at,
        refreshed_by,
        checked_at,
        checked_by,
        COALESCE(checked_at, refreshed_at) AS display_at,
        note
      FROM ui.app_cache_status
      WHERE cache_key = 'resource_viewer_base_cache'
      LIMIT 1
      `
    );

    return res.json({
      ok: true,
      status: result.rows[0] || null
    });
  } catch (error) {
    console.error("Viewer cache status fetch failed:", error);

    return res.status(500).json({
      ok: false,
      error: "Viewer cache status fetch failed",
      detail: error.message
    });
  }
});

router.get("/lookups", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;

  const lang = viewerLangFromReq(req, session);
  const fallbackLang = fallbackViewerLang(lang);

  try {
    const [countriesResult, monumentTypesResult] = await Promise.all([
      pool.query(
        `
        SELECT
          canonical_value AS value,
          COALESCE(display_${lang}, display_${fallbackLang}, display_en, canonical_value) AS label,
          sort_order,
          jsonb_build_object(
            'canonical_value', canonical_value,
            'display_en', display_en,
            'display_${lang}', display_${lang},
            'display_${fallbackLang}', display_${fallbackLang}
          ) AS raw
        FROM ui.v_lkp_countries
        WHERE canonical_value IS NOT NULL
        ORDER BY sort_order NULLS LAST, label
        `
      ),

      pool.query(
        `
        SELECT
          concept_id AS value,
          concept_id,
          parent_id,
          level,
          COALESCE(display_${lang}, display_${fallbackLang}, display_en, label_en, concept_id) AS label,
          COALESCE(display_${lang}, display_${fallbackLang}, display_en, canonical_value, concept_id) AS chip_label,
          NULL::text AS disambiguation_label,
          sort_order,
          jsonb_build_object(
            'concept_id', concept_id,
            'parent_id', parent_id,
            'canonical_value', canonical_value,
            'display_en', display_en,
            'display_${lang}', display_${lang},
            'display_${fallbackLang}', display_${fallbackLang},
            'level', level,
            'sort_order', sort_order
          ) AS raw
        FROM ui.v_lkp_site_types_context
        WHERE concept_id IS NOT NULL
          AND btrim(concept_id) <> ''
        ORDER BY sort_order NULLS LAST, display_en
        `
      )
    ]);

    return res.json({
      ok: true,
      page: "viewer",
      language: lang,
      fieldApplicability: CONDITIONAL_FIELDS,
      lookups: {
        country: countriesResult.rows,
        monument_type: monumentTypesResult.rows,
        monument_type_tree: monumentTypesResult.rows
      }
    });
  } catch (error) {
    console.error("Resource viewer lookups failed:", error);

    return res.status(500).json({
      ok: false,
      error: "Failed to load viewer lookups",
      detail: error.message
    });
  }
});


router.get("/labels", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;

  const lang = viewerLangFromReq(req, session);
  const fallbackLang = fallbackViewerLang(lang);

  try {
    const result = await pool.query(
      `
      SELECT
        key AS label_name,
        COALESCE(
          display_${lang},
          display_${fallbackLang},
          display_en,
          key
        ) AS label
      FROM ui.app_translations
      WHERE
        key LIKE 'viewer_%'
        OR key IN (
          'advanced_filters',
          'hide_advanced_filters',
          'clear_filters',
          'results',
          'previous',
          'next',
          'page_x',
          'page_x_of_y',
          'none_recorded',
          'not_recorded',
          'read_only',
          'monuments_workspace_records',
          'monuments_national_records',
          'monuments_other_records',
          'monuments_all_records'
        )

      UNION ALL

      SELECT
        label_name,
        COALESCE(
          display_${lang},
          display_${fallbackLang},
          display_en,
          label_name
        ) AS label
      FROM ui.v_label_viewer

      ORDER BY label_name
      `
    );

    const labels = {};

    for (const row of result.rows) {
      labels[row.label_name] = row.label;
    }

    return res.json({
      ok: true,
      lang,
      labels
    });
  } catch (error) {
    console.error("Resource viewer labels failed:", error);

    return res.status(500).json({
      ok: false,
      error: "Failed to load viewer labels",
      detail: error.message
    });
  }
});


// Histogram population: ordinary Viewer filters, deliberately without the map interval.
// Approved interpretations only; same central Viewer permission boundary.
router.get("/cultural-periods", async (req,res) => {
  const session=requireSession(req,res);
  if (!session) return;
  const policy=getViewerAccessPolicy(session);
  if (!viewerChronologyAllowed(session) || !policy.can_view_precise_geometry || !policy.allowed_scopes.includes('all_caal')) return res.status(403).json({ok:false,error:"Central CAAL Viewer required"});
  try {
    const {rows}=await viewerReadQuery(req, "cultural-periods", `SELECT a.extent_id,a.concept_id,a.revision,a.title,a.extent_type,a.start_year,a.end_year,a.date_range,a.source_reference,a.source_uri,a.method,a.uncertainty_note,COALESCE(c.label_en,a.concept_id) AS concept_label,ST_AsGeoJSON(a.geom,15)::json AS geometry FROM cultural_period_extents.v_approved a LEFT JOIN ui.v_lkp_cultural_periods_context c ON c.concept_id=a.concept_id ORDER BY a.extent_id LIMIT 10001`);
    if(rows.length>10000) return res.status(413).json({ok:false,error:"Extent population exceeds limit"});
    res.set("Cache-Control","no-store");res.json({ok:true,extents:rows});
  } catch(error) {
    if (req.res?.destroyed || error.code === "VIEWER_DISCONNECTED") return;
    console.error("Viewer cultural periods:",error);res.status(500).json({ok:false,error:"Unable to load cultural periods"});}
});

// Concept catalogue is independent of geometry visibility and chronological selection.
router.get("/cultural-period-concepts", async (req,res) => {
  const session=requireSession(req,res);
  if (!session) return;
  const policy=getViewerAccessPolicy(session);
  if (!viewerChronologyAllowed(session) || !policy.can_view_precise_geometry || !policy.allowed_scopes.includes('all_caal')) return res.status(403).json({ok:false,error:"Central CAAL Viewer required"});
  try {
    const filter=buildViewerWhereSql({req:{query:{scopes:req.query.scopes,recordTypes:"monument"}},session,tableAlias:"v"});
    const counts=await viewerReadQuery(req, "cultural-period-concepts", `SELECT cp.id AS concept_id, count(DISTINCT m.id)::integer AS monument_count
      FROM ${VIEWER_BASE_MV} v JOIN ui.mv_monuments_caal m ON v.source_row_id=m.id::text
      CROSS JOIN LATERAL unnest(m.cultural_periods_arr) AS cp(id)
      ${filter.whereSql} AND v.record_type='monument' AND v.source_schema='public' AND v.source_table='CAAL_Monuments'
      GROUP BY cp.id`,filter.values);
    const concepts=await viewerReadQuery(req, "cultural-period-concepts", `SELECT concept_id, parent_id, label_en, date_from AS start_year,date_to AS end_year,date_range,is_selectable,
       to_jsonb(c)->>'scope_note_en' AS scope_note,
       jsonb_build_object('en',label_en,'ru',label_ru,'zh',label_zh,'kk',label_kk,'ky',label_ky,'tg',label_tg,'tk',label_tk,'uz',label_uz) AS labels
       FROM ui.v_lkp_cultural_periods_context c ORDER BY sort_order NULLS LAST,concept_id`);
    const map=new Map(counts.rows.map(r=>[r.concept_id,r.monument_count]));
    res.set("Cache-Control","no-store");res.json({ok:true,concepts:concepts.rows.map(c=>({...c,monument_count:map.get(c.concept_id)||0}))});
  } catch(error) {
    if (req.res?.destroyed || error.code === "VIEWER_DISCONNECTED") return;
    console.error("Viewer cultural period concepts:",error);res.status(500).json({ok:false,error:"Unable to load cultural period concepts"});}
});

router.get("/chronology", async (req,res) => {
  const session=requireSession(req,res);
  if (!session) return;
  if (!viewerChronologyAllowed(session)) return res.status(403).json({ok:false,error:"Central CAAL Viewer required"});
  try {
    const query={...req.query,recordTypes:"monument"};
    delete query.chronoFrom; delete query.chronoTo;
    const filter=buildViewerWhereSql({req:{query},session,tableAlias:"v"});
    const {rows}=await viewerReadQuery(req, "chronology", `SELECT DISTINCT m.id, v.caal_id, v.display_label, v.dataset_label, v.source_schema, v.source_table, v.source_row_id, ${sourceScopeCaseSql("$1", "v")} AS source_scope, ${storageScopeCaseSql("v")} AS storage_scope, ${isEditableSql("$1", "v", session)} AS is_editable, ST_X(m.geom) AS lng, ST_Y(m.geom) AS lat, m."Start Date" AS start_year, m."End Date" AS end_year, m."Descriptive Date" AS descriptive_date, m.cultural_periods_arr AS period_ids,
      v.filter_monument_type_concept_ids AS monument_type_ids,
      v.filter_monument_types AS monument_types
      FROM ${VIEWER_BASE_MV} v JOIN ui.mv_monuments_caal m ON v.source_row_id=m.id::text
      ${filter.whereSql} AND v.record_type='monument' AND v.source_schema='public' AND v.source_table='CAAL_Monuments'
      ORDER BY v.display_label NULLS LAST, v.caal_id, v.source_row_id
      LIMIT 100001`,filter.values);
    if(rows.length>100000) return res.status(413).json({ok:false,error:"Chronology population exceeds limit"});
    if (res.destroyed) return;
    const concepts=await viewerReadQuery(req, "chronology", `SELECT concept_id AS id,date_from AS start_year,date_to AS end_year FROM ui.v_lkp_cultural_periods_context`);
    if (res.destroyed) return;
    const monumentTypes=await viewerReadQuery(req, "chronology", `SELECT concept_id AS id,parent_id AS parent FROM ui.v_lkp_site_types_context WHERE concept_id IS NOT NULL`);
    if (res.destroyed) return;
    res.set("Cache-Control","no-store");
    res.json({ok:true,records:rows,concepts:concepts.rows,monument_type_tree:monumentTypes.rows});
  } catch(error) {
    if (req.res?.destroyed || error.code === "VIEWER_DISCONNECTED") return;
    console.error("Viewer chronology:",error); res.status(500).json({ok:false,error:"Unable to load chronology"}); }
});

router.get("/records", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;

  const limit = parseLimit(req.query.limit);
  const offset = parseOffset(req.query.offset);
  const lang = viewerLangFromReq(req, session);

  try {
    const filter = buildViewerWhereSql({
      req,
      session,
      baseParamIndex: 1,
      tableAlias: "v"
    });

    if (!filter.scopes.length || !filter.recordTypes.length) {
      return res.json({
        ok: true,
        records: [],
        total: 0,
        limit,
        offset,
        scopes: filter.scopes,
        record_types: filter.recordTypes,
        record_type_counts: {}
      });
    }

    const countsResult = await viewerReadQuery(req, "records",
      `
      SELECT
        v.record_type,
        COUNT(*)::integer AS count
      FROM ${VIEWER_BASE_MV} v
      ${filter.whereSql}
      GROUP BY v.record_type
      ORDER BY v.record_type
      `,
      filter.values
    );

    const recordTypeCounts = {};

    countsResult.rows.forEach((row) => {
      recordTypeCounts[row.record_type] = Number(row.count || 0);
    });

    // The Viewer group summary does not consume the page of enriched cards.
    // Keep the original response for existing clients; group pages still use records-by-type.
    if (res.destroyed) return;
    if (req.query.summaryOnly === "1") {
      return res.json({
        ok: true, records: [],
        total: Object.values(recordTypeCounts).reduce((sum, count) => sum + count, 0),
        limit, offset, scopes: filter.scopes, record_types: filter.recordTypes,
        record_type_counts: recordTypeCounts
      });
    }

    const limitParam = filter.values.length + 1;
    const offsetParam = filter.values.length + 2;

    const result = await viewerReadQuery(req, "records",
      `
      WITH filtered AS (
        SELECT
          v.record_type,
          v.source_schema,
          v.source_table,
          v.source_row_id,
          v.caal_id,
          lower(btrim(v.caal_id)) AS caal_id_norm,
          v.display_label,
          COUNT(*) OVER()::integer AS total_count
        FROM ${VIEWER_BASE_MV} v
        ${filter.whereSql}
      ),
      page AS (
        SELECT *
        FROM filtered
        ORDER BY
          CASE record_type
            WHEN 'monument' THEN 1
            WHEN 'rs3_poly' THEN 2
            WHEN 'rs3_line' THEN 3
            WHEN 'rs3_group' THEN 4
            WHEN 'vernacular' THEN 5
            WHEN 'archive' THEN 6
            WHEN 'institution' THEN 7
            WHEN 'dataset' THEN 8
            WHEN 'cartography' THEN 9
            ELSE 99
          END,
          display_label NULLS LAST,
          caal_id
        LIMIT $${limitParam}
        OFFSET $${offsetParam}
      )
            SELECT
        p.record_type,
        b.dataset_label,
        p.source_schema,
        p.source_table,
        p.source_row_id,
        p.caal_id,
        p.display_label,
        p.total_count,
        ${sourceScopeCaseSql("$1", "b")} AS source_scope,
        ${storageScopeCaseSql("b")} AS storage_scope,
        ${isEditableSql("$1", "b", session)} AS is_editable,

        ${viewerDisplayJsonSql("b", lang)} AS display,
        ${viewerMonumentTypePathDisplaySql("b", lang)} AS monument_type_path,
        ${viewerMonumentTypeConceptPathSql("b")} AS monument_type_concept_path,
        ${viewerCanonicalJsonSql("b")} AS canonical,

        CASE
          WHEN b.centroid_4326 IS NOT NULL THEN
            ST_AsGeoJSON(b.centroid_4326, 6)::json
          ELSE NULL::json
        END AS geometry,

        jsonb_build_object(
          'Monument type1', b.list_monument_type1,
          'Monument type2', b.list_monument_type2,
          'Monument type3', b.list_monument_type3,
          'Monument type4', b.list_monument_type4,
          'Monument type5', b.list_monument_type5,
          'Monument type6', b.list_monument_type6,
          'Interpretation', b.list_interpretation,
          'Comments', b.list_comments,
          'Notes on Condition', b.list_notes_condition,
          'Notes on Risk', b.list_notes_risk,

          'Content Type',
            COALESCE(
              archive_public."Content Type"::text,
              archive_kz."Content Type"::text,
              archive_kg."Content Type"::text
            )
        ) AS raw,

        rel.relation_summary
      FROM page p
      JOIN ${VIEWER_BASE_MV} b
        ON  b.source_schema = p.source_schema
        AND b.source_table  = p.source_table
        AND b.source_row_id = p.source_row_id
        AND b.record_type   = p.record_type
      LEFT JOIN public."CAAL_Archive" archive_public
        ON p.record_type = 'archive'
        AND p.source_schema = 'public'
        AND p.source_table = 'CAAL_Archive'
        AND archive_public.id::text = p.source_row_id

      LEFT JOIN kz."CAAL_Archive" archive_kz
        ON p.record_type = 'archive'
        AND p.source_schema = 'kz'
        AND p.source_table = 'CAAL_Archive'
        AND archive_kz.id::text = p.source_row_id
      LEFT JOIN kg."CAAL_Archive" archive_kg
        ON p.record_type = 'archive'
        AND p.source_schema = 'kg'
        AND p.source_table = 'CAAL_Archive'
        AND archive_kg.id::text = p.source_row_id
      LEFT JOIN LATERAL (
        SELECT jsonb_build_object(
          'count', COUNT(r.edge_id)::integer,
          'items', COALESCE(
            jsonb_agg(
              jsonb_build_object(
                'edge_id', r.edge_id,
                'relation_type', r.relation_type,
                'relation_type_norm', r.relation_type_norm,
                'relation_direction', r.relation_direction,
                'related_record_type', r.related_record_type,
                'related_dataset_label', r.related_dataset_label,
                'related_caal_id', r.related_caal_id,
                'related_display_label', r.related_display_label,
                'related_source_schema', r.related_source_schema,
                'related_source_table', r.related_source_table,
                'related_source_row_id', r.related_source_row_id
              )
              ORDER BY
                r.related_record_type,
                r.related_display_label NULLS LAST,
                r.related_caal_id
            ) FILTER (WHERE r.edge_id IS NOT NULL),
            '[]'::jsonb
          )
        ) AS relation_summary
        FROM ui.mv_resource_related_search r
        WHERE lower(btrim(r.returned_caal_id)) = p.caal_id_norm
          AND ${relatedViewerVisibilitySql("r", "$1", "$2")}
      ) rel ON true
      ORDER BY
        CASE p.record_type
          WHEN 'rs3_poly'    THEN 1
          WHEN 'rs3_line'    THEN 2
          WHEN 'rs3_group'   THEN 3
          WHEN 'institution' THEN 4
          WHEN 'vernacular'  THEN 5
          ELSE 99
        END,
        p.display_label NULLS LAST,
        p.caal_id
      `,
      [...filter.values, limit, offset]
    );

    const total = result.rows[0]?.total_count
      ? Number(result.rows[0].total_count)
      : 0;

    return res.json({
      ok: true,
      records: result.rows.map(buildViewerRecord),
      total,
      limit,
      offset,
      scopes: filter.scopes,
      record_types: filter.recordTypes,
      record_type_counts: recordTypeCounts
    });
  } catch (error) {
    if (req.res?.destroyed || error.code === "VIEWER_DISCONNECTED") return;
    console.error("Resource viewer records failed:", error);

    return res.status(500).json({
      ok: false,
      error: "Failed to load viewer records",
      detail: error.message
    });
  }
});

router.get("/records-by-type", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;

  const recordType = String(req.query.recordType || req.query.record_type || "").trim();
  const limit = parseLimit(req.query.limit);
  const offset = parseOffset(req.query.offset);
  const lang = viewerLangFromReq(req, session);

  if (!ALLOWED_RECORD_TYPES.has(recordType)) {
    return res.status(400).json({
      ok: false,
      error: "Invalid record type"
    });
  }

  try {
    // The authenticated chronology snapshot has already evaluated MT/CP/date filters.
    // Explicit IDs are only an authorised record lookup; session, scope and all other filters still apply.
    const fastPage = req.query.chronologyPageIds !== undefined;
    let pageIds = [];
    let filterReq = req;
    if (fastPage) {
      if (!viewerChronologyAllowed(session) || recordType !== "monument") return res.status(403).json({ok:false,error:"Central CAAL chronology required"});
      pageIds = unique(parseCsvParam(req.query.chronologyPageIds));
      if (pageIds.length > limit || pageIds.some(id => !/^\d{1,18}$/.test(id))) return res.status(400).json({ok:false,error:"Invalid chronology record page"});
      const query = {...req.query,recordTypes:"monument"};
      for (const name of ["chronoFrom","chronoTo","monumentTypes","culturalPeriods"]) delete query[name];
      filterReq = {query};
    }
    const filter = buildViewerWhereSql({
      req: filterReq,
      session,
      baseParamIndex: 1,
      tableAlias: "v"
    });

    if (!filter.scopes.length || !filter.recordTypes.length) {
      return res.json({
        ok: true,
        records: [],
        total: 0,
        limit,
        offset,
        record_type: recordType
      });
    }

    if (fastPage) {
      filter.whereSql += ` AND v.source_schema='public' AND v.source_table='CAAL_Monuments' AND v.source_row_id = ANY($${filter.values.length+1}::text[])`;
      filter.values.push(pageIds);
    }
    const recordTypeParam = filter.values.length + 1;
    const limitParam = filter.values.length + 2;
    const offsetParam = filter.values.length + 3;

    const result = await viewerReadQuery(req, "records-by-type",
      `
      WITH filtered AS (
        SELECT
          v.record_type,
          v.source_schema,
          v.source_table,
          v.source_row_id,
          v.caal_id,
          lower(btrim(v.caal_id)) AS caal_id_norm,
          v.display_label,
          COUNT(*) OVER()::integer AS total_count
        FROM ${VIEWER_BASE_MV} v
        ${filter.whereSql}
          AND v.record_type = $${recordTypeParam}
      ),
      page AS (
        SELECT *
        FROM filtered
        ORDER BY
          display_label NULLS LAST,
          caal_id
        LIMIT $${limitParam}
        OFFSET $${offsetParam}
      )
      SELECT
        p.record_type,
        b.dataset_label,
        p.source_schema,
        p.source_table,
        p.source_row_id,
        p.caal_id,
        p.display_label,
        p.total_count,

        ${sourceScopeCaseSql("$1", "b")} AS source_scope,
        ${storageScopeCaseSql("b")} AS storage_scope,
        ${isEditableSql("$1", "b", session)} AS is_editable,

        ${viewerDisplayJsonSql("b", lang)} AS display,
        ${viewerMonumentTypePathDisplaySql("b", lang)} AS monument_type_path,
        ${viewerMonumentTypeConceptPathSql("b")} AS monument_type_concept_path,
        ${viewerCanonicalJsonSql("b")} AS canonical,

        CASE
          WHEN b.centroid_4326 IS NOT NULL THEN
            ST_AsGeoJSON(b.centroid_4326, 6)::json
          ELSE NULL::json
        END AS geometry,

        jsonb_build_object(
          'Monument type1', b.list_monument_type1,
          'Monument type2', b.list_monument_type2,
          'Monument type3', b.list_monument_type3,
          'Monument type4', b.list_monument_type4,
          'Monument type5', b.list_monument_type5,
          'Monument type6', b.list_monument_type6,
          'Interpretation', b.list_interpretation,
          'Comments', b.list_comments,
          'Notes on Condition', b.list_notes_condition,
          'Notes on Risk', b.list_notes_risk,

          'Content Type',
            COALESCE(
              archive_public."Content Type"::text,
              archive_kz."Content Type"::text,
              archive_kg."Content Type"::text
            )
        ) AS raw,

        rel.relation_summary
      FROM page p
      JOIN ${VIEWER_BASE_MV} b
        ON  b.source_schema = p.source_schema
        AND b.source_table  = p.source_table
        AND b.source_row_id = p.source_row_id
        AND b.record_type   = p.record_type
      LEFT JOIN public."CAAL_Archive" archive_public
        ON p.record_type = 'archive'
        AND p.source_schema = 'public'
        AND p.source_table = 'CAAL_Archive'
        AND archive_public.id::text = p.source_row_id

      LEFT JOIN kz."CAAL_Archive" archive_kz
        ON p.record_type = 'archive'
        AND p.source_schema = 'kz'
        AND p.source_table = 'CAAL_Archive'
        AND archive_kz.id::text = p.source_row_id
      LEFT JOIN kg."CAAL_Archive" archive_kg
        ON p.record_type = 'archive'
        AND p.source_schema = 'kg'
        AND p.source_table = 'CAAL_Archive'
        AND archive_kg.id::text = p.source_row_id

      LEFT JOIN LATERAL (
        SELECT jsonb_build_object(
          'count', COUNT(r.edge_id)::integer,
          'items', COALESCE(
            jsonb_agg(
              jsonb_build_object(
                'edge_id', r.edge_id,
                'relation_type', r.relation_type,
                'relation_type_norm', r.relation_type_norm,
                'relation_direction', r.relation_direction,
                'related_record_type', r.related_record_type,
                'related_dataset_label', r.related_dataset_label,
                'related_caal_id', r.related_caal_id,
                'related_display_label', r.related_display_label,
                'related_source_schema', r.related_source_schema,
                'related_source_table', r.related_source_table,
                'related_source_row_id', r.related_source_row_id
              )
              ORDER BY
                r.related_record_type,
                r.related_display_label NULLS LAST,
                r.related_caal_id
            ) FILTER (WHERE r.edge_id IS NOT NULL),
            '[]'::jsonb
          )
        ) AS relation_summary
        FROM ui.mv_resource_related_search r
        WHERE lower(btrim(r.returned_caal_id)) = p.caal_id_norm
          AND ${relatedViewerVisibilitySql("r", "$1", "$2")}
      ) rel ON true
      ORDER BY
        p.display_label NULLS LAST,
        p.caal_id
      `,
      [
        ...filter.values,
        recordType,
        limit,
        fastPage ? 0 : offset
      ]
    );

    const total = result.rows[0]?.total_count
      ? Number(result.rows[0].total_count)
      : 0;

    return res.json({
      ok: true,
      records: result.rows.map(buildViewerRecord),
      total,
      limit,
      offset,
      record_type: recordType
    });
  } catch (error) {
    if (req.res?.destroyed || error.code === "VIEWER_DISCONNECTED") return;
    console.error("Resource viewer records-by-type failed:", error);

    return res.status(500).json({
      ok: false,
      error: "Failed to load viewer records by type",
      detail: error.message
    });
  }
});

router.get("/map", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;

  const requestedLayers =
    requestedViewerLayerTypes(req);

  const lang =
    viewerLangFromReq(req, session);

  const rsDisplayZoomBand =
    viewerRsDisplayZoomBand(req.query.zoom);

  try {
    const layers = {};

    for (const recordType of requestedLayers) {
      if (
        VIEWER_REFERENCE_LAYERS.has(recordType)
      ) {
        if (!getViewerAccessPolicy(session).can_view_survey_metadata &&
            recordType !== "admin_boundary") {
          layers[recordType] = emptyFeatureCollection();
          continue;
        }
        layers[recordType] =
          await loadReferenceLayer(
            recordType,
            req
          );

        continue;
      }

      const mvName =
        VIEWER_LAYER_MVS[recordType];

      if (!mvName) {
        layers[recordType] =
          emptyFeatureCollection();

        continue;
      }

      const filter = buildViewerWhereSql({
        req,
        session,
        baseParamIndex: 1,
        tableAlias: "v"
      });

      if (!filter.scopes.length) {
        layers[recordType] =
          emptyFeatureCollection();

        continue;
      }

      const useRsDisplayGeometry =
        rsDisplayZoomBand !== null &&
        VIEWER_RS_RECORD_TYPES.has(
          recordType
        );

      const forcedRecordTypeParam =
        filter.values.length + 1;

      const surveyExtraSelectSql =
        surveyMapExtraSelectSql(recordType);

      let displayJoinSql = "";
      let geometrySelectSql = "";
      let queryValues = [];

      if (useRsDisplayGeometry) {
        const displayZoomBandParam =
          filter.values.length + 2;

        displayJoinSql = `
          LEFT JOIN ${VIEWER_RS_DISPLAY_MV} d
            ON  d.source_schema =
                v.source_schema
            AND d.source_table =
                v.source_table
            AND d.source_row_id =
                v.source_row_id
            AND d.record_type =
                v.record_type
            AND d.zoom_band =
                $${displayZoomBandParam}::integer
        `;

        /*
          The display MV has already been simplified,
          buffered and repaired. Do not simplify it again.
        */
        geometrySelectSql = `
          CASE
            WHEN d.display_geom_4326
                 IS NOT NULL
            THEN ST_AsGeoJSON(
              d.display_geom_4326,
              6
            )::json

            ELSE ST_AsGeoJSON(
              v.geom_4326,
              6
            )::json
          END AS geometry,

          (
            d.display_geom_4326 IS NOT NULL
          ) AS is_display_geometry,

          d.zoom_band AS display_zoom_band
        `;

        queryValues = [
          ...filter.values,
          recordType,
          rsDisplayZoomBand
        ];
      } else {
        const simplifyParam =
          filter.values.length + 2;

        const simplifyTolerance =
          mapSimplifyToleranceForZoom(
            req.query.zoom
          );

        geometrySelectSql = `
          CASE
            WHEN
              $${simplifyParam}::double precision
                > 0

              AND GeometryType(
                v.geom_4326
              ) IN (
                'MULTIPOLYGON',
                'POLYGON',
                'MULTILINESTRING',
                'LINESTRING'
              )

            THEN ST_AsGeoJSON(
              ST_SimplifyPreserveTopology(
                v.geom_4326,
                $${simplifyParam}
                  ::double precision
              ),
              6
            )::json

            ELSE ST_AsGeoJSON(
              v.geom_4326,
              6
            )::json
          END AS geometry,

          false AS is_display_geometry,

          NULL::integer AS display_zoom_band
        `;

        queryValues = [
          ...filter.values,
          recordType,
          simplifyTolerance
        ];
      }

      const result = await viewerReadQuery(req, "map",
        `
        SELECT
          v.record_type,
          v.dataset_label,
          v.source_schema,
          v.source_table,
          v.source_row_id,
          v.caal_id,
          v.display_label,

          ${
            viewerMonumentTypePathDisplaySql(
              "b",
              lang
            )
          } AS monument_type_path,

          ${surveyExtraSelectSql},

          ${
            sourceScopeCaseSql("$1", "v")
          } AS source_scope,

          ${
            storageScopeCaseSql("v")
          } AS storage_scope,

          ${
            isEditableSql("$1", "v", session)
          } AS is_editable,

          ${geometrySelectSql}

        FROM ${sqlIdentFromSafeMv(mvName)} v

        LEFT JOIN ${VIEWER_BASE_MV} b
          ON  b.source_schema =
              v.source_schema
          AND b.source_table =
              v.source_table
          AND b.source_row_id =
              v.source_row_id
          AND b.record_type =
              v.record_type

        ${displayJoinSql}

        ${filter.whereSql}
          AND v.record_type =
              $${forcedRecordTypeParam}

        ORDER BY
          v.display_label NULLS LAST,
          v.caal_id
        `,
        queryValues
      );

      layers[recordType] = {
        type: "FeatureCollection",

        features: result.rows
          .filter((row) => row.geometry)
          .map(buildMapFeature)
      };
    }

    return res.json({
      ok: true,
      rs_display_zoom_band:
        rsDisplayZoomBand,
      layers
    });
  } catch (error) {
    if (req.res?.destroyed || error.code === "VIEWER_DISCONNECTED") return;
    console.error(
      "Resource viewer map failed:",
      error
    );

    return res.status(500).json({
      ok: false,
      error:
        "Failed to load viewer map layers",
      detail: error.message
    });
  }
});

function viewerClusterCellSizeForZoom(zoomValue) {
  const zoom = Number(zoomValue);

  if (!Number.isFinite(zoom)) return 2.5;

  if (zoom < 4) return 4.0;
  if (zoom < 5) return 2.5;
  if (zoom < 6) return 1.4;
  if (zoom < 7) return 0.7;
  if (zoom < 8) return 0.35;

  return 0;
}

// Spatial MV mirrors only mappable rows of the authenticated base. Keep the
// original builder and deny the fast path for any predicate using a missing
// base column (including exact footprint and text searches).
function viewerSpatialClusterWhere(filter) {
  const reject = (reason, detail = {}) => {
    if (process.env.VIEWER_QUERY_DEBUG === "true") {
      console.info("[Viewer spatial eligibility]", { reason, ...detail });
    }
    return null;
  };
  if (process.env.CAAL_VIEWER_SPATIAL_FAST_PATH !== "1") return reject("feature-disabled");
  if (filter.values[0] !== "caal") return reject("workspace-incompatible");
  const allowed = new Set([
    "record_type", "source_schema", "source_table", "source_row_id", "caal_id",
    "caal_id_norm", "assigned_workspace_code", "created_by_app_user_id",
    "centroid_4326", "longitude", "latitude", "filter_country", "filter_country_canonical",
    "filter_monument_types", "filter_monument_type_concept_ids", "filter_condition_levels",
    "filter_deterioration_causes", "filter_risk_levels"
  ]);
  const missing = [...new Set([...filter.whereSql.matchAll(/\bv\.([a-z_][a-z0-9_]*)/gi)]
    .map(m => m[1]).filter(column => !allowed.has(column)))];
  if (missing.length) return reject("missing-spatial-columns", { columns: missing });
  // Keep CP/date subqueries and national coverage on the original path until
  // their complete semantics have been tested with the spatial cache.
  if (/ui\.mv_monuments_caal/i.test(filter.whereSql)) return reject("chronology-filter");
  const old = `${sourceScopeCaseSql("$1", "v")} = ANY($2::text[])`;
  if (!filter.whereSql.includes(old)) return reject("scope-predicate-mismatch");
  const scopes = new Set(filter.scopes);
  if ([...scopes].some(scope => !["workspace", "all_caal"].includes(scope))) return reject("unsupported-scope", { scopes: [...scopes] });
  let scopeSql;
  if (scopes.has("workspace") && scopes.has("all_caal")) {
    scopeSql = `($1::text = 'caal' AND $2::text[] @> ARRAY['workspace','all_caal']::text[])`;
  } else if (scopes.has("workspace")) {
    scopeSql = `(v.source_schema IS NOT DISTINCT FROM $1::text AND 'workspace' = ANY($2::text[]))`;
  } else if (scopes.has("all_caal")) {
    scopeSql = `(v.source_schema IS DISTINCT FROM $1::text AND 'all_caal' = ANY($2::text[]))`;
  } else return reject("empty-scope");
  return filter.whereSql.replace(old, scopeSql);
}

// Only cluster queries use this rewrite. The scope selection has already
// been intersected with the session's allowed scopes by the shared builder.
function viewerBaseClusterPlan(filter, req) {
  const enabled = process.env.CAAL_VIEWER_CLUSTER_OPTIMISE === "1";
  let where = filter.whereSql;
  let viewportMode = "exact";
  if (!enabled) return { where, viewportMode, average: false };

  if (filter.values[0] === "caal") {
    const old = `${sourceScopeCaseSql("$1", "v")} = ANY($2::text[])`;
    const scopes = new Set(filter.scopes);
    if (where.includes(old) && scopes.size &&
        [...scopes].every(scope => ["workspace", "all_caal"].includes(scope))) {
      const scopeSql = scopes.size === 2
        ? `($1::text = 'caal' AND $2::text[] @> ARRAY['workspace','all_caal']::text[])`
        : scopes.has("workspace")
          ? `(v.source_schema IS NOT DISTINCT FROM $1::text AND 'workspace' = ANY($2::text[]))`
          : `(v.source_schema IS DISTINCT FROM $1::text AND 'all_caal' = ANY($2::text[]))`;
      where = where.replace(old, scopeSql);
    }
    // Experimental: only use after auditing that anchors lie on footprints.
    // Outside anchors still require the original exact footprint predicate.
    const viewport = filter.viewportPredicate;
    const zoom = Number(req.query.zoom);
    if (process.env.CAAL_VIEWER_CONDITIONAL_BBOX === "1" &&
        Number.isFinite(zoom) && zoom < 6 && viewport &&
        !req.query.spatialPolygon && !req.query.adminBoundaryId) {
      const { bbox, bboxClause, envelopeSql } = viewport;
      if (bbox.minLng >= -180 && bbox.maxLng <= 180 && bbox.minLat >= -90 &&
          bbox.maxLat <= 90 && bbox.minLng < bbox.maxLng && bbox.minLat < bbox.maxLat &&
          where.includes(bboxClause)) {
        where = where.replace(bboxClause, () => `(CASE
          WHEN v.centroid_4326 && ${envelopeSql} THEN true
          ELSE ${bboxClause}
        END)`);
        viewportMode = "conditional";
      }
    }
  }
  return { where, viewportMode, average: true };
}

router.get("/clusters", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;

  try {
    const filter = buildViewerWhereSql({
      req,
      session,
      baseParamIndex: 1,
      tableAlias: "v"
    });

    if (!filter.scopes.length || !filter.recordTypes.length) {
      return res.json({
        ok: true,
        mode: "clusters",
        clusters: {
          type: "FeatureCollection",
          features: []
        }
      });
    }

    const cellSize = viewerClusterCellSizeForZoom(req.query.zoom);

    if (cellSize <= 0) {
      return res.json({
        ok: true,
        mode: "clusters",
        clusters: {
          type: "FeatureCollection",
          features: []
        }
      });
    }

    const cellParam = filter.values.length + 1;

    const basePlan = viewerBaseClusterPlan(filter, req);
    const clusterSql = (relation, where, spatial = false) => `
      WITH filtered AS (
        SELECT
          v.record_type,
          v.centroid_4326${spatial ? ", v.longitude, v.latitude" : ""}
        FROM ${relation} v
        ${where}
          AND v.centroid_4326 IS NOT NULL
      ),
      grouped AS (
        SELECT
          record_type,
          ST_SnapToGrid(centroid_4326, $${cellParam}::double precision) AS grid_geom,
          COUNT(*)::integer AS point_count,
          ${spatial ? "AVG(longitude)" : basePlan.average ? "AVG(ST_X(centroid_4326))" : "ST_X(ST_Centroid(ST_Collect(centroid_4326)))"}::double precision AS lng,
          ${spatial ? "AVG(latitude)" : basePlan.average ? "AVG(ST_Y(centroid_4326))" : "ST_Y(ST_Centroid(ST_Collect(centroid_4326)))"}::double precision AS lat
        FROM filtered
        GROUP BY
          record_type,
          ST_SnapToGrid(centroid_4326, $${cellParam}::double precision)
      )
      SELECT jsonb_build_object(
        'type', 'FeatureCollection',
        'features', COALESCE(
          jsonb_agg(
            jsonb_build_object(
              'type', 'Feature',
              'geometry', ST_AsGeoJSON(
                ST_SetSRID(ST_MakePoint(lng, lat), 4326),
                6
              )::jsonb,
              'properties', jsonb_build_object(
                'record_type', record_type,
                'point_count', point_count
              )
            )
            ORDER BY point_count DESC
          ),
          '[]'::jsonb
        )
      ) AS geojson
      FROM grouped
      `;
    if (process.env.VIEWER_QUERY_DEBUG === "true") {
      console.info("[Viewer cluster filters]", {
        zoom: Number(req.query.zoom),
        baseViewportMode: basePlan.viewportMode,
        baseCoordinateAveraging: basePlan.average,
        bbox: Boolean(parseBboxParam(req.query.bbox)),
        spatialPolygon: Boolean(req.query.spatialPolygon),
        adminBoundary: Boolean(req.query.adminBoundaryId),
        recordTypes: filter.recordTypes,
        scopes: filter.scopes,
        scopedFilters: filter.scopedFilters
      });
    }
    const spatialWhere = viewerSpatialClusterWhere(filter);
    const result = await viewerReadQuery(req, "clusters",
      clusterSql(VIEWER_BASE_MV, basePlan.where),
      [...filter.values, cellSize],
      spatialWhere ? clusterSql("ui.mv_resource_viewer_spatial", spatialWhere, true) : null
    );

    return res.json({
      ok: true,
      mode: "clusters",
      cell_size: cellSize,
      clusters: result.rows[0]?.geojson || {
        type: "FeatureCollection",
        features: []
      }
    });
  } catch (error) {
    if (req.res?.destroyed || error.code === "VIEWER_DISCONNECTED") return;
    console.error("Resource viewer clusters failed:", error);

    return res.status(500).json({
      ok: false,
      error: "Failed to load viewer clusters",
      detail: error.message
    });
  }
});

router.get("/centroids", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;

  const lang = viewerLangFromReq(req, session);

  try {
    const filter = buildViewerWhereSql({
      req,
      session,
      baseParamIndex: 1,
      tableAlias: "v"
    });

    if (!filter.scopes.length || !filter.recordTypes.length) {
      return res.json({
        ok: true,
        centroids: {
          type: "FeatureCollection",
          features: []
        }
      });
    }

    const result = await viewerReadQuery(req, "centroids",
      `
      SELECT
        v.record_type,
        v.dataset_label,
        v.source_schema,
        v.source_table,
        v.source_row_id,
        v.caal_id,
        v.display_label,
        ${viewerMonumentTypePathDisplaySql("v", lang)} AS monument_type_path,
        ${sourceScopeCaseSql("$1", "v")} AS source_scope,
        ${storageScopeCaseSql("v")} AS storage_scope,
        ${isEditableSql("$1", "v", session)} AS is_editable,
        ST_AsGeoJSON(v.centroid_4326, 6)::json AS geometry
      FROM ${VIEWER_BASE_MV} v
      ${filter.whereSql}
      `,
      filter.values
    );

    return res.json({
      ok: true,
      centroids: {
        type: "FeatureCollection",
        features: result.rows
          .filter((row) => row.geometry)
          .map((row) => ({
            type: "Feature",
            geometry: row.geometry,
            properties: {
              record_type: row.record_type,
              dataset_label: row.dataset_label,
              source_schema: row.source_schema,
              source_table: row.source_table,
              source_row_id: row.source_row_id,
              caal_id: row.caal_id,
              display_label: row.display_label,
              source_scope: row.source_scope,
              storage_scope: row.storage_scope,
              is_editable: row.is_editable === true || row.is_editable === "true",
              monument_type_path: Array.isArray(row.monument_type_path)
                ? row.monument_type_path.filter(Boolean)
                : [],
              monument_type_leaf: Array.isArray(row.monument_type_path) && row.monument_type_path.length
                ? row.monument_type_path[row.monument_type_path.length - 1]
                : null,
            }
          }))
      }
    });
  } catch (error) {
    if (req.res?.destroyed || error.code === "VIEWER_DISCONNECTED") return;
    console.error("Resource viewer centroids failed:", error);

    return res.status(500).json({
      ok: false,
      error: "Failed to load viewer centroid layer",
      detail: error.message
    });
  }
});

// full record get
async function loadViewerIdentityForRecordRequest(
  req,
  session,
  lang
) {
  const sourceSchema =
    String(
      req.query.source_schema || ""
    ).trim();

  const sourceTable =
    String(
      req.query.source_table || ""
    ).trim();

  const sourceRowId =
    String(
      req.query.source_row_id || ""
    ).trim();

  const caalId =
    String(
      req.query.caal_id ||
      req.query.caalId ||
      ""
    ).trim();

  const workspaceCode =
    getSessionWorkspaceCode(session) ||
    "caal";

  const allowedScopes =
    allowedScopesForSession(session);

  if (!allowedScopes.length) {
    return null;
  }

  const selectSql = `
    SELECT
      v.record_type,
      v.dataset_label,
      v.source_schema,
      v.source_table,
      v.source_row_id,
      v.caal_id,
      v.display_label,
      v.details_json,

      ${sourceScopeCaseSql(
        "$1",
        "v"
      )} AS source_scope,

      ${storageScopeCaseSql(
        "v"
      )} AS storage_scope,

      ${isEditableSql(
        "$1",
        "v",
        session
      )} AS is_editable,

      ${viewerDisplayJsonSql(
        "v",
        lang
      )} AS display,

      ${viewerMonumentTypePathDisplaySql(
        "v",
        lang
      )} AS monument_type_path,

      ${viewerMonumentTypeConceptPathSql(
        "v"
      )} AS monument_type_concept_path,

      ${viewerCanonicalJsonSql(
        "v"
      )} AS canonical,

      ST_AsGeoJSON(
        v.geom_4326
      )::json AS geometry

    FROM ${VIEWER_BASE_MV} v
  `;

  // Exact source identity is preferred.
  if (
    sourceSchema &&
    sourceTable &&
    sourceRowId
  ) {
    const result =
      await pool.query(
        `
        ${selectSql}

        WHERE
          v.source_schema = $2
          AND v.source_table = $3
          AND v.source_row_id = $4

          AND ${sourceScopeCaseSql(
            "$1",
            "v"
          )} = ANY($5::text[])

        LIMIT 1
        `,
        [
          workspaceCode,
          sourceSchema,
          sourceTable,
          sourceRowId,
          allowedScopes
        ]
      );

    return result.rows[0] || null;
  }

  // CAAL ID is the fallback where exact source identity
  // has not been supplied.
  if (caalId) {
    const result =
      await pool.query(
        `
        ${selectSql}

        WHERE
          lower(trim(v.caal_id)) =
          lower(trim($2))

          AND ${sourceScopeCaseSql(
            "$1",
            "v"
          )} = ANY($3::text[])

        ORDER BY
          CASE
            WHEN v.source_schema = $1
            THEN 0
            ELSE 1
          END,

          v.record_type,
          v.source_row_id

        LIMIT 1
        `,
        [
          workspaceCode,
          caalId,
          allowedScopes
        ]
      );

    return result.rows[0] || null;
  }

  return null;
}

router.get("/record", async (req, res) => {
  const session =
    requireSession(req, res);

  if (!session) return;

  const lang =
    viewerLangFromReq(
      req,
      session
    );

  const sourceSchema =
    String(
      req.query.source_schema || ""
    ).trim();

  const sourceTable =
    String(
      req.query.source_table || ""
    ).trim();

  const sourceRowId =
    String(
      req.query.source_row_id || ""
    ).trim();

  const caalId =
    String(
      req.query.caal_id ||
      req.query.caalId ||
      ""
    ).trim();

  /*
    Preserve the existing 400 response when
    the request contains no usable identity.
  */
  if (
    !(
      sourceSchema &&
      sourceTable &&
      sourceRowId
    ) &&
    !caalId
  ) {
    return res.status(400).json({
      ok: false,
      error:
        "Provide source_schema, source_table and source_row_id, or provide caal_id"
    });
  }

  try {
    const identityRow =
      await loadViewerIdentityForRecordRequest(
        req,
        session,
        lang
      );

    if (!identityRow) {
      return res.status(404).json({
        ok: false,
        error:
          "Viewer record not found"
      });
    }

    const rawSourceRow =
      await loadViewerRawSourceRow(
        identityRow
      );

    const record =
      buildViewerRecord({
        ...identityRow,

        // Full detail pane uses
        // original table fields.
        raw:
          rawSourceRow || {},

        // Optional structured sections
        // stay separate.
        detail_sections:
          viewerStructuredDetailSections(
            identityRow.details_json
          )
      });

    record.relations =
      await loadViewerRelationsForCaalId(
        identityRow.caal_id, session
      );

    return res.json({
      ok: true,
      record
    });
  } catch (error) {
    console.error(
      "Resource viewer record failed:",
      error
    );

    return res.status(500).json({
      ok: false,
      error:
        "Failed to load viewer record",
      detail: error.message
    });
  }
});

// pdf get route
router.get("/record/document.pdf", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;

  // Assumption for v1: a downloadable PDF follows the same capability
  // restriction as other Viewer downloads.
  if (!requireExportCapability(req, res, session)) return;

  const lang = viewerLangFromReq(req, session);

  try {
    const identityRow = await loadViewerIdentityForRecordRequest(
      req,
      session,
      lang
    );

    if (!identityRow) {
      return res.status(404).json({
        ok: false,
        error: "Viewer record not found"
      });
    }

    if (identityRow.record_type !== "monument") {
      return res.status(400).json({
        ok: false,
        error: "Monument Record PDF is currently available for Monument records only"
      });
    }

    const rawSourceRow = await loadViewerRawSourceRow(identityRow);

    if (!rawSourceRow) {
      return res.status(404).json({
        ok: false,
        error: "Monument source row not found"
      });
    }

    const [
      recordData,
      fieldLabels,
      documentLabels
    ] = await Promise.all([
      buildMonumentRecordData(pool, {
        raw: rawSourceRow,
        identity: identityRow,
        lang
      }),
      loadMonumentRecordFieldLabels(
        pool,
        lang
      ),
      loadMonumentRecordDocumentLabels(
        pool,
        lang
      )
    ]);

    const labels = {
      ...fieldLabels,
      ...documentLabels
    };

    const relations =
      await loadViewerRelationsForCaalId(
        identityRow.caal_id, session
      );

    const relatedResources =
      relations.map((relation) => ({
        relationship:
          relation.relation_type,

        record_type:
          relation.related_record_type,

        label:
          relation.related_display_label ||
          relation.related_dataset_label ||
          relation.related_caal_id,

        caal_id:
          relation.related_caal_id
      }));

    const model =
      buildMonumentRecordModel(
        recordData,
        {
          lang,
          labels,

          branding: {
            organisation: ""
          },

          relatedResources
        }
      );

    const pdf = await renderMonumentRecordPdf(model);

    const safeId = String(recordData.caal_id || "monument")
      .replace(/[^A-Za-z0-9._-]+/g, "_");

    res.setHeader("Content-Type", "application/pdf");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${safeId}_monument_record.pdf"`
    );

    return res.send(pdf);
  } catch (error) {
    console.error("Monument Record PDF failed:", error);

    return res.status(500).json({
      ok: false,
      error: "monument_record_pdf_failed",
      detail: error.message
    });
  }
});
//

router.get("/counts", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;

  try {
    const filter = buildViewerWhereSql({
      req,
      session,
      baseParamIndex: 1,
      tableAlias: "v"
    });

    if (!filter.scopes.length || !filter.recordTypes.length) {
      return res.json({
        ok: true,
        total: 0,
        by_record_type: [],
        by_scope: []
      });
    }

    const result = await viewerReadQuery(req, "counts",
      `
      WITH filtered AS (
        SELECT
          v.record_type,
          ${sourceScopeCaseSql("$1", "v")} AS source_scope
        FROM ${VIEWER_BASE_MV} v
        ${filter.whereSql}
      )
      SELECT jsonb_build_object(
        'total', COUNT(*)::integer,
        'by_record_type', COALESCE(
          (
            SELECT jsonb_agg(row_to_json(x) ORDER BY x.record_type)
            FROM (
              SELECT record_type, COUNT(*)::integer AS count
              FROM filtered
              GROUP BY record_type
            ) x
          ),
          '[]'::jsonb
        ),
        'by_scope', COALESCE(
          (
            SELECT jsonb_agg(row_to_json(y) ORDER BY y.source_scope)
            FROM (
              SELECT source_scope, COUNT(*)::integer AS count
              FROM filtered
              GROUP BY source_scope
            ) y
          ),
          '[]'::jsonb
        )
      ) AS payload
      FROM filtered
      `,
      filter.values
    );

    return res.json({
      ok: true,
      ...(result.rows[0]?.payload || {
        total: 0,
        by_record_type: [],
        by_scope: []
      })
    });
  } catch (error) {
    if (req.res?.destroyed || error.code === "VIEWER_DISCONNECTED") return;
    console.error("Resource viewer counts failed:", error);

    return res.status(500).json({
      ok: false,
      error: "Failed to load viewer counts",
      detail: error.message
    });
  }
});

router.get("/related-summary", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;

  const caalId = String(req.query.caal_id || "").trim();

  if (!caalId) {
    return res.status(400).json({ ok: false, error: "caal_id is required" });
  }

  try {
    const result = await pool.query(
      `
      SELECT
        r.related_record_type AS record_type,
        COUNT(DISTINCT lower(btrim(r.related_caal_id)))::integer AS count
      FROM ui.mv_resource_related_search r
      WHERE lower(btrim(r.returned_caal_id)) = lower(btrim($1::text))
        AND r.related_caal_id IS NOT NULL
        AND ${relatedViewerVisibilitySql("r", "$2", "$3")}
      GROUP BY r.related_record_type
      ORDER BY r.related_record_type
      `,
      [caalId, getSessionWorkspaceCode(session), allowedScopesForSession(session)]
    );

    return res.json({ ok: true, summary: result.rows });
  } catch (error) {
    console.error("Related summary failed:", error);

    return res.status(500).json({
      ok: false,
      error: "Related summary failed",
      detail: error.message
    });
  }
});

router.get("/boundary-summary", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;

  const boundaryId = String(req.query.boundary_id || "").trim();

  if (!boundaryId) {
    return res.status(400).json({ ok: false, error: "boundary_id is required" });
  }

  try {
    const lang = viewerLangFromReq(req, session);
    const safeLang = safeViewerLang(lang);   // same helper the MV lang columns use

    const result = await pool.query(
      `
      WITH members AS (
        SELECT m.record_type, m.source_schema, m.source_table, m.source_row_id
        FROM ui.resource_admin_boundary_membership m
        JOIN ${VIEWER_BASE_MV} permitted
          ON permitted.record_type = m.record_type
         AND permitted.source_schema = m.source_schema
         AND permitted.source_table = m.source_table
         AND permitted.source_row_id = m.source_row_id
        WHERE m.boundary_id = $1
          AND ${sourceScopeCaseSql("$2", "permitted")} = ANY($3::text[])
      ),

      type_counts AS (
        SELECT
          record_type,
          COUNT(DISTINCT (source_schema, source_table, source_row_id, record_type))::integer AS n
        FROM members
        GROUP BY record_type
      ),

      base_rows AS (
        SELECT b.*
        FROM members m
        JOIN ui.mv_resource_viewer_base b
          ON  b.source_schema = m.source_schema
          AND b.source_table  = m.source_table
          AND b.source_row_id = m.source_row_id
          AND b.record_type   = m.record_type
      ),

      top_types AS (
        SELECT
          COALESCE(
            b.list_monument_type1_${safeLang},
            b.list_monument_type1_en,
            b.list_monument_type1,
            'Unspecified'
          ) AS monument_type,
          COUNT(DISTINCT (b.source_schema, b.source_table, b.source_row_id, b.record_type))::integer AS n
        FROM base_rows b
        WHERE b.record_type IN ('rs3_poly', 'rs3_line', 'rs3_group')
        GROUP BY 1
        ORDER BY n DESC
        LIMIT 5
      ),

      condition_stats AS (
        SELECT
          ROUND(AVG(c.level)::numeric, 1)::float AS avg_condition,
          COUNT(DISTINCT (b.source_schema, b.source_table, b.source_row_id))
            ::integer AS records_with_condition
        FROM base_rows b
        CROSS JOIN LATERAL unnest(b.filter_condition_levels) AS c(level)
      )

      SELECT
        (SELECT jsonb_agg(jsonb_build_object('record_type', record_type, 'count', n)
                          ORDER BY n DESC)
           FROM type_counts WHERE n > 0)                       AS counts_by_type,
        (SELECT jsonb_agg(jsonb_build_object('monument_type', monument_type, 'count', n)
                          ORDER BY n DESC)
           FROM top_types)                                     AS top_monument_types,
        (SELECT avg_condition FROM condition_stats)            AS avg_condition,
        (SELECT records_with_condition FROM condition_stats)   AS records_with_condition
      `,
      [boundaryId, getSessionWorkspaceCode(session), allowedScopesForSession(session)]
    );

    const row = result.rows[0] || {};

    return res.json({
      ok: true,
      summary: {
        counts_by_type: row.counts_by_type || [],
        top_monument_types: row.top_monument_types || [],
        avg_condition: row.avg_condition,
        records_with_condition: row.records_with_condition || 0
      }
    });
  } catch (error) {
    console.error("Boundary summary failed:", error);

    return res.status(500).json({
      ok: false,
      error: "Boundary summary failed",
      detail: error.message
    });
  }
});

router.get("/related-map", async (req, res) => {
  const session = requireSession(req, res);
  if (!session) return;

  const caalId = String(
    req.query.caal_id ||
    req.query.caalId ||
    ""
  ).trim();

  if (!caalId) {
    return res.status(400).json({
      ok: false,
      error: "caal_id is required"
    });
  }

  const workspaceCode =
    getSessionWorkspaceCode(session) || "caal";

  const allowedScopes = allowedScopesForSession(session);

  if (!allowedScopes.length) {
    return res.status(403).json({
      ok: false,
      error: "No permitted viewer scopes"
    });
  }

  try {
    const result = await pool.query(
      `
      WITH selected_candidates AS (
        SELECT
          v.*,
          ${sourceScopeCaseSql("$2", "v")} AS source_scope
        FROM ${VIEWER_BASE_MV} v
        WHERE lower(btrim(v.caal_id)) =
              lower(btrim($1::text))
          AND v.geom_4326 IS NOT NULL
          AND ${sourceScopeCaseSql("$2", "v")} =
              ANY($3::text[])
      ),

      selected_record AS (
        SELECT *
        FROM selected_candidates
        ORDER BY
          CASE record_type
            WHEN 'monument' THEN 1
            WHEN 'archive' THEN 2
            WHEN 'rs3_poly' THEN 3
            WHEN 'rs3_group' THEN 4
            WHEN 'rs3_line' THEN 5
            WHEN 'institution' THEN 6
            WHEN 'vernacular' THEN 7
            WHEN 'dataset' THEN 8
            WHEN 'cartography' THEN 9
            ELSE 99
          END,
          source_schema,
          source_table,
          source_row_id
        LIMIT 1
      ),

      relation_edges AS (
        SELECT
          r.edge_id,
          lower(btrim(r.related_caal_id))
            AS related_caal_id_norm,

          r.relation_type,
          r.relation_type_norm,
          r.relation_direction
        FROM ui.mv_resource_related_search r
        WHERE EXISTS (SELECT 1 FROM selected_record)
          AND ${relatedViewerVisibilitySql("r", "$2", "$3")}
          AND lower(btrim(r.returned_caal_id)) =
              lower(btrim($1::text))
          AND r.related_caal_id IS NOT NULL
          AND btrim(r.related_caal_id) <> ''
          AND lower(btrim(r.related_caal_id)) <>
              lower(btrim($1::text))
      ),

      related_candidates AS (
        SELECT
          e.edge_id,
          e.relation_type,
          e.relation_type_norm,
          e.relation_direction,

          v.*,
          ${sourceScopeCaseSql("$2", "v")} AS source_scope
        FROM relation_edges e
        JOIN ${VIEWER_BASE_MV} v
          ON lower(btrim(v.caal_id)) =
             e.related_caal_id_norm
        WHERE v.geom_4326 IS NOT NULL
          AND ${sourceScopeCaseSql("$2", "v")} =
              ANY($3::text[])
      ),

      /*
        One mapped representation per related CAAL_ID.

        This prevents the same relationship appearing several times where
        the identity MV contains more than one source representation.
      */
      related_records AS (
        SELECT DISTINCT ON (
          lower(btrim(caal_id))
        )
          *
        FROM related_candidates
        ORDER BY
          lower(btrim(caal_id)),

          CASE record_type
            WHEN 'monument' THEN 1
            WHEN 'archive' THEN 2
            WHEN 'rs3_poly' THEN 3
            WHEN 'rs3_group' THEN 4
            WHEN 'rs3_line' THEN 5
            WHEN 'institution' THEN 6
            WHEN 'vernacular' THEN 7
            WHEN 'dataset' THEN 8
            WHEN 'cartography' THEN 9
            ELSE 99
          END,

          source_schema,
          source_table,
          source_row_id
      ),

      related_aggregated AS (
        SELECT
          lower(btrim(caal_id)) AS caal_id_norm,

          min(caal_id) AS caal_id,
          min(record_type) AS record_type,
          min(dataset_label) AS dataset_label,
          min(display_label) AS display_label,
          min(source_schema) AS source_schema,
          min(source_table) AS source_table,
          min(source_row_id::text) AS source_row_id,
          min(source_scope) AS source_scope,

          (array_agg(geom_4326))[1] AS geom_4326,

          array_agg(
            DISTINCT relation_type
          ) FILTER (
            WHERE relation_type IS NOT NULL
          ) AS relation_types,

          array_agg(
            DISTINCT relation_type_norm
          ) FILTER (
            WHERE relation_type_norm IS NOT NULL
          ) AS relation_type_norms,

          array_agg(
            DISTINCT relation_direction
          ) FILTER (
            WHERE relation_direction IS NOT NULL
          ) AS relation_directions,

          array_agg(
            DISTINCT edge_id
          ) FILTER (
            WHERE edge_id IS NOT NULL
          ) AS edge_ids
        FROM related_records
        GROUP BY lower(btrim(caal_id))
      )

      SELECT
        (
          SELECT jsonb_build_object(
            'caal_id', s.caal_id,
            'record_type', s.record_type,
            'dataset_label', s.dataset_label,
            'display_label', s.display_label,
            'source_schema', s.source_schema,
            'source_table', s.source_table,
            'source_row_id', s.source_row_id,
            'source_scope', s.source_scope,

            'geometry',
              ST_AsGeoJSON(s.geom_4326, 6)::jsonb,

            'representative_point',
              ST_AsGeoJSON(
                ST_PointOnSurface(s.geom_4326),
                6
              )::jsonb
          )
          FROM selected_record s
        ) AS selected,

        jsonb_build_object(
          'type',
          'FeatureCollection',

          'features',
          COALESCE(
            (
              SELECT jsonb_agg(
                jsonb_build_object(
                  'type',
                  'Feature',

                  'geometry',
                  ST_AsGeoJSON(
                    r.geom_4326,
                    6
                  )::jsonb,

                  'properties',
                  jsonb_build_object(
                    'caal_id',
                    r.caal_id,

                    'record_type',
                    r.record_type,

                    'dataset_label',
                    r.dataset_label,

                    'display_label',
                    r.display_label,

                    'source_schema',
                    r.source_schema,

                    'source_table',
                    r.source_table,

                    'source_row_id',
                    r.source_row_id,

                    'source_scope',
                    r.source_scope,

                    'relation_types',
                    to_jsonb(
                      COALESCE(
                        r.relation_types,
                        ARRAY[]::text[]
                      )
                    ),

                    'relation_type_norms',
                    to_jsonb(
                      COALESCE(
                        r.relation_type_norms,
                        ARRAY[]::text[]
                      )
                    ),

                    'relation_directions',
                    to_jsonb(
                      COALESCE(
                        r.relation_directions,
                        ARRAY[]::text[]
                      )
                    ),

                    'edge_ids',
                    to_jsonb(
                      COALESCE(
                        r.edge_ids,
                        ARRAY[]::bigint[]
                      )
                    )
                  )
                )
                ORDER BY
                  r.record_type,
                  r.display_label NULLS LAST,
                  r.caal_id
              )
              FROM related_aggregated r
            ),
            '[]'::jsonb
          )
        ) AS related,

        jsonb_build_object(
          'type',
          'FeatureCollection',

          'features',
          COALESCE(
            (
              SELECT jsonb_agg(
                jsonb_build_object(
                  'type',
                  'Feature',

                  'geometry',
                  ST_AsGeoJSON(
                    ST_MakeLine(
                      ST_PointOnSurface(s.geom_4326),
                      ST_PointOnSurface(r.geom_4326)
                    ),
                    6
                  )::jsonb,

                  'properties',
                  jsonb_build_object(
                    'related_caal_id',
                    r.caal_id,

                    'related_record_type',
                    r.record_type,

                    'relation_types',
                    to_jsonb(
                      COALESCE(
                        r.relation_types,
                        ARRAY[]::text[]
                      )
                    ),

                    'relation_directions',
                    to_jsonb(
                      COALESCE(
                        r.relation_directions,
                        ARRAY[]::text[]
                      )
                    )
                  )
                )
              )
              FROM related_aggregated r
              CROSS JOIN selected_record s
            ),
            '[]'::jsonb
          )
        ) AS relationship_lines,

        (
          SELECT count(*)::integer
          FROM related_aggregated
        ) AS mapped_related_count
      `,
      [
        caalId,
        workspaceCode,
        allowedScopes
      ]
    );

    const row = result.rows[0] || {};

    if (!row.selected) {
      return res.status(404).json({
        ok: false,
        error: "No mapped record found for this CAAL ID"
      });
    }

    return res.json({
      ok: true,
      selected: row.selected,

      related: row.related || {
        type: "FeatureCollection",
        features: []
      },

      relationship_lines:
        row.relationship_lines || {
          type: "FeatureCollection",
          features: []
        },

      mapped_related_count:
        Number(row.mapped_related_count || 0)
    });
  } catch (error) {
    console.error("Related map failed:", error);

    return res.status(500).json({
      ok: false,
      error: "Related map failed",
      detail: error.message
    });
  }
});

module.exports = router;