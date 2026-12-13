const { probe, CookieJar } = require('../electron/engine/engine');
const jar = new CookieJar();
const u = 'https://mirror.nju.edu.cn/ubuntu-releases/20.04.6/ubuntu-20.04.6-desktop-amd64.iso';
probe(u, jar).then(r => console.log('OK', JSON.stringify(r))).catch(e => console.log('ERR', e.message));

