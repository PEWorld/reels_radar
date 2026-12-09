import base64
import hashlib
import hmac
import json
import logging
import os
import re
import secrets
import time
from http.cookies import CookieError, SimpleCookie
from http.client import HTTPException, HTTPSConnection
from http.server import BaseHTTPRequestHandler
from statistics import median
from urllib.parse import parse_qs, unquote, urlsplit
from urllib.request import Request, urlopen
from uuid import uuid4


STARTER_ACCOUNTS = (
    "minolee.mp4", "abigaildaniellla", "kallawaymarketing", "angelinaabalandina", "hunterhasideas",
    "slushai.ksush", "jordanjcreates", "thechefdom", "floofysocials", "danny_fiftyfifty",
)
PREFIX = "reels-radar:v1"
SETTINGS_KEY = PREFIX + ":settings"
PROFILES_KEY = PREFIX + ":profiles"
IG_SESSION_KEY = PREFIX + ":ig-session"
PROFILES = {"max": "Max", "dasha": "Dasha"}
COOKIE_ATTRIBUTES = "; Path=/api/radar; Secure; HttpOnly; SameSite=Strict"
LOGIN_WINDOW = 600
LOGIN_ATTEMPTS = 10
PASSWORD_ROUNDS = 600_000
DAY = 86400
SESSION_TTL = 90 * DAY
REELS_PER_ACCOUNT = 10
REEL_HISTORY_LIMIT = 45
MEDIAN_WINDOW = 30
MIN_MEDIAN_SAMPLE = 5
MAX_COVER_BYTES = 1_000_000
COVER_TYPES = {"image/jpeg", "image/png", "image/webp", "image/avif"}


def account_name(value):
    if not isinstance(value, str):
        raise ValueError
    value = value.strip()
    if "://" in value:
        url = urlsplit(value)
        if url.scheme != "https" or url.netloc not in {"instagram.com", "www.instagram.com"}:
            raise ValueError
        parts = url.path.strip("/").split("/")
        if len(parts) != 1 and not (len(parts) == 2 and parts[1] == "reels"):
            raise ValueError
        value = parts[0]
    value = value.removeprefix("@").lower()
    if not re.fullmatch(r"[a-z0-9._]{1,30}", value):
        raise ValueError
    return value


def ranked(reels):
    ordered = sorted(reels, key=lambda row: row["published"], reverse=True)
    mature_before = time.time() - 7 * DAY
    for index, row in enumerate(ordered):
        history = [
            older["views"] for older in ordered[index + 1:]
            if older["published"] < row["published"]
            and older["published"] <= mature_before and older["views"] is not None
        ][:MEDIAN_WINDOW]
        baseline = median(history) if len(history) >= MIN_MEDIAN_SAMPLE else None
        multiple = row["views"] / baseline if baseline and row["views"] is not None else None
        yield dict(row, median=baseline, multiple=multiple)


def redis(*args):
    url = os.environ.get("UPSTASH_REDIS_REST_URL") or os.environ.get("KV_REST_API_URL")
    token = os.environ.get("UPSTASH_REDIS_REST_TOKEN") or os.environ.get("KV_REST_API_TOKEN")
    if not url or not token:
        raise RuntimeError("storage_unconfigured")
    request = Request(url, json.dumps(args).encode(), {
        "Authorization": "Bearer " + token,
        "Content-Type": "application/json",
    })
    with urlopen(request, timeout=7) as response:
        payload = json.load(response)
    if "error" in payload:
        raise RuntimeError("storage_error")
    return payload["result"]


def settings_key(profile):
    return SETTINGS_KEY if profile == "max" else SETTINGS_KEY + ":" + profile


def configuration(profile):
    raw = redis("GET", settings_key(profile))
    if raw is not None:
        return json.loads(raw), raw
    if profile != "max":
        return {"catalogs": {}, "accounts": {}}, None
    pairs = redis("HGETALL", PREFIX + ":accounts") or []
    handles = dict.fromkeys((*STARTER_ACCOUNTS, *pairs[::2]))
    return {
        "catalogs": {},
        "accounts": {name: {"catalog": "", "color": None} for name in handles},
    }, None


class SettingsError(ValueError):
    def __init__(self, code, status=400):
        self.code = code
        self.status = status


def catalog_title(value):
    if not isinstance(value, str):
        raise SettingsError("invalid_catalog")
    title = " ".join(value.split())
    if not 1 <= len(title) <= 48:
        raise SettingsError("invalid_catalog")
    return title


def save_catalog(config, title, catalog_id=""):
    catalogs = config["catalogs"]
    if catalog_id and catalog_id not in catalogs:
        raise SettingsError("unknown_catalog", 404)
    title = catalog_title(title)
    if title.casefold() == "все" or any(
        name.casefold() == title.casefold() for key, name in catalogs.items() if key != catalog_id
    ):
        raise SettingsError("duplicate_catalog", 409)
    catalog_id = catalog_id or uuid4().hex
    catalogs[catalog_id] = title
    return catalog_id


def edit_configuration(config, body):
    action = body["action"]
    if action == "catalog":
        catalog_id = body.get("id", "")
        if not isinstance(catalog_id, str):
            raise SettingsError("invalid_catalog")
        return {"catalog": save_catalog(config, body.get("name"), catalog_id)}

    watchlist = config["accounts"]
    try:
        name = account_name(body.get("handle"))
        original = account_name(body.get("original")) if action == "edit" else None
    except ValueError:
        raise SettingsError("invalid_profile") from None
    if original and original not in watchlist:
        raise SettingsError("unknown_profile", 404)
    if name != original and name in watchlist:
        raise SettingsError("duplicate_profile", 409)
    color = body.get("color")
    if color is not None and (not isinstance(color, str) or not re.fullmatch(r"#[a-fA-F0-9]{6}", color)):
        raise SettingsError("invalid_color")
    catalog_id = body.get("catalog", "")
    if not isinstance(catalog_id, str) or (catalog_id and catalog_id not in config["catalogs"]):
        raise SettingsError("unknown_catalog", 404)
    if "newCatalog" in body:
        catalog_id = save_catalog(config, body["newCatalog"])
    if original and original != name:
        watchlist.pop(original)
    watchlist[name] = {"catalog": catalog_id, "color": color.lower() if color else None}
    return {"handle": name, "catalog": catalog_id}


def update_configuration(profile, body):
    for _ in range(3):
        config, previous = configuration(profile)
        result = edit_configuration(config, body)
        if redis(
            "EVAL",
            "local current = redis.call('GET', KEYS[1]); "
            "if (current or '') ~= ARGV[1] then return 0 end; "
            "redis.call('SET', KEYS[1], ARGV[2]); return 1",
            1, settings_key(profile), previous or "", json.dumps(config, ensure_ascii=False),
        ):
            return result
    raise SettingsError("settings_conflict", 409)


def saved():
    pairs = redis("HGETALL", PREFIX + ":snapshots") or []
    return {key: json.loads(value) for key, value in zip(pairs[::2], pairs[1::2])}


class InstagramSessionError(Exception):
    def __init__(self, code, status, **diagnostic):
        self.payload = {"error": code, **diagnostic}
        self.status = status


SESSION_ERROR_RULES = (
    ("instagram_account_suspended", 502, {"AccountSuspended"}, set()),
    ("instagram_challenge", 502, {"ChallengeError", "ChallengeRequired", "TwoFactorRequired", "AccountContactPointRequired"}, set()),
    ("instagram_rate_limited", 429, {"RateLimitError", "ClientThrottledError", "PleaseWaitFewMinutes", "FeedbackRequired"}, {429}),
    ("instagram_session_rejected", 502, {"LoginRequired", "ClientLoginRequired", "ClientUnauthorizedError", "BadCredentials", "BadPassword"}, {401}),
    ("instagram_access_denied", 502, {"ClientForbiddenError", "ProxyAddressIsBlocked", "SentryBlock"}, {403}),
    ("instagram_connection_failed", 502, {"ClientRequestTimeout", "ClientConnectionError", "Timeout", "TimeoutError", "ConnectionError"}, set()),
)

RELOGIN_CLASSES = {"LoginRequired", "ClientLoginRequired", "ClientUnauthorizedError"}


def error_chain(error):
    chain, seen = [], set()
    while error is not None and id(error) not in seen:
        seen.add(id(error))
        chain.append(error)
        error = error.__cause__ or error.__context__
    return chain


def match_session_error(error):
    chain = error_chain(error)
    classes = {base.__name__ for cause in chain for base in type(cause).__mro__}
    statuses = {getattr(getattr(cause, "response", None), "status_code", None) for cause in chain}
    for code, status, names, http in SESSION_ERROR_RULES:
        if classes & names or statuses & http:
            return code, status, chain, classes, statuses
    return None, None, chain, classes, statuses


def instagram_diagnostic(error, account_suffix=""):
    code, status, chain, _, _ = match_session_error(error)
    return InstagramSessionError(
        code or "instagram_session_failed",
        status or 502,
        diagnostic=list(dict.fromkeys(type(cause).__name__ for cause in chain))[:6],
        sessionAccountSuffix=account_suffix,
    )


def extract_sessionid(raw_value):
    value = raw_value.strip().strip('"').strip("'")
    if "sessionid=" in value:
        match = re.search(r"sessionid=([^;\s]+)", value)
        value = match.group(1).strip('"').strip("'") if match else ""
    cookie = unquote(value)
    match = re.fullmatch(r"([0-9]+):[^;\s]{20,512}", cookie)
    if not match:
        raise InstagramSessionError("instagram_session_format", 503)
    return cookie, match[1][-4:]


def parse_settings_json(raw_value):
    text = raw_value.strip()
    if not text:
        return None
    for candidate in (text, None):
        if candidate is None:
            try:
                candidate = base64.b64decode(text).decode("utf-8")
            except Exception:
                break
        try:
            data = json.loads(candidate)
            if isinstance(data, dict) and data:
                return data
        except ValueError:
            continue
    raise InstagramSessionError("instagram_session_format", 503)


def instagram_config():
    raw_settings = os.environ.get("IG_SETTINGS_JSON", "").strip()
    username = os.environ.get("IG_USERNAME", "").strip()
    password = os.environ.get("IG_PASSWORD", "").strip()
    totp_secret = os.environ.get("IG_TOTP_SECRET", "").strip().replace(" ", "")
    raw_cookie = os.environ.get("IG_SESSIONID", "").strip()
    proxy = os.environ.get("IG_PROXY", "").strip()

    settings = parse_settings_json(raw_settings) if raw_settings else None
    cookie, cookie_suffix = extract_sessionid(raw_cookie) if raw_cookie else ("", "")

    if not settings and not (username and password) and not cookie:
        raise InstagramSessionError("instagram_unconfigured", 503)

    suffix = ""
    if settings:
        uid = str((settings.get("authorization_data") or {}).get("ds_user_id") or "")
        suffix = uid[-4:] if uid else ""
    if not suffix and username:
        suffix = username[-4:]
    if not suffix:
        suffix = cookie_suffix

    fingerprint_material = json.dumps(
        [raw_settings, username, password, totp_secret, cookie],
        ensure_ascii=False,
    )
    fingerprint = hashlib.sha256(fingerprint_material.encode()).hexdigest()[:16]
    return {
        "settings": settings,
        "username": username,
        "password": password,
        "totp_secret": totp_secret,
        "cookie": cookie,
        "proxy": proxy,
        "suffix": suffix,
        "fingerprint": fingerprint,
    }


def make_instagram_client(proxy="", settings=None):
    from instagrapi import Client

    # NOTE: In instagrapi, `request_timeout` is a time.sleep() delay before every
    # private request, NOT an HTTP timeout. Keep it 0 and use delay_range + read_timeout.
    client = Client(
        settings=settings or {},
        proxy=proxy or None,
        request_timeout=0,
        delay_range=[0.4, 1.0],
    )
    client.read_timeout = 10
    client.logger = logging.getLogger("radar.instagram")
    for name in ("radar.instagram", "private_request", "public_request"):
        logging.getLogger(name).disabled = True
    return client


def load_cached_ig_session(fingerprint):
    try:
        raw = redis("GET", IG_SESSION_KEY)
        if not raw:
            return None
        cached = json.loads(raw)
        if isinstance(cached, dict) and cached.get("fingerprint") == fingerprint:
            settings = cached.get("settings")
            if isinstance(settings, dict) and settings:
                return settings
    except Exception:
        pass
    return None


def save_cached_ig_session(client, fingerprint):
    try:
        payload = json.dumps(
            {"fingerprint": fingerprint, "settings": client.get_settings()},
            ensure_ascii=False,
        )
        redis("SET", IG_SESSION_KEY, payload, "EX", SESSION_TTL)
    except Exception:
        pass


def clear_cached_ig_session():
    try:
        redis("DEL", IG_SESSION_KEY)
    except Exception:
        pass


def login_with_credentials(cfg, preserve_device_from=None):
    preserved = {}
    if preserve_device_from is not None:
        old = preserve_device_from.get_settings()
        for key in ("uuids", "device_settings", "user_agent", "country", "country_code", "locale", "timezone_offset"):
            if old.get(key) is not None:
                preserved[key] = old[key]
    client = make_instagram_client(cfg["proxy"], settings=preserved or None)
    code = client.totp_generate_code(cfg["totp_secret"]) if cfg["totp_secret"] else ""
    client.login(cfg["username"], cfg["password"], verification_code=code)
    save_cached_ig_session(client, cfg["fingerprint"])
    return client


def instagram():
    cfg = instagram_config()
    try:
        cached = load_cached_ig_session(cfg["fingerprint"])
        if cached:
            return make_instagram_client(cfg["proxy"], settings=cached), cfg

        if cfg["settings"]:
            client = make_instagram_client(cfg["proxy"], settings=cfg["settings"])
            save_cached_ig_session(client, cfg["fingerprint"])
            return client, cfg

        if cfg["username"] and cfg["password"]:
            return login_with_credentials(cfg), cfg

        client = make_instagram_client(cfg["proxy"])
        client.login_by_sessionid(cfg["cookie"])
        save_cached_ig_session(client, cfg["fingerprint"])
        return client, cfg
    except InstagramSessionError:
        raise
    except Exception as error:
        raise instagram_diagnostic(error, cfg["suffix"]) from None


def cdn_url(value):
    url = urlsplit(str(value or ""))
    domain = url.hostname or ""
    if (url.scheme == "https" and url.netloc == domain
            and domain.endswith((".cdninstagram.com", ".fbcdn.net"))):
        return url.geturl()
    return ""


def stored_cover(account, reel_id):
    raw = redis("HGET", PREFIX + ":snapshots", account)
    if not raw:
        return ""
    for reel in json.loads(raw).get("reels", []):
        if reel["id"] == reel_id:
            return cdn_url(reel.get("cover"))
    return ""


def fetch_cover(url):
    address = urlsplit(url)
    path = address.path or "/"
    if address.query:
        path += "?" + address.query
    connection = HTTPSConnection(address.hostname, timeout=6)
    try:
        connection.request("GET", path, headers={"Accept": "image/avif,image/webp,image/png,image/jpeg"})
        response = connection.getresponse()
        content_type = response.headers.get_content_type()
        if response.status != 200 or content_type not in COVER_TYPES:
            raise ValueError
        image = response.read(MAX_COVER_BYTES + 1)
        if not image or len(image) > MAX_COVER_BYTES:
            raise ValueError
        return content_type, image
    finally:
        connection.close()


def collect(client, username):
    user_id = client.user_info_by_username_v1(username).pk
    page, cursor = client.user_clips_paginated_v1(user_id, amount=REELS_PER_ACCOUNT)
    if not page and cursor is None:
        raise RuntimeError("reels_unavailable")
    clips = {}
    for media in page[:REELS_PER_ACCOUNT]:
        if not re.fullmatch(r"[\w-]{4,24}", media.code, re.ASCII):
            continue
        counter = media.play_count
        dimensions = media.dimensions
        aspect = (dimensions.width / dimensions.height) if dimensions and dimensions.width and dimensions.height else 0.66
        clips[media.code] = {
            "id": media.code,
            "account": username,
            "published": media.taken_at.timestamp(),
            "caption": (media.caption_text or "")[:360],
            "views": counter if type(counter) is int and counter > 0 and not media.like_and_view_counts_disabled else None,
            "cover": cdn_url(media.thumbnail_url),
            "video": cdn_url(media.video_url),
            "aspect": max(0.55, min(aspect, 1)),
        }
    return list(clips.values())


def merge_history(previous, current, measured_at):
    by_id = {row["id"]: row for row in previous}
    for row in current:
        old = by_id.get(row["id"], {})
        old_time = old.get("measuredAt")
        has_pair = (
            row["views"] is not None and old.get("views") is not None
            and old_time is not None and old_time < measured_at
        )
        by_id[row["id"]] = dict(
            row,
            measuredAt=measured_at if row["views"] is not None else None,
            growth=row["views"] - old["views"] if has_pair else None,
            growthSeconds=measured_at - old_time if has_pair else None,
        )
    return sorted(by_id.values(), key=lambda row: row["published"], reverse=True)[:REEL_HISTORY_LIMIT]


def author_summary(ordered):
    with_views = [row for row in ordered if row["views"] is not None]
    age_cutoff = time.time() - 7 * DAY
    history = [row["views"] for row in with_views if row["published"] <= age_cutoff][:MEDIAN_WINDOW]
    return {
        "median": median(history) if len(history) >= MIN_MEDIAN_SAMPLE else None,
        "sampleSize": len(history),
        "top": sorted(with_views, key=lambda row: row["views"], reverse=True)[:3],
    }


def feed(profile):
    config, _ = configuration(profile)
    snapshots = saved()
    profiles, reels = [], []
    for name, settings in config["accounts"].items():
        snapshot = snapshots.get(name, {})
        ordered = list(ranked(snapshot.get("reels", [])))
        profiles.append(dict(
            handle=name, **settings, updated=snapshot.get("updated"),
            checkedAt=snapshot.get("checkedAt"), error=snapshot.get("error"), insights=author_summary(ordered),
        ))
        reels.extend(ordered[:REELS_PER_ACCOUNT])
    catalogs = [dict(id=key, name=name) for key, name in config["catalogs"].items()]
    return dict(profile=PROFILES[profile], accounts=profiles, catalogs=catalogs, reels=reels)


def sync(watchlist, *, scheduled=False):
    if not watchlist:
        return {"updated": [], "failed": [], "pending": 0}, 200
    lock = PREFIX + ":sync"
    nonce = uuid4().hex
    if not redis("SET", lock, nonce, "NX", "EX", 325 if scheduled else 200):
        return {"error": "sync_in_progress"}, 409
    try:
        try:
            client, ig_cfg = instagram()
        except InstagramSessionError as error:
            return error.payload, error.status
        snapshots = saved()
        updated, failed = [], []
        relogged = False
        deadline = time.monotonic() + (225 if scheduled else 125)
        # Oldest first after a partial refresh.
        queue = sorted(watchlist, key=lambda name: snapshots.get(name, {}).get("updated") or 0)
        for username in queue:
            if time.monotonic() >= deadline:
                break
            previous = snapshots.get(username, {})
            try:
                reels = collect(client, username)
            except Exception as error:
                code, _, _, classes, statuses = match_session_error(error)
                if code:
                    can_relogin = (
                        not relogged
                        and bool(ig_cfg["username"] and ig_cfg["password"])
                        and bool(classes & RELOGIN_CLASSES or 401 in statuses)
                    )
                    if can_relogin:
                        relogged = True
                        try:
                            client = login_with_credentials(ig_cfg, preserve_device_from=client)
                            reels = collect(client, username)
                        except Exception as retry_error:
                            clear_cached_ig_session()
                            diag = instagram_diagnostic(retry_error, ig_cfg["suffix"])
                            return diag.payload, diag.status
                    else:
                        if code == "instagram_session_rejected":
                            clear_cached_ig_session()
                        diag = instagram_diagnostic(error, ig_cfg["suffix"])
                        return diag.payload, diag.status
                else:
                    snapshot = dict(previous, error="profile_unavailable")
                    failed.append(username)
                    snapshot["checkedAt"] = time.time()
                    redis("HSET", PREFIX + ":snapshots", username, json.dumps(snapshot, ensure_ascii=False))
                    continue

            measured_at = time.time()
            snapshot = dict(
                reels=merge_history(previous.get("reels", []), reels, measured_at),
                updated=int(measured_at),
            )
            updated.append(username)
            snapshot["checkedAt"] = time.time()
            redis("HSET", PREFIX + ":snapshots", username, json.dumps(snapshot, ensure_ascii=False))
        if updated:
            save_cached_ig_session(client, ig_cfg["fingerprint"])
        return dict(updated=updated, failed=failed, pending=len(queue) - len(updated) - len(failed)), 200
    finally:
        redis("EVAL", "if redis.call('GET',KEYS[1])==ARGV[1] then return redis.call('DEL',KEYS[1]) end", 1, lock, nonce)


def credentials():
    raw = redis("GET", PROFILES_KEY)
    return json.loads(raw) if raw else None


def password_digest(password, salt):
    return hashlib.pbkdf2_hmac("sha256", password.encode(), bytes.fromhex(salt), PASSWORD_ROUNDS).hex()


def configure_profiles(passwords):
    if (not isinstance(passwords, dict) or set(passwords) != PROFILES.keys()
            or any(not isinstance(value, str) or not 4 <= len(value) <= 128 for value in passwords.values())):
        raise SettingsError("invalid_profile_passwords")
    users = {}
    for profile, password in passwords.items():
        salt = secrets.token_hex(16)
        users[profile] = {"salt": salt, "digest": password_digest(password, salt)}
    if not redis("SET", PROFILES_KEY, json.dumps(users), "NX"):
        raise SettingsError("profiles_already_configured", 409)


def session_key(token):
    return PREFIX + ":session:" + hashlib.sha256(token.encode()).hexdigest()


def session_cookie(token, max_age=SESSION_TTL):
    return f"radar={token}; Max-Age={max_age}" + COOKIE_ATTRIBUTES


def equal(first, second):
    return hmac.compare_digest(first.encode(), second.encode())


class handler(BaseHTTPRequestHandler):
    def reply(self, body, status=200, cookie=None):
        payload = json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        if cookie:
            self.send_header("Set-Cookie", cookie)
        self.end_headers()
        self.wfile.write(payload)

    def session_token(self):
        try:
            cookie = SimpleCookie(self.headers.get("Cookie", ""))
            token = cookie["radar"].value
            if re.fullmatch(r"[a-zA-Z0-9_-]{43}", token):
                return token
        except (CookieError, KeyError):
            pass
        return None

    def authorized_profile(self, token, renew=False):
        if not token:
            return None
        key = session_key(token)
        profile = redis("GETEX", key, "EX", SESSION_TTL) if renew else redis("GET", key)
        return profile if profile in PROFILES else None

    def login(self, users, body):
        username, password = body.get("username"), body.get("password")
        if not isinstance(username, str) or not isinstance(password, str) or len(password) > 128:
            return self.reply({"error": "invalid_password"}, 401)
        address = self.headers.get("x-vercel-forwarded-for") or self.client_address[0]
        rate_key = PREFIX + ":login:" + hashlib.sha256(address.encode()).hexdigest()
        attempts = redis(
            "EVAL",
            "local count = redis.call('INCR', KEYS[1]); "
            "if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end; return count",
            1, rate_key, LOGIN_WINDOW,
        )
        if attempts > LOGIN_ATTEMPTS:
            return self.reply({"error": "login_limited"}, 429)
        profile = username.strip().lower()
        record = users.get(profile, users["max"])
        valid = equal(password_digest(password, record["salt"]), record["digest"])
        if profile not in PROFILES or not valid:
            return self.reply({"error": "invalid_password"}, 401)
        token = secrets.token_urlsafe(32)
        redis("SET", session_key(token), profile, "EX", SESSION_TTL)
        previous = self.session_token()
        if previous:
            redis("DEL", session_key(previous))
        return self.reply({"ok": True}, cookie=session_cookie(token))

    def cover(self, profile, query):
        reel_id = query["cover"][0]
        account = query.get("account", [""])[0]
        if not re.fullmatch(r"[a-z0-9._]{1,30}", account) or not re.fullmatch(r"[\w-]{4,24}", reel_id, re.ASCII):
            return self.reply({"error": "invalid_request"}, 400)
        if account not in configuration(profile)[0]["accounts"]:
            return self.reply({"error": "cover_unavailable"}, 404)
        url = stored_cover(account, reel_id)
        if not url:
            return self.reply({"error": "cover_unavailable"}, 404)
        try:
            content_type, image = fetch_cover(url)
        except (HTTPException, OSError, ValueError):
            return self.reply({"error": "cover_unavailable"}, 502)
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(image)))
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(image)

    def do_GET(self):
        try:
            query = parse_qs(urlsplit(self.path).query, keep_blank_values=True)
            authorization = self.headers.get("Authorization", "")
            if "scheduledProfile" in query:
                cron = os.environ.get("CRON_SECRET", "")
                if not cron:
                    return self.reply({"error": "schedule_unconfigured"}, 503)
                if not equal(authorization, "Bearer " + cron):
                    return self.reply({"error": "schedule_unauthorized"}, 401)
                profiles = query["scheduledProfile"]
                if len(profiles) != 1 or profiles[0] not in PROFILES:
                    return self.reply({"error": "invalid_profile"}, 400)
                return self.reply(*sync(configuration(profiles[0])[0]["accounts"], scheduled=True))
            if authorization.startswith("Bearer "):
                return self.reply({"error": "unauthorized"}, 401)
            token = self.session_token()
            profile = self.authorized_profile(token, renew="cover" not in query)
            if not profile:
                if not credentials():
                    return self.reply({"error": "app_unconfigured"}, 503)
                return self.reply({"error": "unauthorized"}, 401)
            if "cover" in query:
                return self.cover(profile, query)
            self.reply(feed(profile), cookie=session_cookie(token))
        except Exception:
            self.reply({"error": "storage_unavailable"}, 503)

    def do_POST(self):
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if self.headers.get_content_type() != "application/json" or not 1 <= length <= 2048:
                raise ValueError
            body = json.loads(self.rfile.read(length))
            if not isinstance(body, dict):
                raise ValueError
        except (ValueError, UnicodeError):
            return self.reply({"error": "invalid_request"}, 400)
        try:
            action = body.get("action")
            if action == "configure_profiles":
                setup_secret = os.environ.get("RADAR_PASSWORD", "")
                authorization = self.headers.get("Authorization", "")
                if not setup_secret or not equal(authorization, "Bearer " + setup_secret):
                    return self.reply({"error": "unauthorized"}, 401)
                try:
                    configure_profiles(body.get("passwords"))
                except SettingsError as error:
                    return self.reply({"error": error.code}, error.status)
                return self.reply({"ok": True}, 201)
            if action == "logout":
                token = self.session_token()
                if token:
                    redis("DEL", session_key(token))
                return self.reply({"ok": True}, cookie=session_cookie("", 0))
            if action == "login":
                users = credentials()
                if not users:
                    return self.reply({"error": "app_unconfigured"}, 503)
                return self.login(users, body)
            profile = self.authorized_profile(self.session_token())
            if not profile:
                return self.reply({"error": "unauthorized"}, 401)
            if action in ("add", "edit", "catalog"):
                try:
                    return self.reply(update_configuration(profile, body), 201 if action == "add" else 200)
                except SettingsError as error:
                    return self.reply({"error": error.code}, error.status)
            if action == "sync":
                watchlist = configuration(profile)[0]["accounts"]
                name = body.get("handle")
                if name is not None and (not isinstance(name, str) or name not in watchlist):
                    return self.reply({"error": "invalid_profile"}, 400)
                return self.reply(*sync([name] if name else watchlist))
            self.reply({"error": "invalid_request"}, 400)
        except Exception:
            self.reply({"error": "storage_unavailable"}, 503)
