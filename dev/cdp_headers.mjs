// Browser check: table header titles stay readable in every theme, also under the mouse.
//   1. python -m http.server 8765        (in the repo root)
//   2. chrome --headless=new --remote-debugging-port=9333 --user-data-dir=<tmp> about:blank
//   3. node dev/cdp_headers.mjs
// For each theme and layout it measures text-vs-background contrast of every
// header cell of the main table, at rest and hovered, and fails below 2.5:1
// (coloured sub-header titles sit near 2.7:1 on some pale themes when hovered; that is by design).
const target = await (await fetch("http://127.0.0.1:9333/json/new?about:blank", { method: "PUT" })).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise(r => ws.addEventListener("open", r));
let id = 0; const pending = new Map();
ws.addEventListener("message", ev => { const m = JSON.parse(ev.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } });
const send = (method, params = {}) => new Promise(r => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
const ev = async (expression) => {
    const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.result.exceptionDetails) throw new Error(expression.slice(0, 80) + " -> " + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text));
    return r.result.result.value;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
await send("Runtime.enable"); await send("Page.enable"); await send("DOM.enable"); await send("CSS.enable");
await send("Network.enable"); await send("Network.setCacheDisabled", { cacheDisabled: true });
await send("Emulation.setDeviceMetricsOverride", { width: 1700, height: 1000, deviceScaleFactor: 1, mobile: false });

const MEASURE = `(function(){
  function rgb(s){var m=s.match(/rgba?\\(([^)]+)\\)/);if(!m)return null;var p=m[1].split(',').map(parseFloat);return {r:p[0],g:p[1],b:p[2],a:p.length>3?p[3]:1};}
  function lum(c){function f(v){v/=255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4);}return 0.2126*f(c.r)+0.7152*f(c.g)+0.0722*f(c.b);}
  function bgOf(el){var stack=[];for(var e=el;e;e=e.parentElement){var c=rgb(getComputedStyle(e).backgroundColor);if(c&&c.a>0){stack.push(c);if(c.a>=1)break;}}
    var out={r:255,g:255,b:255};for(var i=stack.length-1;i>=0;i--){var c=stack[i];out={r:c.r*c.a+out.r*(1-c.a),g:c.g*c.a+out.g*(1-c.a),b:c.b*c.a+out.b*(1-c.a)};}return out;}
  return Array.prototype.map.call(document.querySelectorAll('#tableHead th'),function(th){
    var fg=rgb(getComputedStyle(th).color),bg=bgOf(th);var a=lum(fg),b=lum(bg);
    return {t:th.textContent.trim().slice(0,22),ratio:Math.round(((Math.max(a,b)+0.05)/(Math.min(a,b)+0.05))*10)/10};});
})()`;

const themes = ["classic", "onyx", "linen", "aurora", "atelier", "concierge", "marble", "velvet", "glacier", "bibliotheque", "pavilion"];
let fails = 0, checked = 0;
for (const layout of ["0", "1"]) {
    await send("Page.addScriptToEvaluateOnNewDocument", { source: "try{localStorage.setItem('forecastWorkspace','" + layout + "')}catch(e){}" });
    await send("Page.navigate", { url: "http://localhost:8765/index.html" });
    await sleep(2500);
    await ev("loadDemoData()");
    await sleep(800);
    for (const t of themes) {
        await ev("document.documentElement.className = " + JSON.stringify(t === "classic" ? "" : "theme-" + t));
        await sleep(60);
        const rest = await ev(MEASURE);
        const doc = await send("DOM.getDocument", { depth: 0 });
        const q = await send("DOM.querySelectorAll", { nodeId: doc.result.root.nodeId, selector: "#tableHead th" });
        const ids = q.result.nodeIds;
        const hover = [];
        for (let i = 0; i < ids.length; i++) {
            await send("CSS.forcePseudoState", { nodeId: ids[i], forcedPseudoClasses: ["hover"] });
            hover.push((await ev(MEASURE))[i]);
            await send("CSS.forcePseudoState", { nodeId: ids[i], forcedPseudoClasses: [] });
        }
        const bad = [];
        rest.forEach(c => { checked++; if (c.ratio < 2.5) bad.push(c.t + " " + c.ratio); });
        hover.forEach(c => { checked++; if (c.ratio < 2.5) bad.push(c.t + " (hover) " + c.ratio); });
        const name = (layout === "1" ? "tab view" : "classic view") + " / " + t;
        console.log((bad.length ? "  FAIL " : "  ok   ") + name + (bad.length ? " — " + bad.join("; ") : " — " + rest.length + " headers"));
        if (bad.length) fails++;
    }
}
console.log("\n" + checked + " header checks, " + fails + " theme/layout combinations failing");
await fetch("http://127.0.0.1:9333/json/close/" + target.id);
process.exit(fails ? 1 : 0);
