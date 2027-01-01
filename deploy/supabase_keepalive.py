#!/usr/bin/env python3
"""Supabase 免费项目 7 天无活动会被暂停（暂停后域名 NXDOMAIN、注册/登录全挂）。
每周打一次轻量 REST 请求保持活跃。凭据读 repo .env 的 SUPABASE_URL / SUPABASE_ANON_KEY。"""
import sys, urllib.request
from pathlib import Path

env = {}
for line in (Path(__file__).resolve().parents[1] / ".env").read_text().splitlines():
    if "=" in line and not line.lstrip().startswith("#"):
        k, v = line.split("=", 1); env[k.strip()] = v.strip()

url = env.get("SUPABASE_URL", "").rstrip("/")
key = env.get("SUPABASE_ANON_KEY", "")
if not url or not key:
    print("missing SUPABASE_URL / SUPABASE_ANON_KEY"); sys.exit(2)
try:
    req = urllib.request.Request(url + "/rest/v1/", headers={"apikey": key, "Authorization": "Bearer " + key})
    with urllib.request.urlopen(req, timeout=20) as r:
        print("keepalive ok", r.status)
except Exception as e:
    # 401/404 也说明项目活着（有响应即算活跃）
    print("keepalive responded:", e)
    sys.exit(0)
