'use strict';

const mongoose = require('mongoose');
const config = require('config');

// do not create collections on startup (mongoose 6+ does by default)
mongoose.set('autoCreate', false);

// mongodb connection used throughout the project
mongoose.connect(config.get('mongodb'))
        .then(function(){
            console.log('Connected to MongoDB...');
        })
        .catch(function(err){
            console.log('Could not connect to MongoDB...', err);
        });
module.exports = mongoose;
