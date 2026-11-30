// ================================================================
// db.js - Tiny JSON "database"
//
// Locally: data lives in backend/data/*.json and is read/written with fs.
// On Vercel (when a Blob store is connected): the same JSON documents are
// kept in a private Vercel Blob store. `blobSync` middleware loads the
// latest copy before each API request and saves any changes before the
// response is sent, so the route code can stay synchronous.
// ================================================================

const fs = require("fs");
const path = require("path");

const DATA_DIR = path.join(__dirname, "..", "data");

const DEFAULT_DATA = {
  users: [],
  lectures: [],
  quizzes: [],
  planners: [],
  timetables: [],
  attendance: [],
  attendanceSessions: []
};

const USE_BLOB = Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.BLOB_STORE_ID);

// Each document: local file + in-memory copy used in Blob mode
const docs = {
  db: { file: path.join(DATA_DIR, "db.json"), defaults: DEFAULT_DATA },
  flashcards: { file: path.join(DATA_DIR, "flashcards_progress.json"), defaults: {} }
};
for (const d of Object.values(docs)) {
  d.raw = null;
  d.etag = null;
  d.dirty = false;
}

function seedRaw(d) {
  try {
    if (fs.existsSync(d.file)) return fs.readFileSync(d.file, "utf-8");
  } catch (_) {}
  return JSON.stringify(d.defaults, null, 2);
}

// ---------- Generic document access (sync) ----------
function readDoc(name) {
  const d = docs[name];
  let raw;
  if (USE_BLOB) {
    raw = d.raw != null ? d.raw : seedRaw(d);
  } else {
    if (!fs.existsSync(d.file)) writeDoc(name, d.defaults);
    raw = fs.readFileSync(d.file, "utf-8");
  }
  try {
    return JSON.parse(raw);
  } catch (err) {
    // If the data is ever corrupted, reset it instead of crashing the server
    writeDoc(name, d.defaults);
    return JSON.parse(JSON.stringify(d.defaults));
  }
}

function writeDoc(name, data) {
  const d = docs[name];
  const raw = JSON.stringify(data, null, 2);
  if (USE_BLOB) {
    d.raw = raw;
    d.dirty = true;
  } else {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
    fs.writeFileSync(d.file, raw, "utf-8");
  }
}

// ---------- Main database helpers (same API as before) ----------
function ensureDbExists() {
  if (!USE_BLOB && !fs.existsSync(docs.db.file)) writeDoc("db", DEFAULT_DATA);
}

function readDb() {
  const data = readDoc("db");
  for (const key of Object.keys(DEFAULT_DATA)) {
    if (!data[key]) data[key] = [];
  }
  return data;
}

function writeDb(data) {
  writeDoc("db", data);
}

// ---------- Vercel Blob sync ----------
async function loadFromBlob(name) {
  const { get } = require("@vercel/blob");
  const d = docs[name];
  const result = await get(`${name}.json`, {
    access: "private",
    useCache: false,
    ifNoneMatch: d.dirty ? undefined : d.etag || undefined
  });
  if (!result) {
    // First run: seed the store from the bundled JSON file
    d.raw = seedRaw(d);
    d.etag = null;
    d.dirty = true;
    return;
  }
  if (result.statusCode === 304) return;
  d.raw = await new Response(result.stream).text();
  d.etag = result.blob.etag;
  d.dirty = false;
}

async function flushToBlob() {
  const { put } = require("@vercel/blob");
  await Promise.all(
    Object.entries(docs)
      .filter(([, d]) => d.dirty)
      .map(async ([name, d]) => {
        const raw = d.raw;
        d.dirty = false;
        try {
          await put(`${name}.json`, raw, {
            access: "private",
            allowOverwrite: true,
            addRandomSuffix: false,
            contentType: "application/json",
            cacheControlMaxAge: 60
          });
          d.etag = null; // force a full re-read next time
        } catch (err) {
          d.dirty = true;
          throw err;
        }
      })
  );
}

// Express middleware: load before the route runs, save before responding
async function blobSync(req, res, next) {
  if (!USE_BLOB) return next();
  try {
    const names = ["db"];
    if (req.path.startsWith("/flashcards")) names.push("flashcards");
    await Promise.all(names.map(loadFromBlob));
  } catch (err) {
    console.error("Failed to load data from Vercel Blob:", err);
    return res.status(503).json({ message: "Storage is temporarily unavailable. Please try again." });
  }

  const originalEnd = res.end;
  res.end = function (...args) {
    if (!Object.values(docs).some((d) => d.dirty)) return originalEnd.apply(this, args);
    flushToBlob()
      .catch((err) => console.error("Failed to save data to Vercel Blob:", err))
      .finally(() => originalEnd.apply(this, args));
    return this;
  };
  next();
}

module.exports = { readDb, writeDb, ensureDbExists, readDoc, writeDoc, blobSync, USE_BLOB };
