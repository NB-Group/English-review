#!/usr/bin/env python3
"""PythonAnywhere 免费 Web 应用自动续期。

PA 免费档的 web app 过期后显示 Coming Soon，需要登录后在 Web 页点
「Run until 1 month from today」。本脚本用 requests 模拟：
  1) GET /login/ 拿 csrftoken
  2) POST /login/（字段 auth-username / auth-password）
  3) GET /user/<user>/webapps/ 确认应用状态
  4) POST /user/<user>/webapps/<domain>/extend 续期

凭据读 repo 根 .env 的 PA_USER / PA_PASSWORD / PA_USERNAME。
用法：python3 pa_autorenew.py   （退出码 0 成功，非 0 失败）
"""
import re
import sys
from pathlib import Path

import requests

BASE = "https://www.pythonanywhere.com"
DOMAIN = "nbgroup.pythonanywhere.com"


def load_env():
    env_path = Path(__file__).resolve().parents[2] / ".env"
    env = {}
    for line in env_path.read_text(encoding="utf-8").splitlines():
        if "=" in line and not line.lstrip().startswith("#"):
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip()
    return env


def csrf_from(html: str) -> str:
    m = re.search(r'name=["\']csrfmiddlewaretoken["\']\s+value=["\']([^"\']+)', html)
    return m.group(1) if m else ""


def main() -> int:
    env = load_env()
    user_email = env.get("PA_USER", "")
    password = env.get("PA_PASSWORD", "")
    username = env.get("PA_USERNAME", "NBGroup")
    if not user_email or not password:
        print("missing PA_USER / PA_PASSWORD in .env")
        return 2

    s = requests.Session()
    s.headers.update({
        "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36",
        "Referer": BASE + "/login/",
    })

    r = s.get(BASE + "/login/", timeout=30)
    token = csrf_from(r.text) or s.cookies.get("csrftoken", "")
    r = s.post(
        BASE + "/login/",
        data={
            "login_view-current_step": "auth",
            "auth-username": user_email,
            "auth-password": password,
            "csrfmiddlewaretoken": token,
        },
        headers={"Referer": BASE + "/login/"},
        timeout=30,
        allow_redirects=True,
    )
    if "/login" in r.url:
        print("login failed (still on login page)")
        return 1
    print("login ok ->", r.url)

    webapps_url = f"{BASE}/user/{username}/webapps/"
    r = s.get(webapps_url, timeout=30)
    page = r.text
    token = csrf_from(page) or s.cookies.get("csrftoken", "")

    # 当前状态摘要
    if "This site has expired" in page:
        print("site shows expired; will extend")
    m = re.search(r"expiry[^0-9]*(\d{4}-\d{2}-\d{2})", page)
    if m:
        print("expiry before:", m.group(1))

    extend_url = f"{BASE}/user/{username}/webapps/{DOMAIN}/extend"
    r = s.post(
        extend_url,
        data={"csrfmiddlewaretoken": token},
        headers={"Referer": webapps_url},
        timeout=30,
        allow_redirects=True,
    )
    if r.status_code >= 400:
        print("extend failed:", r.status_code)
        return 1

    # 续期后检查
    r2 = s.get(webapps_url, timeout=30)
    if "This site has expired" in r2.text:
        print("extend did not take effect")
        return 1
    print("extend ok")
    return 0


if __name__ == "__main__":
    sys.exit(main())
