ALTER TABLE preorder_campaigns ADD CHECK ("opensAt" < "closesAt"), ADD CHECK ("collectionStart" <= "collectionEnd");
ALTER TABLE products ADD CHECK ("basePrice" > 0);
ALTER TABLE product_variants ADD CHECK ("priceOverride" > 0);
ALTER TABLE orders ADD CHECK ("totalAmount" > 0 AND currency = 'INR');
ALTER TABLE order_items ADD CHECK (quantity > 0 AND "unitPrice" > 0);
ALTER TABLE payments ADD CHECK (amount > 0 AND currency = 'INR');
ALTER TABLE gateway_orders ADD CHECK (amount > 0 AND currency = 'INR');
ALTER TABLE receipts ADD CHECK (amount > 0);
ALTER TABLE refunds ADD CHECK (amount > 0);
ALTER TABLE collections ADD CHECK ((status = 'COLLECTED') = ("collectedAt" IS NOT NULL)),
 ADD CHECK (status <> 'COLLECTED' OR "collectedById" IS NOT NULL);
CREATE INDEX collection_state ON collections(status);
