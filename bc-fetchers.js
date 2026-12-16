// ============================================================
// bc-fetchers.js — shared Wiise / Business Central fetch layer.
// Used by BOTH:
//   - index.html in the browser (auth via MSAL popup — bcGetToken
//     defined there)
//   - scripts/snapshot.js in GitHub Actions (auth via refresh token —
//     global.bcGetToken defined there)
// Keeping one copy guarantees Fast lookup snapshots contain exactly
// what a live "Login & Load All Data" would fetch.
// ============================================================
"use strict";

const BC_CONFIG = {
    clientId:    "d3cafbe8-5c68-49c1-aa8d-79ccb834868e",   // "BC Sales Snapshot Bot", the same registration the robots use (moved off "VicAir Forecast Tool" 2026-12-08)
    tenantId:    "68c88731-a731-4307-bb12-28557affd0ca",
    environment: "Production",
    companyName: "VICAIR Pty Ltd",
};

const BC_TENANT_DOMAIN = "VicAirPtyLtd.onmicrosoft.com";
const BC_API_BASE = "https://api.businesscentral.dynamics.com/v2.0/" + BC_TENANT_DOMAIN + "/" + BC_CONFIG.environment;
const BC_API_URL = BC_API_BASE + "/api/v2.0";
const BC_ODATA_URL = BC_API_BASE + "/ODataV4";

// SharePoint home of the encrypted data files (Fast-lookup snapshots under
// snapshots/, NAV history as nav-data.bin). Written by the snapshot robot
// (scripts/sp-upload.js, delegated refresh token) and read by the browser
// through Microsoft Graph with the signed-in user's token — Files.Read.All
// on the "BC Sales Snapshot Bot" app registration. Knowing the path grants
// nothing: Graph enforces the folder's SharePoint ACL.
const SP_CONFIG = {
    host:   "vicairptyltd.sharepoint.com",
    folder: "Vic Air Shared Docs Folder/03.0 Corporate/3.05 IT and Communications/bc-tools/forecast-tool",
};
// Files.ReadWrite.All is the permission that registration holds (admin-consented); the pages only read.
const GRAPH_SCOPES = ["https://graph.microsoft.com/Files.ReadWrite.All"];

// Wiise went live 2026-04-30; everything before this date comes from the
// baked-in NAV export (nav-data.bin), everything from it onward from Wiise.
const WIISE_LEDGER_FROM = "2026-05-01";

function bcStatus(msg) {
    if (typeof updateBCStatus === "function") updateBCStatus(msg);
}
function bcProgress(label, detail) {
    if (typeof updateBCProgress === "function") updateBCProgress(label, detail);
}

// ---- Universal API Caller with auto-retry on 401 ----
// bcGetToken() is supplied by the host (index.html: MSAL; snapshot.js:
// refresh-token exchange).
// A dropped connection makes fetch throw rather than return a status, and
// Business Central answers a transient wobble with 429 / 5xx or a 400 whose
// body says "intermittent database connectivity … try again later". Retry
// all of those a few times (5 s, 15 s, 45 s) before giving up, so one blip
// doesn't sink a whole load or snapshot.
const BC_RETRY_WAITS_MS = [5000, 15000, 45000];
async function bcLooksTransient(resp) {
    if (resp.status === 429 || resp.status >= 500) return true;
    if (resp.status !== 400) return false;
    try { const t = await resp.clone().text(); return /Internal_ServerError|try again later|intermittent/i.test(t); }
    catch (e) { return false; }
}
// Browser only: a request Wiise never answers is given up after 4 minutes and
// tried once more, so a load can't wait forever. The slowest answer seen is
// about 2 minutes (the item list). The snapshot robot keeps no limit.
const BC_TIMEOUT_MS = typeof window === "undefined" ? 0 : 240000;
async function bcFetchOnce(url, opts) {
    if (!BC_TIMEOUT_MS) return fetch(url, opts);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), BC_TIMEOUT_MS);
    try {
        const resp = await fetch(url, Object.assign({}, opts, { signal: ctl.signal }));
        if (resp.status !== 200) return resp;
        // Read the body here too, so the limit also covers an answer that stops half-way.
        return new Response(await resp.arrayBuffer(), { status: 200, headers: { "Content-Type": resp.headers.get("Content-Type") || "application/json" } });
    } catch (e) {
        if (!ctl.signal.aborted) throw e;
        const err = new Error("Wiise did not answer within " + Math.round(BC_TIMEOUT_MS / 60000) + " minutes. Please try again, or use Fast lookup.");
        err.timedOut = true;
        throw err;
    } finally { clearTimeout(timer); }
}
async function bcFetchRetrying(url, opts) {
    let timeouts = 0;
    for (let attempt = 0; ; attempt++) {
        let resp;
        try { resp = await bcFetchOnce(url, opts); }
        catch (e) {
            if (attempt >= BC_RETRY_WAITS_MS.length || (e.timedOut && ++timeouts > 1)) throw e;
            console.warn("[BC] connection dropped (" + e.message + ") — retrying in " + (BC_RETRY_WAITS_MS[attempt] / 1000) + " s");
            await new Promise(r => setTimeout(r, BC_RETRY_WAITS_MS[attempt]));
            continue;
        }
        if (attempt < BC_RETRY_WAITS_MS.length && await bcLooksTransient(resp)) {
            const retryAfter = parseInt(resp.headers.get("Retry-After") || "0", 10) * 1000;
            const wait = retryAfter || BC_RETRY_WAITS_MS[attempt];
            console.warn("[BC] HTTP " + resp.status + " (transient) — retrying in " + (wait / 1000) + " s");
            await new Promise(r => setTimeout(r, wait));
            continue;
        }
        return resp;
    }
}
async function bcFetch(url) {
    const token = await bcGetToken();
    let resp = await bcFetchRetrying(url, {
        headers: { "Authorization": "Bearer " + token, "Accept": "application/json" }
    });
    if (resp.status === 401) {
        if (typeof bcClearToken === "function") bcClearToken();
        const newToken = await bcGetToken();
        resp = await bcFetchRetrying(url, {
            headers: { "Authorization": "Bearer " + newToken, "Accept": "application/json" }
        });
    }
    if (!resp.ok) {
        const errBody = await resp.text().catch(() => "");
        throw new Error("BC API error " + resp.status + ": " + resp.statusText + (errBody ? " — " + errBody.substring(0, 200) : ""));
    }
    return resp.json();
}

// ---- Auto-Paginate: follow @odata.nextLink until all rows fetched ----
async function bcFetchAll(url, progressLabel) {
    let allRows = [];
    let nextUrl = url;
    let page = 0;
    while (nextUrl) {
        page++;
        const data = await bcFetch(nextUrl);
        allRows = allRows.concat(data.value || []);
        if (progressLabel) bcProgress(progressLabel, allRows.length + " rows (page " + page + ")...");
        nextUrl = data["@odata.nextLink"] || null;
    }
    return allRows;
}

// ---- Discover Company ID ----
let _bcCompanyId = null;
function bcResetCompanyId() { _bcCompanyId = null; }
async function bcGetCompanyId() {
    if (_bcCompanyId) return _bcCompanyId;
    const data = await bcFetch(BC_API_URL + "/companies");
    const companies = data.value || [];
    if (companies.length === 0) {
        throw new Error("No companies found. Check your environment name: '" + BC_CONFIG.environment + "'");
    }
    let match = companies.find(function(c) {
        return (c.displayName || c.name || "").toLowerCase() === BC_CONFIG.companyName.toLowerCase();
    });
    if (!match) {
        const availableNames = companies.map(function(c) { return c.displayName || c.name; }).join(", ");
        console.warn("Company '" + BC_CONFIG.companyName + "' not found. Available: " + availableNames + ". Using first.");
        match = companies[0];
    }
    _bcCompanyId = match.id;
    return _bcCompanyId;
}

// ---- Data Fetchers ----

// 1) Item Ledger Entries (via standard API v2.0), posting date >= WIISE_LEDGER_FROM.
//    No $top: BC treats $top as a TOTAL result cap, not a page size, and
//    silently truncates — bcFetchAll pagination brings back everything.
async function bcFetchLedgerEntries() {
    const compId = await bcGetCompanyId();

    // First fetch 1 entry to discover actual field names
    bcStatus("Discovering ledger entry field names...");
    var sampleData = await bcFetch(
        BC_API_URL + "/companies(" + compId + ")/itemLedgerEntries?$top=1"
    );
    var sampleFields = (sampleData.value && sampleData.value.length > 0) ? Object.keys(sampleData.value[0]) : [];
    console.log("Available Ledger Entry fields:", sampleFields);

    function findField(candidates) {
        for (var c = 0; c < candidates.length; c++) {
            var lower = candidates[c].toLowerCase();
            for (var f = 0; f < sampleFields.length; f++) {
                if (sampleFields[f].toLowerCase() === lower) return sampleFields[f];
            }
        }
        for (var c = 0; c < candidates.length; c++) {
            var lower = candidates[c].toLowerCase();
            for (var f = 0; f < sampleFields.length; f++) {
                if (sampleFields[f].toLowerCase().indexOf(lower) !== -1) return sampleFields[f];
            }
        }
        return "";
    }

    var fDate = findField(["postingDate", "posting_date", "Posting_Date"]) || "postingDate";
    var fItem = findField(["itemNumber", "item_number", "Item_No", "itemNo"]) || "itemNumber";
    var fQty = findField(["quantity", "Quantity"]) || "quantity";
    var fDesc = findField(["description", "Description"]) || "description";
    var fLocFound = findField(["locationCode", "location_code", "Location_Code"]);
    var fLoc = fLocFound || "locationCode";
    var fEntry = findField(["entryType", "entry_type", "Entry_Type"]) || "entryType";
    var fDoc = findField(["documentType", "document_type", "Document_Type"]) || "documentType";

    console.log("Mapped ledger fields — Date:", fDate, "| Item:", fItem, "| Qty:", fQty, "| Desc:", fDesc, "| Loc:", fLoc, "| EntryType:", fEntry, "| DocType:", fDoc);

    // This tenant's v2.0 itemLedgerEntries exposes NO location field, which
    // silently filed every Wiise-era row under "DEFAULT". When that's the
    // case, prefer the published Item Ledger Entries OData PAGE, which
    // carries the real Location_Code.
    if (!fLocFound) {
        try {
            return await bcFetchLedgerEntriesV4();
        } catch (e) {
            console.warn("Item-ledger page fallback unavailable (" + e.message + ") — locations will show as DEFAULT.");
        }
    }

    const entries = await bcFetchAll(
        BC_API_URL + "/companies(" + compId + ")/itemLedgerEntries?$filter="
            + encodeURIComponent(fDate + " ge " + WIISE_LEDGER_FROM),
        "Item Ledger Entries"
    );

    // BC's API returns enum strings with XML name escapes (e.g. "Assembly_x0020_Consumption" for "Assembly Consumption", "_x0020_" for a blank). Decode so equality checks work.
    function decodeBcName(s) {
        return String(s == null ? "" : s).replace(/_x([0-9A-Fa-f]{4})_/g, function(_, hex) {
            return String.fromCharCode(parseInt(hex, 16));
        }).trim();
    }

    var rows = [];
    for (var i = 0; i < entries.length; i++) {
        var e = entries[i];
        rows.push({
            "Posting Date":  e[fDate],
            "Item No.":      e[fItem],
            "Quantity":       e[fQty],
            "Description":    e[fDesc] || "",
            "Location Code":  e[fLoc] || "DEFAULT",
            "Entry Type":     decodeBcName(e[fEntry]),
            "Document Type":  decodeBcName(e[fDoc]),
        });
    }

    console.log("First 3 transformed ledger rows:", JSON.stringify(rows.slice(0, 3), null, 2));

    return {
        rows: rows,
        mapping: {
            date: "Posting Date",
            itemNo: "Item No.",
            qty: "Quantity",
            desc: "Description",
            loc: "Location Code",
            entryType: "Entry Type",
            docType: "Document Type",
        }
    };
}

// 1b) Item Ledger Entries via the published OData PAGE (real Location_Code).
//     Same output shape as bcFetchLedgerEntries. NO $select alongside the
//     $filter (this tenant has form: $select can silently disable $filter
//     on some objects) and the date filter is re-applied client-side as a
//     belt-and-braces guard.
async function bcFetchLedgerEntriesV4() {
    const names = await bcListODataEntities();
    const entity = bcPickItemLedgerEntity(names);
    if (!entity) throw new Error("no item-ledger page in OData $metadata");
    const coName = encodeURIComponent(BC_CONFIG.companyName);
    const base = BC_ODATA_URL + "/Company('" + coName + "')/" + entity;
    const sample = await bcFetch(base + "?$top=1");
    const fields = (sample.value && sample.value[0]) ? Object.keys(sample.value[0]) : [];
    const fDate = bcPickField(fields, ["Posting_Date", "postingDate"]);
    const fItem = bcPickField(fields, ["Item_No", "itemNo", "number"]);
    const fQty = bcPickField(fields, ["Quantity"]);
    const fDesc = bcPickField(fields, ["Description"]);
    const fLoc = bcPickField(fields, ["Location_Code", "locationCode"]);
    const fEntry = bcPickField(fields, ["Entry_Type", "entryType"]);
    const fDoc = bcPickField(fields, ["Document_Type", "documentType"]);
    console.log("Ledger page:", entity, "| fields — Date:", fDate, "Item:", fItem, "Qty:", fQty, "Loc:", fLoc, "Entry:", fEntry, "Doc:", fDoc);
    if (!fDate || !fItem || !fQty || !fLoc || !fEntry) throw new Error("page " + entity + " lacks required fields");

    const entries = await bcFetchAll(
        base + "?$filter=" + encodeURIComponent(fDate + " ge " + WIISE_LEDGER_FROM),
        "Item Ledger Entries");

    function decodeBcName(s) {
        return String(s == null ? "" : s).replace(/_x([0-9A-Fa-f]{4})_/g, function(_, hex) {
            return String.fromCharCode(parseInt(hex, 16));
        }).trim();
    }
    var rows = [];
    for (var i = 0; i < entries.length; i++) {
        var e = entries[i];
        var d = String(e[fDate] || "").slice(0, 10);
        if (d && d < WIISE_LEDGER_FROM) continue;   // guard: server filter ignored
        rows.push({
            "Posting Date":  e[fDate],
            "Item No.":      e[fItem],
            "Quantity":       e[fQty],
            "Description":    (fDesc ? e[fDesc] : "") || "",
            "Location Code":  decodeBcName(e[fLoc]) || "DEFAULT",
            "Entry Type":     decodeBcName(e[fEntry]),
            "Document Type":  decodeBcName(e[fDoc]),
        });
    }
    console.log("Ledger page rows:", rows.length, "| first:", JSON.stringify(rows[0] || null));
    return {
        rows: rows,
        mapping: {
            date: "Posting Date", itemNo: "Item No.", qty: "Quantity", desc: "Description",
            loc: "Location Code", entryType: "Entry Type", docType: "Document Type",
        }
    };
}

// 2) Items with Order Quantities (via OData — exposes Qty on Sales/Purch Order fields)
// The Items page is slow (25 s to 2 minutes, all rows in one answer), and
// stock, vendors and volumes all need it: it is read once and shared. A
// failed read is forgotten, so the next caller tries again.
let _bcItemPage = null;
function bcResetItemPage() { _bcItemPage = null; }
function bcGetItemPage() {
    if (!_bcItemPage) {
        const p = bcReadItemPage();
        _bcItemPage = p;
        p.catch(function() { if (_bcItemPage === p) _bcItemPage = null; });
    }
    return _bcItemPage;
}
async function bcReadItemPage() {
    var coName = encodeURIComponent(BC_CONFIG.companyName);
    // First fetch 1 item without $select to discover actual field names
    var sampleData = await bcFetch(
        BC_ODATA_URL + "/Company('" + coName + "')/Items?$top=1"
    );
    var sampleFields = (sampleData.value && sampleData.value.length > 0) ? Object.keys(sampleData.value[0]) : [];
    console.log("Available Item fields:", sampleFields);

    function findField(candidates) {
        for (var c = 0; c < candidates.length; c++) {
            var lower = candidates[c].toLowerCase();
            for (var f = 0; f < sampleFields.length; f++) {
                if (sampleFields[f].toLowerCase() === lower) return sampleFields[f];
            }
        }
        for (var c = 0; c < candidates.length; c++) {
            var lower = candidates[c].toLowerCase();
            for (var f = 0; f < sampleFields.length; f++) {
                if (sampleFields[f].toLowerCase().indexOf(lower) !== -1) return sampleFields[f];
            }
        }
        return "";
    }

    var fNo = findField(["No", "No.", "Item_No", "Item_No.", "Number"]) || "No";
    var fInv = findField(["Inventory", "Qty_on_Hand", "Quantity_on_Hand", "Stock"]);
    var fSales = findField(["Qty_on_Sales_Order", "Qty._on_Sales_Order", "Qty__on_Sales_Order", "Quantity_on_Sales_Order"]);
    var fPurch = findField(["Qty_on_Purch_Order", "Qty._on_Purch._Order", "Qty__on_Purch__Order", "Qty_on_Purch__Order", "Quantity_on_Purchase_Order"]);
    // Item card name — the ledger's Description field is blank on this tenant,
    // so this is the only source of names for post-NAV items.
    var fDesc = findField(["Description"]);
    // Exact names only: a loose match could pick up another category field.
    var fCat = bcPickField(sampleFields, ["Item_Category_Code", "itemCategoryCode"]);

    console.log("Mapped fields — No:", fNo, "| Inventory:", fInv, "| Sales:", fSales, "| Purch:", fPurch, "| Desc:", fDesc);

    var selectFields = [fNo];
    if (fInv) selectFields.push(fInv);
    if (fSales) selectFields.push(fSales);
    if (fPurch) selectFields.push(fPurch);
    if (fDesc) selectFields.push(fDesc);
    if (fCat) selectFields.push(fCat);
    var fVendor = bcPickField(sampleFields, ["Vendor_No"]);
    var fVol = bcPickField(sampleFields, ["Unit_Volume", "KBIZLCUnitVolume", "unitVolume"]);
    if (fVendor) selectFields.push(fVendor);
    if (fVol) selectFields.push(fVol);

    // No progress label: this can run behind another step (see connectToWiise).
    var items = await bcFetchAll(
        BC_ODATA_URL + "/Company('" + coName + "')/Items?$select=" + selectFields.join(","), null);
    console.log("Items page: " + items.length + " rows");
    return { items: items, fNo: fNo, fInv: fInv, fSales: fSales, fPurch: fPurch, fDesc: fDesc, fCat: fCat, fVendor: fVendor, fVol: fVol };
}
async function bcFetchItems() {
    var pg = await bcGetItemPage();
    var items = pg.items, fNo = pg.fNo, fInv = pg.fInv, fSales = pg.fSales, fPurch = pg.fPurch, fDesc = pg.fDesc, fCat = pg.fCat;
    bcProgress("Items", items.length + " rows");
    var cats = await bcFetchItemCategories(!fCat);
    var rows = [];
    for (var i = 0; i < items.length; i++) {
        var it = items[i];
        rows.push({
            "Item Category Code":   fCat ? String(it[fCat] || "").trim() : (cats.byItem && cats.byItem[it[fNo]]) || "",
            "No.":                  it[fNo] || "",
            "Inventory":            fInv ? (it[fInv] || 0) : 0,
            "Qty. on Sales Order":  fSales ? (it[fSales] || 0) : 0,
            "Qty. on Purch. Order": fPurch ? (it[fPurch] || 0) : 0,
            "Description":          fDesc ? (it[fDesc] || "") : "",
        });
    }
    return {
        rows: rows,
        // [[code, name], ...] from Wiise; null = categories could not be read
        categories: (fCat || cats.byItem) ? cats.list : null,
        mapping: {
            itemNo: "No.",
            salesQty: "Qty. on Sales Order",
            purchQty: "Qty. on Purch. Order",
            availInv: "Inventory",
            desc: "Description",
        }
    };
}

// Item Category Codes with their names (API v2.0). byItem is filled only when
// the Items page itself has no category field. Never fails the load.
async function bcFetchItemCategories(needItems) {
    var out = { list: [], byItem: null };
    try {
        var api = BC_API_URL + "/companies(" + (await bcGetCompanyId()) + ")/";
        try {
            var rows = await bcFetchAll(api + "itemCategories?$select=code,displayName", "Item categories");
            out.list = rows.map(function(r) { return [String(r.code || "").trim(), String(r.displayName || "").trim()]; })
                .filter(function(r) { return r[0]; });
        } catch (e) { console.warn("Item category names unavailable:", e.message); }
        if (needItems) {
            var its = await bcFetchAll(api + "items?$select=number,itemCategoryCode", "Item category codes");
            out.byItem = {};
            its.forEach(function(r) { out.byItem[r.number] = String(r.itemCategoryCode || "").trim(); });
        }
    } catch (e) { console.warn("Item categories unavailable:", e.message); }
    return out;
}

// 3) Vendor Mapping (vendors via API + current vendor per item from Items master)
async function bcFetchVendors() {
    var compId = await bcGetCompanyId();
    var coName = encodeURIComponent(BC_CONFIG.companyName);

    // Discover vendor field names
    bcStatus("Discovering vendor field names...");
    var vendorSample = await bcFetch(BC_API_URL + "/companies(" + compId + ")/vendors?$top=1");
    var vendorFields = (vendorSample.value && vendorSample.value.length > 0) ? Object.keys(vendorSample.value[0]) : [];
    console.log("Available Vendor fields:", vendorFields);

    function findVField(candidates) {
        for (var c = 0; c < candidates.length; c++) {
            var lower = candidates[c].toLowerCase();
            for (var f = 0; f < vendorFields.length; f++) {
                if (vendorFields[f].toLowerCase() === lower) return vendorFields[f];
            }
        }
        return "";
    }
    var fVNo = findVField(["number", "no", "No", "No.", "vendorNumber"]) || "number";
    var fVName = findVField(["displayName", "name", "Name", "vendorName"]) || "displayName";
    console.log("Vendor fields — No:", fVNo, "| Name:", fVName);

    var vendors = await bcFetchAll(BC_API_URL + "/companies(" + compId + ")/vendors", "Vendors");
    var nameMap = {};
    for (var i = 0; i < vendors.length; i++) {
        nameMap[vendors[i][fVNo]] = vendors[i][fVName] || "";
    }

    // Fetch current vendor per item from the Items master (Item.Vendor_No),
    // not the historical Item Vendor Catalog. One row per item with a current vendor.
    var rows = [];
    try {
        var pg = await bcGetItemPage();
        if (!pg.fVendor) throw new Error("Items page has no Vendor_No field");
        var itemsForVendor = pg.items;
        for (var j = 0; j < itemsForVendor.length; j++) {
            var it = itemsForVendor[j];
            var vNo = it[pg.fVendor];
            if (!vNo) continue;
            rows.push({
                "No.":          it[pg.fNo],
                "Vendor No.":   vNo,
                "Vendor Name":  nameMap[vNo] || "",
            });
        }
        console.log("Current item-vendor mappings: " + rows.length);
        return { rows: rows, mapping: { itemNo: "No.", vendorNo: "Vendor No.", vendorName: "Vendor Name" } };
    } catch (e) {
        console.warn("Items Vendor_No fetch failed:", e.message);
    }

    console.log("No item-vendor catalog available, returning empty vendor mapping");
    return { rows: [], mapping: { itemNo: "No.", vendorNo: "Vendor No.", vendorName: "Vendor Name" } };
}

// ---- OData v4 entity discovery ($metadata) ----
// Never hardcode published page names — tenants differ. Cached per session.
let _bcODataEntities = null;
async function bcListODataEntities() {
    if (_bcODataEntities) return _bcODataEntities;
    const token = await bcGetToken();
    const resp = await fetch(BC_ODATA_URL + "/$metadata", { headers: { "Authorization": "Bearer " + token } });
    if (!resp.ok) throw new Error("$metadata HTTP " + resp.status);
    const xml = await resp.text();
    const names = [];
    const re = /<EntitySet\s+Name="([^"]+)"/g;
    let m;
    while ((m = re.exec(xml))) names.push(m[1]);
    _bcODataEntities = names;
    return names;
}

// The real Item Ledger Entries page. A loose /itemledger/ match picked
// GLItemLedgerRelation first (alphabetical) — a G/L↔value-entry link page
// whose posting date can't be filtered, which silently sent every Wiise row
// to "DEFAULT". Prefer the lean ItemLedgerEntries page (no running-balance
// columns to compute), then the full Item_Ledger_Entries list page.
function bcPickItemLedgerEntity(names) {
    return names.find(n => /^itemledgerentries$/i.test(n))
        || names.find(n => /^item_ledger_entries$/i.test(n))
        || names.find(n => /itemledger/i.test(n) && !/dimension|analysis|^gl/i.test(n));
}

function bcPickField(fields, candidates) {
    for (var c = 0; c < candidates.length; c++) {
        var lower = candidates[c].toLowerCase();
        for (var f = 0; f < fields.length; f++) {
            if (fields[f].toLowerCase() === lower) return fields[f];
        }
    }
    for (var c = 0; c < candidates.length; c++) {
        var lower = candidates[c].toLowerCase();
        for (var f = 0; f < fields.length; f++) {
            if (fields[f].toLowerCase().indexOf(lower) !== -1) return fields[f];
        }
    }
    return "";
}

// Outstanding document-line quantities summed per item per location.
// kind: array of regexes tried in order against published entity names;
// exclude: names matching this never qualify (invoices, receipts, ...).
async function bcFetchOutstandingByLoc(kind, exclude, label) {
    const names = await bcListODataEntities();
    let entity = null;
    for (const re of kind) {
        entity = names.find(n => re.test(n) && !exclude.test(n));
        if (entity) break;
    }
    if (!entity) throw new Error("no matching entity published in OData $metadata");
    const coName = encodeURIComponent(BC_CONFIG.companyName);
    const base = BC_ODATA_URL + "/Company('" + coName + "')/" + entity;
    const sample = await bcFetch(base + "?$top=1");
    const fields = (sample.value && sample.value[0]) ? Object.keys(sample.value[0]) : [];
    const fDocType = bcPickField(fields, ["documentType", "Document_Type"]);
    const fItem = bcPickField(fields, ["number", "itemNo", "no", "Item_No"]);
    const fLoc = bcPickField(fields, ["locationCode", "Location_Code"]);
    const fOut = bcPickField(fields, ["outstandingQuantity", "Outstanding_Quantity", "Outstanding_Qty_Base"]);
    const fType = bcPickField(fields, ["lineType", "type"]);
    console.log(label + " entity:", entity, "| fields — docType:", fDocType, "item:", fItem, "loc:", fLoc, "outstanding:", fOut, "type:", fType);
    if (!fItem || !fOut) throw new Error("entity " + entity + " lacks item/outstanding fields");
    let filter = fOut + " gt 0";
    if (fDocType) filter = fDocType + " eq 'Order' and " + filter;
    const rows = await bcFetchAll(base + "?$filter=" + encodeURIComponent(filter), label);
    const map = {};
    let kept = 0;
    for (const r of rows) {
        if (fType && String(r[fType] || "").toLowerCase() !== "item") continue;
        const item = String(r[fItem] || "").trim();
        if (!item) continue;
        const loc = (fLoc ? String(r[fLoc] || "").trim() : "") || "DEFAULT";
        const q = parseFloat(r[fOut]) || 0;
        if (q === 0) continue;
        if (!map[item]) map[item] = {};
        map[item][loc] = (map[item][loc] || 0) + q;
        kept++;
    }
    return { map: map, entity: entity, rows: rows.length, kept: kept };
}

// 4) Per-location data for branch-aware inventory and ordering:
//    inv — branch stock: EVERY ledger entry's quantity summed per
//          item+location. The tenant's ledger starts at go-live with
//          opening balances, so these sums equal Wiise's Items-by-Location.
//          Slim $select, NO $filter (the filter-drop trap needs a $filter
//          to bite; a full scan with $select is safe either way).
//    so / po — outstanding sales/purchase order line quantities per
//          item+location via discovered OData entities.
// Each part fails independently: a null map means "fall back to the
// company-wide item-card figure" and the diagnostic says why.
// Reordering Policy as Wiise writes it, whatever escaping the page uses.
function bcPolicyName(v) {
    const t = String(v == null ? "" : v).replace(/_x([0-9A-Fa-f]{4})_/g, (m, h) => String.fromCharCode(parseInt(h, 16)))
        .replace(/_/g, " ").replace(/\s+/g, " ").trim();
    const known = { fixedreorderqty: "Fixed Reorder Qty.", maximumqty: "Maximum Qty.", order: "Order", lotforlot: "Lot-for-Lot" };
    return known[t.toLowerCase().replace(/[^a-z]/g, "")] || t;
}
async function bcFetchLocationData() {
    const result = { inv: null, so: null, po: null, sku: null,
                     diagnostics: { inv: "", so: "", po: "", sku: "" } };

    // --- Stockkeeping Units: per item × branch min/max levels. Prefers the
    // Minimum/Maximum Order Quantity pair; if the tenant keeps its numbers
    // in Reorder Point / Maximum Inventory instead, uses those and says so.
    try {
        const names = await bcListODataEntities();
        const entity = names.find(n => /stockkeeping/i.test(n));
        if (!entity) throw new Error("no stockkeeping-unit page published in OData");
        const coName = encodeURIComponent(BC_CONFIG.companyName);
        const base = BC_ODATA_URL + "/Company('" + coName + "')/" + entity;
        const sample = await bcFetch(base + "?$top=1");
        const fields = (sample.value && sample.value[0]) ? Object.keys(sample.value[0]) : [];
        const fItem = bcPickField(fields, ["Item_No", "itemNo", "number"]);
        const fLoc = bcPickField(fields, ["Location_Code", "locationCode"]);
        const fMinOrd = bcPickField(fields, ["Minimum_Order_Quantity", "minimumOrderQuantity"]);
        const fMaxOrd = bcPickField(fields, ["Maximum_Order_Quantity", "maximumOrderQuantity"]);
        const fReord = bcPickField(fields, ["Reorder_Point", "reorderPoint"]);
        const fMult = bcPickField(fields, ["Order_Multiple", "orderMultiple"]);
        const fPol = bcPickField(fields, ["Reordering_Policy", "reorderingPolicy"]);
        const fMaxInv = bcPickField(fields, ["Maximum_Inventory", "maximumInventory"]);
        const fRepl = bcPickField(fields, ["Replenishment_System", "replenishmentSystem"]);
        console.log("SKU entity:", entity, "| item:", fItem, "loc:", fLoc,
            "minOrd:", fMinOrd, "maxOrd:", fMaxOrd, "reorderPt:", fReord, "maxInv:", fMaxInv, "orderMult:", fMult);
        if (!fItem || !fLoc) throw new Error("page " + entity + " lacks item/location fields");
        const rows = await bcFetchAll(base, "Stockkeeping units");
        let ordNonZero = 0, invNonZero = 0;
        for (const r of rows) {
            if ((parseFloat(r[fMinOrd]) || 0) !== 0 || (parseFloat(r[fMaxOrd]) || 0) !== 0) ordNonZero++;
            if ((parseFloat(r[fReord]) || 0) !== 0 || (parseFloat(r[fMaxInv]) || 0) !== 0) invNonZero++;
        }
        // Pick whichever pair actually holds data on this tenant.
        const useOrd = (fMinOrd || fMaxOrd) && (ordNonZero >= invNonZero || !(fReord || fMaxInv));
        const fMin = useOrd ? fMinOrd : fReord;
        const fMax = useOrd ? fMaxOrd : fMaxInv;
        // Order multiple: a dedicated field if the page has one; otherwise, when the
        // tenant keeps min/max in Reorder Point / Maximum Inventory (this one does),
        // Minimum_Order_Quantity holds the lot size (e.g. DB = 2,304 both places).
        const fMultEff = fMult || (!useOrd ? fMinOrd : null);
        const sku = {};
        let kept = 0;
        for (const r of rows) {
            const item = String(r[fItem] || "").trim();
            if (!item) continue;
            const loc = String(r[fLoc] || "").trim() || "DEFAULT";
            const mn = fMin ? (parseFloat(r[fMin]) || 0) : 0;
            const mx = fMax ? (parseFloat(r[fMax]) || 0) : 0;
            const mult = fMultEff ? (parseFloat(r[fMultEff]) || 0) : 0;
            // pol 1 = Reordering Policy "Order": back-to-back item, never stocked
            // pn = the policy in full, feeds the Reorder policy filter ("" = blank in Wiise)
            const pn = fPol ? bcPolicyName(r[fPol]) : null;
            const pol = pn === "Order" ? 1 : 0;
            // rep = Replenishment System (Purchase / Assembly / ...), feeds the Replenishment filter
            const rep = fRepl ? String(r[fRepl] == null ? "" : r[fRepl]).replace(/_x002E_/gi, ".").replace(/_/g, " ").replace(/\s+/g, " ").trim() : "";
            if (mn === 0 && mx === 0 && mult === 0 && pol === 0 && !rep) continue;
            if (!sku[item]) sku[item] = {};
            sku[item][loc] = { min: mn, max: mx, mult: mult, pol: pol };
            if (rep) sku[item][loc].rep = rep;
            if (pn !== null) sku[item][loc].pn = pn;
            kept++;
        }
        result.sku = sku;
        result.diagnostics.sku = rows.length + " SKUs via " + entity + ", " + kept + " with levels, using "
            + (useOrd ? (fMinOrd + "/" + fMaxOrd) : (fReord + "/" + fMaxInv))
            + (fMultEff ? ", multiple from " + fMultEff : ", no multiple field")
            + (fPol ? ", policy from " + fPol : ", no policy field")
            + (fRepl ? ", replenishment from " + fRepl : ", no replenishment field");
    } catch (e) {
        result.diagnostics.sku = "unavailable — " + e.message;
        console.warn("Stockkeeping-unit fetch failed:", e.message);
    }

    try {
        // Prefer the v2.0 API when it exposes a location field; this tenant's
        // doesn't, so fall through to the published Item Ledger Entries page.
        const compId = await bcGetCompanyId();
        const sample = await bcFetch(BC_API_URL + "/companies(" + compId + ")/itemLedgerEntries?$top=1");
        const fields = (sample.value && sample.value[0]) ? Object.keys(sample.value[0]) : [];
        const fLoc20 = bcPickField(fields, ["locationCode", "location_code", "Location_Code"]);
        let rows, fItem, fLoc, fQty, src;
        if (fLoc20) {
            fItem = bcPickField(fields, ["itemNumber", "item_number", "Item_No", "itemNo"]) || "itemNumber";
            fLoc = fLoc20;
            fQty = bcPickField(fields, ["quantity", "Quantity"]) || "quantity";
            rows = await bcFetchAll(
                BC_API_URL + "/companies(" + compId + ")/itemLedgerEntries?$select=" + [fItem, fLoc, fQty].join(","),
                "Branch stock");
            src = "v2.0 API";
        } else {
            const names = await bcListODataEntities();
            const entity = bcPickItemLedgerEntity(names);
            if (!entity) throw new Error("v2.0 has no location field and no item-ledger page is published");
            const coName = encodeURIComponent(BC_CONFIG.companyName);
            const base = BC_ODATA_URL + "/Company('" + coName + "')/" + entity;
            const pSample = await bcFetch(base + "?$top=1");
            const pFields = (pSample.value && pSample.value[0]) ? Object.keys(pSample.value[0]) : [];
            fItem = bcPickField(pFields, ["Item_No", "itemNo", "number"]);
            fLoc = bcPickField(pFields, ["Location_Code", "locationCode"]);
            fQty = bcPickField(pFields, ["Quantity"]);
            if (!fItem || !fLoc || !fQty) throw new Error("page " + entity + " lacks item/location/quantity fields");
            rows = await bcFetchAll(base + "?$select=" + [fItem, fLoc, fQty].join(","), "Branch stock");
            src = "page " + entity;
        }
        const inv = {};
        for (const r of rows) {
            const item = String(r[fItem] || "").trim();
            if (!item) continue;
            const loc = String(r[fLoc] || "").trim() || "DEFAULT";
            const q = parseFloat(r[fQty]) || 0;
            if (!inv[item]) inv[item] = {};
            inv[item][loc] = (inv[item][loc] || 0) + q;
        }
        result.inv = inv;
        result.diagnostics.inv = rows.length + " ledger rows (" + src + ") summed into " + Object.keys(inv).length + " items";
    } catch (e) {
        result.diagnostics.inv = "unavailable — " + e.message;
        console.warn("Branch stock fetch failed:", e.message);
    }

    try {
        const so = await bcFetchOutstandingByLoc(
            [/^salesdocumentlines?$/i, /salesdocument.*line/i, /sales.*doc.*line/i],
            /invoice|shipment|credit|archive|quote/i, "Open SO lines");
        result.so = so.map;
        result.diagnostics.so = so.kept + " open order lines via " + so.entity;
    } catch (e) {
        result.diagnostics.so = "unavailable — " + e.message;
        console.warn("Open SO lines fetch failed:", e.message);
    }

    try {
        const po = await bcFetchOutstandingByLoc(
            [/^purchasedocumentlines?$/i, /purchasedocument.*line/i, /purch.*doc.*line/i, /purchase.*line/i],
            /invoice|receipt|credit|archive|quote/i, "Open PO lines");
        result.po = po.map;
        result.diagnostics.po = po.kept + " open order lines via " + po.entity;
    } catch (e) {
        result.diagnostics.po = "unavailable — " + e.message;
        console.warn("Open PO lines fetch failed:", e.message);
    }

    return result;
}

// 5) Cubage (CBM) per item unit of measure — feeds the Container Planner.
//    Source: the published Item Units of Measure OData page (Code,
//    Qty_per_Unit_of_Measure, Cubage) — NOT published on this tenant as of
//    2026-10. Then the item card's Unit Volume (m³ per base unit; on this
//    tenant the extension field KBIZLCUnitVolume), treated as per-EACH. Only rows with cubage > 0 are kept,
//    so the browser merges these OVER its baked-in table — anything Wiise
//    doesn't have yet keeps the old figure. Never throws: cubage is
//    optional and must not sink a load or a snapshot.
//    Output: { map: { itemNo: { CODE: { q, c } } }, diagnostics: "..." }
async function bcFetchItemUom() {
    const coName = encodeURIComponent(BC_CONFIG.companyName);
    const map = {};
    const notes = [];
    try {
        const names = await bcListODataEntities();
        const entity = names.find(n => /^itemunits?of?measures?$/i.test(n))
            || names.find(n => /item.*unit.*measure|itemuom/i.test(n) && !/translation/i.test(n));
        if (!entity) throw new Error("no Item Units of Measure page published in OData");
        const base = BC_ODATA_URL + "/Company('" + coName + "')/" + entity;
        const sample = await bcFetch(base + "?$top=1");
        const fields = (sample.value && sample.value[0]) ? Object.keys(sample.value[0]) : [];
        const fItem = bcPickField(fields, ["Item_No", "itemNo", "itemNumber"]);
        const fCode = bcPickField(fields, ["Code", "code"]);
        const fQty = bcPickField(fields, ["Qty_per_Unit_of_Measure", "qtyPerUnitOfMeasure", "Qty_per"]);
        const fCub = bcPickField(fields, ["Cubage", "cubage"]);
        console.log("Item UOM entity:", entity, "| item:", fItem, "code:", fCode, "qtyPer:", fQty, "cubage:", fCub);
        if (!fItem || !fCode || !fCub) throw new Error("page " + entity + " lacks item/code/cubage fields (has: " + fields.join(",") + ")");
        const rows = await bcFetchAll(base, "Item units of measure");
        let kept = 0;
        for (const r of rows) {
            const item = String(r[fItem] || "").trim();
            const code = String(r[fCode] || "").trim().toUpperCase();
            const c = parseFloat(r[fCub]) || 0;
            const q = fQty ? (parseFloat(r[fQty]) || 1) : 1;
            if (!item || !code || c <= 0) continue;
            if (!map[item]) map[item] = {};
            map[item][code] = { q: q, c: c };
            kept++;
        }
        notes.push(rows.length + " UOM rows via " + entity + ", " + kept + " with cubage");
    } catch (e) {
        notes.push("UOM page unavailable — " + e.message);
        console.warn("Item UOM fetch failed:", e.message);
    }

    // Unit_Volume on the item card: fills items the UOM page left without cubage.
    try {
        const pg = await bcGetItemPage();
        const fNo = pg.fNo, fVol = pg.fVol, rows = pg.items;
        if (!fVol) throw new Error("Items page has no Unit_Volume field");
        let added = 0;
        for (const r of rows) {
            const item = String(r[fNo] || "").trim();
            const c = parseFloat(r[fVol]) || 0;
            if (!item || c <= 0 || map[item]) continue;
            map[item] = { EACH: { q: 1, c: c } };
            added++;
        }
        notes.push(added + " more from item-card " + fVol);
    } catch (e) {
        notes.push("item-card volume unavailable — " + e.message);
    }

    return { map: map, diagnostics: Object.keys(map).length + " items with cubage (" + notes.join("; ") + ")" };
}

// 6) Purchasing data for the procurement tabs (Purchase Orders, Buy List,
//    Back Orders, Stock Runway, Branch Transfers, Vendors, ...).
//    Every part fails on its own: a null part means "that tab shows what it
//    can" and diagnostics says why. Rows are compact arrays to keep the
//    snapshot small:
//      po   [docNo, vendorNo, item, loc, qtyBase, outstandingBase, receivedBase, unitCostLcyPerBase, expectedDate, description, outstandingValueLcy]
//      poHead { docNo: { od: orderDate, vn: vendorName, st: status, cur: currency } }
//      so   [docNo, customerNo, item, loc, outstandingBase, shipmentDate]
//      soHead { docNo: customerName }
//      rc   [postingDate, vendorNo, orderNo, documentDate, item, qty, expectedDate]   (posted receipt lines)
//      inv  [postingDate, vendorNo, item, invoicedQty, costAmountLcy]                 (invoiced purchase cost)
//      cost { item: unitCost }
//      tr   [docNo, fromLoc, toLoc, item, qtyStillToReceive, receiptDate]             (open transfer orders)
//      transit [in-transit location codes]
//      vn   { vendorNo: name }
async function bcFetchProcurement() {
    const out = { v: 1, po: null, poHead: null, so: null, soHead: null, rc: null, inv: null, cost: null,
                  tr: null, transit: [], vn: {}, diagnostics: {} };
    const coName = encodeURIComponent(BC_CONFIG.companyName);
    const odata = BC_ODATA_URL + "/Company('" + coName + "')/";
    const num = v => parseFloat(v) || 0;
    const day = v => { const s = String(v || "").slice(0, 10); return (/^\d{4}-\d{2}-\d{2}$/.test(s) && s > "1900") ? s : ""; };
    const str = v => String(v == null ? "" : v).trim();
    let names = [];
    try { names = await bcListODataEntities(); } catch (e) { out.diagnostics.pages = "page list unavailable — " + e.message; }
    let api = "";
    try { api = BC_API_URL + "/companies(" + (await bcGetCompanyId()) + ")/"; } catch (e) { out.diagnostics.api = e.message; }

    // Open document lines (purchase or sales orders) with something still outstanding.
    async function openLines(entityRe, label) {
        const entity = names.find(n => entityRe.test(n));
        if (!entity) throw new Error("page not published");
        const sample = await bcFetch(odata + entity + "?$top=1");
        const fields = (sample.value && sample.value[0]) ? Object.keys(sample.value[0]) : [];
        const fDoc = bcPickField(fields, ["documentType"]);
        const fOut = bcPickField(fields, ["outstandingQuantity"]);
        if (!fOut) throw new Error(entity + " has no outstanding quantity field");
        let filter = fOut + " gt 0";
        if (fDoc) filter = fDoc + " eq 'Order' and " + filter;
        return bcFetchAll(odata + entity + "?$filter=" + encodeURIComponent(filter), label);
    }

    // ---- Open purchase order lines ----
    try {
        const rows = await openLines(/^purchaseDocumentLines$/i, "Open purchase order lines");
        out.po = [];
        for (const r of rows) {
            if (str(r.type).toLowerCase() !== "item" || !str(r.number)) continue;
            if (r.documentType && str(r.documentType) !== "Order") continue;
            const per = num(r.qtyPerUnitOfMeasure) || 1;
            const outBase = num(r.outstandingQtyBase) || num(r.outstandingQuantity) * per;
            if (outBase <= 0) continue;
            out.po.push([str(r.documentNumber), str(r.buyFromVendorNumber), str(r.number), str(r.locationCode) || "DEFAULT",
                num(r.quantityBase) || num(r.quantity) * per, outBase, num(r.qtyReceivedBase) || num(r.quantityReceived) * per,
                Math.round(num(r.unitCostLcy) / per * 10000) / 10000, day(r.expectedReceiptDate), str(r.description),
                Math.round(num(r.outstandingAmtExVatLcy) * 100) / 100]);
        }
        out.diagnostics.po = out.po.length + " open purchase order lines";
    } catch (e) { out.diagnostics.po = "open purchase order lines unavailable — " + e.message; }

    // ---- Purchase order headers (order date, vendor name) ----
    try {
        const rows = await bcFetchAll(api + "purchaseOrders?$select=number,orderDate,vendorNumber,vendorName,status,currencyCode", "Purchase orders");
        out.poHead = {};
        for (const r of rows) {
            out.poHead[str(r.number)] = { od: day(r.orderDate), vn: str(r.vendorName), st: str(r.status), cur: str(r.currencyCode) };
            if (str(r.vendorNumber) && str(r.vendorName)) out.vn[str(r.vendorNumber)] = str(r.vendorName);
        }
        out.diagnostics.poHead = rows.length + " purchase orders";
    } catch (e) { out.diagnostics.poHead = "purchase order headers unavailable — " + e.message; }

    // ---- Open sales order lines + customer names ----
    try {
        const rows = await openLines(/^salesDocumentLines$/i, "Open sales order lines");
        out.so = [];
        for (const r of rows) {
            if (str(r.type).toLowerCase() !== "item" || !str(r.number)) continue;
            if (r.documentType && str(r.documentType) !== "Order") continue;
            const per = num(r.qtyPerUnitOfMeasure) || 1;
            const outBase = num(r.outstandingQtyBase) || num(r.outstandingQuantity) * per;
            if (outBase <= 0) continue;
            out.so.push([str(r.documentNumber), str(r.sellToCustomerNumber), str(r.number), str(r.locationCode) || "DEFAULT",
                outBase, day(r.shipmentDate)]);
        }
        out.diagnostics.so = out.so.length + " open sales order lines";
    } catch (e) { out.diagnostics.so = "open sales order lines unavailable — " + e.message; }
    try {
        const rows = await bcFetchAll(api + "salesOrders?$select=number,customerName", "Sales orders");
        out.soHead = {};
        for (const r of rows) out.soHead[str(r.number)] = str(r.customerName);
        out.diagnostics.soHead = rows.length + " sales orders";
    } catch (e) { out.diagnostics.soHead = "sales order headers unavailable — " + e.message; }

    // ---- Posted purchase receipts (lead time, on-time) ----
    try {
        const head = "purchaseReceipts?$select=number,postingDate,invoiceDate,vendorNumber,vendorName,orderNumber&$expand=purchaseReceiptLines";
        let rows;
        try { rows = await bcFetchAll(api + head + "($select=lineType,lineObjectNumber,quantity,expectedReceiptDate)", "Purchase receipts"); }
        catch (e1) { rows = await bcFetchAll(api + head, "Purchase receipts"); }
        out.rc = [];
        for (const r of rows) {
            if (str(r.vendorNumber) && str(r.vendorName)) out.vn[str(r.vendorNumber)] = str(r.vendorName);
            for (const l of (r.purchaseReceiptLines || [])) {
                if (str(l.lineType).toLowerCase() !== "item" || !str(l.lineObjectNumber) || num(l.quantity) === 0) continue;
                out.rc.push([day(r.postingDate), str(r.vendorNumber), str(r.orderNumber), day(r.invoiceDate),
                    str(l.lineObjectNumber), num(l.quantity), day(l.expectedReceiptDate)]);
            }
        }
        out.diagnostics.rc = rows.length + " receipts, " + out.rc.length + " item lines";
    } catch (e) { out.diagnostics.rc = "purchase receipts unavailable — " + e.message; }

    // ---- Invoiced purchase cost (spend, price changes) ----
    // Value entries are in local currency whatever the vendor's currency.
    // $filter only, no $select (this tenant drops filters next to a $select);
    // the entry type is re-checked here in case the filter is ignored.
    try {
        const entity = names.find(n => /^ValueEntriesFull$/i.test(n));
        if (!entity) throw new Error("ValueEntriesFull page not published");
        const rows = await bcFetchAll(odata + entity + "?$filter=" + encodeURIComponent("Item_Ledger_Entry_Type eq 'Purchase'"), "Purchase cost entries");
        out.inv = [];
        let other = 0;
        for (const r of rows) {
            if (str(r.Item_Ledger_Entry_Type) !== "Purchase") { other++; continue; }
            if (str(r.Entry_Type) !== "Direct Cost" || str(r.Item_Charge_No) || str(r.Source_Type) !== "Vendor") continue;
            const q = num(r.Invoiced_Quantity), amt = num(r.Cost_Amount_Actual);
            if (q === 0 || !str(r.Item_No)) continue;
            out.inv.push([day(r.Posting_Date), str(r.Source_No), str(r.Item_No), q, Math.round(amt * 100) / 100]);
        }
        out.diagnostics.inv = out.inv.length + " invoiced purchase lines from " + rows.length + " cost entries" + (other ? " (" + other + " non-purchase rows skipped)" : "");
    } catch (e) { out.diagnostics.inv = "invoiced purchase cost unavailable — " + e.message; }

    // ---- Unit cost per item ----
    try {
        const rows = await bcFetchAll(api + "items?$select=number,unitCost", "Item costs");
        out.cost = {};
        for (const r of rows) { const c = num(r.unitCost); if (c > 0 && str(r.number)) out.cost[str(r.number)] = Math.round(c * 10000) / 10000; }
        out.diagnostics.cost = Object.keys(out.cost).length + " items with a unit cost";
    } catch (e) { out.diagnostics.cost = "item costs unavailable — " + e.message; }

    // ---- Open transfer orders (stock already moving between branches) ----
    try {
        const hEnt = names.find(n => /^Transfer_Order_Excel$/i.test(n));
        const lEnt = names.find(n => /^Transfer_Order_ExcelTransferLines$/i.test(n));
        if (!hEnt || !lEnt) throw new Error("transfer order pages not published");
        const heads = {};
        const transit = {};
        for (const h of await bcFetchAll(odata + hEnt, "Transfer orders")) {
            heads[str(h.No)] = [str(h.Transfer_from_Code), str(h.Transfer_to_Code)];
            if (str(h.In_Transit_Code)) transit[str(h.In_Transit_Code)] = 1;
        }
        out.tr = [];
        for (const l of await bcFetchAll(odata + lEnt, "Transfer lines")) {
            const h = heads[str(l.Document_No)];
            const left = num(l.Quantity) - num(l.Quantity_Received);
            if (!h || !str(l.Item_No) || left <= 0) continue;
            out.tr.push([str(l.Document_No), h[0], h[1], str(l.Item_No), left, day(l.Receipt_Date)]);
        }
        out.transit = Object.keys(transit);
        out.diagnostics.tr = out.tr.length + " open transfer lines";
    } catch (e) { out.diagnostics.tr = "transfer orders unavailable — " + e.message; }

    return out;
}

// 7) Stock on hand in dollars: the stock accounts of the General Ledger.
//    accounts  [[number, name, balanceNow], ...]
//    days      { "YYYY-MM-DD": [movement per account, same order] }
//    Adding the movements up to a day gives the stock value at the end of that day.
const STOCK_ACCOUNTS = ["1300", "1310", "1320", "1330", "1340", "1350"];
async function bcFetchStockBalances() {
    const rows = await bcFetchAll(BC_API_URL + "/companies(" + (await bcGetCompanyId()) + ")/accounts", "Stock accounts");
    const by = {};
    for (const r of rows) by[String(r.number || "")] = r;
    const found = STOCK_ACCOUNTS.filter(n => by[n]);
    if (!found.length) throw new Error("the stock accounts were not found in Wiise");
    return found.map(n => [n, String(by[n].displayName || "").replace(/\s+/g, " ").trim(), Math.round((Number(by[n].netChange) || 0) * 100) / 100]);
}
async function bcFetchStockValue() {
    const accounts = await bcFetchStockBalances();
    const at = {};
    accounts.forEach((a, i) => { at[a[0]] = i; });
    const filter = accounts.map(a => "accountNumber eq '" + a[0] + "'").join(" or ");
    const rows = await bcFetchAll(BC_API_URL + "/companies(" + (await bcGetCompanyId()) + ")/generalLedgerEntries"
        + "?$select=entryNumber,postingDate,accountNumber,debitAmount,creditAmount&$orderby=entryNumber&$filter=" + encodeURIComponent(filter), "Stock value history");
    const cents = {};
    let kept = 0;
    for (const r of rows) {
        const i = at[String(r.accountNumber || "")];   // re-checked here in case the filter is ignored
        const d = String(r.postingDate || "").slice(0, 10);
        if (i === undefined || !d) continue;
        if (!cents[d]) cents[d] = accounts.map(() => 0);
        cents[d][i] += Math.round((Number(r.debitAmount) || 0) * 100) - Math.round((Number(r.creditAmount) || 0) * 100);
        kept++;
    }
    const days = {};
    for (const d of Object.keys(cents).sort()) days[d] = cents[d].map(c => c / 100);
    return { accounts: accounts, days: days, fetchedAtUtc: new Date().toISOString(),
             diagnostics: kept + " ledger entries over " + Object.keys(days).length + " days" };
}

// Node (snapshot robot) — browsers ignore this block.
if (typeof module !== "undefined" && module.exports) {
    module.exports = {
        BC_CONFIG, BC_TENANT_DOMAIN, BC_API_BASE, BC_API_URL, BC_ODATA_URL, SP_CONFIG, GRAPH_SCOPES,
        WIISE_LEDGER_FROM,
        bcFetch, bcFetchAll, bcGetCompanyId, bcResetCompanyId, bcResetItemPage,
        bcFetchLedgerEntries, bcFetchItems, bcFetchVendors, bcFetchLocationData, bcFetchItemUom, bcFetchProcurement, bcFetchStockValue,
    };
}
