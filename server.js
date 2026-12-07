const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const ROOT = __dirname;
loadEnv(path.join(ROOT, '.env'));
const PORT = Number(process.env.PORT || 8000);
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = process.env.EVENTIFY_DATA_DIR || path.join(ROOT, 'data');
const DB_PATH = path.join(DATA_DIR, 'eventify.json');
const EVENTS = [
  ['e1', 'Sunburn Arena: Neon Nights', 284], ['e2', 'India Design Futures 2026', 156],
  ['e3', 'The Gallery After Dark', 72], ['e4', 'The Great Indian Food Social', 410],
  ['e5', 'Vir Das: Mind Fool Tour', 93], ['e6', 'ISL: Bengaluru FC vs Mumbai City', 621],
  ['e7', 'Echoes of the Coast', 132], ['e8', 'NH7 Weekender: Pune', 805],
  ['e9', 'India Startup Summit', 242], ['e10', 'Chennai Art Book Fair', 365],
  ['e11', 'Mumbai City FC: Derby Night', 198], ['e12', 'A Little Laugh, A Lot of Love', 39]
].map(([id, name, available]) => ({ id, name, available }));
const BASE_PRICE = { e1: 1499, e2: 899, e3: 599, e4: 399, e5: 999, e6: 499, e7: 1299, e8: 2499, e9: 1199, e10: 249, e11: 699, e12: 449 };
const MULTIPLIER = { General: 1, Premium: 2.1, VIP: 3.5 };
const TEST_KEY = (process.env.RAZORPAY_KEY_ID || '').startsWith('rzp_test_');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml' };

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (match && !match[1].startsWith('#') && process.env[match[1]] === undefined) process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}
function freshDb() {
  return { inventory: Object.fromEntries(EVENTS.map(e => [e.id, e.available])), bookings: [], orders: {} };
}
function dbRead() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_PATH)) return freshDb();
  try { return { ...freshDb(), ...JSON.parse(fs.readFileSync(DB_PATH, 'utf8')) }; }
  catch { throw new Error('Booking database is invalid; back up and repair data/eventify.json.'); }
}
let db = dbRead();
function dbWrite() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DB_PATH + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, DB_PATH);
}
function sweepOrders() {
  const now = Date.now(); let dirty = false;
  for (const [id, order] of Object.entries(db.orders)) if (now - order.created > 30 * 60 * 1000) { delete db.orders[id]; dirty = true; }
  if (dirty) dbWrite();
}
function reserved(eventId) {
  return Object.values(db.orders).filter(o => o.eventId === eventId).reduce((sum, o) => sum + o.quantity, 0);
}
function send(res, status, body, headers = {}) {
  const data = typeof body === 'string' ? body : JSON.stringify(body);
  res.writeHead(status, { 'content-type': typeof body === 'string' ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers });
  res.end(data);
}
function bodyJson(req) {
  return new Promise((resolve, reject) => {
    let text = '';
    req.on('data', chunk => { text += chunk; if (text.length > 32_000) reject(Object.assign(new Error('Request too large'), { status: 413 })); });
    req.on('end', () => { try { resolve(JSON.parse(text || '{}')); } catch { reject(Object.assign(new Error('Invalid JSON'), { status: 400 })); } });
    req.on('error', reject);
  });
}
function validateBooking(input) {
  const event = EVENTS.find(e => e.id === input.eventId);
  if (!event) throw Object.assign(new Error('Unknown event'), { status: 400 });
  const name = String(input.name || '').trim();
  const email = String(input.email || '').trim();
  const phone = String(input.phone || '').trim();
  if (name.length < 2 || name.length > 120) throw Object.assign(new Error('Enter a valid name'), { status: 400 });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) throw Object.assign(new Error('Enter a valid email'), { status: 400 });
  if (phone.replace(/\D/g, '').length < 10 || phone.length > 30) throw Object.assign(new Error('Enter a valid phone number'), { status: 400 });
  const tickets = Object.entries(input.tickets || {}).filter(([, n]) => Number(n) > 0).map(([tier, count]) => {
    if (!MULTIPLIER[tier] || !Number.isInteger(Number(count)) || Number(count) < 1 || Number(count) > 10) throw Object.assign(new Error('Invalid ticket selection'), { status: 400 });
    return { tier, count: Number(count), price: Math.round(BASE_PRICE[event.id] * MULTIPLIER[tier]) };
  });
  const quantity = tickets.reduce((sum, t) => sum + t.count, 0);
  if (!quantity || quantity > 10) throw Object.assign(new Error('Choose between 1 and 10 tickets'), { status: 400 });
  if (quantity + reserved(event.id) > db.inventory[event.id]) throw Object.assign(new Error('Not enough tickets are available'), { status: 409 });
  return { event, name, email, phone, tickets, quantity, amount: tickets.reduce((sum, t) => sum + t.price * t.count, 0) * 100 };
}
function makeId() { return 'EVT-' + Date.now().toString(36).toUpperCase() + '-' + crypto.randomBytes(3).toString('hex').toUpperCase(); }
async function emailConfirmation(booking) {
  if (!process.env.RESEND_API_KEY || !process.env.RESEND_FROM_EMAIL) return { status: 'not_configured' };
  const event = EVENTS.find(e => e.id === booking.eventId);
  const lines = booking.tickets.map(t => `${t.count} × ${t.tier}`).join(', ');
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST', headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: process.env.RESEND_FROM_EMAIL, to: [booking.email], subject: `Your EVENTIFY booking ${booking.id}`, text: `Hi ${booking.name},\n\nYour booking is confirmed.\n\n${event.name}\n${lines}\nBooking ID: ${booking.id}\nTotal: ₹${(booking.amount / 100).toFixed(2)}\nPayment: ${booking.paymentStatus === 'paid' ? 'Paid in Razorpay test mode' : 'Demo booking; no payment taken'}\n\nKeep this email as your booking confirmation.` })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) return { status: 'failed', error: result.message || `Resend returned ${response.status}` };
    return { status: 'sent', id: result.id || null };
  } catch (err) { return { status: 'failed', error: err.message }; }
}
async function saveBooking(valid, paymentStatus, paymentId = null) {
  const event = valid.event;
  const booking = { id: makeId(), eventId: event.id, event: event.name, name: valid.name, email: valid.email, phone: valid.phone, tickets: valid.tickets, qty: valid.quantity, amount: valid.amount, paymentStatus, paymentId, created: new Date().toISOString(), emailStatus: 'pending' };
  db.inventory[event.id] -= valid.quantity;
  db.bookings.unshift(booking);
  dbWrite();
  const email = await emailConfirmation(booking);
  booking.emailStatus = email.status;
  if (email.status === 'failed') booking.emailError = email.error;
  dbWrite();
  return booking;
}
function metrics() {
  const paid = db.bookings.filter(b => b.paymentStatus === 'paid');
  return { totalBookings: db.bookings.length, ticketsSold: paid.reduce((s, b) => s + b.qty, 0), revenuePaise: paid.reduce((s, b) => s + b.amount, 0), remainingInventory: Object.entries(db.inventory).reduce((s, [id, n]) => s + n - reserved(id), 0), demoBookings: db.bookings.filter(b => b.paymentStatus === 'demo').length, emailSent: db.bookings.filter(b => b.emailStatus === 'sent').length, events: EVENTS.map(e => ({ ...e, available: db.inventory[e.id] - reserved(e.id) })), bookings: db.bookings.map(({ phone, ...b }) => b) };
}
function authorized(req) {
  const expected = process.env.EVENTIFY_ADMIN_TOKEN;
  if (!expected) return true;
  const supplied = req.headers.authorization?.replace(/^Bearer\s+/i, '') || '';
  const a = Buffer.from(supplied); const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
async function razorpay(pathname, body) {
  const auth = Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64');
  const response = await fetch(`https://api.razorpay.com/v1${pathname}`, { method: 'POST', headers: { authorization: `Basic ${auth}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(result.error?.description || 'Razorpay request failed'), { status: 502 });
  return result;
}
async function route(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (req.method === 'GET' && url.pathname === '/api/health') return send(res, 200, { ok: true, port: PORT });
  sweepOrders();
  if (req.method === 'GET' && url.pathname === '/api/config') return send(res, 200, { paymentConfigured: Boolean(TEST_KEY && process.env.RAZORPAY_KEY_SECRET), razorpayKeyId: TEST_KEY ? process.env.RAZORPAY_KEY_ID : null, emailConfigured: Boolean(process.env.RESEND_API_KEY && process.env.RESEND_FROM_EMAIL), adminTokenRequired: Boolean(process.env.EVENTIFY_ADMIN_TOKEN) });
  if (req.method === 'GET' && url.pathname === '/api/inventory') return send(res, 200, { inventory: Object.fromEntries(Object.entries(db.inventory).map(([id, n]) => [id, n - reserved(id)])) });
  if (req.method === 'GET' && url.pathname === '/api/admin/stats') {
    if (!authorized(req)) return send(res, 401, { error: 'Admin token required' });
    return send(res, 200, metrics());
  }
  if (req.method === 'POST' && url.pathname === '/api/bookings/demo') {
    const input = await bodyJson(req); const valid = validateBooking(input);
    const booking = await saveBooking(valid, 'demo');
    return send(res, 201, { booking, payment: 'demo_no_payment', email: booking.emailStatus });
  }
  if (req.method === 'POST' && url.pathname === '/api/bookings/migrate') {
    const input = await bodyJson(req);
    if (typeof input.id !== 'string' || !/^EVT-[A-Z0-9-]{6,64}$/.test(input.id)) return send(res, 400, { error: 'Invalid legacy booking ID.' });
    const previous = db.bookings.find(b => b.id === input.id);
    if (previous) return send(res, 200, { booking: previous, duplicate: true });
    const valid = validateBooking(input);
    const booking = { id: input.id, eventId: valid.event.id, event: valid.event.name, name: valid.name, email: valid.email, phone: valid.phone, tickets: valid.tickets, qty: valid.quantity, amount: valid.amount, paymentStatus: 'demo', paymentId: null, created: input.created || new Date().toISOString(), emailStatus: 'not_sent_legacy' };
    db.inventory[valid.event.id] -= valid.quantity; db.bookings.unshift(booking); dbWrite();
    return send(res, 201, { booking, payment: 'legacy_demo_no_payment' });
  }
  if (req.method === 'POST' && url.pathname === '/api/payments/order') {
    if (!TEST_KEY || !process.env.RAZORPAY_KEY_SECRET) return send(res, 503, { error: 'Razorpay TEST MODE is not configured. Add a test key ID beginning rzp_test_ and its matching secret to .env.' });
    const input = await bodyJson(req); const valid = validateBooking(input);
    const draft = 'draft_' + crypto.randomBytes(12).toString('hex');
    db.orders[draft] = { eventId: valid.event.id, quantity: valid.quantity, created: Date.now() }; dbWrite();
    let order;
    try { order = await razorpay('/orders', { amount: valid.amount, currency: 'INR', receipt: `eventify_${crypto.randomBytes(8).toString('hex')}`, notes: { eventId: valid.event.id, name: valid.name, email: valid.email } }); }
    catch (err) { delete db.orders[draft]; dbWrite(); throw err; }
    delete db.orders[draft];
    db.orders[order.id] = { id: order.id, eventId: valid.event.id, name: valid.name, email: valid.email, phone: valid.phone, tickets: valid.tickets, quantity: valid.quantity, amount: valid.amount, created: Date.now() }; dbWrite();
    return send(res, 201, { orderId: order.id, amount: order.amount, currency: order.currency, keyId: process.env.RAZORPAY_KEY_ID });
  }
  if (req.method === 'POST' && url.pathname === '/api/payments/verify') {
    if (!TEST_KEY || !process.env.RAZORPAY_KEY_SECRET) return send(res, 503, { error: 'Razorpay TEST MODE is not configured.' });
    const input = await bodyJson(req); const pending = db.orders[input.order_id];
    if (!pending) return send(res, 404, { error: 'Payment order not found or already completed.' });
    const expected = crypto.createHmac('sha256', process.env.RAZORPAY_KEY_SECRET).update(`${input.order_id}|${input.payment_id}`).digest();
    let received; try { received = Buffer.from(String(input.signature || ''), 'hex'); } catch { received = Buffer.alloc(0); }
    if (received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) return send(res, 400, { error: 'Payment signature verification failed.' });
    if (!input.payment_id) return send(res, 400, { error: 'Missing payment ID.' });
    const valid = { event: EVENTS.find(e => e.id === pending.eventId), name: pending.name, email: pending.email, phone: pending.phone, tickets: pending.tickets, quantity: pending.quantity, amount: pending.amount };
    if (!valid.event) return send(res, 400, { error: 'Unknown event' });
    if (valid.quantity > db.inventory[valid.event.id]) return send(res, 409, { error: 'Inventory changed before payment completed. Contact support with your payment ID.' });
    const paymentAuth = Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64');
    const checkResponse = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(input.payment_id)}`, { headers: { authorization: `Basic ${paymentAuth}` } });
    const payment = await checkResponse.json().catch(() => ({}));
    if (!checkResponse.ok || payment.order_id !== input.order_id || payment.amount !== pending.amount || payment.currency !== 'INR' || payment.status !== 'captured') return send(res, 400, { error: 'Razorpay did not confirm a captured payment for this order.' });
    const booking = await saveBooking(valid, 'paid', input.payment_id);
    delete db.orders[input.order_id]; dbWrite();
    return send(res, 201, { booking, payment: 'signature_verified_test_mode', email: booking.emailStatus });
  }
  if (req.method === 'GET' && url.pathname.startsWith('/api/')) return send(res, 404, { error: 'Not found' });
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
  let file = path.resolve(ROOT, '.' + decodeURIComponent(url.pathname));
  if (url.pathname === '/') file = path.join(ROOT, 'index.html');
  if (!file.startsWith(ROOT + path.sep) && file !== path.join(ROOT, 'index.html')) return send(res, 403, 'Forbidden');
  fs.readFile(file, (err, contents) => {
    if (err) return send(res, 404, 'Not found');
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'x-content-type-options': 'nosniff' });
    if (req.method === 'HEAD') return res.end();
    res.end(contents);
  });
}
http.createServer((req, res) => {
  route(req, res).catch(err => send(res, err.status || 500, { error: err.message || 'Server error' }));
}).listen(PORT, HOST, () => console.log(`EVENTIFY server listening on ${HOST}:${PORT}`));
