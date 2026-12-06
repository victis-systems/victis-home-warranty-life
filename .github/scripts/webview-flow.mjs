// Drives Home and Warranty Life inside the emulator's real WebView over the Chrome DevTools socket.
//   node webview-flow.mjs <port> <out folder> [open-form | expect-home | reminders | item-id | expect-item | restore-sync]
// The smoke test forwards the app's DevTools socket to <port> first (debug builds only).
// With no step named, it clears the app's storage and walks through adding an item by hand, then
// reading tests/fixtures/receipt.jpg with the real offline receipt reader (Tesseract in the WebView),
// turning it into an item with its receipt photo, and checking both survive a reload. It checks the
// words on screen at each step and saves a screenshot of each screen in <out folder>.
// Needs Node 22 (built-in fetch and WebSocket). Sends nothing anywhere but the local socket.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [port, out = "smoke", step = "flow"] = process.argv.slice(2);

async function connect() {
  let pages = [];
  for (let i = 0; i < 20 && !pages.length; i++) {
    try {
      pages = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).filter((p) => p.type === "page" && p.webSocketDebuggerUrl);
    } catch (e) { /* the socket isn't up yet */ }
    if (!pages.length) await new Promise((r) => setTimeout(r, 1000));
  }
  if (!pages.length) throw new Error("no page in the WebView's DevTools list");
  const ws = new WebSocket(pages[0].webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error("couldn't open the DevTools socket")); });
  let id = 0;
  const waiting = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id && waiting.has(msg.id)) { waiting.get(msg.id)(msg); waiting.delete(msg.id); }
  };
  const send = (method, params = {}) => new Promise((res) => { const n = ++id; waiting.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
  return { ws, send };
}

const { ws, send } = await connect();
async function js(expr) {
  const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true });
  if (r.result && r.result.exceptionDetails) throw new Error("page error: " + (r.result.exceptionDetails.exception?.description || r.result.exceptionDetails.text));
  return r.result && r.result.result ? r.result.result.value : undefined;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const text = () => js(`document.getElementById("app").innerText.replace(/\\s+/g, " ")`);
async function expectText(label, ...words) {
  let t = "";
  for (let i = 0; i < (expectText.tries || 20); i++) {
    t = await text();
    if (words.every((w) => t.includes(w))) { console.log(`ok   ${label}`); return; }
    await sleep(250);
  }
  console.log(`FAIL ${label}: expected ${JSON.stringify(words)}\n     screen: ${t.slice(0, 600)}`);
  throw new Error(label);
}
async function shot(name) {
  try {
    const r = await send("Page.captureScreenshot", { format: "png" });
    if (r.result && r.result.data) writeFileSync(join(out, name + ".png"), Buffer.from(r.result.data, "base64"));
  } catch (e) { /* a screenshot is only for people to look at */ }
}
const click = (sel) => js(`(function(){var el=document.querySelector(${JSON.stringify(sel)}); if(!el) throw new Error("missing ${sel.replace(/"/g, "'")}"); el.click(); return true;})()`);
const set = (id, v) => js(`(function(){var el=document.getElementById(${JSON.stringify(id)}); if(!el) throw new Error("missing #${id}"); el.value=${JSON.stringify(v)}; el.dispatchEvent(new Event("change",{bubbles:true})); return true;})()`);
const stored = () => js(`JSON.parse(localStorage.getItem("homewarrantylife.v1") || "{}")`);
async function waitFor(label, expr, seconds) {
  for (let i = 0; i < seconds * 2; i++) {
    if (await js(expr)) { console.log(`ok   ${label}`); return; }
    await sleep(500);
  }
  console.log(`FAIL ${label}\n     screen: ${(await text()).slice(0, 600)}`);
  throw new Error(label);
}

try {
  if (step === "open-form") {
    await click('[data-tab="home"]');
    await click('[data-act="add"]');
    await expectText("item form open", "Add an item", "What is it?");
  } else if (step === "expect-home") {
    await expectText("Back went home", "Home and Warranty Life", "things saved");
    const formGone = await js(`!document.getElementById("f-name")`);
    if (!formGone) throw new Error("the item form is still open after Back");
  } else if (step === "reminders") {
    // Turn reminders on in More (the smoke test granted notifications first), then hand the app's
    // Android code one test reminder a few seconds away, so the smoke test can see it posted.
    await click('[data-tab="more"]');
    await js(`(function(){var el=document.getElementById("f-ron"); if(!el) throw new Error("no reminder switch: the reminders card only shows in the app"); el.checked=true; el.dispatchEvent(new Event("change",{bubbles:true})); return true;})()`);
    await waitFor("reminders on", `JSON.parse(localStorage.getItem("homewarrantylife.v1")).settings.remind.on === true`, 10);
    await sleep(1500); // let the app's own reminder sync after saving finish first
    const id = (await stored()).items.find((i) => /washing/i.test(i.name)).id;
    await js(`Capacitor.nativePromise("VictisHomeWarranty", "update", { remindersOn: true, reminders: [{ id: "ci-test", at: Date.now() + 4000, title: "Home and Warranty Life test reminder", text: "From the emulator check", action: "item:${id}" }] }).then(function(){ return true; })`);
    console.log("ok   handed the app one test reminder");
    await shot("reminders");
  } else if (step === "restore-sync") {
    await js(`HomeWarrantyLife.sync(); true`);
    await sleep(800);
    const n = await js(`HomeWarrantyLife.phoneSummary().reminders.length`);
    if (!(n > 0)) throw new Error("no real reminders were worked out");
    console.log(`ok   ${n} real reminders handed to the app`);
  } else if (step === "item-id") {
    console.log((await stored()).items.find((i) => /washing/i.test(i.name)).id);
  } else if (step === "expect-item") {
    // Opened from the test reminder: the app should show that item.
    await expectText("the reminder opened its item", "Washing machine", "Maker's warranty");
    await shot("from-reminder");
  } else {
    await js(`localStorage.clear(); true`);
    await js(`new Promise(function(res){ var r = indexedDB.deleteDatabase("homewarrantylife"); r.onsuccess = r.onerror = r.onblocked = function(){ res(true); }; })`);
    await send("Page.reload", { ignoreCache: true });
    await sleep(3000);
    await expectText("first screen", "Read a receipt", "Works with no internet");
    await shot("1-first");

    await click('[data-act="add"]');
    await expectText("item form", "Add an item");
    await set("f-name", "Washing machine");
    await set("f-room", "Laundry");
    await set("f-price", "649");
    await set("f-wtype", "12");
    await click('[data-act="save-item"]');
    await expectText("item saved", "Washing machine", "Maker's warranty", "Covered until");
    await shot("2-item");

    // The real receipt reader, offline, on a photo of a receipt.
    await click('[data-tab="home"]');
    await click('[data-act="scan"]');
    await expectText("receipt screen", "Take a photo of the receipt");
    const b64 = readFileSync("tests/fixtures/receipt.jpg").toString("base64");
    await js(`(async function(){
      var blob = await (await fetch("data:image/jpeg;base64,${b64}")).blob();
      var dt = new DataTransfer(); dt.items.add(new File([blob], "receipt.jpg", { type: "image/jpeg" }));
      var input = document.querySelector('input[data-change="receipt"]');
      input.files = dt.files; input.dispatchEvent(new Event("change", { bubbles: true })); return true; })()`);
    const t0 = Date.now();
    const ocrLog = async () => console.log("     reader log: " + JSON.stringify(await js(`window.__victisOcrLog || []`)).slice(0, 3000));
    try {
      await waitFor("receipt read", `/Which of these is the item\\?|couldn't be read|couldn't make out|couldn't start/.test(document.getElementById("app").innerText)`, 240);
    } catch (e) { await ocrLog(); await shot("3-receipt-stuck"); throw e; }
    console.log(`     reading took ${Math.round((Date.now() - t0) / 1000)} s`);
    await ocrLog();
    await shot("3-receipt");
    await expectText("receipt details found", "Maple Hardware", "$153.69", "Cordless Drill Kit", "24 months");
    await click('[data-act="scan-use"]');
    await expectText("form filled from the receipt", "Add an item");
    const name = await js(`document.getElementById("f-name").value`);
    const wtype = await js(`document.getElementById("f-wtype").value`);
    const price = await js(`document.getElementById("f-price").value`);
    if (!/Cordless Drill Kit/i.test(name)) throw new Error("the name wasn't filled from the receipt: " + name);
    if (wtype !== "24") throw new Error("the warranty wasn't filled from the receipt: " + wtype);
    if (!/129/.test(price)) throw new Error("the price wasn't filled from the receipt: " + price);
    console.log("ok   form has the name, price and 2-year warranty from the receipt");
    await click('[data-act="save-item"]');
    await expectText("receipt item saved", "Cordless Drill Kit", "Maple Hardware");
    await shot("4-from-receipt");
    const d = await stored();
    const drill = d.items.find((i) => /drill/i.test(i.name));
    if (!drill || !drill.photos.some((p) => p.kind === "receipt")) throw new Error("the receipt photo wasn't kept with the item");
    const photoOk = await js(`Photos.get(${JSON.stringify(drill.photos[0].id)}).then(function(r){ return !!(r && r.blob && r.blob.size > 1000); })`);
    if (!photoOk) throw new Error("the receipt photo isn't in the phone's storage");
    console.log("ok   receipt photo kept on the phone");

    await send("Page.reload", { ignoreCache: true });
    await sleep(3000);
    await expectText("data kept after reload", "2 things saved");
    await shot("5-reloaded");
  }
} finally {
  ws.close();
}
