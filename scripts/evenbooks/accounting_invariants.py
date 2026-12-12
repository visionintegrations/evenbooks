"""Evenbooks accounting invariants: seed a fresh demo company through the public API, then assert the books tie out.

Usage: python scripts/evenbooks/accounting_invariants.py [api_base] [out_dir]
  Set EVENBOOKS_SHOW_CREDENTIALS=1 to print the throwaway login for manual UI checks.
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

# Hand-calculated expectations for the seed above:
#   invoices 40 x 45.00 + 3 x 45.10 = 1,935.30 income; payment 1,000 -> A/R 935.30
#   bill 12.5 x 25 = 312.50 (COGS) -> A/P 312.50; expense 333.33 (Rent)
#   net income 1,935.30 - 312.50 - 333.33 = 1,289.47; bank 1,000 - 333.33 = 666.67
#   assets 935.30 + 666.67 = 1,601.97 = liabilities 312.50 + equity (net income) 1,289.47
EXPECT = {"ar": 935.30, "ap": 312.50, "income": 1935.30, "cogs": 312.50, "expenses": 333.33,
          "net_income": 1289.47, "assets": 1601.97}
q = f"?fromDate={d[:4]}-01-01&toDate={d}"


def save(name, obj):
    with open(os.path.join(OUT, f"{name}.json"), "w") as fh:
        json.dump(obj, fh, indent=1)
    return obj


def near(a, b):
    return a is not None and abs(a - b) < 0.005


def row_total(rows, row_id):
    row = next((r for r in rows if r.get("id") == row_id), None)
    return row["total"]["amount"] if row else None


tb = save("trial_balance", call("GET", "/reports/trial-balance-sheet" + q, auth=auth))["data"]["total"]
check("trial balance: debits == credits", near(tb["debit"], tb["credit"]), f"debit={tb['debit']} credit={tb['credit']}")

ar = save("ar_aging", call("GET", f"/reports/receivable-aging-summary?asDate={d}", auth=auth))["data"]["total"]["total"]["amount"]
check("A/R aging total", near(ar, EXPECT["ar"]), f"got {ar} want {EXPECT['ar']}")

ap = save("ap_aging", call("GET", f"/reports/payable-aging-summary?asDate={d}", auth=auth))["data"]["total"]["total"]["amount"]
check("A/P aging total", near(ap, EXPECT["ap"]), f"got {ap} want {EXPECT['ap']}")

pl = save("profit_loss", call("GET", "/reports/profit-loss-sheet" + q, auth=auth))["data"]
for key, row_id in (("income", "INCOME"), ("cogs", "COST_OF_SALES"), ("expenses", "EXPENSES"), ("net_income", "NET_INCOME")):
    got = row_total(pl, row_id)
    check(f"P&L {row_id}", near(got, EXPECT[key]), f"got {got} want {EXPECT[key]}")

bs = save("balance_sheet", call("GET", "/reports/balance-sheet" + q, auth=auth))["data"]
assets, le = row_total(bs, "ASSETS"), row_total(bs, "LIABILITY_EQUITY")
check("balance sheet: assets == liabilities + equity", near(assets, le), f"assets={assets} L+E={le}")
check("balance sheet: assets total", near(assets, EXPECT["assets"]), f"got {assets} want {EXPECT['assets']}")

# --- A3 --- account detail types and sub-accounts (docs/evenbooks/design/a3-account-detail-types.md)
def a3_id(resp):
    return resp.get("id") or resp.get("data", {}).get("id")


def a3_get_account(auth, account_id):
    a = call("GET", f"/accounts/{account_id}", auth=auth)
    return a.get("account", a.get("data", a))


def a3_find_node(nodes, node_id):
    for n in nodes or []:
        if n.get("id") == node_id:
            return n
        found = a3_find_node(n.get("children"), node_id)
        if found:
            return found
    return None


def a3_detail_types_seeded(auth):
    """Every account of a fresh company has a detail type allowed for its engine account type."""
    cat = call("GET", "/ob/account-detail-types", auth=auth)
    allowed = {d["key"]: d["account_types"] for d in cat["detail_types"]}
    accts = call("GET", "/accounts", auth=auth)
    accts = accts.get("accounts", accts.get("data", accts))
    bad = [(a["name"], a["account_type"], a.get("detail_type")) for a in accts
           if a["account_type"] not in allowed.get(a.get("detail_type"), [])]
    check("A3 every account has a valid detail type", not bad, f"{len(accts)} accounts, bad={bad[:3]}")
    by_slug = {a["slug"]: a.get("detail_type") for a in accts}
    check("A3 seeded savings account is 'savings'", by_slug.get("saving-bank-account") == "savings",
          f"got {by_slug.get('saving-bank-account')}")
    bank_only = call("GET", "/ob/account-detail-types?account_type=bank", auth=auth)["detail_types"]
    check("A3 catalogue filters by account type", bank_only and all("bank" in d["account_types"] for d in bank_only),
          f"{len(bank_only)} bank detail types of {len(allowed)}")


def a3_detail_type_rules(auth):
    """Create with a detail type, reject a mismatched one, assign and reset via the ob endpoint."""
    acc_id = a3_id(call("POST", "/accounts", {"name": "Reserve Savings", "accountType": "bank",
                                               "detailType": "savings"}, auth))
    check("A3 create keeps explicit detail type", a3_get_account(auth, acc_id).get("detail_type") == "savings")
    plain_id = a3_id(call("POST", "/accounts", {"name": "Field Kit Costs", "accountType": "expense"}, auth))
    got = a3_get_account(auth, plain_id).get("detail_type")
    check("A3 create without detail type gets the type default", got == "other_business_expenses", f"got {got}")
    try:
        call("POST", "/accounts", {"name": "Wrong Detail Co", "accountType": "bank", "detailType": "travel"}, auth)
        check("A3 mismatched detail type rejected", False, "create succeeded")
    except RuntimeError as e:
        check("A3 mismatched detail type rejected", "ACCOUNT_DETAIL_TYPE_NOT_ALLOWED" in str(e), str(e)[:120])
    call("PUT", f"/ob/accounts/{acc_id}/detail-type", {"detailType": "money_market"}, auth)
    got = a3_get_account(auth, acc_id).get("detail_type")
    check("A3 assign detail type to existing account", got == "money_market", f"got {got}")
    call("PUT", f"/ob/accounts/{acc_id}/detail-type", {"detailType": None}, auth)
    got = a3_get_account(auth, acc_id).get("detail_type")
    check("A3 null resets to the default", got == "checking", f"got {got}")
    # The engine's own edit path (PUT /accounts/:id) applies the same rules.
    form = {"name": "Reserve Savings", "accountType": "bank"}
    try:
        call("PUT", f"/accounts/{acc_id}", {**form, "detailType": "travel"}, auth)
        check("A3 engine edit rejects mismatched detail type", False, "edit succeeded")
    except RuntimeError as e:
        check("A3 engine edit rejects mismatched detail type",
              "-> 400" in str(e) and "ACCOUNT_DETAIL_TYPE_NOT_ALLOWED" in str(e), str(e)[:120])
    call("PUT", f"/accounts/{acc_id}", {**form, "detailType": "savings"}, auth)
    call("PUT", f"/accounts/{acc_id}", {**form, "detailType": None}, auth)
    got = a3_get_account(auth, acc_id).get("detail_type")
    check("A3 engine edit with null resets to the default", got == "checking", f"got {got}")


def a3_subaccount_rollup(auth, d, q, bank_id):
    """Expense 40.00 on a sub-account: parent row rolls it up, section total rises by exactly 40.00."""
    pl_before = call("GET", "/reports/profit-loss-sheet" + q, auth=auth)["data"]
    exp_before = row_total(pl_before, "EXPENSES")
    parent_id = a3_id(call("POST", "/accounts", {"name": "Vehicle Costs", "accountType": "expense"}, auth))
    child_id = a3_id(call("POST", "/accounts", {"name": "Vehicle Fuel", "accountType": "expense",
                                                 "parentAccountId": parent_id, "detailType": "auto"}, auth))
    try:
        call("POST", "/accounts", {"name": "Bad Child", "accountType": "bank", "parentAccountId": parent_id}, auth)
        check("A3 sub-account must share parent's type", False, "create succeeded")
    except RuntimeError as e:
        check("A3 sub-account must share parent's type",
              "-> 400" in str(e) and '"type":"parent_has_different_type"' in str(e), str(e)[:100])
    call("POST", "/expenses", {"referenceNo": "EXP-A3", "paymentDate": d, "paymentAccountId": bank_id, "publish": True,
                               "categories": [{"index": 1, "expenseAccountId": child_id, "amount": 40}]}, auth)
    pl = save("a3_profit_loss", call("GET", "/reports/profit-loss-sheet" + q, auth=auth))["data"]
    parent = a3_find_node(pl, parent_id)
    got = parent["total"]["amount"] if parent else None
    check("A3 P&L parent rolls up sub-account", near(got, 40), f"parent total={got}")
    got = row_total(pl, "EXPENSES")
    check("A3 P&L expenses not double counted", near(got, exp_before + 40), f"before={exp_before} after={got}")
    tb = save("a3_trial_balance", call("GET", "/reports/trial-balance-sheet" + q, auth=auth))["data"]
    check("A3 trial balance ties with sub-accounts", near(tb["total"]["debit"], tb["total"]["credit"]),
          f"debit={tb['total']['debit']} credit={tb['total']['credit']}")
    bs = call("GET", "/reports/balance-sheet" + q, auth=auth)["data"]
    check("A3 balance sheet balances", near(row_total(bs, "ASSETS"), row_total(bs, "LIABILITY_EQUITY")))


a3_detail_types_seeded(auth)
a3_detail_type_rules(auth)
a3_subaccount_rollup(auth, d, q, bank["id"])
# --- end A3 ---

if os.environ.get("EVENBOOKS_SHOW_CREDENTIALS"):
    print("\ncredentials for UI login:", email, pw)
passed = sum(ok for _, ok, _ in results)
print(f"{passed}/{len(results)} checks passed")
sys.exit(0 if passed == len(results) else 1)
