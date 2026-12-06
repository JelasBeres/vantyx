// vantyxvault.com/holders: a holder signs one message naming their GitHub username; the server checks the token
// balance on chain and invites that account to the private repo. Signature only, never a transaction.
(() => {
  const $ = (id) => document.getElementById(id);
  const say = (t, cls = "") => { $("msg").className = "msg " + cls; $("msg").textContent = t; };
  let repo = "vantyxvault/vantyx and vantyxvault/holders";
  fetch("/api/holders/status").then((r) => r.json()).then((s) => {
    repo = s.repo || repo; $("repo").textContent = repo;
    if (s.open) { $("state").className = "msg ok"; $("state").textContent = `Open. Access needs at least ${s.min} ${s.symbol} in one wallet.`; $("go").disabled = false; }
    else { $("state").textContent = s.note || "Holder access opens at launch."; }
  }).catch(() => ($("state").textContent = "Holder access is not available right now. Try again later."));

  $("go").onclick = async () => {
    const github = $("gh").value.trim().replace(/^@/, "");
    if (!/^[a-zA-Z0-9](?:[a-zA-Z0-9]|-(?=[a-zA-Z0-9])){0,38}$/.test(github)) return say("Enter your GitHub username, like octocat.", "bad");
    const eth = window.ethereum;
    if (!eth) return say("No wallet found in this browser. Open this page in a browser with a wallet such as MetaMask or Rabby.", "bad");
    $("go").disabled = true;
    try {
      const [wallet] = await eth.request({ method: "eth_requestAccounts" });
      const ts = Date.now();
      const message = `Vantyx holders\nGive this GitHub account read access to ${repo}: ${github}\nWallet: ${wallet.toLowerCase()}\nTime: ${ts}`;
      say("Sign the message in your wallet (a signature only, no transaction).");
      const hex = "0x" + Array.from(new TextEncoder().encode(message)).map((b) => b.toString(16).padStart(2, "0")).join("");
      const signature = await eth.request({ method: "personal_sign", params: [hex, wallet] });
      say("Checking your balance…");
      const r = await fetch("/api/holders/claim", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ github, wallet, ts, signature }) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error);
      $("msg").className = "msg ok";
      $("msg").innerHTML = `Invited <b>${j.github}</b>. <a href="${j.invite}" target="_blank" rel="noopener">Accept the invitation on GitHub</a>.`;
    } catch (e) { say(e.code === 4001 ? "You cancelled in your wallet. Nothing was signed." : "No access: " + (e.message || e), "bad"); }
    $("go").disabled = false;
  };
})();
