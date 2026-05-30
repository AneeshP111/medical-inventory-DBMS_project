const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const dbPath = path.join(__dirname, 'inventory.db');

const db = new sqlite3.Database(dbPath, (err) => {
  if (err) {
    console.error('Error connecting to SQLite database:', err.message);
  } else {
    console.log('Connected to SQLite database inventory.db');
  }
});

// Enable foreign keys
db.run('PRAGMA foreign_keys = ON;');

// Create a Promise to notify when database is fully ready
let resolveDbReady;
const dbReady = new Promise((resolve) => {
  resolveDbReady = resolve;
});

// Initialize database schema and mock data
function initDatabase() {
  db.serialize(() => {
    console.log('Initializing database tables...');

    // 1. SUPPLIER
    db.run(`
      CREATE TABLE IF NOT EXISTS SUPPLIER (
        Supplier_ID INTEGER PRIMARY KEY AUTOINCREMENT,
        Supplier_Name TEXT NOT NULL,
        Contact_Number TEXT,
        Address TEXT,
        Email TEXT
      );
    `);

    // 2. MEDICINE
    db.run(`
      CREATE TABLE IF NOT EXISTS MEDICINE (
        Medicine_ID INTEGER PRIMARY KEY AUTOINCREMENT,
        Medicine_Name TEXT NOT NULL,
        Category TEXT,
        Price REAL NOT NULL,
        Supplier_ID INTEGER,
        FOREIGN KEY(Supplier_ID) REFERENCES SUPPLIER(Supplier_ID) ON DELETE SET NULL
      );
    `);

    // 3. PHARMACY_STAFF
    db.run(`
      CREATE TABLE IF NOT EXISTS PHARMACY_STAFF (
        Staff_ID INTEGER PRIMARY KEY AUTOINCREMENT,
        Staff_Name TEXT NOT NULL,
        Role TEXT,
        Phone_Number TEXT
      );
    `);

    // 4. PURCHASE
    db.run(`
      CREATE TABLE IF NOT EXISTS PURCHASE (
        Purchase_ID INTEGER PRIMARY KEY AUTOINCREMENT,
        Supplier_ID INTEGER,
        Purchase_Date TEXT DEFAULT CURRENT_DATE,
        Total_Amount REAL NOT NULL,
        FOREIGN KEY(Supplier_ID) REFERENCES SUPPLIER(Supplier_ID) ON DELETE SET NULL
      );
    `);

    // 5. BATCH
    db.run(`
      CREATE TABLE IF NOT EXISTS BATCH (
        Batch_ID INTEGER PRIMARY KEY AUTOINCREMENT,
        Medicine_ID INTEGER,
        Batch_Number TEXT NOT NULL,
        Manufacturing_Date TEXT,
        Expiry_Date TEXT NOT NULL,
        Quantity INTEGER NOT NULL DEFAULT 0,
        Stock_Status TEXT DEFAULT 'Available',
        Purchase_ID INTEGER,
        FOREIGN KEY(Medicine_ID) REFERENCES MEDICINE(Medicine_ID) ON DELETE CASCADE,
        FOREIGN KEY(Purchase_ID) REFERENCES PURCHASE(Purchase_ID) ON DELETE SET NULL
      );
    `);

    // 6. BATCH_HISTORY
    db.run(`
      CREATE TABLE IF NOT EXISTS BATCH_HISTORY (
        History_ID INTEGER PRIMARY KEY AUTOINCREMENT,
        Batch_ID INTEGER,
        Medicine_ID INTEGER,
        Batch_Number TEXT NOT NULL,
        Manufacturing_Date TEXT,
        Expiry_Date TEXT NOT NULL,
        Quantity INTEGER NOT NULL,
        Removed_Date TEXT DEFAULT CURRENT_DATE,
        Reason TEXT NOT NULL,
        FOREIGN KEY(Batch_ID) REFERENCES BATCH(Batch_ID) ON DELETE SET NULL,
        FOREIGN KEY(Medicine_ID) REFERENCES MEDICINE(Medicine_ID) ON DELETE SET NULL
      );
    `);

    // 7. ALERT
    db.run(`
      CREATE TABLE IF NOT EXISTS ALERT (
        Alert_ID INTEGER PRIMARY KEY AUTOINCREMENT,
        Batch_ID INTEGER,
        Alert_Date TEXT DEFAULT CURRENT_DATE,
        Alert_Message TEXT NOT NULL,
        Status TEXT DEFAULT 'Pending',
        FOREIGN KEY(Batch_ID) REFERENCES BATCH(Batch_ID) ON DELETE CASCADE
      );
    `);

    // 8. SALE
    db.run(`
      CREATE TABLE IF NOT EXISTS SALE (
        Sale_ID INTEGER PRIMARY KEY AUTOINCREMENT,
        Sale_Date TEXT DEFAULT CURRENT_DATE,
        Total_Amount REAL NOT NULL
      );
    `);

    // 9. SALE_ITEM
    db.run(`
      CREATE TABLE IF NOT EXISTS SALE_ITEM (
        Sale_ID INTEGER,
        Batch_ID INTEGER,
        Quantity INTEGER NOT NULL,
        Price REAL NOT NULL,
        PRIMARY KEY(Sale_ID, Batch_ID),
        FOREIGN KEY(Sale_ID) REFERENCES SALE(Sale_ID) ON DELETE CASCADE,
        FOREIGN KEY(Batch_ID) REFERENCES BATCH(Batch_ID) ON DELETE SET NULL
      );
    `);

    console.log('Database tables verified/created successfully.');

    // Creating Database Triggers
    console.log('Creating database triggers...');

    // Trigger A: Update Stock Status on Insert
    db.run(`
      CREATE TRIGGER IF NOT EXISTS trg_update_stock_status_insert
      AFTER INSERT ON BATCH
      FOR EACH ROW
      BEGIN
        UPDATE BATCH
        SET Stock_Status = CASE 
          WHEN NEW.Quantity = 0 THEN 'Out of Stock'
          WHEN NEW.Quantity < 15 THEN 'Low Stock'
          ELSE 'Available'
        END
        WHERE Batch_ID = NEW.Batch_ID;
      END;
    `);

    // Trigger B: Update Stock Status on Update
    db.run(`
      CREATE TRIGGER IF NOT EXISTS trg_update_stock_status_update
      AFTER UPDATE OF Quantity ON BATCH
      FOR EACH ROW
      BEGIN
        UPDATE BATCH
        SET Stock_Status = CASE 
          WHEN NEW.Quantity = 0 THEN 'Out of Stock'
          WHEN NEW.Quantity < 15 THEN 'Low Stock'
          ELSE 'Available'
        END
        WHERE Batch_ID = NEW.Batch_ID;
      END;
    `);

    // Trigger C: Low Stock Alert
    db.run(`
      CREATE TRIGGER IF NOT EXISTS trg_low_stock_alert
      AFTER UPDATE OF Quantity ON BATCH
      FOR EACH ROW
      WHEN NEW.Quantity < 15 AND OLD.Quantity >= 15
      BEGIN
        INSERT INTO ALERT (Batch_ID, Alert_Date, Alert_Message, Status)
        VALUES (
          NEW.Batch_ID,
          date('now'),
          'Low Stock Warning: Batch ' || NEW.Batch_Number || ' of medicine (ID: ' || NEW.Medicine_ID || ') has dropped to ' || NEW.Quantity || ' units.',
          'Pending'
        );
      END;
    `);

    // Trigger D: Out of Stock Alert
    db.run(`
      CREATE TRIGGER IF NOT EXISTS trg_out_of_stock_alert
      AFTER UPDATE OF Quantity ON BATCH
      FOR EACH ROW
      WHEN NEW.Quantity = 0 AND OLD.Quantity > 0
      BEGIN
        INSERT INTO ALERT (Batch_ID, Alert_Date, Alert_Message, Status)
        VALUES (
          NEW.Batch_ID,
          date('now'),
          'Out of Stock Alert: Batch ' || NEW.Batch_Number || ' is completely sold out.',
          'Pending'
        );
      END;
    `);

    // Trigger E: Auto-Archive to Batch History when Stock reaches 0
    db.run(`
      CREATE TRIGGER IF NOT EXISTS trg_archive_sold_out
      AFTER UPDATE OF Quantity ON BATCH
      FOR EACH ROW
      WHEN NEW.Quantity = 0 AND OLD.Quantity > 0
      BEGIN
        INSERT INTO BATCH_HISTORY (Batch_ID, Medicine_ID, Batch_Number, Manufacturing_Date, Expiry_Date, Quantity, Removed_Date, Reason)
        VALUES (
          NEW.Batch_ID,
          NEW.Medicine_ID,
          NEW.Batch_Number,
          NEW.Manufacturing_Date,
          NEW.Expiry_Date,
          OLD.Quantity,
          date('now'),
          'Sold Out'
        );
      END;
    `);

    // Trigger F: Near Expiry Alert on Insert
    db.run(`
      CREATE TRIGGER IF NOT EXISTS trg_near_expiry_alert
      AFTER INSERT ON BATCH
      FOR EACH ROW
      WHEN julianday(NEW.Expiry_Date) - julianday('now') <= 30
      BEGIN
        INSERT INTO ALERT (Batch_ID, Alert_Date, Alert_Message, Status)
        VALUES (
          NEW.Batch_ID,
          date('now'),
          'Near Expiry Warning: Batch ' || NEW.Batch_Number || ' expires on ' || NEW.Expiry_Date || ' (' || CAST(ROUND(julianday(NEW.Expiry_Date) - julianday('now')) AS INT) || ' days left).',
          'Pending'
        );
      END;
    `);

    console.log('Database triggers compiled successfully.');

    // Check if we need to seed
    db.get('SELECT COUNT(*) AS count FROM SUPPLIER', (err, row) => {
      if (err) {
        console.error('Error checking suppliers:', err.message);
        resolveDbReady();
        return;
      }
      if (row && row.count > 0) {
        console.log('Database already has data. Skipping seeding.');
        resolveDbReady();
        return;
      }

      seedMockData(resolveDbReady);
    });
  });
}

function seedMockData(callback) {
  console.log('Seeding mock data...');

  db.serialize(() => {
    // 1. Insert Suppliers
    const suppliers = [
      ['Apex Pharmaceuticals', '+1-555-0192', '102 Industrial Parkway, Sector 4', 'contact@apexpharma.com'],
      ['Novartis Direct', '+1-555-4831', '405 Biotech Boulevard, Suite A', 'orders@novartisdirect.com'],
      ['Pfizer Distribution', '+1-555-8822', '77 Global Health Avenue', 'supply@pfizerdist.com'],
      ['Global Meds Corp', '+1-555-3399', '12 Trade Winds Way', 'sales@globalmedscorp.com']
    ];

    const stmtSup = db.prepare('INSERT INTO SUPPLIER (Supplier_Name, Contact_Number, Address, Email) VALUES (?, ?, ?, ?)');
    suppliers.forEach((s) => stmtSup.run(s));
    stmtSup.finalize();

    // 2. Insert Staff
    const staff = [
      ['Dr. Aneesh Kumar', 'Chief Pharmacist', '+1-555-7001'],
      ['Sarah Jenkins', 'Pharmacy Assistant', '+1-555-7002'],
      ['Mark Wood', 'Inventory Admin', '+1-555-7003']
    ];

    const stmtStaff = db.prepare('INSERT INTO PHARMACY_STAFF (Staff_Name, Role, Phone_Number) VALUES (?, ?, ?)');
    staff.forEach((st) => stmtStaff.run(st));
    stmtStaff.finalize();

    // 3. Insert Medicines (will resolve IDs: 1, 2, 3, 4, etc.)
    const medicines = [
      ['Paracetamol 500mg', 'Analgesic / Antipyretic', 4.99, 1],
      ['Amoxicillin 250mg', 'Antibiotic', 12.50, 2],
      ['Metformin 850mg', 'Antidiabetic', 8.25, 3],
      ['Atorvastatin 20mg', 'Cardiovascular', 18.99, 1],
      ['Ibuprofen 400mg', 'NSAID / Analgesic', 5.49, 4],
      ['Omeprazole 20mg', 'Gastrointestinal', 14.20, 2],
      ['Amlodipine 5mg', 'Cardiovascular', 9.99, 3],
      ['Lisinopril 10mg', 'Cardiovascular', 11.50, 4]
    ];

    const stmtMed = db.prepare('INSERT INTO MEDICINE (Medicine_Name, Category, Price, Supplier_ID) VALUES (?, ?, ?, ?)');
    medicines.forEach((m) => stmtMed.run(m));
    stmtMed.finalize();

    // 4. Insert Purchases (Procurement)
    const today = new Date();
    const formatDate = (d) => d.toISOString().split('T')[0];

    const pDate1 = formatDate(new Date(today.getTime() - 10 * 24 * 60 * 60 * 1000)); // 10 days ago
    const pDate2 = formatDate(new Date(today.getTime() - 5 * 24 * 60 * 60 * 1000));  // 5 days ago

    db.run('INSERT INTO PURCHASE (Supplier_ID, Purchase_Date, Total_Amount) VALUES (?, ?, ?)', [1, pDate1, 499.00]);
    db.run('INSERT INTO PURCHASE (Supplier_ID, Purchase_Date, Total_Amount) VALUES (?, ?, ?)', [2, pDate2, 1250.00]);

    // 5. Insert Batches
    const dateOffset = (days) => {
      const d = new Date();
      d.setDate(d.getDate() + days);
      return formatDate(d);
    };

    // Batch 1
    db.run(`
      INSERT INTO BATCH (Medicine_ID, Batch_Number, Manufacturing_Date, Expiry_Date, Quantity, Purchase_ID)
      VALUES (1, 'PARA-2026-B1', ?, ?, 120, 1)
    `, [dateOffset(-30), dateOffset(300)]);

    // Batch 2
    db.run(`
      INSERT INTO BATCH (Medicine_ID, Batch_Number, Manufacturing_Date, Expiry_Date, Quantity, Purchase_ID)
      VALUES (2, 'AMOX-2026-B2', ?, ?, 80, 2)
    `, [dateOffset(-40), dateOffset(12)]);

    // Batch 3
    db.run(`
      INSERT INTO BATCH (Medicine_ID, Batch_Number, Manufacturing_Date, Expiry_Date, Quantity, Purchase_ID)
      VALUES (3, 'MET-2026-B3', ?, ?, 45, 2)
    `, [dateOffset(-90), dateOffset(-15)]);

    // Batch 4
    db.run(`
      INSERT INTO BATCH (Medicine_ID, Batch_Number, Manufacturing_Date, Expiry_Date, Quantity, Purchase_ID)
      VALUES (4, 'ATOR-2026-B4', ?, ?, 8, 1)
    `, [dateOffset(-60), dateOffset(180)]);

    // Batch 5
    db.run(`
      INSERT INTO BATCH (Medicine_ID, Batch_Number, Manufacturing_Date, Expiry_Date, Quantity, Purchase_ID)
      VALUES (5, 'IBU-2026-B5', ?, ?, 200, 1)
    `, [dateOffset(-15), dateOffset(365)]);

    // Batch 6
    db.run(`
      INSERT INTO BATCH (Medicine_ID, Batch_Number, Manufacturing_Date, Expiry_Date, Quantity, Purchase_ID)
      VALUES (6, 'OMEP-2026-B6', ?, ?, 0, 2)
    `, [dateOffset(-100), dateOffset(10)]);

    // 6. Seed history
    db.run(`
      INSERT INTO BATCH_HISTORY (Batch_ID, Medicine_ID, Batch_Number, Manufacturing_Date, Expiry_Date, Quantity, Removed_Date, Reason)
      VALUES (6, 6, 'OMEP-2026-B6', ?, ?, 50, ?, 'Sold Out')
    `, [dateOffset(-100), dateOffset(10), dateOffset(-2)]);

    db.run(`
      INSERT INTO BATCH_HISTORY (Batch_ID, Medicine_ID, Batch_Number, Manufacturing_Date, Expiry_Date, Quantity, Removed_Date, Reason)
      VALUES (1, 1, 'PARA-2026-B0', ?, ?, 15, ?, 'Expired')
    `, [dateOffset(-365), dateOffset(-5), dateOffset(-4)]);

    // 7. Seed Sales and Sale Items
    const sDate1 = dateOffset(-3);
    const sDate2 = dateOffset(-1);

    // Sale 1
    db.run('INSERT INTO SALE (Sale_Date, Total_Amount) VALUES (?, ?)', [sDate1, 49.90], function(err) {
      if (err) return;
      const saleId = this.lastID;
      db.run('INSERT INTO SALE_ITEM (Sale_ID, Batch_ID, Quantity, Price) VALUES (?, 1, 10, 4.99)', [saleId]);
    });

    // Sale 2
    db.run('INSERT INTO SALE (Sale_Date, Total_Amount) VALUES (?, ?)', [sDate2, 125.00], function(err) {
      if (err) return;
      const saleId = this.lastID;
      db.run('INSERT INTO SALE_ITEM (Sale_ID, Batch_ID, Quantity, Price) VALUES (?, 2, 10, 12.50)', [saleId]);
    });

    // 8. Seed manual alert
    db.run(`
      INSERT INTO ALERT (Batch_ID, Alert_Date, Alert_Message, Status)
      VALUES (3, ?, 'Critical Alert: Batch MET-2026-B3 has expired on ' || ?, 'Pending')
    `, [dateOffset(-15), dateOffset(-15)]);

    // Final statement in serialize block to safely signal database readiness
    db.run('SELECT 1', (err) => {
      console.log('Database successfully seeded with realistic mock data.');
      if (callback) callback();
    });
  });
}

// Perform initialization on load
initDatabase();

module.exports = {
  db,
  dbPath,
  dbReady
};
