"use strict";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125 Safari/537.36";
const H = { "User-Agent": UA, Accept: "text/html,application/xhtml+xml", "Accept-Language": "en-GB,en;q=0.9" };
const URLC = "https://hub.ucd.ie/usis/W_HU_REPORTING.P_LAUNCH_REPORT?p_report=CM802&p_filter1=ACM40290&p_BUTTON=Search";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function one() {
  try {
    const res = await fetch(URLC, { headers: H, redirect: "manual" });
    const b = await res.text();
    return res.status;
  } catch (e) {
    return "ERR " + e.message;
  }
}

(async () => {
  try {
    const ip = await fetch("https://api.ipify.org?format=json").then((r) => r.json());
    console.log("runner egress IP:", ip.ip);
  } catch (e) {}
  // Burst until the first failure or 160 requests.
  let ok = 0;
  let firstFailAt = 0;
  const t0 = Date.now();
  let next = 0;
  let stop = false;
  const worker = async () => {
    while (!stop) {
      const i = next++;
      if (i >= 160) return;
      const s = await one();
      if (s === 200) ok++;
      else if (!firstFailAt) {
        firstFailAt = Date.now();
        stop = true;
        console.log(`first non-200 (${s}) at ok=${ok}, ${Date.now() - t0}ms`);
      }
    }
  };
  await Promise.all(Array.from({ length: 6 }, worker));
  if (!firstFailAt) firstFailAt = Date.now();
  console.log("burst done ok=", ok);
  // Wait and poll one request every 15s until it works again.
  const t1 = Date.now();
  for (let i = 0; i < 24; i++) {
    await sleep(15000);
    const s = await one();
    console.log(`after ${Math.round((Date.now() - t1) / 1000)}s: ${s}`);
    if (s === 200) {
      // Check how many spaced requests are accepted after recovery.
      for (const gap of [0, 300, 1000]) {
        const res = [];
        for (let k = 0; k < 5; k++) {
          if (gap) await sleep(gap);
          res.push(await one());
        }
        console.log(`  recovery check gap=${gap}ms: ${res.join(",")}`);
      }
      break;
    }
  }
})();
