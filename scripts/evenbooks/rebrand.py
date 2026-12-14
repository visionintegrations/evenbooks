"""Idempotent rebrand of user-visible "Bigcapital" text to "Evenbooks".

Internal identifiers (package names, DB prefixes, env var names, file names) are deliberately left alone so
upstream merges stay cheap. Re-run after every upstream sync: python scripts/evenbooks/rebrand.py
"""
import json
import pathlib
import re

ROOT = pathlib.Path(__file__).resolve().parents[2]
REPO_URL = "https://github.com/visionintegrations/evenbooks"
changed = []


def sub_file(rel, pairs, regex=False):
    p = ROOT / rel
    text = p.read_text(encoding="utf-8")
    new = text
    for old, rep in pairs:
        new = re.sub(old, rep, new) if regex else new.replace(old, rep)
    if new != text:
        p.write_text(new, encoding="utf-8", newline="")
        changed.append(rel)


# 1. Translation files: brand word inside string VALUES only (keys untouched).
for lang in (ROOT / "packages/webapp/src/lang").glob("*/index.json"):
    text = lang.read_text(encoding="utf-8")
    new = re.sub(r'(:\s*")([^"\\]*(?:\\.[^"\\]*)*)(")',
                 lambda m: m.group(1) + m.group(2).replace("Bigcapital", "Evenbooks")
                 .replace("bigcapital.ly", "Evenbooks").replace("bigcapital.com", "Evenbooks") + m.group(3), text)
    if new != text:
        json.loads(new)  # must still parse
        lang.write_text(new, encoding="utf-8", newline="")
        changed.append(str(lang.relative_to(ROOT)))

# 2. Web app shell.
sub_file("packages/webapp/index.html", [("Bigcapital Financial Managment Software",
                                         "Evenbooks - open-source accounting for small business"),
                                        ("<title>Bigcapital</title>", "<title>Evenbooks</title>")])
sub_file("packages/webapp/public/manifest.json", [('"short_name": "React App"', '"short_name": "Evenbooks"'),
                                                  ('"name": "Create React App Sample"', '"name": "Evenbooks"')])
sub_file("packages/webapp/src/constants/app.tsx", [("app_name: 'Bigcapital'", "app_name: 'Evenbooks'")])
sub_file("packages/webapp/src/constants/routes.ts", [
    ("'https://docs.bigcapital.app'", f"'{REPO_URL}#readme'"),
    ("'https://community.bigcapital.app'", f"'{REPO_URL}/discussions'")])
sub_file("packages/webapp/src/constants/footerLinks.tsx", [
    ("'https://docs.bigcapital.ly/blog'", f"'{REPO_URL}/releases'"),
    ("'https://docs.bigcapital.ly'", f"'{REPO_URL}#readme'"),
    ("title: 'Bigcapital'", "title: 'Evenbooks'"),
    ("'http://bigcapital.ly'", f"'{REPO_URL}'")])

# 3. Server-side defaults and outgoing mail.
sub_file("packages/server/src/common/config/two-factor.ts", [("'Bigcapital'", "'Evenbooks'")])
# The issuer is shown in people's authenticator apps (M8a).
sub_file(".env.example", [("TWO_FACTOR_ISSUER=Bigcapital", "TWO_FACTOR_ISSUER=Evenbooks")])
sub_file("packages/server/src/modules/Auth/two-factor/WebAuthn.service.ts", [("      'Bigcapital';", "      'Evenbooks';")])
# e2e specs assert on translated UI text, so they must follow the rebrand of the language files.
for spec in (ROOT / "e2e").glob("*.spec.ts"):
    rel = str(spec.relative_to(ROOT))
    t = spec.read_text(encoding="utf-8")
    n = re.sub(r'(["\'])([^"\'/.]*?)Bigcapital([^"\'/.]*?)\1', lambda m: m.group(1) + m.group(2) + "Evenbooks" + m.group(3) + m.group(1), t)
    if n != t:
        spec.write_text(n, encoding="utf-8", newline="")
        changed.append(rel)
sub_file("packages/server/src/common/config/plaid.ts", [("|| 'Bigcapital'", "|| 'Evenbooks'")])
sub_file("packages/server/src/modules/Auth/AuthMailMessages.esrvice.ts", [
    ("'Bigcapital - Password Reset'", "'Evenbooks - Password Reset'"),
    ("'Bigcapital - Verify your email'", "'Evenbooks - Verify your email'")])
sub_file("packages/server/src/modules/UsersModule/commands/SendInviteUsersMailMessage.service.ts", [
    ("has invited you to join a Bigcapital`", "has invited you to join Evenbooks`")])

# 4. Mail/PDF templates (static views shipped by the server).
for tpl in list((ROOT / "packages/server").rglob("*.hbs")) + list((ROOT / "packages/server").rglob("*.pug")) \
        + list((ROOT / "packages/server").rglob("*.html")):
    if "node_modules" in tpl.parts:
        continue
    t = tpl.read_text(encoding="utf-8", errors="ignore")
    n = re.sub(r"(?<![\w/.@-])Bigcapital(?![\w-])", "Evenbooks", t.replace(
        "Made by Bigcapital Technologies, Inc", "Sent by Evenbooks"))
    if n != t:
        tpl.write_text(n, encoding="utf-8", newline="")
        changed.append(str(tpl.relative_to(ROOT)))

sub_file("packages/server/static/mail/UserInvite.html", [("Made by Evenbooks Technologies, Inc",
                                                           "Sent by Evenbooks")])

# 5. Shared email/PDF components: sample/default company names.
for rel in ("shared/email-components/src/lib/CreditNoteEmailTemplate.tsx",
            "shared/email-components/src/lib/EstimatePaymentEmail.tsx",
            "shared/email-components/src/lib/PaymentReceivedEmailTemplate.tsx",
            "shared/email-components/src/lib/ReceiptPaymentEmail.tsx"):
    sub_file(rel, [("companyName = 'Bigcapital, Inc.'", "companyName = 'Your Company'")])
sub_file("shared/pdf-templates/src/components/_constants.ts", [("Bigcapital Technology, Inc.", "Acme Corporation")])

print("\n".join(sorted(set(changed))) or "nothing to change")
print(f"{len(set(changed))} files changed")
