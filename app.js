let eventifyConfig = { apiOnline: false, paymentConfigured: false, emailConfigured: false, adminTokenRequired: false };
let adminToken = '';
const originalConfirmBooking = window.confirm;
const originalOpenBooking = window.openBooking;

async function api(path, options = {}) {
  const response = await fetch(path, { ...options, headers: { 'content-type': 'application/json', ...(options.headers || {}) } });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Request failed (${response.status})`);
  return payload;
}
function formData() {
  const counts = {};
  document.querySelectorAll('#bookingModal [data-tier]').forEach(input => { counts[input.dataset.tier] = Math.max(0, Number(input.value) || 0); });
  return { eventId: activeEvent.id, name: $('#buyerName').value.trim(), email: $('#buyerEmail').value.trim(), phone: $('#buyerPhone').value.trim(), tickets: counts };
}
function validateForm(data) {
  if (Object.values(data.tickets).reduce((n, x) => n + x, 0) < 1) throw new Error('Choose at least one ticket.');
  if (data.name.length < 2) throw new Error('Please enter your full name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) throw new Error('Please enter a valid email address.');
  if (data.phone.replace(/\D/g, '').length < 10) throw new Error('Please enter a valid phone number.');
}
function totals(data) {
  const unit = { General: 1, Premium: 2.1, VIP: 3.5 };
  const qty = Object.values(data.tickets).reduce((n, x) => n + x, 0);
  const amount = Object.entries(data.tickets).reduce((n, [tier, count]) => n + Math.round(activeEvent.price * unit[tier]) * count, 0);
  const types = Object.entries(data.tickets).filter(([, count]) => count).map(([tier, count]) => `${count} × ${tier}`).join(', ');
  return { qty, amount, types };
}
function paymentNotice() {
  if (!eventifyConfig.apiOnline) return 'Offline preview: demo bookings are stored in this browser only. Start the Node server for shared server storage.';
  if (!eventifyConfig.paymentConfigured) return 'Razorpay test checkout is safely disabled until matching rzp_test_ key ID and secret are added to .env. Demo booking takes no payment.';
  return 'Razorpay TEST MODE is configured. Payment completes only after the server verifies the callback signature and confirms captured status with Razorpay.';
}
window.openBooking = function (id) {
  activeEvent = EVENTS.find(e => e.id === id);
  const e = activeEvent;
  const available = saved.inventory[e.id] ?? e.left;
  $('#bookingModal').innerHTML = `<div class="modalhead"><div><div class="eyebrow">${niceDate(e.date)} · ${e.city}</div><h2>${esc(e.name)}</h2><p class="muted">Choose your tickets</p></div><button class="close" data-close="bookingOverlay">×</button></div><div class="tiers">${[['General',1,0],['Premium',2.1,Math.round(e.price*.8)],['VIP',3.5,Math.round(e.price*2.2)]].map(([n,m])=>`<label class="tier"><span><b>${n}</b><small>${n==='General'?'Standard entry':n==='Premium'?'Priority entry + a little extra':'Best views + VIP lounge access'}</small></span><span class="tier-right"><span class="tier-price">${money(Math.round(e.price*m))}</span><input type="number" min="0" max="${Math.min(10,available)}" value="0" data-tier="${n}" aria-label="${n} tickets"></span></label>`).join('')}</div><div class="formgrid"><label>Full name<input id="buyerName" autocomplete="name" placeholder="Your name"></label><label>Email address<input id="buyerEmail" autocomplete="email" type="email" placeholder="you@example.com"></label><label>Phone number<input id="buyerPhone" autocomplete="tel" type="tel" placeholder="+91 98765 43210"></label><div class="notice payment-state" id="integrationState">${esc(paymentNotice())}</div></div><div class="summary"><span id="totalLabel">Select tickets</span><strong id="total">₹0</strong></div><div class="payment-choice"><button class="secondary" id="confirmBooking">Confirm demo booking</button><button class="primary" id="payRazorpay" ${eventifyConfig.paymentConfigured ? '' : 'disabled'} style="${eventifyConfig.paymentConfigured ? '' : 'opacity:.48;cursor:not-allowed'}">Pay with Razorpay TEST</button></div><p class="muted" style="font-size:11px">Demo booking is not a paid ticket. Real checkout is available only with verified test credentials.</p>`;
  $('#bookingOverlay').classList.add('open');
  $('#bookingModal').querySelectorAll('[data-tier]').forEach(input => input.addEventListener('input', updateTotal));
  $('#confirmBooking').onclick = window.confirm;
  $('#payRazorpay').onclick = payRazorpay;
  updateTotal();
};
window.updateTotal = function () {
  const d = formData(), { qty, amount } = totals(d);
  $('#total').textContent = money(amount);
  $('#totalLabel').textContent = qty ? `${qty} ticket${qty === 1 ? '' : 's'} selected` : 'Select tickets';
  $('#confirmBooking').disabled = !qty;
  if ($('#payRazorpay')) $('#payRazorpay').disabled = !qty || !eventifyConfig.paymentConfigured;
};
function localizeServerBooking(b) {
  const e = EVENTS.find(event => event.id === b.eventId);
  return { id: b.id, eventId: b.eventId, event: b.event, city: e.city, date: e.date, time: e.time, venue: e.venue, name: b.name, email: b.email, phone: b.phone, types: b.tickets.map(t => `${t.count} × ${t.tier}`).join(', '), qty: b.qty, total: b.amount / 100, paymentStatus: b.paymentStatus, emailStatus: b.emailStatus, created: b.created };
}
function confirmationMarkup(b, emailStatus, paymentStatus) {
  const e = EVENTS.find(event => event.id === b.eventId);
  const emailMessage = emailStatus === 'sent' ? 'Confirmation email sent through Resend.' : emailStatus === 'failed' ? 'Booking is saved, but Resend reported an email error. Check server logs and credentials.' : 'No confirmation email was sent. Configure Resend to enable email delivery.';
  const paymentMessage = paymentStatus === 'demo' ? 'Demo booking only · no payment was taken.' : 'Razorpay TEST MODE · payment signature and captured status verified by server.';
  $('#bookingModal').innerHTML = `<div class="success"><div class="success-icon">✦</div><div class="eyebrow">BOOKING SAVED</div><h2>You’re on the list, ${esc(b.name.split(' ')[0])}.</h2><p class="muted">${esc(paymentMessage)} ${esc(emailMessage)}</p><div class="booking-id">${esc(b.id)}</div><div class="ticket"><strong>${esc(e.name)}</strong><div class="ticketline"><span>${niceDate(e.date)} · ${e.time}</span><span>${b.qty} ticket${b.qty>1?'s':''}</span></div><div class="ticketline"><span>${esc(e.venue)}, ${e.city}</span><span>${money(b.amount / 100)}</span></div><div class="ticketline"><span>${esc(b.tickets.map(t=>`${t.count} × ${t.tier}`).join(', '))}</span><span>${paymentStatus==='demo'?'DEMO':'TEST PAID'}</span></div></div><button class="primary" id="doneBtn" style="width:100%">Lovely. See you there.</button></div>`;
  $('#doneBtn').onclick = () => close('bookingOverlay');
  showToast(paymentStatus === 'paid' ? 'Test payment verified · booking saved' : 'Demo booking saved · no payment');
}
window.confirm = async function () {
  const data = formData();
  try { validateForm(data); } catch (error) { showToast(error.message); return; }
  const button = $('#confirmBooking'); button.disabled = true; button.textContent = 'Saving…';
  try {
    if (eventifyConfig.apiOnline) {
      const result = await api('/api/bookings/demo', { method: 'POST', body: JSON.stringify(data) });
      const local = localizeServerBooking(result.booking);
      saved.bookings.unshift(local); saved.inventory[local.eventId] = Math.max(0, (saved.inventory[local.eventId] ?? activeEvent.left) - local.qty); persist();
      confirmationMarkup(result.booking, result.email, 'demo'); render();
    } else {
      const result = originalConfirmBooking();
      if (result?.catch) await result;
    }
  } catch (error) { showToast(error.message); button.disabled = false; button.textContent = 'Confirm demo booking'; }
};
async function loadCheckoutScript() {
  if (window.Razorpay) return;
  await new Promise((resolve, reject) => {
    const script = document.createElement('script'); script.src = 'https://checkout.razorpay.com/v1/checkout.js'; script.onload = resolve; script.onerror = () => reject(new Error('Razorpay Checkout script could not be loaded.')); document.head.append(script);
  });
}
async function payRazorpay() {
  const data = formData();
  try { validateForm(data); } catch (error) { showToast(error.message); return; }
  const button = $('#payRazorpay'); button.disabled = true; button.textContent = 'Creating test order…';
  try {
    const order = await api('/api/payments/order', { method: 'POST', body: JSON.stringify(data) });
    await loadCheckoutScript();
    const checkout = new Razorpay({ key: order.keyId, amount: order.amount, currency: order.currency, order_id: order.orderId, name: 'EVENTIFY', description: activeEvent.name + ' · TEST MODE', prefill: { name: data.name, email: data.email, contact: data.phone }, theme: { color: '#6575ff' }, modal: { ondismiss: () => { button.disabled = false; button.textContent = 'Pay with Razorpay TEST'; } }, handler: async response => {
      button.textContent = 'Verifying with server…';
      try {
        const verified = await api('/api/payments/verify', { method: 'POST', body: JSON.stringify({ order_id: response.razorpay_order_id, payment_id: response.razorpay_payment_id, signature: response.razorpay_signature }) });
        const local = localizeServerBooking(verified.booking); saved.bookings.unshift(local); saved.inventory[local.eventId] = Math.max(0, (saved.inventory[local.eventId] ?? activeEvent.left) - local.qty); persist();
        confirmationMarkup(verified.booking, verified.email, 'paid'); render();
      } catch (error) { showToast('Payment not confirmed by server: ' + error.message); button.disabled = false; button.textContent = 'Retry verification'; }
    } });
    button.disabled = false; button.textContent = 'Pay with Razorpay TEST'; checkout.on('payment.failed', response => showToast('Razorpay reports payment failed. No booking was recorded. ' + (response.error?.description || ''))); checkout.open();
  } catch (error) { showToast(error.message); button.disabled = false; button.textContent = 'Pay with Razorpay TEST'; }
}
async function refreshAdmin() {
  const container = $('#adminContent');
  try {
    const headers = adminToken ? { authorization: `Bearer ${adminToken}` } : {};
    const data = await api('/api/admin/stats', { headers });
    container.innerHTML = `<button class="secondary admin-refresh" id="refreshAdmin">Refresh dashboard ↻</button><div class="adminstats"><div class="adminstat"><small>Total bookings</small><strong>${data.totalBookings}</strong></div><div class="adminstat"><small>Tickets sold · verified test payments</small><strong>${data.ticketsSold}</strong></div><div class="adminstat"><small>Verified test revenue</small><strong>${money(data.revenuePaise / 100)}</strong></div><div class="adminstat"><small>Remaining inventory</small><strong>${data.remainingInventory.toLocaleString('en-IN')}</strong></div></div><p class="muted">${data.demoBookings} demo booking(s) · ${data.emailSent} email(s) sent by Resend · Revenue counts verified test-mode payments only.</p><h3>Inventory by event</h3><div style="overflow:auto"><table class="admin-table"><thead><tr><th>Event</th><th>Available</th></tr></thead><tbody>${data.events.map(e=>`<tr><td>${esc(e.name)}</td><td>${e.available}</td></tr>`).join('')}</tbody></table></div><h3>Recent bookings</h3><div style="overflow:auto"><table class="admin-table"><thead><tr><th>Booking</th><th>Event</th><th>Tickets</th><th>Amount</th><th>Payment</th><th>Email</th></tr></thead><tbody>${data.bookings.length?data.bookings.slice(0,12).map(b=>`<tr><td>${esc(b.id)}</td><td>${esc(b.event)}</td><td>${b.qty}</td><td>${money(b.amount/100)}</td><td><span class="status-pill ${b.paymentStatus==='paid'?'paid':'demo'}">${b.paymentStatus==='paid'?'TEST PAID':'DEMO · UNPAID'}</span></td><td>${esc(b.emailStatus)}</td></tr>`).join(''):'<tr><td colspan="6" class="muted">No bookings yet.</td></tr>'}</tbody></table></div>`;
    $('#refreshAdmin').onclick = refreshAdmin;
  } catch (error) {
    if (error.message === 'Admin token required') container.innerHTML = `<p class="muted">This dashboard requires the private EVENTIFY_ADMIN_TOKEN set in the server environment.</p><form class="admin-lock" id="adminLogin"><input id="adminPassword" type="password" autocomplete="current-password" placeholder="Admin token" required><button class="primary">Unlock dashboard</button></form><p class="muted" id="adminError"></p>`;
    else container.innerHTML = `<div class="notice">${esc(error.message)}. Make sure the EVENTIFY Node server is running.</div><button class="secondary" id="refreshAdmin">Try again</button>`;
    const form = $('#adminLogin'); if (form) form.onsubmit = async event => { event.preventDefault(); adminToken = $('#adminPassword').value; try { await refreshAdmin(); } catch {} };
    const retry = $('#refreshAdmin'); if (retry) retry.onclick = refreshAdmin;
  }
}
$('#adminOpen').onclick = () => { $('#adminOverlay').classList.add('open'); refreshAdmin(); };
async function initializeBackend() {
  try {
    const config = await api('/api/config'); eventifyConfig = { ...eventifyConfig, ...config, apiOnline: true };
    const legacy = saved.bookings.filter(b => !b.paymentStatus && b.eventId && b.id);
    for (const b of legacy) {
      const tickets = {}; for (const match of String(b.types || '').matchAll(/(\d+)\s*×\s*(General|Premium|VIP)/g)) tickets[match[2]] = Number(match[1]);
      if (!Object.keys(tickets).length && Number(b.qty) > 0) tickets.General = Number(b.qty);
      try { await api('/api/bookings/migrate', { method: 'POST', body: JSON.stringify({ id: b.id, eventId: b.eventId, name: b.name, email: b.email, phone: b.phone, tickets, created: b.created }) }); b.paymentStatus = 'demo'; b.emailStatus = 'not_sent_legacy'; }
      catch (error) { console.warn('Legacy booking migration skipped:', error.message); }
    }
    if (legacy.length) persist();
    const stock = await api('/api/inventory'); saved.inventory = { ...saved.inventory, ...stock.inventory }; persist(); render();
  } catch { eventifyConfig.apiOnline = false; }
}
initializeBackend();
