# /home/user/games/honggou/web/sdk-helper/run_sdk.py
# Python 3.11 / Linux wrapper for extracted hongguo-sdk-playback resolve_cli
import os
import sys
import marshal
import requests
import urllib3

urllib3.disable_warnings(urllib3.exceptions.InsecureRequestWarning)

# Enforce proxy env vars (HTTP_PROXY/HTTPS_PROXY) and tolerate sandbox clock cert drift
requests.Session.trust_env = property(lambda self: True, lambda self, v: None)
_orig_send = requests.Session.send


def _patched_send(self, request, **kwargs):
    kwargs["verify"] = False
    return _orig_send(self, request, **kwargs)


requests.Session.send = _patched_send

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys._MEIPASS = HERE

with open(os.path.join(HERE, "resolve_cli.raw"), "rb") as f:
    raw = f.read()

code = marshal.loads(raw[16:] if raw[:2] == b"\xa7\x0d" else raw)
exec(code, {"__name__": "__main__", "__file__": os.path.join(HERE, "resolve_cli.py")})
