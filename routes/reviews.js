'use strict';

const express = require('express');
const router = express.Router();
const Joi = require('joi');
const Review = require('../models/review');
const authUserToken = require('../middlewares/authUserToken');
const sqlconn = require('../helpers/sqlconn');
const sendError = require('../helpers/sendError');

const _ = require('lodash');

// get all reviews
router.get('/', async (req, res) => {

    let reviews = await Review.find().sort({ createdAt: -1 });

    for (const i in reviews) {
        reviews[i] = await appendUser(reviews[i]);
    }
    res.status(200).send(reviews);
});

// get review based on id
router.get('/:id', async (req, res) => {

    const rid = req.params.id;

    const reviews = await Review.find({ _id: rid });

    if (!reviews[0]) return res.status(404).send('Review with the given ID was not found.');

    const review = await appendUser(reviews[0]);

    res.status(200).send(review);

});

// get all reviews of a product based on product id
router.get('/pid/:id', async (req, res) => {

    const pid = req.params.id;

    let reviews = await Review.find({ pid: pid }).sort({ createdAt: -1 });

    for (const i in reviews) {
        reviews[i] = await appendUser(reviews[i]);
    }
    res.status(200).send(reviews);
});

// append user info to review
function appendUser(review) {
    return new Promise((resolve, reject) => {
        const fullReview = _.pick(review, ['_id', 'uid', 'pid', 'score', 'text', 'createdAt']);
        const query = 'SELECT firstname, lastname FROM Users WHERE uid=' + sqlconn.escape(fullReview.uid);
        sqlconn.query(query, function (err, rows, fields) {
            if (err) return reject(err);
            // reviews stay in MongoDB when their author is removed from MySQL
            const user = rows[0] || { firstname: 'Deleted', lastname: 'user' };
            fullReview['firstname'] = user.firstname;
            fullReview['lastname'] = user.lastname;
            resolve(fullReview);
        });
    });
}

// get all reviews of a user based on user id
router.get('/uid/:id', async (req, res) => {

    const uid = req.params.id;

    let reviews = await Review.find({ uid: uid }).sort({ createdAt: -1 });

    for (const i in reviews) {
        reviews[i] = await appendUser(reviews[i]);
    }

    res.status(200).send(reviews);

});

// post review
// only authenticated users can post reviews
router.post('/', authUserToken, async (req, res) => {
    // validate post
    const { error } = validatePost(req.body); //result.error
    if (error) return res.status(400).send(error.details[0].message)
    
    const review = new Review({
        uid: req.user.uid,
        pid: req.body.pid,
        score: req.body.score,
        text: req.body.text
    });

    try {
        const savedReview = await review.save();
        return res.status(200).send(savedReview);
    } catch (err) {
        return sendError(res, 'Unable to insert.', err);
    }
});

// post validator
function validatePost(review) {
    const schema = {
        pid: Joi.number().required(),
        score: Joi.number().min(1).max(5).required(),
        text: Joi.string().allow(null, "")
    }
    return Joi.validate(review, schema);
}

/*
router.put('/:id', authEmployeeToken, (req, res)=>{
    
    const { error } = validatePut(req.body); //result.error
    if (error) return res.status(400).send(error.details[0].message);

    const pid = req.params.id;

    updatedProduct=_.pick(req.body,['name','price']);

    query = 'SELECT * FROM Products WHERE pid=' + sqlconn.escape(pid);

    sqlconn.query(query, function (err, rows, fields) {
        product = rows[0];
        if (!product) return res.status(400).send('Product does not exist.');
        else advance();
    });

    async function advance() {
        if(!updatedProduct.name)updatedProduct.name=product.name;
        if(!updatedProduct.price)updatedProduct.name=product.price;
        

        query = 'UPDATE Products SET\
        name='+sqlconn.escape(updatedProduct.name)+
        ',price='+sqlconn.escape(updatedProduct.price)+
        ' WHERE pid='+sqlconn.escape(pid);

        sqlconn.query(query, function (err, rows, fields) {   
        });

        query = 'SELECT * FROM Products WHERE pid=' + sqlconn.escape(pid);
        sqlconn.query(query, function (err, rows, fields) {
            product = rows[0];

            res.status(200).send(product);    
        });
    }
});


function validatePut(product) {
    const schema = {
        name: Joi.string().max(64).required(),
        price: Joi.number()
    }
    return Joi.validate(product, schema);
}
*/

module.exports = router;


