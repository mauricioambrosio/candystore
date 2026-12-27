# Customer write flow

How data that a customer sends travels from the website, through the API, to the databases. It covers the five actions that save customer data. Employee actions are not included.

Paths starting with `src/` are in the [website repository](https://github.com/mauricioambrosio/candystore-frontend). All others are in this one.

## Overview

| Action | Website page | API entry point | Login | Saved in |
|---|---|---|---|---|
| Register | `/register` | `POST /api/users` | No | MySQL `Users` |
| Update profile | `/profile` | `PUT /api/users/me` | Customer | MySQL `Users` |
| Place an order | `/cart` | `POST /api/orders` | Customer | MySQL `User_Orders`, `User_Order_Lines`, `Customized_Flavors` |
| Cancel an order | `/myorders` | `PUT /api/orders/cancel/:id` | Customer | MySQL `User_Orders` |
| Review a product | `/productpage/:id` | `POST /api/reviews` | Customer | MongoDB reviews collection |

Logging in (`POST /api/login/c`) saves nothing in the databases. It checks the password and returns the token that the other actions need. Failed logins are limited, and the counts are kept in the API's memory.

## The path every write takes

```mermaid
flowchart LR
  A[Page in src/components] --> B[Redux action in src/store]
  B --> C[src/store/middleware/api.js]
  C -->|HTTP, x-auth-token| D[index.js]
  D --> E[Token check in middlewares]
  E --> F[Validation in routes]
  F --> G[Handler in routes]
  G --> H[(MySQL)]
  G --> I[(MongoDB)]
```

1. **Page:** most forms check the input first, using the rules in the page's `schema`.
2. **Redux action:** builds the request. Pages do not call the API directly.
3. **API middleware on the website:** sends the request with Axios. `src/store/services/http.js` adds the login token when the page loads.
4. **`index.js`:** reads the JSON body and sends the request to the right file in `routes/`.
5. **Token check:** `middlewares/authUserToken.js` checks the token and puts the customer's ID in `req.user.uid`. Handlers take the ID from there, never from the request body. Registering skips this step.
6. **Validation:** a Joi schema in the route file. The first problem found is returned as a 400.
7. **Save:** MySQL goes through the connection pool in `helpers/sqlconn.js`, with every value escaped. MongoDB goes through the Mongoose model in `models/review.js`.
8. **Answer:** the website updates its Redux store from the answer, or shows the error.

## Register

**Website:** `src/components/registerForm.js` → `register` in `src/store/auth.js`

**API:** `POST /` in `routes/users.js`

1. Validate `email`, `password`, `firstname` and `lastname`. The password needs 8 to 64 characters.
2. Look for the email in `Users`. If it is there, answer 400 `Email already being used.`
3. Hash the password with bcrypt.
4. `INSERT` the customer into `Users`, with today's date in `created_at`.
5. Read the row back and create a login token.

**Answer:** 200 with `uid` and `email`, and the token in the `x-auth-token` header. The website does not use that token: it opens the login page.

**Protection:** the `UNIQUE` rule on `Users.email` stops two registrations with the same email, even at the same moment.

## Update profile

**Website:** `src/components/profileForm.js` → `updateCurrentUser` in `src/store/auth.js`

**API:** `PUT /me` in `routes/users.js`

1. Validate the fields. `firstname` and `lastname` are required.
2. Read the customer's row. If it is gone, answer 400 `User has been removed.`
3. Fill in the fields that were not sent with their current values.
4. `UPDATE` the row in `Users`.
5. Read it back without the password.

**Answer:** 200 with the updated profile, which replaces the current user in the website's store.

## Place an order

This is the only customer action that saves to several tables, so it uses a transaction.

**Website:** adding to the cart only changes the browser (`src/store/cart.js`, kept in `localStorage`). **Complete order** in `src/components/cart.js` checks the address, phone number and amounts, then calls `postCart`. It sends only IDs and amounts, never prices.

**API:** `POST /` in `routes/orders.js`, with `helpers/orderHelpers.js`

```mermaid
sequenceDiagram
  participant W as Website
  participant A as routes/orders.js
  participant M as MySQL
  W->>A: cart, address, phone number
  A->>A: Check token and validate
  A->>M: Do the products and flavors exist, and are they active?
  A->>M: Read the current prices
  A->>A: Calculate line prices and total
  A->>M: BEGIN
  A->>M: INSERT User_Orders
  A->>M: INSERT User_Order_Lines
  A->>M: Read back the custom candy lines
  A->>M: INSERT Customized_Flavors, if any
  A->>M: COMMIT
  A-->>W: 200 Order completed.
```

1. **Validate:** at least one cart line, a whole `amount` from 1 to 100 on each, an address and a phone number.
2. **Check the items** (`isOrderValid`): every product and flavor must exist and be active. Otherwise, answer 400 `Invalid products or flavors.`
3. **Calculate prices** (`addPrices`) from the database:

   ```
   line price  = (product price + flavor prices, for custom candies) x amount
   order total = sum of the line prices
   ```

4. **Save in one transaction:** the order, then its lines, then the flavors of each custom candy (product 0). The order's status starts as `Open`, the default in the table.

**Answer:** 200 `Order completed.` The website empties the cart and opens **My orders**.

**If something fails:** an error during the transaction rolls everything back and answers 500, so no partial order is saved. The website keeps the cart and the form. After a 500 or no answer, it asks the customer to check **My orders** before trying again.

**Good to know**
- Items and prices are read just before the transaction starts. The order keeps the prices read at that moment, so later price changes do not affect it.
- Orders are paid in cash on delivery. The website sends `ccard: null`, so the card columns stay empty.

## Cancel an order

**Website:** `src/components/orderCard.js` → `cancelOrder` in `src/store/myOrders.js`

**API:** `PUT /cancel/:id` in `routes/orders.js`

1. Read the order. If it does not exist, answer 400 `Order does not exist.`
2. If it belongs to someone else, answer 401.
3. `UPDATE` the status to `Cancelled`, only `WHERE` the status is still `Open`.
4. If no row changed, answer 400 `Only open orders can be cancelled.`
5. Read the order back, without the card columns.

**Answer:** 200 with the order. The website updates its status. After a 400, it shows the message and loads the orders again.

**Protection:** the status is checked inside the `UPDATE`, so a cancellation cannot overwrite an order that an employee processes at the same moment.

## Review a product

**Website:** `src/components/reviewForm.js`, used by `productPage.js` → `postReview` in `src/store/reviews.js`

**API:** `POST /` in `routes/reviews.js`

1. Validate `pid`, a `score` from 1 to 5, and optional `text`.
2. Build a review with the customer's ID from the token.
3. Save it to MongoDB. Mongoose adds `createdAt` and `updatedAt`.

**Answer:** 200 with the saved review, which the website adds to its list.

**Good to know:** reviews are in MongoDB, while customers and products are in MySQL. No transaction or foreign key covers both. When reviews are read, the author's name is looked up in MySQL, and a removed customer shows as "Deleted user".

## When a write fails

| Code | When | What the website does |
|---|---|---|
| 400 | Invalid input, or the action is not possible now | Checkout, cancelling, login and registering show the API's message |
| 401 `Token expired.` | The login is older than 12 hours | Signs the customer out, keeps the cart and opens the login page |
| 401, other text | The account may not do this | Depends on the page |
| 403 | No token was sent | Depends on the page |
| 429 | Too many failed logins in 15 minutes. The message says how long to wait | Login shows the API's message |
| 500 | The API or a database failed | Shows a general error message |

Database error details stay in the server log. `helpers/sendError.js` and `middlewares/handleErrors.js` send only a general message.

## End-to-end summary

A customer fills in a page on the website, which checks most input before sending it. A Redux action builds the request, and one shared middleware sends it with the login token. The API finds out who the customer is from that token, validates the input again and only then touches a database.

Accounts, profiles and orders are saved in MySQL; reviews are saved in MongoDB. Registering, updating a profile, cancelling and reviewing each change one record. Placing an order changes up to three tables, so it runs in a transaction: everything is saved, or nothing is.

The browser is never trusted for identity or prices. The customer's ID comes from the token, and the API calculates every price from the database. The answer then updates the website's store, so the page shows what was really saved.
