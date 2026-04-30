const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const PORT = Number(process.env.PORT || 4173);
const HOST = process.env.HOST || (process.env.RENDER ? "0.0.0.0" : "127.0.0.1");
const DATA_DIR = path.join(__dirname, "data");
const DATA_FILE = path.join(DATA_DIR, "store.json");
const SECRET_FILE = path.join(DATA_DIR, "session.key");
const PUBLIC_ROOT = __dirname;
const SESSION_MAX_AGE_MS = 1000 * 60 * 60 * 10;
const LOGIN_WINDOW_MS = 1000 * 60 * 10;
const LOGIN_MAX_ATTEMPTS = 8;

const sessions = new Map();
const loginAttempts = new Map();

const sampleInventory = [
  {
    id: crypto.randomUUID(),
    name: "Safety Glasses",
    sku: "PPE-100",
    category: "PPE",
    location: "Aisle 1",
    unit: "pair",
    quantity: 96,
    reorderLevel: 24,
    notes: "Clear lens",
  },
  {
    id: crypto.randomUUID(),
    name: "Nitrile Gloves",
    sku: "PPE-210",
    category: "PPE",
    location: "Aisle 1",
    unit: "box",
    quantity: 42,
    reorderLevel: 20,
    notes: "Large",
  },
  {
    id: crypto.randomUUID(),
    name: "Cutting Wheels",
    sku: "FAB-330",
    category: "Fabrication",
    location: "Tool Crib",
    unit: "disc",
    quantity: 15,
    reorderLevel: 18,
    notes: "4.5 inch",
  },
  {
    id: crypto.randomUUID(),
    name: "Electrical Tape",
    sku: "ELE-025",
    category: "Electrical",
    location: "Bin C4",
    unit: "roll",
    quantity: 64,
    reorderLevel: 12,
    notes: "Black",
  },
];

ensureDataStore();
const sessionSecret = getSessionSecret();

const server = http.createServer(async (req, res) => {
  try {
    addSecurityHeaders(res);

    if (req.url.startsWith("/api/")) {
      await handleApi(req, res);
      return;
    }

    serveStatic(req, res);
  } catch (error) {
    sendJson(res, error.status || 500, { error: error.expose ? error.message : "Server error." });
  }
});

server.listen(PORT, HOST, () => {
  const visibleHost = HOST === "0.0.0.0" ? "127.0.0.1" : HOST;
  console.log(`Material Inventory is running at http://${visibleHost}:${PORT}`);
  const initialFile = path.join(DATA_DIR, "initial-admin.txt");
  if (fs.existsSync(initialFile)) {
    console.log(`First admin credentials were written to ${initialFile}`);
  }
});

async function handleApi(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const session = getSession(req);

  if (req.method === "GET" && url.pathname === "/api/session") {
    sendJson(res, 200, {
      user: session ? publicUser(session.user) : null,
      csrfToken: session?.csrfToken || "",
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/login") {
    await handleLogin(req, res);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/logout") {
    if (session) sessions.delete(session.id);
    clearCookie(res);
    sendJson(res, 200, { ok: true });
    return;
  }

  requireSession(session);
  if (req.method !== "GET") requireCsrf(req, session);

  if (req.method === "GET" && url.pathname === "/api/data") {
    const store = readStore();
    sendJson(res, 200, {
      inventory: store.inventory,
      logs: store.logs,
      users: store.users.map(publicUser),
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/inventory") {
    requireAdmin(session);
    const body = await readJson(req);
    const store = readStore();
    const item = cleanItem({ ...body, id: crypto.randomUUID() });
    store.inventory.push(item);
    addLog(store, item, "created", item.quantity, "Material added", session.user.name);
    writeStore(store);
    sendJson(res, 201, { item });
    return;
  }

  const inventoryMatch = url.pathname.match(/^\/api\/inventory\/([^/]+)$/);
  if (inventoryMatch && req.method === "PUT") {
    requireAdmin(session);
    const body = await readJson(req);
    const store = readStore();
    const item = store.inventory.find((entry) => entry.id === inventoryMatch[1]);
    if (!item) throw httpError(404, "Material was not found.");
    const previousQuantity = item.quantity;
    Object.assign(item, cleanItem({ ...body, id: item.id }));
    const quantityDifference = item.quantity - previousQuantity;
    if (quantityDifference !== 0) {
      addLog(
        store,
        item,
        "adjustment",
        Math.abs(quantityDifference),
        `${quantityDifference > 0 ? "Added" : "Removed"} stock`,
        session.user.name,
      );
    }
    writeStore(store);
    sendJson(res, 200, { item });
    return;
  }

  if (inventoryMatch && req.method === "DELETE") {
    requireAdmin(session);
    const store = readStore();
    const item = store.inventory.find((entry) => entry.id === inventoryMatch[1]);
    if (!item) throw httpError(404, "Material was not found.");
    store.inventory = store.inventory.filter((entry) => entry.id !== item.id);
    addLog(store, item, "deleted", item.quantity, "Material deleted", session.user.name);
    writeStore(store);
    sendJson(res, 200, { ok: true });
    return;
  }

  const checkoutMatch = url.pathname.match(/^\/api\/inventory\/([^/]+)\/checkout$/);
  if (checkoutMatch && req.method === "POST") {
    const body = await readJson(req);
    const quantity = clampNumber(body.quantity, 1);
    const store = readStore();
    const item = store.inventory.find((entry) => entry.id === checkoutMatch[1]);
    if (!item) throw httpError(404, "Material was not found.");
    if (quantity > item.quantity) throw httpError(400, "Not enough stock is available.");
    item.quantity -= quantity;
    addLog(store, item, "checkout", quantity, cleanText(body.notes), cleanText(body.usedBy) || session.user.name);
    writeStore(store);
    sendJson(res, 200, { item });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/users") {
    requireAdmin(session);
    const body = await readJson(req);
    const username = cleanUsername(body.username);
    const password = String(body.password || "");
    const role = body.role === "admin" ? "admin" : "user";
    const name = cleanText(body.name);
    if (!username || !name || password.length < 8) {
      throw httpError(400, "Use a name, username, and password with at least 8 characters.");
    }

    const store = readStore();
    if (store.users.some((user) => user.username === username)) {
      throw httpError(409, "That username already exists.");
    }

    store.users.push({
      username,
      name,
      role,
      passwordHash: hashPassword(password),
      createdAt: new Date().toISOString(),
    });
    writeStore(store);
    sendJson(res, 201, { user: publicUser(store.users.at(-1)) });
    return;
  }

  const userMatch = url.pathname.match(/^\/api\/users\/([^/]+)$/);
  if (userMatch && req.method === "DELETE") {
    requireAdmin(session);
    const username = cleanUsername(decodeURIComponent(userMatch[1]));
    if (username === session.user.username) throw httpError(400, "You cannot remove your own login.");

    const store = readStore();
    const user = store.users.find((entry) => entry.username === username);
    if (!user) throw httpError(404, "User was not found.");
    const adminCount = store.users.filter((entry) => entry.role === "admin").length;
    if (user.role === "admin" && adminCount <= 1) throw httpError(400, "At least one admin must remain.");

    store.users = store.users.filter((entry) => entry.username !== username);
    writeStore(store);
    sendJson(res, 200, { ok: true });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/reset-sample-data") {
    requireAdmin(session);
    const store = readStore();
    store.inventory = sampleInventory.map((item) => ({ ...item, id: crypto.randomUUID() }));
    store.logs = [];
    writeStore(store);
    sendJson(res, 200, { ok: true });
    return;
  }

  throw httpError(404, "Route was not found.");
}

async function handleLogin(req, res) {
  const ip = req.socket.remoteAddress || "unknown";
  if (isRateLimited(ip)) throw httpError(429, "Too many login attempts. Try again shortly.");

  const body = await readJson(req);
  const username = cleanUsername(body.username);
  const role = body.role === "admin" ? "admin" : "user";
  const password = String(body.password || "");
  const store = readStore();
  const user = store.users.find((entry) => entry.username === username);

  if (!user || user.role !== role || !verifyPassword(password, user.passwordHash)) {
    recordFailedLogin(ip);
    throw httpError(401, "The username, password, or role does not match.");
  }

  loginAttempts.delete(ip);
  const id = crypto.randomBytes(32).toString("base64url");
  const csrfToken = crypto.randomBytes(32).toString("base64url");
  sessions.set(id, {
    id,
    csrfToken,
    user: publicUser(user),
    expiresAt: Date.now() + SESSION_MAX_AGE_MS,
  });

  setCookie(res, id);
  sendJson(res, 200, { user: publicUser(user), csrfToken });
}

function ensureDataStore() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(DATA_FILE)) return;

  const password = process.env.INVENTORY_ADMIN_PASSWORD || crypto.randomBytes(12).toString("base64url");
  const store = {
    inventory: sampleInventory.map((item) => ({ ...item, id: crypto.randomUUID() })),
    logs: [],
    users: [
      {
        username: "admin",
        name: "Admin",
        role: "admin",
        passwordHash: hashPassword(password),
        createdAt: new Date().toISOString(),
      },
    ],
  };

  writeStore(store);
  fs.writeFileSync(
    path.join(DATA_DIR, "initial-admin.txt"),
    `Initial admin login\nUsername: admin\nPassword: ${password}\n\nUse this once, then create named admin/user accounts in Settings.\n`,
    "utf8",
  );
}

function getSessionSecret() {
  if (process.env.SESSION_SECRET) return process.env.SESSION_SECRET;
  if (!fs.existsSync(SECRET_FILE)) {
    fs.writeFileSync(SECRET_FILE, crypto.randomBytes(48).toString("base64url"), { mode: 0o600 });
  }
  return fs.readFileSync(SECRET_FILE, "utf8");
}

function readStore() {
  return JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
}

function writeStore(store) {
  fs.writeFileSync(DATA_FILE, `${JSON.stringify(store, null, 2)}\n`, { mode: 0o600 });
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("base64url");
  const hash = crypto.scryptSync(password, salt, 64).toString("base64url");
  return `scrypt$${salt}$${hash}`;
}

function verifyPassword(password, storedHash) {
  const [, salt, hash] = String(storedHash || "").split("$");
  if (!salt || !hash) return false;
  const expected = Buffer.from(hash, "base64url");
  const actual = crypto.scryptSync(password, salt, 64);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

function getSession(req) {
  const cookies = parseCookies(req.headers.cookie || "");
  const raw = cookies.inventory_session;
  if (!raw) return null;
  const [id, signature] = raw.split(".");
  if (!id || !signature || sign(id) !== signature) return null;

  const session = sessions.get(id);
  if (!session || session.expiresAt < Date.now()) {
    sessions.delete(id);
    return null;
  }
  session.expiresAt = Date.now() + SESSION_MAX_AGE_MS;
  return session;
}

function setCookie(res, id) {
  const secure = process.env.COOKIE_SECURE === "true" ? "; Secure" : "";
  res.setHeader(
    "Set-Cookie",
    `inventory_session=${id}.${sign(id)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(
      SESSION_MAX_AGE_MS / 1000,
    )}${secure}`,
  );
}

function clearCookie(res) {
  res.setHeader("Set-Cookie", "inventory_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
}

function sign(value) {
  return crypto.createHmac("sha256", sessionSecret).update(value).digest("base64url");
}

function requireSession(session) {
  if (!session) throw httpError(401, "Please sign in again.");
}

function requireAdmin(session) {
  if (session.user.role !== "admin") throw httpError(403, "Admin access is required.");
}

function requireCsrf(req, session) {
  if (req.headers["x-csrf-token"] !== session.csrfToken) {
    throw httpError(403, "Security check failed. Refresh and try again.");
  }
}

function isRateLimited(ip) {
  const record = loginAttempts.get(ip);
  if (!record) return false;
  if (Date.now() - record.firstAttemptAt > LOGIN_WINDOW_MS) {
    loginAttempts.delete(ip);
    return false;
  }
  return record.count >= LOGIN_MAX_ATTEMPTS;
}

function recordFailedLogin(ip) {
  const record = loginAttempts.get(ip);
  if (!record || Date.now() - record.firstAttemptAt > LOGIN_WINDOW_MS) {
    loginAttempts.set(ip, { count: 1, firstAttemptAt: Date.now() });
    return;
  }
  record.count += 1;
}

function addLog(store, item, type, quantity, notes = "", user = "Admin") {
  store.logs.push({
    id: crypto.randomUUID(),
    date: new Date().toISOString(),
    itemId: item.id,
    itemName: item.name,
    type,
    quantity,
    user,
    notes,
  });
}

function publicUser(user) {
  return {
    username: user.username,
    name: user.name,
    role: user.role,
  };
}

function cleanItem(item) {
  return {
    id: item.id,
    name: cleanText(item.name),
    sku: cleanText(item.sku),
    category: cleanText(item.category),
    location: cleanText(item.location),
    unit: cleanText(item.unit) || "ea",
    quantity: clampNumber(item.quantity, 0),
    reorderLevel: clampNumber(item.reorderLevel, 0),
    notes: cleanText(item.notes),
  };
}

function cleanText(value) {
  return String(value || "").trim().slice(0, 200);
}

function cleanUsername(value) {
  return String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "")
    .slice(0, 40);
}

function clampNumber(value, min = 0) {
  const number = Number(value);
  if (!Number.isFinite(number)) return min;
  return Math.max(min, Math.floor(number));
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  if (Buffer.concat(chunks).length > 100_000) throw httpError(413, "Request is too large.");
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw httpError(400, "Invalid JSON.");
  }
}

function serveStatic(req, res) {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const requested = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  const filePath = path.normalize(path.join(PUBLIC_ROOT, requested));

  if (!filePath.startsWith(PUBLIC_ROOT)) {
    sendText(res, 403, "Forbidden");
    return;
  }

  fs.readFile(filePath, (error, data) => {
    if (error) {
      sendText(res, 404, "Not found");
      return;
    }

    res.writeHead(200, {
      "Content-Type": contentType(filePath),
      "Cache-Control": filePath.endsWith(".html") ? "no-store" : "public, max-age=3600",
    });
    res.end(data);
  });
}

function addSecurityHeaders(res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  );
}

function sendJson(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(payload));
}

function sendText(res, status, text) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8" });
  res.end(text);
}

function httpError(status, message) {
  const error = new Error(message);
  error.status = status;
  error.expose = true;
  return error;
}

function parseCookies(header) {
  return Object.fromEntries(
    header
      .split(";")
      .map((part) => part.trim().split("="))
      .filter(([key, value]) => key && value),
  );
}

function contentType(filePath) {
  const extension = path.extname(filePath).toLowerCase();
  return (
    {
      ".html": "text/html; charset=utf-8",
      ".css": "text/css; charset=utf-8",
      ".js": "application/javascript; charset=utf-8",
      ".jpg": "image/jpeg",
      ".jpeg": "image/jpeg",
      ".png": "image/png",
      ".svg": "image/svg+xml",
    }[extension] || "application/octet-stream"
  );
}
