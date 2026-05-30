const express = require('express');
const cors = require('cors');
const path = require('path');
const { pool, dbReady } = require('./database');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

// Serve static frontend files
app.use(express.static(path.join(__dirname, 'public')));

// Helper: Run SQL query returning Promise
const queryAll = async (sql, params = []) => {
  const res = await pool.query(sql, params);
  return res.rows;
};

const queryGet = async (sql, params = []) => {
  const res = await pool.query(sql, params);
  return res.rows[0];
};

const queryRun = async (sql, params = []) => {
  const res = await pool.query(sql, params);
  return res;
};

// ==========================================
// STARTUP FUNCTION: Scan & Generate Alerts
// ==========================================
async function scanForExpiryAlerts() {
  console.log('Running startup database scan for expiring medicines...');
  try {
    const today = new Date().toISOString().split('T')[0];
    
    // Find batches that are active and not yet marked as Expired
    const checkQuery = `
      SELECT b.Batch_ID AS batch_id, b.Batch_Number AS batch_number, b.Expiry_Date AS expiry_date, m.Medicine_Name AS medicine_name
      FROM BATCH b
      JOIN MEDICINE m ON b.Medicine_ID = m.Medicine_ID
      WHERE b.Quantity > 0 AND b.Stock_Status != 'Expired'
    `;
    const activeBatches = await queryAll(checkQuery);

    for (const batch of activeBatches) {
      const expiry = new Date(batch.expiry_date);
      const now = new Date();
      const diffTime = expiry - now;
      const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

      if (diffDays <= 0) {
        // Expired! Update stock status and insert alert if not exists
        await queryRun(
          "UPDATE BATCH SET Stock_Status = 'Expired' WHERE Batch_ID = $1",
          [batch.batch_id]
        );
        const alertMsg = `Critical Alert: Batch ${batch.batch_number} of ${batch.medicine_name} has expired (Date: ${batch.expiry_date.toISOString().split('T')[0]}).`;
        
        // Check if alert already exists
        const alertExists = await queryGet(
          "SELECT * FROM ALERT WHERE Batch_ID = $1 AND Alert_Message LIKE 'Critical Alert%'",
          [batch.batch_id]
        );
        if (!alertExists) {
          await queryRun(
            "INSERT INTO ALERT (Batch_ID, Alert_Date, Alert_Message, Status) VALUES ($1, $2, $3, 'Pending')",
            [batch.batch_id, today, alertMsg]
          );
          console.log(`Alert created: ${alertMsg}`);
        }
      } else if (diffDays <= 30) {
        // Expiring soon! Insert alert if not exists
        const alertMsg = `Near Expiry Warning: Batch ${batch.batch_number} of ${batch.medicine_name} is expiring in ${diffDays} days (Date: ${batch.expiry_date.toISOString().split('T')[0]}).`;
        const alertExists = await queryGet(
          "SELECT * FROM ALERT WHERE Batch_ID = $1 AND Alert_Message LIKE 'Near Expiry%'",
          [batch.batch_id]
        );
        if (!alertExists) {
          await queryRun(
            "INSERT INTO ALERT (Batch_ID, Alert_Date, Alert_Message, Status) VALUES ($1, $2, $3, 'Pending')",
            [batch.batch_id, today, alertMsg]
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
      medicines: parseInt(medCount.count),
      suppliers: parseInt(supCount.count),
      staff: parseInt(staffCount.count),
      stockValue: parseFloat(stockVal.val || 0).toFixed(2),
      lowStockCount: parseInt(lowStockAlerts.count),
      expiredCount: parseInt(expiredAlerts.count)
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
      const exp = new Date(b.expiry_date);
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
      SELECT m.Category AS category, COUNT(*) as count, SUM(b.Quantity) as total_qty
      FROM MEDICINE m
      LEFT JOIN BATCH b ON m.Medicine_ID = b.Medicine_ID
      GROUP BY m.Category
    `);
    res.json(cats.map(c => ({
      category: c.category || 'Uncategorized',
      count: parseInt(c.count),
      quantity: parseInt(c.total_qty || 0)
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
      SELECT Sale_Date AS date, SUM(Total_Amount) AS amount 
      FROM SALE 
      GROUP BY Sale_Date 
      ORDER BY Sale_Date ASC 
      LIMIT 15
    `);
    // Purchases grouped by date
    const purchases = await queryAll(`
      SELECT Purchase_Date AS date, SUM(Total_Amount) AS amount 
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
    const list = await queryAll(`
      SELECT Supplier_ID AS "Supplier_ID", Supplier_Name AS "Supplier_Name", 
             Contact_Number AS "Contact_Number", Address AS "Address", Email AS "Email" 
      FROM SUPPLIER 
      ORDER BY Supplier_ID DESC
    `);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/suppliers', async (req, res) => {
  const { name, phone, address, email } = req.body;
  if (!name) return res.status(400).json({ error: 'Supplier Name is required.' });
  try {
    const result = await queryGet(
      'INSERT INTO SUPPLIER (Supplier_Name, Contact_Number, Address, Email) VALUES ($1, $2, $3, $4) RETURNING Supplier_ID;',
      [name, phone, address, email]
    );
    res.json({ success: true, supplierId: result.supplier_id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Pharmacy Staff CRUD ---
app.get('/api/staff', async (req, res) => {
  try {
    const list = await queryAll(`
      SELECT Staff_ID AS "Staff_ID", Staff_Name AS "Staff_Name", 
             Role AS "Role", Phone_Number AS "Phone_Number" 
      FROM PHARMACY_STAFF 
      ORDER BY Staff_ID DESC
    `);
    res.json(list);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/staff', async (req, res) => {
  const { name, role, phone } = req.body;
  if (!name) return res.status(400).json({ error: 'Staff Name is required.' });
  try {
    const result = await queryGet(
      'INSERT INTO PHARMACY_STAFF (Staff_Name, Role, Phone_Number) VALUES ($1, $2, $3) RETURNING Staff_ID;',
      [name, role, phone]
    );
    res.json({ success: true, staffId: result.staff_id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Medicines CRUD ---
app.get('/api/medicines', async (req, res) => {
  try {
    const list = await queryAll(`
      SELECT m.Medicine_ID AS "Medicine_ID", m.Medicine_Name AS "Medicine_Name", 
             m.Category AS "Category", m.Price AS "Price", m.Supplier_ID AS "Supplier_ID", 
             s.Supplier_Name AS "Supplier_Name", SUM(b.Quantity) AS "Total_Stock"
      FROM MEDICINE m
      LEFT JOIN SUPPLIER s ON m.Supplier_ID = s.Supplier_ID
      LEFT JOIN BATCH b ON m.Medicine_ID = b.Medicine_ID
      GROUP BY m.Medicine_ID, s.Supplier_Name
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
    const result = await queryGet(
      'INSERT INTO MEDICINE (Medicine_Name, Category, Price, Supplier_ID) VALUES ($1, $2, $3, $4) RETURNING Medicine_ID;',
      [name, category, parseFloat(price), supplierId ? parseInt(supplierId) : null]
    );
    res.json({ success: true, medicineId: result.medicine_id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Batches CRUD (Current Stock) ---
app.get('/api/batches', async (req, res) => {
  try {
    const list = await queryAll(`
      SELECT b.Batch_ID AS "Batch_ID", b.Medicine_ID AS "Medicine_ID", b.Batch_Number AS "Batch_Number", 
             b.Manufacturing_Date AS "Manufacturing_Date", b.Expiry_Date AS "Expiry_Date", 
             b.Quantity AS "Quantity", b.Stock_Status AS "Stock_Status", b.Purchase_ID AS "Purchase_ID", 
             m.Medicine_Name AS "Medicine_Name", m.Category AS "Category", m.Price AS "Price"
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
    const result = await queryGet(
      'INSERT INTO BATCH (Medicine_ID, Batch_Number, Manufacturing_Date, Expiry_Date, Quantity, Purchase_ID) VALUES ($1, $2, $3, $4, $5, $6) RETURNING Batch_ID;',
      [medicineId, batchNumber, manufacturingDate || null, expiryDate, quantity, purchaseId || null]
    );
    res.json({ success: true, batchId: result.batch_id });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// --- Batch History ---
app.get('/api/batches/history', async (req, res) => {
  try {
    const history = await queryAll(`
      SELECT h.History_ID AS "History_ID", h.Batch_ID AS "Batch_ID", h.Medicine_ID AS "Medicine_ID", 
             h.Batch_Number AS "Batch_Number", h.Manufacturing_Date AS "Manufacturing_Date", 
             h.Expiry_Date AS "Expiry_Date", h.Quantity AS "Quantity", h.Removed_Date AS "Removed_Date", 
             h.Reason AS "Reason", m.Medicine_Name AS "Medicine_Name", m.Category AS "Category"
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

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const batch = (await client.query('SELECT * FROM BATCH WHERE Batch_ID = $1', [batchId])).rows[0];
    if (!batch) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Batch not found.' });
    }

    if (batch.quantity < quantity) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `Insufficient stock in batch. Available: ${batch.quantity}` });
    }

    // 1. Log to Batch History
    await client.query(`
      INSERT INTO BATCH_HISTORY (Batch_ID, Medicine_ID, Batch_Number, Manufacturing_Date, Expiry_Date, Quantity, Removed_Date, Reason)
      VALUES ($1, $2, $3, $4, $5, $6, CURRENT_DATE, $7)
    `, [batch.batch_id, batch.medicine_id, batch.batch_number, batch.manufacturing_date, batch.expiry_date, quantity, reason]);

    // 2. Reduce Batch Quantity
    const newQty = batch.quantity - quantity;
    
    // Check if new quantity is 0, status should be updated
    let newStatus = batch.stock_status;
    if (newQty === 0) {
      newStatus = reason; // 'Expired', 'Damaged', or 'Returned'
    }

    await client.query(
      'UPDATE BATCH SET Quantity = $1, Stock_Status = $2 WHERE Batch_ID = $3',
      [newQty, newStatus, batchId]
    );

    // 3. Insert specific alert for manual archival if Expired/Damaged
    if (reason === 'Expired' || reason === 'Damaged') {
      const alertMsg = `Manual Archive: ${quantity} units of Batch ${batch.batch_number} archived. Reason: ${reason}.`;
      await client.query(
        "INSERT INTO ALERT (Batch_ID, Alert_Date, Alert_Message, Status) VALUES ($1, CURRENT_DATE, $2, 'Resolved')",
        [batchId, alertMsg]
      );
    }

    await client.query('COMMIT');
    res.json({ success: true, message: 'Stock successfully archived to history.' });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// --- Alerts CRUD ---
app.get('/api/alerts', async (req, res) => {
  try {
    const list = await queryAll(`
      SELECT a.Alert_ID AS "Alert_ID", a.Batch_ID AS "Batch_ID", a.Alert_Date AS "Alert_Date", 
             a.Alert_Message AS "Alert_Message", a.Status AS "Status", b.Batch_Number AS "Batch_Number", 
             m.Medicine_Name AS "Medicine_Name", b.Expiry_Date AS "Expiry_Date", b.Quantity as "Current_Quantity"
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
    await queryRun("UPDATE ALERT SET Status = 'Resolved' WHERE Alert_ID = $1", [id]);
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

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Calculate total amount
    let totalAmount = 0;
    for (const item of items) {
      totalAmount += item.quantity * item.price;
    }

    // 1. Insert Sale record
    const saleResult = await client.query(
      "INSERT INTO SALE (Sale_Date, Total_Amount) VALUES (CURRENT_DATE, $1) RETURNING Sale_ID;",
      [totalAmount]
    );
    const saleId = saleResult.rows[0].sale_id;

    // 2. Process each item
    for (const item of items) {
      const batch = (await client.query('SELECT * FROM BATCH WHERE Batch_ID = $1', [item.batchId])).rows[0];
      if (!batch) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: `Batch ID ${item.batchId} not found.` });
      }

      if (batch.quantity < item.quantity) {
        await client.query('ROLLBACK');
        return res.status(400).json({ 
          error: `Insufficient stock in Batch ${batch.batch_number} for ${batch.batch_number}. Available: ${batch.quantity}, Requested: ${item.quantity}` 
        });
      }

      // Insert into SALE_ITEM
      await client.query(
        'INSERT INTO SALE_ITEM (Sale_ID, Batch_ID, Quantity, Price) VALUES ($1, $2, $3, $4)',
        [saleId, item.batchId, item.quantity, item.price]
      );

      // Deduct quantity. The database triggers will execute here!
      const newQuantity = batch.quantity - item.quantity;
      await client.query(
        'UPDATE BATCH SET Quantity = $1 WHERE Batch_ID = $2',
        [newQuantity, item.batchId]
      );
    }

    await client.query('COMMIT');
    res.json({ success: true, saleId, totalAmount });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// --- Purchase Transaction Endpoint ---
app.post('/api/transactions/purchase', async (req, res) => {
  const { supplierId, items } = req.body; // items is array of { medicineId, batchNumber, manufacturingDate, expiryDate, quantity, price }
  if (!supplierId || !items || items.length === 0) {
    return res.status(400).json({ error: 'Supplier and purchase items are required.' });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Calculate total amount
    let totalAmount = 0;
    for (const item of items) {
      totalAmount += item.quantity * item.price;
    }

    // 1. Log Purchase
    const purchaseResult = await client.query(
      "INSERT INTO PURCHASE (Supplier_ID, Purchase_Date, Total_Amount) VALUES ($1, CURRENT_DATE, $2) RETURNING Purchase_ID;",
      [supplierId, totalAmount]
    );
    const purchaseId = purchaseResult.rows[0].purchase_id;

    // 2. Add as new batches
    for (const item of items) {
      await client.query(
        'INSERT INTO BATCH (Medicine_ID, Batch_Number, Manufacturing_Date, Expiry_Date, Quantity, Purchase_ID) VALUES ($1, $2, $3, $4, $5, $6)',
        [item.medicineId, item.batchNumber, item.manufacturingDate || null, item.expiryDate, item.quantity, purchaseId]
      );
    }

    await client.query('COMMIT');
    res.json({ success: true, purchaseId, totalAmount });
  } catch (err) {
    await client.query('ROLLBACK');
    res.status(500).json({ error: err.message });
  } finally {
    client.release();
  }
});

// --- Sales and Purchase list ---
app.get('/api/transactions/sales-list', async (req, res) => {
  try {
    const list = await queryAll(`
      SELECT s.Sale_ID AS "Sale_ID", s.Sale_Date AS "Sale_Date", s.Total_Amount AS "Total_Amount", 
             STRING_AGG(m.Medicine_Name || ' (' || si.Quantity || ')', ', ') AS "items_summary"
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
      SELECT p.Purchase_ID AS "Purchase_ID", p.Purchase_Date AS "Purchase_Date", p.Total_Amount AS "Total_Amount", s.Supplier_Name AS "Supplier_Name",
             STRING_AGG(m.Medicine_Name || ' (' || b.Quantity || ')', ', ') AS "items_summary"
      FROM PURCHASE p
      JOIN SUPPLIER s ON p.Supplier_ID = s.Supplier_ID
      JOIN BATCH b ON p.Purchase_ID = b.Purchase_ID
      JOIN MEDICINE m ON b.Medicine_ID = m.Medicine_ID
      GROUP BY p.Purchase_ID, s.Supplier_Name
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
    const result = await pool.query(query);
    if (queryTrimmed.startsWith('SELECT') || queryTrimmed.startsWith('WITH') || queryTrimmed.startsWith('SHOW')) {
      if (result.rows.length === 0) {
        return res.json({ type: 'select', message: 'Query executed successfully, but returned 0 rows.', headers: [], rows: [] });
      }
      const headers = Object.keys(result.rows[0]);
      res.json({ type: 'select', headers, rows: result.rows });
    } else {
      res.json({
        type: 'modify',
        message: `Query executed successfully.`,
        affectedRows: result.rowCount,
        lastID: null // PostgreSQL doesn't expose lastID this way for free-form queries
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
