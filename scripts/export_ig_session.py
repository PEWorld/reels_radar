"""Generate a base64-encoded IG_SETTINGS_JSON value for Reels Radar on Vercel.

Usage (from your local machine / residential IP):
    pip install instagrapi==3.2.2
    python scripts/export_ig_session.py
"""

import base64
import getpass
import json
import os
import sys

from instagrapi import Client


def main():
    username = os.environ.get("IG_USERNAME") or input("Instagram username: ").strip()
    password = os.environ.get("IG_PASSWORD") or getpass.getpass("Instagram password: ").strip()
    totp = (
        os.environ.get("IG_TOTP_SECRET")
        or input("2FA TOTP secret (leave empty if disabled): ").strip()
    ).replace(" ", "")
    proxy = os.environ.get("IG_PROXY") or input("Proxy URL (optional, e.g. http://user:pass@host:port): ").strip()

    if not username or not password:
        print("Username and password are required.", file=sys.stderr)
        sys.exit(1)

    client = Client(proxy=proxy or None, request_timeout=0, delay_range=[0.4, 1.0])
    client.read_timeout = 10
    code = client.totp_generate_code(totp) if totp else ""
    client.login(username, password, verification_code=code)

    settings_json = json.dumps(client.get_settings(), ensure_ascii=False, separators=(",", ":"))
    encoded = base64.b64encode(settings_json.encode("utf-8")).decode("ascii")
    print("\nSuccess! Paste this value into Vercel Production Environment Variable `IG_SETTINGS_JSON`:\n")
    print(encoded)


if __name__ == "__main__":
    main()
