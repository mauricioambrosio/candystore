-- Adds Products.description and describes sixteen products.
-- For databases created before this column was in sqlscripts.txt. Run it before the new API version:
--   mysql -h <host> -u <user> -p <database> < migrations/add-product-descriptions.sql
-- Works on MariaDB and MySQL 8, and can be run more than once.

-- MySQL 8 has no ADD COLUMN IF NOT EXISTS, so look for the column first
SET @migration = IF(
    (SELECT COUNT(*) FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'Products' AND COLUMN_NAME = 'description') = 0,
    'ALTER TABLE Products ADD COLUMN description VARCHAR(255) CHARACTER SET utf8mb4 DEFAULT NULL',
    'DO 0');
PREPARE migration FROM @migration;
EXECUTE migration;
DEALLOCATE PREPARE migration;

-- By name, because IDs can differ. TRIM: some names are stored with a space at the end.
-- Other products, such as Custom, stay NULL, and existing descriptions are kept
UPDATE Products SET description = CASE TRIM(name)
    WHEN 'Chocolate Gum' THEN 'Rich, velvety chocolate flavor in a soft gum that stays smooth with every chew.'
    WHEN 'Strawberry Gum' THEN 'Sweet, juicy strawberry flavor in a soft, bouncy gum with a bright, fruity finish.'
    WHEN 'Vanilla Gum' THEN 'Warm, mellow vanilla flavor in a smooth gum that stays gentle from the first chew.'
    WHEN 'Banana Gum' THEN 'Ripe, mellow banana flavor in a soft and springy gum with a sweet, rounded finish.'
    WHEN 'Mint Gum' THEN 'Cool, crisp mint flavor in a smooth, springy gum with a bright and tingly finish.'
    WHEN 'Mango Lollipop' THEN 'Lush, tropical mango flavor in a glossy, hard candy that melts slowly and sweetly.'
    WHEN 'Apple Lollipop' THEN 'Crisp, tangy apple flavor in a smooth, hard candy with a sweet and juicy finish.'
    WHEN 'Mango Gum' THEN 'Lush, tropical mango flavor in a soft, springy gum with a sweet and sunny finish.'
    WHEN 'Apple Gum' THEN 'Crisp, tangy apple flavor in a smooth, bouncy gum with a fresh and juicy finish.'
    WHEN 'Pineapple Gum' THEN 'Bright, tangy pineapple flavor in a soft, springy gum with a sweet, tropical finish.'
    WHEN 'Strawberry Lollipop' THEN 'Sweet, juicy strawberry flavor in a glossy, hard candy with a bright, fruity finish.'
    WHEN 'Chocolate Lollipop' THEN 'Rich, velvety chocolate flavor in a smooth, hard candy that melts slowly and sweetly.'
    WHEN 'Vanilla Lollipop' THEN 'Warm, mellow vanilla flavor in a glossy, hard candy with a gentle, creamy finish.'
    WHEN 'Banana Lollipop' THEN 'Ripe, mellow banana flavor in a smooth, hard candy with a sweet, rounded finish.'
    WHEN 'Pineapple Lollipop' THEN 'Bright, tangy pineapple flavor in a glossy, hard candy with a juicy, tropical finish.'
    WHEN 'Mint Lollipop' THEN 'Cool, crisp mint flavor in a smooth, hard candy with a bright and tingly finish.'
END
WHERE description IS NULL;
