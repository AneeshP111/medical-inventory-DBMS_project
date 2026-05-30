const express = require('express');
const cors = require('cors');
const path = require('path');
const { db, dbReady } = require('./database');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

// Serve static frontend files
app.use(express.static(path.join(__dirname, 'public')));

// Helper: Run SQL query returning Promise
const queryAll = (sql, params = []) => {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows);
    });
  });
};

const queryGet = (sql, params = []) => {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
};

const queryRun = (sql, params = []) => {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve(this);
    });
  });
};

// ==========================================
// STARTUP FUNCTION: Scan & Generate Alerts
// ==========================================
async function scanForExpiryAlerts() {
  console.log('Running startup database scan for expiring medicines...');
  try {
    const today = new Date().toISOString().split('T')[0];
    // Find batches that are expired or expiring in <= 30 days and don't have pending alerts
    const checkQuery = `
      SELECT b.Batch_ID, b.Batch_Number, b.Expiry_Date, m.Medicine_Name, b.Quantity
      FROM BATCH b
      JOIN MEDICINE m ON b.Medicine_ID = m.Medicine_ID
      WHERE b.Quantity > 0 AND b.Stock_Status != 'Expired'
    `;
    const activeBatches = await queryAll(checkQuery);

    for (const batch of activeBatches) {
      const expiry = new Date(batch.Expiry_Date);
      const now = new Date();
      const diffTime = expiry - now;
      const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

      if (diffDays <= 0) {
        // Expired! Update stock status and insert alert if not exists
        await queryRun(
          "UPDATE BATCH SET Stock_Status = 'Expired' WHERE Batch_ID = ?",
          [batch.Batch_ID]
        );
        const alertMsg = `Critical Alert: Batch ${batch.Batch_Number} of ${batch.Medicine_Name} has expired (Date: ${batch.Expiry_Date}).`;
        // Check if alert already exists
        const alertExists = await queryGet(
          "SELECT * FROM ALERT WHERE Batch_ID = ? AND Alert_Message LIKE 'Critical Alert%'",
          [batch.Batch_ID]
        );
        if (!alertExists) {
          await queryRun(
            "INSERT INTO ALERT (Batch_ID, Alert_Date, Alert_Message, Status) VALUES (?, ?, ?, 'Pending')",
            [batch.Batch_ID, today, alertMsg]
          );
          console.log(`Alert created: ${alertMsg}`);
        }
      } else if (diffDays <= 30) {
        // Expiring soon! Insert alert if not exists
        const alertMsg = `Near Expiry Warning: Batch ${batch.Batch_Number} of ${batch.Medicine_Name} is expiring in ${diffDays} days (Date: ${batch.Expiry_Date}).`;
        const alertExists = await queryGet(
          "SELECT * FROM ALERT WHERE Batch_ID = ? AND Alert_Message LIKE 'Near Expiry%'",
          [batch.Batch_ID]
        );
        if (!alertExists) {
          await queryRun(
            "INSERT INTO ALERT (Batch_ID, Alert_Date, Alert_Message, Status) VALUES (?, ?, ?, 'Pending')",
            [batch.Batch_ID, today, alertMsg]
          );
          console.log(`Alert created: ${alertMsg}`);
        }
      }
    }
    console.log('Database expiry scan completed.');
  } catch (error) {
    console.error('Error scanning for alerts:', error.message);
  }
}

// ==========================================
// REST API ENDPOINTS
// ==========================================

// --- Dashboard Statistics ---
app.get('/api/dashboard/stats', async (req, res) => {
  try {
    const medCount = await queryGet('SELECT COUNT(*) AS count FROM MEDICINE');
    const supCount = await queryGet('SELECT COUNT(*) AS count FROM SUPPLIER');
    const staffCount = await queryGet('SELECT COUNT(*) AS count FROM PHARMACY_STAFF');
    const stockVal = await queryGet(`
      SELECT SUM(b.Quantity * m.Price) AS val 
      FROM BATCH b 
      JOIN MEDICINE m ON b.Medicine_ID = m.Medicine_ID
    `);
    
    // Alerts counts
    const lowStockAlerts = await queryGet(`
      SELECT COUNT(*) AS count FROM ALERT 
      WHERE Status = 'Pending' AND Alert_Message LIKE 'Low Stock%'
    `);
    const expiredAlerts = await queryGet(`
      SELECT COUNT(*) AS count FROM ALERT 
      WHERE Status = 'Pending' AND (Alert_Message LIKE 'Critical Alert%' OR Alert_Message LIKE 'Expired%')
    `);

    res.json({
      medicines: medCount.count,
      suppliers: supCount.count,
      staff: staffCount.count,
      stockValue: parseFloat(stockVal.val || 0).toFixed(2),
      lowStockCount: lowStockAlerts.count,
      expiredCount: expiredAlerts.count
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Expiry Schedule Chart Data ---
app.get('/api/dashboard/expiry-chart', async (req, res) => {
  try {
    const batches = await queryAll(`
      SELECT b.Batch_ID, b.Batch_Number, b.Expiry_Date, m.Medicine_Name, b.Quantity
      FROM BATCH b
      JOIN MEDICINE m ON b.Medicine_ID = m.Medicine_ID
      WHERE b.Quantity > 0
    `);

    let expired = 0;
    let days30 = 0;
    let days90 = 0;
    let healthy = 0;

    const now = new Date();

    batches.forEach(b => {
      const exp = new Date(b.Expiry_Date);
      const diff = Math.ceil((exp - now) / (1000 * 60 * 60 * 24));
      if (diff <= 0) expired++;
      else if (diff <= 30) days30++;
      else if (diff <= 90) days90++;
      else healthy++;
    });

    res.json([
      { name: 'Expired', value: expired },
      { name: 'Expires in 0-30 Days', value: days30 },
      { name: 'Expires in 31-90 Days', value: days90 },
      { name: 'Healthy Stock (>90 Days)', value: healthy }
    ]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Category Chart Data ---
app.get('/api/dashboard/category-chart', async (req, res) => {
  try {
    const cats = await queryAll(`
      SELECT m.Category, COUNT(*) as count, SUM(b.Quantity) as total_qty
      FROM MEDICINE m
      LEFT JOIN BATCH b ON m.Medicine_ID = b.Medicine_ID
      GROUP BY m.Category
    `);
    res.json(cats.map(c => ({
      category: c.Category || 'Uncategorized',
      count: c.count,
      quantity: c.total_qty || 0
    })));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Financials Chart Data ---
app.get('/api/dashboard/financials-chart', async (req, res) => {
  try {
    // Sales grouped by date
    const sales = await queryAll(`
      SELECT Sale_Date as date, SUM(Total_Amount) as amount 
      FROM SALE 
      GROUP BY Sale_Date 
      ORDER BY Sale_Date ASC 
      LIMIT 15
    `);
    // Purchases grouped by date
    const purchases = await queryAll(`
      SELECT Purchase_Date as date, SUM(Total_Amount) as amount 
      FROM PURCHASE 
      GROUP BY Purchase_Date 
      ORDER BY Purchase_Date ASC 
      LIMIT 15
    `);

    res.json({ sales, purchases });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Suppliers CRUD ---
app.get('/api/suppliers', async (req, res) => {
  try {
    const list = await queryAll('SELECT * FROM SUPPLIER ORDER BY Supplier_ID DESC');
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/suppliers', async (req, res) => {
  const { name, phone, address, email } = req.body;
  if (!name) return res.status(400).json({ error: 'Supplier Name is required.' });
  try {
    const result = await queryRun(
      'INSERT INTO SUPPLIER (Supplier_Name, Contact_Number, Address, Email) VALUES (?, ?, ?, ?)',
      [name, phone, address, email]
    );
    res.json({ success: true, supplierId: result.lastID });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Pharmacy Staff CRUD ---
app.get('/api/staff', async (req, res) => {
  try {
    const list = await queryAll('SELECT * FROM PHARMACY_STAFF ORDER BY Staff_ID DESC');
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/staff', async (req, res) => {
  const { name, role, phone } = req.body;
  if (!name) return res.status(400).json({ error: 'Staff Name is required.' });
  try {
    const result = await queryRun(
      'INSERT INTO PHARMACY_STAFF (Staff_Name, Role, Phone_Number) VALUES (?, ?, ?)',
      [name, role, phone]
    );
    res.json({ success: true, staffId: result.lastID });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Medicines CRUD ---
app.get('/api/medicines', async (req, res) => {
  try {
    const list = await queryAll(`
      SELECT m.*, s.Supplier_Name, SUM(b.Quantity) as Total_Stock
      FROM MEDICINE m
      LEFT JOIN SUPPLIER s ON m.Supplier_ID = s.Supplier_ID
      LEFT JOIN BATCH b ON m.Medicine_ID = b.Medicine_ID
      GROUP BY m.Medicine_ID
      ORDER BY m.Medicine_ID DESC
    `);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/medicines', async (req, res) => {
  const { name, category, price, supplierId } = req.body;
  if (!name || !price) return res.status(400).json({ error: 'Medicine name and price are required.' });
  try {
    const result = await queryRun(
      'INSERT INTO MEDICINE (Medicine_Name, Category, Price, Supplier_ID) VALUES (?, ?, ?, ?)',
      [name, category, parseFloat(price), supplierId ? parseInt(supplierId) : null]
    );
    res.json({ success: true, medicineId: result.lastID });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Batches CRUD (Current Stock) ---
app.get('/api/batches', async (req, res) => {
  try {
    const list = await queryAll(`
      SELECT b.*, m.Medicine_Name, m.Category, m.Price
      FROM BATCH b
      JOIN MEDICINE m ON b.Medicine_ID = m.Medicine_ID
      ORDER BY b.Expiry_Date ASC
    `);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/batches', async (req, res) => {
  const { medicineId, batchNumber, manufacturingDate, expiryDate, quantity, purchaseId } = req.body;
  if (!medicineId || !batchNumber || !expiryDate || quantity === undefined) {
    return res.status(400).json({ error: 'Medicine, Batch Number, Expiry Date, and Quantity are required.' });
  }
  try {
    const result = await queryRun(
      'INSERT INTO BATCH (Medicine_ID, Batch_Number, Manufacturing_Date, Expiry_Date, Quantity, Purchase_ID) VALUES (?, ?, ?, ?, ?, ?)',
      [medicineId, batchNumber, manufacturingDate, expiryDate, quantity, purchaseId || null]
    );
    res.json({ success: true, batchId: result.lastID });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Batch History ---
app.get('/api/batches/history', async (req, res) => {
  try {
    const history = await queryAll(`
      SELECT h.*, m.Medicine_Name, m.Category
      FROM BATCH_HISTORY h
      LEFT JOIN MEDICINE m ON h.Medicine_ID = m.Medicine_ID
      ORDER BY h.Removed_Date DESC
    `);
    res.json(history);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Manual Archival endpoint (Mark Expired/Damaged/Returned) ---
app.post('/api/batches/archive', async (req, res) => {
  const { batchId, quantity, reason } = req.body;
  if (!batchId || !quantity || !reason) {
    return res.status(400).json({ error: 'Batch ID, Quantity, and Reason are required.' });
  }

  try {
    // Run inside SQLite Transaction
    await queryRun('BEGIN TRANSACTION');

    const batch = await queryGet('SELECT * FROM BATCH WHERE Batch_ID = ?', [batchId]);
    if (!batch) {
      await queryRun('ROLLBACK');
      return res.status(404).json({ error: 'Batch not found.' });
    }

    if (batch.Quantity < quantity) {
      await queryRun('ROLLBACK');
      return res.status(400).json({ error: `Insufficient stock in batch. Available: ${batch.Quantity}` });
    }

    // 1. Log to Batch History
    await queryRun(`
      INSERT INTO BATCH_HISTORY (Batch_ID, Medicine_ID, Batch_Number, Manufacturing_Date, Expiry_Date, Quantity, Removed_Date, Reason)
      VALUES (?, ?, ?, ?, ?, ?, date('now'), ?)
    `, [batch.Batch_ID, batch.Medicine_ID, batch.Batch_Number, batch.Manufacturing_Date, batch.Expiry_Date, quantity, reason]);

    // 2. Reduce Batch Quantity
    const newQty = batch.Quantity - quantity;
    
    // Check if new quantity is 0, status should be updated
    let newStatus = batch.Stock_Status;
    if (newQty === 0) {
      newStatus = reason; // 'Expired', 'Damaged', or 'Returned'
    }

    await queryRun(
      'UPDATE BATCH SET Quantity = ?, Stock_Status = ? WHERE Batch_ID = ?',
      [newQty, newStatus, batchId]
    );

    // 3. Insert specific alert for manual archival if Expired/Damaged
    if (reason === 'Expired' || reason === 'Damaged') {
      const alertMsg = `Manual Archive: ${quantity} units of Batch ${batch.Batch_Number} archived. Reason: ${reason}.`;
      await queryRun(
        "INSERT INTO ALERT (Batch_ID, Alert_Date, Alert_Message, Status) VALUES (?, date('now'), ?, 'Resolved')",
        [batchId, alertMsg]
      );
    }

    await queryRun('COMMIT');
    res.json({ success: true, message: 'Stock successfully archived to history.' });
  } catch (err) {
    await queryRun('ROLLBACK');
    res.status(500).json({ error: err.message });
  }
});

// --- Alerts CRUD ---
app.get('/api/alerts', async (req, res) => {
  try {
    const list = await queryAll(`
      SELECT a.*, b.Batch_Number, m.Medicine_Name, b.Expiry_Date, b.Quantity as Current_Quantity
      FROM ALERT a
      LEFT JOIN BATCH b ON a.Batch_ID = b.Batch_ID
      LEFT JOIN MEDICINE m ON b.Medicine_ID = m.Medicine_ID
      ORDER BY a.Status ASC, a.Alert_Date DESC
    `);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/alerts/resolve/:id', async (req, res) => {
  const { id } = req.params;
  try {
    await queryRun("UPDATE ALERT SET Status = 'Resolved' WHERE Alert_ID = ?", [id]);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Explicit Alert Scan trigger
app.get('/api/alerts/check', async (req, res) => {
  try {
    await scanForExpiryAlerts();
    res.json({ success: true, message: 'Expiry database scan executed.' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Sales Transaction Endpoint ---
app.post('/api/transactions/sale', async (req, res) => {
  const { items } = req.body; // Array of { batchId, quantity, price }
  if (!items || items.length === 0) {
    return res.status(400).json({ error: 'No items in sale transaction.' });
  }

  try {
    await queryRun('BEGIN TRANSACTION');

    // Calculate total amount
    let totalAmount = 0;
    for (const item of items) {
      totalAmount += item.quantity * item.price;
    }

    // 1. Insert Sale record
    const saleResult = await queryRun(
      "INSERT INTO SALE (Sale_Date, Total_Amount) VALUES (date('now'), ?)",
      [totalAmount]
    );
    const saleId = saleResult.lastID;

    // 2. Process each item
    for (const item of items) {
      const batch = await queryGet('SELECT * FROM BATCH WHERE Batch_ID = ?', [item.batchId]);
      if (!batch) {
        await queryRun('ROLLBACK');
        return res.status(404).json({ error: `Batch ID ${item.batchId} not found.` });
      }

      if (batch.Quantity < item.quantity) {
        await queryRun('ROLLBACK');
        return res.status(400).json({ 
          error: `Insufficient stock in Batch ${batch.Batch_Number} for ${batch.Batch_Number}. Available: ${batch.Quantity}, Requested: ${item.quantity}` 
        });
      }

      // Insert into SALE_ITEM
      await queryRun(
        'INSERT INTO SALE_ITEM (Sale_ID, Batch_ID, Quantity, Price) VALUES (?, ?, ?, ?)',
        [saleId, item.batchId, item.quantity, item.price]
      );

      // Deduct quantity. The trg_archive_sold_out and trg_update_stock_status triggers will execute here!
      const newQuantity = batch.Quantity - item.quantity;
      await queryRun(
        'UPDATE BATCH SET Quantity = ? WHERE Batch_ID = ?',
        [newQuantity, item.batchId]
      );
    }

    await queryRun('COMMIT');
    res.json({ success: true, saleId, totalAmount });
  } catch (err) {
    await queryRun('ROLLBACK');
    res.status(500).json({ error: err.message });
  }
});

// --- Purchase Transaction Endpoint ---
app.post('/api/transactions/purchase', async (req, res) => {
  const { supplierId, items } = req.body; // items is array of { medicineId, batchNumber, manufacturingDate, expiryDate, quantity, price }
  if (!supplierId || !items || items.length === 0) {
    return res.status(400).json({ error: 'Supplier and purchase items are required.' });
  }

  try {
    await queryRun('BEGIN TRANSACTION');

    // Calculate total amount
    let totalAmount = 0;
    for (const item of items) {
      totalAmount += item.quantity * item.price;
    }

    // 1. Log Purchase
    const purchaseResult = await queryRun(
      "INSERT INTO PURCHASE (Supplier_ID, Purchase_Date, Total_Amount) VALUES (?, date('now'), ?)",
      [supplierId, totalAmount]
    );
    const purchaseId = purchaseResult.lastID;

    // 2. Add as new batches
    for (const item of items) {
      await queryRun(
        'INSERT INTO BATCH (Medicine_ID, Batch_Number, Manufacturing_Date, Expiry_Date, Quantity, Purchase_ID) VALUES (?, ?, ?, ?, ?, ?)',
        [item.medicineId, item.batchNumber, item.manufacturingDate, item.expiryDate, item.quantity, purchaseId]
      );
    }

    await queryRun('COMMIT');
    res.json({ success: true, purchaseId, totalAmount });
  } catch (err) {
    await queryRun('ROLLBACK');
    res.status(500).json({ error: err.message });
  }
});

// --- Sales and Purchase list ---
app.get('/api/transactions/sales-list', async (req, res) => {
  try {
    const list = await queryAll(`
      SELECT s.Sale_ID, s.Sale_Date, s.Total_Amount, 
             GROUP_CONCAT(m.Medicine_Name || ' (' || si.Quantity || ')', ', ') as items_summary
      FROM SALE s
      JOIN SALE_ITEM si ON s.Sale_ID = si.Sale_ID
      JOIN BATCH b ON si.Batch_ID = b.Batch_ID
      JOIN MEDICINE m ON b.Medicine_ID = m.Medicine_ID
      GROUP BY s.Sale_ID
      ORDER BY s.Sale_ID DESC
    `);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/transactions/purchases-list', async (req, res) => {
  try {
    const list = await queryAll(`
      SELECT p.Purchase_ID, p.Purchase_Date, p.Total_Amount, s.Supplier_Name,
             GROUP_CONCAT(m.Medicine_Name || ' (' || b.Quantity || ')', ', ') as items_summary
      FROM PURCHASE p
      JOIN SUPPLIER s ON p.Supplier_ID = s.Supplier_ID
      JOIN BATCH b ON p.Purchase_ID = b.Purchase_ID
      JOIN MEDICINE m ON b.Medicine_ID = m.Medicine_ID
      GROUP BY p.Purchase_ID
      ORDER BY p.Purchase_ID DESC
    `);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// SQL QUERY CONSOLE ENDPOINT
// ==========================================
app.post('/api/console/query', async (req, res) => {
  const { query } = req.body;
  if (!query) return res.status(400).json({ error: 'SQL query cannot be empty.' });

  const queryTrimmed = query.trim().toUpperCase();

  try {
    if (queryTrimmed.startsWith('SELECT') || queryTrimmed.startsWith('WITH') || queryTrimmed.startsWith('PRAGMA')) {
      const rows = await queryAll(query);
      if (rows.length === 0) {
        return res.json({ type: 'select', message: 'Query executed successfully, but returned 0 rows.', headers: [], rows: [] });
      }
      const headers = Object.keys(rows[0]);
      res.json({ type: 'select', headers, rows });
    } else {
      const result = await queryRun(query);
      res.json({
        type: 'modify',
        message: `Query executed successfully.`,
        affectedRows: result.changes,
        lastID: result.lastID
      });
    }
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Wait for database initialization and seeding to complete
dbReady.then(async () => {
  // Trigger alert check on startup
  await scanForExpiryAlerts();

  // Run server
  app.listen(PORT, () => {
    console.log(`Medicine Inventory System server running on http://localhost:${PORT}`);
  });
}).catch(err => {
  console.error('Failed to start server due to database readiness issue:', err.message);
});
