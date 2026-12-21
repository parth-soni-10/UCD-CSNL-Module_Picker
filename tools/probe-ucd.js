"use strict";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125 Safari/537.36";
const H = { "User-Agent": UA, Accept: "text/html,application/xhtml+xml", "Accept-Language": "en-GB,en;q=0.9" };
const URLC = "https://hub.ucd.ie/usis/W_HU_REPORTING.P_LAUNCH_REPORT?p_report=CM802&p_filter1=ACM40290&p_BUTTON=Search";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let seq = 0;
async function one() {
  const n = ++seq;
  try {
    const res = await fetch(URLC, { headers: H, redirect: "manual" });
    const b = await res.text();
    return { n, status: res.status, len: b.length };
  } catch (e) {
    return { n, status: "ERR " + e.message };
  }
}

async function run(label, total, conc, gapMs) {
  const t0 = Date.now();
  const counts = {};
  const firstBad = [];
  let next = 0;
  let nextStart = 0;
  const worker = async () => {
    while (true) {
      const i = next++;
      if (i >= total) return;
      if (gapMs) {
        const now = Date.now();
        const at = Math.max(now, nextStart);
        nextStart = at + gapMs;
        if (at > now) await sleep(at - now);
      }
      const r = await one();
      counts[r.status] = (counts[r.status] || 0) + 1;
      if (r.status !== 200) firstBad.push(`${r.n}@${Date.now() - t0}ms:${r.status}`);
    }
  };
  await Promise.all(Array.from({ length: conc }, worker));
  console.log(`${label}: ${JSON.stringify(counts)} in ${Date.now() - t0}ms; bad: ${firstBad.slice(0, 8).join(" ")}`);
}

(async () => {
  try {
    const ip = await fetch("https://api.ipify.org?format=json").then((r) => r.json());
    console.log("runner egress IP:", ip.ip);
  } catch (e) {}
  await run("A burst conc6 total160", 160, 6, 0);
  console.log("waiting 20s");
  await sleep(20000);
  await run("B after 20s: conc2 total20 gap200", 20, 2, 200);
  console.log("waiting 30s");
  await sleep(30000);
  await run("C after 30s: conc1 total20 gap500", 20, 1, 500);
})();
