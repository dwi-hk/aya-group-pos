import { getOnce } from './store.js';

const DETAIL_ID = 'salesReportNetProfitDetailV2241';
const METRIC_ID = 'salesReportNetProfitMetricV2241';
const CASHFLOW_METRIC_ID = 'salesReportCashFlowMetricV2241';
const STYLE_ID = 'salesReportNetProfitStylesV2241';
const REPORT_TIME_ZONE = 'Asia/Jakarta';
const DATA_CACHE_MS = 60 * 1000;

let branchCache = new Map();
let scheduled = false;
let renderSequence = 0;
let pendingSignature = '';
let lastRenderedSignature = '';

function injectStyles() {
  if (document.getElementById(STYLE_ID)) return;

  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
    .sales-report-net-profit-card {
      margin-top: 16px;
      border-left: 4px solid var(--accent, #f57c00);
    }

    .sales-report-net-profit-header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 18px;
      flex-wrap: wrap;
      margin-bottom: 14px;
    }

    .sales-report-net-profit-header h2 {
      margin-bottom: 4px;
    }

    .sales-report-net-profit-value {
      font-size: clamp(1.4rem, 3vw, 2rem);
      line-height: 1.1;
      font-weight: 900;
      white-space: nowrap;
    }

    .sales-report-net-profit-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 10px;
    }

    .sales-report-net-profit-row {
      padding: 11px 12px;
      border: 1px solid var(--line);
      border-radius: 10px;
      background: rgba(255, 255, 255, .02);
    }

    .sales-report-net-profit-row span,
    .sales-report-net-profit-row small {
      display: block;
    }

    .sales-report-net-profit-row strong {
      display: block;
      margin-top: 4px;
      font-size: 1rem;
    }

    .sales-report-net-profit-equation {
      margin: 14px 0 0;
      padding-top: 12px;
      border-top: 1px dashed var(--line);
      font-weight: 800;
    }

    .sales-report-net-profit-note {
      margin: 8px 0 0;
      font-size: 12px;
    }

    .sales-report-net-profit-loading {
      opacity: .72;
    }

    .sales-report-profit { color: #15803d; }
    .sales-report-loss { color: #b91c1c; }

    @media (max-width: 900px) {
      .sales-report-net-profit-grid {
        grid-template-columns: 1fr 1fr;
      }
    }

    @media (max-width: 520px) {
      .sales-report-net-profit-grid {
        grid-template-columns: 1fr;
      }

      .sales-report-net-profit-value {
        width: 100%;
      }
    }
  `;
  document.head.append(style);
}

function text(value) {
  return String(value ?? '').trim();
}

function number(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;
  const parsed = Number(String(value ?? '').replace(/[^0-9.-]/g, ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

function toRows(value) {
  if (Array.isArray(value)) {
    return value.filter(row => row && typeof row === 'object');
  }

  return Object.entries(value || {}).map(([id, row]) => ({
    ...(row && typeof row === 'object' ? row : {}),
    id: row?.id || id
  }));
}

function formatRupiah(value) {
  return new Intl.NumberFormat('id-ID', {
    style: 'currency',
    currency: 'IDR',
    maximumFractionDigits: 0
  }).format(number(value));
}

function numberFromRupiah(value) {
  const raw = String(value || '').replace(/[^0-9-]/g, '');
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : 0;
}

function localDate(value) {
  const raw = text(value);
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;

  const numeric = Number(raw);
  const date = new Date(Number.isFinite(numeric) && numeric > 0 ? numeric : raw);
  if (!Number.isFinite(date.getTime())) return '';

  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: REPORT_TIME_ZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    })
      .formatToParts(date)
      .filter(part => part.type !== 'literal')
      .map(part => [part.type, part.value])
  );

  return `${parts.year}-${parts.month}-${parts.day}`;
}

function inRange(date, start, end) {
  return Boolean(date && start && end && date >= start && date <= end);
}

function normalizeCategory(value) {
  return text(value)
    .toLocaleLowerCase('id-ID')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function isOtherCategory(value) {
  const category = normalizeCategory(value);
  return category === 'lainnya'
    || category === 'lain lain'
    || category === 'lain'
    || category.startsWith('lain ');
}

function attendanceWage(row) {
  if (row?.netWage !== undefined) return number(row.netWage);
  return Math.max(0, number(row?.dailyWage) - number(row?.deduction));
}

function selectedBranchIds() {
  const selector = document.querySelector('#branchSelector');
  const selected = text(selector?.value) || 'all';

  if (selected !== 'all') return [selected];

  return [...(selector?.options || [])]
    .map(option => text(option.value))
    .filter(value => value && value !== 'all');
}

async function loadBranchExpenses(branchId) {
  const cached = branchCache.get(branchId);
  if (cached && Date.now() - cached.savedAt < DATA_CACHE_MS) {
    return cached.value;
  }

  const [operationsRaw, purchasesRaw, payrollRaw, attendanceRaw, adjustmentsRaw] = await Promise.all([
    getOnce(`operations/${branchId}`, { force: true }),
    getOnce(`purchases/${branchId}`, { force: true }),
    getOnce(`payrollPayments/${branchId}`, { force: true }),
    getOnce(`attendance/${branchId}`, { force: true }),
    getOnce(`payrollReportAdjustments/${branchId}`, { force: true })
  ]);

  const value = {
    branchId,
    operations: toRows(operationsRaw),
    purchases: toRows(purchasesRaw),
    payroll: toRows(payrollRaw),
    attendance: toRows(attendanceRaw),
    adjustments: toRows(adjustmentsRaw)
  };

  branchCache.set(branchId, {
    savedAt: Date.now(),
    value
  });

  return value;
}

function legacyPayrollAmount(row, adjustments) {
  const legacyId = `legacy-${row.id || row.createdAt}`;
  const adjustment = adjustments.find(item =>
    String(item.id) === legacyId
    || String(item.legacyReportId) === legacyId
  );

  if (adjustment?.hidden === true) return null;

  return {
    date: text(adjustment?.paymentDate || row.salaryPaymentDate || row.date),
    amount: adjustment?.amount !== undefined
      ? number(adjustment.amount)
      : attendanceWage(row)
  };
}

function summarizeExpenses(branchData, start, end) {
  let operasional = 0;
  let lainLain = 0;
  let kulakan = 0;
  let gaji = 0;

  for (const source of branchData) {
    for (const row of source.operations) {
      const date = text(row.date) || localDate(row.createdAt);
      if (!inRange(date, start, end)) continue;

      const amount = number(row.total)
        || (number(row.qty) * number(row.price));

      if (isOtherCategory(row.category)) lainLain += amount;
      else operasional += amount;
    }

    for (const row of source.purchases) {
      const date = text(row.date) || localDate(row.createdAt);
      if (!inRange(date, start, end)) continue;
      kulakan += number(row.total);
    }

    for (const row of source.payroll) {
      const date = text(row.paymentDate) || localDate(row.createdAt);
      if (!inRange(date, start, end)) continue;
      gaji += number(row.amount);
    }

    for (const row of source.attendance) {
      if (row.reportHidden === true || !text(row.salaryPaymentDate)) continue;

      const legacy = legacyPayrollAmount(row, source.adjustments);
      if (!legacy || !inRange(legacy.date, start, end)) continue;
      gaji += legacy.amount;
    }
  }

  return {
    operasional,
    kulakan,
    gaji,
    lainLain,
    totalProfitExpenses: operasional + gaji + lainLain,
    totalCashExpenses: operasional + kulakan + gaji + lainLain
  };
}

function findMetricValue(labels) {
  const expected = labels.map(label => normalizeCategory(label));
  const metric = [...document.querySelectorAll('#salesReportPrintArea .sales-report-metrics .metric-card')]
    .find(card => expected.includes(normalizeCategory(card.querySelector('span')?.textContent)));

  return numberFromRupiah(metric?.querySelector('strong')?.textContent || '0');
}

function findGrossProfit() {
  return findMetricValue(['Laba Kotor Penjualan', 'Laba Kotor']);
}

function findRevenue() {
  return findMetricValue(['Omzet Penjualan', 'Omzet']);
}

function activeSalesFilterNote() {
  const cashier = text(document.querySelector('#salesReportCashier')?.value);
  const payment = text(document.querySelector('#salesReportPayment')?.value);
  const order = text(document.querySelector('#salesReportOrder')?.value);
  const filtered = [cashier, payment, order].some(value => value && value !== 'all');

  return filtered
    ? 'Laba kotor mengikuti filter penjualan aktif. Biaya tetap dihitung untuk seluruh cabang/periode yang dipilih.'
    : 'Seluruh komponen mengikuti cabang dan periode yang dipilih.';
}

function renderLoading(metrics, start, end) {
  let metric = document.getElementById(METRIC_ID);
  if (!metric) {
    metric = document.createElement('article');
    metric.id = METRIC_ID;
    metric.className = 'card metric-card sales-report-net-profit-loading';
    metrics.append(metric);
  }

  metric.innerHTML = `
    <span>LABA BERSIH</span>
    <strong>Memuat…</strong>
    <small>${start || '-'} s.d. ${end || '-'}</small>
  `;

  let cashMetric = document.getElementById(CASHFLOW_METRIC_ID);
  if (!cashMetric) {
    cashMetric = document.createElement('article');
    cashMetric.id = CASHFLOW_METRIC_ID;
    cashMetric.className = 'card metric-card sales-report-net-profit-loading';
    metrics.append(cashMetric);
  }
  cashMetric.innerHTML = `
    <span>ARUS KAS USAHA</span>
    <strong>Memuat…</strong>
    <small>${start || '-'} s.d. ${end || '-'}</small>
  `;
}

function renderResult(metrics, expenses, grossProfit, revenue, start, end) {
  const netProfit = grossProfit - expenses.totalProfitExpenses;
  const simpleCashFlow = revenue - expenses.totalCashExpenses;
  const profitClass = netProfit < 0 ? 'sales-report-loss' : 'sales-report-profit';
  const cashClass = simpleCashFlow < 0 ? 'sales-report-loss' : 'sales-report-profit';

  let metric = document.getElementById(METRIC_ID);
  if (!metric) {
    metric = document.createElement('article');
    metric.id = METRIC_ID;
    metric.className = 'card metric-card';
    metrics.append(metric);
  }

  metric.classList.remove('sales-report-net-profit-loading');
  metric.innerHTML = `
    <span>LABA BERSIH</span>
    <strong class="${profitClass}">${formatRupiah(netProfit)}</strong>
    <small>Laba kotor − operasional − gaji − lain-lain</small>
  `;

  let cashMetric = document.getElementById(CASHFLOW_METRIC_ID);
  if (!cashMetric) {
    cashMetric = document.createElement('article');
    cashMetric.id = CASHFLOW_METRIC_ID;
    cashMetric.className = 'card metric-card';
    metrics.append(cashMetric);
  }
  cashMetric.innerHTML = `
    <span>ARUS KAS USAHA</span>
    <strong class="${cashClass}">${formatRupiah(simpleCashFlow)}</strong>
    <small>Omzet − seluruh pengeluaran kas periode</small>
  `;

  let detail = document.getElementById(DETAIL_ID);
  if (!detail) {
    detail = document.createElement('article');
    detail.id = DETAIL_ID;
    detail.className = 'card sales-report-net-profit-card';
  }

  const chart = document.getElementById('salesReportRevenueChartV2230') || document.getElementById('salesReportRevenueChartCard');
  const anchor = chart || metrics;
  if (detail.previousElementSibling !== anchor) {
    anchor.insertAdjacentElement('afterend', detail);
  }

  detail.innerHTML = `
    <div class="sales-report-net-profit-header">
      <div>
        <h2>Laba Bersih & Arus Kas Usaha</h2>
        <p class="muted">${start || '-'} s.d. ${end || '-'}</p>
      </div>
      <div>
        <small>LABA BERSIH</small>
        <div class="sales-report-net-profit-value ${profitClass}">${formatRupiah(netProfit)}</div>
      </div>
    </div>

    <div class="sales-report-net-profit-grid">
      <div class="sales-report-net-profit-row">
        <span>Omzet Penjualan</span>
        <strong>${formatRupiah(revenue)}</strong>
        <small>Total penjualan periode</small>
      </div>
      <div class="sales-report-net-profit-row">
        <span>HPP</span>
        <strong>−${formatRupiah(Math.max(0, revenue - grossProfit))}</strong>
        <small>Sudah diperhitungkan dalam laba kotor</small>
      </div>
      <div class="sales-report-net-profit-row">
        <span>Laba Kotor</span>
        <strong>${formatRupiah(grossProfit)}</strong>
        <small>Omzet − HPP penjualan</small>
      </div>
      <div class="sales-report-net-profit-row">
        <span>Operasional</span>
        <strong>−${formatRupiah(expenses.operasional)}</strong>
        <small>Semua kategori selain “Lainnya”</small>
      </div>
      <div class="sales-report-net-profit-row">
        <span>Gaji Karyawan</span>
        <strong>−${formatRupiah(expenses.gaji)}</strong>
        <small>Gaji yang benar-benar tercatat dibayar</small>
      </div>
      <div class="sales-report-net-profit-row">
        <span>Lain-lain</span>
        <strong>−${formatRupiah(expenses.lainLain)}</strong>
        <small>Operasional kategori “Lainnya”</small>
      </div>
      <div class="sales-report-net-profit-row">
        <span>Kulakan</span>
        <strong>${formatRupiah(expenses.kulakan)}</strong>
        <small>Informasi arus kas saja — TIDAK dikurangi lagi dari laba bersih</small>
      </div>
      <div class="sales-report-net-profit-row">
        <span>Total Biaya Laba Bersih</span>
        <strong>−${formatRupiah(expenses.totalProfitExpenses)}</strong>
        <small>Operasional + Gaji + Lain-lain</small>
      </div>
      <div class="sales-report-net-profit-row">
        <span>Arus Kas Usaha</span>
        <strong class="${cashClass}">${formatRupiah(simpleCashFlow)}</strong>
        <small>Omzet − Operasional − Kulakan − Gaji − Lain-lain</small>
      </div>
    </div>

    <p class="sales-report-net-profit-equation">
      LABA BERSIH: ${formatRupiah(grossProfit)} − ${formatRupiah(expenses.operasional)} − ${formatRupiah(expenses.gaji)} − ${formatRupiah(expenses.lainLain)} = <span class="${profitClass}">${formatRupiah(netProfit)}</span>
    </p>
    <p class="muted sales-report-net-profit-note">
      Kulakan tidak dikurangi lagi dari laba bersih karena biaya barang yang terjual sudah masuk ke HPP. Kulakan tetap ditampilkan untuk membantu membaca arus kas. ${activeSalesFilterNote()}
    </p>
    <p class="muted sales-report-net-profit-note">
      Arus Kas Usaha di sini adalah ringkasan sederhana berdasarkan omzet dan pengeluaran usaha pada periode. Saldo kas sebenarnya tetap dapat berbeda karena piutang/hutang, modal, kasbon, transfer, atau transaksi non-tunai.
    </p>
  `;
}

async function enhanceReport() {
  injectStyles();

  const reportArea = document.querySelector('#salesReportPrintArea');
  const metrics = reportArea?.querySelector('.sales-report-metrics');
  if (!reportArea || !metrics) return;

  const start = text(document.querySelector('#salesReportStart')?.value);
  const end = text(document.querySelector('#salesReportEnd')?.value);
  if (!start || !end) return;

  const grossProfit = findGrossProfit();
  const revenue = findRevenue();
  const branchIds = selectedBranchIds();
  const filterSignature = [
    text(document.querySelector('#salesReportCashier')?.value),
    text(document.querySelector('#salesReportPayment')?.value),
    text(document.querySelector('#salesReportOrder')?.value)
  ].join('|');
  const signature = `${start}|${end}|${branchIds.join(',')}|${grossProfit}|${revenue}|${filterSignature}`;

  if (signature === pendingSignature || signature === lastRenderedSignature) return;

  pendingSignature = signature;
  const sequence = ++renderSequence;
  renderLoading(metrics, start, end);

  try {
    const branchData = await Promise.all(
      branchIds.map(loadBranchExpenses)
    );

    if (sequence !== renderSequence || !metrics.isConnected) return;

    const expenses = summarizeExpenses(branchData, start, end);
    renderResult(metrics, expenses, grossProfit, revenue, start, end);
    lastRenderedSignature = signature;
  } catch (error) {
    console.error('Gagal menghitung laba bersih:', error);

    const metric = document.getElementById(METRIC_ID);
    if (metric) {
      metric.classList.remove('sales-report-net-profit-loading');
      metric.innerHTML = `
        <span>LABA BERSIH</span>
        <strong>Gagal dimuat</strong>
        <small>Periksa koneksi data biaya/gaji.</small>
      `;
    }
    const cashMetric = document.getElementById(CASHFLOW_METRIC_ID);
    if (cashMetric) {
      cashMetric.classList.remove('sales-report-net-profit-loading');
      cashMetric.innerHTML = `
        <span>ARUS KAS USAHA</span>
        <strong>Gagal dimuat</strong>
        <small>Periksa koneksi data pengeluaran.</small>
      `;
    }
  } finally {
    if (pendingSignature === signature) pendingSignature = '';
  }
}

function scheduleEnhance() {
  if (scheduled) return;
  scheduled = true;

  requestAnimationFrame(() => {
    scheduled = false;
    enhanceReport();
  });
}

const host = document.querySelector('#viewHost');
if (host) {
  new MutationObserver(scheduleEnhance).observe(host, {
    childList: true,
    subtree: true
  });

  host.addEventListener('change', event => {
    if (event.target?.matches?.('#salesReportStart, #salesReportEnd, #salesReportCashier, #salesReportPayment, #salesReportOrder, #salesReportPreset')) {
      scheduleEnhance();
    }
  });
}

document.querySelector('#branchSelector')?.addEventListener('change', () => {
  branchCache.clear();
  lastRenderedSignature = '';
  pendingSignature = '';
  scheduleEnhance();
});

window.addEventListener('aya-data-changed', () => {
  branchCache.clear();
  lastRenderedSignature = '';
  pendingSignature = '';
  scheduleEnhance();
});

window.addEventListener('pageshow', scheduleEnhance);
scheduleEnhance();
