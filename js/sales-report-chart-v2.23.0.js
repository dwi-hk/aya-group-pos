/*
 * Grafik omzet Laporan Lengkap v2.23.0.
 * Modul ini hanya membaca hasil laporan yang sudah terfilter di layar.
 * Tidak ada pembacaan atau penulisan tambahan ke Firebase.
 */

const CHART_ID = 'salesReportRevenueChartV2230';
const DAY_MS = 86_400_000;
const IDR = new Intl.NumberFormat('id-ID', {
  style: 'currency',
  currency: 'IDR',
  maximumFractionDigits: 0
});
const SHORT_DATE = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'UTC',
  day: '2-digit',
  month: 'short'
});
const MONTH_DATE = new Intl.DateTimeFormat('id-ID', {
  timeZone: 'UTC',
  month: 'short',
  year: 'numeric'
});

function dateFromISO(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value || ''))) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) ? date : null;
}

function isoDate(date) {
  return date.toISOString().slice(0, 10);
}

function addDays(date, days) {
  return new Date(date.getTime() + (days * DAY_MS));
}

function inclusiveDays(start, end) {
  return Math.floor((end.getTime() - start.getTime()) / DAY_MS) + 1;
}

function parseCurrency(value) {
  const negative = String(value || '').includes('-');
  const digits = String(value || '').replace(/[^0-9]/g, '');
  const amount = Number(digits || 0);
  return negative ? -amount : amount;
}

function compactRupiah(value) {
  const absolute = Math.abs(value);
  const sign = value < 0 ? '-' : '';

  if (absolute >= 1_000_000_000) {
    return `${sign}Rp${(absolute / 1_000_000_000).toLocaleString('id-ID', {
      maximumFractionDigits: 1
    })} M`;
  }

  if (absolute >= 1_000_000) {
    return `${sign}Rp${(absolute / 1_000_000).toLocaleString('id-ID', {
      maximumFractionDigits: 1
    })} jt`;
  }

  if (absolute >= 1_000) {
    return `${sign}Rp${(absolute / 1_000).toLocaleString('id-ID', {
      maximumFractionDigits: 1
    })} rb`;
  }

  return `${sign}Rp${absolute.toLocaleString('id-ID')}`;
}

function granularityFor(dayCount) {
  if (dayCount <= 45) return { key: 'daily', label: 'Harian' };
  if (dayCount <= 180) return { key: 'weekly', label: 'Mingguan' };
  return { key: 'monthly', label: 'Bulanan' };
}

function dailySeries(rowsByDate, start, end) {
  const points = [];

  for (let cursor = start; cursor <= end; cursor = addDays(cursor, 1)) {
    const date = isoDate(cursor);
    points.push({
      key: date,
      label: SHORT_DATE.format(cursor),
      value: rowsByDate.get(date) || 0
    });
  }

  return points;
}

function weeklySeries(rowsByDate, start, end) {
  const points = [];

  for (let cursor = start; cursor <= end; cursor = addDays(cursor, 7)) {
    const bucketEnd = addDays(cursor, 6) > end ? end : addDays(cursor, 6);
    let value = 0;

    for (let day = cursor; day <= bucketEnd; day = addDays(day, 1)) {
      value += rowsByDate.get(isoDate(day)) || 0;
    }

    points.push({
      key: isoDate(cursor),
      label: `${SHORT_DATE.format(cursor)}–${SHORT_DATE.format(bucketEnd)}`,
      value
    });
  }

  return points;
}

function monthlySeries(rowsByDate, start, end) {
  const points = [];
  let cursor = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));

  while (cursor <= end) {
    const nextMonth = new Date(Date.UTC(
      cursor.getUTCFullYear(),
      cursor.getUTCMonth() + 1,
      1
    ));
    const bucketStart = cursor < start ? start : cursor;
    const lastOfMonth = addDays(nextMonth, -1);
    const bucketEnd = lastOfMonth > end ? end : lastOfMonth;
    let value = 0;

    for (let day = bucketStart; day <= bucketEnd; day = addDays(day, 1)) {
      value += rowsByDate.get(isoDate(day)) || 0;
    }

    points.push({
      key: `${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}`,
      label: MONTH_DATE.format(cursor),
      value
    });

    cursor = nextMonth;
  }

  return points;
}

function aggregate(rows, start, end, mode) {
  const rowsByDate = new Map(rows.map(row => [row.date, row.value]));

  if (mode.key === 'daily') return dailySeries(rowsByDate, start, end);
  if (mode.key === 'weekly') return weeklySeries(rowsByDate, start, end);
  return monthlySeries(rowsByDate, start, end);
}

function findDailyRows(content) {
  const article = [...content.querySelectorAll('article')].find(candidate =>
    candidate.querySelector('h2')?.textContent.trim() === 'Penjualan Harian'
  );
  const table = article?.querySelector('table');
  if (!table) return [];

  const headings = [...table.querySelectorAll('thead th')]
    .map(cell => cell.textContent.trim().toLocaleLowerCase('id-ID'));
  const dateIndex = headings.indexOf('tanggal');
  const revenueIndex = headings.indexOf('omzet');
  if (dateIndex < 0 || revenueIndex < 0) return [];

  return [...table.querySelectorAll('tbody tr')].flatMap(row => {
    const cells = [...row.querySelectorAll('td')];
    const date = cells[dateIndex]?.textContent.trim() || '';
    if (!dateFromISO(date) || !cells[revenueIndex]) return [];
    return [{ date, value: parseCurrency(cells[revenueIndex].textContent) }];
  });
}

function niceMaximum(value) {
  if (value <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const normalized = value / magnitude;
  const step = normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10;
  return step * magnitude;
}

function escapeXML(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function chartSVG(points) {
  const width = 960;
  const height = 360;
  const left = 92;
  const right = 28;
  const top = 28;
  const bottom = 66;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const maximum = niceMaximum(Math.max(...points.map(point => point.value), 0));
  const xAt = index => points.length <= 1
    ? left + (plotWidth / 2)
    : left + ((index / (points.length - 1)) * plotWidth);
  const yAt = value => top + plotHeight - ((Math.max(0, value) / maximum) * plotHeight);
  const coordinates = points.map((point, index) => ({
    ...point,
    x: xAt(index),
    y: yAt(point.value)
  }));
  const labelEvery = Math.max(1, Math.ceil(points.length / 8));
  const grid = Array.from({ length: 5 }, (_, index) => {
    const ratio = index / 4;
    const y = top + (ratio * plotHeight);
    const value = maximum * (1 - ratio);
    return `
      <line x1="${left}" y1="${y}" x2="${width - right}" y2="${y}" class="sales-chart-grid" />
      <text x="${left - 12}" y="${y + 4}" text-anchor="end" class="sales-chart-axis">${escapeXML(compactRupiah(value))}</text>
    `;
  }).join('');
  const line = coordinates.map((point, index) =>
    `${index ? 'L' : 'M'} ${point.x.toFixed(2)} ${point.y.toFixed(2)}`
  ).join(' ');
  const area = coordinates.length
    ? `M ${coordinates[0].x.toFixed(2)} ${(top + plotHeight).toFixed(2)} ${line.replace(/^M/, 'L')} L ${coordinates.at(-1).x.toFixed(2)} ${(top + plotHeight).toFixed(2)} Z`
    : '';
  const labels = coordinates.map((point, index) => {
    if (index % labelEvery !== 0 && index !== coordinates.length - 1) return '';
    return `<text x="${point.x}" y="${height - 28}" text-anchor="middle" class="sales-chart-axis sales-chart-x-label">${escapeXML(point.label)}</text>`;
  }).join('');
  const dots = coordinates.map(point => `
    <circle cx="${point.x}" cy="${point.y}" r="5" class="sales-chart-point">
      <title>${escapeXML(point.label)}: ${escapeXML(IDR.format(point.value))}</title>
    </circle>
  `).join('');

  return `
    <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Grafik omzet penjualan" preserveAspectRatio="xMidYMid meet">
      <defs>
        <linearGradient id="salesChartAreaGradientV2230" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#f57c00" stop-opacity="0.32" />
          <stop offset="100%" stop-color="#f57c00" stop-opacity="0.03" />
        </linearGradient>
      </defs>
      ${grid}
      ${area ? `<path d="${area}" class="sales-chart-area" />` : ''}
      ${line ? `<path d="${line}" class="sales-chart-line" />` : ''}
      ${dots}
      ${labels}
    </svg>
  `;
}

function ensureStyles() {
  if (document.querySelector('#salesReportChartStylesV2230')) return;

  const style = document.createElement('style');
  style.id = 'salesReportChartStylesV2230';
  style.textContent = `
    .sales-report-revenue-chart { margin-top: 16px; overflow: hidden; }
    .sales-report-chart-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 18px; margin-bottom: 14px; }
    .sales-report-chart-heading h2 { margin: 0 0 5px; }
    .sales-report-chart-heading p { margin: 0; }
    .sales-report-chart-total { flex: 0 0 auto; text-align: right; }
    .sales-report-chart-total span { display: block; color: var(--muted, #64748b); font-size: .82rem; }
    .sales-report-chart-total strong { display: block; color: #c2410c; font-size: clamp(1.15rem, 2.5vw, 1.7rem); }
    .sales-report-chart-figure { min-width: 640px; margin: 0; }
    .sales-report-chart-scroll { overflow-x: auto; padding-bottom: 3px; }
    .sales-report-chart-figure svg { display: block; width: 100%; height: auto; min-height: 250px; }
    .sales-chart-grid { stroke: #e2e8f0; stroke-width: 1; }
    .sales-chart-axis { fill: #64748b; font: 12px system-ui, sans-serif; }
    .sales-chart-x-label { font-size: 11px; }
    .sales-chart-area { fill: url(#salesChartAreaGradientV2230); }
    .sales-chart-line { fill: none; stroke: #ea580c; stroke-width: 4; stroke-linecap: round; stroke-linejoin: round; }
    .sales-chart-point { fill: #fff; stroke: #ea580c; stroke-width: 3; }
    .sales-report-chart-empty { margin: 8px 0 0; text-align: center; }
    @media (max-width: 720px) {
      .sales-report-chart-heading { flex-direction: column; }
      .sales-report-chart-total { text-align: left; }
      .sales-report-chart-figure { min-width: 600px; }
    }
    @media print {
      .sales-report-chart-scroll { overflow: visible; }
      .sales-report-chart-figure { min-width: 0; }
    }
  `;
  document.head.append(style);
}

function renderChart() {
  const content = document.querySelector('#salesReportContent');
  const metrics = content?.querySelector('.sales-report-metrics');
  if (!content || !metrics) return;

  const startInput = document.querySelector('#salesReportStart');
  const endInput = document.querySelector('#salesReportEnd');
  const start = dateFromISO(startInput?.value);
  const end = dateFromISO(endInput?.value);
  if (!start || !end || start > end) return;

  const rows = findDailyRows(content);
  const dayCount = inclusiveDays(start, end);
  const mode = granularityFor(dayCount);
  const points = aggregate(rows, start, end, mode);
  const total = points.reduce((result, point) => result + point.value, 0);
  const signature = JSON.stringify({
    start: isoDate(start),
    end: isoDate(end),
    mode: mode.key,
    points: points.map(point => [point.key, point.value])
  });
  let chart = content.querySelector(`#${CHART_ID}`);

  if (chart?.dataset.signature === signature) return;
  if (!chart) {
    chart = document.createElement('article');
    chart.id = CHART_ID;
    chart.className = 'card sales-report-revenue-chart';
  }

  chart.dataset.signature = signature;
  chart.innerHTML = `
    <div class="sales-report-chart-heading">
      <div>
        <h2>Grafik Omzet Penjualan</h2>
        <p class="muted">Tampilan ${mode.label.toLocaleLowerCase('id-ID')} untuk periode ${dayCount.toLocaleString('id-ID')} hari.</p>
      </div>
      <div class="sales-report-chart-total">
        <span>Total Omzet</span>
        <strong>${IDR.format(total)}</strong>
      </div>
    </div>
    <div class="sales-report-chart-scroll">
      <figure class="sales-report-chart-figure">
        ${chartSVG(points)}
      </figure>
    </div>
    ${rows.length ? '' : '<p class="muted sales-report-chart-empty">Belum ada omzet pada periode dan filter ini.</p>'}
  `;

  if (!chart.isConnected) metrics.insertAdjacentElement('afterend', chart);
}

function startObserver() {
  ensureStyles();
  let scheduled = false;
  const scheduleRender = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      renderChart();
    });
  };

  new MutationObserver(scheduleRender).observe(document.body, {
    childList: true,
    subtree: true
  });
  document.addEventListener('change', event => {
    if (event.target.closest('.sales-report-filter')) scheduleRender();
  });
  scheduleRender();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startObserver, { once: true });
  } else {
    startObserver();
  }
}

