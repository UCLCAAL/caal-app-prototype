const pool = require("../db-maintenance");

// Arbitrary but fixed lock ID for this job. Any process using the same
// number contends for the same lock, preventing overlapping refresh runs.
const REFRESH_LOCK_ID = 823401;

// Timestamp checks cannot detect every source/lookup change. During the
// 02:00 UTC hour, refresh if the cache has not been rebuilt today (UTC).
// Do not require a 24-hour age as well: that can skip an entire night.
const FORCE_REFRESH_HOUR_UTC = 2;

// Change-check for the resource viewer family: any source row edited since
// the last recorded refresh of the base cache? Also include public audit
// events and registry deletions, which survive removal of the source row.
const VIEWER_SOURCES_CHANGED_SQL = `
  SELECT GREATEST(
    (SELECT max("Tstamp") FROM public."CAAL_RS3_Poly"),
    (SELECT max("Tstamp") FROM kz."CAAL_RS3_Poly"),
    (SELECT max("Tstamp") FROM kg."CAAL_RS3_Poly"),
    (SELECT max("Tstamp") FROM public."CAAL_RS3_Line"),
    (SELECT max("Tstamp") FROM kz."CAAL_RS3_Line"),
    (SELECT max("Tstamp") FROM kg."CAAL_RS3_Line"),
    (SELECT max("Tstamp") FROM public."CAAL_RS3_Group"),
    (SELECT max("Tstamp") FROM kz."CAAL_RS3_Group"),
    (SELECT max("Tstamp") FROM kg."CAAL_RS3_Group"),
    (SELECT max("Tstamp") FROM public."CAAL_Institution"),
    (SELECT max("Tstamp") FROM kz."CAAL_Institution"),
    (SELECT max("Tstamp") FROM kg."CAAL_Institution"),
    (SELECT max("Tstamp") FROM public."CAAL_Vernacular"),
    (SELECT max("Tstamp") FROM kz."CAAL_Vernacular"),
    (SELECT max("Tstamp") FROM kg."CAAL_Vernacular"),

    (SELECT max("Tstamp") FROM public."CAAL_Monuments"),
    (SELECT max("Tstamp") FROM kz."CAAL_Monuments"),
    (SELECT max("Tstamp") FROM kg."CAAL_Monuments"),

    (SELECT max("Tstamp") FROM public."CAAL_Archive"),
    (SELECT max("Tstamp") FROM kz."CAAL_Archive"),
    (SELECT max("Tstamp") FROM kg."CAAL_Archive"),

    (SELECT max("Tstamp") FROM public."CAAL_Datasets"),
    (SELECT max("Tstamp") FROM public."CAAL_Cartography"),
    (SELECT max(edited_at) FROM public."CAAL_Monuments_web_edit_log"),
    (SELECT max(edited_at) FROM public."CAAL_Archive_web_edit_log"),
    (SELECT max(deleted_at) FROM public.record_registry
      WHERE status = 'deleted' AND source_schema IN ('public', 'kz', 'kg'))
  ) > (
    SELECT refreshed_at FROM ui.app_cache_status
    WHERE cache_key = 'resource_viewer_base_cache'
  ) AS changed
`;

// RS display geometry is a ~6-minute derived MV whose staleness is
// cosmetic and self-correcting (missing rows fall back to true
// geometry on the map). Returns should_refresh=true only in the 02:00 UTC
// hour and only if not already refreshed since 02:00 today.
const RS_DISPLAY_OVERNIGHT_SQL = `
  SELECT (
    EXTRACT(HOUR FROM now() AT TIME ZONE 'UTC') = 2
    AND COALESCE(
      (SELECT refreshed_at FROM ui.app_cache_status
        WHERE cache_key = 'resource_rs_display_geometry_cache'),
      'epoch'::timestamptz
    ) < date_trunc('day', now() AT TIME ZONE 'UTC') + interval '2 hours'
  ) AS changed
`;

// Change-check for the monuments family (grid base reads public.CAAL_Monuments).
const MONUMENTS_CHANGED_SQL = `
  SELECT GREATEST(
    (SELECT max("Tstamp") FROM public."CAAL_Monuments"),
    (SELECT max("Tstamp") FROM kz."CAAL_Monuments"),
    (SELECT max("Tstamp") FROM kg."CAAL_Monuments"),
    (SELECT max(edited_at) FROM public."CAAL_Monuments_web_edit_log"),
    (SELECT max(deleted_at) FROM public.record_registry
      WHERE status = 'deleted'
        AND source_schema IN ('public', 'kz', 'kg')
        AND source_table = 'CAAL_Monuments')
  ) > (
    SELECT refreshed_at FROM ui.app_cache_status
    WHERE cache_key = 'monuments_caal_cache'
  ) AS changed
`;

const MATERIALIZED_VIEWS = [
  // --------------------------------------------------------------------
  // Lookup match MVs. Tiny (milliseconds each); always refreshed so that
  // thesaurus edits propagate. MUST come before their consumers.
  // --------------------------------------------------------------------
  { name: "ui.mv_lkp_country_match",           cacheKey: "lkp_country_match_cache" },
  { name: "ui.mv_lkp_site_type_match",         cacheKey: "lkp_site_type_match_cache" },
  { name: "ui.mv_lkp_site_type_display_match", cacheKey: "lkp_site_type_display_match_cache" },
  { name: "ui.mv_lkp_classification_match",    cacheKey: "lkp_classification_match_cache" },
  { name: "ui.mv_lkp_religion_match",          cacheKey: "lkp_religion_match_cache" },
  { name: "ui.mv_lkp_cultural_period_match",   cacheKey: "lkp_cultural_period_match_cache" },
  { name: "ui.mv_lkp_loc_conf_match",          cacheKey: "lkp_loc_conf_match_cache" },
  { name: "ui.mv_lkp_admin_type_match",        cacheKey: "lkp_admin_type_match_cache" },
  { name: "ui.mv_lkp_meas_unit_match",         cacheKey: "lkp_meas_unit_match_cache" },
  { name: "ui.mv_lkp_meas_type_match",         cacheKey: "lkp_meas_type_match_cache" },
  { name: "ui.mv_lkp_designation_match",       cacheKey: "lkp_designation_match_cache" },

  // --------------------------------------------------------------------
  // Monuments family.
  // --------------------------------------------------------------------
  {
    name: "ui.mv_monuments_caal",
    cacheKey: "monuments_caal_cache",
    changeCheck: MONUMENTS_CHANGED_SQL
  },
  {
    name: "ui.mv_monuments_caal_list",
    cacheKey: "monuments_caal_list_cache",
    dependsOn: "ui.mv_monuments_caal"
  },

  // --------------------------------------------------------------------
  // Archive + shared search caches (no change-check yet; add one when the
  // archive source tables have Tstamp columns).
  // --------------------------------------------------------------------
  { name: "ui.mv_archive_caal_app",        cacheKey: "archive_caal_cache" },
  { name: "ui.mv_resource_identity",       cacheKey: "resource_identity_cache" },
  { name: "ui.mv_resource_related_search", cacheKey: "resource_related_search_cache" },

  // --------------------------------------------------------------------
  // Resource Viewer family. Base must refresh before per-layer map MVs;
  // map MVs are skipped automatically when the base is skipped.
  // --------------------------------------------------------------------
  {
    name: "ui.mv_resource_viewer_base",
    cacheKey: "resource_viewer_base_cache",
    changeCheck: VIEWER_SOURCES_CHANGED_SQL
  },
  {
    name: "ui.mv_resource_viewer_spatial",
    cacheKey: "resource_viewer_spatial_cache",
    dependsOn: "ui.mv_resource_viewer_base",
    catchUpCacheKey: "resource_viewer_base_cache"
  },
  {
    name: "ui.mv_resource_viewer_public_spatial",
    cacheKey: "resource_viewer_public_spatial_cache",
    publicSpatial: true
  },
  {
    name: "ui.mv_viewer_national_coverage",
    cacheKey: "viewer_national_coverage_cache",
    dependsOn: "ui.mv_resource_viewer_base"
  },
  {
    name: "ui.mv_resource_rs_display_geometry",
    cacheKey: "resource_rs_display_geometry_cache",
    changeCheck: RS_DISPLAY_OVERNIGHT_SQL,
    overnightOnly: true
  },
  { name: "ui.mv_resource_viewer_rs3_poly_map",     cacheKey: "resource_viewer_rs3_poly_map_cache",     dependsOn: "ui.mv_resource_viewer_base" },
  { name: "ui.mv_resource_viewer_rs3_line_map",     cacheKey: "resource_viewer_rs3_line_map_cache",     dependsOn: "ui.mv_resource_viewer_base" },
  { name: "ui.mv_resource_viewer_rs3_group_map",    cacheKey: "resource_viewer_rs3_group_map_cache",    dependsOn: "ui.mv_resource_viewer_base" },
  { name: "ui.mv_resource_viewer_institution_map",  cacheKey: "resource_viewer_institution_map_cache",  dependsOn: "ui.mv_resource_viewer_base" },
  { name: "ui.mv_resource_viewer_vernacular_map",   cacheKey: "resource_viewer_vernacular_map_cache",   dependsOn: "ui.mv_resource_viewer_base" },
  { name: "ui.mv_resource_viewer_monument_map",     cacheKey: "resource_viewer_monument_map_cache",     dependsOn: "ui.mv_resource_viewer_base" },
  { name: "ui.mv_resource_viewer_dataset_map",      cacheKey: "resource_viewer_dataset_map_cache",      dependsOn: "ui.mv_resource_viewer_base" },
  { name: "ui.mv_resource_viewer_cartography_map",  cacheKey: "resource_viewer_cartography_map_cache",  dependsOn: "ui.mv_resource_viewer_base" },
  { name: "ui.mv_resource_viewer_survey_grid_region_map", cacheKey: "resource_viewer_survey_grid_region_map_cache", dependsOn: "ui.mv_resource_viewer_base" },
  { name: "ui.mv_resource_viewer_survey_grid_map",  cacheKey: "resource_viewer_survey_grid_map_cache",  dependsOn: "ui.mv_resource_viewer_base" }

];

// Tracks which views were actually refreshed this run (vs skipped), so
// dependents and the boundary rebuild can skip in sympathy.
const refreshedThisRun = new Set();
const skippedThisRun = new Set();
const failedThisRun = new Set();

async function cacheRefreshState(cacheKey) {
  const { rows } = await pool.query(
    `SELECT
       s.refreshed_at IS NULL AS missing_refresh,
       EXTRACT(HOUR FROM now() AT TIME ZONE 'UTC') = $2
       AND COALESCE(s.refreshed_at, 'epoch'::timestamptz) <
           (date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
         AS overnight_due
     FROM (SELECT 1) AS seed
     LEFT JOIN ui.app_cache_status s ON s.cache_key = $1`,
    [cacheKey, FORCE_REFRESH_HOUR_UTC]
  );
  return rows[0];
}

async function shouldSkip(viewConfig) {
  const { name, cacheKey, changeCheck, dependsOn, overnightOnly } = viewConfig;

  // Skip if the view this one derives from failed this run.
  if (dependsOn && failedThisRun.has(dependsOn)) {
    console.log(`[MV refresh] Skipping ${name} (${dependsOn} failed this run)`);
    return true;
  }

  // Skip if the view this one derives from was skipped this run.
  if (dependsOn && skippedThisRun.has(dependsOn)) {
    // A derived cache may need its first refresh, or may have failed on
    // an earlier run even though its base was refreshed successfully.
    if (viewConfig.catchUpCacheKey) {
      const { rows } = await pool.query(`
        SELECT b.refreshed_at IS NOT NULL AND
          (d.refreshed_at IS NULL OR d.refreshed_at < b.refreshed_at) AS due
        FROM (SELECT 1) AS seed
        LEFT JOIN ui.app_cache_status b ON b.cache_key = $1
        LEFT JOIN ui.app_cache_status d ON d.cache_key = $2
      `, [viewConfig.catchUpCacheKey, cacheKey]);
      if (rows[0]?.due === true) {
        console.log(`[MV refresh] Catching up ${name}`);
        return false;
      }
    }

    console.log(`[MV refresh] Skipping ${name} (${dependsOn} was skipped)`);
    return true;
  }

  // If the dependency was refreshed, this one must refresh too.
  if (dependsOn && refreshedThisRun.has(dependsOn)) return false;

  if (!changeCheck) return false;

  // Keep the expensive RS display geometry on its existing overnight-only
  // schedule. Other change-checked caches also need an initial population.
  if (!overnightOnly) {
    const state = await cacheRefreshState(cacheKey);
    if (state.missing_refresh || state.overnight_due) {
      console.log(`[MV refresh] Forcing ${name}; ${
        state.missing_refresh ? "no recorded refresh" : "daily overnight refresh due"
      }`);
      return false;
    }
  }

  const { rows } = await pool.query(changeCheck);
  const changed = rows.length > 0 && rows[0].changed === true;

  if (!changed) {
    console.log(`[MV refresh] Skipping ${name} (no source changes since last refresh)`);
    return true;
  }
  return false;
}

async function markCacheChecked(cacheKey, note, db = pool) {
  if (!cacheKey) return;

  await db.query(
    `
    INSERT INTO ui.app_cache_status (
      cache_key,
      checked_at,
      checked_by,
      note
    )
    VALUES (
      $1,
      now(),
      'cron',
      $2
    )
    ON CONFLICT (cache_key)
    DO UPDATE SET
      checked_at = EXCLUDED.checked_at,
      checked_by = EXCLUDED.checked_by,
      note = EXCLUDED.note
    `,
    [
      cacheKey,
      note || `${cacheKey} checked by materialized-view cron job`
    ]
  );
}

async function markCacheRefreshed(cacheKey, viewName, snapshotAt, db = pool) {
  if (!cacheKey) return;

  await db.query(
    `
    INSERT INTO ui.app_cache_status (
      cache_key,
      refreshed_at,
      refreshed_by,
      checked_at,
      checked_by,
      note
    )
    VALUES (
      $1,
      COALESCE($3::timestamptz, now()),
      'cron',
      now(),
      'cron',
      $2
    )
    ON CONFLICT (cache_key)
    DO UPDATE SET
      refreshed_at = EXCLUDED.refreshed_at,
      refreshed_by = EXCLUDED.refreshed_by,
      checked_at = EXCLUDED.checked_at,
      checked_by = EXCLUDED.checked_by,
      note = EXCLUDED.note
    `,
    [
      cacheKey,
      `${viewName} refreshed by materialized-view cron job`,
      snapshotAt || null
    ]
  );
}

async function refreshView(viewConfig) {
  const { name: viewName, cacheKey } = viewConfig;

  if (await shouldSkip(viewConfig)) {
    skippedThisRun.add(viewName);

    await markCacheChecked(
      cacheKey,
      `${viewName} checked by materialized-view cron job; refresh skipped; see job log for change-check or dependency reason`
    );

    return;
  }

  // Capture the snapshot time BEFORE refreshing. The MV reflects data as of
  // roughly this moment, so refreshed_at must mean "data as of", not "finished at".
  // The 30 s margin covers rows whose Tstamp was set just before their commit;
  // overlaps are harmless because the frontend suppresses cached duplicates by CAAL_ID.
  const { rows: startRows } = await pool.query(
    `SELECT clock_timestamp() - interval '30 seconds' AS snapshot_at`
  );
  const snapshotAt = startRows[0].snapshot_at;

  console.log(`[MV refresh] Refreshing ${viewName}...`);

  if (["ui.mv_resource_viewer_base", "ui.mv_resource_viewer_spatial"].includes(viewName)) {
    // Publish rows and the matching freshness marker atomically. A failed
    // ANALYZE or status update must not leave a newer base with an old marker.
    const client = await pool.connect();
    let releaseError;
    try {
      await client.query("BEGIN");
      await client.query(`REFRESH MATERIALIZED VIEW CONCURRENTLY ${viewName}`);
      await client.query(`ANALYZE ${viewName}`);
      await markCacheRefreshed(cacheKey, viewName, snapshotAt, client);
      await client.query("COMMIT");
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch (rollbackError) { releaseError = rollbackError; }
      throw error;
    } finally {
      client.release(releaseError);
    }
  } else {
    await pool.query(`REFRESH MATERIALIZED VIEW CONCURRENTLY ${viewName}`);
    await pool.query(`ANALYZE ${viewName}`);
    await markCacheRefreshed(cacheKey, viewName, snapshotAt);
  }

  refreshedThisRun.add(viewName);
  console.log(`[MV refresh] Done ${viewName}`);
}

// Public cache has TWO dependencies: the base MV marker and the public RS
// centroid generation. Check even when the base is skipped (catch-up / RS edits).
async function refreshPublicViewerSpatial({ name, cacheKey }) {
  if (failedThisRun.has("ui.mv_resource_viewer_base")) {
    skippedThisRun.add(name);
    console.log(`[MV refresh] Skipping ${name} (base refresh failed)`);
    return;
  }
  const installed = await pool.query("SELECT to_regclass('ui.mv_resource_viewer_public_spatial') IS NOT NULL AS ok");
  if (!installed.rows[0].ok) {
    skippedThisRun.add(name);
    return; // migration can be installed separately
  }
  const client = await pool.connect();
  let releaseError;
  try {
    await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
    // Preserve the database timestamp's full precision (JS Date truncates microseconds).
    const { rows } = await client.query(`SELECT s.rs_generation, b.refreshed_at::text AS base_at,
      r.ready FROM ui.public_viewer_spatial_state s
      JOIN ui.app_cache_status b ON b.cache_key='resource_viewer_base_cache'
      CROSS JOIN viewer_public.v_resource_map_anchors_fast_ready r
      WHERE s.singleton`);
    const state = rows[0];
    if (!state?.base_at) throw new Error("Public spatial cache: missing base refresh marker");
    if (state.ready) {
      await markCacheChecked(cacheKey, `${name} checked; dependencies unchanged`, client);
      await client.query("COMMIT");
      skippedThisRun.add(name);
      console.log(`[MV refresh] Skipping ${name} (dependencies unchanged)`);
      return;
    }
    console.log(`[MV refresh] Refreshing ${name}...`);
    await client.query(`REFRESH MATERIALIZED VIEW CONCURRENTLY ${name}`);
    await client.query(`ANALYZE ${name}`);
    // A concurrent centroid mutation updates this same row. Under repeatable
    // read that causes serialization failure rather than publishing mismatched
    // rows and markers. A later cron run catches up; readers use the fallback.
    const updated = await client.query(`UPDATE ui.public_viewer_spatial_state
      SET cached_rs_generation=$1, cached_base_refreshed_at=$2, cached_at=clock_timestamp()
      WHERE singleton AND rs_generation=$1`, [state.rs_generation, state.base_at]);
    if (updated.rowCount !== 1) throw new Error("Public spatial cache: dependency generation changed");
    const check = await client.query("SELECT ready FROM viewer_public.v_resource_map_anchors_fast_ready");
    if (check.rows[0]?.ready !== true) throw new Error("Public spatial cache: readiness validation failed");
    await markCacheRefreshed(cacheKey, name, state.base_at, client);
    await client.query("COMMIT");
    refreshedThisRun.add(name);
    console.log(`[MV refresh] Done ${name}`);
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch (rollbackError) { releaseError = rollbackError; }
    throw error;
  } finally {
    client.release(releaseError);
  }
}

async function rebuildMonumentAdminBoundaryMembership() {
  // Do not rebuild membership from a base that was skipped or failed.
  if (
    skippedThisRun.has("ui.mv_monuments_caal") ||
    failedThisRun.has("ui.mv_monuments_caal")
  ) {
    console.log("[MV refresh] Skipping ui.monument_admin_boundary_membership (monuments MV was skipped or failed)");

    await markCacheChecked(
      "monument_admin_boundary_membership",
      "Monument admin boundary membership checked by materialized-view cron job; rebuild skipped because monuments cache was skipped or failed"
    );

    return;
  }

  console.log("[MV refresh] Rebuilding ui.monument_admin_boundary_membership...");

  // TEMP TABLE + TRUNCATE/INSERT must share one connection: temp tables are
  // session-scoped and pool.query may hop connections between statements.
  const client = await pool.connect();

  try {
    await client.query(`
      CREATE TEMP TABLE tmp_monument_admin_boundary_membership AS
      SELECT
        m."CAAL_ID" AS caal_id,
        m.id AS monument_id,
        b.boundary_id,
        b.admin_level,
        b.source,
        b.country_iso3,
        now() AS matched_at
      FROM ui.mv_monuments_caal m
      JOIN ui.mv_admin_boundaries_map b
        ON ST_Intersects(
          ST_SetSRID(ST_MakePoint(m."Longitude", m."Latitude"), 4326),
          b.geom
        )
      WHERE m."CAAL_ID" IS NOT NULL
        AND m."Longitude" IS NOT NULL
        AND m."Latitude" IS NOT NULL
    `);

    await client.query("BEGIN");

    try {
      await client.query(`TRUNCATE ui.monument_admin_boundary_membership`);

      await client.query(`
        INSERT INTO ui.monument_admin_boundary_membership (
          caal_id,
          monument_id,
          boundary_id,
          admin_level,
          source,
          country_iso3,
          matched_at
        )
        SELECT
          caal_id,
          monument_id,
          boundary_id,
          admin_level,
          source,
          country_iso3,
          matched_at
        FROM tmp_monument_admin_boundary_membership
      `);

      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }

    await client.query(`ANALYZE ui.monument_admin_boundary_membership`);
  } finally {
    client.release();
  }

  await markCacheRefreshed(
    "monument_admin_boundary_membership",
    "ui.monument_admin_boundary_membership"
  );

  console.log("[MV refresh] Done ui.monument_admin_boundary_membership");
}

async function rebuildResourceAdminBoundaryMembership() {
  // Derives from mv_resource_viewer_base; if the base was skipped or failed
  // this run, membership cannot be safely rebuilt.
  if (
    skippedThisRun.has("ui.mv_resource_viewer_base") ||
    failedThisRun.has("ui.mv_resource_viewer_base")
  ) {
    console.log("[MV refresh] Skipping ui.resource_admin_boundary_membership (viewer base skipped or failed)");

    await markCacheChecked(
      "resource_admin_boundary_membership",
      "Resource admin boundary membership checked by materialized-view cron job; rebuild skipped because viewer base cache was skipped or failed"
    );

    return;
  }

  console.log("[MV refresh] Rebuilding ui.resource_admin_boundary_membership...");

  const client = await pool.connect();

  try {
    await client.query(`
      CREATE TEMP TABLE tmp_resource_admin_boundary_membership AS
      SELECT
        b.record_type,
        b.source_schema,
        b.source_table,
        b.source_row_id,
        b.caal_id,
        ab.boundary_id::text AS boundary_id,
        ab.admin_level,
        ab.country_iso3,
        now() AS matched_at
      FROM ui.mv_resource_viewer_base b
      JOIN ui.mv_admin_boundaries_map ab
        ON ST_Intersects(b.centroid_4326, ab.geom)
      WHERE b.centroid_4326 IS NOT NULL
    `);

    await client.query("BEGIN");

    try {
      await client.query(`TRUNCATE ui.resource_admin_boundary_membership`);

      await client.query(`
        INSERT INTO ui.resource_admin_boundary_membership (
          record_type,
          source_schema,
          source_table,
          source_row_id,
          caal_id,
          boundary_id,
          admin_level,
          country_iso3,
          matched_at
        )
        SELECT
          record_type,
          source_schema,
          source_table,
          source_row_id,
          caal_id,
          boundary_id,
          admin_level,
          country_iso3,
          matched_at
        FROM tmp_resource_admin_boundary_membership
      `);

      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }

    await client.query(`ANALYZE ui.resource_admin_boundary_membership`);
  } finally {
    client.release();
  }

  await markCacheRefreshed(
    "resource_admin_boundary_membership",
    "ui.resource_admin_boundary_membership"
  );

  console.log("[MV refresh] Done ui.resource_admin_boundary_membership");
}

async function main() {
  const startedAt = new Date();

  console.log(`[MV refresh] Started at ${startedAt.toISOString()}`);

  // Dedicated connection to hold the advisory lock for the whole run.
  // Advisory locks are session-scoped; pool.query would hop connections.
  const lockClient = await pool.connect();

  let failed = false;

  try {
    const lockResult = await lockClient.query(
      "SELECT pg_try_advisory_lock($1) AS ok",
      [REFRESH_LOCK_ID]
    );

    if (!lockResult.rows[0].ok) {
      console.log("[MV refresh] Previous run still active, skipping this run.");
      lockClient.release();
      await pool.end();
      process.exit(0);
    }

    for (const viewConfig of MATERIALIZED_VIEWS) {
      try {
        if (viewConfig.publicSpatial) await refreshPublicViewerSpatial(viewConfig);
        else await refreshView(viewConfig);
      } catch (error) {
        failed = true;
        failedThisRun.add(viewConfig.name);

        console.error(`[MV refresh] Failed for ${viewConfig.name}:`);
        console.error(error);
      }
    }

    try {
      await rebuildMonumentAdminBoundaryMembership();
    } catch (error) {
      failed = true;
      console.error("[MV refresh] Failed rebuilding ui.monument_admin_boundary_membership:");
      console.error(error);
    }
    try {
      await rebuildResourceAdminBoundaryMembership();
    } catch (error) {
      failed = true;
      console.error("[MV refresh] Failed rebuilding ui.resource_admin_boundary_membership:");
      console.error(error);
    }
  } finally {
    try {
      await lockClient.query("SELECT pg_advisory_unlock($1)", [REFRESH_LOCK_ID]);
    } catch (error) {
      console.error("[MV refresh] Failed to release advisory lock:");
      console.error(error);
    }
    lockClient.release();
  }

  try {
    await pool.end();
  } catch (error) {
    console.error("[MV refresh] Failed to close database pool:");
    console.error(error);
  }

  const finishedAt = new Date();
  console.log(`[MV refresh] Finished at ${finishedAt.toISOString()}`);

  process.exit(failed ? 1 : 0);
}

main();