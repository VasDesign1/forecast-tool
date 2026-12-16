// ============================================================
// procure.js — procurement tabs for the forecast tool (Tab view).
//   Purchase Orders · Buy List · Back Orders · Stock Runway ·
//   Branch Transfers · Min/Max Review · Vendors · Slow & Dead Stock ·
//   Forecast Accuracy
// Reads the purchasing payload built by bcFetchProcurement()
// (bc-fetchers.js) plus the tables index.html already holds. Nothing in
// here changes the existing tabs or their maths.
// Open to every signed-in user (Faik, 2026-12-02; was an owner-only trial).
// ============================================================
"use strict";
const PROC = (function () {
    const TABS = [
        { key: "p_po", label: "Purchase Orders" },
        { key: "p_buy", label: "Buy List" },
        { key: "p_back", label: "Back Orders" },
        { key: "p_runway", label: "Stock Runway" },
        { key: "p_transfer", label: "Branch Transfers" },
        { key: "p_minmax", label: "Min/Max Review" },
        { key: "p_vendors", label: "Vendors" },
        { key: "p_slow", label: "Slow & Dead Stock" },
        { key: "p_accuracy", label: "Forecast Accuracy" },
    ];
    const DEFAULT_LEAD = 30;     // days, when nothing was measured or typed in
    const SAFETY_DAYS = 14;      // buffer on top of the lead time

    let D = null;                // purchasing payload
    let asOf = "";               // "as of" text for the payload
    let loading = false;
    const S = {
        sort: {}, pages: {}, last: null,
        poFilter: "all", poItem: null, poKeep: false, buyWindow: 14, buyMin: false, runwayAll: false, runwayWeeks: 12,
        trNoMin: false, mmAll: false, slowMonths: 6, slowCat: "all", vendor: null, backFilter: "all",
        tile: {},   // tab id → label of the summary tile clicked as a filter
    };
    let leadOv = {};
    try { leadOv = JSON.parse(localStorage.getItem("forecastProcLead") || "{}") || {}; } catch (e) { leadOv = {}; }

    // ---------- who sees it ----------
    function isLocal() { return location.hostname === "localhost" || location.hostname === "127.0.0.1"; }
    function enabled() {
        if (isLocal()) return true;
        try {
            const a = bcMsalInstance && bcMsalInstance.getAllAccounts();
            return !!(a && a[0]);
        } catch (e) { return false; }
    }
    function isTab(t) { return typeof t === "string" && t.indexOf("p_") === 0; }
    function tabs() { return enabled() ? TABS : []; }

    // ---------- small helpers ----------
    function isoToday() { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
    function dnum(s) { const p = String(s).split("-"); return Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000; }
    function dDiff(a, b) { return Math.round(dnum(a) - dnum(b)); }
    function addDays(s, n) { return new Date((dnum(s) + Math.round(n)) * 86400000).toISOString().slice(0, 10); }
    function dmy(s) { return s ? s.slice(8, 10) + "/" + s.slice(5, 7) + "/" + s.slice(2, 4) : "-"; }
    function money(n) { return "$" + Math.round(n || 0).toLocaleString(); }
    function qty(n) { return (n == null || !isFinite(n)) ? "-" : Number(n).toLocaleString(undefined, { maximumFractionDigits: 1 }); }
    function median(a) { if (!a.length) return null; const b = a.slice().sort(function (x, y) { return x - y; }); return b[Math.floor(b.length / 2)]; }
    function H(title, text) { return ' data-help="' + escAttr("<strong>" + title + "</strong>" + text) + '"'; }
    function badge(text, color) { return '<span style="display:inline-block;padding:2px 8px;border-radius:10px;font-size:10.5px;font-weight:700;color:white;background:' + color + ';white-space:nowrap;">' + esc(text) + "</span>"; }
    function locs() { return (typeof selectedLocations !== "undefined" && selectedLocations) ? selectedLocations : []; }
    function inLoc(l) { const L = locs(); return L.length === 0 || L.indexOf(l) !== -1; }
    // Item Category Code filter (index.html), on top of everything else.
    function iccOK(item) { return typeof iccMatch !== "function" || iccMatch(item); }
    // Replenishment and Reorder policy filters (index.html): a line counts when its item is set
    // to the ticked values at that branch; otherwise the Location filter decides.
    function replOn() { return typeof replActive === "function" && replActive(); }
    function lineOK(item, l) { return iccOK(item) && (replOn() ? replHas(item, l) : inLoc(l)); }
    function itemOK(item) { return iccOK(item) && (!replOn() || replMatch(item)); }
    function vendorOK(v) { return !selectedVendor || v === selectedVendor; }
    function itemVendor(item) { return (vendorMapping[item] || [])[0] || ""; }
    function itemVendorOK(item) { return !selectedVendor || (vendorMapping[item] || []).indexOf(selectedVendor) !== -1; }
    function vname(v) { return (D && D.vn && D.vn[v]) || vendorNames[v] || ""; }
    function vlabel(v) { if (!v) return "No vendor"; const n = vname(v); return n ? v + " · " + n : v; }
    function cost(item) { return (D && D.cost && D.cost[item]) || 0; }
    function special(item) { return !includeSpecialItems && isSpecialItem(item); }

    let Q = { s: "", exact: false };
    let itemIdx = {};
    let TODAY = isoToday();
    function prep() {
        TODAY = isoToday();
        if (typeof wsSyncPlanner === "function") wsSyncPlanner();
        Q = { s: plannerState.search || "", exact: !!plannerState.searchExact };
        itemIdx = {};
        for (const d of allData) itemIdx[d.item_no] = d;
    }
    function desc(item) { return (itemIdx[item] && itemIdx[item].description) || (orderData[item] && orderData[item].description) || ""; }
    function match(item, d, extra) {
        if (!Q.s) return true;
        if (Q.exact) return String(item).toLowerCase() === Q.s;
        return (item + " " + (d || "") + " " + (extra || "")).toLowerCase().indexOf(Q.s) !== -1;
    }
    let _base = null;
    function baseRows() {
        if (_base) return _base;
        _base = plannerAllRows().filter(function (r) { return match(r.itemNo, r.description); });
        return _base;
    }
    function itemLink(item) {
        const known = !!itemIdx[item];
        return known ? '<a href="#" onclick="showItemDetail(\'' + escAttr(String(item).replace(/\\/g, "\\\\").replace(/'/g, "\\'")) + '\');return false;" style="color:#1a237e;font-weight:600;text-decoration:none;white-space:nowrap;">' + esc(item) + "</a>"
            : '<span style="font-weight:600;white-space:nowrap;">' + esc(item) + "</span>";
    }
    // Small arrow that opens a purchase order in Wiise (same look as the sales tool).
    function wiiseLink(no) {
        if (!no || /^PO-DEMO-/.test(no)) return "";
        const url = "https://businesscentral.dynamics.com/" + BC_CONFIG.tenantId + "/" + BC_CONFIG.environment + "?page=50&filter=" + encodeURIComponent("'No.' IS '" + no + "'");
        return ' <a href="' + escAttr(url) + '" target="_blank" rel="noopener"' + H("Open in Wiise", "Opens this purchase order in Wiise, in a new tab.") + ' title="Open ' + escAttr(no) + ' in Wiise" onclick="event.stopPropagation()" style="text-decoration:none;font-size:11px;opacity:0.7;">&#8599;</a>';
    }
    function descCell(t) { return '<span class="proc-desc" title="' + escAttr(t || "") + '">' + esc(t || "") + "</span>"; }

    // ---------- lead times ----------
    let _lead = null;
    function buildLead() {
        _lead = { vi: {}, v: {} };
        if (!D || !D.rc) return;
        const vi = {}, v = {};
        for (const r of D.rc) {
            const start = (D.poHead && D.poHead[r[2]] && D.poHead[r[2]].od) || r[3];
            if (!r[0] || !start) continue;
            const d = dDiff(r[0], start);
            if (d < 0 || d > 400) continue;
            (vi[r[1] + "|" + r[4]] = vi[r[1] + "|" + r[4]] || []).push(d);
            (v[r[1]] = v[r[1]] || []).push(d);
        }
        for (const k in vi) if (vi[k].length >= 2) _lead.vi[k] = { d: median(vi[k]), n: vi[k].length };
        for (const k in v) _lead.v[k] = { d: median(v[k]), n: v[k].length };
    }
    function leadDays(vendor, item) {
        if (!_lead) buildLead();
        if (vendor && leadOv[vendor] > 0) return { d: leadOv[vendor], src: "typed in" };
        const a = _lead.vi[vendor + "|" + item];
        if (a && a.d > 0) return { d: a.d, src: "measured (this item)" };
        const b = _lead.v[vendor];
        if (b && b.d > 0) return { d: b.d, src: "measured (vendor)" };
        return { d: DEFAULT_LEAD, src: "default" };
    }
    function setLead(vendor, val) {
        const n = parseFloat(val);
        if (n > 0) leadOv[vendor] = Math.round(n); else delete leadOv[vendor];
        try { localStorage.setItem("forecastProcLead", JSON.stringify(leadOv)); } catch (e) {}
        render();
    }

    // ---------- generic pieces ----------
    // Summary tiles. A tile that can filter the table is clickable (same feel as the sales tool):
    // click = show only those rows, gold outline, the other tiles dim; click again = everything.
    //   f(row)      → generic filter, remembered per tab in S.tile[id]
    //   call / off  → the tile drives an existing filter instead (on = that filter is active now)
    function tiles(list, id) {
        const pick = id ? S.tile[id] : null;
        const isOn = function (t) { return t.call ? !!t.on : !!(t.f && id && pick === t.l); };
        const anyOn = list.some(isOn);
        return '<div style="padding:12px 18px 4px;display:flex;gap:10px;flex-wrap:wrap;">' + list.map(function (t) {
            const can = !!(t.call || (t.f && id)), on = isOn(t);
            const tip = can ? (on ? " Click again to show everything." : " Click to show only these.") : "";
            return '<div style="background:#e8eaf6;border-radius:8px;padding:10px 16px;min-width:128px;'
                + (can ? "cursor:pointer;user-select:none;" : "") + (on ? "outline:3px solid #ffd54f;outline-offset:1px;" : (anyOn ? "opacity:0.5;" : "")) + '"'
                + (can ? (t.call ? ' onclick="PROC.' + (on ? t.off : t.call) + '"' : ' data-tid="' + escAttr(id) + '" data-tl="' + escAttr(t.l) + '" onclick="PROC.tile(this.dataset.tid,this.dataset.tl)"') : "")
                + ((t.h || can) ? H(t.l, (t.h || "") + tip) : "") + ">"
                + '<div style="font-size:20px;font-weight:700;color:' + (t.c || "#1a237e") + ';">' + t.v + "</div>"
                + '<div style="font-size:11px;color:#888;text-transform:uppercase;letter-spacing:0.5px;">' + esc(t.l) + "</div></div>";
        }).join("") + "</div>";
    }
    function tile(id, label) { S.tile[id] = S.tile[id] === label ? null : label; S.pages = {}; render(); }
    function tileRows(id, list, rows) {
        const t = S.tile[id] ? list.find(function (x) { return x.f && x.l === S.tile[id]; }) : null;
        return t ? rows.filter(t.f) : rows;
    }
    function chip(active, call, label) { return plannerChip(active, "PROC." + call, label); }
    function note(text, warn) {
        return '<div style="margin:8px 18px;padding:8px 12px;border-radius:6px;font-size:12px;'
            + (warn ? "background:#fff8e1;color:#8d6e00;border:1px solid #ffe082;" : "background:#f8f9ff;color:#666;") + '">' + text + "</div>";
    }
    function shell(title, sub, controls, body) {
        return '<div class="table-container" style="margin-top:0;">'
            + '<div class="table-header-bar" style="flex-wrap:wrap;gap:10px;"><h2>' + esc(title) + '</h2><span class="count">' + sub + "</span>"
            + '<span style="margin-left:auto;display:flex;gap:6px;align-items:center;flex-wrap:wrap;">' + (controls || "") + "</span></div>" + body + "</div>";
    }
    function missing(part, what) {
        if (!D) return note(loading ? "Loading purchasing data…" : "Purchasing data is not loaded yet. It arrives with the next snapshot, or straight away with <strong>Login &amp; Load All Data</strong>.", true);
        if (part && !D[part]) return note("<strong>" + what + " not available from Wiise.</strong> " + esc((D.diagnostics && D.diagnostics[part]) || ""), true);
        return "";
    }
    // cols: { k, t, n (numeric), f(row) → html, v(row) → sort value, h help, csv(row) }
    //         th (ready-made header html, not sortable), noexport (left out of the Excel file)
    // rowAttr(row) → extra attributes for the <tr> (used by the Buy List order mode)
    function table(id, cols, rows, defSort, hl, rowAttr) {
        const st = S.sort[id] || (S.sort[id] = defSort || { k: cols[0].k, d: 1 });
        const col = cols.find(function (c) { return c.k === st.k; }) || cols[0];
        const val = function (r) { const x = col.v ? col.v(r) : r[col.k]; return x == null ? (col.n ? -Infinity : "") : x; };
        rows.sort(function (a, b) {
            const x = val(a), y = val(b);
            if (typeof x === "number" && typeof y === "number") return (x - y) * st.d;
            return String(x).localeCompare(String(y)) * st.d;
        });
        S.last = { id: id, cols: cols, rows: rows };
        if (id === "po" || id === "vd_po") _poTint = { n: 0, m: {} };
        const lim = viewBase() * (S.pages[id] || 1);
        let h = '<div class="table-scroll proc-fit"><table><thead><tr>';
        for (const c of cols) {
            if (c.th) { h += '<th style="text-align:center;"' + (c.h ? H(c.t || "Select", c.h) : "") + ">" + c.th + "</th>"; continue; }
            const cls = "sortable" + (st.k === c.k ? (st.d > 0 ? " sorted-asc" : " sorted-desc") : "");
            h += '<th class="' + cls + '" style="' + (c.n ? "text-align:right;" : "") + '" onclick="PROC.sortBy(\'' + id + "','" + c.k + "'," + (c.n ? 1 : 0) + ')"'
                + (c.h ? H(c.t, c.h) : "") + ">" + esc(c.t) + "</th>";
        }
        h += "</tr></thead><tbody>";
        const n = Math.min(rows.length, lim);
        for (let i = 0; i < n; i++) {
            const r = rows[i];
            h += rowAttr ? "<tr" + rowAttr(r) + ">" : (hl && hl(r)) ? '<tr style="background:#fff8e1;box-shadow:inset 3px 0 0 #f9a825;">' : "<tr>";
            for (const c of cols) {
                const raw = c.f ? c.f(r) : (c.n ? qty(r[c.k]) : esc(r[c.k] == null ? "" : r[c.k]));
                h += "<td" + (c.n ? ' style="text-align:right;"' : "") + ">" + raw + "</td>";
            }
            h += "</tr>";
        }
        if (rows.length === 0) h += '<tr><td colspan="' + cols.length + '" style="padding:26px;text-align:center;color:#888;">Nothing to show for the current filters.</td></tr>';
        if (rows.length > lim) h += '<tr><td colspan="' + cols.length + '" style="padding:10px;text-align:center;color:#3f51b5;cursor:pointer;font-weight:600;" onclick="PROC.more(\'' + id + '\')">+' + (rows.length - lim).toLocaleString() + " more — click to show</td></tr>";
        return h + "</tbody></table></div>";
    }
    function sortBy(id, k, numeric) {
        const st = S.sort[id];
        if (st && st.k === k) st.d = -st.d; else S.sort[id] = { k: k, d: numeric ? -1 : 1 };
        render();
    }
    function more(id) { S.pages[id] = (S.pages[id] || 1) + 1; render(); }
    function set(key, value) { S[key] = value; S.pages = {}; render(); }

    // ---------- 1. Purchase Orders ----------
    function poRows(vendorOnly) {
        const rows = [];
        for (const r of (D.po || [])) {
            const d = r[9] || desc(r[2]);
            if (vendorOnly) { if (r[1] !== vendorOnly) continue; }
            else if (S.poItem) { if (r[2] !== S.poItem || !lineOK(r[2], r[3])) continue; }   // opened from an On PO figure
            else if (!lineOK(r[2], r[3]) || !vendorOK(r[1]) || !match(r[2], d, r[0] + " " + vname(r[1]))) continue;
            const head = (D.poHead && D.poHead[r[0]]) || {};
            const late = r[8] ? dDiff(TODAY, r[8]) : null;
            rows.push({ doc: r[0], vendor: r[1], vl: vlabel(r[1]), od: head.od || "", item: r[2], desc: d, loc: r[3],
                qty: r[4], rec: r[6], out: r[5], exp: r[8], late: late, val: r[10] || r[5] * r[7] });
        }
        return rows;
    }
    function dueCell(r) {
        if (r.late == null) return badge("NO DATE", "#757575");
        if (r.late > 0) return badge(r.late + " d late", "#c62828");
        if (r.late >= -7) return badge(r.late === 0 ? "due today" : "due in " + (-r.late) + " d", "#e65100");
        return '<span style="color:#888;">in ' + (-r.late) + " d</span>";
    }
    // Lines of the same purchase order carry the same colour, handed out in the order the
    // orders appear on screen (so neighbours differ; with many orders the colours come round again).
    const PO_TINTS = ["#bbdefb", "#f8bbd0", "#c8e6c9", "#ffe0b2", "#d1c4e9", "#b2ebf2", "#fff59d", "#e1bee7", "#dcedc8", "#ffccbc", "#d7ccc8", "#cfd8dc"];
    let _poTint = { n: 0, m: {} };
    function poTint(doc) {
        if (_poTint.m[doc] == null) _poTint.m[doc] = _poTint.n++;
        return PO_TINTS[_poTint.m[doc] % PO_TINTS.length];
    }
    const PO_COLS = [
        { k: "doc", t: "PO No.", h: "The purchase order number in Wiise. Lines of the same order have the same colour. The small arrow opens the order in Wiise.", f: function (r) { return '<span style="white-space:nowrap;"><span style="display:inline-block;padding:1px 8px;border-radius:10px;font-weight:600;color:#1a237e;background:' + poTint(r.doc) + ';">' + esc(r.doc) + "</span>" + wiiseLink(r.doc) + "</span>"; }, csv: function (r) { return r.doc; } },
        { k: "vl", t: "Vendor", h: "Who the order was placed with.", f: function (r) { return '<a href="#" onclick="PROC.openVendor(\'' + escAttr(r.vendor) + '\');return false;" style="color:#1a237e;text-decoration:none;">' + esc(r.vl) + "</a>"; } },
        { k: "od", t: "Ordered", h: "The date on the purchase order.", f: function (r) { return dmy(r.od); } },
        { k: "item", t: "Item", h: "Item code. Click to open the item window.", f: function (r) { return itemLink(r.item); } },
        { k: "desc", t: "Description", f: function (r) { return descCell(r.desc); } },
        { k: "loc", t: "Branch", h: "The branch the stock is coming in to.", f: function (r) { return esc(locShort(r.loc)); } },
        { k: "qty", t: "Ordered Qty", n: 1, h: "Quantity on the order line." },
        { k: "rec", t: "Received", n: 1, h: "Quantity already received against this line." },
        { k: "out", t: "Outstanding", n: 1, h: "Quantity still to arrive.", f: function (r) { return "<strong>" + qty(r.out) + "</strong>"; } },
        { k: "exp", t: "Expected", h: "Expected receipt date on the order line in Wiise.", f: function (r) { return dmy(r.exp); } },
        { k: "late", t: "Due", n: 1, h: "Days past (or until) the expected receipt date. Red means the line is overdue.", f: dueCell },
        { k: "val", t: "Value Outstanding", n: 1, h: "Cost of the quantity still to arrive, in Australian dollars, before GST.", f: function (r) { return money(r.val); } },
    ];
    function tabPO() {
        const miss = missing("po", "Open purchase orders");
        if (miss) return shell("Purchase Orders", "", "", miss);
        const all = poRows();
        const f = S.poItem ? "all" : S.poFilter;
        let focus = "";
        if (S.poItem) {
            let out = 0;
            for (const r of all) out += r.out;
            focus = '<div style="margin:10px 18px 0;padding:9px 12px;border-radius:6px;background:#fff8e1;border:1px solid #ffe082;color:#8d6e00;font-size:12.5px;display:flex;align-items:center;gap:12px;flex-wrap:wrap;">'
                + "<span>Open purchase order lines for <strong>" + esc(S.poItem) + "</strong>" + (desc(S.poItem) ? " · " + esc(desc(S.poItem)) : "")
                + (all.length ? " — " + all.length + (all.length === 1 ? " line, " : " lines, ") + qty(out) + " still to arrive" : " — no open lines in the purchasing data for the branches shown") + "</span>"
                + '<button type="button" onclick="PROC.clearPO()" style="margin-left:auto;padding:5px 12px;border-radius:6px;border:1px solid #1a237e;background:#1a237e;color:white;cursor:pointer;font-size:12px;">Show all purchase orders</button></div>';
        }
        const rows = all.filter(function (r) {
            if (f === "overdue") return r.late > 0;
            if (f === "week") return r.late != null && r.late <= 0 && r.late >= -7;
            return true;
        });
        const docs = {}; let val = 0, od = 0, odVal = 0, wk = 0;
        for (const r of all) { docs[r.doc] = 1; val += r.val; if (r.late > 0) { od++; odVal += r.val; } if (r.late != null && r.late <= 0 && r.late >= -7) wk++; }
        const controls = S.poItem ? "" : chip(f === "all", "set('poFilter','all')", "All") + chip(f === "overdue", "set('poFilter','overdue')", "Overdue") + chip(f === "week", "set('poFilter','week')", "Due in 7 days");
        return shell("Purchase Orders", rows.length.toLocaleString() + " open lines" + (asOf ? " · " + esc(asOf) : ""), controls,
            focus + tiles([
                { l: "Open orders", v: Object.keys(docs).length.toLocaleString(), h: "Purchase orders with something still to arrive." },
                { l: "Open lines", v: all.length.toLocaleString(), h: "Order lines with a quantity still outstanding." },
                { l: "On order", v: money(val), h: "Cost of everything still to arrive, before GST." },
                Object.assign({ l: "Overdue lines", v: od.toLocaleString(), c: od ? "#c62828" : "#2e7d32", h: "Lines whose expected receipt date has passed. Worth " + money(odVal) + "." }, S.poItem ? {} : { call: "set('poFilter','overdue')", off: "set('poFilter','all')", on: f === "overdue" }),
                Object.assign({ l: "Due in 7 days", v: wk.toLocaleString(), c: "#e65100", h: "Lines expected within the next week." }, S.poItem ? {} : { call: "set('poFilter','week')", off: "set('poFilter','all')", on: f === "week" }),
            ]) + table("po", PO_COLS, rows, { k: "late", d: -1 }, S.poItem ? function () { return true; } : null));
    }
    // An On PO figure was clicked on another tab: show that item's lines, highlighted.
    function openPO(item) {
        S.poItem = String(item); S.poKeep = true; S.pages = {};
        wsSelectTab("p_po");
    }
    function clearPO() { S.poItem = null; S.pages = {}; render(); }
    function leaveFocus() { if (S.poKeep) S.poKeep = false; else S.poItem = null; }

    // ---------- 2. Buy List ----------
    // "Order to Min" on (S.buyMin): only items at or below their Min, filled up to the Max,
    // by the same orderToMin() as Forecast Results; forecast, lead time and window play no part.
    function buyRows(windowDays) {
        const pct = 1 + increasePct() / 100;
        const rows = [];
        for (const r of baseRows()) {
            const monthly = (r.monthlyAvg || 0) * pct, daily = monthly / 30.4;
            const pos = r.availInv - r.salesQty + r.purchQty;
            const floor = r.skuMin || 0;
            const ld = leadDays(r.vendorNo, r.itemNo);
            const daysToFloor = daily > 0 ? (pos - floor) / daily : (pos < floor ? 0 : Infinity);
            const orderIn = daysToFloor - ld.d;
            const mult = r.skuMult > 1 ? r.skuMult : 0;
            let buy, by = orderIn;
            if (S.buyMin) {
                const o = orderToMin({ availInv: r.availInv, salesQty: r.salesQty, purchQty: r.purchQty }, { min: floor, max: r.skuMax || 0, mult: r.skuMult || 0 });
                if (!o || !(o.buy > 0)) continue;
                buy = o.buy;
                by = Math.min(0, orderIn);   // already at the Min: always ORDER NOW
            } else {
                let need = Math.max(r.net, floor - pos);
                if (!(need > 0) || orderIn > windowDays) continue;
                need = Math.ceil(need);
                buy = mult ? Math.ceil(need / mult) * mult : need;
            }
            rows.push({ item: r.itemNo, desc: r.description, vendor: r.vendorNo, vl: vlabel(r.vendorNo), inv: r.availInv, so: r.salesQty, po: r.purchQty,
                min: r.skuMin, max: r.skuMax, monthly: monthly, cover: daily > 0 ? pos / monthly : null, lead: ld.d, leadSrc: ld.src,
                orderIn: isFinite(by) ? Math.floor(by) : 9999, buy: buy, mult: mult, unit: cost(r.itemNo), val: buy * cost(r.itemNo) });
        }
        return rows;
    }
    const BUY_COLS = [
        { k: "vl", t: "Vendor", h: "The item's vendor in Wiise.", f: function (r) { return r.vendor ? '<a href="#" onclick="PROC.openVendor(\'' + escAttr(r.vendor) + '\');return false;" style="color:#1a237e;text-decoration:none;">' + esc(r.vl) + "</a>" : '<span style="color:#888;">No vendor</span>'; } },
        { k: "item", t: "Item", f: function (r) { return itemLink(r.item); } },
        { k: "desc", t: "Description", f: function (r) { return descCell(r.desc); } },
        { k: "orderIn", t: "Order By", n: 1, h: "The latest day to place the order so stock arrives before it drops to the Min level (or to zero when no Min is set). Stock position less the lead time. With Order to Min on, every line is ORDER NOW.",
            f: function (r) {
                if (poBuyOn() && PO.done[r.item]) return '<span style="white-space:nowrap;">' + badge("ON " + PO.done[r.item].no, "#2e7d32") + wiiseLink(PO.done[r.item].no) + "</span>";
                if (r.extra) return badge("ADDED", "#455a64");
                return r.orderIn <= 0 ? badge("ORDER NOW", "#c62828") : badge(dmy(addDays(TODAY, r.orderIn)), r.orderIn <= 7 ? "#e65100" : "#1565c0");
            },
            csv: function (r) { return r.extra ? "Added" : r.orderIn <= 0 ? "Now" : dmy(addDays(TODAY, r.orderIn)); } },
        { k: "buy", t: "Order Qty", n: 1, h: "Suggested quantity: what the Forecast Period needs after stock, sales orders and purchase orders, and at least enough to reach the Min. Rounded up to the order multiple. With Order to Min on: enough to fill up to the Max instead.", f: function (r) { return "<strong>" + qty(r.buy) + "</strong>"; } },
        { k: "mult", t: "Multiple", n: 1, h: "Order multiple from the stockkeeping unit in Wiise: the item is bought in lots of this size, and the Order Qty is rounded up to it. Blank when the item has no multiple.", f: function (r) { return r.mult ? qty(r.mult) : ""; } },
        { k: "inv", t: "On Hand", n: 1, h: "Stock on hand for the selected branches." },
        { k: "so", t: "On SO", n: 1, h: "Quantity on open sales orders." },
        { k: "po", t: "On PO", n: 1, h: "Quantity already on open purchase orders." },
        { k: "min", t: "Min", n: 1, h: "Reorder point from the stockkeeping unit in Wiise." },
        { k: "max", t: "Max", n: 1, h: "Maximum inventory from the stockkeeping unit in Wiise. Only used when Order to Min is on: the Order Qty then fills up to it." },
        { k: "monthly", t: "Use / Month", n: 1, h: "Average monthly usage under the selected forecast method, including the Increase %." },
        { k: "cover", t: "Cover (Months)", n: 1, h: "How long stock on hand plus purchase orders, less sales orders, lasts at the monthly usage.", f: function (r) { return r.cover == null ? "-" : r.cover.toFixed(1); } },
        { k: "lead", t: "Lead (Days)", n: 1, h: "Days from order to arrival: typed in on the Vendors tab, else measured from past receipts, else " + DEFAULT_LEAD + " days.", f: function (r) { return r.lead + ' <span style="color:#888;font-size:10.5px;">' + esc(r.leadSrc) + "</span>"; }, csv: function (r) { return r.lead; } },
        { k: "val", t: "Est. Value", n: 1, h: "Order quantity at the item's unit cost.", f: function (r) { return r.unit ? money(r.val) : "-"; } },
    ];
    function tabBuy() {
        if (!D) return shell("Buy List", "", "", missing());
        const w = S.buyWindow;
        let rows = buyRows(w);
        const vs = {}; let now = 0, val = 0;
        for (const r of rows) { vs[r.vendor] = 1; if (r.orderIn <= 0) now++; val += r.val; }
        const windows = chip(w === 0, "set('buyWindow',0)", "Order now") + chip(w === 14, "set('buyWindow',14)", "Next 2 weeks") + chip(w === 30, "set('buyWindow',30)", "Next month") + chip(w === Infinity, "set('buyWindow',Infinity)", "Everything needed");
        const controls = S.buyMin ? '<span style="display:flex;gap:6px;opacity:0.45;pointer-events:none;">' + windows + "</span>" : windows;
        const tl = [
            { l: "Items to order", v: rows.length.toLocaleString(), h: S.buyMin ? "Items at or below their Min." : "Items whose order-by date falls inside the chosen window." },
            { l: "Order now", v: now.toLocaleString(), c: now ? "#c62828" : "#2e7d32", h: "Items already at or past their order-by date.", f: function (r) { return r.orderIn <= 0; } },
            { l: "Vendors", v: Object.keys(vs).length.toLocaleString(), h: "Vendors these items come from." },
            { l: "Est. value", v: money(val), h: "Suggested quantities at unit cost. Items without a cost count as zero." },
        ];
        const all = rows;
        rows = tileRows("buy", tl, all);
        return shell("Buy List", rows.length.toLocaleString() + " items to order", controls,
            tiles(tl, "buy") + (poBuyOn() ? poBody(rows)
                : note(S.buyMin ? "<strong>Order to Min is on.</strong> An item is listed when its stock position (on hand − sales orders + purchase orders) is at or below its Min, and the Order Qty fills it up to the Max, rounded up to the Multiple. Items with no Min are not listed. Forecast and lead time are not used. <strong>Prepare PO</strong> (top right) turns this list into a purchase order."
                    : "An item is listed when its stock position (on hand − sales orders + purchase orders) will reach the Min before a new order could arrive. Lead time: typed in on the Vendors tab, else measured from past receipts, else " + DEFAULT_LEAD + " days. Export to Excel gives a PO-ready list by vendor. <strong>Prepare PO</strong> (top right) turns this list into a purchase order.")
                    + table("buy", BUY_COLS, rows, { k: "orderIn", d: 1 })));
    }

    // ---------- 2b. Buy List → purchase order in Wiise ----------
    // "Prepare PO" turns the list into an order form: tick lines, change quantities,
    // add other items of the filtered vendor. "Approve PO" asks twice (quantities,
    // then "prepare it in Wiise?") and only then writes the order into Wiise:
    // one purchase order per vendor, branch from the Location filter, Assigned User
    // ID PURCHASING, posting date today, left Open (never released or sent).
    const PO_ASSIGNED = "PURCHASING";   // used only when the signed-in person has no Wiise user ID we can find
    // Assigned User ID = the Wiise user of whoever is signed in. Wiise's user list
    // gives the exact ID for a sign-in email (coreyb@ is "COREY BELL"); if that list
    // cannot be read, the name before the @ is tried; PURCHASING is the last resort.
    let _poWho = null;
    async function poAssignedUser() {
        if (_poWho) return _poWho;
        let mail = "";
        try { mail = String((bcMsalInstance.getAllAccounts()[0] || {}).username || "").toLowerCase(); } catch (e) {}
        if (!mail) return isLocal() ? (_poWho = { id: "DEMO USER", src: "demo" }) : { id: PO_ASSIGNED, src: "fallback" };
        const short = mail.split("@")[0].toUpperCase();
        try {
            const r = await fetch(BC_API_BASE + "/api/microsoft/automation/v2.0/companies(" + (await bcGetCompanyId()) + ")/users?$top=500",
                { headers: { Authorization: "Bearer " + (await bcGetToken()), Accept: "application/json" } });
            if (r.ok) {
                const mine = ((await r.json()).value || []).filter(function (u) { return u.state === "Enabled" && String(u.contactEmail || "").toLowerCase() === mail; });
                const best = mine.find(function (u) { return String(u.userName).toUpperCase() === short; }) || mine[0];
                if (best && best.userName) return (_poWho = { id: String(best.userName).toUpperCase(), src: "wiise" });
            }
        } catch (e) { console.warn("Wiise user list not readable:", e.message || e); }
        return (_poWho = { id: short, src: "email" });
    }
    // src: which list is the order form right now — "buy" (Buy List) or "container" (Container Planner).
    const PO = { on: false, src: "buy", sel: {}, qty: {}, extra: [], adding: false, addErr: "", dlg: null, busy: false, done: poLoadDone(), _rows: [], _cont: [] };
    function poCur() { return wsTab === "container" ? "container" : "buy"; }
    function poBuyOn() { return PO.on && PO.src === "buy"; }
    function poContOn() { return PO.on && PO.src === "container"; }
    // The lines of the list that is the order form (Container Planner lines are read live,
    // because their quantities are edited in the planner's own boxes).
    function poLive() {
        if (PO.src !== "container") return PO._rows;
        return PO._cont.map(function (d) {
            return { item: d.itemNo, desc: d.description, vendor: selectedVendor, buy: d.orderQty, mult: d.boxInfo && d.boxInfo.qtyPer > 1 ? d.boxInfo.qtyPer : 0, unit: cost(d.itemNo) };
        });
    }
    function poRedraw() {
        if (PO.src === "container" && typeof renderContainerPlanTable === "function") { renderContainerPlanTable(containerNoCubageItems); return; }
        render();
    }
    function poLoadDone() {
        try { const j = JSON.parse(localStorage.getItem("forecastProcPoDone") || "null"); if (j && j.d === isoToday() && j.m) return j.m; } catch (e) {}
        return {};
    }
    function poSaveDone() { try { localStorage.setItem("forecastProcPoDone", JSON.stringify({ d: isoToday(), m: PO.done })); } catch (e) {} }
    function poQtyOf(r) { if (PO.src === "container") return r.buy; const q = PO.qty[r.item]; return q == null ? r.buy : q; }
    function poIsSel(r) { return !!PO.sel[r.item] && !PO.done[r.item]; }
    // A line the user added with "+": same shape as a Buy List line.
    function poExtraRow(e, all) {
        const pr = all[e.item];
        const od = (typeof getScopedOrderData === "function" && getScopedOrderData(e.item)) || {};
        const mm = (typeof getSkuMinMax === "function" && getSkuMinMax(e.item)) || null;
        const monthly = pr ? (pr.monthlyAvg || 0) * (1 + increasePct() / 100) : 0;
        const inv = pr ? pr.availInv : (od.availInv || 0), so = pr ? pr.salesQty : (od.salesQty || 0), po = pr ? pr.purchQty : (od.purchQty || 0);
        const ld = leadDays(e.vendor, e.item);
        const q = PO.qty[e.item] || 0;
        return { item: e.item, desc: desc(e.item), vendor: e.vendor, vl: vlabel(e.vendor), inv: inv, so: so, po: po,
            min: mm ? mm.min : null, max: mm ? mm.max : null, monthly: monthly, cover: monthly > 0 ? (inv - so + po) / monthly : null,
            lead: ld.d, leadSrc: ld.src, orderIn: -1, buy: q, mult: mm && mm.mult > 1 ? mm.mult : 0, unit: cost(e.item), val: q * cost(e.item), extra: true };
    }
    function poRowStyle(r) {
        if (PO.done[r.item]) return "opacity:0.55;";
        return "cursor:pointer;" + (PO.sel[r.item] ? "background:#e8f5e9;box-shadow:inset 3px 0 0 #2e7d32;" : "");
    }
    function poCols() {
        const cols = BUY_COLS.slice();
        const i = cols.findIndex(function (c) { return c.k === "buy"; });
        cols[i] = Object.assign({}, cols[i], {
            h: "Type the quantity to order for this line. It starts on the suggested quantity.",
            f: function (r) {
                if (PO.done[r.item]) return "<strong>" + qty(PO.done[r.item].q) + "</strong>";
                return '<input type="number" min="0" step="1" value="' + poQtyOf(r) + '" data-po-qty="' + escAttr(r.item) + '"'
                    + ' oninput="PROC.poQty(this.dataset.poQty,this.value)" onclick="event.stopPropagation()"'
                    + ' style="width:84px;padding:3px 6px;text-align:right;font-weight:700;border:1px solid #9fa8da;border-radius:5px;font-size:12px;">';
            },
            csv: function (r) { return PO.done[r.item] ? PO.done[r.item].q : poQtyOf(r); },
        });
        cols.unshift({ k: "_sel", t: "", noexport: true, h: "Tick the lines that go on this purchase order. The box in the heading ticks or clears every line.",
            th: '<input type="checkbox" id="poAll" onclick="PROC.poAll(this.checked)" style="width:15px;height:15px;cursor:pointer;">',
            f: function (r) {
                if (PO.done[r.item]) return '<span style="color:#2e7d32;font-weight:700;">&#10003;</span>';
                return '<input type="checkbox" data-po-tick="' + escAttr(r.item) + '"' + (PO.sel[r.item] ? " checked" : "")
                    + ' onclick="event.stopPropagation();PROC.poTick(this.dataset.poTick,this.checked)" style="width:15px;height:15px;cursor:pointer;">'
                    + (r.extra ? ' <a href="#" title="Remove this added line" onclick="event.stopPropagation();PROC.poRemove(\'' + escAttr(String(r.item).replace(/\\/g, "\\\\").replace(/'/g, "\\'")) + '\');return false;" style="color:#c62828;text-decoration:none;font-weight:700;">&times;</a>' : "");
            } });
        return cols;
    }
    function poAddHtml(have) {
        const one = selectedVendor ? vlabel(selectedVendor) : "";
        const each = PO.src === "container" ? "Qty (each)" : "Qty";
        if (!selectedVendor) return '<span style="color:#888;">To add an item that is not in this list, first pick one vendor in the Vendor filter.</span>';
        if (!PO.adding) {
            return '<button type="button" onclick="PROC.poAddOpen()" style="padding:6px 14px;border-radius:6px;border:1px solid #1a237e;background:white;color:#1a237e;font-weight:700;cursor:pointer;font-size:13px;"'
                + H("Add item", "Adds another item of " + esc(one) + " that is not in the list. Type the item number and a quantity; you can add as many as you need.") + ">+ Add item</button>"
                + ' <span style="color:#888;">for ' + esc(one) + "</span>";
        }
        return '<span style="font-weight:600;color:#1a237e;">Add item for ' + esc(one) + ':</span> '
            + '<input id="poAddItem" list="poAddList" placeholder="Item no." autocomplete="off" onkeydown="if(event.key===\'Enter\')PROC.poAdd()" style="width:170px;padding:5px 8px;border:1px solid #9fa8da;border-radius:5px;font-size:12.5px;">'
            + '<datalist id="poAddList">' + poVendorItems(selectedVendor, have) + "</datalist> "
            + '<input id="poAddQty" type="number" min="1" step="1" placeholder="' + each + '" onkeydown="if(event.key===\'Enter\')PROC.poAdd()" style="width:90px;padding:5px 8px;border:1px solid #9fa8da;border-radius:5px;font-size:12.5px;text-align:right;"> '
            + '<button type="button" onclick="PROC.poAdd()" style="padding:5px 14px;border-radius:6px;border:1px solid #1a237e;background:#1a237e;color:white;font-weight:700;cursor:pointer;font-size:12.5px;">Add</button> '
            + '<button type="button" onclick="PROC.poAddClose()" style="padding:5px 12px;border-radius:6px;border:1px solid #bbb;background:white;color:#555;cursor:pointer;font-size:12.5px;">Done adding</button>'
            + (PO.addErr ? ' <span style="color:#c62828;font-weight:600;">' + esc(PO.addErr) + "</span>" : "");
    }
    function poBarHtml(listName, margin) {
        return '<div style="margin:' + margin + ';padding:9px 12px;border-radius:6px;background:#e8f5e9;border:1px solid #a5d6a7;color:#1b5e20;font-size:12.5px;display:flex;align-items:center;gap:12px;flex-wrap:wrap;">'
            + "<span><strong>Preparing a purchase order.</strong> Tick the lines to order (click anywhere on a line) and change the quantities. Then press <strong>Approve PO</strong>, top right.</span>"
            + '<span id="poSummary" style="font-weight:700;"></span>'
            + '<button type="button" onclick="PROC.poExit()" style="margin-left:auto;padding:5px 12px;border-radius:6px;border:1px solid #2e7d32;background:white;color:#2e7d32;cursor:pointer;font-size:12px;"'
            + H("Stop preparing", "Leaves the order form and puts the " + listName + " back to normal. Nothing is sent to Wiise. Lines already put on a purchase order today stay marked.") + ">Stop preparing</button></div>";
    }
    function poBody(rows) {
        // lines added with "+" join the list (unless the Buy List already shows them)
        const have = {};
        for (const r of rows) have[r.item] = 1;
        if (PO.extra.length) {
            const all = {};
            for (const r of plannerAllRows()) all[r.itemNo] = r;
            for (const e of PO.extra) if (!have[e.item] && itemVendorShown(e)) { rows.push(poExtraRow(e, all)); have[e.item] = 1; }
        }
        PO._rows = rows;
        return poBarHtml("Buy List", "8px 18px")
            + table("buy", poCols(), rows, { k: "orderIn", d: 1 }, null, function (r) {
                return ' data-po-row="' + escAttr(r.item) + '" style="' + poRowStyle(r) + '"' + (PO.done[r.item] ? "" : ' onclick="PROC.poRowClick(event,this.dataset.poRow)"');
            })
            + '<div style="padding:10px 18px 14px;font-size:12.5px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' + poAddHtml(have) + "</div>";
    }
    // ----- Container Planner as the order form: index.html draws the table and asks for these pieces -----
    const TDC = "padding:5px 10px;border-bottom:1px solid #eee;";
    function poContRow(item, q) {
        return { itemNo: item, description: desc(item), forecastQty: 0, orderQty: q,
            cubagePerEach: (typeof getItemCubagePerEach === "function" && getItemCubagePerEach(item)) || 0,
            boxInfo: (typeof getItemBoxInfo === "function" && getItemBoxInfo(item)) || null, extra: true };
    }
    function poDropContExtras() {
        if (typeof containerPlanData === "undefined") return;
        for (let i = containerPlanData.length - 1; i >= 0; i--) if (containerPlanData[i].extra) containerPlanData.splice(i, 1);
    }
    const poC = {
        on: poContOn,
        shown: function (list) { PO._cont = list || []; },
        bar: function () { return poBarHtml("Container Planner", "0 0 10px"); },
        head: function (thStyle) { return '<th style="' + thStyle + 'width:30px;"><input type="checkbox" id="poAll" onclick="PROC.poAll(this.checked)" style="width:15px;height:15px;cursor:pointer;"></th>'; },
        done: function (item) { return PO.done[item] || null; },
        rowAttr: function (d, rowBg) {
            const r = { item: d.itemNo };
            return ' data-po-row="' + escAttr(d.itemNo) + '" style="' + (PO.sel[d.itemNo] || PO.done[d.itemNo] ? "" : rowBg) + poRowStyle(r) + '"' + (PO.done[d.itemNo] ? "" : ' onclick="PROC.poRowClick(event,this.dataset.poRow)"');
        },
        tickCell: function (d) {
            if (PO.done[d.itemNo]) return '<td style="' + TDC + 'color:#2e7d32;font-weight:700;">&#10003;</td>';
            return '<td style="' + TDC + 'white-space:nowrap;"><input type="checkbox" data-po-tick="' + escAttr(d.itemNo) + '"' + (PO.sel[d.itemNo] ? " checked" : "")
                + ' onclick="event.stopPropagation();PROC.poTick(this.dataset.poTick,this.checked)" style="width:15px;height:15px;cursor:pointer;">'
                + (d.extra ? ' <a href="#" title="Remove this added line" data-po-rm="' + escAttr(d.itemNo) + '" onclick="event.stopPropagation();PROC.poRemove(this.dataset.poRm);return false;" style="color:#c62828;text-decoration:none;font-weight:700;">&times;</a>' : "") + "</td>";
        },
        badge: function (d) {
            if (PO.done[d.itemNo]) return ' <span style="white-space:nowrap;">' + badge("ON " + PO.done[d.itemNo].no, "#2e7d32") + wiiseLink(PO.done[d.itemNo].no) + "</span>";
            return d.extra ? " " + badge("ADDED", "#455a64") : "";
        },
        // a quantity typed in the planner's own box ticks the line
        touched: function (item) {
            if (!poContOn() || PO.done[item]) return;
            const d = PO._cont.find(function (x) { return x.itemNo === item; });
            if (d && d.orderQty > 0 && !PO.sel[item]) { PO.sel[item] = true; poPaint(item); }
            poSync();
        },
        addStrip: function () {
            const have = {};
            if (typeof containerPlanData !== "undefined") for (const d of containerPlanData) have[d.itemNo] = 1;
            return '<div style="padding:10px 0 4px;font-size:12.5px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' + poAddHtml(have) + "</div>";
        },
        // the planner rebuilt its list (a filter changed): put the added lines back
        extras: function (list) {
            if (!poContOn()) return;
            const have = {};
            for (const d of list) have[d.itemNo] = 1;
            for (const e of PO.extra) if (!have[e.item] && e.vendor === selectedVendor) { list.push(poContRow(e.item, PO.qty[e.item] || 0)); have[e.item] = 1; }
        },
        after: function () { if (poContOn() && wsTab === "container") poSync(); else syncPoButton(); },
    };
    function itemVendorShown(e) { return !selectedVendor || e.vendor === selectedVendor; }
    function poVendorItems(v, have) {
        let h = "", n = 0;
        for (const item in vendorMapping) {
            if (have[item] || (vendorMapping[item] || []).indexOf(v) === -1) continue;
            h += '<option value="' + escAttr(item) + '">' + esc(desc(item)) + "</option>";
            if (++n >= 3000) break;
        }
        return h;
    }
    // Totals of the ticked lines, written straight into the page (no redraw, so a
    // quantity box keeps the cursor while typing).
    function poSelected() {
        const out = [];
        for (const r of poLive()) if (poIsSel(r)) { const q = Math.round(poQtyOf(r) * 1000) / 1000; out.push({ item: r.item, desc: r.desc, vendor: r.vendor, q: q, mult: r.mult, unit: r.unit }); }
        return out;
    }
    function poSync() {
        const el = document.getElementById("poSummary");
        const sel = poSelected();
        let q = 0, v = 0;
        for (const l of sel) { q += l.q || 0; v += (l.q || 0) * (l.unit || 0); }
        if (el) el.textContent = sel.length ? "Ticked: " + sel.length + (sel.length === 1 ? " line · " : " lines · ") + qty(q) + " units · about " + money(v) : "Nothing ticked yet";
        const all = document.getElementById("poAll");
        if (all) { const open = poLive().filter(function (r) { return !PO.done[r.item]; }); all.checked = open.length > 0 && open.every(function (r) { return PO.sel[r.item]; }); }
        syncPoButton();
    }
    function poPaint(item) {
        document.querySelectorAll("tr[data-po-row]").forEach(function (tr) {
            if (item != null && tr.dataset.poRow !== String(item)) return;
            const r = { item: tr.dataset.poRow };
            tr.setAttribute("style", poRowStyle(r));
            const cb = tr.querySelector("input[data-po-tick]");
            if (cb) cb.checked = !!PO.sel[r.item];
        });
    }
    function poTick(item, on) { if (PO.done[item]) return; if (on) PO.sel[item] = true; else delete PO.sel[item]; poPaint(item); poSync(); }
    function poRowClick(ev, item) {
        const t = ev && ev.target;
        if (t && t.closest && t.closest("input,a,button,select")) return;
        poTick(item, !PO.sel[item]);
    }
    function poAll(on) {
        for (const r of poLive()) { if (PO.done[r.item]) continue; if (on) PO.sel[r.item] = true; else delete PO.sel[r.item]; }
        poPaint(null); poSync();
    }
    function poQty(item, v) {
        const n = parseFloat(v);
        PO.qty[item] = (isFinite(n) && n > 0) ? n : 0;
        if (PO.qty[item] > 0 && !PO.sel[item] && !PO.done[item]) { PO.sel[item] = true; poPaint(item); }   // typing a quantity ticks the line
        poSync();
    }
    function poAddOpen() { PO.adding = true; PO.addErr = ""; poRedraw(); const el = document.getElementById("poAddItem"); if (el && el.focus) el.focus(); }
    function poAddClose() { PO.adding = false; PO.addErr = ""; poRedraw(); }
    function poFindItem(code) {
        const want = String(code || "").trim().toLowerCase();
        if (!want) return null;
        for (const d of allData) if (String(d.item_no).toLowerCase() === want) return d.item_no;
        for (const k in orderData) if (String(k).toLowerCase() === want) return k;
        for (const k in vendorMapping) if (String(k).toLowerCase() === want) return k;
        return null;
    }
    function poAdd() {
        const iEl = document.getElementById("poAddItem"), qEl = document.getElementById("poAddQty");
        if (!iEl || !qEl || !selectedVendor) return;
        const item = poFindItem(iEl.value), q = parseFloat(qEl.value);
        PO.addErr = "";
        if (!item) PO.addErr = "“" + iEl.value.trim() + "” is not an item number in the loaded data.";
        else if (!(q > 0)) PO.addErr = "Enter a quantity above zero.";
        else if (PO.done[item]) PO.addErr = item + " is already on " + PO.done[item].no + " today.";
        else if ((vendorMapping[item] || []).length && (vendorMapping[item] || []).indexOf(selectedVendor) === -1) PO.addErr = item + " belongs to " + vlabel(itemVendor(item)) + ", not this vendor.";
        if (PO.addErr) { poRedraw(); const e2 = document.getElementById("poAddItem"); if (e2) { e2.value = iEl.value; if (e2.focus) e2.focus(); } return; }
        if (PO.src === "container") {   // quantity is in each; the planner shows it in its own units
            const d = containerPlanData.find(function (x) { return x.itemNo === item; });
            if (d) d.orderQty = q;
            else { containerPlanData.push(poContRow(item, q)); if (!PO.extra.some(function (e) { return e.item === item; })) PO.extra.push({ item: item, vendor: selectedVendor }); }
        } else if (!PO._rows.some(function (r) { return r.item === item; }) && !PO.extra.some(function (e) { return e.item === item; })) PO.extra.push({ item: item, vendor: selectedVendor });
        PO.qty[item] = q; PO.sel[item] = true;
        poRedraw();
        const again = document.getElementById("poAddItem");
        if (again && again.focus) again.focus();
    }
    function poRemove(item) {
        PO.extra = PO.extra.filter(function (e) { return e.item !== item; });
        delete PO.sel[item]; delete PO.qty[item];
        if (PO.src === "container" && typeof containerPlanData !== "undefined") { const i = containerPlanData.findIndex(function (d) { return d.itemNo === item && d.extra; }); if (i !== -1) containerPlanData.splice(i, 1); }
        poRedraw();
    }
    function poExit() { if (PO.src === "container") poDropContExtras(); PO.on = false; PO.adding = false; PO.addErr = ""; PO.sel = {}; PO.qty = {}; PO.extra = []; poRedraw(); syncPoButton(); }

    // ----- are today's "ON PO…" marks still true? Asked of Wiise each time the order form opens -----
    // Answer per PO number: null = the order is no longer in Wiise, { ITEM: 1, … } = the items
    // on it now. A number missing from the answer means Wiise could not be asked: leave the mark.
    async function wiisePoLines(numbers) {
        const out = {};
        const base = BC_API_URL + "/companies(" + (await bcGetCompanyId()) + ")";
        for (let i = 0; i < numbers.length; i += 10) {
            const part = numbers.slice(i, i + 10);
            const flt = part.map(function (n) { return "number eq '" + String(n).replace(/'/g, "''") + "'"; }).join(" or ");
            const r = await fetch(base + "/purchaseOrders?$select=id,number&$expand=purchaseOrderLines($select=lineObjectNumber)&$filter=" + encodeURIComponent(flt),
                { headers: { Authorization: "Bearer " + (await bcGetToken()), Accept: "application/json" } });
            if (!r.ok) continue;
            const j = await r.json();
            if (!j || !Array.isArray(j.value)) continue;
            for (const n of part) out[n] = null;
            for (const po of j.value) {
                if (!Array.isArray(po.purchaseOrderLines)) { delete out[po.number]; continue; }   // lines not readable: unknown
                const items = {};
                for (const l of po.purchaseOrderLines) if (l.lineObjectNumber) items[String(l.lineObjectNumber).toUpperCase()] = 1;
                out[po.number] = items;
            }
        }
        return out;
    }
    let _poVerifying = false;
    async function poVerifyDone() {
        if (_poVerifying) return;
        const nos = {};
        for (const item in PO.done) { const no = PO.done[item] && PO.done[item].no; if (no && !/^PO-DEMO-/.test(no)) nos[no] = 1; }
        if (!Object.keys(nos).length) return;
        let signedIn = false;
        try { signedIn = !!(bcMsalInstance && bcMsalInstance.getAllAccounts()[0]); } catch (e) {}
        if (!signedIn) return;
        _poVerifying = true;
        try {
            const res = await wiisePoLines(Object.keys(nos));
            let changed = false;
            for (const item in PO.done) {
                const no = PO.done[item].no;
                if (!(no in res)) continue;
                if (res[no] === null || !res[no][String(item).toUpperCase()]) { delete PO.done[item]; changed = true; }
            }
            if (changed) { poSaveDone(); if (PO.on) poRedraw(); }
        } catch (e) { console.warn("PO marks not checked:", e.message || e); }
        finally { _poVerifying = false; }
    }

    // The button at the top right of the Buy List: Prepare PO → Approve PO.
    function syncPoButton() {
        const b = document.getElementById("wsPreparePoBtn");
        if (!b) return;
        const show = wsMode && ((wsTab === "p_buy" && enabled() && !!D) || (wsTab === "container" && typeof wsContainerReady === "function" && wsContainerReady()));
        b.style.display = show ? "" : "none";
        if (!show) return;
        const on = PO.on && PO.src === poCur();
        b.textContent = on ? "Approve PO" : "Prepare PO";
        b.style.background = on ? "#2e7d32" : "";
        b.style.color = on ? "white" : "";
        b.style.borderColor = on ? "#2e7d32" : "";
    }
    function poButton() {
        if (PO.busy) return;
        const cur = poCur();
        if (!PO.on || PO.src !== cur) {
            const prev = PO.on ? PO.src : "";   // an order form left open on the other list is closed first
            if (prev === "container") poDropContExtras();
            PO.on = true; PO.src = cur; PO.sel = {}; PO.qty = {}; PO.extra = []; PO.adding = false; S.pages = {};
            if (prev === "buy") { const h = document.getElementById("wsProcureHost"); if (h) h.innerHTML = ""; } else if (prev === "container" && typeof renderContainerPlanTable === "function") renderContainerPlanTable(containerNoCubageItems);
            poRedraw(); syncPoButton();
            poVerifyDone();   // drops the marks of orders / lines deleted in Wiise since (not waited for)
            return;
        }
        poApprove();
    }
    // Branch for the order: the Location filter when exactly one real branch is chosen.
    function poBranches() {
        const set = {};
        for (const it in (locData && locData.inv) || {}) for (const l in locData.inv[it]) set[l] = 1;
        return Object.keys(set).filter(function (l) { return l && l !== "DEFAULT"; }).sort();
    }
    function poApprove() {
        const sel = poSelected();
        const zero = sel.filter(function (l) { return !(l.q > 0); });
        const noVend = sel.filter(function (l) { return !l.vendor; });
        if (!sel.length) return poDialog({ step: "msg", title: "Nothing ticked", text: "Tick at least one line before approving the purchase order." });
        if (zero.length) return poDialog({ step: "msg", title: "Quantity missing", text: "These ticked lines have no quantity: " + zero.map(function (l) { return l.item; }).join(", ") + ". Type a quantity or clear the tick." });
        if (noVend.length) return poDialog({ step: "msg", title: "No vendor", text: "These items have no vendor in Wiise, so they cannot go on a purchase order: " + noVend.map(function (l) { return l.item; }).join(", ") + "." });
        const groups = {}, order = [];
        for (const l of sel) { if (!groups[l.vendor]) { groups[l.vendor] = []; order.push(l.vendor); } groups[l.vendor].push(l); }
        const L = (typeof replActive === "function" && replActive()) ? [] : locs();
        const fixed = (L.length === 1 && L[0] !== "DEFAULT") ? L[0] : "";
        poDialog({ step: "approve", groups: order.map(function (v) { return { vendor: v, lines: groups[v] }; }), branch: fixed, branchFixed: !!fixed, err: "" });
    }
    function poDialog(d) { PO.dlg = d; poDrawDialog(); }
    function poClose() { if (PO.busy) return; PO.dlg = null; poDrawDialog(); }
    function poDrawDialog() {
        let ov = document.getElementById("poDlg");
        const d = PO.dlg;
        if (!d) { if (ov) ov.style.display = "none"; return; }
        if (!ov) {
            ov = document.createElement("div");
            ov.id = "poDlg";
            ov.setAttribute("style", "position:fixed;inset:0;z-index:12500;background:rgba(10,12,30,0.55);display:flex;align-items:center;justify-content:center;");
            document.body.appendChild(ov);
        }
        ov.style.display = "flex";
        const btn = function (label, call, primary, id) {
            return '<button type="button" id="' + id + '" onclick="PROC.' + call + '" style="padding:8px 20px;border-radius:6px;font-size:13px;font-weight:700;cursor:pointer;'
                + (primary ? "border:1px solid #1a237e;background:#1a237e;color:white;" : "border:1px solid #bbb;background:white;color:#444;") + '">' + label + "</button>";
        };
        const head = function (t) { return '<div style="font-size:18px;font-weight:700;color:#1a237e;margin-bottom:10px;">' + esc(t) + "</div>"; };
        const today = dmy(isoToday());
        let h = "";
        if (d.step === "msg") {
            h = head(d.title) + '<div style="font-size:13.5px;color:#333;line-height:1.5;">' + esc(d.text) + "</div>"
                + '<div style="margin-top:18px;text-align:right;">' + btn("OK", "poClose()", true, "poDlgOk") + "</div>";
        } else if (d.step === "approve") {
            let nL = 0, tQ = 0, tV = 0, body = "";
            for (const g of d.groups) {
                let q = 0, v = 0, rowsH = "";
                for (const l of g.lines) {
                    q += l.q; v += l.q * (l.unit || 0);
                    const off = l.mult > 1 && Math.abs(l.q / l.mult - Math.round(l.q / l.mult)) > 1e-9;
                    rowsH += '<tr><td style="padding:3px 8px;font-weight:600;white-space:nowrap;">' + esc(l.item) + '</td><td style="padding:3px 8px;">' + esc(l.desc || "") + "</td>"
                        + '<td style="padding:3px 8px;text-align:right;font-weight:700;">' + qty(l.q) + (off ? ' <span style="color:#e65100;font-weight:600;font-size:11px;">not a lot of ' + qty(l.mult) + "</span>" : "") + "</td>"
                        + '<td style="padding:3px 8px;text-align:right;color:#555;">' + (l.unit ? money(l.q * l.unit) : "-") + "</td></tr>";
                }
                nL += g.lines.length; tQ += q; tV += v;
                body += '<div style="margin-top:10px;font-weight:700;color:#1a237e;">' + esc(vlabel(g.vendor)) + ' <span style="font-weight:400;color:#666;">· ' + g.lines.length + (g.lines.length === 1 ? " line · " : " lines · ") + qty(q) + " units · about " + money(v) + "</span></div>"
                    + '<table style="width:100%;border-collapse:collapse;font-size:12.5px;margin-top:4px;"><thead><tr style="color:#888;text-align:left;"><th style="padding:3px 8px;position:static;background:none;color:#888;">Item</th><th style="padding:3px 8px;position:static;background:none;color:#888;">Description</th><th style="padding:3px 8px;text-align:right;position:static;background:none;color:#888;">Order qty</th><th style="padding:3px 8px;text-align:right;position:static;background:none;color:#888;">Est. value</th></tr></thead><tbody>' + rowsH + "</tbody></table>";
            }
            let br;
            if (d.branchFixed) br = "Branch: <strong>" + esc(locShort(d.branch)) + "</strong> (from the Location filter)";
            else br = 'Branch for delivery: <select id="poBranch" onchange="PROC.poSetBranch(this.value)" style="padding:4px 8px;border:1px solid #9fa8da;border-radius:5px;font-size:13px;"><option value="">Choose…</option>'
                + poBranches().map(function (l) { return '<option value="' + escAttr(l) + '"' + (d.branch === l ? " selected" : "") + ">" + esc(locShort(l)) + "</option>"; }).join("") + "</select>"
                + ' <span style="color:#888;">(the Location filter is not on one branch)</span>';
            h = head("Approve purchase order" + (d.groups.length > 1 ? "s" : ""))
                + '<div style="font-size:14px;color:#222;font-weight:600;">Are you approving the PO with these quantities?</div>'
                + '<div style="font-size:12.5px;color:#555;margin-top:4px;">' + d.groups.length + (d.groups.length === 1 ? " purchase order · " : " purchase orders (one per vendor) · ") + nL + (nL === 1 ? " line · " : " lines · ") + qty(tQ) + " units · about " + money(tV) + "</div>"
                + '<div style="max-height:46vh;overflow-y:auto;margin-top:6px;border-top:1px solid #eee;border-bottom:1px solid #eee;padding-bottom:8px;">' + body + "</div>"
                + '<div style="margin-top:10px;font-size:13px;">' + br + "</div>"
                + (d.err ? '<div style="margin-top:8px;color:#c62828;font-weight:600;font-size:12.5px;">' + esc(d.err) + "</div>" : "")
                + '<div style="margin-top:16px;display:flex;justify-content:flex-end;gap:8px;">' + btn("Cancel", "poClose()", false, "poDlgCancel") + btn("OK", "poApproved()", true, "poDlgOk") + "</div>";
        } else if (d.step === "wiise") {
            h = head("Prepare in Wiise?")
                + '<div style="font-size:14px;color:#222;font-weight:600;">Do you want to prepare the PO in Wiise?</div>'
                + '<div style="font-size:12.5px;color:#444;margin-top:8px;line-height:1.6;">' + d.groups.map(function (g) { return "• " + esc(vlabel(g.vendor)) + " — " + g.lines.length + (g.lines.length === 1 ? " line" : " lines"); }).join("<br>")
                + "<br>Branch <strong>" + esc(locShort(d.branch)) + "</strong> · Assigned User ID <strong>" + (d.who ? esc(d.who.id) + "</strong>" + (d.who.src === "fallback" ? " (your Wiise user was not found)" : " (you)") : "&hellip;</strong>") + " · Posting date <strong>" + today + "</strong>"
                + "<br>The order is created <strong>Open</strong> in Wiise. It is not released and nothing is sent to the vendor.</div>"
                + '<div style="margin-top:16px;display:flex;justify-content:flex-end;gap:8px;">' + btn("No", "poClose()", false, "poDlgNo") + btn("Yes", "poSend()", true, "poDlgYes") + "</div>";
        } else if (d.step === "working") {
            h = head("Preparing in Wiise…") + '<div style="font-size:13.5px;color:#333;line-height:1.6;">' + esc(d.text || "Starting…") + "</div>"
                + '<div style="margin-top:8px;font-size:12px;color:#888;">Please keep this window open until it finishes.</div>';
        } else if (d.step === "result") {
            h = head("Purchase orders in Wiise") + d.results.map(function (r) {
                if (r.error) return '<div style="margin-top:8px;padding:9px 12px;border-radius:6px;background:#ffebee;border:1px solid #ef9a9a;color:#b71c1c;font-size:13px;"><strong>' + esc(vlabel(r.vendor)) + " — not created.</strong><br>" + esc(r.error) + "</div>";
                return '<div style="margin-top:8px;padding:9px 12px;border-radius:6px;background:#e8f5e9;border:1px solid #a5d6a7;color:#1b5e20;font-size:13px;"><strong>' + esc(r.number) + "</strong>" + wiiseLink(r.number).replace("font-size:11px;opacity:0.7;", "font-size:15px;font-weight:700;") + " created for " + esc(vlabel(r.vendor)) + " — " + r.ok.length + (r.ok.length === 1 ? " line" : " lines") + (r.demo ? " (demo only, nothing sent to Wiise)" : "")
                    + (r.assigned ? " · assigned to <strong>" + esc(r.assigned) + "</strong>" : "") + (r.assignNote ? '<div style="margin-top:6px;color:#8d6e00;">' + esc(r.assignNote) + "</div>" : "")
                    + (r.unitCheck && r.unitCheck.length ? '<div style="margin-top:6px;color:#8d6e00;"><strong>Check the unit of measure in Wiise on:</strong> ' + esc(r.unitCheck.join(", ")) + " (the quantity was sent in each).</div>" : "")
                    + (r.failed.length ? '<div style="margin-top:6px;color:#b71c1c;"><strong>Not added:</strong> ' + r.failed.map(function (f) { return esc(f.item) + " (" + esc(f.why) + ")"; }).join("; ") + "</div>" : "") + "</div>";
            }).join("")
                + '<div style="margin-top:10px;font-size:12.5px;color:#555;">The arrow next to the number opens the order in Wiise. Check it there, then release it. The lines are now marked in the list; the rest are still free for another purchase order.</div>'
                + '<div style="margin-top:16px;text-align:right;">' + btn("Close", "poClose()", true, "poDlgOk") + "</div>";
        }
        ov.innerHTML = '<div style="background:white;border-radius:12px;padding:22px 26px;width:min(760px,94vw);max-height:90vh;overflow-y:auto;box-shadow:0 12px 40px rgba(0,0,0,0.35);">' + h + "</div>";
    }
    function poSetBranch(v) { if (PO.dlg) { PO.dlg.branch = v; PO.dlg.err = ""; } }
    async function poApproved() {
        const d = PO.dlg;
        if (!d || d.step !== "approve") return;
        if (!d.branch) { d.err = "Choose the branch this order is delivered to."; return poDrawDialog(); }
        d.step = "wiise";
        d.who = _poWho;
        poDrawDialog();
        if (!d.who) {   // look the Wiise user up once, then show it in the prompt
            const who = await poAssignedUser();
            if (PO.dlg === d && d.step === "wiise") { d.who = who; poDrawDialog(); }
        }
    }
    function poErrText(status, body) {
        let m = "";
        try { const j = JSON.parse(body); m = (j.error && j.error.message) || ""; } catch (e) {}
        return (m || body || "").replace(/\s*CorrelationId:.*$/i, "").slice(0, 260) || ("Wiise answered " + status);
    }
    // One purchase order: header → branch + Assigned User ID → lines. Nothing here is
    // ever retried automatically: a repeated POST would create a second order.
    async function wiiseCreatePO(vendorNo, branch, lines, say) {
        const live = !isLocal() || (function () { try { return !!(bcMsalInstance && bcMsalInstance.getAllAccounts()[0]); } catch (e) { return false; } })();
        if (!live) {   // localhost preview: pretend, so the screens can be tried
            await new Promise(function (r) { setTimeout(r, 300); });
            const failed = lines.filter(function (l) { return /FAIL/i.test(l.item); }).map(function (l) { return { item: l.item, why: "demo failure" }; });
            if (/^FAILV/.test(vendorNo)) throw new Error("demo vendor failure");
            return { number: "PO-DEMO-" + String(Date.now()).slice(-4), ok: lines.filter(function (l) { return !/FAIL/i.test(l.item); }), failed: failed, demo: true, assigned: (await poAssignedUser()).id, assignNote: "" };
        }
        const hdr = async function () { return { Authorization: "Bearer " + (await bcGetToken()), Accept: "application/json", "Content-Type": "application/json" }; };
        const base = BC_API_URL + "/companies(" + (await bcGetCompanyId()) + ")";
        const today = isoToday();
        let assigned = (await poAssignedUser()).id, assignNote = "";
        say("Creating the order for " + vlabel(vendorNo) + "…");
        let r = await fetch(base + "/purchaseOrders", { method: "POST", headers: await hdr(), body: JSON.stringify({ vendorNumber: vendorNo, orderDate: today, postingDate: today }) });
        let t = await r.text();
        if (!r.ok) throw new Error(poErrText(r.status, t));
        const po = JSON.parse(t);
        const drop = async function () { try { const d = await fetch(base + "/purchaseOrders(" + po.id + ")", { method: "DELETE", headers: await hdr() }); return d.ok; } catch (e) { return false; } };
        try {
            const pdUrl = BC_ODATA_URL + "/Company('" + encodeURIComponent(BC_CONFIG.companyName) + "')/purchaseDocuments(" + po.id + ")";
            r = await fetch(pdUrl, { method: "PATCH", headers: Object.assign({ "If-Match": "*" }, await hdr()), body: JSON.stringify({ locationCode: branch, assignedUserId: assigned }) });
            if (!r.ok && assigned !== PO_ASSIGNED) {   // Wiise does not know that user ID: PURCHASING instead (same record, safe to repeat)
                assignNote = "Wiise did not accept " + assigned + " as Assigned User ID, so " + PO_ASSIGNED + " was used.";
                assigned = PO_ASSIGNED;
                r = await fetch(pdUrl, { method: "PATCH", headers: Object.assign({ "If-Match": "*" }, await hdr()), body: JSON.stringify({ locationCode: branch, assignedUserId: assigned }) });
            }
            if (!r.ok) throw new Error("Branch / Assigned User ID could not be set: " + poErrText(r.status, await r.text()));
            r = await fetch(pdUrl, { headers: await hdr() });
            const pd = r.ok ? await r.json() : {};
            if (pd.locationCode !== branch || String(pd.assignedUserId || "").toUpperCase() !== assigned) throw new Error("Wiise did not keep the branch (" + (pd.locationCode || "blank") + ") or Assigned User ID (" + (pd.assignedUserId || "blank") + ").");
        } catch (e) {
            const gone = await drop();
            throw new Error((e.message || String(e)) + (gone ? " The empty order " + po.number + " was removed again." : " The empty order " + po.number + " is still in Wiise; please delete it there."));
        }
        // Quantities here are in each (the item's base unit). Without a unit Wiise uses the
        // item's purchase unit (30 would become 30 BOX), so the base unit is sent on every line.
        const baseUnit = {};
        try {
            say(po.number + ": checking units…");
            for (let i = 0; i < lines.length; i += 12) {
                const flt = lines.slice(i, i + 12).map(function (l) { return "number eq '" + String(l.item).replace(/'/g, "''") + "'"; }).join(" or ");
                const ri = await fetch(base + "/items?$select=number,baseUnitOfMeasureCode&$filter=" + encodeURIComponent(flt), { headers: await hdr() });
                if (ri.ok) for (const it of ((await ri.json()).value || [])) if (it.baseUnitOfMeasureCode) baseUnit[it.number] = it.baseUnitOfMeasureCode;
            }
        } catch (e) { console.warn("Item units not readable:", e.message || e); }
        const ok = [], failed = [], unitCheck = [];
        for (let i = 0; i < lines.length; i++) {
            const l = lines[i];
            say(po.number + ": adding line " + (i + 1) + " of " + lines.length + " (" + l.item + ")…");
            try {
                r = await fetch(base + "/purchaseOrders(" + po.id + ")/purchaseOrderLines", { method: "POST", headers: await hdr(), body: JSON.stringify(Object.assign({ lineType: "Item", lineObjectNumber: l.item, quantity: l.q }, baseUnit[l.item] ? { unitOfMeasureCode: baseUnit[l.item] } : {})) });
                if (r.ok) {
                    ok.push(l);
                    let made = {};
                    try { made = await r.json(); } catch (e) {}
                    if (!baseUnit[l.item] || (made.unitOfMeasureCode && made.unitOfMeasureCode !== baseUnit[l.item])) unitCheck.push(l.item + (made.unitOfMeasureCode ? " (" + made.unitOfMeasureCode + ")" : ""));
                } else failed.push({ item: l.item, why: poErrText(r.status, await r.text()) });
            } catch (e) { failed.push({ item: l.item, why: e.message || String(e) }); }
        }
        if (!ok.length) {
            const gone = await drop();
            throw new Error("No line could be added (" + (failed[0] ? failed[0].item + ": " + failed[0].why : "unknown reason") + ")." + (gone ? " The empty order " + po.number + " was removed again." : " The empty order " + po.number + " is still in Wiise; please delete it there."));
        }
        return { number: po.number, ok: ok, failed: failed, assigned: assigned, assignNote: assignNote, unitCheck: unitCheck };
    }
    async function poSend() {
        const d = PO.dlg;
        if (!d || d.step !== "wiise" || PO.busy) return;
        PO.busy = true;
        const results = [];
        const say = function (text) { PO.dlg = { step: "working", text: text }; poDrawDialog(); };
        say("Starting…");
        for (const g of d.groups) {
            try {
                const res = await wiiseCreatePO(g.vendor, d.branch, g.lines, say);
                res.vendor = g.vendor;
                results.push(res);
                for (const l of res.ok) { PO.done[l.item] = { no: res.number, q: l.q }; delete PO.sel[l.item]; }
                poSaveDone();
            } catch (e) {
                results.push({ vendor: g.vendor, error: e.message || String(e) });
            }
        }
        PO.busy = false;
        PO.dlg = { step: "result", results: results };
        poRedraw();
        poDrawDialog();
    }

    // ---------- 3. Back Orders ----------
    function backRows() {
        const useLoc = !!(locData && locData.inv);
        const key = function (item, loc) { return useLoc ? item + "|" + loc : item; };
        const groups = {};
        for (const r of (D.so || [])) (groups[key(r[2], r[3])] = groups[key(r[2], r[3])] || []).push(r);
        const supply = {};
        for (const r of (D.po || [])) (supply[key(r[2], r[3])] = supply[key(r[2], r[3])] || []).push({ doc: r[0], vendor: r[1], exp: r[8], left: r[5] });
        const rows = [];
        const far = "9999-12-31";
        for (const k in groups) {
            const lines = groups[k].slice().sort(function (a, b) { return (a[5] || far).localeCompare(b[5] || far); });
            const item = lines[0][2], loc = lines[0][3];
            let stock = useLoc ? ((locData.inv[item] || {})[loc] || 0) : ((orderData[item] || {}).availInv || 0);
            const pos = (supply[k] || []).sort(function (a, b) { return (a.exp || far).localeCompare(b.exp || far); });
            for (const l of lines) {
                const take = Math.max(0, Math.min(stock, l[4]));
                stock -= take;
                let short = l[4] - take;
                if (short <= 0.0001) continue;
                let need = short, cover = null;
                for (const p of pos) {
                    if (need <= 0) break;
                    if (p.left <= 0) continue;
                    const t = Math.min(p.left, need);
                    p.left -= t; need -= t; cover = p;
                }
                const fully = need <= 0.0001;
                let status, rank;
                if (!cover) { status = "NO PO"; rank = 0; }
                else if (!fully) { status = "PO TOO SMALL"; rank = 1; }
                else if (cover.exp && cover.exp < TODAY) { status = "PO OVERDUE"; rank = 2; }
                else if (cover.exp && l[5] && cover.exp > l[5]) { status = "LATE FOR CUSTOMER"; rank = 3; }
                else { status = "ON ORDER"; rank = 4; }
                const vendor = cover ? cover.vendor : itemVendor(item);
                // Vendor filter: who it was purchased from; the item card's vendor only counts when there is no PO yet.
                if (!lineOK(item, loc) || !(cover ? vendorOK(vendor) : itemVendorOK(item))) continue;
                const cust = (D.soHead && D.soHead[l[0]]) || l[1];
                const d = desc(item);
                if (special(item) || !match(item, d, l[0] + " " + cust)) continue;
                rows.push({ so: l[0], cust: cust, item: item, desc: d, loc: loc, ship: l[5], out: l[4], short: short,
                    po: cover ? cover.doc : "", poExp: cover ? cover.exp : "", vl: vendor ? vlabel(vendor) : "", status: status, rank: rank,
                    wait: (cover && cover.exp && l[5]) ? dDiff(cover.exp, l[5]) : null });
            }
        }
        return rows;
    }
    const BACK_COLOR = { "NO PO": "#c62828", "PO TOO SMALL": "#c62828", "PO OVERDUE": "#ad1457", "LATE FOR CUSTOMER": "#e65100", "ON ORDER": "#2e7d32" };
    const BACK_COLS = [
        { k: "rank", t: "Status", h: "NO PO: nothing on order covers this line. PO TOO SMALL: open orders cover only part of it. PO OVERDUE: the covering order's expected date has passed. LATE FOR CUSTOMER: the order lands after the customer's shipment date. ON ORDER: covered in time.", f: function (r) { return badge(r.status, BACK_COLOR[r.status]); }, csv: function (r) { return r.status; } },
        { k: "so", t: "Sales Order", h: "The sales order waiting on stock." },
        { k: "cust", t: "Customer", h: "The customer on the sales order.", f: function (r) { return descCell(r.cust); } },
        { k: "item", t: "Item", f: function (r) { return itemLink(r.item); } },
        { k: "desc", t: "Description", f: function (r) { return descCell(r.desc); } },
        { k: "loc", t: "Branch", h: "The branch the sales order ships from. Only stock and purchase orders of this branch are counted.", f: function (r) { return esc(locShort(r.loc)); } },
        { k: "ship", t: "Ship Date", h: "Shipment date on the sales order line.", f: function (r) { return dmy(r.ship); } },
        { k: "out", t: "Ordered", n: 1, h: "Quantity still to ship on this line." },
        { k: "short", t: "Short", n: 1, h: "How much of the line stock on hand cannot fill, after earlier sales orders took their share.", f: function (r) { return '<strong style="color:#c62828;">' + qty(r.short) + "</strong>"; } },
        { k: "po", t: "Covered By PO", h: "The purchase order that fills the shortfall, taking open orders in date order." },
        { k: "poExp", t: "PO Expected", h: "The expected receipt date on that purchase order.", f: function (r) { return dmy(r.poExp); } },
        { k: "wait", t: "Days After Ship Date", n: 1, h: "How many days after the customer's shipment date the purchase order is expected. Zero or less means it lands in time.", f: function (r) { return r.wait == null ? "-" : (r.wait > 0 ? "+" + r.wait : String(r.wait)); } },
        { k: "vl", t: "Vendor", h: "The vendor on the covering purchase order. With no purchase order yet, the item's normal vendor from its Wiise item card. The Vendor filter follows this column." },
    ];
    function tabBack() {
        const miss = missing("so", "Open sales order lines");
        if (miss) return shell("Back Orders", "", "", miss);
        const all = backRows();
        const f = S.backFilter;
        const rows = all.filter(function (r) { return f === "all" || (f === "nopo" ? r.rank <= 1 : r.rank >= 2 && r.rank <= 3); });
        const so = {}, cu = {}; let nopo = 0, units = 0, late = 0;
        for (const r of all) { so[r.so] = 1; cu[r.cust] = 1; if (r.rank <= 1) nopo++; if (r.rank === 2 || r.rank === 3) late++; units += r.short; }
        const controls = chip(f === "all", "set('backFilter','all')", "All") + chip(f === "nopo", "set('backFilter','nopo')", "Not covered") + chip(f === "late", "set('backFilter','late')", "Covered late");
        return shell("Back Orders", rows.length.toLocaleString() + " sales order lines short of stock", controls,
            tiles([
                { l: "Lines short", v: all.length.toLocaleString(), h: "Sales order lines stock on hand cannot fill." },
                { l: "Orders affected", v: Object.keys(so).length.toLocaleString() },
                { l: "Customers", v: Object.keys(cu).length.toLocaleString() },
                { l: "Not covered", v: nopo.toLocaleString(), c: nopo ? "#c62828" : "#2e7d32", h: "Lines with no purchase order, or one too small, behind them.", call: "set('backFilter','nopo')", off: "set('backFilter','all')", on: f === "nopo" },
                { l: "Covered late", v: late.toLocaleString(), c: "#e65100", h: "Lines whose purchase order is overdue or lands after the shipment date.", call: "set('backFilter','late')", off: "set('backFilter','all')", on: f === "late" },
                { l: "Units short", v: qty(Math.ceil(units)) },
            ]) + (D.po ? "" : note("<strong>Open purchase orders not available</strong>, so every short line shows as NO PO.", true))
            + note("Stock on hand at each branch is given to that branch's sales orders in shipment-date order. Whatever is left short is matched to open purchase orders for the same branch, earliest expected date first.")
            + table("back", BACK_COLS, rows, { k: "rank", d: 1 }));
    }

    // ---------- 4. Stock Runway ----------
    function runwayRows() {
        const W = S.runwayWeeks;
        const pct = 1 + increasePct() / 100;
        const arr = {}, due = {}, nextPo = {};
        const wk = function (d) { return d ? Math.max(0, Math.floor(dDiff(d, TODAY) / 7)) : 0; };
        if (D.po) for (const r of D.po) {
            if (!lineOK(r[2], r[3])) continue;
            const w = wk(r[8]);
            if (w < W) { (arr[r[2]] = arr[r[2]] || {})[w] = ((arr[r[2]] || {})[w] || 0) + r[5]; }
            if (!nextPo[r[2]] || (r[8] || "") < nextPo[r[2]]) nextPo[r[2]] = r[8] || TODAY;
        }
        if (D.so) for (const r of D.so) {
            if (!lineOK(r[2], r[3])) continue;
            const w = wk(r[5]);
            if (w < W) (due[r[2]] = due[r[2]] || {})[w] = ((due[r[2]] || {})[w] || 0) + r[4];
        }
        const rows = [];
        for (const r of baseRows()) {
            const weekly = (r.monthlyAvg || 0) * pct / 30.4 * 7;
            const a = D.po ? (arr[r.itemNo] || {}) : { 0: r.purchQty };
            const s = D.so ? (due[r.itemNo] || {}) : { 0: r.salesQty };
            if (!(weekly > 0) && !Object.keys(s).length) continue;
            let stock = r.availInv, out = -1, outDay = null;
            const cells = [];
            for (let w = 0; w < W; w++) {
                const open = stock + (a[w] || 0) - (s[w] || 0);
                stock = open - weekly;
                if (out < 0 && stock < 0) {
                    out = w;
                    outDay = w * 7 + (weekly > 0 ? Math.max(0, Math.min(7, Math.floor(open / weekly * 7))) : 0);
                }
                cells.push(stock);
            }
            const np = nextPo[r.itemNo] || "";
            const outDate = out >= 0 ? addDays(TODAY, outDay) : "";
            let status, rank;
            if (out < 0) { status = "OK"; rank = 3; }
            else if (!np && !(r.purchQty > 0)) { status = "NO PO"; rank = 0; }
            else {
                let later = false;
                if (D.po) for (const p of D.po) if (p[2] === r.itemNo && lineOK(p[2], p[3]) && (p[8] || "") > outDate) { later = true; break; }
                status = later ? "PO LANDS LATE" : "ORDER MORE"; rank = later ? 1 : 2;
            }
            if (!S.runwayAll && out < 0) continue;
            rows.push({ item: r.itemNo, desc: r.description, vl: vlabel(r.vendorNo), inv: r.availInv, weekly: weekly, min: r.skuMin || 0,
                cells: cells, out: out < 0 ? 999 : outDay, outDate: outDate, np: np, status: status, rank: rank });
        }
        return rows;
    }
    const RUN_COLOR = { "NO PO": "#c62828", "PO LANDS LATE": "#e65100", "ORDER MORE": "#ad1457", "OK": "#2e7d32" };
    function tabRunway() {
        if (!D) return shell("Stock Runway", "", "", missing());
        const W = S.runwayWeeks;
        let rows = runwayRows();
        const cols = [
            { k: "rank", t: "Status", h: "NO PO: stock runs out and nothing is on order. PO LANDS LATE: an order is coming but after stock runs out. ORDER MORE: the open orders arrive in time but are not enough. OK: stock lasts the whole period.", f: function (r) { return badge(r.status, RUN_COLOR[r.status]); }, csv: function (r) { return r.status; } },
            { k: "item", t: "Item", f: function (r) { return itemLink(r.item); } },
            { k: "desc", t: "Description", f: function (r) { return descCell(r.desc); } },
            { k: "vl", t: "Vendor" },
            { k: "inv", t: "On Hand", n: 1, h: "Stock on hand today for the selected branches." },
            { k: "weekly", t: "Use / Week", n: 1, h: "Forecast usage per week under the selected method, including the Increase %." },
            { k: "out", t: "Runs Out", n: 1, h: "The day projected stock goes below zero.", f: function (r) { return r.outDate ? '<strong style="color:#c62828;">' + dmy(r.outDate) + "</strong>" : "-"; }, csv: function (r) { return dmy(r.outDate); } },
            { k: "np", t: "Next PO", h: "Earliest expected date among this item's open purchase orders. A date in the past means the order is overdue and is counted as arriving this week.", f: function (r) { return r.np ? (r.np < TODAY ? '<span style="color:#c62828;">' + dmy(r.np) + "</span>" : dmy(r.np)) : "-"; } },
        ];
        for (let w = 0; w < W; w++) {
            (function (w) {
                cols.push({ k: "w" + w, t: dmy(addDays(TODAY, w * 7)).slice(0, 5), n: 1,
                    h: "Projected stock at the end of the week starting on this date: last week's stock, plus purchase orders expected that week, less sales orders due that week, less forecast usage.",
                    v: function (r) { return r.cells[w]; },
                    f: function (r) {
                        const v = r.cells[w];
                        const bg = v < 0 ? "background:#ffcdd2;color:#b71c1c;font-weight:700;" : (r.min > 0 && v < r.min ? "background:#ffe0b2;color:#bf360c;" : "");
                        return '<span style="display:inline-block;padding:1px 3px;border-radius:4px;' + bg + '">' + Math.round(v).toLocaleString() + "</span>";
                    },
                    csv: function (r) { return Math.round(r.cells[w]); } });
            })(w);
        }
        let nopo = 0, late = 0, moreN = 0;
        for (const r of rows) { if (r.rank === 0) nopo++; else if (r.rank === 1) late++; else if (r.rank === 2) moreN++; }
        const controls = chip(W === 8, "set('runwayWeeks',8)", "8 weeks") + chip(W === 12, "set('runwayWeeks',12)", "12 weeks") + chip(W === 26, "set('runwayWeeks',26)", "26 weeks")
            + '<span style="width:10px;"></span>' + chip(S.runwayAll, "set('runwayAll'," + (!S.runwayAll) + ")", "Show items that last");
        const tl = [
            { l: "Run out, no PO", v: nopo.toLocaleString(), c: nopo ? "#c62828" : "#2e7d32", h: "Items that run out with nothing on order.", f: function (r) { return r.rank === 0; } },
            { l: "PO lands late", v: late.toLocaleString(), c: "#e65100", h: "Items that run out before their next purchase order arrives.", f: function (r) { return r.rank === 1; } },
            { l: "Order more", v: moreN.toLocaleString(), c: "#ad1457", h: "Items whose open orders arrive in time but do not last the period.", f: function (r) { return r.rank === 2; } },
        ];
        rows = tileRows("runway", tl, rows);
        return shell("Stock Runway", rows.length.toLocaleString() + " items" + (S.runwayAll ? "" : " that run out within " + W + " weeks"), controls,
            tiles(tl, "runway") + ((D.po && D.so) ? "" : note("<strong>Dated order lines not available</strong> — open orders are counted in the first week.", true))
            + note("Week by week: stock on hand, plus purchase orders in the week they are expected, less sales orders in the week they are due, less forecast usage. Red = below zero, amber = below Min. Overdue purchase orders are counted as arriving this week.")
            + table("runway", cols, rows, { k: "out", d: 1 }));
    }

    // ---------- 5. Branch Transfers ----------
    function realLocs() {
        const skip = { DEFAULT: 1 };
        for (const t of ((D && D.transit) || [])) skip[t] = 1;
        const set = {};
        for (const map of [locData.inv, locData.sku]) if (map) for (const it in map) for (const l in map[it]) if (!skip[l]) set[l] = 1;
        return Object.keys(set).sort();
    }
    function transferRows() {
        const L = realLocs();
        const transitIn = {};
        for (const t of ((D && D.tr) || [])) transitIn[t[3] + "|" + t[2]] = (transitIn[t[3] + "|" + t[2]] || 0) + t[4];
        const rows = [];
        const months = Math.max(1, totalMonthsGlobal || 1);
        for (const item in locData.inv) {
            if (special(item) || !itemVendorOK(item) || !itemOK(item)) continue;
            const d = desc(item);
            if (!match(item, d)) continue;
            const it = itemIdx[item];
            const inv = locData.inv[item] || {}, so = (locData.so && locData.so[item]) || {}, po = (locData.po && locData.po[item]) || {};
            const sku = (locData.sku && locData.sku[item]) || {};
            const shorts = [], spare = [];
            for (const l of L) {
                const avg = it ? Math.max(0, (it.location_usage && it.location_usage[l]) || 0) / months : 0;
                const mm = sku[l] || {};
                const tin = transitIn[item + "|" + l] || 0;
                const pos = (inv[l] || 0) - (so[l] || 0) + (po[l] || 0) + tin;
                if (mm.min > 0 && pos < mm.min) shorts.push({ l: l, q: Math.ceil(mm.min - pos), inv: inv[l] || 0, min: mm.min, pos: pos, tin: tin, why: "below Min" });
                else if (S.trNoMin && !(mm.min > 0) && avg > 0 && pos < avg) shorts.push({ l: l, q: Math.ceil(avg - pos), inv: inv[l] || 0, min: 0, pos: pos, tin: tin, why: "under 1 month of usage" });
                const keep = mm.max > 0 ? mm.max : Math.max(mm.min || 0, Math.ceil(avg * 6));
                const free = Math.floor((inv[l] || 0) - (so[l] || 0) - keep);
                if (free > 0) spare.push({ l: l, q: free, inv: inv[l] || 0, keep: keep });
            }
            if (!shorts.length || !spare.length) continue;
            shorts.sort(function (a, b) { return b.q - a.q; });
            for (const s of shorts) {
                spare.sort(function (a, b) { return b.q - a.q; });
                for (const p of spare) {
                    if (s.q <= 0) break;
                    if (p.l === s.l || p.q <= 0) continue;
                    const t = Math.min(s.q, p.q);
                    if (lineOK(item, s.l) || lineOK(item, p.l)) rows.push({ item: item, desc: d, from: p.l, fromInv: p.inv, fromKeep: p.keep, spare: p.q, to: s.l, toInv: s.inv, toMin: s.min,
                        short: s.q, move: t, tin: s.tin, why: s.why, val: t * cost(item) });
                    s.q -= t; p.q -= t;
                }
            }
        }
        return rows;
    }
    const TR_COLS = [
        { k: "item", t: "Item", f: function (r) { return itemLink(r.item); } },
        { k: "desc", t: "Description", f: function (r) { return descCell(r.desc); } },
        { k: "from", t: "From", h: "The branch holding more than it needs.", f: function (r) { return "<strong>" + esc(locShort(r.from)) + "</strong>"; } },
        { k: "fromInv", t: "From On Hand", n: 1, h: "Stock on hand at the sending branch." },
        { k: "fromKeep", t: "From Keeps", n: 1, h: "What the sending branch holds on to: its Max when one is set, otherwise the larger of its Min and six months of its own usage." },
        { k: "spare", t: "Spare", n: 1, h: "Stock on hand at the sending branch, less its sales orders, less what it keeps." },
        { k: "to", t: "To", h: "The branch that is short.", f: function (r) { return "<strong>" + esc(locShort(r.to)) + "</strong>"; } },
        { k: "toInv", t: "To On Hand", n: 1, h: "Stock on hand at the receiving branch." },
        { k: "toMin", t: "To Min", n: 1, h: "Reorder point at the receiving branch." },
        { k: "short", t: "Short By", n: 1, h: "How far the receiving branch's stock position (on hand − sales orders + purchase orders + transfers already coming) is below its Min." },
        { k: "tin", t: "In Transit", n: 1, h: "Already on an open transfer order to the receiving branch. This is counted before a shortage is called." },
        { k: "move", t: "Transfer Qty", n: 1, h: "Suggested quantity to move.", f: function (r) { return '<strong style="color:#1565c0;">' + qty(r.move) + "</strong>"; } },
        { k: "val", t: "Purchase Avoided", n: 1, h: "Transfer quantity at unit cost: what would otherwise be bought.", f: function (r) { return r.val ? money(r.val) : "-"; } },
        { k: "why", t: "Reason", h: "Why the receiving branch counts as short: below its Min, or under one month of usage when it has no Min." },
    ];
    function tabTransfer() {
        if (!locData || !locData.inv) return shell("Branch Transfers", "", "", note("<strong>Branch stock is not loaded.</strong> This tab needs stock per branch, which comes with a snapshot or a live load.", true));
        const rows = transferRows();
        const items = {}; let units = 0, val = 0;
        for (const r of rows) { items[r.item] = 1; units += r.move; val += r.val; }
        const controls = chip(S.trNoMin, "set('trNoMin'," + (!S.trNoMin) + ")", "Include branches without a Min");
        return shell("Branch Transfers", rows.length.toLocaleString() + " suggested transfers", controls,
            tiles([
                { l: "Transfers", v: rows.length.toLocaleString(), h: "Suggested movements between branches." },
                { l: "Items", v: Object.keys(items).length.toLocaleString() },
                { l: "Units to move", v: qty(units) },
                { l: "Purchases avoided", v: money(val), c: "#2e7d32", h: "Value at unit cost of the stock moved instead of bought." },
            ]) + ((D && D.tr) ? "" : note("Open transfer orders are not loaded, so stock already in transit is not counted.", true))
            + note("A branch is short when its stock position is below its Min. A branch has spare stock when it holds more than its Max (or, with no Max, more than its Min and six months of its own usage). The branch filter shows transfers into or out of the chosen branches.")
            + table("transfer", TR_COLS, rows, { k: "val", d: -1 }));
    }

    // ---------- 6. Min/Max Review ----------
    const MM_COLOR = { "NO MIN SET": "#c62828", "MIN TOO LOW": "#e65100", "MAX BELOW NEED": "#e65100", "MIN TOO HIGH": "#1565c0", "NO USAGE": "#6a1b9a", "OK": "#2e7d32" };
    function minmaxRows() {
        const L = realLocs();
        const months = Math.max(1, totalMonthsGlobal || 1);
        const sku = (locData && locData.sku) || {};
        const seen = {};
        const rows = [];
        const one = function (item) {
            if (seen[item]) return; seen[item] = 1;
            if (special(item) || !itemVendorOK(item)) return;
            const it = itemIdx[item], d = desc(item);
            if (!match(item, d)) return;
            const vendor = itemVendor(item);
            const ld = leadDays(vendor, item).d;
            for (const l of L) {
                if (!lineOK(item, l)) continue;
                const mm = (sku[item] && sku[item][l]) || null;
                if (mm && mm.pol) continue;   // back-to-back items carry no stock levels
                const avg = it ? Math.max(0, (it.location_usage && it.location_usage[l]) || 0) / months : 0;
                const min = mm ? (mm.min || 0) : 0, max = mm ? (mm.max || 0) : 0;
                if (!(avg > 0) && !(min > 0)) continue;
                let sold = 0;
                const lm = it && it.location_months && it.location_months[l];
                if (lm) for (const ym in lm) if (lm[ym] > 0) sold++;
                const sMin = Math.ceil(avg / 30.4 * (ld + SAFETY_DAYS)), sMax = Math.ceil(sMin + avg * 2);
                let flag = "OK", rank = 9;
                if (!(avg > 0) && min > 0) { flag = "NO USAGE"; rank = 4; }
                else if (!(min > 0)) { if (sold >= 3) { flag = "NO MIN SET"; rank = 0; } else continue; }
                else if (min < 0.6 * sMin) { flag = "MIN TOO LOW"; rank = 1; }
                else if (max > 0 && max < sMin) { flag = "MAX BELOW NEED"; rank = 2; }
                else if (min > 1.6 * sMin && min - sMin >= 2) { flag = "MIN TOO HIGH"; rank = 3; }
                if (flag === "OK" && !S.mmAll) continue;
                rows.push({ item: item, desc: d, vl: vlabel(vendor), loc: l, avg: avg, sold: sold, lead: ld, min: min, max: max, sMin: sMin, sMax: sMax,
                    diff: sMin - min, flag: flag, rank: rank, val: Math.abs(sMin - min) * cost(item) });
            }
        };
        for (const d of allData) one(d.item_no);
        for (const item in sku) one(item);
        return rows;
    }
    const MM_COLS = [
        { k: "rank", t: "Flag", h: "NO MIN SET: sold in three or more months at this branch but no Min. MIN TOO LOW: under 60% of the suggested Min. MAX BELOW NEED: the Max is under the suggested Min. MIN TOO HIGH: over 160% of the suggested Min. NO USAGE: a Min is set but nothing was used in the period.", f: function (r) { return badge(r.flag, MM_COLOR[r.flag]); }, csv: function (r) { return r.flag; } },
        { k: "item", t: "Item", f: function (r) { return itemLink(r.item); } },
        { k: "desc", t: "Description", f: function (r) { return descCell(r.desc); } },
        { k: "vl", t: "Vendor" },
        { k: "loc", t: "Branch", h: "The branch these levels belong to.", f: function (r) { return esc(locShort(r.loc)); } },
        { k: "avg", t: "Use / Month", n: 1, h: "Average monthly usage at this branch over the date range." },
        { k: "sold", t: "Months Used", n: 1, h: "How many months in the date range had usage at this branch." },
        { k: "lead", t: "Lead (Days)", n: 1, h: "Lead time used for the suggestion." },
        { k: "min", t: "Min Now", n: 1, h: "Reorder point on the stockkeeping unit in Wiise." },
        { k: "max", t: "Max Now", n: 1, h: "Maximum inventory on the stockkeeping unit in Wiise." },
        { k: "sMin", t: "Suggested Min", n: 1, h: "Usage during the lead time plus " + SAFETY_DAYS + " days of safety stock.", f: function (r) { return "<strong>" + qty(r.sMin) + "</strong>"; } },
        { k: "sMax", t: "Suggested Max", n: 1, h: "Suggested Min plus two months of usage.", f: function (r) { return "<strong>" + qty(r.sMax) + "</strong>"; } },
        { k: "diff", t: "Min Change", n: 1, h: "Suggested Min less the Min now.", f: function (r) { return (r.diff > 0 ? "+" : "") + qty(r.diff); } },
    ];
    function tabMinMax() {
        if (!locData || !locData.sku) return shell("Min/Max Review", "", "", note("<strong>Stockkeeping unit levels are not loaded.</strong> This tab needs Min/Max per branch, which comes with a snapshot or a live load.", true));
        let rows = minmaxRows();
        const c = {};
        for (const r of rows) c[r.flag] = (c[r.flag] || 0) + 1;
        const controls = chip(S.mmAll, "set('mmAll'," + (!S.mmAll) + ")", "Show OK rows");
        const flag = function (k) { return function (r) { return r.flag === k; }; };
        const tl = [
            { l: "No Min set", v: (c["NO MIN SET"] || 0).toLocaleString(), c: "#c62828", h: "Regularly used at the branch, but no reorder point.", f: flag("NO MIN SET") },
            { l: "Min too low", v: (c["MIN TOO LOW"] || 0).toLocaleString(), c: "#e65100", h: "The Min would not cover the lead time.", f: flag("MIN TOO LOW") },
            { l: "Max below need", v: (c["MAX BELOW NEED"] || 0).toLocaleString(), c: "#e65100", f: flag("MAX BELOW NEED") },
            { l: "Min too high", v: (c["MIN TOO HIGH"] || 0).toLocaleString(), c: "#1565c0", h: "More safety stock than usage justifies.", f: flag("MIN TOO HIGH") },
            { l: "No usage", v: (c["NO USAGE"] || 0).toLocaleString(), c: "#6a1b9a", h: "A Min is set but the item was not used at the branch in the date range.", f: flag("NO USAGE") },
        ];
        rows = tileRows("minmax", tl, rows);
        return shell("Min/Max Review", rows.length.toLocaleString() + " item × branch rows", controls,
            tiles(tl, "minmax") + note("Suggested Min = usage during the lead time + " + SAFETY_DAYS + " days of safety stock. Suggested Max = suggested Min + two months of usage. Usage is this branch's own, over the date range at the top. Nothing is written back to Wiise.")
            + table("minmax", MM_COLS, rows, { k: "rank", d: 1 }));
    }

    // ---------- 7. Vendors ----------
    function fyStart() { const y = +TODAY.slice(0, 4), m = +TODAY.slice(5, 7); return (m >= 7 ? y : y - 1) + "-07-01"; }
    function priceChanges(vendor) {
        const by = {};
        for (const r of (D.inv || [])) {
            if (r[1] !== vendor || !(r[3] > 0) || !(r[4] > 0)) continue;
            (by[r[2]] = by[r[2]] || []).push(r);
        }
        const out = [];
        for (const item in by) {
            const days = {};
            for (const r of by[item]) { const d = days[r[0]] = days[r[0]] || { q: 0, a: 0 }; d.q += r[3]; d.a += r[4]; }
            const ds = Object.keys(days).sort();
            if (ds.length < 2) continue;
            const last = days[ds[ds.length - 1]], prev = days[ds[ds.length - 2]];
            const p1 = last.a / last.q, p0 = prev.a / prev.q;
            if (!(p0 > 0)) continue;
            const ch = (p1 - p0) / p0 * 100;
            if (Math.abs(ch) < 1) continue;
            out.push({ item: item, desc: desc(item), d0: ds[ds.length - 2], p0: p0, d1: ds[ds.length - 1], p1: p1, ch: ch });
        }
        return out;
    }
    function vendorRows() {
        const V = {};
        const get = function (v) { return V[v] || (V[v] = { vendor: v, vl: vlabel(v), pos: {}, lines: 0, val: 0, od: 0, worst: 0, rcN: 0, onT: 0, onN: 0, fy: 0, tot: 0, items: 0, below: 0 }); };
        const fy = fyStart();
        for (const r of (D.po || [])) {
            if (!lineOK(r[2], r[3])) continue;
            const v = get(r[1]);
            v.pos[r[0]] = 1; v.lines++; v.val += r[10] || r[5] * r[7];
            const late = r[8] ? dDiff(TODAY, r[8]) : 0;
            if (late > 0) { v.od++; if (late > v.worst) v.worst = late; }
        }
        for (const r of (D.rc || [])) {
            if (!iccOK(r[4])) continue;
            const v = get(r[1]);
            v.rcN++;
            if (r[0] && r[6]) { v.onN++; if (r[0] <= r[6]) v.onT++; }
        }
        let total = 0;
        for (const r of (D.inv || [])) {
            if (!iccOK(r[2])) continue;
            const v = get(r[1]);
            v.tot += r[4];
            if (r[0] >= fy) { v.fy += r[4]; total += r[4]; }
        }
        for (const r of plannerAllRows()) {
            if (!r.vendorNo) continue;
            const v = get(r.vendorNo);
            v.items++;
            if (r.skuMin > 0 && (r.availInv - r.salesQty + r.purchQty) < r.skuMin) v.below++;
        }
        if (!_lead) buildLead();
        const rows = [];
        for (const k in V) {
            const v = V[k];
            if (!k || !vendorOK(k) || !match(k, v.vl)) continue;
            v.posN = Object.keys(v.pos).length;
            const m = _lead.v[k];
            v.lead = leadOv[k] > 0 ? leadOv[k] : (m ? m.d : null);
            v.leadTyped = leadOv[k] > 0;
            v.onPct = v.onN ? v.onT / v.onN * 100 : null;
            v.share = total > 0 ? v.fy / total * 100 : 0;
            v.pc = D.inv ? priceChanges(k).length : 0;
            rows.push(v);
        }
        return rows;
    }
    const V_COLS = [
        { k: "vl", t: "Vendor", h: "Click a vendor for their open orders, price changes and receipts.", f: function (r) { return '<a href="#" onclick="PROC.openVendor(\'' + escAttr(r.vendor) + '\');return false;" style="color:#1a237e;font-weight:600;text-decoration:none;">' + esc(r.vl) + "</a>"; } },
        { k: "posN", t: "Open POs", n: 1, h: "Purchase orders with something still to arrive." },
        { k: "lines", t: "Open Lines", n: 1, h: "Purchase order lines still to arrive from this vendor." },
        { k: "val", t: "On Order", n: 1, h: "Cost of everything still to arrive from this vendor, before GST.", f: function (r) { return r.val ? money(r.val) : "-"; } },
        { k: "od", t: "Overdue Lines", n: 1, h: "Open lines past their expected receipt date.", f: function (r) { return r.od ? '<strong style="color:#c62828;">' + r.od + "</strong>" : "-"; } },
        { k: "worst", t: "Worst (Days Late)", n: 1, h: "The most overdue open line.", f: function (r) { return r.worst ? r.worst : "-"; } },
        { k: "lead", t: "Lead (Days)", n: 1, h: "Typical days from order to receipt: typed in by you, else the middle value measured from past receipts.", f: function (r) { return r.lead == null ? "-" : r.lead + (r.leadTyped ? ' <span style="color:#888;font-size:10.5px;">typed in</span>' : ""); }, csv: function (r) { return r.lead == null ? "" : r.lead; } },
        { k: "onPct", t: "On Time", n: 1, h: "Share of received lines that arrived on or before the expected receipt date on the order.", f: function (r) { return r.onPct == null ? "-" : '<span style="color:' + (r.onPct >= 80 ? "#2e7d32" : r.onPct >= 50 ? "#e65100" : "#c62828") + ';font-weight:600;">' + r.onPct.toFixed(0) + "%</span>"; } },
        { k: "rcN", t: "Receipt Lines", n: 1, h: "Item lines received since Wiise went live." },
        { k: "fy", t: "Spend FYTD", n: 1, h: "Invoiced purchases of stock items this financial year (from 1 July), in Australian dollars before GST.", f: function (r) { return r.fy ? money(r.fy) : "-"; } },
        { k: "share", t: "Share", n: 1, h: "This vendor's share of all stock purchases this financial year.", f: function (r) { return r.share ? r.share.toFixed(1) + "%" : "-"; } },
        { k: "pc", t: "Price Changes", n: 1, h: "Items whose latest invoiced unit cost differs by 1% or more from the invoice before.", f: function (r) { return r.pc ? r.pc : "-"; } },
        { k: "items", t: "Items", n: 1, h: "Items in the forecast that list this vendor first." },
        { k: "below", t: "Below Min", n: 1, h: "Of those items, how many have a stock position under their Min right now.", f: function (r) { return r.below ? '<strong style="color:#e65100;">' + r.below + "</strong>" : "-"; } },
    ];
    function openVendor(v) { S.vendor = v; S.pages = {}; if (wsTab !== "p_vendors") wsSelectTab("p_vendors"); else render(); }
    function closeVendor() { S.vendor = null; render(); }
    function vendorDetail(v) {
        if (!_lead) buildLead();
        const po = poRows(v);
        const pc = D.inv ? priceChanges(v) : [];
        const rc = [];
        for (const r of (D.rc || [])) {
            if (r[1] !== v) continue;
            const start = (D.poHead && D.poHead[r[2]] && D.poHead[r[2]].od) || r[3];
            rc.push({ date: r[0], po: r[2], item: r[4], desc: desc(r[4]), qty: r[5], lead: (r[0] && start) ? dDiff(r[0], start) : null, vs: (r[0] && r[6]) ? dDiff(r[0], r[6]) : null });
        }
        const months = {}; let fy = 0, tot = 0;
        const fys = fyStart();
        for (const r of (D.inv || [])) { if (r[1] !== v) continue; months[r[0].slice(0, 7)] = (months[r[0].slice(0, 7)] || 0) + r[4]; tot += r[4]; if (r[0] >= fys) fy += r[4]; }
        const yms = Object.keys(months).sort();
        const mx = Math.max.apply(null, yms.map(function (m) { return months[m]; }).concat([1]));
        const bars = yms.length ? '<div style="margin:6px 18px 14px;display:flex;align-items:flex-end;gap:6px;height:120px;">' + yms.map(function (m) {
            return '<div style="flex:1;max-width:60px;text-align:center;" title="' + escAttr(m + ": " + money(months[m])) + '"><div style="height:' + Math.max(2, Math.round(months[m] / mx * 92)) + 'px;background:linear-gradient(180deg,#5c6bc0,#1a237e);border-radius:3px 3px 0 0;"></div><div style="font-size:10px;color:#888;margin-top:3px;">' + m.slice(5) + "/" + m.slice(2, 4) + "</div></div>";
        }).join("") + "</div>" : note("No invoiced purchases found for this vendor.");
        let odN = 0, val = 0; for (const r of po) { if (r.late > 0) odN++; val += r.val; }
        const m = _lead.v[v];
        const onN = rc.filter(function (r) { return r.vs != null; }).length, onT = rc.filter(function (r) { return r.vs != null && r.vs <= 0; }).length;
        const sec = function (t) { return '<div style="padding:14px 18px 2px;font-weight:700;color:#1a237e;font-size:13px;">' + t + "</div>"; };
        const leadBox = '<span style="font-size:12px;color:#555;">Lead time (days): <input type="number" min="0" step="1" value="' + (leadOv[v] > 0 ? leadOv[v] : "") + '" placeholder="' + (m && m.d > 0 ? m.d : DEFAULT_LEAD) + '" onchange="PROC.setLead(\'' + escAttr(v) + '\',this.value)" style="width:70px;padding:4px 6px;border:1px solid #c5cae9;border-radius:6px;"'
            + H("Lead time", "Type the real number of days from order to arrival for this vendor. It is used by the Buy List and Min/Max Review, and is remembered on this device. Clear the box to go back to the measured figure.") + "></span>";
        return shell(vlabel(v), "vendor detail", leadBox + chip(false, "closeVendor()", "← All vendors"),
            tiles([
                { l: "Open lines", v: po.length.toLocaleString() },
                { l: "On order", v: money(val) },
                { l: "Overdue lines", v: odN.toLocaleString(), c: odN ? "#c62828" : "#2e7d32" },
                { l: "Measured lead", v: m ? m.d + " d" : "-", h: "Middle value of days from order to receipt over " + (m ? m.n : 0) + " received lines." },
                { l: "On time", v: onN ? Math.round(onT / onN * 100) + "%" : "-", h: "Received lines that arrived on or before the expected date." },
                { l: "Spend FYTD", v: money(fy) },
                { l: "Spend since go-live", v: money(tot), h: "Invoiced purchases of stock items since Wiise went live (1 May 2026)." },
            ])
            + sec("Spend by month") + bars
            + sec("Open purchase order lines") + table("vd_po", PO_COLS.filter(function (c) { return c.k !== "vl"; }), po, { k: "late", d: -1 })
            + sec("Price changes (latest invoice vs the one before)") + table("vd_pc", [
                { k: "item", t: "Item", f: function (r) { return itemLink(r.item); } },
                { k: "desc", t: "Description", f: function (r) { return descCell(r.desc); } },
                { k: "d0", t: "Previous", f: function (r) { return dmy(r.d0); } },
                { k: "p0", t: "Previous Cost", n: 1, f: function (r) { return "$" + r.p0.toFixed(2); } },
                { k: "d1", t: "Latest", f: function (r) { return dmy(r.d1); } },
                { k: "p1", t: "Latest Cost", n: 1, f: function (r) { return "$" + r.p1.toFixed(2); } },
                { k: "ch", t: "Change", n: 1, h: "Latest invoiced unit cost against the invoice before, in Australian dollars.", f: function (r) { return '<strong style="color:' + (r.ch > 0 ? "#c62828" : "#2e7d32") + ';">' + (r.ch > 0 ? "+" : "") + r.ch.toFixed(1) + "%</strong>"; } },
            ], pc, { k: "ch", d: -1 })
            + sec("Receipts") + table("vd_rc", [
                { k: "date", t: "Received", f: function (r) { return dmy(r.date); } },
                { k: "po", t: "PO No." },
                { k: "item", t: "Item", f: function (r) { return itemLink(r.item); } },
                { k: "desc", t: "Description", f: function (r) { return descCell(r.desc); } },
                { k: "qty", t: "Qty", n: 1 },
                { k: "lead", t: "Days From Order", n: 1, h: "Receipt date less the order date. For orders already closed in Wiise the receipt's document date stands in for the order date.", f: function (r) { return r.lead == null ? "-" : r.lead; } },
                { k: "vs", t: "Vs Expected", n: 1, h: "Days after (+) or before (−) the expected receipt date.", f: function (r) { return r.vs == null ? "-" : (r.vs > 0 ? '<span style="color:#c62828;">+' + r.vs + "</span>" : String(r.vs)); } },
            ], rc, { k: "date", d: -1 }));
    }
    function tabVendors() {
        if (!D) return shell("Vendors", "", "", missing());
        if (S.vendor) return vendorDetail(S.vendor);
        let rows = vendorRows();
        let val = 0, od = 0, fy = 0, open = 0, wk = 0;
        const wkV = {};
        for (const r of rows) { val += r.val; od += r.od; fy += r.fy; if (r.posN) open++; }
        for (const r of (D.po || [])) if (lineOK(r[2], r[3]) && vendorOK(r[1]) && r[8]) { const l = dDiff(TODAY, r[8]); if (l <= 0 && l >= -7) { wk++; wkV[r[1]] = 1; } }
        const tl = [
            { l: "On order", v: money(val), h: "Cost of everything still to arrive, before GST." },
            { l: "Vendors with open POs", v: open.toLocaleString(), f: function (r) { return r.posN > 0; } },
            { l: "Overdue lines", v: od.toLocaleString(), c: od ? "#c62828" : "#2e7d32", h: "Vendors with at least one overdue line.", f: function (r) { return r.od > 0; } },
            { l: "Lines due in 7 days", v: wk.toLocaleString(), c: "#e65100", h: "Vendors with a line expected within the next week.", f: function (r) { return !!wkV[r.vendor]; } },
            { l: "Spend FYTD", v: money(fy), h: "Invoiced purchases of stock items since 1 July.", f: function (r) { return r.fy > 0; } },
        ];
        rows = tileRows("vendors", tl, rows);
        return shell("Vendors", rows.length.toLocaleString() + " vendors", "",
            tiles(tl, "vendors") + [missing("rc", "Purchase receipts"), missing("inv", "Invoiced purchase cost")].join("")
            + note("Spend and receipts start at Wiise go-live (1 May 2026). Lead time is measured from order date to receipt; for orders already closed in Wiise the receipt's document date stands in for the order date, so check it and type the real figure in the vendor's detail when it looks wrong.")
            + table("vendors", V_COLS, rows, { k: "val", d: -1 }));
    }

    // ---------- 8. Slow & Dead Stock ----------
    function slowRows() {
        const N = S.slowMonths > 0 ? S.slowMonths : 6;
        const cur = TODAY.slice(0, 7);
        const mdiff = function (a, b) { return (+a.slice(0, 4) - +b.slice(0, 4)) * 12 + (+a.slice(5, 7) - +b.slice(5, 7)); };
        const L = locs();
        const rows = [];
        for (const item in orderData) {
            if (special(item) || !itemVendorOK(item) || !itemOK(item)) continue;
            const od = getScopedOrderData(item);
            const inv = od.availInv || 0;
            if (!(inv > 0)) continue;
            const d = desc(item);
            if (!match(item, d)) continue;
            const it = itemIdx[item];
            let last = "", monthly = 0;
            if (it) {
                let mm = it.months_data || {};
                const Li = replOn() ? replNarrow(item, L) : L;
                if (Li.length && it.location_months) { mm = {}; for (const l of Li) { const x = it.location_months[l]; if (x) for (const ym in x) mm[ym] = (mm[ym] || 0) + x[ym]; } }
                for (const ym in mm) if (mm[ym] > 0 && ym > last) last = ym;
                monthly = getDisplayValues(it, "standard").monthly_avg || 0;
            }
            const since = last ? mdiff(cur, last) : null;
            const cover = monthly > 0 ? inv / monthly : Infinity;
            const mmx = getSkuMinMax(item);
            const over = (mmx && mmx.max > 0 && inv > mmx.max) ? inv - mmx.max : 0;
            let cat, rank, excess;
            if (since == null || since >= N) { cat = "DEAD"; rank = 0; excess = inv; }
            else if (cover > 12) { cat = "SLOW"; rank = 1; excess = inv - 12 * monthly; }
            else if (over > 0) { cat = "OVER MAX"; rank = 2; excess = over; }
            else continue;
            if (S.slowCat !== "all" && S.slowCat !== cat) continue;
            const c = cost(item);
            rows.push({ item: item, desc: d, vl: vlabel(itemVendor(item)), cat: cat, rank: rank, inv: inv, last: last, since: since == null ? 999 : since,
                monthly: monthly, cover: isFinite(cover) ? cover : 9999, max: mmx ? mmx.max : null, excess: excess, unit: c, val: inv * c, exVal: excess * c });
        }
        return rows;
    }
    const SLOW_COLOR = { "DEAD": "#c62828", "SLOW": "#e65100", "OVER MAX": "#6a1b9a" };
    const SLOW_COLS = [
        { k: "rank", t: "Type", h: "DEAD: in stock, no usage for the chosen number of months. SLOW: more than 12 months of cover. OVER MAX: stock above the Max.", f: function (r) { return badge(r.cat, SLOW_COLOR[r.cat]); }, csv: function (r) { return r.cat; } },
        { k: "item", t: "Item", f: function (r) { return itemLink(r.item); } },
        { k: "desc", t: "Description", f: function (r) { return descCell(r.desc); } },
        { k: "vl", t: "Vendor" },
        { k: "inv", t: "On Hand", n: 1 },
        { k: "last", t: "Last Used", h: "The last month with usage in the loaded history.", f: function (r) { return r.last ? r.last.slice(5) + "/" + r.last.slice(0, 4) : '<span style="color:#888;">none in history</span>'; } },
        { k: "since", t: "Months Idle", n: 1, h: "Months since the last usage.", f: function (r) { return r.since === 999 ? "-" : r.since; }, csv: function (r) { return r.since === 999 ? "" : r.since; } },
        { k: "monthly", t: "Use / Month", n: 1, h: "Average monthly usage over the date range at the top." },
        { k: "cover", t: "Cover (Months)", n: 1, h: "Stock on hand divided by monthly usage.", f: function (r) { return r.cover === 9999 ? "∞" : r.cover.toFixed(1); }, csv: function (r) { return r.cover === 9999 ? "" : r.cover.toFixed(1); } },
        { k: "max", t: "Max", n: 1 },
        { k: "excess", t: "Excess Qty", n: 1, h: "DEAD: everything on hand. SLOW: stock beyond 12 months of usage. OVER MAX: stock above the Max.", f: function (r) { return qty(Math.floor(r.excess)); } },
        { k: "val", t: "Stock Value", n: 1, h: "Stock on hand at unit cost.", f: function (r) { return r.unit ? money(r.val) : "-"; } },
        { k: "exVal", t: "Excess Value", n: 1, h: "Excess quantity at unit cost.", f: function (r) { return r.unit ? "<strong>" + money(r.exVal) + "</strong>" : "-"; } },
    ];
    function tabSlow() {
        // tile counts cover every category, so a tile still shows its number while another one is the filter
        const k = S.slowCat;
        S.slowCat = "all";
        let allRows;
        try { allRows = slowRows(); } finally { S.slowCat = k; }
        const c = {}; let val = 0, ex = 0;
        for (const r of allRows) c[r.cat] = (c[r.cat] || 0) + 1;
        const rows = k === "all" ? allRows : allRows.filter(function (r) { return r.cat === k; });
        for (const r of rows) { val += r.val; ex += r.exVal; }
        const controls = '<span style="font-size:12px;color:#555;">Dead after <input type="number" min="1" max="36" value="' + S.slowMonths + '" onchange="PROC.set(\'slowMonths\',parseFloat(this.value)||6)" style="width:52px;padding:4px 6px;border:1px solid #c5cae9;border-radius:6px;"'
            + H("Dead after", "An item in stock with no usage for this many months counts as dead.") + "> months</span>"
            + chip(k === "all", "set('slowCat','all')", "All") + chip(k === "DEAD", "set('slowCat','DEAD')", "Dead") + chip(k === "SLOW", "set('slowCat','SLOW')", "Slow") + chip(k === "OVER MAX", "set('slowCat','OVER MAX')", "Over Max");
        const first = (globalSortedMonths && globalSortedMonths[0]) || "";
        return shell("Slow & Dead Stock", rows.length.toLocaleString() + " items", controls,
            tiles([
                { l: "Dead", v: (c.DEAD || 0).toLocaleString(), c: "#c62828", call: "set('slowCat','DEAD')", off: "set('slowCat','all')", on: k === "DEAD" },
                { l: "Slow", v: (c.SLOW || 0).toLocaleString(), c: "#e65100", call: "set('slowCat','SLOW')", off: "set('slowCat','all')", on: k === "SLOW" },
                { l: "Over Max", v: (c["OVER MAX"] || 0).toLocaleString(), c: "#6a1b9a", call: "set('slowCat','OVER MAX')", off: "set('slowCat','all')", on: k === "OVER MAX" },
                { l: "Stock value", v: money(val), h: "Value at unit cost of the stock in these rows." },
                { l: "Excess value", v: money(ex), c: "#c62828", h: "Value at unit cost of the excess quantity." },
            ]) + ((D && D.cost) ? "" : note("<strong>Unit costs not loaded</strong> — values show as a dash.", true))
            + note("Usage history on screen starts " + (first ? first.slice(5) + "/" + first.slice(0, 4) : "at the date range") + ". “None in history” means no usage since then — tick <strong>Include old NAV data</strong> and widen the date range to look further back.")
            + table("slow", SLOW_COLS, rows, { k: "exVal", d: -1 }));
    }

    // ---------- 9. Forecast Accuracy ----------
    let _acc = null;
    function accuracy() {
        const L = locs();
        const sig = L.join(",") + "|" + (replOn() ? replKey() : "") + "|" + (typeof iccActive === "function" && iccActive() ? iccSel.join(",") : "") + "|" + allData.length + "|" + globalSortedMonths.join(",") + "|" + totalMonthsGlobal;
        if (_acc && _acc.sig === sig) return _acc;
        const months = globalSortedMonths.slice();
        const cur = new Date().getUTCFullYear() + "-" + String(new Date().getUTCMonth() + 1).padStart(2, "0");
        const complete = months.filter(function (m) { return m < cur; });
        const tests = [];
        for (let i = complete.length - 1; i >= 3 && tests.length < 3; i--) tests.unshift(i);
        const methods = PLANNER_METHODS.map(function (m) { return m.key; });
        const res = { sig: sig, tests: tests.map(function (i) { return complete[i]; }), items: {}, methods: methods };
        if (!tests.length) return (_acc = res);
        const keepMonths = globalSortedMonths, keepTotal = totalMonthsGlobal;
        try {
            for (const it of allData) {
                if (!itemOK(it.item_no)) continue;
                let mm = it.months_data || {};
                const Li = replOn() ? replNarrow(it.item_no, L) : L;
                if (Li.length && it.location_months) { mm = {}; for (const l of Li) { const x = it.location_months[l]; if (x) for (const ym in x) mm[ym] = (mm[ym] || 0) + x[ym]; } }
                const err = {}; let act = 0;
                for (const m of methods) err[m] = 0;
                for (const i of tests) {
                    const M = complete[i];
                    const train = {};
                    for (const ym in mm) if (ym < M) train[ym] = mm[ym];
                    globalSortedMonths = complete.slice(0, i);
                    totalMonthsGlobal = i;
                    const a = Math.max(0, mm[M] || 0);
                    act += a;
                    for (const m of methods) {
                        const p = calcForecastByMethod(train, i, m).monthly_avg || 0;
                        err[m] += Math.abs(p - a);
                    }
                }
                res.items[it.item_no] = { act: act, err: err };
            }
        } finally { globalSortedMonths = keepMonths; totalMonthsGlobal = keepTotal; }
        return (_acc = res);
    }
    function tabAccuracy() {
        const A = accuracy();
        if (!A.tests.length) return shell("Forecast Accuracy", "", "", note("<strong>Not enough history.</strong> This check needs at least four complete months in the date range (three to learn from, one to test).", true));
        const label = {}; for (const m of PLANNER_METHODS) label[m.key] = m.label;
        const curM = A.methods.indexOf(selectedForecastMethod) !== -1 ? selectedForecastMethod : "standard";
        const tot = {}; let totAct = 0;
        for (const m of A.methods) tot[m] = 0;
        const rows = [];
        for (const r of baseRows()) {
            const x = A.items[r.itemNo];
            if (!x || !(x.act > 0)) continue;
            totAct += x.act;
            const row = { item: r.itemNo, desc: r.description, vl: vlabel(r.vendorNo), act: x.act / A.tests.length };
            let best = null;
            for (const m of A.methods) {
                tot[m] += x.err[m];
                row[m] = Math.max(0, 1 - x.err[m] / x.act) * 100;
                if (best == null || x.err[m] < x.err[best]) best = m;
            }
            row.best = label[best]; row.bestKey = best; row.cur = row[curM]; row.gain = row[best] - row[curM];
            rows.push(row);
        }
        let bestAll = null;
        for (const m of A.methods) if (bestAll == null || tot[m] < tot[bestAll]) bestAll = m;
        const pctCell = function (k) { return function (r) { const v = r[k]; return '<span style="' + (r.bestKey === k ? "font-weight:700;color:#2e7d32;" : "color:#555;") + '">' + v.toFixed(0) + "%</span>"; }; };
        const cols = [
            { k: "item", t: "Item", f: function (r) { return itemLink(r.item); } },
            { k: "desc", t: "Description", f: function (r) { return descCell(r.desc); } },
            { k: "vl", t: "Vendor" },
            { k: "act", t: "Actual / Month", n: 1, h: "Average actual usage per month over the tested months." },
        ];
        for (const m of A.methods) cols.push({ k: m, t: label[m], n: 1, h: "How close this method came over the tested months: 100% less the total miss as a share of actual usage. Green marks the best method for the item.", f: pctCell(m), csv: (function (m) { return function (r) { return r[m].toFixed(0) + "%"; }; })(m) });
        cols.push({ k: "best", t: "Best Method", h: "The method with the smallest total miss for this item." });
        cols.push({ k: "gain", t: "Gain vs Current", n: 1, h: "How many points better the best method is than the method selected at the top (" + label[curM] + ").", f: function (r) { return r.gain > 0.5 ? '<strong style="color:#2e7d32;">+' + r.gain.toFixed(0) + " pts</strong>" : "-"; }, csv: function (r) { return r.gain.toFixed(0); } });
        const tl = A.methods.map(function (m) {
            const a = totAct > 0 ? Math.max(0, 1 - tot[m] / totAct) * 100 : 0;
            return { l: label[m] + (m === curM ? " (selected)" : ""), v: a.toFixed(0) + "%", c: m === bestAll ? "#2e7d32" : "#1a237e", h: "Accuracy of this method across every item shown, weighted by volume." + (m === bestAll ? " Best overall." : "") + " As a filter it lists the items where this method is the best one.", f: function (r) { return r.bestKey === m; } };
        });
        const shown = tileRows("accuracy", tl, rows);
        const tested = A.tests.map(function (m) { return m.slice(5) + "/" + m.slice(0, 4); }).join(", ");
        return shell("Forecast Accuracy", shown.length.toLocaleString() + " items · tested on " + tested, "",
            tiles(tl, "accuracy") + note("For each tested month, every method was given only the months before it and asked to predict that month; the prediction is compared with what was actually used. Tested months: <strong>" + tested + "</strong>. Accuracy = 100% − total miss ÷ actual usage. Items with no usage in the tested months are left out.")
            + table("accuracy", cols, shown, { k: "act", d: -1 }));
    }

    // ---------- tables always fit the panel (no sideways scrolling) ----------
    let _fitCss = false, _fitTimer = null;
    function fitCss() {
        if (_fitCss) return;
        _fitCss = true;
        const st = document.createElement("style");
        st.textContent = "#wsProcureHost .proc-fit{overflow-x:hidden;}"
            + "#wsProcureHost .proc-fit table{width:100%;table-layout:auto;}"
            + "#wsProcureHost .proc-fit th{white-space:normal;padding:7px 6px;font-size:10.5px;line-height:1.25;letter-spacing:0;vertical-align:bottom;}"
            + "#wsProcureHost .proc-fit td{white-space:normal;padding:5px 6px;font-size:12px;line-height:1.3;overflow-wrap:break-word;}"
            + "#wsProcureHost .proc-fit .proc-desc{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere;min-width:110px;}";
        document.head.appendChild(st);
        window.addEventListener("resize", function () { clearTimeout(_fitTimer); _fitTimer = setTimeout(fitTables, 150); });
    }
    // Wrapping handles most screens; when a table is still wider than the panel
    // (26-week runway, small laptop) it is scaled down to the panel width.
    function fitTables() {
        const host = document.getElementById("wsProcureHost");
        if (!host || !host.querySelectorAll) return;
        host.querySelectorAll(".proc-fit").forEach(function (sc) {
            const t = sc.querySelector("table");
            if (!t) return;
            t.style.zoom = "";
            const w = sc.clientWidth, tw = t.offsetWidth;
            if (w > 0 && tw > w + 1) t.style.zoom = String(Math.floor(w / tw * 1000) / 1000);
        });
    }

    // ---------- render / export ----------
    const RENDER = { p_po: tabPO, p_buy: tabBuy, p_back: tabBack, p_runway: tabRunway, p_transfer: tabTransfer, p_minmax: tabMinMax, p_vendors: tabVendors, p_slow: tabSlow, p_accuracy: tabAccuracy };
    function render() {
        const host = document.getElementById("wsProcureHost");
        if (!host || !wsMode || !isTab(wsTab) || !enabled()) return;
        _base = null;
        prep();
        fitCss();
        const sc = host.querySelector ? host.querySelector(".table-scroll") : null;
        const keep = sc ? { t: sc.scrollTop, l: sc.scrollLeft } : null;
        let html;
        try { html = (RENDER[wsTab] || tabPO)(); }
        catch (e) { console.error("Procurement tab failed:", e); html = shell("Something went wrong", "", "", note("This tab could not be built: " + esc(e.message || String(e)), true)); }
        host.innerHTML = html;
        if (keep && host.querySelector) { const s2 = host.querySelector(".table-scroll"); if (s2) { s2.scrollTop = keep.t; } }
        fitTables();
        if (wsTab === "p_buy" && poBuyOn()) poSync(); else syncPoButton();
    }
    function exportCSV() {
        if (!S.last) return;
        const cols = S.last.cols.filter(function (c) { return !c.noexport; });
        const strip = function (h) { const d = document.createElement("div"); d.innerHTML = h; return (d.textContent || "").trim(); };
        // figures go in as real numbers so Excel can add and filter them
        const num = function (c, v) {
            if (typeof v === "number") return v;
            const s = String(v == null ? "" : v);
            if (c.k === "item") return xlItemCode(s);
            return (c.n && /^-?\d+(\.\d+)?$/.test(s)) ? Number(s) : s;
        };
        const rows = S.last.rows.map(function (r) {
            return cols.map(function (c) {
                if (c.csv) return num(c, c.csv(r));
                if (c.n && !c.f) return num(c, r[c.k] == null ? "" : r[c.k]);
                if (c.f) return num(c, strip(c.f(r)).replace(/^\$/, "").replace(/(\d),(?=\d{3})/g, "$1"));
                return num(c, r[c.k]);
            });
        });
        // A to Z: vendor first when the sheet leads with one, then item; sheets with no item use their first column
        const iItem = cols.findIndex(function (c) { return c.k === "item"; });
        const sortIdx = [];
        if (cols[0].k === "vl") sortIdx.push(0);
        if (iItem !== -1) sortIdx.push(iItem);
        if (sortIdx.indexOf(0) === -1) sortIdx.push(0);
        const tab = TABS.find(function (t) { return t.key === wsTab; });
        const label = tab ? tab.label : "Procurement";
        xlExport(label.replace(/[^A-Za-z0-9]+/g, "_") + "_" + TODAY + ".xlsx", label, cols.map(function (c) { return c.t; }), rows, sortIdx);
    }

    // ---------- data in ----------
    function setData(payload, when) {
        D = payload || null; asOf = when || ""; _lead = null; _acc = null; loading = false;
        if (D && D.diagnostics) console.log("Purchasing data:", D.diagnostics);
        if (typeof wsRenderTabs === "function") wsRenderTabs();
        render();
    }
    // After a snapshot is on screen: fetch the purchasing file that goes with it.
    async function afterSnapshot() {
        if (!enabled() || isLocal()) return;
        loading = true;
        try {
            const p = await fetchAndDecrypt("snapshots/procure.bin", "purchasing data", { quiet: true });
            if (p && p.data) setData(p.data, "as of " + ((p.meta && p.meta.fetchedAtMelbourne) || "snapshot"));
            else { loading = false; render(); }
        } catch (e) {
            loading = false;
            console.warn("Purchasing data not loaded:", e.message || e);
            render();
        }
    }
    // During a live load: fetch straight from Wiise.
    async function liveLoad() {
        if (!enabled() || typeof bcFetchProcurement !== "function") return;
        loading = true;
        try { setData(await bcFetchProcurement(), "live"); }
        catch (e) { loading = false; console.warn("Purchasing data not loaded:", e.message || e); }
    }
    // Localhost preview: invent purchasing data on top of the demo items.
    function loadDemo() {
        if (!isLocal()) return;
        let seed = 7;
        const rnd = function () { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
        const today = isoToday();
        const p = { v: 1, po: [], poHead: {}, so: [], soHead: {}, rc: [], inv: [], cost: {}, tr: [], transit: ["IN"], vn: {}, diagnostics: { demo: "demo data" } };
        let n = 100;
        for (const d of allData) {
            const item = d.item_no, v = itemVendor(item) || "2124";
            p.vn[v] = vendorNames[v] || "Vendor " + v;
            p.cost[item] = Math.round((5 + rnd() * 80) * 100) / 100;
            const poL = (locData.po && locData.po[item]) || {};
            for (const l in poL) {
                const doc = "PO" + (n++);
                const exp = addDays(today, Math.floor(rnd() * 70) - 20);
                p.poHead[doc] = { od: addDays(exp, -40), vn: p.vn[v], st: "Open", cur: "" };
                p.po.push([doc, v, item, l, poL[l] + 10, poL[l], 10, p.cost[item], exp, d.description, Math.round(poL[l] * p.cost[item])]);
            }
            const soL = (locData.so && locData.so[item]) || {};
            for (const l in soL) {
                const doc = "SO" + (n++);
                p.soHead[doc] = "Customer " + (1 + Math.floor(rnd() * 12));
                const half = Math.ceil(soL[l] / 2);
                p.so.push([doc, "C" + n, item, l, half, addDays(today, Math.floor(rnd() * 30) - 5)]);
                if (soL[l] - half > 0) p.so.push(["SO" + (n++), "C" + n, item, l, soL[l] - half, addDays(today, Math.floor(rnd() * 40))]);
                p.soHead["SO" + (n - 1)] = "Customer " + (1 + Math.floor(rnd() * 12));
            }
            for (let k = 0; k < 4; k++) {
                const post = addDays(today, -Math.floor(rnd() * 150) - 5);
                const lead = 20 + Math.floor(rnd() * 40);
                p.rc.push([post, v, "POX" + n + k, addDays(post, -lead), item, 50 + Math.floor(rnd() * 200), addDays(post, Math.floor(rnd() * 14) - 7)]);
                const q = 50 + Math.floor(rnd() * 200);
                p.inv.push([post, v, item, q, Math.round(q * p.cost[item] * (0.9 + k * 0.04) * 100) / 100]);
            }
            if (rnd() < 0.2) p.tr.push(["TO" + (n++), "10", "20", item, 5 + Math.floor(rnd() * 20), addDays(today, 3)]);
        }
        setData(p, "demo data");
    }

    return { TABS: TABS, tabs: tabs, enabled: enabled, isTab: isTab, render: render, exportCSV: exportCSV, setData: setData,
        afterSnapshot: afterSnapshot, liveLoad: liveLoad, loadDemo: loadDemo,
        buyMinOn: function () { return S.buyMin; }, sortBy: sortBy, more: more, set: set, setLead: setLead, openVendor: openVendor, closeVendor: closeVendor,
        openPO: openPO, clearPO: clearPO, leaveFocus: leaveFocus,
        syncPoButton: syncPoButton, poButton: poButton, poTick: poTick, poRowClick: poRowClick, poAll: poAll, poQty: poQty,
        poAddOpen: poAddOpen, poAddClose: poAddClose, poAdd: poAdd, poRemove: poRemove, poExit: poExit,
        tile: tile, poC: poC, poClose: poClose, poSetBranch: poSetBranch, poApproved: poApproved, poSend: poSend, _po: PO, _wiiseCreatePO: wiiseCreatePO, _wiisePoLines: wiisePoLines, _poVerifyDone: poVerifyDone,
        _state: S, _data: function () { return D; } };
})();
