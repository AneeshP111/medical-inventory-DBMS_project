// Main Application Controller
document.addEventListener('DOMContentLoaded', () => {
  // Init tab routing
  initNavigation();
  
  // Load initial dashboard statistics & charts
  loadDashboardData();
  
  // Initialize lists & dropdowns for forms
  loadMedicinesList();
  loadHistoryList();
  loadTransactionsData();
  loadSuppliersAndStaff();
  
  // Bind form submissions
  setupFormHandlers();
  
  // Bind SQL Console quick commands
  setupSqlConsole();

  // Scan expiry button
  document.getElementById('scan-expiry-btn').addEventListener('click', runExpiryScan);

  // Initialize sub-tabs in Transactions tab
  setupSubTabs();
});

// In-Memory state
let selectedMedicineId = null;
let saleCart = [];
let purchaseCart = [];
let availableMedicines = [];
let activeBatches = [];

// API Base Path helper
const apiFetch = async (url, options = {}) => {
  try {
    const response = await fetch(url, options);
    const data = await response.json();
    if (!response.ok) {
      throw new Error(data.error || 'Network error occurred');
    }
    return data;
  } catch (err) {
    showToast(err.message, 'error');
    throw err;
  }
};

// ==========================================
// TOAST NOTIFICATIONS & MODALS
// ==========================================
function showToast(message, type = 'info') {
  const toast = document.getElementById('toast');
  const msgSpan = toast.querySelector('.toast-message');
  
  // Reset classes
  toast.className = 'toast-notification show';
  if (type === 'success') toast.classList.add('success');
  if (type === 'error') toast.classList.add('error');

  msgSpan.textContent = message;

  setTimeout(() => {
    toast.classList.remove('show');
  }, 4000);
}

function openModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) {
    modal.classList.add('open');
    // For specific modals, fetch supporting data
    if (modalId === 'modal-add-batch') {
      populateMedicinesDropdown('add-batch-med');
    } else if (modalId === 'modal-add-medicine') {
      populateSuppliersDropdown('add-med-sup');
    } else if (modalId === 'modal-manual-archive') {
      populateBatchesDropdownForArchive();
    }
  }
}

function closeModal(modalId) {
  const modal = document.getElementById(modalId);
  if (modal) {
    modal.classList.remove('open');
  }
}

// ==========================================
// TABS NAVIGATION SYSTEM
// ==========================================
function initNavigation() {
  const navItems = document.querySelectorAll('.nav-item');
  const tabPanes = document.querySelectorAll('.tab-pane');
  const title = document.getElementById('tab-title');
  const subtitle = document.getElementById('tab-subtitle');

  const subtitles = {
    dashboard: 'Welcome back, Dr. Aneesh. Here is your pharmacy status.',
    medicines: 'Manage pharmacy stocks, active batches, and catalog items.',
    history: 'Historical records of expired, sold-out, and damaged batches.',
    transactions: 'Record customer purchases (Sales) and supply stock intake (Purchases).',
    suppliers: 'Registry of manufacturers, medical suppliers, and staff profiles.',
    'sql-console': 'Direct database console to run raw SQLite queries and query details.'
  };

  navItems.forEach(item => {
    item.addEventListener('click', (e) => {
      e.preventDefault();
      
      // Remove active states
      navItems.forEach(i => i.classList.remove('active'));
      tabPanes.forEach(pane => pane.classList.remove('active'));

      // Set active
      item.classList.add('active');
      const targetTab = item.getAttribute('data-tab');
      document.getElementById(`tab-content-${targetTab}`).classList.add('active');

      // Update text
      title.textContent = item.textContent.trim();
      subtitle.textContent = subtitles[targetTab] || '';

      // Reload tab-specific data when clicked
      if (targetTab === 'dashboard') loadDashboardData();
      else if (targetTab === 'medicines') loadMedicinesList();
      else if (targetTab === 'history') loadHistoryList();
      else if (targetTab === 'transactions') loadTransactionsData();
      else if (targetTab === 'suppliers') loadSuppliersAndStaff();
    });
  });
}

// ==========================================
// DASHBOARD: STATS, ALERTS & CHARTS
// ==========================================
let financialChartInstance = null;
let expiryChartInstance = null;
let categoryChartInstance = null;

async function loadDashboardData() {
  try {
    // 1. Stats Numbers
    const stats = await apiFetch('/api/dashboard/stats');
    document.getElementById('stat-stock-value').textContent = `₹${stats.stockValue}`;
    document.getElementById('stat-expired-count').textContent = stats.expiredCount;
    document.getElementById('stat-low-stock').textContent = stats.lowStockCount;
    document.getElementById('stat-medicines').textContent = stats.medicines;

    // 2. Active Alerts List
    const alerts = await apiFetch('/api/alerts');
    const alertsListContainer = document.getElementById('dashboard-alerts-list');
    alertsListContainer.innerHTML = '';

    const pendingAlerts = alerts.filter(a => a.Status === 'Pending');
    document.getElementById('alert-count').textContent = pendingAlerts.length;

    if (pendingAlerts.length === 0) {
      alertsListContainer.innerHTML = `
        <div class="empty-placeholder">
          <i class="fa-solid fa-circle-check" style="color: var(--accent-emerald)"></i>
          <p>All stock is healthy. No active alerts.</p>
        </div>
      `;
    } else {
      pendingAlerts.forEach(a => {
        const isCritical = a.Alert_Message.includes('Critical') || a.Alert_Message.includes('expired');
        const alertClass = isCritical ? 'critical' : 'warning';
        const dateStr = new Date(a.Alert_Date).toLocaleDateString();

        const item = document.createElement('div');
        item.className = `alert-item ${alertClass}`;
        item.innerHTML = `
          <div class="alert-title-row">
            <span>${isCritical ? 'CRITICAL EXPIRY' : 'LOW STOCK'}</span>
            <span class="alert-date">${dateStr}</span>
          </div>
          <p class="alert-msg">${a.Alert_Message}</p>
          <div class="alert-footer-row">
            <span class="alert-date">Batch Qty: ${a.Current_Quantity !== null ? a.Current_Quantity : 'N/A'}</span>
            <button class="alert-resolve-btn" onclick="resolveAlert(${a.Alert_ID})">
              <i class="fa-solid fa-check"></i> Mark Resolved
            </button>
          </div>
        `;
        alertsListContainer.appendChild(item);
      });
    }

    // 3. Render Expiry Distribution Chart (Doughnut)
    const expiryData = await apiFetch('/api/dashboard/expiry-chart');
    renderExpiryChart(expiryData);

    // 4. Render Category Distribution (Doughnut/Pie)
    const categoryData = await apiFetch('/api/dashboard/category-chart');
    renderCategoryChart(categoryData);

    // 5. Render Financial Trends (Line)
    const financials = await apiFetch('/api/dashboard/financials-chart');
    renderFinancialsChart(financials);

  } catch (err) {
    console.error('Error rendering dashboard:', err);
  }
}

async function resolveAlert(alertId) {
  try {
    await apiFetch(`/api/alerts/resolve/${alertId}`, { method: 'POST' });
    showToast('Alert marked as resolved', 'success');
    loadDashboardData();
  } catch (err) {
    console.error(err);
  }
}

async function runExpiryScan() {
  try {
    const res = await apiFetch('/api/alerts/check');
    showToast(res.message, 'success');
    loadDashboardData();
  } catch (err) {
    console.error(err);
  }
}

// Chart Renderings
function renderExpiryChart(data) {
  const ctx = document.getElementById('expiryChart').getContext('2d');
  
  if (expiryChartInstance) {
    expiryChartInstance.destroy();
  }

  const values = data.map(d => d.value);
  const labels = data.map(d => d.name);

  // If no active batches/values
  if (values.reduce((a, b) => a + b, 0) === 0) {
    ctx.clearRect(0, 0, 200, 200);
    return;
  }

  expiryChartInstance = new Chart(ctx, {
    type: 'doughnut',
    data: {
      labels: labels,
      datasets: [{
        data: values,
        backgroundColor: ['#f43f5e', '#f59e0b', '#6366f1', '#10b981'],
        borderWidth: 1,
        borderColor: 'rgba(255,255,255,0.05)'
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false }
      },
      cutout: '70%'
    }
  });
}

function renderCategoryChart(data) {
  const ctx = document.getElementById('categoryChart').getContext('2d');
  if (categoryChartInstance) {
    categoryChartInstance.destroy();
  }

  const labels = data.map(d => d.category);
  const qty = data.map(d => d.quantity);

  categoryChartInstance = new Chart(ctx, {
    type: 'pie',
    data: {
      labels: labels,
      datasets: [{
        data: qty,
        backgroundColor: ['#0d9488', '#6366f1', '#ec4899', '#f59e0b', '#10b981', '#3b82f6', '#8b5cf6'],
        borderWidth: 1,
        borderColor: 'rgba(255,255,255,0.05)'
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false }
      }
    }
  });
}

function renderFinancialsChart(data) {
  const ctx = document.getElementById('financialChart').getContext('2d');
  if (financialChartInstance) {
    financialChartInstance.destroy();
  }

  // Combine dates to make a cohesive timeline
  const allDates = Array.from(new Set([
    ...data.sales.map(s => s.date),
    ...data.purchases.map(p => p.date)
  ])).sort();

  const salesPoints = allDates.map(date => {
    const sale = data.sales.find(s => s.date === date);
    return sale ? sale.amount : 0;
  });

  const purchasePoints = allDates.map(date => {
    const pur = data.purchases.find(p => p.date === date);
    return pur ? pur.amount : 0;
  });

  financialChartInstance = new Chart(ctx, {
    type: 'line',
    data: {
      labels: allDates.map(d => new Date(d).toLocaleDateString(undefined, {month: 'short', day: 'numeric'})),
      datasets: [
        {
          label: 'Sales Revenue (₹)',
          data: salesPoints,
          borderColor: '#0d9488',
          backgroundColor: 'rgba(13, 148, 136, 0.1)',
          fill: true,
          tension: 0.3,
          borderWidth: 2
        },
        {
          label: 'Stock Intake Cost (₹)',
          data: purchasePoints,
          borderColor: '#6366f1',
          backgroundColor: 'rgba(99, 102, 241, 0.1)',
          fill: true,
          tension: 0.3,
          borderWidth: 2
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        x: { grid: { color: 'rgba(255,255,255,0.04)' }, ticks: { color: '#9ca3af' } },
        y: { grid: { color: 'rgba(255,255,255,0.04)' }, ticks: { color: '#9ca3af' } }
      },
      plugins: {
        legend: { labels: { color: '#f3f4f6' } }
      }
    }
  });
}

// ==========================================
// MEDICINES & STOCK MANAGEMENT
// ==========================================
async function loadMedicinesList() {
  try {
    const list = await apiFetch('/api/medicines');
    availableMedicines = list;
    const tbody = document.querySelector('#meds-table tbody');
    tbody.innerHTML = '';

    list.forEach(m => {
      const stock = m.Total_Stock !== null ? m.Total_Stock : 0;
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${m.Medicine_ID}</td>
        <td><strong>${m.Medicine_Name}</strong></td>
        <td><span class="badge badge-accent">${m.Category}</span></td>
        <td>₹${m.Price.toFixed(2)}</td>
        <td>${m.Supplier_Name || '<span class="text-muted">None</span>'}</td>
        <td>${stock} units</td>
        <td>
          <button class="btn btn-secondary btn-sm" onclick="showBatches(${m.Medicine_ID}, '${escapeHtml(m.Medicine_Name)}')">
            <i class="fa-solid fa-boxes-stacked"></i> View Batches
          </button>
        </td>
      `;
      tbody.appendChild(tr);
    });

    // Wire search filtering
    document.getElementById('med-search').oninput = function() {
      const q = this.value.toLowerCase();
      const rows = tbody.querySelectorAll('tr');
      rows.forEach(row => {
        const text = row.textContent.toLowerCase();
        row.style.display = text.includes(q) ? '' : 'none';
      });
    };

  } catch (err) {
    console.error(err);
  }
}

// View batches for selected medicine
async function showBatches(medicineId, medName) {
  try {
    selectedMedicineId = medicineId;
    const allBatches = await apiFetch('/api/batches');
    const filtered = allBatches.filter(b => b.Medicine_ID === medicineId);
    
    document.getElementById('selected-med-name').textContent = medName;
    document.getElementById('batches-detail-section').style.display = 'block';

    const tbody = document.querySelector('#batches-table tbody');
    tbody.innerHTML = '';

    if (filtered.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="8" class="text-center text-muted">No stock batches found for this medicine. Add a batch to insert inventory.</td>
        </tr>
      `;
      return;
    }

    filtered.forEach(b => {
      let statusClass = 'badge-success';
      if (b.Stock_Status === 'Low Stock') statusClass = 'badge-warning';
      if (b.Stock_Status === 'Out of Stock') statusClass = 'badge-danger';
      if (b.Stock_Status === 'Expired') statusClass = 'badge-danger';

      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>#${b.Batch_ID}</td>
        <td><strong>${b.Batch_Number}</strong></td>
        <td>${b.Manufacturing_Date || 'N/A'}</td>
        <td>${b.Expiry_Date}</td>
        <td>${b.Quantity} units</td>
        <td><span class="badge ${statusClass}">${b.Stock_Status}</span></td>
        <td>${b.Purchase_ID ? '#' + b.Purchase_ID : '<span class="text-muted">Direct</span>'}</td>
        <td>
          <button class="btn btn-secondary btn-sm" onclick="openArchiveModalDirect(${b.Batch_ID}, ${b.Quantity})">
            <i class="fa-solid fa-box-archive"></i> Archive
          </button>
        </td>
      `;
      tbody.appendChild(tr);
    });

    // Scroll details into view
    document.getElementById('batches-detail-section').scrollIntoView({ behavior: 'smooth' });

  } catch (err) {
    console.error(err);
  }
}

function closeBatchesDetail() {
  document.getElementById('batches-detail-section').style.display = 'none';
  selectedMedicineId = null;
}

// Helpers to fill dropdown fields in modals
async function populateMedicinesDropdown(selectId) {
  try {
    const list = await apiFetch('/api/medicines');
    const select = document.getElementById(selectId);
    select.innerHTML = '<option value="">-- Choose Medicine --</option>';
    list.forEach(m => {
      select.innerHTML += `<option value="${m.Medicine_ID}">${m.Medicine_Name} (${m.Category})</option>`;
    });
  } catch (err) {
    console.error(err);
  }
}

async function populateSuppliersDropdown(selectId) {
  try {
    const list = await apiFetch('/api/suppliers');
    const select = document.getElementById(selectId);
    select.innerHTML = '<option value="">-- Choose Supplier --</option>';
    list.forEach(s => {
      select.innerHTML += `<option value="${s.Supplier_ID}">${s.Supplier_Name}</option>`;
    });
  } catch (err) {
    console.error(err);
  }
}

// ==========================================
// BATCH HISTORY LOGS
// ==========================================
async function loadHistoryList() {
  try {
    const history = await apiFetch('/api/batches/history');
    const tbody = document.querySelector('#history-table tbody');
    tbody.innerHTML = '';

    if (history.length === 0) {
      tbody.innerHTML = '<tr><td colspan="8" class="text-center text-muted">No historical transactions logged yet.</td></tr>';
      return;
    }

    history.forEach(h => {
      let badgeClass = 'badge-success'; // sold out
      if (h.Reason === 'Expired') badgeClass = 'badge-danger';
      if (h.Reason === 'Damaged') badgeClass = 'badge-warning';
      if (h.Reason === 'Returned') badgeClass = 'badge-accent';

      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>#${h.History_ID}</td>
        <td>Batch #${h.Batch_ID}</td>
        <td><strong>${h.Medicine_Name || 'N/A'}</strong></td>
        <td><code>${h.Batch_Number}</code></td>
        <td>${h.Expiry_Date}</td>
        <td>${h.Quantity} units</td>
        <td>${new Date(h.Removed_Date).toLocaleDateString()}</td>
        <td><span class="badge ${badgeClass}">${h.Reason}</span></td>
      `;
      tbody.appendChild(tr);
    });

    document.getElementById('history-search').oninput = function() {
      const q = this.value.toLowerCase();
      const rows = tbody.querySelectorAll('tr');
      rows.forEach(row => {
        row.style.display = row.textContent.toLowerCase().includes(q) ? '' : 'none';
      });
    };

  } catch (err) {
    console.error(err);
  }
}

async function populateBatchesDropdownForArchive() {
  try {
    const list = await apiFetch('/api/batches');
    // Only archive active batches with quantity > 0
    const active = list.filter(b => b.Quantity > 0);
    const select = document.getElementById('archive-batch-select');
    select.innerHTML = '<option value="">-- Choose Active Batch --</option>';
    
    activeBatches = active; // store in memory

    active.forEach(b => {
      select.innerHTML += `<option value="${b.Batch_ID}">${b.Medicine_Name} - Batch ${b.Batch_Number} (${b.Quantity} remaining)</option>`;
    });

    select.onchange = function() {
      const bid = parseInt(this.value);
      const chosen = activeBatches.find(x => x.Batch_ID === bid);
      const note = document.getElementById('archive-available-note');
      const input = document.getElementById('archive-qty');
      
      if (chosen) {
        note.textContent = `Available stock to archive: ${chosen.Quantity} units.`;
        input.max = chosen.Quantity;
        input.value = chosen.Quantity;
      } else {
        note.textContent = 'Select a batch to see available stock.';
        input.removeAttribute('max');
        input.value = '';
      }
    };
  } catch (err) {
    console.error(err);
  }
}

function openArchiveModalDirect(batchId, quantity) {
  openModal('modal-manual-archive');
  setTimeout(() => {
    const select = document.getElementById('archive-batch-select');
    select.value = batchId;
    // Dispatch change event to trigger input calculations
    select.dispatchEvent(new Event('change'));
  }, 150);
}

// ==========================================
// TRANSACTIONS: SALES & PURCHASES
// ==========================================
async function loadTransactionsData() {
  try {
    // Populate dropdowns for Purchase Processing
    populateSuppliersDropdown('purchase-sup-select');
    populateMedicinesDropdown('purchase-med-select');

    // 1. Fill dropdown for Sale Processing
    const list = await apiFetch('/api/medicines');
    const select = document.getElementById('sale-med-select');
    select.innerHTML = '<option value="">-- Choose Medicine --</option>';
    list.forEach(m => {
      // Only show medicines that have some stock
      if (m.Total_Stock > 0) {
        select.innerHTML += `<option value="${m.Medicine_ID}" data-price="${m.Price}">${m.Medicine_Name} (₹${m.Price.toFixed(2)})</option>`;
      }
    });

    // Handle select cascades
    const batchSelect = document.getElementById('sale-batch-select');
    select.onchange = async function() {
      const medId = this.value;
      if (!medId) {
        batchSelect.innerHTML = '<option value="">-- Choose Batch --</option>';
        batchSelect.disabled = true;
        document.getElementById('sale-price').value = '';
        return;
      }
      
      // Load price
      const selectedOption = this.options[this.selectedIndex];
      document.getElementById('sale-price').value = selectedOption.getAttribute('data-price');

      // Load batches for medicine
      const batches = await apiFetch('/api/batches');
      const filtered = batches.filter(b => b.Medicine_ID === parseInt(medId) && b.Quantity > 0);
      
      batchSelect.innerHTML = '<option value="">-- Choose Batch --</option>';
      filtered.forEach(b => {
        batchSelect.innerHTML += `<option value="${b.Batch_ID}" data-qty="${b.Quantity}">${b.Batch_Number} (${b.Quantity} units left, Exp: ${b.Expiry_Date})</option>`;
      });
      batchSelect.disabled = false;
    };

    // Initialize list grids
    const sales = await apiFetch('/api/transactions/sales-list');
    const salesBody = document.querySelector('#sales-list-table tbody');
    salesBody.innerHTML = '';
    sales.forEach(s => {
      salesBody.innerHTML += `
        <tr>
          <td>#${s.Sale_ID}</td>
          <td>${new Date(s.Sale_Date).toLocaleDateString()}</td>
          <td><span class="highlight-text">${escapeHtml(s.items_summary)}</span></td>
          <td><strong>₹${s.Total_Amount.toFixed(2)}</strong></td>
        </tr>
      `;
    });

    const purchases = await apiFetch('/api/transactions/purchases-list');
    const purchaseBody = document.querySelector('#purchases-list-table tbody');
    purchaseBody.innerHTML = '';
    purchases.forEach(p => {
      purchaseBody.innerHTML += `
        <tr>
          <td>#${p.Purchase_ID}</td>
          <td>${new Date(p.Purchase_Date).toLocaleDateString()}</td>
          <td>${escapeHtml(p.Supplier_Name)}</td>
          <td><span class="highlight-text">${escapeHtml(p.items_summary)}</span></td>
          <td><strong>₹${p.Total_Amount.toFixed(2)}</strong></td>
        </tr>
      `;
    });

  } catch (err) {
    console.error(err);
  }
}

// Sale Cart Logic
document.getElementById('add-to-cart-btn').addEventListener('click', () => {
  const medSelect = document.getElementById('sale-med-select');
  const batchSelect = document.getElementById('sale-batch-select');
  const priceInput = document.getElementById('sale-price');
  const qtyInput = document.getElementById('sale-qty');

  const medId = medSelect.value;
  const batchId = batchSelect.value;
  const price = parseFloat(priceInput.value);
  const qty = parseInt(qtyInput.value);

  if (!medId || !batchId || isNaN(price) || isNaN(qty) || qty <= 0) {
    showToast('Please select medicine, batch, and input a valid quantity.', 'error');
    return;
  }

  // Validate qty against batch limits
  const selectedBatchOpt = batchSelect.options[batchSelect.selectedIndex];
  const maxQty = parseInt(selectedBatchOpt.getAttribute('data-qty'));
  
  // Calculate existing cart quantity for this batch
  const existingCartItem = saleCart.find(x => x.batchId === batchId);
  const cartQty = existingCartItem ? existingCartItem.quantity : 0;

  if (qty + cartQty > maxQty) {
    showToast(`Cannot add. Total requested: ${qty + cartQty}. Available in batch: ${maxQty}`, 'error');
    return;
  }

  const medName = medSelect.options[medSelect.selectedIndex].text.split(' (₹')[0];
  const batchNum = selectedBatchOpt.text.split(' (')[0];

  if (existingCartItem) {
    existingCartItem.quantity += qty;
  } else {
    saleCart.push({
      batchId,
      medicineName: medName,
      batchNumber: batchNum,
      quantity: qty,
      price: price
    });
  }

  // Reset fields
  qtyInput.value = '';
  updateCartUI();
});

function updateCartUI() {
  const tbody = document.querySelector('#cart-table tbody');
  tbody.innerHTML = '';
  let grandTotal = 0;

  saleCart.forEach((item, index) => {
    const subtotal = item.quantity * item.price;
    grandTotal += subtotal;
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${escapeHtml(item.medicineName)} (${escapeHtml(item.batchNumber)})</td>
      <td>${item.quantity}</td>
      <td>₹${item.price.toFixed(2)}</td>
      <td>₹${subtotal.toFixed(2)}</td>
      <td><button class="btn-remove-cart" onclick="removeFromCart(${index})"><i class="fa-solid fa-trash"></i></button></td>
    `;
    tbody.appendChild(tr);
  });

  document.getElementById('cart-total-val').textContent = `₹${grandTotal.toFixed(2)}`;
  document.getElementById('complete-sale-btn').disabled = (saleCart.length === 0);
}

function removeFromCart(index) {
  saleCart.splice(index, 1);
  updateCartUI();
}

document.getElementById('complete-sale-btn').addEventListener('click', async () => {
  if (saleCart.length === 0) return;
  try {
    const payload = {
      items: saleCart.map(c => ({
        batchId: parseInt(c.batchId),
        quantity: c.quantity,
        price: c.price
      }))
    };

    const res = await apiFetch('/api/transactions/sale', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    showToast(`Sale #${res.saleId} completed successfully! Total: ₹${res.totalAmount.toFixed(2)}`, 'success');
    saleCart = [];
    updateCartUI();
    
    // Refresh forms and histories
    loadTransactionsData();
    loadMedicinesList();

  } catch (err) {
    console.error(err);
  }
});

// ==========================================
// TRANSACTIONS: PROCESS PURCHASE LOGIC
// ==========================================

// --- Sub Tab Switcher ---
function setupSubTabs() {
  const subTabBtns = document.querySelectorAll('.sub-tab-btn');
  subTabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      subTabBtns.forEach(b => b.classList.remove('active'));
      document.querySelectorAll('.sub-tab-pane').forEach(p => {
        p.classList.remove('active');
        p.style.display = 'none';
      });

      btn.classList.add('active');
      const target = btn.getAttribute('data-subtab');
      const targetPane = document.getElementById(`subtab-pane-${target}`);
      if (targetPane) {
        targetPane.classList.add('active');
        targetPane.style.display = 'block';
      }
    });
  });
}

// --- Purchase Cart Management ---
document.getElementById('add-to-purchase-cart-btn').addEventListener('click', () => {
  const medSelect = document.getElementById('purchase-med-select');
  const batchNumInput = document.getElementById('purchase-batch-num');
  const mfgDateInput = document.getElementById('purchase-mfg-date');
  const expDateInput = document.getElementById('purchase-exp-date');
  const priceInput = document.getElementById('purchase-price');
  const qtyInput = document.getElementById('purchase-qty');

  const medicineId = medSelect.value;
  const batchNumber = batchNumInput.value.trim();
  const manufacturingDate = mfgDateInput.value;
  const expiryDate = expDateInput.value;
  const price = parseFloat(priceInput.value);
  const quantity = parseInt(qtyInput.value);

  if (!medicineId || !batchNumber || !expiryDate || isNaN(price) || isNaN(quantity) || quantity <= 0 || price <= 0) {
    showToast('Please fill all required item details with valid values.', 'error');
    return;
  }

  const medicineName = medSelect.options[medSelect.selectedIndex].text.split(' (')[0];

  const existingItem = purchaseCart.find(x => x.medicineId === medicineId && x.batchNumber === batchNumber);
  if (existingItem) {
    existingItem.quantity += quantity;
  } else {
    purchaseCart.push({
      medicineId,
      medicineName,
      batchNumber,
      manufacturingDate,
      expiryDate,
      quantity,
      price
    });
  }

  // Reset item inputs, keep supplier selected
  batchNumInput.value = '';
  mfgDateInput.value = '';
  expDateInput.value = '';
  priceInput.value = '';
  qtyInput.value = '';

  updatePurchaseCartUI();
});

function updatePurchaseCartUI() {
  const tbody = document.querySelector('#purchase-cart-table tbody');
  tbody.innerHTML = '';
  let grandTotal = 0;

  purchaseCart.forEach((item, index) => {
    const subtotal = item.quantity * item.price;
    grandTotal += subtotal;
    const tr = document.createElement('tr');
    tr.innerHTML = `
      <td>${escapeHtml(item.medicineName)} (${escapeHtml(item.batchNumber)})</td>
      <td>${item.quantity}</td>
      <td>₹${item.price.toFixed(2)}</td>
      <td>₹${subtotal.toFixed(2)}</td>
      <td><button type="button" class="btn-remove-cart" onclick="removeFromPurchaseCart(${index})"><i class="fa-solid fa-trash"></i></button></td>
    `;
    tbody.appendChild(tr);
  });

  document.getElementById('purchase-cart-total-val').textContent = `₹${grandTotal.toFixed(2)}`;
  document.getElementById('complete-purchase-btn').disabled = (purchaseCart.length === 0);
}

function removeFromPurchaseCart(index) {
  purchaseCart.splice(index, 1);
  updatePurchaseCartUI();
}

document.getElementById('complete-purchase-btn').addEventListener('click', async () => {
  if (purchaseCart.length === 0) return;
  const supplierSelect = document.getElementById('purchase-sup-select');
  const supplierId = supplierSelect.value;

  if (!supplierId) {
    showToast('Please select a supplier.', 'error');
    return;
  }

  try {
    const payload = {
      supplierId: parseInt(supplierId),
      items: purchaseCart.map(c => ({
        medicineId: parseInt(c.medicineId),
        batchNumber: c.batchNumber,
        manufacturingDate: c.manufacturingDate || null,
        expiryDate: c.expiryDate,
        quantity: c.quantity,
        price: c.price
      }))
    };

    const res = await apiFetch('/api/transactions/purchase', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });

    showToast(`Purchase #${res.purchaseId} completed successfully! Total: ₹${res.totalAmount.toFixed(2)}`, 'success');
    purchaseCart = [];
    updatePurchaseCartUI();
    supplierSelect.value = '';

    // Refresh views & histories
    loadTransactionsData();
    loadMedicinesList();
    loadDashboardData();

  } catch (err) {
    console.error(err);
  }
});

// ==========================================
// SUPPLIERS & STAFF REGISTRIES
// ==========================================
async function loadSuppliersAndStaff() {
  try {
    const sups = await apiFetch('/api/suppliers');
    const supBody = document.querySelector('#suppliers-table tbody');
    supBody.innerHTML = '';
    sups.forEach(s => {
      supBody.innerHTML += `
        <tr>
          <td>${s.Supplier_ID}</td>
          <td><strong>${escapeHtml(s.Supplier_Name)}</strong></td>
          <td>${escapeHtml(s.Contact_Number || 'N/A')}</td>
          <td>${escapeHtml(s.Email || 'N/A')}</td>
          <td>${escapeHtml(s.Address || 'N/A')}</td>
        </tr>
      `;
    });

    const staff = await apiFetch('/api/staff');
    const staffBody = document.querySelector('#staff-table tbody');
    staffBody.innerHTML = '';
    staff.forEach(st => {
      staffBody.innerHTML += `
        <tr>
          <td>${st.Staff_ID}</td>
          <td><strong>${escapeHtml(st.Staff_Name)}</strong></td>
          <td><span class="badge badge-accent">${escapeHtml(st.Role)}</span></td>
          <td>${escapeHtml(st.Phone_Number || 'N/A')}</td>
        </tr>
      `;
    });

  } catch (err) {
    console.error(err);
  }
}

// ==========================================
// SUBMIT FORM HANDLERS
// ==========================================
function setupFormHandlers() {
  // Add Medicine Form
  document.getElementById('add-medicine-form').onsubmit = async function(e) {
    e.preventDefault();
    const payload = {
      name: document.getElementById('add-med-name').value,
      category: document.getElementById('add-med-cat').value,
      price: document.getElementById('add-med-price').value,
      supplierId: document.getElementById('add-med-sup').value
    };
    try {
      await apiFetch('/api/medicines', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      showToast('Medicine registered successfully!', 'success');
      closeModal('modal-add-medicine');
      this.reset();
      loadMedicinesList();
    } catch (err) { console.error(err); }
  };

  // Add Stock Batch Form
  document.getElementById('add-batch-form').onsubmit = async function(e) {
    e.preventDefault();
    const payload = {
      medicineId: parseInt(document.getElementById('add-batch-med').value),
      batchNumber: document.getElementById('add-batch-num').value,
      manufacturingDate: document.getElementById('add-batch-mfg').value,
      expiryDate: document.getElementById('add-batch-exp').value,
      quantity: parseInt(document.getElementById('add-batch-qty').value),
      purchaseId: document.getElementById('add-batch-purchase').value
    };
    try {
      await apiFetch('/api/batches', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      showToast('Batch stock added successfully!', 'success');
      closeModal('modal-add-batch');
      this.reset();
      loadMedicinesList();
      if (selectedMedicineId === payload.medicineId) {
        // Refresh detail list if open
        showBatches(payload.medicineId, document.getElementById('selected-med-name').textContent);
      }
    } catch (err) { console.error(err); }
  };

  // Manual Archival Form
  document.getElementById('manual-archive-form').onsubmit = async function(e) {
    e.preventDefault();
    const payload = {
      batchId: parseInt(document.getElementById('archive-batch-select').value),
      quantity: parseInt(document.getElementById('archive-qty').value),
      reason: document.getElementById('archive-reason').value
    };
    try {
      await apiFetch('/api/batches/archive', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      showToast('Stock archived successfully to History!', 'success');
      closeModal('modal-manual-archive');
      this.reset();
      
      // Refresh views
      loadMedicinesList();
      loadHistoryList();
      if (selectedMedicineId) {
        closeBatchesDetail();
      }
    } catch (err) { console.error(err); }
  };

  // Add Supplier Form
  document.getElementById('add-supplier-form').onsubmit = async function(e) {
    e.preventDefault();
    const payload = {
      name: document.getElementById('add-sup-name').value,
      phone: document.getElementById('add-sup-phone').value,
      email: document.getElementById('add-sup-email').value,
      address: document.getElementById('add-sup-address').value
    };
    try {
      await apiFetch('/api/suppliers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      showToast('Supplier registry saved!', 'success');
      closeModal('modal-add-supplier');
      this.reset();
      loadSuppliersAndStaff();
    } catch (err) { console.error(err); }
  };

  // Add Staff Form
  document.getElementById('add-staff-form').onsubmit = async function(e) {
    e.preventDefault();
    const payload = {
      name: document.getElementById('add-staff-name').value,
      role: document.getElementById('add-staff-role').value,
      phone: document.getElementById('add-staff-phone').value
    };
    try {
      await apiFetch('/api/staff', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      showToast('Employee profile added!', 'success');
      closeModal('modal-add-staff');
      this.reset();
      loadSuppliersAndStaff();
    } catch (err) { console.error(err); }
  };
}

// ==========================================
// SQL CONSOLE SANDBOX INTEGRATION
// ==========================================
function setupSqlConsole() {
  const pills = document.querySelectorAll('.sql-pill');
  const input = document.getElementById('sql-query-input');

  pills.forEach(pill => {
    pill.onclick = function() {
      input.value = this.getAttribute('data-query');
      runConsoleQuery();
    };
  });
}

function clearConsole() {
  document.getElementById('sql-query-input').value = '';
  document.getElementById('console-results').innerHTML = `
    <div class="empty-placeholder">
      <i class="fa-solid fa-code"></i>
      <p>Execute an SQL query to see results in this panel.</p>
    </div>
  `;
}

async function runConsoleQuery() {
  const query = document.getElementById('sql-query-input').value.trim();
  const resultsDiv = document.getElementById('console-results');
  
  if (!query) {
    showToast('Please type a query first.', 'error');
    return;
  }

  resultsDiv.innerHTML = '<div class="empty-placeholder"><i class="fa-solid fa-circle-notch fa-spin"></i><p>Executing SQL statement...</p></div>';

  try {
    const res = await apiFetch('/api/console/query', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query })
    });

    if (res.type === 'select') {
      // Build visual table from headers & rows
      let tableHtml = '<table class="sql-grid"><thead><tr>';
      res.headers.forEach(h => {
        tableHtml += `<th>${escapeHtml(h)}</th>`;
      });
      tableHtml += '</tr></thead><tbody>';

      res.rows.forEach(row => {
        tableHtml += 'tr';
        tableHtml += '<tr>';
        res.headers.forEach(h => {
          const val = row[h] !== null ? row[h] : '<span class="text-muted">null</span>';
          tableHtml += `<td>${val}</td>`;
        });
        tableHtml += '</tr>';
      });
      tableHtml += '</tbody></table>';

      resultsDiv.innerHTML = tableHtml;
    } else {
      // Modification query
      resultsDiv.innerHTML = `
        <div class="sql-msg-success">
          <i class="fa-solid fa-circle-check"></i>
          <span>${res.message}</span>
          <br>
          <small>Changes: ${res.affectedRows} row(s) affected. Last Insert ID: ${res.lastID || 'N/A'}</small>
        </div>
      `;
    }

  } catch (err) {
    resultsDiv.innerHTML = `
      <div class="sql-msg-error">
        <i class="fa-solid fa-triangle-exclamation"></i>
        <span>SQLite Error: ${escapeHtml(err.message)}</span>
      </div>
    `;
  }
}

// Utility: HTML Escaping
function escapeHtml(text) {
  if (text === null || text === undefined) return '';
  return text.toString()
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
