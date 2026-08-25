import {
  atomicStock,
  getProducts,
  mirrorLegacySale,
  saveSaleWithInvoice,
  setData,
  stockForBranch,
  subscribe,
  updateData
} from './store.js';
import { productBelongsToBranch } from './product-cache.js';
import { audit } from './audit.js';
import { dateTime, escapeHTML, number, rupiah, toArray } from './utils.js';

const PUBLIC_ORDER_URL = 'order.html';
const ORDER_NOTIFICATION_KEY = 'aya.onlineOrders.notified';

function orderRows(raw) {
  return toArray(raw).sort((a, b) => number(b.createdAt) - number(a.createdAt));
}

function orderItems(order) {
  return toArray(order.items).filter(item => number(item.qty) > 0);
}

function statusLabel(status) {
  return ({
    pending: 'Baru',
    accepted: 'Diterima',
    rejected: 'Ditolak',
    cancelled: 'Dibatalkan'
  })[status] || status || 'Baru';
}

function statusClass(status) {
  if (status === 'accepted') return 'success';
  if (status === 'rejected' || status === 'cancelled') return 'danger';
  return 'warning';
}

function categoryImage(category) {
  const value = String(category || '').toLowerCase();
  let file = 'jajanan.png';

  if (value === 'topping') file = 'topping.png';
  else if (value === 'makanan') file = 'makanan.png';
  else if (value === 'dingin' || value === 'minuman') file = 'minuman-dingin.png';
  else if (value === 'panas') file = 'minuman-panas.png';

  return new URL(`images/catalog/${file}`, location.href).href;
}

function catalogProduct(product, branchId) {
  const stock = stockForBranch(product, branchId);

  return {
    id: String(product.id),
    name: String(product.name || 'Menu'),
    category: String(product.category || 'Menu'),
    description: String(product.description || ''),
    price: Math.max(0, number(product.price)),
    unit: String(product.unit || 'item'),
    image: String(product.image || categoryImage(product.category)),
    available: product.active !== false && stock > 0,
    stock: Math.max(0, number(stock))
  };
}

export async function publishPublicCatalog(branch, user = {}) {
  if (!branch?.id || branch.id === 'all') {
    throw new Error('Pilih satu cabang sebelum memperbarui katalog.');
  }

  const products = (await getProducts({ force: true }))
    .filter(product => (
      productBelongsToBranch(product, branch.id)
      && product.active !== false
      && number(product.price) > 0
    ))
    .map(product => catalogProduct(product, branch.id))
    .sort((a, b) => (
      a.category.localeCompare(b.category, 'id')
      || a.name.localeCompare(b.name, 'id')
    ));

  const payload = {
    meta: {
      branchId: branch.id,
      branchName: branch.name || 'AYA GROUP',
      branchCode: branch.code || 'AYA',
      phone: branch.phone || '',
      updatedAt: Date.now(),
      updatedBy: user.uid || '',
      productCount: products.length
    },
    products: Object.fromEntries(products.map(product => [product.id, product]))
  };

  const result = await setData(`publicCatalog/${branch.id}`, payload);
  if (result?.queued || result?.source !== 'firebase') {
    throw new Error('Katalog belum sampai ke Firebase. Periksa koneksi dan login, lalu sinkronkan lagi.');
  }
  return payload;
}

function onlineOrderUrl(branchId) {
  const url = new URL(PUBLIC_ORDER_URL, location.href);
  url.searchParams.set('branch', branchId);
  return url.href;
}

function notifyBrowser(order, branch, onOpen) {
  if (!('Notification' in window) || Notification.permission !== 'granted') return;

  const notification = new Notification('Pesanan online baru', {
    body: `${order.customerName || 'Pelanggan'} · ${rupiah(order.total)}`,
    icon: 'icons/icon-192.png',
    tag: `aya-online-order-${branch.id}-${order.id}`
  });

  notification.onclick = () => {
    window.focus();
    onOpen?.();
    notification.close();
  };
}

function playOrderTone() {
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    const audio = new AudioContext();
    const oscillator = audio.createOscillator();
    const gain = audio.createGain();
    oscillator.frequency.value = 880;
    gain.gain.setValueAtTime(0.001, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.12, audio.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.28);
    oscillator.connect(gain).connect(audio.destination);
    oscillator.start();
    oscillator.stop(audio.currentTime + 0.3);
    oscillator.addEventListener('ended', () => audio.close());
  } catch (_) {}
}

export function startOnlineOrderNotifications({ branch, notify, onOpen } = {}) {
  if (!branch?.id || branch.id === 'all') return () => {};

  let known = new Set();
  try {
    known = new Set(JSON.parse(sessionStorage.getItem(ORDER_NOTIFICATION_KEY) || '[]'));
  } catch (_) {}

  return subscribe(`onlineOrders/${branch.id}`, raw => {
    const pending = orderRows(raw).filter(order => (order.status || 'pending') === 'pending');
    const fresh = pending.filter(order => !known.has(`${branch.id}:${order.id}`));

    fresh.forEach(order => {
      known.add(`${branch.id}:${order.id}`);
      notify?.(`Pesanan online baru: ${order.customerName || 'Pelanggan'} · ${rupiah(order.total)}`);
      notifyBrowser(order, branch, onOpen);
    });

    if (fresh.length) playOrderTone();

    sessionStorage.setItem(
      ORDER_NOTIFICATION_KEY,
      JSON.stringify([...known].slice(-300))
    );

    window.dispatchEvent(new CustomEvent('aya-online-order-count', {
      detail: { branchId: branch.id, count: pending.length }
    }));
  }, { fallback: {} });
}

async function acceptOrder(ctx, order, products) {
  const byId = new Map(products.map(product => [String(product.id), product]));
  const items = orderItems(order).map(item => {
    const product = byId.get(String(item.productId || item.id));
    if (!product || product.active === false) {
      throw new Error(`Menu ${item.name || item.productId} sudah tidak aktif.`);
    }

    const qty = Math.max(1, Math.floor(number(item.qty)));
    const stock = stockForBranch(product, ctx.branch.id);
    if (stock < qty) {
      throw new Error(`Stok ${product.name} hanya ${stock} ${product.unit || 'item'}.`);
    }

    return {
      id: product.id,
      name: product.name,
      qty,
      price: number(product.price),
      cost: number(product.cost),
      unit: product.unit || 'item',
      category: product.category || 'Menu'
    };
  });

  if (!items.length) throw new Error('Pesanan tidak memiliki item yang valid.');

  const subtotal = items.reduce((total, item) => total + item.qty * item.price, 0);
  const shipping = Math.max(0, number(order.shipping));
  const total = subtotal + shipping;
  const paymentMethod = order.requestedPayment === 'QRIS' ? 'QRIS' : 'TUNAI';
  const createdAt = Date.now();
  const sale = {
    invoice: '',
    clientTransactionId: '',
    branchId: ctx.branch.id,
    branchName: ctx.branch.name,
    cashierId: ctx.user.uid || 'local',
    cashierName: ctx.user.name || 'Kasir',
    items,
    subtotal,
    shipping,
    styrofoamQty: 0,
    styrofoamTotal: 0,
    discount: 0,
    total,
    paymentMethod,
    orderType: order.orderType === 'delivery' ? 'Delivery' : 'Dibungkus',
    customerName: order.customerName || '',
    customerPhone: order.customerPhone || '',
    customerAddress: order.customerAddress || '',
    orderNotes: order.notes || '',
    notes: `Pesanan online ${order.id}${order.notes ? ` · ${order.notes}` : ''}`,
    paid: total,
    change: 0,
    status: 'queued',
    source: 'online:web-catalog',
    onlineOrderId: order.id,
    onlineOrderCreatedAt: number(order.createdAt),
    createdAt
  };

  const result = await saveSaleWithInvoice(ctx.branch, sale);
  Object.assign(sale, result.sale);

  const warnings = [];
  try {
    await mirrorLegacySale(sale);
  } catch (error) {
    console.warn('Mirror transaksi online:', error);
    warnings.push('salinan database lama');
  }

  for (const item of items) {
    try {
      await atomicStock(item.id, -item.qty, ctx.branch.id);
    } catch (error) {
      console.error('Stok order online:', item.id, error);
      warnings.push(`stok ${item.name}`);
    }
  }

  await updateData(`onlineOrders/${ctx.branch.id}/${order.id}`, {
    status: 'accepted',
    invoice: result.invoice,
    acceptedAt: Date.now(),
    acceptedBy: ctx.user.uid || '',
    acceptedByName: ctx.user.name || '',
    finalSubtotal: subtotal,
    finalTotal: total,
    warning: warnings.join(', ')
  });

  await audit('ACCEPT', 'ONLINE_ORDER', {
    orderId: order.id,
    invoice: result.invoice,
    total
  });

  return { invoice: result.invoice, warnings };
}

export async function renderOnlineOrders(ctx) {
  if (ctx.branch.id === 'all') {
    ctx.host.innerHTML = '<article class="card"><h2>Pesanan Online</h2><p>Pilih satu cabang untuk melihat antrean dan katalog publik.</p></article>';
    return;
  }

  let orders = [];
  let products = await getProducts();
  const link = onlineOrderUrl(ctx.branch.id);

  const draw = () => {
    const pendingCount = orders.filter(order => (order.status || 'pending') === 'pending').length;
    ctx.host.innerHTML = `
      <article class="card online-order-tools">
        <div>
          <h2>Pesanan Online</h2>
          <p class="muted">Katalog publik mengikuti database aktif cabang ${escapeHTML(ctx.branch.name)}.</p>
        </div>
        <div class="online-order-actions">
          <button id="publishOnlineCatalog" class="primary-button">↻ Sinkronkan Katalog</button>
          <button id="copyOnlineLink" class="secondary-button">Salin Link Order</button>
          <button id="enableOrderNotifications" class="secondary-button">🔔 Aktifkan Notifikasi</button>
        </div>
        <code class="online-order-link">${escapeHTML(link)}</code>
      </article>
      <article class="card">
        <div class="toolbar">
          <div><h2>Antrean Masuk <span class="badge">${pendingCount}</span></h2><p class="muted">Terima setelah data pelanggan, item, dan pembayaran diperiksa.</p></div>
        </div>
        <div class="online-order-list">
          ${orders.length ? orders.map(order => `
            <section class="online-order-card" data-status="${escapeHTML(order.status || 'pending')}">
              <header>
                <div><strong>${escapeHTML(order.customerName || 'Pelanggan')}</strong><small>${dateTime(order.createdAt)} · ${escapeHTML(order.id)}</small></div>
                <span class="status ${statusClass(order.status || 'pending')}">${statusLabel(order.status || 'pending')}</span>
              </header>
              <div class="online-order-customer">
                <span>WA: ${escapeHTML(order.customerPhone || '-')}</span>
                <span>${order.orderType === 'delivery' ? 'Delivery' : 'Ambil sendiri'}</span>
                ${order.customerAddress ? `<span>${escapeHTML(order.customerAddress)}</span>` : ''}
              </div>
              <ul>${orderItems(order).map(item => `<li><span>${number(item.qty)}× ${escapeHTML(item.name)}</span><b>${rupiah(number(item.subtotal) || number(item.qty) * number(item.price))}</b></li>`).join('')}</ul>
              ${order.notes ? `<p class="online-order-note">Catatan: ${escapeHTML(order.notes)}</p>` : ''}
              <div class="online-order-total"><span>Total katalog</span><strong>${rupiah(order.total)}</strong></div>
              ${(order.status || 'pending') === 'pending' ? `
                <footer>
                  <button class="primary-button" data-accept-order="${escapeHTML(order.id)}">Terima & Buat Nota</button>
                  <button class="danger-button" data-reject-order="${escapeHTML(order.id)}">Tolak</button>
                </footer>` : `
                <footer><span>${order.invoice ? `Nota ${escapeHTML(order.invoice)}` : statusLabel(order.status)}</span></footer>`}
            </section>`).join('') : '<div class="empty-state"><p>Belum ada pesanan online.</p></div>'}
        </div>
      </article>`;

    ctx.host.querySelector('#publishOnlineCatalog').onclick = async event => {
      const button = event.currentTarget;
      button.disabled = true;
      button.textContent = 'Menyinkronkan…';
      try {
        const catalog = await publishPublicCatalog(ctx.branch, ctx.user);
        products = await getProducts({ force: true });
        ctx.notify(`${catalog.meta.productCount} menu berhasil disinkronkan ke katalog publik.`);
      } catch (error) {
        ctx.notify(error.message || 'Katalog gagal disinkronkan.', 'error');
      } finally {
        button.disabled = false;
        button.textContent = '↻ Sinkronkan Katalog';
      }
    };

    ctx.host.querySelector('#copyOnlineLink').onclick = async () => {
      await navigator.clipboard.writeText(link);
      ctx.notify('Link order online disalin.');
    };

    ctx.host.querySelector('#enableOrderNotifications').onclick = async () => {
      if (!('Notification' in window)) {
        ctx.notify('Browser ini tidak mendukung notifikasi.', 'error');
        return;
      }
      const permission = await Notification.requestPermission();
      ctx.notify(permission === 'granted' ? 'Notifikasi browser aktif.' : 'Izin notifikasi belum diberikan.', permission === 'granted' ? 'success' : 'error');
    };

    ctx.host.querySelector('.online-order-list').onclick = async event => {
      const acceptButton = event.target.closest('[data-accept-order]');
      const rejectButton = event.target.closest('[data-reject-order]');
      const button = acceptButton || rejectButton;
      if (!button) return;

      const id = button.dataset.acceptOrder || button.dataset.rejectOrder;
      const order = orders.find(row => row.id === id);
      if (!order || (order.status || 'pending') !== 'pending') return;

      button.disabled = true;
      try {
        if (acceptButton) {
          const result = await acceptOrder(ctx, order, products);
          ctx.notify(`Pesanan diterima dan dibuat menjadi nota ${result.invoice}.`);
          if (result.warnings.length) {
            ctx.notify(`Nota sudah tersimpan. Periksa: ${result.warnings.join(', ')}.`, 'error');
          }
        } else {
          await updateData(`onlineOrders/${ctx.branch.id}/${order.id}`, {
            status: 'rejected',
            rejectedAt: Date.now(),
            rejectedBy: ctx.user.uid || '',
            rejectedByName: ctx.user.name || ''
          });
          await audit('REJECT', 'ONLINE_ORDER', { orderId: order.id });
          ctx.notify('Pesanan online ditolak.');
        }
      } catch (error) {
        ctx.notify(error.message || 'Pesanan gagal diproses.', 'error');
        button.disabled = false;
      }
    };
  };

  const stop = subscribe(`onlineOrders/${ctx.branch.id}`, raw => {
    orders = orderRows(raw);
    draw();
  }, { fallback: {} });

  ctx.onCleanup(stop);
}
