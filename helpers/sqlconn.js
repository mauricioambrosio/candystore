'use strict';

const mysql = require('mysql');
const config = require('config');

// mysql config params for connection pool
const mysqlConfig = {
    host: config.get("mysqlHost"),    
    user: config.get('mysqlUser'),
    password: config.get('mysqlPassword'),
    database: config.get('mysqldb'),
    connectionLimit: 100,
    // the package's default cannot carry emoji
    charset: 'utf8mb4',
    multipleStatements: true
};

// mysql connection pool used throughout the project
const sqlconn = mysql.createPool(mysqlConfig);
sqlconn.getConnection(function(err, connection) {
    if (err) return console.log('Could not connect to MySQL...', err); // not connected!
    console.log('Connected to MySQL...');
    // give the connection back to the pool
    connection.release();
});

module.exports = sqlconn;

