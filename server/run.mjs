// Starts the VEIL control server on loopback only (nginx in front). server.js listens on every
// interface; here listen(port, cb) gets host 127.0.0.1 so the API is never reachable around nginx.
import http from 'node:http';
const listen = http.Server.prototype.listen;
http.Server.prototype.listen = function (port, ...rest) {
  if (typeof port === 'number' && (rest.length === 0 || typeof rest[0] === 'function')) {
    return listen.call(this, port, process.env.HOST || '127.0.0.1', ...rest);
  }
  return listen.call(this, port, ...rest);
};
const { start } = await import(new URL('./control/server.js', import.meta.url));
await start();
