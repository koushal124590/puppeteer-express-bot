const https = require('https');

const data = JSON.stringify({ test: true });

const options = {
  hostname: 'remote-13595-default-rtdb.firebaseio.com',
  port: 443,
  path: '/rooms/test.json',
  method: 'PUT',
  headers: {
    'Content-Type': 'application/json',
    'Content-Length': data.length
  }
};

const req = https.request(options, res => {
  let resData = '';
  res.on('data', d => { resData += d; });
  res.on('end', () => {
    console.log(`Status Code: ${res.statusCode}`);
    console.log(`Response: ${resData}`);
  });
});

req.on('error', error => {
  console.error(error);
});

req.write(data);
req.end();
