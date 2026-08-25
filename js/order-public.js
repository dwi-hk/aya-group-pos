import { db } from './firebase-config.js';
import {
  onValue,
  push,
  ref,
  serverTimestamp,
  set
} from 'https://www.gstatic.com/firebasejs/12.16.0/firebase-database.js';

const params = new URLSearchParams(location.search);
const branchId = params.get('branch') || 'aya-seblak-angkringan';
const catalogRef = ref(db, `ayaGroupV2/publicCatalog/${branchId}`);
const host = document.querySelector('#catalogHost');
const categoryHost = document.querySelector('#categoryHost');
const cartHost = document.querySelector('#cartHost');
const cartCount = document.querySelector('#cartCount');
const checkoutDialog = document.querySelector('#checkoutDialog');
const checkoutForm = document.querySelector('#checkoutForm');
const confirmation = document.querySelector('#orderConfirmation');
const localPreview = ['127.0.0.1', 'localhost'].includes(location.hostname);

let catalog = { meta: {}, products: {} };
let products = [];
let activeCategory = 'Semua';
let search = '';
const cart = new Map();

const number = value => Number(value) || 0;
const rupiah = value => new Intl.NumberFormat('id-ID', {
  style: 'currency', currency: 'IDR', maximumFractionDigits: 0
}).format(number(value));
const escapeHTML = value => String(value ?? '').replace(/[&<>'"]/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
})[character]);

function categoryEmoji(category) {
  const value = String(category || '').toLowerCase();
  if (value.includes('minum') || value.includes('es') || value.includes('kopi')) return '🥤';
  if (value.includes('topping') || value.includes('bakaran') || value.includes('sate')) return '🍢';
  if (value.includes('sembako') || value.includes('retail')) return '🛍️';
  if (value.includes('paket')) return '🍱';
  return '🍲';
}

function productImage(product) {
  if (product.image) {
    return `<img src="${escapeHTML(product.image)}" alt="${escapeHTML(product.name)}" loading="lazy">`;
  }
  return `<div class="menu-placeholder" aria-hidden="true"><span>${categoryEmoji(product.category)}</span><small>${escapeHTML(product.category)}</small></div>`;
}

function filteredProducts() {
  return products.filter(product => {
    const inCategory = activeCategory === 'Semua' || product.category === activeCategory;
    const text = `${product.name} ${product.category} ${product.description}`.toLowerCase();
    return inCategory && text.includes(search);
  });
}

function drawCategories() {
  const categories = ['Semua', ...new Set(products.map(product => product.category || 'Menu'))];
  categoryHost.innerHTML = categories.map(category => `
    <button type="button" class="${category === activeCategory ? 'active' : ''}" data-category="${escapeHTML(category)}">${escapeHTML(category)}</button>
  `).join('');
}

function drawProducts() {
  const rows = filteredProducts();
  host.innerHTML = rows.length ? rows.map(product => `
    <article class="menu-card ${product.available ? '' : 'sold-out'}">
      <div class="menu-image">${productImage(product)}${product.available ? '' : '<span class="sold-out-label">Habis</span>'}</div>
      <div class="menu-copy">
        <small>${escapeHTML(product.category || 'Menu')}</small>
        <h2>${escapeHTML(product.name)}</h2>
        ${product.description ? `<p>${escapeHTML(product.description)}</p>` : ''}
        <div><strong>${rupiah(product.price)}</strong><button type="button" data-add="${escapeHTML(product.id)}" ${product.available ? '' : 'disabled'}>+ Tambah</button></div>
      </div>
    </article>
  `).join('') : '<div class="empty-catalog"><h2>Menu tidak ditemukan</h2><p>Coba kata pencarian atau kategori lain.</p></div>';
}

function cartTotal() {
  return [...cart.values()].reduce((total, item) => total + item.qty * item.price, 0);
}

function drawCart() {
  const rows = [...cart.values()];
  const quantity = rows.reduce((total, item) => total + item.qty, 0);
  cartCount.textContent = String(quantity);
  document.querySelector('#cartTotal').textContent = rupiah(cartTotal());
  document.querySelector('#openCheckout').disabled = !rows.length;
  cartHost.innerHTML = rows.length ? rows.map(item => `
    <div class="cart-row">
      <div><strong>${escapeHTML(item.name)}</strong><small>${rupiah(item.price)} / ${escapeHTML(item.unit || 'item')}</small></div>
      <div class="cart-qty"><button type="button" data-minus="${escapeHTML(item.id)}">−</button><b>${item.qty}</b><button type="button" data-plus="${escapeHTML(item.id)}">+</button></div>
    </div>
  `).join('') : '<p class="empty-cart">Belum ada menu dipilih.</p>';
}

function setCatalog(raw) {
  catalog = raw || { meta: {}, products: {} };
  products = Object.entries(catalog.products || {}).map(([id, product]) => ({ id, ...product }));
  document.querySelector('#branchName').textContent = catalog.meta?.branchName || 'AYA GROUP';
  document.querySelector('#catalogUpdated').textContent = catalog.meta?.updatedAt
    ? `Menu diperbarui ${new Date(catalog.meta.updatedAt).toLocaleString('id-ID')}`
    : 'Menunggu sinkronisasi menu dari kasir';
  drawCategories();
  drawProducts();
}

categoryHost.onclick = event => {
  const button = event.target.closest('[data-category]');
  if (!button) return;
  activeCategory = button.dataset.category;
  drawCategories();
  drawProducts();
};

document.querySelector('#menuSearch').oninput = event => {
  search = event.currentTarget.value.trim().toLowerCase();
  drawProducts();
};

host.onclick = event => {
  const button = event.target.closest('[data-add]');
  if (!button) return;
  const product = products.find(row => row.id === button.dataset.add);
  if (!product || !product.available) return;
  const existing = cart.get(product.id);
  cart.set(product.id, { ...product, qty: Math.min(50, (existing?.qty || 0) + 1) });
  drawCart();
};

cartHost.onclick = event => {
  const button = event.target.closest('[data-minus], [data-plus]');
  if (!button) return;
  const id = button.dataset.minus || button.dataset.plus;
  const item = cart.get(id);
  if (!item) return;
  item.qty += button.dataset.plus ? 1 : -1;
  if (item.qty <= 0) cart.delete(id);
  else item.qty = Math.min(50, item.qty);
  drawCart();
};

document.querySelector('#openCheckout').onclick = () => {
  document.querySelector('#checkoutSummary').innerHTML = [...cart.values()].map(item => `
    <div><span>${item.qty}× ${escapeHTML(item.name)}</span><b>${rupiah(item.qty * item.price)}</b></div>
  `).join('') + `<div class="checkout-total"><span>Total menu</span><strong>${rupiah(cartTotal())}</strong></div>`;
  checkoutDialog.showModal();
};

document.querySelector('#closeCheckout').onclick = () => checkoutDialog.close();

checkoutForm.onsubmit = async event => {
  event.preventDefault();
  if (!cart.size) return;

  const form = new FormData(checkoutForm);
  const orderType = String(form.get('orderType') || 'pickup');
  const customerAddress = String(form.get('customerAddress') || '').trim();
  if (orderType === 'delivery' && !customerAddress) {
    document.querySelector('#formStatus').textContent = 'Alamat wajib diisi untuk delivery.';
    return;
  }

  const submit = checkoutForm.querySelector('button[type="submit"]');
  submit.disabled = true;
  submit.textContent = 'Mengirim…';

  const orderRef = push(ref(db, `ayaGroupV2/onlineOrders/${branchId}`));
  const items = Object.fromEntries([...cart.values()].map(item => [item.id, {
    productId: item.id,
    name: item.name,
    qty: item.qty,
    price: number(item.price),
    subtotal: item.qty * number(item.price)
  }]));

  const payload = {
    id: orderRef.key,
    branchId,
    customerName: String(form.get('customerName') || '').trim(),
    customerPhone: String(form.get('customerPhone') || '').replace(/[^0-9+]/g, ''),
    customerAddress,
    orderType,
    requestedPayment: String(form.get('requestedPayment') || 'TUNAI'),
    notes: String(form.get('notes') || '').trim(),
    items,
    subtotal: cartTotal(),
    shipping: 0,
    total: cartTotal(),
    status: 'pending',
    source: 'web-catalog',
    createdAt: serverTimestamp()
  };

  try {
    await set(orderRef, payload);
    checkoutDialog.close();
    cart.clear();
    drawCart();
    confirmation.hidden = false;
    confirmation.querySelector('strong').textContent = orderRef.key;

    const phone = String(catalog.meta?.phone || '').replace(/\D/g, '').replace(/^0/, '62');
    const message = `Halo AYA, saya sudah membuat pesanan online dengan kode ${orderRef.key}. Mohon dikonfirmasi.`;
    const whatsapp = confirmation.querySelector('a');
    whatsapp.href = phone ? `https://wa.me/${phone}?text=${encodeURIComponent(message)}` : '#';
    whatsapp.hidden = !phone;
    confirmation.scrollIntoView({ behavior: 'smooth' });
  } catch (error) {
    document.querySelector('#formStatus').textContent = 'Pesanan belum terkirim. Periksa koneksi lalu coba lagi.';
    console.error(error);
  } finally {
    submit.disabled = false;
    submit.textContent = 'Kirim Pesanan';
  }
};

onValue(catalogRef, snapshot => setCatalog(snapshot.val()), async error => {
  if (localPreview) {
    const { fallbackProducts } = await import('./menu-data.js');
    setCatalog({
      meta: {
        branchName: 'AYA SEBLAK DAN ANGKRINGAN · PREVIEW',
        updatedAt: Date.now()
      },
      products: Object.fromEntries(
        fallbackProducts
          .filter(product => (product.branchIds || []).includes(branchId))
          .map(product => [product.id, {
            ...product,
            available: true,
            description: product.description || ''
          }])
      )
    });
    return;
  }

  host.innerHTML = `<div class="empty-catalog"><h2>Katalog belum dapat dibuka</h2><p>${escapeHTML(error.message)}</p></div>`;
});

drawCart();
