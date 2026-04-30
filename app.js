let state = { inventory: [], logs: [], users: [] };
let session = null;
let csrfToken = "";
let view = "inventory";
let searchTerm = "";
let modal = null;
let loginError = "";
let notice = "";

const app = document.querySelector("#app");
app.addEventListener("click", handleAppClick);

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...(csrfToken ? { "X-CSRF-Token": csrfToken } : {}),
      ...(options.headers || {}),
    },
    ...options,
  });

  const contentType = response.headers.get("content-type") || "";
  const payload = contentType.includes("application/json") ? await response.json() : null;

  if (!response.ok) {
    throw new Error(payload?.error || "The request could not be completed.");
  }

  return payload;
}

async function init() {
  try {
    const payload = await api("/api/session");
    session = payload.user;
    csrfToken = payload.csrfToken || "";
    if (session) await loadData();
  } catch {
    session = null;
  }

  render();
}

async function loadData() {
  const payload = await api("/api/data");
  state = payload;
}

function render() {
  if (!session) {
    renderLogin();
    return;
  }

  renderDashboard();
}

function renderLogin() {
  app.className = "app-shell";
  app.innerHTML = `
    <section class="login-screen">
      <div class="login-panel">
        <div class="login-brand">
          <div class="login-logo-frame">
            <img class="login-logo" src="/assets/trinity-logo.jpg" alt="Trinity Surface Solutions LLC" />
          </div>
          <div>
            <h1>Material Inventory</h1>
            <p>Track stock, checkouts, reorder levels, and team usage from one shared counter.</p>
          </div>
        </div>
        <form class="login-form" id="loginForm">
          <h2>Sign in</h2>
          <div class="segmented" role="tablist" aria-label="Account type">
            <button type="button" class="active" data-role="admin">Admin</button>
            <button type="button" data-role="user">User</button>
          </div>
          <input type="hidden" id="role" value="admin" />
          <div class="field">
            <label for="username">Username</label>
            <input id="username" autocomplete="username" required />
          </div>
          <div class="field">
            <label for="password">Password</label>
            <input id="password" type="password" autocomplete="current-password" required />
          </div>
          ${loginError ? `<p class="error">${escapeHtml(loginError)}</p>` : ""}
          <button type="submit" id="loginSubmit">Sign in</button>
          <p class="hint">Use the admin credentials created when the server starts.</p>
        </form>
      </div>
    </section>
  `;

  document.querySelector("#loginForm").addEventListener("submit", handleLogin);
}

async function handleLogin(event) {
  event.preventDefault();
  loginError = "";

  const username = document.querySelector("#username").value.trim().toLowerCase();
  const password = document.querySelector("#password").value;
  const role = document.querySelector("#role").value;

  try {
    const payload = await api("/api/login", {
      method: "POST",
      body: JSON.stringify({ username, password, role }),
    });
    session = payload.user;
    csrfToken = payload.csrfToken;
    await loadData();
    view = "inventory";
    notice = "";
    render();
  } catch (error) {
    loginError = error.message;
    renderLogin();
  }
}

function renderDashboard() {
  const tabs = session.role === "admin" ? ["inventory", "activity", "settings"] : ["inventory", "activity"];
  app.innerHTML = `
    <section class="dashboard">
      <aside class="sidebar">
        <div>
          <div class="brand-mark">MI</div>
          <h1>Material Inventory</h1>
          <p>${escapeHtml(session.name)} - ${capitalize(session.role)}</p>
        </div>
        <nav class="nav">
          ${tabs.map((tab) => `<button class="${view === tab ? "active" : ""}" data-view="${tab}">${capitalize(tab)}</button>`).join("")}
        </nav>
        <div class="sidebar-footer">
          <button class="button-secondary" id="logout">Sign out</button>
        </div>
      </aside>
      <div class="content">
        ${notice ? `<p class="notice">${escapeHtml(notice)}</p>` : ""}
        ${renderView()}
      </div>
    </section>
    ${modal ? renderModal() : ""}
  `;

  bindViewEvents();
  bindModalEvents();
}

function renderView() {
  if (view === "activity") return renderActivity();
  if (view === "settings") return renderSettings();
  return renderInventory();
}

function renderInventory() {
  const visibleInventory = filteredInventory();
  const totalItems = state.inventory.length;
  const lowStock = state.inventory.filter((item) => item.quantity <= item.reorderLevel).length;
  const totalStock = state.inventory.reduce((sum, item) => sum + Number(item.quantity || 0), 0);
  const usedThisMonth = state.logs
    .filter((log) => log.type === "checkout" && isThisMonth(log.date))
    .reduce((sum, log) => sum + Number(log.quantity || 0), 0);

  return `
    <header class="topbar">
      <div>
        <h2>Inventory</h2>
        <p class="hint">Current stock and checkout availability.</p>
      </div>
      <div class="toolbar">
        <input class="search" id="search" placeholder="Search materials" value="${escapeHtml(searchTerm)}" />
        ${session.role === "admin" ? `<button id="addItem">Add item</button>` : ""}
      </div>
    </header>
    <section class="stats-grid">
      <div class="stat"><span>Items</span><strong>${totalItems}</strong></div>
      <div class="stat"><span>Stock on hand</span><strong>${totalStock}</strong></div>
      <div class="stat"><span>Low stock</span><strong>${lowStock}</strong></div>
      <div class="stat"><span>Used this month</span><strong>${usedThisMonth}</strong></div>
    </section>
    <section class="section">
      <div class="section-title">
        <h2>Materials</h2>
        <div class="actions">
          ${session.role === "admin" ? `<button class="button-secondary" id="exportLogs">Export log</button>` : ""}
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Material</th>
              <th>Category</th>
              <th>Location</th>
              <th>Available</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${
              visibleInventory.length
                ? visibleInventory.map(renderInventoryRow).join("")
                : `<tr><td colspan="6"><p class="empty">No materials match the current search.</p></td></tr>`
            }
          </tbody>
        </table>
      </div>
    </section>
  `;
}

function renderInventoryRow(item) {
  const status = stockStatus(item);
  return `
    <tr>
      <td>
        <div class="item-name">${escapeHtml(item.name)}</div>
        <div class="subtext">${escapeHtml(item.sku || "No SKU")} ${item.notes ? `- ${escapeHtml(item.notes)}` : ""}</div>
      </td>
      <td>${escapeHtml(item.category || "Unassigned")}</td>
      <td>${escapeHtml(item.location || "Unassigned")}</td>
      <td><strong>${item.quantity}</strong> ${escapeHtml(item.unit || "ea")}</td>
      <td><span class="badge ${status.className}">${status.label}</span></td>
      <td>
        <div class="actions">
          <button class="button-secondary" data-checkout="${item.id}" ${item.quantity <= 0 ? "disabled" : ""}>Check out</button>
          ${
            session.role === "admin"
              ? `<button class="button-secondary icon-button" aria-label="Edit ${escapeHtml(item.name)}" title="Edit" data-edit="${item.id}">&#9998;</button>
                 <button class="button-danger icon-button" aria-label="Delete ${escapeHtml(item.name)}" title="Delete" data-delete="${item.id}">&#215;</button>`
              : ""
          }
        </div>
      </td>
    </tr>
  `;
}

function renderActivity() {
  const logs = [...state.logs].sort((a, b) => new Date(b.date) - new Date(a.date));
  return `
    <header class="topbar">
      <div>
        <h2>Activity</h2>
        <p class="hint">Inventory changes and material usage.</p>
      </div>
      <div class="toolbar">
        ${session.role === "admin" ? `<button class="button-secondary" id="exportLogs">Export log</button>` : ""}
      </div>
    </header>
    <section class="section">
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Material</th>
              <th>Action</th>
              <th>Quantity</th>
              <th>User</th>
              <th>Notes</th>
            </tr>
          </thead>
          <tbody>
            ${
              logs.length
                ? logs.map(renderLogRow).join("")
                : `<tr><td colspan="6"><p class="empty">No activity has been recorded yet.</p></td></tr>`
            }
          </tbody>
        </table>
      </div>
    </section>
  `;
}

function renderLogRow(log) {
  return `
    <tr>
      <td>${formatDate(log.date)}</td>
      <td>${escapeHtml(log.itemName)}</td>
      <td><span class="badge">${escapeHtml(labelForType(log.type))}</span></td>
      <td>${log.quantity}</td>
      <td>${escapeHtml(log.user)}</td>
      <td>${escapeHtml(log.notes || "")}</td>
    </tr>
  `;
}

function renderSettings() {
  return `
    <header class="topbar">
      <div>
        <h2>Settings</h2>
        <p class="hint">Admin controls for user logins and server data.</p>
      </div>
    </header>
    <section class="section settings-section">
      <div class="section-title">
        <h2>User logins</h2>
      </div>
      <form class="modal-body" id="userForm">
        <div class="form-grid">
          ${inputField("userName", "Full name", "", "text", true)}
          ${inputField("userUsername", "Username", "", "text", true)}
          ${inputField("userPassword", "Temporary password", "", "password", true)}
          <div class="field">
            <label for="userRole">Role</label>
            <select id="userRole" name="userRole" required>
              <option value="user">User</option>
              <option value="admin">Admin</option>
            </select>
          </div>
        </div>
        <div class="form-actions">
          <button type="button" id="addUserSubmit">Add login</button>
        </div>
      </form>
      <div class="table-wrap">
        <table class="users-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>Username</th>
              <th>Role</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${renderUserRows()}
          </tbody>
        </table>
      </div>
    </section>
    <section class="section">
      <div class="section-title">
        <h2>Data</h2>
      </div>
      <div class="modal-body">
        <p class="hint">Inventory, activity, and users are stored on the server. Passwords are never shown here.</p>
        <div class="form-actions">
          <button class="button-secondary" id="exportLogs">Export activity CSV</button>
          <button class="button-danger" id="resetData">Reset sample inventory</button>
        </div>
      </div>
    </section>
  `;
}

function renderModal() {
  if (modal.type === "item") return renderItemModal();
  if (modal.type === "checkout") return renderCheckoutModal();
  return "";
}

function renderItemModal() {
  const item = modal.item || {
    name: "",
    sku: "",
    category: "",
    location: "",
    unit: "ea",
    quantity: 0,
    reorderLevel: 0,
    notes: "",
  };

  return `
    <div class="modal-backdrop">
      <form class="modal" id="itemForm">
        <div class="modal-header">
          <h2>${modal.item ? "Edit material" : "Add material"}</h2>
          <button type="button" class="button-secondary icon-button" aria-label="Close" title="Close" data-close>&#215;</button>
        </div>
        <div class="modal-body">
          <div class="form-grid">
            ${inputField("name", "Material", item.name, "text", true)}
            ${inputField("sku", "SKU", item.sku)}
            ${inputField("category", "Category", item.category)}
            ${inputField("location", "Location", item.location)}
            ${inputField("unit", "Unit", item.unit, "text", true)}
            ${inputField("quantity", "Quantity", item.quantity, "number", true, 0)}
            ${inputField("reorderLevel", "Reorder level", item.reorderLevel, "number", true, 0)}
            <div class="field span-2">
              <label for="notes">Notes</label>
              <textarea id="notes" name="notes">${escapeHtml(item.notes || "")}</textarea>
            </div>
          </div>
          <div class="form-actions">
            <button type="submit">Save</button>
            <button type="button" class="button-secondary" data-close>Cancel</button>
          </div>
        </div>
      </form>
    </div>
  `;
}

function renderCheckoutModal() {
  const item = findItem(modal.itemId);
  if (!item) return "";

  return `
    <div class="modal-backdrop">
      <form class="modal" id="checkoutForm">
        <div class="modal-header">
          <h2>Check out material</h2>
          <button type="button" class="button-secondary icon-button" aria-label="Close" title="Close" data-close>&#215;</button>
        </div>
        <div class="modal-body">
          <p class="hint"><strong>${escapeHtml(item.name)}</strong> has ${item.quantity} ${escapeHtml(item.unit || "ea")} available.</p>
          ${inputField("quantity", "Quantity used", 1, "number", true, 1, item.quantity)}
          ${inputField("user", "Used by", session.name, "text", true)}
          <div class="field">
            <label for="notes">Job or notes</label>
            <textarea id="notes" name="notes"></textarea>
          </div>
          <div class="form-actions">
            <button type="submit">Check out</button>
            <button type="button" class="button-secondary" data-close>Cancel</button>
          </div>
        </div>
      </form>
    </div>
  `;
}

function inputField(name, label, value, type = "text", required = false, min = "", max = "") {
  return `
    <div class="field">
      <label for="${name}">${label}</label>
      <input id="${name}" name="${name}" type="${type}" value="${escapeHtml(String(value ?? ""))}"
        ${required ? "required" : ""} ${min !== "" ? `min="${min}"` : ""} ${max !== "" ? `max="${max}"` : ""} />
    </div>
  `;
}

function bindViewEvents() {
  document.querySelector("#search")?.addEventListener("input", (event) => {
    searchTerm = event.target.value;
    render();
  });

  document.querySelector("#userForm")?.addEventListener("submit", saveUser);
}

function bindModalEvents() {
  document.querySelector(".modal-backdrop")?.addEventListener("click", (event) => {
    if (event.target.classList.contains("modal-backdrop")) {
      modal = null;
      render();
    }
  });

  document.querySelector("#itemForm")?.addEventListener("submit", saveItem);
  document.querySelector("#checkoutForm")?.addEventListener("submit", checkoutItem);
}

async function handleAppClick(event) {
  const button = event.target.closest("button");
  if (!button || !app.contains(button)) return;

  if (button.dataset.role) {
    document.querySelectorAll("[data-role]").forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    document.querySelector("#role").value = button.dataset.role;
    return;
  }

  if (button.id === "loginSubmit") {
    await handleLogin(event);
    return;
  }

  if (button.dataset.view) {
    view = button.dataset.view;
    notice = "";
    render();
    return;
  }

  if (button.id === "logout") {
    await logout();
    return;
  }

  if (button.id === "addItem") {
    modal = { type: "item", item: null };
    render();
    return;
  }

  if (button.dataset.edit) {
    modal = { type: "item", item: { ...findItem(button.dataset.edit) } };
    render();
    return;
  }

  if (button.dataset.delete) {
    await deleteItem(button.dataset.delete);
    return;
  }

  if (button.dataset.checkout) {
    modal = { type: "checkout", itemId: button.dataset.checkout };
    render();
    return;
  }

  if (button.id === "exportLogs") {
    exportLogs();
    return;
  }

  if (button.id === "resetData") {
    await resetData();
    return;
  }

  if (button.id === "addUserSubmit") {
    await saveUser(event);
    return;
  }

  if (button.dataset.deleteUser) {
    await deleteUser(button.dataset.deleteUser);
    return;
  }

  if (button.hasAttribute("data-close")) {
    modal = null;
    render();
  }
}

async function saveItem(event) {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  const existing = modal.item?.id ? findItem(modal.item.id) : null;
  const item = {
    name: data.get("name").trim(),
    sku: data.get("sku").trim(),
    category: data.get("category").trim(),
    location: data.get("location").trim(),
    unit: data.get("unit").trim(),
    quantity: clampNumber(data.get("quantity"), 0),
    reorderLevel: clampNumber(data.get("reorderLevel"), 0),
    notes: data.get("notes").trim(),
  };

  try {
    if (existing) {
      await api(`/api/inventory/${existing.id}`, {
        method: "PUT",
        body: JSON.stringify(item),
      });
    } else {
      await api("/api/inventory", {
        method: "POST",
        body: JSON.stringify(item),
      });
    }
    await loadData();
    modal = null;
    render();
  } catch (error) {
    alert(error.message);
  }
}

async function checkoutItem(event) {
  event.preventDefault();
  const data = new FormData(event.currentTarget);
  const item = findItem(modal.itemId);
  const quantity = clampNumber(data.get("quantity"), 1);

  if (!item || quantity > item.quantity) return;

  try {
    await api(`/api/inventory/${item.id}/checkout`, {
      method: "POST",
      body: JSON.stringify({
        quantity,
        usedBy: data.get("user").trim(),
        notes: data.get("notes").trim(),
      }),
    });
    await loadData();
    modal = null;
    render();
  } catch (error) {
    alert(error.message);
  }
}

async function deleteItem(itemId) {
  const item = findItem(itemId);
  if (!item) return;
  const confirmed = confirm(`Delete ${item.name}?`);
  if (!confirmed) return;

  try {
    await api(`/api/inventory/${itemId}`, { method: "DELETE" });
    await loadData();
    render();
  } catch (error) {
    alert(error.message);
  }
}

async function resetData() {
  const confirmed = confirm("Reset inventory and activity to the sample data?");
  if (!confirmed) return;

  try {
    await api("/api/reset-sample-data", { method: "POST", body: "{}" });
    await loadData();
    view = "inventory";
    render();
  } catch (error) {
    alert(error.message);
  }
}

async function saveUser(event) {
  event.preventDefault();
  const form = document.querySelector("#userForm");
  const data = new FormData(form);
  const username = data.get("userUsername").trim().toLowerCase();
  const password = data.get("userPassword").trim();
  const name = data.get("userName").trim();
  const role = data.get("userRole");

  if (!username || !password || !name) return;

  try {
    await api("/api/users", {
      method: "POST",
      body: JSON.stringify({ username, password, name, role }),
    });
    await loadData();
    form.reset();
    notice = `Login added for ${name}.`;
    render();
  } catch (error) {
    alert(error.message);
  }
}

async function deleteUser(username) {
  const account = state.users.find((user) => user.username === username);
  if (!account) return;

  const confirmed = confirm(`Remove login for ${account.name}?`);
  if (!confirmed) return;

  try {
    await api(`/api/users/${encodeURIComponent(username)}`, { method: "DELETE" });
    await loadData();
    render();
  } catch (error) {
    alert(error.message);
  }
}

async function logout() {
  await api("/api/logout", { method: "POST", body: "{}" }).catch(() => {});
  session = null;
  csrfToken = "";
  modal = null;
  loginError = "";
  notice = "";
  render();
}

function renderUserRows() {
  if (!state.users.length) {
    return `<tr><td colspan="4"><p class="empty">No users have been added yet.</p></td></tr>`;
  }

  return state.users.map(renderUserRow).join("");
}

function renderUserRow(account) {
  const removeDisabled = account.username === session.username ? "disabled" : "";
  return `
    <tr>
      <td>${escapeHtml(account.name)}</td>
      <td>${escapeHtml(account.username)}</td>
      <td><span class="badge">${capitalize(account.role)}</span></td>
      <td><button class="button-danger" data-delete-user="${escapeHtml(account.username)}" ${removeDisabled}>Remove</button></td>
    </tr>
  `;
}

function exportLogs() {
  const rows = [
    ["Date", "Material", "Action", "Quantity", "User", "Notes"],
    ...state.logs.map((log) => [
      formatDate(log.date),
      log.itemName,
      labelForType(log.type),
      log.quantity,
      log.user,
      log.notes || "",
    ]),
  ];
  const csv = rows.map((row) => row.map(csvValue).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `inventory-activity-${new Date().toISOString().slice(0, 10)}.csv`;
  link.click();
  URL.revokeObjectURL(url);
}

function filteredInventory() {
  const term = searchTerm.trim().toLowerCase();
  if (!term) return state.inventory;

  return state.inventory.filter((item) =>
    [item.name, item.sku, item.category, item.location, item.notes].some((value) =>
      String(value || "").toLowerCase().includes(term),
    ),
  );
}

function findItem(id) {
  return state.inventory.find((item) => item.id === id);
}

function stockStatus(item) {
  if (item.quantity <= 0) return { label: "Out", className: "danger" };
  if (item.quantity <= item.reorderLevel) return { label: "Low", className: "warn" };
  return { label: "In stock", className: "good" };
}

function clampNumber(value, min = 0) {
  const number = Number(value);
  if (!Number.isFinite(number)) return min;
  return Math.max(min, Math.floor(number));
}

function isThisMonth(value) {
  const date = new Date(value);
  const now = new Date();
  return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth();
}

function labelForType(type) {
  return {
    checkout: "Checkout",
    adjustment: "Adjustment",
    created: "Created",
    deleted: "Deleted",
  }[type] || type;
}

function formatDate(value) {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function csvValue(value) {
  return `"${String(value).replaceAll('"', '""')}"`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function capitalize(value) {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

init();
