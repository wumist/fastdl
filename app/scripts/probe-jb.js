const path = require('path');
const { probe } = require(path.join(__dirname, '..', 'electron', 'engine', 'engine.js'));
const u = process.argv[2];
probe(u, undefined)
  .then((r) => console.log('OK', JSON.stringify(r)))
  .catch((e) => console.log('ERR', e.message));
