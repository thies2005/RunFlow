// Local TLS termination and disposable mail sink for the training-week QA scripts.
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const { SMTPServer } = require('smtp-server');
const host = '127.0.0.1';
const tls = { key: fs.readFileSync('/tmp/week/key'), cert: fs.readFileSync('/tmp/week/cert') };
https.createServer(tls, (request, response) => {
    if (request.headers.host !== host + ':3449') return response.writeHead(403).end();
    const upstream = http.request({
        host, port: 3419, path: request.url, method: request.method,
        headers: { ...request.headers, 'x-forwarded-proto': 'https', 'x-forwarded-host': request.headers.host },
    }, result => {
        response.writeHead(result.statusCode, result.headers);
        result.pipe(response);
    });
    upstream.on('error', () => response.writeHead(502).end());
    request.pipe(upstream);
}).listen(3449, host);

new SMTPServer({
    disabledCommands: ['STARTTLS'],
    allowInsecureAuth: true,
    onAuth(_auth, _session, callback) { callback(null, { user: 'local' }); },
    onData(stream, _session, callback) {
        stream.on('end', () => callback());
        stream.resume();
    },
}).listen(2549, host);
