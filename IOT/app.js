/* ========================================
   ESP32 QR Payment - Application Logic (SePay)
   ======================================== */

// ============================================================
// CONFIG
// ============================================================
const DEFAULT_CONFIG = {
  bankCode: 'MB',
  accountNumber: '',
  accountName: '',
  defaultAmount: 20000,
  description: 'Thanh toan dich vu',
  relayDuration: 4500,
  firebaseUrl: '',
  firebaseApiKey: '',
  sepayApiKey: '',
  sepayAccountNumber: '',
  autoCheckInterval: 15,
};

let config = { ...DEFAULT_CONFIG };
let firebaseApp = null;
let database = null;
let relayRef = null;
let historyRef = null;
let incomingRef = null;
let countdownInterval = null;
let autoCheckInterval = null;
let processedTransactions = new Set();
let currentOrderCode = '';

const BANK_BINS = {
  'MB': '970422', 'VCB': '970436', 'TCB': '970407', 'ACB': '970416',
  'BIDV': '970418', 'VPB': '970432', 'TPB': '970423', 'STB': '970403',
  'MSB': '970426', 'VIB': '970441', 'SHB': '970443', 'EIB': '970431',
  'OCB': '970448', 'HDB': '970437', 'NAB': '970428', 'ICB': '970415',
};

const BANK_NAMES = {
  'MB': 'MB Bank', 'VCB': 'Vietcombank', 'TCB': 'Techcombank', 'ACB': 'ACB',
  'BIDV': 'BIDV', 'VPB': 'VPBank', 'TPB': 'TPBank', 'STB': 'Sacombank',
  'MSB': 'MSB', 'VIB': 'VIB', 'SHB': 'SHB', 'EIB': 'Eximbank',
  'OCB': 'OCB', 'HDB': 'HDBank', 'NAB': 'Nam A Bank', 'ICB': 'Vietinbank',
};

// ============================================================
// INITIALIZATION
// ============================================================
document.addEventListener('DOMContentLoaded', () => {
  loadConfig();
  initFirebase();
  generateQRCode();
  generateOrderCode();
});

function loadConfig() {
  const saved = localStorage.getItem('relay_qr_config');
  if (saved) {
    try { config = { ...DEFAULT_CONFIG, ...JSON.parse(saved) }; }
    catch (e) { console.warn('Config load error:', e); }
  }
  applyConfigToForm();
}

function applyConfigToForm() {
  const el = (id) => document.getElementById(id);
  if (!el('cfg-bank')) return;

  el('cfg-bank').value        = config.bankCode || 'MB';
  el('cfg-account').value     = config.accountNumber || '';
  el('cfg-name').value        = config.accountName || '';
  el('cfg-amount').value      = config.defaultAmount || 20000;
  el('cfg-description').value = config.description || '';
  el('cfg-fb-url').value      = config.firebaseUrl || '';
  el('cfg-fb-key').value      = config.firebaseApiKey || '';
  el('cfg-sepay-key').value   = config.sepayApiKey || '';
  el('cfg-sepay-account').value = config.sepayAccountNumber || '';
  el('payer-amount').value    = config.defaultAmount || 20000;

  el('display-bank').textContent    = BANK_NAMES[config.bankCode] || '---';
  el('display-account').textContent = config.accountNumber || '---';
  el('display-name').textContent    = config.accountName || '---';
  el('qr-amount').textContent       = formatCurrency(config.defaultAmount) + ' d';
}

function saveConfig(e) {
  if (e) e.preventDefault();
  const val = (id) => document.getElementById(id).value;

  config.bankCode            = val('cfg-bank');
  config.accountNumber       = val('cfg-account');
  config.accountName         = val('cfg-name');
  config.defaultAmount       = parseInt(val('cfg-amount')) || 20000;
  config.description         = val('cfg-description');
  config.firebaseUrl         = val('cfg-fb-url');
  config.firebaseApiKey      = val('cfg-fb-key');
  config.sepayApiKey         = val('cfg-sepay-key');
  config.sepayAccountNumber  = val('cfg-sepay-account');

  localStorage.setItem('relay_qr_config', JSON.stringify(config));
  showToast('Da luu cau hinh!', 'success');

  applyConfigToForm();
  initFirebase();
  generateQRCode();
  generateOrderCode();
  startAutoCheck();
}

// ============================================================
// FIREBASE
// ============================================================
function initFirebase() {
  if (!config.firebaseUrl || !config.firebaseApiKey) return;

  try {
    if (firebaseApp) { try { firebaseApp.delete(); } catch(e) {} }

    firebaseApp = firebase.initializeApp({
      apiKey: config.firebaseApiKey,
      databaseURL: config.firebaseUrl,
    }, 'relayApp_' + Date.now());

    database   = firebase.database(firebaseApp);
    relayRef   = database.ref('relay');
    historyRef = database.ref('paymentHistory');
    incomingRef = database.ref('incoming_transactions');

    relayRef.on('value', (snap) => {
      const data = snap.val() || {};
      updateRelayUI(data);
      if (data.status && data.endTime) startCountdown(data.endTime, data.startTime);
      else stopCountdown();
    });

    historyRef.orderByChild('timestamp').limitToLast(50).on('value', (snap) => {
      renderHistory(snap.val());
    });

    incomingRef.on('child_added', (snap) => {
      const txnKey = snap.key;
      if (!processedTransactions.has(txnKey)) {
        processIncomingTransaction(snap.val(), txnKey);
      }
    });

    database.ref('config').update({
      bankCode: config.bankCode,
      accountNumber: config.accountNumber,
      accountName: config.accountName,
      defaultAmount: config.defaultAmount,
      description: config.description,
      relayDuration: config.relayDuration,
    });

    showToast('Da ket noi Firebase!', 'success');
    startAutoCheck();

  } catch (err) {
    showToast('Loi Firebase: ' + err.message, 'error');
  }
}

// ============================================================
// SEPAY AUTO-CHECK
// ============================================================
function startAutoCheck() {
  stopAutoCheck();

  if (!config.sepayApiKey) {
    updateAutoCheckStatus('Chua cau hinh SePay API Token');
    return;
  }

  updateAutoCheckStatus('Dang theo doi giao dich qua SePay...');

  // Check immediately, then every N seconds
  checkSepayTransactions();
  autoCheckInterval = setInterval(checkSepayTransactions, (config.autoCheckInterval || 15) * 1000);
}

function stopAutoCheck() {
  if (autoCheckInterval) {
    clearInterval(autoCheckInterval);
    autoCheckInterval = null;
  }
}

async function checkSepayTransactions() {
  if (!config.sepayApiKey) return;

  try {
    // SePay User API - list recent transactions
    // account_number filter to only get transactions for our bank account
    const accountParam = config.sepayAccountNumber
      ? `&account_number=${config.sepayAccountNumber}`
      : '';

    const url = `https://my.sepay.vn/userapi/transactions/list?limit=20${accountParam}`;

    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${config.sepayApiKey}`,
        'Content-Type': 'application/json',
      },
    });

    if (!response.ok) {
      throw new Error('HTTP ' + response.status);
    }

    const data = await response.json();

    // SePay returns { messages: { success: true }, transactions: [...] }
    const transactions = data.transactions || [];
    updateAutoCheckStatus('SePay: kiem tra ' + transactions.length + ' giao dich');

    for (const txn of transactions) {
      const txnId = String(txn.id);
      if (processedTransactions.has(txnId)) continue;

      // Only process incoming money (amount_in > 0)
      const amountIn = parseFloat(txn.amount_in || 0);
      if (amountIn <= 0) continue;

      if (matchSepayTransaction(txn, amountIn)) {
        processedTransactions.add(txnId);
        await autoConfirmPayment({
          id: txnId,
          amount: amountIn,
          description: txn.transaction_content || '',
          senderName: txn.sender_name || '',
        });
      }
    }

  } catch (err) {
    console.warn('SePay check error:', err);
    if (err.message.includes('Failed to fetch') || err.message.includes('CORS')) {
      updateAutoCheckStatus('CORS bi chan - can proxy hoac webhook');
      stopAutoCheck();
    } else {
      updateAutoCheckStatus('Loi SePay: ' + err.message);
    }
  }
}

function matchSepayTransaction(txn, amountIn) {
  // Match by amount
  if (amountIn < config.defaultAmount) return false;

  // If there's an order code in the description, check for it
  const desc = (txn.transaction_content || '').toUpperCase();
  if (currentOrderCode && desc.includes(currentOrderCode.toUpperCase())) return true;

  // Match by config description keyword
  const keyword = (config.description || '').toUpperCase();
  if (keyword && desc.includes(keyword)) return true;

  // Match by amount alone (if no description filter set)
  return true;
}

async function autoConfirmPayment(txn) {
  showToast('Phat hien chuyen khoan: ' + formatCurrency(txn.amount) + ' d', 'success');

  await activateRelay({
    name: txn.senderName || txn.description || 'Tu dong SePay',
    amount: txn.amount,
    note: txn.description || '',
    duration: config.relayDuration || 4500,
    transactionId: String(txn.id),
    autoConfirmed: true,
  });
}

function processIncomingTransaction(txn, txnKey) {
  processedTransactions.add(txnKey);
  if (txn.amount && txn.amount >= config.defaultAmount) {
    showToast('Nhan tien: ' + formatCurrency(txn.amount) + ' d', 'success');
    activateRelay({
      name: txn.senderName || txn.description || 'Webhook',
      amount: txn.amount,
      note: txn.description || '',
      duration: config.relayDuration || 4500,
      transactionId: txnKey,
      autoConfirmed: true,
    });
    incomingRef.child(txnKey).update({ processed: true });
  }
}

function updateAutoCheckStatus(text) {
  const el = document.getElementById('auto-check-status');
  if (el) el.textContent = text;
}

// ============================================================
// QR CODE
// ============================================================
function generateQRCode() {
  const container = document.getElementById('qr-code');
  container.innerHTML = '';

  if (!config.accountNumber || !config.bankCode) {
    container.innerHTML = '<p style="color: var(--text-muted); font-style: italic; padding: 2rem;">Vui long cau hinh thong tin ngan hang</p>';
    return;
  }

  const orderCode = currentOrderCode || generateOrderCode();
  const amount    = config.defaultAmount || 20000;
  const desc      = (config.description + ' ' + orderCode).trim();

  const qrUrl = `https://img.vietqr.io/image/${config.bankCode}-${config.accountNumber}-compact2.png?amount=${amount}&addInfo=${encodeURIComponent(desc)}&accountName=${encodeURIComponent(config.accountName)}`;

  const img = document.createElement('img');
  img.src = qrUrl;
  img.alt = 'Ma QR Chuyen khoan';
  img.style.cssText = 'width:220px; height:220px; display:block;';
  img.onerror = () => generateLocalQR(container, amount, desc);
  container.appendChild(img);

  document.getElementById('qr-amount').textContent       = formatCurrency(amount) + ' d';
  document.getElementById('display-bank').textContent    = BANK_NAMES[config.bankCode] || config.bankCode;
  document.getElementById('display-account').textContent = config.accountNumber;
  document.getElementById('display-name').textContent    = config.accountName;
}

function generateLocalQR(container, amount, description) {
  container.innerHTML = '';
  const text = buildVietQRString(config.bankCode, config.accountNumber, config.accountName, amount, description);
  try {
    new QRCode(container, {
      text: text || `Bank:${config.bankCode} STK:${config.accountNumber} ${amount}`,
      width: 200, height: 200,
      colorDark: '#3E2723', colorLight: '#ffffff',
      correctLevel: QRCode.CorrectLevel.M,
    });
  } catch(e) {
    container.innerHTML = '<p style="color:var(--text-muted);">Khong the tao QR</p>';
  }
}

function buildVietQRString(bankCode, accountNo, accountName, amount, description) {
  const bankBin = BANK_BINS[bankCode] || '';
  if (!bankBin || !accountNo) return '';

  let p = '';
  p += tlv('00', '01');
  p += tlv('01', '12');
  let mi = tlv('00', 'A000000727') + tlv('01', bankBin) + tlv('02', accountNo);
  p += tlv('38', mi);
  p += tlv('52', '0000');
  p += tlv('53', '704');
  if (amount > 0) p += tlv('54', String(amount));
  p += tlv('58', 'VN');
  p += tlv('59', accountName || 'CUSTOMER');
  p += tlv('60', 'HANOI');
  if (description) p += tlv('62', tlv('08', description));
  p += '6304';
  p += crc16(p);
  return p;
}

function tlv(tag, value) {
  return tag + String(value.length).padStart(2, '0') + value;
}

function crc16(str) {
  let crc = 0xFFFF;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) {
      crc = (crc & 0x8000) ? (crc << 1) ^ 0x1021 : crc << 1;
      crc &= 0xFFFF;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function generateOrderCode() {
  const now = new Date();
  const code = 'DV'
    + String(now.getMonth() + 1).padStart(2, '0')
    + String(now.getDate()).padStart(2, '0')
    + String(now.getHours()).padStart(2, '0')
    + String(now.getMinutes()).padStart(2, '0')
    + String(Math.floor(Math.random() * 100)).padStart(2, '0');
  currentOrderCode = code;
  const el = document.getElementById('order-code');
  if (el) el.textContent = code;
  return code;
}

// ============================================================
// RELAY CONTROL
// ============================================================
async function activateRelay(paymentData) {
  if (!relayRef) { showToast('Chua ket noi Firebase!', 'error'); return; }

  const now       = Date.now();
  const durationMs = (paymentData.duration || 4500) * 1000;
  const endTime   = now + durationMs;

  try {
    await relayRef.set({ status: true, startTime: now, endTime, duration: paymentData.duration || 4500 });
    await historyRef.push({
      name: paymentData.name,
      amount: paymentData.amount,
      note: paymentData.note,
      timestamp: now,
      duration: paymentData.duration || 4500,
      transactionId: paymentData.transactionId || '',
      autoConfirmed: paymentData.autoConfirmed || false,
      status: 'active',
    });
    showToast('Thiet bi da BAT! Thoi gian: ' + formatDuration(paymentData.duration || 4500), 'success');
    generateOrderCode();
    generateQRCode();
  } catch (err) {
    showToast('Loi bat thiet bi: ' + err.message, 'error');
  }
}

async function forceRelayOff() {
  if (!relayRef) { showToast('Chua ket noi Firebase!', 'error'); return; }
  try {
    await relayRef.set({ status: false, startTime: 0, endTime: 0, duration: 0 });
    showToast('Thiet bi da TAT!', 'success');
  } catch (err) { showToast('Loi: ' + err.message, 'error'); }
}

// ============================================================
// MANUAL CONTROL (no payment)
// ============================================================
async function manualRelayOn() {
  if (!relayRef) { showToast('Chua ket noi Firebase!', 'error'); return; }
  await activateRelay({
    name: 'Bat thu cong',
    amount: 0,
    note: 'Dieu khien thu cong',
    duration: config.relayDuration || 4500,
    autoConfirmed: false,
  });
}

// ============================================================
// MANUAL PAYMENT CONFIRMATION FORM
// ============================================================
let pendingPayment = null;

function confirmPayment(e) {
  e.preventDefault();
  const name     = document.getElementById('payer-name').value.trim();
  const amount   = parseInt(document.getElementById('payer-amount').value);
  const note     = document.getElementById('payer-note').value.trim();
  const duration = parseInt(document.getElementById('payer-duration').value);

  if (!name) { showToast('Vui long nhap ten nguoi chuyen', 'warning'); return; }

  pendingPayment = { name, amount, note, duration };
  document.getElementById('modal-payer').textContent    = name;
  document.getElementById('modal-amount').textContent   = formatCurrency(amount) + ' d';
  document.getElementById('modal-duration').textContent = formatDuration(duration);
  document.getElementById('modal-confirm').classList.add('active');
}

function closeModal() {
  document.getElementById('modal-confirm').classList.remove('active');
  pendingPayment = null;
}

async function executePayment() {
  if (!pendingPayment) return;
  closeModal();
  await activateRelay({ ...pendingPayment, autoConfirmed: false });
  document.getElementById('payment-form').reset();
  document.getElementById('payer-amount').value = config.defaultAmount || 20000;
}

// ============================================================
// COUNTDOWN TIMER
// ============================================================
function startCountdown(endTime, startTime) {
  stopCountdown();
  const totalDuration = endTime - startTime;

  function tick() {
    const now = Date.now();
    const remaining = Math.max(0, endTime - now);

    if (remaining <= 0) {
      stopCountdown();
      if (relayRef) relayRef.set({ status: false, startTime: 0, endTime: 0, duration: 0 });
      showToast('Het thoi gian! Thiet bi da TAT.', 'warning');
      return;
    }

    const h = Math.floor(remaining / 3600000);
    const m = Math.floor((remaining % 3600000) / 60000);
    const s = Math.floor((remaining % 60000) / 1000);

    const timerEl = document.getElementById('timer-countdown');
    timerEl.textContent = `${pad(h)}:${pad(m)}:${pad(s)}`;

    const isWarning = remaining < 300000;
    timerEl.classList.toggle('warning', isWarning);

    const progress = Math.min(100, (remaining / totalDuration) * 100);
    const bar = document.getElementById('timer-bar');
    bar.style.width = progress + '%';
    bar.classList.toggle('warning', isWarning);

    document.getElementById('timer-info').textContent =
      'Ket thuc luc: ' + new Date(endTime).toLocaleTimeString('vi-VN');
  }

  tick();
  countdownInterval = setInterval(tick, 1000);
}

function stopCountdown() {
  if (countdownInterval) { clearInterval(countdownInterval); countdownInterval = null; }
  const timerEl = document.getElementById('timer-countdown');
  timerEl.textContent = '00:00:00';
  timerEl.classList.remove('warning');
  const bar = document.getElementById('timer-bar');
  bar.style.width = '0%';
  bar.classList.remove('warning');
  document.getElementById('timer-info').textContent = 'Thiet bi chua hoat dong';
}

// ============================================================
// UI UPDATES
// ============================================================
function updateRelayUI(data) {
  const indicator = document.getElementById('relay-indicator');
  const icon      = document.getElementById('relay-icon');
  const label     = document.getElementById('relay-label');
  const sublabel  = document.getElementById('relay-sublabel');
  const btnOff    = document.getElementById('btn-force-off');
  const btnOn     = document.getElementById('btn-manual-on');

  if (data.status) {
    indicator.className    = 'relay-indicator on';
    icon.textContent       = 'I';
    label.className        = 'relay-label on';
    label.textContent      = 'DANG BAT';
    sublabel.textContent   = 'Thiet bi dang hoat dong';
    if (btnOff) btnOff.style.display = 'inline-flex';
    if (btnOn)  btnOn.style.display  = 'none';
  } else {
    indicator.className    = 'relay-indicator off';
    icon.textContent       = 'O';
    label.className        = 'relay-label off';
    label.textContent      = 'TAT';
    sublabel.textContent   = 'Cho thanh toan...';
    if (btnOff) btnOff.style.display = 'none';
    if (btnOn)  btnOn.style.display  = 'inline-flex';
  }
}

function renderHistory(data) {
  const tbody      = document.getElementById('history-body');
  const emptyState = document.getElementById('history-empty');

  if (!data) {
    tbody.innerHTML = '';
    emptyState.classList.remove('hidden');
    return;
  }
  emptyState.classList.add('hidden');

  const entries = Object.entries(data)
    .map(([key, val]) => ({ key, ...val }))
    .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));

  tbody.innerHTML = entries.map((item, index) => {
    const timeStr = new Date(item.timestamp).toLocaleString('vi-VN', {
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit',
    });
    const typeBadge = item.autoConfirmed
      ? '<span class="badge badge-success">Tu dong</span>'
      : '<span class="badge badge-warning">Thu cong</span>';

    return `
      <tr class="fade-in">
        <td>${entries.length - index}</td>
        <td><strong>${escapeHtml(item.name || '---')}</strong></td>
        <td style="white-space:nowrap;font-weight:600;color:var(--accent-primary);">${formatCurrency(item.amount)} d</td>
        <td>${escapeHtml(item.note || '---')}</td>
        <td style="white-space:nowrap;">${timeStr}</td>
        <td>${formatDuration(item.duration || 0)}</td>
        <td>${typeBadge}</td>
      </tr>`;
  }).join('');
}

// ============================================================
// TOAST
// ============================================================
function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  const toast = document.createElement('div');
  toast.className = `toast ${type}`;
  toast.textContent = message;
  container.appendChild(toast);
  setTimeout(() => {
    toast.style.animation = 'toast-out 0.4s ease-in forwards';
    setTimeout(() => toast.remove(), 400);
  }, 4000);
}

// ============================================================
// UTILITIES
// ============================================================
function formatCurrency(num) {
  return new Intl.NumberFormat('vi-VN').format(num || 0);
}

function formatDuration(seconds) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (h > 0 && m > 0) return h + 'h ' + m + 'p';
  if (h > 0) return h + ' gio';
  return m + ' phut';
}

function pad(n) { return String(n).padStart(2, '0'); }

function escapeHtml(str) {
  const d = document.createElement('div');
  d.textContent = str;
  return d.innerHTML;
}

// Expose globals
window.confirmPayment = confirmPayment;
window.executePayment = executePayment;
window.closeModal     = closeModal;
window.forceRelayOff  = forceRelayOff;
window.manualRelayOn  = manualRelayOn;
window.saveConfig     = saveConfig;
window.loadConfig     = loadConfig;
