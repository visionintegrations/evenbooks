"""Evenbooks accounting invariants: seed a fresh demo company through the public API, then assert the books tie out.

Usage: python scripts/evenbooks/accounting_invariants.py [api_base] [out_dir]
  Set EVENBOOKS_SHOW_CREDENTIALS=1 to print the throwaway login for manual UI checks.
  Set EVENBOOKS_BUILD_TIMEOUT_MIN to change how long each org build is waited for (default 30 minutes).
  api_base defaults to http://localhost:8088 (the docker-compose proxy); CI passes http://localhost:3000.
Exits non-zero if any invariant fails. Report JSON is written to out_dir (default ./test-results/invariants).
Add a check here for every accounting rule Evenbooks adds.
"""
import json
import re
import os
import secrets
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import datetime
import zoneinfo

API = (sys.argv[1] if len(sys.argv) > 1 else "http://localhost:8088") + "/api"
OUT = sys.argv[2] if len(sys.argv) > 2 else os.path.join("test-results", "invariants")
os.makedirs(OUT, exist_ok=True)
results = []
# The demo company's timezone. The server dates "today" (recurring schedules) in it, not in the host's timezone.
ORG_TZ = "America/New_York"
# Org builds queue behind other runs on shared stacks and slot builds take 1.5-5+ min, so wait generously.
BUILD_POLL_SECONDS = 2


def build_wait_iterations(poll_seconds=BUILD_POLL_SECONDS):
    """Poll count for an org-build wait loop: EVENBOOKS_BUILD_TIMEOUT_MIN minutes (default 30) / poll interval."""
    try:
        minutes = int(os.environ.get("EVENBOOKS_BUILD_TIMEOUT_MIN", "30"))
    except ValueError:
        minutes = 30
    if minutes <= 0:
        minutes = 30
    return max(1, minutes * 60 // poll_seconds)


BUILD_WAIT_ITERATIONS = build_wait_iterations()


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
    ok = bool(ok)
    results.append((name, ok, detail))
    print(f"[{'PASS' if ok else 'FAIL'}] {name} {detail}")



email = f"eval-{secrets.token_hex(4)}@example.com"
pw = "Eval-" + secrets.token_urlsafe(12)
call("POST", "/auth/signup", {"first_name": "Eval", "last_name": "User", "email": email, "password": pw})
s = call("POST", "/auth/signin", {"email": email, "password": pw})
auth = {"token": s["access_token"], "org": s["organization_id"]}
job = call("POST", "/organization/build", {"name": "Demo Event Services", "location": "US", "base_currency": "USD",
                                           "timezone": ORG_TZ, "fiscal_year": "january", "language": "en"},
           auth)["data"]
job_id = job.get("job_id") or job.get("jobId")
for _ in range(BUILD_WAIT_ITERATIONS):  # org builds queue behind other runs on shared stacks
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

# "Today" for the demo company is its own date (ORG_TZ), the date the server uses (recurring schedules, B4). After
# 21:00 Pacific, New York is already on tomorrow. One date for every section keeps reports dated "as of d" in step.
d = datetime.datetime.now(zoneinfo.ZoneInfo(ORG_TZ)).date().isoformat()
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


# --- A4 --- Customers: payment terms, sub-customers, tax exemption, credit limit ------------------------------
# Runs after the base checks so the seed above keeps its hand-calculated totals.
def a4_get(obj, key):
    """Reads a response key in snake_case or camelCase, unwrapping a `data` envelope."""
    if isinstance(obj, dict) and "data" in obj and isinstance(obj["data"], dict) and key not in obj:
        obj = obj["data"]
    camel = key.split("_")[0] + "".join(w.title() for w in key.split("_")[1:])
    return obj.get(key, obj.get(camel)) if isinstance(obj, dict) else None


def a4_expect_error(name, err_type, method, path, body=None):
    try:
        call(method, path, body, auth)
        check(name, False, "request succeeded")
    except RuntimeError as e:
        check(name, err_type in str(e), str(e)[:160])


def a4_add_days(day, n):
    return time.strftime("%Y-%m-%d", time.gmtime(time.mktime(time.strptime(day, "%Y-%m-%d")) + n * 86400 + 43200))


def a4_invoice(customer_id, rate, **extra):
    body = {"customerId": customer_id, "invoiceDate": d, "delivered": True,
            "entries": [{"index": 1, "itemId": item_id, "rate": rate, "quantity": 1}], **extra}
    res = call("POST", "/sale-invoices", body, auth)
    inv_id = res.get("id") or res.get("data", {}).get("id")
    return call("GET", f"/sale-invoices/{inv_id}", auth=auth)


def a4_due(invoice):
    return str(a4_get(invoice, "due_date") or "")[:10]


def a4_checks():
    terms = call("GET", "/ob/payment-terms", auth=auth)
    terms = terms if isinstance(terms, list) else terms.get("data", [])
    by_term = {t["name"]: t["id"] for t in terms}
    check("A4 terms list seeded", {"Due on receipt", "Net 15", "Net 30", "Net 60"} <= set(by_term), str(sorted(by_term)))

    mk = lambda name: (lambda r: r.get("id") or r.get("data", {}).get("id"))(
        call("POST", "/customers", {"customerType": "business", "displayName": name, "currencyCode": "USD"}, auth))
    parent, job, other = mk("Harbor Events Group"), mk("Harbor Gala 2026"), mk("Lakeside Reunion")
    call("PUT", f"/ob/customers/{parent}/profile", {"paymentTermId": by_term["Net 30"], "creditLimit": 1000}, auth)
    prof = call("PUT", f"/ob/customers/{job}/profile", {"parentCustomerId": parent, "billWithParent": True}, auth)
    check("A4 sub-customer saved", a4_get(prof, "parent_customer_id") == parent and a4_get(prof, "depth") == 1,
          f"parent={a4_get(prof, 'parent_customer_id')} depth={a4_get(prof, 'depth')}")

    # Terms drive the due date only when no due date is given.
    inv = a4_invoice(parent, 500)
    check("A4 customer Net 30 sets due date", a4_due(inv) == a4_add_days(d, 30), f"got {a4_due(inv)}")
    check("A4 invoice records its term", a4_get(inv, "payment_term_id") == by_term["Net 30"],
          str(a4_get(inv, "payment_term_id")))
    inv = a4_invoice(parent, 10, paymentTermId=by_term["Net 15"])
    check("A4 invoice term beats customer term", a4_due(inv) == a4_add_days(d, 15), f"got {a4_due(inv)}")
    inv = a4_invoice(parent, 10, dueDate=a4_add_days(d, 3))
    check("A4 explicit due date wins", a4_due(inv) == a4_add_days(d, 3), f"got {a4_due(inv)}")
    a4_expect_error("A4 unknown invoice term rejected", "PAYMENT_TERM_NOT_FOUND", "POST", "/sale-invoices",
                    {"customerId": parent, "invoiceDate": d, "paymentTermId": 999999,
                     "entries": [{"index": 1, "itemId": item_id, "rate": 1, "quantity": 1}]})
    # Edits: no due date and nothing changed keeps it; a moved date recomputes; null clears the term.
    inv = a4_invoice(parent, 7)
    inv_id, entries = a4_get(inv, "id"), [{"index": 1, "itemId": item_id, "rate": 7, "quantity": 1}]
    call("PUT", f"/sale-invoices/{inv_id}", {"customerId": parent, "invoiceDate": d, "entries": entries}, auth)
    inv = call("GET", f"/sale-invoices/{inv_id}", auth=auth)
    check("A4 edit without changes keeps due date and term",
          a4_due(inv) == a4_add_days(d, 30) and a4_get(inv, "payment_term_id") == by_term["Net 30"],
          f"due={a4_due(inv)} term={a4_get(inv, 'payment_term_id')}")
    call("PUT", f"/sale-invoices/{inv_id}", {"customerId": parent, "invoiceDate": a4_add_days(d, 1),
                                              "entries": entries}, auth)
    inv = call("GET", f"/sale-invoices/{inv_id}", auth=auth)
    check("A4 edit moving invoice date recomputes due date", a4_due(inv) == a4_add_days(d, 31), f"due={a4_due(inv)}")
    call("PUT", f"/sale-invoices/{inv_id}", {"customerId": parent, "invoiceDate": a4_add_days(d, 1),
                                              "paymentTermId": None, "entries": entries}, auth)
    inv = call("GET", f"/sale-invoices/{inv_id}", auth=auth)
    check("A4 edit with null clears the term", a4_get(inv, "payment_term_id") is None and
          a4_due(inv) == a4_add_days(d, 31), f"due={a4_due(inv)} term={a4_get(inv, 'payment_term_id')}")
    # A1: posted invoices are voided, not deleted.
    call("POST", f"/sale-invoices/{inv_id}/void", {"reason": "A4 cleanup"}, auth)
    inactive = call("POST", "/ob/payment-terms", {"name": "Net 90 (old)", "dueDays": 90, "active": False}, auth)
    a4_expect_error("A4 inactive term rejected on new invoice", "PAYMENT_TERM_INACTIVE", "POST", "/sale-invoices",
                    {"customerId": parent, "invoiceDate": d, "paymentTermId": a4_get(inactive, "id"),
                     "entries": [{"index": 1, "itemId": item_id, "rate": 1, "quantity": 1}]})
    inv = a4_invoice(other, 25)
    check("A4 no terms: due on invoice date", a4_due(inv) == d, f"got {a4_due(inv)}")

    # Credit limit warns (parent open 520 incl. job, limit 1000) but never blocks.
    cc = call("GET", f"/ob/customers/{job}/credit-check?amount=900", auth=auth)
    warn = a4_get(cc, "warnings") or []
    check("A4 credit limit warns on ancestor", len(warn) == 1 and near(a4_get(warn[0], "over_by"), 420.0),
          json.dumps(cc)[:200])
    inv = a4_invoice(job, 900)
    check("A4 over-limit invoice still posts", near(float(a4_get(inv, "total") or 0), 900.0), str(a4_get(inv, "total")))

    # Roll-up reports: parent total = own + sub-customers; grand totals tie to the engine's flat reports.
    roll = call("GET", f"/ob/reports/customer-balance-summary?asDate={d}", auth=auth)["data"]
    pnode = next(n for n in roll["nodes"] if n["id"] == parent)
    check("A4 parent roll-up = own + sub-customers",
          near(pnode["total"], pnode["own"] + sum(c["total"] for c in pnode["children"]))
          and near(pnode["total"], 1420.0) and pnode["children"][0]["id"] == job,
          f"own={pnode['own']} total={pnode['total']}")
    flat = call("GET", f"/reports/customer-balance-summary?asDate={d}", auth=auth)["data"]["total"]
    flat_total = flat.get("total", flat).get("amount") if isinstance(flat.get("total", flat), dict) else None
    check("A4 balance roll-up grand total == engine customer balance summary", near(roll["total"], flat_total),
          f"rollup={roll['total']} engine={flat_total}")
    aging = call("GET", f"/ob/reports/receivable-aging-summary?asDate={d}", auth=auth)["data"]
    engine_aging = call("GET", f"/reports/receivable-aging-summary?asDate={d}", auth=auth)["data"]["total"]["total"]["amount"]
    check("A4 aging roll-up total == engine A/R aging", near(aging["total"], engine_aging) and
          near(sum(aging["buckets"]), engine_aging), f"rollup={aging['total']} engine={engine_aging}")

    # Hierarchy and tax-exemption rules.
    a4_expect_error("A4 cycle rejected", "PARENT_CUSTOMER_CYCLE", "PUT", f"/ob/customers/{parent}/profile",
                    {"parentCustomerId": job})
    lodge, annex = mk("Pine Lodge"), mk("Pine Lodge Annex")
    call("PUT", f"/ob/customers/{annex}/profile", {"parentCustomerId": lodge}, auth)
    a4_expect_error("A4 parent with sub-customers cannot be deleted", "CUSTOMER_HAS_SUB_CUSTOMERS", "DELETE",
                    f"/customers/{lodge}")
    a4_expect_error("A4 tax exempt needs a reason", "TAX_EXEMPT_REASON_REQUIRED", "PUT", f"/ob/customers/{other}/profile",
                    {"taxExempt": True})
    te = call("PUT", f"/ob/customers/{other}/profile", {"taxExempt": True, "taxExemptReason": "resale",
                                                         "taxExemptionDetails": "RS-0001"}, auth)
    check("A4 tax exemption saved", a4_get(te, "tax_exempt") is True and a4_get(te, "tax_exempt_reason") == "resale")
    a4_expect_error("A4 used term cannot be deleted", "PAYMENT_TERM_IN_USE", "DELETE",
                    f"/ob/payment-terms/{by_term['Net 30']}")

    tb2 = call("GET", "/reports/trial-balance-sheet" + q, auth=auth)["data"]["total"]
    check("A4 trial balance still balances", near(tb2["debit"], tb2["credit"]),
          f"debit={tb2['debit']} credit={tb2['credit']}")


a4_checks()
# --- end A4 ---

# --- A5 --- Undeposited funds, bank deposits, unapplied payments ----------------------------------------------
# Runs after A4; it only adds documents, so earlier totals are untouched. Worked examples: docs/evenbooks/design/a5-*.md.
def a5_unwrap(resp):
    return resp.get("data", resp) if isinstance(resp, dict) and "data" in resp else resp


def a5_balance(account_id):
    return float(a4_get(call("GET", f"/accounts/{account_id}", auth=auth), "amount") or 0)


def a5_recon(label):
    rec = a5_unwrap(call("GET", "/ob/undeposited-funds/reconciliation", auth=auth))
    check(f"A5 undeposited funds ledger == undeposited items ({label})", near(float(a4_get(rec, "difference")), 0),
          f"ledger={a4_get(rec, 'ledger_balance')} items={a4_get(rec, 'items_total')} n={a4_get(rec, 'items_count')}")
    return rec


def a5_payment(customer_id, amount, entries, uf_id, no):
    res = call("POST", "/payments-received", {"customerId": customer_id, "paymentDate": d, "depositAccountId": uf_id,
                                              "paymentReceiveNo": no, "amount": amount, "entries": entries}, auth)
    return res.get("id") or res.get("data", {}).get("id")


def a5_checks():
    uf = a5_unwrap(call("GET", "/ob/undeposited-funds", auth=auth))
    uf_id = a4_get(uf, "id")
    accts = call("GET", "/accounts", auth=auth)
    accts = accts.get("accounts", accts.get("data", accts))
    check("A5 exactly one Undeposited Funds account (seeded)",
          [a["id"] for a in accts if a.get("slug") == "undeposited-funds"] == [uf_id], f"id={uf_id}")
    a5_recon("fresh org")

    cust_a5 = call("POST", "/customers", {"customerType": "business", "displayName": "Harbor Lane Bakery",
                                          "currencyCode": "USD"}, auth)
    c5 = cust_a5.get("id") or cust_a5.get("data", {}).get("id")
    inv_a = a4_invoice(c5, 300)
    inv_b = a4_invoice(c5, 100)
    p300 = a5_payment(c5, 300, [{"invoiceId": a4_get(inv_a, "id"), "paymentAmount": 300}], uf_id, "A5-P1")
    p150 = a5_payment(c5, 150, [{"invoiceId": a4_get(inv_b, "id"), "paymentAmount": 100}], uf_id, "A5-P2")
    p200 = a5_payment(c5, 200, [], uf_id, "A5-P3")
    rc = call("POST", "/sale-receipts", {"customerId": c5, "receiptDate": d, "depositAccountId": uf_id,
                                         "receiptNumber": "A5-SR1", "closed": True,
                                         "entries": [{"index": 1, "itemId": item_id, "rate": 120, "quantity": 1}]},
              auth)
    r120 = rc.get("id") or rc.get("data", {}).get("id")
    a4_expect_error("A5 payment with no invoice needs an amount", "PAYMENT_AMOUNT_REQUIRED", "POST",
                    "/payments-received", {"customerId": c5, "paymentDate": d, "depositAccountId": uf_id,
                                           "entries": []})
    a4_expect_error("A5 amount below applied total rejected", "PAYMENT_AMOUNT_LESS_THAN_APPLIED", "POST",
                    "/payments-received", {"customerId": c5, "paymentDate": d, "depositAccountId": uf_id,
                                           "amount": 10, "entries": [{"invoiceId": a4_get(a4_invoice(c5, 50), "id"),
                                                                      "paymentAmount": 50}]})
    items = a5_unwrap(call("GET", "/ob/undeposited-funds/items", auth=auth))
    mine = {(i["type"], i["id"]): float(i["amount"]) for i in items}
    check("A5 undeposited items listed", mine == {("payment_received", p300): 300.0, ("payment_received", p150): 150.0,
                                                  ("payment_received", p200): 200.0, ("sale_receipt", r120): 120.0},
          str(mine))
    rec = a5_recon("payments in")
    check("A5 undeposited funds holds 770.00", near(float(a4_get(rec, "ledger_balance")), 770.0))

    bank_before = a5_balance(bank["id"])
    fees_before = a5_balance(acct("Bank Fees and Charges"))
    dep = a5_unwrap(call("POST", "/ob/bank-deposits", {
        "depositAccountId": bank["id"], "depositDate": d, "referenceNo": "DEP-A5",
        "items": [{"type": "payment_received", "id": p300}, {"type": "sale_receipt", "id": r120}],
        "lines": [{"accountId": acct("Other Income"), "amount": 5, "description": "Interest"}],
        "cashBackAccountId": acct("Bank Fees and Charges"), "cashBackAmount": 25}, auth))
    dep_id = a4_get(dep, "id")
    check("A5 deposit total = 300 + 120 + 5 - 25", near(float(a4_get(dep, "total")), 400.0), str(a4_get(dep, "total")))
    check("A5 bank up by deposit total", near(a5_balance(bank["id"]) - bank_before, 400.0))
    check("A5 cash back posted", near(a5_balance(acct("Bank Fees and Charges")) - fees_before, 25.0))
    rec = a5_recon("after deposit")
    check("A5 undeposited funds down by deposited items", near(float(a4_get(rec, "ledger_balance")), 350.0))
    gl = call("GET", f"/reports/general-ledger{q}", auth=auth)
    tb3 = call("GET", "/reports/trial-balance-sheet" + q, auth=auth)["data"]["total"]
    check("A5 trial balance balances after deposit", near(tb3["debit"], tb3["credit"]))
    check("A5 general ledger report renders", bool(gl))

    a4_expect_error("A5 payment cannot be deposited twice", "UNDEPOSITED_ITEM_ALREADY_DEPOSITED", "POST",
                    "/ob/bank-deposits", {"depositAccountId": bank["id"], "depositDate": d,
                                          "items": [{"type": "payment_received", "id": p300}]})
    a4_expect_error("A5 deposit cannot be dated before its payments", "DEPOSIT_DATE_BEFORE_ITEM", "POST",
                    "/ob/bank-deposits", {"depositAccountId": bank["id"], "depositDate": a4_add_days(d, -1),
                                          "items": [{"type": "payment_received", "id": p150}]})
    a4_expect_error("A5 cannot deposit into Undeposited Funds", "DEPOSIT_ACCOUNT_INVALID", "POST", "/ob/bank-deposits",
                    {"depositAccountId": uf_id, "depositDate": d, "items": [{"type": "payment_received", "id": p150}]})
    # A1 refuses every hard delete of a posted payment/receipt before A5's deposit guard runs.
    a4_expect_error("A5 deposited payment cannot be deleted", "POSTED_DOCUMENT_CANNOT_BE_DELETED", "DELETE",
                    f"/payments-received/{p300}")
    a4_expect_error("A5/A1 deposited payment cannot be voided", "DOCUMENT_HAS_DEPENDANTS", "POST",
                    f"/payments-received/{p300}/void", {"reason": "invariants"})
    a4_expect_error("A5/A1 deposited receipt cannot be voided", "DOCUMENT_HAS_DEPENDANTS", "POST",
                    f"/sale-receipts/{r120}/void", {"reason": "invariants"})
    a4_expect_error("A5 deposited payment amount cannot change", "TRANSACTION_DEPOSITED", "PUT",
                    f"/payments-received/{p300}",
                    {"customerId": c5, "paymentDate": d, "depositAccountId": uf_id, "paymentReceiveNo": "A5-P1",
                     "amount": 350, "entries": [{"invoiceId": a4_get(inv_a, "id"), "paymentAmount": 300}]})
    a4_expect_error("A5 deposited receipt cannot be deleted", "POSTED_DOCUMENT_CANNOT_BE_DELETED", "DELETE",
                    f"/sale-receipts/{r120}")

    v = a5_unwrap(call("POST", f"/ob/bank-deposits/{dep_id}/void", {"reason": "invariants"}, auth))
    check("A5 void keeps the deposit as voided", a4_get(v, "status") == "voided")
    check("A5 void restores bank balance", near(a5_balance(bank["id"]), bank_before))
    check("A5 void restores cash back account", near(a5_balance(acct("Bank Fees and Charges")), fees_before))
    rec = a5_recon("after void")
    check("A5 void returns payments to undeposited funds", near(float(a4_get(rec, "ledger_balance")), 770.0) and
          a4_get(rec, "items_count") >= 4)
    a4_expect_error("A5 void twice rejected", "BANK_DEPOSIT_ALREADY_VOIDED", "POST", f"/ob/bank-deposits/{dep_id}/void",
                    {})
    call("DELETE", f"/ob/bank-deposits/{dep_id}", auth=auth)
    listed = call("GET", "/ob/bank-deposits?page=1&page_size=200", auth=auth)["deposits"]
    check("A5 deleted deposit hidden from list", all(a4_get(x, "id") != dep_id for x in listed))

    dep2 = a5_unwrap(call("POST", "/ob/bank-deposits", {
        "depositAccountId": bank["id"], "depositDate": d,
        "items": [{"type": "payment_received", "id": p} for p in (p300, p150, p200)] +
                 [{"type": "sale_receipt", "id": r120}]}, auth))
    check("A5 redeposit after void", near(float(a4_get(dep2, "total")), 770.0) and
          near(a5_balance(bank["id"]) - bank_before, 770.0))
    rec = a5_recon("all deposited")
    check("A5 undeposited funds empty once all deposited", near(float(a4_get(rec, "ledger_balance")), 0.0))

    cr = a5_unwrap(call("GET", f"/ob/customers/{c5}/credits", auth=auth))
    check("A5 unapplied credit = overpayment 50 + prepayment 200", near(float(a4_get(cr, "total")), 250.0),
          str(a4_get(cr, "total")))
    aging = lambda: call("GET", f"/reports/receivable-aging-summary?asDate={d}",
                         auth=auth)["data"]["total"]["total"]["amount"]
    ar_acct = next(a["id"] for a in accts if a.get("account_type") == "accounts-receivable")
    inv_c = a4_invoice(c5, 500)
    ar_ledger_before, aging_before = a5_balance(ar_acct), aging()
    applied = a5_unwrap(call("POST", "/ob/customer-credits/apply",
                             {"paymentReceivedId": p200, "entries": [{"invoiceId": a4_get(inv_c, "id"),
                                                                      "amount": 200}]}, auth))
    check("A5 applying credit leaves the A/R ledger unchanged", near(a5_balance(ar_acct), ar_ledger_before),
          f"before={ar_ledger_before} after={a5_balance(ar_acct)}")
    check("A5 applying credit leaves the A/R aging total unchanged (it counts open credits)", near(aging(), aging_before),
          f"before={aging_before} after={aging()}")
    inv_c2 = call("GET", f"/sale-invoices/{a4_get(inv_c, 'id')}", auth=auth)
    check("A5 applied credit reduces invoice due", near(float(a4_get(inv_c2, "due_amount") or 0), 300.0),
          str(a4_get(inv_c2, "due_amount")))
    cr2 = a5_unwrap(call("GET", f"/ob/customers/{c5}/credits", auth=auth))
    check("A5 credit remaining after apply", near(float(a4_get(cr2, "total")), 50.0) and
          near(float(a4_get(applied, "remaining")), 0.0))
    a4_expect_error("A5 cannot apply more than unapplied", "CREDIT_EXCEEDS_UNAPPLIED", "POST",
                    "/ob/customer-credits/apply", {"paymentReceivedId": p150,
                                                   "entries": [{"invoiceId": a4_get(inv_c, "id"), "amount": 50.01}]})
    # Review repro: P2 = 150 (100 on inv_b, 50 unapplied); new invoice with 20 due.
    inv_d = a4_invoice(c5, 20)
    a4_expect_error("A5 apply cannot over-apply an invoice", "CREDIT_EXCEEDS_INVOICE_DUE", "POST",
                    "/ob/customer-credits/apply", {"paymentReceivedId": p150,
                                                   "entries": [{"invoiceId": a4_get(inv_d, "id"), "amount": 50}]})
    a4_expect_error("A5 engine edit cannot over-apply an invoice", "INVALID_PAYMENT_AMOUNT", "PUT",
                    f"/payments-received/{p150}",
                    {"customerId": c5, "paymentDate": d, "depositAccountId": uf_id, "paymentReceiveNo": "A5-P2",
                     "amount": 150, "entries": [{"invoiceId": a4_get(inv_b, "id"), "paymentAmount": 100},
                                                {"invoiceId": a4_get(inv_d, "id"), "paymentAmount": 50}]})
    inv_d2 = call("GET", f"/sale-invoices/{a4_get(inv_d, 'id')}", auth=auth)
    check("A5 over-applied invoice untouched", near(float(a4_get(inv_d2, "due_amount") or 0), 20.0),
          str(a4_get(inv_d2, "due_amount")))
    ok = a5_unwrap(call("POST", "/ob/customer-credits/apply",
                        {"paymentReceivedId": p150, "entries": [{"invoiceId": a4_get(inv_d, "id"), "amount": 20}]},
                        auth))
    inv_d3 = call("GET", f"/sale-invoices/{a4_get(inv_d, 'id')}", auth=auth)
    check("A5 apply up to the due amount pays the invoice", near(float(a4_get(inv_d3, "due_amount") or 0), 0.0) and
          near(float(a4_get(ok, "remaining")), 30.0), f"due={a4_get(inv_d3, 'due_amount')} rem={a4_get(ok, 'remaining')}")
    rec = a5_recon("after credit applied to a deposited payment")
    tb4 = call("GET", "/reports/trial-balance-sheet" + q, auth=auth)["data"]["total"]
    check("A5 trial balance balances at end", near(tb4["debit"], tb4["credit"]))
    bs4 = call("GET", "/reports/balance-sheet" + q, auth=auth)["data"]
    check("A5 balance sheet balances at end", near(row_total(bs4, "ASSETS"), row_total(bs4, "LIABILITY_EQUITY")))


a5_checks()
# --- end A5 ---

# --- A2 --- Class and Location dimensions (docs/evenbooks/design/a2-class-location.md) -----------------------
# Runs after the other checks and compares only tagged amounts, so earlier totals are untouched.
def a2_id(res):
    return a4_get(res, "id")


def a2_tags(*options):
    return [{"categoryId": o["category_id"], "optionId": o["id"]} for o in options]


def a2_line(rate, *options, **extra):
    return {"index": 1, "itemId": item_id, "rate": rate, "quantity": 1, "trackingCategories": a2_tags(*options),
            **extra}


def a2_pl(query):
    rows = call("GET", "/reports/profit-loss-sheet" + q + query, auth=auth)["data"]
    return {k: row_total(rows, k) or 0 for k in ("INCOME", "COST_OF_SALES", "EXPENSES", "NET_INCOME")}


def a2_checks():
    st = call("PUT", "/ob/dimensions/settings", {"trackClasses": True, "trackLocations": True}, auth)
    check("A2 enabling classes and locations creates both categories and the feature flag",
          a4_get(st, "class_category_id") and a4_get(st, "location_category_id") and
          a4_get(st, "tracking_categories_enabled") is True, json.dumps(st)[:200])
    mk = lambda path, name: call("POST", path, {"name": name}, auth)
    events, retail = mk("/ob/classes", "Events"), mk("/ob/classes", "Retail")
    north, south = mk("/ob/locations", "North"), mk("/ob/locations", "South")
    a4_expect_error("A2 duplicate class name rejected", "DIMENSION_OPTION_NAME_EXISTS", "POST", "/ob/classes",
                    {"name": "Events"})

    # Invoice: Location North on every line, Class per line.
    inv = call("POST", "/sale-invoices", {"customerId": cust_id, "invoiceDate": d, "dueDate": d, "delivered": True,
                                          "entries": [a2_line(300, events, north),
                                                      {**a2_line(200, retail, north), "index": 2}]}, auth)
    got = call("GET", f"/sale-invoices/{a2_id(inv)}", auth=auth)
    entries = a4_get(got, "entries") or []
    stored = sorted((t.get("category_id"), t.get("option_id")) for t in (entries[0].get("tracking_categories") or []))
    check("A2 invoice line keeps its class and location (not dropped)",
          stored == sorted([(events["category_id"], events["id"]), (north["category_id"], north["id"])]), str(stored))
    a4_expect_error("A2 one location per transaction", "LOCATION_PER_TRANSACTION", "POST", "/sale-invoices",
                    {"customerId": cust_id, "invoiceDate": d, "dueDate": d, "delivered": True,
                     "entries": [a2_line(1, north), {**a2_line(1, south), "index": 2}]})
    a4_expect_error("A2 option from another category rejected", "TRACKING_CATEGORY_OPTION_MISMATCH", "POST",
                    "/sale-invoices", {"customerId": cust_id, "invoiceDate": d, "dueDate": d, "delivered": True,
                                       "entries": [{**a2_line(1), "trackingCategories": [
                                           {"categoryId": events["category_id"], "optionId": north["id"]}]}]})

    call("POST", "/sale-receipts", {"customerId": cust_id, "receiptDate": d, "depositAccountId": bank["id"],
                                    "receiptNumber": "A2-SR-1", "closed": True,
                                    "entries": [a2_line(70, retail, north)]}, auth)
    call("POST", "/credit-notes", {"customerId": cust_id, "creditNoteDate": d, "creditNoteNumber": "A2-CN-1", "open": True,
                                   "entries": [a2_line(20, events, north)]}, auth)
    call("POST", "/bills", {"vendorId": vend_id, "billDate": d, "dueDate": d, "billNumber": "A2-B-1", "open": True,
                            "entries": [a2_line(100, events, south)]}, auth)
    call("POST", "/vendor-credits", {"vendorId": vend_id, "vendorCreditDate": d, "vendorCreditNumber": "A2-VC-1",
                                     "open": True,
                                     "entries": [a2_line(10, events, south)]}, auth)
    call("POST", "/expenses", {"paymentDate": d, "paymentAccountId": bank["id"], "publish": True,
                               "categories": [{"index": 1, "expenseAccountId": acct("Rent"), "amount": 50,
                                               "trackingCategories": a2_tags(events, south)}]}, auth)

    # Hand-calculated: Events = income 300 - 20 credit note; COGS 100 bill - 10 vendor credit; Rent 50.
    expect = {"Events": (280, 90, 50, 140), "Retail": (270, 0, 0, 270)}
    for name, opt in (("Events", events), ("Retail", retail)):
        got = a2_pl(f"&class_ids[]={opt['id']}")
        want = dict(zip(("INCOME", "COST_OF_SALES", "EXPENSES", "NET_INCOME"), expect[name]))
        check(f"A2 P&L filtered by class {name}", all(near(got[k], want[k]) for k in want), f"got {got} want {want}")
    north_pl = a2_pl(f"&location_ids[]={north['id']}")
    check("A2 P&L filtered by location North = invoice + receipt - credit note", near(north_pl["INCOME"], 550),
          str(north_pl))
    a4_expect_error("A2 unknown class id is rejected, not ignored", "TRACKING_OPTION_NOT_FOUND", "GET",
                    "/reports/profit-loss-sheet" + q + "&class_ids[]=999999")
    a4_expect_error("A2 known + unknown ids are rejected, not reduced", "TRACKING_OPTION_NOT_FOUND", "GET",
                    "/reports/profit-loss-sheet" + q + f"&class_ids[]={events['id']}&class_ids[]=999999")
    both = a2_pl(f"&class_ids[]={events['id']}&location_ids[]={south['id']}")
    check("A2 class AND location filter", near(both["NET_INCOME"], -140), str(both))

    full = a2_pl("")
    by_class = call("GET", f"/ob/reports/profit-loss-by-dimension{q}&dimension=class", auth=auth)
    cols = [c["key"] for c in by_class["columns"]]
    sums_ok = all(near(sum(r["values"][k] for k in cols if k != "total"), r["values"]["total"])
                  for r in by_class["rows"])
    check("A2 P&L by Class: option columns + Not specified = Total on every row", sums_ok and len(by_class["rows"]) > 0,
          f"cols={cols}")
    net = next(r for r in by_class["rows"] if r["id"] == "NET_INCOME")["values"]
    check("A2 P&L by Class: Total column = unfiltered P&L", near(net["total"], full["NET_INCOME"]),
          f"{net['total']} vs {full['NET_INCOME']}")
    check("A2 P&L by Class: Events column", near(net[f"option_{events['id']}"], 140), str(net))
    by_loc = call("GET", f"/ob/reports/profit-loss-by-dimension{q}&dimension=location", auth=auth)
    check("A2 P&L by Location titled with the location label", by_loc["title"] == "Profit and Loss by Location",
          by_loc["title"])

    tb_north = call("GET", f"/reports/trial-balance-sheet{q}&location_ids[]={north['id']}", auth=auth)["data"]["total"]
    check("A2 trial balance filtered by location balances (A/R carries the location)",
          near(tb_north["debit"], tb_north["credit"]) and tb_north["debit"] > 0, str(tb_north))
    bs_north = call("GET", f"/reports/balance-sheet{q}&location_ids[]={north['id']}", auth=auth)["data"]
    check("A2 balance sheet filtered by location balances",
          near(row_total(bs_north, "ASSETS"), row_total(bs_north, "LIABILITY_EQUITY")) and
          near(row_total(bs_north, "ASSETS"), 550), f"assets={row_total(bs_north, 'ASSETS')}")
    gl = call("GET", f"/reports/general-ledger{q}&class_ids[]={retail['id']}", auth=auth)
    check("A2 general ledger filtered by class returns rows", "data" in gl and len(gl["data"]) > 0)
    ar_n = call("GET", f"/reports/receivable-aging-summary?asDate={d}&location_ids[]={north['id']}",
                auth=auth)["data"]["total"]["total"]["amount"]
    check("A2 A/R aging filtered by location = tagged invoice 500 - tagged credit note 20", near(ar_n, 480), f"got {ar_n}")
    ap_s = call("GET", f"/reports/payable-aging-summary?asDate={d}&location_ids[]={south['id']}",
                auth=auth)["data"]["total"]["total"]["amount"]
    check("A2 A/P aging filtered by location = tagged bill 100 - tagged vendor credit 10", near(ap_s, 90), f"got {ap_s}")

    call("PUT", "/ob/dimensions/settings", {"trackClasses": False}, auth)
    a4_expect_error("A2 class tracking off: new class tags rejected", "INACTIVE_TRACKING_CATEGORY", "POST",
                    "/sale-invoices", {"customerId": cust_id, "invoiceDate": d, "dueDate": d, "delivered": True,
                                       "entries": [a2_line(1, events)]})
    again = a2_pl(f"&class_ids[]={events['id']}")
    check("A2 class tracking off keeps history in reports", near(again["NET_INCOME"], 140), str(again))

    tb3 = call("GET", "/reports/trial-balance-sheet" + q, auth=auth)["data"]["total"]
    check("A2 trial balance still balances", near(tb3["debit"], tb3["credit"]),
          f"debit={tb3['debit']} credit={tb3['credit']}")


a2_checks()
# --- end A2 ---

# --- A6 --- Platform: global search, external ids, upsert-by-external-id, Idempotency-Key -------------------
def a6_call(method, path, body=None, headers=None):
    """Like call(), plus extra headers. Returns (status, json)."""
    h = {"content-type": "application/json", "accept": "application/json",
         "authorization": f"Bearer {auth['token']}", "organization-id": str(auth["org"]), **(headers or {})}
    req = urllib.request.Request(API + path, method=method, headers=h,
                                 data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            txt = r.read().decode()
            return r.status, (json.loads(txt) if txt else {})
    except urllib.error.HTTPError as e:
        txt = e.read().decode()
        try:
            return e.code, json.loads(txt)
        except ValueError:
            return e.code, {"raw": txt[:300]}


def a6_list(resp, *keys):
    for k in keys:
        if isinstance(resp, dict) and isinstance(resp.get(k), list):
            return resp[k]
    return resp if isinstance(resp, list) else []


def a6_count_customers(name):
    res = call("GET", "/customers?page_size=500", auth=auth)
    return sum(1 for c in a6_list(res, "customers", "data") if a4_get(c, "display_name") == name)


def a6_ar():
    res = call("GET", f"/reports/receivable-aging-summary?asDate={d}", auth=auth)
    return res["data"]["total"]["total"]["amount"]


def a6_search(qs):
    st, res = a6_call("GET", "/search?" + qs)
    return st, res, res.get("results", []) if isinstance(res, dict) else []


def a6_checks():
    from urllib.parse import quote
    tag = secrets.token_hex(3)

    # Search
    st, res, hits = a6_search("q=INV-1001")
    top = hits[0] if hits else {}
    check("A6 search finds invoice by number (top hit)", st == 200 and top.get("type") == "invoice"
          and top.get("id") == inv1_id and top.get("matched_on") == "number", str(top)[:160])
    st, res, hits = a6_search("q=" + quote("$1,800.00") + "&types=invoice")
    check("A6 search finds invoice by amount", any(h.get("id") == inv1_id for h in hits), f"{len(hits)} hits")
    st, res, hits = a6_search("q=smith&types=customer,vendor")
    check("A6 search finds customer by name", any(h.get("type") == "customer" and h.get("id") == cust_id
                                                    for h in hits), str(hits)[:160])
    check("A6 search honours types filter", all(h.get("type") in ("customer", "vendor") for h in hits))
    st, res, hits = a6_search("q=Tent&types=bill")
    check("A6 search finds bill by vendor name", any(h.get("type") == "bill" for h in hits), str(hits)[:160])
    st, res, hits = a6_search("q=770&types=bank_deposit")
    check("A6 search finds A5 bank deposit by amount", any(h.get("type") == "bank_deposit" for h in hits),
          str(hits)[:160])
    st, res, hits = a6_search("q=DEP-A5&types=bank_deposit")
    check("A6 search hides deleted bank deposits", st == 200 and not hits, str(hits)[:160])
    st, res, hits = a6_search("q=%25")
    check("A6 search treats LIKE wildcards literally", st == 200 and not hits, f"{len(hits)} hits")
    st, res, _ = a6_search("q=x&types=widget")
    check("A6 search rejects unknown type", st == 400 and "SEARCH_TYPE_UNKNOWN" in json.dumps(res), str(res)[:160])
    st, res, _ = a6_search("q=%20%20")
    check("A6 search rejects empty query", st == 400, str(res)[:160])

    # Upsert customer twice -> one record, second call edits it
    name = f"Harbor Lights {tag}"
    key = f"source=shop&external_id=C-{tag}"
    st1, c1 = a6_call("PUT", f"/integrations/customers/upsert?{key}",
                      {"customerType": "business", "displayName": name, "currencyCode": "USD"})
    st2, c2 = a6_call("PUT", f"/integrations/customers/upsert?{key}",
                      {"customerType": "business", "displayName": name, "currencyCode": "USD",
                       "companyName": "Harbor Lights Events"})
    up_cust = c1.get("id")
    check("A6 customer upsert creates then edits the same record",
          st1 == 200 and st2 == 200 and c1.get("created") is True and c2.get("created") is False
          and c2.get("id") == up_cust, f"{st1} {c1} / {st2} {c2}"[:200])
    check("A6 customer upsert twice yields one customer", a6_count_customers(name) == 1)
    got = call("GET", f"/customers/{up_cust}", auth=auth)
    check("A6 customer upsert applied the edit", a4_get(got, "company_name") == "Harbor Lights Events",
          str(a4_get(got, "company_name")))

    # Burst upserts of one key (more requests than the 7-connection tenant pool) -> one customer, no 504.
    # A retryable 409 EXTERNAL_ID_PENDING is allowed and retried, as an integration client would.
    import threading

    def a6_upsert_retrying(path, body):
        for _ in range(5):
            st, r = a6_call("PUT", path, body)
            if not (st == 409 and "EXTERNAL_ID_PENDING" in json.dumps(r)):
                return st, r
            time.sleep(1)
        return st, r

    def a6_burst(n, label, distinct=False):
        out = []
        def one(i):
            ext = f"{label}-{tag}-{i}" if distinct else f"{label}-{tag}"
            name = f"Burst {label} {tag} {i}" if distinct else f"Burst {label} {tag}"
            out.append(a6_upsert_retrying(f"/integrations/customers/upsert?source=shop&external_id={ext}",
                                          {"customerType": "business", "displayName": name,
                                           "currencyCode": "USD", "note": f"n{i}"}))
        threads = [threading.Thread(target=one, args=(i,)) for i in range(n)]
        [t.start() for t in threads]
        [t.join() for t in threads]
        return out

    for rnd in range(1, 4):
        for n in (10, 20):
            label = f"R{rnd}N{n}"
            out = a6_burst(n, label)
            ids = {r.get("id") for st, r in out if st == 200}
            check(f"A6 burst {n} parallel upserts of one key, round {rnd}: one customer, all 200",
                  all(st == 200 for st, _ in out) and len(ids) == 1
                  and a6_count_customers(f"Burst {label} {tag}") == 1
                  and sum(1 for _, r in out if r.get("created") is True) == 1,
                  f"statuses={sorted(st for st, _ in out)} ids={ids}")
    out = a6_burst(10, "D", distinct=True)
    check("A6 10 parallel upserts of distinct keys (concurrent NULL claims) give 10 records",
          all(st == 200 and r.get("created") is True for st, r in out)
          and len({r.get("id") for _, r in out}) == 10, f"statuses={sorted(st for st, _ in out)}")

    # Lookup / list / set / taken / delete
    st, lk = a6_call("GET", f"/integrations/external-ids/lookup?entity_type=customer&{key}")
    check("A6 external id lookup returns the record", st == 200 and lk.get("entity_id") == up_cust, str(lk)[:160])
    st, lk = a6_call("GET", "/integrations/external-ids/lookup?entity_type=customer&source=shop&external_id=nope")
    check("A6 unknown external id is 404", st == 404 and "EXTERNAL_ID_NOT_FOUND" in json.dumps(lk), str(lk)[:120])
    st, sv = a6_call("PUT", "/integrations/external-ids", {"entity_type": "vendor", "entity_id": vend_id,
                                                           "source": "erp", "external_id": f"V-{tag}"})
    st2, sv2 = a6_call("PUT", "/integrations/external-ids", {"entity_type": "vendor", "entity_id": vend_id,
                                                             "source": "erp", "external_id": f"V-{tag}"})
    check("A6 set external id is idempotent", st == 200 and st2 == 200 and sv.get("id") == sv2.get("id"),
          f"{sv} {sv2}"[:160])
    st, taken = a6_call("PUT", "/integrations/external-ids", {"entity_type": "customer", "entity_id": cust_id,
                                                              "source": "shop", "external_id": f"C-{tag}"})
    check("A6 external id cannot link two records", st == 400 and "EXTERNAL_ID_TAKEN" in json.dumps(taken),
          str(taken)[:160])
    st, nf = a6_call("PUT", "/integrations/external-ids", {"entity_type": "vendor", "entity_id": 999999,
                                                           "source": "erp", "external_id": "x"})
    check("A6 set external id on a missing record is 404", st == 404, str(nf)[:120])
    st, lst = a6_call("GET", f"/integrations/external-ids?entity_type=vendor&entity_id={vend_id}")
    check("A6 list external ids of a record", st == 200 and len(a6_list(lst, "data")) == 1, str(lst)[:160])
    st, _ = a6_call("DELETE", f"/integrations/external-ids/{sv.get('id')}")
    st2, _ = a6_call("GET", f"/integrations/external-ids/lookup?entity_type=vendor&source=erp&external_id=V-{tag}")
    check("A6 delete external id link", st == 200 and st2 == 404, f"{st} {st2}")

    # Upsert invoice twice: GL reflects only the edit; Idempotency-Key replay posts nothing
    ar0 = a6_ar()
    inv_key = f"source=shop&external_id=INV-{tag}"
    body = {"customerId": up_cust, "invoiceDate": d, "dueDate": d, "delivered": True, "invoiceNo": f"SHOP-{tag}",
            "entries": [{"index": 1, "itemId": item_id, "rate": 100, "quantity": 1}]}
    idem = {"Idempotency-Key": f"a6-inv-{tag}"}
    st1, i1 = a6_call("PUT", f"/integrations/invoices/upsert?{inv_key}", body, idem)
    st1b, i1b = a6_call("PUT", f"/integrations/invoices/upsert?{inv_key}", body, idem)
    ar1 = a6_ar()
    check("A6 repeated invoice upsert edits the same invoice (Idempotency-Key ignored on upserts)",
          st1 == 200 and st1b == 200 and i1.get("id") == i1b.get("id") and i1.get("created") is True
          and i1b.get("created") is False, f"{i1} / {i1b}"[:200])
    check("A6 repeated upsert does not double-post", near(ar1 - ar0, 100), f"A/R delta {ar1 - ar0}")
    body2 = {**body, "entries": [{"index": 1, "itemId": item_id, "rate": 100, "quantity": 2}]}
    st2, i2 = a6_call("PUT", f"/integrations/invoices/upsert?{inv_key}", body2)
    ar2 = a6_ar()
    inv = call("GET", f"/sale-invoices/{i1.get('id')}", auth=auth)
    check("A6 invoice upsert edits the same invoice", st2 == 200 and i2.get("id") == i1.get("id")
          and i2.get("created") is False and near(float(a4_get(inv, "total") or 0), 200), f"{i2} total={a4_get(inv, 'total')}"[:200])
    check("A6 invoice upsert twice: A/R moves by the final total only", near(ar2 - ar0, 200), f"A/R delta {ar2 - ar0}")
    st, same = a6_call("PUT", f"/integrations/invoices/upsert?{inv_key}", body2, idem)
    check("A6 upsert with a reused Idempotency-Key still upserts (header ignored)",
          st == 200 and same.get("id") == i1.get("id") and near(a6_ar() - ar0, 200), str(same)[:120])

    # External ids are case-sensitive (utf8_bin): ids differing only by case are two records
    lo, hi = f"abcDE{tag}", f"ABCde{tag}"
    case_out = [a6_call("PUT", f"/integrations/customers/upsert?source=crm&external_id={x}",
                        {"customerType": "business", "displayName": f"Case {x}", "currencyCode": "USD"})
                for x in (lo, hi)]
    check("A6 external ids differing only by case yield two records",
          all(st == 200 and r.get("created") is True for st, r in case_out)
          and case_out[0][1].get("id") != case_out[1][1].get("id"), str(case_out)[:200])
    st, lk = a6_call("GET", f"/integrations/external-ids/lookup?entity_type=customer&source=crm&external_id={hi}")
    check("A6 case-sensitive lookup returns the matching record",
          st == 200 and lk.get("entity_id") == case_out[1][1].get("id"), str(lk)[:120])

    # Idempotency-Key on engine create routes
    cname = f"Idem Co {tag}"
    ik = {"Idempotency-Key": f"a6-cust-{tag}"}
    cb = {"customerType": "business", "displayName": cname, "currencyCode": "USD"}
    s1, r1 = a6_call("POST", "/customers", cb, ik)
    s2, r2 = a6_call("POST", "/customers", cb, ik)
    check("A6 POST /customers honours Idempotency-Key", s1 == s2 and r1.get("id") == r2.get("id")
          and a6_count_customers(cname) == 1, f"{s1} {s2} {r1.get('id')} {r2.get('id')}")
    s3, _ = a6_call("POST", "/customers", {**cb, "displayName": cname + " 2"}, ik)
    check("A6 POST /customers key reuse with new body is 409", s3 == 409, str(s3))
    for path, body in (("/vendors", {"displayName": f"Idem Vendor {tag}", "currencyCode": "USD"}),
                       ("/items", {"name": f"Idem Item {tag}", "type": "service", "sellable": True,
                                   "sellPrice": 10, "sellAccountId": acct("Sales of Product Income")}),
                       ("/sale-estimates", {"customerId": cust_id, "estimateDate": d, "expirationDate": d,
                                            "entries": [{"index": 1, "itemId": item_id, "rate": 5, "quantity": 1}]})):
        k = {"Idempotency-Key": f"a6{path.replace('/', '-')}-{tag}"}
        s1, r1 = a6_call("POST", path, body, k)
        s2, r2 = a6_call("POST", path, body, k)
        rid = lambda r: r.get("id") or (r.get("data") or {}).get("id")
        check(f"A6 POST {path} honours Idempotency-Key", s1 in (200, 201) and s1 == s2 and rid(r1) == rid(r2),
              f"{s1} {s2} {rid(r1)} {rid(r2)}")

    # Deleting a record removes its external ids
    st, it = a6_call("PUT", f"/integrations/items/upsert?source=shop&external_id=I-{tag}",
                     {"name": f"Upsert Item {tag}", "type": "service", "sellable": True, "sellPrice": 12,
                      "sellAccountId": acct("Sales of Product Income")})
    a6_call("DELETE", f"/items/{it.get('id')}")
    st2, _ = a6_call("GET", f"/integrations/external-ids/lookup?entity_type=item&source=shop&external_id=I-{tag}")
    check("A6 deleted record loses its external id", st == 200 and it.get("created") is True and st2 == 404,
          f"{st} {it} {st2}"[:160])

    tb3 = call("GET", "/reports/trial-balance-sheet" + q, auth=auth)["data"]["total"]
    check("A6 trial balance still balances", near(tb3["debit"], tb3["credit"]),
          f"debit={tb3['debit']} credit={tb3['credit']}")


a6_checks()
# --- end A6 ---


# --- A1 --- Void and reversal, closing date with password override (docs/evenbooks/design/a1-void-and-closing-date.md)
def a1_call(method, path, body=None, headers=None):
    """Like call(), with extra headers, returning (status, json) instead of raising on 4xx."""
    h = {"content-type": "application/json", "accept": "application/json",
         "authorization": f"Bearer {auth['token']}", "organization-id": str(auth["org"])}
    h.update(headers or {})
    req = urllib.request.Request(API + path, method=method, headers=h,
                                 data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            txt = r.read().decode()
            return r.status, (json.loads(txt) if txt else {})
    except urllib.error.HTTPError as e:
        txt = e.read().decode()
        try:
            return e.code, json.loads(txt)
        except ValueError:
            return e.code, {"raw": txt[:600]}


def a1_error_type(resp):
    errs = resp.get("errors") or []
    return errs[0].get("type") if errs else None


def a1_books(tag):
    """Re-reads the core tie-out figures after an A1 action."""
    tb = save(f"a1_{tag}_trial_balance", call("GET", "/reports/trial-balance-sheet" + q, auth=auth))["data"]["total"]
    ar = call("GET", f"/reports/receivable-aging-summary?asDate={d}", auth=auth)["data"]["total"]["total"]["amount"]
    pl = call("GET", "/reports/profit-loss-sheet" + q, auth=auth)["data"]
    bs = call("GET", "/reports/balance-sheet" + q, auth=auth)["data"]
    return {"tb_ok": near(tb["debit"], tb["credit"]), "ar": ar, "income": row_total(pl, "INCOME"),
            "net_income": row_total(pl, "NET_INCOME"), "assets": row_total(bs, "ASSETS"),
            "le": row_total(bs, "LIABILITY_EQUITY")}


def a1_check_void_invoice():
    inv2_id = inv2.get("id") or inv2.get("data", {}).get("id")
    st, r = a1_call("DELETE", f"/sale-invoices/{inv2_id}")
    check("A1: deleting a posted invoice is refused", st == 400 and a1_error_type(r) == "POSTED_DOCUMENT_CANNOT_BE_DELETED",
          f"status={st} type={a1_error_type(r)}")
    st, r = a1_call("POST", f"/sale-invoices/{inv2_id}/void", {"reason": "Entered twice"})
    check("A1: void posted invoice", st == 200 and r.get("data", {}).get("reversed_entries", 0) >= 2,
          f"status={st} body={str(r)[:200]}")
    b = a1_books("void_invoice")
    # INV-1002 = 3 x 45.10 = 135.30 leaves income, A/R and assets; equity drops by the same amount.
    check("A1: after invoice void, trial balance balances", b["tb_ok"])
    check("A1: after invoice void, income drops by 135.30", near(b["income"], a1_base["income"] - 135.30), f"got {b['income']}")
    check("A1: after invoice void, A/R drops by 135.30", near(b["ar"], a1_base["ar"] - 135.30), f"got {b['ar']}")
    check("A1: after invoice void, assets == L+E", near(b["assets"], b["le"]) and near(b["assets"], a1_base["assets"] - 135.30),
          f"assets={b['assets']} L+E={b['le']}")
    inv = call("GET", f"/sale-invoices/{inv2_id}", auth=auth)
    inv = inv.get("data", inv)
    total = inv.get("total") if inv.get("total") is not None else inv.get("balance")
    check("A1: voided invoice is kept with zero amount", inv.get("id") == inv2_id and near(float(total or 0), 0),
          f"total={total}")
    st, r = a1_call("GET", f"/sale-invoices/{inv2_id}/void")
    check("A1: void record readable", st == 200 and r.get("data", {}).get("document_type") == "SaleInvoice", f"status={st}")
    st, r = a1_call("POST", f"/sale-invoices/{inv2_id}/void", {})
    check("A1: voiding twice is refused", st == 400 and a1_error_type(r) == "DOCUMENT_ALREADY_VOIDED", f"type={a1_error_type(r)}")
    st, r = a1_call("PUT", f"/sale-invoices/{inv2_id}", {"customerId": cust_id})
    check("A1: editing a voided invoice is refused", st == 400 and a1_error_type(r) == "DOCUMENT_VOIDED",
          f"status={st} type={a1_error_type(r)}")
    return inv2_id


def a1_check_void_payment():
    payments = call("GET", "/payments-received", auth=auth)
    rows = payments.get("payment_receives") or payments.get("data") or []
    pr = next(p for p in rows if p.get("payment_receive_no") == "PR-1")
    st, r = a1_call("POST", f"/payments-received/{pr['id']}/void", {"reason": "Bounced"})
    check("A1: void payment received", st == 200, f"status={st} body={str(r)[:200]}")
    b = a1_books("void_payment")
    # The payment unapplies: INV-1001 (1,800) is fully open again (A/R +1,000); the bank loses the 1,000.
    check("A1: after payment void, A/R reopens to 1,800", near(b["ar"], a1_base["ar"] - 135.30 + 1000.00), f"got {b['ar']}")
    check("A1: after payment void, income unchanged", near(b["income"], a1_base["income"] - 135.30), f"got {b['income']}")
    check("A1: after payment void, assets == L+E", b["tb_ok"] and near(b["assets"], b["le"]),
          f"assets={b['assets']} L+E={b['le']}")
    inv = call("GET", f"/sale-invoices/{inv1_id}", auth=auth)
    inv = inv.get("data", inv)
    check("A1: invoice payment amount back to 0", near(float(inv.get("payment_amount") or 0), 0),
          f"payment_amount={inv.get('payment_amount')}")


def a1_check_closing_date():
    pw = "Close-" + secrets.token_urlsafe(8)
    st, r = a1_call("PUT", "/closing-date", {"closing_date": d, "mode": "password", "password": pw})
    check("A1: set closing date (password mode)", st == 200 and r.get("data", {}).get("closing_date") == d,
          f"status={st} body={str(r)[:200]}")
    exp = {"referenceNo": "EXP-LOCK", "paymentDate": d, "paymentAccountId": bank["id"], "publish": True,
           "categories": [{"index": 1, "expenseAccountId": acct("Rent"), "amount": 10}]}
    st, r = a1_call("POST", "/expenses", exp)
    check("A1: write in closed period needs the password", st == 400 and a1_error_type(r) == "CLOSING_DATE_PASSWORD_REQUIRED",
          f"status={st} type={a1_error_type(r)}")
    st, r = a1_call("POST", "/expenses", exp, {"x-closing-date-password": "wrong-password"})
    check("A1: wrong closing date password is refused", st == 403 and a1_error_type(r) == "CLOSING_DATE_PASSWORD_INVALID",
          f"status={st} type={a1_error_type(r)}")
    st, r = a1_call("POST", "/expenses", exp, {"x-closing-date-password": pw})
    exp_id = r.get("id") or r.get("data", {}).get("id")
    check("A1: write in closed period succeeds with the password", st in (200, 201) and exp_id, f"status={st}")
    st, r = a1_call("POST", f"/expenses/{exp_id}/void", {})
    check("A1: void in closed period needs the password", st == 400 and a1_error_type(r) == "CLOSING_DATE_PASSWORD_REQUIRED",
          f"status={st} type={a1_error_type(r)}")
    st, r = a1_call("POST", f"/expenses/{exp_id}/void", {}, {"x-closing-date-password": pw})
    check("A1: void in closed period succeeds with the password", st == 200, f"status={st} body={str(r)[:200]}")
    st, r = a1_call("DELETE", "/closing-date")
    check("A1: clear closing date", st == 200 and r.get("data", {}).get("closing_date") is None, f"status={st}")
    b = a1_books("closing")
    check("A1: voided backdated expense leaves the books unchanged", b["tb_ok"] and near(b["net_income"], a1_base["net_income"] - 135.30),
          f"net_income={b['net_income']}")


def a1_audit_rows(subject):
    st, r = a1_call("GET", f"/audit-logs?subject={subject}&page=1&page_size=100")
    rows = r.get("data") or r.get("audit_logs") or r.get("logs") or []
    if isinstance(rows, dict):
        rows = rows.get("data") or []
    return st, rows


def a1_action(row):
    """The API returns the translated label (e.g. "Closing date set"); map it back to the key."""
    a = (row.get("action") or "").replace("audit_log.action.", "")
    return a.strip().lower().replace(" ", "_")


def a1_check_audit_log(inv2_id):
    st, rows = a1_audit_rows("SaleInvoice")
    actions = {(a1_action(x), x.get("subject_id")) for x in rows}
    check("A1: invoice void is in the audit log", ("voided", inv2_id) in actions, f"status={st}")
    st, rows = a1_audit_rows("ClosingDate")
    names = {a1_action(x) for x in rows}
    check("A1: closing-date override is in the audit log", "closing_date_override" in names,
          f"status={st} actions={sorted(n for n in names if n)}")
    check("A1: failed override attempt is in the audit log", "closing_date_override_failed" in names)
    check("A1: closing date set/cleared are in the audit log", {"closing_date_set", "closing_date_cleared"} <= names)


def a1_cogs(basis):
    pl = call("GET", f"/reports/profit-loss-sheet{q}&basis={basis}", auth=auth)["data"]
    return row_total(pl, "COST_OF_SALES") or 0


def a1_wait(fn, want, tries=30):
    got = None
    for _ in range(tries):
        got = fn()
        if near(got, want):
            break
        time.sleep(2)
    return got


def a1_check_cash_basis_payment_void():
    """Voiding a payment removes its cash-basis COGS (costable rows written with the payment)."""
    item = call("POST", "/items", {"name": "Folding table", "type": "inventory", "sellable": True, "purchasable": True,
                                   "sellPrice": 30, "costPrice": 10, "sellAccountId": acct("Sales of Product Income"),
                                   "costAccountId": acct("Cost of Goods Sold"),
                                   "inventoryAccountId": acct("Inventory Asset")}, auth)
    inv_item = item.get("id") or item.get("data", {}).get("id")
    accrual0 = a1_cogs("accrual")
    call("POST", "/bills", {"vendorId": vend_id, "billDate": d, "dueDate": d, "billNumber": "B-INV", "exchangeRate": 1,
                            "open": True, "entries": [{"index": 1, "itemId": inv_item, "rate": 10, "quantity": 10}]}, auth)
    inv = call("POST", "/sale-invoices", {"customerId": cust_id, "invoiceDate": d, "dueDate": d, "delivered": True,
                                          "invoiceNo": "INV-CASH",
                                          "entries": [{"index": 1, "itemId": inv_item, "rate": 30, "quantity": 4}]}, auth)
    inv_id = inv.get("id") or inv.get("data", {}).get("id")
    # 4 x 10 = 40 COGS once the cost job has run.
    got = a1_wait(lambda: a1_cogs("accrual"), accrual0 + 40)
    check("A1: inventory sale COGS computed (accrual +40)", near(got, accrual0 + 40), f"got {got} want {accrual0 + 40}")
    cash_before = a1_cogs("cash")
    pay = call("POST", "/payments-received", {"customerId": cust_id, "paymentDate": d, "depositAccountId": bank["id"],
                                              "paymentReceiveNo": "PR-CASH",
                                              "entries": [{"invoiceId": inv_id, "paymentAmount": 120}]}, auth)
    pay_id = pay.get("id") or pay.get("data", {}).get("id")
    cash_paid = a1_wait(lambda: a1_cogs("cash"), cash_before + 40)
    check("A1: cash-basis COGS recognised on payment (+40)", near(cash_paid, cash_before + 40),
          f"before={cash_before} after={cash_paid}")
    st, r = a1_call("POST", f"/payments-received/{pay_id}/void", {"reason": "Bounced"})
    check("A1: void inventory invoice payment", st == 200, f"status={st} body={str(r)[:200]}")
    cash_after = a1_cogs("cash")
    check("A1: cash-basis COGS back to its pre-payment value after the void", near(cash_after, cash_before),
          f"before={cash_before} after_void={cash_after}")
    tbv = call("GET", "/reports/trial-balance-sheet" + q, auth=auth)["data"]["total"]
    check("A1: trial balance balances after the payment void", near(tbv["debit"], tbv["credit"]))


# Baseline after earlier sections (e.g. A3) so A1 checks are relative to it.
a1_base = a1_books("a1_start")
a1_inv2_id = a1_check_void_invoice()
a1_check_void_payment()
a1_check_closing_date()
a1_check_audit_log(a1_inv2_id)
a1_check_cash_basis_payment_void()
# --- end A1 ---


# --- B3 --- delayed charges/credits and customer statements (docs/evenbooks/design/b3-delayed-charges-statements.md)
def b3_customer_balance(customer_id, as_of):
    rep = call("GET", f"/reports/customer-balance-summary?asDate={as_of}&customersIds[]={customer_id}", auth=auth)
    rows = (rep.get("data") or {}).get("customers") or []
    row = next((r for r in rows if r.get("id") == customer_id), None)
    return float(row["total"]["amount"]) if row else 0.0


def b3_aging(customer_id, as_of):
    rep = call("GET", f"/reports/receivable-aging-summary?asDate={as_of}&customersIds[]={customer_id}", auth=auth)
    return float(rep["data"]["total"]["total"]["amount"])


def b3_tb_ok(label):
    t = call("GET", "/reports/trial-balance-sheet" + q, auth=auth)["data"]["total"]
    check(f"B3 trial balance balances ({label})", near(t["debit"], t["credit"]),
          f"debit={t['debit']} credit={t['credit']}")


def b3_delayed(kind, customer_id, lines):
    return a5_unwrap(call("POST", "/ob/delayed-transactions", {"type": kind, "customerId": customer_id,
                                                               "transactionDate": d, "lines": lines}, auth))


def b3_statement(customer_id, stype, start=None):
    qs = f"statementType={stype}&statementDate={d}&endDate={d}" + (f"&startDate={start}" if start else "")
    return call("GET", f"/ob/customers/{customer_id}/statement?{qs}", auth=auth)


def b3_checks():
    cb = call("POST", "/customers", {"customerType": "business", "displayName": "Lakeside Event Rentals",
                                     "currencyCode": "USD"}, auth)
    c3 = cb.get("id") or cb.get("data", {}).get("id")
    uf_id = a4_get(a5_unwrap(call("GET", "/ob/undeposited-funds", auth=auth)), "id")

    # Delayed charge/credit post nothing
    bal0 = b3_customer_balance(c3, d)
    tb0 = call("GET", "/reports/trial-balance-sheet" + q, auth=auth)["data"]["total"]
    ch = b3_delayed("charge", c3, [{"itemId": item_id, "quantity": 2, "rate": 50},
                                   {"itemId": item_id, "description": "Fuel surcharge", "quantity": 1, "rate": 12.5}])
    cr = b3_delayed("credit", c3, [{"itemId": item_id, "quantity": 1, "rate": 30}])
    tb1 = call("GET", "/reports/trial-balance-sheet" + q, auth=auth)["data"]["total"]
    check("B3 delayed charge/credit totals", near(float(a4_get(ch, "total")), 112.5)
          and near(float(a4_get(cr, "total")), 30.0) and a4_get(ch, "status") == "open",
          f"{a4_get(ch, 'total')} {a4_get(cr, 'total')}")
    check("B3 delayed charge/credit post nothing (TB + customer balance unchanged)",
          near(tb1["debit"], tb0["debit"]) and near(b3_customer_balance(c3, d), bal0),
          f"tb {tb0['debit']} -> {tb1['debit']}")
    a4_expect_error("B3 delayed credit rejects zero quantity", "DELAYED_LINE_INVALID", "POST",
                    "/ob/delayed-transactions", {"type": "credit", "customerId": c3, "transactionDate": d,
                                                 "lines": [{"itemId": item_id, "quantity": 0, "rate": 5}]})

    # Pull both onto an invoice: 200 + 112.50 - 30 = 282.50
    inv = a5_unwrap(call("POST", "/ob/sale-invoices", {
        "customerId": c3, "invoiceDate": d, "dueDate": d, "delivered": True, "invoiceNo": "B3-INV-1",
        "entries": [{"index": 1, "itemId": item_id, "rate": 200, "quantity": 1}],
        "delayedTransactionIds": [a4_get(ch, "id"), a4_get(cr, "id")]}, auth))
    inv_id = a4_get(inv, "id")
    invoice = call("GET", f"/sale-invoices/{inv_id}", auth=auth)
    check("B3 invoice total = own lines + charges - credits", near(float(a4_get(invoice, "total")), 282.5),
          str(a4_get(invoice, "total")))
    check("B3 customer A/R up by the invoice total", near(b3_customer_balance(c3, d) - bal0, 282.5))
    chk = a5_unwrap(call("GET", f"/ob/delayed-transactions/{a4_get(ch, 'id')}", auth=auth))
    crk = a5_unwrap(call("GET", f"/ob/delayed-transactions/{a4_get(cr, 'id')}", auth=auth))
    check("B3 pulled delayed docs are closed and linked",
          a4_get(chk, "status") == "closed" and a4_get(chk, "invoice_id") == inv_id
          and a4_get(crk, "status") == "closed" and a4_get(crk, "invoice_id") == inv_id)
    b3_tb_ok("after invoice with delayed lines")
    a4_expect_error("B3 closed delayed charge cannot be pulled again", "DELAYED_TRANSACTION_NOT_OPEN", "POST",
                    "/ob/sale-invoices", {"customerId": c3, "invoiceDate": d, "delivered": True,
                                          "entries": [{"index": 1, "itemId": item_id, "rate": 1, "quantity": 1}],
                                          "delayedTransactionIds": [a4_get(ch, "id")]})
    a4_expect_error("B3 closed delayed charge cannot be edited", "DELAYED_TRANSACTION_CLOSED", "PUT",
                    f"/ob/delayed-transactions/{a4_get(ch, 'id')}",
                    {"type": "charge", "customerId": c3, "transactionDate": d,
                     "lines": [{"itemId": item_id, "quantity": 1, "rate": 1}]})
    big = b3_delayed("credit", c3, [{"itemId": item_id, "quantity": 1, "rate": 500}])
    a4_expect_error("B3 credits cannot exceed the invoice", "DELAYED_CREDIT_EXCEEDS_INVOICE", "POST",
                    "/ob/sale-invoices", {"customerId": c3, "invoiceDate": d, "delivered": True,
                                          "entries": [{"index": 1, "itemId": item_id, "rate": 100, "quantity": 1}],
                                          "delayedTransactionIds": [a4_get(big, "id")]})
    check("B3 failed invoice leaves the credit open",
          a4_get(a5_unwrap(call("GET", f"/ob/delayed-transactions/{a4_get(big, 'id')}", auth=auth)), "status") == "open")
    call("DELETE", f"/ob/delayed-transactions/{a4_get(big, 'id')}", auth=auth)

    # Plain engine edit dropping the credit line re-opens only the credit
    call("PUT", f"/sale-invoices/{inv_id}", {
        "customerId": c3, "invoiceDate": d, "dueDate": d, "delivered": True, "invoiceNo": "B3-INV-1",
        "entries": [{"index": 1, "itemId": item_id, "rate": 200, "quantity": 1},
                    {"index": 2, "itemId": item_id, "rate": 50, "quantity": 2},
                    {"index": 3, "itemId": item_id, "description": "Fuel surcharge", "rate": 12.5, "quantity": 1}]}, auth)
    chk = a5_unwrap(call("GET", f"/ob/delayed-transactions/{a4_get(ch, 'id')}", auth=auth))
    crk = a5_unwrap(call("GET", f"/ob/delayed-transactions/{a4_get(cr, 'id')}", auth=auth))
    check("B3 invoice edit dropping a pulled line re-opens only that delayed doc",
          a4_get(chk, "status") == "closed" and a4_get(crk, "status") == "open" and a4_get(crk, "invoice_id") is None,
          f"{a4_get(chk, 'status')} {a4_get(crk, 'status')}")

    # Void the invoice (A1 blocks deleting posted invoices): the charge re-opens, A/R back to before
    call("POST", f"/sale-invoices/{inv_id}/void", {"reason": "B3 re-open"}, auth=auth)
    opened = a5_unwrap(call("GET", f"/ob/delayed-transactions?customerId={c3}&status=open", auth=auth))
    open_ids = sorted(x["id"] for x in (opened if isinstance(opened, list) else opened.get("data", [])))
    check("B3 voiding the invoice re-opens its delayed docs",
          open_ids == sorted([a4_get(ch, "id"), a4_get(cr, "id")]), str(open_ids))
    check("B3 customer A/R back after invoice void", near(b3_customer_balance(c3, d), bal0))
    b3_tb_ok("after invoice void")

    # Statement activity: invoice via delayed docs, partial payment, unapplied (A5) payment, credit memo
    inv2 = a5_unwrap(call("POST", "/ob/sale-invoices", {
        "customerId": c3, "invoiceDate": d, "dueDate": d, "delivered": True, "invoiceNo": "B3-INV-2",
        "entries": [{"index": 1, "itemId": item_id, "rate": 300, "quantity": 1}],
        "delayedTransactionIds": [a4_get(ch, "id"), a4_get(cr, "id")]}, auth))
    inv3 = a4_invoice(c3, 80, dueDate=a4_add_days(d, -45), invoiceDate=a4_add_days(d, -60))
    a5_payment(c3, 150, [{"invoiceId": a4_get(inv2, "id"), "paymentAmount": 150}], uf_id, "B3-P1")
    a5_payment(c3, 40, [], uf_id, "B3-P2")
    call("POST", "/credit-notes", {"customerId": c3, "creditNoteDate": d, "open": True, "creditNoteNumber": "B3-CM1",
                                   "entries": [{"index": 1, "itemId": item_id, "rate": 25, "quantity": 1}]}, auth)
    # invoices 382.50 + 80 - payments 190 - credit memo 25 = 247.50
    balance = b3_customer_balance(c3, d)
    check("B3 seed: customer balance 247.50", near(balance, 247.5), str(balance))
    aging = b3_aging(c3, d)
    start = a4_add_days(d, -30)
    for stype in ("balance_forward", "transaction", "open_item"):
        st = b3_statement(c3, stype, None if stype == "open_item" else start)
        check(f"B3 {stype} statement ending balance == customer balance summary",
              near(float(st["ending_balance"]), balance), f"{st['ending_balance']} vs {balance}")
        check(f"B3 {stype} statement open items == ledger (difference 0)",
              near(float(st["reconciliation"]["difference"]), 0), str(st["reconciliation"]))
        ag = st["aging"]
        buckets = sum(float(ag[k]) for k in ("current", "days1_to30", "days31_to60", "days61_to90", "days91_plus"))
        check(f"B3 {stype} statement aging buckets + credits == A/R aging summary",
              near(buckets + float(ag["unapplied_credits"]), aging), f"{buckets} + {ag['unapplied_credits']} vs {aging}")
        check(f"B3 {stype} statement aging buckets + credits == ending balance",
              near(buckets + float(ag["unapplied_credits"]), float(st["ending_balance"])))
        if stype == "balance_forward":
            act = sum(float(line["amount"]) for line in st["lines"])
            check("B3 balance forward: opening + activity == ending",
                  near(float(st["opening_balance"]) + act, float(st["ending_balance"])),
                  f"open={st['opening_balance']} act={act}")
            check("B3 balance forward opening == customer balance before the start date",
                  near(float(st["opening_balance"]), b3_customer_balance(c3, a4_add_days(start, -1))))
        if stype == "open_item":
            credits = [x for x in st["open_items"] if float(x["open_balance"]) < 0]
            check("B3 open item lists the A5 unapplied payment and the credit memo",
                  sorted(round(float(x["open_balance"]), 2) for x in credits) == [-40.0, -25.0], str(credits))
    saved = call("POST", "/ob/statements", {"statementType": "balance_forward", "statementDate": d, "startDate": start,
                                            "endDate": d, "customerIds": [c3]}, auth)
    rec = saved["statements"][0]
    check("B3 saved statement record holds the ending balance", near(float(rec["ending_balance"]), balance))
    again = call("GET", f"/ob/statements/{rec['id']}", auth=auth)
    check("B3 saved statement recomputes to the same balance",
          near(float(again["statement"]["ending_balance"]), balance))
    req = urllib.request.Request(API + f"/ob/customers/{c3}/statement/pdf?statementType=open_item&statementDate={d}",
                                 headers={"authorization": f"Bearer {auth['token']}",
                                          "organization-id": str(auth["org"])})
    try:
        with urllib.request.urlopen(req, timeout=90) as r:
            pdf = r.read()
        check("B3 statement PDF renders", pdf[:4] == b"%PDF", f"{len(pdf)} bytes")
    except urllib.error.HTTPError as e:
        body = e.read()[:200]
        if e.code == 503 and b"PDF_RENDER_FAILED" in body:
            # No reachable Gotenberg on this stack (CI has none): reported, not counted.
            print("[SKIP] B3 statement PDF renders (PDF service unavailable on this stack)")
        else:
            check("B3 statement PDF renders", False, f"{e.code} {body}")
    rcp = call("GET", f"/ob/statements/recipients?customerBalanceStatus=overdue&statementDate={d}", auth=auth)
    check("B3 recipients overdue filter includes the customer",
          any(r["customer_id"] == c3 for r in rcp["recipients"]))
    b3_tb_ok("after statement seed")


b3_checks()
# --- end B3 ---
# ==== B1 deposits/retainers (Team Sales) ====================================================================
# Customer deposits (retainers) held as a liability, applied to invoices, refunded. Runs after the other sections and
# measures its own before/after deltas. Worked examples: docs/evenbooks/design/b1-deposits-retainers.md.
def b1_post(path, body):
    return a5_unwrap(call("POST", path, body, auth))


def b1_income():
    pl_now = call("GET", "/reports/profit-loss-sheet" + q, auth=auth)["data"]
    return row_total(pl_now, "INCOME")


def b1_checks():
    uf_id = a4_get(a5_unwrap(call("GET", "/ob/undeposited-funds", auth=auth)), "id")
    accts = call("GET", "/accounts", auth=auth)
    accts = accts.get("accounts", accts.get("data", accts))
    ar_acct = next(a["id"] for a in accts if a.get("account_type") == "accounts-receivable")
    settings = a5_unwrap(call("GET", "/ob/customer-deposits/settings", auth=auth))
    check("B1 no Customer Deposits account before first use (reads never create)",
          a4_get(settings, "liability_account") is None, str(settings)[:120])

    cres = call("POST", "/customers", {"customerType": "business", "displayName": "Lakeside Studio",
                                       "currencyCode": "USD"}, auth)
    cb = cres.get("id") or cres.get("data", {}).get("id")
    income0 = b1_income()

    # 1. Retainer 1,000.00 into Undeposited Funds: Dr UF / Cr Customer Deposits
    dep = b1_post("/ob/customer-deposits", {"customerId": cb, "depositDate": d, "amount": 1000,
                                            "depositAccountId": uf_id, "referenceNo": "RET-B1",
                                            "paymentMethod": "check"})
    dep_id = a4_get(dep, "id")
    cd_id = a4_get(dep, "liability_account_id")
    accts = call("GET", "/accounts", auth=auth)
    accts = accts.get("accounts", accts.get("data", accts))
    cd_rows = [a for a in accts if a.get("slug") == "customer-deposits"]
    check("B1 Customer Deposits liability account created once on first write",
          len(cd_rows) == 1 and cd_rows[0]["id"] == cd_id and cd_rows[0].get("account_type") == "other-current-liability",
          str([(a["id"], a.get("account_type")) for a in cd_rows]))
    check("B1 retainer held as liability 1,000.00", near(a5_balance(cd_id), 1000.0), str(a5_balance(cd_id)))
    check("B1 retainer status open, remaining 1,000.00",
          a4_get(dep, "status") == "open" and near(float(a4_get(dep, "remaining")), 1000.0), str(dep)[:160])
    check("B1 retainer does not touch P&L income", near(b1_income(), income0))
    items = a5_unwrap(call("GET", "/ob/undeposited-funds/items", auth=auth))
    check("B1 retainer listed in undeposited funds",
          any(i["type"] == "customer_deposit" and i["id"] == dep_id and near(float(i["amount"]), 1000.0)
              for i in items), str([(i["type"], i["id"]) for i in items])[:160])
    a5_recon("B1 retainer in")

    # 2. Bank deposit of the retainer (A5): Dr Checking / Cr UF
    bank_before = a5_balance(bank["id"])
    bdep = b1_post("/ob/bank-deposits", {"depositAccountId": bank["id"], "depositDate": d, "referenceNo": "DEP-B1",
                                         "items": [{"type": "customer_deposit", "id": dep_id}]})
    check("B1 retainer deposited to the bank", near(a5_balance(bank["id"]) - bank_before, 1000.0) and
          near(float(a4_get(bdep, "total")), 1000.0))
    a5_recon("B1 retainer deposited")
    a4_expect_error("B1 deposited retainer cannot be voided", "TRANSACTION_DEPOSITED", "POST",
                    f"/ob/customer-deposits/{dep_id}/void", {})

    # 3./4. Final invoice 1,500.00, apply the whole retainer: Dr Customer Deposits / Cr A/R
    inv = a4_invoice(cb, 1500)
    inv_id = a4_get(inv, "id")
    a4_expect_error("B1 apply more than the retainer rejected", "CUSTOMER_DEPOSIT_EXCEEDS_REMAINING", "POST",
                    f"/ob/customer-deposits/{dep_id}/apply",
                    {"date": d, "entries": [{"invoiceId": inv_id, "amount": 1000.01}]})
    small = a4_invoice(cb, 100)
    a4_expect_error("B1 apply more than the invoice due rejected", "CUSTOMER_DEPOSIT_EXCEEDS_INVOICE_DUE", "POST",
                    f"/ob/customer-deposits/{dep_id}/apply",
                    {"date": d, "entries": [{"invoiceId": a4_get(small, "id"), "amount": 100.01}]})
    other = a4_invoice(cust_id, 50)
    a4_expect_error("B1 apply to another customer's invoice rejected", "CUSTOMER_DEPOSIT_INVOICE_INVALID", "POST",
                    f"/ob/customer-deposits/{dep_id}/apply",
                    {"date": d, "entries": [{"invoiceId": a4_get(other, "id"), "amount": 10}]})
    # Snapshot after the extra invoices above, so only the application moves A/R and income.
    ar_before, income1 = a5_balance(ar_acct), b1_income()
    applied = b1_post(f"/ob/customer-deposits/{dep_id}/apply",
                      {"date": d, "entries": [{"invoiceId": inv_id, "amount": 1000}]})
    inv2 = call("GET", f"/sale-invoices/{inv_id}", auth=auth)
    check("B1 applied retainer cuts invoice due to 500.00", near(float(a4_get(inv2, "due_amount") or 0), 500.0),
          str(a4_get(inv2, "due_amount")))
    check("B1 apply: A/R ledger down 1,000.00", near(ar_before - a5_balance(ar_acct), 1000.0))
    check("B1 apply: Customer Deposits back to 0.00", near(a5_balance(cd_id), 0.0), str(a5_balance(cd_id)))
    check("B1 apply: P&L income unchanged (revenue recognised once by the invoice)", near(b1_income(), income1))
    check("B1 retainer closed after full apply",
          a4_get(applied, "status") == "closed" and near(float(a4_get(applied, "remaining")), 0.0))
    alloc = a5_unwrap(call("GET", f"/ob/customer-deposit-allocations?invoice_id={inv_id}", auth=auth))
    check("B1 invoice lists the deposit applied", near(float(a4_get(alloc, "total")), 1000.0), str(alloc)[:160])
    # With A1, the posted-delete guard refuses first; B1's own guard covers a delete that gets past it.
    try:
        call("DELETE", f"/sale-invoices/{inv_id}", auth=auth)
        check("B1 invoice with a live application cannot be deleted", False, "request succeeded")
    except RuntimeError as e:
        check("B1 invoice with a live application cannot be deleted",
              "INVOICE_HAS_CUSTOMER_DEPOSITS" in str(e) or "POSTED_DOCUMENT_CANNOT_BE_DELETED" in str(e), str(e)[:160])
    a4_expect_error("B1/A1 invoice with a live application cannot be voided", "DOCUMENT_HAS_DEPENDANTS",
                    "POST", f"/sale-invoices/{inv_id}/void", {"reason": "invariants"})
    a4_expect_error("B1 deposit with live applications cannot be voided", "CUSTOMER_DEPOSIT_HAS_ALLOCATIONS",
                    "POST", f"/ob/customer-deposits/{dep_id}/void", {})

    # 6. Void the application: invoice due and the liability come back
    app_id = a4_get(a4_get(applied, "allocations")[0], "id")
    voided = b1_post(f"/ob/customer-deposit-allocations/{app_id}/void", {"reason": "test"})
    inv3 = call("GET", f"/sale-invoices/{inv_id}", auth=auth)
    check("B1 void application restores invoice due 1,500.00", near(float(a4_get(inv3, "due_amount") or 0), 1500.0))
    check("B1 void application restores Customer Deposits 1,000.00", near(a5_balance(cd_id), 1000.0) and
          near(float(a4_get(voided, "remaining")), 1000.0))
    check("B1 void application restores A/R", near(a5_balance(ar_acct), ar_before))
    a4_expect_error("B1 application void twice rejected", "CUSTOMER_DEPOSIT_ALLOCATION_ALREADY_VOIDED", "POST",
                    f"/ob/customer-deposit-allocations/{app_id}/void", {})

    # 5. Partial use + refund: apply 600.00, refund the unused 400.00 from Checking
    part = b1_post(f"/ob/customer-deposits/{dep_id}/apply",
                   {"date": d, "entries": [{"invoiceId": inv_id, "amount": 600}]})
    check("B1 partial apply leaves 400.00", a4_get(part, "status") == "partially_applied" and
          near(float(a4_get(part, "remaining")), 400.0))
    a4_expect_error("B1 refund more than unused rejected", "CUSTOMER_DEPOSIT_EXCEEDS_REMAINING", "POST",
                    f"/ob/customer-deposits/{dep_id}/refund", {"date": d, "accountId": bank["id"], "amount": 400.01})
    a4_expect_error("B1 refund from Undeposited Funds rejected", "CUSTOMER_DEPOSIT_REFUND_ACCOUNT_INVALID", "POST",
                    f"/ob/customer-deposits/{dep_id}/refund", {"date": d, "accountId": uf_id, "amount": 10})
    bank2 = a5_balance(bank["id"])
    refunded = b1_post(f"/ob/customer-deposits/{dep_id}/refund",
                       {"date": d, "accountId": bank["id"], "amount": 400, "referenceNo": "CHK-B1"})
    check("B1 refund: bank down 400.00", near(bank2 - a5_balance(bank["id"]), 400.0))
    check("B1 refund: Customer Deposits 0.00 and retainer closed", near(a5_balance(cd_id), 0.0) and
          a4_get(refunded, "status") == "closed" and near(float(a4_get(refunded, "refunded")), 400.0))
    inv4 = call("GET", f"/sale-invoices/{inv_id}", auth=auth)
    check("B1 invoice due after partial apply 900.00", near(float(a4_get(inv4, "due_amount") or 0), 900.0))

    # 7. Retainer straight to the bank, voided with no allocations: everything back to zero
    bank3 = a5_balance(bank["id"])
    dep2 = b1_post("/ob/customer-deposits", {"customerId": cb, "depositDate": d, "amount": 250.5,
                                             "depositAccountId": bank["id"]})
    check("B1 retainer to bank: bank and liability up 250.50", near(a5_balance(bank["id"]) - bank3, 250.5) and
          near(a5_balance(cd_id), 250.5))
    v2 = b1_post(f"/ob/customer-deposits/{a4_get(dep2, 'id')}/void", {})
    check("B1 void retainer reverses bank and liability", a4_get(v2, "status") == "voided" and
          near(a5_balance(bank["id"]), bank3) and near(a5_balance(cd_id), 0.0))
    a4_expect_error("B1 apply on a voided retainer rejected", "CUSTOMER_DEPOSIT_ALREADY_VOIDED", "POST",
                    f"/ob/customer-deposits/{a4_get(dep2, 'id')}/apply",
                    {"date": d, "entries": [{"invoiceId": inv_id, "amount": 1}]})
    a4_expect_error("B1 liability account must be Other Current Liability",
                    "CUSTOMER_DEPOSIT_LIABILITY_ACCOUNT_INVALID", "POST", "/ob/customer-deposits",
                    {"customerId": cb, "depositDate": d, "amount": 5, "depositAccountId": bank["id"],
                     "liabilityAccountId": acct("Sales of Product Income")})
    a4_expect_error("B1 zero amount rejected", "CUSTOMER_DEPOSIT_AMOUNT_INVALID", "POST", "/ob/customer-deposits",
                    {"customerId": cb, "depositDate": d, "amount": 0, "depositAccountId": bank["id"]})
    a4_expect_error("B1 amount past DECIMAL(13,3) rejected (no 500)", "CUSTOMER_DEPOSIT_AMOUNT_INVALID", "POST",
                    "/ob/customer-deposits",
                    {"customerId": cb, "depositDate": d, "amount": 10000000000, "depositAccountId": bank["id"]})

    # 8. Invoice Deposit field = engine payment applied to the new invoice
    inv5 = a4_invoice(cb, 900)
    call("POST", "/payments-received", {"customerId": cb, "paymentDate": d, "depositAccountId": uf_id,
                                        "amount": 250, "paymentReceiveNo": "B1-DEP",
                                        "entries": [{"invoiceId": a4_get(inv5, "id"), "paymentAmount": 250}]}, auth)
    inv6 = call("GET", f"/sale-invoices/{a4_get(inv5, 'id')}", auth=auth)
    check("B1 invoice deposit leaves balance due 650.00", near(float(a4_get(inv6, "due_amount") or 0), 650.0))
    a5_recon("B1 end")

    lst = a5_unwrap(call("GET", f"/ob/customer-deposits?customer_id={cb}&only_open=true", auth=auth))
    check("B1 open retainers list is empty once used", lst.get("deposits") == [], str(lst)[:160])
    tb5 = call("GET", "/reports/trial-balance-sheet" + q, auth=auth)["data"]["total"]
    check("B1 trial balance balances at end", near(tb5["debit"], tb5["credit"]),
          f"debit={tb5['debit']} credit={tb5['credit']}")
    bs5 = call("GET", "/reports/balance-sheet" + q, auth=auth)["data"]
    check("B1 balance sheet balances at end", near(row_total(bs5, "ASSETS"), row_total(bs5, "LIABILITY_EQUITY")))


b1_checks()


def b1_parallel_first_deposit(n=4):
    """In a fresh org, n concurrent first deposits on the default account make one Customer Deposits account."""
    import threading

    em = f"eval-{secrets.token_hex(4)}@example.com"
    pwd = "Eval-" + secrets.token_urlsafe(12)
    call("POST", "/auth/signup", {"first_name": "Eval", "last_name": "User", "email": em, "password": pwd})
    si = call("POST", "/auth/signin", {"email": em, "password": pwd})
    au = {"token": si["access_token"], "org": si["organization_id"]}
    bj = call("POST", "/organization/build", {"name": "Parallel Deposits Co", "location": "US", "base_currency": "USD",
                                              "timezone": ORG_TZ, "fiscal_year": "january",
                                              "language": "en"}, au)["data"]
    bj_id = bj.get("job_id") or bj.get("jobId")
    for _ in range(BUILD_WAIT_ITERATIONS):  # EVENBOOKS_BUILD_TIMEOUT_MIN, like the main org build
        bst = call("GET", f"/organization/build/{bj_id}", auth=au)
        if bst.get("is_completed"):
            break
        if bst.get("is_failed"):
            raise SystemExit("B1 parallel org build failed")
        time.sleep(2)
    accs = call("GET", "/accounts", auth=au)
    accs = accs.get("accounts", accs.get("data", accs))
    bank_p = next(a for a in accs if a.get("account_type") in ("bank", "cash"))
    cr = call("POST", "/customers", {"customerType": "business", "displayName": "Parallel Retainers",
                                     "currencyCode": "USD"}, au)
    cid = cr.get("id") or cr.get("data", {}).get("id")

    out = []
    start = threading.Barrier(n)

    def one(i):
        start.wait()
        try:
            r = a5_unwrap(call("POST", "/ob/customer-deposits",
                               {"customerId": cid, "depositDate": d, "amount": 100 + i,
                                "depositAccountId": bank_p["id"], "referenceNo": f"PAR-{i}",
                                "paymentMethod": "check"}, au))
            out.append((True, a4_get(r, "liability_account_id")))
        except Exception as e:  # noqa: BLE001 - every failure is a check failure
            out.append((False, str(e)[:160]))

    threads = [threading.Thread(target=one, args=(i,)) for i in range(n)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    accs = call("GET", "/accounts", auth=au)
    accs = accs.get("accounts", accs.get("data", accs))
    cd = [a for a in accs if a.get("slug") == "customer-deposits"]
    check(f"B1 {n} parallel first deposits all succeed", len(out) == n and all(ok for ok, _ in out),
          str([v for ok, v in out if not ok])[:200])
    check(f"B1 {n} parallel first deposits create exactly one Customer Deposits account",
          len(cd) == 1 and all(v == cd[0]["id"] for ok, v in out if ok),
          str([(a["id"], a.get("name")) for a in cd]) + " used=" + str({v for ok, v in out if ok}))


b1_parallel_first_deposit()
# ==== end B1 ====

# --- B2 --- Estimates: conversion fix, e-acceptance, progress invoicing --------------------------------------
def b2_estimate(no, discount=None):
    body = {"customerId": cust_id, "estimateDate": d, "expirationDate": d, "estimateNumber": no, "delivered": True,
            "entries": [{"index": 1, "itemId": item_id, "rate": 100, "quantity": 10},
                        {"index": 2, "itemId": item_id, "rate": 500, "quantity": 1}]}
    if discount:
        body.update({"discount": discount, "discountType": "amount", "adjustment": 10})
    res = call("POST", "/sale-estimates", body, auth)
    return res.get("id") or res.get("data", {}).get("id")


def b2_progress(est_id, no, **body):
    return a6_call("POST", f"/ob/estimates/{est_id}/progress-invoices",
                   {"invoiceDate": d, "dueDate": d, "invoiceNo": no, **body})


def b2_checks():
    tag = secrets.token_hex(3)
    # Full conversion through the engine's from_estimate_id (upstream never wrote the link).
    est = b2_estimate(f"E-FULL-{tag}")
    inv = call("POST", "/sale-invoices", {"customerId": cust_id, "invoiceDate": d, "dueDate": d, "delivered": True,
                                          "invoiceNo": f"INV-FULL-{tag}", "fromEstimateId": est,
                                          "entries": [{"index": 1, "itemId": item_id, "rate": 100, "quantity": 15}]},
               auth)
    inv_id = inv.get("id") or inv.get("data", {}).get("id")
    e = call("GET", f"/sale-estimates/{est}", auth=auth)
    src = call("GET", f"/ob/invoices/{inv_id}/source-estimate", auth=auth)
    summ = call("GET", f"/ob/estimates/{est}/summary", auth=auth)
    check("B2 from_estimate_id marks the estimate converted and links both ways",
          a4_get(e, "converted_to_invoice_id") == inv_id and summ.get("status") == "converted"
          and (src.get("data") or {}).get("estimate_id") == est, f"{a4_get(e, 'converted_to_invoice_id')} {summ.get('status')} {src}"[:200])
    st, _ = a6_call("POST", "/sale-invoices", {"customerId": cust_id, "invoiceDate": d, "dueDate": d,
                                               "invoiceNo": f"INV-FULL2-{tag}", "fromEstimateId": est,
                                               "entries": [{"index": 1, "itemId": item_id, "rate": 1, "quantity": 1}]})
    check("B2 a converted estimate cannot be converted again", st == 400, str(st))

    # Progress invoicing: 40% -> per line -> remaining, with an amount discount and adjustment prorated.
    ar0 = a6_ar()
    est = b2_estimate(f"E-PROG-{tag}", discount=150)
    total = float(a4_get(call("GET", f"/sale-estimates/{est}", auth=auth), "total"))
    s1, r1 = b2_progress(est, f"PI1-{tag}", mode="percentage", percentage=40)
    so, ro = b2_progress(est, f"PIX-{tag}", mode="lines", lines=[{"estimateEntryIndex": 1, "amount": 600.01}])
    check("B2 over-invoicing an estimate line is rejected",
          so == 400 and "PROGRESS_INVOICE_EXCEEDS_REMAINING" in json.dumps(ro), f"{so} {str(ro)[:120]}")
    s2, r2 = b2_progress(est, f"PI2-{tag}", mode="lines", lines=[{"estimateEntryIndex": 1, "amount": 600}])
    s3, r3 = b2_progress(est, f"PI3-{tag}", mode="remaining")
    ok = all(s == 201 for s in (s1, s2, s3))
    inv_totals = [float(a4_get(call("GET", f"/sale-invoices/{r['invoice_id']}", auth=auth), "total")) for r in
                  (r1, r2, r3)] if ok else []
    summ = r3.get("estimate", {}) if ok else {}
    check("B2 progress invoices sum exactly to the estimate total", ok and near(sum(inv_totals), total),
          f"invoices={inv_totals} estimate total={total}")
    check("B2 fully progress-invoiced estimate is converted with nothing remaining",
          summ.get("status") == "converted" and near(summ.get("remaining_amount", -1), 0), str(summ.get("status")))
    check("B2 A/R moved by exactly the estimate total", near(a6_ar() - ar0, total), f"delta={a6_ar() - ar0}")
    if ok:
        a6_call("POST", f"/sale-invoices/{r2['invoice_id']}/void", {"reason": "B2 reopen"})
        summ = call("GET", f"/ob/estimates/{est}/summary", auth=auth)
        line1 = next((x for x in summ.get("lines", []) if x["index"] == 1), {})
        check("B2 voiding a progress invoice reopens the estimate line", summ.get("status") != "converted"
              and near(line1.get("remaining", -1), 600), f"{summ.get('status')} {line1}")

    # Concurrency: parallel 'remaining' requests for the same balance create exactly one invoice.
    from concurrent.futures import ThreadPoolExecutor
    est = b2_estimate(f"E-RACE-{tag}")
    total = float(a4_get(call("GET", f"/sale-estimates/{est}", auth=auth), "total"))
    with ThreadPoolExecutor(max_workers=3) as pool:
        race = list(pool.map(lambda i: b2_progress(est, f"PIR{i}-{tag}", mode="remaining"), range(3)))
    statuses = sorted(st for st, _ in race)
    summ = call("GET", f"/ob/estimates/{est}/summary", auth=auth)
    invoiced = sum(float(a4_get(call("GET", f"/sale-invoices/{r['invoice_id']}", auth=auth), "total"))
                   for st, r in race if st == 201)
    check("B2 parallel progress invoices: exactly one succeeds, the rest are rejected",
          statuses.count(201) == 1 and statuses.count(400) == 2, str(statuses))
    check("B2 parallel progress invoices never invoice more than the estimate total",
          invoiced <= total + 0.005 and len(summ.get("invoices", [])) == 1
          and near(summ.get("invoiced_amount", -1), total), f"invoiced={invoiced} total={total} "
          f"links={len(summ.get('invoices', []))}")

    # Customer e-acceptance through the public link (no auth).
    est = b2_estimate(f"E-ACC-{tag}")
    link = call("POST", f"/ob/estimates/{est}/acceptance-link", {}, auth)
    pub = urllib.request.Request(API + f"/ob/public/estimates/{link['token']}/accept", method="POST",
                                 headers={"content-type": "application/json"},
                                 data=json.dumps({"name": "Jordan Client"}).encode())
    with urllib.request.urlopen(pub, timeout=60) as r:
        acc = json.loads(r.read().decode())
    summ = call("GET", f"/ob/estimates/{est}/summary", auth=auth)
    check("B2 public link accept records accepted by and status", acc.get("status") == "accepted"
          and summ.get("accepted_by") == "Jordan Client" and summ.get("responded_via") == "link", str(summ)[:160])

    tb4 = call("GET", "/reports/trial-balance-sheet" + q, auth=auth)["data"]["total"]
    check("B2 trial balance still balances", near(tb4["debit"], tb4["credit"]),
          f"debit={tb4['debit']} credit={tb4['credit']}")


b2_checks()
# --- end B2 ---


# ---- C1 bank feed & reconcile (Team Banking) ----
# docs/evenbooks/design/c1-bank-feed.md. Self-contained: c1_* helpers only; reads the shared seed (auth, d, q,
# accounts, acct) and the a4_get / a5_balance helpers. Keep edits inside this section.
def c1_tb():
    t = call("GET", "/reports/trial-balance-sheet" + q, auth=auth)["data"]["total"]
    return t["debit"], t["credit"]


def c1_err(method, path, body=None):
    """Returns the error type of a failing call, or None when it succeeds."""
    try:
        call(method, path, body, auth)
        return None
    except RuntimeError as e:
        msg = str(e)
        for code in ("BANK_FEED_POSTING_RECONCILED", "BANK_FEED_SPLIT_TOTAL_MISMATCH", "BANK_FEED_LINE_NOT_IN_REVIEW",
                     "BANK_RECONCILIATION_DIFFERENCE_NOT_ZERO"):
            if code in msg:
                return code
        return msg[:200]


def c1_lines(account_id, status):
    res = call("GET", f"/ob/bank-feed/transactions?account_id={account_id}&status={status}", auth=auth)
    return a4_get(res, "transactions") or []


def c1_line(account_id, status, desc):
    return next((ln for ln in c1_lines(account_id, status) if desc in (ln.get("description") or "")), None)


def c1_ofx(rows, bal=None):
    trn = "".join(f"<STMTTRN><TRNTYPE>OTHER<DTPOSTED>{dt.replace('-', '')}<TRNAMT>{amt}<FITID>{fid}<NAME>{name}"
                  f"</STMTTRN>\n" for dt, amt, fid, name in rows)
    ledger = f"<LEDGERBAL><BALAMT>{bal}<DTASOF>{d.replace('-', '')}</LEDGERBAL>" if bal is not None else ""
    return ("OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\n\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>USD\n"
            f"<BANKTRANLIST>\n{trn}</BANKTRANLIST>{ledger}</STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>")


def c1_posting_ok(posting_id, want_total):
    p = call("GET", f"/ob/bank-feed/postings/{posting_id}", auth=auth)
    lines = a4_get(p, "lines") or []
    total = round(sum(float(ln["amount"]) for ln in lines), 3)
    return near(total, want_total) and near(float(a4_get(p, "amount")), want_total), p


def c1_checks():
    tag = secrets.token_hex(3)
    accts = call("GET", "/accounts?structure=flat", auth=auth)
    accts = accts.get("accounts", accts.get("data", accts))
    exp_ids = [a["id"] for a in accts if (a.get("account_type") or a.get("accountType")) == "expense"]
    inc_id = acct("Sales of Product Income")
    other_inc = next((a["id"] for a in accts if (a.get("account_type") or a.get("accountType")) == "other-income"),
                     inc_id)
    chk = call("POST", "/accounts", {"name": f"C1 Checking {tag}", "accountType": "bank", "currencyCode": "USD"}, auth)
    chk_id = a4_get(chk, "id")
    sav = call("POST", "/accounts", {"name": f"C1 Savings {tag}", "accountType": "bank", "currencyCode": "USD"}, auth)
    sav_id = a4_get(sav, "id")
    tb0 = c1_tb()

    # 1. OFX import: lines land in For review, the ledger does not move.
    ofx = c1_ofx([(d, "-120.00", f"C1A-{tag}", "OFFICE SUPPLY"), (d, "500.00", f"C1B-{tag}", "CLIENT DEPOSIT"),
                  (d, "-1000.00", f"C1C-{tag}", "TRANSFER TO SAVINGS"), (d, "-15.00", f"C1D-{tag}", "DUPLICATE FEE")],
                 bal="-635.00")
    body = {"accountId": chk_id, "content": ofx, "fileName": "statement.qfx"}
    pv = call("POST", "/ob/bank-feed/imports/preview", body, auth)
    check("C1 preview parses the OFX and writes nothing",
          a4_get(pv, "total") == 4 and a4_get(pv, "duplicates") == 0 and len(c1_lines(chk_id, "review")) == 0,
          str(pv)[:160])
    imp = call("POST", "/ob/bank-feed/imports", body, auth)
    check("C1 OFX import adds 4 lines to For review", a4_get(imp, "imported") == 4
          and len(c1_lines(chk_id, "review")) == 4, str(imp)[:160])
    check("C1 imported lines do not touch the ledger",
          near(a5_balance(chk_id), 0) and c1_tb() == tb0, f"bank={a5_balance(chk_id)} tb={c1_tb()} tb0={tb0}")
    again = call("POST", "/ob/bank-feed/imports", body, auth)
    check("C1 re-import of the same OFX is idempotent (0 new, 4 duplicates)",
          a4_get(again, "imported") == 0 and a4_get(again, "duplicates") == 4
          and len(c1_lines(chk_id, "review")) == 4, str(again)[:160])

    # 2. CSV with debit/credit columns; two identical lines in one file both import; re-import adds nothing.
    csv = ("Posted,Details,Debit,Credit\n"
           f"{d[5:7]}/{d[8:10]}/{d[:4]},COFFEE {tag},4.50,\n{d[5:7]}/{d[8:10]}/{d[:4]},COFFEE {tag},4.50,\n")
    cbody = {"accountId": chk_id, "content": csv, "fileName": "bank.csv",
             "csv": {"dateColumn": "Posted", "descriptionColumn": "Details", "amountMode": "debit_credit",
                     "debitColumn": "Debit", "creditColumn": "Credit", "dateFormat": "MM/DD/YYYY"}}
    c1 = call("POST", "/ob/bank-feed/imports", cbody, auth)
    c2 = call("POST", "/ob/bank-feed/imports", cbody, auth)
    check("C1 CSV debit/credit import (2 identical rows) then re-import is idempotent",
          a4_get(c1, "imported") == 2 and a4_get(c2, "imported") == 0 and a4_get(c2, "duplicates") == 2,
          f"{c1} {c2}"[:200])

    # 3. Add as a split expense: Dr two expense accounts / Cr bank, balanced, bank moves by the amount.
    office = c1_line(chk_id, "review", "OFFICE SUPPLY")
    bad = c1_err("POST", f"/ob/bank-feed/transactions/{office['id']}/add",
                 {"lines": [{"accountId": exp_ids[0], "amount": 80}, {"accountId": exp_ids[1], "amount": 40.01}]})
    check("C1 split lines must add up to the bank amount", bad == "BANK_FEED_SPLIT_TOTAL_MISMATCH", str(bad))
    p1 = call("POST", f"/ob/bank-feed/transactions/{office['id']}/add",
              {"payeeId": vend_id, "memo": "Supplies",
               "lines": [{"accountId": exp_ids[0], "amount": 80}, {"accountId": exp_ids[1], "amount": 40}]}, auth)
    ok, _ = c1_posting_ok(a4_get(p1, "id"), 120)
    check("C1 split add posts balanced lines (80 + 40 = 120) and credits the bank",
          ok and near(a5_balance(chk_id), -120), f"bank={a5_balance(chk_id)}")
    again_add = c1_err("POST", f"/ob/bank-feed/transactions/{office['id']}/add", {"accountId": exp_ids[0]})
    check("C1 an accepted line cannot be added twice", again_add == "BANK_FEED_LINE_NOT_IN_REVIEW", str(again_add))

    # 4. Add a deposit; 5. record a transfer; 6. exclude posts nothing.
    dep = c1_line(chk_id, "review", "CLIENT DEPOSIT")
    p2 = call("POST", f"/ob/bank-feed/transactions/{dep['id']}/add", {"accountId": inc_id}, auth)
    check("C1 deposit add: Dr bank / Cr income", near(a5_balance(chk_id), 380), f"bank={a5_balance(chk_id)}")
    tr = c1_line(chk_id, "review", "TRANSFER TO SAVINGS")
    call("POST", f"/ob/bank-feed/transactions/{tr['id']}/transfer", {"accountId": sav_id, "memo": "to savings"}, auth)
    check("C1 transfer moves 1,000 from checking to savings",
          near(a5_balance(chk_id), -620) and near(a5_balance(sav_id), 1000),
          f"chk={a5_balance(chk_id)} sav={a5_balance(sav_id)}")
    fee = c1_line(chk_id, "review", "DUPLICATE FEE")
    call("PUT", f"/banking/exclude/{fee['id']}", None, auth)
    check("C1 excluded line posts nothing and shows in Excluded",
          near(a5_balance(chk_id), -620) and c1_line(chk_id, "excluded", "DUPLICATE FEE") is not None,
          f"bank={a5_balance(chk_id)}")
    tb1 = c1_tb()
    check("C1 trial balance balances after add / split / transfer", near(tb1[0], tb1[1]), str(tb1))

    # 7. Undo of the deposit voids it (reversal kept), the line is back in For review.
    call("POST", f"/ob/bank-feed/transactions/{dep['id']}/undo", {}, auth)
    voided = call("GET", f"/ob/bank-feed/postings/{a4_get(p2, 'id')}", auth=auth)
    check("C1 undo voids the posting (kept, status voided) and restores the bank",
          a4_get(voided, "status") == "voided" and near(a5_balance(chk_id), -1120)
          and c1_line(chk_id, "review", "CLIENT DEPOSIT") is not None, f"bank={a5_balance(chk_id)}")
    call("POST", f"/ob/bank-feed/transactions/{fee['id']}/undo", {}, auth)
    check("C1 undo of an excluded line returns it to For review",
          c1_line(chk_id, "review", "DUPLICATE FEE") is not None)

    # 8. Rule with auto-add and a 60/40 split posts on import.
    rule = call("POST", "/banking/rules", {
        "name": f"Fuel {tag}", "applyIfAccountId": chk_id, "applyIfTransactionType": "withdrawal",
        "conditionsType": "and", "conditions": [{"field": "description", "comparator": "contains",
                                                 "value": f"FUEL{tag}"}],
        "assignCategory": "Expense", "assignAccountId": exp_ids[0]}, auth)
    rule_id = a4_get(rule, "id")
    call("PUT", f"/ob/bank-rules/{rule_id}/settings", {
        "action": "assign", "autoAdd": True, "splitMode": "percent",
        "splits": [{"accountId": exp_ids[0], "percent": 60}, {"accountId": exp_ids[1], "percent": 40}]}, auth)
    before = a5_balance(chk_id)
    ri = call("POST", "/ob/bank-feed/imports",
              {"accountId": chk_id, "content": c1_ofx([(d, "-45.10", f"C1E-{tag}", f"FUEL{tag} STOP")])}, auth)
    fuel = c1_line(chk_id, "categorized", f"FUEL{tag}")
    lines = ((fuel or {}).get("result") or {}).get("lines") or []
    check("C1 auto-add rule posts the split on import (27.06 + 18.04)",
          a4_get(ri, "auto_added") == 1 and near(a5_balance(chk_id), before - 45.10)
          and sorted(round(float(x["amount"]), 2) for x in lines) == [18.04, 27.06], f"{ri} {lines}"[:200])

    # 9. Reconcile savings: service charge + interest post balanced entries; difference 0 to finish.
    rec = call("POST", "/banking/reconciliations",
               {"accountId": sav_id, "startDate": d, "endDate": d, "endingBalance": 987.50}, auth)
    rec_id = a4_get(rec, "id")
    adj = call("POST", f"/ob/reconciliations/{rec_id}/adjustments",
               {"date": d, "serviceCharge": 15, "serviceChargeAccountId": exp_ids[0],
                "interestEarned": 2.5, "interestAccountId": other_inc}, auth)
    check("C1 service charge and interest post (savings 1,000 - 15 + 2.50)",
          len(a4_get(adj, "postings") or []) == 2 and near(a5_balance(sav_id), 987.5), f"sav={a5_balance(sav_id)}")
    detail = call("GET", f"/banking/reconciliations/{rec_id}", auth=auth)
    # The stored draft totals (list endpoint) must follow the auto-ticked adjustments.
    live_cleared = float(a4_get(a4_get(detail, "reconciliation"), "cleared_balance"))
    lst = call("GET", f"/banking/reconciliations?account_id={sav_id}", auth=auth).get("data") or []
    stored = next((x for x in lst if a4_get(x, "id") == rec_id), {})
    check("C1 adjustments update the stored cleared balance and difference of the draft",
          near(float(a4_get(stored, "cleared_balance") or 0), live_cleared)
          and near(float(a4_get(stored, "difference") or 0), 987.5 - live_cleared),
          f"stored={str(stored)[:160]} live={live_cleared}")
    rows = a4_get(detail, "transactions") or []
    keys = [{"referenceType": a4_get(r, "reference_type"), "referenceId": a4_get(r, "reference_id"),
             "index": a4_get(r, "index") or 0} for r in rows]
    partial = [k for k in keys if k["referenceType"] == "BankFeedPosting"][:1]
    err = c1_err("POST", f"/banking/reconciliations/{rec_id}/finish", {"transactions": partial, "endingBalance": 987.5})
    check("C1 reconcile cannot finish while the difference is not 0.00",
          err == "BANK_RECONCILIATION_DIFFERENCE_NOT_ZERO", str(err))
    call("POST", f"/banking/reconciliations/{rec_id}/finish", {"transactions": keys, "endingBalance": 987.5}, auth)
    rpt = a4_get(call("GET", f"/ob/reconciliations/{rec_id}/report", auth=auth), "summary")
    check("C1 reconciled balance == statement ending balance (difference 0)",
          near(float(a4_get(rpt, "cleared_balance")), 987.5) and near(float(a4_get(rpt, "difference")), 0)
          and near(float(a4_get(rpt, "register_balance_as_of_statement_date")), 987.5), str(rpt)[:200])
    tr_line = c1_line(chk_id, "categorized", "TRANSFER TO SAVINGS")
    err = c1_err("POST", f"/ob/bank-feed/transactions/{tr_line['id']}/undo", {})
    check("C1 undo of a reconciled posting is refused (warns)", err == "BANK_FEED_POSTING_RECONCILED", str(err))
    call("POST", f"/banking/reconciliations/{rec_id}/undo", {}, auth)
    call("POST", f"/ob/bank-feed/transactions/{tr_line['id']}/undo", {}, auth)
    check("C1 after undoing the reconciliation the transfer can be undone",
          near(a5_balance(sav_id), -12.5) and c1_line(chk_id, "review", "TRANSFER TO SAVINGS") is not None,
          f"sav={a5_balance(sav_id)}")

    tb2 = c1_tb()
    check("C1 trial balance still balances", near(tb2[0], tb2[1]), str(tb2))


c1_checks()


def c1_card_checks():
    """A card statement shows the amount owed: a charge raises it, a card credit lowers it."""
    tag = secrets.token_hex(3)
    rent = acct("Rent")
    card = a4_get(call("POST", "/accounts", {"name": f"C1 Card {tag}", "accountType": "credit-card",
                                             "currencyCode": "USD"}, auth), "id")
    call("POST", "/expenses", {"referenceNo": f"C1K-{tag}", "paymentDate": d, "paymentAccountId": card,
                               "publish": True,
                               "categories": [{"index": 1, "expenseAccountId": rent, "amount": 100.10}]}, auth)
    credit = a4_get(call("POST", "/ob/credit-card-credits", {"cardAccountId": card, "creditDate": d, "lines": [
        {"accountId": rent, "amount": 20.05}]}, auth), "id")
    rec_id = a4_get(call("POST", "/banking/reconciliations", {
        "accountId": card, "startDate": d, "endDate": d, "endingBalance": 80.05}, auth), "id")
    path = f"/banking/reconciliations/{rec_id}"
    detail = call("GET", path, auth=auth)
    keys = [{"referenceType": a4_get(r, "reference_type"), "referenceId": a4_get(r, "reference_id"),
             "index": a4_get(r, "index") or 0} for r in a4_get(detail, "transactions") or []]
    charge = [k for k in keys if k["referenceType"] == "Expense"]

    def totals():
        r = a4_get(call("GET", path, auth=auth), "reconciliation")
        return (a4_get(r, "status"), round(float(a4_get(r, "cleared_balance")), 2),
                round(float(a4_get(r, "difference")), 2))

    call("PUT", path, {"transactions": charge}, auth)
    one = totals()
    err = c1_err("POST", f"{path}/finish", {})
    check("C1 card: a charge raises the amount owed, and it cannot finish with a difference",
          len(keys) == 2 and one[1:] == (100.10, -20.05) and err == "BANK_RECONCILIATION_DIFFERENCE_NOT_ZERO",
          f"{one} {err}")
    call("POST", f"{path}/finish", {"transactions": keys, "endingBalance": 80.05}, auth)
    done = totals()
    check("C1 card: reconciled balance == statement balance == amount owed in the books",
          done == ("reconciled", 80.05, 0.0) and near(a5_balance(card), 80.05), f"{done} card={a5_balance(card)}")
    a4_expect_error("C1 card: a reconciled card credit cannot be voided", "CARD_CREDIT_RECONCILED", "POST",
                    f"/ob/credit-card-credits/{credit}/void", {})
    call("POST", f"{path}/undo", {}, auth)
    call("POST", f"/ob/credit-card-credits/{credit}/void", {"reason": "C1 card"}, auth)
    after = totals()
    tb = c1_tb()
    check("C1 card: after undo, voiding the credit unticks it and the books still balance",
          after[0] != "reconciled" and after[1:] == (100.10, -20.05) and near(a5_balance(card), 100.10)
          and near(tb[0], tb[1]), f"{after} card={a5_balance(card)} tb={tb}")


c1_card_checks()


def c1_voided_pair_checks():
    """A voided document and its reversal share reference and line index: each is a row of its own."""
    tag = secrets.token_hex(3)
    rent = acct("Rent")
    for kind in ("bank", "credit-card"):
        name = f"C1 voided pair ({kind})"
        acc = a4_get(call("POST", "/accounts", {"name": f"C1 Pair {kind} {tag}", "accountType": kind,
                                                "currencyCode": "USD"}, auth), "id")

        def post(amount):
            line = [{"accountId": rent, "amount": amount}]
            if kind == "bank":
                return a4_get(call("POST", "/ob/bank-deposits", {
                    "depositAccountId": acc, "depositDate": d, "lines": line}, auth), "id")
            return a4_get(call("POST", "/ob/credit-card-credits", {
                "cardAccountId": acc, "creditDate": d, "lines": line}, auth), "id")

        kept, voided = post(100.10), post(20.05)
        base = "/ob/bank-deposits" if kind == "bank" else "/ob/credit-card-credits"
        call("POST", f"{base}/{voided}/void", {"reason": "C1 pair"}, auth)
        end = 100.10 if kind == "bank" else -100.10
        rec_id = a4_get(call("POST", "/banking/reconciliations", {
            "accountId": acc, "startDate": d, "endDate": d, "endingBalance": end}, auth), "id")
        path = f"/banking/reconciliations/{rec_id}"

        def rows():
            return a4_get(call("GET", path, auth=auth), "transactions") or []

        opened = rows()
        pair = [r for r in opened if int(a4_get(r, "reference_id")) == int(voided)]
        ticks = [{"referenceType": a4_get(r, "reference_type"), "referenceId": a4_get(r, "reference_id"),
                  "index": a4_get(r, "index") or 0,
                  "accountTransactionId": a4_get(r, "account_transaction_id")} for r in opened]
        check(f"{name}: three rows with different keys, and the pair nets to zero",
              len(opened) == 3 and len({a4_get(r, "key") for r in opened}) == 3 and len(pair) == 2
              and near(sum(float(a4_get(r, "debit")) - float(a4_get(r, "credit")) for r in pair), 0),
              f"kept={kept} {[a4_get(r, 'key') for r in opened]}")
        # A screen loaded before the void shows no reversal: its ticks balance, but must be refused.
        first = min(pair, key=lambda r: int(a4_get(r, "account_transaction_id")))
        reversal = [r for r in pair if r is not first]
        hidden = {a4_get(r, "account_transaction_id") for r in reversal}
        stale = [t for t in ticks if t["accountTransactionId"] not in hidden]
        for method, url in (("PUT", path), ("POST", f"{path}/finish")):
            a4_expect_error(f"{name}: {method} refuses ticks of a screen that has not seen the void",
                            "BANK_RECONCILIATION_TRANSACTIONS_CHANGED", method, url,
                            {"transactions": stale, "endingBalance": 120.15 if kind == "bank" else -120.15,
                             "displayedTransactionIds": [t["accountTransactionId"] for t in stale]})
        call("POST", f"{path}/finish", {"transactions": ticks, "endingBalance": end}, auth)
        rec = a4_get(call("GET", path, auth=auth), "reconciliation")
        done = rows()
        tb = c1_tb()
        check(f"{name}: finishes with both rows reconciled, difference 0, and the books balance",
              a4_get(rec, "status") == "reconciled" and near(float(a4_get(rec, "cleared_balance")), end)
              and near(float(a4_get(rec, "difference")), 0) and len(done) == 3
              and all(a4_get(r, "is_reconciled") for r in done) and near(tb[0], tb[1]),
              f"{a4_get(rec, 'status')} cleared={a4_get(rec, 'cleared_balance')} rows={len(done)} tb={tb}")


c1_voided_pair_checks()


def c1_review_checks():
    """PR #19 review fixes: match guard, 1 MB upload, voided items in the report, undo in a reconcile draft."""
    tag = secrets.token_hex(3)
    chk = call("POST", "/accounts", {"name": f"C1R Checking {tag}", "accountType": "bank", "currencyCode": "USD"},
               auth)
    chk_id = a4_get(chk, "id")
    exp = call("POST", "/expenses", {"referenceNo": f"C1R-{tag}", "paymentDate": d, "paymentAccountId": chk_id,
                                     "publish": True,
                                     "categories": [{"index": 1, "expenseAccountId": acct("Rent"), "amount": 33.33}]},
               auth)
    exp_id = a4_get(exp, "id")
    call("POST", "/ob/bank-feed/imports", {"accountId": chk_id, "content": c1_ofx([
        (d, "-33.33", f"C1R-A-{tag}", f"RENT {tag}"), (d, "-7.00", f"C1R-B-{tag}", f"BANK FEE {tag}")])}, auth)

    # 1. A categorized (Added) line cannot be matched as well: that would count the bank money twice.
    rent = c1_line(chk_id, "review", f"RENT {tag}")
    added = call("POST", f"/ob/bank-feed/transactions/{rent['id']}/add", {"accountId": acct("Rent")}, auth)
    match = {"matches": [{"referenceType": "Expense", "referenceId": exp_id}]}
    err = c1_err("POST", f"/ob/bank-feed/transactions/{rent['id']}/match", match)
    check("C1 matching a categorized line is refused (no double count)",
          err == "BANK_FEED_LINE_NOT_IN_REVIEW" and near(a5_balance(chk_id), -66.66),
          f"{err} bank={a5_balance(chk_id)}")
    call("POST", f"/ob/bank-feed/transactions/{rent['id']}/undo", {}, auth)
    call("POST", f"/ob/bank-feed/transactions/{rent['id']}/match", match, auth)
    err = c1_err("POST", f"/ob/bank-feed/transactions/{rent['id']}/match", match)
    check("C1 a For review line matches once (bank counts the expense only); a second match is refused",
          err == "BANK_FEED_LINE_NOT_IN_REVIEW" and near(a5_balance(chk_id), -33.33)
          and c1_line(chk_id, "categorized", f"RENT {tag}") is not None, f"{err} bank={a5_balance(chk_id)}")

    # 2. A statement file of about 1 MB uploads (the JSON body limit is raised for the import routes only).
    n = 6500
    big = c1_ofx([(d, "-1.00", f"C1R-BIG-{tag}-{i:05d}", f"BIG ROW {i:05d} {'X' * 40}") for i in range(n)])
    pv = call("POST", "/ob/bank-feed/imports/preview", {"accountId": chk_id, "content": big}, auth)
    check(f"C1 a {len(big) // 1024} KB statement file previews (no 413)", a4_get(pv, "total") == n,
          str(a4_get(pv, "total")))

    # 3. Undo of a posting ticked in an in-progress reconcile draft removes the tick (cleared balance follows).
    fee = c1_line(chk_id, "review", f"BANK FEE {tag}")
    fee_post = call("POST", f"/ob/bank-feed/transactions/{fee['id']}/add", {"accountId": acct("Rent")}, auth)
    fee_id = a4_get(fee_post, "id")
    rec = call("POST", "/banking/reconciliations",
               {"accountId": chk_id, "startDate": d, "endDate": d, "endingBalance": -33.33}, auth)
    rec_id = a4_get(rec, "id")
    rows = a4_get(call("GET", f"/banking/reconciliations/{rec_id}", auth=auth), "transactions") or []
    keys = [{"referenceType": a4_get(r, "reference_type"), "referenceId": a4_get(r, "reference_id"),
             "index": a4_get(r, "index") or 0} for r in rows]
    call("PUT", f"/banking/reconciliations/{rec_id}", {"transactions": keys}, auth)
    ticked = [k for k in keys if k["referenceType"] == "BankFeedPosting" and k["referenceId"] == fee_id]
    call("POST", f"/ob/bank-feed/transactions/{fee['id']}/undo", {}, auth)
    det = call("GET", f"/banking/reconciliations/{rec_id}", auth=auth)
    rows = a4_get(det, "transactions") or []
    still = [r for r in rows if a4_get(r, "reference_type") == "BankFeedPosting"
             and a4_get(r, "reference_id") == fee_id and a4_get(r, "is_checked")]
    live_cleared = float(a4_get(a4_get(det, "reconciliation"), "cleared_balance"))
    # The stored draft (list endpoint) must agree with the rows: tick count and cleared balance.
    lst = call("GET", f"/banking/reconciliations?account_id={chk_id}", auth=auth).get("data") or []
    stored = next((x for x in lst if a4_get(x, "id") == rec_id), {})
    n_checked = len([r for r in rows if a4_get(r, "is_checked")])
    check("C1 undo removes the posting's ticks from the in-progress reconcile draft",
          len(ticked) > 0 and not still and a4_get(stored, "transactions_count") == n_checked
          and near(float(a4_get(stored, "cleared_balance")), live_cleared),
          f"ticked={len(ticked)} still={len(still)} stored={str(stored)[:160]} live={live_cleared} n={n_checked}")

    # 4. The report leaves voided postings (original + reversal) out of the uncleared items and still ties out.
    rpt = call("GET", f"/ob/reconciliations/{rec_id}/report", auth=auth)
    summ, det2 = a4_get(rpt, "summary"), a4_get(rpt, "details")
    unc = (a4_get(det2, "uncleared_as_of_statement_date") or []) + (a4_get(det2, "uncleared_after_statement_date") or [])
    voided_ids = {a4_get(added, "id"), fee_id}
    shown = [u for u in unc if a4_get(u, "reference_type") == "BankFeedPosting"
             and a4_get(u, "reference_id") in voided_ids]
    tie = (float(a4_get(summ, "cleared_balance"))
           + float(a4_get(a4_get(summ, "uncleared_as_of_statement_date"), "total")))
    check("C1 reconciliation report hides voided postings and still ties out",
          not shown and near(tie, float(a4_get(summ, "register_balance_as_of_statement_date"))),
          f"shown={len(shown)} tie={tie} summary={str(summ)[:160]}")
    call("DELETE", f"/banking/reconciliations/{rec_id}", None, auth)


try:
    c1_review_checks()
except RuntimeError as e:
    check("C1 review-fix checks ran without an API error", False, str(e)[:300])


def c1_closing_checks():
    """A1 closing date: a bank-feed add and its undo in a closed period need the override password."""
    tag = secrets.token_hex(3)
    acc = call("POST", "/accounts", {"name": f"C1 Closed {tag}", "accountType": "bank", "currencyCode": "USD"}, auth)
    acc_id = a4_get(acc, "id")
    call("POST", "/ob/bank-feed/imports",
         {"accountId": acc_id, "content": c1_ofx([(d, "-33.00", f"C1L-{tag}", f"LOCKED {tag}")])}, auth)
    line = c1_line(acc_id, "review", f"LOCKED {tag}")
    pw = "Close-" + secrets.token_urlsafe(8)
    hdr = {"x-closing-date-password": pw}
    st, _ = a1_call("PUT", "/closing-date", {"closing_date": d, "mode": "password", "password": pw})
    try:
        add = f"/ob/bank-feed/transactions/{line['id']}/add"
        body = {"accountId": acct("Rent")}
        st1, r1 = a1_call("POST", add, body)
        check("C1 add in a closed period needs the closing-date password",
              st == 200 and st1 == 400 and a1_error_type(r1) == "CLOSING_DATE_PASSWORD_REQUIRED"
              and near(a5_balance(acc_id), 0) and c1_line(acc_id, "review", f"LOCKED {tag}") is not None,
              f"set={st} add={st1} {a1_error_type(r1)} bank={a5_balance(acc_id)}")
        st2, _ = a1_call("POST", add, body, hdr)
        check("C1 add in a closed period posts with the password", st2 in (200, 201)
              and near(a5_balance(acc_id), -33), f"status={st2} bank={a5_balance(acc_id)}")
        undo = f"/ob/bank-feed/transactions/{line['id']}/undo"
        st3, r3 = a1_call("POST", undo, {})
        check("C1 undo in a closed period needs the closing-date password",
              st3 == 400 and a1_error_type(r3) == "CLOSING_DATE_PASSWORD_REQUIRED" and near(a5_balance(acc_id), -33),
              f"status={st3} {a1_error_type(r3)} bank={a5_balance(acc_id)}")
        st4, _ = a1_call("POST", undo, {}, hdr)
        check("C1 undo in a closed period voids with the password", st4 in (200, 201)
              and near(a5_balance(acc_id), 0) and c1_line(acc_id, "review", f"LOCKED {tag}") is not None,
              f"status={st4} bank={a5_balance(acc_id)}")
    finally:
        a1_call("DELETE", "/closing-date")
    tb = c1_tb()
    check("C1 trial balance balances after the closed-period add and undo", near(tb[0], tb[1]), str(tb))


try:
    c1_closing_checks()
except RuntimeError as e:
    check("C1 closing-date checks ran without an API error", False, str(e)[:300])
# ---- end C1 bank feed & reconcile (Team Banking) ----


# --- C1u --- undo as reversal: uncategorize and unmatch void, never delete (docs/evenbooks/design/c1-undo-as-reversal.md)
# Self-contained: c1u_* helpers only; reads the shared seed (auth, d, q, cust_id, item_id) and the a4_get / a5_balance /
# c1_* helpers. Keep edits inside this section.
def c1u_legs(ref_type, ref_id):
    res = call("GET", f"/reports/transactions-by-reference?referenceType={ref_type}&referenceId={ref_id}", auth=auth)
    amt = lambda v: round(float((v or {}).get("amount", 0) if isinstance(v, dict) else (v or 0)), 2)
    return [(r.get("account_id"), amt(r.get("debit")), amt(r.get("credit"))) for r in res.get("transactions") or []]


def c1u_nets_zero(legs):
    nets = {}
    for acc, dr, cr in legs:
        nets[acc] = round(nets.get(acc, 0) + dr - cr, 2)
    return all(near(v, 0) for v in nets.values())


def c1u_kept(before, after):
    """Every ledger row from before the undo is still there (nothing vanished)."""
    left = list(after)
    for row in before:
        if row not in left:
            return False
        left.remove(row)
    return True


def c1u_result(account_id, line_id):
    line = next((ln for ln in c1_lines(account_id, "categorized") if a4_get(ln, "id") == line_id), None)
    return a4_get(line, "result") if line else None


def c1u_in_review(account_id, line_id):
    return any(a4_get(ln, "id") == line_id for ln in c1_lines(account_id, "review"))


def c1u_checks():
    tag = secrets.token_hex(3)
    new_acct = lambda name, kind: a4_get(call("POST", "/accounts", {"name": f"{name} {tag}", "accountType": kind,
                                                                    "currencyCode": "USD"}, auth), "id")
    bank_id = new_acct("C1U Checking", "bank")
    inc_id = new_acct("C1U Other Income", "other-income")
    call("POST", "/ob/bank-feed/imports", {"accountId": bank_id, "content": c1_ofx([
        (d, "250.00", f"C1U-A-{tag}", f"C1U DEPOSIT {tag}"), (d, "90.00", f"C1U-B-{tag}", f"C1U INVOICE {tag}")])},
         auth)

    # 1. Uncategorize voids the cashflow transaction: rows kept, reversal nets to zero, line back in For review.
    line = c1_line(bank_id, "review", f"C1U DEPOSIT {tag}")
    line_id = a4_get(line, "id")
    cat = {"uncategorizedTransactionIds": [line_id], "date": d, "creditAccountId": inc_id,
           "transactionType": "OtherIncome"}
    call("POST", "/banking/categorize", cat, auth)
    cf_id = a4_get(c1u_result(bank_id, line_id), "reference_id")
    before = c1u_legs("CashflowTransaction", cf_id)
    call("DELETE", f"/banking/categorize/{line_id}", None, auth)
    after = c1u_legs("CashflowTransaction", cf_id)
    tb = c1_tb()
    check("C1u uncategorize keeps the cashflow transaction's GL rows and adds a reversal that nets to zero",
          len(before) == 2 and len(after) == 4 and c1u_kept(before, after) and c1u_nets_zero(after),
          f"before={before} after={after}")
    check("C1u uncategorize returns the line to For review, bank back to 0, trial balance balances",
          c1u_in_review(bank_id, line_id) and near(a5_balance(bank_id), 0) and near(tb[0], tb[1]),
          f"bank={a5_balance(bank_id)} tb={tb}")
    void = call("GET", f"/banking/transactions/{cf_id}/void", auth=auth)
    check("C1u the uncategorized cashflow transaction reads Voided", a4_get(void, "reversed_entries") == 2,
          str(void)[:160])
    call("POST", "/banking/categorize", cat, auth)
    cf2 = a4_get(c1u_result(bank_id, line_id), "reference_id")
    check("C1u re-categorize after an undo posts a new transaction and moves the bank once",
          cf2 and cf2 != cf_id and near(a5_balance(bank_id), 250), f"cf={cf_id}->{cf2} bank={a5_balance(bank_id)}")

    # 2. Unmatch voids the payment an invoice match created: invoice open again, bank and A/R restored.
    inv = call("POST", "/sale-invoices", {"customerId": cust_id, "invoiceDate": d, "dueDate": d, "delivered": True,
                                          "invoiceNo": f"C1U-{tag}",
                                          "entries": [{"index": 1, "itemId": item_id, "rate": 90, "quantity": 1}]},
               auth)
    inv_id = inv.get("id") or inv.get("data", {}).get("id")
    pline_id = a4_get(c1_line(bank_id, "review", f"C1U INVOICE {tag}"), "id")
    bank0 = a5_balance(bank_id)
    call("POST", "/banking/matching/match", {"uncategorizedTransactions": [pline_id],
                                             "matchedTransactions": [{"referenceType": "SaleInvoice",
                                                                      "referenceId": inv_id}]}, auth)
    matches = a4_get(c1u_result(bank_id, pline_id), "matches") or []
    pay_id = next((a4_get(m, "reference_id") for m in matches if a4_get(m, "reference_type") == "PaymentReceive"),
                  None)
    pay_before = c1u_legs("PaymentReceive", pay_id) if pay_id else []
    paid_due = float(a4_get(call("GET", f"/sale-invoices/{inv_id}", auth=auth), "due_amount"))
    call("PATCH", f"/banking/matching/unmatch/{pline_id}", None, auth)
    pay_after = c1u_legs("PaymentReceive", pay_id) if pay_id else []
    due = float(a4_get(call("GET", f"/sale-invoices/{inv_id}", auth=auth), "due_amount"))
    tb = c1_tb()
    check("C1u unmatch voids the match-created payment: its GL rows kept and netted to zero",
          pay_id and pay_before and c1u_kept(pay_before, pay_after) and len(pay_after) == 2 * len(pay_before)
          and c1u_nets_zero(pay_after), f"pay={pay_id} before={pay_before} after={pay_after}")
    check("C1u unmatch re-opens the invoice, restores the bank, line back in For review, trial balance balances",
          near(paid_due, 0) and near(due, 90) and near(a5_balance(bank_id), bank0)
          and c1u_in_review(bank_id, pline_id) and near(tb[0], tb[1]),
          f"due {paid_due}->{due} bank={a5_balance(bank_id)} bank0={bank0} tb={tb}")
    call("POST", "/banking/matching/match", {"uncategorizedTransactions": [pline_id],
                                             "matchedTransactions": [{"referenceType": "SaleInvoice",
                                                                      "referenceId": inv_id}]}, auth)
    due2 = float(a4_get(call("GET", f"/sale-invoices/{inv_id}", auth=auth), "due_amount"))
    check("C1u re-matching after an unmatch pays the invoice once and moves the bank once",
          near(due2, 0) and near(a5_balance(bank_id), bank0 + 90), f"due={due2} bank={a5_balance(bank_id)}")

    # 3. A multi-line match shares one created payment: unmatching one line unmatches the group, voids it once.
    call("POST", "/ob/bank-feed/imports", {"accountId": bank_id, "content": c1_ofx([
        (d, "45.00", f"C1U-C-{tag}", f"C1U GROUP A {tag}"), (d, "45.00", f"C1U-D-{tag}", f"C1U GROUP B {tag}")])},
         auth)
    ginv = call("POST", "/sale-invoices", {"customerId": cust_id, "invoiceDate": d, "dueDate": d, "delivered": True,
                                           "invoiceNo": f"C1U-G-{tag}",
                                           "entries": [{"index": 1, "itemId": item_id, "rate": 90, "quantity": 1}]},
                auth)
    ginv_id = ginv.get("id") or ginv.get("data", {}).get("id")
    ga = a4_get(c1_line(bank_id, "review", f"C1U GROUP A {tag}"), "id")
    gb = a4_get(c1_line(bank_id, "review", f"C1U GROUP B {tag}"), "id")
    bank1 = a5_balance(bank_id)
    call("POST", "/banking/matching/match", {"uncategorizedTransactions": [ga, gb],
                                             "matchedTransactions": [{"referenceType": "SaleInvoice",
                                                                      "referenceId": ginv_id}]}, auth)
    gmatches = a4_get(c1u_result(bank_id, ga), "matches") or []
    gpay = next((a4_get(m, "reference_id") for m in gmatches if a4_get(m, "reference_type") == "PaymentReceive"),
                None)
    call("PATCH", f"/banking/matching/unmatch/{ga}", None, auth)
    gdue = float(a4_get(call("GET", f"/sale-invoices/{ginv_id}", auth=auth), "due_amount"))
    gvoid = call("GET", f"/payments-received/{gpay}/void", auth=auth) if gpay else {}
    tb = c1_tb()
    check("C1u unmatching one line of a multi-line match returns every line to For review and voids the payment once",
          gpay and c1u_in_review(bank_id, ga) and c1u_in_review(bank_id, gb) and near(gdue, 90)
          and near(a5_balance(bank_id), bank1) and a4_get(gvoid, "reason") == "Unmatch"
          and c1u_nets_zero(c1u_legs("PaymentReceive", gpay)) and near(tb[0], tb[1]),
          f"pay={gpay} due={gdue} bank={a5_balance(bank_id)} bank1={bank1} tb={tb}")


try:
    c1u_checks()
except RuntimeError as e:
    check("C1u undo-as-reversal checks ran without an API error", False, str(e)[:300])


# --- C1m --- Find match offers recorded payments; matching links, never posts (docs/evenbooks/design/c1-bank-feed.md)
# Self-contained: c1m_* helpers only; reads the shared seed (auth, d, cust_id, vend_id, item_id) and the a4_get /
# a5_balance / c1_* helpers. Keep edits inside this section.
def c1m_offered(line_id, *types):
    """Records of the given types (recorded payments by default) Find match offers for a line, as 'Type:id'."""
    res = call("GET", f"/ob/bank-feed/transactions/{line_id}/matches", auth=auth)
    rows = (a4_get(res, "perfect_matches") or []) + (a4_get(res, "possible_matches") or [])
    keys = [(a4_get(r, "reference_type") or a4_get(r, "transaction_type"), a4_get(r, "transaction_id")) for r in rows]
    return sorted(f"{t}:{i}" for t, i in keys if t in (types or ("BillPayment", "PaymentReceive")))


def c1m_review(account_id):
    """Ids of the account's lines in For review."""
    return {a4_get(x, "id") for x in c1_lines(account_id, "review")}


def c1m_line(account_id, amount, tag, label):
    name = f"C1M {label} {tag}"
    call("POST", "/ob/bank-feed/imports", {"accountId": account_id, "content": c1_ofx([
        (d, amount, f"C1M-{label}-{tag}", name)])}, auth)
    return a4_get(c1_line(account_id, "review", name), "id")


def c1m_match(line_id, ref_type, ref_id):
    return c1_err("POST", f"/ob/bank-feed/transactions/{line_id}/match",
                  {"matches": [{"referenceType": ref_type, "referenceId": ref_id}]})


def c1m_checks():
    tag = secrets.token_hex(3)
    new_bank = lambda name: a4_get(call("POST", "/accounts", {"name": f"{name} {tag}", "accountType": "bank",
                                                              "currencyCode": "USD"}, auth), "id")
    bank_id, other_id = new_bank("C1M Checking"), new_bank("C1M Other")
    cust = a4_get(call("POST", "/customers", {"customerType": "business", "displayName": f"C1M Customer {tag}", "currencyCode": "USD"}, auth), "id")
    vend = a4_get(call("POST", "/vendors", {"displayName": f"C1M Vendor {tag}", "currencyCode": "USD"}, auth), "id")

    docs = {}  # payment id -> its invoice or bill id

    def received(account_id, amount, no):
        inv = call("POST", "/sale-invoices", {"customerId": cust, "invoiceDate": d, "dueDate": d, "delivered": True,
                                              "invoiceNo": f"C1M-I-{no}-{tag}",
                                              "entries": [{"index": 1, "itemId": item_id, "rate": 500,
                                                           "quantity": 1}]}, auth)
        res = call("POST", "/payments-received", {
            "customerId": cust, "paymentDate": d, "depositAccountId": account_id,
            "paymentReceiveNo": f"C1M-R-{no}-{tag}",
            "entries": [{"index": 1, "invoiceId": a4_get(inv, "id"), "paymentAmount": amount}]}, auth)
        docs[a4_get(res, "id")] = a4_get(inv, "id")
        return a4_get(res, "id")

    def paid(account_id, amount, no):
        bill = call("POST", "/bills", {"vendorId": vend, "billDate": d, "dueDate": d, "billNumber": f"C1M-B-{no}-{tag}",
                                       "open": True, "entries": [{"index": 1, "itemId": item_id, "rate": 500,
                                                                  "quantity": 1}]}, auth)
        res = call("POST", "/bill-payments", {
            "vendorId": vend, "paymentDate": d, "paymentAccountId": account_id,
            "paymentNumber": f"C1M-P-{no}-{tag}",
            "entries": [{"index": 1, "billId": a4_get(bill, "id"), "paymentAmount": amount}]}, auth)
        docs[a4_get(res, "id")] = a4_get(bill, "id")
        return a4_get(res, "id")

    # 1. Each type is offered on its own account and direction, and on no other account or direction.
    rec, pay = received(bank_id, 120, "1"), paid(bank_id, 75, "1")
    rec_else, pay_else = received(other_id, 120, "2"), paid(other_id, 75, "2")
    money_in = c1m_line(bank_id, "120.00", tag, "IN")
    money_out = c1m_line(bank_id, "-75.00", tag, "OUT")
    got_in, got_out = c1m_offered(money_in), c1m_offered(money_out)
    check("C1m money in offers the payment received on that account only",
          got_in == [f"PaymentReceive:{rec}"], f"{got_in} want {rec} (not {rec_else})")
    check("C1m money out offers the bill payment on that account only",
          got_out == [f"BillPayment:{pay}"], f"{got_out} want {pay} (not {pay_else})")
    errs = [c1m_match(money_in, "PaymentReceive", rec_else), c1m_match(money_out, "BillPayment", pay_else),
            c1m_match(money_out, "PaymentReceive", rec), c1m_match(money_in, "BillPayment", pay)]
    check("C1m a payment of another account or the wrong direction is refused when sent anyway",
          all(e is not None for e in errs)
          and c1m_offered(money_in) == got_in and c1m_offered(money_out) == got_out, str(errs))

    # 2. Undeposited Funds and voided payments are not offered. `rec` and `pay` are still unmatched on this account, and
    # Find match lists candidates of any amount, so both stay in every list below.
    uf_id = a4_get(call("GET", "/ob/undeposited-funds", auth=auth), "id")
    held = received(uf_id, 45, "3")
    held_line = c1m_line(bank_id, "45.00", tag, "UF")
    check("C1m a payment held in Undeposited Funds is not offered",
          c1m_offered(held_line) == [f"PaymentReceive:{rec}"], f"{c1m_offered(held_line)} held={held}")
    void_rec, void_pay = received(bank_id, 61, "4"), paid(bank_id, 62, "4")
    vin, vout = c1m_line(bank_id, "61.00", tag, "VIN"), c1m_line(bank_id, "-62.00", tag, "VOUT")
    before = (c1m_offered(vin), c1m_offered(vout))
    call("POST", f"/payments-received/{void_rec}/void", {"reason": "C1M"}, auth)
    call("POST", f"/bill-payments/{void_pay}/void", {"reason": "C1M"}, auth)
    after = (c1m_offered(vin), c1m_offered(vout))
    check("C1m a voided payment is no longer offered",
          before == (sorted([f"PaymentReceive:{rec}", f"PaymentReceive:{void_rec}"]),
                     sorted([f"BillPayment:{pay}", f"BillPayment:{void_pay}"]))
          and after == ([f"PaymentReceive:{rec}"], [f"BillPayment:{pay}"]),
          f"before={before} after={after}")

    # 3. A match adds no ledger entry, a second match is refused, editing the matched payment is refused.
    for label, make, ref_type, route, amount, sign in (
            ("R", received, "PaymentReceive", "payments-received", 80, "80.00"),
            ("P", paid, "BillPayment", "bill-payments", 80, "-80.00")):
        pid = make(bank_id, amount, f"5{label}")
        line1 = c1m_line(bank_id, sign, tag, f"M1{label}")
        line2 = c1m_line(bank_id, sign, tag, f"M2{label}")
        legs, bank0, tb0 = c1u_legs(ref_type, pid), a5_balance(bank_id), c1_tb()
        err = c1m_match(line1, ref_type, pid)
        legs1, bank1, tb1 = c1u_legs(ref_type, pid), a5_balance(bank_id), c1_tb()
        check(f"C1m matching a {ref_type} succeeds and adds no ledger entry or bank movement",
              err is None and len(legs) >= 2 and legs1 == legs and near(bank1, bank0) and tb1 == tb0,
              f"{err} legs {legs}->{legs1} bank {bank0}->{bank1}")
        again = c1m_match(line2, ref_type, pid)
        check(f"C1m a second match of the same {ref_type} is refused",
              again is not None and "BANK_FEED_MATCH_ALREADY_MATCHED" in again and pid_not_offered(line2, ref_type, pid),
              f"{again}")
        # Edit the matched payment's amount through the same fields the create used.
        if ref_type == "PaymentReceive":
            body = {"customerId": cust, "paymentDate": d, "depositAccountId": bank_id,
                    "paymentReceiveNo": f"C1M-R-5{label}-{tag}",
                    "entries": [{"index": 1, "invoiceId": docs[pid], "paymentAmount": 90}]}
        else:
            body = {"vendorId": vend, "paymentDate": d, "paymentAccountId": bank_id,
                    "paymentNumber": f"C1M-P-5{label}-{tag}",
                    "entries": [{"index": 1, "billId": docs[pid], "paymentAmount": 90}]}
        edit = c1_err("PUT", f"/{route}/{pid}", body)
        check(f"C1m editing the amount of a matched {ref_type} is refused and the ledger is unchanged",
              edit is not None and "DOCUMENT_MATCHED_TO_BANK" in edit and c1u_legs(ref_type, pid) == legs
              and near(a5_balance(bank_id), bank0), f"{edit}")

    # 4. Editing the amount of a matched expense is refused.
    exp_body = lambda amt: {"referenceNo": f"C1M-E-{tag}", "paymentDate": d, "paymentAccountId": bank_id,
                            "publish": True,
                            "categories": [{"index": 1, "expenseAccountId": acct("Rent"), "amount": amt}]}
    exp_id = a4_get(call("POST", "/expenses", exp_body(33.33), auth), "id")
    exp_line = c1m_line(bank_id, "-33.33", tag, "EXP")
    exp_legs, exp_bank = c1u_legs("Expense", exp_id), a5_balance(bank_id)
    merr = c1m_match(exp_line, "Expense", exp_id)
    edit = c1_err("PUT", f"/expenses/{exp_id}", exp_body(40))
    check("C1m editing the amount of a matched expense is refused and the ledger is unchanged",
          merr is None and edit is not None and "DOCUMENT_MATCHED_TO_BANK" in edit
          and c1u_legs("Expense", exp_id) == exp_legs and near(a5_balance(bank_id), exp_bank), f"{merr} {edit}")
    # 5. An expense matches once, and only on the account it was paid from.
    def expense(account_id, amount, no):
        return a4_get(call("POST", "/expenses", {
            "referenceNo": f"C1M-E-{no}-{tag}", "paymentDate": d, "paymentAccountId": account_id, "publish": True,
            "categories": [{"index": 1, "expenseAccountId": acct("Rent"), "amount": amount}]}, auth), "id")

    exp_again = c1m_match(c1m_line(bank_id, "-33.33", tag, "EXP2"), "Expense", exp_id)
    check("C1m a second match of the same expense is refused",
          exp_again is not None and "BANK_FEED_MATCH_ALREADY_MATCHED" in exp_again, str(exp_again))
    own_exp, else_exp = expense(bank_id, 34, "6"), expense(other_id, 34, "7")
    own_line = c1m_line(bank_id, "-34.00", tag, "OWN")
    got = c1m_offered(own_line, "Expense")
    else_err = c1m_match(own_line, "Expense", else_exp)
    check("C1m an expense of another account is neither offered nor matchable",
          f"Expense:{own_exp}" in got and f"Expense:{else_exp}" not in got and else_err is not None
          and "BANK_FEED_MATCH_ACCOUNT_MISMATCH" in else_err, f"{got} {else_err}")

    # 6. Undoing one line of a 60 + 40 match releases both lines and keeps the recorded payment.
    for ref_type, make, sign in (("PaymentReceive", received, ""), ("BillPayment", paid, "-")):
        pid = make(bank_id, 100, f"8{ref_type[0]}")
        pair = [c1m_line(bank_id, f"{sign}{amt}.00", tag, f"G{amt}{ref_type[0]}") for amt in (60, 40)]
        legs, bank0, tb0 = c1u_legs(ref_type, pid), a5_balance(bank_id), c1_tb()
        gerr = c1_err("POST", "/banking/matching/match", {
            "uncategorizedTransactions": pair,
            "matchedTransactions": [{"referenceType": ref_type, "referenceId": pid}]})
        held_ids = c1m_review(bank_id)
        uerr = c1_err("POST", f"/ob/bank-feed/transactions/{pair[0]}/undo", {})
        check(f"C1m undoing a 60 + 40 match of a {ref_type} releases both lines and keeps the payment",
              gerr is None and not held_ids & set(pair) and uerr is None and set(pair) <= c1m_review(bank_id)
              and len(legs) >= 2 and c1u_legs(ref_type, pid) == legs and near(a5_balance(bank_id), bank0)
              and c1_tb() == tb0 and not pid_not_offered(pair[0], ref_type, pid), f"{gerr} {uerr}")

    # 7. The totals have to be equal to the cent.
    cent_pay, cent_exp = received(bank_id, 46, "9"), expense(bank_id, 47, "9")
    cents = [c1m_match(c1m_line(bank_id, "46.01", tag, "CENTR"), "PaymentReceive", cent_pay),
             c1m_match(c1m_line(bank_id, "-46.99", tag, "CENTE"), "Expense", cent_exp)]
    check("C1m a match that is one cent off is refused", all(e is not None for e in cents), str(cents))

    # 8. A bank transaction matches once; a transfer once on each of its two accounts.
    def cashflow(kind, account_id, credit_id, amount, no):
        return a4_get(call("POST", "/banking/transactions", {
            "date": d, "transactionNumber": f"C1M-T-{no}-{tag}", "transactionType": kind, "description": "C1M",
            "amount": amount, "cashflowAccountId": account_id, "creditAccountId": credit_id, "publish": True},
            auth), "id")

    cf = "CashflowTransaction"
    # Not Retained Earnings: a direct posting there breaks the C3 net income == change in earnings check.
    equity = next(a["id"] for a in accounts if a.get("name") == "Owner's Equity")
    owner = cashflow("owner_contribution", bank_id, equity, 35, "1")
    cf1, cf2 = c1m_line(bank_id, "35.00", tag, "CF1"), c1m_line(bank_id, "35.00", tag, "CF2")
    cf_else = c1m_line(other_id, "35.00", tag, "CFE")
    was = [f"{cf}:{owner}" in c1m_offered(x, cf) for x in (cf1, cf2, cf_else)]
    legs, bank0, tb0 = c1u_legs(cf, owner), a5_balance(bank_id), c1_tb()
    errs = [c1m_match(x, cf, owner) for x in (cf_else, cf1, cf2)]
    check("C1m a bank transaction matches only once, on its own account, and posts nothing",
          was == [True, True, False] and errs[0] is not None and "BANK_FEED_MATCH_ACCOUNT_MISMATCH" in errs[0]
          and errs[1] is None and errs[2] is not None and "BANK_FEED_MATCH_ALREADY_MATCHED" in errs[2]
          and f"{cf}:{owner}" not in c1m_offered(cf2, cf) and c1u_legs(cf, owner) == legs
          and near(a5_balance(bank_id), bank0) and c1_tb() == tb0, f"{was} {errs}")
    move = cashflow("transfer_to_account", bank_id, other_id, 70, "2")
    sides = [c1m_match(c1m_line(acc, amt, tag, f"TR{i}"), cf, move) for i, (acc, amt) in enumerate(
        ((bank_id, "-70.00"), (bank_id, "-70.00"), (other_id, "70.00"), (other_id, "70.00")))]
    check("C1m a transfer matches once on each of its two accounts",
          sides[0] is None and sides[2] is None
          and all(e is not None and "BANK_FEED_MATCH_ALREADY_MATCHED" in e for e in (sides[1], sides[3])), str(sides))
    tb = c1_tb()
    check("C1m trial balance still balances", near(tb[0], tb[1]), str(tb))


def pid_not_offered(line_id, ref_type, ref_id):
    return f"{ref_type}:{ref_id}" not in c1m_offered(line_id)


try:
    c1m_checks()
except RuntimeError as e:
    check("C1m match-a-payment checks ran without an API error", False, str(e)[:300])


# --- C1u-2 --- cancel write-off and landed-cost removal reverse the ledger, never delete it
def c1u2_due(inv_id):
    return float(a4_get(call("GET", f"/sale-invoices/{inv_id}", auth=auth), "due_amount") or 0)


def c1u2_valuation(item):
    st, r = a1_call("GET", f"/reports/inventory-valuation?asDate={d}&itemsIds[]={item}")
    rows = ((a5_unwrap(r) or {}).get("items") or []) if st == 200 else []
    row = next((x for x in rows if x.get("id") == item), None)
    return float(row.get("valuation") or 0) if row else 0.0


# --- Cached balances --- accounts.amount and contacts.balance must equal the ledger after every step.
CB_ALL_DATES = "2100-01-01"  # the cached balances have no date limit, so the reports must not have one either


def cb_ledger_accounts(a):
    """Each account's own accrual ledger balance on its normal side, from the trial balance (home currency)."""
    data = call("GET", f"/reports/trial-balance-sheet?fromDate=2000-01-01&toDate={CB_ALL_DATES}&basis=accrual",
                auth=a)["data"]
    own, stack = {}, list(data.get("accounts") or [])
    while stack:
        node = stack.pop()
        kids = node.get("children") or []
        stack.extend(kids)
        # A parent's row includes its sub-accounts; its cached amount does not.
        net = float(node.get("balance") or 0) - sum(float(k.get("balance") or 0) for k in kids)
        own[node["id"]] = -net if a4_get(node, "account_normal") == "credit" else net
    return own


def cb_ledger_contacts(a, kind):
    rep = call("GET", f"/reports/{kind}-balance-summary?asDate={CB_ALL_DATES}", auth=a)["data"]
    return {r["id"]: float(r["total"]["amount"]) for r in rep.get(f"{kind}s") or []}


def cb_drift(a, cached_accounts, cached_customers=(), cached_vendors=(), fx_rates=None):
    """Lists every cached balance that differs from the ledger. A home-currency row is compared with the home
    ledger. A foreign row is cached in its own currency; it is compared only when `fx_rates` gives the one rate
    ({(kind, id): rate}) every ledger line of it was posted at, so the own-currency ledger is home / rate."""
    groups = [("account", cached_accounts, "amount", cb_ledger_accounts(a))]
    if cached_customers:
        groups.append(("customer", cached_customers, "balance", cb_ledger_contacts(a, "customer")))
    if cached_vendors:
        groups.append(("vendor", cached_vendors, "balance", cb_ledger_contacts(a, "vendor")))
    drift = []
    for kind, rows, column, ledger in groups:
        for row in rows:
            row_id = a4_get(row, "id")
            cached, want = float(a4_get(row, column) or 0), ledger.get(row_id, 0.0)
            rate = (fx_rates or {}).get((kind, row_id))
            if rate:
                want = want / float(rate)
            if not near(cached, want):
                drift.append(f"{kind} {row_id}: cached={cached} ledger={want}")
    return drift


def cb_fx_checks(fc):
    """Cached balances of a foreign account and a foreign customer, every line at one rate (1.25): the cache is
    in the account's own currency and must equal the home ledger divided by the rate through post and void."""
    tag, rate = secrets.token_hex(2), 1.25
    new_id = lambda path, body: a4_get(call("POST", path, body, auth), "id")
    fbank = new_id("/accounts", {"name": f"CB FX Bank {tag}", "accountType": "bank", "currencyCode": fc})
    cust = new_id("/customers", {"customerType": "business", "displayName": f"CB FX Customer {tag}",
                                 "currencyCode": fc})
    rates = {("account", fbank): rate, ("customer", cust): rate}

    def state():
        acc, c = call("GET", f"/accounts/{fbank}", auth=auth), call("GET", f"/customers/{cust}", auth=auth)
        return cb_drift(auth, [acc], [c], fx_rates=rates), float(a4_get(acc, "amount") or 0), \
            float(a4_get(c, "balance") or 0)

    inv = a4_get(a4_invoice(cust, 100, invoiceNo=f"CBFX-{tag}", dueDate=d, exchangeRate=rate), "id")
    drift, bank_amt, cust_bal = state()
    check("CB foreign account and customer: cached balances equal the ledger at the rate after an invoice "
          "(bank 0.00, customer 100.00 in the foreign currency)",
          not drift and near(bank_amt, 0) and near(cust_bal, 100), f"drift={drift} bank={bank_amt} customer={cust_bal}")
    pay = a4_get(call("POST", "/payments-received", {
        "customerId": cust, "paymentDate": d, "depositAccountId": fbank, "exchangeRate": rate,
        "paymentReceiveNo": f"CBFX-P-{tag}", "entries": [{"invoiceId": inv, "paymentAmount": 60}]}, auth), "id")
    drift, bank_amt, cust_bal = state()
    check("CB foreign account and customer: cached balances equal the ledger at the rate after a part payment "
          "into the foreign bank (bank 60.00, customer 40.00 in the foreign currency)",
          not drift and near(bank_amt, 60) and near(cust_bal, 40), f"drift={drift} bank={bank_amt} customer={cust_bal}")
    call("POST", f"/payments-received/{pay}/void", {"reason": "invariants"}, auth)
    drift, bank_amt, cust_bal = state()
    check("CB foreign account and customer: cached balances equal the ledger after the payment is voided "
          "(bank 0.00, customer 100.00)", not drift and near(bank_amt, 0) and near(cust_bal, 100),
          f"drift={drift} bank={bank_amt} customer={cust_bal}")
    call("POST", f"/sale-invoices/{inv}/void", {"reason": "invariants"}, auth)
    drift, bank_amt, cust_bal = state()
    check("CB foreign account and customer: cached balances equal the ledger after the invoice is voided (both 0.00)",
          not drift and near(bank_amt, 0) and near(cust_bal, 0), f"drift={drift} bank={bank_amt} customer={cust_bal}")


def cb_writeoff_checks(tag):
    """Cached A/R, expense and customer balances through a write-off and its reinstatement."""
    new_id = lambda path, body: a4_get(call("POST", path, body, auth), "id")
    customer = new_id("/customers", {"customerType": "business", "displayName": f"CB Customer {tag}",
                                     "currencyCode": "USD"})
    expense = new_id("/accounts", {"name": f"CB Bad debt {tag}", "accountType": "expense"})
    income = new_id("/accounts", {"name": f"CB Recoveries {tag}", "accountType": "other-income"})
    ar = next(x["id"] for x in call("GET", "/accounts?structure=flat", auth=auth)["accounts"]
              if a4_get(x, "slug") == "accounts-receivable")

    def state():
        accs = [call("GET", f"/accounts/{i}", auth=auth) for i in (ar, expense, income)]
        cust = call("GET", f"/customers/{customer}", auth=auth)
        return cb_drift(auth, accs, [cust]), [float(a4_get(x, "amount") or 0) for x in accs[1:]], \
            float(a4_get(cust, "balance") or 0)

    inv_id = a4_get(a4_invoice(customer, 450, invoiceNo=f"CB-WO-{tag}", dueDate=d), "id")
    drift, amounts, bal = state()
    check("CB cached A/R and customer balance equal the ledger after an invoice",
          not drift and amounts == [0, 0] and near(bal, 450), f"drift={drift} amounts={amounts} customer={bal}")
    # A credit-normal write-off account (the case that used to drift) is refused, so nothing may move. The
    # sign rule itself is covered by LedgerContactStorage.service.spec.ts.
    st, r = a1_call("POST", f"/sale-invoices/{inv_id}/writeoff", {"expenseAccountId": income, "date": d})
    drift, amounts, bal = state()
    check("CB write-off to a credit-normal account is refused and moves no cached balance",
          st == 400 and "WRITEOFF_ACCOUNT_NOT_EXPENSE" in json.dumps(r) and not drift and amounts == [0, 0]
          and near(bal, 450), f"status={st} drift={drift} amounts={amounts} customer={bal}")
    for step in ("first", "second"):
        call("POST", f"/sale-invoices/{inv_id}/writeoff", {"expenseAccountId": expense, "date": d}, auth)
        drift, amounts, bal = state()
        check(f"CB cached balances equal the ledger after the {step} write-off",
              not drift and near(amounts[0], 450) and near(bal, 0),
              f"drift={drift} amounts={amounts} customer={bal}")
        call("POST", f"/sale-invoices/{inv_id}/cancel-writeoff", {}, auth)
        drift, amounts, bal = state()
        check(f"CB cached balances equal the ledger after the {step} reinstatement",
              not drift and near(amounts[0], 0) and near(bal, 450),
              f"drift={drift} amounts={amounts} customer={bal}")
    call("POST", f"/sale-invoices/{inv_id}/void", {"reason": "invariants"}, auth)
    drift, amounts, bal = state()
    check("CB cached balances equal the ledger after voiding the invoice",
          not drift and near(amounts[0], 0) and near(bal, 0), f"drift={drift} amounts={amounts} customer={bal}")


def c1u2_checks():
    tag = secrets.token_hex(3)
    # 1. Write-off -> cancel -> write-off -> cancel: every row kept, nets to zero, invoice due back.
    bad_debt = next((a["id"] for a in accounts if "bad debt" in a["name"].lower()), acct("Rent"))
    inv = a4_invoice(cust_id, 120, invoiceNo=f"C1U2-WO-{tag}", dueDate=d)
    inv_id = a4_get(inv, "id")
    due0 = c1u2_due(inv_id)
    wo = {"expenseAccountId": bad_debt, "date": d, "reason": "C1u-2"}
    call("POST", f"/sale-invoices/{inv_id}/writeoff", wo, auth)
    first = c1u_legs("InvoiceWriteOff", inv_id)
    call("POST", f"/sale-invoices/{inv_id}/cancel-writeoff", {}, auth)
    once = c1u_legs("InvoiceWriteOff", inv_id)
    check("C1u-2 cancel write-off keeps the write-off rows and adds a reversal that nets to zero",
          len(first) == 2 and len(once) == 4 and c1u_kept(first, once) and c1u_nets_zero(once)
          and near(c1u2_due(inv_id), due0), f"first={first} after={once} due={c1u2_due(inv_id)} due0={due0}")
    call("POST", f"/sale-invoices/{inv_id}/writeoff", wo, auth)
    call("POST", f"/sale-invoices/{inv_id}/cancel-writeoff", {}, auth)
    twice = c1u_legs("InvoiceWriteOff", inv_id)
    tb = c1_tb()
    check("C1u-2 a second write-off/cancel cycle reverses only the open pair (8 rows, net zero, due unchanged)",
          len(twice) == 8 and c1u_kept(once, twice) and c1u_nets_zero(twice) and near(c1u2_due(inv_id), due0)
          and near(tb[0], tb[1]),
          f"rows={len(twice)} kept={c1u_kept(once, twice)} net0={c1u_nets_zero(twice)} due={c1u2_due(inv_id)} tb={tb}")

    # 2. Remove an allocated landed cost: GL rows kept and netted, inventory value back, closed period refused.
    call("PUT", "/settings", {"options": [{"group": "features", "key": "landed_cost", "value": 1}]}, auth)
    try:
        inv_acct = acct("Inventory Asset")

        def stock_item(name):
            return a4_get(call("POST", "/items", {
                "name": f"{name} {tag}", "type": "inventory", "sellable": True, "purchasable": True, "sellPrice": 90,
                "costPrice": 50, "sellAccountId": acct("Sales of Product Income"),
                "costAccountId": acct("Cost of Goods Sold"), "inventoryAccountId": inv_acct}, auth), "id")

        it_id, src_item = stock_item("C1U2 Crate"), stock_item("C1U2 Source")

        # A bill line with a landed cost is always a stock item, so its value moves to the target item.
        def bill(no, day, landed=False):
            r = call("POST", "/bills", {"vendorId": vend_id, "billDate": day, "dueDate": day, "billNumber": no,
                                        "exchangeRate": 1, "open": True,
                                        "entries": [{"index": 1, "rate": 50, "quantity": 2,
                                                     "itemId": src_item if landed else it_id,
                                                     **({"landedCost": True} if landed else {})}]}, auth)
            b_id = a4_get(r, "id")
            return b_id, a4_get(call("GET", f"/bills/{b_id}", auth=auth), "entries")[0]["id"]

        def allocate(target, source, cost, kind="Bill"):
            r = call("POST", f"/landed-cost/bills/{target[0]}/allocate", {
                "transactionId": source[0], "transactionType": kind, "transactionEntryId": source[1],
                "allocationMethod": "value", "description": "C1u-2 freight",
                "items": [{"entryId": target[1], "cost": cost}]}, auth)
            return a4_get(r, "id")

        src = bill(f"C1U2-SRC-{tag}", d, landed=True)
        tgt = bill(f"C1U2-TGT-{tag}", d)
        val0 = a1_wait(lambda: c1u2_valuation(it_id), 100)
        from0 = a1_wait(lambda: c1u2_valuation(src_item), 100)
        inv0 = a5_balance(inv_acct)
        lc_id = allocate(tgt, src, 20)
        lc_before = c1u_legs("LandedCost", lc_id)
        val1 = a1_wait(lambda: c1u2_valuation(it_id), val0 + 20)
        from1 = a1_wait(lambda: c1u2_valuation(src_item), from0 - 20)
        inv1 = a5_balance(inv_acct)
        call("DELETE", f"/landed-cost/{lc_id}", None, auth)
        lc_after = c1u_legs("LandedCost", lc_id)
        tb = c1_tb()
        src_bill = call("GET", f"/bills/{src[0]}", auth=auth)
        check("C1u-2 landed-cost removal keeps its GL rows plus a reversal that nets to zero",
              len(lc_before) == 2 and len(lc_after) == 4 and c1u_kept(lc_before, lc_after)
              and c1u_nets_zero(lc_after) and near(tb[0], tb[1]), f"before={lc_before} after={lc_after} tb={tb}")
        val2 = a1_wait(lambda: c1u2_valuation(it_id), val0)
        from2 = a1_wait(lambda: c1u2_valuation(src_item), from0)
        check("C1u-2 landed-cost removal returns the inventory account, item valuation and source allocation",
              near(val0, 100) and near(from0, 100) and near(val1, val0 + 20) and near(from1, from0 - 20)
              and near(val2, val0) and near(from2, from0) and near(inv1, inv0) and near(a5_balance(inv_acct), inv0)
              and near(float(a4_get(src_bill, "allocated_cost_amount") or 0), 0),
              f"inv={inv0}/{inv1}/{a5_balance(inv_acct)} target={val0}/{val1}/{val2} source={from0}/{from1}/{from2}")

        # A cost from an expense adds to the inventory account and the item's valuation.
        exp = call("POST", "/expenses", {"paymentAccountId": bank["id"], "paymentDate": d, "exchangeRate": 1,
                                         "publish": True, "referenceNo": f"C1U2-EXP-{tag}",
                                         "categories": [{"index": 1, "expenseAccountId": acct("Cost of Goods Sold"),
                                                         "amount": 20, "landedCost": True}]}, auth)
        exp_id = a4_get(exp, "id")
        exp_line = a4_get(call("GET", f"/expenses/{exp_id}", auth=auth), "categories")[0]["id"]
        lc3 = allocate(tgt, (exp_id, exp_line), 20, kind="Expense")
        val1 = a1_wait(lambda: c1u2_valuation(it_id), val0 + 20)
        inv1 = a5_balance(inv_acct)
        call("DELETE", f"/landed-cost/{lc3}", None, auth)
        val2 = a1_wait(lambda: c1u2_valuation(it_id), val0)
        check("C1u-2 landed cost from an expense adds to the inventory account and its removal takes it back",
              near(val1, val0 + 20) and near(inv1, inv0 + 20) and near(val2, val0)
              and near(a5_balance(inv_acct), inv0),
              f"inv={inv0}/{inv1}/{a5_balance(inv_acct)} target={val0}/{val1}/{val2}")

        # Closed period: the removal now checks the closing date on the target bill's date.
        old = (datetime.date.fromisoformat(d) - datetime.timedelta(days=40)).isoformat()
        close = (datetime.date.fromisoformat(d) - datetime.timedelta(days=30)).isoformat()
        src2 = bill(f"C1U2-SRC2-{tag}", old, landed=True)
        tgt2 = bill(f"C1U2-TGT2-{tag}", old)
        lc2 = allocate(tgt2, src2, 10)
        pw = "Close-" + secrets.token_urlsafe(8)
        a1_call("PUT", "/closing-date", {"closing_date": close, "mode": "password", "password": pw})
        try:
            st, r = a1_call("DELETE", f"/landed-cost/{lc2}")
            kept = c1u_legs("LandedCost", lc2)
            # The refusal rolls back the whole removal: the allocation and the source's allocated amount stay.
            still = call("GET", f"/landed-cost/bills/{tgt2[0]}/transactions", auth=auth).get("data") or []
            still_ids = [x.get("id") for x in still]
            src2_alloc = float(a4_get(call("GET", f"/bills/{src2[0]}", auth=auth), "allocated_cost_amount") or 0)
            check("C1u-2 landed-cost removal in a closed period needs the password and changes nothing",
                  st == 400 and a1_error_type(r) == "CLOSING_DATE_PASSWORD_REQUIRED" and len(kept) == 2
                  and still_ids == [lc2] and near(src2_alloc, 10),
                  f"status={st} type={a1_error_type(r)} rows={len(kept)} allocations={still_ids} "
                  f"src_allocated={src2_alloc}")
            st, r = a1_call("DELETE", f"/landed-cost/{lc2}", None, {"x-closing-date-password": pw})
            rows = c1u_legs("LandedCost", lc2)
            check("C1u-2 landed-cost removal in a closed period succeeds with the password and reverses",
                  st == 200 and len(rows) == 4 and c1u_nets_zero(rows), f"status={st} rows={rows}")
        finally:
            a1_call("DELETE", "/closing-date")
    finally:
        call("PUT", "/settings", {"options": [{"group": "features", "key": "landed_cost", "value": 0}]}, auth)


try:
    c1u2_checks()
except RuntimeError as e:
    check("C1u-2 write-off/landed-cost reversal checks ran without an API error", False, str(e)[:300])
try:
    cb_writeoff_checks(secrets.token_hex(3))
except RuntimeError as e:
    check("CB write-off cached balance checks ran without an API error", False, str(e)[:300])
# --- end C1u ---


# --- M1/M2 migration checks --- QuickBooks Online CSV import + opening balances (docs/evenbooks/design/m1-csv-import.md)
# Runs in its own freshly built company so the imported books can be tied out exactly.
M1_FIXTURES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "qbo")
M1_CONVERSION = "2025-12-31"


def m1_req(method, path, body=None, auth_=None, raw=None, content_type="application/json"):
    """Returns (status, json). Never raises on HTTP errors."""
    headers = {"accept": "application/json", "content-type": content_type,
               "authorization": f"Bearer {auth_['token']}", "organization-id": str(auth_["org"])}
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    req = urllib.request.Request(API + path, method=method, headers=headers, data=data)
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            txt = r.read().decode()
            return r.status, (json.loads(txt) if txt else {})
    except urllib.error.HTTPError as e:
        txt = e.read().decode()
        try:
            return e.code, json.loads(txt)
        except ValueError:
            return e.code, {"raw": txt[:300]}


def m1_new_company():
    em = f"m1-{secrets.token_hex(4)}@example.com"
    pw_ = "Eval-" + secrets.token_urlsafe(12)
    call("POST", "/auth/signup", {"first_name": "Eval", "last_name": "Migration", "email": em, "password": pw_})
    si = call("POST", "/auth/signin", {"email": em, "password": pw_})
    a = {"token": si["access_token"], "org": si["organization_id"]}
    jb = call("POST", "/organization/build", {"name": "Demo Migration Co", "location": "US", "base_currency": "USD",
                                              "timezone": ORG_TZ, "fiscal_year": "january",
                                              "language": "en"}, a)["data"]
    jid = jb.get("job_id") or jb.get("jobId")
    for _ in range(BUILD_WAIT_ITERATIONS):  # EVENBOOKS_BUILD_TIMEOUT_MIN, like the main org build
        st = call("GET", f"/organization/build/{jid}", auth=a)
        if st.get("is_completed"):
            return a
        if st.get("is_failed"):
            raise SystemExit("M1 org build failed")
        time.sleep(2)
    raise SystemExit("M1 org build timed out")


def m1_fixture(name):
    with open(os.path.join(M1_FIXTURES, name), encoding="utf-8") as fh:
        return fh.read()


def m1_err_code(resp):
    errs = resp.get("errors") or []
    return errs[0].get("type") if errs and isinstance(errs[0], dict) else resp.get("type") or resp.get("error")


def m1_multipart(fields, filename, content):
    boundary = "----evenbooks" + secrets.token_hex(8)
    parts = []
    for k, v in fields.items():
        parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n')
    parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{filename}"\r\n'
                 f'Content-Type: text/csv\r\n\r\n{content}\r\n--{boundary}--\r\n')
    return "".join(parts).encode(), f"multipart/form-data; boundary={boundary}"


def m1_list(a, path, key):
    st, r = m1_req("GET", path, auth_=a)
    rows = r.get(key) or r.get("data") or []
    return rows if isinstance(rows, list) else []


def m1_account(a, slug=None, name=None):
    for acc in m1_list(a, "/accounts?structure=flat", "accounts"):
        if (slug and acc.get("slug") == slug) or (name and acc.get("name") == name):
            return acc
    return None


def m1m2_checks():
    a = m1_new_company()
    files = [("accounts", "accounts.csv"), ("customers", "customers.csv"), ("vendors", "vendors.csv"),
             ("items", "items.csv"), ("invoices", "open_invoices.csv"), ("bills", "unpaid_bills.csv")]
    expect_rows = {"accounts": 15, "customers": 4, "vendors": 2, "items": 3, "invoices": 2, "bills": 1}

    # Multipart upload path (dry run) for the chart of accounts.
    raw, ctype = m1_multipart({"conversion_date": M1_CONVERSION}, "accounts.csv", m1_fixture("accounts.csv"))
    st, dr = m1_req("POST", "/ob/migration/qbo/accounts/dry-run", auth_=a, raw=raw, content_type=ctype)
    acts = sorted({r.get("action") for r in dr.get("rows", [])})
    check("M1 accounts dry run (multipart) validates every row", st == 200 and dr.get("total_rows") == 15
          and dr.get("error_rows") == 0, f"{st} rows={dr.get('total_rows')} errors={dr.get('error_rows')} {acts}")

    # A broken file: per-row errors from the dry run, and commit refuses to write anything.
    bad = "Account,Type,Detail type\nZZ,Bank,Checking\nGood Bank,Bank,Checking\nOdd,Spaceship,\n"
    st, br = m1_req("POST", "/ob/migration/qbo/accounts/dry-run", {"content": bad}, a)
    codes = [[e["code"] for e in r["errors"]] for r in br.get("rows", [])]
    check("M1 dry run returns per-row errors", st == 200 and codes == [["ACCOUNT_NAME_INVALID"], [],
                                                                       ["ACCOUNT_TYPE_UNKNOWN"]], f"{st} {codes}")
    st, cr = m1_req("POST", "/ob/migration/qbo/accounts/commit", {"content": bad}, a)
    check("M1 commit refuses a file with errors", st == 400 and m1_err_code(cr) == "IMPORT_VALIDATION_FAILED"
          and m1_account(a, name="Good Bank") is None, f"{st} {m1_err_code(cr)}")
    # Migration external ids stay in the qbo namespace: an import cannot touch another integration's links.
    st, sr = m1_req("POST", "/ob/migration/qbo/accounts/commit",
                    {"content": "Account,Type,Detail type\nShop Bank,Bank,Checking\n", "source": "shop"}, a)
    check("M1 commit rejects a source outside the qbo namespace", st == 400
          and m1_err_code(sr) == "IMPORT_SOURCE_INVALID" and m1_account(a, name="Shop Bank") is None,
          f"{st} {m1_err_code(sr)}")

    first = {}
    for resource, fname in files:
        body = {"content": m1_fixture(fname), "conversion_date": M1_CONVERSION}
        st, dr = m1_req("POST", f"/ob/migration/qbo/{resource}/dry-run", body, a)
        check(f"M1 {resource} dry run clean", st == 200 and dr.get("error_rows") == 0
              and dr.get("total_rows") == expect_rows[resource],
              f"{st} rows={dr.get('total_rows')} errors={[r['errors'] for r in dr.get('rows', []) if r.get('errors')]}"[:300])
        st, cm = m1_req("POST", f"/ob/migration/qbo/{resource}/commit", body, a)
        first[resource] = cm
        check(f"M1 {resource} commit", st == 200 and cm.get("failed") == 0
              and cm.get("created", 0) + cm.get("matched", 0) + cm.get("updated", 0) == expect_rows[resource],
              f"{st} created={cm.get('created')} matched={cm.get('matched')} failed={cm.get('failed')} "
              f"{[r.get('error') for r in cm.get('rows', []) if r.get('error')]}"[:300])

    counts = lambda: (len(m1_list(a, "/customers?page_size=200", "customers")),
                      len(m1_list(a, "/vendors?page_size=200", "vendors")),
                      len(m1_list(a, "/items?page_size=200", "items")),
                      len(m1_list(a, "/sale-invoices?page_size=200", "sales_invoices")),
                      len(m1_list(a, "/bills?page_size=200", "bills")),
                      len(m1_list(a, "/accounts?structure=flat", "accounts")))
    before = counts()
    again_created = 0
    for resource, fname in files:
        st, cm = m1_req("POST", f"/ob/migration/qbo/{resource}/commit",
                        {"content": m1_fixture(fname), "conversion_date": M1_CONVERSION}, a)
        again_created += cm.get("created", 99) if st == 200 else 99
    after = counts()
    check("M1 re-committing every file creates nothing (idempotent)", again_created == 0 and before == after,
          f"created={again_created} before={before} after={after}")
    check("M1 imported lists have the expected sizes", before[0] == 4 and before[1] == 2 and before[2] == 3
          and before[3] == 2 and before[4] == 1, f"cust/vend/items/inv/bills/accts={before}")

    van = m1_account(a, name="Delivery Van")
    equip = m1_account(a, name="Equipment")
    check("M1 sub-account and detail type imported", bool(van and equip) and van.get("parent_account_id") == equip.get("id")
          and van.get("detail_type") == "vehicles" and van.get("account_type") == "fixed-asset",
          f"{(van or {}).get('parent_account_id')} {(equip or {}).get('id')} {(van or {}).get('detail_type')}")
    sub = next((c for c in m1_list(a, "/customers?page_size=200", "customers") if c.get("display_name") == "Spring Launch"), None)
    st, prof = m1_req("GET", f"/ob/customers/{(sub or {}).get('id')}/profile", auth_=a) if sub else (0, {})
    parent = next((c for c in m1_list(a, "/customers?page_size=200", "customers") if c.get("display_name") == "Maple Row Studio"), {})
    check("M1 sub-customer and terms imported", st == 200 and prof.get("parent_customer_id") == parent.get("id")
          and bool(prof.get("payment_term_id")),
          f"{st} parent={prof.get('parent_customer_id')} want {parent.get('id')} term={prof.get('payment_term_id')}")

    today = time.strftime("%Y-%m-%d")
    ar = call("GET", f"/reports/receivable-aging-summary?asDate={today}", auth=a)["data"]["total"]["total"]["amount"]
    ap = call("GET", f"/reports/payable-aging-summary?asDate={today}", auth=a)["data"]["total"]["total"]["amount"]
    check("M1 A/R equals the open invoices (1,500.00)", near(ar, 1500.00), f"got {ar}")
    check("M1 A/P equals the unpaid bills (450.00)", near(ap, 450.00), f"got {ap}")
    ar_acc = m1_account(a, slug="accounts-receivable")
    check("M1 A/R account balance equals the open invoices", near(float(ar_acc.get("amount") or 0), 1500.00),
          f"got {ar_acc.get('amount')}")
    obe0 = m1_account(a, slug="opening-balance-equity")
    harbor = next((c for c in m1_list(a, "/customers?page_size=200", "customers")
                   if c.get("display_name") == "Harbor Light Cafe"), {})
    st, r = m1_req("POST", "/sale-invoices", {"customerId": harbor.get("id"), "invoiceDate": "2026-01-10",
                                               "dueDate": "2026-01-10", "invoiceNo": "M1-OBE", "delivered": True,
                                               "entries": [{"index": 1, "description": "x", "quantity": 1, "rate": 5,
                                                            "sellAccountId": obe0["id"]}]}, a)
    check("M1 normal API invoices cannot credit Opening Balance Equity", st == 400
          and "ENTRIES_ACCOUNT_TYPE_INVALID" in json.dumps(r), f"{st} {m1_err_code(r)}")
    pl = call("GET", f"/reports/profit-loss-sheet?fromDate=2025-01-01&toDate={today}", auth=a)["data"]
    ni = row_total(pl, "NET_INCOME")
    check("M1 open items do not touch income or expense", near(ni or 0, 0), f"net income {ni}")

    names = {"Business Checking": (10000, 0), "Business Savings": (2500, 0), "Company Card": (0, 800),
             "Equipment Loan": (0, 5000), "Accounts Receivable (A/R)": (1500, 0), "Accounts Payable (A/P)": (0, 450)}
    lines = [{"account_name": n, "debit": dr_, "credit": cr_} for n, (dr_, cr_) in names.items()]
    ob = {"conversion_date": M1_CONVERSION, "lines": lines}

    st, pre = m1_req("POST", "/ob/migration/opening-balances/dry-run", ob, a)
    check("M2 dry run: plug to OBE 6,700.00, expected OBE 7,750.00, no conflicts",
          st == 200 and not pre.get("errors") and near(pre.get("opening_balance_equity"), 6700)
          and near(pre.get("expected_opening_balance_equity_balance"), 7750)
          and pre.get("conflicts", {}).get("count") == 0 and len(pre.get("skipped", [])) == 2,
          f"{st} obe={pre.get('opening_balance_equity')} exp={pre.get('expected_opening_balance_equity_balance')} "
          f"conf={pre.get('conflicts')} err={pre.get('errors')}"[:300])

    st, r = m1_req("POST", "/ob/migration/opening-balances",
                   {**ob, "lines": [*lines[:4], {"account_name": "Accounts Receivable (A/R)", "debit": 1800},
                                    lines[5]]}, a)
    check("M2 refuses A/R that differs from the open invoices", st == 400 and m1_err_code(r) == "OPENING_BALANCES_INVALID",
          f"{st} {m1_err_code(r)}")
    st, r = m1_req("POST", "/ob/migration/opening-balances",
                   {**ob, "lines": [*lines, {"account_name": "Opening Balance Equity", "credit": 7000}]}, a)
    check("M2 refuses an unbalanced trial balance", st == 400 and "UNBALANCED" in json.dumps(r), f"{st} {m1_err_code(r)}")
    st, r = m1_req("POST", "/ob/migration/opening-balances",
                   {**ob, "lines": [*lines, {"account_name": "Office Supplies", "debit": 1}]}, a)
    check("M2 refuses income/expense accounts", st == 400 and "ACCOUNT_NOT_BALANCE_SHEET" in json.dumps(r), f"{st}")

    # An unrelated transaction dated before the conversion date blocks posting unless forced.
    chk = m1_account(a, name="Business Checking")
    office = m1_account(a, name="Office Supplies")
    call("POST", "/expenses", {"referenceNo": "M1-EXP", "paymentDate": "2025-12-20", "paymentAccountId": chk["id"],
                               "publish": True, "categories": [{"index": 1, "expenseAccountId": office["id"],
                                                                "amount": 100}]}, a)
    st, r = m1_req("POST", "/ob/migration/opening-balances", ob, a)
    check("M2 refuses a conversion date after existing transactions", st == 409
          and m1_err_code(r) == "CONVERSION_DATE_AFTER_TRANSACTIONS", f"{st} {m1_err_code(r)}")
    st, posted = m1_req("POST", "/ob/migration/opening-balances", {**ob, "force": True}, a)
    check("M2 posts with force", st == 200 and posted.get("posted") is True and posted.get("created") is True,
          f"{st} {posted.get('journal_id')} {m1_err_code(posted)}")
    st, again = m1_req("POST", "/ob/migration/opening-balances", {**ob, "force": True}, a)
    check("M2 re-posting edits the same journal", st == 200 and again.get("created") is False
          and again.get("journal_id") == posted.get("journal_id"), f"{st} {again.get('journal_id')}")

    q2 = f"?fromDate=2025-01-01&toDate={today}"
    tbd = call("GET", "/reports/trial-balance-sheet" + q2, auth=a)["data"]
    # Ledger balance from the trial balance (credit-normal: balance is negative). The cached
    # accounts.amount is compared with it at the end of this section.
    obe_row = next((r for r in tbd.get("accounts", []) if r.get("name") == "Opening Balance Equity"), {})
    obe_bal = -(obe_row.get("balance") or 0)
    check("M2 Opening Balance Equity equals the expected 7,750.00 (ledger)", near(obe_bal, 7750.00),
          f"got {obe_bal} (debit {obe_row.get('debit')} credit {obe_row.get('credit')})")
    tb = tbd["total"]
    check("M1/M2 trial balance balances after the import", near(tb["debit"], tb["credit"]),
          f"debit={tb['debit']} credit={tb['credit']}")
    bs = call("GET", "/reports/balance-sheet" + q2, auth=a)["data"]
    assets_, le_ = row_total(bs, "ASSETS"), row_total(bs, "LIABILITY_EQUITY")
    # 9,900 + 2,500 + 1,500 = 13,900 assets; 800 + 5,000 + 450 liabilities; OBE 7,750 - 100 expense.
    check("M1/M2 balance sheet: assets 13,900.00 == liabilities + equity", near(assets_, 13900) and near(le_, 13900),
          f"assets={assets_} L+E={le_}")

    # Cached balances after engine edits and a void. Only this import posts bill lines to equity (the API
    # refuses them), and those lines used to be added to Opening Balance Equity's cached amount.
    def cached(label, ap_want, obe_want):
        accs = m1_list(a, "/accounts?structure=flat", "accounts")
        vends = m1_list(a, "/vendors?page_size=200", "vendors")
        drift = cb_drift(a, accs, m1_list(a, "/customers?page_size=200", "customers"), vends)
        amount = lambda slug: float(next((x.get("amount") for x in accs if x.get("slug") == slug), None) or 0)
        vendor = float(next((v.get("balance") for v in vends if v.get("display_name") == "Paper Trail Supply"),
                            None) or 0)
        got = (amount("accounts-payable"), amount("opening-balance-equity"), vendor)
        check(f"M1/M2 cached account and contact balances equal the ledger ({label})",
              bool(accs and vends) and not drift and near(got[0], ap_want) and near(got[1], obe_want)
              and near(got[2], ap_want), f"A/P, OBE, vendor={got} drift={drift}"[:400])

    cached("after the import and opening journal", 450, 7750)
    changed = m1_fixture("unpaid_bills.csv").replace("450.00", "525.00")
    st, cm = m1_req("POST", "/ob/migration/qbo/bills/commit",
                    {"content": changed, "conversion_date": M1_CONVERSION}, a)
    bill_id = next((r.get("id") for r in cm.get("rows") or []), None)
    check("M1 re-importing a bill with a changed amount updates it", st == 200 and cm.get("updated") == 1
          and cm.get("created") == 0 and cm.get("failed") == 0 and bool(bill_id), f"{st} {json.dumps(cm)[:200]}")
    cached("after re-importing the bill at 525.00", 525, 7675)
    st, r = m1_req("POST", f"/bills/{bill_id}/void", {"reason": "invariants"}, a)
    check("M1 the imported bill can be voided", st == 200, f"{st} {m1_err_code(r)}")
    cached("after voiding the bill", 0, 8200)


m1m2_checks()
# --- end M1/M2 migration checks ---
# ==== B4 recurring (Team Sales) ====
# Recurring templates for every type (docs/evenbooks/design/b4-recurring.md). Seed and checks stay in this section.
B4 = "/ob/recurring-transactions"


def b4_create(name, txn_type, payload, **schedule):
    body = {"name": f"{name} {secrets.token_hex(3)}", "txnType": txn_type, "payload": payload, **schedule}
    return call("POST", B4, body, auth)


def b4_runs(tid):
    return call("GET", f"{B4}/{tid}/runs", auth=auth)


def b4r_checks():
    from concurrent.futures import ThreadPoolExecutor
    # Re-read the company's "today": the run may have crossed New York midnight since d was set at start-up.
    d = datetime.datetime.now(zoneinfo.ZoneInfo(ORG_TZ)).date().isoformat()
    monthly = {"scheduleType": "scheduled", "frequency": "month", "repeatInterval": 1}
    ap0 = float(call("GET", f"/reports/payable-aging-summary?asDate={a4_add_days(d, 400)}",
                     auth=auth)["data"]["total"]["total"]["amount"])

    # 1. A scheduled bill due today is generated by the background scheduler, to the cent.
    bill_payload = {"vendorId": vend_id, "billDate": d, "dueDate": a4_add_days(d, 30), "exchangeRate": 1,
                    "entries": [{"index": 1, "itemId": item_id, "rate": "1234.56", "quantity": 1}]}
    bill_t = b4_create("B4 rent bill", "bill", bill_payload, startDate=d, **monthly)
    check("B4 template amount is exact (decimal, not float)", a4_get(bill_t, "amount") == "1234.56",
          str(a4_get(bill_t, "amount")))
    tid = bill_t["id"]
    runs = []
    for _ in range(45):
        runs = b4_runs(tid)
        if runs:
            break
        time.sleep(2)
    check("B4 background scheduler generates the due bill", len(runs) == 1 and runs[0]["occurrence_date"] == d,
          str(runs)[:160])
    if runs:
        bill = call("GET", f"/bills/{runs[0]['txn_id']}", auth=auth)
        check("B4 generated bill: total, date, due-date offset, posted",
              near(float(a4_get(bill, "total") or 0), 1234.56) and str(a4_get(bill, "bill_date"))[:10] == d
              and str(a4_get(bill, "due_date"))[:10] == a4_add_days(d, 30) and bool(a4_get(bill, "is_open")),
              f"total={a4_get(bill, 'total')} date={a4_get(bill, 'bill_date')} due={a4_get(bill, 'due_date')}")
    t = call("GET", f"{B4}/{tid}", auth=auth)
    check("B4 schedule advanced to the next month", a4_get(t, "previous_date") == d and a4_get(t, "next_date") > d
          and a4_get(t, "occurrences_count") == 1, f"prev={a4_get(t, 'previous_date')} next={a4_get(t, 'next_date')}")

    # 2. Six concurrent "run now" calls: six distinct occurrences, never the same date twice.
    def run_now(_):
        try:
            return call("POST", f"{B4}/{tid}/run", {}, auth)
        except RuntimeError as e:
            return {"error": str(e)}
    with ThreadPoolExecutor(max_workers=6) as pool:
        out = list(pool.map(run_now, range(6)))
    ok = [o for o in out if "txn_id" in o]
    errs = [o["error"] for o in out if "txn_id" not in o]
    runs = b4_runs(tid)
    dates = [r["occurrence_date"] for r in runs]
    check("B4 concurrent run-now: no occurrence generated twice", len(dates) == len(set(dates)), str(dates))
    check("B4 concurrent run-now: one transaction per successful call", len(runs) == 1 + len(ok) and len(ok) >= 1,
          f"ok={len(ok)} runs={len(runs)}")
    check("B4 concurrent run-now: every refused call says already generated (409)",
          all(" -> 409:" in e and "RECURRING_OCCURRENCE_ALREADY_GENERATED" in e for e in errs), str(errs)[:300])
    ap1 = float(call("GET", f"/reports/payable-aging-summary?asDate={a4_add_days(d, 400)}",
                     auth=auth)["data"]["total"]["total"]["amount"])
    check("B4 A/P grows by exactly runs x template amount", near(ap1 - ap0, 1234.56 * len(runs)),
          f"delta={ap1 - ap0:.2f} want={1234.56 * len(runs):.2f}")

    # 3. Pause blocks run-now and the scheduler; resume restarts from today onward.
    call("POST", f"{B4}/{tid}/pause", {}, auth)
    a4_expect_error("B4 run-now on a paused template is refused", "RECURRING_TEMPLATE_PAUSED", "POST",
                    f"{B4}/{tid}/run", {})
    res = call("POST", f"{B4}/{tid}/resume", {}, auth)
    check("B4 resume reactivates with a future next date", a4_get(res, "status") == "active"
          and a4_get(res, "next_date") > d, str(res)[:160])

    # 4. Unscheduled expense: Use creates transactions, schedule untouched.
    exp_t = b4_create("B4 supplies", "expense",
                      {"paymentDate": d, "paymentAccountId": bank["id"], "referenceNo": "B4",
                       "categories": [{"index": 1, "expenseAccountId": acct("Rent"), "amount": "333.33"}]},
                      scheduleType="unscheduled")
    u1 = call("POST", f"{B4}/{exp_t['id']}/use", {}, auth)
    u2 = call("POST", f"{B4}/{exp_t['id']}/use", {"date": a4_add_days(d, -1)}, auth)
    e2 = call("GET", f"/expenses/{u2['txn_id']}", auth=auth)
    after = call("GET", f"{B4}/{exp_t['id']}", auth=auth)
    check("B4 Use on an unscheduled template creates one transaction per click",
          u1["txn_id"] != u2["txn_id"] and len(b4_runs(exp_t["id"])) == 2, f"{u1} {u2}")
    check("B4 used expense: amount and chosen date", near(float(a4_get(e2, "total_amount") or a4_get(e2, "amount") or 0),
                                                         333.33)
          and str(a4_get(e2, "payment_date"))[:10] == a4_add_days(d, -1), str(e2)[:200])
    check("B4 Use leaves an unscheduled template without a schedule",
          a4_get(after, "next_date") is None and a4_get(after, "status") == "active", str(after)[:120])
    a4_expect_error("B4 run-now on an unscheduled template is refused", "RECURRING_TEMPLATE_UNSCHEDULED", "POST",
                    f"{B4}/{exp_t['id']}/run", {})

    # 5. Journal entries: unbalanced templates are refused; days in advance dates on the occurrence.
    a4_expect_error("B4 unbalanced journal template is refused", "RECURRING_JOURNAL_UNBALANCED", "POST", B4,
                    {"name": f"B4 bad je {secrets.token_hex(3)}", "txnType": "journal_entry", **monthly,
                     "startDate": d, "payload": {"date": d, "entries": [
                         {"index": 1, "accountId": acct("Rent"), "debit": 250.75},
                         {"index": 2, "accountId": bank["id"], "credit": 250.70}]}})
    start = a4_add_days(d, 3)
    je_t = b4_create("B4 depreciation", "journal_entry",
                     {"date": d, "entries": [{"index": 1, "accountId": acct("Rent"), "debit": "250.75"},
                                             {"index": 2, "accountId": bank["id"], "credit": "250.75"}]},
                     startDate=start, daysInAdvance=5, **monthly)
    check("B4 days in advance: trigger date is N days before the occurrence",
          a4_get(je_t, "next_date") == start and a4_get(je_t, "trigger_date") == a4_add_days(start, -5), str(je_t)[:200])
    je_runs = []
    for _ in range(45):
        je_runs = b4_runs(je_t["id"])
        if je_runs:
            break
        time.sleep(2)
    if je_runs:
        je = call("GET", f"/manual-journals/{je_runs[0]['txn_id']}", auth=auth)
        check("B4 journal created in advance, dated on the occurrence, balanced amount",
              str(a4_get(je, "date"))[:10] == start and near(float(a4_get(je, "amount") or 0), 250.75), str(je)[:200])
    else:
        check("B4 journal created in advance by the scheduler", False, "no run after 90s")

    # 6. Reminder templates appear in the reminder list and are never auto-posted.
    rem_t = b4_create("B4 reminder invoice", "invoice",
                      {"customerId": cust_id, "invoiceDate": d, "dueDate": a4_add_days(d, 15),
                       "entries": [{"index": 1, "itemId": item_id, "rate": "45.10", "quantity": 2}]},
                      scheduleType="reminder", frequency="month", repeatInterval=1, startDate=a4_add_days(d, 2),
                      remindDaysBefore=3)
    rem = call("GET", f"{B4}/reminders", auth=auth)
    check("B4 reminder template is listed on its remind date", any(r["id"] == rem_t["id"] for r in rem), str(rem)[:120])
    run = call("POST", f"{B4}/{rem_t['id']}/run", {}, auth)
    inv = call("GET", f"/sale-invoices/{run['txn_id']}", auth=auth)
    check("B4 invoice from a reminder: posted, dated, due offset kept, total exact",
          bool(a4_get(inv, "is_delivered")) and str(a4_get(inv, "invoice_date"))[:10] == a4_add_days(d, 2)
          and str(a4_get(inv, "due_date"))[:10] == a4_add_days(d, 17) and near(float(a4_get(inv, "total") or 0), 90.20),
          f"{a4_get(inv, 'invoice_date')} {a4_get(inv, 'due_date')} {a4_get(inv, 'total')}")

    # 7. Every other type posts through its engine module (Use on an unscheduled template).
    savings = by_name.get("Saving Bank Account")
    others = {
        "sales_receipt": {"customerId": cust_id, "receiptDate": d, "depositAccountId": bank["id"],
                          "entries": [{"index": 1, "itemId": item_id, "rate": 45, "quantity": 1}]},
        "estimate": {"customerId": cust_id, "estimateDate": d, "expirationDate": a4_add_days(d, 30),
                     "entries": [{"index": 1, "itemId": item_id, "rate": 45, "quantity": 1}]},
        "credit_memo": {"customerId": cust_id, "creditNoteDate": d,
                        "entries": [{"index": 1, "itemId": item_id, "rate": 10, "quantity": 1}]},
        "vendor_credit": {"vendorId": vend_id, "vendorCreditDate": d,
                          "entries": [{"index": 1, "itemId": item_id, "rate": 10, "quantity": 1}]},
        "transfer": {"date": d, "amount": "400.00", "cashflowAccountId": bank["id"],
                     "creditAccountId": savings["id"] if savings else bank["id"], "description": "B4 transfer"},
    }
    for txn_type, payload in others.items():
        try:
            t = b4_create(f"B4 {txn_type}", txn_type, payload, scheduleType="unscheduled")
            u = call("POST", f"{B4}/{t['id']}/use", {}, auth)
            check(f"B4 Use creates a {txn_type}", bool(u.get("txn_id")) and len(b4_runs(t["id"])) == 1, str(u)[:120])
        except RuntimeError as e:
            check(f"B4 Use creates a {txn_type}", False, str(e)[:200])

    # 8. A failure that cannot fix itself (here: the vendor no longer exists) pauses the template at once with
    #    last_error, posts nothing and does not advance, instead of retrying on every scan.
    gone_t = b4_create("B4 missing vendor", "bill",
                       {**bill_payload, "vendorId": 987654321}, startDate=d, **monthly)
    gone = gone_t
    for _ in range(45):
        gone = call("GET", f"{B4}/{gone_t['id']}", auth=auth)
        if a4_get(gone, "status") != "active":
            break
        time.sleep(2)
    check("B4 terminal failure pauses the template at once with last_error, nothing posted, not advanced",
          a4_get(gone, "status") == "paused" and bool(a4_get(gone, "last_error"))
          and a4_get(gone, "next_date") == d and not b4_runs(gone_t["id"]),
          f"status={a4_get(gone, 'status')} err={a4_get(gone, 'last_error')} next={a4_get(gone, 'next_date')}"[:240])

    # 9. The scheduler races manual runs: saving a template due today enqueues the scan at once, while four
    #    run-now calls go out together. Today's occurrence exists exactly once whoever wins it.
    race_t = b4_create("B4 race bill", "bill", bill_payload, startDate=d, **monthly)
    rid = race_t["id"]

    def race_run(_):
        try:
            return call("POST", f"{B4}/{rid}/run", {}, auth)
        except RuntimeError as e:
            return {"error": str(e)}
    with ThreadPoolExecutor(max_workers=4) as pool:
        rout = list(pool.map(race_run, range(4)))
    rok = [o for o in rout if "txn_id" in o]
    rerr = [o["error"] for o in rout if "txn_id" not in o]
    rdates = []
    for _ in range(30):
        rdates = [r["occurrence_date"] for r in b4_runs(rid)]
        if d in rdates:
            break
        time.sleep(2)
    time.sleep(5)  # let a scheduler job that is still running finish
    rdates = [r["occurrence_date"] for r in b4_runs(rid)]
    check("B4 scheduler vs run-now: today's occurrence exactly once, no date twice",
          rdates.count(d) == 1 and len(rdates) == len(set(rdates)), str(sorted(rdates)))
    check("B4 scheduler vs run-now: runs = successful calls + at most one scheduler run",
          len(rdates) in (len(rok), len(rok) + 1), f"ok={len(rok)} runs={len(rdates)}")
    check("B4 scheduler vs run-now: every refused call says already generated (409)",
          all(" -> 409:" in e and "RECURRING_OCCURRENCE_ALREADY_GENERATED" in e for e in rerr), str(rerr)[:300])

    # 10. A start date already in the past (yesterday, company time). Missed periods are not back-filled
    #     (b4-recurring.md), but a due occurrence is never skipped: a daily template's first occurrence is today and
    #     the scheduler generates it; a monthly one waits for next month's anchor day without posting anything.
    yday = a4_add_days(d, -1)
    daily_t = b4_create("B4 past-start daily bill", "bill", bill_payload, startDate=yday, scheduleType="scheduled",
                        frequency="day", repeatInterval=1)
    month_t = b4_create("B4 past-start monthly bill", "bill", bill_payload, startDate=yday, **monthly)
    check("B4 past start: next date is the first occurrence on or after today",
          a4_get(daily_t, "next_date") == d and a4_get(month_t, "next_date") > d,
          f"daily={a4_get(daily_t, 'next_date')} monthly={a4_get(month_t, 'next_date')} today={d}")
    pruns = []
    for _ in range(45):
        pruns = b4_runs(daily_t["id"])
        if pruns:
            break
        time.sleep(2)
    time.sleep(3)  # a second (wrong) occurrence would appear in the same pass
    pruns = [r["occurrence_date"] for r in b4_runs(daily_t["id"])]
    check("B4 past start: the scheduler generates today's occurrence once, no back-fill",
          pruns == [d] and not b4_runs(month_t["id"]), f"daily={pruns} monthly={b4_runs(month_t['id'])}")

    # 11. Tenant isolation: a second organization sees none of these templates and cannot touch them by id.
    email2 = f"eval-{secrets.token_hex(4)}@example.com"
    call("POST", "/auth/signup", {"first_name": "Eval", "last_name": "Other", "email": email2, "password": pw})
    s2 = call("POST", "/auth/signin", {"email": email2, "password": pw})
    auth2 = {"token": s2["access_token"], "org": s2["organization_id"]}
    job2 = call("POST", "/organization/build", {"name": "Demo Other Company", "location": "US",
                                                "base_currency": "USD", "timezone": ORG_TZ,
                                                "fiscal_year": "january", "language": "en"}, auth2)["data"]
    job2_id = job2.get("job_id") or job2.get("jobId")
    for _ in range(90):
        st2 = call("GET", f"/organization/build/{job2_id}", auth=auth2)
        if st2.get("is_completed") or st2.get("is_failed"):
            break
        time.sleep(2)
    lst2 = call("GET", B4, auth=auth2)
    rows2 = lst2.get("data", lst2) if isinstance(lst2, dict) else lst2
    check("B4 tenant isolation: a second organization lists no templates", rows2 == [], str(lst2)[:160])
    for method, path in (("GET", f"{B4}/{tid}"), ("POST", f"{B4}/{tid}/run"), ("GET", f"{B4}/{tid}/runs")):
        try:
            res2 = call(method, path, {} if method == "POST" else None, auth2)
            check(f"B4 tenant isolation: {method} {path} from another organization is 404", False, str(res2)[:160])
        except RuntimeError as e:
            check(f"B4 tenant isolation: {method} {path} from another organization is 404", " -> 404:" in str(e),
                  str(e)[:160])

    tb4 = call("GET", "/reports/trial-balance-sheet" + f"?fromDate={d[:4]}-01-01&toDate={a4_add_days(d, 400)}",
               auth=auth)["data"]["total"]
    check("B4 trial balance still balances", near(tb4["debit"], tb4["credit"]),
          f"debit={tb4['debit']} credit={tb4['credit']}")


b4r_checks()
# ==== end B4 ====


# --- B4 year-end --- Fiscal year and year-end close (docs/evenbooks/design/b4-year-end-close.md)
# Runs last, on an isolated stretch of history (2019-2020) before any other seeded activity.
def b4_find(nodes, pred):
    for n in nodes or []:
        if pred(n):
            return n
        hit = b4_find(n.get("children"), pred)
        if hit:
            return hit
    return None


def b4_bs(to_date, extra=""):
    data = call("GET", f"/reports/balance-sheet?fromDate={to_date[:4]}-01-01&toDate={to_date}{extra}", auth=auth)["data"]
    re = b4_find(data, lambda n: n.get("id") == b4_re_id and n.get("node_type", n.get("nodeType")) != "NET_INCOME")
    ni = b4_find(data, lambda n: n.get("id") == "NET_INCOME")
    return data, re, ni


def b4_amt(node):
    return node["total"]["amount"] if node else None


def b4_pl_net(from_date, to_date):
    return row_total(call("GET", f"/reports/profit-loss-sheet?fromDate={from_date}&toDate={to_date}", auth=auth)["data"],
                     "NET_INCOME")


def b4_journal(no, day, debit_id, credit_id, amount, headers=None):
    return a1_call("POST", "/manual-journals", {
        "date": day, "journalNumber": no, "publish": True, "description": "B4 year-end check",
        "entries": [{"index": 1, "accountId": debit_id, "debit": amount, "credit": 0},
                    {"index": 2, "accountId": credit_id, "debit": 0, "credit": amount}]}, headers)


def b4_set_month(m):
    st, r = a1_call("PUT", "/ob/fiscal-year", {"start_month": m})
    return st, r.get("data", {})


def b4_report(params):
    """Balance Sheet with raw query params, returning (assets, L+E, RE, NI) nodes."""
    data = call("GET", f"/reports/balance-sheet?{params}", auth=auth)["data"]
    top = lambda i: next((n for n in data if n.get("id") == i), None)
    re = b4_find(data, lambda n: n.get("id") == b4_re_id and n.get("node_type", n.get("nodeType")) != "NET_INCOME")
    return top("ASSETS"), top("LIABILITY_EQUITY"), re, b4_find(data, lambda n: n.get("id") == "NET_INCOME")


def b4_val(node, key="total"):
    """A node's amount in the total column or a comparison column (previous_year / previous_period)."""
    if not node:
        return 0
    camel = {"previous_year": "previousYear", "previous_period": "previousPeriod"}.get(key, key)
    v = node.get(key) or node.get(camel)
    return round(v["amount"], 2) if v else None


def b4_hcols(node, key="total"):
    """A node's date-period column amounts (optionally a comparison inside each column)."""
    camel = {"previous_year": "previousYear", "previous_period": "previousPeriod"}.get(key, key)
    cols = (node or {}).get("horizontal_totals") or (node or {}).get("horizontalTotals") or []
    return [round((c.get(key) or c.get(camel) or {}).get("amount", float("nan")), 2) for c in cols]


def b4_asof(day, extra=""):
    """RE and NI as an as-of (total column) Balance Sheet shows them on `day`."""
    _, re, ni = b4_bs(day, extra)
    return round(b4_amt(re) or 0, 2), round(b4_amt(ni) or 0, 2)


def b4_roll_crossing_checks():
    """Balance Sheet variants whose dates cross a fiscal-year roll (April start): each balances and agrees with as-of."""
    base = "fromDate=2020-01-01&toDate=2020-06-30"
    # Total column + previous year + previous period. PP of a 182-day range ending 2020-06-30 ends 2019-12-31.
    for label, basis in (("accrual", ""), ("cash", "&basis=cash")):
        a, le, re, ni = b4_report(base + "&previousYear=true&previousPeriod=true" + basis)
        for col, day in (("total", "2020-06-30"), ("previous_year", "2019-06-30"), ("previous_period", "2019-12-31")):
            want = b4_asof(day, basis)
            got = (b4_val(re, col) or 0, b4_val(ni, col) or 0)
            check(f"B4: {label} BS from 2020-01-01, {col} column balances",
                  None not in (b4_val(a, col), b4_val(le, col)) and near(b4_val(a, col), b4_val(le, col)),
                  f"assets={b4_val(a, col)} L+E={b4_val(le, col)}")
            check(f"B4: {label} BS from 2020-01-01, {col} column RE/NI = as of {day}", near(got[0], want[0])
                  and near(got[1], want[1]), f"got RE/NI={got} as-of={want}")
    check("B4: as-of figures across the roll (2019-06-30, 2019-12-31, 2020-06-30)",
          (b4_asof("2019-06-30"), b4_asof("2019-12-31"), b4_asof("2020-06-30")) == ((750, 500), (750, 500), (1250, 0)),
          str((b4_asof("2019-06-30"), b4_asof("2019-12-31"), b4_asof("2020-06-30"))))

    # Month columns starting after the 2019-04 roll (opening balances carry it), with previous-year columns.
    a, le, re, ni = b4_report(base + "&displayColumnsType=date_periods&displayColumnsBy=month&previousYear=true")
    month_ends = ["2020-01-31", "2020-02-29", "2020-03-31", "2020-04-30", "2020-05-31", "2020-06-30"]
    want = [b4_asof(d) for d in month_ends]
    check("B4: month columns from 2020-01-01 balance in every column",
          len(b4_hcols(a)) == 6 and all(near(x, y) for x, y in zip(b4_hcols(a), b4_hcols(le))),
          f"assets={b4_hcols(a)} L+E={b4_hcols(le)}")
    check("B4: month columns from 2020-01-01 carry the 2019-04 roll and roll again in April",
          list(zip(b4_hcols(re), b4_hcols(ni))) == want
          and want == [(750, 500)] * 3 + [(1250, 0)] * 3, f"RE={b4_hcols(re)} NI={b4_hcols(ni)} as-of={want}")
    py_want = [b4_asof(d.replace("2020", "2019", 1).replace("2019-02-29", "2019-02-28")) for d in month_ends]
    check("B4: previous-year month columns balance",
          all(near(x, y) for x, y in zip(b4_hcols(a, "previous_year"), b4_hcols(le, "previous_year")))
          and len(b4_hcols(a, "previous_year")) == 6,
          f"assets={b4_hcols(a, 'previous_year')} L+E={b4_hcols(le, 'previous_year')}")
    check("B4: previous-year month columns roll the 2018-19 year in April 2019",
          list(zip(b4_hcols(re, "previous_year"), b4_hcols(ni, "previous_year"))) == py_want,
          f"RE={b4_hcols(re, 'previous_year')} NI={b4_hcols(ni, 'previous_year')} as-of={py_want}")

    # Calendar-year columns with an April fiscal start: each year column shows the roll inside it.
    a, le, re, ni = b4_report("fromDate=2019-01-01&toDate=2020-06-30&displayColumnsType=date_periods&displayColumnsBy=year")
    want = [b4_asof("2019-12-31"), b4_asof("2020-06-30")]
    check("B4: year columns (April start) balance in every column",
          len(b4_hcols(a)) == 2 and all(near(x, y) for x, y in zip(b4_hcols(a), b4_hcols(le))),
          f"assets={b4_hcols(a)} L+E={b4_hcols(le)}")
    check("B4: year columns (April start) RE/NI = as-of year-end figures",
          list(zip(b4_hcols(re), b4_hcols(ni))) == want, f"RE={b4_hcols(re)} NI={b4_hcols(ni)} as-of={want}")


def b4_checks():
    global b4_re_id
    b4_re_id = acct("Retained Earnings")
    income_id, rent_id = acct("Sales of Product Income"), acct("Rent")
    a1_call("DELETE", "/closing-date")

    st, fy = b4_set_month(4)
    check("B4: set fiscal year start month to April", st == 200 and fy.get("start_month") == 4, f"status={st} {str(fy)[:160]}")
    st, r = a1_call("PUT", "/ob/fiscal-year", {"start_month": 13})
    check("B4: start month outside 1-12 is refused", st == 400, f"status={st}")
    st, r = a1_call("GET", "/ob/fiscal-year?date=2028-02-15")
    fyv = r.get("data", {})
    check("B4: fiscal periods for an April year (leap-year end)",
          fyv.get("this_fiscal_year") == {"from": "2027-04-01", "to": "2028-03-31"}
          and fyv.get("last_fiscal_year") == {"from": "2026-04-01", "to": "2027-03-31"}, str(fyv)[:200])

    # Worked example: FY ending 2019-03-31 earns 1000 - 300 = 700; 500 in the next year; 50 posted straight to RE.
    posts = [b4_journal("B4-1", "2019-02-10", bank["id"], income_id, 1000),
             b4_journal("B4-2", "2019-03-05", rent_id, bank["id"], 300),
             b4_journal("B4-3", "2019-05-01", bank["id"], income_id, 500),
             b4_journal("B4-4", "2019-06-01", bank["id"], b4_re_id, 50)]
    check("B4: seed journals across the fiscal-year boundary", all(st in (200, 201) for st, _ in posts),
          str([st for st, _ in posts]))

    as_of = "2019-06-30"
    data, re, ni = b4_bs(as_of)
    assets, le = row_total(data, "ASSETS"), row_total(data, "LIABILITY_EQUITY")
    check("B4: balance sheet balances after the fiscal-year boundary", near(assets, le), f"assets={assets} L+E={le}")
    prior = b4_pl_net("1900-01-01", "2019-03-31")
    check("B4: retained earnings = posted RE + cumulative prior-year net income",
          near(b4_amt(re), 50 + prior) and near(prior, 700), f"RE={b4_amt(re)} prior_ni={prior}")
    fytd = b4_pl_net("2019-04-01", as_of)
    check("B4: P&L resets at the fiscal-year start (BS net income = P&L fiscal year-to-date)",
          near(b4_amt(ni), fytd) and near(fytd, 500), f"bs_net_income={b4_amt(ni)} pl_fytd={fytd}")
    eq = a1_call("GET", f"/ob/year-end/equity?as_of={as_of}")[1].get("data", {})
    check("B4: equity endpoint agrees with the balance sheet",
          near(float(eq.get("retained_earnings", "nan")), b4_amt(re)) and near(float(eq.get("net_income", "nan")), b4_amt(ni))
          and eq.get("fiscal_year_start") == "2019-04-01", str(eq)[:240])

    # Last day of the old year: the year's profit is still Net Income, nothing rolled yet.
    _, re_end, ni_end = b4_bs("2019-03-31")
    check("B4: on the fiscal year-end date the year is still in Net Income", near(b4_amt(ni_end), 700) and near(b4_amt(re_end) or 0, 0),
          f"RE={b4_amt(re_end)} NI={b4_amt(ni_end)}")

    # Next boundary: as of 2020-06-30 both years are in RE and current NI is 0.
    data2, re2, ni2 = b4_bs("2020-06-30")
    check("B4: balance sheet balances one more year on", near(row_total(data2, "ASSETS"), row_total(data2, "LIABILITY_EQUITY")))
    check("B4: two closed years roll into retained earnings", near(b4_amt(re2), 1250) and near(b4_amt(ni2), 0),
          f"RE={b4_amt(re2)} NI={b4_amt(ni2)}")

    # Month columns agree with the as-of figures (virtual entry lands in April).
    datap, rep, nip = b4_bs(as_of, "&displayColumnsType=date_periods&displayColumnsBy=month")
    cols = lambda n: [round(c["total"]["amount"], 2)
                      for c in ((n or {}).get("horizontal_totals") or (n or {}).get("horizontalTotals") or [])]
    check("B4: month columns roll the year into RE in April", cols(rep)[-4:] == [0, 700, 700, 750] and cols(nip)[-4:] == [700, 0, 500, 500],
          f"RE={cols(rep)} NI={cols(nip)}")

    b4_roll_crossing_checks()

    # Changing the start month re-cuts the split; total equity is unchanged.
    eq_total = b4_amt(re) + b4_amt(ni)
    st, _ = b4_set_month(1)
    _, re_j, ni_j = b4_bs(as_of)
    check("B4: changing the start month moves RE/NI but not total equity",
          st == 200 and near(b4_amt(ni_j), 1200) and near(b4_amt(re_j), 50) and near(b4_amt(re_j) + b4_amt(ni_j), eq_total),
          f"RE={b4_amt(re_j)} NI={b4_amt(ni_j)}")
    time.sleep(2)
    st_a, rows = a1_audit_rows("FiscalYear")
    check("B4: fiscal year change is audit-logged", st_a == 200 and len(rows) >= 2, f"status={st_a} rows={len(rows)}")

    # Close the books (A1 closing date) protects the closed year.
    pw = "Close-" + secrets.token_urlsafe(8)
    st, _ = a1_call("PUT", "/closing-date", {"closing_date": "2019-12-31", "mode": "password", "password": pw})
    st2, r2 = b4_journal("B4-5", "2019-12-15", bank["id"], income_id, 1)
    check("B4: closed year needs the closing-date password", st == 200 and st2 == 400
          and a1_error_type(r2) == "CLOSING_DATE_PASSWORD_REQUIRED", f"set={st} post={st2} {a1_error_type(r2)}")
    a1_call("DELETE", "/closing-date")


b4_checks()
# --- end B4 year-end ---


# --- C2 --- Sales tax: agencies, combined rates, liability report, filing, payments (docs/evenbooks/design/c2-sales-tax.md)
# Runs last; it only adds documents. Amounts are deltas so earlier sections may add tax of their own.
def c2_id(res):
    return res.get("id") or (res.get("data") or {}).get("id") or res.get("tax_rate_id")


def c2_liability(qs=""):
    return a5_unwrap(call("GET", "/ob/sales-tax/liability" + qs, auth=auth))


def c2_agency(rep, agency_id):
    return next((a for a in rep["agencies"] if a["agency_id"] == agency_id), None)


def c2_reconciles(rep):
    # Purchase tax is not netted against agencies (US sales tax), so it is the reconciling item.
    return near(float(rep["totals"]["owed"]) + float(rep["purchase_tax"]), float(rep["ledger_balance"]))


def c2_account_of_type(*types):
    return next(a["id"] for a in accounts
                if (a.get("account_type") or a.get("accountType")) in types and a.get("active", True))


def c2_checks():
    tag = secrets.token_hex(3)
    year, month = int(d[:4]), int(d[5:7])
    q_start = f"{year}-{((month - 1) // 3) * 3 + 1:02d}-01"
    mk_rate = lambda name, rate: c2_id(call("POST", "/tax-rates", {"name": f"{name} {tag}", "code": f"C2-{name}-{tag}",
                                                                  "rate": rate, "active": True}, auth))
    state_r, county_r, orphan_r = mk_rate("State", 6.25), mk_rate("County", 1.5), mk_rate("Orphan", 2)
    mk_agency = lambda name: c2_id(call("POST", "/ob/sales-tax/agencies", {
        "name": f"{name} {tag}", "filing_frequency": "quarterly", "start_date": f"{year}-01-01"}, auth))
    state_a, county_a = mk_agency("State Revenue Dept (example)"), mk_agency("County Tax Office (example)")
    a4_expect_error("C2 agency name is unique", "TAX_AGENCY_NAME_EXISTS", "POST", "/ob/sales-tax/agencies",
                    {"name": f"State Revenue Dept (example) {tag}", "filing_frequency": "monthly"})
    a4_expect_error("C2 agency start must be the 1st of a month", "TAX_PERIOD_START_INVALID", "POST",
                    "/ob/sales-tax/agencies", {"name": f"Bad {tag}", "filing_frequency": "monthly",
                                               "start_date": f"{year}-01-15"})
    call("PUT", f"/ob/sales-tax/rates/{state_r}/agency", {"agency_id": state_a}, auth)
    call("PUT", f"/ob/sales-tax/rates/{county_r}/agency", {"agency_id": county_a}, auth)
    a4_expect_error("C2 combined rate needs agencies on every component", "COMPONENT_AGENCY_REQUIRED", "POST",
                    "/ob/sales-tax/combined-rates", {"name": f"Bad {tag}", "code": f"C2-BAD-{tag}",
                                                     "component_ids": [state_r, orphan_r]})
    comb = a5_unwrap(call("POST", "/ob/sales-tax/combined-rates", {
        "name": f"Springfield {tag}", "code": f"C2-SPR-{tag}", "component_ids": [state_r, county_r]}, auth))
    comb_r = comb["tax_rate_id"]
    check("C2 combined rate = sum of components (7.75)", near(float(comb["rate"]), 7.75) and comb["is_combined"]
          and [c["tax_rate_id"] for c in comb["components"]] == [state_r, county_r], str(comb)[:200])
    a4_expect_error("C2 a combined rate has no agency of its own", "TAX_RATE_IS_COMBINED", "PUT",
                    f"/ob/sales-tax/rates/{comb_r}/agency", {"agency_id": state_a})
    a4_expect_error("C2 component rate percentage is locked", "COMPONENT_RATE_IN_COMBINED", "PUT",
                    f"/tax-rates/{state_r}", {"name": f"State {tag}", "code": f"C2-State-{tag}", "rate": 6.5,
                                              "active": True})

    rep0 = c2_liability()
    s0, c0 = c2_agency(rep0, state_a), c2_agency(rep0, county_a)
    check("C2 liability totals owed == purchase tax == Sales Tax Payable balance (before)",
          c2_reconciles(rep0),
          f"owed={rep0['totals']['owed']} purchase_tax={rep0['purchase_tax']} ledger={rep0['ledger_balance']}")

    # Invoice 1,000.00 at Springfield 7.75%: tax 77.50 split State 62.50 / County 15.00.
    c2_invoice = lambda no, **extra: {"customer_id": cust_id, "invoice_date": d, "due_date": d, "delivered": True,
                                      "invoice_no": no, "entries": [{"index": 1, "item_id": item_id, "rate": 1000,
                                                                     "quantity": 1, "tax_rate_id": comb_r}],
                                      **extra}
    inv_id = c2_id(call("POST", "/sale-invoices", c2_invoice(f"C2-{tag}"), auth))
    rep1 = c2_liability()
    s1, c1 = c2_agency(rep1, state_a), c2_agency(rep1, county_a)
    check("C2 combined tax split to State 62.50", near(s1["collected"] - s0["collected"], 62.5), str(s1))
    check("C2 combined tax split to County 15.00", near(c1["collected"] - c0["collected"], 15.0), str(c1))
    check("C2 liability totals owed == purchase tax == Sales Tax Payable balance (after invoice)",
          c2_reconciles(rep1),
          f"owed={rep1['totals']['owed']} purchase_tax={rep1['purchase_tax']} ledger={rep1['ledger_balance']}")

    bank_before = a5_balance(bank["id"])
    pay = a5_unwrap(call("POST", "/ob/sales-tax/payments", {
        "agency_id": state_a, "period_start": q_start, "payment_date": d, "amount": 62.5, "bank_account_id": bank["id"],
        "reference_no": f"TP-{tag}"}, auth))
    check("C2 tax payment credits the bank 62.50", near(bank_before - a5_balance(bank["id"]), 62.5))
    income_acct = c2_account_of_type("other-income", "income")
    expense_acct = c2_account_of_type("other-expense", "expense")
    adj_dec = a5_unwrap(call("POST", "/ob/sales-tax/adjustments", {
        "agency_id": county_a, "period_start": q_start, "adjustment_date": d, "amount": -1, "account_id": income_acct,
        "reason": "credit"}, auth))
    call("POST", "/ob/sales-tax/adjustments", {"agency_id": county_a, "period_start": q_start, "adjustment_date": d,
                                               "amount": 5, "account_id": expense_acct,
                                               "reason": "penalty_interest"}, auth)
    rep2 = c2_liability()
    s2, c2 = c2_agency(rep2, state_a), c2_agency(rep2, county_a)
    check("C2 State owed back to before after paying 62.50", near(s2["owed"], s0["owed"]), str(s2))
    check("C2 County owed = 15.00 - 1.00 + 5.00", near(c2["owed"] - c0["owed"], 19.0) and
          near(c2["adjusted"] - c0["adjusted"], 4.0), str(c2))
    check("C2 liability totals owed == purchase tax == Sales Tax Payable balance (after payment and adjustments)",
          c2_reconciles(rep2),
          f"owed={rep2['totals']['owed']} purchase_tax={rep2['purchase_tax']} ledger={rep2['ledger_balance']}")
    check("C2 owed = collected + adjusted - paid for every agency",
          all(near(a["owed"], a["collected"] + a["adjusted"] - a["paid"]) for a in rep2["agencies"]))
    tb = call("GET", "/reports/trial-balance-sheet" + q, auth=auth)["data"]["total"]
    check("C2 trial balance balances after tax payment and adjustments", near(tb["debit"], tb["credit"]),
          f"debit={tb['debit']} credit={tb['credit']}")

    # Filing periods.
    a4_expect_error("C2 period start must be one of the agency's periods", "TAX_PERIOD_INVALID", "POST",
                    f"/ob/sales-tax/agencies/{county_a}/periods/file", {"period_start": f"{year}-02-01"})
    call("POST", f"/ob/sales-tax/agencies/{county_a}/periods/file", {"period_start": q_start}, auth)
    per = a5_unwrap(call("GET", f"/ob/sales-tax/agencies/{county_a}/periods", auth=auth))
    cur = next((p for p in per["periods"] if p["period_start"] == q_start), None)
    check("C2 period listed as filed with its amounts", cur is not None and cur["status"] == "filed"
          and near(cur["owed"], cur["collected"] + cur["adjusted"] - cur["paid"])
          and near(cur["filed_amounts"]["owed"], cur["owed"]), str(cur)[:200])
    a4_expect_error("C2 adjustment on a filed period rejected", "TAX_PERIOD_FILED", "POST",
                    "/ob/sales-tax/adjustments", {"agency_id": county_a, "period_start": q_start,
                                                  "adjustment_date": d, "amount": 2, "account_id": expense_acct,
                                                  "reason": "other"})
    a4_expect_error("C2 voiding an adjustment of a filed period rejected", "TAX_PERIOD_FILED", "POST",
                    f"/ob/sales-tax/payments/{adj_dec['id']}/void", {})
    a4_expect_error("C2 filing twice rejected", "TAX_PERIOD_FILED", "POST",
                    f"/ob/sales-tax/agencies/{county_a}/periods/file", {"period_start": q_start})
    # Tax return lock: sales tax may not land in (or leave) a filed period.
    a4_expect_error("C2 lock: new invoice taxed into a filed period rejected", "SALES_TAX_PERIOD_FILED", "POST",
                    "/sale-invoices", c2_invoice(f"C2-L-{tag}"))
    a4_expect_error("C2 lock: editing an invoice in a filed period rejected", "SALES_TAX_PERIOD_FILED", "PUT",
                    f"/sale-invoices/{inv_id}", c2_invoice(f"C2-{tag}", reference_no="edited"))
    # A1 forbids deleting posted documents, so either guard may answer first; the lock itself is proven by void below.
    st_del, r_del = a1_call("DELETE", f"/sale-invoices/{inv_id}")
    check("C2 lock: deleting an invoice in a filed period rejected",
          st_del >= 400 and any(c in json.dumps(r_del)
                                for c in ("SALES_TAX_PERIOD_FILED", "POSTED_DOCUMENT_CANNOT_BE_DELETED")),
          f"{st_del} {str(r_del)[:160]}")
    # The A1 void flow must not bypass the lock: the error rolls the whole void back.
    tb_v0 = call("GET", "/reports/trial-balance-sheet" + q, auth=auth)["data"]["total"]
    st_v, r_v = a1_call("POST", f"/sale-invoices/{inv_id}/void", {"reason": "C2 lock"})
    check("C2 lock: voiding an invoice in a filed period rejected",
          st_v >= 400 and "SALES_TAX_PERIOD_FILED" in json.dumps(r_v), f"{st_v} {str(r_v)[:160]}")
    st_g, _ = a1_call("GET", f"/sale-invoices/{inv_id}/void")
    check("C2 lock: rejected void leaves the invoice un-voided", st_g == 404, str(st_g))
    tb_v1 = call("GET", "/reports/trial-balance-sheet" + q, auth=auth)["data"]["total"]
    check("C2 lock: rejected void leaves the trial balance unchanged",
          near(tb_v0["debit"], tb_v1["debit"]) and near(tb_v0["credit"], tb_v1["credit"]),
          f"before={tb_v0['debit']}/{tb_v0['credit']} after={tb_v1['debit']}/{tb_v1['credit']}")
    # tax_code lines (the engine resolves the code to a rate) must not bypass the lock.
    c2_coded = lambda no, date, **extra: {**c2_invoice(no, **extra), "invoice_date": date, "due_date": date,
                                          "entries": [{"index": 1, "item_id": item_id, "rate": 1000, "quantity": 1,
                                                       "tax_code": f"C2-SPR-{tag}"}]}
    a4_expect_error("C2 lock: new invoice with tax_code lines into a filed period rejected",
                    "SALES_TAX_PERIOD_FILED", "POST", "/sale-invoices", c2_coded(f"C2-LC-{tag}", d))
    nq = month + 3 - ((month - 1) % 3)
    q_next = f"{year + (nq > 12)}-{(nq - 1) % 12 + 1:02d}-01"
    coded_id = c2_id(call("POST", "/sale-invoices", c2_coded(f"C2-LN-{tag}", q_next), auth))
    check("C2 lock: tax_code invoice in an open period is allowed", bool(coded_id), str(coded_id))
    if coded_id:
        a4_expect_error("C2 lock: editing a tax_code invoice into a filed period rejected", "SALES_TAX_PERIOD_FILED",
                        "PUT", f"/sale-invoices/{coded_id}", c2_coded(f"C2-LN-{tag}", d))
        # Cleanup: posted documents are voided, never deleted (A1). Never let cleanup crash the run.
        try:
            st_c, r_c = a1_call("POST", f"/sale-invoices/{coded_id}/void", {"reason": "C2 cleanup"})
            if st_c >= 400:
                print(f"  note: C2 cleanup void of invoice {coded_id} returned {st_c} {str(r_c)[:120]}")
        except Exception as e:  # noqa: BLE001 - cleanup is best-effort
            print(f"  note: C2 cleanup of invoice {coded_id} failed: {e}")
    draft = call("POST", "/sale-invoices", c2_invoice(f"C2-D-{tag}", delivered=False), auth)
    check("C2 lock: a draft invoice (no tax posted) is still allowed", bool(c2_id(draft)), str(draft)[:160])
    per_l = a5_unwrap(call("GET", f"/ob/sales-tax/agencies/{county_a}/periods", auth=auth))
    cur_l = next((p for p in per_l["periods"] if p["period_start"] == q_start), None)
    check("C2 lock: filed period live amounts still equal the filed snapshot",
          cur_l is not None and near(cur_l["owed"], cur_l["filed_amounts"]["owed"])
          and near(cur_l["collected"], cur_l["filed_amounts"]["collected"]), str(cur_l)[:200])
    call("POST", f"/ob/sales-tax/agencies/{county_a}/periods/unfile", {"period_start": q_start}, auth)
    a4_expect_error("C2 payment amount must be positive", "TAX_PAYMENT_AMOUNT_INVALID", "POST",
                    "/ob/sales-tax/payments", {"agency_id": state_a, "period_start": q_start, "payment_date": d,
                                               "amount": 0, "bank_account_id": bank["id"]})
    a4_expect_error("C2 adjustment account must be income or expense", "TAX_ADJUSTMENT_ACCOUNT_INVALID", "POST",
                    "/ob/sales-tax/adjustments", {"agency_id": county_a, "period_start": q_start,
                                                  "adjustment_date": d, "amount": 1, "account_id": bank["id"],
                                                  "reason": "other"})

    # Void reverses, never deletes.
    v = a5_unwrap(call("POST", f"/ob/sales-tax/payments/{pay['id']}/void", {"reason": "C2 test"}, auth))
    check("C2 void keeps the payment as voided", v.get("status") == "voided")
    check("C2 void restores the bank balance", near(a5_balance(bank["id"]), bank_before))
    rep3 = c2_liability()
    s3 = c2_agency(rep3, state_a)
    check("C2 void puts the 62.50 back on State owed", near(s3["owed"] - s0["owed"], 62.5), str(s3))
    check("C2 liability totals owed == purchase tax == Sales Tax Payable balance (after void)",
          c2_reconciles(rep3),
          f"owed={rep3['totals']['owed']} purchase_tax={rep3['purchase_tax']} ledger={rep3['ledger_balance']}")
    a4_expect_error("C2 void twice rejected", "TAX_PAYMENT_ALREADY_VOIDED", "POST",
                    f"/ob/sales-tax/payments/{pay['id']}/void", {})
    listed = a5_unwrap(call("GET", f"/ob/sales-tax/payments?agency_id={state_a}", auth=auth))["payments"]
    check("C2 voided payment still listed", any(x["id"] == pay["id"] and x["status"] == "voided" for x in listed))
    tb = call("GET", "/reports/trial-balance-sheet" + q, auth=auth)["data"]["total"]
    check("C2 trial balance balances after void", near(tb["debit"], tb["credit"]),
          f"debit={tb['debit']} credit={tb['credit']}")

    # Purchase tax (US sales tax: no input credit) does not reduce what an agency is owed.
    call("POST", "/bills", {"vendor_id": vend_id, "bill_date": d, "due_date": d, "bill_number": f"C2-B-{tag}",
                            "open": True, "entries": [{"index": 1, "item_id": item_id, "rate": 200, "quantity": 1,
                                                       "tax_rate_id": state_r}]}, auth)
    rep4 = c2_liability()
    s4 = c2_agency(rep4, state_a)
    check("C2 bill tax leaves State collected and owed unchanged",
          near(s4["collected"], s3["collected"]) and near(s4["owed"], s3["owed"]), str(s4))
    check("C2 bill tax 12.50 shows as purchase_tax",
          near(float(rep3["purchase_tax"]) - float(rep4["purchase_tax"]), 12.5),
          f"before={rep3['purchase_tax']} after={rep4['purchase_tax']}")
    check("C2 liability totals owed + purchase tax == Sales Tax Payable balance (after bill)",
          c2_reconciles(rep4),
          f"owed={rep4['totals']['owed']} purchase_tax={rep4['purchase_tax']} ledger={rep4['ledger_balance']}")


c2_checks()
# --- end C2 ---
# --- M3 --- tie-out report against QuickBooks Online report exports (docs/evenbooks/design/m3-tie-out.md)
# Own fresh company: imports the M1 fixtures, posts the M2 opening balances, then ties the five report exports out.
M3_REPORTS = os.path.join(M1_FIXTURES, "reports")


def m3_report_fixture(name):
    with open(os.path.join(M3_REPORTS, name), encoding="utf-8") as fh:
        return fh.read()


def m3_run(a, report, content, **dates):
    return m1_req("POST", "/ob/tie-out/runs", {"report": report, "content": content, "file_name": f"{report}.csv",
                                               **dates}, a)


def m3_failing_unmatched(run):
    return [l for l in run.get("unmatched_qbo", []) if any(v not in ("0.00", "-0.00") for v in l.get("qbo", []))]


def m3_raw_get(a, path):
    req = urllib.request.Request(API + path, headers={"authorization": f"Bearer {a['token']}",
                                                      "organization-id": str(a["org"])})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:300]


def m3_tieout_checks():
    a = m1_new_company()
    for resource, fname in [("accounts", "accounts.csv"), ("customers", "customers.csv"), ("vendors", "vendors.csv"),
                            ("items", "items.csv"), ("invoices", "open_invoices.csv"), ("bills", "unpaid_bills.csv")]:
        st, cm = m1_req("POST", f"/ob/migration/qbo/{resource}/commit",
                        {"content": m1_fixture(fname), "conversion_date": M1_CONVERSION}, a)
        if st != 200 or cm.get("failed"):
            check(f"M3 setup: import {resource}", False, f"{st} {m1_err_code(cm)}")
            return
    names = {"Business Checking": (10000, 0), "Business Savings": (2500, 0), "Company Card": (0, 800),
             "Equipment Loan": (0, 5000), "Accounts Receivable (A/R)": (1500, 0), "Accounts Payable (A/P)": (0, 450)}
    st, posted = m1_req("POST", "/ob/migration/opening-balances", {"conversion_date": M1_CONVERSION, "lines": [
        {"account_name": n, "debit": d, "credit": c} for n, (d, c) in names.items()]}, a)
    if st != 200 or not posted.get("posted"):
        check("M3 setup: post opening balances", False, f"{st} {m1_err_code(posted)}")
        return

    st, ctx = m1_req("GET", "/ob/tie-out/context", auth_=a)
    check("M3 context returns the conversion date", st == 200 and ctx.get("conversion_date") == M1_CONVERSION,
          f"{st} {ctx}")

    journals = lambda: len(m1_list(a, "/manual-journals?page_size=200", "manual_journals"))
    tb_q = f"?fromDate=2025-01-01&toDate={M1_CONVERSION}"
    tb_total = lambda: call("GET", "/reports/trial-balance-sheet" + tb_q, auth=a)["data"]["total"]
    before = (journals(), tb_total())

    # The engine ages open items by days overdue as of TODAY, not as of the report date (KNOWN_ISSUES.md, M3), so
    # the aging exports are compared as of today. Every fixture item is more than 90 days overdue by now.
    m3_today = time.strftime("%Y-%m-%d")
    m3_aging = {
        "ar_aging.csv": [("Harbor Light Cafe", "1,200.00"), None, ("   Spring Launch", "300.00"),
                         ("Total Maple Row Studio", "300.00"), ("TOTAL", "1,500.00")],
        "ap_aging.csv": [("Paper Trail Supply", "450.00"), ("TOTAL", "450.00")],
    }

    def m3_fixture_for(fname):
        if fname not in m3_aging:
            return m3_report_fixture(fname)
        title = "A/R Aging Summary" if fname.startswith("ar") else "A/P Aging Summary"
        rows = ["Sample Event Company", title, "As of " + time.strftime("%B %d, %Y"), "",
                ",Current,1 - 30,31 - 60,61 - 90,91 and over,Total"]
        for r in m3_aging[fname]:
            rows.append("Maple Row Studio,,,,,," if r is None else f'{r[0]},0.00,0.00,0.00,0.00,"{r[1]}","{r[1]}"')
        return "\n".join(rows) + "\n"

    runs = {}
    cases = [("trial-balance", "trial_balance.csv", {"as_of": M1_CONVERSION}),
             ("balance-sheet", "balance_sheet.csv", {"as_of": M1_CONVERSION}),
             ("profit-loss", "profit_and_loss.csv", {"from_date": "2026-01-01", "to_date": "2026-01-31"}),
             ("ar-aging", "ar_aging.csv", {"as_of": m3_today}),
             ("ap-aging", "ap_aging.csv", {"as_of": m3_today})]
    for report, fname, dates in cases:
        if report == "trial-balance":
            raw, ctype = m1_multipart({"report": report, **dates}, fname, m3_report_fixture(fname))
            st, run = m1_req("POST", "/ob/tie-out/runs", auth_=a, raw=raw, content_type=ctype)
        else:
            st, run = m3_run(a, report, m3_fixture_for(fname), **dates)
        runs[report] = run
        diffs = [(l.get("qbo_label"), l.get("diff")) for l in run.get("lines", []) if l.get("status") != "match"]
        tdiffs = [(t.get("key"), t.get("diff")) for t in run.get("totals", []) if t.get("status") == "diff"]
        check(f"M3 {report} export ties to the cent", st == 201 and run.get("ties") is True
              and not m3_failing_unmatched(run) and not run.get("unmatched_evenbooks"),
              f"{st} {m1_err_code(run) or ''} diffs={diffs} totals={tdiffs} "
              f"unmatched_qbo={[l.get('qbo_label') for l in m3_failing_unmatched(run)]} "
              f"unmatched_eb={[u.get('label') for u in run.get('unmatched_evenbooks', [])]}"[:500])

    after = (journals(), tb_total())
    check("M3 creating runs posts nothing (journals and trial balance unchanged)", before == after,
          f"before={before} after={after}")

    # A copy with one amount off by 0.01: exactly one line differs by 0.01 and the run does not tie.
    off = m3_report_fixture("trial_balance.csv").replace('Business Savings,"2,500.00"', 'Business Savings,"2,500.01"')
    off = off.replace('TOTAL,"$14,000.00","$14,000.00"', 'TOTAL,"$14,000.01","$14,000.00"')
    st, run = m3_run(a, "trial-balance", off, as_of=M1_CONVERSION)
    bad = [l for l in run.get("lines", []) if l.get("status") == "diff"]
    check("M3 one-cent change gives exactly one 0.01 difference and no tie", st == 201 and run.get("ties") is False
          and len(bad) == 1 and bad[0].get("qbo_label") == "Business Savings"
          and bad[0].get("diff", [None])[0] in ("-0.01", "0.01"),
          f"{st} ties={run.get('ties')} diffs={[(l.get('qbo_label'), l.get('diff')) for l in bad]}")

    # Engine report endpoints called directly give the same Evenbooks totals as the runs.
    bs = call("GET", f"/reports/balance-sheet?fromDate={M1_CONVERSION}&toDate={M1_CONVERSION}", auth=a)["data"]
    bs_run = {t["key"]: t["evenbooks"][0] for t in runs.get("balance-sheet", {}).get("totals", [])}
    check("M3 balance-sheet run totals equal the engine report", near(float(bs_run.get("assets", "nan")),
                                                                     row_total(bs, "ASSETS"))
          and near(float(bs_run.get("liabilities_equity", "nan")), row_total(bs, "LIABILITY_EQUITY")),
          f"run={bs_run} engine assets={row_total(bs, 'ASSETS')}")
    ar = call("GET", f"/reports/receivable-aging-summary?asDate={m3_today}&agingDaysBefore=30&agingPeriods=4",
              auth=a)["data"]["total"]["total"]["amount"]
    ar_run = next((t for t in runs.get("ar-aging", {}).get("totals", []) if t["key"] == "total"), {})
    check("M3 A/R aging run total equals the engine report (1,500.00)",
          near(float((ar_run.get("evenbooks") or ["nan"])[-1]), ar) and near(ar, 1500), f"run={ar_run} engine={ar}")

    # An unknown label stays unmatched until it is mapped by hand; the mapping re-computes the run.
    renamed = m3_report_fixture("trial_balance.csv").replace("Business Checking,", "Main Operating Acct,")
    st, run = m3_run(a, "trial-balance", renamed, as_of=M1_CONVERSION)
    um = run.get("unmatched_qbo", [])
    check("M3 an unknown account line is unmatched and fails the tie", st == 201 and run.get("ties") is False
          and [l.get("qbo_label") for l in um] == ["Main Operating Acct"], f"{st} {[l.get('qbo_label') for l in um]}")
    chk = m1_account(a, name="Business Checking") or {}
    st, mapped = m1_req("PUT", f"/ob/tie-out/runs/{run.get('id')}/mappings",
                        {"lines": [{"qbo_key": (um or [{}])[0].get("qbo_key"), "account_id": chk.get("id")}]}, a)
    rule = next((l.get("match_rule") for l in mapped.get("lines", []) if l.get("qbo_label") == "Main Operating Acct"), None)
    check("M3 manual mapping re-computes the run and it ties", st == 200 and mapped.get("ties") is True
          and rule == "manual", f"{st} ties={mapped.get('ties')} rule={rule} {m1_err_code(mapped) or ''}")

    # Dates in the file that differ from the chosen ones need confirmation.
    st, r = m3_run(a, "balance-sheet", m3_report_fixture("balance_sheet.csv"), as_of="2025-11-30")
    st2, r2 = m3_run(a, "balance-sheet", m3_report_fixture("balance_sheet.csv"), as_of="2025-11-30",
                     accept_dates=True)
    check("M3 differing file dates need confirmation", st == 400 and m1_err_code(r) == "TIEOUT_DATES_MISMATCH"
          and st2 == 201, f"{st} {m1_err_code(r)} then {st2}")
    st, r = m3_run(a, "balance-sheet", m3_report_fixture("profit_and_loss.csv"))
    check("M3 a file for another report is refused", st == 400 and m1_err_code(r) == "TIEOUT_REPORT_TYPE_MISMATCH",
          f"{st} {m1_err_code(r)}")

    # Saved run: re-read, list, CSV export (formula-safe), cross-company isolation, delete.
    tb_id = runs.get("trial-balance", {}).get("id")
    st, again = m1_req("GET", f"/ob/tie-out/runs/{tb_id}", auth_=a)
    check("M3 a saved run re-reads and still ties", st == 200 and again.get("ties") is True
          and again.get("at_run_time", {}).get("ties") is True, f"{st} {again.get('ties')}")
    st, lst = m1_req("GET", "/ob/tie-out/runs?report=trial-balance", auth_=a)
    check("M3 runs list newest first", st == 200 and len(lst.get("runs", [])) >= 3
          and lst["runs"][0]["id"] > lst["runs"][-1]["id"], f"{st} {len(lst.get('runs', []))}")
    st, text = m3_raw_get(a, f"/ob/tie-out/runs/{tb_id}/export.csv")
    check("M3 CSV export", st == 200 and text.startswith("Section,QuickBooks line") and "Business Checking" in text,
          f"{st} {text[:80]!r}")
    st, other = m1_req("GET", f"/ob/tie-out/runs/{tb_id}", auth_=auth)
    check("M3 another company cannot read the run (404)", st == 404, f"{st} {m1_err_code(other)}")
    st, _ = m1_req("DELETE", f"/ob/tie-out/runs/{tb_id}", auth_=a)
    st2, _ = m1_req("GET", f"/ob/tie-out/runs/{tb_id}", auth_=a)
    check("M3 deleting a run removes it", st == 200 and st2 == 404, f"{st} then {st2}")


m3_tieout_checks()
# --- end M3 ---

# ---- C3 reports tie-out (Team Banking) ----
# docs/evenbooks/design/c3-reports.md. Read-only except one saved report; runs last on the books every section built.
C3_Y0 = f"{d[:4]}-01-01"


def c3_g(obj, key, default=None):
    """Snake or camel key."""
    if not isinstance(obj, dict):
        return default
    camel = key.split("_")[0] + "".join(w.title() for w in key.split("_")[1:])
    return obj.get(key, obj.get(camel, default))


def c3_find(rows, row_id):
    for r in rows or []:
        if r.get("id") == row_id:
            return r
        hit = c3_find(r.get("children"), row_id)
        if hit:
            return hit
    return None


def c3_walk(rows):
    for r in rows or []:
        yield r
        yield from c3_walk(r.get("children"))


def c3_cell(row, key):
    cells = c3_g(row, "cells", {}) or {}
    v = cells.get(key)
    if v is None:  # cell keys may be camelised
        camel = key.split("_")[0] + "".join(w.title() for w in key.split("_")[1:])
        v = cells.get(camel)
    return v


def c3_ob(path, params=""):
    return call("GET", f"/ob/reports/{path}?{params}", auth=auth)


def c3_node_amount(nodes, node_id):
    for n in nodes or []:
        if n.get("id") == node_id:
            return (n.get("total") or {}).get("amount")
        got = c3_node_amount(n.get("children"), node_id)
        if got is not None:
            return got
    return None


def c3_account_nodes(nodes):
    for n in nodes or []:
        if c3_g(n, "node_type") == "ACCOUNT":
            yield n
        yield from c3_account_nodes(n.get("children"))


def c3_ar_ap_ledger(acc_type, as_date):
    tb = call("GET", f"/reports/trial-balance-sheet?toDate={as_date}&fromDate=2000-01-01&basis=accrual", auth=auth)
    ids = {a["id"] for a in call("GET", "/accounts?structure=flat", auth=auth).get("accounts", [])
           if c3_g(a, "account_type") == acc_type}
    total = 0.0
    for n in tb["data"].get("accounts", []):
        stack = [n]
        while stack:
            x = stack.pop()
            if x.get("id") in ids:
                total += float(x.get("debit") or 0) - float(x.get("credit") or 0)
            stack.extend(x.get("children") or [])
    return total


def c3_balance_detail_vs_summary(label):
    """Customer / Vendor Balance Detail (A/R, A/P ledger lines per contact) total == Balance Summary total."""
    for kind, acc_type, summary in (("customer", "accounts-receivable", "customer-balance-summary"),
                                    ("vendor", "accounts-payable", "vendor-balance-summary")):
        det = c3_ob("transactions", f"toDate={d}&basis=accrual&accountTypes={acc_type}&contactKind={kind}"
                                    f"&groupBy=contact")
        det_total = float(c3_cell(c3_find(det["rows"], "grand_total"), "amount") or 0)
        sm = call("GET", f"/reports/{summary}?asDate={d}", auth=auth)["data"]["total"]
        sm_total = sm.get("total", sm).get("amount") if isinstance(sm.get("total", sm), dict) else None
        check(f"C3 {kind.title()} Balance Detail total == {kind.title()} Balance Summary total ({label})",
              near(det_total, sm_total), f"detail={det_total} summary={sm_total}")


def c3_checks():
    yq = f"fromDate={C3_Y0}&toDate={d}"
    for basis in ("accrual", "cash"):
        tbt = call("GET", f"/reports/trial-balance-sheet?{yq}&basis={basis}", auth=auth)["data"]["total"]
        check(f"C3 trial balance debits == credits ({basis})", near(tbt["debit"], tbt["credit"]),
              f"debit={tbt['debit']} credit={tbt['credit']}")
        bsb = call("GET", f"/reports/balance-sheet?{yq}&basis={basis}", auth=auth)["data"]
        check(f"C3 balance sheet assets == liabilities + equity ({basis})",
              near(row_total(bsb, "ASSETS"), row_total(bsb, "LIABILITY_EQUITY")),
              f"A={row_total(bsb, 'ASSETS')} L+E={row_total(bsb, 'LIABILITY_EQUITY')}")

    # P&L net income = change in the balance sheet's earnings (Retained Earnings + Net Income). The B4 year-end
    # roll only moves profit from Net Income into Retained Earnings, so this holds for any fiscal start month
    # (C3 runs under a July start, see c3_run below), even when the period crosses the roll.
    pl_c3 = call("GET", f"/reports/profit-loss-sheet?{yq}&basis=accrual", auth=auth)["data"]
    ni = row_total(pl_c3, "NET_INCOME")
    prev_end = f"{int(d[:4]) - 1}-12-31"
    bs_now = call("GET", f"/reports/balance-sheet?{yq}&basis=accrual", auth=auth)["data"]
    bs_prev = call("GET", f"/reports/balance-sheet?fromDate={int(d[:4]) - 1}-01-01&toDate={prev_end}&basis=accrual",
                   auth=auth)["data"]
    re_id = acct("Retained Earnings")
    earnings = lambda bs: ((b4_amt(b4_find(bs, lambda n: n.get("id") == re_id
                                           and n.get("node_type", n.get("nodeType")) != "NET_INCOME")) or 0)
                           + (c3_node_amount(bs, "NET_INCOME") or 0))
    delta = earnings(bs_now) - earnings(bs_prev)
    check("C3 P&L net income == change in balance sheet earnings (retained earnings + net income)", near(ni, delta),
          f"P&L={ni} BS delta={delta}")
    st, fyv = a1_call("GET", f"/ob/fiscal-year?date={d}")
    fy_from = ((fyv.get("data") or {}).get("this_fiscal_year") or {}).get("from")
    fytd = b4_pl_net(fy_from, d) if fy_from else None
    check("C3 balance sheet net income == P&L fiscal year-to-date (July start)",
          fy_from == f"{d[:4] if d[5:7] >= '07' else int(d[:4]) - 1}-07-01"
          and near(c3_node_amount(bs_now, "NET_INCOME") or 0, fytd),
          f"fiscal year from={fy_from} bs={c3_node_amount(bs_now, 'NET_INCOME')} pl={fytd}")

    # Drill-down: every P&L account cell == its transaction detail total (same period, basis). The balance sheet
    # loop below includes Retained Earnings, whose cell carries the B4 roll of every closed fiscal year.
    bad = []
    nodes = list(c3_account_nodes(pl_c3))
    for n in nodes:
        amt = (n.get("total") or {}).get("amount") or 0
        res = c3_ob("transactions", f"{yq}&basis=accrual&accountIds={n['id']}")
        got = c3_cell(c3_find(res["rows"], "grand_total"), "amount")
        if not near(got, amt):
            bad.append((n.get("name"), amt, got))
    check("C3 drill-down: transaction detail total == P&L account cell (every account)", not bad and nodes,
          f"{len(nodes)} accounts, bad={bad[:3]}")
    bad = []
    bs_nodes = list(c3_account_nodes(bs_now))
    for n in bs_nodes:
        amt = (n.get("total") or {}).get("amount") or 0
        res = c3_ob("transactions", f"toDate={d}&basis=accrual&accountIds={n['id']}")
        got = c3_cell(c3_find(res["rows"], "grand_total"), "amount")
        if not near(got, amt):
            bad.append((n.get("name"), amt, got))
    check("C3 drill-down: transaction detail (all dates) == balance sheet account cell (every account)",
          not bad and bs_nodes, f"{len(bs_nodes)} accounts, bad={bad[:3]}")
    detail = c3_ob("transactions", f"{yq}&basis=accrual&accountIds={bank['id']}&openingBalance=true")
    bank_bs = next(((x.get("total") or {}).get("amount") for x in bs_nodes if x["id"] == bank["id"]), 0)
    got = c3_cell(c3_find(detail["rows"], f"account_{bank['id']}_total"), "amount")
    check("C3 balance sheet detail: beginning balance + period = balance sheet", near(got, bank_bs),
          f"detail={got} bs={bank_bs}")

    # P&L by Customer: columns add up on every row; Total == engine P&L (accrual and cash).
    for basis in ("accrual", "cash"):
        pbc = c3_ob("profit-loss-by-contact", f"{yq}&basis={basis}&contactKind=customer")
        keys = [c["key"] for c in pbc["columns"] if c.get("type") == "money" and c["key"] != "total"]
        off = [r["id"] for r in c3_walk(pbc["rows"])
               if not near(sum(float(c3_cell(r, k) or 0) for k in keys), float(c3_cell(r, "total") or 0))]
        engine_ni = row_total(call("GET", f"/reports/profit-loss-sheet?{yq}&basis={basis}", auth=auth)["data"],
                              "NET_INCOME")
        got = c3_cell(c3_find(pbc["rows"], "NET_INCOME"), "total")
        check(f"C3 P&L by Customer: columns sum to Total on every row ({basis})", not off and len(keys) >= 2,
              f"{len(keys)} columns, off={off[:3]}")
        check(f"C3 P&L by Customer: Total == engine P&L net income ({basis})", near(got, engine_ni),
              f"by-customer={got} engine={engine_ni}")
    pbc = c3_ob("profit-loss-by-contact", f"{yq}&basis=accrual&contactKind=customer")
    # The first customer with income: one whose invoices were all voided has a column of zeros.
    inc_row = c3_find(pbc["rows"], "INCOME")
    drill = (c3_g(inc_row, "drill") or {})
    col, acct_row = next((c["key"], r) for c in pbc["columns"] if c["key"].startswith("contact_")
                         for r in c3_walk(inc_row.get("children")) if float(c3_cell(r, c["key"]) or 0) != 0)
    dq = (c3_g(acct_row, "drill") or {}).get(col) or {}
    params = "&".join(f"{k}={','.join(map(str, v)) if isinstance(v, list) else v}" for k, v in dq.items())
    res = c3_ob("transactions", params)
    check("C3 drill-down: P&L by Customer cell == its transaction detail", dq and
          near(c3_cell(c3_find(res["rows"], "grand_total"), "amount"), float(c3_cell(acct_row, col))),
          f"cell={c3_cell(acct_row, col)} drill={params[:120]}")
    del drill

    # P&L by Class / Location (A2): option columns + Not specified == Total == P&L, on the cash basis too.
    # The A2 section turned class tracking off; P&L by Class needs it on (as in QBO), so turn it back on.
    call("PUT", "/ob/dimensions/settings", {"trackClasses": True}, auth)
    for dim in ("class", "location"):
        for basis in ("accrual", "cash"):
            try:
                byd = call("GET", f"/ob/reports/profit-loss-by-dimension?dimension={dim}&{yq}&basis={basis}", auth=auth)
            except RuntimeError as e:
                check(f"C3 P&L by {dim} ({basis}) renders", False, str(e)[:120])
                continue
            byd = byd.get("data", byd)
            keys = [c["key"] for c in byd["columns"] if c["key"] != "total"]
            off = [r["id"] for r in byd["rows"]
                   if not near(sum(r["values"].get(k, 0) for k in keys), r["values"].get("total", 0))]
            netrow = next((r for r in byd["rows"] if r["id"] == "NET_INCOME"), None)
            engine_ni = row_total(call("GET", f"/reports/profit-loss-sheet?{yq}&basis={basis}", auth=auth)["data"],
                                  "NET_INCOME")
            check(f"C3 P&L by {dim}: columns (incl. Not specified) sum to Total and Total == P&L ({basis})",
                  not off and netrow is not None and near(netrow["values"]["total"], engine_ni),
                  f"off={off[:3]} total={netrow and netrow['values']['total']} P&L={engine_ni}")

    # Sales by Customer == P&L income; Expenses by Vendor == P&L expense sections.
    pl_ids = {k: row_total(pl_c3, k) or 0 for k in ("INCOME", "OTHER_INCOME", "COST_OF_SALES", "EXPENSES",
                                                     "OTHER_EXPENSES")}
    sbc = c3_ob("contact-summary", f"{yq}&basis=accrual&kind=sales_by_customer")
    got = c3_cell(c3_find(sbc["rows"], "grand_total"), "total")
    check("C3 Sales by Customer Summary total == P&L income + other income",
          near(got, pl_ids["INCOME"] + pl_ids["OTHER_INCOME"]), f"got {got} want {pl_ids['INCOME'] + pl_ids['OTHER_INCOME']}")
    evs = c3_ob("contact-summary", f"{yq}&basis=accrual&kind=expenses_by_vendor")
    want = pl_ids["COST_OF_SALES"] + pl_ids["EXPENSES"] + pl_ids["OTHER_EXPENSES"]
    got = c3_cell(c3_find(evs["rows"], "grand_total"), "total")
    check("C3 Expenses by Vendor Summary total == P&L COGS + expenses + other expenses", near(got, want),
          f"got {got} want {want}")
    smith = next((r for r in sbc["rows"] if c3_cell(r, "name") == "Smith Wedding"), None)
    dq = ((c3_g(smith, "drill") or {}).get("total")) or {}
    params = "&".join(f"{k}={','.join(map(str, v)) if isinstance(v, list) else v}" for k, v in dq.items())
    res = c3_ob("transactions", params) if dq else {"rows": []}
    check("C3 drill-down: Sales by Customer row == its transaction detail", smith is not None and
          near(c3_cell(c3_find(res["rows"], "grand_total"), "amount"), float(c3_cell(smith, "total"))),
          f"row={smith and c3_cell(smith, 'total')}")

    data_rows = lambda rep: [r for r in rep["rows"] if c3_g(r, "row_type") == "data"]
    opts = lambda path: a6_list(call("GET", path, auth=auth), "data", "options", "classes", "locations")
    events = next((o for o in opts("/ob/classes") if o.get("name") == "Events"), None)
    south = next((o for o in opts("/ob/locations") if o.get("name") == "South"), None)

    # A/R: aging summary == customer balance summary == A/R ledger == open invoices less open credits.
    aging_ar = call("GET", f"/reports/receivable-aging-summary?asDate={d}", auth=auth)["data"]["total"]["total"]["amount"]
    oi = c3_ob("open-documents", f"type=invoice&asDate={d}")
    oi_total = c3_g(oi.get("totals"), "open_balance")
    oi_aging = c3_ob("open-documents", f"type=invoice&asDate={d}&groupBy=aging")
    check("C3 A/R aging detail total == Open Invoices total",
          near(c3_g(oi_aging.get("totals"), "open_balance"), oi_total))
    ar_ledger = c3_ar_ap_ledger("accounts-receivable", d)
    check("C3 A/R aging summary total == A/R account balance", near(aging_ar, ar_ledger),
          f"aging={aging_ar} ledger={ar_ledger}")
    cbs = call("GET", f"/reports/customer-balance-summary?asDate={d}", auth=auth)["data"]["total"]
    cbs_total = cbs.get("total", cbs).get("amount") if isinstance(cbs.get("total", cbs), dict) else None
    check("C3 customer balance summary total == A/R account balance", near(cbs_total, ar_ledger),
          f"summary={cbs_total} ledger={ar_ledger}")
    cn_open = sum(float(c3_g(x, "credits_remaining") or 0)
                  for x in a6_list(call("GET", "/credit-notes?page_size=1000", auth=auth), "data", "credit_notes"))
    unapplied = 0.0
    for cst in a6_list(call("GET", "/customers?page_size=1000", auth=auth), "data", "customers"):
        try:
            unapplied += float(a4_get(a5_unwrap(call("GET", f"/ob/customers/{cst['id']}/credits", auth=auth)),
                                      "total") or 0)
        except RuntimeError:
            pass
    check("C3 A/R account balance == open invoices - open credit memos - unapplied payments",
          near(ar_ledger, float(oi_total or 0) - cn_open - unapplied),
          f"ledger={ar_ledger} open={oi_total} credit memos={cn_open} unapplied={unapplied}")
    if events:
        ag_ev = call("GET", f"/reports/receivable-aging-summary?asDate={d}&classIds={events['id']}",
                     auth=auth)["data"]["total"]["total"]["amount"]
        oi_ev = c3_g(c3_ob("open-documents", f"type=invoice&asDate={d}&classIds={events['id']}").get("totals"),
                     "open_balance")
        check("C3 Open Invoices by class is below the unfiltered total; the aging summary by class takes credits off it",
              float(ag_ev or 0) <= float(oi_ev or 0) + 0.005 and float(oi_ev or 0) <= float(oi_total or 0) + 0.005,
              f"aging={ag_ev} open={oi_ev} all={oi_total}")
    coll = c3_ob("open-documents", f"type=invoice&asDate={d}&overdueOnly=true")
    overdue = sum(float(c3_cell(r, "open_balance") or 0) for r in c3_walk(coll["rows"])
                  if c3_g(r, "row_type") == "data")
    check("C3 Collections report total == sum of overdue open invoices",
          near(c3_g(coll.get("totals"), "open_balance"), overdue))

    # A/P: aging summary == vendor balance summary == A/P ledger == unpaid bills less open vendor credits.
    aging_ap = call("GET", f"/reports/payable-aging-summary?asDate={d}", auth=auth)["data"]["total"]["total"]["amount"]
    ub = c3_ob("open-documents", f"type=bill&asDate={d}")
    ub_total = float(c3_g(ub.get("totals"), "open_balance") or 0)
    ap_ledger = -c3_ar_ap_ledger("accounts-payable", d)
    check("C3 A/P aging summary total == A/P account balance", near(aging_ap, ap_ledger),
          f"aging={aging_ap} ledger={ap_ledger}")
    vbs = call("GET", f"/reports/vendor-balance-summary?asDate={d}", auth=auth)["data"]["total"]
    vbs_total = vbs.get("total", vbs).get("amount") if isinstance(vbs.get("total", vbs), dict) else None
    check("C3 vendor balance summary total == A/P account balance", near(vbs_total, ap_ledger),
          f"summary={vbs_total} ledger={ap_ledger}")
    vc_open = sum(float(c3_g(x, "credits_remaining") or 0)
                  for x in a6_list(call("GET", "/vendor-credits?page_size=1000", auth=auth), "data", "vendor_credits"))
    check("C3 A/P account balance == unpaid bills - open vendor credits", near(ap_ledger, ub_total - vc_open),
          f"ledger={ap_ledger} unpaid={ub_total} vendor credits={vc_open}")
    # Customer / Vendor Balance Detail reconcile to the Summary (as in QBO), not just to the open documents.
    c3_balance_detail_vs_summary("books as built")

    # Lists render and total.
    tl = c3_ob("transactions", f"{yq}&layout=transactions&groupBy=none")
    amounts = [float(c3_cell(r, "amount") or 0) for r in tl["rows"] if c3_g(r, "row_type") == "data"]
    check("C3 Transaction List by Date: one positive row per transaction, total adds up",
          amounts and all(a >= 0 for a in amounts)
          and near(sum(amounts), c3_cell(c3_find(tl["rows"], "grand_total"), "amount")), f"{len(amounts)} rows")
    il = c3_ob("document-list", f"{yq}&type=invoice")
    check("C3 Invoice List includes INV-1001", any(c3_cell(r, "num") == "INV-1001" for r in il["rows"]))

    # Class/Location filters reach the document lists (A2 tagged one invoice line "Events"; payments carry none).
    if events:
        il_ev = c3_ob("document-list", f"{yq}&type=invoice&classIds={events['id']}")
        nums = {c3_cell(r, "num") for r in data_rows(il)}
        got = [c3_cell(r, "num") for r in data_rows(il_ev)]
        check("C3 Invoice List by class: only (and some) invoices with a line in that class",
              got and set(got) <= nums and len(got) < len(nums), f"filtered={got} all={len(nums)}")
    if south:
        # The books have no bill payment yet: pay 1.00 of an open bill (untagged), after the A/P tie-outs above.
        open_bill = next((x for x in a6_list(call("GET", "/bills?page_size=200", auth=auth), "bills", "data")
                          if float(c3_g(x, "due_amount") or 0) >= 1), None)
        if open_bill:
            call("POST", "/bill-payments", {"vendorId": c3_g(open_bill, "vendor_id"), "paymentAccountId": bank["id"],
                                            "paymentDate": d, "paymentNumber": f"C3-BP-{secrets.token_hex(2)}",
                                            "entries": [{"billId": open_bill["id"], "paymentAmount": 1}]}, auth)
        bpl = data_rows(c3_ob("document-list", f"{yq}&type=bill_payment"))
        bpl_s = data_rows(c3_ob("document-list", f"{yq}&type=bill_payment&locationIds={south['id']}"))
        check("C3 Bill Payment List by location drops payments with no line in that location",
              bpl and len(bpl_s) < len(bpl), f"filtered={len(bpl_s)} all={len(bpl)}")

    # Beginning balance with a vendor filter: opening + period == that vendor's all-history A/P balance.
    ap_ids = [a["id"] for a in call("GET", "/accounts?structure=flat", auth=auth).get("accounts", [])
              if c3_g(a, "account_type") == "accounts-payable"]
    nxt = a4_add_days(d, 1)
    for ap in ap_ids[:1]:
        # From tomorrow: all of today's activity becomes the beginning balance.
        base = f"accountIds={ap}&contactIds={vend_id}&contactKind=vendor&groupBy=account&toDate={nxt}"
        withopen = c3_ob("transactions", f"{base}&fromDate={nxt}&openingBalance=true")
        opening = c3_find(withopen["rows"], f"account_{ap}_opening")
        sect = c3_find(withopen["rows"], f"account_{ap}_total")
        alltime = c3_cell(c3_find(c3_ob("transactions", base)["rows"], "grand_total"), "amount")
        check("C3 vendor-filtered A/P detail: beginning balance + period == vendor's all-history balance",
              opening is not None and float(c3_cell(opening, "balance") or 0) != 0
              and near(c3_cell(sect, "amount") if sect else 0, alltime),
              f"opening={c3_cell(opening, 'balance') if opening else None} "
              f"section={c3_cell(sect, 'amount') if sect else None} all={alltime}")

    # Each line keeps its own contact: a journal entry with customer A's A/R line and vendor B's A/P line puts B's
    # A/P on B (the transaction's lowest contact id is A).
    jv = call("POST", "/vendors", {"displayName": f"C3 Vendor B {secrets.token_hex(2)}", "currencyCode": "USD"}, auth)
    vb = jv.get("id") or jv.get("data", {}).get("id")
    accts_c3 = call("GET", "/accounts?structure=flat", auth=auth).get("accounts", [])
    ar_id = next(a["id"] for a in accts_c3 if c3_g(a, "account_type") == "accounts-receivable")
    ap_id = next(a["id"] for a in accts_c3 if c3_g(a, "account_type") == "accounts-payable")
    call("POST", "/manual-journals", {"date": d, "journalNumber": f"C3-JE-{secrets.token_hex(2)}", "publish": True,
                                      "entries": [{"index": 1, "debit": 12.34, "accountId": ar_id, "contactId": cust_id},
                                                  {"index": 2, "credit": 12.34, "accountId": ap_id, "contactId": vb}]},
         auth)
    vb_ap = c3_ob("transactions", f"toDate={d}&basis=accrual&accountIds={ap_id}&contactIds={vb}&contactKind=vendor")
    got = c3_cell(c3_find(vb_ap["rows"], "grand_total"), "amount")
    check("C3 journal entry: vendor B's A/P line is on vendor B (not the customer on the other line)",
          near(got, 12.34), f"vendor B A/P={got}")

    # A deposit covering several customers splits per customer: each customer's Undeposited Funds nets to zero.
    uf_id = a4_get(a5_unwrap(call("GET", "/ob/undeposited-funds", auth=auth)), "id")
    dep_custs = []
    for nm, amt in (("C3 Deposit X", 11), ("C3 Deposit Y", 22)):
        cx = call("POST", "/customers", {"customerType": "business", "displayName": f"{nm} {secrets.token_hex(2)}",
                                         "currencyCode": "USD"}, auth)
        cid = cx.get("id") or cx.get("data", {}).get("id")
        pid = a5_payment(cid, amt, [], uf_id, f"C3-P-{secrets.token_hex(3)}")
        dep_custs.append((cid, pid, amt))
    multi_dep = a5_unwrap(call("POST", "/ob/bank-deposits", {
        "depositAccountId": bank["id"], "depositDate": d,
        "items": [{"type": "payment_received", "id": pid} for _, pid, _ in dep_custs]}, auth))
    nets = []
    for cid, _, amt in dep_custs:
        r = c3_ob("transactions", f"toDate={d}&basis=accrual&accountIds={uf_id}&contactIds={cid}&contactKind=customer")
        nets.append(float(c3_cell(c3_find(r["rows"], "grand_total"), "amount") or 0))
    check("C3 multi-customer deposit: each customer's Undeposited Funds nets to 0 (deposit split per customer)",
          all(near(n, 0) for n in nets), f"nets={nets}")

    # A deposit line's received-from must be a real contact (it reaches the ledger): 400, nothing posted.
    other_acct = next(a["id"] for a in accts_c3 if c3_g(a, "account_type") in ("other-income", "income"))
    def c3_deposit_state():
        tbt = call("GET", "/reports/trial-balance-sheet" + q, auth=auth)["data"]["total"]
        deps = a5_unwrap(call("GET", "/ob/bank-deposits?page=1&pageSize=1", auth=auth))
        return (round(float(tbt["debit"]), 2), round(float(tbt["credit"]), 2),
                (deps.get("pagination") or {}).get("total"))
    before = c3_deposit_state()
    try:
        call("POST", "/ob/bank-deposits", {"depositAccountId": bank["id"], "depositDate": d,
                                           "lines": [{"accountId": other_acct, "amount": 1,
                                                      "receivedFromId": 987654321}]}, auth)
        bad_contact = "request succeeded"
    except RuntimeError as e:
        bad_contact = str(e)
    check("C3 deposit line with an unknown received-from contact is rejected (400)",
          "-> 400:" in bad_contact and "DEPOSIT_LINE_CONTACT_INVALID" in bad_contact, bad_contact[:160])
    after = c3_deposit_state()
    check("C3 rejected deposit posted nothing (trial balance and deposit count unchanged)",
          before == after and before[2] is not None, f"before={before} after={after}")

    # Void reverses the stored rows: the deposit and its void net each customer's Undeposited Funds to zero,
    # so each customer is back to exactly its undeposited payment.
    call("POST", f"/ob/bank-deposits/{multi_dep['id']}/void", {"reason": "C3 invariants"}, auth)
    nets = []
    for cid, _, amt in dep_custs:
        r = c3_ob("transactions", f"toDate={d}&basis=accrual&accountIds={uf_id}&contactIds={cid}&contactKind=customer")
        nets.append((float(c3_cell(c3_find(r["rows"], "grand_total"), "amount") or 0), amt))
    check("C3 voided multi-customer deposit: each customer's Undeposited Funds is back to its payment",
          all(near(n, amt) for n, amt in nets), f"nets={nets}")
    c3_balance_detail_vs_summary("after journal entry and prepayments")

    # Saved reports round trip.
    name = f"C3 Monthly P&L {secrets.token_hex(3)}"
    sv = call("POST", "/ob/saved-reports", {"name": name, "reportType": "profit-and-loss-by-month",
                                             "options": {"period": "this_year", "basis": "cash"}}, auth)
    sv = sv.get("data", sv)
    listed = call("GET", "/ob/saved-reports", auth=auth)
    listed = listed.get("data", listed) if isinstance(listed, dict) else listed
    check("C3 saved report listed with its options", any(x["id"] == sv["id"] and
                                                         c3_g(x.get("options"), "basis") == "cash" for x in listed))
    a4_expect_error("C3 saved report name must be unique", "SAVED_REPORT_NAME_TAKEN", "POST", "/ob/saved-reports",
                    {"name": name, "reportType": "journal"})
    a4_expect_error("C3 saved report type must be in the catalogue", "REPORT_TYPE_UNKNOWN", "POST", "/ob/saved-reports",
                    {"name": name + " x", "reportType": "sales-tax-liability"})
    ed = call("PUT", f"/ob/saved-reports/{sv['id']}", {"name": name + " (edited)"}, auth)
    check("C3 saved report rename", c3_g(ed.get("data", ed), "name") == name + " (edited)")
    call("DELETE", f"/ob/saved-reports/{sv['id']}", auth=auth)
    try:
        call("GET", f"/ob/saved-reports/{sv['id']}", auth=auth)
        gone = False
    except RuntimeError as e:
        gone = "404" in str(e)
    check("C3 deleted saved report is gone (404)", gone)


def c3_run():
    """C3 runs under a July fiscal year so no tie-out depends on a January start (B4 roll); then back to January."""
    st, fy = b4_set_month(7)
    check("C3 fiscal year start set to July for the tie-outs", st == 200 and fy.get("start_month") == 7,
          f"status={st} {str(fy)[:120]}")
    try:
        c3_checks()
    finally:
        b4_set_month(1)


c3_run()
# ---- end C3 reports tie-out ----


# ==== M7a online payments (Team Sales) ====
# Test provider -> signed webhook -> engine Payment Received (docs/evenbooks/design/m7-portal-payments.md).
# Needs a server with OB_PAYMENTS_TEST_PROVIDER=true; otherwise these checks are skipped.


def m7_public(method, path, body=None, headers=None):
    h = {"content-type": "application/json", "accept": "application/json", **(headers or {})}
    data = body if isinstance(body, bytes) else (json.dumps(body).encode() if body is not None else None)
    req = urllib.request.Request(API + path, method=method, headers=h, data=data)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            txt = r.read().decode()
            return r.status, (json.loads(txt) if txt else {})
    except urllib.error.HTTPError as e:
        txt = e.read().decode()
        try:
            return e.code, json.loads(txt)
        except ValueError:
            return e.code, {"raw": txt[:300]}


def m7_invoice(amount):
    res = call("POST", "/sale-invoices", {"customerId": cust_id, "invoiceDate": d, "dueDate": d, "delivered": True,
                                          "invoiceNo": f"M7-{secrets.token_hex(4)}",
                                          "entries": [{"index": 1, "itemId": item_id, "rate": amount, "quantity": 1}]},
               auth)
    return res.get("id") or res.get("data", {}).get("id")


def m7_due(inv_id):
    return float(a4_get(call("GET", f"/sale-invoices/{inv_id}", auth=auth), "due_amount") or 0)


def m7_link(inv_id):
    return call("POST", f"/ob/invoices/{inv_id}/share-link", {}, auth)["token"]


def m7_pay(token, amount):
    st, res = m7_public("POST", f"/ob/public/invoices/{token}/pay", {"amount": amount, "method": "card"})
    return res.get("redirect_url", "").split("/pay/test/")[-1] if st == 200 else None


def m7_checkout(ref, action, amount=None, currency=None):
    body = {k: v for k, v in (("amount", amount), ("currency", currency)) if v}
    return m7_public("POST", f"/ob/payments/test-checkout/{ref}/{action}", body)


def m7_deliver(delivery):
    """Replay a signed test-provider delivery. A missing body (no test provider) is a failed delivery."""
    body, sig = (delivery or {}).get("body"), (delivery or {}).get("signature")
    if body is None or sig is None:
        return 0, {"error": "no test-provider delivery to replay (is the test payment provider active?)"}
    return m7_public("POST", "/ob/payments/webhooks/test", body.encode(), {"x-ob-test-signature": sig})


def m7_intents(inv_id):
    return call("GET", f"/ob/payments/intents?invoice_id={inv_id}", auth=auth)["data"]


def m7_amt(v):
    return float((v or {}).get("amount", 0) if isinstance(v, dict) else (v or 0))


def m7_legs(payment_id):
    """[(account_id, debit, credit)] posted for one Payment Received."""
    rows = call("GET", f"/reports/transactions-by-reference?referenceType=PaymentReceive&referenceId={payment_id}",
                auth=auth).get("transactions", [])
    return [(r.get("account_id"), m7_amt(r.get("debit")), m7_amt(r.get("credit"))) for r in rows]


def m7_gl_balanced(payment_id):
    legs = m7_legs(payment_id)
    dr = sum(l[1] for l in legs)
    cr = sum(l[2] for l in legs)
    return bool(legs) and near(dr, cr), dr, cr


def m7_checks():
    from concurrent.futures import ThreadPoolExecutor
    st, settings = a6_call("GET", "/ob/payments/settings")
    if st != 200 or not settings.get("enabled") or settings.get("provider") != "test":
        for name in ("m7_online_payment_posts", "m7_partial_payment_balance", "m7_deposit_default_undeposited",
                     "m7_webhook_idempotent", "m7_overpayment_credit", "m7_currency_mismatch_posts_nothing",
                     "m7_voided_invoice_credit_only", "m7_failed_posts_nothing", "m7_bad_signature_rejected"):
            print(f"[SKIP] {name} (test payment provider not enabled on this stack: {st})")
        return
    dep_id = settings["deposit_account_id"]
    accts = call("GET", "/accounts?structure=flat", auth=auth)
    accts = accts.get("accounts", accts.get("data", accts))
    ar_acct = next(a["id"] for a in accts if a.get("account_type") == "accounts-receivable")

    # m7_online_payment_posts: pay 40% then the rest.
    dep0, ar0 = a5_balance(dep_id), a5_balance(ar_acct)
    inv = m7_invoice(500)
    token = m7_link(inv)
    st1, r1 = m7_checkout(m7_pay(token, "200.00"), "approve")
    due_after_partial = m7_due(inv)
    st2, r2 = m7_checkout(m7_pay(token, "300.00"), "approve")
    bal = [m7_gl_balanced(r.get("payment_received_id")) for r in (r1, r2)]
    check("m7_online_payment_posts: two online payments, each GL balanced",
          st1 == 200 and st2 == 200 and r1.get("result") == "posted" and r2.get("result") == "posted"
          and all(b[0] for b in bal), f"{st1} {st2} {r1.get('result')} {r2.get('result')} {bal}")
    check("m7_online_payment_posts: deposit account +500, invoice balance 0, A/R back to start",
          near(a5_balance(dep_id) - dep0, 500) and near(m7_due(inv), 0) and near(a5_balance(ar_acct), ar0),
          f"dep+={a5_balance(dep_id) - dep0} due={m7_due(inv)} ar={a5_balance(ar_acct)} ar0={ar0}")

    # m7_partial_payment_balance: 200 of 500 leaves exactly 300 open.
    check("m7_partial_payment_balance: a 200 payment on a 500 invoice leaves a 300 balance",
          r1.get("result") == "posted" and near(due_after_partial, 300), f"due={due_after_partial}")

    # m7_deposit_default_undeposited: with no setting, online payments land in Undeposited Funds.
    uf = a5_unwrap(call("GET", "/ob/undeposited-funds", auth=auth))
    uf_id = a4_get(uf, "id")
    legs = m7_legs(r1.get("payment_received_id"))
    debit_accts = sorted({l[0] for l in legs if l[1] > 0})
    check("m7_deposit_default_undeposited: deposit account defaults to Undeposited Funds and takes the debit",
          uf_id is not None and dep_id == uf_id and debit_accts == [uf_id],
          f"setting={dep_id} uf={uf_id} debits={debit_accts}")

    # m7_webhook_idempotent: replay one signed event 10 times, sequential and parallel.
    inv = m7_invoice(400)
    token = m7_link(inv)
    st, ok = m7_checkout(m7_pay(token, "400"), "approve")
    delivery = ok.get("delivery") or {}
    seq = [m7_deliver(delivery) for _ in range(5)]
    with ThreadPoolExecutor(max_workers=5) as pool:
        par = list(pool.map(lambda _: m7_deliver(delivery), range(5)))
    paid = [i for i in m7_intents(inv) if i.get("payment_received_id")]
    check("m7_webhook_idempotent: 10 replays (5 sequential, 5 parallel) -> one Payment Received",
          ok.get("result") == "posted" and all(s_ == 200 and r.get("result") == "duplicate" for s_, r in seq + par)
          and len(paid) == 1 and near(m7_due(inv), 0),
          f"{[r.get('result') for _, r in seq + par]} payments={len(paid)}")

    # m7_overpayment_credit: two checkouts of one invoice both paid.
    inv = m7_invoice(300)
    ref_a = m7_pay(m7_link(inv), "300")
    ref_b = m7_pay(m7_link(inv), "300")
    _, ra = m7_checkout(ref_a, "approve")
    _, rb = m7_checkout(ref_b, "approve")
    flagged = next((i for i in m7_intents(inv) if i.get("provider_ref") == ref_b), {})
    credit = float(flagged.get("received_amount") or 0) - float(flagged.get("applied_amount") or 0)
    applied = sum(float(i.get("applied_amount") or 0) for i in m7_intents(inv))
    check("m7_overpayment_credit: applied <= invoice total, excess is customer credit, flagged",
          ra.get("result") == "posted" and rb.get("result") == "flagged" and near(applied, 300) and near(credit, 300)
          and flagged.get("needs_review") is True and "overpaid" in (flagged.get("review_reason") or "")
          and m7_gl_balanced(flagged.get("payment_received_id"))[0],
          f"{ra.get('result')} {rb.get('result')} applied={applied} credit={credit} {flagged.get('review_reason')}")

    # m7_currency_mismatch_posts_nothing: provider settles in another currency.
    inv = m7_invoice(60)
    dep0, ar0 = a5_balance(dep_id), a5_balance(ar_acct)
    _, org = a6_call("GET", "/organization/current")
    other = "USD" if (org.get("metadata") or {}).get("base_currency") == "JPY" else "JPY"
    st, r = m7_checkout(m7_pay(m7_link(inv), "60"), "approve", currency=other)
    intent = (m7_intents(inv) or [{}])[0]
    check("m7_currency_mismatch_posts_nothing: flagged, no payment, no GL change",
          st == 200 and r.get("result") == "flagged" and intent.get("review_reason") == "currency_mismatch"
          and intent.get("needs_review") is True and intent.get("payment_received_id") is None
          and near(m7_due(inv), 60) and near(a5_balance(dep_id), dep0) and near(a5_balance(ar_acct), ar0),
          f"{st} {r.get('result')} {intent.get('review_reason')} dep+={a5_balance(dep_id) - dep0}")

    # m7_voided_invoice_credit_only: invoice voided while the customer is at checkout.
    inv = m7_invoice(120)
    ref = m7_pay(m7_link(inv), "120")
    vst, _ = a6_call("POST", f"/sale-invoices/{inv}/void", {"reason": "M7a invariant"})
    dep0, ar0 = a5_balance(dep_id), a5_balance(ar_acct)
    st, r = m7_checkout(ref, "approve")
    intent = (m7_intents(inv) or [{}])[0]
    legs = m7_legs(intent.get("payment_received_id")) if intent.get("payment_received_id") else []
    only = sorted((l[0], round(l[1], 2), round(l[2], 2)) for l in legs)
    check("m7_voided_invoice_credit_only: balanced customer credit only (deposit Dr 120, A/R Cr 120), flagged",
          vst in (200, 201) and r.get("result") == "flagged" and "invoice_voided" in (intent.get("review_reason") or "")
          and near(float(intent.get("applied_amount") or 0), 0) and only == sorted([(dep_id, 120, 0), (ar_acct, 0, 120)])
          and near(a5_balance(dep_id) - dep0, 120) and near(a5_balance(ar_acct) - ar0, -120),
          f"void={vst} {r.get('result')} {intent.get('review_reason')} legs={only}")

    # m7_failed_posts_nothing: decline.
    inv = m7_invoice(80)
    dep0 = a5_balance(dep_id)
    st, r = m7_checkout(m7_pay(m7_link(inv), "80"), "decline")
    intent = (m7_intents(inv) or [{}])[0]
    check("m7_failed_posts_nothing: decline -> intent failed, no payment, no GL change",
          st == 200 and intent.get("status") == "failed" and intent.get("payment_received_id") is None
          and near(m7_due(inv), 80) and near(a5_balance(dep_id), dep0), f"{st} {intent.get('status')}")

    # m7_bad_signature_rejected: tampered body and forged signature.
    inv = m7_invoice(90)
    ref = m7_pay(m7_link(inv), "90")
    forged = json.dumps({"id": f"evt_{secrets.token_hex(6)}", "type": "payment.succeeded", "providerRef": ref,
                         "amountMinor": 9000, "currency": "USD", "paidAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())})
    st_a, _ = m7_deliver({"body": forged, "signature": f"t={int(time.time())},v1={'0' * 64}"})
    st_b, _ = m7_deliver({"body": delivery.get("body", "").replace("40000", "90000"),
                          "signature": delivery.get("signature", "")})
    paid = [i for i in m7_intents(inv) if i.get("payment_received_id")]
    check("m7_bad_signature_rejected: 400 and no payment", st_a == 400 and st_b == 400 and not paid
          and near(m7_due(inv), 90), f"{st_a} {st_b} payments={len(paid)}")

    m7b_portal_checks(dep_id, ar_acct)


def m7b_portal_checks(dep_id, ar_acct):
    """M7b: a customer portal payment posts like any online payment; portal tokens are scoped."""
    try:
        portal = call("POST", f"/ob/customers/{cust_id}/portal-link", {}, auth)
    except RuntimeError as e:
        for name in ("m7_portal_payment_end_to_end", "m7_portal_scoping"):
            print(f"[SKIP] {name} (no M7b portal routes on this stack: {str(e)[:80]})")
        return
    ptoken = portal["token"]

    # m7_portal_payment_end_to_end: portal token -> pay -> one balanced Payment Received, A/R drops.
    inv = m7_invoice(250)
    dep0, ar0 = a5_balance(dep_id), a5_balance(ar_acct)
    st, res = m7_public("POST", f"/ob/public/portal/{ptoken}/invoices/{inv}/pay", {"amount": "250.00", "method": "card"})
    ref = res.get("redirect_url", "").split("/pay/test/")[-1] if st == 200 else None
    cst, _ = m7_checkout(ref, "approve") if ref else (st, {})
    paid = [i for i in m7_intents(inv) if i.get("payment_received_id")]
    vst, view = m7_public("GET", f"/ob/public/portal/{ptoken}/invoices/{inv}")
    check("m7_portal_payment_end_to_end: one balanced payment, invoice paid, A/R down and deposit up by 250",
          st == 200 and cst == 200 and len(paid) == 1 and m7_gl_balanced(paid[0]["payment_received_id"])
          and near(m7_due(inv), 0) and vst == 200 and near(float(view["invoice"]["balance_due"]), 0)
          and near(a5_balance(ar_acct) - ar0, -250) and near(a5_balance(dep_id) - dep0, 250),
          f"pay={st} approve={cst} payments={len(paid)} due={m7_due(inv)}")

    # m7_portal_scoping: customer Y's invoice is 404 through X's portal; org B's token never sees org A.
    other = call("POST", "/customers", {"customerType": "business", "displayName": f"Portal Other {secrets.token_hex(3)}",
                                        "currencyCode": "USD"}, auth)
    other_id = other.get("id") or other.get("data", {}).get("id")
    inv_y = call("POST", "/sale-invoices", {"customerId": other_id, "invoiceDate": d, "dueDate": d, "delivered": True,
                                            "invoiceNo": f"M7B-{secrets.token_hex(4)}",
                                            "entries": [{"index": 1, "itemId": item_id, "rate": 40, "quantity": 1}]},
                 auth)
    inv_y = inv_y.get("id") or inv_y.get("data", {}).get("id")
    sy, _ = m7_public("GET", f"/ob/public/portal/{ptoken}/invoices/{inv_y}")
    spy, _ = m7_public("POST", f"/ob/public/portal/{ptoken}/invoices/{inv_y}/pay", {"amount": "40.00", "method": "card"})
    _, summ = m7_public("GET", f"/ob/public/portal/{ptoken}")
    listed = [i.get("id") for i in summ.get("open_invoices", []) + summ.get("paid_invoices", [])]

    email_b = f"eval-{secrets.token_hex(4)}@example.com"
    call("POST", "/auth/signup", {"first_name": "Eval", "last_name": "Portal", "email": email_b, "password": pw})
    sb = call("POST", "/auth/signin", {"email": email_b, "password": pw})
    auth_b = {"token": sb["access_token"], "org": sb["organization_id"]}
    jb = call("POST", "/organization/build", {"name": "Demo Portal Other Co", "location": "US", "base_currency": "USD",
                                              "timezone": "America/New_York", "fiscal_year": "january",
                                              "language": "en"}, auth_b)["data"]
    jb_id = jb.get("job_id") or jb.get("jobId")
    for _ in range(90):
        stb = call("GET", f"/organization/build/{jb_id}", auth=auth_b)
        if stb.get("is_completed") or stb.get("is_failed"):
            break
        time.sleep(2)
    cust_b = call("POST", "/customers", {"customerType": "business", "displayName": "Portal Org B Customer",
                                         "currencyCode": "USD"}, auth_b)
    cust_b = cust_b.get("id") or cust_b.get("data", {}).get("id")
    token_b = call("POST", f"/ob/customers/{cust_b}/portal-link", {}, auth_b)["token"]
    sb_inv, _ = m7_public("GET", f"/ob/public/portal/{token_b}/invoices/{inv}")
    sb_sum, sum_b = m7_public("GET", f"/ob/public/portal/{token_b}")
    leaked = str(inv) in [str(i.get("id")) for i in sum_b.get("open_invoices", []) + sum_b.get("paid_invoices", [])]
    check("m7_portal_scoping: other customer's invoice 404 (view, pay) and unlisted; org B token cannot read org A",
          sy == 404 and spy == 404 and inv_y not in listed and sb_inv == 404 and sb_sum == 200 and not leaked
          and not sum_b.get("open_invoices") and not sum_b.get("paid_invoices"),
          f"y={sy}/{spy} listed={inv_y in listed} orgB={sb_inv}/{sb_sum} leaked={leaked}")


m7_checks()
# --- end M7a ---


# ---- M7-3a 1099 tracking (own company; read-only report, nothing posts) ----
# Worked example from docs/evenbooks/design/m7-po-1099-mileage.md, tax year 2026, plus an equal-thirds bill payment,
# a voided bill payment, a credit-card expense, an untracked vendor and a below-threshold vendor.


def m7a_id(resp):
    return resp.get("id") or (resp.get("data") or {}).get("id") or (resp.get("bill_payment") or {}).get("id")


def m7a_cents(x):
    return int(round(float(x) * 100))


def m7a_checks():
    a = m1_new_company()
    req = lambda m, path, body=None: m1_req(m, path, body, auth_=a)
    accts = m1_list(a, "/accounts?structure=flat", "accounts")
    bank_ = next(x for x in accts if x.get("account_type") == "bank")

    def account(name, acc_type, code):
        st, r = req("POST", "/accounts", {"name": name, "accountType": acc_type, "code": code})
        if st not in (200, 201):
            raise RuntimeError(f"M7-3a account {name}: {st} {str(r)[:200]}")
        return m7a_id(r) or r.get("account", {}).get("id")

    labor = account("Contract labor 1099", "expense", "61099")
    rent = account("Office rent 1099", "expense", "61100")
    card = account("Company card 1099", "credit-card", "21099")

    def vendor(name):
        st, r = req("POST", "/vendors", {"displayName": name, "currencyCode": "USD"})
        return m7a_id(r)

    v, v2, u = vendor("Fieldwork Contracting"), vendor("Small Jobs Helper"), vendor("Untracked Supplies")

    # Account-to-box map: validation then the real map.
    st, r = req("PUT", "/ob/1099/account-boxes", {"mappings": [{"account_id": bank_["id"], "box": "NEC-1"}]})
    check("M7-3a mapping a bank account is refused", st == 400 and m1_err_code(r) == "ACCOUNT_NOT_EXPENSE_TYPE",
          f"status={st} {str(r)[:160]}")
    st, r = req("PUT", "/ob/1099/account-boxes", {"mappings": [{"account_id": labor, "box": "MISC-99"}]})
    check("M7-3a unknown box is refused", st == 400 and m1_err_code(r) == "BOX_UNKNOWN", f"status={st}")
    st, r = req("PUT", "/ob/1099/account-boxes", {"mappings": [{"account_id": labor, "box": "NEC-1"},
                                                              {"account_id": rent, "box": "MISC-1"}]})
    check("M7-3a account-to-box map saved", st == 200 and len(r.get("mappings", [])) == 2, f"status={st}")

    # Thresholds are data per payment year.
    for year, want in ((2025, 600), (2026, 2000), (2027, 2100)):
        st, r = req("GET", f"/ob/1099/boxes?year={year}")
        nec = next((b["threshold"] for b in r.get("boxes", []) if b["code"] == "NEC-1"), None)
        roy = next((b["threshold"] for b in r.get("boxes", []) if b["code"] == "MISC-2"), None)
        check(f"M7-3a {year} NEC threshold {want}, royalties 10", st == 200 and nec == want and roy == 10,
              f"nec={nec} royalties={roy}")

    # Tax ID: stored encrypted when the server has a key; refused (never stored in plain text) when it has none.
    st, prof = req("GET", f"/ob/vendors/{v}/tax-profile")
    has_key = bool(prof.get("encryption_available"))
    st, r = req("PUT", f"/ob/vendors/{v}/tax-profile", {"track_1099": True, "tax_id_type": "ein", "tax_id": "12-3456789"})
    if has_key:
        check("M7-3a tax ID saved masked", st == 200 and r.get("tax_id_masked") == "**-***6789"
              and "3456789" not in json.dumps(r), f"status={st} {r}")
    else:
        check("M7-3a tax ID refused without TAX_ID_ENCRYPTION_KEY",
              st == 422 and m1_err_code(r) == "TAX_ID_ENCRYPTION_UNAVAILABLE", f"status={st} {str(r)[:160]}")
        st, r = req("GET", f"/ob/vendors/{v}/tax-profile")
        check("M7-3a refused tax ID left nothing stored", st == 200 and not r.get("has_tax_id"), f"{r}")
        st, r = req("PUT", f"/ob/vendors/{v}/tax-profile", {"track_1099": True})
        check("M7-3a 1099 flag saves without a tax ID", st == 200 and r.get("track_1099") is True, f"status={st} {r}")
    st, r = req("PUT", f"/ob/vendors/{v}/tax-profile", {"track_1099": True, "tax_id": "12345"})
    check("M7-3a short tax ID refused", st == 400 and m1_err_code(r) == "TAX_ID_INVALID", f"status={st}")
    req("PUT", f"/ob/vendors/{v2}/tax-profile", {"track_1099": True})

    tb_before = call("GET", "/reports/trial-balance-sheet?fromDate=2025-01-01&toDate=2026-12-31", auth=a)["data"]["total"]

    def bill(no, day, lines):
        st, r = req("POST", "/bills", {"vendorId": v, "billNumber": no, "referenceNo": no, "billDate": day,
                                       "dueDate": day, "exchangeRate": 1, "open": True,
                                       "entries": [{"index": i + 1, "costAccountId": acc, "description": f"{no} line {i + 1}",
                                                    "quantity": 1, "rate": amt} for i, (acc, amt) in enumerate(lines)]})
        if st not in (200, 201):
            raise RuntimeError(f"M7-3a bill {no}: {st} {str(r)[:200]}")
        return m7a_id(r)

    def pay(no, day, bill_id, amount):
        st, r = req("POST", "/bill-payments", {"vendorId": v, "paymentAccountId": bank_["id"], "paymentDate": day,
                                               "paymentNumber": no, "exchangeRate": 1,
                                               "entries": [{"billId": bill_id, "paymentAmount": amount}]})
        if st not in (200, 201):
            raise RuntimeError(f"M7-3a payment {no}: {st} {str(r)[:200]}")
        return m7a_id(r)

    def expense(no, day, payee, account_id, pay_acc, amount):
        st, r = req("POST", "/expenses", {"referenceNo": no, "paymentDate": day, "paymentAccountId": pay_acc,
                                          "payeeId": payee, "publish": True,
                                          "categories": [{"index": 1, "expenseAccountId": account_id, "amount": amount}]})
        if st not in (200, 201):
            raise RuntimeError(f"M7-3a expense {no}: {st} {str(r)[:200]}")
        return m7a_id(r)

    b1 = bill("M7A-B1", "2025-11-15", [(labor, 600), (rent, 400)])
    pay("M7A-P1", "2026-01-10", b1, 500)
    b2 = bill("M7A-B2", "2026-02-01", [(labor, 50), (labor, 50), (rent, 50)])
    bp2 = pay("M7A-P2", "2026-02-05", b2, 100)
    expense("M7A-CHK1", "2026-03-01", v, labor, bank_["id"], 2000)
    card_exp = expense("M7A-CARD1", "2026-04-01", v, labor, card, 900)
    bp3 = pay("M7A-P3", "2026-05-01", b1, 250)
    st, r = req("POST", f"/bill-payments/{bp3}/void", {"reason": "M7-3a voided payment"})
    check("M7-3a bill payment voided", st == 200, f"status={st} {str(r)[:160]}")
    expense("M7A-U1", "2026-06-01", u, labor, bank_["id"], 700)
    expense("M7A-S1", "2026-06-02", v2, labor, bank_["id"], 1500)
    expense("M7A-OLD", "2025-12-31", v, labor, bank_["id"], 111)

    # Independent expectation (cents), worked out from the seed: bill payments spread by line amount / bill total.
    want = {"NEC-1": 30000 + 3334 + 3333 + 200000, "MISC-1": 20000 + 3333}
    st, summ = req("GET", "/ob/reports/1099-summary?year=2026&include=all")
    st2, det = req("GET", "/ob/reports/1099-detail?year=2026")
    check("M7-3a summary and detail answer", st == 200 and st2 == 200, f"{st} {st2}")
    vrow = next((x for x in summ.get("vendors", []) if x["vendor_id"] == v), None)
    got = {b: m7a_cents(vrow["boxes"][b]) for b in want} if vrow else None
    check("M7-3a summary equals the seeded cash paid over mapped accounts", got == want, f"got {got} want {want}")

    ok = True
    for x in summ.get("vendors", []):
        rows = [r_ for r_ in det.get("rows", []) if r_["vendor_id"] == x["vendor_id"]]
        for b in x["boxes"]:
            if m7a_cents(x["boxes"][b]) != sum(m7a_cents(r_["amount"]) for r_ in rows if r_["box"] == b):
                ok = False
    check("M7-3a summary per vendor and box equals the sum of its detail rows", ok)

    checks_ = det.get("allocation_checks", [])
    check("M7-3a every bill payment allocation sums exactly to the payment",
          bool(checks_) and all(m7a_cents(c["payment_amount"]) == m7a_cents(c["allocated_total"]) for c in checks_),
          f"{checks_}")
    thirds = sorted(m7a_cents(r_["amount"]) for r_ in det.get("rows", []) if r_["document_id"] == bp2
                    and r_["document_type"] == "bill_payment")
    check("M7-3a 100.00 over three equal lines -> 33.33/33.33/33.34", thirds == [3333, 3333, 3334], f"{thirds}")

    excl = det.get("excluded", [])
    check("M7-3a credit-card expense excluded", any(e["document_type"] == "expense" and e["document_id"] == card_exp
                                                    and e["reason"] == "credit_card" for e in excl))
    check("M7-3a voided bill payment excluded", any(e["document_type"] == "bill_payment" and e["document_id"] == bp3
                                                    and e["reason"] == "voided" for e in excl)
          and not any(r_["document_id"] == bp3 and r_["document_type"] == "bill_payment" for r_ in det.get("rows", [])))
    seen_vendors = {r_["vendor_id"] for r_ in det.get("rows", []) + excl} | {x["vendor_id"] for x in summ.get("vendors", [])}
    check("M7-3a untracked vendor never appears", u not in seen_vendors, f"{seen_vendors}")
    check("M7-3a 2025 payment left out of 2026", not any(r_.get("document_number") == "M7A-OLD"
                                                         for r_ in det.get("rows", []) + excl))
    check("M7-3a only mapped accounts appear", all(r_["account_id"] in (labor, rent) for r_ in det.get("rows", []) + excl))

    st, above = req("GET", "/ob/reports/1099-summary?year=2026&include=above_threshold")
    ids = [x["vendor_id"] for x in above.get("vendors", [])]
    check("M7-3a above_threshold keeps 2,366.67 and hides 1,500.00", v in ids and v2 not in ids, f"{ids}")
    st, s25 = req("GET", "/ob/reports/1099-summary?year=2025&include=all")
    v25 = next((x for x in s25.get("vendors", []) if x["vendor_id"] == v), None)
    check("M7-3a 2025 year counts only 2025 payment dates (111.00)", v25 and m7a_cents(v25["boxes"]["NEC-1"]) == 11100,
          f"{v25}")

    st, r = req("GET", "/ob/reports/1099-summary?year=1899")
    check("M7-3a invalid year refused", st == 400 and m1_err_code(r) == "YEAR_INVALID", f"status={st}")

    def export_csv(qs):
        # The export answers text/csv, so it can't go through the JSON helper.
        h = {"accept": "text/csv", "authorization": f"Bearer {a['token']}", "organization-id": str(a["org"])}
        rq = urllib.request.Request(API + "/ob/reports/1099-summary/export?" + qs, method="GET", headers=h)
        try:
            with urllib.request.urlopen(rq, timeout=120) as r:
                return r.status, r.read().decode()
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode()

    st, raw_csv = export_csv("year=2026&include=all")
    check("M7-3a CSV export answers with masked IDs only",
          st == 200 and "Fieldwork" in raw_csv and "3456789" not in raw_csv, f"status={st} {raw_csv[:160]!r}")
    st, raw_csv = export_csv("year=2026&include=all&full_tax_ids=true")
    check("M7-3a admin may export full tax IDs", st == 200 and "Fieldwork" in raw_csv, f"status={st} {raw_csv[:160]!r}")
    st, logs = m1_req("GET", "/audit-logs?subject=Vendor&page=1&page_size=100", auth_=a)
    rows = logs.get("data") or []
    acts = [str(x.get("action", "")).lower() for x in rows]
    check("M7-3a exports written to the audit log",
          sum(1 for x in acts if "1099" in x and "export" in x) >= 2, f"{acts[:6]}")

    tb_after = call("GET", "/reports/trial-balance-sheet?fromDate=2025-01-01&toDate=2026-12-31", auth=a)["data"]["total"]
    check("M7-3a trial balance balanced after the seed", near(tb_after["debit"], tb_after["credit"]),
          f"before={tb_before} after={tb_after}")


m7a_checks()
# ---- end M7-3a 1099 tracking ----
# ---- Ops M7.4a custom fields ----
# docs/evenbooks/design/m7-custom-fields.md. AR1: defining fields and saving values never touches the ledger.


def m74a_ledger_state():
    """(GL row count over all dates, trial balance totals) for the main company."""
    det = c3_ob("transactions", "fromDate=2000-01-01&toDate=2099-12-31&basis=accrual&layout=transactions&groupBy=none")
    rows = sum(1 for r in c3_walk(det.get("rows")) if c3_g(r, "row_type") == "data")
    tbt = call("GET", "/reports/trial-balance-sheet?fromDate=2000-01-01&toDate=2099-12-31", auth=auth)["data"]["total"]
    return rows, round(float(tbt["debit"]), 2), round(float(tbt["credit"]), 2)


def m74a_checks():
    tag = secrets.token_hex(3)
    bill = call("POST", "/bills", {"vendorId": vend_id, "billDate": d, "dueDate": d, "billNumber": f"CF-{tag}",
                                   "open": True, "entries": [{"index": 1, "itemId": item_id, "rate": 40,
                                                              "quantity": 1}]}, auth)
    bill_id = bill.get("id") or bill.get("data", {}).get("id")
    new_inv = lambda no: call("POST", "/sale-invoices", {
        "customerId": cust_id, "invoiceDate": d, "dueDate": d, "delivered": True, "invoiceNo": no,
        "entries": [{"index": 1, "itemId": item_id, "rate": 45, "quantity": 1}]}, auth)
    inv = new_inv(f"CF-{tag}")
    inv_id = inv.get("id") or inv.get("data", {}).get("id")
    voided = new_inv(f"CFV-{tag}")
    voided_id = voided.get("id") or voided.get("data", {}).get("id")
    st_v, _ = m1_req("POST", f"/sale-invoices/{voided_id}/void", {"reason": "M7.4a invariant"}, auth)
    before = m74a_ledger_state()

    specs = [("text", f"PO number {tag}", None, ["SaleInvoice", "Bill"], "PO-77", "PO-77"),
             ("number", f"Crew size {tag}", None, ["SaleInvoice"], "12.50", "12.5"),
             ("date", f"Event date {tag}", None, ["SaleInvoice", "Customer"], "2026-06-30", "2026-06-30"),
             ("dropdown", f"Sales rep {tag}", ["North", "South"], ["SaleInvoice", "Bill"], "South", "South")]
    fields = {}
    for dtype, name, options, targets, _, _ in specs:
        body = {"name": name, "data_type": dtype, "targets": [{"entity_type": t} for t in targets]}
        if options:
            body["options"] = options
        st, f = m1_req("POST", "/ob/custom-fields", body, auth)
        fields[dtype] = f.get("id") if st == 201 else None
    check("M7.4a defines one custom field of each type", all(fields.values()), str(fields))
    if not all(fields.values()):
        return

    st_i, _ = m1_req("PUT", f"/ob/custom-field-values/SaleInvoice/{inv_id}", {"values": [
        {"field_id": fields[t], "value": raw} for t, _, _, _, raw, _ in specs]}, auth)
    st_b, _ = m1_req("PUT", f"/ob/custom-field-values/Bill/{bill_id}", {"values": [
        {"field_id": fields["text"], "value": "PO-88"}, {"field_id": fields["dropdown"], "value": "North"}]}, auth)
    st_c, _ = m1_req("PUT", f"/ob/custom-field-values/Customer/{cust_id}", {"values": [
        {"field_id": fields["date"], "value": "2026-01-02"}]}, auth)
    st, got = m1_req("GET", f"/ob/custom-field-values/SaleInvoice/{inv_id}", auth_=auth)
    by_id = {f.get("field_id"): f.get("value") for f in got.get("fields", [])}
    want = {fields[t]: shown for t, _, _, _, _, shown in specs}
    check("m74a_value_roundtrip_types: text, number, date and dropdown values read back as saved",
          (st_i, st_b, st_c, st) == (200, 200, 200, 200) and all(by_id.get(k) == v for k, v in want.items()),
          f"status={(st_i, st_b, st_c, st)} got={by_id} want={want}")

    st, err = m1_req("PUT", f"/ob/custom-field-values/SaleInvoice/{inv_id}", {"values": [
        {"field_id": fields["dropdown"], "value": "East"}]}, auth)
    check("M7.4a an unknown dropdown choice is refused (400 CUSTOM_FIELD_VALUE_INVALID)",
          st == 400 and "CUSTOM_FIELD_VALUE_INVALID" in json.dumps(err), f"{st} {str(err)[:160]}")
    st, err = m1_req("PUT", f"/ob/custom-field-values/Bill/{bill_id}", {"values": [
        {"field_id": fields["number"], "value": "3"}]}, auth)
    check("M7.4a a field not used for bills is refused on a bill (400 CUSTOM_FIELD_NOT_APPLICABLE)",
          st == 400 and "CUSTOM_FIELD_NOT_APPLICABLE" in json.dumps(err), f"{st} {str(err)[:160]}")
    st, err = m1_req("PUT", f"/ob/custom-fields/{fields['text']}", {"data_type": "number"}, auth)
    check("M7.4a the data type is locked once a value exists (400 CUSTOM_FIELD_TYPE_LOCKED)",
          st == 400 and "CUSTOM_FIELD_TYPE_LOCKED" in json.dumps(err), f"{st} {str(err)[:160]}")

    st, err = m1_req("PUT", f"/ob/custom-field-values/SaleInvoice/{voided_id}", {"values": [
        {"field_id": fields["text"], "value": "PO-X"}]}, auth)
    check("M7.4a a voided invoice refuses custom field writes (400 DOCUMENT_VOIDED)",
          st_v in (200, 201) and st == 400 and "DOCUMENT_VOIDED" in json.dumps(err), f"void={st_v} {st} {str(err)[:160]}")

    st, _ = m1_req("POST", f"/ob/custom-fields/{fields['number']}/deactivate", {}, auth)
    st2, got = m1_req("GET", f"/ob/custom-field-values/SaleInvoice/{inv_id}", auth_=auth)
    num = next((f for f in got.get("fields", []) if f.get("field_id") == fields["number"]), {})
    check("M7.4a a deactivated field still shows its value read-only on the old invoice",
          st == 201 and num.get("value") == "12.5" and num.get("read_only") is True, f"{st} {st2} {num}")

    after = m74a_ledger_state()
    check("m74a_custom_fields_non_posting: GL row count and trial balance unchanged by fields and values",
          before == after and before[1] == before[2], f"before={before} after={after}")


m74a_checks()
# ---- end Ops M7.4a custom fields ----

# ---- Ops M7.4d custom report builder ----
# docs/evenbooks/design/m7-report-builder.md. AR6: builder reports tie out to the P&L and trial balance to the cent,
# custom-field filters partition the total, pivot totals agree. AR1: running and saving reports posts nothing.
M74D_PNL_TYPES = ["income", "other-income", "cost-of-goods-sold", "expense", "other-expense"]


def m74d_run(spec):
    return m1_req("POST", "/ob/reports/custom/run", {"spec": spec}, auth)


def m74d_grand(res):
    for r in (res or {}).get("rows", []) if isinstance(res, dict) else []:
        if r.get("id") == "grand_total":
            return r.get("cells") or {}
    return {}


def m74d_cents(v):
    return int(round(float(v or 0) * 100))


def m74d_checks():
    y0 = f"{d[:4]}-01-01"
    pnl_spec = {"source": "transactions", "columns": ["account", "net"], "groupBy": ["account"], "detail": False,
                "filters": [{"field": "account_type", "op": "in", "value": M74D_PNL_TYPES}],
                "dateRange": {"from": y0, "to": d}, "basis": "accrual"}
    st, res = m74d_run(pnl_spec)
    pl = call("GET", f"/reports/profit-loss-sheet?fromDate={y0}&toDate={d}&basis=accrual", auth=auth)["data"]
    ni = row_total(pl, "NET_INCOME")
    built_ni = -float(m74d_grand(res).get("net") or 0)
    bad = []
    nodes = list(c3_account_nodes(pl))
    for n in nodes:
        want = (n.get("total") or {}).get("amount") or 0
        st_a, one = m74d_run({"source": "transactions", "columns": ["amount"],
                              "filters": [{"field": "account", "op": "in", "value": [n["id"]]}],
                              "dateRange": {"from": y0, "to": d}, "basis": "accrual"})
        got = m74d_grand(one).get("amount")
        if st_a != 200 or m74d_cents(got) != m74d_cents(want):
            bad.append((n.get("name"), want, got, st_a))
    check("m74d_builder_equals_pnl: builder net by account (P&L types) == P&L net income, and every P&L account "
          "cell == the builder total for that account, to the cent",
          st == 200 and m74d_cents(built_ni) == m74d_cents(ni) and not bad and nodes,
          f"status={st} builder={built_ni} pnl={ni} accounts={len(nodes)} bad={bad[:3]}")

    # Trial balance activity: all-time per-account debit - credit (leaf accounts) and debits == credits. Accounts are
    # matched by id (one builder run per leaf account, filtered on that account), not by label, so duplicate names
    # cannot give false mismatches; the per-account debits must also add up to the builder's grand total.
    all_time = {"from": "2000-01-01", "to": "2099-12-31"}
    st, res = m74d_run({"source": "transactions", "columns": ["account", "debit", "credit"], "groupBy": ["account"],
                        "detail": False, "dateRange": all_time, "basis": "accrual"})
    totals = m74d_grand(res)
    tb = call("GET", "/reports/trial-balance-sheet?fromDate=2000-01-01&toDate=2099-12-31&basis=accrual",
              auth=auth)["data"]
    tb_bad, compared, debit_sum, stack = [], 0, 0, list(tb.get("accounts", []))
    while stack:
        x = stack.pop()
        if x.get("children"):
            stack.extend(x["children"])
            continue
        want = m74d_cents(x.get("debit")) - m74d_cents(x.get("credit"))
        st_a, one = m74d_run({"source": "transactions", "columns": ["debit", "credit"],
                              "filters": [{"field": "account", "op": "in", "value": [x.get("id")]}],
                              "dateRange": all_time, "basis": "accrual"})
        g = m74d_grand(one)
        got = m74d_cents(g.get("debit")) - m74d_cents(g.get("credit"))
        debit_sum += m74d_cents(g.get("debit"))
        compared += 1
        if st_a != 200 or want != got:
            tb_bad.append((x.get("id"), x.get("name"), want, got, st_a))
    check("m74d_builder_equals_tb_activity: all-time builder debits == credits, every leaf account's "
          "debit - credit (matched by account id) == the trial balance, and the per-account debits add up to the "
          "builder total",
          st == 200 and m74d_cents(totals.get("debit")) == m74d_cents(totals.get("credit")) and not tb_bad
          and compared > 0 and debit_sum == m74d_cents(totals.get("debit")),
          f"status={st} debit={totals.get('debit')} credit={totals.get('credit')} compared={compared} "
          f"debit_sum={debit_sum / 100} bad={tb_bad[:3]}")

    # Custom field partition: a dropdown on invoices, one tagged invoice and one untagged.
    before = m74a_ledger_state()
    tag = secrets.token_hex(3)
    st_f, fld = m1_req("POST", "/ob/custom-fields", {"name": f"Crew {tag}", "data_type": "dropdown",
                                                     "options": ["North", "South"],
                                                     "targets": [{"entity_type": "SaleInvoice"}]}, auth)
    fid = fld.get("id") if st_f == 201 else None
    inv_ids = []
    for no in (f"RB-{tag}-1", f"RB-{tag}-2"):
        inv = call("POST", "/sale-invoices", {"customerId": cust_id, "invoiceDate": d, "dueDate": d, "delivered": True,
                                              "invoiceNo": no, "entries": [{"index": 1, "itemId": item_id,
                                                                            "rate": 61.37, "quantity": 1}]}, auth)
        inv_ids.append(inv.get("id") or inv.get("data", {}).get("id"))
    after_invoices = m74a_ledger_state()
    st_v, _ = m1_req("PUT", f"/ob/custom-field-values/SaleInvoice/{inv_ids[0]}",
                     {"values": [{"field_id": fid, "value": "North"}]}, auth)
    base = {"source": "transactions", "columns": ["date", "amount"], "dateRange": {"from": d, "to": d},
            "filters": [{"field": "account_type", "op": "in", "value": ["income"]}]}
    got = {}
    for name, extra in (("all", []), ("with", [{"field": f"cf_{fid}", "op": "not_empty"}]),
                        ("without", [{"field": f"cf_{fid}", "op": "is_empty"}]),
                        ("north", [{"field": f"cf_{fid}", "op": "eq", "value": "North"}])):
        st_r, r = m74d_run({**base, "filters": base["filters"] + extra})
        got[name] = m74d_cents(m74d_grand(r).get("amount")) if st_r == 200 else None
    check("m74d_custom_field_partition: income with the field + without it == all income; the tagged invoice is "
          "the 'with' total (61.37)",
          fid and st_v == 200 and None not in got.values() and got["with"] + got["without"] == got["all"]
          and got["with"] == 6137 and got["north"] == 6137,
          f"field={st_f} values={st_v} got={got}")

    # Pivot: account x month over the P&L types, measure net; rows, columns and grand total agree with the P&L.
    st, pv = m74d_run({"source": "transactions", "columns": [],
                       "filters": [{"field": "account_type", "op": "in", "value": M74D_PNL_TYPES}],
                       "pivot": {"rowField": "account", "columnField": "month", "measure": "net",
                                 "aggregate": "sum"},
                       "dateRange": {"from": y0, "to": d}, "basis": "accrual"})
    grand = m74d_grand(pv)
    body = [r for r in (pv.get("rows") or []) if r.get("id") != "grand_total"] if isinstance(pv, dict) else []
    cols = [c["key"] for c in (pv.get("columns") or []) if str(c.get("key", "")).startswith("p_")] \
        if isinstance(pv, dict) else []
    rows_sum = sum(m74d_cents((r.get("cells") or {}).get("total")) for r in body)
    cols_sum = sum(m74d_cents(grand.get(k)) for k in cols)
    total = m74d_cents(grand.get("total"))
    pl_now = call("GET", f"/reports/profit-loss-sheet?fromDate={y0}&toDate={d}&basis=accrual", auth=auth)["data"]
    check("m74d_pivot_totals: pivot row totals and column totals == grand total (within per-cell rounding) "
          "and the grand total == -P&L net income",
          st == 200 and abs(rows_sum - total) <= len(body) and abs(cols_sum - total) <= len(cols)
          and total == -m74d_cents(row_total(pl_now, "NET_INCOME")),
          f"status={st} rows={rows_sum} cols={cols_sum} total={total} ni={row_total(pl_now, 'NET_INCOME')}")

    # AR1: saving a group and a private builder report posts nothing.
    st_g, grp = m1_req("POST", "/ob/report-groups", {"name": f"Month-end {tag}"}, auth)
    st_s, sv = m1_req("POST", "/ob/saved-reports", {"name": f"Builder {tag}", "report_type": "custom",
                                                    "group_id": grp.get("id"), "shared": False,
                                                    "options": {"spec": pnl_spec}}, auth)
    st_bad, bad_res = m74d_run({"source": "transactions", "columns": ["amount; DROP TABLE accounts"]})
    final = m74a_ledger_state()
    check("M7.4d saving a report group and a private builder report changes no GL rows; hostile field refused",
          st_g == 201 and st_s == 201 and final == after_invoices and before[1] == before[2]
          and st_bad == 400 and "REPORT_FIELD_UNKNOWN" in json.dumps(bad_res),
          f"group={st_g} saved={st_s} {str(sv)[:120]} bad={st_bad} before={after_invoices} after={final}")
    if st_s == 201:
        m1_req("DELETE", f"/ob/saved-reports/{sv.get('id')}", None, auth)
    if st_g == 201:
        m1_req("DELETE", f"/ob/report-groups/{grp.get('id')}", None, auth)
    if fid:
        m1_req("POST", f"/ob/custom-fields/{fid}/deactivate", {}, auth)


m74d_checks()
# ---- end Ops M7.4d custom report builder ----


# ---- M7.2 projects, time tracking and labor cost (design/m7-projects-time.md) ----
# Own fresh company and fixed 2025 dates, so nothing depends on other checks, the wall clock or the timezone.
from decimal import ROUND_HALF_UP, Decimal  # noqa: E402

M72_FROM, M72_TO = "2025-01-01", "2025-12-31"


def m72_dec(v):
    return Decimal(str(v if v is not None else 0))


def m72_round2(v):
    return m72_dec(v).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def m72_walk(rows):
    for r in rows or []:
        yield r
        yield from m72_walk(r.get("children"))


def m72_checks():
    import threading

    a = m1_new_company()

    def req(method, path, body=None):
        return m1_req(method, path, body, a)

    def ok(method, path, body=None):
        st, r = req(method, path, body)
        if st >= 300:
            raise RuntimeError(f"M7.2 {method} {path} -> {st}: {str(r)[:400]}")
        return r

    def err(r):
        errs = (r or {}).get("errors") or []
        return errs[0].get("type") if errs else None

    def tb():
        t = ok("GET", f"/reports/trial-balance-sheet?fromDate={M72_FROM}&toDate={M72_TO}")["data"]["total"]
        return m72_dec(t["debit"]), m72_dec(t["credit"])

    def gl_lines(extra=""):
        r = ok("GET", f"/ob/reports/transactions?from_date={M72_FROM}&to_date={M72_TO}&account_scope=all"
                      f"&group_by=none&layout=lines{extra}")
        return [x for x in m72_walk(r.get("rows")) if x.get("link")]

    def doc_lines(ref_type, ref_id, project_ids):
        return [x for x in gl_lines(f"&transaction_types={ref_type}&project_ids={project_ids}")
                if x["link"].get("reference_type") == ref_type and int(x["link"].get("reference_id")) == int(ref_id)]

    def pnl_net():
        r = ok("GET", f"/reports/profit-loss-sheet?fromDate={M72_FROM}&toDate={M72_TO}")["data"]
        # The engine's P&L sums in JS floats (288.54999999999995); compare at cents.
        return m72_round2(row_total(r, "NET_INCOME") or 0)

    accs = ok("GET", "/accounts")
    accs = accs.get("accounts", accs.get("data", accs))
    names = {x["name"]: x["id"] for x in accs}
    cust = ok("POST", "/customers", {"customerType": "business", "displayName": "Harbor Kitchen Client",
                                     "currencyCode": "USD"})["id"]
    vend = ok("POST", "/vendors", {"displayName": "Cabinet Subcontractor", "currencyCode": "USD"})["id"]
    item = int(ok("POST", "/items", {"name": "Carpentry labor (hour)", "type": "service", "sellable": True,
                                     "purchasable": True, "sellPrice": 80, "costPrice": 30,
                                     "sellAccountId": names["Sales of Product Income"],
                                     "costAccountId": names["Cost of Goods Sold"]})["id"])

    # AR1: projects, employees, cost rates and time post nothing.
    tb0, lines0, net0 = tb(), len(gl_lines()), pnl_net()
    proj = ok("POST", "/ob/projects", {"name": "Kitchen remodel", "customerId": cust, "startDate": "2025-03-01"})["id"]
    emp = ok("POST", "/ob/employees", {"displayName": "Pat Carpenter"})["id"]
    ok("PUT", f"/ob/cost-rates/employee/{emp}", {"rates": [{"costRate": 30, "effectiveFrom": "2025-01-01"}]})
    t1 = ok("POST", "/ob/time-activities", {"workerType": "employee", "workerId": emp, "date": "2025-03-03",
                                            "projectId": proj, "itemId": item, "billable": True, "billRate": 80,
                                            "startTime": "08:00", "endTime": "16:30", "breakMinutes": 60,
                                            "description": "Cabinets"})
    tmp = ok("POST", "/ob/time-activities", {"workerType": "employee", "workerId": emp, "date": "2025-03-04",
                                             "projectId": proj, "minutes": 45})
    ok("PUT", f"/ob/time-activities/{tmp['id']}", {"workerType": "employee", "workerId": emp, "date": "2025-03-04",
                                                   "projectId": proj, "minutes": 50})
    ok("DELETE", f"/ob/time-activities/{tmp['id']}")
    ok("PUT", "/ob/timesheets", {"workerType": "employee", "workerId": emp, "weekOf": "2025-03-10",
                                 "rows": [{"projectId": proj, "cells": [{"date": "2025-03-11", "minutes": 0}]}]})
    tb1, lines1, net1 = tb(), len(gl_lines()), pnl_net()
    check("m72_time_non_posting: projects/employees/cost rates/time leave GL rows, TB and P&L unchanged",
          tb0 == tb1 and lines0 == lines1 and net0 == net1 and t1.get("minutes") == 450
          and m72_dec(t1.get("labor_cost")) == Decimal("225"),
          f"tb {tb0}->{tb1} lines {lines0}->{lines1} net {net0}->{net1} minutes={t1.get('minutes')} "
          f"labor={t1.get('labor_cost')}")

    # Worked example: contractor bill 400 tagged to the project; invoice pulls the 7h30 @ 80.
    bill = ok("POST", "/bills", {"vendorId": vend, "billDate": "2025-03-04", "dueDate": "2025-03-04",
                                 "billNumber": "M72-B-1", "open": True, "projectId": proj,
                                 "entries": [{"index": 1, "description": "Subcontract cabinets",
                                              "costAccountId": names["Cost of Goods Sold"], "quantity": 1,
                                              "rate": 400}]})
    inv = ok("POST", "/ob/sale-invoices", {"customerId": cust, "invoiceDate": "2025-03-05", "dueDate": "2025-03-05",
                                           "invoiceNo": "M72-INV-9", "delivered": True, "projectId": proj,
                                           "entries": [], "timeActivityIds": [t1["id"]]})
    inv_id = inv["id"]
    # An untagged invoice, so "no project" is not empty in the partition check.
    ok("POST", "/sale-invoices", {"customerId": cust, "invoiceDate": "2025-03-06", "dueDate": "2025-03-06",
                                  "invoiceNo": "M72-INV-10", "delivered": True,
                                  "entries": [{"index": 1, "itemId": item, "quantity": 1, "rate": 55.55}]})

    tagged = doc_lines("SaleInvoice", inv_id, proj)
    untagged = doc_lines("SaleInvoice", inv_id, 0)
    bill_untagged = doc_lines("Bill", bill["id"], 0)
    check("m72_project_tag_on_invoice_gl: every GL row of a project invoice (and bill) carries the project",
          len(tagged) >= 2 and not untagged and not bill_untagged,
          f"tagged={len(tagged)} untagged={len(untagged)} bill_untagged={len(bill_untagged)}")
    cust2 = ok("POST", "/customers", {"customerType": "business", "displayName": "Second Client",
                                      "currencyCode": "USD"})["id"]
    st, mism = req("POST", "/sale-invoices", {"customerId": cust2, "invoiceDate": "2025-03-05",
                                              "dueDate": "2025-03-05", "invoiceNo": "M72-BAD", "delivered": True,
                                              "projectId": proj,
                                              "entries": [{"index": 1, "itemId": item, "quantity": 1, "rate": 1}]})
    check("m72_project_tag_on_invoice_gl: invoice for another customer than the project is refused",
          st == 400 and err(mism) == "PROJECT_CUSTOMER_MISMATCH", f"status={st} type={err(mism)}")

    t1b = ok("GET", f"/ob/time-activities/{t1['id']}")
    invoice = ok("GET", f"/sale-invoices/{inv_id}")
    invoice = invoice.get("data", invoice)
    lines = invoice.get("entries") or []
    line = next((x for x in lines if int(x.get("index")) == int(t1b.get("invoice_line_index") or -1)), None)
    hours = m72_round2(Decimal(450) / Decimal(60))
    check("m72_billed_time_links_live_invoice: billed time points at a live invoice line with its item, hours and rate",
          t1b.get("status") == "billed" and t1b.get("invoice_id") == inv_id and line is not None
          and int(line.get("item_id")) == item and m72_dec(line.get("quantity")) == hours
          and m72_dec(line.get("rate")) == Decimal("80"),
          f"status={t1b.get('status')} invoice={t1b.get('invoice_id')} line={line and (line.get('item_id'), line.get('quantity'), line.get('rate'))}")
    amount = m72_round2(m72_dec(line and line.get("quantity")) * m72_dec(line and line.get("rate")))
    check("m72_time_line_amount_rule: line amount = round(round(minutes/60,2) x rate, 2) and the invoice total ties",
          amount == Decimal("600.00") and m72_dec(t1b.get("billable_amount")) == amount
          and m72_round2(invoice.get("total")) == amount,
          f"line={amount} entry={t1b.get('billable_amount')} invoice={invoice.get('total')}")
    # 20 min @ 100.00 = 0.33 h -> 33.00, billed by exactly one of 4 parallel invoices.
    t2 = ok("POST", "/ob/time-activities", {"workerType": "employee", "workerId": emp, "date": "2025-03-07",
                                            "projectId": proj, "itemId": item, "billable": True, "billRate": 100,
                                            "minutes": 20})
    out = []
    gate = threading.Barrier(4)

    def pull(i):
        gate.wait()
        out.append(req("POST", "/ob/sale-invoices", {"customerId": cust, "invoiceDate": "2025-03-07",
                                                     "dueDate": "2025-03-07", "invoiceNo": f"M72-PAR-{i}",
                                                     "delivered": True, "projectId": proj, "entries": [],
                                                     "timeActivityIds": [t2["id"]]}))

    threads = [threading.Thread(target=pull, args=(i,)) for i in range(4)]
    [th.start() for th in threads]
    [th.join() for th in threads]
    wins = [r for st_, r in out if st_ < 300]
    losers = [err(r) for st_, r in out if st_ >= 300]
    t2b = ok("GET", f"/ob/time-activities/{t2['id']}")
    win_inv = ok("GET", f"/sale-invoices/{wins[0]['id']}") if len(wins) == 1 else {}
    win_inv = win_inv.get("data", win_inv)
    st, again = req("POST", "/ob/sale-invoices", {"customerId": cust, "invoiceDate": "2025-03-07",
                                                  "dueDate": "2025-03-07", "invoiceNo": "M72-AGAIN",
                                                  "delivered": True, "entries": [], "timeActivityIds": [t1["id"]]})
    check("m72_time_billed_once: 4 parallel pulls bill the entry once; re-pulling billed time is refused",
          len(wins) == 1 and all(x in ("TIME_ACTIVITY_NOT_UNBILLED", "TIME_ACTIVITY_CHANGED") for x in losers)
          and t2b.get("invoice_id") == wins[0]["id"] and m72_round2(win_inv.get("total")) == Decimal("33.00")
          and st == 400 and err(again) == "TIME_ACTIVITY_NOT_UNBILLED",
          f"wins={len(wins)} losers={losers} total={win_inv.get('total')} again={st}/{err(again)}")

    # AR7: profitability ties to the GL and partitions the P&L.
    summ = ok("GET", f"/ob/projects/{proj}/summary?from_date={M72_FROM}&to_date={M72_TO}")
    inc_rep = ok("GET", f"/ob/reports/transactions?from_date={M72_FROM}&to_date={M72_TO}&project_ids={proj}"
                        f"&account_types=income,other-income&group_by=none&layout=lines")
    inc_gl = m72_dec((inc_rep.get("totals") or {}).get("amount"))
    want = {"income": Decimal("633"), "costs_in_books": Decimal("400"),
            "labor_cost": Decimal("235"), "profit": Decimal("-2")}
    got = {k: m72_dec(summ.get(k)) for k in want}
    check("m72_profitability_ties_to_pnl: project income = its GL income lines; worked example + 20 min entry",
          got == want and inc_gl == got["income"], f"got={got} want={want} gl_income={inc_gl}")
    rep = ok("GET", f"/ob/project-reports/project-profitability?from_date={M72_FROM}&to_date={M72_TO}")
    rows = list(rep.get("rows") or []) + [rep.get("no_project") or {}]
    part = sum((m72_dec(r.get("income")) - m72_dec(r.get("costs_in_books")) for r in rows), Decimal(0))
    net = pnl_net()
    check("m72_projects_partition_pnl: sum over projects + no project of income - costs in books = P&L net income",
          part == net and m72_dec((rep.get("no_project") or {}).get("income")) == Decimal("55.55"),
          f"partition={part} pnl_net={net} no_project={rep.get('no_project')}")

    # Void (A1): reversal tagged, income nets to zero for that invoice, time back to Unbilled.
    st, _ = req("POST", f"/sale-invoices/{inv_id}/void", {"reason": "M7.2 check"})
    t1c = ok("GET", f"/ob/time-activities/{t1['id']}")
    summ2 = ok("GET", f"/ob/projects/{proj}/summary?from_date={M72_FROM}&to_date={M72_TO}")
    still_untagged = doc_lines("SaleInvoice", inv_id, 0)
    check("m72_void_releases_time: voiding the invoice returns its time to Unbilled and project income drops 600",
          st == 200 and t1c.get("status") == "unbilled" and t1c.get("invoice_id") is None
          and m72_dec(summ2.get("income")) == Decimal("33") and not still_untagged
          and m72_dec(summ2.get("unbilled_time_amount")) == Decimal("600"),
          f"void={st} status={t1c.get('status')} invoice={t1c.get('invoice_id')} income={summ2.get('income')} "
          f"unbilled={summ2.get('unbilled_time_amount')}")
    # AR3a: billed time posts its income under its own project.
    proj_a = ok("POST", "/ob/projects", {"name": "Deck build", "customerId": cust})["id"]
    proj_b = ok("POST", "/ob/projects", {"name": "Fence repair", "customerId": cust})["id"]
    ta = ok("POST", "/ob/time-activities", {"workerType": "employee", "workerId": emp, "date": "2025-03-12",
                                            "projectId": proj_a, "itemId": item, "billable": True, "billRate": 50,
                                            "minutes": 60})
    st_w, wrong = req("POST", "/ob/sale-invoices", {"customerId": cust, "invoiceDate": "2025-03-12",
                                                    "dueDate": "2025-03-12", "invoiceNo": "M72-PROJ-BAD",
                                                    "delivered": True, "projectId": proj_b, "entries": [],
                                                    "timeActivityIds": [ta["id"]]})
    inv_a = ok("POST", "/ob/sale-invoices", {"customerId": cust, "invoiceDate": "2025-03-12",
                                             "dueDate": "2025-03-12", "invoiceNo": "M72-PROJ-A",
                                             "delivered": True, "entries": [], "timeActivityIds": [ta["id"]]})["id"]
    saved_a = ok("GET", f"/sale-invoices/{inv_a}")
    saved_a = saved_a.get("data", saved_a)
    a_tagged = doc_lines("SaleInvoice", inv_a, proj_a)
    a_untagged = doc_lines("SaleInvoice", inv_a, 0)
    summ_a = ok("GET", f"/ob/projects/{proj_a}/summary?from_date={M72_FROM}&to_date={M72_TO}")
    summ_b = ok("GET", f"/ob/projects/{proj_b}/summary?from_date={M72_FROM}&to_date={M72_TO}")
    check("m72_time_income_under_its_project: time from project A bills under A (header defaults to A, GL rows "
          "tagged A, A's income = 50); an invoice for project B pulling A's time is refused",
          st_w == 400 and err(wrong) == "TIME_PROJECT_MISMATCH"
          and int(saved_a.get("project_id") or 0) == int(proj_a) and len(a_tagged) >= 2 and not a_untagged
          and m72_dec(summ_a.get("income")) == Decimal("50") and m72_dec(summ_b.get("income")) == Decimal("0"),
          f"wrong={st_w}/{err(wrong)} header={saved_a.get('project_id')} tagged={len(a_tagged)} "
          f"untagged={len(a_untagged)} income_a={summ_a.get('income')} income_b={summ_b.get('income')}")

    tbv = tb()
    check("m72 trial balance balances after the M7.2 flow", tbv[0] == tbv[1], f"{tbv}")


m72_checks()
# ---- end M7.2 ----
# --- Ops M7.4c --- Budgets UI: grid, subdivisions, Budget vs. actuals (design m7-item4.md, slice 4c) ---------
# Budgets never post (AR1); lines roll up into the upstream budget_entries (AR5); the Actual column equals the
# Profit and Loss for the same period and basis, in total and per class.
def m74c_flat(rows):
    out = []
    for r in rows or []:
        out.append(r)
        out.extend(m74c_flat(r.get("children")))
    return out


def m74c_row(report, row_id):
    return next((r for r in m74c_flat(report.get("rows")) if r.get("id") == row_id), None)


def m74c_ledger_state():
    """(GL line count, TB debit, TB credit) for every date."""
    tx = call("GET", "/ob/reports/transactions?fromDate=1900-01-01&toDate=2199-12-31&groupBy=none&basis=accrual",
              auth=auth)
    count = (tx.get("truncated") or {}).get("total") or len(
        [r for r in m74c_flat(tx.get("rows")) if r.get("row_type") == "data"])
    tbt = call("GET", "/reports/trial-balance-sheet?fromDate=1900-01-01&toDate=2199-12-31", auth=auth)["data"]["total"]
    return count, round(tbt["debit"], 2), round(tbt["credit"], 2)


def m74c_checks():
    year = int(d[:4])
    full_year = f"?fromDate={year}-01-01&toDate={year}-12-31&basis=accrual"
    call("PUT", "/ob/dimensions/settings", {"trackClasses": True}, auth)
    classes = call("GET", "/ob/classes", auth=auth)
    classes = classes.get("data", classes) if isinstance(classes, dict) else classes
    by_name = {c["name"]: c for c in classes}
    events, retail = by_name.get("Events"), by_name.get("Retail")
    rent, cogs_acct = acct("Rent"), acct("Cost of Goods Sold")
    before = m74c_ledger_state()

    # Monthly budget subdivided by class: Events Rent 100.00/month Jan-Mar, Retail Rent 50.00 in Jan.
    b = call("POST", "/ob/budgets", {"name": f"M7.4c by class {secrets.token_hex(3)}", "fiscalYear": year,
                                     "interval": "month", "subdivideBy": "class"}, auth)["budget"]
    months = [f"{year}-{m:02d}-01" for m in (1, 2, 3)]
    call("PUT", f"/ob/budgets/{b['id']}/grid", {"subdivisionId": events["id"], "cells": [
        {"accountId": rent, "period": m, "amount": "100.00"} for m in months]}, auth)
    call("PUT", f"/ob/budgets/{b['id']}/grid", {"subdivisionId": retail["id"], "cells": [
        {"accountId": rent, "period": months[0], "amount": 50}]}, auth)

    # Quarterly budget, not subdivided: 1,000.00 for Q1 on COGS splits 333.33 / 333.33 / 333.34.
    qb = call("POST", "/ob/budgets", {"name": f"M7.4c quarterly {secrets.token_hex(3)}", "fiscalYear": year,
                                      "interval": "quarter"}, auth)["budget"]
    grid = call("PUT", f"/ob/budgets/{qb['id']}/grid", {"cells": [
        {"accountId": cogs_acct, "period": months[0], "amount": "1000"}]}, auth)
    q_row = next(a for a in grid["accounts"] if a["id"] == cogs_acct)

    # m74c_budget_rollup_matches_entries: upstream budget_entries = Σ lines per account and month.
    def entries(budget_id):
        up = call("GET", f"/budgets/{budget_id}", auth=auth)
        up = up.get("data", up)
        return {(a4_get(e, "account_id"), str(a4_get(e, "date"))[:7]): round(float(a4_get(e, "amount")), 2)
                for e in (a4_get(up, "entries") or [])}
    got = entries(b["id"])
    want = {(rent, f"{year}-01"): 150.0, (rent, f"{year}-02"): 100.0, (rent, f"{year}-03"): 100.0}
    got_q = entries(qb["id"])
    want_q = {(cogs_acct, f"{year}-01"): 333.33, (cogs_acct, f"{year}-02"): 333.33, (cogs_acct, f"{year}-03"): 333.34}
    check("m74c_budget_rollup_matches_entries: class lines roll up; quarter split to cents, remainder last",
          got == want and got_q == want_q and near(q_row["total"], 1000), f"got={got} q={got_q}")
    a4_expect_error("m74c subdivision locked once amounts exist", "BUDGET_SUBDIVISION_LOCKED", "PUT",
                    f"/ob/budgets/{b['id']}", {"subdivideBy": "location"})
    a4_expect_error("m74c balance sheet account refused", "BUDGET_ACCOUNT_NOT_PNL", "PUT",
                    f"/ob/budgets/{qb['id']}/grid", {"cells": [{"accountId": bank["id"], "period": months[0],
                                                                 "amount": 1}]})

    # m74c_bva_actual_equals_pnl: Actual = P&L for the budget's year, in total and per class.
    bva = call("GET", f"/ob/reports/budget-vs-actuals?budgetId={b['id']}&columns=total&basis=accrual", auth=auth)
    pnl = call("GET", "/reports/profit-loss-sheet" + full_year, auth=auth)["data"]
    pnl_net = row_total(pnl, "NET_INCOME") or 0
    bva_net = (m74c_row(bva, "NET_INCOME") or {}).get("cells", {}).get("total__actual")
    bva_rent = (m74c_row(bva, f"account_{rent}") or {}).get("cells", {})
    by_cls = call("GET", f"/ob/reports/budget-vs-actuals?budgetId={b['id']}&columns=subdivision&basis=accrual",
                  auth=auth)
    pl_cls = call("GET", f"/ob/reports/profit-loss-by-dimension{full_year}&dimension=class", auth=auth)
    pl_net = next(r for r in pl_cls["rows"] if r["id"] == "NET_INCOME")["values"]
    cls_net = (m74c_row(by_cls, "NET_INCOME") or {}).get("cells", {})
    per_class_ok = all(near(cls_net.get(f"s_{o['id']}__actual") or 0, pl_net.get(f"option_{o['id']}") or 0)
                       for o in (events, retail))
    check("m74c_bva_actual_equals_pnl: total and per-class Actual = P&L / P&L by Class",
          bva_net is not None and near(bva_net, pnl_net) and per_class_ok
          and near(cls_net.get("total__actual") or 0, pnl_net)
          and near(bva_rent.get("total__budget") or 0, 350) and near(cls_net.get(f"s_{events['id']}__budget") or 0,
                                                                     -300),
          f"bva={bva_net} pnl={pnl_net} classes={ {k: v for k, v in cls_net.items() if k.endswith('__actual')} } "
          f"pl={pl_net}")
    ov = call("GET", f"/ob/reports/budget-overview?budgetId={b['id']}&columns=months", auth=auth)
    ov_rent = (m74c_row(ov, f"account_{rent}") or {}).get("cells", {})
    check("m74c budget overview totals = grid", near(ov_rent.get("total") or 0, 350)
          and near(ov_rent.get(f"m_{year}_01") or 0, 150), str(ov_rent))

    # m74c_upstream_bva_agrees: the upstream Budget vs Actual has the same budget per account.
    up = call("GET", f"/reports/budget-vs-actual?budgetId={b['id']}&fromDate={year}-01-01&toDate={year}-12-31"
                     f"&basis=accrual&displayColumnsBy=month", auth=auth)
    up_accounts = {a4_get(a, "account_id"): a4_get(a, "total") for a in (a4_get(up, "accounts") or [])}
    up_rent = up_accounts.get(rent) or {}
    check("m74c_upstream_bva_agrees: upstream budget and actual for the account = ours",
          near(float(up_rent.get("budget") or 0), bva_rent.get("total__budget") or 0)
          and near(abs(float(up_rent.get("actual") or 0)), abs(bva_rent.get("total__actual") or 0)),
          f"upstream={up_rent} ours={bva_rent}")

    # Copy, edit and delete, then m74c_budget_non_posting.
    cp = call("POST", f"/ob/budgets/{qb['id']}/copy", {"name": f"M7.4c copy {secrets.token_hex(3)}",
                                                      "fiscalYear": year + 1}, auth)["budget"]
    cp_entries = entries(cp["id"])
    check("m74c copy moves amounts to the new fiscal year", cp_entries.get((cogs_acct, f"{year + 1}-03")) == 333.34
          and sum(cp_entries.values()) == 1000.0, str(cp_entries))
    call("DELETE", f"/ob/budgets/{cp['id']}", auth=auth)
    after = m74c_ledger_state()
    check("m74c_budget_non_posting: GL line count and trial balance unchanged by budgets", before == after,
          f"before={before} after={after}")


m74c_checks()
# --- end Ops M7.4c ---


# ==== M7c refunds (Team Sales) ====
# A full refund confirmed by the provider voids the Payment Received through A1 (reversing rows,
# invoice reopens); a payment already in a bank deposit is flagged, never voided (design R6/Q3).


def m7c_net_by_account(legs):
    net = {}
    for acct_id, dr, cr in legs:
        net[acct_id] = round(net.get(acct_id, 0) + dr - cr, 3)
    return net


def m7c_paid_online(amount):
    inv = m7_invoice(amount)
    ref = m7_pay(m7_link(inv), str(amount))
    st, ok = m7_checkout(ref, "approve")
    intent = next((i for i in m7_intents(inv) if i.get("provider_ref") == ref), {})
    return inv, intent, ok.get("payment_received_id"), st == 200 and ok.get("result") == "posted"


def m7c_checks():
    st, settings = a6_call("GET", "/ob/payments/settings")
    if st != 200 or not settings.get("enabled") or settings.get("provider") != "test":
        print(f"[SKIP] m7_refund_voids_payment (test payment provider not enabled on this stack: {st})")
        return
    dep_id = settings["deposit_account_id"]
    accts = call("GET", "/accounts?structure=flat", auth=auth)
    accts = accts.get("accounts", accts.get("data", accts))
    ar_acct = next(a["id"] for a in accts if a.get("account_type") == "accounts-receivable")
    bank = next(a for a in accts if a.get("account_type") == "bank")

    # m7_refund_voids_payment: pay 150 online, refund it in full.
    dep0, ar0 = a5_balance(dep_id), a5_balance(ar_acct)
    inv, intent, pay_id, posted = m7c_paid_online(150)
    legs_before = m7_legs(pay_id) if pay_id else []
    due_paid = m7_due(inv)
    rst, res = a6_call("POST", f"/ob/payments/intents/{intent.get('id')}/refund", {})
    data = res.get("data") or {}
    delivery = res.get("delivery") or {}
    legs_after = m7_legs(pay_id) if pay_id else []
    net = m7c_net_by_account(legs_after)
    vst, _ = a6_call("GET", f"/payments-received/{pay_id}/void")
    check("m7_refund_voids_payment: refund confirmed, intent refunded, payment voided (A1)",
          posted and rst == 200 and data.get("status") == "refunded" and delivery.get("result") == "posted"
          and data.get("needs_review") is False and vst == 200,
          f"posted={posted} {rst} {data.get('status')} {delivery.get('result')} void={vst}")
    check("m7_refund_voids_payment: reversal rows mirror the payment, every account nets to zero, GL balanced",
          bool(legs_before) and len(legs_after) == 2 * len(legs_before)
          and all(v == 0 for v in net.values()) and m7_gl_balanced(pay_id)[0],
          f"before={len(legs_before)} after={len(legs_after)} net={net}")
    check("m7_refund_voids_payment: invoice balance restored, deposit account and A/R back to start",
          near(due_paid, 0) and near(m7_due(inv), 150) and near(a5_balance(dep_id), dep0)
          and near(a5_balance(ar_acct) - ar0, 150),
          f"due={due_paid}->{m7_due(inv)} dep={a5_balance(dep_id) - dep0} ar+={a5_balance(ar_acct) - ar0}")
    replay = [m7_deliver(delivery) for _ in range(3)] if delivery.get("body") else []
    again_st, again = a6_call("POST", f"/ob/payments/intents/{intent.get('id')}/refund", {})
    check("m7_refund_voids_payment: replayed refund webhooks and a second refund change nothing",
          replay and all(s_ == 200 and r.get("result") == "duplicate" for s_, r in replay)
          and again_st == 409 and len(m7_legs(pay_id)) == len(legs_after) and near(m7_due(inv), 150),
          f"{[r.get('result') for _, r in replay]} again={again_st}")

    # Deposited payment: flagged for review, not voided (Q3 default).
    inv, intent, pay_id, posted = m7c_paid_online(70)
    dst, _ = a6_call("POST", "/ob/bank-deposits", {
        "depositAccountId": bank["id"], "depositDate": d, "referenceNo": f"DEP-M7C-{secrets.token_hex(3)}",
        "items": [{"type": "payment_received", "id": pay_id}]})
    legs_before = m7_legs(pay_id) if pay_id else []
    rst, res = a6_call("POST", f"/ob/payments/intents/{intent.get('id')}/refund", {})
    data = res.get("data") or {}
    vst, _ = a6_call("GET", f"/payments-received/{pay_id}/void")
    check("m7_refund_voids_payment: a deposited payment is flagged refund_deposited and not voided",
          posted and dst in (200, 201) and rst == 200 and data.get("status") == "refunded"
          and data.get("needs_review") is True and data.get("review_reason") == "refund_deposited"
          and vst == 404 and len(m7_legs(pay_id)) == len(legs_before) and near(m7_due(inv), 0),
          f"dep={dst} {rst} {data.get('status')} {data.get('review_reason')} void={vst}")


m7c_checks()
# --- end M7c ---


# ==== Voided online payment review (Team Sales) ====
# Voiding a Payment Received that was paid online reverses the GL (A1) but the money stays at the
# provider: the online payment is flagged for review, never refunded automatically.
M7_VOID_REVIEW_REASON = "payment voided; refund at provider not issued"


def m7_void_review_checks():
    st, settings = a6_call("GET", "/ob/payments/settings")
    if st != 200 or not settings.get("enabled") or settings.get("provider") != "test":
        for name in ("m7_voided_payment_flagged", "m7_voided_online_payments_all_flagged"):
            print(f"[SKIP] {name} (test payment provider not enabled on this stack: {st})")
        return

    # m7_voided_payment_flagged: pay 90 online, void the Payment Received.
    inv, intent, pay_id, posted = m7c_paid_online(90)
    legs_before = m7_legs(pay_id) if pay_id else []
    vst, _ = a6_call("POST", f"/payments-received/{pay_id}/void", {"reason": "Customer paid twice"})
    after = next((i for i in m7_intents(inv) if i.get("id") == intent.get("id")), {})
    legs_after = m7_legs(pay_id) if pay_id else []
    net = m7c_net_by_account(legs_after)
    check("m7_voided_payment_flagged: voided online payment is flagged for review, status kept, nothing refunded",
          posted and vst == 200 and after.get("needs_review") is True
          and M7_VOID_REVIEW_REASON in (after.get("review_reason") or "") and after.get("status") == "succeeded"
          and near(float(after.get("refunded_amount") or 0), 0),
          f"posted={posted} void={vst} {after.get('status')} {after.get('needs_review')} {after.get('review_reason')}")
    check("m7_voided_payment_flagged: the void reverses the GL (rows kept, every account nets to zero), invoice reopens",
          bool(legs_before) and len(legs_after) == 2 * len(legs_before) and all(v == 0 for v in net.values())
          and m7_gl_balanced(pay_id)[0] and near(m7_due(inv), 90),
          f"before={len(legs_before)} after={len(legs_after)} net={net} due={m7_due(inv)}")

    # m7_voided_online_payments_all_flagged: every voided payment with a succeeded online payment is
    # flagged (or was reviewed and resolved, which leaves a review note).
    # One call lists every voided Payment Received (uncapped); each one's online payments are then
    # read by payment_received_id, so the 200-row cap of the intents list never hides one.
    vst, voids = a6_call("GET", "/voids?document_type=PaymentReceive")
    voided_ids = sorted({int(v.get("document_id") or v.get("documentId"))
                         for v in ((voids or {}).get("data") or []) if v.get("document_id") or v.get("documentId")})
    unflagged = []
    for pid in voided_ids:
        for i in call("GET", f"/ob/payments/intents?payment_received_id={pid}", auth=auth).get("data", []):
            if i.get("status") == "succeeded" and not i.get("needs_review") and not i.get("review_note"):
                unflagged.append(i.get("id"))
    check("m7_voided_online_payments_all_flagged: no voided payment with a succeeded online payment is unflagged",
          vst == 200 and not unflagged, f"voids={vst} voided={len(voided_ids)} unflagged intents={unflagged[:10]}")


m7_void_review_checks()
# --- end voided online payment review ---
# ==== M7-3b billable expenses with markup (Team Core) ====
# Billable expense lines -> unbilled charges -> invoice lines at cost + markup (docs/evenbooks/design/m7-po-1099-mileage.md).


def m73b_charges(**params):
    qs = "&".join(f"{k}={v}" for k, v in params.items())
    return a5_unwrap(call("GET", f"/ob/billable-charges?{qs}", auth=auth))


def m73b_expense(amount, billable=True, customer=None):
    body = {"exchangeRate": 1, "paymentAccountId": bank["id"], "referenceNo": f"M73B-{secrets.token_hex(3)}",
            "publish": True, "paymentDate": d,
            "categories": [{"index": 1, "expenseAccountId": acct("Rent"), "amount": amount, "description": "Materials",
                            "billable": billable, "billableCustomerId": (customer or cust_id) if billable else None}]}
    res = call("POST", "/expenses", body, auth)
    return res.get("id") or res.get("data", {}).get("id"), body


def m73b_charge_for(source_id, source_type="expense"):
    return next((c for c in m73b_charges(customerId=cust_id)
                 if c["source_type"] == source_type and c["source_id"] == source_id), None)


def m73b_invoice(picks, customer=None):
    return a6_call("POST", "/ob/sale-invoices", {"customerId": customer or cust_id, "invoiceDate": d, "dueDate": d,
                                                 "delivered": True, "entries": [], "billableCharges": picks})


def m73b_is_voided(inv_id):
    st, _ = a6_call("GET", f"/sale-invoices/{inv_id}/void")
    return st == 200


def m73b_tb():
    t = call("GET", "/reports/trial-balance-sheet" + q, auth=auth)["data"]["total"]
    return float(a4_get(t, "debit") or 0), float(a4_get(t, "credit") or 0)


def m73b_line_amount(e):
    """Line amount after its discount: qty x rate, less a percentage or an amount discount."""
    gross = float(e.get("quantity") or 0) * float(e.get("rate") or 0)
    disc = float(e.get("discount") or 0)
    if e.get("discount_type") == "percentage":
        return round(gross - gross * disc / 100, 2)
    return round(gross - disc, 2)


def m73b_link_checks(label, invoices=()):
    """Every billed charge links to exactly one non-void invoice; unbilled to none; lines and sources tie out.
    `invoices`: invoices to check even when no charge links to them any more, so a charge released while its
    line stays on the invoice (billable twice) shows up as income lines with no linked charge."""
    rows = m73b_charges()
    bad_links, bad_lines, bad_src = [], [], []
    by_invoice, by_source = {}, {}
    for c in rows:
        if c["status"] == "billed":
            if not c.get("invoice_id") or m73b_is_voided(c["invoice_id"]):
                bad_links.append(c["id"])
            by_invoice.setdefault(c["invoice_id"], []).append(c)
            by_source.setdefault((c["source_type"], c["source_id"]), []).append(c)
        elif c.get("invoice_id") or c.get("invoice_line_index"):
            bad_links.append(c["id"])
    st, settings = a6_call("GET", "/ob/billable/settings")
    billable_accts = {settings.get("income_account_id"), settings.get("markup_account_id")} - {None}
    # M7-3d-c: billed trips credit the mileage income account when one is set.
    _, mileage = a6_call("GET", "/ob/mileage-settings")
    billable_accts |= {(mileage or {}).get("billable_income_account_id")} - {None}
    bad_accts = []
    for inv_id in invoices:
        if inv_id and not m73b_is_voided(inv_id):
            by_invoice.setdefault(inv_id, [])
    for inv_id, cs in by_invoice.items():
        inv = call("GET", f"/sale-invoices/{inv_id}", auth=auth)
        entries = a4_get(inv, "entries") or []
        amt = {int(e["index"]): m73b_line_amount(e) for e in entries}
        lines = sum(amt.get(int(c["invoice_line_index"]), 0) + amt.get(int(c.get("invoice_markup_line_index") or -1), 0)
                    for c in cs)
        linked = sum(float(c["cost_amount"]) + float(c["markup_amount"]) for c in cs)
        if not near(lines, linked):
            bad_lines.append((inv_id, lines, linked))
        # Every line posted to the billable income / markup accounts is a linked charge line.
        posted = sum(m73b_line_amount(e) for e in entries if e.get("sell_account_id") in billable_accts)
        if not near(posted, linked):
            bad_accts.append((inv_id, posted, linked))
    for (stype, sid), cs in by_source.items():
        if stype not in ("expense", "bill"):
            continue  # trips (M7-3d-c) carry no invoiced_amount; their link is checked in M7-3d-c
        src = call("GET", f"/{'expenses' if stype == 'expense' else 'bills'}/{sid}", auth=auth)
        if not near(float(a4_get(src, "invoiced_amount") or 0), sum(float(c["cost_amount"]) for c in cs)):
            bad_src.append(sid)
    check(f"M7-3b billed charge -> exactly one non-void invoice, unbilled -> none ({label})", not bad_links,
          f"n={len(rows)} bad={bad_links}")
    check(f"M7-3b invoice billable lines == linked cost + markup ({label})", not bad_lines, str(bad_lines)[:200])
    check(f"M7-3b invoice lines on billable income + markup accounts == linked cost + markup ({label})",
          st == 200 and not bad_accts, f"{st} {str(bad_accts)[:200]}")
    check(f"M7-3b source invoiced_amount == billed cost ({label})", not bad_src, str(bad_src))


def m73b_checks():
    from concurrent.futures import ThreadPoolExecutor
    st, s = a6_call("PUT", "/ob/billable/settings", {"enabled": True, "defaultMarkupPercent": 10})
    check("M7-3b settings: enable creates the income account", st == 200 and s.get("income_account_id"),
          f"{st} {str(s)[:160]}")
    if st != 200:
        return
    income = s["income_account_id"]
    ar_acct = next(a["id"] for a in accounts if a.get("account_type") == "accounts-receivable")

    # Marking a line billable moves nothing in the ledger.
    exp_id, body = m73b_expense(200, billable=False)
    tb0 = m73b_tb()
    body["categories"][0].update({"billable": True, "billableCustomerId": cust_id})
    call("PUT", f"/expenses/{exp_id}", body, auth)
    tb1 = m73b_tb()
    charge = m73b_charge_for(exp_id)
    check("M7-3b marking a line billable leaves the trial balance unchanged", tb0 == tb1 and charge
          and near(float(charge["cost_amount"]), 200), f"{tb0} {tb1} charge={bool(charge)}")

    # Worked example: Dr A/R 220 / Cr Billable Expense Income 220.
    ar0, inc0 = a5_balance(ar_acct), a5_balance(income)
    st, inv = m73b_invoice([{"id": charge["id"]}])
    inv_id = inv.get("id")
    ar1, inc1 = a5_balance(ar_acct), a5_balance(income)
    check("M7-3b invoice at 10 % posts Dr A/R 220 / Cr income 220", st == 201 and near(ar1 - ar0, 220)
          and near(inc1 - inc0, 220), f"{st} ar={ar1 - ar0} income={inc1 - inc0}")
    m73b_link_checks("after invoice")

    # The edit the web form sends (packages/web invoiceBody): lines with index, itemId (null for a
    # product-less line), description, quantity and rate, but no sellAccountId. Changing only the memo keeps
    # the charge billed on its line.
    cur = a4_get(call("GET", f"/sale-invoices/{inv_id}", auth=auth), "entries") or []
    web_entries = [{"index": k + 1, "itemId": e.get("item_id"), "description": e.get("description") or "",
                    "quantity": float(e["quantity"]), "rate": float(e["rate"])}
                   for k, e in enumerate(sorted(cur, key=lambda e: e["index"]))]
    st, r = a6_call("PUT", f"/sale-invoices/{inv_id}", {"customerId": cust_id, "invoiceDate": d, "dueDate": d,
                                                         "delivered": True, "invoiceMessage": "M7-3b memo edit",
                                                         "entries": web_entries, "discount": 0})
    c_web = a5_unwrap(call("GET", f"/ob/billable-charges/{charge['id']}", auth=auth))
    check("M7-3b web-shaped memo edit (no line accounts) keeps the charge billed on its line",
          st == 200 and c_web["status"] == "billed" and c_web.get("invoice_id") == inv_id
          and near(a5_balance(ar_acct) - ar0, 220), f"{st} {str(r)[:160]} status={c_web['status']}")
    m73b_link_checks("after web edit", [inv_id])

    a4_expect_error("M7-3b voiding a billed expense is refused", "DOCUMENT_HAS_DEPENDANTS", "POST",
                    f"/expenses/{exp_id}/void", {"reason": "invariants"})
    a4_expect_error("M7-3b editing a billed line's amount is refused", "BILLABLE_LINE_BILLED", "PUT",
                    f"/expenses/{exp_id}", {**body, "categories": [{**body["categories"][0], "amount": 250}]})

    call("POST", f"/sale-invoices/{inv_id}/void", {"reason": "M7-3b release"}, auth)
    c2 = a5_unwrap(call("GET", f"/ob/billable-charges/{charge['id']}", auth=auth))
    check("M7-3b voiding the invoice releases the charge and reverses A/R and income",
          c2["status"] == "unbilled" and near(a5_balance(ar_acct), ar0) and near(a5_balance(income), inc0),
          f"status={c2['status']}")
    m73b_link_checks("after void")

    # Separate markup account: two lines, totals tie out, markup lands on its own account.
    markup_acct = next(a["id"] for a in accounts if a.get("account_type") == "income" and a["id"] != income)
    a6_call("PUT", "/ob/billable/settings", {"markupAccountId": markup_acct})
    m0, inc0 = a5_balance(markup_acct), a5_balance(income)
    st, inv2 = m73b_invoice([{"id": charge["id"], "markupPercent": 12.5}])
    m1, inc1 = a5_balance(markup_acct), a5_balance(income)
    check("M7-3b separate markup account: Cr income 200 / Cr markup 25", st == 201 and near(inc1 - inc0, 200)
          and near(m1 - m0, 25), f"{st} income={inc1 - inc0} markup={m1 - m0}")
    m73b_link_checks("split markup")
    call("POST", f"/sale-invoices/{inv2['id']}/void", {"reason": "M7-3b"}, auth)
    a6_call("PUT", "/ob/billable/settings", {"markupAccountId": income})

    # Parallel invoices for one charge: exactly one wins, the loser writes nothing.
    exp2, _ = m73b_expense(40)
    ch2 = m73b_charge_for(exp2)
    with ThreadPoolExecutor(max_workers=2) as pool:
        outs = list(pool.map(lambda _: m73b_invoice([{"id": ch2["id"]}]), range(2)))
    codes = sorted(o[0] for o in outs)
    loser = next((o[1] for o in outs if o[0] != 201), {})
    check("M7-3b two parallel invoices for one charge: exactly one succeeds", codes == [201, 400]
          and "BILLABLE_CHARGE_NOT_OPEN" in json.dumps(loser), f"{codes} {json.dumps(loser)[:120]}")
    m73b_link_checks("after parallel")

    # A draft bill creates no charge; opening it does. Inventory lines can't be billable.
    bill = call("POST", "/bills", {"vendorId": vend_id, "billDate": d, "dueDate": d, "open": False,
                                   "billNumber": f"M73B-{secrets.token_hex(3)}",
                                   "entries": [{"index": 1, "itemId": item_id, "quantity": 2, "rate": 25,
                                                "billable": True, "billableCustomerId": cust_id}]}, auth)
    bill_id = bill.get("id") or bill.get("data", {}).get("id")
    before_open = m73b_charge_for(bill_id, "bill")
    call("PATCH", f"/bills/{bill_id}/open", None, auth)
    after_open = m73b_charge_for(bill_id, "bill")
    check("M7-3b draft bill has no charge; opening it creates one", before_open is None and after_open
          and near(float(after_open["cost_amount"]), 50), f"before={before_open} after={after_open}")

    # Unbilled source void deletes its charge.
    call("POST", f"/expenses/{exp_id}/void", {"reason": "M7-3b"}, auth)
    st, _ = a6_call("GET", f"/ob/billable-charges/{charge['id']}")
    check("M7-3b voiding an unbilled source deletes its charge", st == 404, f"status={st}")
    m73b_time_checks()


def m73b_time_checks():
    """Time (M7.2) and billable charges on one invoice share one project (AR3a), lines in order."""
    def ok(method, path, body=None):
        st, r = a6_call(method, path, body)
        if st >= 300:
            raise RuntimeError(f"M7-3b {method} {path} -> {st}: {str(r)[:300]}")
        return r

    def err(r):
        errs = (r or {}).get("errors") or []
        return errs[0].get("type") if errs else None

    projs = [ok("POST", "/ob/projects", {"name": f"M73B project {k} {secrets.token_hex(2)}", "customerId": cust_id,
                                         "startDate": d})["id"] for k in "AB"]
    emp = ok("POST", "/ob/employees", {"displayName": f"M73B worker {secrets.token_hex(2)}"})["id"]
    svc = int(ok("POST", "/items", {"name": f"M73B labor {secrets.token_hex(3)}", "type": "service", "sellable": True,
                                    "purchasable": True, "sellPrice": 80, "costPrice": 30,
                                    "sellAccountId": acct("Sales of Product Income"),
                                    "costAccountId": acct("Cost of Goods Sold")})["id"])
    t_a = ok("POST", "/ob/time-activities", {"workerType": "employee", "workerId": emp, "date": d, "projectId": projs[0],
                                             "itemId": svc, "billable": True, "billRate": 80, "minutes": 60})["id"]
    charge_ids = []
    for proj in projs:
        body = {"exchangeRate": 1, "paymentAccountId": bank["id"], "referenceNo": f"M73B-{secrets.token_hex(3)}",
                "publish": True, "paymentDate": d,
                "categories": [{"index": 1, "expenseAccountId": acct("Rent"), "amount": 30, "description": "Lumber",
                                "billable": True, "billableCustomerId": cust_id, "projectId": proj}]}
        exp = call("POST", "/expenses", body, auth)
        charge_ids.append(m73b_charge_for(exp.get("id") or exp.get("data", {}).get("id"))["id"])
    inv_body = {"customerId": cust_id, "invoiceDate": d, "dueDate": d, "delivered": True,
                "entries": [{"index": 1, "itemId": svc, "quantity": 1, "rate": 5}]}
    tb0 = m73b_tb()
    st, r = a6_call("POST", "/ob/sale-invoices", {**inv_body, "timeActivityIds": [t_a],
                                                  "billableCharges": [{"id": charge_ids[1], "markupPercent": 0}]})
    _, t_now = a6_call("GET", f"/ob/time-activities/{t_a}")
    _, c_now = a6_call("GET", f"/ob/billable-charges/{charge_ids[1]}")
    check("M7-3b time and charges from different projects are refused and nothing is linked",
          st == 400 and err(r) == "TIME_PROJECTS_MIXED" and t_now.get("status") == "unbilled"
          and c_now.get("status") == "unbilled" and m73b_tb() == tb0, f"{st} {err(r)} {t_now.get('status')}")
    st, r = a6_call("POST", "/ob/sale-invoices", {**inv_body, "timeActivityIds": [t_a],
                                                  "billableCharges": [{"id": charge_ids[0], "markupPercent": 0}]})
    inv_id = r.get("id")
    inv = ok("GET", f"/sale-invoices/{inv_id}") if st == 201 else {}
    inv = inv.get("data", inv)
    lines = sorted(inv.get("entries") or [], key=lambda e: e["index"])
    tb1 = m73b_tb()
    check("M7-3b one project: invoice takes it, lines are user/time/charge, total 5 + 80 + 30, books balance",
          st == 201 and int(inv.get("project_id") or 0) == int(projs[0]) and len(lines) == 3
          and near(float(lines[1]["rate"]), 80) and near(m73b_line_amount(lines[2]), 30)
          and near(float(inv.get("total") or 0), 115) and near(tb1[0], tb1[1]),
          f"{st} project={inv.get('project_id')} lines={len(lines)} total={inv.get('total')} tb={tb1}")
    if st == 201:
        a6_call("POST", f"/sale-invoices/{inv_id}/void", {"reason": "M7-3b time"})
        _, t_now = a6_call("GET", f"/ob/time-activities/{t_a}")
        _, c_now = a6_call("GET", f"/ob/billable-charges/{charge_ids[0]}")
        check("M7-3b voiding the invoice returns its time and charge to unbilled",
              t_now.get("status") == "unbilled" and c_now.get("status") == "unbilled",
              f"{t_now.get('status')} {c_now.get('status')}")


m73b_checks()
# --- end M7-3b ---
# ==== Ops M7.4b bill approvals ====
# One threshold, one approval step (docs/evenbooks/design/m7-bill-approvals.md). A bill awaiting approval is a
# draft: it posts nothing and is absent from A/P, Unpaid Bills and A/P aging until it is approved.


def m74b_err(resp):
    return m1_err_code(resp) if isinstance(resp, dict) else None


def m74b_legs(bill_id):
    """[(account_id, debit, credit)] posted for one bill."""
    rows = call("GET", f"/reports/transactions-by-reference?referenceType=Bill&referenceId={bill_id}",
                auth=auth).get("transactions", [])
    return [(r.get("account_id"), m7_amt(r.get("debit")), m7_amt(r.get("credit"))) for r in rows]


def m74b_bill(amount, open_=False, tag=None, rate=1):
    no = f"M74B-{tag or secrets.token_hex(4)}"
    st, res = a6_call("POST", "/bills", {"vendorId": vend_id, "billDate": d, "dueDate": d, "billNumber": no,
                                      "referenceNo": no, "exchangeRate": rate, "open": open_,
                                      "entries": [{"index": 1, "itemId": item_id, "rate": amount, "quantity": 1}]})
    if isinstance(res, dict):
        res["bill_number"] = no
    return st, res


def m74b_ap_snapshot(ap_id):
    aging = call("GET", f"/reports/payable-aging-summary?asDate={d}", auth=auth)["data"]["total"]["total"]["amount"]
    unpaid = c3_g(c3_ob("open-documents", f"type=bill&asDate={d}").get("totals"), "open_balance")
    return round(a5_balance(ap_id), 2), round(float(aging or 0), 2), round(float(unpaid or 0), 2)


def m74b_state(bill_id):
    return a6_call("GET", f"/ob/bills/{bill_id}/approvals")[1]


def m74b_checks():
    from concurrent.futures import ThreadPoolExecutor
    st, _ = a6_call("PUT", "/ob/bill-approvals/settings",
                    {"enabled": True, "threshold": "1000.00", "allow_self_approval": False})
    if st != 200:
        print(f"[SKIP] m74b_* (bill approvals not available on this server: {st})")
        return
    accts = call("GET", "/accounts?structure=flat", auth=auth)
    accts = accts.get("accounts", accts.get("data", accts))
    ap_id = next(a["id"] for a in accts if a.get("account_type") == "accounts-payable")
    try:
        # Creating a posted bill over the threshold is refused; one under it posts as before.
        st_big, r_big = m74b_bill(2500, open_=True)
        st_small, r_small = m74b_bill(400, open_=True)
        small_legs = m74b_legs(r_small.get("id")) if st_small in (200, 201) else []
        check("m74b_threshold_gate: open bill of 2,500 refused (BILL_APPROVAL_REQUIRED), 400 posts balanced",
              st_big == 400 and m74b_err(r_big) == "BILL_APPROVAL_REQUIRED" and st_small in (200, 201)
              and small_legs and near(sum(l[1] for l in small_legs), sum(l[2] for l in small_legs)),
              f"{st_big} {m74b_err(r_big)} {st_small} legs={len(small_legs)}")

        # m74b_tiny_rate_still_needs_approval: the exchange rate comes from the request, so a rate of
        # 0.0001 on a base-currency bill must not take 2,500 under the threshold.
        st_fx, r_fx = m74b_bill(2500, open_=True, rate=0.0001)
        check("m74b_tiny_rate_still_needs_approval: open 2,500 bill at exchange rate 0.0001 refused",
              st_fx == 400 and m74b_err(r_fx) == "BILL_APPROVAL_REQUIRED",
              f"{st_fx} {m74b_err(r_fx)}")

        # m74b_pending_bill_posts_nothing
        before = m74b_ap_snapshot(ap_id)
        st_c, bill = m74b_bill(2500)
        bill_id = bill.get("id")
        st_s, sub = a6_call("POST", f"/ob/bills/{bill_id}/submit-for-approval", {})
        after = m74b_ap_snapshot(ap_id)
        check("m74b_pending_bill_posts_nothing: pending bill has no GL rows; A/P, A/P aging, Unpaid Bills unchanged",
              st_c in (200, 201) and st_s == 200 and sub.get("status") == "pending" and not m74b_legs(bill_id)
              and before == after, f"{st_c} {st_s} {sub.get('status')} before={before} after={after}")

        # Payments can't be applied to an unapproved bill.
        st_p, r_p = a6_call("POST", "/bill-payments", {
            "vendorId": vend_id, "paymentAccountId": bank["id"], "paymentDate": d, "amount": 2500,
            "paymentNumber": f"M74B-P-{secrets.token_hex(3)}",
            "entries": [{"billId": bill_id, "paymentAmount": 2500}]})
        check("m74b_payment_on_pending_refused: bill payment against a pending bill is refused",
              st_p == 400 and m74b_err(r_p) == "BILLS_NOT_OPENED_YET" and m74b_ap_snapshot(ap_id) == before,
              f"{st_p} {m74b_err(r_p)}")

        # Self-approval is off by default.
        st_self, r_self = a6_call("POST", f"/ob/bills/{bill_id}/approve", {})
        check("m74b_self_approval_off_by_default: the person who entered the bill can't approve it",
              st_self == 403 and m74b_err(r_self) == "BILL_APPROVAL_SELF_FORBIDDEN" and not m74b_legs(bill_id),
              f"{st_self} {m74b_err(r_self)}")

        # m74b_concurrent_approve_single_post (org allows self-approval so this one user can approve).
        a6_call("PUT", "/ob/bill-approvals/settings", {"allow_self_approval": True})
        with ThreadPoolExecutor(max_workers=5) as pool:
            res = list(pool.map(lambda _: a6_call("POST", f"/ob/bills/{bill_id}/approve", {}), range(5)))
        legs = m74b_legs(bill_id)
        dr, cr = sum(l[1] for l in legs), sum(l[2] for l in legs)
        hist = m74b_state(bill_id).get("history", [])
        check("m74b_concurrent_approve_single_post: 5 parallel approves -> one approved row, posted once",
              all(s_ == 200 for s_, _ in res) and sum(1 for _, r in res if r.get("already_approved") is False) == 1
              and sum(1 for h in hist if h.get("status") == "approved") == 1 and near(dr, 2500) and near(cr, 2500),
              f"{[s_ for s_, _ in res]} approved_rows={sum(1 for h in hist if h.get('status') == 'approved')} "
              f"dr={dr} cr={cr}")
        ap_after = m74b_ap_snapshot(ap_id)

        # m74b_approve_posts_once_balanced
        st_again, again = a6_call("POST", f"/ob/bills/{bill_id}/approve", {})
        legs2 = m74b_legs(bill_id)
        check("m74b_approve_posts_once_balanced: approved bill balanced, A/P +2,500 once; repeat approve is a no-op",
              near(ap_after[0] - before[0], 2500) and near(ap_after[1] - before[1], 2500)
              and near(ap_after[2] - before[2], 2500) and st_again == 200 and again.get("already_approved") is True
              and sorted(legs2) == sorted(legs), f"before={before} after={ap_after} again={st_again}")

        # Editing the approved bill above its approved amount: an approver's edit is re-approved in the same
        # transaction; with self-approval off it is refused.
        edit = {"vendorId": vend_id, "billDate": d, "dueDate": d, "billNumber": bill.get("bill_number"),
                "exchangeRate": 1, "open": True,
                "entries": [{"index": 1, "itemId": item_id, "rate": 3000, "quantity": 1}]}
        st_e1, _ = a6_call("PUT", f"/bills/{bill_id}", edit)
        hist = m74b_state(bill_id).get("history", [])
        a6_call("PUT", "/ob/bill-approvals/settings", {"allow_self_approval": False})
        edit["entries"][0]["rate"] = 3500
        st_e2, r_e2 = a6_call("PUT", f"/bills/{bill_id}", edit)
        legs3 = m74b_legs(bill_id)
        check("m74b_edit_over_approved_amount: approver edit re-approved (3,000); non-approvable edit refused",
              st_e1 == 200 and hist and hist[-1].get("status") == "approved"
              and near(float(hist[-1].get("amount") or 0), 3000) and st_e2 == 400
              and m74b_err(r_e2) == "BILL_APPROVAL_REQUIRED" and near(sum(l[1] for l in legs3), 3000)
              and near(sum(l[1] for l in legs3), sum(l[2] for l in legs3)),
              f"{st_e1} {hist[-1].get('status') if hist else None} {st_e2} {m74b_err(r_e2)}")

        # m74b_reject_posts_nothing: rejected bill stays an editable draft.
        a6_call("PUT", "/ob/bill-approvals/settings", {"allow_self_approval": True})
        snap = m74b_ap_snapshot(ap_id)
        _, rb = m74b_bill(1800)
        rb_id = rb.get("id")
        a6_call("POST", f"/ob/bills/{rb_id}/submit-for-approval", {})
        st_nr, _ = a6_call("POST", f"/ob/bills/{rb_id}/reject", {})
        st_r, rej = a6_call("POST", f"/ob/bills/{rb_id}/reject", {"note": "Wrong vendor"})
        st_ed, _ = a6_call("PUT", f"/bills/{rb_id}", {
            "vendorId": vend_id, "billDate": d, "dueDate": d, "billNumber": rb.get("bill_number"), "exchangeRate": 1,
            "open": False, "entries": [{"index": 1, "itemId": item_id, "rate": 1700, "quantity": 1}]})
        st_open, r_open = a6_call("PATCH", f"/bills/{rb_id}/open", {})
        check("m74b_reject_posts_nothing: reject needs a reason, posts nothing, bill stays an editable draft",
              st_nr == 400 and st_r == 200 and rej.get("status") == "rejected" and rej.get("opened") is False
              and st_ed == 200 and st_open == 400 and m74b_err(r_open) == "BILL_APPROVAL_REQUIRED"
              and not m74b_legs(rb_id) and m74b_ap_snapshot(ap_id) == snap,
              f"{st_nr} {st_r} {rej.get('status')} edit={st_ed} open={st_open} {m74b_err(r_open)}")

        # m74b_edit_withdraws_pending + m74b_tampered_approve_refused: an approval is bound to what was submitted.
        snap = m74b_ap_snapshot(ap_id)
        _, tb = m74b_bill(2000)
        tb_id = tb.get("id")
        a6_call("POST", f"/ob/bills/{tb_id}/submit-for-approval", {})
        st_te, _ = a6_call("PUT", f"/bills/{tb_id}", {
            "vendorId": vend_id, "billDate": d, "dueDate": d, "billNumber": tb.get("bill_number"), "exchangeRate": 1,
            "open": False, "entries": [{"index": 1, "itemId": item_id, "rate": 9000, "quantity": 1}]})
        hist = m74b_state(tb_id).get("history", [])
        check("m74b_edit_withdraws_pending: editing a pending bill withdraws the request",
              st_te == 200 and [h.get("status") for h in hist] == ["pending", "withdrawn"],
              f"edit={st_te} history={[h.get('status') for h in hist]}")
        st_ta, r_ta = a6_call("POST", f"/ob/bills/{tb_id}/approve", {})
        check("m74b_tampered_approve_refused: approving after the amount changed is refused and posts nothing",
              st_ta == 409 and m74b_err(r_ta) == "BILL_APPROVAL_NOT_PENDING" and not m74b_legs(tb_id)
              and m74b_state(tb_id).get("opened") is False and m74b_ap_snapshot(ap_id) == snap,
              f"{st_ta} {m74b_err(r_ta)}")

        # m74b_recurring_use_held: a recurring "Use" (generate) above the threshold creates the bill as a draft
        # pending approval: no error, opened=false, no GL rows, A/P unchanged.
        snap = m74b_ap_snapshot(ap_id)
        rt = b4_create("M74B recurring bill", "bill", {
            "vendorId": vend_id, "billDate": d, "dueDate": d, "exchangeRate": 1,
            "entries": [{"index": 1, "itemId": item_id, "rate": 2500, "quantity": 1}]}, scheduleType="unscheduled")
        st_u, used = a6_call("POST", f"{B4}/{rt.get('id')}/use", {"date": d})
        rb_bill = used.get("txn_id") if isinstance(used, dict) else None
        rstate = m74b_state(rb_bill) if rb_bill else {}
        check("m74b_recurring_use_held: recurring Use of a 2,500 bill -> pending, opened=false, no GL rows, A/P unchanged",
              st_u in (200, 201) and bool(rb_bill) and rstate.get("status") == "pending"
              and rstate.get("opened") is False and not m74b_legs(rb_bill) and m74b_ap_snapshot(ap_id) == snap,
              f"{st_u} bill={rb_bill} status={rstate.get('status')} opened={rstate.get('opened')}")

        # m74b_closing_date_guard: approving a bill dated in a closed period is refused and posts nothing.
        a6_call("POST", f"/ob/bills/{rb_id}/submit-for-approval", {})
        cpw = "Close-" + secrets.token_urlsafe(8)
        st_cd, _ = a1_call("PUT", "/closing-date", {"closing_date": d, "mode": "password", "password": cpw})
        st_ap, r_ap = a6_call("POST", f"/ob/bills/{rb_id}/approve", {})
        a1_call("DELETE", "/closing-date")
        state = m74b_state(rb_id)
        check("m74b_closing_date_guard: approving a bill dated on/before the closing date is refused, nothing posts",
              st_cd == 200 and st_ap == 400
              # A password-mode closing date answers CLOSING_DATE_PASSWORD_REQUIRED; a plain lock, TRANSACTIONS_DATE_LOCKED.
              and m74b_err(r_ap) in ("TRANSACTIONS_DATE_LOCKED", "CLOSING_DATE_PASSWORD_REQUIRED")
              and state.get("status") == "pending" and state.get("opened") is False and not m74b_legs(rb_id),
              f"{st_cd} {st_ap} {m74b_err(r_ap)} {state.get('status')}")
    finally:
        a6_call("PUT", "/ob/bill-approvals/settings", {"enabled": False, "allow_self_approval": False})


m74b_checks()
# --- end Ops M7.4b ---

# ---- M7-3d mileage (design/m7-po-1099-mileage.md, section "M7-3d Mileage") ----
# Own fresh company and fixed 2025 dates. Rounding rule: each business trip's deduction is
# miles x rate in force on its date, rounded half up to cents; the total is the sum of those.


def m73d_checks():
    a = m1_new_company()

    def req(method, path, body=None):
        return m1_req(method, path, body, a)

    def ok(method, path, body=None):
        st, r = req(method, path, body)
        if st >= 300:
            raise RuntimeError(f"M7-3d {method} {path} -> {st}: {str(r)[:400]}")
        return r

    def err(r):
        errs = (r or {}).get("errors") or []
        return errs[0].get("type") if errs else None

    def tb():
        t = ok("GET", f"/reports/trial-balance-sheet?fromDate={M72_FROM}&toDate={M72_TO}")["data"]["total"]
        return m72_dec(t["debit"]), m72_dec(t["credit"])

    def gl_count():
        r = ok("GET", f"/ob/reports/transactions?from_date={M72_FROM}&to_date={M72_TO}&account_scope=all"
                      "&group_by=none&layout=lines")
        return len([x for x in m72_walk(r.get("rows")) if x.get("link")])

    cust = ok("POST", "/customers", {"customerType": "business", "displayName": "Route Client",
                                     "currencyCode": "USD"})["id"]
    tb0, gl0 = tb(), gl_count()

    # Trips, vehicles and rates post nothing.
    van = ok("POST", "/ob/vehicles", {"name": "Service van"})["id"]
    car = ok("POST", "/ob/vehicles", {"name": "Sedan"})["id"]
    rates = [("2025-01-01", "0.7000"), ("2025-07-01", "0.7250")]
    for frm, rate in rates:
        ok("POST", "/ob/mileage-rates", {"effectiveFrom": frm, "ratePerMile": rate})
    trips = [
        (van, "2025-02-03", "120", "business", True),
        (van, "2025-02-04", "40", "personal", False),
        (van, "2025-06-30", "10.01", "business", False),
        (van, "2025-07-01", "33.33", "business", False),
        (car, "2025-09-15", "0.5", "business", True),
    ]
    for veh, d, miles, kind, billable in trips:
        body = {"tripDate": d, "vehicleId": veh, "miles": miles, "purposeType": kind, "purpose": "Invariant"}
        if billable:
            body.update({"billable": True, "customerId": cust})
        ok("POST", "/ob/trips", body)
    tmp = ok("POST", "/ob/trips", {"tripDate": "2025-03-01", "vehicleId": car, "miles": 5,
                                   "purposeType": "business"})
    ok("PUT", f"/ob/trips/{tmp['id']}", {"tripDate": "2025-03-01", "vehicleId": car, "miles": 6,
                                         "purposeType": "business"})
    ok("DELETE", f"/ob/trips/{tmp['id']}")
    tb1, gl1 = tb(), gl_count()
    check("M7-3d trips, vehicles and rates create no ledger rows (trial balance and line count unchanged)",
          tb1 == tb0 and gl1 == gl0, f"tb {tb0}->{tb1} lines {gl0}->{gl1}")

    # The report's deduction equals the sum of business miles x rate in force, worked out here.
    def rate_on(d):
        best = None
        for frm, rate in rates:
            if frm <= d and (best is None or frm > best[0]):
                best = (frm, rate)
        return Decimal(best[1])

    want = {}
    for veh, d, miles, kind, _ in trips:
        if kind == "business":
            want[veh] = want.get(veh, Decimal("0")) + m72_round2(Decimal(miles) * rate_on(d))
    rep = ok("GET", f"/ob/reports/mileage-deduction?from_date={M72_FROM}&to_date={M72_TO}")
    got = {v["vehicle_id"]: m72_dec(v["deduction"]) for v in rep.get("vehicles", [])}
    # 84.00 + 7.01 (10.01 x 0.70 = 7.007) + 24.16 (33.33 x 0.725 = 24.164) = 115.17 ; 0.36 (0.5 x 0.725 = 0.3625)
    check("M7-3d deduction per vehicle equals business miles x rate in force (rounded per trip)",
          got == want and want[van] == Decimal("115.17") and want[car] == Decimal("0.36"),
          f"got {got} want {want}")
    check("M7-3d report total equals the sum of the vehicles",
          m72_dec(rep.get("total", {}).get("deduction")) == sum(want.values()), f"{rep.get('total')}")
    rows_ok = all(m72_dec(v["deduction"]) == sum(m72_dec(r["deduction"]) for r in v["rows"])
                  for v in rep.get("vehicles", []))
    check("M7-3d each vehicle's deduction equals the sum of its rows", rows_ok)

    # A business trip with no rate in force refuses the report and names the date.
    ok("POST", "/ob/trips", {"tripDate": "2024-12-31", "vehicleId": van, "miles": 2, "purposeType": "business"})
    st, r = req("GET", "/ob/reports/mileage-deduction?from_date=2024-01-01&to_date=2025-12-31")
    dates = (((r or {}).get("errors") or [{}])[0].get("payload") or {}).get("dates")
    check("M7-3d a missing rate answers MILEAGE_RATE_MISSING with the dates, never a silent zero",
          st == 400 and err(r) == "MILEAGE_RATE_MISSING" and dates == ["2024-12-31"], f"status={st} {r}")

    st_p, r_p = req("POST", "/ob/trips", {"tripDate": "2025-04-01", "vehicleId": van, "miles": 3,
                                          "purposeType": "personal", "billable": True, "customerId": cust})
    st_c, r_c = req("POST", "/ob/trips", {"tripDate": "2025-04-01", "vehicleId": van, "miles": 3,
                                          "purposeType": "business", "billable": True})
    check("M7-3d personal trips are never billable and billable trips need a customer",
          st_p == 400 and err(r_p) == "TRIP_PERSONAL_NOT_BILLABLE"
          and st_c == 400 and err(r_c) == "TRIP_BILLABLE_NEEDS_CUSTOMER", f"{st_p}/{err(r_p)} {st_c}/{err(r_c)}")

    tbv = tb()
    check("M7-3d trial balance balances after the mileage flow", tbv[0] == tbv[1], f"{tbv}")


m73d_checks()
# ---- end M7-3d ----

# ---- M7-3d-c billable trips (design/m7-po-1099-mileage.md, "3d-c design (built)") ----
# Main company (M7-3b turned billable expenses on). A billable trip is an M7-3b charge priced at
# miles x billable rate, with no markup; the invoice posts it, void releases it.


def m73dc_trip_links(label):
    """A billed trip links to exactly one non-void invoice; an unbilled trip charge to none; the trip
    reports the same state as its charge."""
    rows = [c for c in m73b_charges() if c["source_type"] == "trip"]
    per_trip, bad = {}, []
    for c in rows:
        per_trip.setdefault(c["source_id"], []).append(c)
        if c["status"] == "billed":
            if not c.get("invoice_id") or m73b_is_voided(c["invoice_id"]):
                bad.append(c["id"])
        elif c.get("invoice_id"):
            bad.append(c["id"])
    many = [t for t, cs in per_trip.items() if len(cs) != 1]
    mismatch = []
    for tid, cs in per_trip.items():
        st, t = a6_call("GET", f"/ob/trips/{tid}")
        if st != 200 or t.get("billing_status") != cs[0]["status"] or (
                cs[0]["status"] == "billed" and t.get("invoice_id") != cs[0].get("invoice_id")):
            mismatch.append(tid)
    check(f"M7-3d-c billed trip -> exactly one non-void invoice, unbilled -> none ({label})",
          not bad and not many and not mismatch, f"n={len(rows)} bad={bad} many={many} mismatch={mismatch}")


def m73dc_checks():
    st, s = a6_call("GET", "/ob/billable/settings")
    if st != 200 or not s.get("enabled"):
        check("M7-3d-c billable expenses are on (set by M7-3b)", False, f"{st} {str(s)[:160]}")
        return
    income = s["income_account_id"]
    ar_acct = next(a["id"] for a in accounts if a.get("account_type") == "accounts-receivable")
    st, _ = a6_call("PUT", "/ob/mileage-settings", {"billableRatePerMile": "0.8000",
                                                    "billableIncomeAccountId": None})
    st_v, van = a6_call("POST", "/ob/vehicles", {"name": f"M73DC van {secrets.token_hex(3)}"})
    if st != 200 or st_v >= 300:
        check("M7-3d-c setup (billable rate, vehicle)", False, f"{st} {st_v} {str(van)[:160]}")
        return
    trip_body = {"tripDate": d, "vehicleId": van["id"], "miles": "120", "purposeType": "business",
                 "purpose": "Invariant trip", "customerId": cust_id, "billable": True}
    tb0 = m73b_tb()
    st, trip = a6_call("POST", "/ob/trips", trip_body)
    charge = next((c for c in m73b_charges(customerId=cust_id)
                   if c["source_type"] == "trip" and c["source_id"] == trip.get("id")), None)
    check("M7-3d-c a billable trip posts nothing and becomes one unbilled charge of 120 x 0.80 = 96.00",
          st == 201 and m73b_tb() == tb0 and charge and Decimal(str(charge["cost_amount"])) == Decimal("96")
          and trip.get("billing_status") == "unbilled", f"{st} {str(trip)[:160]} charge={charge}")
    if not charge:
        return
    m73dc_trip_links("unbilled")

    # Worked example: Dr A/R (C) 96.00 / Cr Billable Expense Income 96.00, no markup.
    ar0, inc0 = a5_balance(ar_acct), a5_balance(income)
    st, inv = m73b_invoice([{"id": charge["id"]}])
    inv_id = inv.get("id")
    ar1, inc1 = a5_balance(ar_acct), a5_balance(income)
    check("M7-3d-c invoicing the trip posts Dr A/R 96.00 / Cr income 96.00 (no markup)",
          st == 201 and near(ar1 - ar0, 96) and near(inc1 - inc0, 96), f"{st} ar={ar1 - ar0} income={inc1 - inc0}")
    m73dc_trip_links("after invoice")
    m73b_link_checks("M7-3d-c after invoice", [inv_id])
    st_e, r_e = a6_call("PUT", f"/ob/trips/{trip['id']}", {**trip_body, "miles": "121"})
    st_d, r_d = a6_call("DELETE", f"/ob/trips/{trip['id']}")
    def err(r):
        return (((r or {}).get("errors") or [{}])[0]).get("type")

    check("M7-3d-c a billed trip refuses edit of miles and delete (TRIP_BILLED)",
          st_e == 400 and err(r_e) == "TRIP_BILLED" and st_d == 400 and err(r_d) == "TRIP_BILLED",
          f"{st_e}/{err(r_e)} {st_d}/{err(r_d)}")

    call("POST", f"/sale-invoices/{inv_id}/void", {"reason": "M7-3d-c release"}, auth)
    _, t2 = a6_call("GET", f"/ob/trips/{trip['id']}")
    st_e2, _ = a6_call("PUT", f"/ob/trips/{trip['id']}", {**trip_body, "miles": "100"})
    _, c3 = a6_call("GET", f"/ob/billable-charges/{charge['id']}")
    check("M7-3d-c voiding the invoice reverses A/R and income and releases the trip (editable again)",
          near(a5_balance(ar_acct), ar0) and near(a5_balance(income), inc0) and t2.get("billing_status") == "unbilled"
          and st_e2 == 200 and Decimal(str(c3.get("cost_amount"))) == Decimal("80"),
          f"status={t2.get('billing_status')} edit={st_e2} cost={c3.get('cost_amount')}")
    m73dc_trip_links("after void")
    a6_call("DELETE", f"/ob/trips/{trip['id']}")
    tbv = m73b_tb()
    check("M7-3d-c trial balance balances after the billable trip flow", near(tbv[0], tbv[1]), f"{tbv}")


m73dc_checks()
# ---- end M7-3d-c ----

# ==== Ops M7.4e scheduled reports ====
# docs/evenbooks/design/m7-scheduled-reports.md. AR1 non-posting, AR7 one email per schedule and date, Decision 2
# recipients. run-due needs a server with OB_REPORT_SCHEDULE_TEST_CLOCK=true (plus _ALLOW_PROD=true when
# NODE_ENV=production); without it the send-once check is skipped. The attachment check uses the preview endpoint,
# which builds the exact bytes a run attaches.
import io  # noqa: E402
import re  # noqa: E402
import zipfile  # noqa: E402
import xml.etree.ElementTree as ET  # noqa: E402


def m74e_xlsx_rows(raw):
    """Rows of the first sheet as lists of strings (shared and inline strings, numbers)."""
    ns = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        sst = []
        if "xl/sharedStrings.xml" in z.namelist():
            for si in ET.fromstring(z.read("xl/sharedStrings.xml")).findall("m:si", ns):
                sst.append("".join(t.text or "" for t in si.iter(f"{{{ns['m']}}}t")))
        sheet = sorted(n for n in z.namelist() if n.startswith("xl/worksheets/sheet"))[0]
        out = []
        for row in ET.fromstring(z.read(sheet)).iter(f"{{{ns['m']}}}row"):
            cells = []
            for c in row.findall("m:c", ns):
                v = c.find("m:v", ns)
                if c.get("t") == "s" and v is not None:
                    cells.append(sst[int(v.text)])
                elif c.get("t") == "inlineStr":
                    cells.append("".join(t.text or "" for t in c.iter(f"{{{ns['m']}}}t")))
                else:
                    cells.append(v.text if v is not None else "")
            out.append(cells)
        return out


def m74e_num(s):
    s = str(s or "").strip()
    neg = s.startswith("(") and s.endswith(")")
    s = re.sub(r"[^0-9.\-]", "", s)
    if not s or s in ("-", "."):
        return None
    return -float(s) if neg else float(s)


def m74e_download(path):
    headers = {"authorization": f"Bearer {auth['token']}", "organization-id": str(auth["org"])}
    req = urllib.request.Request(API + path, method="GET", headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()


def m74e_checks():
    tag = secrets.token_hex(3)
    before = m74a_ledger_state()
    year_start = f"{d[:4]}-01-01"
    st, saved = m1_req("POST", "/ob/saved-reports", {"name": f"M74e P&L {tag}", "report_type": "profit-and-loss",
                                                      "options": {"period": "custom", "from": year_start, "to": d,
                                                                  "basis": "accrual"}}, auth)
    check("M7.4e saved P&L for scheduling", st == 201, f"{st} {str(saved)[:160]}")
    if st != 201:
        return
    rid = saved.get("id")
    base = {"saved_report_id": rid, "repeat": "monthly", "day_of_month": 1, "start_date": "2099-01-01",
            "to": [email], "attach_pdf": False, "attach_xlsx": True}

    st, err = m1_req("POST", "/ob/report-schedules", {**base, "cc": ["outside@cpa-firm.example"]}, auth)
    check("m74e_recipient_policy: an external address is refused at save while the allow-list is empty",
          st == 400 and "RECIPIENT_NOT_ALLOWED" in json.dumps(err), f"{st} {str(err)[:160]}")

    st, sch = m1_req("POST", "/ob/report-schedules", base, auth)
    sid = sch.get("id") if st == 201 else None
    check("M7.4e schedule created for an org user", st == 201 and sch.get("next_run_date") == "2099-01-01",
          f"{st} {str(sch)[:200]}")
    if not sid:
        return

    # m74e_attachment_totals_match_report: the XLSX a run attaches equals the live P&L to the cent.
    st, raw = m74e_download(f"/ob/report-schedules/{sid}/preview?format=xlsx&as_of={d}")
    live = call("GET", f"/reports/profit-loss-sheet?fromDate={year_start}&toDate={d}", auth=auth)["data"]
    live_net = row_total(live, "NET_INCOME")
    got = None
    if st == 200:
        row = next((r for r in m74e_xlsx_rows(raw) if r and re.search(r"net income", str(r[0]), re.I)), None)
        nums = [m74e_num(c) for c in (row or [])[1:]]
        nums = [n for n in nums if n is not None]
        got = nums[-1] if nums else None
    check("m74e_attachment_totals_match_report: XLSX NET INCOME equals the live P&L",
          st == 200 and got is not None and near(got, live_net), f"status={st} xlsx={got} live={live_net}")

    st, res = m1_req("POST", "/ob/report-schedules/run-due", {"as_of": "2099-01-01"}, auth)
    if st == 404:
        print("[SKIP] m74e_schedule_send_once: server has no OB_REPORT_SCHEDULE_TEST_CLOCK")
    else:
        st2, _ = m1_req("POST", "/ob/report-schedules/run-due", {"as_of": "2099-01-01"}, auth)
        st3, runs = m1_req("GET", f"/ob/report-schedules/{sid}/runs", auth_=auth)
        runs = runs if isinstance(runs, list) else runs.get("data", [])
        mine = [r for r in runs if r.get("run_date") == "2099-01-01"]
        # Without SMTP the run is `failed` MAIL_NOT_CONFIGURED; it is still exactly one claim row.
        check("m74e_schedule_send_once: run-due twice for one date leaves one run row",
              (st, st2, st3) == (200, 200, 200) and len(mine) == 1
              and mine[0].get("status") in ("sent", "failed"), f"{(st, st2, st3)} runs={mine}")
        _, one = m1_req("GET", f"/ob/report-schedules/{sid}", auth_=auth)
        check("M7.4e the schedule moved to its next date after the run", one.get("next_run_date") == "2099-02-01",
              str(one.get("next_run_date")))

    m1_req("DELETE", f"/ob/report-schedules/{sid}", auth_=auth)
    after = m74a_ledger_state()
    check("m74e_schedule_non_posting: GL row count and trial balance unchanged by schedules and runs",
          before == after and before[1] == before[2], f"before={before} after={after}")


m74e_checks()
# ---- end Ops M7.4e scheduled reports ----
# ==== M8: MFA (Team Banking; design/m8-security-mfa.md) ====
# Access rules, not accounting rules, but they protect the books. Runs last, on its own throwaway company, so it cannot
# break the checks above. EVENBOOKS_SKIP_MFA=1 skips it. The invited-member case (an unenrolled member is refused)
# needs the emailed invite token, so it lives in packages/server/test/ob-security.e2e-spec.ts; here the owner cannot
# reach "required but not enrolled" at all (TWO_FACTOR_ENABLE_OWN_FIRST).
import base64  # noqa: E402
import hashlib  # noqa: E402
import hmac  # noqa: E402
import struct  # noqa: E402


def m8_totp(secret, at=None):
    """RFC 6238 TOTP (SHA-1, 6 digits, 30 s) from the standard library."""
    key = base64.b32decode(secret.upper() + "=" * (-len(secret) % 8))
    counter = int((time.time() if at is None else at) // 30)
    digest = hmac.new(key, struct.pack(">Q", counter), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    code = (struct.unpack(">I", digest[offset:offset + 4])[0] & 0x7FFFFFFF) % 1_000_000
    return f"{code:06d}"


def m8_req(method, path, body=None, token=None, org=None):
    """Returns (status, json); token/org optional (sign-in calls have neither)."""
    h = {"content-type": "application/json", "accept": "application/json"}
    if token:
        h["authorization"] = f"Bearer {token}"
    if org:
        h["organization-id"] = str(org)
    req = urllib.request.Request(API + path, method=method, headers=h,
                                 data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            txt = r.read().decode()
            return r.status, (json.loads(txt) if txt else {})
    except urllib.error.HTTPError as e:
        txt = e.read().decode()
        try:
            return e.code, json.loads(txt)
        except ValueError:
            return e.code, {"raw": txt[:300]}


def m8_err(resp):
    errs = resp.get("errors") or []
    return errs[0].get("type") if errs and isinstance(errs[0], dict) else resp.get("code")


def m8_checks():
    if os.environ.get("EVENBOOKS_SKIP_MFA") == "1":
        print("[SKIP] M8 MFA checks (EVENBOOKS_SKIP_MFA=1)")
        return
    rfc_key = base64.b32encode(b"12345678901234567890").decode()
    check("M8 TOTP helper matches the RFC 6238 vector (T=59 -> 287082)", m8_totp(rfc_key, 59) == "287082")

    em = f"m8-{secrets.token_hex(4)}@example.com"
    pw_ = "Eval-" + secrets.token_urlsafe(12)
    call("POST", "/auth/signup", {"first_name": "Eval", "last_name": "Security", "email": em, "password": pw_})
    si = call("POST", "/auth/signin", {"email": em, "password": pw_})
    tok, org = si["access_token"], si["organization_id"]
    jb = call("POST", "/organization/build", {"name": "Demo Security Co", "location": "US", "base_currency": "USD",
                                              "timezone": ORG_TZ, "fiscal_year": "january", "language": "en"},
              {"token": tok, "org": org})["data"]
    jid = jb.get("job_id") or jb.get("jobId")
    for _ in range(BUILD_WAIT_ITERATIONS):
        st_ = call("GET", f"/organization/build/{jid}", auth={"token": tok, "org": org})
        if st_.get("is_completed"):
            break
        if st_.get("is_failed"):
            raise SystemExit("M8 org build failed")
        time.sleep(2)

    st, r = m8_req("PUT", "/organization/two-factor", {"required": True}, tok, org)
    check("M8 an admin without two-step cannot require it (no 'required but unenrolled' owner)",
          st == 400 and m8_err(r) == "TWO_FACTOR_ENABLE_OWN_FIRST", f"status={st} {m8_err(r)}")

    # 1. Enrol TOTP and require it for the company.
    st, setup = m8_req("POST", "/auth/two-factor/setup", None, tok, org)
    secret = setup.get("secret", "")
    st2, conf = m8_req("POST", "/auth/two-factor/setup/confirm", {"code": m8_totp(secret)}, tok, org)
    used_step = int(time.time() // 30)
    codes = conf.get("recovery_codes") or []
    st3, _ = m8_req("PUT", "/organization/two-factor", {"required": True}, tok, org)
    check("M8 two-step enrolled and required for the company", st == 200 and st2 == 200 and len(codes) == 10
          and st3 == 200, f"setup={st} confirm={st2} codes={len(codes)} require={st3}")

    # 2. Password-only sign-in gets a challenge and no session; a wrong code is refused; the right code signs in.
    st, r = m8_req("POST", "/auth/signin", {"email": em, "password": pw_})
    challenge = r.get("challenge_token")
    check("M8 password-only sign-in returns two_factor_required and no access_token",
          st in (200, 201) and r.get("two_factor_required") is True and "access_token" not in r and bool(challenge),
          f"status={st} keys={sorted(r)[:6]}")
    st, r = m8_req("GET", "/accounts", token=challenge, org=org)
    check("M8 the challenge token is not a session (ledger read refused)", st == 401, f"status={st}")
    right = m8_totp(secret)
    st, r = m8_req("POST", "/auth/signin/2fa", {"challenge_token": challenge,
                                               "code": "111111" if right == "000000" else "000000"})
    check("M8 a wrong code is refused, without a token", st == 401 and "access_token" not in r, f"status={st}")
    while int(time.time() // 30) <= used_step:  # each code works once: wait for the next 30 s step
        time.sleep(1)
    _, r = m8_req("POST", "/auth/signin", {"email": em, "password": pw_})
    st, r = m8_req("POST", "/auth/signin/2fa", {"challenge_token": r.get("challenge_token"), "code": m8_totp(secret)})
    session = r.get("access_token")
    st_l, _ = m8_req("GET", "/accounts", token=session, org=org)
    check("M8 the right code returns a session that reads the ledger", st in (200, 201) and bool(session)
          and st_l == 200, f"status={st} ledger={st_l}")

    # 2b. A sign-in challenge issued before "sign out everywhere" can't be finished, even with a valid code; a new
    # sign-in still works. The code is for the next 30 s step, so the step used above doesn't block it.
    _, r = m8_req("POST", "/auth/signin", {"email": em, "password": pw_})
    stale = r.get("challenge_token")
    st_rv, _ = m8_req("POST", "/ob/auth/sessions/revoke", None, session, org)
    next_code = m8_totp(secret, time.time() + 30)
    st, r = m8_req("POST", "/auth/signin/2fa", {"challenge_token": stale, "code": next_code})
    _, r2 = m8_req("POST", "/auth/signin", {"email": em, "password": pw_})
    st_ok, r2 = m8_req("POST", "/auth/signin/2fa", {"challenge_token": r2.get("challenge_token"), "code": next_code})
    session = r2.get("access_token")
    check("M8 a challenge issued before a session revocation can't be finished; a new sign-in works",
          st_rv == 200 and st == 401 and "access_token" not in r and m8_err(r) == "TWO_FACTOR_CHALLENGE_INVALID"
          and st_ok in (200, 201) and bool(session), f"revoke={st_rv} stale={st} {m8_err(r)} fresh={st_ok}")

    # 3/4. Turning two-step off is refused while required; once the requirement is off it works and old sessions end.
    st, r = m8_req("POST", "/auth/two-factor/disable", {"password": pw_, "recovery_code": codes[0]}, session, org)
    check("M8 turning two-step off is refused while the company requires it",
          st == 400 and m8_err(r) == "TWO_FACTOR_REQUIRED_BY_ORGANIZATION", f"status={st} {m8_err(r)}")
    st, _ = m8_req("PUT", "/organization/two-factor", {"required": False}, session, org)
    time.sleep(1.2)  # session tokens carry whole-second issue times
    st2, r = m8_req("POST", "/auth/two-factor/disable", {"password": pw_, "recovery_code": codes[1]}, session, org)
    fresh = r.get("access_token")
    st_old, old = m8_req("GET", "/accounts", token=session, org=org)
    st_new, _ = m8_req("GET", "/accounts", token=fresh, org=org)
    check("M8 with the requirement off, two-step turns off and the old session gets SESSION_REVOKED",
          st == 200 and st2 == 200 and st_old == 401 and m8_err(old) == "SESSION_REVOKED" and st_new == 200,
          f"unrequire={st} disable={st2} old={st_old} {m8_err(old)} fresh={st_new}")


m8_checks()
# ==== end M8 ====


# ==== M7d processing fees and partial refunds ====
# Fees post as their own balanced document only when the payment did not land in Undeposited Funds;
# a refund that is not a first full refund posts a balanced refund document (Dr A/R / Cr deposit
# account), credit first, and never voids the payment (design m7d-refunds-fees.md).


def m7d_legs(ref_type, ref_id):
    rows = call("GET", f"/reports/transactions-by-reference?referenceType={ref_type}&referenceId={ref_id}",
                auth=auth).get("transactions", [])
    return [(r.get("account_id"), m7_amt(r.get("debit")), m7_amt(r.get("credit"))) for r in rows]


def m7d_balanced(legs):
    return bool(legs) and near(sum(l[1] for l in legs), sum(l[2] for l in legs))


def m7d_paid(amount, fee=None, approve_amount=None):
    inv = m7_invoice(amount)
    ref = m7_pay(m7_link(inv), str(amount))
    body = {k: v for k, v in (("fee", fee), ("amount", approve_amount)) if v}
    st, ok = m7_public("POST", f"/ob/payments/test-checkout/{ref}/approve", body)
    intent = next((i for i in m7_intents(inv) if i.get("provider_ref") == ref), {})
    return inv, ref, intent, ok


def m7d_intent(intent_id, inv):
    return next((i for i in m7_intents(inv) if i.get("id") == intent_id), {})


def m7d_refund(intent_id, amount=None):
    body = {"amount": amount} if amount else {}
    return a6_call("POST", f"/ob/payments/intents/{intent_id}/refund", body)


def m7d_checks():
    st, settings = a6_call("GET", "/ob/payments/settings")
    if st != 200 or not settings.get("enabled") or settings.get("provider") != "test":
        print(f"[SKIP] m7d fees and partial refunds (test payment provider not enabled on this stack: {st})")
        return
    uf_id = settings["deposit_account_id"]
    accts = call("GET", "/accounts?structure=flat", auth=auth)
    accts = accts.get("accounts", accts.get("data", accts))
    ar_acct = next(a["id"] for a in accts if a.get("account_type") == "accounts-receivable")
    bank = next(a for a in accts if a.get("account_type") == "bank")

    # m7_fee_posting: a clearing account as the deposit account.
    clearing = a3_id(call("POST", "/accounts", {"name": f"Payments Clearing {secrets.token_hex(3)}",
                                                "accountType": "other-current-asset"}, auth))
    sst, _ = a6_call("PUT", "/ob/payments/settings", {"depositAccountId": clearing})
    _, settings = a6_call("GET", "/ob/payments/settings")
    fee_acct = settings.get("fee_account_id")
    fee0 = a5_balance(fee_acct) if fee_acct else 0.0
    inv, ref, intent, ok = m7d_paid(100, fee="3.20")
    intent = m7d_intent(intent.get("id"), inv)
    _, settings = a6_call("GET", "/ob/payments/settings")
    fee_acct = settings.get("fee_account_id")
    _, fees = a6_call("GET", f"/ob/payments/intents/{intent.get('id')}/fees")
    fees = fees.get("data") or []
    fee_legs = m7d_legs("ObPaymentFee", fees[0]["id"]) if fees else []
    check("m7_fee_posting: one balanced fee document, clearing = 96.80, fee account +3.20",
          sst == 200 and ok.get("result") == "posted" and intent.get("fee_status") == "posted"
          and len(fees) == 1 and m7d_balanced(fee_legs) and near(a5_balance(clearing), 96.80)
          and near(a5_balance(fee_acct) - fee0, 3.20),
          f"{sst} {ok.get('result')} {intent.get('fee_status')} fees={len(fees)} clearing={a5_balance(clearing)}")
    replay = m7_deliver(ok["delivery"]) if ok.get("delivery") else (0, {})
    _, fees2 = a6_call("GET", f"/ob/payments/intents/{intent.get('id')}/fees")
    check("m7_fee_posting: a replayed payment webhook posts no second fee",
          replay[0] == 200 and replay[1].get("result") == "duplicate" and len(fees2.get("data") or []) == 1
          and near(a5_balance(clearing), 96.80), f"{replay[0]} {replay[1].get('result')}")
    rst, res = m7d_refund(intent.get("id"))
    _, fees3 = a6_call("GET", f"/ob/payments/intents/{intent.get('id')}/fees")
    check("m7_fee_posting: a full refund leaves the fee standing (clearing = -3.20)",
          rst == 200 and (res.get("data") or {}).get("status") == "refunded"
          and not ((fees3.get("data") or [{}])[0].get("voided_at")) and near(a5_balance(clearing), -3.20),
          f"{rst} clearing={a5_balance(clearing)}")
    # Fee void (corrections only): reverses the fee rows once.
    inv, ref, intent, ok = m7d_paid(40, fee="1.50")
    _, fees = a6_call("GET", f"/ob/payments/intents/{intent.get('id')}/fees")
    fee_id = ((fees.get("data") or [{}])[0]).get("id")
    c_before = a5_balance(clearing)
    vst, _ = a6_call("POST", f"/ob/payments/fees/{fee_id}/void", {"reason": "invariants"})
    vst2, _ = a6_call("POST", f"/ob/payments/fees/{fee_id}/void", {})
    legs = m7d_legs("ObPaymentFee", fee_id) if fee_id else []
    check("m7_fee_posting: voiding a fee reverses it once (balanced, nets to zero)",
          vst == 200 and vst2 == 409 and near(a5_balance(clearing) - c_before, 1.50)
          and m7d_balanced(legs) and all(v == 0 for v in m7c_net_by_account(legs).values()),
          f"{vst} {vst2} delta={a5_balance(clearing) - c_before}")
    # Undeposited Funds: no fee document.
    a6_call("PUT", "/ob/payments/settings", {"depositAccountId": uf_id})
    inv, ref, intent, ok = m7d_paid(50, fee="1.00")
    intent = m7d_intent(intent.get("id"), inv)
    _, fees = a6_call("GET", f"/ob/payments/intents/{intent.get('id')}/fees")
    check("m7_fee_posting: with Undeposited Funds no fee document, fee_status on_deposit",
          ok.get("result") == "posted" and intent.get("fee_status") == "on_deposit" and not (fees.get("data") or []),
          f"{intent.get('fee_status')} fees={len(fees.get('data') or [])}")

    # m7_partial_refund_balances: pay 200 into Undeposited Funds, refund 50 then the rest.
    uf0, ar0 = a5_balance(uf_id), a5_balance(ar_acct)
    inv, ref, intent, ok = m7d_paid(200)
    pay_id = ok.get("payment_received_id")
    rst, res = m7d_refund(intent.get("id"), "50.00")
    refund = res.get("refund") or {}
    data = res.get("data") or {}
    legs = m7d_legs("ObPaymentRefund", refund.get("id")) if refund.get("id") else []
    net = m7c_net_by_account(legs)
    check("m7_partial_refund_balances: refund 50 posts Dr A/R 50 / Cr Undeposited Funds 50, balanced",
          rst == 200 and refund.get("kind") == "document" and m7d_balanced(legs)
          and near(net.get(ar_acct, 0), 50) and near(net.get(uf_id, 0), -50),
          f"{rst} kind={refund.get('kind')} net={net}")
    check("m7_partial_refund_balances: invoice due 50, intent succeeded with 150 refundable",
          near(m7_due(inv), 50) and data.get("status") == "succeeded" and near(data.get("refundable_amount") or 0, 150)
          and data.get("refund_state") == "partial",
          f"due={m7_due(inv)} {data.get('status')} refundable={data.get('refundable_amount')}")
    a5_recon("M7d after a partial online refund")
    delivery = res.get("delivery") or {}
    rst2, res2 = m7d_refund(intent.get("id"))
    data2 = res2.get("data") or {}
    vst, _ = a6_call("GET", f"/payments-received/{pay_id}/void")
    check("m7_partial_refund_balances: refunding the rest -> due 200, refunded, payment not voided, A/R and UF back",
          rst2 == 200 and (res2.get("refund") or {}).get("kind") == "document" and near(m7_due(inv), 200)
          and data2.get("status") == "refunded" and vst == 404
          and near(a5_balance(uf_id), uf0) and near(a5_balance(ar_acct), ar0 + 200),
          f"{rst2} due={m7_due(inv)} {data2.get('status')} void={vst} uf={a5_balance(uf_id) - uf0}")
    rst3, res3 = m7d_refund(intent.get("id"), "1.00")
    replay = m7_deliver(delivery) if delivery.get("body") else (0, {})
    a1st, a1 = a6_call("POST", f"/payments-received/{pay_id}/void", {"reason": "invariants"})
    check("m7_partial_refund_balances: a third refund 409, replay duplicate, A1 void of the payment refused",
          rst3 == 409 and replay[0] == 200 and replay[1].get("result") == "duplicate" and a1st >= 400,
          f"third={rst3} replay={replay[1].get('result')} void={a1st}")
    a5_recon("M7d after refunding an online payment in two parts")

    # m7_refund_credit_first: invoice 100 overpaid by 30 (customer credit), refund 30.
    inv, ref, intent, ok = m7d_paid(100, approve_amount="130")
    rst, res = m7d_refund(intent.get("id"), "30.00")
    refund = res.get("refund") or {}
    check("m7_refund_credit_first: refunding the overpaid part takes the credit and leaves the invoice paid",
          ok.get("payment_received_id") and rst == 200 and refund.get("kind") == "document"
          and near(refund.get("credit_part") or 0, 30) and near(refund.get("applied_part") or 0, 0)
          and near(m7_due(inv), 0),
          f"{rst} {refund.get('kind')} credit={refund.get('credit_part')} applied={refund.get('applied_part')} "
          f"due={m7_due(inv)}")

    # m7_provider_refund: a refund made at the provider (no Evenbooks attempt id).
    inv, ref, intent, ok = m7d_paid(100)
    pst, pres = m7_public("POST", f"/ob/payments/test-checkout/{ref}/provider-refund", {"amount": "30.00"})
    _, hist = a6_call("GET", f"/ob/payments/intents/{intent.get('id')}/refunds")
    hist = hist.get("data") or []
    replay = m7_deliver(pres["delivery"]) if pres.get("delivery") else (0, {})
    _, hist2 = a6_call("GET", f"/ob/payments/intents/{intent.get('id')}/refunds")
    row = hist[0] if hist else {}
    legs = m7d_legs("ObPaymentRefund", row.get("id")) if row.get("id") else []
    check("m7_provider_refund: a provider-started refund of 30 posts one balanced document; a replay changes nothing",
          pst == 200 and pres.get("result") == "posted" and len(hist) == 1 and row.get("source") == "provider"
          and row.get("kind") == "document" and m7d_balanced(legs) and near(m7_due(inv), 30)
          and replay[1].get("result") == "duplicate" and len(hist2.get("data") or []) == 1,
          f"{pst} {pres.get('result')} rows={len(hist)} kind={row.get('kind')} due={m7_due(inv)}")

    # m7_partial_refund_deposited: a deposited payment's partial refund posts nothing (Q3).
    inv, ref, intent, ok = m7d_paid(80)
    pay_id = ok.get("payment_received_id")
    dst, _ = a6_call("POST", "/ob/bank-deposits", {
        "depositAccountId": bank["id"], "depositDate": d, "referenceNo": f"DEP-M7D-{secrets.token_hex(3)}",
        "items": [{"type": "payment_received", "id": pay_id}]})
    legs_before = m7_legs(pay_id)
    rst, res = m7d_refund(intent.get("id"), "20.00")
    data = res.get("data") or {}
    refund = res.get("refund") or {}
    check("m7_partial_refund_deposited: nothing posted, flagged refund_deposited, refundable 60",
          dst in (200, 201) and rst == 200 and refund.get("kind") == "none"
          and data.get("review_reason") == "refund_deposited" and near(data.get("refundable_amount") or 0, 60)
          and len(m7_legs(pay_id)) == len(legs_before) and near(m7_due(inv), 0),
          f"dep={dst} {rst} kind={refund.get('kind')} {data.get('review_reason')}")
    a5_recon("M7d after the refund checks")


m7d_checks()
# --- end M7d ---

# --- M7 suspended company: hold, reactivate, post once ---
# A payment notice that arrives while the company is suspended is stored, and posted once after the reactivation.
# Needs EVENBOOKS_TEST_WEBHOOK_SECRET (the server's OB_PAYMENTS_TEST_WEBHOOK_SECRET, to sign the notice) and one way to
# suspend: EVENBOOKS_DB_EXEC (a command that reads SQL on stdin against the system database, such as
# "docker exec -i <mysql> mysql -N -uroot -p... bigcapital_system"; works with SYSTEM_ADMIN_SUSPEND_ENABLED off), or
# EVENBOOKS_ADMIN_EMAIL + EVENBOOKS_ADMIN_PASSWORD + EVENBOOKS_ADMIN_HOST (a system admin account of the server, with
# SYSTEM_ADMIN_SUSPEND_ENABLED=true and this machine in SYSTEM_ADMIN_ALLOWED_IPS). Without them the check is skipped.
def m7s_sql(sql):
    import shlex
    import subprocess
    r = subprocess.run(shlex.split(os.environ["EVENBOOKS_DB_EXEC"]), input=sql, text=True, capture_output=True,
                       timeout=60)
    if r.returncode != 0:
        raise RuntimeError(f"EVENBOOKS_DB_EXEC failed: {r.stderr.strip()[:200]}")
    return [line.split("\t") for line in r.stdout.strip().splitlines() if line.strip()]


def m7s_sign(secret, event):
    import hashlib
    import hmac
    body = json.dumps(event, separators=(",", ":"))
    t = int(time.time())
    v1 = hmac.new(secret.encode(), f"{t}.{body}".encode(), hashlib.sha256).hexdigest()
    return {"body": body, "signature": f"t={t},v1={v1}"}


def m7s_checks():
    name = "m7_suspended_company_holds_then_posts_once"
    secret = os.environ.get("EVENBOOKS_TEST_WEBHOOK_SECRET")
    admin = [os.environ.get(k) for k in ("EVENBOOKS_ADMIN_EMAIL", "EVENBOOKS_ADMIN_PASSWORD", "EVENBOOKS_ADMIN_HOST")]
    use_sql = bool(os.environ.get("EVENBOOKS_DB_EXEC"))
    use_admin = all(admin)
    if not secret or not (use_sql or use_admin):
        print(f"[SKIP] {name} (needs EVENBOOKS_TEST_WEBHOOK_SECRET and EVENBOOKS_DB_EXEC, or an admin account "
              f"(EVENBOOKS_ADMIN_EMAIL, EVENBOOKS_ADMIN_PASSWORD, EVENBOOKS_ADMIN_HOST) with "
              f"SYSTEM_ADMIN_SUSPEND_ENABLED on; neither is set)")
        return
    st, settings = a6_call("GET", "/ob/payments/settings")
    if st != 200 or not settings.get("enabled") or settings.get("provider") != "test":
        print(f"[SKIP] {name} (test payment provider not enabled on this stack: {st})")
        return

    tenant_id = user_id = None
    admin_headers = None
    if use_sql:
        rows = m7s_sql(f"SELECT t.id, u.id FROM TENANTS t, USERS u WHERE t.organization_id = '{auth['org']}' "
                       f"AND u.email = '{email}';")
        tenant_id, user_id = rows[0]
    else:
        sa = call("POST", "/auth/signin", {"email": admin[0], "password": admin[1]})
        admin_headers = {"authorization": f"Bearer {sa['access_token']}",
                         "organization-id": str(sa["organization_id"]), "Host": admin[2]}
        st, lst = m7_public("GET", "/ob/system/companies", None, admin_headers)
        mine = [c for c in (lst.get("companies") or []) if c.get("name") == "Demo Event Services"]
        if st != 200 or not mine:
            check(name, False, f"could not list the companies as the system admin: {st}")
            return
        tenant_id = str(max(int(c["id"]) for c in mine))

    def admin_put(action):
        body = {"reason": "invariant check", "confirm": "Demo Event Services"}
        return m7_public("PUT", f"/ob/system/companies/{tenant_id}/{action}", body, admin_headers)

    def suspend():
        if use_sql:
            m7s_sql(f"INSERT INTO OB_TENANT_SUSPENSIONS (tenant_id, suspended_by, suspended_at, reason) "
                    f"VALUES ({tenant_id}, {user_id}, NOW(), 'invariant check');")
            return 200, {}
        return admin_put("suspend")

    def reactivate():
        if use_sql:
            m7s_sql(f"DELETE FROM OB_TENANT_SUSPENSIONS WHERE tenant_id = {tenant_id};")
            return 200, {}
        return admin_put("reactivate")

    inv = m7_invoice(70)
    ref = m7_pay(m7_link(inv), "70")
    cur = (a6_call("GET", "/organization/current")[1].get("metadata") or {}).get("base_currency") or "USD"
    paid_at = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    event = {"id": f"evt_{secrets.token_hex(8)}", "type": "payment.succeeded", "providerRef": ref,
             "amountMinor": 7000, "currency": cur, "paidAt": paid_at, "method": "card"}
    delivery = m7s_sign(secret, event)
    held = []

    def payment_count():
        # Every customer payment, so a second posting that became customer credit is seen too.
        st, res = a6_call("GET", "/payments-received?page=1&page_size=1")
        total = (res.get("pagination") or {}).get("total") if st == 200 else None
        if total is None:
            raise RuntimeError(f"could not count the payments: {st} {str(res)[:120]}")
        return int(total)

    before = payment_count()
    rst = None
    try:
        sst, sres = suspend()
        # Whatever the way of suspending, our own calls must now be refused: proves the right company is suspended.
        probe, pbody = a6_call("GET", "/customers")
        if sst != 200 or probe != 403:
            check(name, False, f"suspend answered {sst} {str(sres)[:120]}; company calls answer {probe}")
            return
        held = [m7_deliver(delivery) for _ in range(2)]
    finally:
        # Also when the suspend call failed: it may have taken effect.
        rst, _ = reactivate()
    payment_id = None
    for _ in range(60 if use_admin else 80):  # a minute's scan runs the replay when the row was removed directly
        try:
            intent = next(iter(m7_intents(inv)), {})
        except RuntimeError:
            intent = {}
        payment_id = intent.get("payment_received_id")
        if payment_id:
            break
        time.sleep(2)
    # The held notice is deleted just after the payment commits; until then a redelivery is held again. An admin run
    # can't see the row, so there a `held` answer is sent again. Both wait at most 30 seconds.
    waiting = None
    gone_by = time.time() + 30
    while use_sql:
        waiting = m7s_sql(f"SELECT COUNT(*) FROM OB_HELD_WEBHOOKS WHERE tenant_id = {tenant_id};")[0][0]
        if waiting == "0" or not payment_id or time.time() > gone_by:
            break
        time.sleep(1)
    again = m7_deliver(delivery)
    while use_admin and not use_sql and again[1].get("result") == "held" and time.time() < gone_by:
        time.sleep(1)
        again = m7_deliver(delivery)
    paid = [i for i in m7_intents(inv) if i.get("payment_received_id")] if payment_id else []
    payments = a6_call("GET", f"/sale-invoices/{inv}/payments")[1]
    payments = payments.get("data", payments) if isinstance(payments, dict) else payments
    balanced, dr, cr = m7_gl_balanced(payment_id) if payment_id else (False, 0, 0)
    waiting = None
    if use_sql:
        waiting = m7s_sql(f"SELECT COUNT(*) FROM OB_HELD_WEBHOOKS WHERE tenant_id = {tenant_id};")[0][0]
    added = payment_count() - before
    check(f"{name}: held while suspended, one balanced payment after the reactivation, replay is a duplicate",
          all(c == 200 and r.get("result") == "held" for c, r in held) and payment_id is not None
          and balanced and near(dr, 70) and near(m7_due(inv), 0) and len(paid) == 1
          and isinstance(payments, list) and len(payments) == 1 and added == 1 and rst == 200
          and again[0] == 200 and again[1].get("result") == "duplicate" and waiting in (None, "0"),
          f"held={[(c, r.get('result')) for c, r in held]} payment={payment_id} dr={dr} cr={cr} "
          f"payments={len(payments) if isinstance(payments, list) else payments} again={again[1].get('result')} "
          f"left={waiting} added={added} reactivate={rst}")


m7s_checks()
# --- end M7 suspended company ---

# ==== M7-3c purchase orders (Team Core) ====
# Non-posting purchase orders received onto bills and expenses (docs/evenbooks/design/m7-po-1099-mileage.md).


def m73c_ledger():
    """Trial balance totals + inventory valuation: what a PO must never move."""
    tb = m73b_tb()
    st, inv = a6_call("GET", f"/reports/inventory-valuation?asDate={d}")
    return tb, json.dumps((inv or {}).get("data", inv), sort_keys=True) if st == 200 else st


def m73c_po(lines, vendor=None):
    return a6_call("POST", "/ob/purchase-orders", {"vendorId": vendor or vend_id, "poDate": d, "lines": lines})


def m73c_get(po_id):
    return a5_unwrap(call("GET", f"/ob/purchase-orders/{po_id}", auth=auth))


def m73c_bill(po_lines, vendor=None, entries=None):
    return a6_call("POST", "/ob/bills", {"vendorId": vendor or vend_id, "billDate": d, "dueDate": d, "open": True,
                                         "billNumber": f"M73C-{secrets.token_hex(4)}", "entries": entries or [],
                                         "purchaseOrderLines": po_lines})


def m73c_bill_gl(bill_id):
    """Sorted [(account_id, debit, credit)] of the bill's ledger rows."""
    rows = call("GET", f"/reports/transactions-by-reference?referenceType=Bill&referenceId={bill_id}",
                auth=auth).get("transactions", [])
    return sorted((r.get("account_id"), m7_amt(r.get("debit")), m7_amt(r.get("credit"))) for r in rows)


def m73c_consistency(label, po_ids):
    """received_* == sum of receipts (via linked docs) and status == the closing rule, for each PO."""
    bad_status, bad_sum = [], []
    for pid in po_ids:
        po = m73c_get(pid)
        done = [ln["closed"] or ln["received"] for ln in po["lines"]]
        expect = "closed" if po.get("closed_manually") or (done and all(done)) else "open"
        if po["status"] != expect:
            bad_status.append((pid, po["status"], expect))
        rec_total = sum(float(x["received_amount"]) for x in po.get("linked_documents") or [])
        line_total = sum(float(ln["received_amount"]) for ln in po["lines"])
        if not near(rec_total, line_total):
            bad_sum.append((pid, rec_total, line_total))
    check(f"M7-3c PO closed exactly when every line is received or closed ({label})", not bad_status,
          str(bad_status)[:200])
    check(f"M7-3c line received amounts == sum of receipts ({label})", not bad_sum, str(bad_sum)[:200])


def m73c_checks():
    from concurrent.futures import ThreadPoolExecutor
    widget = call("POST", "/items", {"name": f"M73C Widget {secrets.token_hex(3)}", "type": "inventory",
                                     "sellable": True, "purchasable": True, "sellPrice": 9, "costPrice": 5,
                                     "sellAccountId": acct("Sales of Product Income"),
                                     "costAccountId": acct("Cost of Goods Sold"),
                                     "inventoryAccountId": acct("Inventory Asset")}, auth)
    widget_id = widget.get("id") or widget.get("data", {}).get("id")
    freight = acct("Rent")
    lines = [{"lineType": "item", "itemId": widget_id, "quantity": 10, "rate": 5},
             {"lineType": "category", "accountId": freight, "amount": 30, "description": "Freight"}]

    # The PO itself posts nothing: create, edit, close, re-open, delete.
    led0 = m73c_ledger()
    st, po = m73c_po(lines)
    check("M7-3c create PO 1001-style: total 80.00, open", st == 201 and near(po.get("total"), 80)
          and po.get("status") == "open", f"{st} {str(po)[:160]}")
    if st != 201:
        return
    st2, po2 = m73c_po(lines)
    check("M7-3c auto-numbering increments", st2 == 201 and str(po2.get("po_number")).isdigit()
          and int(po2["po_number"]) == int(po["po_number"]) + 1, f"{po.get('po_number')} {po2.get('po_number')}")
    a4_expect_error("M7-3c duplicate typed PO number is refused", "PO_NUMBER_EXISTS", "POST", "/ob/purchase-orders",
                    {"vendorId": vend_id, "poDate": d, "poNumber": po["po_number"], "lines": lines})
    st_e, po2e = a6_call("PUT", f"/ob/purchase-orders/{po2['id']}", {
        "vendorId": vend_id, "poDate": d, "memo": "M7-3c edit",
        "lines": [{"id": ln["id"], "lineType": ln["line_type"], "itemId": ln.get("item_id"),
                   "accountId": ln.get("account_id"), "quantity": ln["quantity"], "rate": ln["rate"],
                   "amount": 40 if ln["line_type"] == "category" else None,
                   "description": ln.get("description")} for ln in po2["lines"]]})
    check("M7-3c PO edit: total 90.00", st_e == 200 and near(po2e.get("total"), 90), f"{st_e} {str(po2e)[:160]}")
    call("POST", f"/ob/purchase-orders/{po2['id']}/close", {}, auth)
    call("POST", f"/ob/purchase-orders/{po2['id']}/reopen", {}, auth)
    call("DELETE", f"/ob/purchase-orders/{po2['id']}", None, auth)
    check("M7-3c PO create/edit/close/delete leaves the ledger and inventory unchanged", m73c_ledger() == led0,
          f"{led0[0]} {m73c_ledger()[0]}")

    # Worked example.
    w_line = next(ln for ln in po["lines"] if ln["line_type"] == "item")
    f_line = next(ln for ln in po["lines"] if ln["line_type"] == "category")
    st, b9 = m73c_bill([{"purchaseOrderLineId": w_line["id"], "quantity": 6}, {"purchaseOrderLineId": f_line["id"]}])
    state = m73c_get(po["id"])
    w = next(ln for ln in state["lines"] if ln["id"] == w_line["id"])
    check("M7-3c bill receiving 6 widgets + freight leaves the PO open at 6/10",
          st == 201 and state["status"] == "open" and near(w["received_quantity"], 6), f"{st} {state['status']}")
    # Same bill entered by hand (no PO) has the same ledger.
    st_h, manual = a6_call("POST", "/bills", {"vendorId": vend_id, "billDate": d, "dueDate": d, "open": True,
                                              "billNumber": f"M73C-{secrets.token_hex(4)}", "entries": [
                                                  {"index": 1, "itemId": widget_id, "quantity": 6, "rate": 5},
                                                  {"index": 2, "costAccountId": freight, "quantity": 1, "rate": 30,
                                                   "description": "Freight"}]})
    gl_po, gl_manual = m73c_bill_gl(b9.get("id")), m73c_bill_gl(manual.get("id"))
    check("M7-3c receiving bill's GL balances and equals a bill entered without the PO",
          st_h in (200, 201) and bool(gl_po) and near(sum(x[1] for x in gl_po), 60)
          and near(sum(x[1] for x in gl_po), sum(x[2] for x in gl_po)) and gl_po == gl_manual,
          f"po={gl_po} manual={gl_manual}")
    st, b10 = m73c_bill([{"purchaseOrderLineId": w_line["id"]}])
    check("M7-3c second bill closes the PO", st == 201 and m73c_get(po["id"])["status"] == "closed", f"{st}")
    m73c_consistency("after receipts", [po["id"]])
    call("POST", f"/bills/{b10['id']}/void", {"reason": "M7-3c"}, auth)
    state = m73c_get(po["id"])
    w = next(ln for ln in state["lines"] if ln["id"] == w_line["id"])
    check("M7-3c voiding the receiving bill re-opens the PO at 6/10",
          state["status"] == "open" and near(w["received_quantity"], 6), f"{state['status']} {w['received_quantity']}")
    m73c_consistency("after void", [po["id"]])

    # Vendor and expense rules.
    st, err = m73c_bill([{"purchaseOrderLineId": w_line["id"]}], vendor=cust_id)
    check("M7-3c a bill for another contact cannot receive the PO", st == 400 and "PO_" in json.dumps(err),
          f"{st} {json.dumps(err)[:120]}")
    st, err = a6_call("POST", "/ob/expenses", {"paymentAccountId": bank["id"], "paymentDate": d, "payeeId": vend_id,
                                               "publish": True, "categories": [],
                                               "purchaseOrderLines": [{"purchaseOrderLineId": w_line["id"]}]})
    check("M7-3c an inventory PO line onto an expense is refused", st == 400 and "PO_ITEM_NEEDS_BILL" in json.dumps(err),
          f"{st}")

    # Parallel bills for the last 4 widgets: both may land (over-receipt is allowed), never a 500.
    with ThreadPoolExecutor(max_workers=2) as pool:
        outs = list(pool.map(lambda _: m73c_bill([{"purchaseOrderLineId": w_line["id"], "quantity": 4}]), range(2)))
    codes = [o[0] for o in outs]
    ok = codes.count(201)
    w = next(ln for ln in m73c_get(po["id"])["lines"] if ln["id"] == w_line["id"])
    # Design AT7: both may succeed; a bill that reads the line after the other committed is
    # refused with exactly PO_LINE_CLOSED (the line is fully received by then).
    late_ok = all(o[0] == 201 or (o[0] == 400 and "PO_LINE_CLOSED" in json.dumps(o[1])) for o in outs)
    check("M7-3c parallel receipts: each 201 or PO_LINE_CLOSED, received = 6 + 4 x successes",
          late_ok and ok >= 1 and near(w["received_quantity"], 6 + 4 * ok),
          f"{codes} {json.dumps([o[1] for o in outs if o[0] != 201])[:160]} {w['received_quantity']}")
    m73c_consistency("after parallel", [po["id"]])
    a4_expect_error("M7-3c a PO with receipts cannot be deleted", "PO_HAS_RECEIPTS", "DELETE",
                    f"/ob/purchase-orders/{po['id']}")

    m73c_reorder_checks(lines, freight)
    m73c_draft_checks(lines)


def m73c_draft_checks(lines):
    """A draft (unposted) bill keeps its PO links but receives nothing until it is opened."""
    st, po = m73c_po(lines)
    if st != 201:
        check("M7-3c draft-bill setup", False, f"{st} {str(po)[:160]}")
        return
    w_line = next(ln for ln in po["lines"] if ln["line_type"] == "item")
    f_line = next(ln for ln in po["lines"] if ln["line_type"] == "category")
    pulls = [{"purchaseOrderLineId": w_line["id"]}, {"purchaseOrderLineId": f_line["id"]}]
    st, draft = a6_call("POST", "/ob/bills", {"vendorId": vend_id, "billDate": d, "dueDate": d, "open": False,
                                              "billNumber": f"M73C-{secrets.token_hex(4)}", "entries": [],
                                              "purchaseOrderLines": pulls})
    if st != 201:
        check("M7-3c draft bill with PO lines saved", False, f"{st} {str(draft)[:160]}")
        return
    state = m73c_get(po["id"])
    rec = {ln["id"]: (float(ln["received_quantity"]), float(ln["received_amount"])) for ln in state["lines"]}
    linked = a5_unwrap(call("GET", f"/ob/bills/{draft['id']}/purchase-orders", auth=auth))
    check("M7-3c no PO line received/closed by a draft-only bill (links kept, received 0, PO open)",
          state["status"] == "open" and all(v == (0.0, 0.0) for v in rec.values())
          and [p["id"] for p in linked] == [po["id"]], f"{st} {state['status']} {rec} {str(linked)[:120]}")
    m73c_consistency("draft bill", [po["id"]])
    call("PATCH", f"/bills/{draft['id']}/open", None, auth)
    state = m73c_get(po["id"])
    w = next(ln for ln in state["lines"] if ln["id"] == w_line["id"])
    f = next(ln for ln in state["lines"] if ln["id"] == f_line["id"])
    check("M7-3c opening the draft bill records its receipts and closes the PO",
          state["status"] == "closed" and near(w["received_quantity"], 10) and f["received"],
          f"{state['status']} {w['received_quantity']} {f['received']}")
    m73c_consistency("draft bill opened", [po["id"]])


def m73c_reentries(entries, with_ids=True):
    """Engine bill entries -> PUT body entries, renumbered 1..n in the given order. With ids (what the
    web sends on edit) the engine keeps each entry and its PO receipt follows it."""
    out = []
    for i, e in enumerate(entries):
        row = {"index": i + 1, "quantity": e["quantity"], "rate": e["rate"], "description": e.get("description")}
        if with_ids:
            row["id"] = e["id"]
        if e.get("item_id"):
            row["itemId"] = e["item_id"]
        else:
            row["costAccountId"] = e["cost_account_id"]
        out.append(row)
    return out


def m73c_reorder_checks(lines, freight):
    """Re-saving a received bill with its lines reordered/renumbered keeps the receipts."""
    def received(po_id):
        return sorted((ln["id"], m7_amt(ln["received_quantity"]), m7_amt(ln["received_amount"]))
                      for ln in m73c_get(po_id)["lines"])

    def resave(bill_id, number, entries, with_ids=True):
        return a6_call("PUT", f"/bills/{bill_id}", {"vendorId": vend_id, "billDate": d, "dueDate": d,
                                                   "billNumber": number, "note": "M7-3c memo only",
                                                   "entries": m73c_reentries(entries, with_ids)})

    def stored_entries(bill_id):
        return sorted(a5_unwrap(call("GET", f"/bills/{bill_id}", auth=auth))["entries"], key=lambda e: e["index"])

    def bill_number(bill_id):
        return a5_unwrap(call("GET", f"/bills/{bill_id}", auth=auth))["bill_number"]

    st, po = m73c_po(lines)
    pol = [{"purchaseOrderLineId": ln["id"]} for ln in po.get("lines", [])]
    st_b, bill = m73c_bill(pol)
    if st != 201 or st_b != 201:
        check("M7-3c reorder setup", False, f"{st} {st_b} {str(bill)[:160]}")
        return
    before = received(po["id"])
    stored = a5_unwrap(call("GET", f"/bills/{bill['id']}", auth=auth))
    ents = sorted(stored["entries"], key=lambda e: e["index"])
    cats_first = [e for e in ents if not e.get("item_id")] + [e for e in ents if e.get("item_id")]
    st_r, _ = resave(bill["id"], stored["bill_number"], cats_first)
    after = received(po["id"])
    check("M7-3c re-saving a received bill with lines reordered (entry ids) keeps receipts and PO closed",
          st_r == 200 and after == before and m73c_get(po["id"])["status"] == "closed", f"{st_r} {before} {after}")
    # The same re-save from an old client (no entry ids): identical lines still carry the receipts.
    st_r, _ = resave(bill["id"], stored["bill_number"], list(reversed(stored_entries(bill["id"]))), with_ids=False)
    after = received(po["id"])
    check("M7-3c re-saving reordered lines without entry ids keeps receipts on identical lines",
          st_r == 200 and after == before, f"{st_r} {before} {after}")

    # A non-received line above the received ones, then deleted: the received lines move up.
    st, po = m73c_po(lines)
    pol = [{"purchaseOrderLineId": ln["id"]} for ln in po.get("lines", [])]
    st_b, bill = m73c_bill(pol, entries=[{"index": 1, "costAccountId": freight, "quantity": 1, "rate": 7,
                                          "description": "Unrelated"}])
    if st != 201 or st_b != 201:
        check("M7-3c delete-line setup", False, f"{st} {st_b} {str(bill)[:160]}")
        return
    before = received(po["id"])
    stored = a5_unwrap(call("GET", f"/bills/{bill['id']}", auth=auth))
    ents = [e for e in sorted(stored["entries"], key=lambda e: e["index"]) if e.get("description") != "Unrelated"]
    st_r, _ = resave(bill["id"], stored["bill_number"], ents)
    after = received(po["id"])
    check("M7-3c deleting a non-received line above received ones keeps the receipts",
          st_r == 200 and after == before and m73c_get(po["id"])["status"] == "closed", f"{st_r} {before} {after}")
    po_ids = [po["id"]]

    # Deleting the received widget line next to an unreceived widget line (qty 9): the receipt never
    # moves to the unreceived line, with or without entry ids.
    widget_line = next(ln for ln in lines if ln["lineType"] == "item")
    for with_ids in (True, False):
        st, po = m73c_po(lines)
        w = next((ln for ln in po.get("lines", []) if ln["line_type"] == "item"), None)
        st_b, bill = m73c_bill([{"purchaseOrderLineId": w["id"]}] if w else [],
                               entries=[{"index": 1, "itemId": widget_line["itemId"], "quantity": 9,
                                         "rate": widget_line["rate"]}])
        if st != 201 or st_b != 201:
            check("M7-3c delete-received setup", False, f"{st} {st_b} {str(bill)[:160]}")
            return
        keep = [e for e in stored_entries(bill["id"]) if m7_amt(e["quantity"]) == 9]
        st_r, _ = resave(bill["id"], bill_number(bill["id"]), keep, with_ids)
        got = next(ln for ln in m73c_get(po["id"])["lines"] if ln["id"] == w["id"])
        check(f"M7-3c deleting the received line drops its receipt ({'entry ids' if with_ids else 'no ids'})",
              st_r == 200 and near(got["received_quantity"], 0), f"{st_r} {got['received_quantity']}")
        po_ids.append(po["id"])

    # Editing the received line's quantity with entry ids: the receipt follows it (not its identical twin).
    st, po = m73c_po(lines)
    w = next((ln for ln in po.get("lines", []) if ln["line_type"] == "item"), None)
    st_b, bill = m73c_bill([{"purchaseOrderLineId": w["id"]}] if w else [],
                           entries=[{"index": 1, "itemId": widget_line["itemId"], "quantity": widget_line["quantity"],
                                     "rate": widget_line["rate"], "description": "Twin"}])
    if st != 201 or st_b != 201:
        check("M7-3c follow-entry setup", False, f"{st} {st_b} {str(bill)[:160]}")
        return
    ents = stored_entries(bill["id"])
    number = bill_number(bill["id"])
    edited = [dict(e, quantity=8) if e.get("description") != "Twin" else e for e in ents]
    st_r, _ = resave(bill["id"], number, edited)
    got = next(ln for ln in m73c_get(po["id"])["lines"] if ln["id"] == w["id"])
    check("M7-3c with entry ids a received line edited to qty 8 keeps its receipt (received 8)",
          st_r == 200 and near(got["received_quantity"], 8), f"{st_r} {got['received_quantity']}")
    po_ids.append(po["id"])

    # SECURITY: an entry id of another bill is refused and leaves that bill alone.
    other_ents = stored_entries(bill["id"])
    st_v, victim = m73c_bill([], entries=[{"index": 1, "costAccountId": freight, "quantity": 1, "rate": 11,
                                           "description": "Victim"}])
    if st_v != 201:
        check("M7-3c foreign-id setup", False, f"{st_v} {str(victim)[:160]}")
        return
    victim_before = stored_entries(victim["id"])
    stolen = [dict(m73c_reentries(other_ents)[0], id=victim_before[0]["id"])]
    st_x, err = a6_call("PUT", f"/bills/{bill['id']}", {"vendorId": vend_id, "billDate": d, "dueDate": d,
                                                       "billNumber": number, "entries": stolen})
    check("M7-3c an entry id from another bill is refused (ENTRIES_IDS_NOT_FOUND) and changes nothing",
          st_x == 400 and "ENTRIES_IDS_NOT_FOUND" in json.dumps(err)
          and stored_entries(victim["id"]) == victim_before, f"{st_x} {json.dumps(err)[:120]}")
    m73c_duplicate_id_checks(freight)
    m73c_consistency("after reorder", po_ids)


def m73c_gl(ref_type, ref_id):
    rows = call("GET", f"/reports/transactions-by-reference?referenceType={ref_type}&referenceId={ref_id}",
                auth=auth).get("transactions", [])
    return sorted((r.get("account_id"), m7_amt(r.get("debit")), m7_amt(r.get("credit"))) for r in rows)


def m73c_balanced(gl):
    return bool(gl) and near(sum(r[1] for r in gl), sum(r[2] for r in gl))


def m73c_duplicate_id_checks(freight):
    """The same entry id twice in one edit: the upsert would write one line while the total sums both,
    posting an unbalanced journal. It is refused (ENTRIES_IDS_DUPLICATE) on every path; nothing changes."""
    st_b, bill = a6_call("POST", "/bills", {"vendorId": vend_id, "billDate": d, "dueDate": d, "open": True,
                                            "billNumber": f"M73C-D-{secrets.token_hex(4)}",
                                            "entries": [{"index": 1, "costAccountId": freight, "quantity": 2,
                                                         "rate": 5, "description": "Dup"}]})
    st_e, exp = a6_call("POST", "/expenses", {"paymentDate": d, "paymentAccountId": bank["id"], "publish": True,
                                              "payeeId": vend_id,
                                              "categories": [{"index": 1, "expenseAccountId": freight,
                                                              "amount": 10}]})
    if st_b not in (200, 201) or st_e not in (200, 201):
        check("M7-3c duplicate-id setup", False, f"{st_b} {st_e} {str(bill)[:80]} {str(exp)[:80]}")
        return
    b_before = a5_unwrap(call("GET", f"/bills/{bill['id']}", auth=auth))
    gl_before = m73c_gl("Bill", bill["id"])
    eid = b_before["entries"][0]["id"]
    # Bill lines with no product need a description (ENTRIES_ITEM_OR_DESCRIPTION_REQUIRED).
    dup = [{"id": eid, "index": 1, "costAccountId": freight, "quantity": 2, "rate": 5, "description": "Dup"},
           {"id": eid, "index": 2, "costAccountId": freight, "quantity": 3, "rate": 5, "description": "Dup"}]
    body = {"vendorId": vend_id, "billDate": d, "dueDate": d, "billNumber": b_before["bill_number"], "entries": dup}
    res = [a6_call("PUT", f"/bills/{bill['id']}", body), a6_call("PUT", f"/ob/bills/{bill['id']}", body)]
    b_after = a5_unwrap(call("GET", f"/bills/{bill['id']}", auth=auth))
    gl_after = m73c_gl("Bill", bill["id"])
    check("M7-3c a bill edit naming one entry id twice is refused (ENTRIES_IDS_DUPLICATE); bill + ledger unchanged",
          all(st == 400 and "ENTRIES_IDS_DUPLICATE" in json.dumps(r) for st, r in res)
          and near(m7_amt(b_after["total"]), m7_amt(b_before["total"])) and gl_after == gl_before
          and m73c_balanced(gl_after), f"{[st for st, _ in res]} {gl_after}")

    e_before = a5_unwrap(call("GET", f"/expenses/{exp['id']}", auth=auth))
    egl_before = m73c_gl("Expense", exp["id"])
    cid = e_before["categories"][0]["id"]
    ebody = {"paymentDate": d, "paymentAccountId": bank["id"], "publish": True, "payeeId": vend_id,
             "categories": [{"id": cid, "index": 1, "expenseAccountId": freight, "amount": 10},
                            {"id": cid, "index": 2, "expenseAccountId": freight, "amount": 15}]}
    res = [a6_call("PUT", f"/expenses/{exp['id']}", ebody), a6_call("PUT", f"/ob/expenses/{exp['id']}", ebody)]
    e_after = a5_unwrap(call("GET", f"/expenses/{exp['id']}", auth=auth))
    egl_after = m73c_gl("Expense", exp["id"])
    cats = lambda e: [(c["id"], m7_amt(c["amount"])) for c in e["categories"]]  # noqa: E731
    check("M7-3c an expense edit naming one line id twice is refused (ENTRIES_IDS_DUPLICATE); expense + ledger "
          "unchanged", all(st == 400 and "ENTRIES_IDS_DUPLICATE" in json.dumps(r) for st, r in res)
          and cats(e_after) == cats(e_before) and egl_after == egl_before and m73c_balanced(egl_after),
          f"{[st for st, _ in res]} {egl_after}")


m73c_checks()
# --- end M7-3c ---


# ==== M7e portal completion ====
# Viewed tracking posts nothing; a fee void never reverses reconciled rows; a deposit after a partial
# refund nets Undeposited Funds to zero; a draft or voided invoice gets no public link
# (design m7e-portal-finish.md).

M7E_BROWSER_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0"


def m7e_views(inv_id):
    _, res = a6_call("GET", f"/ob/invoices/views?ids={inv_id}")
    row = next((r for r in (res.get("data") or []) if r.get("invoice_id") == inv_id), {})
    return int(row.get("view_count") or 0)


def m7e_err(res):
    errs = (res or {}).get("errors") or [{}]
    return errs[0].get("type") or str(res)[:160]


def m7e_checks():
    st, settings = a6_call("GET", "/ob/payments/settings")
    if st != 200 or not settings.get("enabled") or settings.get("provider") != "test":
        for name in ("m7e_view_posts_nothing", "m7e_fee_void_reconciled_refused",
                     "m7e_deposit_after_partial_refund", "m7e_voided_invoice_link_refused"):
            print(f"[SKIP] {name} (test payment provider not enabled on this stack: {st})")
        return
    deposit0 = settings["deposit_account_id"]
    uf_id = a4_get(a5_unwrap(call("GET", "/ob/undeposited-funds", auth=auth)), "id")
    accts = call("GET", "/accounts?structure=flat", auth=auth)
    accts = accts.get("accounts", accts.get("data", accts))
    ar_acct = next(a["id"] for a in accts if a.get("account_type") == "accounts-receivable")
    bank = next(a for a in accts if a.get("account_type") == "bank")
    browser = {"user-agent": M7E_BROWSER_UA}

    # m7e_view_posts_nothing: the beacon records a view and posts nothing.
    inv = m7_invoice(75)
    token = m7_link(inv)
    tb0, ar0 = m73b_tb(), a5_balance(ar_acct)
    v1, _ = m7_public("POST", f"/ob/public/invoices/{token}/viewed", {}, browser)
    v2, _ = m7_public("POST", f"/ob/public/invoices/{token}/viewed", {}, browser)
    n_anon = m7e_views(inv)
    own, _ = m7_public("POST", f"/ob/public/invoices/{token}/viewed", {},
                       {**browser, "authorization": f"Bearer {auth['token']}", "organization-id": str(auth["org"])})
    scan, _ = m7_public("POST", f"/ob/public/invoices/{token}/viewed", {},
                        {"user-agent": "Mozilla/5.0 HeadlessChrome/131.0"})
    bad, _ = m7_public("POST", f"/ob/public/invoices/{'x' * 43}/viewed", {}, browser)
    check("m7e_view_posts_nothing: two anonymous beacons count 2; own staff, scanner and a bad token add nothing",
          (v1, v2, own, scan) == (204, 204, 204, 204) and bad == 404 and n_anon == 2 and m7e_views(inv) == 2,
          f"{v1} {v2} own={own} scan={scan} bad={bad} views={n_anon}->{m7e_views(inv)}")
    check("m7e_view_posts_nothing: trial balance and A/R unchanged by the beacons",
          m73b_tb() == tb0 and near(a5_balance(ar_acct), ar0), f"tb={tb0}->{m73b_tb()} ar={ar0}->{a5_balance(ar_acct)}")

    # m7e_fee_void_reconciled_refused: the fee's clearing row is reconciled, so the void is refused.
    clearing = a3_id(call("POST", "/accounts", {"name": f"M7e Clearing {secrets.token_hex(3)}",
                                                "accountType": "bank"}, auth))
    sst, _ = a6_call("PUT", "/ob/payments/settings", {"depositAccountId": clearing})
    inv, ref, intent, ok = m7d_paid(100, fee="3.20")
    _, fees = a6_call("GET", f"/ob/payments/intents/{intent.get('id')}/fees")
    fee_id = ((fees.get("data") or [{}])[0]).get("id")
    bal = a5_balance(clearing)
    rec = call("POST", "/banking/reconciliations",
               {"accountId": clearing, "startDate": d, "endDate": d, "endingBalance": bal}, auth)
    rec_id = a4_get(rec, "id")
    rows = a4_get(call("GET", f"/banking/reconciliations/{rec_id}", auth=auth), "transactions") or []
    keys = [{"referenceType": a4_get(r, "reference_type"), "referenceId": a4_get(r, "reference_id"),
             "index": a4_get(r, "index") or 0} for r in rows]
    call("POST", f"/banking/reconciliations/{rec_id}/finish", {"transactions": keys, "endingBalance": bal}, auth)
    tb0 = m73b_tb()
    vst, vres = a6_call("POST", f"/ob/payments/fees/{fee_id}/void", {"reason": "m7e invariants"})
    _, fees2 = a6_call("GET", f"/ob/payments/intents/{intent.get('id')}/fees")
    check("m7e_fee_void_reconciled_refused: 409 PAYMENT_FEE_RECONCILED, fee not voided, GL unchanged",
          sst == 200 and fee_id and near(bal, 96.80) and vst == 409 and m7e_err(vres) == "PAYMENT_FEE_RECONCILED"
          and not ((fees2.get("data") or [{}])[0]).get("voided_at")
          and near(a5_balance(clearing), bal) and m73b_tb() == tb0,
          f"{sst} fee={fee_id} bal={bal} {vst} {m7e_err(vres)} clearing={a5_balance(clearing)}")
    call("POST", f"/banking/reconciliations/{rec_id}/undo", {}, auth)
    vst, _ = a6_call("POST", f"/ob/payments/fees/{fee_id}/void", {"reason": "m7e invariants"})
    check("m7e_fee_void_reconciled_refused: after undoing the reconciliation the void reverses the fee",
          vst == 200 and near(a5_balance(clearing), 100.0), f"{vst} clearing={a5_balance(clearing)}")

    # m7e_deposit_after_partial_refund: pay 200 into Undeposited Funds, refund 50, deposit the rest.
    a6_call("PUT", "/ob/payments/settings", {"depositAccountId": uf_id})
    inv, ref, intent, ok = m7d_paid(200)
    pay_id = ok.get("payment_received_id")
    rst, res = m7d_refund(intent.get("id"), "50.00")
    items = a5_unwrap(call("GET", "/ob/undeposited-funds/items", auth=auth))
    offered = next((float(i["amount"]) for i in items if (i["type"], i["id"]) == ("payment_received", pay_id)), None)
    bank0 = a5_balance(bank["id"])
    dep = a5_unwrap(call("POST", "/ob/bank-deposits", {
        "depositAccountId": bank["id"], "depositDate": d, "referenceNo": f"DEP-M7E-{secrets.token_hex(3)}",
        "items": [{"type": "payment_received", "id": pay_id}]}, auth))
    items2 = a5_unwrap(call("GET", "/ob/undeposited-funds/items", auth=auth))
    refund = res.get("refund") or {}
    debit, credit = m73b_tb()
    check("m7e_deposit_after_partial_refund: deposit offers 150, bank +150, item gone, every document balanced",
          rst == 200 and refund.get("kind") == "document" and offered is not None and near(offered, 150)
          and a4_get(dep, "id") and near(a5_balance(bank["id"]) - bank0, 150)
          and not any((i["type"], i["id"]) == ("payment_received", pay_id) for i in items2)
          and m7_gl_balanced(pay_id)[0] and m7d_balanced(m7d_legs("ObPaymentRefund", refund.get("id")))
          and near(debit, credit),
          f"{rst} kind={refund.get('kind')} offered={offered} bank={a5_balance(bank['id']) - bank0} tb={debit}/{credit}")
    a5_recon("M7e after depositing a partially refunded online payment")

    # m7e_voided_invoice_link_refused: upstream generate-link refuses a voided invoice; an old link 404s.
    inv = m7_invoice(60)
    gen = call("POST", f"/sale-invoices/{inv}/generate-link", {"publicity": "public"}, auth)
    link_id = next(iter(re.findall(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", json.dumps(gen))),
                   None)
    before, _ = m7_public("GET", f"/payment-links/{link_id}/invoice")
    a6_call("POST", f"/sale-invoices/{inv}/void", {"reason": "m7e invariants"})
    after, _ = m7_public("GET", f"/payment-links/{link_id}/invoice")
    pdf_after, _ = m7_public("GET", f"/payment-links/{link_id}/invoice/pdf")
    gst, gres = a6_call("POST", f"/sale-invoices/{inv}/generate-link", {"publicity": "public"})
    draft = call("POST", "/sale-invoices", {"customerId": cust_id, "invoiceDate": d, "dueDate": d, "delivered": False,
                                            "invoiceNo": f"M7E-{secrets.token_hex(4)}",
                                            "entries": [{"index": 1, "itemId": item_id, "rate": 10, "quantity": 1}]},
                 auth)
    draft_id = draft.get("id") or draft.get("data", {}).get("id")
    dst, dres = a6_call("POST", f"/sale-invoices/{draft_id}/generate-link", {"publicity": "public"})
    check("m7e_voided_invoice_link_refused: old link 200 -> 404 after void; generate-link refused for voided and draft",
          link_id and before == 200 and after == 404 and pdf_after == 404
          and gst == 400 and m7e_err(gres) == "INVOICE_NOT_SHAREABLE"
          and dst == 400 and m7e_err(dres) == "INVOICE_NOT_SHAREABLE",
          f"link={bool(link_id)} {before}->{after} pdf={pdf_after} voided={gst} {m7e_err(gres)} draft={dst} "
          f"{m7e_err(dres)}")

    a6_call("PUT", "/ob/payments/settings", {"depositAccountId": deposit0})


m7e_checks()
# --- end M7e ---


# --- P4 --- P4a: sales tax on sales receipts and credit memos; remaining credit on the posted total. P4b: refund
# receipts, refund account guard, credits applied with payments (one transaction, idempotent).
# (docs/evenbooks/design/p4-credits-paid-at-sale.md). Runs last and only adds documents (voided, never deleted).


def p4_id(res):
    return res.get("id") or (res.get("data") or {}).get("id")


def p4_gl(ref_type, ref_id, basis=None):
    """[(account_id, debit, credit)] posted for one document; with no basis, the server uses the organization's
    basis (pass `basis` = accrual or cash to read one basis)."""
    rows = call("GET", f"/reports/transactions-by-reference?referenceType={ref_type}&referenceId={ref_id}"
                + (f"&basis={basis}" if basis else ""), auth=auth).get("transactions", [])
    return [(r.get("account_id"), m7_amt(r.get("debit")), m7_amt(r.get("credit"))) for r in rows]


def p4_net(gl, account_ids):
    """Debit - credit on the given accounts."""
    return round(sum(dr - cr for a, dr, cr in gl if a in account_ids), 3)


def p4_balanced(gl):
    return abs(sum(dr for _, dr, _ in gl) - sum(cr for _, _, cr in gl)) < 0.0005


def p4_account_ids(*types):
    accts = call("GET", "/accounts", auth=auth)
    accts = accts.get("accounts", accts.get("data", accts))
    return {a["id"] for a in accts if (a.get("account_type") or a.get("accountType")) in types}


def p4_get(path):
    return a5_unwrap(call("GET", path, auth=auth))


def p4_num(obj, key):
    v = a4_get(obj, key)
    return float(v.get("amount", 0) if isinstance(v, dict) else (v or 0))


def p4_list(path, *keys):
    return a6_list(call("GET", f"{path}?page_size=1000", auth=auth), "data", *keys)


def p4_credit_total(x):
    """A credit note's or vendor credit's posted total, from the list row."""
    t = a4_get(x, "total")
    if t is not None:
        return float(t)
    amount = float(a4_get(x, "amount") or 0)
    disc = float(a4_get(x, "discount") or 0)
    disc_amt = disc if a4_get(x, "discount_type") == "amount" else amount * disc / 100
    tax = 0 if a4_get(x, "is_inclusive_tax") else float(a4_get(x, "tax_amount_withheld") or 0)
    return amount - disc_amt + float(a4_get(x, "adjustment") or 0) + tax


def p4_never_over_used(label):
    """Read-only, all data: refunded + applied <= posted total + 0.005 for every credit."""
    bad = []
    for x in p4_list("/credit-notes", "credit_notes"):
        used = float(a4_get(x, "refunded_amount") or 0) + float(a4_get(x, "invoices_amount") or 0)
        total = p4_credit_total(x)
        if used > total + 0.005:
            bad.append(("credit memo", a4_get(x, "credit_note_number"), round(total, 2), round(used, 2),
                        round(used - total, 2)))
    for x in p4_list("/vendor-credits", "vendor_credits"):
        used = float(a4_get(x, "refunded_amount") or 0) + float(a4_get(x, "invoiced_amount") or 0)
        total = p4_credit_total(x)
        if used > total + 0.005:
            bad.append(("vendor credit", a4_get(x, "vendor_credit_number"), round(total, 2), round(used, 2),
                        round(used - total, 2)))
    for row in bad:
        print(f"  p4_credit_never_over_used: {row[0]} {row[1]} total={row[2]} used={row[3]} excess={row[4]}")
    check(f"p4_credit_never_over_used: no credit memo or vendor credit used beyond its posted total ({label})",
          not bad, str(bad)[:300])


def p4_checks():
    # Existing data first: a credit used beyond its posted total before P4a's own documents exist.
    p4_never_over_used("before P4 checks")
    tag = secrets.token_hex(3)
    year, month = int(d[:4]), int(d[5:7])
    q_start = f"{year}-{((month - 1) // 3) * 3 + 1:02d}-01"
    uf_id = a4_get(a5_unwrap(call("GET", "/ob/undeposited-funds", auth=auth)), "id")
    rate_id = c2_id(call("POST", "/tax-rates", {"name": f"P4 Tax {tag}", "code": f"P4-{tag}", "rate": 8,
                                                 "active": True}, auth))
    agency = c2_id(call("POST", "/ob/sales-tax/agencies", {
        "name": f"P4 Revenue Dept (example) {tag}", "filing_frequency": "quarterly", "start_date": f"{year}-01-01"},
        auth))
    call("PUT", f"/ob/sales-tax/rates/{rate_id}/agency", {"agency_id": agency}, auth)
    cb = call("POST", "/customers", {"customerType": "business", "displayName": f"Maple Street Florist {tag}",
                                     "currencyCode": "USD"}, auth)
    cust = p4_id(cb)
    sales = acct("Sales of Product Income")
    line = lambda rate, taxed=True: {"index": 1, "itemId": item_id, "rate": rate, "quantity": 1,
                                     **({"taxRateId": rate_id} if taxed else {})}

    # p4_sales_receipt_tax: receipt 100 + 8% to UF -> UF +108, Sales +100, Sales Tax Payable +8.
    owed0 = (c2_agency(c2_liability(), agency) or {}).get("collected", 0)
    rc = call("POST", "/sale-receipts", {"customerId": cust, "receiptDate": d, "depositAccountId": uf_id,
                                         "receiptNumber": f"P4-SR-{tag}", "closed": True, "entries": [line(100)]},
              auth)
    rc_id = p4_id(rc)
    tax_ids = p4_account_ids("tax-payable")
    gl = p4_gl("SaleReceipt", rc_id)
    check("p4_sales_receipt_tax: Dr UF 108 / Cr Sales 100, Sales Tax Payable 8, balanced",
          near(p4_net(gl, {uf_id}), 108) and near(p4_net(gl, {sales}), -100) and near(p4_net(gl, tax_ids), -8)
          and p4_balanced(gl), str(gl))
    owed1 = (c2_agency(c2_liability(), agency) or {})["collected"]
    check("p4_sales_receipt_tax: liability report +8.00 for the agency", near(owed1 - owed0, 8), f"{owed0}->{owed1}")
    rcv = p4_get(f"/sale-receipts/{rc_id}")
    check("p4_sales_receipt_tax: receipt total 108 with tax 8", near(p4_num(rcv, "total"), 108)
          and near(p4_num(rcv, "tax_amount_withheld"), 8), str(rcv)[:200])
    a5_recon("P4 taxed receipt")
    st_v, r_v = a1_call("POST", f"/sale-receipts/{rc_id}/void", {"reason": "P4 invariants"})
    gl_v = p4_gl("SaleReceipt", rc_id)
    owed2 = (c2_agency(c2_liability(), agency) or {})["collected"]
    check("p4_sales_receipt_tax: void puts UF, Sales and tax back", st_v < 400 and near(p4_net(gl_v, {uf_id}), 0)
          and near(p4_net(gl_v, {sales}), 0) and near(p4_net(gl_v, tax_ids), 0) and near(owed2, owed0),
          f"{st_v} {str(r_v)[:120]} owed={owed2}")
    uf_items = a5_unwrap(call("GET", "/ob/undeposited-funds/items", auth=auth))
    check("p4_sales_receipt_tax: voided receipt is gone from Undeposited Funds",
          rc_id not in [i["id"] for i in (uf_items if isinstance(uf_items, list) else [])
                        if i.get("type") == "sale_receipt"], str(uf_items)[:160])
    a5_recon("P4 voided receipt")

    # p4_credit_memo_tax: credit memo 50 + 8% -> A/R -54, liability -4; remaining 54.
    ar_ids = p4_account_ids("accounts-receivable")
    cm = call("POST", "/credit-notes", {"customerId": cust, "creditNoteDate": d, "open": True,
                                        "creditNoteNumber": f"P4-CM-{tag}", "entries": [line(50)]}, auth)
    cm_id = p4_id(cm)
    gl = p4_gl("CreditNote", cm_id)
    owed3 = (c2_agency(c2_liability(), agency) or {})["collected"]
    cmv = p4_get(f"/credit-notes/{cm_id}")
    check("p4_credit_memo_tax: Dr Sales 50, Sales Tax Payable 4 / Cr A/R 54, balanced",
          near(p4_net(gl, ar_ids), -54) and near(p4_net(gl, {sales}), 50) and near(p4_net(gl, tax_ids), 4)
          and p4_balanced(gl), str(gl))
    check("p4_credit_memo_tax: liability report -4.00", near(owed3 - owed2, -4), f"{owed2}->{owed3}")
    check("p4_credit_memo_tax: credits_remaining 54", near(p4_num(cmv, "credits_remaining"), 54), str(cmv)[:200])

    # p4_statement_aging_taxed_credit: invoice 200, the 54 credit memo partly applied (30).
    inv = a4_invoice(cust, 200)
    inv_id = a4_get(inv, "id")
    call("POST", f"/credit-notes/{cm_id}/apply-invoices",
         {"entries": [{"invoiceId": inv_id, "amount": 30}]}, auth)
    cmv = p4_get(f"/credit-notes/{cm_id}")
    ledger_bal = b3_customer_balance(cust, d)
    aging = b3_aging(cust, d)
    stmt = b3_statement(cust, "open_item")
    check("p4_statement_aging_taxed_credit: remaining 24 after applying 30",
          near(p4_num(cmv, "credits_remaining"), 24), str(cmv)[:160])
    check("p4_statement_aging_taxed_credit: customer A/R 146 = aging (invoice 170 - remaining credit 24) = statement",
          near(ledger_bal, 146) and near(aging, ledger_bal) and near(float(stmt["ending_balance"]), ledger_bal)
          and near(float(stmt["reconciliation"]["difference"]), 0),
          f"ledger={ledger_bal} aging={aging} statement={stmt.get('ending_balance')}")
    credit_rows = [x for x in stmt.get("open_items", []) if float(x["open_balance"]) < 0]
    check("p4_statement_aging_taxed_credit: statement shows the credit memo open at -24.00",
          [round(float(x["open_balance"]), 2) for x in credit_rows] == [-24.0], str(credit_rows)[:200])

    # p4_credit_remaining_discounted: credit memo 100 less 10 and vendor credit 100 less 10 -> 90 usable.
    inv2 = a4_invoice(cust, 300)
    inv2_id = a4_get(inv2, "id")
    cmd = call("POST", "/credit-notes", {"customerId": cust, "creditNoteDate": d, "open": True,
                                         "creditNoteNumber": f"P4-CMD-{tag}", "discount": 10, "discountType": "amount",
                                         "entries": [line(100, taxed=False)]}, auth)
    cmd_id = p4_id(cmd)
    ar_row = -p4_net(p4_gl("CreditNote", cmd_id), ar_ids)
    cmdv = p4_get(f"/credit-notes/{cmd_id}")
    check("p4_credit_remaining_discounted: credit memo remaining == A/R row posted (90)",
          near(ar_row, 90) and near(p4_num(cmdv, "credits_remaining"), 90), f"ar={ar_row} {str(cmdv)[:120]}")
    a4_expect_error("p4_credit_remaining_discounted: applying 90.01 refused", "CREDIT_NOTE_HAS_NO_REMAINING_AMOUNT",
                    "POST", f"/credit-notes/{cmd_id}/apply-invoices",
                    {"entries": [{"invoiceId": inv2_id, "amount": 90.01}]})
    a4_expect_error("p4_credit_remaining_discounted: refunding 90.01 refused", "CREDIT_NOTE_HAS_NO_REMAINING_AMOUNT",
                    "POST", f"/credit-notes/{cmd_id}/refunds",
                    {"fromAccountId": bank["id"], "amount": 90.01, "date": d})
    inv2v = call("GET", f"/sale-invoices/{inv2_id}", auth=auth)
    check("p4_credit_remaining_discounted: refused attempts changed nothing",
          near(p4_num(p4_get(f"/credit-notes/{cmd_id}"), "credits_remaining"), 90)
          and near(p4_num(inv2v, "due_amount"), 300), str(inv2v)[:120])
    call("POST", f"/credit-notes/{cmd_id}/apply-invoices", {"entries": [{"invoiceId": inv2_id, "amount": 90}]}, auth)
    check("p4_credit_remaining_discounted: applying 90 works, remaining 0",
          near(p4_num(p4_get(f"/credit-notes/{cmd_id}"), "credits_remaining"), 0))

    ap_ids = p4_account_ids("accounts-payable")
    bill = call("POST", "/bills", {"vendorId": vend_id, "billDate": d, "dueDate": d, "billNumber": f"P4-B-{tag}",
                                   "open": True, "entries": [{"index": 1, "itemId": item_id, "rate": 300,
                                                              "quantity": 1}]}, auth)
    bill_id = p4_id(bill)
    vc = call("POST", "/vendor-credits", {"vendorId": vend_id, "vendorCreditDate": d, "open": True,
                                          "vendorCreditNumber": f"P4-VC-{tag}", "discount": 10,
                                          "discountType": "amount",
                                          "entries": [{"index": 1, "itemId": item_id, "rate": 100, "quantity": 1}]},
              auth)
    vc_id = p4_id(vc)
    ap_row = p4_net(p4_gl("VendorCredit", vc_id), ap_ids)
    vcv = p4_get(f"/vendor-credits/{vc_id}")
    check("p4_credit_remaining_discounted: vendor credit remaining == A/P row posted (90)",
          near(ap_row, 90) and near(p4_num(vcv, "credits_remaining"), 90), f"ap={ap_row} {str(vcv)[:120]}")
    a4_expect_error("p4_credit_remaining_discounted: applying a vendor credit 90.01 refused",
                    "VENDOR_CREDIT_HAS_NO_REMAINING_AMOUNT", "POST", f"/vendor-credits/{vc_id}/apply-to-bills",
                    {"entries": [{"billId": bill_id, "amount": 90.01}]})
    a4_expect_error("p4_credit_remaining_discounted: refunding a vendor credit 90.01 refused",
                    "VENDOR_CREDIT_HAS_NO_CREDITS_REMAINING", "POST", f"/vendor-credits/{vc_id}/refund",
                    {"depositAccountId": bank["id"], "amount": 90.01, "date": d})
    check("p4_credit_remaining_discounted: refused vendor credit attempts changed nothing",
          near(p4_num(p4_get(f"/vendor-credits/{vc_id}"), "credits_remaining"), 90))
    call("POST", f"/vendor-credits/{vc_id}/apply-to-bills", {"entries": [{"billId": bill_id, "amount": 90}]}, auth)
    check("p4_credit_remaining_discounted: applying the vendor credit 90 works, remaining 0",
          near(p4_num(p4_get(f"/vendor-credits/{vc_id}"), "credits_remaining"), 0))

    # A taxed refund (cash basis share) for p4_all_balanced.
    cmr = call("POST", "/credit-notes", {"customerId": cust, "creditNoteDate": d, "open": True,
                                         "creditNoteNumber": f"P4-CMR-{tag}", "entries": [line(25)]}, auth)
    cmr_id = p4_id(cmr)
    refund = call("POST", f"/credit-notes/{cmr_id}/refunds", {"fromAccountId": bank["id"], "amount": 27, "date": d},
                  auth)
    refund_id = p4_id(refund)
    check("p4_credit_memo_tax: full refund of a taxed credit memo (27.00) allowed, remaining 0",
          bool(refund_id) and near(p4_num(p4_get(f"/credit-notes/{cmr_id}"), "credits_remaining"), 0),
          str(refund)[:160])

    # p4_refund_cash_rounding (P4b follow-up): a partial refund of an odd-cent, multi-line taxed credit memo
    # scales each cash-basis row by the refund ratio; rows are whole cents and balance exactly.
    cmo = call("POST", "/credit-notes", {"customerId": cust, "creditNoteDate": d, "open": True,
                                         "creditNoteNumber": f"P4-CMO-{tag}",
                                         "entries": [dict(line(33.33), index=i) for i in (1, 2, 3)]}, auth)
    cmo_id = p4_id(cmo)
    ro = call("POST", f"/credit-notes/{cmo_id}/refunds", {"fromAccountId": bank["id"], "amount": 50, "date": d},
              auth)
    gl_ro = p4_gl("RefundCreditNote", p4_id(ro), "cash") if p4_id(ro) else []
    whole_cents = all(abs(round(v * 100) - v * 100) < 1e-6 for _, dr, cr in gl_ro for v in (dr, cr))
    check("p4_refund_cash_rounding: partial refund of odd-cent taxed lines is whole cents and balanced (cash)",
          bool(gl_ro) and whole_cents and p4_balanced(gl_ro) and near(p4_net(gl_ro, {bank["id"]}), -50),
          str(gl_ro)[:300])

    # p4_tax_period_lock: after filing the quarter, a credit memo and a receipt dated in it are refused.
    call("POST", f"/ob/sales-tax/agencies/{agency}/periods/file", {"period_start": q_start}, auth)
    a4_expect_error("p4_tax_period_lock: sales receipt taxed into a filed period rejected", "SALES_TAX_PERIOD_FILED",
                    "POST", "/sale-receipts", {"customerId": cust, "receiptDate": d, "depositAccountId": uf_id,
                                               "receiptNumber": f"P4-SRL-{tag}", "closed": True,
                                               "entries": [line(10)]})
    a4_expect_error("p4_tax_period_lock: credit memo taxed into a filed period rejected", "SALES_TAX_PERIOD_FILED",
                    "POST", "/credit-notes", {"customerId": cust, "creditNoteDate": d, "open": True,
                                              "creditNoteNumber": f"P4-CML-{tag}", "entries": [line(10)]})
    call("POST", f"/ob/sales-tax/agencies/{agency}/periods/unfile", {"period_start": q_start}, auth)
    # A refund moves the credit memo's tax only in the cash basis (its accrual rows are A/R and bank), so
    # voiding it changes a cash-basis agency's filed liability, not an accrual one's: file as cash to test it.
    call("PUT", f"/ob/sales-tax/agencies/{agency}", {"name": f"P4 Revenue Dept (example) {tag}",
                                                       "filing_frequency": "quarterly", "start_date": f"{year}-01-01",
                                                       "reporting_method": "cash"}, auth)
    call("POST", f"/ob/sales-tax/agencies/{agency}/periods/file", {"period_start": q_start}, auth)
    st_cv, r_cv = a1_call("POST", f"/credit-notes/refunds/{refund_id}/void", {"reason": "P4 lock"})
    check("p4_tax_period_lock: voiding a taxed credit memo refund in a filed cash-basis period rejected",
          st_cv >= 400 and "SALES_TAX_PERIOD_FILED" in json.dumps(r_cv), f"{st_cv} {str(r_cv)[:160]}")
    call("POST", f"/ob/sales-tax/agencies/{agency}/periods/unfile", {"period_start": q_start}, auth)
    # P4b (follow-up): the same void goes through when only an accrual agency filed the period.
    call("PUT", f"/ob/sales-tax/agencies/{agency}", {"name": f"P4 Revenue Dept (example) {tag}",
                                                       "filing_frequency": "quarterly", "start_date": f"{year}-01-01",
                                                       "reporting_method": "accrual"}, auth)
    call("POST", f"/ob/sales-tax/agencies/{agency}/periods/file", {"period_start": q_start}, auth)
    st_av, r_av = a1_call("POST", f"/credit-notes/refunds/{refund_id}/void", {"reason": "P4 lock accrual"})
    check("p4_tax_period_lock: voiding a taxed credit memo refund in a filed accrual-basis period allowed",
          st_av < 400 and near(p4_num(p4_get(f"/credit-notes/{cmr_id}"), "credits_remaining"), 27),
          f"{st_av} {str(r_av)[:160]}")
    call("POST", f"/ob/sales-tax/agencies/{agency}/periods/unfile", {"period_start": q_start}, auth)

    # --- P4b: refund receipts, refund accounts, credits applied with payments ---
    bank_id = bank["id"]
    ar_acct = min(ar_ids)

    # p4_refund_receipt_atomic: refund receipt 100 + 8% from the bank -> customer A/R unchanged,
    # bank -108, Sales -100, tax -8; halves cannot be voided alone; the ob void puts everything back.
    ar_before = b3_customer_balance(cust, d)
    cn_count0 = len(p4_list("/credit-notes", "credit_notes"))
    st_rr, rr = a1_call("POST", "/ob/refund-receipts", {
        "customerId": cust, "creditNoteDate": d, "creditNoteNumber": f"P4-RR-{tag}", "refundAccountId": bank_id,
        "paymentMethod": "check", "checkNumber": "1001", "entries": [line(100)]})
    rr = a5_unwrap(rr) if st_rr < 400 else {}
    rr_cn, rr_rf = a4_get(rr, "credit_note_id"), a4_get(rr, "refund_credit_note_id")
    gl_cn = p4_gl("CreditNote", rr_cn, "accrual") if rr_cn else []
    gl_rf = p4_gl("RefundCreditNote", rr_rf, "accrual") if rr_rf else []
    check("p4_refund_receipt_atomic: refunds the whole total 108 from the bank, both halves balanced",
          st_rr < 400 and near(float(a4_get(rr, "amount") or 0), 108) and near(p4_net(gl_rf, {bank_id}), -108)
          and near(p4_net(gl_cn, {sales}), 100) and near(p4_net(gl_cn, tax_ids), 8)
          and near(p4_net(gl_cn + gl_rf, ar_ids), 0) and p4_balanced(gl_cn) and p4_balanced(gl_rf),
          f"{st_rr} {str(rr)[:160]} cn={gl_cn} rf={gl_rf}")
    check("p4_refund_receipt_atomic: customer A/R unchanged", near(b3_customer_balance(cust, d), ar_before),
          f"{ar_before}->{b3_customer_balance(cust, d)}")
    st_uf, r_uf = a1_call("POST", "/ob/refund-receipts", {
        "customerId": cust, "creditNoteDate": d, "creditNoteNumber": f"P4-RRU-{tag}", "refundAccountId": uf_id,
        "entries": [line(10)]})
    check("p4_refund_receipt_atomic: Refund from = Undeposited Funds refused, no credit memo left behind",
          st_uf >= 400 and "REFUND_ACCOUNT_INVALID" in json.dumps(r_uf)
          and len(p4_list("/credit-notes", "credit_notes")) == cn_count0 + 1, f"{st_uf} {str(r_uf)[:160]}")
    if rr_cn and rr_rf:
        # p4_refund_receipt_one_statement_line (D2, P4c): the statement shows the refund receipt as one
        # "Refund receipt" line (gross 108 both ways, net 0) and neither half on its own.
        rr_stmt = b3_statement(cust, "balance_forward", d)
        st_lines = rr_stmt.get("lines") or []
        rr_lines = [x for x in st_lines if x.get("reference_type") == "RefundReceipt"
                    and str(x.get("reference_id")) == str(a4_get(rr, "id"))]
        halves = [x for x in st_lines if (x.get("reference_type"), str(x.get("reference_id")))
                  in (("CreditNote", str(rr_cn)), ("RefundCreditNote", str(rr_rf)))]
        check("p4_refund_receipt_one_statement_line: one Refund receipt line, net 0, no separate halves",
              len(rr_lines) == 1 and not halves and rr_lines[0].get("type") == "Refund receipt"
              and near(float(rr_lines[0].get("amount") or 0), 0) and near(float(rr_lines[0].get("charge") or 0), 108)
              and near(float(rr_lines[0].get("credit") or 0), 108), f"{rr_lines} halves={halves}")
        rr_end = m72_round2(rr_stmt.get("ending_balance"))
        rr_ag = rr_stmt.get("aging") or {}
        rr_buckets = sum((m72_round2(rr_ag.get(k)) for k in
                          ("current", "days1_to30", "days31_to60", "days61_to90", "days91_plus")), Decimal("0"))
        rr_ledger = m72_round2(b3_customer_balance(cust, d))
        check("p4_refund_receipt_one_statement_line: ending balance == customer balance summary, "
              "aging buckets + unapplied credits == ending balance",
              rr_end == rr_ledger and rr_buckets + m72_round2(rr_ag.get("unapplied_credits")) == rr_end,
              f"ending={rr_end} ledger={rr_ledger} buckets={rr_buckets} aging={rr_ag}")
        st_h1, r_h1 = a1_call("POST", f"/credit-notes/{rr_cn}/void", {"reason": "P4b half"})
        st_h2, r_h2 = a1_call("POST", f"/credit-notes/refunds/{rr_rf}/void", {"reason": "P4b half"})
        check("p4_refund_receipt_atomic: voiding either half on its own is refused",
              st_h1 >= 400 and st_h2 >= 400 and "DOCUMENT_HAS_DEPENDANTS" in json.dumps(r_h1)
              and "DOCUMENT_HAS_DEPENDANTS" in json.dumps(r_h2), f"{st_h1} {st_h2}")
        st_rv, r_rv = a1_call("POST", f"/ob/refund-receipts/{a4_get(rr, 'id')}/void", {"reason": "P4b"})
        gl_all = p4_gl("CreditNote", rr_cn, "accrual") + p4_gl("RefundCreditNote", rr_rf, "accrual")
        check("p4_refund_receipt_atomic: the refund receipt void puts bank, Sales, tax and A/R back",
              st_rv < 400 and near(p4_net(gl_all, {bank_id}), 0) and near(p4_net(gl_all, {sales}), 0)
              and near(p4_net(gl_all, tax_ids), 0) and near(b3_customer_balance(cust, d), ar_before),
              f"{st_rv} {str(r_rv)[:160]}")

    # p4_refund_account_types: refunds into UF, A/R or a fixed asset are refused, a credit card is allowed
    # for a credit memo refund; the A5 UF check holds.
    cmx = p4_id(call("POST", "/credit-notes", {"customerId": cust, "creditNoteDate": d, "open": True,
                                               "creditNoteNumber": f"P4-CMX-{tag}",
                                               "entries": [line(20, taxed=False)]}, auth))
    for label, acct_id in (("Undeposited Funds", uf_id), ("A/R", ar_acct)):
        a4_expect_error(f"p4_refund_account_types: credit memo refund from {label} refused", "REFUND_ACCOUNT_INVALID",
                        "POST", f"/credit-notes/{cmx}/refunds", {"fromAccountId": acct_id, "amount": 5, "date": d})
    vcx = p4_id(call("POST", "/vendor-credits", {"vendorId": vend_id, "vendorCreditDate": d, "open": True,
                                                 "vendorCreditNumber": f"P4-VCX-{tag}",
                                                 "entries": [{"index": 1, "itemId": item_id, "rate": 20,
                                                              "quantity": 1}]}, auth))
    # Upstream already refuses UF and A/R for vendor-credit refunds but allows a fixed asset; the
    # Evenbooks guard is what refuses the fixed asset, so test that case and its error code.
    fixed_id = a3_id(call("POST", "/accounts", {"name": f"P4 Refund Equipment {tag}",
                                                "accountType": "fixed-asset"}, auth))
    a4_expect_error("p4_refund_account_types: vendor credit refund into a fixed asset refused",
                    "REFUND_ACCOUNT_INVALID", "POST", f"/vendor-credits/{vcx}/refund",
                    {"depositAccountId": fixed_id, "amount": 5, "date": d})
    card_id = a3_id(call("POST", "/accounts", {"name": f"P4 Refund Card {tag}",
                                               "accountType": "credit-card"}, auth))
    st_cc, r_cc = a1_call("POST", f"/credit-notes/{cmx}/refunds", {"fromAccountId": card_id, "amount": 5, "date": d})
    check("p4_refund_account_types: credit memo refund from a credit card account allowed",
          st_cc < 400 and near(p4_num(p4_get(f"/credit-notes/{cmx}"), "credits_remaining"), 15),
          f"{st_cc} {str(r_cc)[:160]}")
    a5_recon("P4b refund accounts")

    # p4_receive_payment_with_credits: invoice 108, credit memo 30, payment 78 in one call.
    ar_before = b3_customer_balance(cust, d)
    inv_p = a4_get(a4_invoice(cust, 108), "id")
    cm_p = p4_id(call("POST", "/credit-notes", {"customerId": cust, "creditNoteDate": d, "open": True,
                                                "creditNoteNumber": f"P4-CMP-{tag}",
                                                "entries": [line(30, taxed=False)]}, auth))
    pay_body = lambda amount: {"customerId": cust, "paymentDate": d, "depositAccountId": uf_id, "amount": amount,
                               "entries": [{"invoiceId": inv_p, "paymentAmount": amount}]}
    inv_due = lambda i: p4_num(call("GET", f"/sale-invoices/{i}", auth=auth), "due_amount")
    cm_left = lambda c: p4_num(p4_get(f"/credit-notes/{c}"), "credits_remaining")
    n_pay = lambda: len(p4_list("/payments-received", "payment_receives", "data"))
    pays0 = n_pay()
    bad_bodies = [
        ("over-apply", {"customerId": cust, "payment": pay_body(78),
                        "creditMemos": [{"creditNoteId": cm_p, "entries": [{"invoiceId": inv_p, "amount": 30.01}]}]}),
        ("duplicate credit", {"customerId": cust, "payment": None,
                              "creditMemos": [{"creditNoteId": cm_p, "entries": [{"invoiceId": inv_p, "amount": 1}]},
                                              {"creditNoteId": cm_p, "entries": [{"invoiceId": inv_p, "amount": 1}]}]}),
        ("split above due", {"customerId": cust, "payment": pay_body(80),
                             "creditMemos": [{"creditNoteId": cm_p, "entries": [{"invoiceId": inv_p, "amount": 30}]}]}),
    ]
    for label, b in bad_bodies:
        st_b, r_b = a1_call("POST", "/ob/receive-payment", b)
        check(f"p4_receive_payment_with_credits: {label} body refused and changes nothing",
              st_b >= 400 and n_pay() == pays0 and near(cm_left(cm_p), 30) and near(inv_due(inv_p), 108),
              f"{st_b} {str(r_b)[:160]}")
    st_rp, r_rp = a1_call("POST", "/ob/receive-payment", {
        "customerId": cust, "payment": pay_body(78),
        "creditMemos": [{"creditNoteId": cm_p, "entries": [{"invoiceId": inv_p, "amount": 30}]}]})
    pid = a4_get(a5_unwrap(r_rp), "payment_received_id") if st_rp < 400 else None
    gl_p = p4_gl("PaymentReceive", pid, "accrual") if pid else []
    check("p4_receive_payment_with_credits: invoice due 0, credit remaining 0, UF +78, customer A/R unchanged",
          st_rp < 400 and near(inv_due(inv_p), 0) and near(cm_left(cm_p), 0) and near(p4_net(gl_p, {uf_id}), 78)
          and p4_balanced(gl_p) and near(b3_customer_balance(cust, d), ar_before),
          f"{st_rp} {str(r_rp)[:160]} gl={gl_p}")
    a5_recon("P4b receive payment with credits")

    # p4_credit_apply_double_submit: the same body twice in parallel with one key -> applied once.
    import threading
    inv_k = a4_get(a4_invoice(cust, 108), "id")
    cm_k = p4_id(call("POST", "/credit-notes", {"customerId": cust, "creditNoteDate": d, "open": True,
                                                "creditNoteNumber": f"P4-CMK-{tag}",
                                                "entries": [line(30, taxed=False)]}, auth))
    key = f"p4b-{tag}-{secrets.token_hex(4)}"
    kbody = {"customerId": cust, "payment": {**pay_body(78), "entries": [{"invoiceId": inv_k, "paymentAmount": 78}]},
             "creditMemos": [{"creditNoteId": cm_k, "entries": [{"invoiceId": inv_k, "amount": 30}]}]}
    pays1 = n_pay()
    outs = [None, None]

    def p4_send(i):
        outs[i] = a1_call("POST", "/ob/receive-payment", kbody, {"Idempotency-Key": key})

    threads = [threading.Thread(target=p4_send, args=(i,)) for i in range(2)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    check("p4_credit_apply_double_submit: one key sent twice in parallel applies the credit once, one payment",
          any(o and o[0] < 400 for o in outs) and n_pay() == pays1 + 1 and near(cm_left(cm_k), 0)
          and near(inv_due(inv_k), 0), f"{[o and o[0] for o in outs]} payments {pays1}->{n_pay()}")

    # p4_pay_bills_with_credits: bill 200, vendor credit 50 + payment 150 in one call; refund 20 into the bank.
    bill_p = p4_id(call("POST", "/bills", {"vendorId": vend_id, "billDate": d, "dueDate": d,
                                           "billNumber": f"P4-BP-{tag}", "open": True,
                                           "entries": [{"index": 1, "itemId": item_id, "rate": 200,
                                                        "quantity": 1}]}, auth))
    vc_p = p4_id(call("POST", "/vendor-credits", {"vendorId": vend_id, "vendorCreditDate": d, "open": True,
                                                  "vendorCreditNumber": f"P4-VCP-{tag}",
                                                  "entries": [{"index": 1, "itemId": item_id, "rate": 70,
                                                               "quantity": 1}]}, auth))
    st_pb, r_pb = a1_call("POST", "/ob/pay-bills", {
        "payments": [{"vendorId": vend_id, "paymentAccountId": bank_id, "paymentDate": d, "amount": 150,
                      "entries": [{"billId": bill_p, "paymentAmount": 150}]}],
        "vendorCredits": [{"vendorCreditId": vc_p, "entries": [{"billId": bill_p, "amount": 50}]}]})
    bill_due = p4_num(call("GET", f"/bills/{bill_p}", auth=auth), "due_amount")
    bp_ids = a4_get(a5_unwrap(r_pb), "bill_payment_ids") if st_pb < 400 else []
    gl_bp = p4_gl("BillPayment", bp_ids[0], "accrual") if bp_ids else []
    check("p4_pay_bills_with_credits: bill due 0 after credit 50 + payment 150; payment Dr A/P 150 / Cr bank",
          st_pb < 400 and near(bill_due, 0) and near(p4_net(gl_bp, ap_ids), 150)
          and near(p4_net(gl_bp, {bank_id}), -150) and p4_balanced(gl_bp), f"{st_pb} {str(r_pb)[:160]}")
    rvf = call("POST", f"/vendor-credits/{vc_p}/refund", {"depositAccountId": bank_id, "amount": 20, "date": d}, auth)
    gl_rvf = p4_gl("RefundVendorCredit", p4_id(rvf), "accrual") if p4_id(rvf) else []
    check("p4_pay_bills_with_credits: vendor credit refund 20 into the bank is Dr bank / Cr A/P, balanced",
          near(p4_net(gl_rvf, {bank_id}), 20) and near(p4_net(gl_rvf, ap_ids), -20) and p4_balanced(gl_rvf),
          str(gl_rvf))

    # p4_all_balanced: every receipt, credit memo, vendor credit and refund balances, voided ones included.
    unbalanced = []
    for x in p4_list("/sale-receipts", "sales_receipts", "data"):
        if not p4_balanced(p4_gl("SaleReceipt", x["id"])):
            unbalanced.append(("SaleReceipt", x["id"]))
    for x in p4_list("/credit-notes", "credit_notes"):
        if not p4_balanced(p4_gl("CreditNote", x["id"])):
            unbalanced.append(("CreditNote", x["id"]))
        # Refunds post accrual and cash-basis rows under one reference: each basis must balance on its own.
        for r in a6_list(call("GET", f"/credit-notes/{x['id']}/refunds", auth=auth), "data"):
            if not all(p4_balanced(p4_gl("RefundCreditNote", r["id"], b)) for b in ("accrual", "cash")):
                unbalanced.append(("RefundCreditNote", r["id"]))
    for x in p4_list("/vendor-credits", "vendor_credits"):
        if not p4_balanced(p4_gl("VendorCredit", x["id"])):
            unbalanced.append(("VendorCredit", x["id"]))
        for r in a6_list(call("GET", f"/vendor-credits/{x['id']}/refund", auth=auth), "data"):
            if not all(p4_balanced(p4_gl("RefundVendorCredit", r["id"], b)) for b in ("accrual", "cash")):
                unbalanced.append(("RefundVendorCredit", r["id"]))
    check("p4_all_balanced: debits == credits per receipt, credit memo, vendor credit and refund",
          not unbalanced, str(unbalanced)[:300])
    tb = call("GET", "/reports/trial-balance-sheet" + q, auth=auth)["data"]["total"]
    check("p4 trial balance balances", near(tb["debit"], tb["credit"]), f"debit={tb['debit']} credit={tb['credit']}")
    p4_never_over_used("after P4 checks")


p4_checks()
# --- end P4 ---


# --- M8 P2 --- Money movement: credit card credits, guarded transfers and pay-down -------------------------------
# docs/evenbooks/design/m8-p2-money-movement.md, section 4. Adds documents only, so earlier totals are untouched.
def p2_tb_ok():
    debit, credit = m73b_tb()
    return near(debit, credit)


def p2_checks():
    tag = secrets.token_hex(3)
    checking = bank["id"]
    savings = a3_id(call("POST", "/accounts", {"name": f"P2 Savings {tag}", "accountType": "bank"}, auth))
    card = a3_id(call("POST", "/accounts", {"name": f"P2 Card {tag}", "accountType": "credit-card"}, auth))
    supplies = a3_id(call("POST", "/accounts", {"name": f"P2 Supplies {tag}", "accountType": "expense"}, auth))
    travel = a3_id(call("POST", "/accounts", {"name": f"P2 Travel {tag}", "accountType": "expense"}, auth))

    # p2_transfer_balances: 500 checking -> savings via ob/transfers; void restores; DELETE refused.
    chk0, sav0 = a5_balance(checking), a5_balance(savings)
    tr = call("POST", "/ob/transfers", {"date": d, "fromAccountId": checking, "toAccountId": savings,
                                        "amount": 500, "memo": "P2 transfer"}, auth)
    tr_id = a3_id(tr)
    legs = m7d_legs("CashflowTransaction", tr_id)
    check("p2_transfer_balances: Cr checking 500 / Dr savings 500, balanced, TB ties",
          m7d_balanced(legs) and near(sum(l[1] for l in legs), 500)
          and (savings, 500.0, 0.0) in legs and (checking, 0.0, 500.0) in legs
          and near(a5_balance(checking), chk0 - 500) and near(a5_balance(savings), sav0 + 500) and p2_tb_ok(),
          f"legs={legs} chk={a5_balance(checking) - chk0} sav={a5_balance(savings) - sav0}")
    a4_expect_error("p2_transfer_delete_refused: posted transfer cannot be hard-deleted",
                    "POSTED_DOCUMENT_CANNOT_BE_DELETED", "DELETE", f"/banking/transactions/{tr_id}")
    call("POST", f"/banking/transactions/{tr_id}/void", {"reason": "p2 invariants"}, auth)
    st, kept = a6_call("GET", f"/banking/transactions/{tr_id}")
    legs = m7d_legs("CashflowTransaction", tr_id)
    check("p2_transfer_void_restores: both balances back, record kept, original + reversal net to zero",
          near(a5_balance(checking), chk0) and near(a5_balance(savings), sav0) and st == 200
          and m7d_balanced(legs) and len(legs) >= 4 and p2_tb_ok(),
          f"chk={a5_balance(checking) - chk0} sav={a5_balance(savings) - sav0} get={st} legs={len(legs)}")

    # p2_transfer_guard: from = to, bad amounts, non-money accounts, wrong pay-down, all refused, nothing posted.
    tb0 = m73b_tb()
    base = {"date": d, "fromAccountId": checking, "toAccountId": savings, "amount": 10}
    refused = []
    for body, code in (({**base, "toAccountId": checking}, "TRANSFER_SAME_ACCOUNT"),
                       ({**base, "amount": 0}, "TRANSFER_AMOUNT_INVALID"),
                       ({**base, "amount": -1}, "TRANSFER_AMOUNT_INVALID"),
                       ({**base, "amount": 10.005}, None),
                       ({**base, "fromAccountId": supplies}, "TRANSFER_FROM_ACCOUNT_INVALID"),
                       ({**base, "toAccountId": supplies}, "TRANSFER_TO_ACCOUNT_INVALID"),
                       ({**base, "kind": "pay_down_credit_card"}, "TRANSFER_TO_ACCOUNT_INVALID"),
                       ({**base, "kind": "pay_down_credit_card", "fromAccountId": card, "toAccountId": card},
                        "TRANSFER_FROM_ACCOUNT_INVALID")):
        st, res = a6_call("POST", "/ob/transfers", body)
        refused.append(st == 400 and (code is None or m7e_err(res) == code))
    check("p2_transfer_guard: from=to, non-positive/sub-cent amounts, non-money accounts, wrong pay-down -> 400",
          all(refused) and m73b_tb() == tb0, f"{refused} tb={m73b_tb()} was {tb0}")

    # p2_pay_down_balances: 300 checking -> card; both fall by 300.
    chk0, card0 = a5_balance(checking), a5_balance(card)
    pd = call("POST", "/ob/transfers", {"kind": "pay_down_credit_card", "date": d, "fromAccountId": checking,
                                        "toAccountId": card, "amount": 300}, auth)
    pd_id = a3_id(pd)
    legs = m7d_legs("CashflowTransaction", pd_id)
    check("p2_pay_down_balances: card liability -300, checking -300, balanced",
          m7d_balanced(legs) and near(a5_balance(checking), chk0 - 300) and near(a5_balance(card), card0 - 300)
          and p2_tb_ok(), f"chk={a5_balance(checking) - chk0} card={a5_balance(card) - card0}")
    call("POST", f"/banking/transactions/{pd_id}/void", {"reason": "p2 invariants"}, auth)
    check("p2_pay_down_void_restores", near(a5_balance(checking), chk0) and near(a5_balance(card), card0))

    # p2_card_credit_balances: 80 (50 + 30) on the card, vendor payee on every row.
    card0, sup0, trv0 = a5_balance(card), a5_balance(supplies), a5_balance(travel)
    cc = a5_unwrap(call("POST", "/ob/credit-card-credits", {
        "cardAccountId": card, "payeeId": vend_id, "creditDate": d, "referenceNo": f"P2-CC-{tag}",
        "lines": [{"accountId": supplies, "amount": 50, "description": "Returned tent"},
                  {"accountId": travel, "amount": 30}]}, auth))
    cc_id = a4_get(cc, "id")
    rows = call("GET", f"/reports/transactions-by-reference?referenceType=CreditCardCredit&referenceId={cc_id}",
                auth=auth).get("transactions", [])
    legs = [(r.get("account_id"), m7_amt(r.get("debit")), m7_amt(r.get("credit"))) for r in rows]
    payees = {r.get("contact_id") for r in rows}
    check("p2_card_credit_balances: Dr card 80 / Cr 50 + 30, payee on every row, balances move, TB ties",
          near(float(a4_get(cc, "total")), 80) and m7d_balanced(legs) and len(legs) == 3
          and (card, 80.0, 0.0) in legs and (supplies, 0.0, 50.0) in legs and (travel, 0.0, 30.0) in legs
          and payees == {vend_id} and near(a5_balance(card), card0 - 80) and near(a5_balance(supplies), sup0 - 50)
          and near(a5_balance(travel), trv0 - 30) and p2_tb_ok(),
          f"total={a4_get(cc, 'total')} legs={legs} payees={payees}")

    # p2_card_credit_void_nets_zero: void reverses the stored rows; DELETE hides it, ledger keeps both.
    v = a5_unwrap(call("POST", f"/ob/credit-card-credits/{cc_id}/void", {"reason": "p2 invariants"}, auth))
    legs = m7d_legs("CreditCardCredit", cc_id)
    check("p2_card_credit_void_nets_zero: voided, 6 rows netting to zero per account, balances restored",
          a4_get(v, "status") == "voided" and len(legs) == 6 and m7d_balanced(legs)
          and all(near(sum(l[1] - l[2] for l in legs if l[0] == a), 0) for a in (card, supplies, travel))
          and near(a5_balance(card), card0) and near(a5_balance(supplies), sup0) and near(a5_balance(travel), trv0),
          f"status={a4_get(v, 'status')} legs={legs}")
    a4_expect_error("p2_card_credit_void_twice_refused", "CARD_CREDIT_ALREADY_VOIDED", "POST",
                    f"/ob/credit-card-credits/{cc_id}/void", {})
    call("DELETE", f"/ob/credit-card-credits/{cc_id}", auth=auth)
    st, _ = a6_call("GET", f"/ob/credit-card-credits/{cc_id}")
    listed = call("GET", "/ob/credit-card-credits?page=1&page_size=200", auth=auth)["credits"]
    check("p2_card_credit_delete_hides_keeps_ledger: 404, not listed, original + reversal kept",
          st == 404 and all(a4_get(x, "id") != cc_id for x in listed)
          and len(m7d_legs("CreditCardCredit", cc_id)) == 6, f"get={st}")

    # p2_card_credit_errors: total 0, non-card account, card as a line -> 400 and nothing posted.
    tb0 = m73b_tb()
    ok = []
    for body, code in (
            ({"cardAccountId": card, "creditDate": d, "lines": [{"accountId": supplies, "amount": 10},
                                                                {"accountId": travel, "amount": -10}]},
             "CARD_CREDIT_TOTAL_NOT_POSITIVE"),
            ({"cardAccountId": checking, "creditDate": d, "lines": [{"accountId": supplies, "amount": 10}]},
             "CARD_CREDIT_ACCOUNT_INVALID"),
            ({"cardAccountId": card, "creditDate": d, "lines": [{"accountId": card, "amount": 10}]},
             "CARD_CREDIT_LINE_ACCOUNT_INVALID"),
            ({"cardAccountId": card, "creditDate": d, "payeeId": cust_id,
              "lines": [{"accountId": supplies, "amount": 10}]}, "CARD_CREDIT_PAYEE_INVALID")):
        st, res = a6_call("POST", "/ob/credit-card-credits", body)
        ok.append(st == 400 and m7e_err(res) == code)
    check("p2_card_credit_errors: zero total, non-card account, card as line, customer payee -> 400, nothing posted",
          all(ok) and m73b_tb() == tb0, str(ok))

    bs = call("GET", "/reports/balance-sheet" + q, auth=auth)["data"]
    check("p2 trial balance and balance sheet balance at end",
          p2_tb_ok() and near(row_total(bs, "ASSETS"), row_total(bs, "LIABILITY_EQUITY")))


p2_checks()
# --- end M8 P2 ---


# ---- Ops M8 P6 find and fix transactions (design/m8-p6-find-fix.md) ----
# Editing a received payment (amount, invoices applied) and a bill payment re-states the open balances and the
# ledger; voiding puts every applied amount back and reverses the ledger; posted payments are never hard-deleted.


def p6_due(path, doc_id):
    return float(a4_get(call("GET", f"{path}/{doc_id}", auth=auth), "due_amount") or 0)


def p6_err(res):
    errs = (res or {}).get("errors") or [{}]
    return errs[0].get("type") or str(res)[:160]


def p6_balanced(label):
    dr, cr = m73b_tb()
    check(f"P6 trial balance balances ({label})", near(dr, cr), f"debit={dr} credit={cr}")


def p6_checks():
    accts = call("GET", "/accounts?structure=flat", auth=auth)
    accts = accts.get("accounts", accts.get("data", accts))
    ar_acct = next(a["id"] for a in accts if a.get("account_type") == "accounts-receivable")
    ap_acct = next(a["id"] for a in accts if a.get("account_type") == "accounts-payable")
    bank_id = bank["id"]

    # Received payment: 100.00 paying INV-A 60.00 and INV-B 40.00, then edited, then voided.
    c = call("POST", "/customers", {"customerType": "business", "displayName": "Fern Hollow Florist",
                                    "currencyCode": "USD"}, auth)
    c = c.get("id") or c.get("data", {}).get("id")
    ar0, bank0 = a5_balance(ar_acct), a5_balance(bank_id)
    inv_a = a4_get(a4_invoice(c, 150), "id")
    inv_b = a4_get(a4_invoice(c, 40), "id")
    st, pay = a6_call("POST", "/payments-received", {
        "customerId": c, "paymentDate": d, "depositAccountId": bank_id, "amount": 100,
        "entries": [{"invoiceId": inv_a, "paymentAmount": 60}, {"invoiceId": inv_b, "paymentAmount": 40}]})
    pay_id = a4_get(pay, "id") or a4_get(a4_get(pay, "data") or {}, "id")
    check("P6 payment applied: invoice dues 90.00 / 0.00, A/R +90.00, bank +100.00",
          st in (200, 201) and near(p6_due("/sale-invoices", inv_a), 90) and near(p6_due("/sale-invoices", inv_b), 0)
          and near(a5_balance(ar_acct) - ar0, 90) and near(a5_balance(bank_id) - bank0, 100),
          f"st={st} due={p6_due('/sale-invoices', inv_a)}/{p6_due('/sale-invoices', inv_b)} "
          f"ar={a5_balance(ar_acct) - ar0} bank={a5_balance(bank_id) - bank0}")
    p6_balanced("payment created")

    # Edit: amount 70.00, all on INV-A (INV-B un-ticked).
    st, res = a6_call("PUT", f"/payments-received/{pay_id}", {
        "customerId": c, "paymentDate": d, "depositAccountId": bank_id, "amount": 70,
        "entries": [{"invoiceId": inv_a, "paymentAmount": 70}]})
    check("P6 payment edit re-applies: invoice dues 80.00 / 40.00, A/R +120.00, bank +70.00",
          st == 200 and near(p6_due("/sale-invoices", inv_a), 80) and near(p6_due("/sale-invoices", inv_b), 40)
          and near(a5_balance(ar_acct) - ar0, 120) and near(a5_balance(bank_id) - bank0, 70),
          f"st={st} {p6_err(res) if st != 200 else ''} due={p6_due('/sale-invoices', inv_a)}/"
          f"{p6_due('/sale-invoices', inv_b)} ar={a5_balance(ar_acct) - ar0} bank={a5_balance(bank_id) - bank0}")
    p6_balanced("payment edited")

    # Overpaying an invoice on edit is refused (open balance includes this payment's 70.00 -> 150.00 max).
    st, res = a6_call("PUT", f"/payments-received/{pay_id}", {
        "customerId": c, "paymentDate": d, "depositAccountId": bank_id, "amount": 151,
        "entries": [{"invoiceId": inv_a, "paymentAmount": 151}]})
    check("P6 payment edit above the invoice's open balance is refused and changes nothing",
          st >= 400 and near(p6_due("/sale-invoices", inv_a), 80), f"st={st} {p6_err(res)}")

    # Hard delete of the posted payment is refused; void reverses it.
    st, res = a6_call("DELETE", f"/payments-received/{pay_id}")
    check("P6 posted payment can't be hard-deleted", st >= 400 and p6_err(res) == "POSTED_DOCUMENT_CANNOT_BE_DELETED",
          f"st={st} {p6_err(res)}")
    st, res = a6_call("POST", f"/payments-received/{pay_id}/void", {"reason": "P6 invariants"})
    check("P6 payment void: invoices back to 150.00 / 40.00, A/R +190.00, bank +0.00",
          st == 200 and near(p6_due("/sale-invoices", inv_a), 150) and near(p6_due("/sale-invoices", inv_b), 40)
          and near(a5_balance(ar_acct) - ar0, 190) and near(a5_balance(bank_id) - bank0, 0),
          f"st={st} {p6_err(res) if st != 200 else ''} ar={a5_balance(ar_acct) - ar0} "
          f"bank={a5_balance(bank_id) - bank0}")
    p6_balanced("payment voided")
    st, res = a6_call("PUT", f"/payments-received/{pay_id}", {
        "customerId": c, "paymentDate": d, "depositAccountId": bank_id, "amount": 10,
        "entries": [{"invoiceId": inv_a, "paymentAmount": 10}]})
    check("P6 a voided payment can't be edited", st >= 400 and near(p6_due("/sale-invoices", inv_a), 150),
          f"st={st} {p6_err(res)}")

    # Bill payment: 120.00 on a 200.00 bill, edited to 75.50, then voided.
    v = call("POST", "/vendors", {"displayName": "Quarry Road Paper", "currencyCode": "USD"}, auth)
    v = v.get("id") or v.get("data", {}).get("id")
    ap0, bank1 = a5_balance(ap_acct), a5_balance(bank_id)
    bill = call("POST", "/bills", {"vendorId": v, "billDate": d, "dueDate": d, "billNumber": "P6-B-1", "open": True,
                                   "entries": [{"index": 1, "itemId": item_id, "rate": 200, "quantity": 1}]}, auth)
    bill_id = bill.get("id") or bill.get("data", {}).get("id")
    st, bp = a6_call("POST", "/bill-payments", {
        "vendorId": v, "paymentAccountId": bank_id, "paymentDate": d, "amount": 120,
        "entries": [{"billId": bill_id, "paymentAmount": 120}]})
    bp_id = a4_get(bp, "id") or a4_get(a4_get(bp, "data") or {}, "id")
    check("P6 bill payment: bill due 80.00, A/P +80.00, bank -120.00",
          st in (200, 201) and near(p6_due("/bills", bill_id), 80) and near(a5_balance(ap_acct) - ap0, 80)
          and near(a5_balance(bank_id) - bank1, -120),
          f"st={st} due={p6_due('/bills', bill_id)} ap={a5_balance(ap_acct) - ap0} bank={a5_balance(bank_id) - bank1}")
    st, res = a6_call("PUT", f"/bill-payments/{bp_id}", {
        "vendorId": v, "paymentAccountId": bank_id, "paymentDate": d, "amount": 75.5,
        "entries": [{"billId": bill_id, "paymentAmount": 75.5}]})
    check("P6 bill payment edit: bill due 124.50, A/P +124.50, bank -75.50",
          st == 200 and near(p6_due("/bills", bill_id), 124.5) and near(a5_balance(ap_acct) - ap0, 124.5)
          and near(a5_balance(bank_id) - bank1, -75.5),
          f"st={st} {p6_err(res) if st != 200 else ''} due={p6_due('/bills', bill_id)} "
          f"ap={a5_balance(ap_acct) - ap0} bank={a5_balance(bank_id) - bank1}")
    p6_balanced("bill payment edited")
    st, res = a6_call("DELETE", f"/bill-payments/{bp_id}")
    check("P6 posted bill payment can't be hard-deleted",
          st >= 400 and p6_err(res) == "POSTED_DOCUMENT_CANNOT_BE_DELETED", f"st={st} {p6_err(res)}")
    st, res = a6_call("POST", f"/bill-payments/{bp_id}/void", {"reason": "P6 invariants"})
    check("P6 bill payment void: bill due 200.00, A/P +200.00, bank +0.00",
          st == 200 and near(p6_due("/bills", bill_id), 200) and near(a5_balance(ap_acct) - ap0, 200)
          and near(a5_balance(bank_id) - bank1, 0),
          f"st={st} {p6_err(res) if st != 200 else ''} due={p6_due('/bills', bill_id)} "
          f"ap={a5_balance(ap_acct) - ap0} bank={a5_balance(bank_id) - bank1}")
    p6_balanced("bill payment voided")

    # Global search finds the voided payment's invoice by number and the bill by amount.
    inv_no = a4_get(call("GET", f"/sale-invoices/{inv_a}", auth=auth), "invoice_no")
    st, res = a6_call("GET", f"/search?q={urllib.parse.quote(str(inv_no))}&types=invoice")
    ids = [r.get("id") for r in (res.get("results") or [])]
    check("P6 search finds an invoice by number", st == 200 and inv_a in ids, f"st={st} q={inv_no} ids={ids}")
    st, res = a6_call("GET", "/search?q=200.00&types=bill&limit=50")
    ids = [r.get("id") for r in (res.get("results") or [])]
    check("P6 search finds a bill by amount", st == 200 and bill_id in ids, f"st={st} ids={ids[:10]}")


p6_checks()
# ---- end Ops M8 P6 ----

# ==== Ops M8 P7 register and attachments (design/m8-p7-register-attachments.md) ====
# The register is the ob transaction report for one account: its ending balance must equal the account balance and the
# trial balance, and beginning balance + lines must equal the ending balance for a dated range. Attachments upload to
# the engine, link through a transaction's DTO or `ob/attachments/link` (contacts), list, download, unlink and delete,
# and never touch the ledger. Upload checks are skipped when the stack has no file storage (status configured=false).

P7_OPEN_END = "2099-12-31"


def p7_register(account_id, from_date=None, to_date=P7_OPEN_END):
    path = (f"/ob/reports/transactions?accountIds={account_id}&includeSubaccounts=false&openingBalance=true"
            f"&groupBy=account&layout=lines&basis=accrual&toDate={to_date}")
    if from_date:
        path += f"&fromDate={from_date}"
    res = call("GET", path, auth=auth)
    lines, beginning, ending = [], 0.0, None
    for sec in res.get("rows", []):
        for r in sec.get("children") or []:
            cells = r.get("cells", {})
            if str(r.get("id", "")).endswith("_opening"):
                beginning = float(cells.get("balance") or 0)
            elif r.get("row_type", r.get("rowType")) == "data":
                lines.append((float(cells.get("amount") or 0), float(cells.get("balance") or 0), r.get("link")))
            elif r.get("row_type", r.get("rowType")) == "total":
                ending = float(cells.get("amount") or 0)
    return {"beginning": beginning, "ending": beginning if ending is None else ending, "lines": lines}


def p7_tb_net(account_id):
    """Debit minus credit of the account in an all-dates trial balance."""
    tb = call("GET", f"/reports/trial-balance-sheet?fromDate=1900-01-01&toDate={P7_OPEN_END}", auth=auth)["data"]

    def find(nodes):
        for n in nodes or []:
            if n.get("id") == account_id:
                return n
            hit = find(n.get("children"))
            if hit:
                return hit
        return None
    node = find(tb.get("accounts") or tb.get("data") or [])
    if not node:
        return 0.0
    return float(a4_get(node, "debit") or 0) - float(a4_get(node, "credit") or 0)


def p7_running_ok(reg):
    bal = reg["beginning"]
    for amount, balance, _ in reg["lines"]:
        bal += amount
        if not near(bal, balance):
            return False
    return near(bal, reg["ending"])


def p7_register_checks(label, account_id, credit_normal):
    reg = p7_register(account_id)
    bal = a5_balance(account_id)
    tb = p7_tb_net(account_id) * (-1 if credit_normal else 1)
    check(f"P7 register {label}: ending balance == account balance == trial balance",
          near(reg["ending"], bal) and near(reg["ending"], tb),
          f"register={reg['ending']} account={bal} tb={tb} lines={len(reg['lines'])}")
    check(f"P7 register {label}: running balance adds up line by line", p7_running_ok(reg) and len(reg["lines"]) > 0,
          f"lines={len(reg['lines'])}")
    dated = p7_register(account_id, from_date=d)
    before = p7_register(account_id, to_date=a4_add_days(d, -1))
    check(f"P7 register {label}: dated range beginning == ending before it, beginning + lines == ending",
          near(dated["beginning"], before["ending"]) and p7_running_ok(dated) and near(dated["ending"], reg["ending"]),
          f"beginning={dated['beginning']} before={before['ending']} ending={dated['ending']}")


def p7_multipart(path, name, content, ctype="text/plain"):
    boundary = "----p7" + secrets.token_hex(8)
    body = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n"
            f"Content-Type: {ctype}\r\n\r\n").encode() + content + f"\r\n--{boundary}--\r\n".encode()
    req = urllib.request.Request(API + path, method="POST", data=body, headers={
        "content-type": f"multipart/form-data; boundary={boundary}", "accept": "application/json",
        "authorization": f"Bearer {auth['token']}", "organization-id": str(auth["org"])})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, json.loads(r.read().decode() or "{}")
    except urllib.error.HTTPError as e:
        return e.code, {"raw": e.read().decode()[:300]}


def p7_download(key):
    req = urllib.request.Request(API + "/ob/attachments/file?" + urllib.parse.urlencode({"key": key}), headers={
        "authorization": f"Bearer {auth['token']}", "organization-id": str(auth["org"])})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, r.read(), r.headers.get("Content-Disposition", "")
    except urllib.error.HTTPError as e:
        return e.code, b"", ""


def p7_detail(path):
    obj = call("GET", path, auth=auth)
    return obj.get("data", obj) if isinstance(obj, dict) and isinstance(obj.get("data"), dict) else obj


def p7_keys(path):
    obj = p7_detail(path)
    return sorted(a["key"] for a in (obj.get("attachments") or []))


def p7_edit_keeps_links(tag, exp_id, k1, k2):
    """An unrelated edit (memo/note) sent the way the web forms send it, `attachments` included, keeps the file."""
    def f(row, camel, snake):  # detail GETs answer snake_case on the wire
        return row.get(camel, row.get(snake))

    exp = p7_detail(f"/expenses/{exp_id}")
    cats = [{"id": c.get("id"), "index": c.get("index") or i + 1,
             "expenseAccountId": f(c, "expenseAccountId", "expense_account_id"), "amount": c.get("amount")}
            for i, c in enumerate(exp.get("categories") or [])]
    st, res = a6_call("PUT", f"/expenses/{exp_id}", {
        "referenceNo": f"P7-EXP-{tag}", "paymentDate": d, "paymentAccountId": bank["id"],
        "description": f"P7 memo edit {tag}", "publish": True, "categories": cats, "attachments": [{"key": k1}]})
    check("P7 memo-only edit of an attached expense (web body, attachments sent) keeps the file linked",
          st == 200 and p7_keys(f"/expenses/{exp_id}") == [k1] and k1 in p7_listed("Expense", exp_id),
          f"{st} {str(res)[:120]} keys={p7_keys(f'/expenses/{exp_id}')}")
    st, bill = a6_call("POST", "/bills", {"vendorId": vend_id, "billDate": d, "dueDate": d, "billNumber": f"P7-B-{tag}",
                                          "open": True, "attachments": [{"key": k2}],
                                          "entries": [{"index": 1, "costAccountId": acct("Rent"), "quantity": 1,
                                                       "rate": 15, "description": f"P7 rent {tag}"}]})
    bill_id = (bill.get("id") or (bill.get("data") or {}).get("id")) if isinstance(bill, dict) else None
    if st not in (200, 201) or not bill_id:
        check("P7 note-only edit of an attached bill (web body, attachments sent) keeps the file linked", False,
              f"POST /bills -> {st} {str(bill)[:160]}")
        return
    entries = []
    for i, e in enumerate(p7_detail(f"/bills/{bill_id}").get("entries") or []):
        row = {"id": e.get("id"), "index": e.get("index") or i + 1, "quantity": e.get("quantity") or 1,
               "rate": e.get("rate"), "description": e.get("description") or f"P7 rent {tag}"}
        item_id = f(e, "itemId", "item_id")
        if item_id:
            row["itemId"] = item_id
        else:
            row["costAccountId"] = f(e, "costAccountId", "cost_account_id")
        entries.append(row)
    st, res = a6_call("PUT", f"/bills/{bill_id}", {
        "vendorId": vend_id, "billDate": d, "dueDate": d, "billNumber": f"P7-B-{tag}", "note": f"P7 note edit {tag}",
        "open": True, "entries": entries, "attachments": [{"key": k2}]})
    check("P7 note-only edit of an attached bill (web body, attachments sent) keeps the file linked",
          st == 200 and p7_keys(f"/bills/{bill_id}") == [k2] and k2 in p7_listed("Bill", bill_id),
          f"{st} {str(res)[:120]} keys={p7_keys(f'/bills/{bill_id}')}")


def p7_listed(model_ref=None, model_id=None):
    path = "/ob/attachments" + (f"?modelRef={model_ref}&modelId={model_id}" if model_ref else "")
    return {a["key"]: a for a in call("GET", path, auth=auth).get("data", [])}


def p7_attachment_checks():
    st, status = a6_call("GET", "/ob/attachments/status")
    check("P7 attachments status endpoint answers", st == 200 and isinstance(status.get("configured"), bool), str(status))
    if not status.get("configured"):
        print("[SKIP] P7 attachment upload checks: file storage (S3/Garage) is not configured on this stack")
        return
    tag = secrets.token_hex(3)
    st1, up1 = p7_multipart("/attachments", f"p7 receipt {tag}.txt", b"P7 receipt bytes " + tag.encode())
    st2, up2 = p7_multipart("/attachments", f"p7 contract {tag}.txt", b"P7 contract " + tag.encode())
    k1, k2 = (up1.get("data") or {}).get("key"), (up2.get("data") or {}).get("key")
    check("P7 upload: two files stored, keys returned", st1 == 200 and st2 == 200 and bool(k1) and bool(k2),
          f"{st1} {st2} {str(up1)[:120]}")
    if not (k1 and k2):
        return
    bank0, tb0 = a5_balance(bank["id"]), m73b_tb()
    exp = call("POST", "/expenses", {"referenceNo": f"P7-EXP-{tag}", "paymentDate": d, "paymentAccountId": bank["id"],
                                     "publish": True, "attachments": [{"key": k1}],
                                     "categories": [{"index": 1, "expenseAccountId": acct("Rent"), "amount": 12.34}]},
               auth)
    exp_id = exp.get("id") or exp.get("data", {}).get("id")
    check("P7 expense created with an attachment lists it", p7_keys(f"/expenses/{exp_id}") == [k1],
          str(p7_keys(f"/expenses/{exp_id}")))
    st, _ = a6_call("POST", "/ob/attachments/link", {"key": k2, "modelRef": "Customer", "modelId": cust_id})
    on_customer = p7_listed("Customer", cust_id)
    check("P7 file linked to a customer lists under the customer", st == 200 and list(on_customer) == [k2],
          f"{st} {list(on_customer)}")
    st, res = a6_call("POST", "/ob/attachments/link", {"key": k2, "modelRef": "Customer", "modelId": vend_id})
    check("P7 a vendor id under Customer is refused", st == 404 and "ATTACHMENT_RECORD_NOT_FOUND" in json.dumps(res),
          f"{st} {str(res)[:120]}")
    st, res = a6_call("POST", "/ob/attachments/link", {"key": k2, "modelRef": "Customer", "modelId": cust_id})
    check("P7 linking twice is refused", st == 409, f"{st}")
    listed = p7_listed()
    links = {(l["model_ref"], l["model_id"]) for l in listed.get(k1, {}).get("links", [])}
    check("P7 attachments list shows each file with its record",
          ("Expense", exp_id) in links and listed.get(k1, {}).get("origin_name") == f"p7 receipt {tag}.txt",
          str(listed.get(k1))[:200])
    st, body, disp = p7_download(k1)
    check("P7 download returns the stored bytes under the original name",
          st == 200 and body == b"P7 receipt bytes " + tag.encode() and f"p7 receipt {tag}.txt" in disp, f"{st} {disp}")
    p7_edit_keeps_links(tag, exp_id, k1, k2)
    # Edit without the file (as the web does: the full list, then an awaited ob unlink of the removed keys).
    call("PUT", f"/expenses/{exp_id}", {"referenceNo": f"P7-EXP-{tag}", "paymentDate": d,
                                        "paymentAccountId": bank["id"], "attachments": [],
                                        "categories": [{"index": 1, "expenseAccountId": acct("Rent"),
                                                        "amount": 12.34}]}, auth)
    engine_alone = p7_keys(f"/expenses/{exp_id}")
    a6_call("POST", "/ob/attachments/unlink", {"key": k1, "modelRef": "Expense", "modelId": exp_id})
    check("P7 edit + unlink removes the file from the expense, the file stays listed",
          p7_keys(f"/expenses/{exp_id}") == [] and k1 in p7_listed(), f"engine edit alone left {engine_alone}")
    check("P7 attachments never touch the ledger: bank moved by the expense only, trial balance balances",
          near(a5_balance(bank["id"]), bank0 - 12.34) and near(*m73b_tb()),
          f"bank {bank0} -> {a5_balance(bank['id'])} tb={m73b_tb()} before={tb0}")
    st, _ = a6_call("DELETE", "/ob/attachments?" + urllib.parse.urlencode({"key": k2}))
    gone = p7_listed()
    st_dl, _, _ = p7_download(k2)
    check("P7 delete removes the file and its links", st == 200 and k2 not in gone and p7_listed("Customer", cust_id) == {}
          and st_dl == 404, f"{st} dl={st_dl}")
    a6_call("DELETE", "/ob/attachments?" + urllib.parse.urlencode({"key": k1}))


def p7_checks():
    p7_register_checks("bank", bank["id"], credit_normal=False)
    st, card = a6_call("POST", "/accounts", {"name": f"P7 Company card {secrets.token_hex(2)}",
                                             "accountType": "credit-card", "code": f"2{secrets.randbelow(9000) + 1000}7"})
    card_id = a4_get(card, "id") or (card.get("account") or {}).get("id")
    for amount in (40.10, 19.90):
        call("POST", "/expenses", {"referenceNo": "P7-CARD", "paymentDate": d, "paymentAccountId": card_id,
                                   "publish": True,
                                   "categories": [{"index": 1, "expenseAccountId": acct("Rent"), "amount": amount}]},
             auth)
    reg = p7_register(card_id)
    check("P7 register credit card: charges raise the balance (60.00)", near(reg["ending"], 60.0),
          f"ending={reg['ending']}")
    p7_register_checks("credit card", card_id, credit_normal=True)
    p7_attachment_checks()


p7_checks()
# ==== end P7 ====

# ==== Inventory cost job per company ====
# The inventory cost job waits a few seconds after each inventory change and then recomputes the item cost. Two
# companies with the same item id (item ids are per-company, so each fresh company's first item has the same id) post
# a bill and a sale back to back. Each company's COGS must reflect its own sale once the jobs have run.
def ic_company_setup(a):
    accts = call("GET", "/accounts", auth=a)
    accts = accts.get("accounts", accts.get("data", accts))
    names = {x["name"]: x["id"] for x in accts}
    v = call("POST", "/vendors", {"displayName": "IC Supplier", "currencyCode": "USD"}, a)
    c = call("POST", "/customers", {"customerType": "business", "displayName": "IC Customer", "currencyCode": "USD"}, a)
    it = call("POST", "/items", {"name": "IC Widget", "type": "inventory", "sellable": True, "purchasable": True,
                                 "sellPrice": 30, "costPrice": 10, "sellAccountId": names["Sales of Product Income"],
                                 "costAccountId": names["Cost of Goods Sold"],
                                 "inventoryAccountId": names["Inventory Asset"]}, a)
    return {"auth": a, "vendor": a4_get(v, "id"), "customer": a4_get(c, "id"), "item": a4_get(it, "id")}


def ic_cogs(a):
    pl = call("GET", f"/reports/profit-loss-sheet{q}&basis=accrual", auth=a)["data"]
    return row_total(pl, "COST_OF_SALES") or 0


def ic_post(co, rate, qty_sold):
    a = co["auth"]
    call("POST", "/bills", {"vendorId": co["vendor"], "billDate": d, "dueDate": d, "billNumber": "IC-B1",
                            "exchangeRate": 1, "open": True,
                            "entries": [{"index": 1, "itemId": co["item"], "rate": rate, "quantity": 10}]}, a)
    call("POST", "/sale-invoices", {"customerId": co["customer"], "invoiceDate": d, "dueDate": d, "delivered": True,
                                    "invoiceNo": "IC-INV1",
                                    "entries": [{"index": 1, "itemId": co["item"], "rate": 30, "quantity": qty_sold}]},
         a)


def ic_checks():
    co_a = ic_company_setup(m1_new_company())
    co_b = ic_company_setup(m1_new_company())
    same_id = co_a["item"] == co_b["item"]
    check("IC: two companies' first inventory items share an item id", same_id, f"a={co_a['item']} b={co_b['item']}")
    # Company A: 4 sold at cost 10 = 40. Company B: 3 sold at cost 7 = 21. Posted back to back, inside the wait.
    ic_post(co_a, 10, 4)
    ic_post(co_b, 7, 3)
    got_a = a1_wait(lambda: ic_cogs(co_a["auth"]), 40)
    got_b = a1_wait(lambda: ic_cogs(co_b["auth"]), 21)
    check("IC: company A inventory COGS computed from its own sale (40)", near(got_a, 40), f"got {got_a}")
    check("IC: company B inventory COGS computed from its own sale (21)", near(got_b, 21), f"got {got_b}")


def ic_backdated_checks():
    """A backdated bill and a later sale of one item, back to back: the cost job runs once (the schedules collapse)
    and must recompute from the bill's earlier date, so COGS and the inventory value use the bill's cost."""
    co = ic_company_setup(m1_new_company())
    a = co["auth"]
    accts = call("GET", "/accounts", auth=a)
    accts = accts.get("accounts", accts.get("data", accts))
    inv_acct = next(x["id"] for x in accts if x["name"] == "Inventory Asset")
    bill_day = (datetime.date.fromisoformat(d) - datetime.timedelta(days=30)).isoformat()
    call("POST", "/bills", {"vendorId": co["vendor"], "billDate": bill_day, "dueDate": bill_day,
                            "billNumber": "IC-B-BACK", "exchangeRate": 1, "open": True,
                            "entries": [{"index": 1, "itemId": co["item"], "rate": 10, "quantity": 10}]}, a)
    call("POST", "/sale-invoices", {"customerId": co["customer"], "invoiceDate": d, "dueDate": d, "delivered": True,
                                    "invoiceNo": "IC-INV-LATER",
                                    "entries": [{"index": 1, "itemId": co["item"], "rate": 30, "quantity": 4}]}, a)

    def cogs():
        pl = call("GET", f"/reports/profit-loss-sheet?fromDate={bill_day}&toDate={d}&basis=accrual", auth=a)["data"]
        return row_total(pl, "COST_OF_SALES") or 0

    def inventory_value():
        return float(a4_get(call("GET", f"/accounts/{inv_acct}", auth=a), "amount") or 0)

    # 4 sold at the backdated cost of 10 = 40 COGS; 10 x 10 bought - 40 = 60 left in Inventory Asset.
    got = a1_wait(cogs, 40)
    check("IC: backdated bill then later sale, COGS uses the backdated cost (40)", near(got, 40), f"got {got}")
    val = a1_wait(inventory_value, 60)
    check("IC: backdated bill then later sale, inventory value 60", near(val, 60), f"got {val}")


ic_checks()
ic_backdated_checks()
# ==== end inventory cost job per company ====
# ==== Ops M8 P8 inventory adjustment and form styles (design/m8-p8-inventory-styles.md) ====
# Multi-line quantity adjustments post through `ob/inventory-adjustments`: increases Dr Inventory Asset / Cr the
# adjustment account at the unit cost; decreases Dr the adjustment account / Cr Inventory Asset at average cost once
# the cost job runs (costable rows, so a rerun never double-posts). The item's Inventory Asset GL balance must equal
# the inventory valuation report, a void restores quantity and GL, and a posted adjustment cannot be deleted.


def p8_wait(fn, want, tries=45):
    got = None
    for _ in range(tries):
        got = fn()
        if near(got, want):
            break
        time.sleep(2)
    return got


def p8_qty(item_id):
    return float(a4_get(call("GET", f"/items/{item_id}", auth=auth), "quantity_on_hand") or 0)


def p8_amount(v):
    if isinstance(v, dict):
        v = v.get("amount", v.get("value"))
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def p8_valuation():
    """(per-item valuation by item id, total valuation) from the inventory valuation report as of d."""
    st, rep = a6_call("GET", f"/reports/inventory-valuation?asDate={d}")
    data = (rep or {}).get("data", rep) or {}
    items = {}

    def walk(nodes):
        for n in nodes or []:
            if isinstance(n, dict):
                if n.get("id") is not None and "valuation" in n:
                    items[n["id"]] = p8_amount(n.get("valuation"))
                walk(n.get("children"))
    walk(data.get("items") if isinstance(data, dict) else data)
    total = p8_amount((data.get("total") or {}).get("valuation")) if isinstance(data, dict) else None
    return st, items, total


def p8_adjust(lines, ref, account_id, **extra):
    return a6_call("POST", "/ob/inventory-adjustments", {"date": d, "reference_no": ref, "adjustment_account_id": account_id,
                                                          "memo": "P8 count", "lines": lines, **extra})


def p8_raw(method, path, body=None):
    """(status, content-type, text) for non-JSON responses."""
    h = {"content-type": "application/json", "authorization": f"Bearer {auth['token']}",
         "organization-id": str(auth["org"])}
    req = urllib.request.Request(API + path, method=method, headers=h,
                                 data=json.dumps(body).encode() if body is not None else None)
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.status, r.headers.get("content-type", ""), r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, e.headers.get("content-type", ""), e.read().decode()


def p8_inventory_checks():
    tag = secrets.token_hex(3)
    st, inv_acct = a6_call("POST", "/accounts", {"name": f"P8 Inventory Asset {tag}", "accountType": "inventory",
                                                 "code": f"1{secrets.randbelow(9000) + 1000}8"})
    st2, shrink = a6_call("POST", "/accounts", {"name": f"P8 Inventory Shrinkage {tag}",
                                                "accountType": "cost-of-goods-sold",
                                                "code": f"5{secrets.randbelow(9000) + 1000}8"})
    inv_id, shrink_id = a4_get(inv_acct, "id"), a4_get(shrink, "id")
    check("P8 setup: own Inventory Asset and Inventory Shrinkage accounts",
          st in (200, 201) and st2 in (200, 201) and inv_id and shrink_id,
          f"{st} {st2}")
    item = call("POST", "/items", {"name": f"P8 Shelf bracket {tag}", "type": "inventory", "sellable": True,
                                   "purchasable": True, "sellPrice": 9, "costPrice": 5,
                                   "sellAccountId": acct("Sales of Product Income"),
                                   "costAccountId": acct("Cost of Goods Sold"), "inventoryAccountId": inv_id}, auth)
    item_id = item.get("id") or item.get("data", {}).get("id")
    svc = call("POST", "/items", {"name": f"P8 Consulting {tag}", "type": "service", "sellable": True,
                                  "sellPrice": 10, "sellAccountId": acct("Sales of Product Income")}, auth)
    svc_id = svc.get("id") or svc.get("data", {}).get("id")

    # Increase +10, unit cost defaults to the purchase cost 5.00: Dr Inventory 50 / Cr Shrinkage 50.
    st, inc = p8_adjust([{"item_id": item_id, "quantity_change": "10"}], f"P8-INC-{tag}", shrink_id)
    inc_ids = a4_get(inc, "ids") or []
    check("P8 increase +10 at purchase cost posts", st in (200, 201) and len(inc_ids) == 1, f"{st} {str(inc)[:200]}")
    gl = p4_gl("InventoryAdjustment", inc_ids[0]) if inc_ids else []
    check("P8 increase: Dr Inventory Asset 50 / Cr adjustment account 50, balanced",
          p4_balanced(gl) and near(p4_net(gl, {inv_id}), 50) and near(p4_net(gl, {shrink_id}), -50), str(gl))
    check("P8 increase: quantity on hand 10", near(p8_qty(item_id), 10), str(p8_qty(item_id)))

    # Decrease -3 at average cost 5.00: Dr Shrinkage 15 / Cr Inventory 15 once the cost job has run.
    st, dec = p8_adjust([{"item_id": item_id, "quantity_change": "-3"}], f"P8-DEC-{tag}", shrink_id)
    dec_ids = a4_get(dec, "ids") or []
    check("P8 decrease -3 posts", st in (200, 201) and len(dec_ids) == 1, f"{st} {str(dec)[:200]}")
    dec_id = dec_ids[0] if dec_ids else 0
    got = p8_wait(lambda: a5_balance(inv_id), 35)
    check("P8 decrease: Inventory Asset 50 -> 35 after the cost job", near(got, 35), f"got {got}")
    gl = p4_gl("InventoryAdjustment", dec_id)
    check("P8 decrease: Dr adjustment account 15 / Cr Inventory Asset 15 at average cost, balanced",
          p4_balanced(gl) and near(p4_net(gl, {inv_id}), -15) and near(p4_net(gl, {shrink_id}), 15), str(gl))
    check("P8 decrease: quantity on hand 7", near(p8_qty(item_id), 7), str(p8_qty(item_id)))

    # Another increase on the same date reruns the cost job from d: the decrease rows must not double.
    st, inc2 = p8_adjust([{"item_id": item_id, "quantity_change": 2, "unit_cost": "5.00"}], f"P8-INC2-{tag}", shrink_id)
    check("P8 second increase +2 (explicit unit cost) posts", st in (200, 201), f"{st} {str(inc2)[:200]}")
    got = p8_wait(lambda: a5_balance(inv_id), 45)
    # The cost job is debounced (10 s) and asynchronous: wait until it has rerun (valuation of the item 45).
    p8_wait(lambda: p8_valuation()[1].get(item_id), 45, tries=60)
    gl = p4_gl("InventoryAdjustment", dec_id)
    check("P8 cost job rerun does not double-post the decrease (Inventory Asset 45, decrease still 15)",
          near(a5_balance(inv_id), 45) and near(p4_net(gl, {inv_id}), -15), f"balance={a5_balance(inv_id)} gl={gl}")

    st, items, total = p8_valuation()
    check("P8 Inventory Asset GL balance == inventory valuation of the item",
          st == 200 and near(items.get(item_id), a5_balance(inv_id)),
          f"valuation={items.get(item_id)} gl={a5_balance(inv_id)}")
    inv_accounts = p4_account_ids("inventory")
    gl_total = sum(a5_balance(a) for a in inv_accounts)
    check("P8 all Inventory Asset accounts == inventory valuation report total", near(total, gl_total),
          f"valuation={total} gl={gl_total} accounts={len(inv_accounts)}")

    # Validation: below zero is blocked (422); a bad second line rolls back the first; non-inventory refused.
    before_qty, before_bal = p8_qty(item_id), a5_balance(inv_id)
    st, r = p8_adjust([{"item_id": item_id, "quantity_change": -100}], f"P8-NEG-{tag}", shrink_id)
    check("P8 quantity below zero is refused (422 INVENTORY_QTY_BELOW_ZERO)",
          st == 422 and a1_error_type(r) == "INVENTORY_QTY_BELOW_ZERO", f"{st} {str(r)[:200]}")
    st, r = p8_adjust([{"item_id": item_id, "quantity_change": 1}, {"item_id": svc_id, "quantity_change": 1}],
                      f"P8-BAD-{tag}", shrink_id)
    check("P8 two-line adjustment with a non-inventory second line is refused and creates nothing",
          st == 400 and near(p8_qty(item_id), before_qty) and near(a5_balance(inv_id), before_bal),
          f"{st} {a1_error_type(r)} qty={p8_qty(item_id)}")
    st, r = p8_adjust([{"item_id": item_id, "quantity_change": 1}, {"item_id": item_id, "quantity_change": -1}],
                      f"P8-DUP-{tag}", shrink_id)
    check("P8 the same product twice is refused", st == 400 and a1_error_type(r) == "INVENTORY_ADJUSTMENT_DUPLICATE_ITEM",
          f"{st} {str(r)[:160]}")
    st, r = p8_adjust([{"item_id": item_id, "quantity_change": 1}], f"P8-BADDAY-{tag}", shrink_id, date="2026-02-31")
    check("P8 an impossible date (2026-02-31) is refused with 400 and creates nothing",
          st == 400 and near(p8_qty(item_id), before_qty) and near(a5_balance(inv_id), before_bal),
          f"{st} {str(r)[:160]} qty={p8_qty(item_id)}")

    # A posted adjustment is voided, never deleted.
    st, r = a1_call("DELETE", f"/inventory-adjustments/{dec_id}")
    check("P8 DELETE of a posted adjustment is refused", st >= 400, f"{st} {str(r)[:160]}")
    st, r = a1_call("POST", f"/inventory-adjustments/{dec_id}/void", {"reason": "Miscounted"})
    check("P8 void the decrease", st == 200, f"{st} {str(r)[:200]}")
    check("P8 void: quantity on hand back to 12", near(p8_qty(item_id), 12), str(p8_qty(item_id)))
    got = p8_wait(lambda: a5_balance(inv_id), 60)
    p8_wait(lambda: p8_valuation()[1].get(item_id), 60, tries=60)  # cost job rerun after the void
    gl = p4_gl("InventoryAdjustment", dec_id)
    check("P8 void: Inventory Asset back to 60 and the decrease nets to zero",
          near(a5_balance(inv_id), 60) and near(p4_net(gl, {inv_id}), 0) and near(p4_net(gl, {shrink_id}), 0),
          f"balance={got} gl={gl}")
    st, items, total = p8_valuation()
    check("P8 after the void: Inventory Asset GL == inventory valuation of the item",
          near(items.get(item_id), a5_balance(inv_id)), f"valuation={items.get(item_id)} gl={a5_balance(inv_id)}")

    p8_review_checks(tag, item_id, inv_id, shrink_id)
    tbv = call("GET", "/reports/trial-balance-sheet" + q, auth=auth)["data"]["total"]
    check("P8 trial balance balances", near(tbv["debit"], tbv["credit"]), f"{tbv['debit']} {tbv['credit']}")


def p8_gl_matches_valuation(label, item_id, inv_id):
    st, items, _ = p8_valuation()
    check(label, st == 200 and near(items.get(item_id), a5_balance(inv_id)),
          f"valuation={items.get(item_id)} gl={a5_balance(inv_id)}")


def p8_review_checks(tag, item_id, inv_id, shrink_id):
    """PR #100 review: weighted average, void of an increase, draft publish, backdating, qty cap, closing date.
    Starts at quantity 12, Inventory Asset 60 (average 5.00)."""
    # Weighted average: +8 at 10.00 -> 20 units worth 140 (average 7.00); -5 then posts 35.00.
    st, r = p8_adjust([{"item_id": item_id, "quantity_change": 8, "unit_cost": "10.00"}], f"P8-INC3-{tag}", shrink_id)
    inc3_id = (a4_get(r, "ids") or [0])[0]
    check("P8 increase +8 at 10.00 posts 80", st in (200, 201) and
          near(p4_net(p4_gl("InventoryAdjustment", inc3_id), {inv_id}), 80), f"{st} {str(r)[:160]}")
    st, r = p8_adjust([{"item_id": item_id, "quantity_change": -5}], f"P8-DEC2-{tag}", shrink_id)
    dec2_id = (a4_get(r, "ids") or [0])[0]
    got = p8_wait(lambda: a5_balance(inv_id), 105)
    p8_wait(lambda: p8_valuation()[1].get(item_id), 105, tries=60)
    gl = p4_gl("InventoryAdjustment", dec2_id)
    check("P8 weighted average: -5 after 12 @ 5.00 and 8 @ 10.00 posts 35.00 (average 7.00), balanced",
          st in (200, 201) and p4_balanced(gl) and near(p4_net(gl, {inv_id}), -35)
          and near(p4_net(gl, {shrink_id}), 35) and near(got, 105) and near(p8_qty(item_id), 15),
          f"st={st} balance={got} qty={p8_qty(item_id)} gl={gl}")
    p8_gl_matches_valuation("P8 weighted average: Inventory Asset GL == inventory valuation", item_id, inv_id)

    # Void the +8 increase: quantity 7, its GL nets to zero, and the later decrease is recosted at 5.00 (25).
    st, r = a1_call("POST", f"/inventory-adjustments/{inc3_id}/void", {"reason": "Wrong cost"})
    check("P8 void an increase", st == 200, f"{st} {str(r)[:200]}")
    check("P8 void of the increase: quantity on hand 15 -> 7", near(p8_qty(item_id), 7), str(p8_qty(item_id)))
    got = p8_wait(lambda: a5_balance(inv_id), 35, tries=60)
    p8_wait(lambda: p8_valuation()[1].get(item_id), 35, tries=60)
    gl3, gl2 = p4_gl("InventoryAdjustment", inc3_id), p4_gl("InventoryAdjustment", dec2_id)
    check("P8 void of the increase: its GL nets to zero, Inventory Asset 35, the decrease recosted to 25",
          near(p4_net(gl3, {inv_id}), 0) and near(p4_net(gl3, {shrink_id}), 0) and near(got, 35)
          and near(p4_net(gl2, {inv_id}), -25) and p4_balanced(gl2), f"balance={got} inc={gl3} dec={gl2}")
    p8_gl_matches_valuation("P8 after voiding the increase: Inventory Asset GL == inventory valuation", item_id, inv_id)

    # A draft decrease published later (upstream endpoints) posts its cost without any other activity.
    st, r = a6_call("POST", "/inventory-adjustments/quick", {
        "date": d, "type": "decrement", "adjustment_account_id": shrink_id, "reason": "P8 draft",
        "reference_no": f"P8-DRAFT-{tag}", "item_id": item_id, "quantity": 1, "publish": False})
    draft_id = a4_get(r, "id")
    check("P8 draft decrease -1 created (upstream quick, not published)", st in (200, 201) and draft_id,
          f"{st} {str(r)[:200]}")
    # Let the create's own (debounced) cost job finish first: it costs the draft lot (valuation 30) but posts no
    # GL for a draft, so only the publish can move Inventory Asset from 35 to 30.
    p8_wait(lambda: p8_valuation()[1].get(item_id), 30, tries=60)
    before = a5_balance(inv_id)
    st, r = a1_call("PUT", f"/inventory-adjustments/{draft_id}/publish")
    got = p8_wait(lambda: a5_balance(inv_id), 30, tries=60)
    gl = p4_gl("InventoryAdjustment", draft_id)
    check("P8 publishing the draft decrease posts Dr adjustment 5 / Cr Inventory Asset 5 (cost job rescheduled)",
          st == 200 and near(before, 35) and near(got, 30) and p4_balanced(gl) and near(p4_net(gl, {inv_id}), -5),
          f"publish={st} before={before} after={got} gl={gl}")
    p8_wait(lambda: p8_valuation()[1].get(item_id), 30, tries=60)
    p8_gl_matches_valuation("P8 after publishing the draft: Inventory Asset GL == inventory valuation", item_id, inv_id)

    # Backdated: a decrease dated before the item's first stock-in is refused, whatever is on hand today.
    qty, bal = p8_qty(item_id), a5_balance(inv_id)
    early = (datetime.date.fromisoformat(d) - datetime.timedelta(days=40)).isoformat()
    st, r = p8_adjust([{"item_id": item_id, "quantity_change": -1}], f"P8-BACK-{tag}", shrink_id, date=early)
    check("P8 decrease dated before the first stock-in is refused (422, 0 available on that date)",
          st == 422 and a1_error_type(r) == "INVENTORY_QTY_BELOW_ZERO" and near(p8_qty(item_id), qty)
          and near(a5_balance(inv_id), bal), f"{st} {str(r)[:240]}")

    # |quantity_change| is capped at 1,000,000.
    st, r = p8_adjust([{"item_id": item_id, "quantity_change": 1000001}], f"P8-BIG-{tag}", shrink_id)
    check("P8 a change above 1,000,000 is refused (400 INVENTORY_ADJUSTMENT_QTY_INVALID)",
          st == 400 and a1_error_type(r) == "INVENTORY_ADJUSTMENT_QTY_INVALID", f"{st} {str(r)[:160]}")

    # The date must be a plain YYYY-MM-DD: an offset could make the guarded day differ from the stored day.
    st, r = p8_adjust([{"item_id": item_id, "quantity_change": 1}], f"P8-TZ-{tag}", shrink_id,
                      date=f"{d}T23:00:00-05:00")
    check("P8 a date with a time/offset is refused (400) and creates nothing",
          st == 400 and near(p8_qty(item_id), qty), f"{st} {str(r)[:160]}")

    # Closing date (A1): an adjustment, and a void, dated in a closed period need the override password.
    # A draft created before the books close cannot be published into the closed period without it either
    # (publishing posts GL), and the upstream quick create is guarded too.
    st, r = a6_call("POST", "/inventory-adjustments/quick", {
        "date": d, "type": "increment", "adjustment_account_id": shrink_id, "reason": "P8 closed draft",
        "reference_no": f"P8-CDRAFT-{tag}", "item_id": item_id, "quantity": 1, "cost": 5, "publish": False})
    cdraft_id = a4_get(r, "id")
    check("P8 draft +1 created before the books close (upstream quick, not published)",
          st in (200, 201) and cdraft_id, f"{st} {str(r)[:200]}")
    qty, bal = p8_qty(item_id), a5_balance(inv_id)
    pw = "Close-" + secrets.token_urlsafe(8)
    st, _ = a1_call("PUT", "/closing-date", {"closing_date": d, "mode": "password", "password": pw})
    try:
        body = {"date": d, "reference_no": f"P8-LOCK-{tag}", "adjustment_account_id": shrink_id,
                "lines": [{"item_id": item_id, "quantity_change": 1}]}
        st1, r1 = a1_call("POST", "/ob/inventory-adjustments", body)
        check("P8 adjustment dated on the closing date is refused (4xx) and creates nothing",
              st == 200 and 400 <= st1 < 500 and a1_error_type(r1) == "CLOSING_DATE_PASSWORD_REQUIRED"
              and near(p8_qty(item_id), qty) and near(a5_balance(inv_id), bal),
              f"set={st} post={st1} {a1_error_type(r1)} qty={p8_qty(item_id)}")
        st2, r2 = a1_call("POST", f"/inventory-adjustments/{dec2_id}/void", {"reason": "Closed"})
        check("P8 void of an adjustment in a closed period is refused without the password",
              400 <= st2 < 500 and a1_error_type(r2) == "CLOSING_DATE_PASSWORD_REQUIRED"
              and near(p8_qty(item_id), qty), f"{st2} {a1_error_type(r2)}")
        st4, r4 = a1_call("PUT", f"/inventory-adjustments/{cdraft_id}/publish")
        _, r5 = a1_call("GET", f"/inventory-adjustments/{cdraft_id}")
        check("P8 a draft in a closed period cannot be published without the closing-date password",
              400 <= st4 < 500 and a1_error_type(r4) == "CLOSING_DATE_PASSWORD_REQUIRED"
              and not a4_get(r5, "is_published") and not p4_gl("InventoryAdjustment", cdraft_id)
              and near(a5_balance(inv_id), bal), f"{st4} {a1_error_type(r4)} published={a4_get(r5, 'is_published')}")
        st6, r6 = a6_call("POST", "/inventory-adjustments/quick", {
            "date": d, "type": "increment", "adjustment_account_id": shrink_id, "reason": "P8 closed quick",
            "reference_no": f"P8-CQUICK-{tag}", "item_id": item_id, "quantity": 1, "cost": 5, "publish": False})
        check("P8 upstream quick create (draft) in a closed period is refused without the password",
              400 <= st6 < 500 and a1_error_type(r6) == "CLOSING_DATE_PASSWORD_REQUIRED"
              and near(p8_qty(item_id), qty), f"{st6} {a1_error_type(r6)} qty={p8_qty(item_id)}")
        st3, r3 = a1_call("POST", "/ob/inventory-adjustments", body, {"x-closing-date-password": pw})
        check("P8 adjustment in a closed period posts with the closing-date password",
              st3 in (200, 201) and near(p8_qty(item_id), qty + 1), f"{st3} {str(r3)[:160]}")
        st7, r7 = a1_call("PUT", f"/inventory-adjustments/{cdraft_id}/publish", None,
                          {"x-closing-date-password": pw})
        check("P8 the draft in a closed period publishes with the closing-date password",
              st7 == 200 and p4_balanced(p4_gl("InventoryAdjustment", cdraft_id))
              and near(p4_net(p4_gl("InventoryAdjustment", cdraft_id), {inv_id}), 5), f"{st7} {str(r7)[:160]}")
    finally:
        a1_call("DELETE", "/closing-date")


def p8_form_style_checks():
    label = f"Pay by P8 {secrets.token_hex(2)}"
    st, ctype, html = p8_raw("POST", "/ob/form-styles/preview", {
        "resource": "SaleInvoice",
        "attributes": {"primary_color": "#2a7a5e", "show_due_date": True, "due_date_label": label,
                       "show_invoice_number": False}})
    check("P8 form style preview renders HTML with the submitted label",
          st == 200 and "text/html" in ctype and label in html, f"{st} {ctype} len={len(html)}")
    st, _, body = p8_raw("POST", "/ob/form-styles/preview", {"resource": "Bill", "attributes": {}})
    check("P8 form style preview refuses an unknown form type", st == 400, f"{st} {body[:120]}")
    st, status = a6_call("GET", "/ob/attachments/status")
    if not status.get("configured"):
        print("[SKIP] P8 logo preview: file storage (S3/Garage) is not configured on this stack")
        return
    png = bytes.fromhex("89504e470d0a1a0a0000000d4948445200000001000000010806000000"
                        "1f15c4890000000d49444154789c6300010000050001a5f645400000000049454e44ae426082")
    st, up = p7_multipart("/attachments", f"p8-logo-{secrets.token_hex(2)}.png", png, "image/png")
    key = (up.get("data") or {}).get("key")
    attrs = {"show_company_logo": True, "company_logo_key": key}
    st2, _, html = p8_raw("POST", "/ob/form-styles/preview", {"resource": "SaleInvoice", "attributes": attrs})
    check("P8 form style preview ignores a logo key that is not on a saved style",
          st == 200 and key and st2 == 200 and key not in html, f"upload={st} preview={st2}")
    st3, saved = a6_call("POST", "/pdf-templates", {"template_name": f"P8 style {secrets.token_hex(2)}",
                                                    "resource": "SaleInvoice", "attributes": attrs})
    st4, _, html = p8_raw("POST", "/ob/form-styles/preview", {"resource": "SaleInvoice", "attributes": attrs})
    check("P8 form style preview shows the logo of a saved style (presigned URL)",
          st3 in (200, 201) and st4 == 200 and key in html, f"save={st3} preview={st4} {str(saved)[:120]}")


def p8_checks():
    p8_inventory_checks()
    p8_form_style_checks()


p8_checks()
# ==== end P8 ====

# --- FX --- M8-FX slice 1a: multi-currency switch, stored rates, exact foreign settlement (accrual and cash basis).
# docs/evenbooks/design/m8-fx-multi-currency.md, section 2 (R1-R7). Runs last on the main company: a fully paid
# foreign invoice and bill, so A/R and A/P are unchanged and net income moves by the expected amounts only.
def fx_ni(basis):
    pl = call("GET", f"/reports/profit-loss-sheet{q}&basis={basis}", auth=auth)["data"]
    return row_total(pl, "NET_INCOME") or 0


def fx_tb_balanced(basis):
    t = call("GET", f"/reports/trial-balance-sheet{q}&basis={basis}", auth=auth)["data"]["total"]
    return near(float(a4_get(t, "debit") or 0), float(a4_get(t, "credit") or 0))


def fx_control_account(account_type, currency):
    accs = a5_unwrap(call("GET", "/accounts", auth=auth))
    accs = accs if isinstance(accs, list) else accs.get("accounts", [])
    return next((a["id"] for a in accs if a4_get(a, "account_type") == account_type
                 and a4_get(a, "currency_code") == currency), None)


def fx_home(account_id, credit_normal=False):
    """Home-currency balance of an account from the all-dates trial balance. GET /accounts/{id} `amount` is in
    the account's own currency for a foreign account (LedgetAccountStorage), so A/R(EUR) would read 100, not 110."""
    net = p7_tb_net(account_id)
    return -net if credit_normal else net


def fx_exact(a, b):
    """Equal as stored (to the milli), not within a tolerance."""
    return a is not None and round(a * 1000) == round(b * 1000)


def fx_tb_net_at(account_id, to_date=P7_OPEN_END, basis=None):
    """(present, debit - credit) of an account in the trial balance up to to_date (default basis: accrual)."""
    extra = f"&basis={basis}" if basis else ""
    tb = call("GET", f"/reports/trial-balance-sheet?fromDate=1900-01-01&toDate={to_date}{extra}", auth=auth)["data"]

    def find(nodes):
        for n in nodes or []:
            if n.get("id") == account_id:
                return n
            hit = find(n.get("children"))
            if hit:
                return hit
        return None
    node = find(tb.get("accounts") or tb.get("data") or [])
    if not node:
        return False, 0.0
    return True, float(a4_get(node, "debit") or 0) - float(a4_get(node, "credit") or 0)


FX_LOCK_ERRORS = ("TRANSACTIONS_DATE_LOCKED",)


def fx_is_lock_error(res):
    err = m7e_err(res) or ""
    return err in FX_LOCK_ERRORS or err.startswith("CLOSING_DATE")


def fx_closed_period_check(tag, cust, inv_body, ar_fc, bad_debt):
    """R17: a write-off in an open period that would re-post (change) a payment dated in a closed period is
    refused, the payment's journal and A/R stay as they were; once the closing date is lifted it goes through."""
    old = a4_add_days(d, -10)
    inv = a3_id(call("POST", "/sale-invoices", {
        **inv_body, "invoiceNo": f"FX-LOCK-{tag}", "invoiceDate": old, "dueDate": old, "exchangeRate": 1.0051,
        "entries": [{"index": 1, "itemId": item_id, "rate": 1, "quantity": 1}]}, auth))
    pay = a3_id(call("POST", "/payments-received", {
        "customerId": cust, "paymentDate": old, "depositAccountId": bank["id"], "exchangeRate": 1.0051,
        "paymentReceiveNo": f"FX-PR-LOCK-{tag}", "entries": [{"invoiceId": inv, "paymentAmount": 0.5}]}, auth))
    legs0, ar0 = sorted(m7d_legs("PaymentReceive", pay)), fx_home(ar_fc)

    st, prior = a1_call("GET", "/closing-date")
    prior = prior.get("data", prior) if isinstance(prior, dict) else {}
    st, r = a1_call("PUT", "/closing-date", {"closing_date": old, "mode": "warn"})
    check("fx_closed_period: set closing date after the old payment", st == 200, f"{st} {str(r)[:200]}")
    try:
        # The write-off is dated today (open), but makes the old payment final: its posting would change.
        st, res = a6_call("POST", f"/sale-invoices/{inv}/writeoff",
                          {"expenseAccountId": bad_debt, "date": d, "reason": "FX closed period"})
        check("fx_closed_period_repost_refused (R17): write-off that changes a closed-period payment -> closing-date error",
              400 <= st < 500 and fx_is_lock_error(res), f"{st} {res}")
        check("fx_closed_period_payment_journal_unchanged (R17)",
              sorted(m7d_legs("PaymentReceive", pay)) == legs0, f"{m7d_legs('PaymentReceive', pay)} vs {legs0}")
        check("fx_closed_period_ar_unchanged (R17): A/R(foreign) home exactly as before",
              fx_exact(fx_home(ar_fc), ar0), f"ar={fx_home(ar_fc)} before={ar0}")
        inv_row = a5_unwrap(call("GET", f"/sale-invoices/{inv}", auth=auth))
        check("fx_closed_period_writeoff_rolled_back (R17)", not a4_get(inv_row, "writtenoff_amount"),
              f"writtenoff={a4_get(inv_row, 'writtenoff_amount')}")
    finally:
        if prior.get("closing_date"):
            st, r = a1_call("PUT", "/closing-date", {"closing_date": prior["closing_date"],
                                                     "mode": prior.get("mode") or "warn"})
        else:
            st, r = a1_call("DELETE", "/closing-date")
        check("fx_closed_period: closing date setting restored", st == 200, f"{st} {str(r)[:200]}")

    # Same write-off once the period is open again: accepted, A/R(foreign) home back to its level before the invoice.
    st, res = a6_call("POST", f"/sale-invoices/{inv}/writeoff",
                      {"expenseAccountId": bad_debt, "date": d, "reason": "FX closed period"})
    check("fx_closed_period_writeoff_after_unlock settles to zero home",
          st in (200, 201) and fx_exact(fx_home(ar_fc), ar0 - 0.51), f"{st} {res} ar={fx_home(ar_fc)}")


def fx_checks():
    tag = secrets.token_hex(3)
    st, s0 = a6_call("GET", "/ob/fx/settings")
    base_ccy = a4_get(s0, "base_currency")
    fc = "GBP" if base_ccy == "EUR" else "EUR"
    check("fx_switch_off_by_default", st == 200 and a4_get(s0, "enabled") is False, f"{st} {s0}")

    # R6: a foreign customer is refused while multi-currency is off.
    st, res = a6_call("POST", "/customers", {"customerType": "business", "displayName": f"FX off {tag}",
                                             "currencyCode": fc})
    check("fx_foreign_contact_refused_while_off", st == 400 and m7e_err(res) == "MULTI_CURRENCY_DISABLED", f"{st} {res}")

    st, s1 = a6_call("POST", "/ob/fx/settings/enable", {})
    check("fx_switch_enable", st in (200, 201) and a4_get(s1, "enabled") is True, f"{st} {s1}")
    st, locks = a6_call("GET", "/organization/base-currency-mutate")
    check("fx_home_currency_locked (ledger entries exist, switch on)",
          st == 200 and len(a4_get(locks, "abilities") or []) > 0, f"{st} {locks}")

    cust = a3_id(call("POST", "/customers", {"customerType": "business", "displayName": f"FX Customer {tag}",
                                             "currencyCode": fc}, auth))
    vend = a3_id(call("POST", "/vendors", {"displayName": f"FX Vendor {tag}", "currencyCode": fc}, auth))
    st, res = a6_call("POST", "/ob/fx/settings/disable", {})
    check("fx_switch_one_way: off refused once a foreign contact exists",
          st == 400 and m7e_err(res) == "MULTI_CURRENCY_IN_USE", f"{st} {res}")
    # A currency a customer, vendor or account still uses cannot be deleted.
    st, res = a6_call("DELETE", f"/currencies/{fc}")
    check("fx_currency_in_use_delete_refused", st == 400 and m7e_err(res) == "CURRENCY_IN_USE", f"{st} {res}")
    # ...while a freshly created, unused currency can be deleted (retry if the random code exists).
    for _ in range(10):
        free = "".join(secrets.choice("ABCDEFGHIJKLMNOPQRSTUVWXYZ") for _ in range(3))
        st, res = a6_call("POST", "/currencies",
                          {"currencyName": f"Unused {free}", "currencyCode": free, "currencySign": free})
        if m7e_err(res) != "CURRENCY_CODE_EXISTS":
            break
    if st in (200, 201):
        st, res = a6_call("DELETE", f"/currencies/{free}")
    check("fx_currency_in_use_delete_refused: an unused currency can be deleted",
          st == 200, f"{free} {st} {res}")
    check("fx_settings_report_feed_status", isinstance(a4_get(s0, "feed_configured"), bool), f"{s0}")

    # R5: no stored rate -> EXCHANGE_RATE_REQUIRED (never a silent 1); a stored rate is applied.
    inv_body = {"customerId": cust, "invoiceDate": d, "dueDate": d, "delivered": True,
                "invoiceNo": f"FX-INV-{tag}", "entries": [{"index": 1, "itemId": item_id, "rate": 100, "quantity": 1}]}
    st, res = a6_call("POST", "/sale-invoices", inv_body)
    check("fx_rate_required_without_stored_rate", st == 400 and m7e_err(res) == "EXCHANGE_RATE_REQUIRED", f"{st} {res}")
    st, rate = a6_call("POST", "/ob/fx/rates", {"currencyCode": fc, "date": d, "rate": "1.10"})
    check("fx_rate_stored", st in (200, 201) and a4_get(rate, "rate") == "1.100000000", f"{st} {rate}")

    ni_acc0, ni_cash0 = fx_ni("accrual"), fx_ni("cash")
    inv_id = a3_id(call("POST", "/sale-invoices", inv_body, auth))
    inv = a5_unwrap(call("GET", f"/sale-invoices/{inv_id}", auth=auth))
    check("fx_stored_rate_applied: invoice without a rate takes 1.10",
          near(float(a4_get(inv, "exchange_rate") or 0), 1.1), f"rate={a4_get(inv, 'exchange_rate')}")
    ar_fc = fx_control_account("accounts-receivable", fc)
    ar_present = ar_fc is not None and fx_tb_net_at(ar_fc)[0]
    check("fx_invoice_home_ar: A/R(foreign) in the trial balance and home = round(100 x 1.10) = 110.00 exactly",
          ar_present and fx_exact(fx_home(ar_fc), 110.0), f"ar={ar_fc and fx_home(ar_fc)} present={ar_present}")

    # R3 / AC4: 40 @1.12 + 60 @1.07 -> A/R(foreign) home exactly 0.00, realized gain/loss exactly -1.00.
    gl_acct = by_name.get("Exchange Gain or Loss", {}).get("id")
    gl0 = a5_balance(gl_acct) if gl_acct else None
    pays = []
    for i, (amount, rate_) in enumerate(((40, 1.12), (60, 1.07))):
        pays.append(a3_id(call("POST", "/payments-received", {
            "customerId": cust, "paymentDate": d, "depositAccountId": bank["id"], "exchangeRate": rate_,
            "paymentReceiveNo": f"FX-PR-{tag}-{i}", "entries": [{"invoiceId": inv_id, "paymentAmount": amount}]}, auth)))
    check("fx_invoice_settled_to_zero_home (AC4): A/R(foreign) home exactly 0.00", fx_exact(fx_home(ar_fc), 0.0),
          f"ar={fx_home(ar_fc)}")
    # Exchange Gain or Loss is an other-expense (debit-normal) account: a 1.00 loss raises its balance by 1.00.
    gl_delta = (a5_balance(gl_acct) - gl0) if gl_acct else None
    check("fx_realized_gain_loss_exact (AC4): gain/loss exactly -1.00",
          gl_delta is not None and fx_exact(-gl_delta, -1.0), f"account={gl_acct} delta={gl_delta}")
    check("fx_payments_balanced (R1): every payment balances",
          all(m7d_balanced(m7d_legs("PaymentReceive", p)) for p in pays))
    ni_acc, ni_cash = fx_ni("accrual") - ni_acc0, fx_ni("cash") - ni_cash0
    # Income 110.00 at the invoice rate, realized loss 1.00 (40 x 0.02 - 60 x 0.03), both bases.
    check("fx_realized_gain_loss_sales: net income +109.00 accrual and cash", near(ni_acc, 109.0) and near(ni_cash, 109.0),
          f"accrual={ni_acc} cash={ni_cash}")

    # R3 + write-off: 1.00 @1.0051 = 1.01 home; paid 0.50 (plain relief 0.50), then the rest (0.50 = 0.50 home)
    # written off. The write-off re-posts the payment as final, so A/R(foreign) home is exactly 0.00 again.
    ar_before = fx_home(ar_fc)
    bad_debt = a3_id(call("POST", "/accounts", {"name": f"FX Bad Debt {tag}", "accountType": "expense"}, auth))
    wo_inv = a3_id(call("POST", "/sale-invoices", {
        **inv_body, "invoiceNo": f"FX-WO-{tag}", "exchangeRate": 1.0051,
        "entries": [{"index": 1, "itemId": item_id, "rate": 1, "quantity": 1}]}, auth))
    wo_pay = a3_id(call("POST", "/payments-received", {
        "customerId": cust, "paymentDate": d, "depositAccountId": bank["id"], "exchangeRate": 1.0051,
        "paymentReceiveNo": f"FX-PR-WO-{tag}", "entries": [{"invoiceId": wo_inv, "paymentAmount": 0.5}]}, auth))
    st, res = a6_call("POST", f"/sale-invoices/{wo_inv}/writeoff",
                      {"expenseAccountId": bad_debt, "date": d, "reason": "FX invariant"})
    check("fx_writeoff_after_payment_settles_to_zero_home (R3): A/R(foreign) home back to its prior balance exactly",
          st in (200, 201) and fx_exact(fx_home(ar_fc), ar_before),
          f"{st} {res} ar={fx_home(ar_fc)} before={ar_before}")
    check("fx_writeoff_payment_balanced (R1)", m7d_balanced(m7d_legs("PaymentReceive", wo_pay)))

    fx_closed_period_check(tag, cust, inv_body, ar_fc, bad_debt)

    # Same on the purchase side: bill 100 @1.10, paid 40 @1.12 + 60 @1.07 -> A/P home 0.00, gain +1.00.
    ni_acc0, ni_cash0 = fx_ni("accrual"), fx_ni("cash")
    bill_id = a3_id(call("POST", "/bills", {"vendorId": vend, "billDate": d, "dueDate": d, "billNumber": f"FX-B-{tag}",
                                            "open": True,
                                            "entries": [{"index": 1, "itemId": item_id, "rate": 100, "quantity": 1}]},
                         auth))
    ap_fc = fx_control_account("accounts-payable", fc)
    ap_present = ap_fc is not None and fx_tb_net_at(ap_fc)[0]
    check("fx_bill_home_ap: A/P(foreign) in the trial balance, home 110.00 exactly",
          ap_present and fx_exact(fx_home(ap_fc, credit_normal=True), 110.0),
          f"ap={ap_fc and fx_home(ap_fc, credit_normal=True)} present={ap_present}")
    for i, (amount, rate_) in enumerate(((40, 1.12), (60, 1.07))):
        call("POST", "/bill-payments", {"vendorId": vend, "paymentAccountId": bank["id"], "paymentDate": d,
                                        "exchangeRate": rate_, "paymentNumber": f"FX-BP-{tag}-{i}",
                                        "entries": [{"billId": bill_id, "paymentAmount": amount}]}, auth)
    check("fx_bill_settled_to_zero_home: A/P(foreign) home exactly 0.00", fx_exact(fx_home(ap_fc, credit_normal=True), 0.0),
          f"ap={fx_home(ap_fc, credit_normal=True)}")
    ni_acc, ni_cash = fx_ni("accrual") - ni_acc0, fx_ni("cash") - ni_cash0
    check("fx_realized_gain_loss_purchases: net income -109.00 accrual and cash",
          near(ni_acc, -109.0) and near(ni_cash, -109.0), f"accrual={ni_acc} cash={ni_cash}")

    # R4: the cash-basis trial balance balances in home currency, foreign payments at another rate included.
    check("fx_trial_balance_accrual_balances", fx_tb_balanced("accrual"))
    check("fx_trial_balance_cash_balances (foreign payments at a different rate)", fx_tb_balanced("cash"))

    # R7: an Evenbooks flow that posts at rate 1 refuses a foreign account (transfers convert since slice 3).
    eur_bank = a3_id(call("POST", "/accounts", {"name": f"FX Bank {tag}", "accountType": "bank", "currencyCode": fc},
                          auth))
    st, res = a6_call("POST", "/ob/credit-card-credits", {"date": d, "accountId": eur_bank, "amount": 10})
    check("fx_foreign_not_supported: ob/credit-card-credits on a foreign account -> FOREIGN_CURRENCY_NOT_SUPPORTED",
          st == 400 and m7e_err(res) == "FOREIGN_CURRENCY_NOT_SUPPORTED", f"{st} {res}")
    return {"tag": tag, "fc": fc, "cust": cust, "vend": vend, "ar_fc": ar_fc, "ap_fc": ap_fc,
            "eur_bank": eur_bank, "gl_acct": gl_acct}


# --- FX 1b --- revaluation (R8), realized/unrealized reports, credit apply after payments (R14).
def fx_r14_checks(ctx):
    """Invoice 100 @1.10 (110.00), paid 60 @1.12 (relief 66.00), then a credit note 40 @1.05 (42.00) applied:
    the credit completes the invoice, the payment is re-posted as final (relief 68.00) and A/R(foreign) home
    is back exactly where it was. Unapplying puts the open 40 back at the invoice rate (44.00)."""
    tag, cust, ar_fc = ctx["tag"], ctx["cust"], ctx["ar_fc"]
    ar0 = fx_home(ar_fc)
    inv = a3_id(call("POST", "/sale-invoices", {
        "customerId": cust, "invoiceDate": d, "dueDate": d, "delivered": True, "invoiceNo": f"FX-R14-{tag}",
        "exchangeRate": 1.1, "entries": [{"index": 1, "itemId": item_id, "rate": 100, "quantity": 1}]}, auth))
    pay = a3_id(call("POST", "/payments-received", {
        "customerId": cust, "paymentDate": d, "depositAccountId": bank["id"], "exchangeRate": 1.12,
        "paymentReceiveNo": f"FX-PR-R14-{tag}", "entries": [{"invoiceId": inv, "paymentAmount": 60}]}, auth))
    cn = a3_id(call("POST", "/credit-notes", {
        "customerId": cust, "creditNoteDate": d, "creditNoteNumber": f"FX-CN-{tag}", "open": True,
        "exchangeRate": 1.05, "entries": [{"index": 1, "itemId": item_id, "rate": 40, "quantity": 1}]}, auth))
    check("fx_r14_before_apply: A/R(foreign) = +110.00 - 66.00 - 42.00", fx_exact(fx_home(ar_fc), ar0 + 2.0),
          f"ar={fx_home(ar_fc)} ar0={ar0}")
    st, res = a6_call("POST", f"/credit-notes/{cn}/refunds", {
        "fromAccountId": bank["id"], "amount": 1, "date": d, "referenceNo": f"FX-RF-{tag}"})
    check("fx_foreign_credit_refund_refused (R7, 1b): refund of a foreign credit note -> FOREIGN_CURRENCY_NOT_SUPPORTED",
          st == 400 and m7e_err(res) == "FOREIGN_CURRENCY_NOT_SUPPORTED", f"{st} {res}")
    st, res = a6_call("POST", f"/credit-notes/{cn}/apply-invoices", {"entries": [{"invoiceId": inv, "amount": 40}]})
    check("fx_r14_credit_apply_settles_to_zero (R14): A/R(foreign) home back exactly to its prior balance",
          st in (200, 201) and fx_exact(fx_home(ar_fc), ar0), f"{st} {res} ar={fx_home(ar_fc)} ar0={ar0}")
    check("fx_r14_payment_balanced (R1)", m7d_balanced(m7d_legs("PaymentReceive", pay)))
    applied = a5_unwrap(call("GET", f"/credit-notes/{cn}/applied-invoices", auth=auth))
    applied = applied if isinstance(applied, list) else (applied or {}).get("data", [])
    app_id = next((a.get("id") for a in applied if a4_get(a, "invoice_id") == inv), None)
    st, res = a6_call("DELETE", f"/credit-notes/applied-invoices/{app_id}")
    check("fx_r14_credit_unapply_reposts (R14): open 40 back on the invoice at its rate (+44.00), credit open (-42.00)",
          st == 200 and fx_exact(fx_home(ar_fc), ar0 + 2.0), f"{st} {res} ar={fx_home(ar_fc)}")
    # Re-apply so the invoice and credit are closed for the revaluation below.
    st, res = a6_call("POST", f"/credit-notes/{cn}/apply-invoices", {"entries": [{"invoiceId": inv, "amount": 40}]})
    check("fx_r14_reapply_settles_to_zero", st in (200, 201) and fx_exact(fx_home(ar_fc), ar0), f"{st} ar={fx_home(ar_fc)}")


def fx_reval_checks(ctx):
    """R8 worked example: invoice 200 @1.10 paid 50 @1.15 into the foreign bank (open 150, booked 165.00), bill 80 @1.10
    (booked 88.00), foreign bank 50 at 57.50. Revalued at 1.25 on D: A/R 187.50, A/P 100.00, bank 62.50 (gain 15.50);
    on D+1 back to 165.00 / 88.00 / 57.50."""
    tag, fc, cust, vend = ctx["tag"], ctx["fc"], ctx["cust"], ctx["vend"]
    ar_fc, ap_fc, fbank, gl_acct = ctx["ar_fc"], ctx["ap_fc"], ctx["eur_bank"], ctx["gl_acct"]
    d1 = a4_add_days(d, 1)
    ar0, ap0, bk0 = fx_tb_net_at(ar_fc, d)[1], -fx_tb_net_at(ap_fc, d)[1], fx_tb_net_at(fbank, d)[1]
    check("fx_reval_baseline: A/R, A/P and the foreign bank hold no open foreign balance",
          fx_exact(ar0, 0.0) and fx_exact(ap0, 0.0) and fx_exact(bk0, 0.0), f"ar={ar0} ap={ap0} bank={bk0}")
    inv = a3_id(call("POST", "/sale-invoices", {
        "customerId": cust, "invoiceDate": d, "dueDate": d, "delivered": True, "invoiceNo": f"FX-RV-{tag}",
        "exchangeRate": 1.1, "entries": [{"index": 1, "itemId": item_id, "rate": 200, "quantity": 1}]}, auth))
    st, res = a6_call("POST", "/payments-received", {
        "customerId": cust, "paymentDate": d, "depositAccountId": fbank, "exchangeRate": 1.15,
        "paymentReceiveNo": f"FX-PR-RV-{tag}", "entries": [{"invoiceId": inv, "paymentAmount": 50}]})
    check("fx_reval_setup: payment into the foreign bank", st in (200, 201), f"{st} {res}")
    call("POST", "/bills", {"vendorId": vend, "billDate": d, "dueDate": d, "billNumber": f"FX-RV-B-{tag}", "open": True,
                            "exchangeRate": 1.1,
                            "entries": [{"index": 1, "itemId": item_id, "rate": 80, "quantity": 1}]}, auth)
    pre = (fx_tb_net_at(ar_fc, d)[1], -fx_tb_net_at(ap_fc, d)[1], fx_tb_net_at(fbank, d)[1])
    check("fx_reval_pre: booked A/R 165.00, A/P 88.00, bank 57.50",
          fx_exact(pre[0], 165.0) and fx_exact(pre[1], 88.0) and fx_exact(pre[2], 57.5), f"{pre}")
    gl0 = fx_tb_net_at(gl_acct, d)[1]

    st, unr = a6_call("GET", f"/ob/fx/reports/unrealized-gain-loss?asOfDate={d}&rates={fc}:1.25")
    check("fx_unrealized_preview: total 15.50, nothing posted yet",
          st == 200 and fx_exact(float(a4_get(unr, "total") or 0), 15.5) and a4_get(unr, "posted") is None,
          f"{st} {str(unr)[:300]}")

    check("fx_unrealized_rates_shape: the entered rate comes back as a list keyed by currency code (not e_u_r)",
          st == 200 and [(a4_get(r, "currency_code"), float(a4_get(r, "rate") or 0)) for r in (a4_get(unr, "rates") or [])
                         if isinstance(r, dict)] == [(fc, 1.25)], f"{st} rates={a4_get(unr, 'rates')}")
    numbers = [a4_get(i, "number") for i in (a4_get(unr, "items") or [])]
    check("fx_unrealized_settled_docs_excluded (R3): settled foreign documents are not revalued",
          st == 200 and not any(n in (f"FX-R14-{tag}", f"FX-CN-{tag}") for n in numbers), f"{numbers}")
    st, res = a6_call("POST", "/ob/fx/revaluations", {"date": d, "rates": {"GBX": "1.25"}})
    check("fx_reval_rate_without_items_refused: a rate for a currency with nothing open -> 400",
          st == 400 and m7e_err(res) == "FX_REVALUATION_RATE_UNUSED", f"{st} {res}")

    st, run = a6_call("POST", "/ob/fx/revaluations", {"date": d, "rates": {fc.lower(): "1.25"}})
    run_id = a4_get(run, "id")
    check("fx_reval_posted (R8): gain 15.50", st in (200, 201) and fx_exact(float(a4_get(run, "gain_loss") or 0), 15.5),
          f"{st} {str(run)[:300]}")
    check("fx_reval_run_rates_shape: the run lists its rate keyed by currency code",
          [(a4_get(r, "currency_code"), float(a4_get(r, "rate") or 0)) for r in (a4_get(run, "rates") or [])
           if isinstance(r, dict)] == [(fc, 1.25)], f"rates={a4_get(run, 'rates')}")
    on_d = (fx_tb_net_at(ar_fc, d)[1], -fx_tb_net_at(ap_fc, d)[1], fx_tb_net_at(fbank, d)[1])
    check("fx_reval_on_D (R8): home = foreign x rate_D (A/R 187.50, A/P 100.00, bank 62.50)",
          fx_exact(on_d[0], 187.5) and fx_exact(on_d[1], 100.0) and fx_exact(on_d[2], 62.5), f"{on_d}")
    check("fx_reval_gain_on_D: Exchange Gain or Loss credited 15.50 on D",
          fx_exact(gl0 - fx_tb_net_at(gl_acct, d)[1], 15.5), f"gl0={gl0} gl={fx_tb_net_at(gl_acct, d)[1]}")
    on_d1 = (fx_tb_net_at(ar_fc, d1)[1], -fx_tb_net_at(ap_fc, d1)[1], fx_tb_net_at(fbank, d1)[1])
    check("fx_reval_reversed_on_D+1 (R8): back to the pre-revaluation balances exactly", all(
        fx_exact(a, b) for a, b in zip(on_d1, pre)), f"{on_d1} vs {pre}")
    legs = m7d_legs("ObFxRevaluation", run_id) + m7d_legs("ObFxRevaluationReversal", run_id)
    check("fx_reval_journal_balanced (R1)", m7d_balanced(m7d_legs("ObFxRevaluation", run_id)))
    check("fx_reval_reversal_nets_to_zero", len(legs) > 0 and m7d_balanced(legs) and fx_exact(
        sum(l[1] - l[2] for l in legs if l[0] == ar_fc), 0.0), f"{legs}")

    st, unr = a6_call("GET", f"/ob/fx/reports/unrealized-gain-loss?asOfDate={d}&rates={fc}:1.25")
    posted = a4_get(unr, "posted") or {}
    check("fx_unrealized_matches_journal: report total = posted run = 15.50",
          st == 200 and fx_exact(float(a4_get(unr, "total") or 0), 15.5)
          and fx_exact(float(a4_get(posted, "gain_loss") or 0), 15.5) and a4_get(posted, "id") == run_id,
          f"{st} {str(unr)[:300]}")

    # Re-run for the same date at another rate: the first run is voided, balances are not doubled.
    st, run2 = a6_call("POST", "/ob/fx/revaluations", {"date": d, "rates": {fc: "1.30"}})
    run2_id = a4_get(run2, "id")
    st1, first = a6_call("GET", f"/ob/fx/revaluations/{run_id}")
    check("fx_reval_rerun_voids_previous", st in (200, 201) and a4_get(first, "status") == "voided",
          f"{st} {str(run2)[:200]} first={a4_get(first, 'status')}")
    on_d = (fx_tb_net_at(ar_fc, d)[1], -fx_tb_net_at(ap_fc, d)[1], fx_tb_net_at(fbank, d)[1])
    check("fx_reval_rerun_on_D: A/R 195.00, A/P 104.00, bank 65.00 (not doubled)",
          fx_exact(on_d[0], 195.0) and fx_exact(on_d[1], 104.0) and fx_exact(on_d[2], 65.0), f"{on_d}")

    # Void: balances on D back to booked, run kept as voided, a second void refused.
    st, v = a6_call("POST", f"/ob/fx/revaluations/{run2_id}/void", {})
    on_d = (fx_tb_net_at(ar_fc, d)[1], -fx_tb_net_at(ap_fc, d)[1], fx_tb_net_at(fbank, d)[1])
    check("fx_reval_void (R8): balances on D back to booked, run voided",
          st in (200, 201) and a4_get(v, "status") == "voided" and all(fx_exact(a, b) for a, b in zip(on_d, pre)),
          f"{st} {str(v)[:200]} {on_d}")
    st, res = a6_call("POST", f"/ob/fx/revaluations/{run2_id}/void", {})
    check("fx_reval_void_twice_refused", st == 400 and m7e_err(res) == "FX_REVALUATION_ALREADY_VOIDED", f"{st} {res}")
    on_d1 = (fx_tb_net_at(ar_fc, d1)[1], -fx_tb_net_at(ap_fc, d1)[1], fx_tb_net_at(fbank, d1)[1])
    check("fx_reval_void_D+1 unchanged", all(fx_exact(a, b) for a, b in zip(on_d1, pre)), f"{on_d1}")
    check("fx_reval_gain_loss_account_back", fx_exact(fx_tb_net_at(gl_acct, d1)[1], gl0), f"gl={fx_tb_net_at(gl_acct, d1)[1]}")

    # Realized report: equals the Exchange Gain or Loss activity in the range, revaluations excluded.
    frm = a4_add_days(d, -30)
    st, res = a6_call("GET", f"/ob/fx/reports/realized-gain-loss?fromDate={d}&toDate={frm}")
    check("fx_realized_report_bad_range_refused", st == 400 and m7e_err(res) == "FX_REVALUATION_INVALID_DATE_RANGE",
          f"{st} {res}")
    st, rz = a6_call("GET", f"/ob/fx/reports/realized-gain-loss?fromDate={frm}&toDate={d}")
    types = [a4_get(t, "transaction_type") for t in (a4_get(rz, "by_type") or [])]
    gl_range = -(fx_tb_net_at(gl_acct, d)[1] - fx_tb_net_at(gl_acct, a4_add_days(frm, -1))[1])
    check("fx_realized_report_matches_account: total = Exchange Gain or Loss credit - debit in the range",
          st == 200 and fx_exact(float(a4_get(rz, "total") or 0), gl_range), f"{st} total={a4_get(rz, 'total')} gl={gl_range}")
    check("fx_realized_report_excludes_revaluations", st == 200 and not any(
        str(t).startswith("ObFxRevaluation") for t in types) and "PaymentReceive" in types, f"{types}")
    check("fx_reval_trial_balance_accrual_balances", fx_tb_balanced("accrual"))
    check("fx_reval_trial_balance_cash_balances", fx_tb_balanced("cash"))


def fx_rate_is_one(value):
    """Exact decimal comparison: the API returns rates as strings or numbers, never compare them as floats."""
    try:
        return value is not None and Decimal(str(value)) == 1
    except ArithmeticError:
        return False


def fx_rate_list_all(path):
    """Every row of a paginated list endpoint, page by page (page_size 200, the purchase-order cap).
    Returns (rows, error): error is set when a page fails or the paging never ends."""
    rows, seen = [], set()
    for page in range(1, 1001):
        st, resp = a6_call("GET", f"{path}?page={page}&page_size=200")
        if st != 200:
            return rows, f"GET {path} page {page} -> {st} {str(resp)[:200]}"
        batch = a6_list(resp, "data")
        fresh = [r for r in batch if a4_get(r, "id") not in seen]
        seen.update(a4_get(r, "id") for r in batch)
        rows.extend(fresh)
        total = (resp.get("pagination") or {}).get("total") if isinstance(resp, dict) else None
        if len(batch) < 200 or not fresh or (total is not None and len(rows) >= int(total)):
            return rows, None
    return rows, f"GET {path}: more than 1000 pages"


def fx_rate_default_checks():
    """Exchange rate columns that must never hold NULL (migration 20261231120100 restores NOT NULL / DEFAULT 1).

    1. Tenant-wide: every purchase order, recurring invoice and recurring journal listed through the API has a rate.
       Generating from a recurring template copies its rate into the new invoice or journal, so one NULL template
       rate spreads into posted documents. The purchase-order serializer turns NULL into 0, so a rate that is
       missing, NULL or not positive fails.
    2. API path: a home-currency document created without a rate is saved with 1. The create paths fill 1 in
       themselves, so this guards them, not the column default (FxRateColumnDefaults.spec.ts covers the migration)."""
    start = a4_add_days(d, 60)
    st, po = a6_call("POST", "/ob/purchase-orders", {"vendorId": vend_id, "poDate": d, "lines": [
        {"lineType": "category", "accountId": acct("Rent"), "amount": 10, "description": "FX default"}]})
    po_id = a4_get(po, "id")
    got = a4_get(a5_unwrap(call("GET", f"/ob/purchase-orders/{po_id}", auth=auth)), "exchange_rate") if po_id else None
    check("fx_rate_api_purchase_order: home PO created through the API without a rate stores 1",
          st in (200, 201) and fx_rate_is_one(got), f"{st} rate={got} {str(po)[:200]}")
    st, ri = a6_call("POST", "/recurring-invoices", {
        "customerId": cust_id, "profileName": f"FX default {secrets.token_hex(3)}", "startDate": start,
        "frequency": "month", "entries": [{"index": 1, "itemId": item_id, "rate": 10, "quantity": 1}]})
    ri_id = a4_get(ri, "id")
    got = a4_get(a5_unwrap(call("GET", f"/recurring-invoices/{ri_id}", auth=auth)), "exchange_rate") if ri_id else None
    check("fx_rate_api_recurring_invoice: home template created through the API without a rate stores 1",
          st in (200, 201) and fx_rate_is_one(got), f"{st} rate={got} {str(ri)[:200]}")
    rj_body = {
        "profileName": f"FX default {secrets.token_hex(3)}", "startDate": start, "frequency": "month",
        "entries": [{"index": 1, "accountId": acct("Rent"), "debit": 5},
                    {"index": 2, "accountId": bank["id"], "credit": 5}]}
    rj_feature_turned_on = False
    try:
        st, rj = a6_call("POST", "/recurring-journals", rj_body)
        if st == 400 and "RECURRING_JOURNAL_FEATURE_NOT_ENABLED" in str(rj):
            # The feature is off by default; turn it on for this check and back off at the end.
            call("PUT", "/settings", {"options": [{"group": "features", "key": "recurring_journals", "value": 1}]}, auth)
            rj_feature_turned_on = True
            st, rj = a6_call("POST", "/recurring-journals", rj_body)
        rj_id = a4_get(rj, "id")
        got = a4_get(a5_unwrap(call("GET", f"/recurring-journals/{rj_id}", auth=auth)), "exchange_rate") if rj_id else None
        check("fx_rate_api_recurring_journal: home template created through the API without a rate stores 1",
              st in (200, 201) and fx_rate_is_one(got), f"{st} rate={got} {str(rj)[:200]}")

        # Tenant-wide scan, while the rows created above exist (so each list is known to be non-empty).
        for name, path, created in (("purchase_orders", "/ob/purchase-orders", po_id),
                                    ("recurring_invoices", "/recurring-invoices", ri_id),
                                    ("recurring_journals", "/recurring-journals", rj_id)):
            rows, err = fx_rate_list_all(path)
            bad = []
            for r in rows:
                rate = a4_get(r, "exchange_rate") if isinstance(r, dict) else None
                try:
                    ok = rate is not None and Decimal(str(rate)) > 0
                except ArithmeticError:
                    ok = False
                if not ok:
                    bad.append((a4_get(r, "id"), rate))
            listed = any(a4_get(r, "id") == created for r in rows) if created else True
            check(f"fx_rate_tenant_{name}: every listed row has an exchange rate (none NULL, missing or <= 0)",
                  err is None and listed and not bad,
                  f"rows={len(rows)} listed_new={listed} bad={bad[:20]} err={err}")

        for path, obj_id in (("/ob/purchase-orders", po_id), ("/recurring-invoices", ri_id),
                             ("/recurring-journals", rj_id)):
            if obj_id:
                a6_call("DELETE", f"{path}/{obj_id}")
    finally:
        if rj_feature_turned_on:
            call("PUT", "/settings", {"options": [{"group": "features", "key": "recurring_journals", "value": 0}]}, auth)


# --- FX 3 --- slice 3 engine: transfers (R9), sales tax (R10), receive payment / pay bills, bank deposits.
def fx3_checks(ctx):
    tag, fc, cust, vend, eur_bank = ctx["tag"], ctx["fc"], ctx["cust"], ctx["vend"], ctx["eur_bank"]
    st, base = a6_call("GET", "/ob/fx/settings")
    home = a4_get(base, "base_currency")

    # Rate pre-fill: the latest stored rate on or before the date.
    st, rz = a6_call("GET", f"/ob/fx/rates/resolve?currency_code={fc}&date={d}")
    check("fx3_rate_resolve", st == 200 and a4_get(rz, "currency_code") == fc and a4_get(rz, "rate")
          and a4_get(rz, "rate_date"), f"{st} {rz}")
    st, rz = a6_call("GET", f"/ob/fx/rates/resolve?currency_code={fc}&date=1990-01-01")
    check("fx3_rate_resolve_none -> EXCHANGE_RATE_REQUIRED",
          st == 400 and m7e_err(rz) == "EXCHANGE_RATE_REQUIRED", f"{st} {rz}")

    # R9: 1,000 foreign @1.10 from the foreign bank to the home bank: both home balances move by 1,100.00.
    def transfer(body):
        st, res = a6_call("POST", "/ob/transfers", {"date": d, "fromAccountId": eur_bank, "toAccountId": bank["id"],
                                                    "amount": 1000, **body})
        return st, res
    eur0, home0 = fx_tb_net_at(eur_bank)[1], fx_tb_net_at(bank["id"])[1]
    st, res = transfer({"exchangeRate": "1.10"})
    eur1, home1 = fx_tb_net_at(eur_bank)[1], fx_tb_net_at(bank["id"])[1]
    check("fx3_transfer_R9: foreign bank home -1,100.00, home bank +1,100.00",
          st in (200, 201) and fx_exact(eur1 - eur0, -1100.0) and fx_exact(home1 - home0, 1100.0),
          f"{st} {str(res)[:200]} eur={eur1 - eur0} home={home1 - home0}")
    tid = a3_id(res) if isinstance(res, dict) else None
    check("fx3_transfer_balanced (R1)", tid and m7d_balanced(m7d_legs("CashflowTransaction", tid)), f"{tid}")
    st, res = transfer({"homeAmount": 1105})
    eur2, home2 = fx_tb_net_at(eur_bank)[1], fx_tb_net_at(bank["id"])[1]
    check("fx3_transfer_home_amount_R9: entered 1,105.00 -> both sides move 1,105.00 (rate derived)",
          st in (200, 201) and fx_exact(eur2 - eur1, -1105.0) and fx_exact(home2 - home1, 1105.0),
          f"{st} {str(res)[:200]} eur={eur2 - eur1} home={home2 - home1}")
    st, res = a6_call("POST", "/ob/transfers", {"date": d, "fromAccountId": bank["id"], "toAccountId": eur_bank,
                                                "amount": 100, "exchangeRate": "1.234567891"})
    check("fx3_transfer_home_to_foreign_R9: both sides 123.46",
          st in (200, 201) and fx_exact(fx_tb_net_at(eur_bank)[1] - eur2, 123.46)
          and fx_exact(fx_tb_net_at(bank["id"])[1] - home2, -123.46), f"{st} {str(res)[:200]}")

    # R10: foreign invoice 100 + 8% tax @1.234567891 -> tax liability home = round(8 x rate) = 9.88 exactly.
    tax_r = c2_id(call("POST", "/tax-rates", {"name": f"FX Tax {tag}", "code": f"FX-T-{tag}", "rate": 8,
                                              "active": True}, auth))
    rep0 = c2_liability()
    inv_tax = a3_id(call("POST", "/sale-invoices", {
        "customerId": cust, "invoiceDate": d, "dueDate": d, "delivered": True, "invoiceNo": f"FX3-TAX-{tag}",
        "exchangeRate": "1.234567891",
        "entries": [{"index": 1, "itemId": item_id, "rate": 100, "quantity": 1, "taxRateId": tax_r}]}, auth))
    legs = m7d_legs("SaleInvoice", inv_tax)
    tax_acct = c2_account_of_type("tax-payable")
    tax_home = sum(l[2] - l[1] for l in legs if l[0] == tax_acct)
    check("fx3_sales_tax_R10: tax liability = round(8 x 1.234567891) = 9.88 exactly",
          fx_exact(tax_home, 9.88), f"tax={tax_home} legs={legs}")
    check("fx3_sales_tax_invoice_balanced (R1)", m7d_balanced(legs))
    rep1 = c2_liability()
    check("fx3_sales_tax_report_R10: liability report includes the converted tax",
          fx_exact(float(rep1["totals"]["collected"]) - float(rep0["totals"]["collected"]), 9.88)
          and c2_reconciles(rep1), f"before={rep0['totals']} after={rep1['totals']}")

    # Receive payment: only the customer's currency documents; account home or customer currency.
    home_cust = a3_id(call("POST", "/customers", {"customerType": "business", "displayName": f"FX3 Home {tag}", "currencyCode": home}, auth))
    home_inv = a3_id(call("POST", "/sale-invoices", {
        "customerId": home_cust, "invoiceDate": d, "dueDate": d, "delivered": True, "invoiceNo": f"FX3-H-{tag}",
        "entries": [{"index": 1, "itemId": item_id, "rate": 10, "quantity": 1}]}, auth))
    st, res = a6_call("POST", "/payments-received", {
        "customerId": cust, "paymentDate": d, "depositAccountId": bank["id"], "exchangeRate": "1.12",
        "entries": [{"invoiceId": home_inv, "paymentAmount": 10}]})
    check("fx3_receive_payment_other_currency_invoice_refused -> CURRENCY_MISMATCH",
          st == 400 and m7e_err(res) == "CURRENCY_MISMATCH", f"{st} {res}")
    st, opn = a6_call("GET", f"/ob/fx/payments/received/open-invoices?customer_id={cust}&currency_code={fc}")
    rows = opn if isinstance(opn, list) else a5_unwrap(opn)
    check("fx3_open_invoices_filtered_by_currency", st == 200 and rows and all(
        a4_get(r, "currency_code") == fc for r in rows), f"{st} {str(opn)[:200]}")

    # Pay a 1.10 invoice at 1.12: preview and posted gain = 100 x 0.02 = 2.00.
    inv_g = a3_id(call("POST", "/sale-invoices", {
        "customerId": cust, "invoiceDate": d, "dueDate": d, "delivered": True, "invoiceNo": f"FX3-G-{tag}",
        "exchangeRate": "1.10", "entries": [{"index": 1, "itemId": item_id, "rate": 100, "quantity": 1}]}, auth))
    pay_body = {"customerId": cust, "paymentDate": d, "depositAccountId": bank["id"], "exchangeRate": "1.12",
                "paymentReceiveNo": f"FX3-PR-{tag}", "entries": [{"invoiceId": inv_g, "paymentAmount": 100}]}
    st, pv = a6_call("POST", "/ob/fx/payments/received/preview", pay_body)
    gl = a4_get(pv, "realized_gain_loss") or {}
    check("fx3_receive_payment_preview_gain 2.00", st in (200, 201) and gl.get("amount") == "2.00"
          and gl.get("currency_code") == home, f"{st} {pv}")
    pid = a3_id(call("POST", "/payments-received", pay_body, auth))
    st, saved = a6_call("GET", f"/payments-received/{pid}")
    gl = a4_get(saved, "realized_gain_loss") or {}
    check("fx3_receive_payment_posted_gain 2.00 (matches preview)", st == 200 and gl.get("amount") == "2.00"
          and a4_get(saved, "currency_code") == fc, f"{st} gl={gl}")
    check("fx3_receive_payment_balanced (R1)", m7d_balanced(m7d_legs("PaymentReceive", pid)))

    # Pay bills mirror: a 1.10 bill paid at 1.12 is a loss of 2.00.
    bill_g = a3_id(call("POST", "/bills", {"vendorId": vend, "billDate": d, "dueDate": d, "billNumber": f"FX3-B-{tag}",
                                           "open": True, "exchangeRate": "1.10",
                                           "entries": [{"index": 1, "itemId": item_id, "rate": 100, "quantity": 1}]},
                        auth))
    bp_body = {"vendorId": vend, "paymentAccountId": bank["id"], "paymentDate": d, "exchangeRate": "1.12",
               "paymentNumber": f"FX3-BP-{tag}", "entries": [{"billId": bill_g, "paymentAmount": 100}]}
    st, pv = a6_call("POST", "/ob/fx/payments/paid/preview", bp_body)
    check("fx3_pay_bills_preview_loss -2.00", st in (200, 201)
          and (a4_get(pv, "realized_gain_loss") or {}).get("amount") == "-2.00", f"{st} {pv}")
    bpid = a3_id(call("POST", "/bill-payments", bp_body, auth))
    st, saved = a6_call("GET", f"/bill-payments/{bpid}")
    check("fx3_pay_bills_posted_loss -2.00", st == 200
          and (a4_get(saved, "realized_gain_loss") or {}).get("amount") == "-2.00", f"{st} {str(saved)[:200]}")

    # Bank deposit of a foreign payment into the foreign bank: it leaves Undeposited Funds at exactly the home
    # amount the payment posted there (100.00 @1.1234471 -> 112.34; never the float product 112.34471).
    uf_id = a4_get(a5_unwrap(call("GET", "/ob/undeposited-funds", auth=auth)), "id")
    inv_d = a3_id(call("POST", "/sale-invoices", {
        "customerId": cust, "invoiceDate": d, "dueDate": d, "delivered": True, "invoiceNo": f"FX3-D-{tag}",
        "exchangeRate": "1.10", "entries": [{"index": 1, "itemId": item_id, "rate": 100, "quantity": 1}]}, auth))
    pd = a3_id(call("POST", "/payments-received", {
        "customerId": cust, "paymentDate": d, "depositAccountId": uf_id, "exchangeRate": "1.1234471",
        "paymentReceiveNo": f"FX3-PD-{tag}", "entries": [{"invoiceId": inv_d, "paymentAmount": 100}]}, auth))
    pay_uf = [l for l in m7d_legs("PaymentReceive", pd) if l[0] == uf_id]
    check("fx3_payment_into_uf: 100.00 @1.1234471 posts 112.34 to Undeposited Funds",
          fx_exact(sum(l[1] - l[2] for l in pay_uf), 112.34), f"{pay_uf}")
    uf0, eur0 = fx_tb_net_at(uf_id)[1], fx_tb_net_at(eur_bank)[1]
    st, unr0 = a6_call("GET", f"/ob/fx/reports/unrealized-gain-loss?asOfDate={d}&rates={fc}:1.20")
    st, dep = a6_call("POST", "/ob/bank-deposits", {
        "depositAccountId": eur_bank, "depositDate": d, "exchangeRate": "1.15", "referenceNo": f"FX3-DEP-{tag}",
        "items": [{"type": "payment_received", "id": pd}]})
    check("fx3_bank_deposit_foreign: foreign bank +112.34 home (100 @1.1234471), Undeposited Funds -112.34",
          st in (200, 201) and fx_exact(fx_tb_net_at(eur_bank)[1] - eur0, 112.34)
          and fx_exact(fx_tb_net_at(uf_id)[1] - uf0, -112.34), f"{st} {str(dep)[:200]}")
    dep_id = a4_get(a5_unwrap(dep), "id") if st in (200, 201) else None
    dep_legs = m7d_legs("BankDeposit", dep_id) if dep_id else []
    check("fx3_bank_deposit_balanced (R1)", dep_id and m7d_balanced(dep_legs), f"{dep_id}")
    check("fx3_bank_deposit_uf_nets_to_zero: the payment's Undeposited Funds rows + the deposit's = 0.00 exactly",
          bool(dep_legs) and fx_exact(sum(l[1] - l[2] for l in pay_uf + dep_legs if l[0] == uf_id), 0.0),
          f"payment={pay_uf} deposit={[l for l in dep_legs if l[0] == uf_id]}")
    # Revaluation after a foreign deposit: the bank row holds 112.34 home at the deposit rate 1.15, but its foreign
    # amount is the deposit's 100.00 EUR, so the bank is still revalued (not listed as not revalued).
    st, unr = a6_call("GET", f"/ob/fx/reports/unrealized-gain-loss?asOfDate={d}&rates={fc}:1.20")
    skipped = [a4_get(i, "account_id") for i in (a4_get(unr, "not_revalued") or []) if isinstance(i, dict)]
    check("fx3_revaluation_after_foreign_deposit: the foreign bank is revalued", st == 200 and eur_bank not in skipped,
          f"{st} not_revalued={a4_get(unr, 'not_revalued')}")

    def bank_foreign(report):
        line = next((i for i in (a4_get(report, "items") or []) if isinstance(i, dict)
                     and a4_get(i, "account_id") == eur_bank), None)
        return float(a4_get(line, "foreign_open") or 0) if line else 0.0
    f0, f1 = bank_foreign(unr0), bank_foreign(unr)
    check("fx3_revaluation_after_foreign_deposit_amount: the bank's revalued foreign amount grew by exactly the "
          "deposit's 100.00 EUR", st == 200 and fx_exact(f1 - f0, 100.0), f"before={f0} after={f1}")

    # Cash basis: two payments of 0.50 EUR at 1.005 into Undeposited Funds, deposited together. The accrual posting
    # (and so the deposit) moves round(1.00 x 1.005) = 1.01 per payment of two entries; the cash-basis rows of a
    # payment must add up to the same, so Undeposited Funds ends at 0.00 on both bases.
    halves = [a3_id(call("POST", "/sale-invoices", {
        "customerId": cust, "invoiceDate": d, "dueDate": d, "delivered": True, "invoiceNo": f"FX3-HC{n}-{tag}",
        "exchangeRate": "1.005", "entries": [{"index": 1, "itemId": item_id, "rate": 0.5, "quantity": 1}]}, auth))
        for n in (1, 2)]
    uf_before = {b: fx_tb_net_at(uf_id, basis=b)[1] for b in ("accrual", "cash")}
    st, ph = a6_call("POST", "/payments-received", {
        "customerId": cust, "paymentDate": d, "depositAccountId": uf_id, "exchangeRate": "1.005",
        "paymentReceiveNo": f"FX3-PH-{tag}",
        "entries": [{"invoiceId": i, "paymentAmount": 0.5} for i in halves]})
    ph_id = a3_id(ph) if st in (200, 201) else None
    uf_paid = {b: fx_tb_net_at(uf_id, basis=b)[1] - uf_before[b] for b in ("accrual", "cash")}
    check("fx3_cash_basis_uf_rows_sum_to_accrual: 2 x 0.50 EUR @1.005 puts 1.01 in Undeposited Funds on both bases",
          ph_id and fx_exact(uf_paid["accrual"], 1.01) and fx_exact(uf_paid["cash"], 1.01), f"{st} {uf_paid}")
    st, dep2 = a6_call("POST", "/ob/bank-deposits", {
        "depositAccountId": eur_bank, "depositDate": d, "exchangeRate": "1.005", "referenceNo": f"FX3-DEPH-{tag}",
        "items": [{"type": "payment_received", "id": ph_id}]})
    uf_after = {b: fx_tb_net_at(uf_id, basis=b)[1] - uf_before[b] for b in ("accrual", "cash")}
    check("fx3_cash_basis_uf_zero_after_deposit: Undeposited Funds back to 0.00 on accrual and cash",
          st in (200, 201) and fx_exact(uf_after["accrual"], 0.0) and fx_exact(uf_after["cash"], 0.0),
          f"{st} {uf_after} {str(dep2)[:200]}")

    check("fx3_trial_balance_accrual_balances", fx_tb_balanced("accrual"))
    check("fx3_trial_balance_cash_balances", fx_tb_balanced("cash"))


def fx_p9b_writeoff_exact_check(ctx):
    """P9b follow-up: a foreign write-off at a 9-decimal rate posts the exact home amount, and the audit log's
    amountLocal is that same amount. Invoice 200 @1.234449995 (246.889999 -> 246.89), paid 100 at the same rate,
    the other 100 written off: 100 x 1.234449995 = 123.4449995 -> 123.44 exactly (a float product read to 6 decimals
    first gave 123.45). Scoped to this invoice's own transactions: the A/R legs of the invoice, the payment and the
    write-off net to within 0.01 home (known gap: the invoice's A/R line is still a float product)."""
    tag, cust, ar_fc = ctx["tag"], ctx["cust"], ctx["ar_fc"]
    rate = 1.234449995
    p9b_d = "2031-03-20"
    bad_debt = a3_id(call("POST", "/accounts", {"name": f"FX P9b Bad Debt {tag}", "accountType": "expense"}, auth))
    inv = a3_id(call("POST", "/sale-invoices", {
        "customerId": cust, "invoiceDate": p9b_d, "dueDate": p9b_d, "delivered": True, "invoiceNo": f"FX-P9B-{tag}",
        "exchangeRate": rate, "entries": [{"index": 1, "itemId": item_id, "rate": 200, "quantity": 1}]}, auth))
    pay = a3_id(call("POST", "/payments-received", {
        "customerId": cust, "paymentDate": p9b_d, "depositAccountId": bank["id"], "exchangeRate": rate,
        "paymentReceiveNo": f"FX-PR-P9B-{tag}", "entries": [{"invoiceId": inv, "paymentAmount": 100}]}, auth))
    st, res = a6_call("POST", f"/sale-invoices/{inv}/writeoff",
                      {"expenseAccountId": bad_debt, "date": p9b_d, "reason": "P9b exact"})
    legs = m7d_legs("InvoiceWriteOff", inv)
    ast, rows = a1_audit_rows("SaleInvoice")
    meta = next((r.get("metadata") or {} for r in rows
                 if r.get("subject_id") == inv and (r.get("metadata") or {}).get("reason") == "P9b exact"), {})
    local = meta.get("amount_local", meta.get("amountLocal"))
    wo_dr = sum(dr for _, dr, _ in legs)
    wo_cr = sum(cr for _, _, cr in legs)
    check("P9b foreign write-off at a 9-decimal rate posts a balanced entry of exactly 123.44 home, equal to the "
          "audit log amountLocal",
          st in (200, 201) and len(legs) == 2 and fx_exact(wo_dr, 123.44) and fx_exact(wo_cr, 123.44)
          and local is not None and fx_exact(float(local), wo_cr),
          f"{st} {str(res)[:160]} legs={legs} audit={ast} amountLocal={local}")
    ar_net = sum(dr - cr for ref, rid in (("SaleInvoice", inv), ("PaymentReceive", pay), ("InvoiceWriteOff", inv))
                 for acc, dr, cr in m7d_legs(ref, rid) if acc == ar_fc)
    # Known gap (docs/evenbooks/KNOWN_ISSUES.md, P9b): the invoice's own A/R line is still a float product while the
    # payment and the write-off settle against homeCents(total, rate), so the three can leave one cent on A/R.
    check("P9b foreign write-off after a payment: A/R(foreign) legs of the invoice, payment and write-off net to "
          "within 0.01 home (known invoice-rounding gap)", abs(round(ar_net * 1000)) <= 10, f"ar_net={ar_net}")


fx_ctx = fx_checks()
fx_r14_checks(fx_ctx)
fx_reval_checks(fx_ctx)
fx_rate_default_checks()
fx3_checks(fx_ctx)
fx_p9b_writeoff_exact_check(fx_ctx)
# --- end FX ---

# ==== P9b G22 bad-debt write-off (docs/evenbooks/design/m8-p9-small-items.md, P9b item 1) ====
# Self-contained: p9b_* helpers; reuses the shared seed (auth, d, cust_id) and a1_call / a4_* / c1u_* / c1_tb.
def p9b_writeoff_ok(inv):
    """A written-off invoice has write-off rows that balance and net to its written-off amount: debit on the expense
    account, credit on A/R. A cancelled write-off (not written off now) nets to zero on every account."""
    inv_id = a4_get(inv, "id")
    legs = c1u_legs("InvoiceWriteOff", inv_id)
    total_dr = round(sum(dr for _, dr, _ in legs), 2)
    total_cr = round(sum(cr for _, _, cr in legs), 2)
    if not near(total_dr, total_cr):
        return False, f"inv={inv_id} unbalanced dr={total_dr} cr={total_cr}"
    nets = {}
    for acc, dr, cr in legs:
        nets[acc] = round(nets.get(acc, 0) + dr - cr, 2)
    open_nets = {k: v for k, v in nets.items() if not near(v, 0)}
    if not a4_get(inv, "is_writtenoff"):
        return not open_nets, f"inv={inv_id} cancelled but nets={open_nets}"
    amount = float(a4_get(inv, "writtenoff_amount") or 0)
    rate = float(a4_get(inv, "exchange_rate") or 1)
    want = round(amount * rate, 2)
    exp_id = a4_get(inv, "writtenoff_expense_account_id")
    ok = (amount > 0 and len(open_nets) == 2 and near(open_nets.get(exp_id, 0), want)
          and near(sum(v for k, v in open_nets.items() if k != exp_id), -want))
    return ok, f"inv={inv_id} amount={amount} nets={open_nets}"


def p9b_checks():
    tag = secrets.token_hex(3)
    bad_debt = a4_get(call("POST", "/accounts", {"name": f"Bad debt {tag}", "accountType": "expense"}, auth), "id")
    inv = a4_invoice(cust_id, 120, invoiceNo=f"P9B-WO-{tag}", dueDate=d)
    inv_id = a4_get(inv, "id")
    call("POST", f"/sale-invoices/{inv_id}/writeoff", {"expenseAccountId": bad_debt, "date": d}, auth)
    legs = c1u_legs("InvoiceWriteOff", inv_id)
    after = call("GET", f"/sale-invoices/{inv_id}", auth=auth)
    check("P9b write-off of 120.00 posts one balanced entry: debit the expense account, credit A/R; due drops to 0",
          len(legs) == 2 and any(a == bad_debt and near(dr, 120) for a, dr, _ in legs)
          and any(a != bad_debt and near(cr, 120) for a, _, cr in legs)
          and near(float(a4_get(after, "due_amount") or 0), 0), f"legs={legs} due={a4_get(after, 'due_amount')}")

    # Editing a written-off invoice is refused (its write-off entry would go stale); nothing changes.
    edit = {"customerId": cust_id, "invoiceDate": d, "dueDate": d, "invoiceNo": f"P9B-WO-{tag}", "delivered": True,
            "entries": [{"index": 1, "itemId": item_id, "rate": 200, "quantity": 1}]}
    st, r = a1_call("PUT", f"/sale-invoices/{inv_id}", edit)
    still = call("GET", f"/sale-invoices/{inv_id}", auth=auth)
    refused = (st == 400 and "WRITEOFF_INVOICE_EDIT_REFUSED" in json.dumps(r)
               and c1u_legs("InvoiceWriteOff", inv_id) == legs
               and near(float(a4_get(still, "writtenoff_amount") or 0), 120))
    refused_msg = f"status={st} body={json.dumps(r)[:160]}"
    # ... until the write-off is cancelled: then the same edit goes through, and the write-off rows (kept, plus
    # their reversal) net to zero while the invoice carries its new total as due.
    cst, cr = a1_call("POST", f"/sale-invoices/{inv_id}/cancel-writeoff", {})
    est, er = a1_call("PUT", f"/sale-invoices/{inv_id}", edit)
    edited = call("GET", f"/sale-invoices/{inv_id}", auth=auth)
    wo_ok, wo_msg = p9b_writeoff_ok(edited)
    check("P9b editing a written-off invoice is refused (the entry is unchanged) until the write-off is cancelled; "
          "then the edit goes through and the write-off nets to zero",
          refused and 200 <= cst < 300 and 200 <= est < 300 and not a4_get(edited, "is_writtenoff")
          and near(float(a4_get(edited, "total") or 0), 200) and near(float(a4_get(edited, "due_amount") or 0), 200)
          and len(c1u_legs("InvoiceWriteOff", inv_id)) > len(legs) and wo_ok,
          f"refused={refused} ({refused_msg}) cancel={cst} {json.dumps(cr)[:120]} edit={est} {json.dumps(er)[:120]} "
          f"total={a4_get(edited, 'total')} due={a4_get(edited, 'due_amount')} {wo_msg}")

    # A write-off dated on or before the closing date is refused and posts nothing.
    old = a4_invoice(cust_id, 75, invoiceNo=f"P9B-OLD-{tag}", invoiceDate="2001-01-10", dueDate="2001-01-10")
    old_id = a4_get(old, "id")
    st, _ = a1_call("PUT", "/closing-date", {"closingDate": "2001-03-31", "mode": "warn"})
    try:
        st, r = a1_call("POST", f"/sale-invoices/{old_id}/writeoff",
                        {"expenseAccountId": bad_debt, "date": "2001-02-15"})
        check("P9b write-off dated inside a closed period is refused and posts nothing",
              st == 400 and "CLOSING_DATE" in json.dumps(r) and not c1u_legs("InvoiceWriteOff", old_id),
              f"status={st} body={json.dumps(r)[:160]}")
    finally:
        a1_call("DELETE", "/closing-date")

    # Cancel one write-off so the sweep below also covers a cancelled one.
    can = a4_invoice(cust_id, 60, invoiceNo=f"P9B-CAN-{tag}", dueDate=d)
    can_id = a4_get(can, "id")
    call("POST", f"/sale-invoices/{can_id}/writeoff", {"expenseAccountId": bad_debt, "date": d}, auth)
    call("POST", f"/sale-invoices/{can_id}/cancel-writeoff", {}, auth)

    # Sweep: every written-off invoice in the company, plus the cancelled one.
    res = call("GET", "/sale-invoices?page_size=500", auth=auth)
    invoices = res.get("sales_invoices") or res.get("data") or []
    written = [i for i in invoices if a4_get(i, "is_writtenoff") or a4_get(i, "writtenoff_at")]
    written.append(call("GET", f"/sale-invoices/{can_id}", auth=auth))
    written.append(call("GET", f"/sale-invoices/{inv_id}", auth=auth))
    bad = [msg for ok, msg in (p9b_writeoff_ok(i) for i in written) if not ok]
    tb = c1_tb()
    check("P9b every written-off invoice has a balanced write-off entry equal to its written-off amount; "
          "cancelled ones net to zero", len(written) >= 2 and not bad and near(tb[0], tb[1]),
          f"checked={len(written)} bad={bad[:3]} tb={tb}")


try:
    p9b_checks()
except RuntimeError as e:
    check("P9b bad-debt write-off checks ran without an API error", False, str(e)[:300])
# ==== end P9b G22 ====

# ---- Ops M8 G38 transaction import (design/m8-g38-import.md) ----
# Fresh company: imports journal entries, expenses, estimates, sales receipts and credit memos from CSV through
# /ob/migration/qbo/:resource, then ties the ledger out to the worked example in the design note.
G38_FILES = {
    "journal-entries": "\n".join([
        "Journal no,Journal date,Account,Debits,Credits,Description",
        "G38-JE-1,01/15/2025,G38 Supplies,120.50,,Paper",
        "G38-JE-1,01/15/2025,G38 Checking,,120.50,",
        "G38-JE-2,01/16/2025,G38 Checking,300.00,,",
        ",,G38 Sales,,250.00,",
        ",,G38 Other Income,,50.00,"]),
    "expenses": "\n".join([
        "Ref no,Payment date,Payment account,Payee,Expense account,Amount,Description",
        "G38-EXP-1,01/20/2025,G38 Checking,Ink Depot,G38 Supplies,50.00,Toner",
        "G38-EXP-1,01/20/2025,G38 Checking,Ink Depot,G38 Meals,25.25,Lunch"]),
    "estimates": "\n".join([
        "Estimate no,Customer,Estimate date,Expiration date,Product/Service,Qty,Rate",
        "G38-EST-1,Harbor Florist,02/01/2025,03/01/2025,G38 Consulting,3,40.00"]),
    "sales-receipts": "\n".join([
        "Sales receipt no,Customer,Date,Deposit to,Product/Service,Qty,Rate,Amount",
        "G38-SR-1,Harbor Florist,02/02/2025,G38 Checking,G38 Consulting,2,40.00,80.00"]),
    "credit-memos": "\n".join([
        "Credit memo no,Customer,Date,Product/Service,Amount",
        "G38-CM-1,Harbor Florist,02/03/2025,G38 Consulting,15.00"]),
}
G38_REF_TYPE = {"journal-entries": "Journal", "expenses": "Expense", "sales-receipts": "SaleReceipt",
                "credit-memos": "CreditNote"}


def g38_id(resp):
    return resp.get("id") or (resp.get("data") or {}).get("id")


def g38_tb(a):
    tbd = call("GET", f"/reports/trial-balance-sheet?fromDate=2025-01-01&toDate={time.strftime('%Y-%m-%d')}", auth=a)["data"]
    # Report cells may be plain numbers or {amount: ...} objects; m7_amt unwraps both.
    by_name = {r.get("name"): m7_amt(r.get("balance")) for r in tbd.get("accounts", [])}
    tot = tbd.get("total") or {}
    return by_name, {"debit": m7_amt(tot.get("debit")), "credit": m7_amt(tot.get("credit"))}


def g38_checks():
    a = m1_new_company()
    for name, typ in (("G38 Checking", "bank"), ("G38 Supplies", "expense"), ("G38 Meals", "expense"),
                      ("G38 Sales", "income"), ("G38 Other Income", "other-income")):
        call("POST", "/accounts", {"name": name, "accountType": typ}, a)
    sales_id = (m1_account(a, name="G38 Sales") or {}).get("id")
    call("POST", "/customers", {"customerType": "business", "displayName": "Harbor Florist", "currencyCode": "USD"}, a)
    call("POST", "/vendors", {"displayName": "Ink Depot", "currencyCode": "USD"}, a)
    call("POST", "/items", {"name": "G38 Consulting", "type": "service", "sellable": True, "purchasable": False,
                            "sellPrice": 40, "sellAccountId": sales_id}, a)

    # An unbalanced journal: the dry run names the row problem and the commit writes nothing.
    bad = "Journal no,Date,Account,Debit,Credit\nG38-BAD,2025-01-10,G38 Checking,10.00,\nG38-BAD,2025-01-10,G38 Sales,,9.99\n"
    st, dr = m1_req("POST", "/ob/migration/qbo/journal-entries/dry-run", {"content": bad}, a)
    codes = [e.get("code") for r in dr.get("rows", []) for e in r.get("errors", [])]
    check("G38 dry run refuses an unbalanced journal (JOURNAL_UNBALANCED)", st == 200 and codes == ["JOURNAL_UNBALANCED"],
          f"{st} {codes}")
    st, r = m1_req("POST", "/ob/migration/qbo/journal-entries/commit", {"content": bad}, a)
    check("G38 commit of an unbalanced journal writes nothing (IMPORT_VALIDATION_FAILED)",
          st == 400 and m1_err_code(r) == "IMPORT_VALIDATION_FAILED", f"{st} {m1_err_code(r)}")

    created = {}
    for resource, content in G38_FILES.items():
        st, dr = m1_req("POST", f"/ob/migration/qbo/{resource}/dry-run", {"content": content}, a)
        check(f"G38 {resource} dry run is clean", st == 200 and dr.get("error_rows") == 0 and dr.get("total_rows", 0) >= 1,
              f"{st} {[r.get('errors') for r in dr.get('rows', []) if r.get('errors')]}"[:300])
        st, cm = m1_req("POST", f"/ob/migration/qbo/{resource}/commit", {"content": content}, a)
        created[resource] = [r.get("id") for r in cm.get("rows", [])]
        check(f"G38 {resource} commit creates every transaction",
              st == 200 and cm.get("failed") == 0 and cm.get("created") == dr.get("total_rows"),
              f"{st} created={cm.get('created')} failed={cm.get('failed')} "
              f"{[r.get('error') for r in cm.get('rows', []) if r.get('error')]}"[:300])

    # Every imported posting balances on its own (Dr = Cr per transaction).
    for resource, ref_type in G38_REF_TYPE.items():
        for ref_id in created.get(resource, []):
            rows = call("GET", f"/reports/transactions-by-reference?referenceType={ref_type}&referenceId={ref_id}",
                        auth=a).get("transactions", [])
            # debit/credit come back as {amount: ...} objects (see c1u_legs); m7_amt unwraps them.
            dr_, cr_ = sum(m7_amt(x.get("debit")) for x in rows), sum(m7_amt(x.get("credit")) for x in rows)
            check(f"G38 imported {resource} #{ref_id} posts balanced entries", bool(rows) and near(dr_, cr_),
                  f"debit={dr_} credit={cr_} legs={len(rows)}")

    bal, total = g38_tb(a)
    want = {"G38 Checking": 184.25, "G38 Supplies": 170.50, "G38 Meals": 25.25, "G38 Sales": -315.00,
            "G38 Other Income": -50.00}
    got = {k: bal.get(k) for k in want}
    check("G38 imported ledger matches the worked example (Checking 184.25, Supplies 170.50, Meals 25.25, "
          "Sales 315.00 Cr, Other Income 50.00 Cr)", all(near(got[k] or 0, v) for k, v in want.items()), f"{got}")
    check("G38 trial balance balances after the import", near(total["debit"], total["credit"]),
          f"debit={total['debit']} credit={total['credit']}")

    # Re-committing every file edits the same records: nothing new, ledger unchanged.
    again = 0
    for resource, content in G38_FILES.items():
        st, cm = m1_req("POST", f"/ob/migration/qbo/{resource}/commit", {"content": content}, a)
        again += cm.get("created", 99) if st == 200 and cm.get("failed") == 0 else 99
    bal2, total2 = g38_tb(a)
    check("G38 re-committing every file creates nothing and leaves the ledger unchanged",
          again == 0 and all(near(bal2.get(k) or 0, bal.get(k) or 0) for k in want)
          and near(total2["debit"], total["debit"]), f"created={again} {[(k, bal2.get(k)) for k in want]}")
    est = m1_list(a, "/sale-estimates?page_size=50", "sales_estimates")
    check("G38 estimate imported once (non-posting)", len(est) == 1, f"estimates={len(est)}")


g38_checks()
# ---- end Ops M8 G38 ----

# ---- Ops M8 G38 slice 2 (design/m8-g38-import.md, "Slice 2") ----
# Fresh company: payments received and bill payments applied to open invoices and bills (never more than is due),
# vendor credits, a journal without a number, item categories and tax rates, each committed twice (idempotent).
def g38s2_file(lines):
    return "\n".join(lines)


def g38s2_checks():
    a = m1_new_company()
    for name, typ in (("S2 Checking", "bank"), ("S2 Supplies", "expense"), ("S2 Sales", "income")):
        call("POST", "/accounts", {"name": name, "accountType": typ}, a)
    acc = {n: (m1_account(a, name=n) or {}).get("id") for n in ("S2 Checking", "S2 Supplies", "S2 Sales")}
    cust = g38_id(call("POST", "/customers", {"customerType": "business", "displayName": "Cove Studio",
                                              "currencyCode": "USD"}, a))
    vend = g38_id(call("POST", "/vendors", {"displayName": "Slate Paper", "currencyCode": "USD"}, a))
    sell = g38_id(call("POST", "/items", {"name": "S2 Design", "type": "service", "sellable": True,
                                          "purchasable": False, "sellPrice": 100, "sellAccountId": acc["S2 Sales"]}, a))
    buy = g38_id(call("POST", "/items", {"name": "S2 Paper", "type": "service", "sellable": False,
                                         "purchasable": True, "costPrice": 12, "costAccountId": acc["S2 Supplies"]}, a))
    day = "2025-03-01"
    inv = g38_id(call("POST", "/sale-invoices", {"customerId": cust, "invoiceDate": day, "dueDate": day,
                                                  "delivered": True, "invoiceNo": "S2-INV-1",
                                                  "entries": [{"index": 1, "itemId": sell, "rate": 100,
                                                               "quantity": 1}]}, a))
    bill = g38_id(call("POST", "/bills", {"vendorId": vend, "billDate": day, "dueDate": day, "billNumber": "S2-BILL-1",
                                          "open": True, "entries": [{"index": 1, "itemId": buy, "rate": 60,
                                                                     "quantity": 1}]}, a))

    files = {
        "payments-received": g38s2_file([
            "Payment no,Date,Customer,Deposit to,Invoice no,Amount",
            "S2-PAY-1,03/05/2025,Cove Studio,S2 Checking,S2-INV-1,70.00"]),
        "bill-payments": g38s2_file([
            "Check no,Date,Vendor,Payment account,Bill no,Amount",
            "S2-BP-1,03/06/2025,Slate Paper,S2 Checking,S2-BILL-1,60.00"]),
        "vendor-credits": g38s2_file([
            "Vendor credit no,Vendor,Date,Product/Service,Qty,Rate",
            "S2-VC-1,Slate Paper,03/07/2025,S2 Paper,1,12.00"]),
        "journal-entries": g38s2_file([
            "Date,Account,Debit,Credit",
            "03/08/2025,S2 Supplies,5.00,",
            "03/08/2025,S2 Checking,,5.00"]),
    }
    ref_type = {"payments-received": "PaymentReceive", "bill-payments": "BillPayment",
                "vendor-credits": "VendorCredit", "journal-entries": "Journal"}
    created = {}
    for resource, content in files.items():
        st, dr = m1_req("POST", f"/ob/migration/qbo/{resource}/dry-run", {"content": content}, a)
        check(f"G38 slice 2 {resource} dry run is clean", st == 200 and dr.get("error_rows") == 0,
              f"{st} {[r.get('errors') for r in dr.get('rows', []) if r.get('errors')]}"[:300])
        st, cm = m1_req("POST", f"/ob/migration/qbo/{resource}/commit", {"content": content}, a)
        created[resource] = [r.get("id") for r in cm.get("rows", [])]
        check(f"G38 slice 2 {resource} commit creates every transaction",
              st == 200 and cm.get("failed") == 0 and cm.get("created") == 1 and cm.get("next_batch_start") is None,
              f"{st} {cm.get('created')} {[r.get('error') for r in cm.get('rows', []) if r.get('error')]}"[:300])

    # A payment never exceeds the open balance: 30.00 is left on the invoice, so 40.00 more is refused.
    over = g38s2_file(["Payment no,Date,Customer,Deposit to,Invoice no,Amount",
                       "S2-PAY-2,03/09/2025,Cove Studio,S2 Checking,S2-INV-1,40.00"])
    st, dr = m1_req("POST", "/ob/migration/qbo/payments-received/dry-run", {"content": over}, a)
    codes = [e.get("code") for r in dr.get("rows", []) for e in r.get("errors", [])]
    check("G38 slice 2 refuses a payment over the open balance (PAYMENT_EXCEEDS_BALANCE)",
          st == 200 and codes == ["PAYMENT_EXCEEDS_BALANCE"], f"{st} {codes}")
    st, r = m1_req("POST", "/ob/migration/qbo/payments-received/commit", {"content": over}, a)
    check("G38 slice 2 over-payment commit writes nothing", st == 400 and m1_err_code(r) == "IMPORT_VALIDATION_FAILED",
          f"{st} {m1_err_code(r)}")
    # Two payments in one file that each fit but together exceed the 30.00 still due: refused, nothing written.
    pair = g38s2_file(["Payment no,Date,Customer,Deposit to,Invoice no,Amount",
                       "S2-PAY-3,03/09/2025,Cove Studio,S2 Checking,S2-INV-1,20.00",
                       "S2-PAY-4,03/10/2025,Cove Studio,S2 Checking,S2-INV-1,20.00"])
    st, dr = m1_req("POST", "/ob/migration/qbo/payments-received/dry-run", {"content": pair}, a)
    codes = [[e.get("code") for e in r.get("errors", [])] for r in dr.get("rows", [])]
    check("G38 slice 2 refuses two payments that together exceed the invoice due",
          st == 200 and codes == [[], ["PAYMENT_EXCEEDS_BALANCE"]], f"{st} {codes}")
    st, r = m1_req("POST", "/ob/migration/qbo/payments-received/commit", {"content": pair}, a)
    due_after = float(a4_get(call("GET", f"/sale-invoices/{inv}", auth=a), "due_amount") or 0)
    check("G38 slice 2 refused over-payments write nothing and the invoice due stays 30.00 (never below zero)",
          st == 400 and m1_err_code(r) == "IMPORT_VALIDATION_FAILED" and due_after >= 0 and near(due_after, 30.0),
          f"{st} {m1_err_code(r)} due={due_after}")

    for resource, typ in ref_type.items():
        for ref_id in created.get(resource, []):
            rows = call("GET", f"/reports/transactions-by-reference?referenceType={typ}&referenceId={ref_id}",
                        auth=a).get("transactions", [])
            dr_, cr_ = sum(m7_amt(x.get("debit")) for x in rows), sum(m7_amt(x.get("credit")) for x in rows)
            check(f"G38 slice 2 imported {resource} #{ref_id} posts balanced entries", bool(rows) and near(dr_, cr_),
                  f"debit={dr_} credit={cr_} legs={len(rows)}")

    inv_due = float(a4_get(call("GET", f"/sale-invoices/{inv}", auth=a), "due_amount") or 0)
    bill_due = float(a4_get(call("GET", f"/bills/{bill}", auth=a), "due_amount") or 0)
    check("G38 slice 2 payments reduce the open balances (invoice 30.00 due, bill paid)",
          near(inv_due, 30.0) and near(bill_due, 0.0), f"invoice={inv_due} bill={bill_due}")
    bal, total = g38_tb(a)
    want = {"S2 Checking": 70 - 60 - 5, "S2 Supplies": 60 - 12 + 5, "S2 Sales": -100}
    got = {k: bal.get(k) for k in want}
    check("G38 slice 2 ledger matches the worked example (Checking 5.00, Supplies 53.00, Sales 100.00 Cr)",
          all(near(got[k] or 0, v) for k, v in want.items()), f"{got}")
    check("G38 slice 2 trial balance balances", near(total["debit"], total["credit"]),
          f"debit={total['debit']} credit={total['credit']}")

    # A journal without a number gets one (the engine's next journal number, or IMP-<hash of its key> when
    # auto-numbering is off): the engine refuses a journal with none (MANUAL_JOURNAL_NO_REQUIRED).
    je_ids = [i for i in created.get("journal-entries", []) if i]
    je_no = a4_get(call("GET", f"/manual-journals/{je_ids[0]}", auth=a), "journal_number") if je_ids else None
    check("G38 slice 2 a journal imported without a number gets a journal number", bool(je_no), f"{je_ids} {je_no!r}")

    again, recommit = 0, {}
    for resource, content in files.items():
        st, cm = m1_req("POST", f"/ob/migration/qbo/{resource}/commit", {"content": content}, a)
        ok = st == 200 and cm.get("failed") == 0
        again += cm.get("created", 0) if ok else 0
        recommit[resource] = (st, cm.get("created"), cm.get("updated"), cm.get("failed"))
    bal2, _ = g38_tb(a)
    inv_due2 = float(a4_get(call("GET", f"/sale-invoices/{inv}", auth=a), "due_amount") or 0)
    je_no2 = a4_get(call("GET", f"/manual-journals/{je_ids[0]}", auth=a), "journal_number") if je_ids else None
    check("G38 slice 2 re-committing creates nothing, edits each record once, and leaves the ledger and open balances unchanged",
          again == 0 and all(v == (200, 0, 1, 0) for v in recommit.values())
          and all(near(bal2.get(k) or 0, bal.get(k) or 0) for k in want) and near(inv_due2, 30.0),
          f"(status, created, updated, failed)={recommit} due={inv_due2} {[(k, bal2.get(k)) for k in want]}")
    check("G38 slice 2 re-committing keeps the imported journal's number", bool(je_no) and je_no2 == je_no,
          f"{je_no!r} -> {je_no2!r}")

    cats = g38s2_file(["Category,Description", "S2 Stationery,Paper goods"])
    first = m1_req("POST", "/ob/migration/qbo/item-categories/commit", {"content": cats}, a)[1]
    second = m1_req("POST", "/ob/migration/qbo/item-categories/commit", {"content": cats}, a)[1]
    check("G38 slice 2 item categories import once and match on re-import",
          first.get("created") == 1 and second.get("created") == 0 and second.get("matched") == 1,
          f"{first.get('created')} {second.get('created')}/{second.get('matched')}")

    rates = g38s2_file(["Tax rate name,Code,Rate", "S2 City,S2-CITY,2.5"])
    st, first = m1_req("POST", "/ob/migration/qbo/tax-rates/commit", {"content": rates}, a)
    if st == 400 and m1_err_code(first) == "SALES_TAX_FEATURE_NOT_ENABLED":
        check("G38 slice 2 tax rates are refused while sales tax is off", True)
    else:
        second = m1_req("POST", "/ob/migration/qbo/tax-rates/commit", {"content": rates}, a)[1]
        changed = g38s2_file(["Tax rate name,Code,Rate", "S2 City,S2-CITY,3"])
        st3, dr3 = m1_req("POST", "/ob/migration/qbo/tax-rates/dry-run", {"content": changed}, a)
        codes3 = [e.get("code") for r in dr3.get("rows", []) for e in r.get("errors", [])]
        check("G38 slice 2 tax rates import once, match on re-import and never change an existing rate",
              st == 200 and first.get("created") == 1 and second.get("matched") == 1 and codes3 == ["TAX_RATE_DIFFERS"],
              f"{st} {first.get('created')} {second.get('matched')} {codes3}")


g38s2_checks()
# ---- end Ops M8 G38 slice 2 ----

# ---- Ops M8 G38 slice 3 (design/m8-g38-import.md, "Slice 3") ----
# Fresh company: a payment and a bill payment larger than what they apply (customer credit, vendor prepayment),
# a discounted credit memo and a vendor credit applied in the file, a discounted sales receipt. Amounts balance,
# unapplied amounts show on the contact, nothing is ever over-applied, and re-committing changes nothing.
def g38s3_checks():
    a = m1_new_company()
    for name, typ in (("S3 Checking", "bank"), ("S3 Supplies", "expense"), ("S3 Sales", "income")):
        call("POST", "/accounts", {"name": name, "accountType": typ}, a)
    acc = {n: (m1_account(a, name=n) or {}).get("id") for n in ("S3 Checking", "S3 Supplies", "S3 Sales")}
    cust = g38_id(call("POST", "/customers", {"customerType": "business", "displayName": "Birch Pottery",
                                              "currencyCode": "USD"}, a))
    vend = g38_id(call("POST", "/vendors", {"displayName": "Fern Linens", "currencyCode": "USD"}, a))
    sell = g38_id(call("POST", "/items", {"name": "S3 Glaze", "type": "service", "sellable": True,
                                          "purchasable": False, "sellPrice": 25, "sellAccountId": acc["S3 Sales"]}, a))
    buy = g38_id(call("POST", "/items", {"name": "S3 Cloth", "type": "service", "sellable": False,
                                         "purchasable": True, "costPrice": 12, "costAccountId": acc["S3 Supplies"]}, a))
    day = "2025-04-01"

    def invoice(no, rate):
        return g38_id(call("POST", "/sale-invoices", {"customerId": cust, "invoiceDate": day, "dueDate": day,
                                                       "delivered": True, "invoiceNo": no,
                                                       "entries": [{"index": 1, "itemId": sell, "rate": rate,
                                                                    "quantity": 1}]}, a))

    def bill(no, rate):
        return g38_id(call("POST", "/bills", {"vendorId": vend, "billDate": day, "dueDate": day, "billNumber": no,
                                              "open": True, "entries": [{"index": 1, "itemId": buy, "rate": rate,
                                                                         "quantity": 1}]}, a))

    inv1, inv2 = invoice("S3-INV-1", 100), invoice("S3-INV-2", 50)
    bill1, bill2 = bill("S3-BILL-1", 80), bill("S3-BILL-2", 30)

    files = {
        "payments-received": g38s2_file([
            "Payment no,Date,Customer,Deposit to,Invoice no,Amount,Total amount",
            "S3-PAY-1,04/05/2025,Birch Pottery,S3 Checking,S3-INV-1,100.00,130.00"]),
        "credit-memos": g38s2_file([
            "Credit memo no,Customer,Date,Product/Service,Qty,Rate,Discount %,Apply to invoice,Amount applied",
            "S3-CM-1,Birch Pottery,04/06/2025,S3 Glaze,1,40.00,10,S3-INV-2,20.00"]),
        "sales-receipts": g38s2_file([
            "Sales receipt no,Customer,Date,Deposit to,Product/Service,Qty,Rate,Discount",
            "S3-SR-1,Birch Pottery,04/07/2025,S3 Checking,S3 Glaze,2,25.00,5.00"]),
        "bill-payments": g38s2_file([
            "Check no,Date,Vendor,Payment account,Bill no,Amount,Total amount",
            "S3-BP-1,04/08/2025,Fern Linens,S3 Checking,S3-BILL-1,80.00,100.00"]),
        "vendor-credits": g38s2_file([
            "Vendor credit no,Vendor,Date,Product/Service,Qty,Rate,Apply to bill,Amount applied",
            "S3-VC-1,Fern Linens,04/09/2025,S3 Cloth,1,12.00,S3-BILL-2,12.00"]),
    }
    ref_type = {"payments-received": "PaymentReceive", "credit-memos": "CreditNote", "sales-receipts": "SaleReceipt",
                "bill-payments": "BillPayment", "vendor-credits": "VendorCredit"}
    created = {}
    for resource, content in files.items():
        st, dr = m1_req("POST", f"/ob/migration/qbo/{resource}/dry-run", {"content": content}, a)
        check(f"G38 slice 3 {resource} dry run is clean", st == 200 and dr.get("error_rows") == 0,
              f"{st} {[r.get('errors') for r in dr.get('rows', []) if r.get('errors')]}"[:300])
        st, cm = m1_req("POST", f"/ob/migration/qbo/{resource}/commit", {"content": content}, a)
        created[resource] = [r.get("id") for r in cm.get("rows", [])]
        check(f"G38 slice 3 {resource} commit creates and applies every transaction",
              st == 200 and cm.get("failed") == 0 and cm.get("created") == 1,
              f"{st} {cm.get('created')} {[r.get('error') for r in cm.get('rows', []) if r.get('error')]}"[:300])

    # Amounts balance: every imported posting has Dr = Cr (discount lines included).
    for resource, typ in ref_type.items():
        for ref_id in created.get(resource, []):
            rows = call("GET", f"/reports/transactions-by-reference?referenceType={typ}&referenceId={ref_id}",
                        auth=a).get("transactions", [])
            dr_, cr_ = sum(m7_amt(x.get("debit")) for x in rows), sum(m7_amt(x.get("credit")) for x in rows)
            check(f"G38 slice 3 imported {resource} #{ref_id} posts balanced entries", bool(rows) and near(dr_, cr_),
                  f"debit={dr_} credit={cr_} legs={len(rows)}")

    def due(path, i):
        return float(a4_get(call("GET", f"/{path}/{i}", auth=a), "due_amount") or 0)

    def state():
        cm_id = (created.get("credit-memos") or [None])[0]
        return {
            "inv1": due("sale-invoices", inv1), "inv2": due("sale-invoices", inv2),
            "bill1": due("bills", bill1), "bill2": due("bills", bill2),
            "credit_left": float(a4_get(call("GET", f"/credit-notes/{cm_id}", auth=a), "credits_remaining") or 0)
            if cm_id else None,
            "customer_credit": float(a4_get(call("GET", f"/ob/customers/{cust}/credits", auth=a), "total") or 0),
            "customer_balance": float(a4_get(call("GET", f"/customers/{cust}", auth=a), "balance") or 0),
            "vendor_balance": float(a4_get(call("GET", f"/vendors/{vend}", auth=a), "balance") or 0),
        }

    s1 = state()
    want = {"inv1": 0, "inv2": 30, "bill1": 0, "bill2": 18, "credit_left": 16, "customer_credit": 30,
            # A/R: invoices 150 - payment 130 - credit memo 36; A/P: bills 110 - payment 100 - vendor credit 12.
            "customer_balance": -16, "vendor_balance": -2}
    check("G38 slice 3 unapplied amounts show on the contact (customer credit 30.00, balances -16.00 and -2.00)",
          all(near(s1[k] or 0, want[k]) for k in ("customer_credit", "customer_balance", "vendor_balance")), f"{s1}")
    check("G38 slice 3 credits apply only what the file names (S3-INV-2 30.00 due, S3-BILL-2 18.00 due, "
          "16.00 left on the credit memo)",
          all(near(s1[k] or 0, want[k]) for k in ("inv1", "inv2", "bill1", "bill2", "credit_left")), f"{s1}")

    # No over-application: a second credit memo applying more than S3-INV-2 still owes is refused, nothing written.
    over = g38s2_file(["Credit memo no,Customer,Date,Product/Service,Amount,Apply to invoice,Amount applied",
                       "S3-CM-2,Birch Pottery,04/10/2025,S3 Glaze,40.00,S3-INV-2,30.01"])
    st, dr = m1_req("POST", "/ob/migration/qbo/credit-memos/dry-run", {"content": over}, a)
    codes = [e.get("code") for r in dr.get("rows", []) for e in r.get("errors", [])]
    check("G38 slice 3 refuses a credit applied over the invoice balance (CREDIT_EXCEEDS_BALANCE)",
          st == 200 and codes == ["CREDIT_EXCEEDS_BALANCE"], f"{st} {codes}")
    st, r = m1_req("POST", "/ob/migration/qbo/credit-memos/commit", {"content": over}, a)
    check("G38 slice 3 over-applied credit commit writes nothing (invoice due stays 30.00)",
          st == 400 and m1_err_code(r) == "IMPORT_VALIDATION_FAILED" and near(due("sale-invoices", inv2), 30),
          f"{st} {m1_err_code(r)}")

    bal, total = g38_tb(a)
    ledger = {"S3 Checking": 130 + 45 - 100, "S3 Sales": -(100 + 50) + 40 - 50}
    check("G38 slice 3 ledger matches the worked example (Checking 75.00, Sales 160.00 Cr)",
          all(near(bal.get(k) or 0, v) for k, v in ledger.items()), f"{[(k, bal.get(k)) for k in ledger]}")
    check("G38 slice 3 trial balance balances", near(total["debit"], total["credit"]),
          f"debit={total['debit']} credit={total['credit']}")

    recommit = {}
    for resource, content in files.items():
        st, cm = m1_req("POST", f"/ob/migration/qbo/{resource}/commit", {"content": content}, a)
        recommit[resource] = (st, cm.get("created"), cm.get("updated"), cm.get("failed"))
    s2 = state()
    bal2, _ = g38_tb(a)
    check("G38 slice 3 re-committing creates and applies nothing, and leaves balances and credits unchanged",
          all(v == (200, 0, 1, 0) for v in recommit.values())
          and all(near(s2[k] or 0, s1[k] or 0) for k in s1)
          and all(near(bal2.get(k) or 0, bal.get(k) or 0) for k in ledger),
          f"{recommit} {s1} -> {s2}"[:400])


g38s3_checks()
# ---- end Ops M8 G38 slice 3 ----

# ---- Aging as of a past date ----
# Documents dated 40 days ago and settled 5 days ago are open in a report dated 20 days ago. Compares the change in
# every report with the change in the balance sheet, so documents posted by earlier checks do not matter.
def aging_asof_state(as_of, cust, vend):
    bs = call("GET", f"/reports/balance-sheet?fromDate={as_of[:4]}-01-01&toDate={as_of}&basis=accrual", auth=auth)["data"]
    accounts_ = call("GET", "/accounts?structure=flat", auth=auth).get("accounts", [])
    ids = {t: {a["id"] for a in accounts_ if c3_g(a, "account_type") == t}
           for t in ("accounts-receivable", "accounts-payable")}
    cells = {n.get("id"): float((n.get("total") or {}).get("amount") or 0) for n in c3_account_nodes(bs)}
    total = lambda path: call("GET", f"/reports/{path}?asDate={as_of}", auth=auth)["data"]["total"]
    ar, ap = total("receivable-aging-summary"), total("payable-aging-summary")
    st = call("GET", f"/ob/customers/{cust}/statement?statementType=open_item&statementDate={as_of}&endDate={as_of}",
              auth=auth)
    return {
        "bs_ar": sum(cells.get(i, 0) for i in ids["accounts-receivable"]),
        "bs_ap": sum(cells.get(i, 0) for i in ids["accounts-payable"]),
        "ar": float(ar["total"]["amount"]), "ap": float(ap["total"]["amount"]),
        "ar_1_30": float(ar["aging"][0]["total"]["amount"]), "ap_1_30": float(ap["aging"][0]["total"]["amount"]),
        "open_ar": float(c3_g(c3_ob("open-documents", f"type=invoice&asDate={as_of}").get("totals"), "open_balance") or 0),
        "open_ap": float(c3_g(c3_ob("open-documents", f"type=bill&asDate={as_of}").get("totals"), "open_balance") or 0),
        "statement": float(c3_g(c3_g(st, "reconciliation"), "open_item_total") or 0),
    }


def aging_asof_checks():
    doc_day, as_of, paid_day = a4_add_days(d, -40), a4_add_days(d, -20), a4_add_days(d, -5)
    tag = secrets.token_hex(2)
    new_id = lambda r: r.get("id") or (r.get("data") or {}).get("id")
    cust = new_id(call("POST", "/customers", {"customerType": "business", "displayName": f"Asof Customer {tag}",
                                              "currencyCode": "USD"}, auth))
    vend = new_id(call("POST", "/vendors", {"displayName": f"Asof Vendor {tag}", "currencyCode": "USD"}, auth))
    days = (as_of, d)
    before = {day: aging_asof_state(day, cust, vend) for day in days}

    due = a4_add_days(doc_day, 10)  # 10 days past due on as_of, 30 on d
    paid, credited, written = [a4_get(a4_invoice(cust, amt, invoiceDate=doc_day, dueDate=due,
                                                 invoiceNo=f"ASOF-{tag}-{amt}"), "id") for amt in (300, 200, 70)]
    a4_invoice(cust, 999, invoiceDate=paid_day, dueDate=paid_day, invoiceNo=f"ASOF-{tag}-LATE")
    call("POST", "/bills", {"vendorId": vend, "billDate": doc_day, "dueDate": due, "billNumber": f"ASOF-B-{tag}",
                            "exchangeRate": 1, "open": True,
                            "entries": [{"index": 1, "itemId": item_id, "rate": 110, "quantity": 1}]}, auth)
    # The unpaid document is read first: settling it later must not change the report for as_of.
    unpaid = aging_asof_state(as_of, cust, vend)
    uf_id = a4_get(a5_unwrap(call("GET", "/ob/undeposited-funds", auth=auth)), "id")
    call("POST", "/payments-received", {"customerId": cust, "paymentDate": paid_day, "depositAccountId": uf_id,
                                        "paymentReceiveNo": f"ASOF-P-{tag}", "amount": 350,
                                        "entries": [{"invoiceId": paid, "paymentAmount": 300},
                                                    {"invoiceId": credited, "paymentAmount": 50}]}, auth)
    bad_debt = next(a["id"] for a in call("GET", "/accounts?structure=flat", auth=auth).get("accounts", [])
                    if c3_g(a, "account_type") == "expense")
    call("POST", f"/sale-invoices/{written}/writeoff", {"expenseAccountId": bad_debt, "date": paid_day,
                                                        "reason": "as-of check"}, auth)
    bills = c3_ob("open-documents", f"type=bill&asDate={d}&contactIds={vend}")
    bill_id = next(r["link"] for s_ in bills["rows"] for r in (s_.get("children") or []) if r.get("link"))
    bill_id = c3_g(bill_id, "reference_id")
    call("POST", "/bill-payments", {"vendorId": vend, "paymentAccountId": bank["id"], "paymentDate": paid_day,
                                    "paymentNumber": f"ASOF-BP-{tag}",
                                    "entries": [{"billId": bill_id, "paymentAmount": 110}]}, auth)
    after = {day: aging_asof_state(day, cust, vend) for day in days}
    delta = {day: {k: after[day][k] - before[day][k] for k in after[day]} for day in days}
    check("aging as of: settling documents later does not change the back-dated reports",
          all(near(after[as_of][k], unpaid[k]) for k in unpaid), f"{unpaid} -> {after[as_of]}"[:400])
    for day, want_ar, want_ap in ((as_of, 570, 110), (d, 1149, 0)):
        x = delta[day]
        check(f"aging as of: A/R aging == open invoices == statement == balance sheet A/R ({want_ar})",
              all(near(x[k], want_ar) for k in ("ar", "open_ar", "statement", "bs_ar")), f"{day} {x}")
        check(f"aging as of: A/P aging == unpaid bills == balance sheet A/P ({want_ap})",
              all(near(x[k], want_ap) for k in ("ap", "open_ap", "bs_ap")), f"{day} {x}")
    check("aging as of: buckets count days from the report date (10 days past due)",
          near(delta[as_of]["ar_1_30"], 570) and near(delta[as_of]["ap_1_30"], 110), f"{delta[as_of]}")


def aging_asof_followup_checks(fc):
    """Credits, a refund, a void and foreign currency, all dated after the report date (20 days ago). The
    report for that date must not change when they are posted; today's report must see them. A/R and A/P
    aging, open invoices, the statement and the balance sheet are compared by their change."""
    doc_day, as_of, later = a4_add_days(d, -40), a4_add_days(d, -20), a4_add_days(d, -5)
    tag = secrets.token_hex(2)
    new_id = lambda r: r.get("id") or (r.get("data") or {}).get("id")
    mk_cust = lambda cur: new_id(call("POST", "/customers", {"customerType": "business", "currencyCode": cur,
                                                             "displayName": f"Asof2 {cur} Customer {tag}"}, auth))
    mk_vend = lambda cur: new_id(call("POST", "/vendors", {"displayName": f"Asof2 {cur} Vendor {tag}",
                                                           "currencyCode": cur}, auth))
    line = lambda amount: [{"index": 1, "itemId": item_id, "rate": amount, "quantity": 1}]
    cust, vend, fcust, fvend = mk_cust("USD"), mk_vend("USD"), mk_cust(fc), mk_vend(fc)
    days = (as_of, d)
    states = lambda c, v: {day: aging_asof_state(day, c, v) for day in days}
    before = states(cust, vend)
    due = a4_add_days(doc_day, 10)

    # Customer: invoice 200; credit memo 40 (dated with the invoice) refunded later; credit memo 30 dated and
    # applied later; an invoice of 80 voided today (it never counts, on either date).
    inv = a4_get(a4_invoice(cust, 200, invoiceDate=doc_day, dueDate=due, invoiceNo=f"ASOF2-{tag}"), "id")
    voided = a4_get(a4_invoice(cust, 80, invoiceDate=doc_day, dueDate=due, invoiceNo=f"ASOF2-V-{tag}"), "id")
    cm_refunded = new_id(call("POST", "/credit-notes", {"customerId": cust, "creditNoteDate": doc_day, "open": True,
                                                        "creditNoteNumber": f"ASOF2-CM1-{tag}",
                                                        "entries": line(40)}, auth))
    cm_applied = new_id(call("POST", "/credit-notes", {"customerId": cust, "creditNoteDate": later, "open": True,
                                                       "creditNoteNumber": f"ASOF2-CM2-{tag}",
                                                       "entries": line(30)}, auth))
    # Vendor: bill 110; vendor credit 25 dated and applied later.
    bill = new_id(call("POST", "/bills", {"vendorId": vend, "billDate": doc_day, "dueDate": due, "open": True,
                                          "billNumber": f"ASOF2-B-{tag}", "exchangeRate": 1,
                                          "entries": line(110)}, auth))
    vc = new_id(call("POST", "/vendor-credits", {"vendorId": vend, "vendorCreditDate": later, "open": True,
                                                 "vendorCreditNumber": f"ASOF2-VC-{tag}", "entries": line(25)}, auth))
    # A void takes the document out of every report for every date (the ledger rows go), aging and balance
    # sheet alike, so it is done before the snapshot; the checks below show it never counts on either date.
    call("POST", f"/sale-invoices/{voided}/void", {"reason": "as-of void check"}, auth)
    unsettled = states(cust, vend)
    call("POST", f"/credit-notes/{cm_applied}/apply-invoices", {"entries": [{"invoiceId": inv, "amount": 30}]}, auth)
    call("POST", f"/credit-notes/{cm_refunded}/refunds",
         {"fromAccountId": bank["id"], "amount": 40, "date": later}, auth)
    call("POST", f"/vendor-credits/{vc}/apply-to-bills", {"entries": [{"billId": bill, "amount": 25}]}, auth)

    after = states(cust, vend)
    delta = {day: {k: after[day][k] - before[day][k] for k in after[day]} for day in days}

    # Foreign currency, read apart from the group above: invoice 100 at 1.10 and bill 100 at 1.10, each part-paid later at 1.12.
    fbefore_snapshot = states(fcust, fvend)
    finv = a4_get(a4_invoice(fcust, 100, invoiceDate=doc_day, dueDate=due, invoiceNo=f"ASOF2-F-{tag}",
                             exchangeRate=1.1), "id")
    fbill = new_id(call("POST", "/bills", {"vendorId": fvend, "billDate": doc_day, "dueDate": due, "open": True,
                                           "billNumber": f"ASOF2-FB-{tag}", "exchangeRate": 1.1,
                                           "entries": line(100)}, auth))
    fbefore = fbefore_snapshot
    funsettled = states(fcust, fvend)
    call("POST", "/payments-received", {"customerId": fcust, "paymentDate": later, "depositAccountId": bank["id"],
                                        "exchangeRate": 1.12, "paymentReceiveNo": f"ASOF2-FP-{tag}",
                                        "entries": [{"invoiceId": finv, "paymentAmount": 60}]}, auth)
    call("POST", "/bill-payments", {"vendorId": fvend, "paymentAccountId": bank["id"], "paymentDate": later,
                                    "exchangeRate": 1.12, "paymentNumber": f"ASOF2-FBP-{tag}",
                                    "entries": [{"billId": fbill, "paymentAmount": 40}]}, auth)

    fafter = states(fcust, fvend)
    fdelta = {day: {k: fafter[day][k] - fbefore[day][k] for k in fafter[day]} for day in days}
    check("aging as of (credits, refund): later credit use and refund leave the back-dated report as it was",
          all(near(after[as_of][k], unsettled[as_of][k]) for k in unsettled[as_of]),
          f"{unsettled[as_of]} -> {after[as_of]}"[:400])
    x = delta[as_of]
    # Invoices: 200. The ledger and the aging also hold the open 40 credit memo (the 30 one does not exist yet).
    check("aging as of (credits, refund, void): open invoices == 200; A/R aging == balance sheet A/R == 200 less the "
          "open 40 credit", near(x["open_ar"], 200) and all(near(x[k], 160) for k in ("ar", "bs_ar")), f"{x}")
    x = delta[d]
    check("aging as of (credits, refund, void): today A/R aging == open invoices == statement == balance sheet "
          "A/R == 170 (200 less the 30 credit; the refunded credit and the voided invoice are gone)",
          all(near(x[k], 170) for k in ("ar", "open_ar", "statement", "bs_ar")), f"{x}")
    check("aging as of (vendor credit): A/P aging == unpaid bills == balance sheet A/P == 110 as of the report date, "
          "85 today", all(near(delta[as_of][k], 110) for k in ("ap", "open_ap", "bs_ap"))
          and all(near(delta[d][k], 85) for k in ("ap", "open_ap", "bs_ap")), f"{delta}")
    check("aging as of (foreign currency): later payments leave the back-dated reports as they were",
          all(near(fafter[as_of][k], funsettled[as_of][k]) for k in funsettled[as_of]),
          f"{funsettled[as_of]} -> {fafter[as_of]}"[:400])
    for day, ar, ap in ((as_of, 110, 110), (d, 44, 66)):
        x = fdelta[day]
        check(f"aging as of (foreign currency): {day} A/R aging == open invoices == balance sheet A/R == {ar} and "
              f"A/P aging == unpaid bills == balance sheet A/P == {ap} in home currency",
              all(near(x[k], ar) for k in ("ar", "open_ar", "bs_ar"))
              and all(near(x[k], ap) for k in ("ap", "open_ap", "bs_ap")), f"{day} {x}")



try:
    aging_asof_checks()
    aging_asof_followup_checks(fx_ctx["fc"])
except Exception as e:  # reported as a failed check
    check("aging as of: checks ran without an error", False, f"{type(e).__name__}: {e}"[:300])
try:  # its own try: a failure here must not hide, or be hidden by, the checks above
    cb_fx_checks(fx_ctx["fc"])
except Exception as e:  # reported as a failed check
    check("foreign-currency checks ran without an error", False, f"{type(e).__name__}: {e}"[:300])
# ---- end aging as of a past date ----

# ---- Edited documents keep their ledger in step ----
# Each posted document type that can be edited: the ledger entries balance and equal the document, when it is created and
# again after an edit of the open document. The edit changes the amount, the lines and the date and leaves the post flag
# out, as a client may. A journal that was not rewritten still balances, so the total and the date are compared too.
def edit_gl_state(ref_type, ref_id):
    """(debits, credits, dates) of the accrual entries posted for one document."""
    rows = call("GET", f"/reports/transactions-by-reference?referenceType={ref_type}&referenceId={ref_id}"
                       "&basis=accrual", auth=auth).get("transactions") or []
    day = lambda v: str((v or {}).get("date") if isinstance(v, dict) else v)[:10]
    return (round(sum(m7_amt(r.get("debit")) for r in rows), 2), round(sum(m7_amt(r.get("credit")) for r in rows), 2),
            sorted({day(r.get("date")) for r in rows}))


def edit_gl_checks():
    tag = secrets.token_hex(3)
    d0, d1 = a4_add_days(d, -1), d
    new_id = lambda path, body: a4_get(call("POST", path, body, auth), "id")
    cust = new_id("/customers", {"customerType": "business", "displayName": f"Edit GL Customer {tag}",
                                 "currencyCode": "USD"})
    vend = new_id("/vendors", {"displayName": f"Edit GL Vendor {tag}", "currencyCode": "USD"})
    stock = new_id("/items", {"name": f"Edit GL Stock {tag}", "type": "inventory", "sellable": True,
                              "purchasable": True, "sellPrice": 20, "costPrice": 10,
                              "sellAccountId": acct("Sales of Product Income"),
                              "costAccountId": acct("Cost of Goods Sold"),
                              "inventoryAccountId": acct("Inventory Asset")})
    rent, supplies = acct("Rent"), acct("Office expenses")
    # Created: 1 x 100.00. Edited: 2 x 125.50 + 1 x 30.00 = 281.00.
    old, new = [(1, 100)], [(2, 125.5), (1, 30)]
    items = lambda rows: [{"index": i, "itemId": item_id, "quantity": n, "rate": r}
                          for i, (n, r) in enumerate(rows, 1)]
    inv = new_id("/sale-invoices", {"customerId": cust, "invoiceDate": d0, "dueDate": d, "delivered": True,
                                    "invoiceNo": f"EGL-PI-{tag}", "entries": items(new)})
    bill = new_id("/bills", {"vendorId": vend, "billDate": d0, "dueDate": d, "open": True, "exchangeRate": 1,
                             "billNumber": f"EGL-PB-{tag}", "entries": items(new)})
    total = lambda rows: round(sum(n * r for n, r in rows), 2)
    # name, path, edit path, ledger reference type, post flag, body(date, rows)
    cases = [
        ("invoice", "/sale-invoices", "/sale-invoices", "SaleInvoice", "delivered", lambda day, rows: {
            "customerId": cust, "invoiceDate": day, "dueDate": d, "invoiceNo": f"EGL-I-{tag}", "entries": items(rows)}),
        ("sales receipt", "/sale-receipts", "/sale-receipts", "SaleReceipt", "closed", lambda day, rows: {
            "customerId": cust, "receiptDate": day, "depositAccountId": bank["id"], "receiptNumber": f"EGL-R-{tag}",
            "entries": items(rows)}),
        ("credit note", "/credit-notes", "/credit-notes", "CreditNote", "open", lambda day, rows: {
            "customerId": cust, "creditNoteDate": day, "creditNoteNumber": f"EGL-C-{tag}", "entries": items(rows)}),
        ("bill", "/bills", "/bills", "Bill", "open", lambda day, rows: {
            "vendorId": vend, "billDate": day, "dueDate": d, "billNumber": f"EGL-B-{tag}", "exchangeRate": 1,
            "entries": items(rows)}),
        ("vendor credit", "/vendor-credits", "/vendor-credits", "VendorCredit", "open", lambda day, rows: {
            "vendorId": vend, "vendorCreditDate": day, "vendorCreditNumber": f"EGL-V-{tag}", "exchangeRate": 1,
            "entries": items(rows)}),
        ("expense", "/expenses", "/expenses", "Expense", "publish", lambda day, rows: {
            "referenceNo": f"EGL-E-{tag}", "paymentDate": day, "paymentAccountId": bank["id"], "exchangeRate": 1,
            "categories": [{"index": i, "expenseAccountId": rent, "amount": n * r}
                           for i, (n, r) in enumerate(rows, 1)]}),
        ("journal entry", "/manual-journals", "/manual-journals", "Journal", "publish", lambda day, rows: {
            "date": day, "journalNumber": f"EGL-J-{tag}",
            "entries": [{"index": 1, "accountId": rent, "debit": total(rows), "credit": 0},
                        {"index": 2, "accountId": supplies, "debit": 0, "credit": total(rows)}]}),
        ("payment received", "/payments-received", "/payments-received", "PaymentReceive", None, lambda day, rows: {
            "customerId": cust, "paymentDate": day, "depositAccountId": bank["id"], "exchangeRate": 1,
            "paymentReceiveNo": f"EGL-P-{tag}", "entries": [{"invoiceId": inv, "paymentAmount": total(rows)}]}),
        ("bill payment", "/bill-payments", "/bill-payments", "BillPayment", None, lambda day, rows: {
            "vendorId": vend, "paymentDate": day, "paymentAccountId": bank["id"], "exchangeRate": 1,
            "paymentNumber": f"EGL-BP-{tag}", "entries": [{"billId": bill, "paymentAmount": total(rows)}]}),
        # An edit without the flag keeps a published adjustment published.
        ("inventory adjustment", "/inventory-adjustments/quick", "/inventory-adjustments", "InventoryAdjustment",
         "publish", lambda day, rows: {
            "date": day, "type": "increment", "adjustmentAccountId": rent, "reason": "Edit GL",
            "referenceNo": f"EGL-A-{tag}", "itemId": stock, "quantity": 1, "cost": total(rows), "publish": False}),
    ]
    for name, path, edit_path, ref_type, flag, body in cases:
        try:
            doc = new_id(path, {**body(d0, old), **({flag: True} if flag else {})})
            got = edit_gl_state(ref_type, doc)
            check(f"edit GL: a new {name} posts balanced entries equal to the document",
                  near(got[0], 100) and near(got[1], 100) and got[2] == [d0], f"#{doc} {got} want 100.00 on {d0}")
            call("PUT", f"{edit_path}/{doc}", body(d1, new), auth)
            got = edit_gl_state(ref_type, doc)
            check(f"edit GL: an edited open {name} has balanced entries equal to the new document",
                  near(got[0], 281) and near(got[1], 281) and got[2] == [d1], f"#{doc} {got} want 281.00 on {d1}")
        except Exception as e:  # one type must not hide the others
            check(f"edit GL: {name} checks ran without an error", False, f"{type(e).__name__}: {e}"[:300])


def draft_stock_checks():
    """Drafts have no stock; a used credit keeps its contact; refunds follow an edited credit in cash basis."""
    tag = secrets.token_hex(3)
    new_id = lambda path, body: a4_get(call("POST", path, body, auth), "id")
    stock = new_id("/items", {"name": f"Draft Stock {tag}", "type": "inventory", "sellable": True,
                              "purchasable": True, "sellPrice": 20, "costPrice": 10,
                              "sellAccountId": acct("Sales of Product Income"),
                              "costAccountId": acct("Cost of Goods Sold"),
                              "inventoryAccountId": acct("Inventory Asset")})

    def on_hand():
        item = call("GET", f"/items/{stock}", auth=auth)
        return float(a4_get(item.get("data") or item, "quantity_on_hand") or 0)

    body = lambda qty, publish: {
        "date": d, "type": "increment", "adjustmentAccountId": acct("Office expenses"), "reason": "Count",
        "referenceNo": f"DS-{tag}", "itemId": stock, "quantity": qty, "cost": 10, "publish": publish}
    path = "/inventory-adjustments"
    adj = new_id(f"{path}/quick", body(4, False))
    got = [on_hand()]
    call("PUT", f"{path}/{adj}", body(6, False), auth)
    got.append(on_hand())
    check("draft stock: a draft adjustment, new or edited, has no stock and no ledger entries",
          got == [0, 0] and edit_gl_state("InventoryAdjustment", adj)[0] == 0, f"on hand {got}")
    call("PUT", f"{path}/{adj}/publish", auth=auth)
    got = edit_gl_state("InventoryAdjustment", adj)
    check("draft stock: publishing writes the stock and the ledger once",
          near(on_hand(), 6) and near(got[0], 60) and near(got[1], 60), f"on hand {on_hand()} {got}")
    call("POST", f"{path}/{adj}/void", {"reason": "invariants"}, auth)
    got = edit_gl_state("InventoryAdjustment", adj)
    check("draft stock: voiding a published adjustment removes its stock and its ledger still balances",
          near(on_hand(), 0) and near(got[0], got[1]), f"on hand {on_hand()} {got}")
    draft = new_id(f"{path}/quick", body(4, False))
    call("DELETE", f"{path}/{draft}", auth=auth)
    check("draft stock: deleting a draft adjustment leaves no stock", near(on_hand(), 0), f"on hand {on_hand()}")

    cust, other = (new_id("/customers", {"customerType": "business", "displayName": f"Draft Stock {n} {tag}",
                                         "currencyCode": "USD"}) for n in ("A", "B"))
    note = lambda who, rows, n: {"customerId": who, "creditNoteDate": d, "creditNoteNumber": f"DS-{n}-{tag}",
                                 "open": True, "entries": [{"index": i, "itemId": it, "quantity": q, "rate": r}
                                                           for i, (it, q, r) in enumerate(rows, 1)]}
    free = new_id("/credit-notes", note(cust, [(stock, 3, 0)], "Z"))
    got = [on_hand()]
    call("POST", f"/credit-notes/{free}/void", {"reason": "invariants"}, auth)
    got.append(on_hand())
    check("draft stock: an open credit note with a zero total returns its stock, voiding it takes it back",
          got == [3, 0], f"on hand {got}")

    cn = new_id("/credit-notes", note(cust, [(item_id, 1, 100)], "C"))
    call("POST", f"/credit-notes/{cn}/refunds", {"fromAccountId": bank["id"], "amount": 40, "date": d,
                                                "exchangeRate": 1, "referenceNo": f"DS-R-{tag}",
                                                "description": "Refund"}, auth)
    a4_expect_error("used credit: the customer of a refunded credit note cannot change",
                    "CREDIT_NOTE_CUSTOMER_CHANGE_NOT_ALLOWED", "PUT", f"/credit-notes/{cn}",
                    note(other, [(item_id, 1, 100)], "C"))
    call("PUT", f"/credit-notes/{cn}", note(cust, [(item_id, 1, 100), (stock, 1, 100)], "C"), auth)
    refunds = call("GET", f"/credit-notes/{cn}/refunds", auth=auth)
    refunds = refunds.get("data", refunds) if isinstance(refunds, dict) else refunds
    ref = a4_get(refunds[0], "id")
    rows = call("GET", f"/reports/transactions-by-reference?referenceType=RefundCreditNote&referenceId={ref}"
                       "&basis=cash", auth=auth).get("transactions") or []
    got = sorted(round(m7_amt(r.get("debit")) - m7_amt(r.get("credit")), 2) for r in rows)
    check("used credit: the cash basis entries of a refund follow the edited credit note",
          got == [-40, 20, 20], f"{got}")


try:
    draft_stock_checks()
except Exception as e:  # reported as a failed check
    check("draft stock: checks ran without an error", False, f"{type(e).__name__}: {e}"[:300])

try:
    edit_gl_checks()
except Exception as e:  # reported as a failed check
    check("edit GL: checks ran without an error", False, f"{type(e).__name__}: {e}"[:300])
# ---- end edited documents keep their ledger in step ----


# ---- bill numbers are unique per vendor ----
def bill_number_checks():
    tag = secrets.token_hex(3)
    vendors = [a4_get(call("POST", "/vendors", {"displayName": f"Bill number {n} {tag}", "currencyCode": "USD"}, auth), "id")
               for n in ("A", "B")]
    body = lambda vendor: {"vendorId": vendor, "billDate": d, "dueDate": d, "billNumber": f"BN-{tag}", "exchangeRate": 1,
                           "entries": [{"index": 1, "itemId": item_id, "rate": 10, "quantity": 1}]}
    call("POST", "/bills", body(vendors[0]), auth)
    second = a4_get(call("POST", "/bills", body(vendors[1]), auth), "id")
    check("bill numbers: two vendors may use the same number", second, f"#{second}")
    a4_expect_error("bill numbers: one vendor cannot use a number twice", "BILL_NUMBER_EXISTS", "POST", "/bills",
                    body(vendors[0]))
    a4_expect_error("bill numbers: a bill cannot move to a vendor that has its number", "BILL_NUMBER_EXISTS", "PUT",
                    f"/bills/{second}", body(vendors[0]))


try:
    bill_number_checks()
except Exception as e:  # reported as a failed check
    check("bill numbers: checks ran without an error", False, f"{type(e).__name__}: {e}"[:300])
# ---- end bill numbers are unique per vendor ----


# ---- negative lines: the tax posts to the opposite side ----
def negative_line_checks():
    tag = secrets.token_hex(3)
    rate = c2_id(call("POST", "/tax-rates", {"name": f"Neg Tax {tag}", "code": f"NEG-{tag}", "rate": 10,
                                             "active": True}, auth))
    line = lambda i, side, account, amount: {"index": i, side: acct(account), "description": f"Line {i}",
                                             "quantity": 1, "rate": amount, "taxRateId": rate}
    call("POST", "/sale-invoices", {
        "customerId": cust_id, "invoiceDate": d, "dueDate": d, "delivered": True, "invoiceNo": f"NEG-I-{tag}",
        "entries": [line(1, "sellAccountId", "Sales of Product Income", 1000),
                    line(2, "sellAccountId", "Sales of Product Income", -200)]}, auth)
    bill = lambda no, amounts: {
        "vendorId": vend_id, "billDate": d, "dueDate": d, "billNumber": f"{no}-{tag}", "exchangeRate": 1, "open": True,
        "entries": [line(i + 1, "costAccountId", "Cost of Goods Sold", a) for i, a in enumerate(amounts)]}
    call("POST", "/bills", bill("NEG-B", [500, -100]), auth)
    total = call("GET", "/reports/trial-balance-sheet" + q, auth=auth)["data"]["total"]
    check("negative lines: trial balance ties with taxed negative lines", near(total["debit"], total["credit"]),
          f"debit={total['debit']} credit={total['credit']}")
    a4_expect_error("negative lines: a bill total cannot be below zero", "BILL_TOTAL_NEGATIVE", "POST", "/bills",
                    bill("NEG-C", [100, -200]))


try:
    negative_line_checks()
except Exception as e:  # reported as a failed check
    check("negative lines: checks ran without an error", False, f"{type(e).__name__}: {e}"[:300])
# ---- end negative lines ----

# ---- landed cost stays within stock value; a paid bill keeps its total ----
def landed_stock_value_checks():
    tag = secrets.token_hex(3)
    call("PUT", "/settings", {"options": [{"group": "features", "key": "landed_cost", "value": 1}]}, auth)
    try:
        inv_acct = acct("Inventory Asset")
        # Bought and sold a week before the cost moves, so moving it does not recost the sale.
        early = a4_add_days(d, -7)

        def stock_item(name):
            return a4_get(call("POST", "/items", {
                "name": f"{name} {tag}", "type": "inventory", "sellable": True, "purchasable": True, "sellPrice": 20,
                "costPrice": 10, "sellAccountId": acct("Sales of Product Income"),
                "costAccountId": acct("Cost of Goods Sold"), "inventoryAccountId": inv_acct}, auth), "id")

        def buy(no, item, day, landed=False):
            b_id = a4_get(call("POST", "/bills", {
                "vendorId": vend_id, "billDate": day, "dueDate": day, "billNumber": f"{no}-{tag}", "exchangeRate": 1,
                "open": True, "entries": [{"index": 1, "itemId": item, "rate": 10, "quantity": 10,
                                           **({"landedCost": True} if landed else {})}]}, auth), "id")
            return b_id, a4_get(call("GET", f"/bills/{b_id}", auth=auth), "entries")[0]["id"]

        for label, sold, refused, allowed in (("partly sold", 8, (100, 20.01), 20), ("sold out", 10, (1,), None)):
            inv0 = a5_balance(inv_acct)
            src_item, tgt_item = stock_item(f"LSV Source {sold}"), stock_item(f"LSV Target {sold}")
            src = buy(f"LSV-SRC-{sold}", src_item, early, landed=True)
            tgt = buy(f"LSV-TGT-{sold}", tgt_item, d)
            call("POST", "/sale-invoices", {
                "customerId": cust_id, "invoiceDate": early, "dueDate": early, "delivered": True,
                "invoiceNo": f"LSV-I-{sold}-{tag}",
                "entries": [{"index": 1, "itemId": src_item, "rate": 20, "quantity": sold}]}, auth)
            left = (10 - sold) * 10
            settled = inv0 + 100 + left  # the cost of the sale posts after the invoice is saved
            a1_wait(lambda: a5_balance(inv_acct), settled)

            def state():
                moved = call("GET", f"/landed-cost/bills/{tgt[0]}/transactions", auth=auth).get("data") or []
                return (a5_balance(inv_acct), a1_wait(lambda: c1u2_valuation(src_item), left),
                        a1_wait(lambda: c1u2_valuation(tgt_item), 100), len(moved))

            def move(cost):
                return a1_call("POST", f"/landed-cost/bills/{tgt[0]}/allocate", {
                    "transactionId": src[0], "transactionType": "Bill", "transactionEntryId": src[1],
                    "allocationMethod": "value", "description": "LSV freight",
                    "items": [{"entryId": tgt[1], "cost": cost}]})

            before = state()
            answers = [move(cost) for cost in refused]
            after = state()
            check(f"landed cost: more than the stock value left is refused ({label}), ledger and stock unchanged",
                  all(st == 400 and a1_error_type(r) == "LANDED_COST_EXCEEDS_SOURCE_STOCK_VALUE" for st, r in answers)
                  and near(before[0], settled) and near(before[1], left) and near(before[2], 100) and before[3] == 0 and after[3] == 0
                  and all(near(x, y) for x, y in zip(before, after)),
                  f"answers={[(st, a1_error_type(r)) for st, r in answers]} before={before} after={after}")
            if allowed:
                st, r = move(allowed)
                src_value = a1_wait(lambda: c1u2_valuation(src_item), left - allowed)
                tgt_value = a1_wait(lambda: c1u2_valuation(tgt_item), 100 + allowed)
                check(f"landed cost: an amount within the stock value left still moves ({label})",
                      st == 201 and near(src_value, left - allowed) and near(tgt_value, 100 + allowed)
                      and near(a5_balance(inv_acct), before[0]),
                      f"status={st} source={src_value} target={tgt_value} inv={before[0]}/{a5_balance(inv_acct)}")
    finally:
        call("PUT", "/settings", {"options": [{"group": "features", "key": "landed_cost", "value": 0}]}, auth)


def paid_taxed_bill_checks():
    tag = secrets.token_hex(3)
    rate = c2_id(call("POST", "/tax-rates", {"name": f"Paid Tax {tag}", "code": f"PAID-{tag}", "rate": 10,
                                             "active": True}, auth))
    body = lambda amount, note: {
        "vendorId": vend_id, "billDate": d, "dueDate": d, "billNumber": f"PTB-{tag}", "exchangeRate": 1, "open": True,
        "note": note, "entries": [{"index": 1, "costAccountId": acct("Cost of Goods Sold"), "description": "Paid line",
                                   "quantity": 1, "rate": amount, "taxRateId": rate}]}
    bill_id = a4_get(call("POST", "/bills", body(100, "new"), auth), "id")
    call("POST", "/bill-payments", {"vendorId": vend_id, "paymentAccountId": bank["id"], "paymentDate": d,
                                    "exchangeRate": 1, "entries": [{"index": 1, "billId": bill_id, "paymentAmount": 110}]}, auth)
    st, r = a1_call("PUT", f"/bills/{bill_id}", body(100, "edited"))
    check("paid bill: a fully paid taxed bill can be edited with the same total", st == 200,
          f"status={st} type={a1_error_type(r)}")
    st, r = a1_call("PUT", f"/bills/{bill_id}", body(99, "lower"))
    bill = call("GET", f"/bills/{bill_id}", auth=auth)
    total = float(a4_get(bill, "total") or 0)
    check("paid bill: a total below what was paid is refused and the bill keeps its total",
          st == 400 and a1_error_type(r) == "BILL_AMOUNT_SMALLER_THAN_PAID_AMOUNT" and near(total, 110),
          f"status={st} type={a1_error_type(r)} total={total}")


def edited_landed_bill_checks():
    """A landed cost has its own journal, so editing the bill must not post it a second time."""
    tag = secrets.token_hex(3)
    call("PUT", "/settings", {"options": [{"group": "features", "key": "landed_cost", "value": 1}]}, auth)
    try:
        inv_acct, freight = acct("Inventory Asset"), acct("Cost of Goods Sold")
        item = a4_get(call("POST", "/items", {
            "name": f"ELB Item {tag}", "type": "inventory", "sellable": True, "purchasable": True, "sellPrice": 20,
            "costPrice": 10, "sellAccountId": acct("Sales of Product Income"), "costAccountId": freight,
            "inventoryAccountId": inv_acct}, auth), "id")
        body = lambda rate, line_id=None: {
            "vendorId": vend_id, "billDate": d, "dueDate": d, "billNumber": f"ELB-{tag}", "exchangeRate": 1,
            "open": True, "entries": [{**({"id": line_id} if line_id else {}), "index": 1, "itemId": item,
                                       "rate": rate, "quantity": 10}]}
        bill_id = a4_get(call("POST", "/bills", body(10), auth), "id")
        line_id = a4_get(call("GET", f"/bills/{bill_id}", auth=auth), "entries")[0]["id"]
        exp_id = a4_get(call("POST", "/expenses", {
            "paymentAccountId": bank["id"], "paymentDate": d, "exchangeRate": 1, "publish": True,
            "referenceNo": f"ELB-EXP-{tag}",
            "categories": [{"index": 1, "expenseAccountId": freight, "amount": 20, "landedCost": True}]}, auth), "id")
        exp_line = a4_get(call("GET", f"/expenses/{exp_id}", auth=auth), "categories")[0]["id"]
        lc_id = a4_get(call("POST", f"/landed-cost/bills/{bill_id}/allocate", {
            "transactionId": exp_id, "transactionType": "Expense", "transactionEntryId": exp_line,
            "allocationMethod": "value", "description": "ELB freight",
            "items": [{"entryId": line_id, "cost": 20}]}, auth), "id")
        a1_wait(lambda: c1u2_valuation(item), 120)
        inv0, freight0 = a5_balance(inv_acct), a5_balance(freight)

        def net(kind, ref_id, account_id):
            return round(sum(dr - cr for a, dr, cr in c1u_legs(kind, ref_id) if a == account_id), 2)

        call("PUT", f"/bills/{bill_id}", body(11, line_id), auth)
        legs = c1u_legs("Bill", bill_id)
        value = a1_wait(lambda: c1u2_valuation(item), 130)
        moved = (net("Bill", bill_id, inv_acct), net("Bill", bill_id, freight),
                 net("LandedCost", lc_id, inv_acct), net("LandedCost", lc_id, freight))
        check("edited bill with a landed cost: the allocation stays in the ledger once and the bill entry balances",
              moved == (110, 0, 20, -20) and near(sum(x[1] for x in legs), sum(x[2] for x in legs))
              and near(a5_balance(inv_acct), inv0 + 10) and near(a5_balance(freight), freight0) and near(value, 130),
              f"moved={moved} legs={legs} inv={inv0}/{a5_balance(inv_acct)} "
              f"freight={freight0}/{a5_balance(freight)} valuation={value}")
    finally:
        call("PUT", "/settings", {"options": [{"group": "features", "key": "landed_cost", "value": 0}]}, auth)


def credited_document_edit_checks():
    """Applied credits settle a document as payments do, so an edit keeps the total at or above them."""
    tag = secrets.token_hex(3)
    lines = lambda amount, account: [{"index": 1, account: acct("Cost of Goods Sold" if account == "costAccountId"
                                                               else "Sales of Product Income"),
                                      "description": "Credited line", "quantity": 1, "rate": amount}]
    bill = lambda amount: {"vendorId": vend_id, "billDate": d, "dueDate": d, "billNumber": f"CDE-B-{tag}",
                           "exchangeRate": 1, "open": True, "entries": lines(amount, "costAccountId")}
    invoice = lambda amount: {"customerId": cust_id, "invoiceDate": d, "dueDate": d, "invoiceNo": f"CDE-I-{tag}",
                              "exchangeRate": 1, "delivered": True, "entries": lines(amount, "sellAccountId")}
    bill_id = a4_get(call("POST", "/bills", bill(100), auth), "id")
    inv_id = a4_get(call("POST", "/sale-invoices", invoice(100), auth), "id")
    vc_id = a4_get(call("POST", "/vendor-credits", {
        "vendorId": vend_id, "vendorCreditDate": d, "vendorCreditNumber": f"CDE-VC-{tag}", "exchangeRate": 1,
        "open": True, "entries": [{"index": 1, "itemId": item_id, "rate": 40, "quantity": 1}]}, auth), "id")
    cn_id = a4_get(call("POST", "/credit-notes", {
        "customerId": cust_id, "creditNoteDate": d, "creditNoteNumber": f"CDE-CN-{tag}", "exchangeRate": 1,
        "open": True, "entries": [{"index": 1, "itemId": item_id, "rate": 40, "quantity": 1}]}, auth), "id")
    call("POST", f"/vendor-credits/{vc_id}/apply-to-bills", {"entries": [{"billId": bill_id, "amount": 40}]}, auth)
    call("POST", f"/credit-notes/{cn_id}/apply-invoices", {"entries": [{"invoiceId": inv_id, "amount": 40}]}, auth)
    for label, path, body, error in (
            ("bill", f"/bills/{bill_id}", bill, "BILL_AMOUNT_SMALLER_THAN_PAID_AMOUNT"),
            ("invoice", f"/sale-invoices/{inv_id}", invoice, "INVOICE_AMOUNT_SMALLER_THAN_PAYMENT_AMOUNT")):
        st, r = a1_call("PUT", path, body(39.99))
        kept = float(a4_get(call("GET", path, auth=auth), "total") or 0)
        st2, r2 = a1_call("PUT", path, body(40))
        due = float(a4_get(call("GET", path, auth=auth), "due_amount") or 0)
        check(f"credited {label}: a total below the applied credits is refused, the same amount is accepted",
              st == 400 and a1_error_type(r) == error and near(kept, 100) and st2 == 200 and near(due, 0),
              f"status={st}/{st2} type={a1_error_type(r)}/{a1_error_type(r2)} total={kept} due={due}")


for name, fn in (("landed cost stock value", landed_stock_value_checks), ("paid taxed bill", paid_taxed_bill_checks),
                 ("edited landed bill", edited_landed_bill_checks),
                 ("credited document edit", credited_document_edit_checks)):
    try:
        fn()
    except Exception as e:  # reported as a failed check
        check(f"{name}: checks ran without an error", False, f"{type(e).__name__}: {e}"[:300])
# ---- end landed cost and paid bill ----

if os.environ.get("EVENBOOKS_SHOW_CREDENTIALS"):
    print("\ncredentials for UI login:", email, pw)
passed = sum(ok for _, ok, _ in results)
print(f"{passed}/{len(results)} checks passed")
sys.exit(0 if passed == len(results) else 1)
