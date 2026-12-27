# Candy Store API

The API behind the [Candy Store website](https://github.com/mauricioambrosio/candystore-frontend). It handles customer and employee accounts, products, flavors, ingredients, orders, reviews and sales statistics.

## Built with

- [Node.js 22](https://nodejs.org) and Express 4
- MySQL or MariaDB for accounts, products and orders
- MongoDB, through Mongoose, for reviews
- Joi for validation, JSON Web Tokens for logins and bcrypt for passwords
- Node's built-in test runner

## Getting started

You need Node.js 22, a MySQL 8.0 or MariaDB server on port 3306, and a MongoDB server. The commands below are for Bash; on Windows, use Git Bash.

1. Get the code and install the packages:

   ```
   git clone https://github.com/mauricioambrosio/candystore.git
   cd candystore
   npm install
   ```

2. Create the `IGUM` database and its tables. The script is for an empty server:

   ```
   mysql -u root -p < sqlscripts.txt
   ```

3. Create a file named `.env` with your own values:

   ```
   CANDY_STORE_JWT_PRIVATE_KEY=<a long random text>
   CANDY_STORE_MYSQL_HOST=localhost
   CANDY_STORE_MYSQL_USER=<user>
   CANDY_STORE_MYSQL_PASSWORD=<password>
   CANDY_STORE_MYSQL_DB=IGUM
   CANDY_STORE_MONGO_DB=mongodb://localhost:27017/candystore
   ```

   To generate the key:

   ```
   node -p "require('crypto').randomBytes(48).toString('hex')"
   ```

4. Start the API:

   ```
   npm start
   ```

5. Open http://localhost:3000. It answers `Candy Store Backend API`.

On MySQL 8, the database user must use the `mysql_native_password` login method, because the `mysql` package does not support the newer default.

### The first admin

Only an admin can create employees, so add the first one directly in the database. Generate the password hash:

```
node -p "require('bcryptjs').hashSync('<password>', 10)"
```

Then insert the admin, using that hash:

```sql
INSERT INTO Employees (email, password, firstname, lastname, created_at, rid)
VALUES ('admin@example.com', '<hash>', 'First', 'Last', CURDATE(), 2);
```

Role 1 is a cashier and role 2 is an admin.

### Updating an existing database

`sqlscripts.txt` already has every change. For a database made with an earlier version, run the migration **before** starting the new API version:

```
mysql -h <host> -u <user> -p <database> < migrations/add-product-descriptions.sql
```

It adds `Products.description` and describes the seven original products. It works on MariaDB and MySQL 8, and can be run again safely: it only fills in products without a description. Running it again also brings back a description that was removed on purpose from one of those products.

## Configuration

| Variable | What it is |
|---|---|
| `CANDY_STORE_JWT_PRIVATE_KEY` | Key that signs login tokens |
| `CANDY_STORE_MYSQL_HOST` | MySQL address |
| `CANDY_STORE_MYSQL_USER` | MySQL user |
| `CANDY_STORE_MYSQL_PASSWORD` | MySQL password |
| `CANDY_STORE_MYSQL_DB` | Database name |
| `CANDY_STORE_MONGO_DB` | MongoDB connection string |
| `PORT` | Optional. The default is 3000 |

The API does not start if one of the `CANDY_STORE_*` variables is missing. `npm start` reads `.env` if it exists. Never commit that file.

## Commands

| Command | What it does |
|---|---|
| `npm start` | Starts the API |
| `npm test` | Runs the tests. They need no database |

## Using the API

Every address starts with `/api`, and requests use JSON. Most answers are JSON too; errors and some confirmations, such as `Order completed.`, are plain text.

Log in to get an answer with a `token`, then send it in the `x-auth-token` header:

```
curl -X POST http://localhost:3000/api/login/c \
  -H "Content-Type: application/json" \
  -d '{"email":"ann@example.com","password":"<password>"}'

curl http://localhost:3000/api/orders/me -H "x-auth-token: <token>"
```

New passwords need 8 to 64 characters.

After 5 failed logins to one account from the same address, more attempts get a 429 answer for up to 15 minutes, even with the right password. The `Retry-After` header says how many seconds to wait. There are also limits of 20 failed logins per address and 50 per account. The counts are kept in memory, so a restart clears them, and they only work with a single running process.

Tokens last 12 hours. Registering a customer also returns one, in the `x-auth-token` header of the answer.

### Endpoints

**Access** shows who can call each one. An admin can do everything an employee can. Customer endpoints need a customer account.

| Method and address | Access | What it does |
|---|---|---|
| `POST /login/c` | Everyone | Log in as a customer |
| `POST /login/e` | Everyone | Log in as an employee |
| `POST /users` | Everyone | Register a customer |
| `GET /users/me`, `PUT /users/me` | Customer | Read or update your own profile |
| `GET /users` | Employee | List customers |
| `GET /users/:uid` | Admin | Get one customer |
| `POST /employees` | Admin | Create an employee, always as a cashier |
| `GET /employees`, `GET /employees/:eid` | Admin | List employees, or get one |
| `GET /employees/me`, `PUT /employees/me` | Employee | Read or update your own profile |
| `GET /products`, `GET /products/:id` | Everyone | List products, or get one |
| `POST /products`, `PUT /products/:id` | Employee | Add or edit a product, with an optional `description` |
| `DELETE /products/:id`, `POST /products/:id` | Employee | Delete or restore a product |
| `GET /products/ingredients/:id` | Everyone | List a product's ingredients |
| `POST /products/ingredients/:id` | Employee | Replace a product's ingredients |
| `/flavors` | As for products | The same eight endpoints, for flavors, without descriptions |
| `GET /ingredients`, `GET /ingredients/:id` | Everyone | List ingredients, or get one |
| `POST /ingredients`, `PUT /ingredients/:id` | Employee | Add or edit an ingredient |
| `POST /orders` | Customer | Place an order |
| `GET /orders/me` | Customer | List your own orders |
| `PUT /orders/cancel/:id` | Customer | Cancel your own order while it is open |
| `GET /orders`, `GET /orders/:id` | Employee | List all orders, or get one |
| `PUT /orders/status/:id` | Employee | Set the status to `Open`, `Processed` or `Cancelled` |
| `GET /reviews`, `GET /reviews/:id` | Everyone | List reviews, or get one |
| `GET /reviews/pid/:id`, `GET /reviews/uid/:id` | Everyone | List the reviews of a product, or by a customer |
| `POST /reviews` | Customer | Review a product, with a score from 1 to 5 |
| `GET /stats` | Employee | Get revenue, order counts and items sold |
| `GET /stats/products`, `GET /stats/flavors` | Employee | Count sales by product or by flavor |

Deleted products and flavors are kept and marked inactive, so old orders still show them.

### Product descriptions

Products have a `description`, which is text or `null`. When adding or editing a product, it can have up to 255 characters, not counting spaces around it. In `PUT /products/:id`, leave it out to keep the current one, or send `null` or `""` to remove it.

### Placing an order

```json
{
  "cart": [
    { "pid": 1, "flavors": [], "amount": 2 },
    { "pid": 0, "flavors": [1, 2], "amount": 1 }
  ],
  "ccard": null,
  "del_address": "1 Example Street",
  "phone_number": "555-0100"
}
```

- Product 0 is the custom candy. Its price is the base price plus its flavors.
- `amount` is a whole number from 1 to 100.
- The API calculates every price itself.
- Send `ccard` as `null`: orders are paid in cash on delivery.

### Status codes

| Code | Meaning |
|---|---|
| 200 | It worked |
| 400 | Something in the request is not valid, including the token, or the item to change does not exist |
| 401 | The login expired (`Token expired.`), or this account is not allowed to do that |
| 403 | No token was sent |
| 404 | There is no product, flavor, ingredient or review with that ID |
| 429 | Too many failed logins. Try again later |
| 500 | The API or a database failed |

## Project structure

```
index.js         Starts the app and connects the routes
routes/          Endpoints and validation, one file per topic
middlewares/     Login checks and the general error answer
helpers/         Database connections, tokens, login limits, order checks and prices
models/          The MongoDB review model
config/          Links environment variables to settings
test/            Automated tests
migrations/      Changes for existing MySQL databases
sqlscripts.txt    MySQL tables and starting data
```

## More documentation

[Customer write flow](docs/customer-write-flow.md) follows each customer action from the website to the databases.

## Deployment

The API runs on Heroku without a `Procfile`, because Heroku uses `npm start`. Set the six `CANDY_STORE_*` variables in the app's **Config Vars** before the first deploy, and use a different `CANDY_STORE_JWT_PRIVATE_KEY` for each deployment. Heroku sets `PORT` itself. Run one dyno: the login limits are kept in memory. They also need exactly one proxy in front of the API, as on Heroku, to see the real client address.

```
heroku create <app-name> --remote <remote-name> --buildpack heroku/nodejs
git push <remote-name> <branch>:main
```
