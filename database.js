const { Pool } = require('pg');

const connectionString = process.env.DATABASE_URL || 'postgresql://neondb_owner:npg_ycYzg95XtUlH@ep-crimson-resonance-aoden79w.c-2.ap-southeast-1.aws.neon.tech/neondb?sslmode=require';

const pool = new Pool({
  connectionString,
  ssl: {
    rejectUnauthorized: false // Required for secure cloud connection to Neon
  }
});

console.log('PostgreSQL database pool initialized.');

// Create a Promise to notify when database is fully ready
let resolveDbReady;
const dbReady = new Promise((resolve) => {
  resolveDbReady = resolve;
});

async function initDatabase() {
  const client = await pool.connect();
  try {
    console.log('Initializing PostgreSQL database schemas...');
    
    await client.query('BEGIN');

    // 1. SUPPLIER
    await client.query(`
      CREATE TABLE IF NOT EXISTS SUPPLIER (
        Supplier_ID SERIAL PRIMARY KEY,
        Supplier_Name VARCHAR(255) NOT NULL,
        Contact_Number VARCHAR(50),
        Address TEXT,
        Email VARCHAR(100)
      );
    `);

    // 2. MEDICINE
    await client.query(`
      CREATE TABLE IF NOT EXISTS MEDICINE (
        Medicine_ID SERIAL PRIMARY KEY,
        Medicine_Name VARCHAR(255) NOT NULL,
        Category VARCHAR(100),
        Price DOUBLE PRECISION NOT NULL,
        Supplier_ID INTEGER REFERENCES SUPPLIER(Supplier_ID) ON DELETE SET NULL
      );
    `);

    // 3. PHARMACY_STAFF
    await client.query(`
      CREATE TABLE IF NOT EXISTS PHARMACY_STAFF (
        Staff_ID SERIAL PRIMARY KEY,
        Staff_Name VARCHAR(255) NOT NULL,
        Role VARCHAR(100),
        Phone_Number VARCHAR(50)
      );
    `);

    // 4. PURCHASE
    await client.query(`
      CREATE TABLE IF NOT EXISTS PURCHASE (
        Purchase_ID SERIAL PRIMARY KEY,
        Supplier_ID INTEGER REFERENCES SUPPLIER(Supplier_ID) ON DELETE SET NULL,
        Purchase_Date DATE DEFAULT CURRENT_DATE,
        Total_Amount DOUBLE PRECISION NOT NULL
      );
    `);

    // 5. BATCH
    await client.query(`
      CREATE TABLE IF NOT EXISTS BATCH (
        Batch_ID SERIAL PRIMARY KEY,
        Medicine_ID INTEGER REFERENCES MEDICINE(Medicine_ID) ON DELETE CASCADE,
        Batch_Number VARCHAR(100) NOT NULL,
        Manufacturing_Date DATE,
        Expiry_Date DATE NOT NULL,
        Quantity INTEGER NOT NULL DEFAULT 0,
        Stock_Status VARCHAR(50) DEFAULT 'Available',
        Purchase_ID INTEGER REFERENCES PURCHASE(Purchase_ID) ON DELETE SET NULL
      );
    `);

    // 6. BATCH_HISTORY
    await client.query(`
      CREATE TABLE IF NOT EXISTS BATCH_HISTORY (
        History_ID SERIAL PRIMARY KEY,
        Batch_ID INTEGER REFERENCES BATCH(Batch_ID) ON DELETE SET NULL,
        Medicine_ID INTEGER REFERENCES MEDICINE(Medicine_ID) ON DELETE SET NULL,
        Batch_Number VARCHAR(100) NOT NULL,
        Manufacturing_Date DATE,
        Expiry_Date DATE NOT NULL,
        Quantity INTEGER NOT NULL,
        Removed_Date DATE DEFAULT CURRENT_DATE,
        Reason VARCHAR(50) NOT NULL
      );
    `);

    // 7. ALERT
    await client.query(`
      CREATE TABLE IF NOT EXISTS ALERT (
        Alert_ID SERIAL PRIMARY KEY,
        Batch_ID INTEGER REFERENCES BATCH(Batch_ID) ON DELETE CASCADE,
        Alert_Date DATE DEFAULT CURRENT_DATE,
        Alert_Message TEXT NOT NULL,
        Status VARCHAR(50) DEFAULT 'Pending'
      );
    `);

    // 8. SALE
    await client.query(`
      CREATE TABLE IF NOT EXISTS SALE (
        Sale_ID SERIAL PRIMARY KEY,
        Sale_Date DATE DEFAULT CURRENT_DATE,
        Total_Amount DOUBLE PRECISION NOT NULL
      );
    `);

    // 9. SALE_ITEM
    await client.query(`
      CREATE TABLE IF NOT EXISTS SALE_ITEM (
        Sale_ID INTEGER REFERENCES SALE(Sale_ID) ON DELETE CASCADE,
        Batch_ID INTEGER REFERENCES BATCH(Batch_ID) ON DELETE SET NULL,
        Quantity INTEGER NOT NULL,
        Price DOUBLE PRECISION NOT NULL,
        PRIMARY KEY (Sale_ID, Batch_ID)
      );
    `);

    console.log('Database tables verified/created successfully.');

    // Creating Database Trigger Functions & Triggers
    console.log('Creating database triggers...');

    // Function A: Stock Status Updater
    await client.query(`
      CREATE OR REPLACE FUNCTION fn_update_stock_status()
      RETURNS TRIGGER AS $$
      BEGIN
        NEW.Stock_Status := CASE 
          WHEN NEW.Quantity = 0 THEN 'Out of Stock'
          WHEN NEW.Quantity < 15 THEN 'Low Stock'
          ELSE 'Available'
        END;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);

    // Attach Trigger A (BEFORE INSERT OR UPDATE)
    // Note: DROP TRIGGER IF EXISTS is standard in PostgreSQL to avoid duplicates
    await client.query('DROP TRIGGER IF EXISTS trg_update_stock_status_before ON BATCH;');
    await client.query(`
      CREATE TRIGGER trg_update_stock_status_before
      BEFORE INSERT OR UPDATE OF Quantity ON BATCH
      FOR EACH ROW
      EXECUTE FUNCTION fn_update_stock_status();
    `);

    // Function B: Alert and Archival Generator (AFTER UPDATE)
    await client.query(`
      CREATE OR REPLACE FUNCTION fn_generate_alerts()
      RETURNS TRIGGER AS $$
      DECLARE
        med_name VARCHAR(255);
      BEGIN
        -- Fetch medicine name
        SELECT Medicine_Name INTO med_name FROM MEDICINE WHERE Medicine_ID = NEW.Medicine_ID;

        -- Low stock warning trigger
        IF NEW.Quantity < 15 AND OLD.Quantity >= 15 THEN
          INSERT INTO ALERT (Batch_ID, Alert_Date, Alert_Message, Status)
          VALUES (
            NEW.Batch_ID,
            CURRENT_DATE,
            'Low Stock Warning: Batch ' || NEW.Batch_Number || ' of medicine ' || COALESCE(med_name, 'Unknown') || ' has dropped to ' || NEW.Quantity || ' units.',
            'Pending'
          );
        END IF;

        -- Out of stock and archival triggers
        IF NEW.Quantity = 0 AND OLD.Quantity > 0 THEN
          INSERT INTO ALERT (Batch_ID, Alert_Date, Alert_Message, Status)
          VALUES (
            NEW.Batch_ID,
            CURRENT_DATE,
            'Out of Stock Alert: Batch ' || NEW.Batch_Number || ' of medicine ' || COALESCE(med_name, 'Unknown') || ' is completely sold out.',
            'Pending'
          );

          INSERT INTO BATCH_HISTORY (Batch_ID, Medicine_ID, Batch_Number, Manufacturing_Date, Expiry_Date, Quantity, Removed_Date, Reason)
          VALUES (
            NEW.Batch_ID,
            NEW.Medicine_ID,
            NEW.Batch_Number,
            NEW.Manufacturing_Date,
            NEW.Expiry_Date,
            OLD.Quantity,
            CURRENT_DATE,
            'Sold Out'
          );
        END IF;

        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);

    await client.query('DROP TRIGGER IF EXISTS trg_generate_alerts_after ON BATCH;');
    await client.query(`
      CREATE TRIGGER trg_generate_alerts_after
      AFTER UPDATE OF Quantity ON BATCH
      FOR EACH ROW
      EXECUTE FUNCTION fn_generate_alerts();
    `);

    // Function C: Near Expiry Detector (AFTER INSERT)
    await client.query(`
      CREATE OR REPLACE FUNCTION fn_near_expiry_alert()
      RETURNS TRIGGER AS $$
      DECLARE
        med_name VARCHAR(255);
        days_left INTEGER;
      BEGIN
        SELECT Medicine_Name INTO med_name FROM MEDICINE WHERE Medicine_ID = NEW.Medicine_ID;
        days_left := NEW.Expiry_Date - CURRENT_DATE;

        IF days_left <= 30 THEN
          INSERT INTO ALERT (Batch_ID, Alert_Date, Alert_Message, Status)
          VALUES (
            NEW.Batch_ID,
            CURRENT_DATE,
            'Near Expiry Warning: Batch ' || NEW.Batch_Number || ' of medicine ' || COALESCE(med_name, 'Unknown') || ' expires on ' || NEW.Expiry_Date || ' (' || days_left || ' days left).',
            'Pending'
          );
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;
    `);

    await client.query('DROP TRIGGER IF EXISTS trg_near_expiry_after ON BATCH;');
    await client.query(`
      CREATE TRIGGER trg_near_expiry_after
      AFTER INSERT ON BATCH
      FOR EACH ROW
      EXECUTE FUNCTION fn_near_expiry_alert();
    `);

    console.log('Database triggers compiled successfully.');
    await client.query('COMMIT');

    // Check if seeding is required
    const countRes = await pool.query('SELECT COUNT(*) AS count FROM SUPPLIER');
    if (parseInt(countRes.rows[0].count) > 0) {
      console.log('Database already has data. Skipping seeding.');
    } else {
      await seedMockData();
    }
    
    resolveDbReady();
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error during database initialization:', err.message);
  } finally {
    client.release();
  }
}

async function seedMockData() {
  console.log('Seeding mock data into PostgreSQL...');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Seed Suppliers
    await client.query(`
      INSERT INTO SUPPLIER (Supplier_Name, Contact_Number, Address, Email) VALUES
      ('Apex Pharmaceuticals', '+1-555-0192', '102 Industrial Parkway, Sector 4', 'contact@apexpharma.com'),
      ('Novartis Direct', '+1-555-4831', '405 Biotech Boulevard, Suite A', 'orders@novartisdirect.com'),
      ('Pfizer Distribution', '+1-555-8822', '77 Global Health Avenue', 'supply@pfizerdist.com'),
      ('Global Meds Corp', '+1-555-3399', '12 Trade Winds Way', 'sales@globalmedscorp.com');
    `);

    // 2. Seed Staff
    await client.query(`
      INSERT INTO PHARMACY_STAFF (Staff_Name, Role, Phone_Number) VALUES
      ('Dr. Aneesh Kumar', 'Chief Pharmacist', '+1-555-7001'),
      ('Sarah Jenkins', 'Pharmacy Assistant', '+1-555-7002'),
      ('Mark Wood', 'Inventory Admin', '+1-555-7003');
    `);

    // 3. Seed Medicines
    await client.query(`
      INSERT INTO MEDICINE (Medicine_Name, Category, Price, Supplier_ID) VALUES
      ('Paracetamol 500mg', 'Analgesic / Antipyretic', 4.99, 1),
      ('Amoxicillin 250mg', 'Antibiotic', 12.50, 2),
      ('Metformin 850mg', 'Antidiabetic', 8.25, 3),
      ('Atorvastatin 20mg', 'Cardiovascular', 18.99, 1),
      ('Ibuprofen 400mg', 'NSAID / Analgesic', 5.49, 4),
      ('Omeprazole 20mg', 'Gastrointestinal', 14.20, 2),
      ('Amlodipine 5mg', 'Cardiovascular', 9.99, 3),
      ('Lisinopril 10mg', 'Cardiovascular', 11.50, 4);
    `);

    // 4. Seed Purchases (Procurement)
    await client.query(`
      INSERT INTO PURCHASE (Supplier_ID, Purchase_Date, Total_Amount) VALUES
      (1, CURRENT_DATE - INTERVAL '10 days', 499.00),
      (2, CURRENT_DATE - INTERVAL '5 days', 1250.00);
    `);

    // 5. Seed Batches
    // Batch 1: Normal batch
    await client.query(`
      INSERT INTO BATCH (Medicine_ID, Batch_Number, Manufacturing_Date, Expiry_Date, Quantity, Purchase_ID)
      VALUES (1, 'PARA-2026-B1', CURRENT_DATE - INTERVAL '30 days', CURRENT_DATE + INTERVAL '300 days', 120, 1);
    `);

    // Batch 2: Near Expiry (12 days left) - Trigger fn_near_expiry_alert will fire here
    await client.query(`
      INSERT INTO BATCH (Medicine_ID, Batch_Number, Manufacturing_Date, Expiry_Date, Quantity, Purchase_ID)
      VALUES (2, 'AMOX-2026-B2', CURRENT_DATE - INTERVAL '40 days', CURRENT_DATE + INTERVAL '12 days', 80, 2);
    `);

    // Batch 3: Already Expired (expired 15 days ago)
    await client.query(`
      INSERT INTO BATCH (Medicine_ID, Batch_Number, Manufacturing_Date, Expiry_Date, Quantity, Purchase_ID)
      VALUES (3, 'MET-2026-B3', CURRENT_DATE - INTERVAL '90 days', CURRENT_DATE - INTERVAL '15 days', 45, 2);
    `);

    // Batch 4: Low stock (qty = 8) - Trigger fn_update_stock_status will fire here
    await client.query(`
      INSERT INTO BATCH (Medicine_ID, Batch_Number, Manufacturing_Date, Expiry_Date, Quantity, Purchase_ID)
      VALUES (4, 'ATOR-2026-B4', CURRENT_DATE - INTERVAL '60 days', CURRENT_DATE + INTERVAL '180 days', 8, 1);
    `);

    // Batch 5: Normal batch
    await client.query(`
      INSERT INTO BATCH (Medicine_ID, Batch_Number, Manufacturing_Date, Expiry_Date, Quantity, Purchase_ID)
      VALUES (5, 'IBU-2026-B5', CURRENT_DATE - INTERVAL '15 days', CURRENT_DATE + INTERVAL '365 days', 200, 1);
    `);

    // Batch 6: Sold out
    await client.query(`
      INSERT INTO BATCH (Medicine_ID, Batch_Number, Manufacturing_Date, Expiry_Date, Quantity, Purchase_ID)
      VALUES (6, 'OMEP-2026-B6', CURRENT_DATE - INTERVAL '100 days', CURRENT_DATE + INTERVAL '10 days', 0, 2);
    `);

    // 6. Seed History logs
    await client.query(`
      INSERT INTO BATCH_HISTORY (Batch_ID, Medicine_ID, Batch_Number, Manufacturing_Date, Expiry_Date, Quantity, Removed_Date, Reason)
      VALUES 
      (6, 6, 'OMEP-2026-B6', CURRENT_DATE - INTERVAL '100 days', CURRENT_DATE + INTERVAL '10 days', 50, CURRENT_DATE - INTERVAL '2 days', 'Sold Out'),
      (1, 1, 'PARA-2026-B0', CURRENT_DATE - INTERVAL '365 days', CURRENT_DATE - INTERVAL '5 days', 15, CURRENT_DATE - INTERVAL '4 days', 'Expired');
    `);

    // 7. Seed Sales and Sale Items
    await client.query(`
      INSERT INTO SALE (Sale_ID, Sale_Date, Total_Amount) VALUES
      (1, CURRENT_DATE - INTERVAL '3 days', 49.90),
      (2, CURRENT_DATE - INTERVAL '1 day', 125.00);

      INSERT INTO SALE_ITEM (Sale_ID, Batch_ID, Quantity, Price) VALUES
      (1, 1, 10, 4.99),
      (2, 2, 10, 12.50);
    `);

    // 8. Seed Alert manually for expired metformin (Batch 3)
    await client.query(`
      INSERT INTO ALERT (Batch_ID, Alert_Date, Alert_Message, Status)
      VALUES (3, CURRENT_DATE - INTERVAL '15 days', 'Critical Alert: Batch MET-2026-B3 has expired (Date: ' || (CURRENT_DATE - INTERVAL '15 days') || ').', 'Pending');
    `);

    await client.query('COMMIT');
    console.log('Database successfully seeded with PostgreSQL mock data.');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Error seeding database:', err.message);
  } finally {
    client.release();
  }
}

// Start database check on load
initDatabase();

module.exports = {
  pool,
  dbReady
};
