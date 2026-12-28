'use strict';

const express = require('express');
const router = express.Router();
const Joi = require('joi');

const authEmployeeToken = require('../middlewares/authEmployeeToken');
const sqlconn = require('../helpers/sqlconn');
const sendError = require('../helpers/sendError');
const ingredientsExist = require('../helpers/ingredientsExist');

const _ = require('lodash');

// get all products
router.get('/', (req, res) => {
    const query = 'SELECT * FROM Products';

    sqlconn.query(query, function (err, rows, fields) {
        if (err) return sendError(res, 'Unable to get products.', err);
        return res.status(200).send(rows);
    });
});

// get product based on id
router.get('/:id', (req, res) => {
    const pid = req.params.id;

    const query = 'SELECT * FROM Products WHERE pid=' + sqlconn.escape(pid);

    sqlconn.query(query, function (err, rows, fields) {
        if (err) return sendError(res, 'Unable to get product.', err);
        const product = rows[0];
        if (!product) return res.status(404).send('Product with the given ID was not found.');
        res.status(200).send(product);
    });
});

// get ingredients in product based on product id
router.get('/ingredients/:id', (req, res) => {
    const pid = req.params.id;

    const query = 'SELECT *, Products.name as pname FROM Products INNER JOIN Ingredients_Products ON \
    Products.pid = Ingredients_Products.pid INNER JOIN Ingredients ON \
    Ingredients_Products.iid = Ingredients.iid WHERE Products.pid=' + sqlconn.escape(pid);

    sqlconn.query(query, function (err, rows, fields) {
        if (err) return sendError(res, 'Unable to get ingredients.', err);
        const ingredietsInProduct = rows;
        if (!ingredietsInProduct) return res.status(404).send('Ingredients in product with the given ID were not found.');
        res.status(200).send(ingredietsInProduct);
    });
});

// remove existing ingredients and add new ingredients for product
router.post('/ingredients/:id', authEmployeeToken, async (req, res) => {

    // validate body
    const { error } = validateIngredientPost(req.body);
    if (error) return res.status(400).send(error.details[0].message);

    const pid = req.params.id;
    const ingredients = req.body.list

    // query to check if product exist
    let query = 'SELECT * FROM Products WHERE pid=' + sqlconn.escape(pid);

    // stop here if the product does not exist, before anything is changed
    const productExists = await new Promise((resolve, reject) => {
        sqlconn.query(query, (err, rows, fields) => {
            if (err) return reject(err);
            resolve(rows.length > 0);
        });
    });
    if (!productExists) return res.status(400).send('Product does not exist.');

    // check if ingredients exist
    const ingredientsAreValid = await ingredientsExist(ingredients);
    if (!ingredientsAreValid) return res.status(400).send('Invalid ingredients.')

    // get a connection from connection pool
    sqlconn.getConnection((err, connection)=>{
        if (err) return sendError(res, 'Database error.', err);
        // start transaction
        connection.beginTransaction((err)=>{
            if(err){
                connection.rollback(()=>{
                    connection.release();
                });
                return sendError(res, 'Database error.', err);
            }
            else{
                // query to delete existing ingredients in product
                query = 'DELETE FROM Ingredients_Products WHERE pid =' + connection.escape(pid);
                // exectue query
                connection.query(query, (err, rows, fields)=> {
                    if (err) {
                        connection.rollback(() => {
                            connection.release();
                        });
                        return sendError(res, 'Database error.', err);
                    }
                    else {
                        // if no ingredients to add, commit
                        if (ingredients.length < 1) {
                            // commit transaction
                            connection.commit((err) => {
                                if (err) {
                                    return connection.rollback(() => {
                                        connection.release();
                                        sendError(res, 'Database error.', err);
                                    });
                                }
                                connection.release();
                                return res.status(200).send('Ingredients updated.');
                            });
                        } 
                        // if there are ingredients to add
                        else {
                            // query to insert new ingredients
                            query = 'INSERT INTO Ingredients_Products (pid, iid) VALUES ';
                            // add ingredients to query
                            for (let i = 0; i < ingredients.length; i++) {
                                query += '(' + connection.escape(pid) + ',' + connection.escape(ingredients[i]) + ')'

                                if (i === ingredients.length - 1) query += ';';
                                else query += ',';
                            }
                            // execute query
                            connection.query(query, (err, rows, fields) => {
                                if (err) {
                                    connection.rollback(() => {
                                        connection.release();
                                    });
                                    return sendError(res, 'Database error.', err);
                                }
                                // commit transaction
                                connection.commit((err) => {
                                    if (err) {
                                        return connection.rollback(() => {
                                            connection.release();
                                            sendError(res, 'Database error.', err);
                                        });
                                    }
                                    connection.release();
                                    return res.status(200).send('Ingredients updated.');
                                });
                            });
                        }
                    }
                });
            }
        });
    });
});

// restore flavor by changing it's active value to 1
router.post('/:id', authEmployeeToken, (req, res) => {
    const pid = req.params.id;
    // query to check if flavor exist
    let query = 'SELECT * FROM Products WHERE pid=' + sqlconn.escape(pid);

    // execute query
    sqlconn.query(query, (err, rows, fields) => {
        if (err) return sendError(res, 'Unable to update.', err);
        let product = rows[0];
        if (!product) return res.status(400).send('Product does not exist.');
        
        else {
            // update product active value to 1
            query = 'UPDATE Products SET \
                    active = 1 WHERE pid=' + sqlconn.escape(pid);
            // execute query
            sqlconn.query(query, (err, rows, fields) => {
                if (err) return sendError(res, 'Unable to update.', err);

                // query to get updated product
                query = 'SELECT * FROM Products WHERE pid=' + sqlconn.escape(pid);
                
                // execute query
                sqlconn.query(query, function (err, rows, fields) {
                    if (err) return sendError(res, 'Saved but unable to get the updated data.', err);
                    product = rows[0];
                    return res.status(200).send(product);
                });
            })
        }
    }); 
});

// delete product by changing it's active value to 0
router.delete('/:id', authEmployeeToken, (req, res) => {
    const pid = req.params.id;
    // query to check if product exist
    let query = 'SELECT * FROM Products WHERE pid=' + sqlconn.escape(pid);

    // execute query
    sqlconn.query(query, (err, rows, fields) => {
        if (err) return sendError(res, 'Unable to update.', err);
        let product = rows[0];
        if (!product) return res.status(400).send('Product does not exist.');
        
        else {
            // update product active value to 0
            query = 'UPDATE Products SET \
                    active = 0 WHERE pid=' + sqlconn.escape(pid);
            
            // execute query
            sqlconn.query(query, (err, rows, fields) => {
                if (err) return sendError(res, 'Unable to update.', err);

                // query to get updated product
                query = 'SELECT * FROM Products WHERE pid=' + sqlconn.escape(pid);
                
                // execute query
                sqlconn.query(query, function (err, rows, fields) {
                    if (err) return sendError(res, 'Saved but unable to get the updated data.', err);
                    product = rows[0];
                    return res.status(200).send(product);
                });
            })
        }
    });
});


// post product
router.post('/', authEmployeeToken, (req, res) => {
    // validate body
    const { error, value } = validatePost(req.body); 
    if (error) return res.status(400).send(error.details[0].message);

    const product = {
        name: req.body.name,
        price: req.body.price
    }

    // the validator has trimmed the description. Without one, the column's default (NULL) is used
    const hasDescription = Boolean(value.description);

    // query to insert product
    let query = 'INSERT INTO Products (name,price' + (hasDescription ? ',description' : '') + ') \
            VALUES ('+
            sqlconn.escape(product.name) + ',' +
            sqlconn.escape(product.price) +
            (hasDescription ? ',' + sqlconn.escape(value.description) : '') + '); \
            SELECT LAST_INSERT_ID();';

    // execute query
    sqlconn.query(query, function (err, rows, fields) {
        if (err) return sendError(res, 'Unable to insert.', err);
        
        const pid = rows[0].insertId;
        
        // query to get inserted product
        query = 'SELECT * FROM Products WHERE pid = ' + sqlconn.escape(pid);
        // execute query
        sqlconn.query(query, function (err, rows, fields) {
            if (err) return sendError(res, 'Saved but unable to get the updated data.', err);
            const product = rows[0];
            return res.status(200).send(product);
        });
    });
});

router.put('/:id', authEmployeeToken, (req, res) => {
    // validate body
    const { error, value } = validatePut(req.body);
    if (error) return res.status(400).send(error.details[0].message);

    const pid = req.params.id;

    const updatedProduct = _.pick(req.body, ['name', 'price']);

    // query to check if flavor exist
    let query = 'SELECT * FROM Products WHERE pid=' + sqlconn.escape(pid);

    let product;
    // execute query
    sqlconn.query(query, function (err, rows, fields) {
        if (err) return sendError(res, 'Unable to update.', err);
        product = rows[0];
        if (!product) return res.status(400).send('Product does not exist.');
        
        else  {
            // if body does not include a field, it keeps its value in the database (name=name).
            // the value read above may be old by now, and writing it back could undo another edit
            query = 'UPDATE Products SET\
                    name=' + (updatedProduct.name == null ? 'name' : sqlconn.escape(updatedProduct.name)) +
                    ',price=' + (updatedProduct.price == null ? 'price' : sqlconn.escape(updatedProduct.price)) +
                    // null or empty text removes the description
                    (value.description === undefined ? '' : ',description=' + sqlconn.escape(value.description || null)) +
                    ' WHERE pid=' + sqlconn.escape(pid);

            sqlconn.query(query, function (err, rows, fields) {
                if (err) return sendError(res, 'Unable to update.', err);

                // query to get updated product
                query = 'SELECT * FROM Products WHERE pid=' + sqlconn.escape(pid);
                
                sqlconn.query(query, function (err, rows, fields) {
                    if (err) return sendError(res, 'Saved but unable to get the updated data.', err);
                    product = rows[0];
                    return res.status(200).send(product);
                });
            });
        }
    });
});

// ingredient post validator
function validateIngredientPost(ingredients) {
    const schema = {
        list: Joi.array().items(Joi.number()).required()
    }
    return Joi.validate(ingredients, schema);
}

// post validator
function validatePost(product) {
    const schema = {
        name: Joi.string().max(64).required(),
        price: Joi.number(),
        description: Joi.string().trim().max(255).allow(null, "")
    }
    return Joi.validate(product, schema);
}

// put validator
function validatePut(product) {
    const schema = {
        name: Joi.string().max(64).allow(null),
        price: Joi.number().allow(null),
        description: Joi.string().trim().max(255).allow(null, "")
    }
    return Joi.validate(product, schema);
}

module.exports = router;