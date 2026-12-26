# Fixes: database setup, order totals, dependencies and login tokens

This document explains three problems found while reviewing the Candy Store API, what caused
them, and what was changed. The changes are in pull request #1 (branch
`practice/promotive-round3`), one commit per problem.

| # | Problem | Commit |
|---|---------|--------|
| 1 | The database script did not match the code, and its triggers counted order prices twice | `bf85f54` |
| 2 | Old, unused and vulnerable packages | `37cddca` |
| 3 | Login tokens never expired | `4679f12` |

---

## 1. Database setup and order totals

### How order prices work

The API computes prices itself when an order is placed (`helpers/orderHelpers.js`, `addPrices`):

```
line price  = (product price + prices of its flavors) * amount
order total = sum of the line prices
```

`routes/orders.js` (`POST /api/orders`) stores the total in `User_Orders.total_price` and each
line price in `User_Order_Lines.price`.

### Problem A: order totals counted twice

`sqlscrips.txt` created two triggers:

- `UOL_Total_Price`: after each order line insert, add the product's price to the order total.
- `CF_Total_Price`: after each customized flavor insert, add the flavor's price to the order total.

The order total is already complete when it is inserted, so the triggers added prices a second
time. They also ignored the amount.

Example: an order of 2 products at 3.00.

| Step | `total_price` |
|------|---------------|
| API inserts the order with its computed total (2 × 3.00) | 6.00 |
| `UOL_Total_Price` fires for the order line | 9.00 |
| Correct total | **6.00** |

Revenue figures in `/api/stats` read `total_price`, so they were inflated too.

### Problem B: the script did not match the code

A database built from the old `sqlscrips.txt` could not take an order at all:

| Missing in the script | Used by | Effect |
|-----------------------|---------|--------|
| `Products.active`, `Flavors.active` | `helpers/orderHelpers.js`, product and flavor delete/restore routes | Every product looked inactive, so every order was rejected as "Invalid products or flavors" |
| `User_Orders.phone_number`, `status`, `status_changer_eid` | `routes/orders.js`, `routes/stats.js` | Creating, listing, cancelling orders and stats failed |
| `User_Order_Lines.amount`, `price` | `routes/orders.js`, `routes/stats.js` | Order lines could not be inserted |

In addition:

- `User_Orders.date_time` was a `DATE`, so the time of an order was lost.
- No roles were created, but every new employee gets role 1 (a foreign key), and the admin role
  is 2 (`helpers/constants.js`, `ADMIN_ID`).
- The code expects a "customized" product with id 0 (`helpers/constants.js`, `CUSTOMIZED_ID`).
  The script never created it, and MySQL does not store 0 in an auto-increment column by default.
- The file could not run as one script: it contained `//` comments, `____` separator lines and
  `--` comments without a space, which are not valid MySQL.

### What the live database showed

A read-only check of the production database (only `SHOW` and `SELECT` statements, no writes):

- It had already been fixed by hand: every column the code uses exists, and there are **no
  triggers**.
- 70 of 81 orders have a total equal to the sum of their line prices. **None** shows the
  double-count pattern.
- The other 11 orders are test orders from 10–11 February 2021, saved before the `amount` and
  `price` columns existed (every line has amount 0 and price 0). Their totals cannot be rebuilt
  from their lines and were left as they are.

So the double counting affects a database built from the old script, not the live data.

### Solution

`sqlscrips.txt` was rewritten to match the code and the live database:

- The two price triggers are removed. The API is the single place that computes prices.
- The missing columns are added: `active` (default 1) on Products and Flavors;
  `phone_number`, `paid`, `status` (`ENUM('Cancelled','Open','Processed')`, default `'Open'`)
  and `status_changer_eid` (foreign key to Employees) on User_Orders; `amount` and `price` on
  User_Order_Lines.
- `date_time` is a `DATETIME`.
- Seed data: roles 1 `cashier` and 2 `admin`, and the customized product (pid 0, `Custom`,
  0.39). The script turns on `NO_AUTO_VALUE_ON_ZERO` only for that insert.
- Tables are created in the order their foreign keys need, in a utf8mb4 database.
- Invalid lines are removed, so the file runs in one go:

  ```
  mysql -u <user> -p < sqlscrips.txt
  ```

- The end of the file has a commented-out query for a database where the old triggers already
  ran. It recomputes each order's total from its lines, skipping orders that have a line without
  a price (such as the February 2021 test orders, which would otherwise be set to 0), followed by
  the commands to drop the triggers.

### How it was checked

- All 18 statements parse as MySQL.
- All 189 table and column references in `routes/` and `helpers/` exist in the schema, and no
  triggers are left. Removing columns from a copy of the schema made the check fail as expected.
- The schema was compared with the live database's columns and keys.

Not done: running the script on a real MySQL server. To try it, load it into an empty server,
place an order with amount 2, and confirm `total_price` equals the sum of the line prices.

---

## 2. Dependencies

### Problem

- `jsonwebtoken` 8.5.1 has known security issues, fixed in 9.0.0.
- Five packages were listed but never used: `decrypt`, `mongoose-double`, `underscore`, `pug`
  and `dateformat`.
- `package.json` required Node 18, which reached end of life in April 2025.

### Solution

- `jsonwebtoken` upgraded to 9.0.3. The code only calls `jwt.sign` and `jwt.verify` with a text
  secret, which version 9 supports unchanged.
- The five unused packages are removed.
- Other packages are updated within their existing version ranges (`package-lock.json`).
- `engines` now requires Node 22 or later, and the npm version pin is removed.

### Still open

`npm audit` still reports 5 issues (2 critical, 3 high). They need major upgrades that change
code across the project, best done one at a time:

- `mongodb` 3.7.4 (critical) comes with mongoose 5: needs a mongoose upgrade.
- `hoek` (high) comes with joi 14: needs a joi upgrade, which removes `Joi.validate`, used in all
  route files.

---

## 3. Login tokens never expired

### Problem

`helpers/genToken.js` signed tokens without an expiry. A token that leaked once (in a log, on a
shared device) gave permanent access to the account. The only way to cancel it was to change
`jwtPrivateKey`, which logs everyone out.

### Solution

- Tokens are signed with an expiry of 12 hours: `TOKEN_EXPIRES_IN` in `helpers/constants.js`.
- The three auth middlewares (`middlewares/authUserToken.js`, `authEmployeeToken.js`,
  `authAdminToken.js`) answer **401 `Token expired.`** when:
  - the token's expiry has passed, or
  - the token has no expiry. All tokens issued before this change are like that; without this
    check they would stay valid forever.
- Other invalid tokens still get **400 `Invalid token.`**, and a missing token still gets 403.

### How it was checked

The middlewares were run against 15 cases with a throwaway signing key: fresh tokens for users,
employees and admins pass; expired tokens and tokens without an expiry get 401; a wrong
signature, a malformed token, a missing token and the wrong role behave as before.

### When deploying

- **Everyone is logged out once:** tokens issued before this change stop working, so all users
  and employees must log in again.
- **Front end:** when an API call returns 401 with `Token expired.`, send the user to the login
  page.

---

## Running the API

Set these environment variables (names from `config/custom-environment-variables.json`):

```
CANDY_STORE_JWT_PRIVATE_KEY
CANDY_STORE_MYSQL_HOST
CANDY_STORE_MYSQL_USER
CANDY_STORE_MYSQL_PASSWORD
CANDY_STORE_MYSQL_DB
CANDY_STORE_MONGO_DB
```

The app does not load a `.env` file by itself. With Node 22 or later:

```
npm install
node --env-file=.env index.js
```

`GET /` should answer `Candy Store Backend API`.
