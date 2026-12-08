const path = require("path");
const express = require("express");
const session = require("express-session");
const compression = require("compression");
const pgSession = require("connect-pg-simple")(session);
const cors = require("cors");
require("dotenv").config();
// Explicit opt-in for local development only. Existing database configuration is retained.
const extentLocal = process.env.CAAL_EXTENTS_LOCAL === "1" && process.env.NODE_ENV !== "production";
const extentEnabled = process.env.CAAL_EXTENTS_DISABLED !== "1";
const pool = require("./db");
const sessionPool = require("./sessionDb");

const authRoutes = require("./auth");
const uiRoutes = require("./ui");
const lookupRoutes = require("./lookups");
const archiveRoutes = require("./archive");
const monumentsRoutes = require("./monuments");
const recordsRoutes = require("./records");
const resourceSearchRoutes = require("./resourceSearch");

const resourceViewerRoutes = require("./resourceViewerRoutes");

const { createActivityAudit } = require("./activityAudit");
const activityAudit = createActivityAudit(pool);
const app = express();
const PORT = process.env.PORT || 3000;
const appRoot = path.join(__dirname, "..");

// --------------------------------------------------------
// Middleware
// --------------------------------------------------------
if (process.env.NODE_ENV === "production" && !process.env.SESSION_SECRET) {
  throw new Error("SESSION_SECRET must be set in production");
}

if (process.env.NODE_ENV === "production" && !process.env.APP_ORIGIN) {
  throw new Error("APP_ORIGIN must be set in production");
}

app.use(cors({
  origin: process.env.APP_ORIGIN || "http://localhost:3000",
  credentials: true
}));

app.use(compression());

app.use((req,res,next)=>express.json({limit:extentEnabled && req.path.startsWith("/api/cultural-period-extents/") ? "10mb" : "100kb"})(req,res,next));

app.set("trust proxy", 1);

app.use(session({
  store: new pgSession({
    pool: sessionPool,
    tableName: "user_sessions"
  }),
  secret: process.env.SESSION_SECRET || "change-this-for-production",
  resave: false,
  saveUninitialized: false,
  rolling: true,
  cookie: {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: 3 * 60 * 60 * 1000
  }
}));

// Database-backed request history; query strings, bodies and cookies are excluded.
app.use(activityAudit.middleware);

// logging middleware
app.use((req, res, next) => {
  const start = Date.now();

  res.on("finish", () => {
    const shouldLogTiming =
      process.env.API_TIMING_LOGS === "true" &&
      req.url.startsWith("/api/");

    if (shouldLogTiming) {
      console.log(
        `[API timing] ${req.method} ${req.url} ${res.statusCode} ${Date.now() - start}ms`
      );
    }
  });

  next();
});

// --------------------------------------------------------
// API routes
// --------------------------------------------------------
app.get("/api/health", async (req, res) => {
  try {
    const result = await pool.query("SELECT NOW() AS server_time");
    res.json({
      ok: true,
      message: "Backend is running",
      db_time: result.rows[0].server_time
    });
  } catch (error) {
    console.error("Health check failed:");
    console.error(error);

    res.status(500).json({
      ok: false,
      error: "Database connection failed",
      detail: error.message
    });
  }
});

app.get("/api/test", (req, res) => {
  res.json({ ok: true, message: "server route works" });
});

app.use("/api/public-feedback", require("./publicFeedback").createPublicFeedbackRouter(pool));

app.use("/api/auth", authRoutes);
app.use("/api/ui", uiRoutes);
app.use("/api/lookups", lookupRoutes);
app.use("/api/archive", archiveRoutes);
app.use("/api/records", recordsRoutes);
app.use("/api", resourceSearchRoutes);
app.use("/api", monumentsRoutes);
app.use("/api/viewer", resourceViewerRoutes);
if (extentEnabled) app.use("/api/cultural-period-extents", require("./culturalPeriodExtents"));
app.use("/api/public-viewer", require("./publicViewerRoutes").createPublicRouter(require("./publicViewerDb")));

// --------------------------------------------------------
// Static frontend
// --------------------------------------------------------
app.get("/", (req, res, next) => {
  if (String(req.hostname).toLowerCase() !== "data.uclcaal.org") {
    return next();
  }

  res.locals.auditPage = "public_viewer";
  res.sendFile(path.join(appRoot, "public-viewer.html"));
});

app.use((req, res, next) => {
  if (/^\/(backend|sql|node_modules)(\/|$)/i.test(req.path) || /\.env(?:$|[./])/i.test(req.path)) return res.sendStatus(404);
  next();
});
app.get(["/cultural-period-extents.html","/cultural-period-extents.html/"], (req,res,next)=>{if(!extentEnabled)return res.sendStatus(404);if(!req.session?.appSession?.user?.user_id)return res.redirect("/index.html");require("./culturalPeriodExtents").authorise(req,res,err=>err?res.sendStatus(err.status||500):next());});
app.use(express.static(appRoot));

app.get("/", (req, res) => {
  res.sendFile(path.join(appRoot, "index.html"));
});

// Optional direct routes for convenience
app.get("/home.html", (req, res) => {
  res.sendFile(path.join(appRoot, "home.html"));
});

app.get("/archive.html", (req, res) => {
  res.sendFile(path.join(appRoot, "archive.html"));
});

app.get("/monuments.html", (req, res) => {
  res.sendFile(path.join(appRoot, "monuments.html"));
});

// --------------------------------------------------------
// Start server
// --------------------------------------------------------
app.listen(PORT, extentLocal ? "127.0.0.1" : "0.0.0.0", () => {
  console.log(`Server listening on port ${PORT}`);
});
