// ==UserScript==
// @name         SalesDrive (biks) Suite: Договір Оренди + Штрихкоди
// @namespace    https://biks.salesdrive.me/
// @version      6.8.0
// @description  Помічник для SalesDrive: договори оренди, пам'ятки/інструкції (товари, тарифи й прив'язка інструкцій — з Google-таблиці, шаблони — з GitHub) та штрихкоди на чеках PDF.
// @author       You & Sapan
// @match        https://*.salesdrive.me/*
// @grant        GM_addStyle
// @grant        GM_xmlhttpRequest
// @connect      docs.google.com
// @connect      googleusercontent.com
// @connect      raw.githubusercontent.com
// @updateURL    https://raw.githubusercontent.com/Crep3s/onesapan_orenda/main/salesdrive.user.js
// @downloadURL  https://raw.githubusercontent.com/Crep3s/onesapan_orenda/main/salesdrive.user.js
// ==/UserScript==

(function() {
    'use strict';

    const pathname = window.location.pathname;

    // =========================================================================
    // МОДУЛЬ 1: ШТРИХКОД НА ТОВАРНИЙ ЧЕК (PDF)
    // Бібліотеки завантажуються виключно тут, не сповільнюючи CRM
    // =========================================================================
    if (pathname.includes('/order-print/print/') || pathname.includes('/order-print/file-multiple/')) {
        initBarcodeModule();
        return;
    }

    async function initBarcodeModule() {
        if (document.body && document.body.hasAttribute('data-barcode-processed')) return;
        if (document.body) document.body.setAttribute('data-barcode-processed', 'true');

        GM_addStyle(`
            #gm-processing-overlay {
                position: fixed; top: 0; left: 0; width: 100vw; height: 100vh;
                background: #525659; z-index: 999999;
                display: flex; flex-direction: column; align-items: center; justify-content: center;
                color: white; font-family: sans-serif; font-size: 18px;
            }
            .gm-spinner {
                border: 4px solid rgba(255,255,255,0.3); border-radius: 50%;
                border-top: 4px solid white; width: 40px; height: 40px;
                animation: gm-spin 1s linear infinite; margin-bottom: 15px;
            }
            @keyframes gm-spin { 0% { transform: rotate(0deg); } 100% { transform: rotate(360deg); } }
        `);

        const showLoading = (msg = 'Обробка штрихкодів...') => {
            let overlay = document.getElementById('gm-processing-overlay');
            if (!overlay) {
                overlay = document.createElement('div');
                overlay.id = 'gm-processing-overlay';
                overlay.innerHTML = `<div class="gm-spinner"></div><div id="gm-proc-text">${msg}</div>`;
                document.documentElement.appendChild(overlay);
            } else {
                const textEl = document.getElementById('gm-proc-text');
                if (textEl) textEl.textContent = msg;
            }
        };

        const showErrorMessage = (message) => {
            const overlay = document.getElementById('gm-processing-overlay');
            if (overlay) {
                overlay.innerHTML = `<div style="background:#fff;padding:20px;border-radius:5px;color:#d32f2f;max-width:600px;text-align:center;">
                    <h3 style="margin-top:0;">Помилка обробки PDF</h3><p>${message}</p>
                </div>`;
            } else {
                alert('Помилка: ' + message);
            }
        };

        showLoading('Завантаження бібліотек обробки PDF...');

        function loadScript(src) {
            return new Promise((resolve, reject) => {
                if (document.querySelector(`script[src="${src}"]`)) return resolve();
                const s = document.createElement('script');
                s.src = src;
                s.async = true;
                s.onload = () => resolve();
                s.onerror = () => reject(new Error(`Не вдалося завантажити: ${src}`));
                (document.head || document.documentElement).appendChild(s);
            });
        }

        try {
            await Promise.all([
                loadScript('https://unpkg.com/pdf-lib@1.17.1/dist/pdf-lib.min.js'),
                loadScript('https://cdn.jsdelivr.net/npm/jsbarcode@3.11.5/dist/JsBarcode.all.min.js'),
                loadScript('https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.min.js')
            ]);
        } catch (err) {
            showErrorMessage(err.message);
            return;
        }

        const PDFLib = window.PDFLib || (typeof unsafeWindow !== 'undefined' && unsafeWindow.PDFLib);
        const JsBarcode = window.JsBarcode || (typeof unsafeWindow !== 'undefined' && unsafeWindow.JsBarcode);
        const pdfjsLib = window.pdfjsLib || (typeof unsafeWindow !== 'undefined' && unsafeWindow.pdfjsLib);

        if (!PDFLib || !JsBarcode || !pdfjsLib) {
            showErrorMessage('Не вдалося ініціалізувати модулі PDF.');
            return;
        }

        pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/pdf.worker.min.js';

        const BARCODE_WIDTH = 100;
        const BARCODE_HEIGHT = 40;
        const MARGIN_TOP = 52;
        const MARGIN_RIGHT = 43;

        const replacePdfOnPage = (pdfBytes) => {
            const blob = new Blob([pdfBytes], { type: 'application/pdf' });
            const newPdfUrl = URL.createObjectURL(blob);
            const iframe = document.createElement('iframe');
            iframe.src = newPdfUrl;
            iframe.style.cssText = 'position:fixed; top:0; left:0; width:100vw; height:100vh; border:none; z-index: 10;';

            document.documentElement.innerHTML = '';
            const newBody = document.createElement('body');
            newBody.style.cssText = 'margin:0;overflow:hidden;background:#525659;';
            newBody.appendChild(iframe);
            document.documentElement.appendChild(newBody);
        };

        const barcodeCanvas = document.createElement('canvas');
        const BARCODE_PREFIX = 'ORD';
        const getBarcodePng = async (pdfDoc, orderId) => {
            JsBarcode(barcodeCanvas, BARCODE_PREFIX + orderId, { format: 'CODE128', displayValue: false, fontSize: 18, margin: 0 });
            return await pdfDoc.embedPng(barcodeCanvas.toDataURL('image/png'));
        };

        const handleSinglePage = async () => {
            try {
                showLoading('Генерація штрихкоду чека...');
                const orderId = window.location.pathname.split('/')[4];
                if (!orderId || !/^\d+$/.test(orderId)) throw new Error('Не вдалося знайти номер замовлення в URL.');

                const response = await fetch(window.location.href, { cache: 'force-cache' });
                const originalPdfBytes = await response.arrayBuffer();
                const pdfDoc = await PDFLib.PDFDocument.load(originalPdfBytes);

                const pngImage = await getBarcodePng(pdfDoc, orderId);
                const pages = pdfDoc.getPages();

                if (pages.length > 0) {
                    const { width, height } = pages[0].getSize();
                    pages[0].drawImage(pngImage, {
                        x: width - BARCODE_WIDTH - MARGIN_RIGHT,
                        y: height - BARCODE_HEIGHT - MARGIN_TOP,
                        width: BARCODE_WIDTH,
                        height: BARCODE_HEIGHT
                    });
                }

                replacePdfOnPage(await pdfDoc.save());
            } catch (error) {
                console.error(error);
                showErrorMessage(error.message);
            }
        };

        const handleMultiPage = async () => {
            try {
                showLoading('Розпізнавання та нанесення штрихкодів...');
                const response = await fetch(window.location.href, { cache: 'force-cache' });
                const originalPdfBytes = await response.arrayBuffer();

                const [pdfDoc, pdfjsDoc] = await Promise.all([
                    PDFLib.PDFDocument.load(originalPdfBytes),
                    pdfjsLib.getDocument({ data: new Uint8Array(originalPdfBytes) }).promise
                ]);

                const numPages = pdfjsDoc.numPages;
                const extractPromises = [];

                for (let i = 1; i <= numPages; i++) {
                    extractPromises.push(
                        pdfjsDoc.getPage(i)
                            .then(page => page.getTextContent())
                            .then(textContent => {
                                const pageText = textContent.items.map(item => item.str).join(' ');
                                const match = pageText.match(/Товарний чек №\s*(\d+)/);
                                return match ? match[1] : null;
                            })
                    );
                }

                const orderIds = await Promise.all(extractPromises);
                const pages = pdfDoc.getPages();

                for (let i = 0; i < pages.length; i++) {
                    const orderId = orderIds[i];
                    if (!orderId) continue;

                    const pngImage = await getBarcodePng(pdfDoc, orderId);
                    const { width, height } = pages[i].getSize();

                    pages[i].drawImage(pngImage, {
                        x: width - BARCODE_WIDTH - MARGIN_RIGHT,
                        y: height - BARCODE_HEIGHT - MARGIN_TOP,
                        width: BARCODE_WIDTH,
                        height: BARCODE_HEIGHT
                    });
                }

                replacePdfOnPage(await pdfDoc.save());
            } catch (error) {
                console.error(error);
                showErrorMessage(error.message);
            }
        };

        if (pathname.includes('/print/')) {
            handleSinglePage();
        } else if (pathname.includes('/file-multiple/')) {
            handleMultiPage();
        }
    }


    // =========================================================================
    // МОДУЛЬ 2: ГЕНЕРАТОР ДОГОВОРІВ ОРЕНДИ ТА ПАМ'ЯТОК (CRM SALESDRIVE)
    //
    // Скрипт — лише «рушій». Товари, тарифи та файли інструкцій (колонка tutorial)
    // живуть у Google-таблиці, шаблони та інструкції — у GitHub-репозиторії:
    //   rental_config.json        — посилання на таблицю, список шаблонів
    //   template_*.html           — тексти договорів/актів з {{змінними}}
    //   Tutorial-*.html           — пам'ятки/інструкції з {{змінними}} (задаються в таблиці)
    // =========================================================================

    const REPO_RAW = 'https://raw.githubusercontent.com/Crep3s/onesapan_orenda/main/';
    const CONFIG_FILE = 'rental_config.json';
    const CACHE_PREFIX = 'sd_rent_cache_v1:';
    const FETCH_WAIT_MS = 1500;
    const FETCH_MAX_MS = 20000;
    const MONTHS_GEN = ['січня', 'лютого', 'березня', 'квітня', 'травня', 'червня', 'липня', 'серпня', 'вересня', 'жовтня', 'листопада', 'грудня'];

    const pad2 = n => String(n).padStart(2, '0');

    // ---------------------------------------------------------------- утиліти

    function escapeHtml(s) {
        return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    }

    function isEmpty(v) {
        return v == null || v === '' || (typeof v === 'number' && isNaN(v));
    }

    function toNumber(v) {
        if (typeof v === 'number') return v;
        if (v == null) return NaN;
        let s = String(v).replace(/[^\d,.-]/g, '');
        if (s.includes(',') && s.includes('.')) {
            s = s.lastIndexOf(',') > s.lastIndexOf('.') ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
        } else {
            s = s.replace(',', '.');
        }
        return s === '' || s === '-' ? NaN : Number(s);
    }

    function todayLocalISO() {
        const d = new Date();
        return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    }

    function parseLocalDate(iso) {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
        return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
    }

    function parseLocalDateTime(v) {
        const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(v || '');
        return m ? new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : null;
    }

    function formatDateTimeLocal(d) {
        return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + 'T' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    }

    function formatBeauty(d) {
        return pad2(d.getDate()) + '.' + pad2(d.getMonth() + 1) + '.' + d.getFullYear() + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    }

    // ---------------------------------------------------------------- гроші

    function groupThousands(n) {
        return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '\u00A0');
    }

    function splitMoney(n) {
        const kop = Math.round(toNumber(n) * 100);
        return { uah: Math.floor(kop / 100), kop: kop % 100 };
    }

    function formatMoney(n) {
        const { uah, kop } = splitMoney(n);
        return groupThousands(uah) + ',' + pad2(kop) + ' грн';
    }

    const W_ONES_M = ['', 'один', 'два', 'три', 'чотири', "п'ять", 'шість', 'сім', 'вісім', "дев'ять"];
    const W_ONES_F = ['', 'одна', 'дві', 'три', 'чотири', "п'ять", 'шість', 'сім', 'вісім', "дев'ять"];
    const W_TEENS = ['десять', 'одинадцять', 'дванадцять', 'тринадцять', 'чотирнадцять', "п'ятнадцять", 'шістнадцять', 'сімнадцять', 'вісімнадцять', "дев'ятнадцять"];
    const W_TENS = ['', '', 'двадцять', 'тридцять', 'сорок', "п'ятдесят", 'шістдесят', 'сімдесят', 'вісімдесят', "дев'яносто"];
    const W_HUNDREDS = ['', 'сто', 'двісті', 'триста', 'чотириста', "п'ятсот", 'шістсот', 'сімсот', 'вісімсот', "дев'ятсот"];
    const W_SCALES = [
        { fem: true, forms: ['гривня', 'гривні', 'гривень'] },
        { fem: true, forms: ['тисяча', 'тисячі', 'тисяч'] },
        { fem: false, forms: ['мільйон', 'мільйони', 'мільйонів'] },
        { fem: false, forms: ['мільярд', 'мільярди', 'мільярдів'] }
    ];

    function pluralUA(n, forms) {
        const a = n % 100, b = n % 10;
        if (a >= 11 && a <= 19) return forms[2];
        if (b === 1) return forms[0];
        if (b >= 2 && b <= 4) return forms[1];
        return forms[2];
    }

    function triadWords(n, fem) {
        const h = Math.floor(n / 100), t = Math.floor((n % 100) / 10), o = n % 10;
        const w = [];
        if (h) w.push(W_HUNDREDS[h]);
        if (t === 1) w.push(W_TEENS[o]);
        else {
            if (t) w.push(W_TENS[t]);
            if (o) w.push((fem ? W_ONES_F : W_ONES_M)[o]);
        }
        return w.join(' ');
    }

    function uahWords(n) {
        if (n === 0) return 'нуль гривень';
        const parts = [];
        let rest = n, i = 0;
        while (rest > 0 && i < W_SCALES.length) {
            const tr = rest % 1000;
            if (tr || i === 0) {
                parts.unshift([triadWords(tr, W_SCALES[i].fem), pluralUA(tr, W_SCALES[i].forms)].filter(Boolean).join(' '));
            }
            rest = Math.floor(rest / 1000);
            i++;
        }
        return parts.join(' ');
    }

    function formatMoneyWords(n) {
        const { uah, kop } = splitMoney(n);
        return formatMoney(n) + ' (' + uahWords(uah) + ' ' + pad2(kop) + ' коп.)';
    }

    // ---------------------------------------------------------------- тарифи

    const dobaGen = n => (n % 10 === 1 && n % 100 !== 11) ? 'доби' : 'діб';

    function parseInlineTariff(raw) {
        if (raw == null) return null;
        const s = String(raw).trim();
        if (!s) return null;

        if (/^[\d\s.,]+$/.test(s)) {
            const p = toNumber(s);
            return (!isNaN(p) && p >= 0) ? { mode: 'byTotalLength', tiers: [{ from: 1, perDay: p }] } : null;
        }

        if (/[,;]/.test(s)) {
            const parts = s.split(/[,;]+/).map(x => x.trim()).filter(Boolean);
            const tiers = [];
            for (const part of parts) {
                const m = /^(\d+)(?:\s*[-–—]\s*\d+|\s*\+)?\s*[:=]\s*([\d\s.]+)$/.exec(part);
                if (!m) return null;
                const from = parseInt(m[1], 10);
                const perDay = toNumber(m[2]);
                if (!(from >= 1) || isNaN(perDay) || perDay < 0) return null;
                tiers.push({ from, perDay });
            }
            return tiers.length ? { mode: 'byTotalLength', tiers } : null;
        }

        if (s.includes('+')) {
            const parts = s.split('+').map(x => x.trim()).filter(Boolean);
            const tiers = [];
            for (let i = 0; i < parts.length; i++) {
                const part = parts[i];
                const m = /^(\d+)\s*[:=]\s*([\d\s.,]+)$/.exec(part);
                if (m) {
                    const from = parseInt(m[1], 10);
                    const perDay = toNumber(m[2]);
                    if (!(from >= 1) || isNaN(perDay) || perDay < 0) return null;
                    tiers.push({ from, perDay });
                } else if (/^[\d\s.,]+$/.test(part)) {
                    const perDay = toNumber(part);
                    if (isNaN(perDay) || perDay < 0) return null;
                    tiers.push({ from: i + 1, perDay });
                } else {
                    return null;
                }
            }
            return tiers.length ? { mode: 'tiered', tiers } : null;
        }

        const single = /^(\d+)\s*[:=]\s*([\d\s.,]+)$/.exec(s);
        if (single) {
            const from = parseInt(single[1], 10);
            const perDay = toNumber(single[2]);
            if (from >= 1 && !isNaN(perDay) && perDay >= 0) {
                return { mode: 'byTotalLength', tiers: [{ from, perDay }] };
            }
        }

        return null;
    }

    function resolveTariff(config, spec) {
        if (!spec) return null;
        if (config.tariffs && config.tariffs[spec]) return config.tariffs[spec];
        return parseInlineTariff(spec);
    }

    function sortedTiers(tariff) {
        return [...tariff.tiers].sort((a, b) => a.from - b.from);
    }

    function rateForDay(tiers, d) {
        let r = tiers[0].perDay;
        for (const t of tiers) if (d >= t.from) r = t.perDay;
        return r;
    }

    function computeRent(tariff, startVal, endVal) {
        const start = parseLocalDateTime(startVal);
        const end = parseLocalDateTime(endVal);
        let days = 1, warning = '';
        if (start && end) {
            const hours = (end - start) / 36e5;
            if (hours <= 0) warning = 'Кінець оренди раніше за початок!';
            days = Math.max(1, Math.ceil(hours / 24));
        }
        const tiers = sortedTiers(tariff);
        let price = 0;
        if (tariff.mode === 'byTotalLength') {
            price = rateForDay(tiers, days) * days;
        } else {
            for (let d = 1; d <= days; d++) price += rateForDay(tiers, d);
        }
        return { start, end, days, price, rate: rateForDay(tiers, days), warning };
    }

    function joinUA(parts) {
        return parts.length < 2 ? parts.join('') : parts.slice(0, -1).join(', ') + ' та ' + parts[parts.length - 1];
    }

    function tariffText(tariff) {
        if (tariff.text) return tariff.text;
        const tiers = sortedTiers(tariff);
        if (tiers.length === 1) return `${formatMoney(tiers[0].perDay)} за добу`;
        const parts = tiers.map((t, i) => {
            const to = i < tiers.length - 1 ? tiers[i + 1].from - 1 : null;
            const p = formatMoney(t.perDay);
            if (tariff.mode === 'byTotalLength') {
                if (to == null) return `${p} за добу (при оренді від ${t.from} ${dobaGen(t.from)} і більше)`;
                if (t.from === 1) return `${p} за добу (при оренді строком до ${to} ${dobaGen(to)} включно)`;
                return `${p} за добу (при оренді від ${t.from} до ${to} ${dobaGen(to)} включно)`;
            }
            if (t.from === 1 && to === 1) return `${p} за першу добу`;
            if (to == null) return t.from === 2 ? `${p} за кожну наступну добу` : `${p} за кожну добу, починаючи з ${t.from}-ї`;
            if (t.from === to) return `${p} за ${t.from}-у добу`;
            return `${p} за кожну добу з ${t.from}-ї по ${to}-у`;
        });
        return joinUA(parts);
    }

    function tariffHtml(tariff) {
        if (tariff.text || tariff.mode !== 'byTotalLength') return '<strong>' + escapeHtml(tariffText(tariff)) + '</strong>';
        const tiers = sortedTiers(tariff);
        const b = p => '<strong>' + escapeHtml(formatMoney(p)) + '/доба</strong>';
        if (tiers.length === 1) return b(tiers[0].perDay);
        const days = n => n + ' ' + pluralUA(n, ['доба', 'доби', 'діб']);
        const range = (from, to) => from === to ? days(to) : from + '–' + days(to);
        const parts = tiers.map((t, i) => {
            const to = i < tiers.length - 1 ? tiers[i + 1].from - 1 : null;
            if (to == null) return `${b(t.perDay)} (від ${t.from} ${dobaGen(t.from)} і більше)`;
            return `${b(t.perDay)} (${i === 0 ? 'при оренді ' : ''}${range(t.from, to)})`;
        });
        return joinUA(parts);
    }

    // ---------------------------------------------------------------- оснастка (галочки в акті)

    function extrasOf(tpl) {
        const ex = tpl && tpl.extras;
        if (!ex || !Array.isArray(ex.groups)) return null;
        const groups = ex.groups
            .filter(g => g && Array.isArray(g.items))
            .map((g, gi) => ({
                ...g,
                items: g.items.filter(x => x && x.name).map((x, xi) => ({ ...x, id: String(x.id || `g${gi}_${xi}`) }))
            }))
            .filter(g => g.items.length);
        return groups.length ? { ...ex, groups } : null;
    }

    function extrasPriceLabel(g, x) {
        const rent = escapeHtml(String(x.rent ?? '')), rep = escapeHtml(String(x.replace ?? ''));
        return g.perDay
            ? `(+${rent} грн/доба / повна заміна при поломці: <strong>${rep} грн</strong>)`
            : `(+${rent} / зам. ${rep} грн)`;
    }

    function extrasTablesHtml(extras, selected) {
        const cell = (g, x) => x
            ? `<span class="chk-box">${selected.has(x.id) ? '✓' : '&nbsp;'}</span><strong>${escapeHtml(x.name)}</strong> <span class="bit-price">${extrasPriceLabel(g, x)}</span>`
            : '';
        return extras.groups.map(g => {
            const two = g.columns === 2;
            let rows = '';
            if (two) {
                const half = Math.ceil(g.items.length / 2);
                for (let i = 0; i < half; i++) rows += `<tr><td>${cell(g, g.items[i])}</td><td>${cell(g, g.items[i + half])}</td></tr>`;
            } else {
                rows = g.items.map(x => `<tr><td>${cell(g, x)}</td></tr>`).join('');
            }
            return (g.title ? `<div class="bits-section-title">${escapeHtml(g.title)}</div>` : '')
                + `<table class="bits-table${two ? ' two-col' : ''}">${rows}</table>`;
        }).join('');
    }

    function extrasTotal(extras, selected, days) {
        let total = 0, count = 0;
        if (!extras) return { total, count };
        for (const g of extras.groups) for (const x of g.items) {
            if (!selected.has(x.id)) continue;
            const r = toNumber(x.rent) || 0;
            total += g.perDay ? r * days : r;
            count++;
        }
        return { total, count };
    }

    // ---------------------------------------------------------------- шаблонізатор

    class SafeHtml {
        constructor(html) { this.html = html; }
    }

    const TPL_FILTERS = {
        money: v => formatMoney(v),
        words: v => formatMoneyWords(v),
        num: v => groupThousands(Math.round(toNumber(v))),
        md: v => new SafeHtml(escapeHtml(String(v).replace(/[\s.]+$/, ''))
            .replace(/\*\*([^*]+?)\*\*/g, '<strong>$1</strong>')
            .replace(/\r?\n/g, '<br>'))
    };
    const TPL_NUMERIC = new Set(['money', 'words', 'num']);

    function compileTemplate(src) {
        const tokens = [];
        const re = /\{\{([^{}]+)\}\}/g;
        let last = 0, m;
        while ((m = re.exec(src))) {
            if (m.index > last) tokens.push({ t: 'text', v: src.slice(last, m.index) });
            tokens.push({ t: 'tag', v: m[1].trim() });
            last = re.lastIndex;
        }
        if (last < src.length) tokens.push({ t: 'text', v: src.slice(last) });

        let i = 0, stopTag = null;
        function parse(inBlock) {
            const nodes = [];
            while (i < tokens.length) {
                const tk = tokens[i++];
                if (tk.t === 'text') { nodes.push(tk); continue; }
                const v = tk.v;
                const ifm = /^#(if|unless)\s+(.+)$/.exec(v);
                if (ifm) {
                    const node = { t: 'if', neg: ifm[1] === 'unless', cond: ifm[2].trim(), yes: parse(true), no: [] };
                    if (stopTag === 'else') node.no = parse(true);
                    if (stopTag !== '/if' && stopTag !== '/unless') throw new Error(`Не закритий блок {{#${ifm[1]} ${node.cond}}}`);
                    nodes.push(node);
                    continue;
                }
                if (v === 'else' || v === '/if' || v === '/unless') {
                    if (!inBlock) throw new Error(`Зайвий тег {{${v}}}`);
                    stopTag = v;
                    return nodes;
                }
                nodes.push({ t: 'var', v });
            }
            if (inBlock) throw new Error('Не закритий блок {{#if …}}');
            return nodes;
        }
        return parse(false);
    }

    function getPath(obj, path) {
        return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
    }

    function renderTemplate(nodes, ctx) {
        const num = { sec: 0, cl: 0 };
        const out = [];
        (function walk(list) {
            for (const n of list) {
                if (n.t === 'text') { out.push(n.v); continue; }
                if (n.t === 'if') {
                    const v = getPath(ctx, n.cond);
                    const truthy = !isEmpty(v) && v !== false && v !== 0;
                    walk(truthy !== n.neg ? n.yes : n.no);
                    continue;
                }
                if (n.v === 'sec') { num.sec++; num.cl = 0; out.push(num.sec + '.'); continue; }
                if (n.v === 'cl') { num.cl++; out.push(num.sec + '.' + num.cl + '.'); continue; }
                if (n.v === 'reset') { num.sec = 0; num.cl = 0; continue; }

                const [path, ...filters] = n.v.split('|').map(s => s.trim());
                let v = getPath(ctx, path);
                if (v instanceof SafeHtml) { out.push(v.html); continue; }
                let blank = 8;
                const fns = [];
                let numeric = false;
                for (const f of filters) {
                    const [name, arg] = f.split(':').map(s => s.trim());
                    if (name === 'blank') blank = parseInt(arg, 10) || 8;
                    else if (TPL_FILTERS[name]) { fns.push(TPL_FILTERS[name]); if (TPL_NUMERIC.has(name)) numeric = true; }
                    else { out.push(`[невідомий фільтр «${escapeHtml(name)}»]`); v = null; }
                }
                if (isEmpty(v) || (typeof v === 'string' && !v.trim()) || (numeric && isNaN(toNumber(v)))) { out.push('_'.repeat(blank)); continue; }
                for (const fn of fns) v = fn(v);
                if (v instanceof SafeHtml) { out.push(v.html); continue; }
                out.push(escapeHtml(v).replace(/\n/g, '<br>'));
            }
        })(nodes);
        return out.join('');
    }

    // ---------------------------------------------------------------- завантаження з GitHub

    function fetchViaFetch(url, timeoutMs) {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), timeoutMs);
        return fetch(url, { cache: 'no-store', signal: ctrl.signal })
            .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.text(); })
            .catch(e => { throw new Error(e.name === 'AbortError' ? 'таймаут' : (e.message || 'помилка')); })
            .finally(() => clearTimeout(timer));
    }

    function fetchViaGM(url, timeoutMs) {
        return new Promise((resolve, reject) => {
            try {
                GM_xmlhttpRequest({
                    method: 'GET', url, timeout: timeoutMs,
                    onload: r => (r.status >= 200 && r.status < 300) ? resolve(r.responseText) : reject(new Error('HTTP ' + r.status)),
                    onerror: r => reject(new Error((r && r.error) || 'доступ заблоковано або мережева помилка')),
                    ontimeout: () => reject(new Error('таймаут (можливо, Tampermonkey чекає дозволу на домен)'))
                });
            } catch (e) {
                reject(new Error(e.message || 'не вдалося запустити'));
            }
        });
    }

    function fetchUrl(url, timeoutMs) {
        const started = Date.now();
        const tries = [['fetch', fetchViaFetch(url, timeoutMs)]];
        if (typeof GM_xmlhttpRequest === 'function') tries.push(['Tampermonkey', fetchViaGM(url, timeoutMs)]);
        return new Promise((resolve, reject) => {
            const errors = [];
            tries.forEach(([label, p]) => p.then(resolve, e => {
                errors.push(`${label}: ${e.message}`);
                if (errors.length === tries.length) {
                    reject(new Error(errors.join('; ') + ` [${((Date.now() - started) / 1000).toFixed(1)} с]`));
                }
            }));
        });
    }

    const repoUrl = file => REPO_RAW + encodeURIComponent(file) + '?t=' + Date.now();

    async function loadResource(name, url, parse, warnings, ctx = {}) {
        const key = CACHE_PREFIX + name;
        let cached = null;
        try { cached = localStorage.getItem(key); } catch { /* ignore */ }

        if (ctx.cacheOnly) {
            if (cached == null) throw new Error(`«${name}»: немає збереженої копії`);
            return parse(cached);
        }

        const fresh = fetchUrl(url, FETCH_MAX_MS).then(text => {
            const value = parse(text);
            try { localStorage.setItem(key, text); } catch { /* ignore */ }
            return value;
        });
        fresh.catch(() => {});

        if (cached == null) {
            try { return await fresh; } catch (e) { throw new Error(`«${name}»: ${e.message}`); }
        }

        const SLOW = {};
        let timer;
        const slow = new Promise(resolve => { timer = setTimeout(() => resolve(SLOW), FETCH_WAIT_MS); });
        try {
            const value = await Promise.race([fresh, slow]);
            if (value !== SLOW) return value;
            if (ctx.pending) ctx.pending.push({ name, promise: fresh });
        } catch (e) {
            warnings.push(`«${name}»: ${e.message}. Використано збережену копію.`);
        } finally {
            clearTimeout(timer);
        }
        return parse(cached);
    }

    function validateTariff(t) {
        if (!t || !Array.isArray(t.tiers) || !t.tiers.length) return 'немає tiers';
        if (!['tiered', 'byTotalLength'].includes(t.mode)) return `невідомий mode «${t.mode}»`;
        if (!t.tiers.some(x => x.from === 1)) return 'немає ступеня з from: 1';
        if (t.tiers.some(x => !(x.from >= 1) || !(x.perDay >= 0))) return 'некоректні from/perDay';
        return '';
    }

    function parseConfig(text) {
        const cfg = JSON.parse(text);
        if (!cfg || typeof cfg !== 'object' || !cfg.templates) {
            throw new Error('у конфігу немає розділу templates');
        }
        cfg.tariffs = cfg.tariffs || {};
        cfg.items = cfg.items || {};
        return cfg;
    }

    // ---------------------------------------------------------------- товари з Google-таблиці

    function parseCsv(text) {
        const rows = [];
        let row = [], field = '', q = false;
        text = text.replace(/^\uFEFF/, '');
        for (let i = 0; i < text.length; i++) {
            const c = text[i];
            if (q) {
                if (c === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
                else field += c;
            } else if (c === '"') q = true;
            else if (c === ',') { row.push(field); field = ''; }
            else if (c === '\n' || c === '\r') {
                if (c === '\r' && text[i + 1] === '\n') i++;
                row.push(field); rows.push(row); row = []; field = '';
            } else field += c;
        }
        if (field !== '' || row.length) { row.push(field); rows.push(row); }
        return rows;
    }

    const SHEET_NO = ['ні', 'нет', 'no', '0', 'false', '-'];

    function sheetKey(header) {
        const m = /\(([^()]+)\)\s*$/.exec(header);
        return (m ? m[1] : header).trim();
    }

    function itemsFromCsv(text) {
        const rows = parseCsv(text).filter(r => r.some(c => c.trim() !== ''));
        if (!rows.length) throw new Error('таблиця порожня');
        const keys = rows[0].map(sheetKey);
        if (!keys.includes('id')) throw new Error('у першому рядку немає колонки «… (id)»');
        const items = {}, problems = [];
        rows.slice(1).forEach((r, idx) => {
            const rec = {};
            keys.forEach((k, i) => { const v = (r[i] || '').trim(); if (k && v !== '') rec[k] = v; });
            const rowNo = idx + 2;
            if (!rec.id || rec.id.startsWith('#')) return;
            if (rec.active && SHEET_NO.includes(rec.active.toLowerCase())) return;
            if (items[rec.id]) { problems.push(`рядок ${rowNo}: код «${rec.id}» повторюється — пропущено`); return; }
            const it = { ...rec };
            delete it.id; delete it.active; delete it.deposit_office; delete it.deposit_post;
            it.deposit = { office: toNumber(rec.deposit_office), post: toNumber(rec.deposit_post) };
            it.match = rec.match ? rec.match.split(',').map(s => s.trim()).filter(Boolean) : [];
            it._row = rowNo;
            items[rec.id] = it;
        });
        return { items, problems };
    }

    async function loadRentalData(opts = {}) {
        const warnings = [];
        const ctx = { pending: [], cacheOnly: !!opts.cacheOnly };
        const config = await loadResource(CONFIG_FILE, repoUrl(CONFIG_FILE), parseConfig, warnings, ctx);

        const templates = {};
        await Promise.all(Object.entries(config.templates).map(async ([id, t]) => {
            try {
                templates[id] = { ...t, nodes: await loadResource(t.file, repoUrl(t.file), compileTemplate, warnings, ctx) };
            } catch (e) {
                templates[id] = { ...t, error: e.message };
                warnings.push(`Шаблон «${id}» недоступний — ${e.message}`);
            }
        }));

        let source = { ...config.items };
        const csvUrl = config.itemsSheet && config.itemsSheet.csvUrl;
        if (csvUrl) {
            try {
                const sheet = await loadResource('Google-таблиця', csvUrl, itemsFromCsv, warnings, ctx);
                sheet.problems.forEach(p => warnings.push('Таблиця: ' + p));
                source = { ...source, ...sheet.items };
            } catch (e) {
                warnings.push('Google-таблиця з товарами недоступна — ' + e.message);
            }
        } else if (!Object.keys(source).length) {
            warnings.push('Не вказано посилання на Google-таблицю (itemsSheet.csvUrl у rental_config.json).');
        }

        const items = {};
        for (const [key, it] of Object.entries(source)) {
            const where = it._row ? `рядок ${it._row} («${key}»)` : `«${key}»`;
            const problems = [];
            if (!it.template) problems.push('не вказано тип договору (template)');
            else if (!templates[it.template]) problems.push(`немає типу договору «${it.template}»`);
            const tariff = resolveTariff(config, it.tariff);
            if (!it.tariff) problems.push('не вказано тариф (tariff)');
            else if (!tariff) problems.push(`невідомий тариф «${it.tariff}» (вкажіть код із JSON або формат «1:200, 3:170, 7:140» чи «500+200»)`);
            else { const e = validateTariff(tariff); if (e) problems.push(`тариф «${it.tariff}»: ${e}`); }
            if (problems.length) warnings.push(`Товар ${where} вимкнено: ${problems.join('; ')}`);
            else items[key] = it;
        }

        // Унікальні файли інструкцій із колонки «Інструкція (tutorial)» (кожен вантажиться 1 раз)
        const tutorialFiles = new Set();
        for (const it of Object.values(items)) {
            const tf = it.tutorial || (templates[it.template] && templates[it.template].tutorial);
            if (tf) tutorialFiles.add(tf);
        }
        const tutorials = {};
        await Promise.all([...tutorialFiles].map(async file => {
            try {
                // Якщо файл новий (щойно з'явився після фонового оновлення таблиці), качаємо напряму
                let tutCtx = ctx;
                if (ctx.cacheOnly) {
                    let hasCache = false;
                    try { hasCache = localStorage.getItem(CACHE_PREFIX + file) != null; } catch { /* ignore */ }
                    if (!hasCache) tutCtx = {};
                }
                tutorials[file] = { nodes: await loadResource(file, repoUrl(file), compileTemplate, warnings, tutCtx) };
            } catch (e) {
                tutorials[file] = { error: e.message };
                warnings.push(`Інструкція «${file}» недоступна — ${e.message}`);
            }
        }));

        return { config, templates, items, tutorials, warnings, pending: ctx.pending };
    }

    function matchItem(items, pageText) {
        const text = (pageText || '').toLowerCase();
        for (const [key, it] of Object.entries(items)) {
            if ((it.match || []).some(s => s && text.includes(String(s).toLowerCase()))) return key;
        }
        return '';
    }

    // ---------------------------------------------------------------- дані з CRM

    function formatUAPhone(rawPhone) {
        if (!rawPhone) return '';
        const digits = rawPhone.replace(/\D/g, '');
        let nat = '';
        if (digits.length === 12 && digits.startsWith('380')) nat = digits.slice(2);
        else if (digits.length === 11 && digits.startsWith('80')) nat = '0' + digits.slice(2);
        else if (digits.length === 10 && digits.startsWith('0')) nat = digits;
        else if (digits.length === 9) nat = '0' + digits;

        if (nat.length === 10) {
            return '+38 (' + nat.slice(0, 3) + ') ' + nat.slice(3, 6) + '-' + nat.slice(6, 8) + '-' + nat.slice(8, 10);
        }
        if (!rawPhone.startsWith('+') && rawPhone.startsWith('38')) return '+' + rawPhone;
        return rawPhone;
    }

    function getExactField(labelName) {
        const target = labelName.toLowerCase();
        const allElements = document.querySelectorAll('*');
        for (let i = 0; i < allElements.length; i++) {
            const el = allElements[i];
            if (el.children.length === 0 && el.textContent.trim().toLowerCase() === target) {
                let valContainer = el.nextElementSibling;
                if (!valContainer && el.parentElement && el.parentElement.children.length === 1) {
                    valContainer = el.parentElement.nextElementSibling;
                }
                if (valContainer) {
                    const input = valContainer.querySelector('input, select, textarea');
                    if (input && input.value) return input.value.trim();
                    const firstLine = valContainer.textContent.trim().split('\n')[0].trim();
                    if (firstLine && firstLine !== '...') return firstLine;
                }
            }
        }
        return '';
    }

    function extractProductsText() {
        for (const tbl of document.querySelectorAll('table')) {
            if (tbl.offsetParent === null) continue;
            const head = (tbl.querySelector('thead')?.innerText || tbl.rows[0]?.innerText || '').toLowerCase();
            if ((head.includes('название') || head.includes('назва')) &&
                (head.includes('цена') || head.includes('ціна') || head.includes('к-во') || head.includes('кіл'))) {
                const inputs = Array.from(tbl.querySelectorAll('input, textarea')).map(el => el.value || '').join(' ');
                const combined = (tbl.innerText || '') + ' ' + inputs;
                if (combined.trim()) return combined;
            }
        }

        for (const el of document.querySelectorAll('h1, h2, h3, h4, h5, div, span, label')) {
            if (el.offsetParent === null) continue;
            if (el.children.length === 0 && /^(товары\/услуги|товари\/послуги)$/i.test(el.textContent.trim())) {
                let box = el.parentElement;
                for (let step = 0; step < 5 && box && box !== document.body; step++) {
                    const txt = box.innerText || '';
                    if (/коммуникации с клиентом|комунікації з клієнтом|данные заявки|дані заявки/i.test(txt)) break;
                    if (/(название|назва)/i.test(txt) && /(цена|ціна|к-во|кіл)/i.test(txt)) {
                        const inputs = Array.from(box.querySelectorAll('input, textarea')).map(i => i.value || '').join(' ');
                        return txt + ' ' + inputs;
                    }
                    box = box.parentElement;
                }
            }
        }

        const bodyText = document.body.innerText || '';
        return bodyText.split(/Коммуникации с клиентом|Комунікації з клієнтом/i)[0] || bodyText;
    }

    function extractOrderData(items) {
        let docNum = '';
        const hashMatch = window.location.hash.match(/\/order\/(?:update|show|edit)\/(\d+)/i);
        if (hashMatch) docNum = hashMatch[1];

        const lastName = getExactField('Фамилия') || getExactField('Прізвище');
        const firstName = getExactField('Имя') || getExactField('Ім\'я');
        const middleName = getExactField('Отчество') || getExactField('По батькові');
        const rawName = [lastName, firstName, middleName].filter(x => x && x !== '...').join(' ');
        const clientName = rawName.replace(/[^a-zA-Zа-яА-ЯіїєґІЇЄҐ'’ʼ`\s-]/g, '').replace(/\s+/g, ' ').trim();

        const telLink = document.querySelector('a[href^="tel:"]');
        const rawPhone = telLink
            ? (telLink.textContent.trim() || telLink.href.replace('tel:', '').trim())
            : getExactField('Телефон');

        const deliveryMethod = getExactField('Способ доставки') || getExactField('Спосіб доставки');
        const isPost = /Нова Пошта|Новая Почта|Таксі|Такси/i.test(deliveryMethod);

        let npCity = getExactField('Місто') || getExactField('Город') || '';
        if (npCity === '...') npCity = '';
        npCity = npCity.replace(/^м\.\s*/i, '').split(',')[0].trim();

        let npBranch = getExactField('Відділення') || getExactField('Отделение') || '';
        if (npBranch === '...') npBranch = '';
        const branchMatch = npBranch.match(/(Відділення\s*№?\s*\d+|Поштомат\s*№?\s*\d+)/i);
        if (branchMatch) npBranch = branchMatch[0];

        const pageText = extractProductsText();
        return { docNum, clientName, phone: formatUAPhone(rawPhone), orderType: isPost ? 'post' : 'office', npCity, npBranch, pageText, itemKey: matchItem(items, pageText) };
    }

    // ---------------------------------------------------------------- вікно договору

    const CONTRACT_SHELL = `<!DOCTYPE html>
<html lang="uk">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Договір оренди</title>
<style>
    * { box-sizing: border-box; }
    body { font-family: Arial, sans-serif; margin: 0; padding: 0; background-color: #f1f5f9; color: #1e293b; display: flex; }
    body > :not(.sidebar):not(.preview-area) { display: none !important; }
    .sidebar { width: 450px; min-width: 450px; background: #ffffff; height: 100vh; overflow-y: auto; padding: 24px; box-shadow: 2px 0 12px rgba(0,0,0,0.08); }
    .sidebar h2 { margin-top: 0; font-size: 18px; color: #0f172a; border-bottom: 2px solid #e2e8f0; padding-bottom: 10px; }
    .warn { background: #fffbeb; border: 1px solid #fcd34d; color: #92400e; border-radius: 6px; padding: 8px 10px; font-size: 12px; margin-bottom: 12px; }
    .warn div + div { margin-top: 4px; }
    .sync { font-size: 12px; color: #64748b; margin: -4px 0 12px 0; min-height: 0; transition: opacity 0.6s; }
    .sync.done { color: #059669; }
    .type-selector { background: #f8fafc; border: 2px solid #cbd5e1; border-radius: 8px; padding: 12px; margin-bottom: 16px; }
    .type-selector label { display: flex; align-items: center; font-size: 14px; font-weight: bold; color: #0f172a; margin-bottom: 8px; cursor: pointer; }
    .type-selector label:last-child { margin-bottom: 0; }
    .type-selector input[type="radio"] { margin-right: 10px; width: 18px; height: 18px; }
    .type-selector small { font-weight: normal; color: #64748b; margin-left: 6px; }
    .form-group { margin-bottom: 12px; }
    .form-group label { display: block; font-size: 11px; font-weight: bold; text-transform: uppercase; color: #64748b; margin-bottom: 4px; }
    .form-group input, .form-group select, .form-group textarea { width: 100%; padding: 8px 10px; font-size: 13px; border: 1px solid #cbd5e1; border-radius: 6px; outline: none; transition: 0.2s; font-family: inherit; }
    .form-group textarea { resize: vertical; }
    .form-group input:focus, .form-group select:focus, .form-group textarea:focus { border-color: #2563eb; box-shadow: 0 0 0 3px rgba(37,99,235,0.1); }
    .box-section { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px; margin-bottom: 14px; }
    .box-section h3 { margin: 0 0 8px 0; font-size: 12px; text-transform: uppercase; color: #1e40af; }
    .box-post { background: #fef2f2; border: 1px solid #fecaca; padding: 10px; border-radius: 6px; margin-bottom: 12px; }
    .box-post label { color: #991b1b !important; }
    .calc-box { background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 6px; padding: 12px; margin: 14px 0; }
    .calc-box p { margin: 4px 0; font-size: 14px; font-weight: bold; color: #1e40af; }
    .calc-box small { color: #64748b; display: block; margin-top: 4px; line-height: 1.3; }
    .calc-box .calc-warn { color: #b91c1c; font-weight: bold; }
    .btn-print { width: 100%; background: #2563eb; color: white; padding: 14px; font-size: 16px; font-weight: bold; border: none; border-radius: 8px; cursor: pointer; transition: 0.2s; margin-top: 10px; box-shadow: 0 4px 10px rgba(37,99,235,0.25); }
    .btn-print:hover { background: #1d4ed8; }
    .btn-tutorial { width: 100%; background: #0f766e; color: white; padding: 11px; font-size: 14px; font-weight: bold; border: none; border-radius: 8px; cursor: pointer; transition: 0.2s; margin-top: 8px; box-shadow: 0 3px 8px rgba(15,118,110,0.22); }
    .btn-tutorial:hover { background: #115e59; }
    .print-tip { font-size: 11px; color: #64748b; text-align: center; margin-top: 6px; line-height: 1.3; }

    .preview-area { flex-grow: 1; height: 100vh; overflow-y: auto; padding: 40px; position: relative; display: block; }
    .preview-msg { margin: 80px auto 0 auto; color: #64748b; font-size: 16px; text-align: center; max-width: 480px; line-height: 1.5; }
    .preview-msg.err { color: #b91c1c; }

    .sheet { background: white; width: 210mm; min-height: 297mm; padding: var(--pad-y, 10mm) var(--pad-x, 15mm); box-shadow: 0 4px 15px rgba(0,0,0,0.15); font-family: "Times New Roman", Times, serif; font-size: 9.8pt; line-height: var(--lh, 1.15); color: #000; margin: 0 auto 30px auto; }
    .sheet h1 { font-size: 11.5pt; text-align: center; text-transform: uppercase; margin: 0 0 5px 0; }
    .sheet h2 { font-size: 9.8pt; text-transform: uppercase; margin-top: var(--h2-top, 6px); margin-bottom: 2px; border-bottom: 1px solid #000; padding-bottom: 1px; break-after: avoid; page-break-after: avoid; }
    .sheet p { margin: var(--p-gap, 2.5px) 0; text-align: justify; }
    .header-table, .sign-table { width: 100%; border-collapse: collapse; margin: 3px 0; }
    .header-table td { vertical-align: top; font-size: 9.8pt; }
    .sign-table { break-inside: avoid; page-break-inside: avoid; }
    .sign-table td { width: 50%; vertical-align: top; padding: 2px 6px; font-size: 8.5pt; line-height: 1.1; }
    .fill-text { font-weight: bold; text-decoration: underline; }
    .page-break { page-break-before: always; break-before: page; }

    .sheet.sheet-compact { padding: var(--pad-y, 9.5mm) var(--pad-x, 14mm); font-size: 9.2pt; line-height: var(--lh, 1.13); }
    .sheet.sheet-compact h1 { font-size: 11.2pt; margin: 0 0 4px 0; }
    .sheet.sheet-compact h2 { font-size: 9.3pt; margin-top: var(--h2-top, 6px); margin-bottom: 2.5px; }
    .sheet.sheet-compact .header-table td { font-size: 9.2pt; }
    .sheet.sheet-compact .sign-table td { font-size: 8.4pt; line-height: 1.12; }
    .bits-section-title { font-size: 8.4pt; font-weight: bold; margin: 5px 0 2px 0; background: #f1f5f9; padding: 2px 5px; border: 1px solid #000; border-bottom: none; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .bits-table { width: 100%; border-collapse: collapse; margin-bottom: 4px; font-size: 7.9pt; line-height: 1.12; }
    .bits-table td { border: 1px solid #000; padding: 2px 4px; vertical-align: middle; }
    .bits-table.two-col td { width: 50%; }
    .chk-box { display: inline-block; width: 10px; height: 10px; border: 1px solid #000; margin-right: 4px; vertical-align: -1.5px; text-align: center; line-height: 9px; font-size: 9px; font-weight: bold; font-family: Arial, sans-serif; }
    .bits-details { background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 8px; padding: 10px 12px; margin: 14px 0; }
    .bits-details summary { font-size: 13px; font-weight: bold; color: #0f172a; cursor: pointer; user-select: none; }
    .bits-details .hint { font-size: 11px; color: #64748b; margin: 6px 0 8px 0; line-height: 1.3; }
    .sidebar-bit-item { display: flex; align-items: center; font-size: 12px; margin-bottom: 5px; cursor: pointer; color: #1e293b; }
    .sidebar-bit-item input { margin-right: 8px; width: 15px; height: 15px; flex-shrink: 0; }
    .sidebar-bit-group { font-size: 11px; font-weight: bold; text-transform: uppercase; color: #475569; margin: 8px 0 5px 0; border-bottom: 1px solid #e2e8f0; padding-bottom: 2px; }
    .bit-price { color: #111; font-size: 7.5pt; }

    @page { size: A4 portrait; margin: 0; }
    @media print {
        body { background: none; margin: 0; padding: 0; display: block; }
        .sidebar { display: none !important; }
        .preview-area { padding: 0; margin: 0; overflow: visible; height: auto; display: block; }
        .sheet {
            box-shadow: none !important;
            margin: 0 !important;
            padding: var(--pad-y, 10mm) var(--pad-x, 15mm) !important;
            width: 210mm !important;
            min-height: 0 !important;
            height: auto !important;
            page-break-before: auto !important;
            break-before: auto !important;
            page-break-after: always !important;
            break-after: page !important;
        }
        .sheet.sheet-compact {
            padding: var(--pad-y, 9.5mm) var(--pad-x, 14mm) !important;
        }
        .sheet:last-child {
            page-break-after: avoid !important;
            break-after: avoid !important;
        }
    }
</style>
</head>
<body>
<div class="sidebar">
    <h2>Створення договору <small id="ver" style="float:right; font-size:11px; font-weight:normal; color:#94a3b8;"></small></h2>
    <div id="sync" class="sync" style="display:none;"></div>
    <div id="warn" class="warn" style="display:none;"></div>

    <div class="box-section">
        <h3>📷 Обладнання для оренди</h3>
        <div class="form-group"><label>Товар</label><select id="sel_item"></select></div>
        <div id="item_fields"></div>
    </div>

    <div class="type-selector">
        <label><input type="radio" name="order_type" value="office"> 🏢 Самовивіз (Київ)<small id="lbl_dep_office"></small></label>
        <label><input type="radio" name="order_type" value="post"> 📦 Нова Пошта / Таксі<small id="lbl_dep_post"></small></label>
    </div>

    <div class="form-group"><label>Застава (грн)</label><input type="text" id="in_deposit" inputmode="decimal"></div>

    <div class="box-section">
        <h3>💸 Індивідуальна ціна (необов'язково)</h3>
        <div style="display: flex; gap: 8px;">
            <div class="form-group" style="flex: 1; margin-bottom: 0;"><label>Сума (грн)</label><input type="text" id="in_custom_price" inputmode="decimal" placeholder="за тарифом"></div>
            <div class="form-group" style="flex: 1; margin-bottom: 0;"><label>Як рахувати</label><select id="sel_custom_mode"><option value="perDay">за добу</option><option value="total">за весь строк</option></select></div>
        </div>
    </div>

    <div class="form-group"><label>Номер договору</label><input type="text" id="in_doc_num"></div>
    <div class="form-group"><label>Дата укладання договору</label><input type="date" id="in_doc_date"></div>

    <div id="box_post" class="box-post" style="display:none;">
        <div class="form-group"><label>Населений пункт доставки</label><input type="text" id="in_np_city" placeholder="м. Чернівці"></div>
        <div class="form-group" style="margin-bottom:0;"><label>Відділення НП / адреса доставки</label><input type="text" id="in_np_branch" placeholder="Відділення №21"></div>
    </div>

    <div class="form-group"><label>Початок оренди (дата і час)</label><input type="datetime-local" id="in_start"></div>
    <div class="form-group"><label>Кінець оренди (дата і час)</label><input type="datetime-local" id="in_end"></div>

    <div class="calc-box">
        <p>Діб оренди: <span id="out_days">—</span> <span id="out_rate" style="font-weight:normal;"></span></p>
        <p>Оренда: <span id="out_price">—</span></p>
        <p>Застава: <span id="out_deposit">—</span></p>
        <p id="out_extras_line" style="display:none; color:#0f766e;">Оснастка (окремо): +<span id="out_extras">0</span></p>
        <small id="out_tariff"></small>
        <small id="out_warn" class="calc-warn"></small>
        <small id="out_fit"></small>
    </div>

    <details class="bits-details" id="extras_box" style="display:none;">
        <summary id="extras_title"></summary>
        <div class="hint" id="extras_hint"></div>
        <div id="extras_list"></div>
    </details>

    <h3 style="font-size: 13px; margin: 12px 0 6px 0;">Дані клієнта (Орендаря):</h3>
    <div class="form-group"><label>ПІБ Клієнта</label><input type="text" id="in_c_name" placeholder="Іванов Іван Іванович"></div>
    <div class="form-group"><label>ІПН (РНОКПП)</label><input type="text" id="in_c_inn" placeholder="10 цифр"></div>
    <div class="form-group"><label>Паспорт / ID-картка</label><input type="text" id="in_c_pass" placeholder="ID №001234567 або СВ 123456"></div>
    <div class="form-group"><label>Ким і коли виданий</label><input type="text" id="in_c_pass_org" placeholder="орган видачі, дата"></div>
    <div class="form-group"><label>Адреса реєстрації (прописка)</label><input type="text" id="in_c_addr" placeholder="м. ..., вул. ..."></div>
    <div class="form-group"><label>Телефон клієнта</label><input type="text" id="in_c_phone" placeholder="+380..."></div>

    <button type="button" class="btn-print">📥 Зберегти в PDF / Друк договору</button>
    <button type="button" class="btn-tutorial" id="btn_tutorial" style="display:none;">📖 Друкувати пам’ятку (інструкцію)</button>
    <div class="print-tip">💡 Оберіть у вікні <b>«Зберегти як PDF»</b> — браузер запам'ятає вибір назавжди.</div>
</div>
<div class="preview-area" id="preview"><div class="preview-msg">Завантаження каталогу та шаблонів…</div></div>
</body>
</html>`;

    function fitSheetsToA4(doc, win, minScale = 0.72) {
        const preview = doc.getElementById('preview');
        const probe = doc.createElement('div');
        probe.style.cssText = 'position:absolute;visibility:hidden;height:297mm;width:1px;top:0;left:0;pointer-events:none;';
        (preview || doc.body).appendChild(probe);
        const a4Px = probe.getBoundingClientRect().height || (297 * 96 / 25.4);
        probe.remove();
        const limit = a4Px * 0.94;
        if (!(limit > 0)) return [];

        const spacingSteps = [
            null,
            { py: '8mm',   px: '12mm',  lh: '1.11', h2: '4px',   p: '1.8px' },
            { py: '7mm',   px: '11mm',  lh: '1.08', h2: '3px',   p: '1.3px' },
            { py: '6mm',   px: '10mm',  lh: '1.05', h2: '2.5px', p: '1px'   }
        ];

        return [...doc.querySelectorAll('#preview .sheet')].map(sheet => {
            sheet.style.minHeight = '0';
            const fits = () => Math.max(sheet.scrollHeight, sheet.getBoundingClientRect().height) <= limit;

            let compact = false;
            let scale = 1;

            for (const step of spacingSteps) {
                if (step) {
                    compact = true;
                    sheet.style.setProperty('--pad-y', step.py);
                    sheet.style.setProperty('--pad-x', step.px);
                    sheet.style.setProperty('--lh', step.lh);
                    sheet.style.setProperty('--h2-top', step.h2);
                    sheet.style.setProperty('--p-gap', step.p);
                }
                if (fits()) break;
            }

            if (!fits()) {
                const els = [sheet, ...sheet.querySelectorAll('*')];
                const base = els.map(el => parseFloat(win.getComputedStyle(el).fontSize));
                const apply = k => els.forEach((el, i) => {
                    if (base[i] > 0) el.style.fontSize = (base[i] * k).toFixed(3) + 'px';
                });
                let lo = minScale, hi = 1;
                apply(lo);
                if (fits()) {
                    for (let n = 0; n < 9; n++) {
                        const mid = (lo + hi) / 2;
                        apply(mid);
                        if (fits()) lo = mid; else hi = mid;
                    }
                    scale = lo;
                    apply(scale);
                } else {
                    scale = -lo;
                }
            }

            sheet.style.minHeight = '';
            return { scale, compact };
        });
    }

    function shortName(full) {
        const parts = full.trim().split(/\s+/).filter(Boolean);
        if (parts.length >= 3) return parts[0] + ' ' + parts[1][0] + '. ' + parts[2][0] + '.';
        if (parts.length === 2) return parts[0] + ' ' + parts[1][0] + '.';
        return parts[0] || '';
    }

    function showWindowError(win, message) {
        const preview = win.document.getElementById('preview');
        if (!preview) return;
        preview.innerHTML = '';
        const div = win.document.createElement('div');
        div.className = 'preview-msg err';
        div.textContent = '⚠️ ' + message;
        preview.appendChild(div);
    }

    async function openContract() {
        const win = window.open('', '_blank');
        if (!win) {
            alert('Будь ласка, дозвольте спливаючі вікна для цього сайту!');
            return;
        }
        win.document.open();
        win.document.write(CONTRACT_SHELL);
        win.document.close();
        try { win.document.getElementById('ver').textContent = 'v' + GM_info.script.version; } catch { /* поза Tampermonkey */ }

        let data;
        try {
            data = await loadRentalData();
        } catch (e) {
            console.error(e);
            showWindowError(win, 'Не вдалося завантажити каталог договорів. ' + e.message);
            return;
        }
        if (win.closed) return;
        initContractWindow(win, data, extractOrderData(data.items));
    }

    function initContractWindow(win, data, crm) {
        const doc = win.document;
        const $ = id => doc.getElementById(id);
        let { config, templates, items, tutorials } = data;

        function renderWarnings(list) {
            const box = $('warn');
            box.innerHTML = '';
            box.style.display = list.length ? 'block' : 'none';
            for (const w of list) {
                const d = doc.createElement('div');
                d.textContent = '⚠️ ' + w;
                box.appendChild(d);
            }
        }
        renderWarnings(data.warnings);

        const sel = $('sel_item');
        function buildSelect() {
            sel.innerHTML = '';
            const placeholder = doc.createElement('option');
            placeholder.value = '';
            placeholder.textContent = '— Оберіть обладнання —';
            sel.appendChild(placeholder);
            const groups = {};
            for (const [key, it] of Object.entries(items)) {
                const groupLabel = templates[it.template].title || it.template;
                if (!groups[groupLabel]) {
                    groups[groupLabel] = doc.createElement('optgroup');
                    groups[groupLabel].label = groupLabel;
                    sel.appendChild(groups[groupLabel]);
                }
                const opt = doc.createElement('option');
                opt.value = key;
                opt.textContent = it.title || it.name || key;
                groups[groupLabel].appendChild(opt);
            }
        }
        buildSelect();

        const now = new Date();
        $('in_doc_num').value = crm.docNum;
        $('in_doc_date').value = todayLocalISO();
        $('in_start').value = formatDateTimeLocal(now);
        $('in_end').value = formatDateTimeLocal(new Date(now.getTime() + 864e5));
        $('in_np_city').value = crm.npCity;
        $('in_np_branch').value = crm.npBranch;
        $('in_c_name').value = crm.clientName;
        $('in_c_phone').value = crm.phone;
        doc.querySelector(`input[name="order_type"][value="${crm.orderType}"]`).checked = true;

        const isPost = () => doc.querySelector('input[name="order_type"]:checked').value === 'post';
        const curItem = () => items[sel.value] || null;
        const fieldsOf = it => it.fields || templates[it.template].fields || [];
        const curExtras = () => { const it = curItem(); return it ? extrasOf(templates[it.template]) : null; };
        const curTutorial = () => {
            const it = curItem();
            if (!it) return null;
            const file = it.tutorial || (templates[it.template] && templates[it.template].tutorial);
            return file && tutorials && tutorials[file] ? { file, ...tutorials[file] } : null;
        };
        const selectedExtras = new Set();

        function renderExtras() {
            const box = $('extras_box'), list = $('extras_list');
            list.innerHTML = '';
            const ex = curExtras();
            if (!ex) { box.style.display = 'none'; selectedExtras.clear(); return; }
            const valid = new Set(ex.groups.flatMap(g => g.items.map(x => x.id)));
            [...selectedExtras].forEach(id => { if (!valid.has(id)) selectedExtras.delete(id); });
            box.style.display = 'block';
            $('extras_title').textContent = ex.title || '🔩 Позначити оснастку для PDF (необов\'язково)';
            $('extras_hint').textContent = ex.hint || '';
            for (const g of ex.groups) {
                const head = doc.createElement('div');
                head.className = 'sidebar-bit-group';
                head.textContent = g.sidebarTitle || g.title || '';
                list.appendChild(head);
                for (const x of g.items) {
                    const label = doc.createElement('label');
                    label.className = 'sidebar-bit-item';
                    const cb = doc.createElement('input');
                    cb.type = 'checkbox';
                    cb.checked = selectedExtras.has(x.id);
                    cb.addEventListener('change', () => { if (cb.checked) selectedExtras.add(x.id); else selectedExtras.delete(x.id); update(); });
                    const span = doc.createElement('span');
                    span.textContent = `${x.name} (+${x.rent ?? ''}${g.perDay ? '/д' : ''} / зам. ${x.replace ?? ''})`;
                    label.appendChild(cb);
                    label.appendChild(span);
                    list.appendChild(label);
                }
            }
        }

        function applyDeposit() {
            const it = curItem();
            if (!it) return;
            const dep = it.deposit || {};
            const v = toNumber(isPost() ? dep.post : dep.office);
            $('in_deposit').value = isEmpty(v) ? '' : String(v);
            delete $('in_deposit').dataset.dirty;
        }

        function renderDepositLabels() {
            const it = curItem();
            $('lbl_dep_office').textContent = it && it.deposit && !isEmpty(it.deposit.office) ? ' — застава ' + groupThousands(toNumber(it.deposit.office)) + ' грн' : '';
            $('lbl_dep_post').textContent = it && it.deposit && !isEmpty(it.deposit.post) ? ' — застава ' + groupThousands(toNumber(it.deposit.post)) + ' грн' : '';
        }

        function renderItemFields() {
            const box = $('item_fields');
            box.innerHTML = '';
            const it = curItem();
            renderDepositLabels();
            if (!it) return;
            for (const f of fieldsOf(it)) {
                const group = doc.createElement('div');
                group.className = 'form-group';
                const label = doc.createElement('label');
                label.textContent = f.label || f.key;
                const input = doc.createElement(f.type === 'textarea' ? 'textarea' : 'input');
                if (f.type === 'textarea') input.rows = 2;
                else input.type = f.type === 'number' ? 'number' : 'text';
                input.dataset.key = f.key;
                input.dataset.type = f.type || 'text';
                input.value = isEmpty(it[f.key]) ? '' : String(it[f.key]);
                input.addEventListener('input', () => { input.dataset.dirty = '1'; update(); });
                group.appendChild(label);
                group.appendChild(input);
                box.appendChild(group);
            }
        }

        function buildContext() {
            const it = curItem();
            const item = { ...it };
            doc.querySelectorAll('#item_fields [data-key]').forEach(el => {
                item[el.dataset.key] = el.dataset.type === 'number' ? toNumber(el.value) : el.value.trim();
            });

            const tariff = resolveTariff(config, it.tariff);
            const rent = computeRent(tariff, $('in_start').value, $('in_end').value);
            const standardPrice = rent.price;
            let tText = tariffText(tariff);

            const customVal = toNumber($('in_custom_price').value);
            const custom = customVal > 0;
            if (custom) {
                if ($('sel_custom_mode').value === 'total') {
                    rent.price = customVal;
                    rent.rate = Math.round(customVal / rent.days * 100) / 100;
                    tText = `${formatMoney(customVal)} за весь строк оренди (${rent.days} ${pluralUA(rent.days, ['доба', 'доби', 'діб'])})`;
                } else {
                    rent.rate = customVal;
                    rent.price = customVal * rent.days;
                    tText = `${formatMoney(customVal)} за добу`;
                }
            }
            const docDate = parseLocalDate($('in_doc_date').value);
            const post = isPost();

            const npCity = $('in_np_city').value.trim().replace(/^м\.\s*/i, '');
            const npBranch = $('in_np_branch').value.trim();
            const name = $('in_c_name').value.trim();

            const ex = extrasOf(templates[it.template]);
            const exSum = extrasTotal(ex, selectedExtras, rent.days);

            return {
                tariffHtml: new SafeHtml(custom ? '<strong>' + escapeHtml(tText) + '</strong>' : tariffHtml(tariff)),
                extras: { total: exSum.total, count: exSum.count, tables: ex ? new SafeHtml(extrasTablesHtml(ex, selectedExtras)) : '' },
                post, office: !post,
                docNum: $('in_doc_num').value.trim(),
                docDay: docDate ? pad2(docDate.getDate()) : '',
                docMonth: docDate ? MONTHS_GEN[docDate.getMonth()] : '',
                docYear: docDate ? String(docDate.getFullYear()) : '',
                deposit: toNumber($('in_deposit').value),
                tariffText: tText,
                standardTariffText: tariffText(tariff),
                rent: {
                    start: rent.start ? formatBeauty(rent.start) : '',
                    end: rent.end ? formatBeauty(rent.end) : '',
                    startDay: rent.start ? pad2(rent.start.getDate()) : '',
                    startMonth: rent.start ? MONTHS_GEN[rent.start.getMonth()] : '',
                    startYear: rent.start ? String(rent.start.getFullYear()) : '',
                    startTime: rent.start ? pad2(rent.start.getHours()) + ':' + pad2(rent.start.getMinutes()) : '',
                    days: rent.days, rate: rent.rate, price: rent.price, warning: rent.warning,
                    custom, standardPrice
                },
                item,
                np: {
                    city: npCity, branch: npBranch,
                    dest: 'м. ' + (npCity || '_______') + ', ' + (npBranch || 'Відділення №___')
                },
                client: {
                    name, short: shortName(name),
                    inn: $('in_c_inn').value.trim(),
                    pass: $('in_c_pass').value.trim(),
                    passOrg: $('in_c_pass_org').value.trim(),
                    addr: $('in_c_addr').value.trim(),
                    phone: $('in_c_phone').value.trim()
                }
            };
        }

        function setMsg(text, isErr) {
            const preview = $('preview');
            preview.innerHTML = '';
            const d = doc.createElement('div');
            d.className = 'preview-msg' + (isErr ? ' err' : '');
            d.textContent = text;
            preview.appendChild(d);
        }

        function update() {
            $('box_post').style.display = isPost() ? 'block' : 'none';
            const btnTut = $('btn_tutorial');
            const it = curItem();
            if (!it) {
                ['out_days', 'out_price', 'out_deposit'].forEach(id => { $(id).textContent = '—'; });
                ['out_rate', 'out_tariff', 'out_warn', 'out_fit'].forEach(id => { $(id).textContent = ''; });
                $('out_extras_line').style.display = 'none';
                btnTut.style.display = 'none';
                doc.title = 'Договір оренди';
                setMsg('Оберіть обладнання зліва, щоб побачити договір.');
                return;
            }
            const ctx = buildContext();
            $('out_days').textContent = ctx.rent.days;
            $('out_rate').textContent = '(' + (ctx.rent.custom ? 'індивідуально, ' : 'тариф ') + formatMoney(ctx.rent.rate) + '/доба)';
            $('out_price').textContent = formatMoney(ctx.rent.price);
            $('out_deposit').textContent = isNaN(ctx.deposit) ? '—' : formatMoney(ctx.deposit);
            $('out_tariff').textContent = ctx.rent.custom
                ? 'За тарифом було б ' + formatMoney(ctx.rent.standardPrice) + ' (' + ctx.standardTariffText + ')'
                : ctx.tariffText;
            $('out_warn').textContent = ctx.rent.warning;
            $('out_extras_line').style.display = ctx.extras.count ? 'block' : 'none';
            $('out_extras').textContent = formatMoney(ctx.extras.total);
            doc.title = 'Договір оренди № ' + (ctx.docNum || '___') + (ctx.client.name ? ' — ' + ctx.client.name : '');

            const tut = curTutorial();
            btnTut.style.display = (tut && tut.nodes && !tut.error) ? 'block' : 'none';

            const tpl = templates[it.template];
            if (tpl.error) { setMsg('Шаблон недоступний: ' + tpl.error, true); return; }
            try {
                $('preview').innerHTML = renderTemplate(tpl.nodes, ctx);
                const notes = [];
                fitSheetsToA4(doc, win).forEach(({ scale, compact }, i) => {
                    if (scale < 0) notes.push(`⚠️ Аркуш ${i + 1} не вміщується на одну сторінку навіть при ущільненні та шрифті ${Math.round(-scale * 100)}%.`);
                    else if (scale < 1) notes.push(`Аркуш ${i + 1}: ущільнено поля та шрифт до ${Math.round(scale * 100)}% під А4.`);
                    else if (compact) notes.push(`Аркуш ${i + 1}: ущільнено поля/відступи під А4 (шрифт 100%).`);
                });
                $('out_fit').textContent = notes.join(' ');
                $('out_fit').style.color = notes.some(n => n.startsWith('⚠️')) ? '#b91c1c' : '';
            } catch (e) {
                console.error(e);
                setMsg('Помилка у шаблоні: ' + e.message, true);
            }
        }

        sel.addEventListener('change', () => { $('in_custom_price').value = ''; selectedExtras.clear(); renderItemFields(); renderExtras(); applyDeposit(); update(); });
        $('in_custom_price').addEventListener('input', update);
        $('sel_custom_mode').addEventListener('change', update);
        doc.querySelectorAll('input[name="order_type"]').forEach(el => el.addEventListener('change', () => { applyDeposit(); update(); }));
        doc.querySelectorAll('.sidebar > .form-group input, .sidebar > .box-post input').forEach(el => el.addEventListener('input', update));

        doc.querySelector('.btn-print').addEventListener('click', (e) => {
            e.preventDefault();
            const it = curItem();
            if (!it) { win.alert('Спочатку оберіть обладнання.'); return; }
            if (templates[it.template].error) { win.alert('Шаблон договору недоступний — друк неможливий.'); return; }

            const empty = [];
            const check = (el, label) => { if (!el || !el.value.trim()) empty.push(label); };
            doc.querySelectorAll('#item_fields [data-key]').forEach(el => check(el, el.previousElementSibling.textContent));
            check($('in_deposit'), 'Сума застави');
            check($('in_doc_num'), 'Номер договору');
            check($('in_doc_date'), 'Дата укладання договору');
            check($('in_start'), 'Початок оренди');
            check($('in_end'), 'Кінець оренди');
            if (isPost()) {
                check($('in_np_city'), 'Населений пункт доставки');
                check($('in_np_branch'), 'Відділення НП / адреса');
            }
            check($('in_c_name'), 'ПІБ Клієнта');
            check($('in_c_inn'), 'ІПН (РНОКПП)');
            check($('in_c_pass'), 'Паспорт / ID-картка');
            check($('in_c_pass_org'), 'Орган видачі паспорта');
            check($('in_c_addr'), 'Адреса реєстрації (прописка)');
            check($('in_c_phone'), 'Телефон клієнта');

            const problems = [];
            if (empty.length) problems.push('Не заповнені поля:\n• ' + empty.join('\n• '));
            const warnText = $('out_warn').textContent;
            if (warnText) problems.push(warnText);
            if (problems.length) {
                const msg = '⚠️ Увага!\n\n' + problems.join('\n\n') + '\n\nНатисніть "ОК", щоб продовжити друк, або "Скасувати", щоб виправити.';
                if (!win.confirm(msg)) return;
            }
            win.print();
        });

        $('btn_tutorial').addEventListener('click', (e) => {
            e.preventDefault();
            const tut = curTutorial();
            if (!tut || !tut.nodes) return;

            let html;
            try {
                html = renderTemplate(tut.nodes, buildContext());
            } catch (err) {
                console.error(err);
                win.alert('Помилка у шаблоні пам’ятки: ' + err.message);
                return;
            }

            const tutWin = win.open('', '_blank');
            if (!tutWin) {
                win.alert('Будь ласка, дозвольте спливаючі вікна для цього сайту!');
                return;
            }
            tutWin.document.open();
            tutWin.document.write(html);
            tutWin.document.close();
            tutWin.setTimeout(() => { if (!tutWin.closed) tutWin.print(); }, 250);
        });

        $('in_deposit').addEventListener('input', () => { $('in_deposit').dataset.dirty = '1'; });

        if (crm.itemKey && items[crm.itemKey]) sel.value = crm.itemKey;
        renderItemFields();
        renderExtras();
        applyDeposit();
        update();

        function applyFreshData(fresh, extraWarnings) {
            ({ config, templates, items, tutorials } = fresh);
            renderWarnings([...fresh.warnings, ...extraWarnings]);

            const prevKey = sel.value;
            buildSelect();
            let key = items[prevKey] ? prevKey : '';
            if (!prevKey) key = matchItem(items, crm.pageText);
            sel.value = key;

            if (key !== prevKey) {
                $('in_custom_price').value = '';
                selectedExtras.clear();
                renderItemFields();
                applyDeposit();
            } else if (key) {
                const it = curItem();
                doc.querySelectorAll('#item_fields [data-key]').forEach(el => {
                    if (!el.dataset.dirty) el.value = isEmpty(it[el.dataset.key]) ? '' : String(it[el.dataset.key]);
                });
                if (!$('in_deposit').dataset.dirty) applyDeposit();
                renderDepositLabels();
            }
            renderExtras();
            update();
        }

        if (data.pending && data.pending.length) {
            const sync = $('sync');
            sync.textContent = '⟳ Оновлюю каталог (' + data.pending.map(p => p.name).join(', ') + ')…';
            sync.style.display = 'block';
            Promise.allSettled(data.pending.map(p => p.promise)).then(async results => {
                if (win.closed) return;
                const extra = [];
                results.forEach((r, i) => {
                    if (r.status === 'rejected') extra.push(`«${data.pending[i].name}»: не вдалося оновити (${r.reason && r.reason.message}) — показано збережену копію.`);
                });
                try {
                    applyFreshData(await loadRentalData({ cacheOnly: true }), extra);
                } catch (e) {
                    console.error(e);
                }
                if (extra.length) {
                    sync.style.display = 'none';
                } else {
                    sync.textContent = '✓ Каталог оновлено';
                    sync.classList.add('done');
                    win.setTimeout(() => { sync.style.opacity = '0'; }, 2500);
                    win.setTimeout(() => { sync.style.display = 'none'; }, 3200);
                }
            });
        }
    }

    // ---------------------------------------------------------------- кнопка в CRM

    function injectButton() {
        if (!window.location.hash.includes('/order/update/') && !window.location.hash.includes('/order/show/')) {
            const oldBtn = document.getElementById('sd-contract-btn');
            if (oldBtn) oldBtn.remove();
            return;
        }

        if (document.getElementById('sd-contract-btn')) return;

        const targetContainer = document.querySelector('.btn-toolbar, .order-buttons, .content-header-actions, #order_actions')
                             || document.querySelector('button[type="submit"]')?.parentElement;

        const btn = document.createElement('button');
        btn.id = 'sd-contract-btn';
        btn.type = 'button';
        btn.innerHTML = '📄 Договір оренди';
        btn.title = 'Сформувати договір оренди';
        btn.style.cssText = `
            background: #10b981;
            color: #ffffff;
            font-weight: bold;
            padding: 6px 14px;
            font-size: 13px;
            border: 1px solid #059669;
            border-radius: 4px;
            cursor: pointer;
            box-shadow: 0 2px 4px rgba(0,0,0,0.15);
            transition: 0.2s;
            margin-left: 8px;
            display: inline-flex;
            align-items: center;
        `;
        btn.onmouseover = () => btn.style.background = '#059669';
        btn.onmouseout = () => btn.style.background = '#10b981';
        btn.onclick = (e) => {
            e.preventDefault();
            openContract();
        };

        if (targetContainer) {
            targetContainer.appendChild(btn);
        } else {
            btn.style.position = 'fixed';
            btn.style.top = '75px';
            btn.style.right = '25px';
            btn.style.zIndex = '999999';
            document.body.appendChild(btn);
        }
    }

    if (typeof globalThis.__SD_RENT_TEST__ === 'object') {
        Object.assign(globalThis.__SD_RENT_TEST__, { fitSheetsToA4, compileTemplate, renderTemplate, computeRent, tariffText, tariffHtml, extrasOf, extrasTablesHtml, extrasTotal, SafeHtml, parseInlineTariff, resolveTariff, formatMoney, formatMoneyWords, uahWords, parseConfig, validateTariff, shortName, openContract, parseCsv, itemsFromCsv, toNumber, loadResource, fetchUrl });
        return;
    }

    window.addEventListener('hashchange', () => setTimeout(injectButton, 500));
    setInterval(injectButton, 1000);
})();
