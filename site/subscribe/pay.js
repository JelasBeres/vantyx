// USDG checkout for VantyxPlans. Plain EIP-1193 (any injected wallet), no libraries.
(() => {
  const PLANS = "0x3C4cF3E1bc45CD44E24C0Ca9F77Bf5e89b9804F7";
  const TREASURY = "0x57630C21709e3f56f2d71a234ce77F7131447468";
  const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
  const RPC = "https://rpc.mainnet.chain.robinhood.com";
  const EXPLORER = "https://robinhoodchain.blockscout.com";
  const CHAIN = 4663;
  const PRICE = { 1: [19, 190], 2: [79, 790] };
  const NAME = { 0: "no plan", 1: "Guardian Pro", 2: "Team" };
  const $ = (id) => document.getElementById(id);
  const pad = (h) => h.replace(/^0x/, "").toLowerCase().padStart(64, "0");
  const num = (n) => BigInt(n).toString(16).padStart(64, "0");
  const isAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(a);
  const say = (t, cls = "") => { $("msg").className = "msg " + cls; $("msg").textContent = t; };

  $("planLink").href = `${EXPLORER}/address/${PLANS}`; $("planLink").textContent = PLANS;
  $("srcLink").href = `https://repo.sourcify.dev/${CHAIN}/${PLANS}`;
  $("treasury").textContent = TREASURY;
  const q = new URLSearchParams(location.search);
  if (q.get("plan") === "team") $("plan").value = "2";
  if (q.get("billing") === "yearly") $("yearly").value = "1";
  if (q.get("vault")) $("vault").value = q.get("vault");

  const amount = () => BigInt(PRICE[$("plan").value][$("yearly").value]) * BigInt($("periods").value) * 1000000n;
  const showTotal = () => ($("total").textContent = `${(amount() / 1000000n).toLocaleString()} USDG`);
  ["plan", "yearly", "periods"].forEach((id) => $(id).addEventListener("change", showTotal));
  showTotal();

  async function rpc(method, params) {
    const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    const j = await r.json(); if (j.error) throw new Error(j.error.message); return j.result;
  }
  const call = (to, data) => rpc("eth_call", [{ to, data }, "latest"]);

  async function current() {
    const v = $("vault").value.trim();
    if (!isAddr(v)) { $("current").textContent = ""; return; }
    try {
      const r = await call(PLANS, "0x4ea71327" + pad(v));
      const plan = Number(BigInt("0x" + r.slice(2, 66))), until = Number(BigInt("0x" + r.slice(66, 130)));
      $("current").innerHTML = plan ? `<span class="ok">This vault has ${NAME[plan]} until ${new Date(until * 1000).toUTCString().slice(5, 22)} UTC.</span>` : "This vault has no paid plan yet.";
    } catch (e) { $("current").textContent = "Could not read the plan: " + e.message; }
  }
  $("vault").addEventListener("change", current);
  $("check").onclick = current;
  if ($("vault").value) current();

  async function wait(hash) {
    for (let i = 0; i < 120; i++) {
      const r = await rpc("eth_getTransactionReceipt", [hash]);
      if (r) { if (r.status !== "0x1") throw new Error(`transaction failed: ${hash}`); return r; }
      await new Promise((res) => setTimeout(res, 1500));
    }
    throw new Error("still waiting for the transaction; check your wallet");
  }

  $("pay").onclick = async () => {
    const v = $("vault").value.trim();
    if (!isAddr(v)) return say("Enter your vault contract address (0x and 40 hex characters).", "bad");
    const eth = window.ethereum;
    if (!eth) return say("No wallet found in this browser. Install MetaMask, Rabby or another EVM wallet, then reload.", "bad");
    $("pay").disabled = true;
    try {
      say("Connecting your wallet…");
      const [from] = await eth.request({ method: "eth_requestAccounts" });
      const chainHex = "0x" + CHAIN.toString(16);
      if ((await eth.request({ method: "eth_chainId" })) !== chainHex) {
        try { await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: chainHex }] }); }
        catch (e) {
          if (e.code !== 4902) throw e;
          await eth.request({ method: "wallet_addEthereumChain", params: [{ chainId: chainHex, chainName: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: [RPC], blockExplorerUrls: [EXPLORER] }] });
        }
      }
      const need = amount();
      const bal = BigInt(await call(USDG, "0x70a08231" + pad(from)));
      if (bal < need) throw new Error(`this wallet has ${Number(bal) / 1e6} USDG, the plan costs ${Number(need) / 1e6} USDG`);
      const allowed = BigInt(await call(USDG, "0xdd62ed3e" + pad(from) + pad(PLANS)));
      if (allowed < need) {
        say("Step 1 of 2: allow the payment contract to take exactly this amount. Confirm in your wallet.");
        const h1 = await eth.request({ method: "eth_sendTransaction", params: [{ from, to: USDG, data: "0x095ea7b3" + pad(PLANS) + num(need) }] });
        say("Waiting for step 1 to confirm…"); await wait(h1);
      }
      say("Step 2 of 2: pay. Confirm in your wallet.");
      const data = "0xdcee5050" + pad(v) + num($("plan").value) + num($("yearly").value) + num($("periods").value);
      const h2 = await eth.request({ method: "eth_sendTransaction", params: [{ from, to: PLANS, data }] });
      say("Waiting for the payment to confirm…"); await wait(h2);
      $("msg").className = "msg ok";
      $("msg").innerHTML = `Paid. <a href="${EXPLORER}/tx/${h2}" target="_blank" rel="noopener">See the transaction</a>.`;
      current();
    } catch (e) {
      say(e.code === 4001 ? "You cancelled in your wallet. Nothing was paid." : "Not paid: " + (e.message || e), "bad");
    }
    $("pay").disabled = false;
  };

  // ---- hosted Guardian rules (signed by the wallet that paid) ----
  const units = (x) => { const m = String(x).trim().match(/^(\d+)(?:\.(\d{0,6}))?$/); if (!m) throw new Error("amount like 1000 or 12.50"); return (BigInt(m[1]) * 1000000n + BigInt((m[2] || "").padEnd(6, "0"))).toString(); };
  fetch("/api/hosted").then((r) => r.json()).then((h) => ($("hg").textContent = h.guardian || "not available")).catch(() => ($("hg").textContent = "not available right now"));
  const rsay = (t, cls = "") => { $("rMsg").className = "msg " + cls; $("rMsg").textContent = t; };
  $("rSave").onclick = async () => {
    const v = $("vault").value.trim();
    if (!isAddr(v)) return rsay("Enter your vault contract address first.", "bad");
    const eth = window.ethereum;
    if (!eth) return rsay("No wallet found in this browser.", "bad");
    try {
      const maxSingle = $("rSingle").value ? units($("rSingle").value) : null;
      const maxDaily = $("rDaily").value ? units($("rDaily").value) : null;
      if (!maxSingle && !maxDaily) return rsay("Set at least one limit.", "bad");
      const [from] = await eth.request({ method: "eth_requestAccounts" });
      const ts = Math.floor(Date.now() / 1000);
      const message = `Vantyx hosted Guardian rules\nvault: ${v.toLowerCase()}\nmax single: ${maxSingle || "none"}\nmax daily: ${maxDaily || "none"}\ntime: ${ts}`;
      rsay("Sign the rules in your wallet (a signature only, no transaction).");
      const hex = "0x" + Array.from(new TextEncoder().encode(message)).map((b) => b.toString(16).padStart(2, "0")).join("");
      const signature = await eth.request({ method: "personal_sign", params: [hex, from] });
      const r = await fetch("/api/hosted/rules", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ vault: v, maxSingle, maxDaily, ts, signature }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      rsay(j.guardianIsHosted ? "Saved. The hosted Guardian is watching this vault." : "Saved. Now set the vault's guardian to the address above in the vault app; watching starts once it's on chain.", "ok");
    } catch (e) { rsay(e.code === 4001 ? "You cancelled in your wallet." : "Not saved: " + (e.message || e), "bad"); }
  };
})();
