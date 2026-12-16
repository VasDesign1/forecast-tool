// ============================================================
// stock-value.js — the "Stock on hand" window: dollar value of the stock
// accounts in the Wiise General Ledger, now and at any earlier date.
// Data comes with the snapshot (bcFetchStockValue in bc-fetchers.js); when the
// loaded data has none, opening the window reads it from Wiise directly.
// Uses esc / escAttr from index.html. Global: STOCKVAL.
// ============================================================
"use strict";
const STOCKVAL = (function () {
    let D = null;            // { accounts: [[no, name, now]], days: { date: [movement per account] } }
    let asOf = "";           // snapshot time; "" = read live
    let H = null;            // { dates: [...], vals: [[value per account] per date] }, every calendar day
    let past = "";           // the earlier date being compared
    let acc = -1;            // account on the chart, -1 = all accounts together
    let loading = false, err = "", step = "", run = 0;
    const sort = { cmp: { k: "no", d: 1 }, mon: { k: "date", d: -1 } };

    function $(id) { return document.getElementById(id); }
    function isOpen() { return $("stockValModal").classList.contains("active"); }
    function iso(d) { return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); }
    function nextDay(s) { const d = new Date(s + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); }
    const MON = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
    function nice(s) { return +s.slice(8) + " " + MON[+s.slice(5, 7) - 1].slice(0, 3) + " " + s.slice(0, 4); }
    function money(n) { const r = Math.round(n); return (r < 0 ? "-$" : "$") + Math.abs(r).toLocaleString(); }
    function change(n) { const r = Math.round(n); return (r > 0 ? "+$" : r < 0 ? "-$" : "$") + Math.abs(r).toLocaleString(); }
    function pct(a, b) { return Math.abs(a) < 0.5 ? null : (b - a) / Math.abs(a) * 100; }
    function pctText(p) { return p === null ? "-" : (p > 0 ? "+" : "") + p.toFixed(1) + "%"; }
    function sum(a) { let t = 0; for (const x of a) t += x; return t; }
    function pick(row) { return acc === -1 ? sum(row) : row[acc]; }
    function nowRow() { return D.accounts.map(function (a) { return a[2]; }); }
    function accName(i) { return i === -1 ? "All stock accounts" : D.accounts[i][0] + " " + D.accounts[i][1]; }

    function setData(d, when) {
        run++;   // a read still under way belongs to the old data
        D = d; asOf = d ? when : ""; err = ""; loading = false; acc = -1; past = "";
        H = d ? history(d) : null;
        if (isOpen()) { if (D) draw(); else load(); }
    }
    function history(d) {
        const days = Object.keys(d.days || {}).sort();
        if (!days.length) return null;
        const end = d.fetchedAtUtc ? iso(new Date(d.fetchedAtUtc)) : iso(new Date());
        const at = d.accounts.map(function () { return 0; }), h = { dates: [], vals: [] };
        for (let day = days[0]; day <= end; day = nextDay(day)) {
            const m = d.days[day];
            if (m) for (let i = 0; i < at.length; i++) at[i] += m[i] || 0;
            h.dates.push(day); h.vals.push(at.slice());
        }
        return h.dates.length ? h : null;
    }
    function rowAt(date) {
        if (date <= H.dates[0]) return H.vals[0];
        const i = H.dates.indexOf(date);
        return H.vals[i === -1 ? H.vals.length - 1 : i];
    }
    function monthEnds() {
        return H.dates.filter(function (d, i) { return i + 1 < H.dates.length && H.dates[i + 1].slice(0, 7) !== d.slice(0, 7); });
    }

    function open() {
        $("stockValModal").classList.add("active");
        if (D) draw(); else load();
    }
    function close() { $("stockValModal").classList.remove("active"); }

    async function load() {
        if (loading) return;
        const me = ++run;
        loading = true; err = ""; step = "Reading the stock accounts from Wiise…"; draw();
        try {
            if (typeof bcUserName !== "undefined" && !bcUserName) throw new Error("sign in first");
            step = "Reading the stock accounts and their history from Wiise. This takes about 15 seconds…"; draw();
            const d = await bcFetchStockValue();
            if (me !== run) return;
            D = d; H = history(d); asOf = "";
        } catch (e) {
            if (me !== run) return;
            err = e.message || String(e);
        }
        loading = false;
        if (isOpen()) draw();
    }

    // Shown while the ? button is on
    const HELP = {
        cmp: {
            no: ["Account", "The stock account number in the Wiise General Ledger."],
            name: ["Name", "The account name in Wiise. Click a row to show that account on the chart."],
            then: ["Value then", "The value at the end of the day picked in Compare with."],
            now: ["Now", "The balance of the account in Wiise when the figures were read. It includes entries already posted with a later date."],
            ch: ["Change $", "Now less the value then. A plus means more money in stock."],
            p: ["Change %", "The change as a percentage of the value then."],
        },
        mon: {
            date: ["Month", "The value at the end of each month since Wiise went live, plus now."],
            v: ["Stock value", "The value of the total, or of the account chosen above the chart."],
            ch: ["Change $", "The difference from the month before."],
            p: ["Change %", "The difference from the month before, as a percentage."],
        },
    };
    function th(tbl, k, label, num) {
        const s = sort[tbl];
        return '<th data-help="' + escAttr("<strong>" + HELP[tbl][k][0] + "</strong>" + HELP[tbl][k][1] + "<em>Click to sort.</em>") + '" onclick="STOCKVAL.sortBy(\'' + tbl + "','" + k + '\')" style="position:sticky;top:0;z-index:1;cursor:pointer;padding:7px 10px;white-space:nowrap;text-align:' + (num ? "right" : "left") + ';">'
            + label + (s.k === k ? (s.d > 0 ? " &#9650;" : " &#9660;") : "") + "</th>";
    }
    function sortBy(tbl, k) {
        const s = sort[tbl];
        if (s.k === k) s.d = -s.d; else { s.k = k; s.d = k === "no" || k === "name" ? 1 : -1; }
        draw();
    }
    function sorted(rows, s) {
        return rows.sort(function (a, b) {
            const x = a[s.k], y = b[s.k];
            if (x === null || y === null) return (x === null) - (y === null);
            return s.d * (typeof x === "string" ? x.localeCompare(y) : x - y);
        });
    }
    function td(v, num, extra) { return '<td style="padding:7px 10px;text-align:' + (num ? "right" : "left") + ";" + (num ? "font-variant-numeric:tabular-nums;white-space:nowrap;" : "") + (extra || "") + '">' + v + "</td>"; }

    function draw() {
        const el = $("stockValBody");
        $("stockValAsOf").textContent = D ? (asOf ? "Figures as of " + asOf + " (snapshot)" : "Live from Wiise") : "";
        if (loading) { el.innerHTML = '<div style="padding:40px 10px;text-align:center;color:#666;font-size:13px;">' + esc(step) + "</div>"; return; }
        if (!D) {
            el.innerHTML = '<div style="padding:30px 10px;text-align:center;color:#666;font-size:13px;line-height:1.6;">The stock value could not be read from Wiise' + (err ? " (" + esc(err) + ")" : "")
                + '.<br>Load the latest snapshot with Fast lookup, or <a href="#" onclick="STOCKVAL.load();return false;" style="color:#1a237e;font-weight:600;">try again</a>.</div>';
            return;
        }
        const keep = el.scrollTop, now = nowRow(), ends = H ? monthEnds() : [];
        if (H && !past) past = ends.length ? ends[ends.length - 1] : H.dates[0];
        const then = H ? rowAt(past) : null;
        const t1 = sum(now), t0 = then ? sum(then) : null;

        let h = '<div style="display:flex;align-items:flex-end;gap:26px;flex-wrap:wrap;margin-bottom:14px;">'
            + '<div data-help="' + escAttr("<strong>Total stock on hand now</strong>All the stock accounts below added together, from the Wiise General Ledger.") + '"><div style="font-size:12px;color:#666;">Total stock on hand now</div><div style="font-size:30px;font-weight:700;color:#1a237e;line-height:1.2;" title="' + escAttr("$" + t1.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })) + '">' + money(t1) + "</div></div>";
        if (H) {
            h += '<div style="font-size:13px;color:#555;padding-bottom:5px;">' + (Math.round(t1 - t0) === 0 ? "No change" : change(t1 - t0) + " (" + pctText(pct(t0, t1)) + ")") + " since " + nice(past) + "</div>"
                + '<div style="margin-left:auto;display:flex;align-items:center;gap:8px;font-size:12.5px;flex-wrap:wrap;"><span style="color:#555;">Compare with</span>'
                + '<select id="stockValMonth" onchange="STOCKVAL.setPast(this.value)" style="padding:6px 8px;border:1px solid #ddd;border-radius:6px;font-size:12.5px;">'
                + (ends.indexOf(past) === -1 ? '<option value="" selected>Chosen date</option>' : "")
                + ends.slice().reverse().map(function (d) { return '<option value="' + d + '"' + (d === past ? " selected" : "") + ">End of " + MON[+d.slice(5, 7) - 1] + " " + d.slice(0, 4) + "</option>"; }).join("")
                + '</select><span style="color:#555;">or</span><input type="date" id="stockValDate" value="' + past + '" min="' + H.dates[0] + '" max="' + H.dates[H.dates.length - 1] + '" onchange="STOCKVAL.setPast(this.value)" style="padding:5px 8px;border:1px solid #ddd;border-radius:6px;font-size:12.5px;"></div>';
        }
        h += "</div>";

        const rows = sorted(D.accounts.map(function (a, i) {
            const b = then ? then[i] : null;
            return { i: i, no: a[0], name: a[1], then: b, now: a[2], ch: then ? a[2] - b : null, p: then ? pct(b, a[2]) : null };
        }), sort.cmp);
        const cells = function (r) {
            return (H ? td(money(r.then), 1) : "") + td("<strong>" + money(r.now) + "</strong>", 1) + (H ? td(change(r.ch), 1) + td(pctText(r.p), 1) : "");
        };
        h += '<table style="width:100%;border-collapse:collapse;font-size:13px;"><thead><tr>' + th("cmp", "no", "Account") + th("cmp", "name", "Name")
            + (H ? th("cmp", "then", nice(past), 1) : "") + th("cmp", "now", "Now", 1) + (H ? th("cmp", "ch", "Change $", 1) + th("cmp", "p", "Change %", 1) : "") + "</tr></thead><tbody>";
        for (const r of rows) h += '<tr' + (H ? ' onclick="STOCKVAL.show(' + r.i + ')" style="cursor:pointer;" title="Show this account on the chart"' : "") + ">" + td(esc(r.no), 0, r.i === acc ? "font-weight:700;" : "") + td(esc(r.name), 0, r.i === acc ? "font-weight:700;" : "") + cells(r) + "</tr>";
        h += '<tr' + (H ? ' onclick="STOCKVAL.show(-1)" style="cursor:pointer;" title="Show the total on the chart"' : "") + ">" + td("<strong>Total</strong>", 0, "border-top:2px solid #ccc;") + td("", 0, "border-top:2px solid #ccc;")
            + cells({ then: t0, now: t1, ch: t1 - t0, p: t0 === null ? null : pct(t0, t1) }).replace(/style="/g, 'style="border-top:2px solid #ccc;font-weight:700;') + "</tr></tbody></table>";

        if (H) {
            // Invoices already posted with a later date are in the balance but not in today's point on the chart
            const ahead = t1 - sum(H.vals[H.vals.length - 1]);
            const later = Math.abs(ahead) >= 1 ? " Now is the account balance in Wiise; it includes " + change(ahead) + " of entries dated after today." : "";
            h += '<div style="display:flex;align-items:center;gap:10px;margin:18px 0 6px;flex-wrap:wrap;"><strong style="font-size:13.5px;color:#1a237e;">Stock value over time</strong>'
                + '<select onchange="STOCKVAL.show(+this.value)" aria-label="Account on the chart" style="padding:5px 8px;border:1px solid #ddd;border-radius:6px;font-size:12.5px;">'
                + [-1].concat(D.accounts.map(function (a, i) { return i; })).map(function (i) { return '<option value="' + i + '"' + (i === acc ? " selected" : "") + ">" + esc(accName(i)) + "</option>"; }).join("") + "</select>"
                + '<span style="font-size:11.5px;color:#777;">Value at the end of each day; dots are month ends</span></div>'
                + '<div id="stockValChart" style="position:relative;color:#1a237e;"></div>'
                + '<div style="font-size:13.5px;font-weight:700;color:#1a237e;margin:16px 0 6px;">Month by month: ' + esc(accName(acc)) + "</div>" + monthTable(ends, now)
                + '<div style="font-size:11.5px;color:#777;margin-top:10px;">History starts on ' + nice(H.dates[0]) + ", the first entry in Wiise. Straight from the stock accounts in the General Ledger; the Location, Vendor and I.C.C filters do not change it." + later + "</div>";
        } else {
            h += '<div style="font-size:12px;color:#777;margin-top:12px;">The history could not be read, so only the value now is shown.</div>';
        }
        el.innerHTML = h;
        el.scrollTop = keep;
        if (H) chart();
    }
    function monthTable(ends, now) {
        const list = ends.map(function (d) { return { date: d, label: "End of " + MON[+d.slice(5, 7) - 1] + " " + d.slice(0, 4), v: pick(rowAt(d)) }; });
        list.push({ date: "9999", label: "Now", v: pick(now) });
        list.forEach(function (r, i) { r.ch = i ? r.v - list[i - 1].v : null; r.p = i ? pct(list[i - 1].v, r.v) : null; });
        return '<table style="width:100%;border-collapse:collapse;font-size:13px;"><thead><tr>' + th("mon", "date", "Month") + th("mon", "v", "Stock value", 1) + th("mon", "ch", "Change $", 1) + th("mon", "p", "Change %", 1) + "</tr></thead><tbody>"
            + sorted(list, sort.mon).map(function (r) { return "<tr>" + td(r.label) + td("<strong>" + money(r.v) + "</strong>", 1) + td(r.ch === null ? "-" : change(r.ch), 1) + td(pctText(r.p), 1) + "</tr>"; }).join("") + "</tbody></table>";
    }

    // One line, one axis. The axis follows the figures rather than starting at $0,
    // otherwise the ups and downs of a $3M total would look flat.
    function chart() {
        const box = $("stockValChart");
        const W = Math.max(320, box.clientWidth), HT = 230, L = 62, R = 14, T = 12, B = 26;
        const v = H.vals.map(pick), n = v.length;
        let lo = Math.min.apply(null, v), hi = Math.max.apply(null, v);
        if (hi - lo < 1) { lo -= 1; hi += 1; }
        const raw = (hi - lo) / 4, mag = Math.pow(10, Math.floor(Math.log10(raw)));
        const st = [1, 2, 2.5, 5, 10].map(function (k) { return k * mag; }).find(function (k) { return k >= raw; });
        lo = Math.floor(lo / st) * st; hi = Math.ceil(hi / st) * st;
        const x = function (i) { return L + (n < 2 ? 0 : i / (n - 1) * (W - L - R)); };
        const y = function (a) { return T + (hi - a) / (hi - lo) * (HT - T - B); };
        const short = function (a) { const b = Math.abs(a), s = a < 0 ? "-$" : "$"; return b >= 1e6 ? s + (b / 1e6).toFixed(st < 1e5 ? 2 : 1) + "M" : b >= 1e3 ? s + (b / 1e3).toFixed(st < 1e3 ? 1 : 0) + "k" : s + b.toFixed(0); };
        let g = "";
        for (let a = lo; a <= hi + st / 2; a += st) g += '<line x1="' + L + '" x2="' + (W - R) + '" y1="' + y(a) + '" y2="' + y(a) + '" stroke="#888" stroke-opacity="0.22"/><text x="' + (L - 8) + '" y="' + (y(a) + 4) + '" text-anchor="end" font-size="11" fill="#888">' + short(a) + "</text>";
        let lastX = -99;
        H.dates.forEach(function (d, i) {
            if (d.slice(8) !== "01") return;
            if (x(i) - lastX < 34 || x(i) > W - R - 20) return;
            lastX = x(i);
            g += '<text x="' + x(i) + '" y="' + (HT - 8) + '" font-size="11" fill="#888">' + MON[+d.slice(5, 7) - 1].slice(0, 3) + "</text>";
        });
        const path = v.map(function (a, i) { return (i ? "L" : "M") + x(i).toFixed(1) + " " + y(a).toFixed(1); }).join("");
        const dots = monthEnds().map(function (d) { const i = H.dates.indexOf(d); return '<circle cx="' + x(i) + '" cy="' + y(v[i]) + '" r="4" fill="currentColor"/>'; }).join("");
        box.innerHTML = '<svg width="' + W + '" height="' + HT + '" style="display:block;max-width:100%;" role="img" aria-label="' + escAttr(accName(acc) + ": stock value by day") + '">' + g
            + '<path d="' + path + '" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>' + dots
            + '<g id="stockValHover" style="display:none;"><line y1="' + T + '" y2="' + (HT - B) + '" stroke="#888"/><circle r="5" fill="currentColor"/></g></svg>'
            + '<div id="stockValTip" style="display:none;position:absolute;top:0;pointer-events:none;background:white;border:1px solid #ccc;border-radius:6px;padding:6px 10px;font-size:12px;white-space:nowrap;box-shadow:0 3px 10px rgba(0,0,0,0.18);"></div>';
        const hov = $("stockValHover"), tip = $("stockValTip");
        box.onmousemove = function (e) {
            const px = e.clientX - box.getBoundingClientRect().left;
            const i = Math.max(0, Math.min(n - 1, Math.round((px - L) / (W - L - R) * (n - 1))));
            hov.style.display = "";
            hov.children[0].setAttribute("x1", x(i)); hov.children[0].setAttribute("x2", x(i));
            hov.children[1].setAttribute("cx", x(i)); hov.children[1].setAttribute("cy", y(v[i]));
            tip.innerHTML = "<strong>" + money(v[i]) + "</strong><br>" + nice(H.dates[i]);
            tip.style.display = "block";
            tip.style.left = (x(i) > W - 130 ? x(i) - tip.offsetWidth - 10 : x(i) + 10) + "px";
        };
        box.onmouseleave = function () { hov.style.display = "none"; tip.style.display = "none"; };
    }

    function setPast(d) {
        if (!d || !H) return;
        past = d < H.dates[0] ? H.dates[0] : d > H.dates[H.dates.length - 1] ? H.dates[H.dates.length - 1] : d;
        draw();
    }
    function show(i) { acc = i; draw(); }

    // Localhost preview: invented figures, nothing real.
    function loadDemo() {
        const accounts = [["1300", "Stock on Hand Control Account"], ["1310", "Stock On Hand - Keilor Park"], ["1320", "Stock On Hand - Shepparton"],
            ["1330", "Stock On Hand - Dandenong South"], ["1340", "Stock on Hand-Corrections"], ["1350", "Stock on Hand- Tech Support"]];
        const at = [0, 1000000, 100000, 200000, 0, 0], days = { "2026-04-30": at.slice() }, today = iso(new Date());
        let seed = 7;
        const rnd = function () { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 - 0.5; };
        for (let d = "2026-05-01"; d <= today; d = nextDay(d)) {
            const m = [0, Math.round(rnd() * 60000), Math.round(rnd() * 9000), Math.round(rnd() * 16000), 0, 0];
            days[d] = m; m.forEach(function (x, i) { at[i] += x; });
        }
        setData({ accounts: accounts.map(function (a, i) { return [a[0], a[1], at[i]]; }), days: days }, "demo data");
    }

    window.addEventListener("resize", function () { if (D && H && isOpen()) chart(); });
    return { open: open, close: close, load: load, setData: setData, setPast: setPast, show: show, sortBy: sortBy, loadDemo: loadDemo };
})();
