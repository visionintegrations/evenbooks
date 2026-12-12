"""Evenbooks accounting invariants: seed a fresh demo company through the public API, then assert the books tie out.

Usage: python scripts/evenbooks/accounting_invariants.py [api_base] [out_dir]
  api_base defaults to http://localhost:8088 (the docker-compose proxy); CI passes http://localhost:3000.
Exits non-zero if any invariant fails. Report JSON is written to out_dir (default ./test-results/invariants).
Add a check here for every accounting rule Evenbooks adds.
"""
import json
import os
import secrets
import sys
import time
import urllib.error
import urllib.request

API = (sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8088") + "/api"
OUT = sys.argv[2] if len(sys.argv) > 2 else os.path.join("test-results", "invariants")
os.makedirs(OUT, exist_ok=True)
results = []


def call(method, path, body=None, auth=None):
    headers = {"content-type": "application/json", "accept": "application/json"}
    if auth:
        headers["authorization"] = f"Bearer {auth['token']}"
        headers["organization-id"] = str(auth["org"])
    req = urllib.request.Request(API + path, method=method, headers=headers,
                                 data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            txt = r.read().decode()
            return json.loads(txt) if txt else {}
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"{method} {path} -> {e.code}: {e.read().decode()[:600]}")


def check(name, ok, detail=""):
    results.append((name, ok, detail))
    print(f"[{'PASS' if ok else 'FAIL'}] {name} {detail}")


def find_num(obj, keys):
    """Depth-first search for the first numeric value under any of the given keys."""
    if isinstance(obj, dict):
        for k, v in obj.items():
            if k in keys and isinstance(v, (int, float)):
                return v
            if k in keys and isinstance(v, dict) and isinstance(v.get("amount"), (int, float)):
                return v["amount"]
        for v in obj.values():
            r = find_num(v, keys)
            if r is not None:
                return r
    elif isinstance(obj, list):
        for v in obj:
            r = find_num(v, keys)
            if r is not None:
                return r
    return None


email = f"eval-{secrets.token_hex(4)}@example.com"
pw = "Eval-" + secrets.token_urlsafe(12)
call("POST", "/auth/signup", {"first_name": "Eval", "last_name": "User", "email": email, "password": pw})
s = call("POST", "/auth/signin", {"email": email, "password": pw})
auth = {"token": s["access_token"], "org": s["organization_id"]}
job = call("POST", "/organization/build", {"name": "Demo Event Services", "location": "US", "base_currency": "USD",
                                           "timezone": "America/New_York", "fiscal_year": "january", "language": "en"},
           auth)["data"]
job_id = job.get("job_id") or job.get("jobId")
for _ in range(90):
    st = call("GET", f"/organization/build/{job_id}", auth=auth)
    if st.get("is_completed"):
        break
    if st.get("is_failed"):
        raise SystemExit("org build failed")
    time.sleep(2)

accounts = call("GET", "/accounts", auth=auth)
accounts = accounts.get("accounts", accounts.get("data", accounts))
by_name = {a["name"]: a for a in accounts}
print("account count:", len(accounts))
acct = lambda n: by_name[n]["id"]
bank = next(a for a in accounts if a.get("account_type") in ("bank", "cash") or a.get("accountType") in ("bank", "cash"))

cust = call("POST", "/customers", {"customerType": "business", "displayName": "Smith Wedding", "currencyCode": "USD"},
            auth)
cust_id = cust.get("id") or cust.get("data", {}).get("id")
vend = call("POST", "/vendors", {"displayName": "Tent Supply Co", "currencyCode": "USD"}, auth)
vend_id = vend.get("id") or vend.get("data", {}).get("id")
item = call("POST", "/items", {"name": "Event Staffing (hour)", "type": "service", "sellable": True, "purchasable": True,
                               "sellPrice": 45, "costPrice": 25, "sellAccountId": acct("Sales of Product Income"),
                               "costAccountId": acct("Cost of Goods Sold")}, auth)
item_id = item.get("id") or item.get("data", {}).get("id")

d = time.strftime("%Y-%m-%d")
inv1 = call("POST", "/sale-invoices", {"customerId": cust_id, "invoiceDate": d, "dueDate": d, "delivered": True,
                                       "invoiceNo": "INV-1001",
                                       "entries": [{"index": 1, "itemId": item_id, "rate": 45, "quantity": 40}]}, auth)
inv1_id = inv1.get("id") or inv1.get("data", {}).get("id")
inv2 = call("POST", "/sale-invoices", {"customerId": cust_id, "invoiceDate": d, "dueDate": d, "delivered": True,
                                       "invoiceNo": "INV-1002",
                                       "entries": [{"index": 1, "itemId": item_id, "rate": 45.10, "quantity": 3}]},
            auth)
call("POST", "/payments-received", {"customerId": cust_id, "paymentDate": d, "depositAccountId": bank["id"],
                                    "paymentReceiveNo": "PR-1", "entries": [{"invoiceId": inv1_id,
                                                                             "paymentAmount": 1000}]}, auth)
call("POST", "/bills", {"vendorId": vend_id, "billDate": d, "dueDate": d, "billNumber": "B-77", "referenceNo": "B-77",
                        "exchangeRate": 1, "open": True,
                        "entries": [{"index": 1, "itemId": item_id, "rate": 25, "quantity": 12.5}]}, auth)
call("POST", "/expenses", {"referenceNo": "EXP-1", "paymentDate": d, "paymentAccountId": bank["id"], "publish": True,
                           "categories": [{"index": 1, "expenseAccountId": acct("Rent"), "amount": 333.33}]}, auth)

# Expected: AR = 1800 + 135.30 - 1000 = 935.30 ; AP = 312.50 ; income = 1935.30
q = f"?fromDate={d[:4]}-01-01&toDate={d}"
tb = call("GET", "/reports/trial-balance-sheet" + q, auth=auth)
json.dump(tb, open(os.path.join(OUT, "trial_balance.json"), "w"), indent=1)
tot = tb.get("data", {}).get("total") or tb.get("total") or {}
dr, cr = tot.get("debit"), tot.get("credit")
check("trial balance debits == credits", dr is not None and abs(dr - cr) < 0.005, f"debit={dr} credit={cr}")

ar = call("GET", "/reports/receivable-aging-summary" + f"?asDate={d}", auth=auth)
json.dump(ar, open(os.path.join(OUT, "ar_aging.json"), "w"), indent=1)
ar_total = find_num(ar.get("data", ar).get("total", ar), {"total"})
check("AR aging total == 935.30", ar_total is not None and abs(ar_total - 935.30) < 0.005, f"got {ar_total}")

pl = call("GET", "/reports/profit-loss-sheet" + q, auth=auth)
json.dump(pl, open(os.path.join(OUT, "profit_loss.json"), "w"), indent=1)
bs = call("GET", "/reports/balance-sheet" + q, auth=auth)
json.dump(bs, open(os.path.join(OUT, "balance_sheet.json"), "w"), indent=1)
ap = call("GET", "/reports/payable-aging-summary" + f"?asDate={d}", auth=auth)
json.dump(ap, open(os.path.join(OUT, "ap_aging.json"), "w"), indent=1)
ap_total = find_num(ap.get("data", ap).get("total", ap), {"total"})
check("AP aging total == 312.50", ap_total is not None and abs(ap_total - 312.50) < 0.005, f"got {ap_total}")

print("\ncredentials for UI login:", email, pw)
passed = sum(ok for _, ok, _ in results)
print(f"{passed}/{len(results)} checks passed")
sys.exit(0 if passed == len(results) else 1)
